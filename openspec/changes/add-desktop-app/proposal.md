# Proposal

## Why

Change `add-local-mcp-server` cho ra một MCP Server chạy ngầm được từ terminal, nhưng mọi thao tác cấu hình đều qua CLI. Người dùng không chuyên khó tự nhập lệnh, sửa file cấu hình MCP của Claude Code/Codex hay theo dõi lượng token đã dùng. Change này thêm một **ứng dụng desktop Electron** theo tài liệu thiết kế (milestone M1, M4, M6) với ba mục tiêu: cài đặt bằng installer, cấu hình bằng giao diện, **kết nối MCP chỉ bằng một nút bấm** và **xem token tiêu tốn** theo provider, model và client.

Phụ thuộc: change này xây trên `add-local-mcp-server` và chỉ triển khai sau khi change đó hoàn tất.

## What Changes

- Ứng dụng Electron (TypeScript strict, React + Vite + Tailwind + shadcn/ui) có cửa sổ quản lý, icon tray/menu bar, đóng cửa sổ thì ẩn xuống tray, tự khởi động khi đăng nhập (tùy chọn) và chạy một instance duy nhất.
- **Giám sát server**: app khởi động và quản lý `local-server` có sẵn. Nếu server đã được chạy từ terminal (`modelbridge start`), app gắn vào server đó thay vì chạy server thứ hai. Trạng thái lấy từ server thật. Có restart giới hạn số lần khi crash. Quit dừng server do app quản lý mà không để lại process mồ côi.
- **Giao diện quản lý** dành cho người dùng không chuyên: trình hướng dẫn lần đầu (nhập key → test → chọn model → chọn thư mục output → bật server → kết nối client), cùng các màn hình Overview, Providers, Models, Clients, Tools, Artifacts, Request History và Settings.
- **Dashboard token usage**: tổng token input/output, số ảnh và số request theo ngày, tuần, tháng; lọc và nhóm theo provider, model, client; biểu đồ; có đếm số request không có dữ liệu usage. Chi phí **ước tính** chỉ hiển thị khi người dùng tự nhập bảng giá, và luôn gắn nhãn ước tính. Có xuất CSV.
- **Kết nối MCP một chạm** cho Claude Code và Codex (Claude Desktop ở mức thử nghiệm, qua stdio): tự tạo client và token, cấp quyền theo lựa chọn, hiển thị preview thay đổi, backup cấu hình, ghi cấu hình bằng cách merge (không ghi đè entry khác), xác minh kết nối thật và cho phép ngắt kết nối/rollback.
- **Đóng gói**: installer Windows x64 (NSIS) và macOS ARM64/x64 (DMG), không cần cài Node.js riêng. Có kèm lệnh `modelbridge` (CLI và stdio bridge) chạy bằng runtime của app. Bản chưa ký được ghi rõ là chưa phải bản phát hành chính thức.

**Ngoài phạm vi**: Playground gọi model có phí từ UI, code signing/notarization, auto-update, budget chặn cứng, cấu hình IDE khác ngoài 3 client trên, provider mới.

## Capabilities

### New Capabilities
- `desktop-shell`: Cửa sổ, tray/menu bar, close-to-tray, launch at login, single instance, bảo mật Electron (sandbox, contextIsolation, IPC allowlist, CSP).
- `server-supervision`: App khởi động, gắn vào, giám sát, khởi động lại và dừng MCP Server; trạng thái thật; không để lại process mồ côi.
- `management-ui`: Trình hướng dẫn lần đầu và các màn hình quản lý provider, model, client, tool, artifact, history, settings.
- `usage-dashboard`: Thống kê token, ảnh và request theo thời gian, provider, model, client; chi phí ước tính tùy chọn; xuất CSV.
- `client-integrations`: Kết nối MCP một chạm cho Claude Code, Codex và Claude Desktop, gồm phát hiện client, preview, backup, merge, xác minh, ngắt kết nối và rollback.
- `desktop-packaging`: Installer Windows/macOS không cần Node.js, kèm CLI/bridge chạy bằng runtime của app.

### Modified Capabilities
(Không có. Change này dùng các capability của `add-local-mcp-server`, gồm control channel, `usage_daily`, client/permission service, mà không thay đổi requirement của chúng.)

## Impact

- **Code mới**: `apps/desktop` (main, preload, renderer) và `packages/client-integrations`. Cấu hình electron-builder. CI GitHub Actions trên runner Windows và macOS.
- **Dùng lại**: `packages/core` và `packages/storage-local` (main process gọi trực tiếp các service như CLI, không duplicate logic), `apps/local-server` (chạy dưới runtime Electron).
- **Dependencies**: `electron`, `electron-builder`, `react`, `vite`, `tailwindcss`, shadcn/ui, thư viện biểu đồ, parser TOML (cho config Codex). Phiên bản pin sau khi xác minh.
- **File ngoài repo của người dùng**: cấu hình MCP của Claude Code, Codex và Claude Desktop chỉ bị sửa khi người dùng bấm xác nhận, luôn có backup và rollback.
- **Dữ liệu**: dùng chung thư mục dữ liệu, database và keychain với bản CLI, nên người dùng đang dùng terminal chuyển sang app không mất cấu hình.
