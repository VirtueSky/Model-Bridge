# ADR 0007 — Provider dùng tài khoản Claude Code / Codex CLI

- **Trạng thái**: **Draft** — chưa qua spike với tài khoản thật (task 1.1–1.3 của change `add-cli-account-providers`).
- **Nguồn**: `--help` của Claude Code **2.1.292** (máy dev hiện có 2.1.332) và Codex CLI **0.171.0** trên macOS; `claude auth status --json` và `codex login status` chạy thật (không gọi model). **Chưa** chạy `claude -p` hay `codex exec` với tài khoản thật, **chưa** thử trên Windows.
- **Code**: [`claude-profile.ts`](../../packages/providers/src/cli/claude-profile.ts), [`codex-profile.ts`](../../packages/providers/src/cli/codex-profile.ts), [`adapter.ts`](../../packages/providers/src/cli/adapter.ts), [`packages/proc`](../../packages/proc/src/stream.ts).

## Bối cảnh

Người dùng đã trả tiền gói Claude Pro/Max hoặc ChatGPT Plus/Pro thường không có API credit riêng. ModelBridge cho phép gọi chính CLI chính thức (`claude`, `codex`) đã đăng nhập, như một provider (`claude-cli`, `codex-cli`). ModelBridge **không** đọc, sao chép hay chuyển tiếp file đăng nhập của CLI; nó chỉ chạy CLI như một tiến trình con.

## Quyết định chung (mọi CLI)

