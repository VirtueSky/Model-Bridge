# ADR 0008 — Chuyển từ Electron + Node.js sang Tauri 2 + Rust

- **Trạng thái**: Accepted (2026-12-25). Thay thế [ADR 0005](0005-electron-runtime.md) và phần `node:sqlite` / `@napi-rs/keyring` của [ADR 0004](0004-storage-and-credentials.md).

## Bối cảnh

App được treo cả ngày để phục vụ MCP. Bản Electron tốn khoảng 225 MB RAM khi nằm dưới khay (đo trên Windows 11), trong khi riêng server chỉ cần khoảng 40 MB; file cài đặt nặng 117 MB.

## Quyết định

1. **Một tiến trình.** MCP server chạy ngay trong tiến trình của app. `ModelBridge --cli serve` vẫn chạy server riêng cho máy không có giao diện; app nhận ra và gắn vào server đó.
2. **Cửa sổ chỉ tồn tại khi đang mở.** Đóng cửa sổ là hủy hẳn WebView; khay và server ở lại.
3. **Lõi tách khỏi vỏ.** `crates/modelbridge` không phụ thuộc Tauri nên test được không cần màn hình. `apps/desktop/src-tauri` chỉ có cửa sổ, khay và tích hợp hệ điều hành.
4. **Tự viết lớp MCP HTTP.** Server stateless chỉ cần vài phương thức. Hành vi được đối chiếu với bản ghi từ server TypeScript cũ (cả hai đời giao thức 2025 và 2026-07-28), và test bằng SDK client chính thức.
5. **Giữ nguyên dữ liệu**: cùng thư mục, cùng schema SQLite (migration v1–v4 giống hệt), cùng tên mục trong kho bảo mật của hệ điều hành, cùng cú pháp `ModelBridge.exe --cli bridge` và thư mục cài trên Windows. Cấu hình client đã ghi trước đây vẫn dùng được.
6. **Cập nhật theo cách của [Haze](https://github.com/aprius/Haze)** (MIT): tải file chạy, đối chiếu SHA-256 do GitHub công bố, đổi tên file đang chạy, đặt file mới vào chỗ cũ rồi khởi động lại. Không chạy bộ cài.

## Hệ quả

- Trang web chỉ gọi được **một** lệnh Tauri (`ipc`); không có quyền file, shell hay tạo cửa sổ.
- Test giao diện điều khiển WebView2 qua cổng DevTools nên chỉ chạy trên Windows. macOS chỉ được biên dịch và chạy test không giao diện trên CI.
- Một request bị panic không làm sập app (`panic = "unwind"`, mỗi request một task).
