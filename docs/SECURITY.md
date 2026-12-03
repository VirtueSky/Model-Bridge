# Bảo mật — ModelBridge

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
| Không hỗ trợ base URL tùy chỉnh cho provider (chống SSRF). Riêng test end-to-end có biến `MODELBRIDGE_TEST_<PROVIDER>_BASE_URL`, chỉ nhận URL `http://127.0.0.1`/`localhost` (không thể gửi key ra host khác); bản desktop đóng gói xóa các biến này | [`context.ts`](../apps/local-server/src/context.ts) `testProviderBaseUrl`, [`gui.ts`](../apps/desktop/src/main/gui.ts) | `apps/local-server/test/test-provider-url.test.ts` |

## Ứng dụng desktop (change `add-desktop-app`)

| Biện pháp | Cài đặt | Test |
|---|---|---|
| Cửa sổ dùng `sandbox`, `contextIsolation`, `nodeIntegration: false`, không `webview`; mọi permission request bị từ chối | [`window.ts`](../apps/desktop/src/main/window.ts), [`security.ts`](../apps/desktop/src/main/security.ts) `hardenSession` | `apps/desktop/e2e/security.spec.ts`: *window uses sandbox…* |
| Renderer chỉ tải từ `app://bundle` (custom protocol, chống path traversal) với CSP chặt (`default-src 'none'; script-src 'self'`, không inline script, không eval) | `security.ts` `registerAppProtocol`, `PROD_CSP` | `security.spec.ts`: *CSP header…*, *app:// refuses path traversal* |
| Chặn điều hướng và `window.open`; liên kết ngoài chỉ mở bằng trình duyệt mặc định khi là `https:` | `security.ts` `hardenWebContents`, [`security-url.ts`](../apps/desktop/src/main/security-url.ts) | `security.spec.ts`: *navigation… is blocked*, *window.open is denied* |
| IPC allowlist cố định: preload chỉ expose `invoke`/`on` cho kênh trong danh sách; main kiểm tra frame gửi thuộc `app://bundle`, parse request bằng Zod và lọc response bằng Zod (trường ngoài schema bị bỏ, nên key đầy đủ không thể lọt sang renderer) | [`channels.ts`](../apps/desktop/src/shared/channels.ts), [`ipc.ts`](../apps/desktop/src/shared/ipc.ts), [`router.ts`](../apps/desktop/src/main/ipc/router.ts), [`preload`](../apps/desktop/src/preload/index.ts) | `apps/desktop/test/ipc-router.test.ts`; `security.spec.ts`: *IPC works… rejects unknown channels* |
| Renderer không bao giờ nhận API key đầy đủ; token chỉ trả một lần khi tạo client thủ công (hoặc rotate client thủ công) | [`handlers/data.ts`](../apps/desktop/src/main/handlers/data.ts) | `apps/desktop/test/handlers.test.ts`: *never returns the full API key*; `e2e/ui.spec.ts` |
| Ảnh artifact chỉ phục vụ qua `mb-artifact://artifact/<id>`: tra metadata, đọc qua artifact store (realpath containment), lỗi không chứa đường dẫn; renderer không có `file://` | [`artifact-serve.ts`](../apps/desktop/src/main/artifact-serve.ts) | `handlers.test.ts`: *serves an existing artifact and refuses unknown ids or files outside…* |
| Electron fuses: `RunAsNode`, `EnableNodeOptionsEnvironmentVariable`, `EnableNodeCliInspectArguments` tắt; `OnlyLoadAppFromAsar` và `EmbeddedAsarIntegrityValidation` bật. CLI/bridge chạy bằng `ModelBridge --cli` nên không cần `ELECTRON_RUN_AS_NODE` | [`electron-builder.config.cjs`](../apps/desktop/electron-builder.config.cjs), [ADR 0005](ADR/0005-electron-runtime.md) | Spike ADR 0005 (fuse `RunAsNode` tắt có hiệu lực); kiểm tra thủ công bản `win-unpacked` ([BUILD_RELEASE.md](BUILD_RELEASE.md)) |
| Sửa cấu hình client chỉ sau khi người dùng xem preview (token che) và xác nhận; backup trước khi ghi (giữ 10 bản); ghi atomic; parse trước và sau, chỉ mục `modelbridge` được thay đổi; file hỏng thì không ghi | [`packages/client-integrations`](../packages/client-integrations/src/adapters.ts) | `packages/client-integrations/test/adapters.test.ts`, `util.test.ts`; `e2e/ui.spec.ts`: *one-click Codex connection…* |
| Lệnh của client (`claude`, `codex`) chạy bằng `execFile` với args mảng, không qua shell, có timeout; chỉ chạy file `.exe` thật (không spawn `.cmd`); output được che token trước khi log hay hiển thị | [`util.ts`](../packages/client-integrations/src/util.ts) `runCommand`, `findExecutable`, `sanitize` | `util.test.ts`: *passes arguments literally (no shell)…*, *sanitize*; `adapters.test.ts` (fake CLI ghi lại args) |
| Cấp tool tính phí (thủ công hoặc khi kết nối một chạm) phải xác nhận chi phí ở cả UI và main | `handlers/data.ts` `requirePaidConfirmation` | `handlers.test.ts`: *requires cost confirmation…*; `e2e/ui.spec.ts`: *granting a paid tool asks for cost confirmation* |

## Rủi ro đã biết và chấp nhận

- **Token nằm plaintext trong cấu hình client** (Claude Code `~/.claude.json`, Codex `config.toml`, Claude Desktop `claude_desktop_config.json`), kể cả khi ghi bằng kết nối một chạm. Đây là cơ chế mà client hỗ trợ. Token chỉ dùng được trên loopback, có thể rotate và revoke, và **không phải** provider key.
- **Backup cấu hình client** (`<thư mục dữ liệu>/integration-backups/`) là bản sao nguyên văn file của client, nên có thể chứa token ModelBridge cũ và secret của MCP server khác mà bạn tự cấu hình. Thư mục nằm trong vùng dữ liệu riêng của user; xóa thủ công nếu không cần.
- **Bản cài chưa ký số**: xem mục "Bản chưa ký" trong [BUILD_RELEASE.md](BUILD_RELEASE.md).
- **Hủy request với client đời 2025** là best-effort: nếu hai instance dùng chung một token và trùng JSON-RPC id thì có thể hủy nhầm. Khuyến nghị mỗi agent dùng một client.
- **macOS keychain** có thể hỏi lại quyền khi binary Node thay đổi.
- **Quyền file `control.json` trên Windows**: không có chmod; dựa vào ACL mặc định của `%APPDATA%` (riêng từng user).
- **`node:sqlite` vẫn là experimental** ([ADR 0004](ADR/0004-storage-and-credentials.md)).

## Báo cáo lỗ hổng

Đây là dự án local-first. Nếu phát hiện lỗ hổng, hãy báo riêng cho người bảo trì repo, không mở issue công khai.
