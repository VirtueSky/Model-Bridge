# ADR 0005 — Runtime Electron và chế độ `--cli`

- **Trạng thái**: Đã thay thế bởi [ADR 0008](0008-tauri-rust.md). Trước đó: Accepted (spike 2026-12-03, Windows 11 x64). macOS: chưa test (không có thiết bị, sẽ chạy trên CI).
- **Mã spike**: `apps/desktop/spike/` (`runtime-poc.cjs`, `app-main.cjs`, `pack.mjs`, `stdin-probe.cjs`, `harness.mjs`, `console-check.ps1`). Đầu ra đóng gói `spike/out/` không commit.

## Phiên bản

- **Electron `45.5.0`** (pin chính xác, không dùng `^`). Bundle **Node 24.22.3**, SQLite 3.54.1, Chromium 156. Thỏa yêu cầu Node ≥ 22.13 của `node:sqlite`.
- Không chọn `45.6.0` vì bản này phát hành chưa đủ thời gian chờ theo chính sách `minimumReleaseAge` của pnpm trong repo.
- Binary Electron được tải lười (lazy) ở lần chạy đầu, nên không cần cho phép build script `postinstall` của gói `electron`.

## PoC 1.1 — `node:sqlite` và `@napi-rs/keyring` trong Electron

| Trường hợp | `node:sqlite` (WAL, ghi/đọc) | `@napi-rs/keyring@2.1.2` (set/get/delete) |
|---|---|---|
| Dev, main process (`electron runtime-poc.cjs`) | ok | ok |
| Dev, `--cli` | ok | ok |
| Đóng gói: `app.asar` + `asarUnpack: *.node`, fuses hardened, GUI | ok | ok |
| Đóng gói, `ModelBridge.exe --cli status` | ok | ok |

- Trong bản đóng gói, `require('@napi-rs/keyring')` resolve tới `resources/app.asar/node_modules/@napi-rs/keyring/index.js`. File `.node` của gói nền tảng (`@napi-rs/keyring-win32-x64-msvc`) được Electron nạp từ `app.asar.unpacked` một cách trong suốt.
- **Không cần phương án dự phòng** (`better-sqlite3` + `electron-rebuild`).

## PoC 1.2 — Một binary, chế độ `--cli`

Bản đóng gói thử dùng các fuse: `RunAsNode=false`, `EnableNodeCliInspectArguments=false`, `EnableNodeOptionsEnvironmentVariable=false`, `OnlyLoadAppFromAsar=true`.

1. **Fuse `RunAsNode` tắt có hiệu lực**: `ELECTRON_RUN_AS_NODE=1 ModelBridge.exe -e "…"` không chạy như Node mà khởi động app bình thường.
2. **Spawn server không cửa sổ**: `spawn(process.execPath, ['--cli', 'serve'], { windowsHide: true })` từ chính `ModelBridge.exe`. Process con lên HTTP và trả `/health`, sau đó thoát với exit code 0 khi nhận lệnh shutdown. Không có cửa sổ nào hiện ra.
3. **stdio bridge qua pipe**: **`process.stdin` KHÔNG dùng được** trong main process Electron trên Windows. Stream phát `end` ngay mà không có dữ liệu (fd 0 là pipe nhưng `fstat` trả mode `0o10000`). Các cách đọc fd 0 khác hoạt động khi process cha spawn với `stdio: 'pipe'` (cách Codex và Claude Desktop spawn):
   - `new net.Socket({ fd: 0, readable: true, writable: false })`: ok, không chặn luồng (dùng pipe handle của libuv).
   - `fs.createReadStream(null, { fd: 0 })`: ok, nhưng chiếm một thread của threadpool.
   - `fs.readSync(0, …)`: ok.

   `process.stdout` và `process.stderr` ghi ra pipe bình thường.
4. **Shim `.cmd` in ra terminal Windows**: `resources/bin/modelbridge.cmd` có nội dung `"%~dp0..\..\ModelBridge.exe" --cli %*` rồi `exit /b %ERRORLEVEL%`.
   - Khi stdout là pipe: output đầy đủ, exit code (thử với 3) được truyền nguyên.
   - Khi chạy trong **console thật** (cmd.exe ở cửa sổ console mới; script `console-check.ps1` gắn vào console đó và đọc screen buffer): output của binary GUI hiện đúng trên console và `%ERRORLEVEL%` = 3. Electron tự attach vào console của process cha, nên **không cần launcher console riêng** hay `start /wait`.
   - Trong file batch, cmd chờ binary GUI kết thúc. Nếu gõ `ModelBridge.exe --cli …` trực tiếp ở prompt tương tác thì cmd không chờ, nên tài liệu chỉ hướng dẫn dùng shim `modelbridge`.
5. **Hiệu năng**: `ModelBridge.exe --cli status` mất khoảng **135 ms** (3 lần đo), so với khoảng 95 ms của `node -e "require('node:sqlite')"`. Chấp nhận được cho bridge và CLI, không cần xem xét Node SEA.

## Quyết định

1. Pin Electron `45.5.0`. Build bằng **electron-vite** (main, preload và renderer trong một config). Đóng gói bằng electron-builder với `asarUnpack: ["**/*.node"]` cùng các fuse ở trên.
2. Entry của main kiểm tra `--cli` trước mọi thứ khác. Ở chế độ này: không tạo cửa sổ, không lấy single-instance lock, ẩn dock trên macOS, rồi chạy `main()` của `apps/local-server`.
3. `apps/local-server` có thêm một điểm cấu hình runtime cho CLI:
   - `selfCommand` trả `[process.execPath, '--cli']` thay vì `[node, bin.js]`, để `start` và hướng dẫn kết nối dùng đúng binary.
   - `stdin` trả `net.Socket({ fd: 0 })` dưới Electron.
   Khi chạy bằng Node thuần thì hành vi không đổi.
4. Trước `app.exit(code)`, chế độ `--cli` chờ stdout và stderr flush xong để không mất output của bridge.
5. Cấu hình client stdio trỏ thẳng tới `ModelBridge.exe` với `args = ["--cli", "bridge"]`, không trỏ tới shim `.cmd`, vì spawn `.cmd` cần shell.
