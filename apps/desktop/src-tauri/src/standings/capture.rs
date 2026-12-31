//! Windows Graphics Capture of the game window's client area. Nothing is injected into the game.

use super::layout::{Game, PixelArea};
use super::pixels::{to_rgb, PixelFormat};
use super::worker::{Area, Failure, Screen, Shot};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use windows::core::Interface;
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows::Win32::Graphics::Dxgi::Common::DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020;
use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1, IDXGIOutput6};
use windows::Win32::Graphics::Gdi::{ClientToScreen, MonitorFromWindow, MONITOR_DEFAULTTONEAREST};
use windows::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL};
use windows::Win32::UI::WindowsAndMessaging::{GetClientRect, IsIconic};
use windows_capture::capture::{CaptureControl, Context, GraphicsCaptureApiHandler};
use windows_capture::frame::Frame;
use windows_capture::graphics_capture_api::InternalCaptureControl;
use windows_capture::settings::{
    ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings, MinimumUpdateIntervalSettings,
    SecondaryWindowSettings, Settings, UnsupportedOptionPolicy,
};
use windows_capture::window::Window;

const UPDATE_INTERVAL: Duration = Duration::from_millis(100);
/// Longer than `UPDATE_INTERVAL`, so a window that changes delivers a frame in time.
const NEXT_FRAME: Duration = Duration::from_millis(250);
const FIRST_FRAME: Duration = Duration::from_secs(2);
const HDR_CHECK: Duration = Duration::from_secs(5);

pub fn lower_thread_priority() {
    let _ = unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL) };
}

fn handle(window: Window) -> HWND {
    HWND(window.as_raw_hwnd())
}

fn matches(game: Game, window: &Window) -> bool {
    let (processes, title): (&[&str], &str) = match game {
        Game::Forza => (
            &["forzamotorsport.exe", "forza_steamworks_release_final.exe", "forza_gaming.desktop.x64_release_final.exe"],
            "forza motorsport",
        ),
        Game::AcEvo => (&["assettocorsaevo.exe"], "assetto corsa evo"),
    };
    let window_title = || window.title().unwrap_or_default().trim().to_lowercase();
    match window.process_name() {
        Ok(process) => {
            let process = process.to_lowercase();
            processes.contains(&process.as_str()) || (process != "explorer.exe" && window_title() == title)
        }
        // A protected game process hides its name; browsers and folders do not.
        Err(_) => window_title().contains(title),
    }
}

/// `None` when the window is gone, hidden or minimized.
fn client_size(window: Window) -> Option<(u32, u32)> {
    if !window.is_valid() || unsafe { IsIconic(handle(window)) }.as_bool() {
        return None;
    }
    let mut client = RECT::default();
    unsafe { GetClientRect(handle(window), &mut client) }.ok()?;
    let size = (u32::try_from(client.right).ok()?, u32::try_from(client.bottom).ok()?);
    (size.0 > 0 && size.1 > 0).then_some(size)
}

fn find_window(game: Game) -> Option<Window> {
    Window::enumerate()
        .ok()?
        .into_iter()
        .filter_map(|window| client_size(window).map(|(width, height)| (window, u64::from(width) * u64::from(height))))
        .filter(|(window, _)| matches(game, window))
        .max_by_key(|&(_, size)| size)
        .map(|(window, _)| window)
}

/// Captured frames start at the visible window frame, so the client area has an offset in them.
fn client_offset(window: Window) -> Option<(u32, u32)> {
    let mut origin = POINT::default();
    let mut frame = RECT::default();
    unsafe {
        ClientToScreen(handle(window), &mut origin).ok().ok()?;
        DwmGetWindowAttribute(
            handle(window),
            DWMWA_EXTENDED_FRAME_BOUNDS,
            (&raw mut frame).cast(),
            size_of::<RECT>() as u32,
        )
        .ok()?;
    }
    Some(((origin.x - frame.left).max(0) as u32, (origin.y - frame.top).max(0) as u32))
}

fn is_on_hdr_monitor(window: Window) -> windows::core::Result<bool> {
    unsafe {
        let monitor = MonitorFromWindow(handle(window), MONITOR_DEFAULTTONEAREST);
        let factory: IDXGIFactory1 = CreateDXGIFactory1()?;
        for adapter in (0..).map_while(|index| factory.EnumAdapters1(index).ok()) {
            for output in (0..).map_while(|index| adapter.EnumOutputs(index).ok()) {
                let description = output.cast::<IDXGIOutput6>()?.GetDesc1()?;
                if description.Monitor == monitor {
                    return Ok(description.ColorSpace == DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020);
                }
            }
        }
    }
    Ok(false)
}

#[derive(Default)]
struct Exchange {
    wanted: Option<Area>,
    latest: Option<(Area, Result<Shot, String>)>,
    /// False once the window changed after `latest` was copied.
    is_current: bool,
}

#[derive(Default)]
struct Shared {
    exchange: Mutex<Exchange>,
    copied: Condvar,
}

