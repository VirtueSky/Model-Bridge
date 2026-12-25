# Kiến trúc — ModelBridge Local MCP Server

Tài liệu này mô tả phần **server headless** (change `add-local-mcp-server`). Ứng dụng desktop Electron thuộc change `add-desktop-app` và dùng lại toàn bộ các thành phần dưới đây. Provider dùng tài khoản Claude Code / Codex CLI và workspace cho `delegate_task` thuộc change `add-cli-account-providers` ([ADR 0007](ADR/0007-cli-account-providers.md)).

## Thành phần

```mermaid
flowchart TD
    CC[Claude Code / Codex] -- "HTTP + Bearer" --> HTTP
    CS[Client chỉ hỗ trợ stdio] -- stdio --> BR[modelbridge bridge] -- "HTTP + Bearer" --> HTTP
    CLI[modelbridge CLI] -- "/_control (admin secret)" --> HTTP
    CLI -- "đọc/ghi trực tiếp" --> DB
    subgraph local-server ["apps/local-server (1 process, 127.0.0.1)"]
      HTTP["http.ts: Host/Origin → body limit → bearer auth"] --> MCP["mcp.ts: createMcpHandler → Server cấp thấp"]
    end
    MCP --> TS
    subgraph core ["packages/core (không I/O)"]
      TS[ToolService] --> RM[RequestManager: limits, timeout, cancel, history]
      TS --> RT[ModelRouter] --> RG[ModelRegistry]
      TS --> PERM[permissions]
    end
    RT --> AD
    subgraph providers [packages/providers]
      AD[OpenAI / Anthropic adapters]
      CA["CLI adapters: claude-cli / codex-cli (profile theo phiên bản)"]
    end
    RT --> CA
    AD --> OAI[(OpenAI API)]
    AD --> ANT[(Anthropic API)]
    CA --> PROC["packages/proc: spawn không shell, prompt qua stdin, lọc env, kill cây tiến trình"]
    PROC -- "tiến trình con, không MCP" --> CCLI["claude -p / codex exec (đã đăng nhập)"]
    CCLI --> SUB[(Gói Claude / ChatGPT)]
    CCLI -. "cwd = workspace (delegate_task)" .-> WSF[(Thư mục workspace)]
    subgraph storage [packages/storage-local]
      DB[(SQLite node:sqlite, WAL)]
      KR[(OS keychain)]
      FS[(Thư mục artifact)]
      WS[(Bảng workspaces)]
    end
    TS --> WS
    RM --> DB
    TS --> FS
    AD -. API key .-> KR
```

| Package | Trách nhiệm | Phụ thuộc runtime |
|---|---|---|
| `packages/core` | Mã lỗi, redaction, kiểu miền, **ports**, schema tool (Zod), client/token, permission, registry, router, request manager, `ToolService` | `zod`, `node:crypto` (không có fs, sqlite, http, SDK) |
| `packages/providers` | Adapter OpenAI (Responses API, Images API) và Anthropic (Messages API); adapter CLI `claude-cli`, `codex-cli` (profile flag theo phiên bản, parse JSON/JSONL, trạng thái đăng nhập, file thay đổi qua `git status`); ánh xạ lỗi và usage | SDK `openai`, `@anthropic-ai/sdk`, `@modelbridge/proc` |
| `packages/proc` | Chạy tiến trình con: tìm executable (đường dẫn cấu hình → biến môi trường → `PATH`), `runStreaming` (argv mảng, không shell, prompt qua stdin, lọc env `CHILD_ENV_DENYLIST`, timeout, giới hạn output 8 MB, `killTree`) | `node:child_process` |
| `packages/storage-local` | SQLite (migration, repo), keychain, artifact file store, thư mục dữ liệu, workspace (`validateWorkspaceRoot`) | `node:sqlite`, `@napi-rs/keyring`, `node:fs` |
| `apps/local-server` | Composition root, HTTP, MCP handler, kênh điều khiển, lock, logger, stdio bridge, CLI | SDK MCP v2, `commander` |

Ranh giới `core` được giữ bằng test [`packages/core/test/boundaries.test.ts`](../packages/core/test/boundaries.test.ts) cùng luật ESLint `no-restricted-imports`.

## Luồng một tool call

1. **HTTP** ([`http.ts`](../apps/local-server/src/http.ts)): kiểm tra `Host` (chỉ chấp nhận loopback và đúng port, sai thì 403), `Origin` (403), giới hạn body (413), parse JSON, xác thực bearer qua `ClientService.authenticate` (401). Với `notifications/cancelled` từ client đời 2025, server ánh xạ sang request đang chạy.
2. **MCP** ([`mcp.ts`](../apps/local-server/src/mcp.ts)): `createMcpHandler` của SDK v2 gọi factory cho **từng request** (MCP 2026-07-28 là stateless; client 2025 dùng `legacy: 'stateless'`). Factory tạo `Server` cấp thấp với hai handler:
   - `tools/list`: lọc theo quyền đọc từ DB.
   - `tools/call`: chuyển cho `ToolService`.
