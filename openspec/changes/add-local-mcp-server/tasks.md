# Tasks

## 1. Technical spike và quyết định (M0)

- [x] 1.1 Đọc tài liệu chính thức của SDK TypeScript MCP (bản hiện hành), xác minh API `McpServer`, Streamable HTTP server transport, `registerTool` với `outputSchema`, cancellation signal và `tools/list_changed`, rồi ghi kết quả và phiên bản pin vào `docs/ADR/0001-mcp-sdk-and-transport.md`
- [x] 1.2 Xác minh endpoint và tham số OpenAI (text, Images API: size/quality/output_format, mã lỗi quota/rate limit) cùng Anthropic Messages API, rồi ghi vào `docs/ADR/0002-provider-apis.md`, gồm danh sách họ model và ràng buộc tham số sẽ seed
- [x] 1.3 Xác minh cú pháp cấu hình MCP có bearer header/env của Claude Code và Codex (HTTP và stdio) theo tài liệu hiện hành, rồi ghi vào `docs/ADR/0003-client-auth.md`. Ghi rõ phần chưa xác minh được
- [x] 1.4 Viết PoC nhỏ ngoài workspace: `node:sqlite` (WAL, hai process cùng ghi) và `@napi-rs/keyring` (set/get/delete trên Windows), rồi ghi kết quả vào `docs/ADR/0004-storage-and-credentials.md`. Nếu PoC thất bại, cập nhật design.md trước khi tiếp tục

## 2. Workspace scaffolding

- [x] 2.1 Bật pnpm qua `corepack enable`, tạo `package.json` gốc, `pnpm-workspace.yaml`, `tsconfig.base.json` (strict, NodeNext), ESLint, Prettier, `.gitignore`, `.nvmrc` (Node 22). Xác minh `pnpm install --frozen-lockfile` chạy được
- [x] 2.2 Tạo các package `packages/core`, `packages/providers`, `packages/storage-local` và `apps/local-server`, có project references và Vitest workspace. Xác minh `pnpm -r typecheck` và `pnpm test` pass với một test mẫu mỗi package
- [x] 2.3 Thêm lint rule hoặc test bảo đảm `packages/core` không import `electron`, `node:sqlite`, `node:fs`, `openai`, `@anthropic-ai/sdk`. Xác minh bằng cách cố ý thêm import cấm và thấy test fail

## 3. Core: contracts, lỗi, redaction

- [x] 3.1 Định nghĩa trong `core` các mã lỗi chuẩn, `ModelBridgeError` (code, message, retryable, requestId) và `normalizeError()` cho `ProviderError`. Unit test ánh xạ 401/403/429/insufficient_quota/5xx/timeout/abort
- [x] 3.2 Implement `redact()` cho secret đã biết và các pattern `sk-`, `sk-ant-`, `mb_`, header Authorization. Unit test xác nhận chuỗi secret không còn trong output
- [x] 3.3 Định nghĩa các port (repos, `CredentialStore`, `ArtifactFileStore`, `Clock`, `IdGenerator`), `ProviderAdapter` và các capability interface `TextGenerator`, `ImageGenerator`. Xác minh typecheck pass
- [x] 3.4 Định nghĩa Zod input/output schema cho 6 tool theo spec `mcp-tools` (strict, giới hạn độ dài). Unit test cho input hợp lệ, trường lạ và vượt kích thước

## 4. Storage local

- [x] 4.1 Implement migration runner và migration v1 (settings, providers, models, clients, client_permissions, requests, artifacts) trên `node:sqlite` với WAL và busy_timeout. Integration test: DB mới lên v1, chạy lại không đổi, migration giả lập v2 giữ dữ liệu
- [x] 4.2 Implement các repo SQLite theo port. Integration test CRUD, gồm một test hai connection cùng ghi
- [x] 4.3 Implement `CredentialStore` bằng keyring (service `ModelBridge`) và in-memory fake cho test. Test: lỗi keyring dẫn tới lưu thất bại, không có fallback ghi đĩa
- [x] 4.4 Implement `ArtifactFileStore`: realpath containment, tên `art_<ulid>`, ghi tạm `wx` rồi rename, cleanup khi lỗi, kiểm tra magic bytes và kích thước. Test path traversal, symlink escape, ghi đồng thời, đường dẫn Unicode/khoảng trắng, file bị xóa thủ công
- [x] 4.5 Implement resolve thư mục dữ liệu (`MODELBRIDGE_HOME`, mặc định theo OS). Unit test cho từng platform

## 5. Client access và model registry (core)

