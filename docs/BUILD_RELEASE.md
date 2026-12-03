# Build và phát hành — ModelBridge Desktop

Tài liệu cho người build và phát hành bản cài đặt. Hướng dẫn cho người dùng cuối nằm trong [README.md](../README.md).

## Yêu cầu khi build

- Node.js ≥ 22.13 và pnpm (`corepack enable`). Người dùng cài app **không** cần Node.js: app chạy bằng runtime Node của Electron ([ADR 0005](ADR/0005-electron-runtime.md)).
- Build installer Windows trên Windows; build DMG macOS trên macOS. Không cross-build.
- `pnpm install` chạy `postinstall` của `apps/desktop` để tải binary Electron (Electron 45 không tự tải trong lúc cài).

## Lệnh

```bash
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm test           # unit + integration
pnpm --filter desktop build                         # electron-vite → apps/desktop/out
pnpm --filter desktop test:e2e                      # Playwright Electron (provider giả, không tốn phí)

cd apps/desktop
pnpm exec electron-builder --config electron-builder.config.cjs --win --x64     # → release/ModelBridge-Setup-<ver>-win-x64.exe
pnpm exec electron-builder --config electron-builder.config.cjs --mac --arm64   # → release/ModelBridge-<ver>-mac-arm64.dmg
pnpm exec electron-builder --config electron-builder.config.cjs --mac --x64     # → release/ModelBridge-<ver>-mac-x64.dmg
# Chỉ thư mục đã giải nén để thử nhanh: thêm --dir
```

`pnpm --filter desktop dev` mở app ở chế độ phát triển (hot reload). Icon được sinh bằng `node apps/desktop/build/gen-icons.mjs` và đã commit sẵn.

## Bản cài gồm những gì

| Thành phần | Ghi chú |
|---|---|
| `ModelBridge.exe` / `ModelBridge.app` | Cùng một binary cho giao diện, MCP Server (`--cli serve`), CLI và stdio bridge (`--cli bridge`) |
| `resources/app.asar` | Main, preload, renderer đã bundle; chỉ `@napi-rs/keyring` là dependency native, file `.node` nằm trong `app.asar.unpacked` |
| `resources/bin/modelbridge(.cmd)` | Shim cho terminal: `modelbridge status`, `modelbridge start`, … |
| Fuses | `RunAsNode`, `EnableNodeOptionsEnvironmentVariable`, `EnableNodeCliInspectArguments` tắt; `OnlyLoadAppFromAsar`, `EmbeddedAsarIntegrityValidation`, `EnableCookieEncryption` bật |

### Windows (NSIS)

- Cài cho **user hiện tại** (`%LOCALAPPDATA%\Programs\ModelBridge`), không cần quyền admin, có shortcut Start Menu.
- Installer hỏi (có xác nhận) có thêm `modelbridge` vào PATH của user không. Nếu đồng ý, nó thêm `…\resources\bin` vào biến `Path` của user (HKCU), và uninstaller sẽ gỡ đúng mục đó. Cài im lặng (`/S`) không đụng PATH.
- Uninstaller gọi `ModelBridge.exe --cli stop` để dừng server gracefully trước khi xóa file.

### macOS (DMG)

- Hai DMG riêng cho Apple Silicon (arm64) và Intel (x64). Kéo `ModelBridge.app` vào Applications.
- Lệnh CLI: `/Applications/ModelBridge.app/Contents/Resources/bin/modelbridge`. Muốn dùng trong terminal thì tạo symlink, không cần sudo:
  ```bash
  mkdir -p ~/.local/bin && ln -sf /Applications/ModelBridge.app/Contents/Resources/bin/modelbridge ~/.local/bin/modelbridge
  ```
  Sau đó đảm bảo `~/.local/bin` nằm trong `PATH`.

## Bản chưa ký

> **Các bản build hiện tại CHƯA được ký số (Windows) và CHƯA được ký/notarize (macOS). Đây chưa phải bản phát hành chính thức.** Chỉ cài từ nguồn bạn tin cậy, ví dụ artifact của CI trong repo này, và đối chiếu checksum nếu có.

Cảnh báo bạn sẽ gặp và cách vượt qua:

- **Windows SmartScreen**: "Windows protected your PC". Bấm **More info** rồi **Run anyway**. Lý do: file chưa có chữ ký Authenticode nên chưa có "uy tín".
- **macOS Gatekeeper**: "ModelBridge can't be opened because Apple cannot check it for malicious software". Mở **System Settings → Privacy & Security**, kéo xuống, bấm **Open Anyway**, rồi xác nhận. Cách khác: chuột phải vào app, chọn **Open**.

Rủi ro: hệ điều hành không xác minh được nguồn gốc file, nên một bản bị sửa đổi sẽ không bị chặn. Ngoài ra, macOS có thể hỏi lại quyền truy cập Keychain sau mỗi lần cập nhật (binary chưa ký thay đổi chữ ký ad-hoc).

## Gỡ cài đặt

- **Windows**: Settings → Apps → ModelBridge → Uninstall. Server và app được dừng, file chương trình bị xóa, mục PATH do installer thêm bị gỡ.
- **macOS**: thoát ModelBridge (menu bar → Thoát hẳn), rồi xóa `ModelBridge.app` khỏi Applications và xóa symlink `~/.local/bin/modelbridge` nếu có.

