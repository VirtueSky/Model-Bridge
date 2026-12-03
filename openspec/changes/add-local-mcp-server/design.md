# Design

## Context

- Repo greenfield: chỉ có `README.md`, `LICENSE` và [docs/ModelBridge_Local_System_Design.md](../../../docs/ModelBridge_Local_System_Design.md), chưa có code hay spec. Xem proposal.md (Why) cho động cơ.
- Change này chỉ dựng **server headless**. Electron (safeStorage, tray, UI) để sang change sau. Thiết kế vì vậy phải bảo đảm khi Electron xuất hiện, nó dùng lại core và storage mà không cần viết lại.
- Môi trường dev đã quan sát: Windows 11, Node v22.22.1, npm 10.9, chưa có pnpm (dùng `corepack enable`). macOS chưa có máy test nên cần ghi rõ *Not tested* nếu chưa chạy.
- Tài liệu thiết kế yêu cầu xác minh SDK, API và cú pháp client theo tài liệu chính thức trước khi viết code (M0). Mọi phiên bản thư viện và cú pháp lệnh client dưới đây là **đề xuất cần xác minh** ở nhóm task 1.

## Goals / Non-Goals

**Goals:**
- `packages/core` không import Electron, SQLite, `fs` hay SDK provider. Mọi I/O đi qua port interface để test thuần bằng Vitest và tái dùng cho Electron hoặc cloud sau này.
- Một tiến trình server duy nhất phục vụ HTTP. stdio bridge là tiến trình mỏng chỉ chuyển tiếp, không chứa business logic.
- Test mặc định dùng mock provider. Live smoke test tách riêng và chỉ chạy khi người dùng bật bằng biến môi trường.

**Non-Goals:**
- Không đăng ký OS service (Windows Service/launchd) và không tự khởi động cùng máy. `modelbridge start` chỉ chạy nền trong phiên đăng nhập. Tự khởi động khi login thuộc change `add-desktop-app`.
- Không đóng gói binary không cần Node. Không hỗ trợ custom base URL cho provider.
- Không tính chi phí theo bảng giá ở change này. Server chỉ ghi usage provider trả về; ước tính chi phí thuộc dashboard ở `add-desktop-app`.

## Decisions

### D1. Cấu trúc workspace

```text
package.json, pnpm-workspace.yaml, tsconfig.base.json, vitest.workspace.ts
packages/
  core/            # contracts (Zod), errors, ports, model-router, tools, request-manager, permissions
  providers/       # src/openai, src/anthropic: implements ProviderAdapter + capability interfaces
  storage-local/   # SQLite repos + migrations, keychain credential store, filesystem artifact store
apps/
  local-server/    # HTTP (MCP transport, auth, host/origin), stdio bridge, CLI `modelbridge`
tests/integration/ # MCP end-to-end qua HTTP với provider mock
docs/              # ARCHITECTURE, MCP_CONTRACTS, SECURITY, TESTING, ADR/
```

Tài liệu gốc đề xuất khoảng 10 package. Change này gộp lại còn 4 vì tài liệu cũng nói "không tạo package rỗng, chỉ tách khi có trách nhiệm rõ". `contracts`, `model-router`, `tools`, `security` hiện đều là logic thuần, cùng vòng đời nên nằm chung `core` theo thư mục con. Khi cần, tách sau rất rẻ vì ranh giới đã là thư mục.

### D2. Ports (dependency injection)

`core` định nghĩa các interface: `SettingsRepo`, `ProviderRepo`, `ModelRepo`, `ClientRepo`, `RequestRepo`, `ArtifactRepo`, `CredentialStore`, `ArtifactFileStore`, `Clock`, `IdGenerator`, `ProviderAdapter` (`testConnection`, `listModels`, `validateModel`) và các capability interface riêng (`TextGenerator`, `ImageGenerator`). Adapter Anthropic chỉ implement `TextGenerator`, nên router kiểm tra capability qua sự tồn tại của interface chứ không ép mọi provider phải có mọi method. `apps/local-server` là composition root duy nhất, nơi nối các implementation lại với nhau.

