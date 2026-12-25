# Build và phát hành — ModelBridge Desktop

Tài liệu cho người build và phát hành bản cài đặt. Hướng dẫn cho người dùng cuối nằm trong [README.md](../README.md).

## Yêu cầu khi build

- [Rust](https://rustup.rs) stable, Node.js ≥ 22.13 và pnpm (`corepack enable`). Người dùng cài app **không** cần thứ nào.
- Windows: Visual Studio Build Tools (C++ và Windows SDK). macOS: Xcode Command Line Tools.
- Build bản Windows trên Windows, bản macOS trên macOS.

## Lệnh

```bash
pnpm install --frozen-lockfile
pnpm dev                              # chạy app ở chế độ phát triển (hot reload)
pnpm lint && pnpm typecheck && pnpm test
pnpm --filter desktop test:e2e        # app thật + WebView2 (chỉ Windows), provider giả, không tốn phí
pnpm build                            # → target/release/ModelBridge.exe và target/release/bundle/
```

Icon app: `pnpm --filter desktop tauri icon build/icon.png -o src-tauri/icons` (đã commit sẵn).

## Bản cài gồm những gì

| Thành phần | Ghi chú |
|---|---|
| `ModelBridge.exe` / `ModelBridge.app` | Một file chạy cho giao diện, MCP server, CLI (`--cli …`) và stdio bridge (`--cli bridge`). Giao diện web nằm sẵn bên trong |
| `resources/bin/modelbridge(.cmd)` | Lệnh cho terminal: `modelbridge status`, `modelbridge start`, … |

Giao diện dùng WebView2 (có sẵn trên Windows 11; bộ cài tự tải nếu Windows 10 thiếu) hoặc WebKit của macOS.

### Windows (NSIS)

- Cài cho **user hiện tại** (`%LOCALAPPDATA%\Programs\ModelBridge`), không cần quyền admin, có shortcut Start Menu.
- Installer hỏi (có xác nhận) có thêm `modelbridge` vào PATH của user không. Nếu đồng ý, nó thêm `…\resources\bin` vào biến `Path` của user (HKCU), và uninstaller sẽ gỡ đúng mục đó. Cài im lặng (`/S`) không đụng PATH.
- Nếu máy đang có bản Electron (đến 0.1.4), bộ cài gỡ bản đó trước rồi cài vào **cùng thư mục**, nên shortcut và cấu hình client vẫn đúng. Dữ liệu được giữ nguyên.
- Uninstaller gọi `ModelBridge.exe --cli stop` để dừng server gracefully trước khi xóa file.
- Các bước này nằm trong [`hooks.nsh`](../apps/desktop/src-tauri/windows/hooks.nsh).

### macOS (DMG)

- Một DMG universal cho Apple Silicon và Intel. Kéo `ModelBridge.app` vào Applications.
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

- [`ci.yml`](../.github/workflows/ci.yml): chạy trên PR và khi push vào `main` (Windows, macOS): lint, typecheck, clippy, test Rust, test hợp đồng; thêm test giao diện trên Windows.
- [`release.yml`](../.github/workflows/release.yml): chạy khi push tag `vX.Y.Z` hoặc `X.Y.Z` **trùng** version. Test, build, tạo Release nháp, đính kèm file rồi mới công bố. Tag có dấu `-` là pre-release và app sẽ không nhận. Bấm **Run workflow** chỉ build thử (file nằm ở Artifacts).

Phát hành một bản mới:

```bash
node scripts/bump-version.mjs 0.2.0
git commit -am "Bump version to 0.2.0"
git tag v0.2.0 && git push origin main v0.2.0
```

## Cập nhật trong app

Cách làm theo [Haze](https://github.com/aprius/Haze). Mã: [`updates.rs`](../crates/modelbridge/src/desktop/updates.rs), giao diện: [`updates.tsx`](../apps/desktop/src/renderer/src/components/updates.tsx).

1. Hỏi `GET /repos/VirtueSky/Model-Bridge/releases/latest` khoảng 4 giây sau khi mở và mỗi 6 giờ, kể cả khi nằm dưới khay (tắt được trong **Cài đặt**).
2. Bấm **Cập nhật ngay**: tải file dành cho máy này vào cạnh app, chỉ nhận URL thuộc repo này và chỉ giữ khi kích thước cùng SHA-256 khớp `digest` GitHub công bố.
3. Đặt vào chỗ cũ. Windows: đổi tên `ModelBridge.exe` đang chạy thành `….replaced` (được xóa ở lần mở sau) rồi đặt file mới. macOS: thay `ModelBridge.app` bằng bản trong DMG sau khi kiểm tra chữ ký.
4. Bấm **Khởi động lại**: dừng server, thoát, mở bản mới.

| File trong Release | Dùng để |
|---|---|
| `ModelBridge_<ver>_x64.exe` | App Windows tự cập nhật |
| `ModelBridge_<ver>_universal.dmg` | Cài lần đầu và tự cập nhật trên macOS |
| `ModelBridge-Setup-<ver>-win-x64.exe` | Cài lần đầu trên Windows; bản Electron cũ cũng tìm đúng tên này để cập nhật lên |
| `ModelBridge-<ver>-mac-{arm64,x64}.dmg` | Bản sao của DMG universal, cho bản Electron cũ trên macOS |

**Đổi tên file trong `release.yml` thì phải đổi `asset_name` trong `updates.rs` và tên file trong [`install.sh`](../install.sh) (lệnh cài một dòng cho macOS).** Nếu app nằm ở thư mục không ghi được, nút cập nhật mở trang Release. GitHub giới hạn 60 lần hỏi/giờ cho mỗi IP.

## Kiểm thử trước khi phát hành

Xem [TESTING.md](TESTING.md): kết quả thật, ma trận OS, và các mục **Not tested**.
