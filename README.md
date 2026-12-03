# ModelBridge

> Connect Agents. Combine Intelligence.

ModelBridge là một **MCP server chạy trên máy của bạn**. Nó cho phép AI agent như **Claude Code** và **Codex** gọi model của nhà cung cấp khác bằng **API key của chính bạn**:

- Claude Code gọi **OpenAI Image** để tạo background hoặc asset game, và ảnh được lưu thẳng vào thư mục bạn chọn.
- Codex nhờ **Claude** (Anthropic API) review code.
- Bất kỳ agent nào cũng có thể gọi text model của OpenAI hoặc Anthropic.

Mọi thứ chạy local: server chỉ nghe trên `127.0.0.1`, API key nằm trong kho credential của hệ điều hành (Windows Credential Manager hoặc macOS Keychain), không có dịch vụ ModelBridge online. Dù vậy, nội dung bạn gửi **vẫn được xử lý bởi OpenAI hoặc Anthropic** và **tính phí vào tài khoản API của bạn**. Gói ChatGPT hoặc Claude subscription không phải API credit.

> Trạng thái: có **ứng dụng desktop** (Windows; macOS mới được build trên CI, chưa kiểm thử thật) và bản **CLI headless**. Các bản cài hiện **chưa ký số**, xem [docs/BUILD_RELEASE.md](docs/BUILD_RELEASE.md#bản-chưa-ký).

## Dùng ứng dụng desktop (khuyến nghị)

Không cần cài Node.js hay gõ lệnh.

### 1. Cài đặt

- **Windows 10/11 x64**: tải `ModelBridge-Setup-…-win-x64.exe` rồi chạy. Nếu Windows hiện "Windows protected your PC", bấm **More info** rồi **Run anyway** (bản chưa ký số). App được cài cho tài khoản của bạn, không cần quyền admin. Installer sẽ hỏi có thêm lệnh `modelbridge` vào PATH không. Nếu không dùng terminal, chọn **No**.
- **macOS**: tải DMG đúng loại máy (`mac-arm64` cho Apple Silicon, `mac-x64` cho Intel), kéo ModelBridge vào Applications. Lần đầu mở, nếu macOS chặn, vào **System Settings → Privacy & Security → Open Anyway**.

### 2. Làm theo trình hướng dẫn lần đầu

![Trình hướng dẫn lần đầu](docs/images/light-wizard.png)

Sáu bước, bỏ qua được và quay lại được:

1. **Nhập API Key** OpenAI và/hoặc Anthropic. Key được lưu trong kho bảo mật của hệ điều hành; app chỉ hiển thị dạng che (`sk-…abcd`). **Lưu ý: mỗi lần agent gọi tool tạo nội dung đều tính phí vào tài khoản API của bạn. Gói ChatGPT hay Claude subscription không thay thế API credit.**
2. **Kiểm tra kết nối**: app gọi thử một API miễn phí. Nếu key sai, app báo lỗi kèm liên kết tới trang quản lý key.
3. **Chọn model mặc định** cho văn bản, tạo ảnh, review code.
4. **Chọn thư mục lưu ảnh**.
5. **Bật server**: chờ trạng thái "Đang chạy".
6. **Kết nối Claude Code / Codex bằng một chạm**.

### 3. Kết nối Claude Code, Codex (và Claude Desktop, thử nghiệm)

![Màn hình Kết nối](docs/images/light-connections.png)

Bấm **Kết nối**, chọn tool được phép (mặc định chỉ tool miễn phí; tool tính phí luôn có cảnh báo), xem trước chính xác thay đổi (token được che), rồi bấm **Xác nhận và ghi**. App backup cấu hình trước khi ghi và chỉ thêm mục `modelbridge`, không đụng các MCP server khác. Sau đó **khởi động lại Claude Code hoặc Codex**. Thẻ chuyển sang **Đã kết nối** khi client thực sự gọi ModelBridge lần đầu.

- **Ngắt kết nối**: gỡ mục `modelbridge` và thu hồi token.
- **Khôi phục backup**: đưa cấu hình client về bản trước khi app sửa.
- Nếu không ghi tự động được, app hiện hướng dẫn thủ công kèm nút **Copy cấu hình**.

### 4. Theo dõi token và chi phí

![Màn hình Token & chi phí](docs/images/light-usage.png)

Màn hình **Token & chi phí** cho biết token vào/ra, số ảnh và số request theo ngày, tuần, tháng, và nhóm theo provider, model hoặc client (ví dụ Claude Code dùng bao nhiêu so với Codex). Số liệu là số thật provider trả về. Request không có dữ liệu được ghi **"Không rõ"**, không phải 0. Chi phí chỉ hiện khi bạn tự nhập bảng giá, và luôn có nhãn **Ước tính**: hóa đơn thật nằm ở trang billing của OpenAI và Anthropic (có liên kết trong app). Có nút **Xuất CSV**.

### 5. Chạy nền

![Tổng quan](docs/images/light-overview.png)

Đóng cửa sổ chỉ ẩn app xuống khay hệ thống (Windows) hoặc menu bar (macOS); server vẫn phục vụ agent. Muốn tắt hẳn, chọn **Thoát hẳn** trong menu của biểu tượng. Trong **Cài đặt** có các tùy chọn: khởi động cùng máy, giao diện sáng/tối, tiếng Việt/English, port, thư mục output và các giới hạn.

### Gỡ cài đặt

Bấm **Ngắt kết nối** cho từng client trong app, rồi gỡ app (Windows: Settings → Apps). Dữ liệu (cài đặt, lịch sử, ảnh, API key) **được giữ lại**; cách xóa hẳn nằm trong [docs/BUILD_RELEASE.md](docs/BUILD_RELEASE.md#gỡ-cài-đặt).

---

## Dùng bằng dòng lệnh (CLI headless)

Phần dưới dành cho người quen terminal hoặc máy không có giao diện. Bản desktop và CLI **dùng chung dữ liệu**: cấu hình bằng CLI sẽ hiện ngay trong app, và ngược lại. Nếu đã cài app desktop, lệnh `modelbridge` đi kèm app chạy được ngay mà không cần Node.js (xem [BUILD_RELEASE.md](docs/BUILD_RELEASE.md#bản-cài-gồm-những-gì)). Với lệnh đi kèm app, hãy nhập API key trong app hoặc qua `--stdin` (ví dụ `Get-Content key.txt | modelbridge provider set-key openai --stdin`), và thêm `--yes` cho các lệnh cần xác nhận, vì lời nhắc tương tác trong terminal không được hỗ trợ.

### Yêu cầu (khi chạy từ mã nguồn)

- Node.js **≥ 22.13** và pnpm (qua `corepack enable`).
- Windows 10/11 x64. macOS chưa được kiểm thử (xem [docs/TESTING.md](docs/TESTING.md)).
- API key của OpenAI và/hoặc Anthropic.

### Cài đặt từ mã nguồn

```bash
git clone <repo-url> Model-Bridge
cd Model-Bridge
corepack enable
pnpm install --frozen-lockfile
pnpm build
```

Lệnh CLI nằm ở `apps/local-server/dist/bin.js`. Để gõ ngắn gọn, hãy tạo alias:

```powershell
# PowerShell (thêm vào $PROFILE để dùng lâu dài)
function modelbridge { node "D:\path\to\Model-Bridge\apps\local-server\dist\bin.js" @args }
```

```bash
# bash/zsh
alias modelbridge="node /path/to/Model-Bridge/apps/local-server/dist/bin.js"
```

### Quickstart

```bash
# 1. Lưu API key: nhập ẩn, lưu trong OS keychain, rồi test kết nối miễn phí
modelbridge provider set-key openai
modelbridge provider set-key anthropic

# 2. Đăng ký model. ModelBridge không hardcode model ID nào.
modelbridge model refresh openai              # lấy danh sách model (miễn phí); model mới ở trạng thái TẮT
modelbridge model list
modelbridge model set-capabilities openai <image-model-id> image-generation
modelbridge model enable openai <image-model-id>
modelbridge model set-default image-generation openai <image-model-id>

modelbridge model refresh anthropic           # model Anthropic đã có sẵn capability text, code-review
modelbridge model enable anthropic <claude-model-id>
modelbridge model set-default code-review anthropic <claude-model-id>
modelbridge model set-default text anthropic <claude-model-id>

# Hoặc thêm thẳng một model ID bạn đã biết:
#   modelbridge model add openai <model-id> --cap image-generation --enable

# 3. Thư mục lưu ảnh tạo ra
modelbridge config set output-dir "D:\GameAssets\generated"

# 4. Tạo client cho từng agent. Token và lệnh kết nối được in ra MỘT LẦN.
modelbridge client add claude-code --grant generate_image
modelbridge client add codex --grant review_code generate_text

# 5. Chạy server nền
modelbridge start
modelbridge status
# ... dùng ...
modelbridge stop
```

Client mới mặc định chỉ có các tool miễn phí (`list_available_models`, `get_model_capabilities`, `get_artifact`). Khi cấp tool tính phí, CLI hỏi xác nhận. Trong script, thêm `--yes` để bỏ qua bước hỏi.

### Kết nối Claude Code và Codex

`modelbridge client add` in ra đúng các lệnh bên dưới, đã kèm sẵn token. ModelBridge **không tự sửa** cấu hình client; bạn tự chạy lệnh.

```bash
# Claude Code: HTTP (khuyến nghị)
claude mcp add --transport http --scope user modelbridge http://127.0.0.1:17890/mcp --header "Authorization: Bearer <token>"

# Codex: stdio (khuyến nghị)
codex mcp add modelbridge --env MODELBRIDGE_TOKEN=<token> -- node /path/to/apps/local-server/dist/bin.js bridge
```

Với Codex, hãy thêm `tool_timeout_sec = 300` vào mục `[mcp_servers.modelbridge]` trong `~/.codex/config.toml`, vì tạo ảnh có thể mất hơn 60 giây (mức mặc định). Cú pháp đã được đối chiếu với Claude Code 2.1.322 và Codex CLI 0.171.0 ([ADR 0003](docs/ADR/0003-client-auth.md)).

Sau đó, trong Claude Code bạn có thể yêu cầu: *"Dùng ModelBridge tạo background game neon dọc 1024x1536"*.

### Các lệnh thường dùng

| Lệnh | Mục đích |
|---|---|
| `modelbridge status` | Trạng thái, endpoint, số request đang chạy |
| `modelbridge history -n 20` | Lịch sử request (chỉ metadata, gồm token in/out và số ảnh) |
| `modelbridge client list` | Client nào đã cấu hình, client nào đã thực sự kết nối |
| `modelbridge client rotate <name>` | Cấp token mới; token cũ mất hiệu lực ngay |
| `modelbridge client revoke <name> <tool>` | Thu hồi quyền một tool (có hiệu lực ngay cả khi server đang chạy) |
| `modelbridge config get` | Xem toàn bộ cấu hình (port, timeout, concurrency, rate limit, retention, …) |
| `modelbridge config disable-tool <tool>` | Tắt một tool cho mọi client |
| `modelbridge artifact list` / `delete <id>` | Quản lý ảnh đã tạo |
| `modelbridge serve` | Chạy foreground để xem log trực tiếp |

Thư mục dữ liệu mặc định là `%APPDATA%\ModelBridge`. Đặt `MODELBRIDGE_HOME` hoặc dùng `--data-dir` để đổi.

### Gỡ cài đặt / xóa dữ liệu

```bash
modelbridge stop
modelbridge provider remove openai --yes
modelbridge provider remove anthropic --yes
```

Sau đó xóa thư mục dữ liệu (`%APPDATA%\ModelBridge`) và gỡ entry `modelbridge` khỏi cấu hình client (`claude mcp remove modelbridge --scope user`, `codex mcp remove modelbridge`). Ảnh trong thư mục output của bạn được giữ nguyên.

## Tài liệu

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): kiến trúc và luồng request
- [docs/MCP_CONTRACTS.md](docs/MCP_CONTRACTS.md): các tool, schema, mã lỗi
- [docs/SECURITY.md](docs/SECURITY.md): mô hình mối đe dọa và biện pháp bảo vệ
- [docs/TESTING.md](docs/TESTING.md): cách chạy test, kết quả và các phần chưa kiểm thử
- [docs/BUILD_RELEASE.md](docs/BUILD_RELEASE.md): build installer, bản chưa ký, gỡ cài đặt
- [docs/ADR/](docs/ADR/): các quyết định kỹ thuật
- [docs/ModelBridge_Local_System_Design.md](docs/ModelBridge_Local_System_Design.md): tài liệu yêu cầu gốc