### D3. MCP SDK và transport (cập nhật theo ADR 0001)
- Dùng SDK v2: `@modelcontextprotocol/server@2.4.0` và `@modelcontextprotocol/node@2.1.2` (`@modelcontextprotocol/client@2.4.0` cho bridge và test), Zod 4 qua `zod/v4`. SDK v2 cài đặt MCP 2026-07-28: **không có session HTTP**.
- `createMcpHandler(factory, { legacy: "stateless" })` và `toNodeHandler` trên `node:http`. Factory chạy **mỗi request**, nhận `authInfo` (gồm clientId và danh sách quyền do lớp auth của ta đặt qua `req.auth`). Client 2025 nhận `InitializeResult` không có session ID; `DELETE`/`GET` trả 405 (hành vi SDK).
- **Factory trả về `Server` cấp thấp** (API công khai của SDK) với capability `tools`, và tự đăng ký hai handler qua `setRequestHandler`:
  - `tools/list`: chỉ trả các tool đang bật và client được phép. JSON Schema sinh bằng `z.toJSONSchema` từ schema Zod trong `core`.
  - `tools/call`: kiểm quyền, trả tool error `PERMISSION_DENIED` khi không có quyền; validate bằng Zod, trả tool error `INVALID_INPUT` khi sai input; gọi handler của `core`; validate output.
  - Lý do không dùng `McpServer.registerTool`: khi validate thất bại, nó ném chuỗi `Input validation error` thay vì mã chuẩn, và lỗi tool bị disable lại là lỗi protocol `-32602`. Tự xử lý giúp đúng spec mà không phải đụng vào nội bộ SDK.
- Vì quyền đọc từ DB mỗi request, discovery luôn đúng. Không cần `list_changed`.
- Lớp HTTP của ta chạy theo thứ tự trước SDK: route (`/health`, `/_control/*`, `/mcp`) → Host allowlist (403, tự làm vì helper SDK trả 400) → Origin allowlist (403) → giới hạn body (413) → đọc body (JSON) → bearer auth (401) → chặn `notifications/cancelled` của era legacy (xem D7) → `toNodeHandler(handler)(req, res, parsedBody)`.
- Trạng thái theo request (đang chạy, AbortController) do request manager giữ. SDK không giữ gì giữa các request.
- Alternative bị loại: giữ session bằng `NodeStreamableHTTPServerTransport` (wiring 2025). Cách này đi ngược spec hiện hành và phức tạp hơn mà không có lợi ích cho server loopback.

### D4. Authentication
- Token dạng `mb_<base64url(32 bytes)>`. Verifier là `SHA-256(token)` lưu trong DB. Token có entropy 256 bit nên không cần KDF chậm, và so sánh bằng `crypto.timingSafeEqual` trên digest. Trường `token_prefix` (8 ký tự đầu) được lưu để hiển thị và tra cứu nhanh.
- HTTP dùng header `Authorization: Bearer`. Cấu hình client đề xuất (cần xác minh ở M0):
  - Claude Code: `claude mcp add --transport http modelbridge http://127.0.0.1:17890/mcp --header "Authorization: Bearer ${MODELBRIDGE_TOKEN}"`, hoặc dạng stdio.
  - Codex: `[mcp_servers.modelbridge]` với `url` và `bearer_token_env_var = "MODELBRIDGE_TOKEN"`, hoặc stdio.
- stdio bridge đọc token từ env `MODELBRIDGE_TOKEN`. Đây là Local Access Token, không phải Provider Key, nên được phép nằm trong config client theo tài liệu gốc. Bridge không bao giờ đọc keychain provider.
- Alternative: OAuth theo MCP authorization spec. Bị hoãn vì quá nặng cho loopback MVP và mức hỗ trợ ở client không đồng đều.

### D5. Credential store
- Dùng `@napi-rs/keyring` (prebuilt N-API, không cần node-gyp, hỗ trợ Windows Credential Manager và macOS Keychain). Service `ModelBridge`, account `provider:<id>`. `keytar` bị loại vì đã archived.
- Khi chuyển sang Electron, có thể giữ keyring (cùng service name nên dữ liệu liên thông) hoặc thay bằng safeStorage sau port `CredentialStore`. Quyết định này để change Electron.
- Server đọc key qua `CredentialStore` khi cần gọi provider, cache trong bộ nhớ với TTL ngắn (ví dụ 30 giây) và xóa cache khi gặp `PROVIDER_AUTH_FAILED`. Nhờ vậy key thay đổi qua CLI có hiệu lực mà không cần restart, khớp spec.

### D6. SQLite
- Chọn `node:sqlite` (`DatabaseSync`) có sẵn trong Node ≥ 22.13: không có native module nên không có vấn đề ABI, và Electron 3x mang Node đủ mới. WAL mode và `busy_timeout` cho phép CLI và server cùng ghi.
- Rủi ro: API còn đánh dấu experimental. Tầng repo được bọc sau ports, nên nếu cần đổi sang `better-sqlite3` thì chỉ sửa `storage-local`. Cảnh báo ExperimentalWarning được chặn có chọn lọc (chỉ warning của sqlite) để không làm bẩn stderr của bridge.
- Bảng `schema_migrations(version)`. Migration là file TS đánh số, chạy trong transaction, chỉ tiến lên. Bảng: `settings`, `providers`, `models`, `clients`, `client_permissions`, `requests`, `artifacts`, `usage_daily`.
- Server đọc clients, permissions, models và settings từ DB ở mỗi request (local, rất rẻ). Đây là cơ chế "config apply without restart", tránh phải có IPC giữa CLI và server.

