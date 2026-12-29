//! The app's Exact widget. GTK owns the view. Process I/O stays off its event loop.
use super::api::studio_view::{Command, Events, Implementation, Props};
use exact_linux::desktop::views::gtk::{
    self, gio,
    glib::{self, Object, Priority, gobject_ffi::GObject, translate::*},
    prelude::*,
};
use std::{
    cell::{Cell, RefCell},
    collections::VecDeque,
    ffi::{CString, OsStr, c_char},
    path::PathBuf,
    ptr,
    rc::Rc,
};

// Exact's Linux provider SDK exposes GTK and GIO, and accepts a single
// source file. Bind just the WebKitGTK 6 functions this view uses.
type Obj = *mut GObject;
#[link(name = "webkitgtk-6.0")]
unsafe extern "C" {
    fn webkit_web_view_get_type() -> glib::ffi::GType;
    fn webkit_network_session_new_ephemeral() -> Obj;
    fn webkit_web_view_get_settings(view: Obj) -> Obj;
    fn webkit_web_view_get_user_content_manager(view: Obj) -> Obj;
    fn webkit_web_view_load_html(view: Obj, html: *const c_char, base: *const c_char);
    fn webkit_user_content_manager_register_script_message_handler(
        manager: Obj,
        name: *const c_char,
        world: *const c_char,
    ) -> glib::ffi::gboolean;
    fn webkit_web_view_evaluate_javascript(
        view: Obj,
        script: *const c_char,
        length: isize,
        world: *const c_char,
        source: *const c_char,
        cancel: *mut gio::ffi::GCancellable,
        ready: gio::ffi::GAsyncReadyCallback,
        data: glib::ffi::gpointer,
    );
    fn webkit_policy_decision_ignore(decision: Obj);
}

#[link(name = "javascriptcoregtk-6.0")]
unsafe extern "C" {
    fn jsc_value_is_string(value: Obj) -> glib::ffi::gboolean;
    fn jsc_value_to_string_as_bytes(value: Obj) -> *mut glib::ffi::GBytes;
}

fn raw(view: &gtk::Widget) -> Obj {
    view.upcast_ref::<Object>().as_ptr()
}

fn root() -> PathBuf {
    let mut path = std::env::current_exe().expect("application path");
    path.pop();
    path
}

struct Service {
    child: gio::Subprocess,
    pending: VecDeque<String>,
    writing: bool,
    reading: bool,
}

struct Channel {
    page: gtk::Widget,
    events: Events,
    service: RefCell<Option<Service>>,
    opening: Cell<bool>,
}

impl Channel {
    fn load(&self) {
        let file = root().join("assets/workspace.html");
        let Some(document) = std::fs::read(file).ok().and_then(|s| CString::new(s).ok()) else {
            self.events
                .emit_status("Missing workspace assets. Rebuild T3Rex.".into());
            return;
        };
        self.opening.set(true);
        // SAFETY: page is a WebKitWebView and load_html copies its UTF-8 input.
        unsafe { webkit_web_view_load_html(raw(&self.page), document.as_ptr(), ptr::null()) };
    }

    fn deliver(&self, channel: &'static str, data: &[u8]) {
        // Only constant channel names and the base64 alphabet enter source code.
        let text = glib::base64_encode(data);
        let js = format!("window.__packet('{channel}','{text}')");
        unsafe {
            webkit_web_view_evaluate_javascript(
                raw(&self.page),
                js.as_ptr().cast(),
                js.len() as isize,
                ptr::null(),
                ptr::null(),
                ptr::null_mut(),
                None,
                ptr::null_mut(),
            );
        }
    }

    fn start(self: &Rc<Self>, resume: bool) {
        if self.service.borrow().is_some() {
            self.write("{\"op\":\"sync\"}");
            self.read();
            return;
        }
        let program = root().join("bin/t3rex-core");
        let mode = if resume { "reattach" } else { "studio" };
        let mut args = vec![program.as_os_str(), OsStr::new(mode)];
        let initial = std::env::args_os()
            .nth(1)
            .filter(|a| std::path::Path::new(a).is_absolute());
        if let Some(folder) = &initial {
            args.push(folder);
        }
        let flags = gio::SubprocessFlags::STDIN_PIPE | gio::SubprocessFlags::STDOUT_PIPE;
        match gio::Subprocess::newv(&args, flags) {
            Err(_) => self.deliver("stopped", b"Could not start the workspace service."),
            Ok(child) => {
                self.service.replace(Some(Service {
                    child,
                    pending: VecDeque::new(),
                    writing: false,
                    reading: false,
                }));
                self.read();
            }
        }
    }