- [x] 5.1 Implement token service: sinh token 32 byte CSPRNG, verifier SHA-256, verify constant-time, rotate và revoke. Unit test token cũ bị từ chối sau rotate
- [x] 5.2 Implement permission policy: quyền mặc định cho client mới chỉ gồm tool miễn phí, tool tắt toàn cục, kiểm tra theo client. Unit test cho các scenario của spec `client-access`
- [x] 5.3 Implement model registry service: thêm custom model, gán capability (từ chối `image-generation` cho Anthropic và `vision` cho mọi provider), bật/tắt, default theo capability (phải enabled), merge kết quả discovery (model mới ở trạng thái disabled), cache TTL. Unit test theo spec `model-registry`
- [x] 5.4 Implement model router theo 5 bước, không fallback. Unit test: model disabled, sai capability, provider không khớp model, registry rỗng, thiếu credential

## 6. Request manager

- [x] 6.1 Implement semaphore toàn cục và theo provider, queue có giới hạn, rate limiter token-bucket theo client. Unit test với fake clock cho queue đầy và client vượt rate
- [x] 6.2 Implement request execution: AbortController link cancel, timeout và shutdown; `settle()` một lần; retry chỉ lỗi trước khi gửi. Unit test race completion/cancel, timeout, cancel trong queue (provider không bị gọi), 5xx không retry
- [x] 6.3 Ghi history metadata-only qua `RequestRepo`, opt-in lưu nội dung có redaction, retention cleanup. Test history không chứa prompt/code khi chưa opt-in
- [x] 6.4 Ghi `NormalizedUsage` vào `requests` và upsert `usage_daily` trong cùng transaction khi request kết thúc (cả khi failed hoặc cancelled nếu có usage). Test: usage null khi provider không trả, ghi đúng `image_count`, retention xóa `requests` mà tổng `usage_daily` không đổi

## 7. Provider adapters

- [x] 7.1 Implement OpenAI adapter: `testConnection`, `listModels`, `validateModel`, text generation và image generation (truyền signal, `maxRetries: 0`, ném `ProviderError`, ánh xạ usage sang `NormalizedUsage`). Test với HTTP mock (không gọi mạng), gồm cả response có và không có usage
- [x] 7.2 Implement Anthropic adapter: `testConnection`, `listModels`, `validateModel`, text generation, ánh xạ usage (gồm cached input tokens nếu có). Test với HTTP mock
- [x] 7.3 Thêm live smoke test cho từng provider, chỉ chạy khi `MODELBRIDGE_LIVE_TESTS=1` và có key. Xác minh test bị skip mặc định trong `pnpm test`

## 8. Tool handlers (core)

- [x] 8.1 Implement `list_available_models` và `get_model_capabilities` (chỉ đọc registry, ràng buộc chưa xác minh trả `unknown`). Unit test
- [x] 8.2 Implement `generate_text` qua router và request manager, trả usage `null` khi provider không có. Unit test với fake adapter
- [x] 8.3 Implement `generate_image`: kiểm tra output dir trước khi gọi provider, validate tham số theo ràng buộc, lưu artifact, áp dụng giới hạn inline. Unit test, gồm trường hợp tham số sai và ảnh lớn
- [x] 8.4 Implement `review_code`: prompt cố định, bọc code như dữ liệu, parse findings bằng Zod, fallback `unstructured`. Unit test cho output JSON hợp lệ và không hợp lệ
- [x] 8.5 Implement `get_artifact` với kiểm tra owner (lỗi giống not-found) và trường hợp file mất. Unit test cross-client
- [x] 8.6 Viết `docs/MCP_CONTRACTS.md` mô tả 6 tool, schema, annotations và mã lỗi. Xác minh nội dung khớp schema bằng test snapshot sinh từ Zod

## 9. Local server: HTTP transport và auth

- [x] 9.1 Implement HTTP server bind `127.0.0.1` (từ chối host không phải loopback), báo `EADDRINUSE` rõ ràng, có `/health` tối thiểu. Integration test: health chỉ có `status`/`version`, port bận gây exit code khác 0
- [x] 9.2 Implement middleware Host/Origin, body limit (413) và bearer auth (401 `AUTH_REQUIRED`, không log token). Integration test cho các scenario security của spec `mcp-transport` và `client-access`
- [x] 9.3 Tích hợp `createMcpHandler` (stateless, `legacy: 'stateless'`) qua `toNodeHandler`: factory trả `Server` cấp thấp tự xử lý `tools/list` (lọc theo quyền) và `tools/call` (`PERMISSION_DENIED`, `INVALID_INPUT` chuẩn hóa). Integration test bằng MCP SDK client (era modern và legacy 2025): tools/list theo quyền, tools/call, tool không được phép ra `PERMISSION_DENIED`, DELETE ra 405, hai client xen kẽ
- [x] 9.4 Nối cancellation tới request manager: `ctx.mcpReq.signal` (client ngắt HTTP) và chặn `notifications/cancelled` của client legacy ánh xạ `(clientId, requestId)`. Integration test cả hai đường: cancel một call mock đang chạy dẫn tới history `cancelled`
- [x] 9.5 Implement graceful shutdown: ngừng nhận request, drain theo deadline rồi cancel, đóng handler và DB, xóa lock. Integration test với SIGTERM khi đang có request
- [x] 9.6 Implement single-instance lock (`server.lock`, phát hiện lock stale). Integration test: lần chạy thứ hai thất bại, lock stale được thu hồi
- [x] 9.7 Implement logger JSON ra stderr và file xoay vòng, đi qua `redact()`. Test log của một request lỗi không chứa key/token
- [x] 9.8 Implement kênh điều khiển `/_control/status` và `/_control/shutdown`: admin secret sinh mỗi lần khởi động, ghi `control.json` với quyền giới hạn, xóa khi tắt. Integration test: MCP token bị 401 trên `/_control`, shutdown qua control drain request rồi process thoát, `control.json` bị xóa

