# Bảo mật — ModelBridge Local MCP Server

## Mô hình mối đe dọa

| Tác nhân | Khả năng | Ta bảo vệ gì |
|---|---|---|
| Trang web độc hại mở trong trình duyệt của người dùng | Gửi request tới `127.0.0.1`, thử DNS rebinding | API key, quyền gọi tool tính phí, file trên máy |
| Process khác trên cùng máy, chạy dưới **user khác** | Kết nối cổng loopback | Như trên |
| Thiết bị khác trong LAN | Quét cổng | Toàn bộ server |
| Nội dung độc hại trong prompt, code hoặc output của model (prompt injection) | Điều khiển agent và model | Quyền, cấu hình, filesystem |
| Agent hoặc client được cấp quyền nhưng hành xử sai | Gọi tool hợp lệ | Chi phí API, dữ liệu của client khác |

**Ngoài phạm vi**: malware chạy dưới **cùng user**. Nó có thể đọc keychain, `control.json` và cấu hình client, nên không có biện pháp ứng dụng nào ngăn được.

## Biện pháp và test kiểm chứng

| Biện pháp | Cài đặt | Test |
|---|---|---|
| Chỉ bind `127.0.0.1`; từ chối cấu hình host khác | [`server.ts`](../apps/local-server/src/server.ts) | `apps/local-server/test/server.test.ts`: *binds to 127.0.0.1…*, *refuses a non-loopback bind configuration* |
| Kiểm tra `Host` (chống DNS rebinding) và `Origin` (403) | [`http.ts`](../apps/local-server/src/http.ts) `checkHost`, `checkOrigin` | `server.test.ts`: *rejects foreign Host and Origin with 403…* |
| Giới hạn body (413, trước khi parse) | `http.ts` `readBody` | `server.test.ts`: *rejects oversized bodies with 413* |
| Bearer bắt buộc cho mọi request (401); không có chế độ chạy không xác thực | `http.ts`, [`clients.ts`](../packages/core/src/services/clients.ts) | `server.test.ts`: *requires a valid bearer token and never logs it*; `core/test/clients.test.ts` |
| Token 256 bit từ CSPRNG; chỉ lưu verifier SHA-256; so sánh constant-time; rotate và revoke có hiệu lực ngay | `clients.ts` | `clients.test.ts`: *rotation invalidates…*, *revocation rejects…*; `server.test.ts`: *interleaved clients and revocation* |
| Quyền tool theo client; client mới chỉ có tool miễn phí; cấp tool tính phí phải xác nhận | [`permissions.ts`](../packages/core/src/services/permissions.ts), `cli.ts` | `clients.test.ts` (permission policy); `server.test.ts` (*lists only permitted tools*); `cli.test.ts`: *requires confirmation before granting paid tools* |
| Kênh điều khiển dùng admin secret riêng mỗi lần khởi động; token MCP không dùng được | `http.ts` `handleControl`, [`runtime-files.ts`](../apps/local-server/src/runtime-files.ts) | `server.test.ts`: *9.8 control channel* |
| API key chỉ nằm trong OS keychain; không fallback ra đĩa; nhập ẩn hoặc qua stdin, không nhận qua tham số dòng lệnh | [`credentials.ts`](../packages/storage-local/src/credentials.ts), `cli.ts` | `storage-local/test/credentials.test.ts`; `cli.test.ts`: *stores the key… without printing it*, *never accepts the key as a command-line argument and does not echo it* |
| Redaction key và token trong log, lỗi, lịch sử, output CLI | [`redact.ts`](../packages/core/src/redact.ts), [`logger.ts`](../apps/local-server/src/logger.ts) | `core/test/redact.test.ts`; `server.test.ts`: *9.7 redacts API keys and tokens from log files*; `providers/test/adapters.test.ts` (lỗi 401 chứa key) |
| Lỗi trả client không có stack trace hay message gốc của exception lạ | [`errors.ts`](../packages/core/src/errors.ts) `normalizeError` | `core/test/errors.test.ts`: *never leaks messages of unknown errors*; `request-manager.test.ts` |
| Không lưu prompt, code hay response mặc định; muốn lưu phải opt-in có cảnh báo và vẫn được redaction | [`request-manager.ts`](../packages/core/src/services/request-manager.ts) | `request-manager.test.ts`: *stores redacted content only when opted in*; `cli.test.ts`: *warns and requires confirmation before storing content* |
| Artifact chỉ ghi trong thư mục được cấp quyền: realpath containment, chặn junction/symlink, tên do hệ thống sinh, ghi atomic không ghi đè, kiểm tra magic bytes và kích thước | [`artifact-files.ts`](../packages/storage-local/src/artifact-files.ts) | `storage-local/test/artifact-files.test.ts` |
| `get_artifact` chỉ nhận id, không nhận đường dẫn; artifact của client khác báo giống "không tồn tại" | [`tools/service.ts`](../packages/core/src/tools/service.ts) | `core/test/tools.test.ts`: *hides other clients artifacts*, *rejects arbitrary paths* |
| Không có tool shell, fetch URL hay đọc file; input schema strict (từ chối trường lạ) | [`tools/schemas.ts`](../packages/core/src/tools/schemas.ts) | `core/test/schemas.test.ts`: *exposes no field for shell, URL fetching or file paths*, *rejects unknown fields* |
| Prompt injection trong `review_code`: code được bọc làm dữ liệu, delimiter đóng bị vô hiệu hóa; output của model không bao giờ thay đổi quyền hay cấu hình | [`tools/review.ts`](../packages/core/src/tools/review.ts) | `tools.test.ts`: *neutralises attempts to close the code block* |
| Rate limit theo client, concurrency, hàng đợi có giới hạn, timeout | [`limits.ts`](../packages/core/src/services/limits.ts) | `request-manager.test.ts` |
| Không tự retry generation tính phí (5xx, timeout); SDK provider chạy với `maxRetries: 0` | `request-manager.ts`, adapters | `request-manager.test.ts`: *does not retry provider errors after the request was sent* |
| Spawn process không qua shell (`start` dùng `process.execPath` với args tường minh) | `cli.ts` | `cli.test.ts`: *11.2* |
| Không hỗ trợ base URL tùy chỉnh cho provider (chống SSRF) | adapters (`baseURL` chỉ dùng trong test) | (review code) |

## Rủi ro đã biết và chấp nhận

- **Token nằm plaintext trong cấu hình client** (Claude Code `~/.claude.json`, Codex `config.toml`). Đây là cơ chế mà client hỗ trợ. Token chỉ dùng được trên loopback, có thể rotate và revoke, và **không phải** provider key.
- **Hủy request với client đời 2025** là best-effort: nếu hai instance dùng chung một token và trùng JSON-RPC id thì có thể hủy nhầm. Khuyến nghị mỗi agent dùng một client.
- **macOS keychain** có thể hỏi lại quyền khi binary Node thay đổi.
- **Quyền file `control.json` trên Windows**: không có chmod; dựa vào ACL mặc định của `%APPDATA%` (riêng từng user).
- **`node:sqlite` vẫn là experimental** ([ADR 0004](ADR/0004-storage-and-credentials.md)).

## Báo cáo lỗ hổng

Đây là dự án local-first. Nếu phát hiện lỗ hổng, hãy báo riêng cho người bảo trì repo, không mở issue công khai.
