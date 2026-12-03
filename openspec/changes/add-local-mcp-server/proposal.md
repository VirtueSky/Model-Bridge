# Proposal

## Why

Người dùng Claude Code và Codex hiện chưa có cách chính thức, an toàn và chạy local để gọi model của nhà cung cấp khác (OpenAI Image/Text, Anthropic Claude) bằng API Key của chính họ. Repo đã có tài liệu thiết kế ([docs/ModelBridge_Local_System_Design.md](../../../docs/ModelBridge_Local_System_Design.md)) nhưng chưa có code. Change này dựng **MCP Server local chạy headless (không cần Electron)**. Đây là lõi của sản phẩm và là vertical slice đầu tiên có thể chạy thật (milestone M0–M3, cùng phần server của M5 trong tài liệu thiết kế).

## What Changes

- Tạo pnpm workspace TypeScript strict, gồm MCP core độc lập với Electron, provider adapters, storage local và app `local-server`.
- MCP Server dùng Streamable HTTP theo SDK MCP chính thức tại `http://127.0.0.1:17890/mcp` (cấu hình được port). Server chỉ bind loopback, validate Host/Origin và bắt buộc xác thực bằng Local Access Token.
- Có stdio bridge để các client chỉ hỗ trợ stdio có thể spawn. Bridge chuyển tiếp message tới server HTTP local và không ghi log ra stdout.
- Quản lý client local: tạo, rotate và revoke token bằng CSPRNG, chỉ lưu verifier (hash). Mỗi client có danh sách tool được phép riêng.
- Lưu Provider API Key (OpenAI, Anthropic) trong OS credential store (Windows Credential Manager / macOS Keychain). Không lưu plaintext và không có fallback không an toàn.
- Model registry gồm model ID, capability, enabled, default theo capability và thời điểm kiểm tra. Hỗ trợ refresh từ API list models và nhập custom model ID. Không hardcode model ID.
- Model router resolve provider/model, kiểm tra enabled, credential, capability và quyền. Router không tự fallback sang provider khác.
- 6 MCP tool MVP: `list_available_models`, `get_model_capabilities`, `generate_text`, `generate_image`, `review_code`, `get_artifact`.
- Request lifecycle: request ID, concurrency limit toàn server và theo provider, queue có giới hạn, timeout, cancellation qua AbortSignal, chuẩn hóa mã lỗi, lịch sử request chỉ lưu metadata.
- Artifact store ghi file atomic vào thư mục output được cấp quyền. Có chống path traversal/symlink và kiểm tra quyền theo client khi truy xuất.
- SQLite local có migration versioned cho settings, providers, models, clients, requests và artifacts.
- CLI quản trị `modelbridge` (thay cho UI trong change này) để nhập key, test connection, quản lý model và client, cấu hình, chạy server và chạy stdio bridge.
- **Chạy ngầm từ terminal**: `modelbridge start` chạy server nền tách khỏi terminal, `modelbridge stop` dừng an toàn, `modelbridge status` xem trạng thái. Ngoài ra còn chạy foreground bằng `modelbridge serve`.
- **Kênh điều khiển local** có xác thực (status, graceful stop), để CLI và app desktop ở change sau cùng quản lý một server mà không phải kill process.
- **Ghi usage token chuẩn hóa** cho mỗi request (input/output tokens, số ảnh), làm dữ liệu nguồn cho dashboard token usage ở change UI.
- Tài liệu: `docs/ARCHITECTURE.md`, `docs/MCP_CONTRACTS.md`, `docs/SECURITY.md`, `docs/TESTING.md`, `docs/ADR/` và hướng dẫn kết nối Claude Code / Codex.

**Ngoài phạm vi change này**:
- Đã có change kế tiếp `add-desktop-app`: Electron desktop app, tray, UI quản lý, dashboard token usage, kết nối MCP một chạm (auto-configure client) và installer.
- Đề xuất thành change riêng sau này: code signing/notarization, Gemini/Ollama, `edit_image`/`analyze_image`, cloud mode.

## Capabilities

### New Capabilities
- `mcp-transport`: Streamable HTTP endpoint trên loopback, kiểm tra Host/Origin, xử lý stateless theo request (MCP 2026-07-28 và client 2025), health endpoint tối thiểu, xử lý xung đột port, graceful shutdown và stdio bridge.
- `client-access`: Danh tính client local, Local Access Token (tạo/rotate/revoke, lưu verifier), xác thực bearer mọi request và phân quyền tool theo client.
- `provider-credentials`: Lưu, thay thế, thu hồi và test Provider API Key qua OS credential store, đồng thời bảo đảm secret không bị lộ.
- `model-registry`: Đăng ký model, capability, default theo capability, discovery có cache, custom model ID và quy tắc routing.
- `mcp-tools`: Contract (input/output schema, annotations, hành vi) của 6 tool MVP.
- `request-lifecycle`: Trạng thái request, concurrency, queue, timeout, cancellation, retry policy, mã lỗi chuẩn hóa và lịch sử request.
- `artifact-store`: Ghi và đọc artifact trong thư mục được cấp quyền, đặt tên unique, ghi atomic, chống traversal và kiểm soát quyền theo client.
- `server-admin-cli`: CLI quản trị local cho cấu hình, credential, model, client, lịch sử, chạy server (foreground hoặc nền), kênh điều khiển và stdio bridge.

### Modified Capabilities
(Không có. Repo chưa có spec nào.)

## Impact

- **Code mới**: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `packages/core`, `packages/providers`, `packages/storage-local`, `apps/local-server`, `tests/`.
- **Dependencies**: SDK MCP TypeScript chính thức, `zod`, SDK OpenAI và Anthropic chính thức, thư viện OS keychain (ví dụ `@napi-rs/keyring`), SQLite (`node:sqlite` hoặc `better-sqlite3`, chốt ở spike), `vitest`. Phiên bản được pin sau khi xác minh tài liệu chính thức.
- **Runtime**: Node.js LTS (≥ 22). Người dùng change này cần cài Node.js. Bản đóng gói không cần Node sẽ thuộc change Electron/packaging.
- **External**: Gọi OpenAI/Anthropic API bằng key của người dùng (có phát sinh phí). Test mặc định dùng mock, live smoke test chỉ chạy khi người dùng cho phép.
- **Client config**: Change này chỉ cung cấp hướng dẫn và lệnh để người dùng tự chạy, không tự sửa config của Claude Code/Codex. Kết nối một chạm thuộc change `add-desktop-app`.