## 10. stdio bridge

- [x] 10.1 Implement bridge chuyển tiếp stdin/stdout sang Streamable HTTP local bằng `MODELBRIDGE_TOKEN`, log chỉ ra stderr, trả MCP error khi server không chạy. Integration test spawn bridge rồi initialize, tools/list, tools/call; xác minh stdout chỉ có JSON-RPC

## 11. CLI quản trị

- [x] 11.1 Dựng CLI `modelbridge` bằng commander với lệnh `serve` và `bridge` (in endpoint chỉ sau khi health OK). Xác minh thủ công `modelbridge serve` rồi `curl /health`
- [ ] 11.2 Implement `start` (spawn nền detached và windowsHide qua `process.execPath`, không dùng shell, chờ health, kill đúng PID con nếu thất bại), `stop` (qua kênh điều khiển, chờ process thoát) và `status` (health cộng control, dọn lock stale). Integration test: start → đóng process cha → status `running` → stop → status `stopped`; start khi port bận trả exit code khác 0 và không còn process nền; xác minh thủ công trên Windows là không hiện cửa sổ console
- [x] 11.3 Implement nhóm lệnh `provider` (set-key với input ẩn hoặc `--stdin`, remove, test, enable/disable, list masked). Test key không xuất hiện trong stdout/stderr
- [x] 11.4 Implement nhóm lệnh `model` (list, refresh, add, enable/disable, set-capabilities, set-default). Test với fake adapter
- [x] 11.5 Implement nhóm lệnh `client` (add in token một lần cùng hướng dẫn kết nối đã xác minh ở 1.3, list có lastSeenAt, grant/revoke có xác nhận chi phí, rotate, remove). Test grant tool tính phí yêu cầu xác nhận
- [x] 11.6 Implement nhóm lệnh `config` (get/set có validate: port, output dir tồn tại và ghi được, limits, timeout, retention, tool bật/tắt, opt-in nội dung có cảnh báo), cùng thông báo cần restart khi đổi port. Unit test validate
- [x] 11.7 Implement nhóm lệnh `history` và `artifact` (list, delete có xác nhận). Integration test: thu hồi quyền qua CLI khi server đang chạy làm call kế tiếp bị `PERMISSION_DENIED`

## 12. Tài liệu

- [x] 12.1 Viết `docs/ARCHITECTURE.md` (thành phần, ports, luồng request, ranh giới cho Electron/cloud) và `docs/SECURITY.md` (threat model loopback, auth, Host/Origin, redaction, artifact sandbox, quyền tool tính phí). Xác minh mỗi biện pháp trong SECURITY.md trỏ tới test tương ứng
- [x] 12.2 Viết `docs/TESTING.md` (cách chạy unit/integration, live smoke opt-in, ma trận OS có ghi *Not tested* khi chưa chạy) và cập nhật `README.md` với quickstart: cài, đặt key, thêm model, thêm client, `start`/`status`/`stop`, kết nối Claude Code/Codex. Xác minh bằng cách làm theo quickstart trên máy sạch (thư mục `MODELBRIDGE_HOME` mới)

## 13. Kiểm thử tích hợp end-to-end

- [x] 13.1 Chạy toàn bộ `pnpm -r typecheck && pnpm -r lint && pnpm test` trên Windows và ghi kết quả thực vào `docs/TESTING.md`
- [x] 13.2 Chạy MCP Inspector với server local (qua HTTP có bearer token và qua stdio bridge), xác minh discovery và call tool với provider mock, rồi ghi kết quả
- [ ] 13.3 (Cần người dùng cho phép vì có phí API) Smoke test thật: Claude Code gọi `generate_image` qua OpenAI và nhận artifact; Codex gọi `review_code` qua Anthropic. Ghi kết quả thực hoặc *Not tested* kèm lý do
