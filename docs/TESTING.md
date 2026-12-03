# Testing — ModelBridge Local MCP Server

## Cách chạy

```bash
pnpm install --frozen-lockfile
pnpm -r typecheck
pnpm lint
pnpm test                 # unit + integration; tự build apps/local-server trước (tests/global-setup.ts)
```

- **Provider mặc định là mock**: test không gọi mạng và không tốn phí. Adapter được test bằng HTTP giả lập ở mức `fetch` ([`providers/test/adapters.test.ts`](../packages/providers/test/adapters.test.ts)). Server được test bằng adapter giả ([`apps/local-server/test/helpers.ts`](../apps/local-server/test/helpers.ts)).
- **Keychain**: test của CLI và credential store ghi vào service riêng (`ModelBridge-test-*`, qua biến môi trường `MODELBRIDGE_KEYRING_SERVICE`) và dọn sạch sau khi chạy, nên **không chạm** vào key thật trong service `ModelBridge`.
- **Live smoke test** (gọi API thật) bị skip mặc định:

  ```bash
  # miễn phí: test connection + list models
  MODELBRIDGE_LIVE_TESTS=1 OPENAI_API_KEY=... ANTHROPIC_API_KEY=... pnpm test live
  # CÓ PHÍ (rất nhỏ): thêm một lần generate text
  MODELBRIDGE_LIVE_PAID=1 MODELBRIDGE_LIVE_OPENAI_TEXT_MODEL=<id> MODELBRIDGE_LIVE_ANTHROPIC_TEXT_MODEL=<id> ...
  ```
- **Thử tay với MCP Inspector, không tốn phí**: `pnpm build && node scripts/mock-server.mjs`. Script in ra URL và token, sau đó:

  ```bash
  npx @modelcontextprotocol/inspector --cli http://127.0.0.1:17990/mcp --header "Authorization: Bearer <token>" --method tools/list
  ```
- Cập nhật tài liệu contract sau khi đổi schema: `UPDATE_CONTRACTS=1 pnpm test contracts-doc`.

## Bố cục test

| Nhóm | File | Nội dung |
|---|---|---|
| Unit (core) | `packages/core/test/*.test.ts` | ranh giới import, lỗi, redaction, schema, token và quyền, registry và router, request manager (limit, timeout, cancel, race, retry, history, usage), tool handlers, đồng bộ tài liệu contract |
| Unit + integration (storage) | `packages/storage-local/test/*.test.ts` | migration (rollback, nâng cấp), repo, ghi đồng thời từ 3 process, keychain thật, artifact (traversal, junction, Unicode, ghi atomic), thư mục dữ liệu |
| Adapter | `packages/providers/test/adapters.test.ts` | OpenAI Responses/Images, Anthropic Messages, ánh xạ usage và lỗi, abort, lỗi kết nối |
| Integration (server) | `apps/local-server/test/server.test.ts` | HTTP thật trên loopback với MCP SDK client thật ở **cả era 2025 và 2026**: Host/Origin, 413, 401, quyền, 405, hủy request (cả hai đường), graceful shutdown, lock, log, kênh điều khiển |
| Integration (process) | `apps/local-server/test/bridge.test.ts`, `cli.test.ts` | spawn `dist/bin.js` thật: stdio bridge với `StdioClientTransport`, `start/status/stop`, các lệnh CLI, thu hồi quyền khi server đang chạy |
| Live | `packages/providers/test/live.test.ts` | skip mặc định (xem trên) |

## Kết quả thực tế

Ngày chạy: 2026-12-03, Windows 11 Pro x64, Node v22.22.1, pnpm 12.25.1.

| Kiểm tra | Kết quả |
|---|---|
| `pnpm install --frozen-lockfile` | Pass |
| `pnpm -r typecheck` | Pass (exit 0) |
| `pnpm lint` | Pass (0 lỗi) |
| `pnpm test` | **22 file pass, 1 skip; 169 test pass, 4 skip** (các test skip là live test) |
| MCP Inspector 2.17.0 CLI → HTTP + Bearer (`tools/list`, `tools/call generate_text`), provider mock | Pass |
| MCP Inspector 2.17.0 CLI → stdio `modelbridge bridge` (`tools/call generate_image`), provider mock | Pass: ảnh được ghi vào thư mục output |
| Thử tay `serve` → `curl /health` → `status` → `stop` | Pass |
| Quickstart README trên thư mục `MODELBRIDGE_HOME` mới (key giả, không gọi mạng) | Pass, xem mục dưới |

### Chưa kiểm thử / giới hạn

| Hạng mục | Trạng thái |
|---|---|
| macOS (ARM64/x64) | **Not tested**: không có thiết bị hoặc runner |
| Live API OpenAI/Anthropic | **Not tested**: chưa có API key được phép dùng, và có phát sinh phí |
| Claude Code / Codex kết nối thật tới ModelBridge (task 13.3) | **Not tested**: cần người dùng cho phép và có API key |
| SIGTERM graceful trên Windows | Không áp dụng: Windows không có SIGTERM graceful (`process.kill` là kill cứng). Graceful shutdown được test qua `close()` và `POST /_control/shutdown`, cũng là cơ chế mà `modelbridge stop` dùng |
| `modelbridge start` không hiện cửa sổ console trên Windows | Code dùng `windowsHide: true`; **cần người dùng xác nhận bằng mắt** (task 11.2) |
| Đổi output dir khi đã có artifact | Artifact cũ lưu đường dẫn tương đối theo output dir hiện tại; nếu đổi output dir thì artifact cũ không truy xuất được qua `get_artifact` (giới hạn đã biết) |
