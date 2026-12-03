# Testing — ModelBridge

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
| Unit (client integrations) | `packages/client-integrations/test/*.test.ts` | backup (giữ 10 bản), ghi atomic, `execFile` không shell và có timeout, che token; adapter Claude Code/Codex chạy với **CLI giả** (bản copy của node ghi lại argv), sửa khối TOML của Codex với fixture có 3 MCP server, comment và file hỏng; merge JSON Claude Desktop |
| Unit + integration (desktop main) | `apps/desktop/test/*.test.ts` | IPC contract và router, ServerSupervisor với **process server thật** (attach, crash loop, port bận, kill khi quá deadline), handler IPC trên DB thật, tổng hợp usage và chi phí micro-USD, chế độ `--cli` của Electron thật |
| End-to-end (Electron) | `apps/desktop/e2e/*.spec.ts` (`pnpm --filter desktop test:e2e`) | Playwright điều khiển app Electron thật với provider OpenAI giả trên loopback: bảo mật cửa sổ, tray/close-to-tray, single instance, Quit theo ownership, reload renderer, điều hướng bàn phím, wizard, usage live và CSV, settings, kết nối một chạm. Thư mục dữ liệu, keychain service và home của client đều là bản sandbox |
| Migration v2 | `apps/local-server/test/db-v2-compat.test.ts` | DB v1 có dữ liệu → v2 không mất gì; CLI chạy trên DB v2; code chỉ biết v1 vẫn đọc/ghi DB v2 |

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

### Ứng dụng desktop (change `add-desktop-app`)

Ngày chạy: 2026-12-03, Windows 11 Pro x64, Node v22.22.1, Electron 45.5.0.

| Kiểm tra | Kết quả |
|---|---|
| `pnpm lint`, `pnpm -r typecheck` | Pass |
| `pnpm test` (toàn repo, gồm desktop) | **32 file pass, 1 skip; 235 test pass, 4 skip** (skip là live test) |
| `pnpm --filter desktop test:e2e` | **21/21 pass** |
| `electron-builder --win` → `ModelBridge-Setup-0.1.0-win-x64.exe` | Build được (≈123 MB). Keyring `.node` nằm trong `app.asar.unpacked`; fuses và asar integrity được áp dụng |
| Bản `win-unpacked` chạy với `PATH` **không có Node.js** (`C:WindowsSystem32;C:Windows`) | Pass: `--cli status`; `provider set-key --stdin` (keychain); `start` qua shim `modelbridge.cmd`; `status --json`; `client add`; `--cli bridge` initialize + `tools/list` (stdout chỉ JSON-RPC, stderr sạch); `stop`. App GUI mở cửa sổ, tự spawn server và báo `running` |

### Chưa kiểm thử / giới hạn

| Hạng mục | Trạng thái |
|---|---|
| macOS (ARM64/x64) | **Not tested**: không có thiết bị. Workflow CI có job macOS nhưng **chưa chạy** (chưa push/PR) |
| Cài installer NSIS trên máy Windows **sạch** (không Node.js) và gỡ cài đặt | **Not tested**: chưa có máy sạch; mới kiểm tra bản `win-unpacked` với PATH không có Node.js (xem trên). Hỏi PATH, gỡ PATH và `--cli stop` khi uninstall chưa được chạy thật |
| Kết nối một chạm với Claude Code / Codex **thật** (task 7.6) | **Not tested**: sẽ sửa cấu hình MCP thật của người dùng nên cần người dùng cho phép. Đã test bằng CLI giả và home sandbox |
| Claude Desktop (thử nghiệm) | **Not tested** với app thật. Chưa xác minh bản MSIX có spawn được `ModelBridge.exe` hay không |
| Smoke test end-to-end trên Windows 11 sạch với `generate_image` thật (task 9.1) | **Not tested**: cần máy sạch và API key có phí |
| Lời nhắc tương tác (nhập key ẩn, xác nhận y/N) của lệnh `modelbridge` **đi kèm app** | Không hỗ trợ trong console vì stdin của Electron main hạn chế; dùng `--stdin`/`--yes` hoặc giao diện app |
| Live API OpenAI/Anthropic | **Not tested**: chưa có API key được phép dùng, và có phát sinh phí |
| Claude Code / Codex kết nối thật tới ModelBridge (task 13.3) | **Not tested**: cần người dùng cho phép và có API key |
| SIGTERM graceful trên Windows | Không áp dụng: Windows không có SIGTERM graceful (`process.kill` là kill cứng). Graceful shutdown được test qua `close()` và `POST /_control/shutdown`, cũng là cơ chế mà `modelbridge stop` dùng |
| `modelbridge start` không hiện cửa sổ console trên Windows | Code dùng `windowsHide: true`; **cần người dùng xác nhận bằng mắt** (task 11.2) |
| Đổi output dir khi đã có artifact | Artifact cũ lưu đường dẫn tương đối theo output dir hiện tại; nếu đổi output dir thì artifact cũ không truy xuất được qua `get_artifact` (giới hạn đã biết) |
