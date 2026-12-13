use std::cell::RefCell;

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject, Sel};
use objc2::{define_class, msg_send, sel, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSFont, NSImage, NSLayoutConstraintOrientation, NSLayoutPriorityDefaultLow, NSLineBreakMode,
    NSTextField, NSTitlebarSeparatorStyle, NSToolbar, NSToolbarDelegate, NSToolbarDisplayMode,
    NSToolbarFlexibleSpaceItemIdentifier, NSToolbarItem, NSToolbarItemIdentifier,
    NSToolbarItemValidation, NSWindow, NSWindowToolbarStyle,
};
use objc2_foundation::{NSArray, NSCopying, NSObject, NSObjectProtocol, NSString};
use objc2_web_kit::WKWebView;
use tauri::{AppHandle, Manager, WebviewWindow};

const BACK: &str = "raceiq.back";
const FORWARD: &str = "raceiq.forward";
const HOME: &str = "raceiq.home";
const RELOAD: &str = "raceiq.reload";
const TITLE: &str = "raceiq.title";

struct Ivars {
    app: AppHandle,
    webview: Retained<WKWebView>,
    title: Retained<NSTextField>,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements and NavigationToolbar does not implement Drop.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Ivars]
    struct NavigationToolbar;

    impl NavigationToolbar {
        #[unsafe(method(goBack:))]
        fn go_back(&self, _sender: Option<&AnyObject>) {
            unsafe { self.ivars().webview.goBack() };
        }

        #[unsafe(method(goForward:))]
        fn go_forward(&self, _sender: Option<&AnyObject>) {
            unsafe { self.ivars().webview.goForward() };
        }

        #[unsafe(method(goHome:))]
        fn go_home(&self, _sender: Option<&AnyObject>) {
            crate::navigation::go_home(&self.ivars().app);
        }

        #[unsafe(method(reloadPage:))]
        fn reload_page(&self, _sender: Option<&AnyObject>) {
            unsafe { self.ivars().webview.reload() };
        }
    }

    unsafe impl NSObjectProtocol for NavigationToolbar {}

    unsafe impl NSToolbarDelegate for NavigationToolbar {
        #[unsafe(method_id(toolbar:itemForItemIdentifier:willBeInsertedIntoToolbar:))]
        fn item_for_identifier(
            &self,
            _toolbar: &NSToolbar,
            identifier: &NSToolbarItemIdentifier,
            _will_insert: bool,
        ) -> Option<Retained<NSToolbarItem>> {
            self.item(identifier)
        }

        #[unsafe(method_id(toolbarDefaultItemIdentifiers:))]
        fn default_identifiers(&self, _toolbar: &NSToolbar) -> Retained<NSArray<NSToolbarItemIdentifier>> {
            identifiers()
        }

        #[unsafe(method_id(toolbarAllowedItemIdentifiers:))]
        fn allowed_identifiers(&self, _toolbar: &NSToolbar) -> Retained<NSArray<NSToolbarItemIdentifier>> {
            identifiers()
        }
    }

    unsafe impl NSToolbarItemValidation for NavigationToolbar {
        #[unsafe(method(validateToolbarItem:))]
        fn validate_toolbar_item(&self, item: &NSToolbarItem) -> bool {
            let webview = &self.ivars().webview;
            match item.itemIdentifier().to_string().as_str() {
                BACK => unsafe { webview.canGoBack() },
                FORWARD => unsafe { webview.canGoForward() },
                _ => true,
            }
        }
    }
);

