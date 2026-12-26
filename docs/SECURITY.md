# Bảo mật — ModelBridge

## Mô hình mối đe dọa

| Tác nhân | Khả năng | Ta bảo vệ gì |
|---|---|---|
| Trang web độc hại mở trong trình duyệt của người dùng | Gửi request tới `127.0.0.1`, thử DNS rebinding | API key, quyền gọi tool tính phí, file trên máy |
| Process khác trên cùng máy, chạy dưới **user khác** | Kết nối cổng loopback | Như trên |
| Thiết bị khác trong LAN | Quét cổng | Toàn bộ server |
| Nội dung độc hại trong prompt, code hoặc output của model (prompt injection) | Điều khiển agent và model | Quyền, cấu hình, filesystem |
| Agent hoặc client được cấp quyền nhưng hành xử sai | Gọi tool hợp lệ | Chi phí API, dữ liệu của client khác |
| Agent con (Claude Code / Codex chạy bởi `ask_*`, `delegate_task`) bị prompt injection | Dùng tool của CLI trong cwd của nó | File ngoài workspace, workspace chỉ đọc, hạn mức gói, việc gọi lại ModelBridge (đệ quy) |

**Ngoài phạm vi**: malware chạy dưới **cùng user**. Nó có thể đọc keychain, `control.json` và cấu hình client, nên không có biện pháp ứng dụng nào ngăn được.

## Biện pháp và test kiểm chứng

| Biện pháp | Cài đặt | Test |
|---|---|---|
| Chỉ nghe trên `127.0.0.1`; kiểm tra `Host` (chống DNS rebinding) và `Origin` (403); giới hạn body (413) | [`server.rs`](../crates/modelbridge/src/server.rs) | `server.test.ts`: *needs a valid token, a loopback Host…*, *refuses malformed requests…* |
| Bearer bắt buộc cho mọi request MCP. Token 256 bit, chỉ lưu SHA-256, so sánh constant-time; rotate và revoke có hiệu lực ngay | [`clients.rs`](../crates/modelbridge/src/clients.rs) | `server.test.ts`: *permission, disabled-tool and token changes apply to the next request* |
| Quyền tool theo client; client mới chỉ có tool miễn phí; cấp tool tính phí phải xác nhận ở cả giao diện và Rust | [`clients.rs`](../crates/modelbridge/src/clients.rs), [`ipc.rs`](../crates/modelbridge/src/desktop/ipc.rs) | `tests/desktop.rs`: *paid_tools_and_writes_need_confirmation*; `cli.test.ts`; `ui.spec.ts` |
| Kênh điều khiển dùng secret riêng mỗi lần khởi động; token MCP không dùng được | [`server.rs`](../crates/modelbridge/src/server.rs) | `server.test.ts`: *access* |
| API key chỉ nằm trong kho bảo mật của hệ điều hành; không ghi ra đĩa, không nhận qua tham số dòng lệnh | [`credentials.rs`](../crates/modelbridge/src/credentials.rs), [`cli.rs`](../crates/modelbridge/src/cli.rs) | `cli.test.ts`: *stores a key from stdin without printing it…*, *never accepts or echoes a key…* |
| Che key và token trong log, lỗi, lịch sử; lỗi lạ không trả chi tiết cho client; không lưu prompt hay kết quả trừ khi bạn bật | [`redact.rs`](../crates/modelbridge/src/redact.rs), [`requests.rs`](../crates/modelbridge/src/requests.rs) | `redact.rs`; `server.test.ts`: *keeps keys, tokens and prompts out of the logs…* |
| Ảnh chỉ ghi trong thư mục được chọn: kiểm tra đường dẫn thật, chặn junction/symlink, không ghi đè, kiểm tra magic bytes. `get_artifact` chỉ nhận id và chỉ của chính client đó | [`artifacts.rs`](../crates/modelbridge/src/artifacts.rs), [`tools.rs`](../crates/modelbridge/src/tools.rs) | `artifacts.rs`; `server.test.ts`: *saves images…* |
| Không có tool shell, URL hay đường dẫn; tham số lạ bị từ chối. Code gửi đi review được bọc làm dữ liệu | [`tools.rs`](../crates/modelbridge/src/tools.rs) | `tools.rs`: *validation_messages…*, *review_parsing_never_invents* |
| Giới hạn tốc độ, đồng thời, hàng đợi, timeout; không tự gọi lại sau khi request có thể đã tính phí | [`requests.rs`](../crates/modelbridge/src/requests.rs) | `server.test.ts`: *lifecycle*, *maps provider errors…* |
| Base URL tùy chỉnh chỉ đặt được trong app hoặc CLI, không qua MCP. Không theo redirect, không nhận URL chứa mật khẩu. `http://` được phép (proxy nội bộ) nhưng app cảnh báo là không mã hóa. Biến test chỉ nhận loopback và bản phát hành của app bỏ qua | [`api_provider.rs`](../crates/modelbridge/src/api_provider.rs) | `api_provider.rs`: *base_urls_are_cleaned_up*; `base-url.test.ts`: *…never follows a redirect with the key*, *refuses unusable addresses…* |
| Mỗi API key chỉ được gửi tới máy chủ mà nó được nhập cho. Đổi máy chủ phải nhập lại key và dùng ô lưu mới, nên key còn trong cache của server không gặp địa chỉ mới | [`accounts.rs`](../crates/modelbridge/src/accounts.rs) | `desktop.rs`: *keys_keep_to_the_server…*; `base-url.test.ts`: *uses a proxy for Anthropic, and switches…* |

