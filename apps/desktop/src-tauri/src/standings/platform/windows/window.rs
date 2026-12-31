//! A layered window with per-pixel alpha and a GDI memory picture. No WebView.
//!
//! Input, timer and wake-up messages are posted, so `next_event` takes them from the queue. The
//! window procedure holds no state and only turns the few messages that Windows sends into posted ones.

use super::capture::{client_area, find_window, handle};
use crate::standings::canvas::{Color, Point, Rect};
use crate::standings::layout::Game;
use crate::standings::platform::{
    Cursor, Event, Failure, Input, Key, KeyPress, NativeWindow, TextFlow,
};
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{
    COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM,
};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, CreateFontW, DeleteDC, DeleteObject, DrawTextW, GdiFlush,
    SelectObject, SetBkMode, SetTextColor, AC_SRC_ALPHA, AC_SRC_OVER, ANTIALIASED_QUALITY,
    BITMAPINFO, BITMAPINFOHEADER, BI_RGB, BLENDFUNCTION, CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET,
    DIB_RGB_COLORS, DT_CALCRECT, DT_CENTER, DT_END_ELLIPSIS, DT_NOPREFIX, DT_SINGLELINE,
    DT_VCENTER, DT_WORDBREAK, FW_NORMAL, HBITMAP, HDC, HFONT, HGDIOBJ, OUT_DEFAULT_PRECIS,
    TRANSPARENT,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::{
    GetDpiForWindow, SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyState, ReleaseCapture, SendInput, SetCapture, SetFocus, INPUT, INPUT_MOUSE, VIRTUAL_KEY,
    VK_DOWN, VK_ESCAPE, VK_LEFT, VK_RETURN, VK_RIGHT, VK_SHIFT, VK_SPACE, VK_TAB, VK_UP,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW, LoadCursorW,
    PostMessageW, RegisterClassW, SetCursor, SetForegroundWindow, SetTimer, SetWindowPos,
    ShowWindow, UnregisterClassW, UpdateLayeredWindow, HTCLIENT, HWND_TOPMOST, IDC_ARROW, IDC_HAND,
    IDC_SIZEALL, IDC_SIZENESW, IDC_SIZENWSE, MSG, SC_KEYMENU, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOSIZE, SW_SHOW, ULW_ALPHA, WM_APP, WM_CAPTURECHANGED, WM_CLOSE, WM_DPICHANGED, WM_KEYDOWN,
    WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_SETCURSOR, WM_SYSCOMMAND, WM_TIMER, WNDCLASSW,
    WS_EX_LAYERED, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
};
use windows_capture::window::Window;

const CLASS: PCWSTR = w!("RaceIQStandingsEditor");
/// GDI adds the system's fonts for characters that this one does not have.
const FONT: PCWSTR = w!("Segoe UI");
const FONT_HEIGHT: f64 = 15.0;
const TICK_MS: u32 = 250;

const WOKEN: u32 = WM_APP;
const CLOSE_REQUESTED: u32 = WM_APP + 1;
const POINTER_LOST: u32 = WM_APP + 2;

unsafe extern "system" fn on_sent_message(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let posted = match message {
        WM_CLOSE => CLOSE_REQUESTED,
        WM_CAPTURECHANGED => POINTER_LOST,
        // `set_cursor` already chose one.
        WM_SETCURSOR if lparam.0 as u32 & 0xffff == HTCLIENT => return LRESULT(1),
        // The next tick sees the new scale and draws another size.
        WM_DPICHANGED => return LRESULT(0),
        // Alt would wait for a menu that the window does not have.
        WM_SYSCOMMAND if wparam.0 as u32 & 0xfff0 == SC_KEYMENU => return LRESULT(0),
        // SAFETY: passes on what Windows sent.
        _ => return unsafe { DefWindowProcW(hwnd, message, wparam, lparam) },
    };
    // SAFETY: only puts a message without pointers into this thread's queue.
    let _ = unsafe { PostMessageW(Some(hwnd), posted, WPARAM(0), LPARAM(0)) };
    LRESULT(0)
}

struct Picture {
    bitmap: HBITMAP,
    /// `width * height` pixels that live as long as the bitmap.
    pixels: *mut Color,
    width: i32,
    height: i32,
}

