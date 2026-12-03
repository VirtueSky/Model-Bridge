# Design

## Context

- Change này xây trên `add-local-mcp-server` (xem proposal.md, phần Why). Các thành phần dùng lại từ change đó:
  - `packages/core` và `packages/storage-local`: service, repo, keychain.
  - `apps/local-server`: server, CLI và bridge.
  - Kênh điều khiển `/_control/status|shutdown` cùng file `control.json` có admin secret.
  - File `server.lock` và bảng `usage_daily`.
  - Thư mục dữ liệu mặc định trùng `userData` của Electron.
- SQLite dùng `node:sqlite`, keychain dùng `@napi-rs/keyring` (N-API). Cả hai phải chạy được trong runtime Node của Electron. Điều này cần xác minh ở spike.
- Hiện chỉ có máy Windows để test. macOS phụ thuộc CI runner.

## Goals / Non-Goals

**Goals:**
- Không duplicate business logic: main process và CLI gọi cùng service trong `core`/`storage-local`. Renderer chỉ hiển thị.
- Server do app khởi động và server do terminal khởi động được quản lý qua cùng một cơ chế (kênh điều khiển).
- Sửa cấu hình client một cách có thể hoàn tác và không phá vỡ cấu hình khác.

**Non-Goals:**
- Không có Playground gọi model tính phí từ UI, không auto-update, không ký số.
- Không đẩy sự kiện realtime từ server (dùng polling DB local là đủ).
- Không hỗ trợ client ngoài Claude Code, Codex, Claude Desktop.

## Decisions

### D1. Cấu trúc
```text
apps/desktop/
  src/main/        # app lifecycle, tray, ServerSupervisor, IPC handlers, protocol mb-artifact://
  src/preload/     # contextBridge: window.modelbridge.invoke(channel, payload) + subscribe
  src/shared/      # IPC contract: Zod schema cho mọi channel (dùng chung main/preload/renderer)
  src/renderer/    # React + Vite + Tailwind + shadcn/ui, TanStack Query, i18n vi/en
packages/client-integrations/  # adapter cho claude-code, codex, claude-desktop
```
Build bằng `electron-vite` (một config cho main, preload và renderer) hoặc Vite cộng tsc, chốt ở spike. Packaging dùng electron-builder.

### D2. Một binary, chế độ `--cli`
- Entry của main kiểm tra `process.argv` ngay đầu. Nếu có `--cli`, nó chạy CLI của `apps/local-server` (`serve`, `start`, `stop`, `status`, `bridge`, ...) mà không tạo cửa sổ, không lấy single-instance lock và ẩn dock icon trên macOS.
- Server do app quản lý được spawn bằng `child_process.spawn(process.execPath, ['--cli', 'serve'], { windowsHide: true })`, không qua shell. Đây chính là đường mà `modelbridge start` dùng (khi start thì detached), nên chỉ có một code path.
- Nhờ cách này có thể **tắt fuse `RunAsNode`** của Electron (khuyến nghị hardening), vì không cần `ELECTRON_RUN_AS_NODE`.
- Shim cho terminal: Windows dùng `resources/bin/modelbridge.cmd` (gọi `ModelBridge.exe --cli %*`), macOS dùng `resources/bin/modelbridge` (shell script). Cấu hình client stdio **không** trỏ tới `.cmd` vì spawn `.cmd` cần shell. Thay vào đó cấu hình dùng thẳng `command = <ModelBridge.exe>` với `args = ["--cli", "bridge"]`.
- Các phương án bị loại:
  - `utilityProcess`: gọn hơn nhưng process chết theo app, nên không dùng được cho `modelbridge start` chạy độc lập.
  - Node SEA riêng: thêm khoảng 80 MB runtime và việc đóng gói native module trong SEA phức tạp.
- Rủi ro: binary GUI trên Windows không gắn console khi chạy trong terminal, nên output của shim `.cmd` có thể mất. Spike sẽ kiểm tra; nếu lỗi thì shim dùng `start /wait` hoặc một launcher console nhỏ. Với bridge, stdio là pipe nên không bị ảnh hưởng.

