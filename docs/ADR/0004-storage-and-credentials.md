# ADR 0004 — SQLite và lưu credential

- **Trạng thái**: Accepted (spike 2026-12-03, Windows 11, Node v22.22.1)

## PoC

1. **`node:sqlite`** (`DatabaseSync`, SQLite 3.51.2):
   - `PRAGMA journal_mode=WAL` được bật thành công.
   - 2 process con, mỗi process ghi 500 dòng bằng `BEGIN IMMEDIATE` với `busy_timeout=5000`, cho tổng **1000/1000 dòng** và không có lỗi `SQLITE_BUSY`.
   - Node in ra `ExperimentalWarning: SQLite is an experimental feature`.
2. **`@napi-rs/keyring@2.1.2`**: `new Entry(service, account)`; các thao tác `setPassword`, `getPassword`, `deletePassword` chạy đúng trên Windows Credential Manager. Sau khi xóa, `getPassword()` trả `null` chứ không ném lỗi.

## Quyết định

1. Giữ `node:sqlite`, yêu cầu Node ≥ 22.13 (khai báo `engines`). Ghi luôn trong transaction `BEGIN IMMEDIATE` với `busy_timeout=5000`.
2. Chặn **riêng** `ExperimentalWarning` của SQLite (lọc theo message trong `process.on('warning')` cộng `process.removeAllListeners('warning')` ở entrypoint), để stderr của bridge và CLI sạch. Các warning khác vẫn in ra.
3. `CredentialStore` dùng `@napi-rs/keyring` với service `ModelBridge` và account `provider:<id>`. `null` được hiểu là chưa có key. Mọi exception (keychain bị khóa, không có backend) được ánh xạ thành lỗi lưu, **không** fallback ra đĩa.
4. macOS: chưa test (không có thiết bị).