### D7. Request manager
- Semaphore toàn cục cộng semaphore theo provider, hàng đợi FIFO có giới hạn, và rate limiter token-bucket theo client trong bộ nhớ.
- Mỗi request có một `AbortController`. Controller này được link với: signal hủy của MCP (`ctx.mcpReq.signal`, bị abort khi client ngắt HTTP), tín hiệu từ `notifications/cancelled` (era legacy, map `(clientId, JSON-RPC id)` sang request đang chạy), timer timeout và tín hiệu shutdown. Hàm `settle()` dùng cờ một lần để chọn đúng một trạng thái cuối khi có race.
- Retry chỉ áp dụng khi lỗi xảy ra trước lúc gửi request (ECONNREFUSED, ENOTFOUND, lỗi DNS), tối đa 2 lần với backoff. Tắt retry nội bộ của SDK provider (`maxRetries: 0`) để kiểm soát hành vi tính phí.
- Error mapping nằm tập trung ở `core/errors`. Provider adapter ném `ProviderError{status, code, type}`, rồi `normalizeError()` ánh xạ ra mã chuẩn, chẳng hạn 401/403 → `PROVIDER_AUTH_FAILED`, 429 có `insufficient_quota` → `QUOTA_EXCEEDED`, 429 còn lại → `RATE_LIMITED`. Hàm `redact()` thay key và token đã biết, và chuỗi khớp pattern `sk-…`/`sk-ant-…`/`mb_…`, bằng `[REDACTED]`.
- **Usage**: mỗi adapter trả `NormalizedUsage { inputTokens, outputTokens, cachedInputTokens, imageCount, source }`, ánh xạ từ field usage thật của từng SDK. Field nào không có thì để `null`. Khi request kết thúc, request manager ghi usage vào `requests` và upsert bảng `usage_daily(day, provider_id, model_id, client_id, request_count, input_tokens, output_tokens, cached_input_tokens, image_count, unknown_usage_count)` trong cùng transaction. `day` tính theo giờ local của máy. Retention chỉ xóa `requests`, không đụng `usage_daily`. Bảng này là nguồn dữ liệu cho dashboard ở change `add-desktop-app`, nên UI không phải quét toàn bộ history.

### D8. Provider adapters
- Dùng SDK chính thức `openai` và `@anthropic-ai/sdk`, truyền `signal` vào mỗi call.
- OpenAI text dùng endpoint nào (Responses hay Chat Completions) và image dùng Images API với tham số nào sẽ được chốt ở spike theo tài liệu hiện hành. Ràng buộc tham số image (`size`, `quality`, `output_format`) lưu trong `models.constraints` (JSON). Ràng buộc gốc được seed theo *họ* model đã xác minh và người dùng có thể ghi đè. Nếu không biết thì để `unknown` và không validate cứng. Spec yêu cầu báo rõ trường hợp này.
- Anthropic: Messages API cho `generate_text` và `review_code`.
- `review_code` dùng system prompt cố định yêu cầu model trả JSON theo schema findings. Kết quả được parse bằng Zod, thất bại thì trả `parse_status: "unstructured"`. Code của người dùng được bọc trong delimiter và đánh dấu là dữ liệu, không phải chỉ dẫn.

### D9. Artifact store
- Lưu tại `<outputDir>/<YYYY-MM-DD>/<artifactId>.<ext>`, với `artifactId = art_<ulid>`. Quy trình ghi: tạo file tạm `.<id>.tmp` với flag `wx`, ghi, rồi `rename`. Trước khi ghi, gọi `realpath(outputDir)` và kiểm tra thư mục cha (sau realpath) vẫn nằm trong thư mục gốc.
- Ảnh từ provider (base64) được decode thành Buffer một lần, kiểm tra magic bytes (PNG/JPEG/WebP), rồi ghi. Base64 không bao giờ chạm tới DB.
- Khi artifact thuộc client khác, `get_artifact` trả cùng mã lỗi và thông báo như ID không tồn tại.

### D10. CLI
- Dùng `commander` (nhẹ, phổ biến). Input ẩn bằng `node:readline` tắt echo, hỗ trợ `--stdin`. Bin `modelbridge` có các nhóm lệnh: `serve`, `start`, `stop`, `status`, `bridge`, `provider`, `model`, `client`, `config`, `history`, `artifact`.
- Single instance: file lock `server.lock` (pid + port, mở với `wx`) trong thư mục dữ liệu, kèm kiểm tra stale qua `process.kill(pid, 0)`. Port conflict (`EADDRINUSE`) được báo lỗi riêng.

