//! Windows Graphics Capture of the game window's client area. Nothing is injected into the game.

use crate::standings::board_box::BoxLimits;
use crate::standings::canvas::Rect;
use crate::standings::layout::{Areas, Game, HudPart, PixelArea, Size};
use crate::standings::pixels::{to_rgb, PixelFormat};
use crate::standings::platform::game_window::{choose, Candidate};
use crate::standings::platform::Shot;
use image::RgbImage;
use std::sync::mpsc::{sync_channel, SyncSender};
use std::time::{Duration, Instant};
use windows::core::{Interface, Owned, PWSTR};
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows::Win32::Graphics::Dxgi::Common::DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020;
use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1, IDXGIOutput6};
use windows::Win32::Graphics::Gdi::{ClientToScreen, MonitorFromWindow, MONITOR_DEFAULTTONEAREST};
use windows::Win32::System::Threading::{
    GetCurrentThread, OpenProcess, QueryFullProcessImageNameW, SetThreadPriority,
    PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, THREAD_PRIORITY_BELOW_NORMAL,
};
use windows::Win32::UI::WindowsAndMessaging::{GetClientRect, IsIconic};
use windows_capture::capture::{Context, GraphicsCaptureApiHandler};
use windows_capture::frame::Frame;
use windows_capture::graphics_capture_api::InternalCaptureControl;
use windows_capture::settings::{
    ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
    MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings, UnsupportedOptionPolicy,
};
use windows_capture::window::Window;

const FIRST_FRAME: Duration = Duration::from_secs(2);

pub fn lower_thread_priority() {
    let _ = unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL) };
}

pub fn handle(window: Window) -> HWND {
    HWND(window.as_raw_hwnd())
}

/// File name of the window's program. Asks for the least access that gives it, and never for the
/// game's memory.
fn process_name(window: Window) -> Option<String> {
    let mut path = [0u16; 1024];
    let mut length = path.len() as u32;
    // SAFETY: `length` is the size of `path`, and `Owned` closes the handle.
    unsafe {
        let process = OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION,
            false,
            window.process_id().ok()?,
        )
        .ok()?;
        let process = Owned::new(process);
        QueryFullProcessImageNameW(
            *process,
            PROCESS_NAME_WIN32,
            PWSTR(path.as_mut_ptr()),
            &mut length,
        )
        .ok()?;
    }
    let path = String::from_utf16_lossy(&path[..length as usize]);
    path.rsplit('\\').next().map(str::to_owned)
}

/// `None` when the window is gone, hidden or minimized.
fn client_size(window: Window) -> Option<(u32, u32)> {
    if !window.is_valid() || unsafe { IsIconic(handle(window)) }.as_bool() {
        return None;
    }
    let mut client = RECT::default();
    unsafe { GetClientRect(handle(window), &mut client) }.ok()?;
    let size = (
        u32::try_from(client.right).ok()?,
        u32::try_from(client.bottom).ok()?,
    );
    (size.0 > 0 && size.1 > 0).then_some(size)
}

pub fn find_window(game: Game) -> Option<Window> {
    let candidates = Window::enumerate()
        .ok()?
        .into_iter()
        .filter_map(|window| {
            let (width, height) = client_size(window)?;
            Some(Candidate {
                window,
                process: process_name(window),
                size: u64::from(width) * u64::from(height),
            })
        })
        .collect();
    choose(game, candidates, |window| {
        window.title().unwrap_or_default()
    })
}