struct Font {
    handle: HFONT,
    dpi: u32,
}

pub struct LayeredWindow {
    instance: HINSTANCE,
    hwnd: HWND,
    game: Window,
    dc: HDC,
    /// What the DC held at first. GDI cannot delete objects that are still selected.
    first_bitmap: Option<HGDIOBJ>,
    first_font: Option<HGDIOBJ>,
    picture: Option<Picture>,
    font: Option<Font>,
}

impl LayeredWindow {
    pub fn open(game: Game) -> Result<Self, Failure> {
        // SAFETY: changes only this thread, which exists for this window.
        unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        let game = find_window(game).ok_or(Failure::WindowNotFound)?;
        let area = client_area(game).ok_or(Failure::WindowNotFound)?;
        Self::create(game, &area).map_err(|error| Failure::Failed(error.to_string()))
    }

    fn create(game: Window, area: &Rect) -> windows::core::Result<Self> {
        // SAFETY: the class name is static and the procedure is a function of this module, which is
        // never unloaded. Registering fails harmlessly while another editor still uses the class.
        unsafe {
            let instance = HINSTANCE::from(GetModuleHandleW(PCWSTR::null())?);
            RegisterClassW(&WNDCLASSW {
                lpfnWndProc: Some(on_sent_message),
                hInstance: instance,
                lpszClassName: CLASS,
                ..Default::default()
            });
            let hwnd = CreateWindowExW(
                WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
                CLASS,
                w!("RaceIQ"),
                WS_POPUP,
                area.x,
                area.y,
                1,
                1,
                None,
                None,
                Some(instance),
                None,
            )?;
            let dc = CreateCompatibleDC(None);
            let window = Self {
                instance,
                hwnd,
                game,
                dc,
                first_bitmap: None,
                first_font: None,
                picture: None,
                font: None,
            };
            if dc.is_invalid() || SetTimer(Some(hwnd), 1, TICK_MS, None) == 0 {
                return Err(windows::core::Error::from_thread());
            }
            SetBkMode(dc, TRANSPARENT);
            Ok(window)
        }
    }

    fn dpi(&self) -> u32 {
        // SAFETY: reads a property of this live window.
        unsafe { GetDpiForWindow(self.hwnd) }
    }

    fn select_font(&mut self) {
        let dpi = self.dpi();
        if self.font.as_ref().is_some_and(|font| font.dpi == dpi) {
            return;
        }
        let height = (FONT_HEIGHT * f64::from(dpi) / 96.0).round() as i32;
        // SAFETY: the new font replaces the old one in the DC before the old one is deleted.
        unsafe {
            let handle = CreateFontW(
                -height,
                0,
                0,
                0,
                FW_NORMAL.0 as i32,
                0,
                0,
                0,
                DEFAULT_CHARSET,
                OUT_DEFAULT_PRECIS,
                CLIP_DEFAULT_PRECIS,
                ANTIALIASED_QUALITY,
                0,
                FONT,
            );
            let previous = SelectObject(self.dc, handle.into());
            self.first_font.get_or_insert(previous);
            if let Some(old) = self.font.replace(Font { handle, dpi }) {
                let _ = DeleteObject(old.handle.into());
            }
        }
    }

    fn create_picture(&mut self, width: i32, height: i32) -> windows::core::Result<Picture> {
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                // Negative: the first row is at the top.
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut pixels = std::ptr::null_mut();
        // SAFETY: `info` describes the bitmap and GDI writes the address of its pixels to `pixels`.
        // The new bitmap replaces the old one in the DC before the old one is deleted.
        unsafe {
            let bitmap =
                CreateDIBSection(Some(self.dc), &info, DIB_RGB_COLORS, &mut pixels, None, 0)?;
            let previous = SelectObject(self.dc, bitmap.into());
            self.first_bitmap.get_or_insert(previous);
            if let Some(old) = self.picture.take() {
                let _ = DeleteObject(old.bitmap.into());
            }
            Ok(Picture {
                bitmap,
                pixels: pixels.cast(),
                width,
                height,
            })
        }
    }