## Ứng dụng desktop

| Biện pháp | Cài đặt | Test |
|---|---|---|
| Trang web chỉ gọi được một lệnh (`ipc`) và các nút cửa sổ; không có quyền file, shell, plugin hay tạo cửa sổ | [`main.json`](../apps/desktop/src-tauri/capabilities/main.json) | `security.spec.ts`: *the page has no other commands…* |
| CSP chặt, không script nội tuyến, không gọi ra ngoài; chặn điều hướng và cửa sổ mới; liên kết ngoài chỉ `https:` và mở bằng trình duyệt | [`tauri.conf.json`](../apps/desktop/src-tauri/tauri.conf.json), [`window.rs`](../apps/desktop/src-tauri/src/window.rs) | `security.spec.ts` |
| Mỗi payload được kiểm tra, câu trả lời dựng theo từng trường: trang không bao giờ nhận key đầy đủ; token chỉ trả một lần | [`ipc.rs`](../crates/modelbridge/src/desktop/ipc.rs) | `tests/desktop.rs`: *keys_are_switched_without_ever_reaching_the_page*, *rejects_unknown_channels_and_payloads* |
| Cập nhật: chỉ nhận file của repo này, đúng kích thước và SHA-256 do GitHub công bố | [`updates.rs`](../crates/modelbridge/src/desktop/updates.rs) | `updates.rs`: *keeps_only_a_verified_download* |
| Sửa cấu hình client chỉ sau khi xem trước (token che) và xác nhận; backup 10 bản; chỉ mục `modelbridge` thay đổi, nếu không thì từ chối ghi | [`integrations.rs`](../crates/modelbridge/src/desktop/integrations.rs), [`toml_block.rs`](../crates/modelbridge/src/desktop/toml_block.rs) | `toml_block.rs`; `tests/desktop.rs`: *connects_codex…*, *claude_desktop…* |
| Kiểm thử qua stdin và cổng DevTools chỉ có trong bản debug | [`app.rs`](../apps/desktop/src-tauri/src/app.rs) | Xem xét mã |

## Provider dùng tài khoản CLI và workspace

Trạng thái: kiểm thử bằng CLI giả lập; **chưa** kiểm chứng với tài khoản Claude Code / Codex thật ([ADR 0007](ADR/0007-cli-account-providers.md)).

