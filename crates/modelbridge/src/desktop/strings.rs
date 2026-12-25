//! Text outside the page: tray, dialogs, notifications.

use super::prefs::Language;

pub struct Strings {
    pub running: &'static str,
    pub stopped: &'static str,
    pub starting: &'static str,
    pub stopping: &'static str,
    pub error: &'static str,
    pub open: &'static str,
    pub start: &'static str,
    pub stop: &'static str,
    pub copy_endpoint: &'static str,
    pub quit: &'static str,
    pub from_terminal: &'static str,
    pub first_close_title: &'static str,
    pub first_close_body: &'static str,
    pub external_quit_title: &'static str,
    pub external_quit_message: &'static str,
    pub stop_server: &'static str,
    pub keep_running: &'static str,
    pub cancel: &'static str,
    pub check_updates: &'static str,
    /// `{v}` is the version.
    pub update_ready: &'static str,
    pub update_available_title: &'static str,
    pub update_available_body: &'static str,
}

const VI: Strings = Strings {
    running: "Đang chạy",
    stopped: "Đã dừng",
    starting: "Đang khởi động",
    stopping: "Đang dừng",
    error: "Lỗi",
    open: "Mở ModelBridge",
    start: "Bật server",
    stop: "Dừng server",
    copy_endpoint: "Sao chép endpoint",
    quit: "Thoát hẳn",
    from_terminal: " (từ terminal)",
    first_close_title: "ModelBridge vẫn đang chạy",
    first_close_body:
        "Server vẫn phục vụ Claude Code/Codex. Mở lại từ biểu tượng ở khay hệ thống; chọn \"Thoát hẳn\" trong menu biểu tượng để tắt.",
    external_quit_title: "Server đang chạy từ terminal",
    external_quit_message:
        "Server này được khởi động bên ngoài app (ví dụ bằng `modelbridge start`). Dừng server hay để server tiếp tục chạy?",
    stop_server: "Dừng server",
    keep_running: "Để server tiếp tục chạy",
    cancel: "Hủy",
    check_updates: "Kiểm tra cập nhật…",
    update_ready: "Có bản cập nhật {v}…",
    update_available_title: "ModelBridge {v} đã có",
    update_available_body: "Mở Cài đặt để xem thay đổi và cập nhật.",
};

const EN: Strings = Strings {
    running: "Running",
    stopped: "Stopped",
    starting: "Starting",
    stopping: "Stopping",
    error: "Error",
    open: "Open ModelBridge",
    start: "Start server",
    stop: "Stop server",
    copy_endpoint: "Copy endpoint",
    quit: "Quit",
    from_terminal: " (from terminal)",
    first_close_title: "ModelBridge is still running",
    first_close_body:
        "The server keeps serving Claude Code/Codex. Reopen it from the tray icon; choose \"Quit\" in the tray menu to exit completely.",
    external_quit_title: "Server started from a terminal",
    external_quit_message:
        "This server was started outside the app (for example with `modelbridge start`). Stop the server or keep it running?",
    stop_server: "Stop server",
    keep_running: "Keep it running",
    cancel: "Cancel",
    check_updates: "Check for updates…",
    update_ready: "Update {v} available…",
    update_available_title: "ModelBridge {v} is available",
    update_available_body: "Open Settings to see what changed and update.",
};

pub fn strings(lang: Language) -> &'static Strings {
    match lang {
        Language::Vi => &VI,
        Language::En => &EN,
    }
}

impl Strings {
    pub fn state(&self, state: super::supervisor::State) -> &'static str {
        use super::supervisor::State::*;
        match state {
            Running => self.running,
            Stopped => self.stopped,
            Starting => self.starting,
            Stopping => self.stopping,
            Error => self.error,
        }
    }
}