    fn bring_to_front(hwnd: HWND) {
        let no_movement = INPUT {
            r#type: INPUT_MOUSE,
            ..Default::default()
        };
        // SAFETY: a stale handle only makes the call fail. Windows lets the process with the last
        // input choose the foreground window, and a mouse event that does nothing counts as input.
        unsafe {
            SendInput(&[no_movement], size_of::<INPUT>() as i32);
            let _ = SetForegroundWindow(hwnd);
        }
    }

    fn key_press(message: &MSG) -> Option<KeyPress> {
        const WAS_DOWN: isize = 1 << 30;
        let key = match VIRTUAL_KEY(message.wParam.0 as u16) {
            VK_LEFT => Key::Left,
            VK_RIGHT => Key::Right,
            VK_UP => Key::Up,
            VK_DOWN => Key::Down,
            VK_TAB => Key::Tab,
            VK_RETURN => Key::Enter,
            VK_SPACE => Key::Space,
            VK_ESCAPE => Key::Escape,
            _ => return None,
        };
        // SAFETY: reads this thread's keyboard state.
        let shift = unsafe { GetKeyState(i32::from(VK_SHIFT.0)) } < 0;
        Some(KeyPress {
            key,
            shift,
            is_repeat: message.lParam.0 & WAS_DOWN != 0,
        })
    }
}

impl Drop for LayeredWindow {
    fn drop(&mut self) {
        // SAFETY: the window's own thread frees what it created, each object once and after the DC
        // stopped using it. Destroying the window also stops its timer.
        unsafe {
            let _ = DestroyWindow(self.hwnd);
            for first in [self.first_bitmap, self.first_font].into_iter().flatten() {
                SelectObject(self.dc, first);
            }
            if let Some(picture) = &self.picture {
                let _ = DeleteObject(picture.bitmap.into());
            }
            if let Some(font) = &self.font {
                let _ = DeleteObject(font.handle.into());
            }
            let _ = DeleteDC(self.dc);
            let _ = UnregisterClassW(CLASS, Some(self.instance));
        }
    }
}

impl NativeWindow for LayeredWindow {
    fn waker(&self) -> Box<dyn Fn() + Send> {
        let hwnd = self.hwnd.0 as isize;
        Box::new(move || {
            // SAFETY: posting works from every thread, and fails when the window is already gone.
            let _ = unsafe { PostMessageW(Some(HWND(hwnd as _)), WOKEN, WPARAM(0), LPARAM(0)) };
        })
    }

    fn game_area(&self) -> Option<Rect> {
        client_area(self.game)
    }

    fn scale(&self) -> f64 {
        f64::from(self.dpi()) / 96.0
    }

    fn text_size(&mut self, text: &str, max_width: Option<i32>) -> (i32, i32) {
        // DrawTextW crashes on the dangling pointer of an empty buffer.
        if text.is_empty() {
            return (0, 0);
        }
        self.select_font();
        let mut text: Vec<u16> = text.encode_utf16().collect();
        let mut area = RECT {
            right: max_width.unwrap_or(0),
            ..Default::default()
        };
        let flow = if max_width.is_some() {
            DT_WORDBREAK
        } else {
            DT_SINGLELINE
        };
        // SAFETY: both buffers live through the call, which only measures.
        unsafe {
            DrawTextW(
                self.dc,
                &mut text,
                &mut area,
                DT_CALCRECT | DT_NOPREFIX | flow,
            )
        };
        (area.right, area.bottom)
    }

    fn pixels(&mut self, width: i32, height: i32) -> Result<&mut [Color], String> {
        let picture = match self.picture.take() {
            Some(picture) if (picture.width, picture.height) == (width, height) => picture,
            old => {
                self.picture = old;
                self.create_picture(width, height)
                    .map_err(|error| error.to_string())?
            }
        };
        let picture = self.picture.insert(picture);
        // SAFETY: GDI finished drawing, and the bitmap owns `width * height` aligned 32-bit pixels
        // until it is replaced, for which the returned borrow must end first.
        unsafe {
            let _ = GdiFlush();
            Ok(std::slice::from_raw_parts_mut(
                picture.pixels,
                width as usize * height as usize,
            ))
        }
    }

