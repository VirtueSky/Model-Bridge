# ModelBridge

> Connect Agents. Combine Intelligence.

ModelBridge là một **MCP server chạy trên máy của bạn**. Nó cho phép AI agent như **Claude Code** và **Codex** nhờ model khác làm việc giúp, bằng **tài khoản bạn đã đăng nhập** hoặc **API key của chính bạn**:

- Codex hỏi ý kiến **Claude** (`ask_claude`), Claude Code hỏi ý kiến **Codex** (`ask_codex`), dùng chính tài khoản Claude Code / Codex CLI đã đăng nhập trên máy. Không cần API key.
- Một agent giao việc cho agent kia trong một **workspace** bạn đã đăng ký (`delegate_task`): mặc định chỉ đọc, chỉ được sửa file khi bạn bật ghi.
- Nâng cao, khi có API key: Claude Code gọi **OpenAI Image** để tạo background hoặc asset game (ảnh lưu thẳng vào thư mục bạn chọn), hoặc agent bất kỳ gọi text model / review code qua OpenAI và Anthropic API.

Mọi thứ chạy local: server chỉ nghe trên `127.0.0.1`, không có dịch vụ ModelBridge online. ModelBridge **không đọc, sao chép hay chuyển tiếp** file đăng nhập của Claude Code / Codex; nó chỉ chạy CLI chính thức như một tiến trình con. API key (nếu dùng) nằm trong kho credential của hệ điều hành (Windows Credential Manager hoặc macOS Keychain). Nội dung bạn gửi **vẫn được xử lý bởi Anthropic hoặc OpenAI**.

> **Chi phí và điều khoản.**
> - Đi qua **tài khoản đã đăng nhập**: mỗi lời gọi trừ vào **cùng hạn mức gói** Claude Pro/Max hoặc ChatGPT Plus/Pro như khi bạn dùng Claude Code / Codex trực tiếp. Không tính phí theo lượt, nhưng bạn có thể chạm giới hạn gói sớm hơn. Màn hình Token & chi phí ghi các request này là **Subscription** và không bao giờ quy ra tiền.
> - Nếu Codex đang đăng nhập bằng **API key** (`codex login status` báo "API key configured") thì lời gọi qua `codex-cli` có thể **tính tiền API** chứ không trừ vào gói.
> - Đi qua **API key**: tính phí vào tài khoản API của bạn. Gói ChatGPT hoặc Claude subscription không phải API credit.
> - Bạn tự chịu trách nhiệm tuân thủ **điều khoản sử dụng** của gói subscription. ModelBridge chỉ tự động hóa CLI chính thức trên máy của chính bạn ([ADR 0007](docs/ADR/0007-cli-account-providers.md)).