/// Where the client area is on the screen, in physical pixels when the thread is aware of them.
pub fn client_area(window: Window) -> Option<Rect> {
    let (width, height) = client_size(window)?;
    let mut origin = POINT::default();
    // SAFETY: only writes `origin`; a stale window handle makes the call fail.
    unsafe { ClientToScreen(handle(window), &mut origin) }
        .ok()
        .ok()?;
    Some(Rect {
        x: origin.x,
        y: origin.y,
        width: width.try_into().ok()?,
        height: height.try_into().ok()?,
    })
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
    Some((
        (origin.x - frame.left).max(0) as u32,
        (origin.y - frame.top).max(0) as u32,
    ))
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

struct FrameCopier {
    window: Window,
    format: PixelFormat,
    game: Game,
    areas: Areas,
    /// Taken by the first frame.
    reply: Option<SyncSender<Result<Shot, String>>>,
}

impl FrameCopier {
    fn copy(&self, frame: &mut Frame) -> Result<Shot, String> {
        let at = Instant::now();
        let window = client_size(self.window).ok_or("the window closed")?;
        let offset = client_offset(self.window).ok_or("the window has no position")?;
        let area = self
            .areas
            .board
            .pixels(window)
            .ok_or("the board is outside the window")?;
        let image = self.copy_area(frame, offset, area)?;
        let size = Size {
            width: window.0.into(),
            height: window.1.into(),
        };
        let mut hud = [None, None];
        for (index, part) in HudPart::ALL.into_iter().enumerate() {
            let region = self.areas.hud[index].or_else(|| {
                let limits = BoxLimits::hud(part, self.game, size)?;
                Some(limits.to_region(&limits.default_box()))
            });
            if let Some(area) = region.and_then(|region| region.pixels(window)) {
                hud[index] = Some(self.copy_area(frame, offset, area)?);
            }
        }
        Ok(Shot {
            image,
            hud,
            window,
            at,
        })
    }

    fn copy_area(
        &self,
        frame: &mut Frame,
        offset: (u32, u32),
        area: PixelArea,
    ) -> Result<RgbImage, String> {
        let (left, top) = (offset.0 + area.x, offset.1 + area.y);
        let (right, bottom) = (left + area.width, top + area.height);
        if right > frame.width() || bottom > frame.height() {
            return Err("the window is changing size".into());
        }
        let mut buffer = frame
            .buffer_crop(left, top, right, bottom)
            .map_err(|error| error.to_string())?;
        let row_pitch = buffer.row_pitch() as usize;
        to_rgb(
            buffer.as_raw_buffer(),
            self.format,
            area.width,
            area.height,
            row_pitch,
        )
        .ok_or_else(|| "the captured frame is incomplete".to_owned())
    }
}

impl GraphicsCaptureApiHandler for FrameCopier {
    type Flags = Self;
    type Error = String;

    fn new(context: Context<Self>) -> Result<Self, String> {
        lower_thread_priority();
        Ok(context.flags)
    }

    fn on_frame_arrived(
        &mut self,
        frame: &mut Frame,
        _: InternalCaptureControl,
    ) -> Result<(), String> {
        if let Some(reply) = self.reply.take() {
            let _ = reply.send(self.copy(frame));
        }
        Ok(())
    }
}

fn wanted_format(window: Window) -> PixelFormat {
    if is_on_hdr_monitor(window).unwrap_or(false) {
        PixelFormat::HdrRgba16F
    } else {
        PixelFormat::Rgba8
    }
}

/// Opens a capture session for one picture. Windows always sends a new session the window's current
/// content first, even when the window does not change.
pub fn capture(window: Window, game: Game, areas: Areas) -> Result<Shot, String> {
    let format = wanted_format(window);
    let (reply, shot) = sync_channel(1);
    let settings = Settings::new(
        window,
        CursorCaptureSettings::WithoutCursor,
        DrawBorderSettings::WithoutBorder,
        SecondaryWindowSettings::Default,
        MinimumUpdateIntervalSettings::Default,
        DirtyRegionSettings::Default,
        match format {
            PixelFormat::Rgba8 => ColorFormat::Rgba8,
            PixelFormat::HdrRgba16F => ColorFormat::Rgba16F,
        },
        FrameCopier {
            window,
            format,
            game,
            areas,
            reply: Some(reply),
        },
    )
    // Older Windows versions cannot hide the capture border.
    .unsupported_option_policy(UnsupportedOptionPolicy::Skip);
    let session = FrameCopier::start_free_threaded(settings).map_err(|error| error.to_string())?;
    let shot = shot.recv_timeout(FIRST_FRAME);
    session.stop().map_err(|error| error.to_string())?;
    shot.map_err(|_| "no frame arrived from the window".to_owned())?
}
