# ModelBridge

> Connect Agents. Combine Intelligence.

ModelBridge là một **MCP server chạy trên máy của bạn**. Nó cho phép AI agent như **Claude Code** và **Codex** gọi model của nhà cung cấp khác bằng **API key của chính bạn**:

- Claude Code gọi **OpenAI Image** để tạo background hoặc asset game, và ảnh được lưu thẳng vào thư mục bạn chọn.
- Codex nhờ **Claude** (Anthropic API) review code.
- Bất kỳ agent nào cũng có thể gọi text model của OpenAI hoặc Anthropic.

Mọi thứ chạy local: server chỉ nghe trên `127.0.0.1`, API key nằm trong kho credential của hệ điều hành (Windows Credential Manager hoặc macOS Keychain), không có dịch vụ ModelBridge online. Dù vậy, nội dung bạn gửi **vẫn được xử lý bởi OpenAI hoặc Anthropic** và **tính phí vào tài khoản API của bạn**. Gói ChatGPT hoặc Claude subscription không phải API credit.

> Trạng thái: bản server headless (CLI). Ứng dụng desktop có giao diện đang ở change `add-desktop-app`.

## Yêu cầu

- Node.js **≥ 22.13** và pnpm (qua `corepack enable`).
- Windows 10/11 x64. macOS chưa được kiểm thử (xem [docs/TESTING.md](docs/TESTING.md)).
- API key của OpenAI và/hoặc Anthropic.

## Cài đặt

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

## Quickstart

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

## Kết nối Claude Code và Codex

`modelbridge client add` in ra đúng các lệnh bên dưới, đã kèm sẵn token. ModelBridge **không tự sửa** cấu hình client; bạn tự chạy lệnh.

```bash
# Claude Code: HTTP (khuyến nghị)
claude mcp add --transport http --scope user modelbridge http://127.0.0.1:17890/mcp --header "Authorization: Bearer <token>"

# Codex: stdio (khuyến nghị)
codex mcp add modelbridge --env MODELBRIDGE_TOKEN=<token> -- node /path/to/apps/local-server/dist/bin.js bridge
```

Với Codex, hãy thêm `tool_timeout_sec = 300` vào mục `[mcp_servers.modelbridge]` trong `~/.codex/config.toml`, vì tạo ảnh có thể mất hơn 60 giây (mức mặc định). Cú pháp đã được đối chiếu với Claude Code 2.1.322 và Codex CLI 0.171.0 ([ADR 0003](docs/ADR/0003-client-auth.md)).

Sau đó, trong Claude Code bạn có thể yêu cầu: *"Dùng ModelBridge tạo background game neon dọc 1024x1536"*.

## Các lệnh thường dùng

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

## Gỡ cài đặt / xóa dữ liệu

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
- [docs/ADR/](docs/ADR/): các quyết định kỹ thuật
- [docs/ModelBridge_Local_System_Design.md](docs/ModelBridge_Local_System_Design.md): tài liệu yêu cầu gốc