| Biện pháp | Cài đặt | Test |
|---|---|---|
| Chạy CLI không qua shell; prompt chỉ đi qua stdin; bỏ API key và mọi `MODELBRIDGE_*` khỏi môi trường; không nạp MCP server nào nên không gọi vòng lại | [`proc.rs`](../crates/modelbridge/src/proc.rs), [`cli_provider.rs`](../crates/modelbridge/src/cli_provider.rs) | `agents.test.ts`: *asks both agents without files, tools, keys…* |
| Hủy, timeout hoặc quá 8 MB output thì dừng **cả cây tiến trình** | [`proc.rs`](../crates/modelbridge/src/proc.rs) | `agents.test.ts`: *kills the whole CLI process tree…* |
| `ask_*` chạy trong thư mục tạm rỗng, không có tool; `delegate_task` chỉ trong workspace đã đăng ký, mặc định chỉ đọc; client không thấy đường dẫn | [`cli_provider.rs`](../crates/modelbridge/src/cli_provider.rs), [`tools.rs`](../crates/modelbridge/src/tools.rs) | `agents.test.ts`: *delegates inside registered workspaces only…*; `cli_provider.rs`: *args_keep_the_sub_agent_contained* |
| Workspace không được là thư mục home, gốc ổ đĩa hay thư mục dữ liệu; bật ghi phải xác nhận | [`repos.rs`](../crates/modelbridge/src/repos.rs) | `cli.test.ts`: *validates settings, clients and workspaces* |
| Nhiều tài khoản: mỗi tài khoản CLI có thư mục riêng do CLI chính thức tự ghi; biến môi trường có thể ghi đè phiên bị bỏ. Chỉ người dùng chuyển được, không tool MCP nào làm việc này | [`accounts.rs`](../crates/modelbridge/src/accounts.rs) | `tests/desktop.rs`: *cli_accounts_have_their_own_folder*; `cli_provider.rs`: *child_env_has_no_keys_and_one_login* |
| Nút đăng nhập mở terminal với file chạy do app tự tìm và tham số cố định; trang không đưa được gì vào dòng lệnh | [`terminal.rs`](../crates/modelbridge/src/desktop/terminal.rs) | `terminal.rs` |
| ModelBridge không đọc, sao chép hay chuyển tiếp file đăng nhập của CLI | Thiết kế | Xem xét mã |

## Rủi ro đã biết và chấp nhận

- **Chưa kiểm chứng với CLI thật** (provider `claude-cli`, `codex-cli`): flag và hình dạng output dựa trên `--help` và fixture tổng hợp. Xem "Chưa xác minh" trong [ADR 0007](ADR/0007-cli-account-providers.md).
- **Codex `ask` dùng sandbox `read-only`**, sandbox này vẫn cho CLI **đọc file** ngoài thư mục tạm (ví dụ trong home). Prompt injection trong câu hỏi có thể khiến Codex đọc và trả nội dung file về agent gọi.
- **Codex `delegate-write` dùng sandbox `workspace-write`**, vẫn cho chạy lệnh shell (bị giới hạn ghi trong workspace). Chưa đạt yêu cầu "không chạy lệnh shell" của spec; sẽ quyết định sau spike (chấp nhận hoặc tắt ghi cho Codex).
- **Claude `Edit`/`Write` chỉ ghi trong cwd**: chưa xác minh với CLI thật.
- **Codex đăng nhập bằng API key** (`codex login status` báo "API key configured", key nằm trong cấu hình của Codex chứ không phải env) thì lời gọi qua `codex-cli` có thể tính tiền API dù dashboard ghi là Subscription.
- **Workspace bật ghi**: agent có thể sửa hoặc xóa file trong thư mục đó. Nên dùng git repo để xem và hoàn tác.

- **Token nằm plaintext trong cấu hình client** (Claude Code `~/.claude.json`, Codex `config.toml`, Claude Desktop `claude_desktop_config.json`), kể cả khi ghi bằng kết nối một chạm. Đây là cơ chế mà client hỗ trợ. Token chỉ dùng được trên loopback, có thể rotate và revoke, và **không phải** provider key.
- **Backup cấu hình client** (`<thư mục dữ liệu>/integration-backups/`) là bản sao nguyên văn file của client, nên có thể chứa token ModelBridge cũ và secret của MCP server khác mà bạn tự cấu hình. Thư mục nằm trong vùng dữ liệu riêng của user; xóa thủ công nếu không cần.
- **Bản cài chưa ký số**: xem mục "Bản chưa ký" trong [BUILD_RELEASE.md](BUILD_RELEASE.md).
- **Hủy request với client đời 2025** là best-effort: nếu hai instance dùng chung một token và trùng JSON-RPC id thì có thể hủy nhầm. Khuyến nghị mỗi agent dùng một client.
- **macOS Keychain** có thể hỏi lại quyền sau khi cập nhật, vì app chưa ký bằng Developer ID.
- **Quyền file `control.json` trên Windows**: không có chmod; dựa vào ACL mặc định của `%APPDATA%` (riêng từng user).

## Báo cáo lỗ hổng

Đây là dự án local-first. Nếu phát hiện lỗ hổng, hãy báo riêng cho người bảo trì repo, không mở issue công khai.
