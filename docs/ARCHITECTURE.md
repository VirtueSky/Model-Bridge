# Kiến trúc — ModelBridge

Một file chạy (Rust + Tauri 2) gồm app desktop, MCP server, CLI và stdio bridge. Lý do chọn: [ADR 0008](ADR/0008-tauri-rust.md).

## Thành phần

```mermaid
flowchart TD
    CC[Claude Code / Codex] -- "HTTP + Bearer" --> HTTP
    CS[Client chỉ hỗ trợ stdio] -- stdio --> BR["ModelBridge --cli bridge"] -- "HTTP + Bearer" --> HTTP
    CLI["ModelBridge --cli …"] -- "/_control (admin secret)" --> HTTP
    CLI -- "đọc/ghi trực tiếp" --> DB
    subgraph app ["Tiến trình ModelBridge"]
      UI["Trang React trong WebView (chỉ khi cửa sổ mở)"] -- "một lệnh: ipc" --> IPC[desktop/ipc.rs]
      TRAY[Khay hệ thống] --> SUP[desktop/supervisor.rs]
      IPC --> SUP -- "bật / tắt" --> HTTP
      HTTP["server.rs: Host/Origin → bearer → body → MCP"] --> TS[tools.rs]
      TS --> RM["requests.rs: giới hạn, hàng đợi, timeout, hủy, lịch sử"]
      TS --> RT["registry.rs: chọn model"]
      IPC --> CORE[(core.rs)]
    end
    TS --> API[api_provider.rs] --> NET[(OpenAI / Anthropic API)]
    TS --> CP["cli_provider.rs + proc.rs"] -- "tiến trình con, prompt qua stdin" --> CCLI["claude -p / codex exec"]
    RM --> DB[(SQLite, WAL)]
    API -. API key .-> KR[(Kho bảo mật của HĐH)]
    TS --> FS[(Thư mục ảnh)]
```

| Nơi | Trách nhiệm |
|---|---|
| [`crates/modelbridge`](../crates/modelbridge/src/lib.rs) | Toàn bộ logic, không phụ thuộc cửa sổ hay Tauri: lưu trữ, tài khoản, provider, MCP server, CLI, bridge, và `desktop/` (xử lý cho giao diện, kết nối client, cập nhật) |
| [`apps/desktop/src-tauri`](../apps/desktop/src-tauri/src/app.rs) | Cửa sổ kính, khay, thông báo, hộp thoại, tự khởi động cùng máy |
| [`apps/desktop/src`](../apps/desktop/src/renderer/src/App.tsx) | Giao diện React; kiểu dữ liệu trao đổi nằm ở `src/shared/ipc.ts` |
| [`tests/contract`](../tests/contract/server.test.ts) | Test hộp đen trên file chạy thật, dùng MCP client chính thức |

## Luồng một tool call

1. **HTTP** ([`server.rs`](../crates/modelbridge/src/server.rs)): kiểm tra `Host` và `Origin` (403), giới hạn body (413), token (401). Hiểu cả giao thức MCP đời 2025 (trả SSE, header đi ngay) và 2026-07-28 (stateless, trả JSON).
2. **Tool** ([`tools.rs`](../crates/modelbridge/src/tools.rs)): kiểm quyền, kiểm tham số theo schema trong [`tools.json`](../crates/modelbridge/assets/tools.json) (cũng là nội dung `tools/list`), chọn model, không bao giờ tự đổi sang model, provider hay tài khoản khác.
3. **Vòng đời** ([`requests.rs`](../crates/modelbridge/src/requests.rs)): `pending → validating → authorized → running →` đúng một trong `completed | failed | cancelled | timed_out`; ghi lịch sử và `usage_daily` trong cùng transaction. Client ngắt kết nối thì lời gọi provider bị hủy và cây tiến trình CLI bị dừng.

## Dữ liệu

- Thư mục dữ liệu: `MODELBRIDGE_HOME`, mặc định `%APPDATA%\ModelBridge` (Windows), `~/Library/Application Support/ModelBridge` (macOS).
- `modelbridge.db` (SQLite WAL) gồm các bảng `settings`, `providers`, `models`, `model_defaults`, `clients`, `client_permissions`, `requests` (thêm `workspace_id`, `agent_mode`), `artifacts`, `usage_daily`, `model_prices`, `workspaces`, `provider_accounts`. Bảng `providers` có thêm `executable_path`, `cli_version`, `auth_status`, `auth_checked_at` cho provider CLI. Migration chỉ tiến lên ([`db.rs`](../crates/modelbridge/src/db.rs)).
- Provider CLI không có credential trong ModelBridge: phiên đăng nhập do chính CLI quản lý, ModelBridge không đọc file đó.
- Mỗi provider có một hoặc nhiều tài khoản trong `provider_accounts`; `providers.active_account_id` chỉ tài khoản đang dùng và trạng thái của nó được chép sang `providers` để router dùng ([`accounts.rs`](../crates/modelbridge/src/accounts.rs)). Tài khoản CLI thêm vào có thư mục cấu hình riêng `cli-accounts/<provider>/<account>/`, truyền cho CLI qua `CLAUDE_CONFIG_DIR` / `CODEX_HOME`.
- API key nằm trong OS keychain (service `ModelBridge`, account `provider:<id>`, các key thêm vào là `provider:<id>:<account>`). DB chỉ lưu `credential_ref` và key đã che.
- Artifact được lưu tại `<output-dir>/<YYYY-MM-DD>/art_<ulid>.<ext>`; DB chỉ lưu đường dẫn tương đối.
- File runtime:
  - `server.lock`: single instance.
  - `control.json`: port, pid, admin secret sinh mới mỗi lần khởi động; bị xóa khi tắt.
  - `logs/`: log JSON xoay vòng, đã redaction.

CLI và server cùng ghi vào DB (WAL + `busy_timeout`). Server đọc quyền, model, default và settings từ DB ở **mỗi request**, nên thay đổi qua CLI có hiệu lực ngay mà không cần IPC. API key được cache trong bộ nhớ 30 giây; router kiểm tra `credential_ref` ở mỗi request.

## Vòng đời tiến trình

- **App**: bật server trong chính nó nếu chọn "Tự bật server". Đóng cửa sổ thì WebView bị hủy, khay và server ở lại. "Thoát hẳn" dừng server của app; server khởi động từ terminal thì hỏi trước.
- **CLI**: `serve` chạy foreground, `start` chạy nền, `stop` gửi `POST /_control/shutdown` rồi chờ server đóng (app vẫn mở).
- Dừng: ngừng nhận request → chờ tối đa `shutdownDrainMs` → hủy phần còn lại → đóng HTTP → xóa `control.json` và lock.

## Quyết định liên quan

[ADR 0001](ADR/0001-mcp-sdk-and-transport.md) (SDK MCP v2, stateless) · [ADR 0002](ADR/0002-provider-apis.md) (API provider) · [ADR 0003](ADR/0003-client-auth.md) (cấu hình client) · [ADR 0004](ADR/0004-storage-and-credentials.md) (SQLite, keychain) · [ADR 0007](ADR/0007-cli-account-providers.md) (provider dùng tài khoản CLI, Draft). · [ADR 0008](ADR/0008-tauri-rust.md) (Tauri + Rust).