### D10a. Chạy nền và kênh điều khiển
- `start` spawn chính entrypoint server bằng `process.execPath` với args tường minh (không qua shell). Các option dùng: `detached: true`, `windowsHide: true`, stdio chuyển vào file log, rồi `unref()`. Sau đó CLI poll `/health` tới timeout. Nếu thất bại, CLI kill **đúng PID con vừa spawn** và in đường dẫn log.
- Kênh điều khiển dùng route `/_control/*` trên **cùng** HTTP server loopback (không mở thêm port), đi qua cùng lớp Host/Origin check. Mỗi lần server khởi động, nó sinh admin secret 32 byte và ghi file `control.json` (port, pid, secret, startedAt) vào thư mục dữ liệu, với quyền 0600 trên macOS và ACL chỉ user hiện tại trên Windows (thư mục `%APPDATA%` vốn đã riêng tư theo user). File bị xóa khi tắt server. Bearer auth của `/mcp` và `/_control` tách biệt hoàn toàn: verifier client không bao giờ khớp admin secret.
- Các route: `GET /_control/status` (pid, uptime, version, số request đang chạy) và `POST /_control/shutdown` (graceful, trả 202 rồi tiến hành shutdown). Electron ở change sau dùng đúng kênh này. Nhờ vậy server do terminal khởi động và server do app khởi động được quản lý như nhau.
- Lý do không dùng signal: Windows không có SIGTERM thật, vì `process.kill` trên Windows là kill cứng, nên không graceful được. Named pipe/Unix socket cũng là phương án hợp lệ nhưng phải xử lý khác nhau theo OS; HTTP loopback dùng lại hạ tầng sẵn có.
- Thư mục dữ liệu lấy từ env `MODELBRIDGE_HOME`, mặc định `%APPDATA%/ModelBridge` hoặc `~/Library/Application Support/ModelBridge`. Mặc định này trùng `userData` của Electron sau này, để dữ liệu liên thông.

### D11. Logging
- Logger JSON ghi ra stderr và file xoay vòng trong thư mục dữ liệu. Mọi output log đi qua `redact()`. Bridge chỉ ghi stderr.

## Risks / Trade-offs

- [SDK MCP thay đổi API] → Đã xác minh v2 ở spike (ADR 0001) và pin phiên bản. Mọi chỗ dùng SDK gom về `apps/local-server/src/mcp/`.
- [Cú pháp header/bearer của Claude Code/Codex khác giả định] → stdio bridge là đường dự phòng đã test. Lệnh hướng dẫn chỉ được ghi sau khi xác minh với client thật.
- [`node:sqlite` experimental] → Bọc sau ports. Có phương án dự phòng `better-sqlite3`, chi phí là xử lý native rebuild.
- [Keychain trên macOS hiện prompt quyền khi binary Node thay đổi] → Ghi vào docs. Chấp nhận cho bản CLI vì Electron có bản đã ký sau.
- [`notifications/cancelled` của client legacy có thể trùng request id khi hai instance dùng chung token] → Best-effort, giới hạn trong cùng client. Khuyến nghị mỗi instance một client.
- [Model trả review không đúng JSON] → Trả `unstructured` một cách trung thực, không bịa findings.
- [Không có macOS runner hoặc thiết bị] → Ghi *Not tested on macOS* trong TESTING.md cho tới khi chạy thật.
- [Tool tính phí bị gọi ngoài ý muốn] → Client mới mặc định chỉ có tool miễn phí. Cấp quyền tool tính phí phải xác nhận. Có rate limit và concurrency thấp.

## Migration Plan

Greenfield, không có dữ liệu cũ. Schema bắt đầu ở version 1. Change Electron sau này dùng cùng thư mục dữ liệu và migration runner. Rollback bằng cách gỡ package; dữ liệu trong thư mục ứng dụng và keychain được hướng dẫn xóa thủ công trong docs.

## Open Questions

- Model ID cụ thể nào được seed sẵn ràng buộc tham số image: quyết định trong spike theo tài liệu OpenAI hiện hành. Không ảnh hưởng spec vì registry không hardcode.
- Giá trị mặc định cụ thể của giới hạn (body size, inline image, rate limit, timeout theo tool): chốt sau khi đo. Đề xuất ban đầu: body 2 MB, inline 4 MB, 30 request/phút/client, timeout text 120 giây, image 300 giây.