    fn read(self: &Rc<Self>) {
        let mut service = self.service.borrow_mut();
        let Some(s) = service.as_mut().filter(|s| !s.reading) else {
            return;
        };
        let Some(output) = s.child.stdout_pipe() else {
            return;
        };
        s.reading = true;
        let weak = Rc::downgrade(self);
        glib::spawn_future_local(async move {
            let bytes = output.read_bytes_future(65536, Priority::DEFAULT).await;
            let Some(host) = weak.upgrade() else { return };
            if let Some(s) = host.service.borrow_mut().as_mut() {
                s.reading = false;
            }
            match bytes {
                // The page acknowledges a chunk before we read the next one.
                Ok(data) if !data.is_empty() => host.deliver("data", &data),
                _ => {
                    host.service.take();
                    host.deliver("stopped", b"Workspace service disconnected.");
                }
            }
        });
    }

    fn write(self: &Rc<Self>, line: &str) {
        let mut service = self.service.borrow_mut();
        let Some(s) = service.as_mut() else { return };
        s.pending.push_back(format!("{line}\n"));
        if s.writing {
            return;
        }
        s.writing = true;
        let Some(input) = s.child.stdin_pipe() else {
            return;
        };
        let weak = Rc::downgrade(self);
        glib::spawn_future_local(async move {
            loop {
                let line = {
                    let Some(host) = weak.upgrade() else { break };
                    let mut service = host.service.borrow_mut();
                    let Some(s) = service.as_mut() else { break };
                    if s.child.stdin_pipe().as_ref() != Some(&input) {
                        break;
                    }
                    let Some(line) = s.pending.pop_front() else {
                        s.writing = false;
                        break;
                    };
                    line
                };
                if !matches!(
                    input
                        .write_all_future(line.into_bytes(), Priority::DEFAULT)
                        .await,
                    Ok((_, _, None))
                ) {
                    break;
                }
            }
        });
    }

    fn folder(self: &Rc<Self>) {
        let window = self.page.root().and_downcast::<gtk::Window>();
        let picker = gtk::FileDialog::builder().title("Open Session").build();
        let weak = Rc::downgrade(self);
        glib::spawn_future_local(async move {
            let selection = picker.select_folder_future(window.as_ref()).await;
            if let Some(host) = weak.upgrade() {
                if let Ok(file) = selection {
                    if let Some(path) = file
                        .path()
                        .and_then(|p| p.into_os_string().into_string().ok())
                    {
                        host.deliver("folder", path.as_bytes());
                    }
                }
                host.page.grab_focus();
            }
        });
    }

    fn receive(self: &Rc<Self>, text: &str) {
        if text.len() >= 8 * 1024 * 1024 {
            return;
        }
        if text.starts_with('{') {
            if !text.contains(['\n', '\r']) {
                self.write(text);
            }
            return;
        }
        let (key, value) = text.split_once(':').unwrap_or((text, ""));
        match key {
            "ready" | "retry" | "reattach" => {
                self.page.grab_focus();
                self.start(key == "reattach");
            }
            "consumed" => self.read(),
            "session" => self.events.emit_session(value.chars().take(32).collect()),
            "status" => self.events.emit_status(value.chars().take(100).collect()),
            "mode" => self.events.emit_mode(value.chars().take(55).collect()),
            "open" => self.folder(),
            "copy" => self.page.clipboard().set_text(value),
            "paste" => {
                let weak = Rc::downgrade(self);
                let ticket = value.to_owned();
                let clipboard = self.page.clipboard();
                glib::spawn_future_local(async move {
                    let text = clipboard
                        .read_text_future()
                        .await
                        .ok()
                        .flatten()
                        .unwrap_or_default();
                    if let Some(host) = weak.upgrade() {
                        host.deliver("paste", format!("{ticket}:{text}").as_bytes());
                    }
                });
            }
            _ => {}
        }
    }
}