**Dữ liệu người dùng được giữ lại** để cài lại hoặc dùng tiếp bằng CLI. Muốn xóa hẳn thì làm thủ công:

| Dữ liệu | Windows | macOS |
|---|---|---|
| Database, log, cài đặt, backup cấu hình client | `%APPDATA%\ModelBridge` | `~/Library/Application Support/ModelBridge` |
| API key | Credential Manager → Windows Credentials → các mục `ModelBridge` | Keychain Access → các mục `ModelBridge` |
| Ảnh đã tạo | Thư mục output bạn đã chọn | Thư mục output bạn đã chọn |
| Mục `modelbridge` trong cấu hình client | Bấm "Ngắt kết nối" trong app **trước khi gỡ**, hoặc chạy `claude mcp remove modelbridge --scope user` / `codex mcp remove modelbridge` | như Windows |

Có thể xóa key bằng CLI trước khi gỡ: `modelbridge provider remove openai --yes` (tương tự với `anthropic`).

## CI

- [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) — chạy trên PR và push vào `main` (`windows-latest`, `macos-15`): frozen install → lint → typecheck → test. **Không** build/đóng gói Electron.
- [`.github/workflows/release.yml`](../.github/workflows/release.yml) — chạy khi push tag `vX.Y.Z` hoặc `X.Y.Z`. Bước đầu kiểm tra tag **trùng** `version` trong `package.json` (gốc) và `apps/desktop/package.json`; lệch thì dừng. Build trên `windows-latest`, `macos-15` (arm64) và `macos-15-intel` (x64): frozen install → lint → typecheck → test → build → e2e → đóng gói, rồi tạo GitHub Release dạng nháp, đính kèm `.exe`, `.dmg`, một file `<tên file>.sha256` cho mỗi bộ cài và `SHA256SUMS.txt`, sau đó mới công bố. Tag có dấu `-` (vd. `v0.2.0-beta.1`) được đánh dấu pre-release và app sẽ không nhận bản đó. Bấm **Run workflow** trong Actions chỉ build thử (bộ cài nằm ở Artifacts, không tạo Release).

Phát hành một bản mới:

```bash
# 1. Nâng version ở cả hai package.json (cùng một số), commit
# 2. Gắn tag trùng version và push cả code lẫn tag
git tag v0.2.0 && git push origin main v0.2.0
```

## Cập nhật trong app

App tự kiểm tra GitHub Releases (`GET /repos/VirtueSky/Model-Bridge/releases/latest`) khoảng 4 giây sau khi mở và mỗi 6 giờ, kể cả khi cửa sổ đang ẩn dưới khay. Có thể tắt trong **Cài đặt → Cập nhật**; nút **Kiểm tra cập nhật** và mục cùng tên trong menu khay luôn kiểm tra ngay. Chi tiết thiết kế: [electron-github-release-update.md](electron-github-release-update.md).

- Code: [`updater.ts`](../apps/desktop/src/main/updater.ts) (gọi API, chọn file, tải và kiểm tra SHA-256), [`update-manager.ts`](../apps/desktop/src/main/update-manager.ts) (trạng thái, lịch kiểm tra), [`components/updates.tsx`](../apps/desktop/src/renderer/src/components/updates.tsx) (banner và thẻ Cài đặt).
- App chỉ nhận file đúng tên mẫu (`ModelBridge-Setup-<ver>-win-x64.exe`, `ModelBridge-<ver>-mac-<arch>.dmg`) và URL bắt đầu bằng `https://github.com/VirtueSky/Model-Bridge/releases/download/`. **Đổi `artifactName` trong `electron-builder.config.cjs` thì phải đổi regex `ASSET_NAME` trong `updater.ts`.**
- File chỉ được dùng khi SHA-256 khớp (lấy từ `digest` GitHub công bố, hoặc file `.sha256`). Không có checksum thì app từ chối cài.
- **Windows:** tải bộ cài, hỏi xác nhận, dừng server (kể cả server chạy từ terminal, vì bộ cài thay chính binary đó), chạy `--updated /S --force-run` rồi thoát. Bộ cài im lặng tự mở lại app; câu hỏi thêm vào PATH được bỏ qua khi cài im lặng.
- **macOS:** tải DMG, mở ra để người dùng thoát app rồi kéo vào Applications (tự thay app cần chữ ký Developer ID).
- Bản dev (`pnpm --filter desktop dev`) chỉ kiểm tra tay, không tự kiểm tra và không cài.
- Tính năng chỉ có từ bản đầu tiên chứa nó; người dùng bản cũ hơn phải cài tay một lần. Thay đổi cách chạy bộ cài có hiệu lực chậm một bản, vì code chạy bộ cài nằm trong app đang chạy.
- API GitHub không đăng nhập giới hạn 60 lần/giờ cho mỗi IP; app báo "GitHub tạm giới hạn" khi chạm giới hạn.

Thiết kế ban đầu ghi `macos-13`/`macos-14`; đã đổi vì GitHub ngừng cung cấp runner `macos-13`.

## Kiểm thử trước khi phát hành

Xem [TESTING.md](TESTING.md): kết quả thật, ma trận OS, và các mục **Not tested**.