### D3. ServerSupervisor (main)
- Máy trạng thái `stopped | starting | running | stopping | error`. Khi app khởi động, nó đọc `control.json` rồi gọi `/_control/status`. Nếu server đang sống, app **gắn vào** server đó (`owner = external`). Nếu không, app spawn server (`owner = app`) khi người dùng bật tự khởi động hoặc bấm Start.
- `running` chỉ được đặt sau khi `/health` và `/_control/status` đều thành công.
- Restart policy: backoff 1s → 2s → 4s, tối đa 3 lần trong 60 giây (cấu hình được), áp dụng **chỉ** cho `owner = app`.
- Quit: với `owner = app`, gọi `POST /_control/shutdown`, chờ process thoát trước deadline, quá deadline thì `child.kill()` đúng child đó. Với `owner = external`, hỏi người dùng.
- `before-quit` được chặn tới khi supervisor xong việc, để không còn process mồ côi.

### D4. Truy cập dữ liệu từ main
Main process tạo các service `core` với repo từ `storage-local` trên cùng DB (WAL), giống CLI. Tác vụ DB đồng bộ của `node:sqlite` chạy trong main là chấp nhận được vì query nhỏ, có index và giới hạn kết quả. Query nặng (xuất CSV khoảng dài) chạy trong `worker_threads` để không block event loop. Thao tác cấu hình có hiệu lực ngay với server vì server đọc DB mỗi request (cơ chế của change 1).

### D5. IPC an toàn
- `src/shared/ipc.ts` định nghĩa `channel → {request: ZodSchema, response: ZodSchema}`. Preload chỉ expose `invoke` cho các channel trong map. Main kiểm tra `event.senderFrame.url` thuộc origin `app://` (custom protocol phục vụ renderer đóng gói) rồi `schema.parse(payload)`.
- Response không bao giờ chứa key đầy đủ. Token chỉ trả một lần trong response của `clients:createManual`.
- Ảnh artifact được phục vụ qua protocol `mb-artifact://<artifactId>`. Handler trong main tra metadata, kiểm tra containment theo realpath như artifact store, rồi stream file. Renderer không bao giờ nhận đường dẫn `file://`.

### D6. Usage dashboard
- Nguồn dữ liệu là bảng `usage_daily` (change 1). Query tổng hợp theo khoảng ngày và group-by (provider/model/client) chạy trong main.
- Bảng giá lưu ở bảng mới `model_prices(provider_id, model_id, input_per_mtok, output_per_mtok, cached_input_per_mtok, per_image, currency, updated_at)`, thông qua **migration v2** trong `storage-local`. Đây là migration bổ sung, không đổi hành vi của change 1. Tính chi phí dùng số nguyên micro-USD để tránh sai số float.
- Live refresh: renderer poll `usage:summary` mỗi 3 giây khi màn hình đang hiển thị (dùng `refetchInterval` của TanStack Query, dừng khi cửa sổ ẩn).
- Biểu đồ dùng Recharts (cột chồng input/output theo ngày). Áp dụng skill dataviz khi triển khai.
- CSV: UTF-8 có BOM để Excel mở đúng tiếng Việt. Main ghi file qua hộp thoại `dialog.showSaveDialog`.

### D7. Client integrations
Mỗi adapter implement `detect()`, `inspect() → {state, configuredUrl, transport}`, `plan(opts) → Preview`, `apply(plan)`, `remove()`, `restoreBackup()`. Cụ thể cho từng client (cú pháp lệnh và đường dẫn file **phải xác minh ở spike** theo tài liệu hiện hành):
- **Claude Code**: ưu tiên CLI chính thức `claude mcp add --transport http --scope user modelbridge <url> --header "Authorization: Bearer <token>"`. Gỡ bằng `claude mcp remove`. Không sửa trực tiếp `~/.claude.json`, vì Claude Code ghi file này liên tục. Nếu không có CLI thì dùng hướng dẫn thủ công.
- **Codex**: ưu tiên `codex mcp add modelbridge --env MODELBRIDGE_TOKEN=<token> -- <ModelBridge.exe> --cli bridge` (stdio, token nằm trong env của entry). Có thể dùng HTTP nếu spike xác nhận Codex hỗ trợ header tĩnh. Fallback là sửa `~/.codex/config.toml` ở cấp **khối section**: tìm và thay khối `[mcp_servers.modelbridge]` (cùng các sub-table của nó) bằng text, giữ nguyên byte-for-byte mọi phần khác. File được parse TOML trước và sau khi sửa để xác nhận hợp lệ, không hợp lệ thì hủy.
- **Claude Desktop**: thử nghiệm, chỉ dùng stdio. Sửa `claude_desktop_config.json` (đường dẫn theo OS) bằng JSON parse, đặt `mcpServers.modelbridge`, rồi stringify với indent 2. Backup trước khi ghi.
- Backup lưu tại `<dataDir>/integration-backups/<client>/<timestamp>.<ext>`, giữ 10 bản gần nhất. Ghi file theo kiểu atomic (file tạm rồi rename).
- Client ModelBridge tạo bởi integration có thêm cột `integration` (`claude-code|codex|claude-desktop`, migration v2) để map thẻ UI với client. "Cập nhật" cấu hình lỗi thời sẽ **rotate token** rồi apply lại, vì token gốc không được lưu.
- Trạng thái "đã kết nối" dựa trên `lastSeenAt` sau thời điểm apply. Trạng thái "lỗi thời" xác định khi URL/port trong cấu hình khác endpoint hiện tại, hoặc khi token của client đã được rotate/revoke sau lần apply gần nhất. Để làm được việc này, migration v2 thêm cột `integration_applied_at`, so sánh với `token_rotated_at`. Cách này không cần log hay đọc token.
- Lệnh ngoài được chạy bằng `execFile` với args mảng, timeout và không có shell. Output được sanitize (che token) trước khi log.