impl Shared {
    fn exchange(&self) -> MutexGuard<'_, Exchange> {
        self.exchange.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

struct FrameCopier {
    window: Window,
    format: PixelFormat,
    shared: Arc<Shared>,
}

impl FrameCopier {
    fn copy(&self, frame: &mut Frame, area: Area) -> Result<Shot, String> {
        let at = Instant::now();
        let window = client_size(self.window).ok_or("the window closed")?;
        let offset = client_offset(self.window).ok_or("the window has no position")?;
        let area = match area {
            Area::Board(region) => region.pixels(window).ok_or("the board is outside the window")?,
            Area::Window => PixelArea { x: 0, y: 0, width: window.0, height: window.1 },
        };
        let (left, top) = (offset.0 + area.x, offset.1 + area.y);
        let (right, bottom) = (left + area.width, top + area.height);
        if right > frame.width() || bottom > frame.height() {
            return Err("the window is changing size".into());
        }
        let mut buffer = frame.buffer_crop(left, top, right, bottom).map_err(|error| error.to_string())?;
        let row_pitch = buffer.row_pitch() as usize;
        let image = to_rgb(buffer.as_raw_buffer(), self.format, area.width, area.height, row_pitch)
            .ok_or("the captured frame is incomplete")?;
        Ok(Shot { image: Arc::new(image), window, at })
    }
}

impl GraphicsCaptureApiHandler for FrameCopier {
    type Flags = (Window, PixelFormat, Arc<Shared>);
    type Error = String;

    fn new(context: Context<Self::Flags>) -> Result<Self, String> {
        lower_thread_priority();
        let (window, format, shared) = context.flags;
        Ok(Self { window, format, shared })
    }

    fn on_frame_arrived(&mut self, frame: &mut Frame, _: InternalCaptureControl) -> Result<(), String> {
        let mut exchange = self.shared.exchange();
        match exchange.wanted.take() {
            Some(area) => {
                exchange.latest = Some((area, self.copy(frame, area)));
                exchange.is_current = true;
                self.shared.copied.notify_one();
            }
            None => exchange.is_current = false,
        }
        Ok(())
    }
}

struct Session {
    window: Window,
    format: PixelFormat,
    format_checked: Instant,
    shared: Arc<Shared>,
    control: Option<CaptureControl<FrameCopier, String>>,
}

impl Session {
    fn start(window: Window, first: Area) -> Result<Self, String> {
        let format = wanted_format(window);
        let shared = Arc::new(Shared::default());
        shared.exchange().wanted = Some(first);
        let settings = Settings::new(
            window,
            CursorCaptureSettings::WithoutCursor,
            DrawBorderSettings::WithoutBorder,
            SecondaryWindowSettings::Default,
            MinimumUpdateIntervalSettings::Custom(UPDATE_INTERVAL),
            DirtyRegionSettings::Default,
            match format {
                PixelFormat::Rgba8 => ColorFormat::Rgba8,
                PixelFormat::HdrRgba16F => ColorFormat::Rgba16F,
            },
            (window, format, shared.clone()),
        )
        .unsupported_option_policy(UnsupportedOptionPolicy::Skip);
        let control = FrameCopier::start_free_threaded(settings).map_err(|error| error.to_string())?;
        Ok(Self { window, format, format_checked: Instant::now(), shared, control: Some(control) })
    }

    fn is_usable(&mut self) -> bool {
        if self.control.as_ref().is_none_or(CaptureControl::is_finished) {
            return false;
        }
        if self.format_checked.elapsed() >= HDR_CHECK {
            self.format_checked = Instant::now();
            return wanted_format(self.window) == self.format;
        }
        true
    }

    /// Waits for the requested copy. `None` when no frame arrived in time.
    fn wait(&self, timeout: Duration) -> Option<Result<Shot, String>> {
        let (mut exchange, _) = self
            .shared
            .copied
            .wait_timeout_while(self.shared.exchange(), timeout, |exchange| exchange.wanted.is_some())
            .unwrap_or_else(PoisonError::into_inner);
        if exchange.wanted.take().is_some() {
            return None;
        }
        exchange.latest.as_ref().map(|(_, shot)| shot.clone())
    }

    /// Windows delivers frames only when the window changes. Without a new frame, the last copy
    /// still shows what is on screen, unless a frame that nobody asked for came after it.
    fn next(&self, area: Area, size: (u32, u32)) -> Option<Result<Shot, String>> {
        self.shared.exchange().wanted = Some(area);
        if let Some(shot) = self.wait(NEXT_FRAME) {
            return Some(shot);
        }
        let exchange = self.shared.exchange();
        match &exchange.latest {
            Some((copied, Ok(shot))) if exchange.is_current && *copied == area && shot.window == size => {
                Some(Ok(Shot { at: Instant::now(), ..shot.clone() }))
            }
            _ => None,
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        if let Some(control) = self.control.take() {
            let _ = control.stop();
        }
    }
}

fn wanted_format(window: Window) -> PixelFormat {
    if is_on_hdr_monitor(window).unwrap_or(false) {
        PixelFormat::HdrRgba16F
    } else {
        PixelFormat::Rgba8
    }
}

#[derive(Default)]
pub struct GameWindow {
    session: Option<(Game, Session)>,
}

impl Screen for GameWindow {
    fn shot(&mut self, game: Game, area: Area) -> Result<Shot, Failure> {
        if let Some((_, session)) = self.session.as_mut().filter(|(captured, _)| *captured == game) {
            if let Some(size) = client_size(session.window) {
                if session.is_usable() {
                    if let Some(shot) = session.next(area, size) {
                        return Ok(shot?);
                    }
                }
            }
        }
        self.session = None;
        let window = find_window(game).ok_or(Failure::WindowNotFound)?;
        // A new session always delivers the window's current content first.
        let session = Session::start(window, area)?;
        let shot = session.wait(FIRST_FRAME).ok_or_else(|| "no frame arrived from the window".to_owned())?;
        self.session = Some((game, session));
        Ok(shot?)
    }

    fn release(&mut self) {
        self.session = None;
    }
}
