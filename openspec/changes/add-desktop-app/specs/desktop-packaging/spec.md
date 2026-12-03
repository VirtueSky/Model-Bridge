## Purpose

Phân phối ModelBridge dưới dạng installer cho Windows và macOS mà người dùng cài được không cần Node.js, kèm CLI/stdio bridge dùng chung runtime của ứng dụng.

## ADDED Requirements

### Requirement: Platform installers
Build SHALL tạo installer NSIS cho Windows x64, và DMG riêng cho macOS ARM64 và macOS x64. Cài đặt tạo shortcut Start Menu (Windows) hoặc đặt app vào Applications (macOS).

#### Scenario: Install on Windows
- **WHEN** người dùng chạy installer trên Windows 11 x64 sạch
- **THEN** ModelBridge được cài, có shortcut Start Menu và mở được

### Requirement: No separate Node.js required
App, MCP Server, CLI `modelbridge` và stdio bridge sau khi cài MUST chạy được trên máy không cài Node.js.

#### Scenario: Clean machine
- **WHEN** máy không có Node.js và người dùng cài ModelBridge
- **THEN** app khởi động server thành công và Claude Code kết nối được qua HTTP hoặc stdio bridge

### Requirement: Bundled CLI
Bản cài SHALL kèm lệnh `modelbridge` chạy bằng runtime của app, hỗ trợ các lệnh của CLI headless (`start`, `stop`, `status`, `bridge`, ...). App SHALL có tùy chọn thêm lệnh này vào PATH của người dùng (có xác nhận). Lệnh bridge có đường dẫn ổn định để dùng trong cấu hình client.

#### Scenario: Use CLI after install
- **WHEN** người dùng bật "Thêm modelbridge vào PATH" rồi mở terminal mới và chạy `modelbridge status`
- **THEN** lệnh hiển thị trạng thái server đúng như trong app

### Requirement: Shared data with headless install
Bản desktop SHALL dùng cùng thư mục dữ liệu, database và keychain entry với bản CLI headless. Database cũ hơn được migrate lên phiên bản mới mà không mất dữ liệu.

#### Scenario: Upgrade from CLI-only usage
- **WHEN** người dùng đã cấu hình key, model và client bằng CLI rồi cài app desktop
- **THEN** app hiển thị đúng cấu hình hiện có mà không cần nhập lại

### Requirement: Clean uninstall
Gỡ cài đặt SHALL dừng các process ModelBridge do app quản lý và xóa file chương trình. Dữ liệu người dùng (database, artifact, keychain) MUST được giữ lại mặc định, kèm hướng dẫn xóa thủ công.

#### Scenario: Uninstall while running
- **WHEN** người dùng gỡ cài đặt khi app đang chạy dưới tray
- **THEN** process ModelBridge dừng, file chương trình bị xóa và thư mục artifact vẫn còn

### Requirement: CI builds on native runners
CI SHALL build trên runner Windows và macOS gốc theo thứ tự: cài dependency với frozen lockfile, lint, typecheck, test, build, đóng gói, upload installer làm artifact. Nền tảng nào chưa được test thật MUST được ghi "Not tested" trong tài liệu.

#### Scenario: Pull request build
- **WHEN** có pull request mới
- **THEN** CI chạy pipeline trên cả Windows và macOS và đính kèm installer vào kết quả build

### Requirement: Unsigned build disclosure
Khi installer chưa được ký số (Windows) hoặc chưa ký/notarize (macOS), tài liệu phát hành MUST ghi rõ đây là bản chưa ký, chưa phải bản phát hành chính thức, và nêu cảnh báo bảo mật của hệ điều hành mà người dùng sẽ gặp.

#### Scenario: Release notes for unsigned build
- **WHEN** phát hành bản build chưa ký
- **THEN** release notes có mục "Bản chưa ký" kèm hướng dẫn vượt qua cảnh báo SmartScreen/Gatekeeper và rủi ro liên quan