### D8. Packaging
- electron-builder: NSIS `perMachine: false` (cài cho user hiện tại, không cần admin) cho Windows x64; DMG riêng cho `arm64` và `x64`. `asarUnpack` cho module `.node` của keyring. Fuse: `RunAsNode=false`, `EnableNodeCliInspectArguments=false`, `OnlyLoadAppFromAsar=true`.
- "Thêm vào PATH": Windows thêm `resources\bin` vào biến PATH của user (registry HKCU, có xác nhận và gỡ khi uninstall). macOS tạo symlink trong `~/.local/bin` hoặc hướng dẫn thêm PATH, không ghi vào `/usr/local/bin` khi cần sudo.
- Uninstaller NSIS gọi `ModelBridge.exe --cli stop` trước khi xóa file.
- CI: GitHub Actions matrix `windows-latest`, `macos-14` (arm64), `macos-13` (x64), chạy pipeline theo spec.

## Risks / Trade-offs

- [`node:sqlite` hoặc keyring không chạy trong Node của Electron] → Spike ở task 1. Dự phòng: `better-sqlite3` cộng `electron-rebuild` (chỉ đổi `storage-local`).
- [Binary GUI trên Windows không in được ra terminal] → Spike. Dự phòng: launcher console nhỏ hoặc `.cmd` dùng `start /wait`.
- [Cú pháp `claude mcp add`/`codex mcp add` thay đổi giữa các phiên bản] → Adapter kiểm tra `--version` và `--help`. Nếu không khớp cú pháp đã xác minh thì chuyển sang hướng dẫn thủ công thay vì đoán.
- [Ghi hỏng cấu hình client] → Preview, backup, ghi atomic, validate parse trước và sau, cùng nút restore.
- [Token nằm plaintext trong cấu hình client] → Đây là Local Access Token chỉ dùng trên loopback, có thể rotate và revoke. Đây cũng là cơ chế client hỗ trợ. Provider key không bao giờ nằm ở đó. Ghi rõ trong SECURITY.md.
- [Chế độ `--cli` khởi động Chromium runtime nên tốn RAM và thời gian khởi động hơn Node thuần] → Đo baseline. Chấp nhận cho MVP. Nếu bridge quá chậm thì xem lại phương án SEA.
- [Chi phí ước tính sai do bảng giá người dùng nhập] → Luôn gắn nhãn "Ước tính", kèm liên kết billing chính thức. Không có bảng giá mặc định.
- [Không có thiết bị macOS] → Chỉ có CI build và test tự động. Smoke test thủ công macOS ghi "Not tested" cho tới khi có thiết bị.

## Migration Plan

- Người dùng đang dùng CLI headless: cài app, app phát hiện dữ liệu sẵn có trong cùng thư mục và chạy migration v2 (`model_prices`, cột `clients.integration`). Không mất cấu hình. Nếu server đang chạy từ terminal, app gắn vào server đó.
- Rollback: gỡ app. Dữ liệu và keychain vẫn còn, CLI headless của change 1 tiếp tục đọc được vì migration v2 chỉ thêm bảng và cột nullable.

## Open Questions

- Thư viện i18n cụ thể và bộ icon tray chi tiết: chọn khi làm UI, không ảnh hưởng spec.
- Giới hạn số bản backup cấu hình client (đề xuất 10): có thể chỉnh sau.
