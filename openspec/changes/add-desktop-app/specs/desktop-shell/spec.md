## Purpose

Cung cấp vỏ ứng dụng desktop ModelBridge trên Windows và macOS: cửa sổ quản lý, tray/menu bar, chạy nền, tự khởi động và các ràng buộc bảo mật của Electron.

## ADDED Requirements

### Requirement: Single application instance
Mỗi user profile của hệ điều hành chỉ SHALL có một instance ứng dụng. Mở app lần thứ hai MUST đưa cửa sổ của instance đang chạy lên trước và thoát instance mới.

#### Scenario: Open app twice
- **WHEN** app đang chạy ẩn dưới tray và người dùng mở lại app từ Start Menu
- **THEN** cửa sổ của instance hiện có hiện lên và không có instance thứ hai

### Requirement: Tray and menu bar
App SHALL có icon tray (Windows) hoặc menu bar (macOS) hiển thị trạng thái server (`Running`, `Stopped`, `Starting`, `Error`). Menu của icon có: mở cửa sổ, start/stop server, copy endpoint, Quit.

#### Scenario: Status in tray
- **WHEN** server chuyển từ `Starting` sang `Running`
- **THEN** icon và tooltip ở tray cập nhật trạng thái `Running`

### Requirement: Close to tray
Khi bật background mode (mặc định bật), đóng cửa sổ SHALL chỉ ẩn cửa sổ và server vẫn chạy. Khi tắt background mode, đóng cửa sổ cuối cùng thực hiện Quit.

#### Scenario: Close window with background mode
- **WHEN** background mode bật và người dùng đóng cửa sổ
- **THEN** cửa sổ ẩn, Claude Code vẫn gọi tool thành công và icon tray vẫn còn

#### Scenario: First close notice
- **WHEN** người dùng đóng cửa sổ lần đầu với background mode bật
- **THEN** app hiển thị một thông báo rằng ModelBridge vẫn chạy dưới tray và cách thoát hẳn

### Requirement: Launch at login
App SHALL có tùy chọn khởi động cùng hệ điều hành khi đăng nhập (mặc định tắt). Khi khởi động theo cách này, app chạy ẩn dưới tray và tự bật server nếu người dùng đã chọn tự bật server.

#### Scenario: Login startup
- **WHEN** tùy chọn launch at login và tự bật server đều bật, và người dùng đăng nhập máy
- **THEN** app chạy ẩn dưới tray, server ở trạng thái `Running`, không có cửa sổ nào bật lên

### Requirement: Electron security baseline
Mọi cửa sổ MUST dùng `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, CSP chặt và chỉ tải nội dung đóng gói cục bộ. App MUST chặn điều hướng hoặc mở cửa sổ tới URL ngoài; liên kết ngoài được mở bằng trình duyệt mặc định sau khi kiểm tra allowlist scheme `https`.

#### Scenario: Navigation attempt
- **WHEN** renderer cố điều hướng tới `https://example.com`
- **THEN** điều hướng bị chặn trong app

### Requirement: Typed IPC allowlist
Renderer SHALL chỉ giao tiếp với main process qua tập kênh IPC cố định do preload expose. Main process MUST validate sender (chỉ frame của app) và payload bằng schema cho mọi kênh. Renderer MUST NOT truy cập trực tiếp filesystem, keychain hay provider API.

#### Scenario: Invalid payload
- **WHEN** renderer gửi payload không khớp schema tới kênh `providers:setKey`
- **THEN** main process từ chối và không thay đổi dữ liệu

### Requirement: Secrets never returned to renderer
Sau khi người dùng nhập Provider API Key hoặc khi một Local Access Token được tạo, main process MUST NOT gửi lại giá trị đầy đủ cho renderer. Ngoại lệ duy nhất là token mới tạo được hiển thị một lần ở màn hình tạo client thủ công.

#### Scenario: Reload providers screen
- **WHEN** người dùng mở lại màn hình Providers sau khi đã lưu key
- **THEN** renderer chỉ nhận key dạng masked và trạng thái