3. **ToolService** ([`tools/service.ts`](../packages/core/src/tools/service.ts)) chạy trong `RequestManager.execute`:
   - trạng thái `pending → validating` (kiểm quyền, validate Zod) `→ authorized`;
   - router chọn model (không fallback);
   - `callProvider` chờ slot đồng thời, chuyển `running`, gọi adapter với `AbortSignal`;
   - kết thúc ở đúng một trong `completed | failed | cancelled | timed_out`, ghi lịch sử (metadata) và `usage_daily` trong cùng transaction.
   - với `ask_claude`, `ask_codex`, `delegate_task`: router chọn model mặc định theo scope provider (`claude-cli` / `codex-cli`); adapter CLI chạy CLI chính thức qua `packages/proc` trong một thư mục tạm rỗng (`ask`) hoặc trong workspace (`delegate_task`, chỉ ghi khi workspace đã bật ghi). Provider CLI có giới hạn đồng thời riêng (`cliConcurrency`) và timeout riêng cho `ask`/`delegate`.
4. Kết quả trả về là `structuredContent` (đã validate bằng output schema), một text JSON, và ảnh inline nếu file không vượt giới hạn.

## Dữ liệu

- Thư mục dữ liệu: `MODELBRIDGE_HOME`, mặc định `%APPDATA%\ModelBridge` (Windows), `~/Library/Application Support/ModelBridge` (macOS). Mặc định này trùng `userData` của Electron.
- `modelbridge.db` (SQLite WAL) gồm các bảng `settings`, `providers`, `models`, `model_defaults`, `clients`, `client_permissions`, `requests` (thêm `workspace_id`, `agent_mode`), `artifacts`, `usage_daily`, `model_prices`, `workspaces`, `provider_accounts`. Bảng `providers` có thêm `executable_path`, `cli_version`, `auth_status`, `auth_checked_at` cho provider CLI. Migration chỉ tiến lên ([`migrations.ts`](../packages/storage-local/src/migrations.ts)).
- Provider CLI không có credential trong ModelBridge: phiên đăng nhập do chính CLI quản lý, ModelBridge không đọc file đó.
- Mỗi provider có một hoặc nhiều tài khoản trong `provider_accounts`; `providers.active_account_id` chỉ tài khoản đang dùng và trạng thái của nó được chép sang `providers` để router dùng ([`accounts.ts`](../apps/local-server/src/accounts.ts)). Tài khoản CLI thêm vào có thư mục cấu hình riêng `cli-accounts/<provider>/<account>/`, truyền cho CLI qua `CLAUDE_CONFIG_DIR` / `CODEX_HOME`.
- API key nằm trong OS keychain (service `ModelBridge`, account `provider:<id>`, các key thêm vào là `provider:<id>:<account>`). DB chỉ lưu `credential_ref` và key đã che.
- Artifact được lưu tại `<output-dir>/<YYYY-MM-DD>/art_<ulid>.<ext>`; DB chỉ lưu đường dẫn tương đối.
- File runtime:
  - `server.lock`: single instance.
  - `control.json`: port, pid, admin secret sinh mới mỗi lần khởi động; bị xóa khi tắt.
  - `logs/`: log JSON xoay vòng, đã redaction.

CLI và server cùng ghi vào DB (WAL + `busy_timeout`). Server đọc quyền, model, default và settings từ DB ở **mỗi request**, nên thay đổi qua CLI có hiệu lực ngay mà không cần IPC. API key được cache trong bộ nhớ 30 giây; router kiểm tra `credential_ref` ở mỗi request.

## Vòng đời process

- `modelbridge serve`: chạy foreground, dừng bằng Ctrl+C.
- `modelbridge start`: spawn `serve` dạng detached (`windowsHide`), chờ health, kill đúng PID con nếu thất bại.
- `modelbridge stop`: gửi `POST /_control/shutdown` (không dùng signal, vì Windows không có SIGTERM graceful), rồi chờ process thoát.
- Shutdown: ngừng nhận request → chờ request đang chạy tối đa `shutdownDrainMs` → cancel phần còn lại → đóng MCP handler, HTTP, DB → xóa `control.json` và lock.

## Ranh giới cho Electron và cloud

- **Electron** (`add-desktop-app`): main process dùng lại `createAppContext` (cùng DB và keychain) cho UI; quản lý server qua `modelbridge serve` và `/_control/*`, giống CLI. Màn hình tài khoản và Workspaces dùng các kênh IPC `cli:*` và `workspaces:*` ([`handlers/accounts.ts`](../apps/desktop/src/main/handlers/accounts.ts)); nút đăng nhập mở terminal của OS chạy lệnh đăng nhập cố định ([`terminal.ts`](../apps/desktop/src/main/terminal.ts)).
- **Cloud** (sau này): `core` không phụ thuộc I/O nên có thể dùng lại với repo PostgreSQL, credential store từ xa và artifact store dạng object storage. Phần transport và xác thực phải thay bằng HTTPS cùng định danh nhiều người dùng.

## Quyết định liên quan

[ADR 0001](ADR/0001-mcp-sdk-and-transport.md) (SDK MCP v2, stateless) · [ADR 0002](ADR/0002-provider-apis.md) (API provider) · [ADR 0003](ADR/0003-client-auth.md) (cấu hình client) · [ADR 0004](ADR/0004-storage-and-credentials.md) (SQLite, keychain) · [ADR 0007](ADR/0007-cli-account-providers.md) (provider dùng tài khoản CLI, Draft).