impl NavigationToolbar {
    fn new(
        mtm: MainThreadMarker,
        app: AppHandle,
        webview: Retained<WKWebView>,
        title: &str,
    ) -> Retained<Self> {
        let title = NSTextField::labelWithString(&NSString::from_str(title), mtm);
        title.setFont(Some(&NSFont::titleBarFontOfSize(0.0)));
        title.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);
        title.setContentCompressionResistancePriority_forOrientation(
            NSLayoutPriorityDefaultLow,
            NSLayoutConstraintOrientation::Horizontal,
        );
        let this = Self::alloc(mtm).set_ivars(Ivars {
            app,
            webview,
            title,
        });
        unsafe { msg_send![super(this), init] }
    }

    fn item(&self, identifier: &NSToolbarItemIdentifier) -> Option<Retained<NSToolbarItem>> {
        let item =
            NSToolbarItem::initWithItemIdentifier(NSToolbarItem::alloc(self.mtm()), identifier);
        let (label, symbol, action): (_, _, Sel) = match identifier.to_string().as_str() {
            BACK => ("Back", "chevron.backward", sel!(goBack:)),
            FORWARD => ("Forward", "chevron.forward", sel!(goForward:)),
            HOME => ("Dashboard Home", "house", sel!(goHome:)),
            RELOAD => ("Reload Page", "arrow.clockwise", sel!(reloadPage:)),
            TITLE => {
                item.setView(Some(&self.ivars().title));
                return Some(item);
            }
            _ => return None,
        };
        let label = NSString::from_str(label);
        item.setLabel(&label);
        item.setToolTip(Some(&label));
        item.setImage(
            NSImage::imageWithSystemSymbolName_accessibilityDescription(
                &NSString::from_str(symbol),
                Some(&label),
            )
            .as_deref(),
        );
        item.setBordered(false);
        // Navigational items sit together beside the traffic lights.
        item.setNavigational(true);
        unsafe {
            item.setTarget(Some(self));
            item.setAction(Some(action));
        }
        Some(item)
    }
}

fn identifiers() -> Retained<NSArray<NSToolbarItemIdentifier>> {
    let flexible_space = unsafe { NSToolbarFlexibleSpaceItemIdentifier };
    NSArray::from_retained_slice(&[
        NSString::from_str(BACK),
        NSString::from_str(FORWARD),
        NSString::from_str(HOME),
        NSString::from_str(RELOAD),
        flexible_space.copy(),
        NSString::from_str(TITLE),
        flexible_space.copy(),
    ])
}

thread_local! {
    // NSToolbar holds its delegate weakly; the window's toolbar lives as long as the app.
    static INSTALLED: RefCell<Option<Retained<NavigationToolbar>>> = const { RefCell::new(None) };
}

pub fn install(window: &WebviewWindow) -> tauri::Result<()> {
    let app = window.app_handle().clone();
    let title = window.title()?;
    window.with_webview(move |platform| {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        // SAFETY: Tauri's macOS PlatformWebview exposes its live WKWebView and NSWindow, and this closure runs on the main thread.
        let (webview, window) = unsafe {
            (
                Retained::retain(platform.inner().cast::<WKWebView>()),
                Retained::retain(platform.ns_window().cast::<NSWindow>()),
            )
        };
        let (Some(webview), Some(window)) = (webview, window) else {
            return;
        };
        let controller = NavigationToolbar::new(mtm, app, webview, &title);
        let toolbar = NSToolbar::initWithIdentifier(
            NSToolbar::alloc(mtm),
            &NSString::from_str("raceiq.navigation"),
        );
        toolbar.setDelegate(Some(ProtocolObject::from_ref(&*controller)));
        toolbar.setDisplayMode(NSToolbarDisplayMode::IconOnly);
        toolbar.setAllowsUserCustomization(false);
        // centeredItemIdentifiers needs macOS 13; the app supports macOS 12.
        #[allow(deprecated)]
        toolbar.setCenteredItemIdentifier(Some(&NSString::from_str(TITLE)));
        window.setTitlebarSeparatorStyle(NSTitlebarSeparatorStyle::None);
        window.setToolbar(Some(&toolbar));
        window.setToolbarStyle(NSWindowToolbarStyle::UnifiedCompact);
        INSTALLED.with(|installed| *installed.borrow_mut() = Some(controller));
    })
}

pub fn set_title(window: &WebviewWindow, title: &str) {
    let title = title.to_owned();
    let _ = window.run_on_main_thread(move || {
        INSTALLED.with(|installed| {
            if let Some(controller) = installed.borrow().as_ref() {
                controller
                    .ivars()
                    .title
                    .setStringValue(&NSString::from_str(&title));
            }
        });
    });
}