> Trạng thái: có **ứng dụng desktop** (Windows; macOS mới được build trên CI, chưa kiểm thử thật) và bản **CLI headless**. Các bản cài hiện **chưa ký số**, xem [docs/BUILD_RELEASE.md](docs/BUILD_RELEASE.md#bản-chưa-ký). Provider dùng tài khoản (`claude-cli`, `codex-cli`) mới được kiểm thử với CLI giả lập, **chưa** kiểm chứng với tài khoản thật; xem phần "Chưa xác minh" trong [ADR 0007](docs/ADR/0007-cli-account-providers.md#chưa-xác-minh-phải-làm-trong-spike-trước-khi-bỏ-trạng-thái-draft).

## Cài đặt

**macOS** (11 trở lên, Apple Silicon và Intel): mở Terminal và chạy:

```bash
curl -fsSL https://raw.githubusercontent.com/VirtueSky/Model-Bridge/main/install.sh | bash
```

Lệnh này tải bản mới nhất, kiểm tra SHA-256, cài vào Applications rồi mở app.

<details>
<summary>Cài thủ công bằng file DMG</summary>

1. Tải file `.dmg` từ [Releases](https://github.com/VirtueSky/Model-Bridge/releases/latest): `ModelBridge_…_universal.dmg`. Với bản 0.1.4 trở về trước, chọn `mac-arm64` (Apple Silicon) hoặc `mac-x64` (Intel).
2. Mở file, kéo **ModelBridge** vào **Applications**.
3. Mở app. App chưa được Apple xác minh nên macOS sẽ chặn lần đầu: vào **System Settings → Privacy & Security**, kéo xuống, bấm **Open Anyway**.

</details>

**Windows** (10/11 x64):

1. Tải `ModelBridge-Setup-…-win-x64.exe` từ [Releases](https://github.com/VirtueSky/Model-Bridge/releases/latest) rồi chạy. Không cần quyền admin.
2. Nếu Windows hiện "Windows protected your PC", bấm **More info** rồi **Run anyway** (bản cài chưa ký số).
3. Khi được hỏi có thêm lệnh `modelbridge` vào PATH không, chọn **No** nếu bạn không dùng terminal.

**Để dùng tài khoản Claude hoặc ChatGPT**: máy cần có sẵn [Claude Code](https://docs.anthropic.com/en/docs/claude-code) và/hoặc [Codex CLI](https://github.com/openai/codex). Nếu bạn chưa đăng nhập, app có nút mở terminal để đăng nhập.

**Cập nhật**: khi có bản mới, bấm **Cập nhật ngay** trong app rồi **Khởi động lại**. Trên macOS, bạn cũng có thể chọn **Thoát hẳn** ở biểu tượng trên menu bar rồi chạy lại lệnh cài ở trên. Cài đặt và dữ liệu được giữ nguyên.

**Gỡ cài đặt**: xem [Gỡ cài đặt](#gỡ-cài-đặt).

## Dùng ứng dụng desktop (khuyến nghị)

### 1. Mở app

[Cài ModelBridge](#cài-đặt) rồi mở app từ Applications (macOS) hoặc Start Menu (Windows).

### 2. Làm theo trình hướng dẫn lần đầu

![Trình hướng dẫn lần đầu](docs/images/light-wizard.png)

Sáu bước, bỏ qua được và quay lại được:

1. **Chọn cách kết nối**:
   - **Dùng tài khoản đã đăng nhập (khuyến nghị)**: dùng Claude Code và/hoặc Codex CLI trên máy. Không cần API key; trừ vào hạn mức gói của bạn.
   - **API Key (nâng cao)**: nhập API key OpenAI và/hoặc Anthropic, lưu trong kho bảo mật của hệ điều hành và chỉ hiển thị dạng che (`sk-…abcd`). Tính phí vào tài khoản API. Cần cho việc tạo ảnh.
2. **Kiểm tra**: với tài khoản, app dò CLI, phiên bản và trạng thái đăng nhập (không gọi model, không tốn lượt). Nếu chưa đăng nhập, bấm **Đăng nhập** để mở terminal chạy lệnh đăng nhập chính thức; app không bao giờ tự nhập thông tin đăng nhập. Với API key, app gọi thử một API miễn phí và báo lỗi kèm liên kết tới trang quản lý key nếu key sai.
3. **Chọn model mặc định**. Với tài khoản, app bật sẵn model `default` của từng CLI.
4. **Chọn thư mục lưu ảnh**.
5. **Bật server**: chờ trạng thái "Đang chạy".
6. **Kết nối Claude Code / Codex bằng một chạm**.

Màn hình **Providers** đặt phần tài khoản lên đầu: trạng thái đăng nhập, phiên bản (cảnh báo nếu nằm ngoài dải đã kiểm chứng), nút kiểm tra lại, nút đăng nhập và ô đặt đường dẫn CLI nếu CLI không nằm trong PATH. API key nằm trong mục **Nâng cao** có thể mở ra.

**Nhiều tài khoản**: mỗi provider lưu được nhiều tài khoản (hoặc nhiều API key). Bấm **Thêm tài khoản**, đặt tên và đăng nhập một lần; sau đó bấm **Chuyển sang** để đổi tài khoản mà không cần đăng xuất. Thay đổi có hiệu lực từ lời gọi kế tiếp, không cần khởi động lại server; lời gọi đang chạy vẫn dùng tài khoản cũ. Việc chuyển chỉ áp dụng cho các lời gọi qua ModelBridge, không đổi tài khoản của Claude Code / Codex bạn tự mở. ModelBridge không bao giờ tự chuyển tài khoản khi hết hạn mức.

**Key từ LLM proxy hoặc gateway** (LiteLLM, OpenRouter, hệ thống nội bộ công ty…): trong **Nâng cao: API Key**, dán key rồi chọn **URL tùy chỉnh** và nhập Base URL. App tự chọn sẵn mục này khi key không có dạng key chính thức. Mỗi key trong danh sách đi kèm máy chủ riêng, nên dùng xen kẽ được key proxy và key do Anthropic/OpenAI cấp.

- Thẻ **Anthropic** dùng cho proxy có định dạng Anthropic (`/v1/messages`); thẻ **OpenAI** dùng cho proxy có định dạng OpenAI (`/responses` hoặc `/chat/completions`).
- Tên model do proxy quy định. Nếu proxy không cung cấp danh sách model, tự thêm model ID ở trang **Models**.
- Nội dung bạn gửi sẽ đi qua máy chủ đó, và chi phí do bên quản lý proxy tính.

![Màn hình Providers](docs/images/light-providers.png)

### 3. Kết nối Claude Code, Codex (và Claude Desktop, thử nghiệm)

![Màn hình Kết nối](docs/images/light-connections.png)

Bấm **Kết nối**, chọn tool được phép (mặc định chỉ tool miễn phí; tool tính phí luôn có cảnh báo), xem trước chính xác thay đổi (token được che), rồi bấm **Xác nhận và ghi**. App backup cấu hình trước khi ghi và chỉ thêm mục `modelbridge`, không đụng các MCP server khác. Sau đó **khởi động lại Claude Code hoặc Codex**. Thẻ chuyển sang **Đã kết nối** khi client thực sự gọi ModelBridge lần đầu.

- **Ngắt kết nối**: gỡ mục `modelbridge` và thu hồi token.
- **Khôi phục backup**: đưa cấu hình client về bản trước khi app sửa.
- Nếu không ghi tự động được, app hiện hướng dẫn thủ công kèm nút **Copy cấu hình**.

Client đã kết nối từ trước khi có `ask_claude`, `ask_codex`, `list_workspaces`, `delegate_task` sẽ thấy gợi ý **Cấp tool mới** trên thẻ (có cảnh báo vì các tool này dùng hạn mức gói hoặc tính phí).

### Workspaces cho `delegate_task`

![Màn hình Workspaces](docs/images/light-workspaces.png)

`delegate_task` chỉ chạy trong thư mục bạn thêm ở màn hình **Workspaces**. Client chỉ thấy id và tên workspace, không thấy đường dẫn.

- Mặc định **chỉ đọc**. Bật **Cho phép ghi** cần xác nhận; khi đó agent có thể sửa file trong thư mục đó, nên dùng thư mục là git repo để dễ xem và hoàn tác thay đổi.
- Không thể dùng thư mục home, gốc ổ đĩa hay thư mục dữ liệu ModelBridge làm workspace.
- Mỗi workspace hiện số lần đọc/ghi trong 30 ngày gần nhất.

### 4. Theo dõi token và chi phí

![Màn hình Token & chi phí](docs/images/light-usage.png)

Màn hình **Token & chi phí** cho biết token vào/ra, số ảnh và số request theo ngày, tuần, tháng, và nhóm theo provider, model hoặc client (ví dụ Claude Code dùng bao nhiêu so với Codex). Request qua tài khoản đã đăng nhập được tách riêng thành **Subscription** (trừ vào hạn mức gói, không bao giờ quy ra tiền); request qua API key là **API**. Số liệu là số thật provider trả về. Request không có dữ liệu được ghi **"Không rõ"**, không phải 0. Chi phí chỉ hiện khi bạn tự nhập bảng giá, và luôn có nhãn **Ước tính**: hóa đơn thật nằm ở trang billing của OpenAI và Anthropic (có liên kết trong app). Có nút **Xuất CSV**.

### 5. Chạy nền

![Tổng quan](docs/images/light-overview.png)

Đóng cửa sổ thì app thu xuống khay hệ thống (Windows) hoặc menu bar (macOS) và nhả bộ nhớ của giao diện; server vẫn phục vụ agent. Muốn tắt hẳn, chọn **Thoát hẳn** trong menu của biểu tượng. Trong **Cài đặt** có các tùy chọn: khởi động cùng máy, giao diện sáng/tối, tiếng Việt/English, port, thư mục output và các giới hạn.

### Gỡ cài đặt

Bấm **Ngắt kết nối** cho từng client trong app, chọn **Thoát hẳn** trong menu của biểu tượng, rồi gỡ app (Windows: Settings → Apps; macOS: xóa ModelBridge khỏi Applications). Dữ liệu (cài đặt, lịch sử, ảnh, API key) **được giữ lại**; cách xóa hẳn nằm trong [docs/BUILD_RELEASE.md](docs/BUILD_RELEASE.md#gỡ-cài-đặt).

---

## Dùng bằng dòng lệnh (CLI headless)

Phần dưới dành cho người quen terminal hoặc máy không có giao diện. Bản desktop và CLI **dùng chung dữ liệu**: cấu hình bằng CLI sẽ hiện ngay trong app, và ngược lại. Nếu đã cài app desktop, lệnh `modelbridge` đi kèm app chạy được ngay (xem [BUILD_RELEASE.md](docs/BUILD_RELEASE.md#bản-cài-gồm-những-gì)).

### Chạy từ mã nguồn

Cần [Rust](https://rustup.rs) (trên Windows kèm Visual Studio Build Tools, trên macOS kèm Xcode Command Line Tools). Riêng CLI không cần Node.js:

```bash
git clone <repo-url> Model-Bridge
cd Model-Bridge
cargo build --release -p modelbridge      # → target/release/modelbridge-cli
```

Để gõ ngắn gọn, hãy đặt alias `modelbridge` trỏ tới file đó. Cách build app desktop nằm trong [BUILD_RELEASE.md](docs/BUILD_RELEASE.md).

### Quickstart: dùng tài khoản Claude Code / Codex đã đăng nhập (khuyến nghị)

Đây là cách khuyến nghị nếu bạn đã có gói Claude hoặc ChatGPT; phần API key ở mục sau là tùy chọn.

Nếu máy đã cài và đăng nhập `claude` hoặc `codex`, ModelBridge có thể gọi chính CLI đó (provider `claude-cli`, `codex-cli`). Mức dùng sẽ trừ vào **hạn mức subscription** của bạn, không tính tiền API. ModelBridge không đọc file đăng nhập của CLI.

```bash
modelbridge provider check                    # dò CLI, phiên bản, trạng thái đăng nhập (miễn phí, không gọi model)
modelbridge provider status codex-cli
modelbridge provider set-path codex-cli "C:\Tools\codex.exe"   # nếu CLI không nằm trong PATH (--clear để bỏ)
# ask_claude / ask_codex / delegate_task cần model mặc định riêng cho từng provider (--scope)
modelbridge model refresh codex-cli && modelbridge model enable codex-cli default
modelbridge model set-default text codex-cli default --scope codex-cli
modelbridge model refresh claude-cli && modelbridge model enable claude-cli default
modelbridge model set-default text claude-cli default --scope claude-cli
modelbridge client add claude-code --grant ask_codex list_workspaces delegate_task --yes
modelbridge client add codex --grant ask_claude list_workspaces delegate_task --yes
modelbridge start                             # chạy server nền
```

`delegate_task` chỉ chạy trong **workspace** bạn đã đăng ký. Workspace mặc định chỉ đọc, và client chỉ thấy id, không thấy đường dẫn:

```bash
modelbridge workspace add "D:\Projects\game" --name game
modelbridge workspace list
modelbridge workspace allow-write <ws_id>     # cho agent SỬA file (có hỏi xác nhận; nên dùng git repo)
modelbridge workspace deny-write <ws_id>
modelbridge workspace rename <ws_id> <tên> / remove <ws_id> --yes
```

Client mới mặc định chỉ có các tool miễn phí (`list_available_models`, `get_model_capabilities`, `get_artifact`). Khi cấp tool tính phí, CLI hỏi xác nhận. Trong script, thêm `--yes` để bỏ qua bước hỏi.

### Quickstart với API key (nâng cao, tùy chọn)

Cần khi muốn tạo ảnh hoặc gọi thẳng OpenAI / Anthropic API. Mọi lời gọi tính phí vào tài khoản API của bạn.

```bash
# 1. Lưu API key: nhập ẩn, lưu trong OS keychain, rồi test kết nối miễn phí
modelbridge provider set-key openai
modelbridge provider set-key anthropic

# Key của LLM proxy: thêm địa chỉ của proxy (bỏ --base-url để quay về API chính thức)
#   modelbridge provider set-key anthropic --base-url https://llm.example.com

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

### Kết nối Claude Code và Codex

`modelbridge client add` in ra đúng các lệnh bên dưới, đã kèm sẵn token. ModelBridge **không tự sửa** cấu hình client; bạn tự chạy lệnh.

```bash
# Claude Code: HTTP (khuyến nghị)
claude mcp add --transport http --scope user modelbridge http://127.0.0.1:17890/mcp --header "Authorization: Bearer <token>"

# Codex: stdio (khuyến nghị)
codex mcp add modelbridge --env MODELBRIDGE_TOKEN=<token> -- "<đường dẫn ModelBridge>" --cli bridge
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
- [docs/ADR/](docs/ADR/): các quyết định kỹ thuật (vì sao dùng Tauri + Rust: [ADR 0008](docs/ADR/0008-tauri-rust.md))
- [docs/ADR/0007-cli-account-providers.md](docs/ADR/0007-cli-account-providers.md): provider dùng tài khoản Claude Code / Codex CLI (Draft)
- [docs/ModelBridge_Local_System_Design.md](docs/ModelBridge_Local_System_Design.md): tài liệu yêu cầu gốc
