# Testing — ModelBridge

```bash
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck
cargo test --workspace            # cần dist/: chạy `pnpm --filter desktop exec vite build` trước lần đầu
pnpm test:contract                # cần `cargo build -p modelbridge`
pnpm --filter desktop test:e2e    # chỉ Windows; tự build bản debug (bỏ qua bằng MB_E2E_SKIP_BUILD=1)
```

Không test nào gọi mạng, tốn phí hay chạm vào dữ liệu, key và phiên đăng nhập thật: mỗi test có thư mục dữ liệu tạm, mục riêng trong kho bảo mật (`ModelBridge-test-*`, `ModelBridge-e2e-*`), provider giả trên loopback và CLI `claude` / `codex` giả.

| Nhóm | Nơi | Nội dung |
|---|---|---|
| Rust | `crates/modelbridge/src/**`, `crates/modelbridge/tests/desktop.rs` | Che secret, kiểm tham số, đọc output CLI, sửa TOML, chi phí, cập nhật; toàn bộ xử lý phía sau giao diện trên DB thật |
| Hợp đồng | `tests/contract/*.test.ts` | File chạy thật với MCP client chính thức ở cả hai đời giao thức; CLI, server nền, stdio bridge; `ask_*` và `delegate_task` |
| Giao diện | `apps/desktop/e2e/*.spec.ts` | App thật qua cổng DevTools của WebView2: wizard, tài khoản, kết nối, cài đặt, usage, khay, bảo mật trang |

Ảnh chụp mọi màn hình: `MB_SCREENS_DIR=… pnpm --filter desktop exec playwright test screens`.

## Kết quả

Ngày 2026-12-25, Windows 11 Pro x64, Rust 1.101, WebView2 159.

| Kiểm tra | Kết quả |
|---|---|
| Lint, typecheck, clippy (`-D warnings`) | Pass |
| Test Rust | 30 pass |
| Test hợp đồng | 25 pass |
| Test giao diện (gồm trọn vòng tự cập nhật với Release giả) | 27 pass |
| Key do bản Electron lưu trong Windows Credential Manager | Bản Rust đọc và ghi được |

| Bản phát hành, server đang chạy | Electron 0.1.4 (bản dev) | Tauri + Rust |
|---|---|---|
| RAM khi treo dưới khay (private working set) | 225 MB, 7 tiến trình | 4,3 MB, 1 tiến trình |
| RAM khi mở cửa sổ | 228 MB | 104 MB |
| Bộ cài Windows | 117 MB | 4,3 MB |

## Chưa kiểm thử

- **macOS**: chưa chạy trên máy thật (cửa sổ, khay, Keychain, cập nhật bằng DMG). CI chỉ biên dịch và chạy test không giao diện.
- **Bộ cài Windows** và việc nâng cấp từ bản Electron 0.1.x: đã build, chưa cài thử.
- **Tự cập nhật từ GitHub thật**: mới thử với máy chủ giả; chưa có Release nào chứa file mới.
- **Tài khoản Claude Code / Codex thật**: xem [ADR 0007](ADR/0007-cli-account-providers.md).
- **Gọi API OpenAI / Anthropic thật** từ bản Rust.