    fn draw_text(&mut self, text: &str, area: &Rect, color: Color, flow: TextFlow) {
        if text.is_empty() {
            return;
        }
        self.select_font();
        let mut text: Vec<u16> = text.encode_utf16().collect();
        let mut area = RECT {
            left: area.x,
            top: area.y,
            right: area.right(),
            bottom: area.bottom(),
        };
        let flow = match flow {
            TextFlow::Wrapped => DT_WORDBREAK,
            TextFlow::Centered => DT_SINGLELINE | DT_CENTER | DT_VCENTER | DT_END_ELLIPSIS,
            TextFlow::Line => DT_SINGLELINE | DT_END_ELLIPSIS,
        };
        // Windows orders the channels blue, green, red.
        let color = COLORREF(color.swap_bytes() >> 8);
        // SAFETY: both buffers live through the call, which draws into this window's own picture.
        unsafe {
            SetTextColor(self.dc, color);
            DrawTextW(self.dc, &mut text, &mut area, DT_NOPREFIX | flow);
        }
    }

    fn present(&mut self, position: Point) -> Result<(), String> {
        let Some(picture) = &self.picture else {
            return Ok(());
        };
        let position = POINT {
            x: position.x,
            y: position.y,
        };
        let size = SIZE {
            cx: picture.width,
            cy: picture.height,
        };
        let source = POINT::default();
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: u8::MAX,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };
        // SAFETY: the pointers are to locals that live through the call, and the DC holds the picture.
        unsafe {
            UpdateLayeredWindow(
                self.hwnd,
                None,
                Some(&raw const position),
                Some(&raw const size),
                Some(self.dc),
                Some(&raw const source),
                COLORREF(0),
                Some(&raw const blend),
                ULW_ALPHA,
            )
        }
        .map_err(|error| error.to_string())
    }

    fn show(&mut self) {
        self.focus_game();
        // SAFETY: only shows this thread's own live window.
        unsafe {
            let _ = ShowWindow(self.hwnd, SW_SHOW);
        }
        Self::bring_to_front(self.hwnd);
        // SAFETY: as above, for the keyboard focus.
        let _ = unsafe { SetFocus(Some(self.hwnd)) };
        self.raise();
    }

    fn raise(&self) {
        // SAFETY: only changes the z-order of this live window.
        let _ = unsafe {
            SetWindowPos(
                self.hwnd,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            )
        };
    }

    fn focus_game(&self) {
        Self::bring_to_front(handle(self.game));
    }

    fn set_cursor(&self, cursor: Cursor) {
        let name = match cursor {
            Cursor::Arrow => IDC_ARROW,
            Cursor::Hand => IDC_HAND,
            Cursor::Move => IDC_SIZEALL,
            Cursor::ResizeDown => IDC_SIZENWSE,
            Cursor::ResizeUp => IDC_SIZENESW,
        };
        // SAFETY: the system owns its cursors, so nothing has to be freed.
        unsafe {
            SetCursor(LoadCursorW(None, name).ok());
        }
    }

    fn next_event(&mut self) -> Event {
        loop {
            let mut message = MSG::default();
            // SAFETY: writes one message of this thread to `message`.
            if unsafe { GetMessageW(&mut message, None, 0, 0) }.0 <= 0 {
                return Event::Input(Input::Close);
            }
            let point = Point {
                x: message.pt.x,
                y: message.pt.y,
            };
            let input = match message.message {
                WM_TIMER | WOKEN => return Event::Tick,
                WM_MOUSEMOVE => Input::Move(point),
                WM_LBUTTONDOWN => {
                    // SAFETY: gives this thread's own window the mouse until the button is released.
                    unsafe { SetCapture(self.hwnd) };
                    Input::Press(point)
                }
                WM_LBUTTONUP => {
                    // SAFETY: only affects this thread's capture.
                    let _ = unsafe { ReleaseCapture() };
                    Input::Release(point)
                }
                WM_KEYDOWN => match Self::key_press(&message) {
                    Some(press) => Input::Key(press),
                    None => continue,
                },
                CLOSE_REQUESTED => Input::Close,
                POINTER_LOST => Input::PointerLost,
                _ => {
                    // SAFETY: passes on the message that Windows just returned.
                    unsafe { DispatchMessageW(&message) };
                    continue;
                }
            };
            return Event::Input(input);
        }
    }
}