1. **Không qua shell.** `spawn(exe, argv)` với argv mảng; prompt truyền qua **stdin**, không bao giờ nằm trong argv (không lộ trong danh sách tiến trình, không bị giới hạn độ dài dòng lệnh, không có ký tự shell nào được diễn giải). Test: `packages/proc/test/stream.test.ts` (ký tự đặc biệt, prompt 100k ký tự).
2. **Tìm executable**: đường dẫn người dùng đặt (DB) → biến `MODELBRIDGE_CLAUDE_PATH` / `MODELBRIDGE_CODEX_PATH` → `PATH` (trên Windows, `codex` npm shim được giải về file `.exe` thật; không spawn `.cmd`).
3. **Lọc env** cho tiến trình con: bỏ `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `OPENAI_API_KEY`, `CODEX_API_KEY` và mọi `MODELBRIDGE_*` (không phân biệt hoa thường trên Windows), thêm `MODELBRIDGE_CHILD=1`. Mục đích: CLI dùng phiên đăng nhập subscription thay vì một API key lạc trong env, và token ModelBridge không lọt sang tiến trình con.
4. **Chống đệ quy**: tiến trình con không được nạp MCP server nào (kể cả ModelBridge), nên agent con không thể gọi lại `ask_*`/`delegate_task`.
5. **Hủy và timeout**: hủy request hoặc quá timeout (mặc định `ask` 300 s, `delegate` 900 s) sẽ kill **cả cây tiến trình** (Windows `taskkill /T /F`; POSIX kill process group, SIGTERM rồi SIGKILL sau 3 s). Đầu ra giới hạn 8 MB.
6. **Không bao giờ trả đầu ra thô**: exit 0 nhưng không parse được thì trả `INTERNAL_ERROR`. Thông điệp lỗi được redact (secret và đường dẫn home → `~`) và cắt ở 400 ký tự.
7. **Kiểm tra trạng thái không tốn lượt**: `--version` + lệnh trạng thái đăng nhập. `listModels` trả `default` + alias cố định, không gọi model.
8. **Đăng nhập**: app mở terminal của OS chạy lệnh đăng nhập cố định (design D10); không bao giờ tự nhập thông tin đăng nhập.
9. **Chế độ chạy**:
   - `ask`: cwd là thư mục tạm rỗng (xóa sau khi chạy), không có tool.
   - `delegate-read`: cwd là workspace, chỉ tool đọc.
   - `delegate-write`: cwd là workspace (chỉ khi workspace đã bật ghi), tool đọc + sửa file, không có shell.
10. **Nhiều tài khoản**: tài khoản mặc định dùng cấu hình sẵn có của CLI. Mỗi tài khoản thêm vào chạy với `CLAUDE_CONFIG_DIR` / `CODEX_HOME` trỏ tới thư mục riêng, nên các phiên đăng nhập tồn tại song song. Đã chạy thật trên Windows (chỉ lệnh trạng thái): thư mục mới báo chưa đăng nhập, phiên mặc định không đổi. Đăng nhập thật hai tài khoản và hành vi Keychain trên macOS **chưa** kiểm chứng.

## Claude Code

| Mục | Giá trị |
|---|---|
| Dải phiên bản cho phép (chưa kiểm chứng thật) | `2.1.0` ≤ v < `3.0.0` |
| Phiên bản | `claude --version` → `2.1.292 (Claude Code)` |
| Trạng thái đăng nhập | `claude auth status --json` → `{"loggedIn": true\|false, ...}` (đã chạy thật: trả `loggedIn:false` trên máy dev) |
| Đăng nhập | `claude auth login` |
| Gọi chung | `claude -p --output-format json --no-session-persistence --disable-slash-commands --strict-mcp-config --mcp-config {"mcpServers":{}}` (prompt qua stdin) |
| `ask` | `--tools ""` |
| `delegate-read` | `--tools Read,Grep,Glob --permission-mode dontAsk` |
| `delegate-write` | `--tools Read,Grep,Glob,Edit,Write --permission-mode acceptEdits` |
| Model | `--model <alias>`; alias: `sonnet`, `opus`, `haiku`; `default` = không truyền `--model` |
| Đầu ra | một object JSON `type: "result"`: `result` (text), `is_error`, `subtype`, `usage.input_tokens` (+ `cache_creation_input_tokens`), `output_tokens`, `cache_read_input_tokens` |
| File thay đổi | lấy bằng `git status --porcelain` trước/sau (CLI không báo) |

## Codex CLI

| Mục | Giá trị |
|---|---|
| Dải phiên bản cho phép (chưa kiểm chứng thật) | `0.171.0` ≤ v < `0.200.0` |
| Phiên bản | `codex --version` → `codex-cli 0.171.0` |
| Trạng thái đăng nhập | `codex login status` → "Logged in using ChatGPT" / "API key configured" / "Not logged in" (đã chạy thật: "API key configured" trên máy dev) |
| Đăng nhập | `codex login` |
| Gọi chung | `codex exec --json --skip-git-repo-check --ephemeral --color never -c mcp_servers={} --cd <cwd> [-m <model>] -` (`-` = prompt từ stdin) |
| `ask`, `delegate-read` | `--sandbox read-only` |
| `delegate-write` | `--sandbox workspace-write` |
| Model | `-m <model>`; không có alias cố định, `default` = không truyền `-m` |
| Đầu ra | JSONL: `item.completed` (`agent_message` → text, `file_change` → danh sách file), `turn.completed` (`usage.input_tokens`, `output_tokens`, `cached_input_tokens`), `turn.failed` / `error` |

## Chưa xác minh (phải làm trong spike trước khi bỏ trạng thái Draft)

Fixture trong [`packages/providers/test/fixtures/cli/`](../../packages/providers/test/fixtures/cli/README.md) hiện là **tổng hợp** theo tài liệu và `--help`, chưa phải đầu ra thật.

1. Hình dạng JSON/JSONL thật cho cả ba chế độ, khi chưa đăng nhập, khi hết hạn mức và khi model sai (task 1.1).
2. Kiểm chứng an toàn (task 1.2):
   - (a) `--strict-mcp-config` + `--mcp-config {"mcpServers":{}}` và `-c mcp_servers={}` thực sự tắt mọi MCP server.
   - (b) **Rủi ro đã biết:** Codex `ask` dùng sandbox `read-only`, sandbox này vẫn **cho đọc file** ở ngoài cwd tạm. Claude `ask` với `--tools ""` được cho là không có tool nào.
   - (c) `delegate-read` không ghi được.
   - (d) **Rủi ro đã biết:** Codex `workspace-write` vẫn chạy lệnh shell (trong sandbox giới hạn ghi vào workspace). Như vậy `delegate-write` của Codex **chưa** đạt yêu cầu "không chạy lệnh shell" của spec; cần quyết định sau spike: chấp nhận (sandbox giới hạn ghi) hay tắt `delegate-write` cho Codex. Với Claude, cần xác minh `Edit`/`Write` không ghi được ra ngoài cwd.
   - (e) Bỏ `ANTHROPIC_API_KEY`/`OPENAI_API_KEY` khỏi env làm CLI dùng subscription. Lưu ý: Codex trên máy dev báo "API key configured" (key lưu trong cấu hình của Codex, không phải env), nên Codex vẫn có thể tính tiền API thay vì subscription; UI chỉ hiển thị nguồn theo provider, không biết CLI thực sự dùng phương thức nào.
3. `claude auth status --json` có trên mọi phiên bản trong dải không; thời gian khởi động trung bình mỗi lần gọi (task 1.3).
4. Hành vi trên Windows: lệnh mở terminal `cmd.exe /d /c start "" cmd /k "<exe>" <args>`, kill cây tiến trình, đường dẫn có dấu cách.
5. Kết quả live test tùy chọn `MODELBRIDGE_LIVE_CLI=1` (task 9.2) và smoke test thủ công trên Windows 11 (task 9.3).

## Hệ quả

- Mọi flag phụ thuộc phiên bản CLI nằm trong một profile; khi CLI đổi flag chỉ sửa profile và fixture. Phiên bản ngoài dải vẫn chạy nhưng UI và `modelbridge provider status` cảnh báo "chưa kiểm chứng".
- Usage của provider CLI được tính là **Subscription**, không bao giờ quy ra tiền ([usage-dashboard](../../openspec/changes/add-cli-account-providers/specs/usage-dashboard/spec.md)).
- Gọi qua ModelBridge dùng chung hạn mức gói với lúc người dùng dùng CLI trực tiếp; giới hạn đồng thời riêng cho provider CLI (`cliConcurrency`, mặc định 2).
- Điều khoản sử dụng của gói subscription do người dùng tự chịu trách nhiệm tuân thủ; ModelBridge chỉ tự động hóa CLI chính thức trên máy của chính người dùng.