pub struct StudioView(Rc<Channel>);

impl Implementation for StudioView {
    fn new(events: Events) -> Self {
        // SAFETY: GTK has initialized the main thread. WebKitGTK returns a
        // registered widget type and a newly owned network session.
        let class = unsafe { from_glib(webkit_web_view_get_type()) };
        let session: Object = unsafe { from_glib_full(webkit_network_session_new_ephemeral()) };
        let page: gtk::Widget = Object::builder_with_type(class)
            .property("network-session", session)
            .build()
            .downcast()
            .expect("WebKitGTK 6");
        page.set_focusable(true);
        // Exact's generic GTK default leaves no room for a terminal and
        // conversation side by side. Respect any size already chosen by
        // the host, and never reapply a default when reattaching.
        let mounted = Cell::new(false);
        page.connect_root_notify(move |page| {
            let Some(window) = page.root().and_downcast::<gtk::Window>() else {
                return;
            };
            if !mounted.replace(true) && window.default_size() == (540, 480) {
                window.set_default_size(1120, 740);
            }
        });
        // SAFETY: both objects are borrowed from the live WebKitWebView. Its
        // GObject "settings" property is write-only on WebKitGTK 6.
        let settings: Object = unsafe { from_glib_none(webkit_web_view_get_settings(raw(&page))) };
        for prop in [
            "allow-file-access-from-file-urls",
            "allow-universal-access-from-file-urls",
            "enable-html5-local-storage",
            "javascript-can-open-windows-automatically",
            "enable-webrtc",
            "enable-media-stream",
        ] {
            settings.set_property(prop, false);
        }
        let manager: Object =
            unsafe { from_glib_none(webkit_web_view_get_user_content_manager(raw(&page))) };
        let host = Rc::new(Channel {
            page: page.clone(),
            events,
            service: RefCell::new(None),
            opening: Cell::new(false),
        });
        let weak = Rc::downgrade(&host);
        manager.connect_local("script-message-received::studio", false, move |args| {
            let value = args.get(1)?.get::<Object>().ok()?;
            // SAFETY: the WebKit 6 signal provides a JSCValue, and its converted bytes are owned.
            let bytes: glib::Bytes = unsafe {
                if jsc_value_is_string(value.as_ptr()) == 0 {
                    return None;
                }
                from_glib_full(jsc_value_to_string_as_bytes(value.as_ptr()))
            };
            weak.upgrade()?.receive(std::str::from_utf8(&bytes).ok()?);
            None
        });
        let registered = unsafe {
            webkit_user_content_manager_register_script_message_handler(
                manager.as_ptr(),
                c"studio".as_ptr(),
                ptr::null(),
            )
        };
        assert_ne!(registered, 0);
        for signal in [
            "permission-request",
            "run-file-chooser",
            "script-dialog",
            "enter-fullscreen",
        ] {
            page.connect_local(signal, false, |_| Some(true.to_value()));
        }
        let weak = Rc::downgrade(&host);
        page.connect_local("decide-policy", false, move |args| {
            let decision = args[1].get::<Object>().unwrap();
            let allow = decision.type_().name() == "WebKitResponsePolicyDecision"
                || weak
                    .upgrade()
                    .is_some_and(|host| host.opening.replace(false));
            if !allow {
                // SAFETY: decide-policy's first argument is a WebKitPolicyDecision.
                unsafe { webkit_policy_decision_ignore(decision.as_ptr()) };
            }
            Some((!allow).to_value())
        });
        let weak = Rc::downgrade(&host);
        page.connect_local("web-process-terminated", false, move |_| {
            weak.upgrade()?.load();
            None
        });
        host.load();
        Self(host)
    }

    fn widget(&self) -> gtk::Widget {
        self.0.page.clone()
    }
    fn update(&mut self, _: Props) {}
    fn command(&mut self, Command::Invoke { name }: Command) {
        self.0.page.grab_focus();
        self.0.deliver("command", name.as_bytes());
    }
}
