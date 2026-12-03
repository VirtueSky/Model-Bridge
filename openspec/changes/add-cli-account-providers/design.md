# Design

## Context

Động cơ của change: xem proposal.md, mục Why. Hiện trạng liên quan:

- `packages/core` định nghĩa port `ProviderAdapter` (`testConnection`, `listModels`, `validateModel`, `text?`, `image?`). `ToolService` → `RequestManager` → `ModelRouter` không phụ thuộc vào cách adapter gọi model. Vì vậy provider CLI chỉ cần là một adapter mới.
- Có ba chỗ gắn cứng với API key:
  - `PROVIDER_IDS = ['openai','anthropic']` và `PROVIDER_SUPPORTED_CAPABILITIES` (`core/src/types.ts`);
  - `ModelRouter.resolve` báo `PROVIDER_AUTH_FAILED` khi `credentialRef` rỗng;
  - wizard desktop bắt đầu bằng bước nhập key và chặn bước 3 khi không có provider test thành công.
- `RequestManager` đã có limiter đồng thời theo `providerId`, timeout bằng `AbortSignal`, hàng đợi và ghi `usage_daily`.
- `packages/client-integrations/src/util.ts` đã có `findExecutable` (kể cả cách giải shim `.cmd` của npm mà không cần shell) và `runCommand` dùng `execFile`. Cả hai đều dùng được cho việc phát hiện CLI.
- `core` không được có I/O (test `boundaries.test.ts`). Mọi việc spawn tiến trình phải nằm ngoài `core`.
- Main spec (`openspec/specs/`) đang trống. Các capability bị MODIFIED chỉ nằm trong hai change chưa archive, nên cần archive hai change đó trước.

## Goals / Non-Goals

**Goals:**
- Một lớp chạy tiến trình dùng chung, an toàn trên Windows và macOS (không shell, stdin, kill cây tiến trình, không hiện console). Cả adapter lẫn client-integrations dùng lớp này.
- Mọi flag phụ thuộc phiên bản CLI gom vào một chỗ ("profile" theo CLI), được kiểm chứng bằng spike và ghi trong ADR 0007.
- Provider API key không đổi hành vi, chỉ đổi vị trí trên UI.

**Non-Goals:**
- Hội thoại nhiều lượt (`resume`), streaming kết quả từng phần về client, hiển thị tiến độ của agent con.
- Sandbox riêng của ModelBridge: dựa hoàn toàn vào cơ chế quyền và sandbox của từng CLI.
- Linux (ngoài phạm vi desktop hiện tại, nhưng không cố ý chặn).

## Decisions

### D1. Provider ID riêng thay vì "chế độ xác thực" của provider cũ
Thêm `claude-cli` và `codex-cli` vào `PROVIDER_IDS`, kèm bảng tĩnh `PROVIDER_KIND: Record<ProviderId, 'api-key' | 'cli-session'>`.
- Thay thế đã cân nhắc: cho `anthropic` có hai chế độ (key hoặc CLI). Cách này bị loại vì model ID, usage, giới hạn đồng thời và lỗi của hai đường khác nhau. Gộp lại sẽ làm hỏng nguyên tắc "không fallback" và làm thống kê usage lẫn lộn.
- Hệ quả: `codex-cli` không trùng hãng với `openai` theo nghĩa routing. Client chọn rõ provider, hoặc dùng tool `ask_*`.

### D2. Package mới `@modelbridge/proc` cho việc chạy tiến trình
Chuyển `findExecutable`, phần giải shim npm và `runCommand` từ `client-integrations/util.ts` sang package mới. Thêm `runStreaming(exe, args, {cwd, env, stdin, signal, timeoutMs, onLine})`:
- `spawn` với `shell: false` và `windowsHide: true`.
- Ghi prompt vào stdin rồi đóng stdin.
- Đọc stdout theo dòng (JSONL), giới hạn tổng dung lượng đầu ra (mặc định 8 MB).
- Khi abort hoặc timeout, kill cả cây tiến trình: Windows dùng `taskkill /PID <pid> /T /F` (gọi qua `execFile`); POSIX spawn với `detached: true` rồi `process.kill(-pid, 'SIGTERM')`, sau 3 giây gửi `SIGKILL`.
- `client-integrations` import lại từ package này. `core` vẫn không có I/O.
- Thay thế đã cân nhắc: dùng thư viện như `execa` hay `tree-kill`. Bị loại vì logic hiện có đã xử lý `.cmd` mà không cần shell, và phần cần thêm nhỏ.

### D3. "CLI profile" gom mọi flag phụ thuộc phiên bản
Mỗi CLI có một profile (`packages/providers/src/cli/claude-profile.ts`, `codex-profile.ts`) gồm:
- dải phiên bản đã kiểm chứng;
- lệnh đọc phiên bản và lệnh kiểm tra đăng nhập;
- hàm dựng argv cho ba chế độ `ask`, `delegate-read`, `delegate-write`;
- parser kết quả: text cuối, usage, danh sách file thay đổi;
- bảng ánh xạ lỗi.

Adapter `createCliAdapter(profile, deps)` là phần chung. Khi CLI đổi flag, chỉ cần sửa profile và test fixture. Flag dự kiến (**phải được spike xác nhận**, ADR 0007 là nguồn chuẩn):

| Mục | Claude Code | Codex |
|---|---|---|
| Lệnh gọi | `claude -p --output-format json` | `codex exec --json --skip-git-repo-check` |
| Model | `--model <m>` (bỏ qua nếu `default`) | `-m <m>` (bỏ qua nếu `default`) |
| Tắt MCP | `--strict-mcp-config` với cấu hình rỗng | `-c mcp_servers={}` hoặc cơ chế tương đương |
| `ask` | không cho tool nào, cwd là thư mục tạm rỗng | `--sandbox read-only`, cwd là thư mục tạm rỗng |
| `delegate-read` | chỉ tool đọc (Read/Grep/Glob), cwd = workspace | `--sandbox read-only`, `--cd <workspace>` |
| `delegate-write` | thêm Edit/Write, `acceptEdits`, **không** Bash | `--sandbox workspace-write`, `--cd <workspace>` |
| Kiểm tra đăng nhập | `claude auth status` (nếu có) | `codex login status` |
| Lệnh đăng nhập | `claude` → `/login` hoặc `claude auth login` | `codex login` |

Tool mặc định của Claude Code ở chế độ `-p` không bao giờ hỏi quyền. Mọi tool ngoài danh sách cho phép đều bị từ chối, nên allowlist chính là ranh giới bảo mật.

### D4. Môi trường của tiến trình con
Tiến trình con kế thừa env của server, nhưng **xóa** các biến:
- `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `OPENAI_API_KEY`, `CODEX_API_KEY`: nếu còn, CLI sẽ âm thầm dùng API billing thay cho subscription;
- `MODELBRIDGE_*`: chứa token client.

Thêm biến `MODELBRIDGE_CHILD=1`, chỉ để ghi log và chẩn đoán. Tắt MCP mới là cơ chế chống đệ quy chính, vì request MCP đi qua HTTP nên server không đọc được env này.

### D5. Routing và trạng thái sẵn sàng
- `ProviderRecord` thêm `executablePath`, `cliVersion`, `authStatus` (`logged_in | logged_out | unknown`) và `authCheckedAt`.
- `ModelRouter.resolve` kiểm tra theo `PROVIDER_KIND`:
  - provider `api-key` giữ nguyên;
  - provider `cli-session` bị từ chối khi chưa tìm thấy executable (`MODEL_UNAVAILABLE`) hoặc `authStatus === 'logged_out'` (`PROVIDER_AUTH_FAILED`);
  - trạng thái `unknown` vẫn cho chạy, và lỗi thật từ CLI sẽ quyết định.
- Trạng thái được làm mới khi người dùng bấm "Kiểm tra lại", khi server khởi động, và khi một request trả `PROVIDER_AUTH_FAILED`.

### D6. Model của provider CLI
- `listModels` trả `default` (dùng model mặc định trong cấu hình của CLI, không truyền `--model`) cộng các alias ghi trong profile đã kiểm chứng: Claude dùng `sonnet`, `opus`, `haiku`; Codex dùng danh sách trong ADR. Không gọi model nào để liệt kê.
- Cách này vẫn thỏa "No hardcoded model IDs": server khởi động được với registry rỗng, và alias chỉ xuất hiện khi người dùng bấm refresh.
- `PROVIDER_SUPPORTED_CAPABILITIES` cho cả hai là `['text','code-review']`.
- `validateModel` của CLI trả `true` cho alias trong profile. Model tùy chỉnh được coi là `unknown` cho tới lần gọi đầu.

### D7. Tool mới trong `core`
- `TOOL_NAMES` thêm `ask_claude`, `ask_codex`, `delegate_task` (nhóm `PAID_TOOLS`, theo nghĩa "tốn hạn mức") và `list_workspaces` (nhóm `FREE_TOOLS`).
- `ask_*` là lối tắt của `generate_text` với provider cố định.
- `delegate_task` cần một capability riêng ở adapter, vì nó vượt ra ngoài `TextGenerator`. Thêm port tùy chọn `AgentRunner.runTask({ mode, cwd, task, model }, signal)` vào `ProviderAdapter`. Chỉ adapter CLI cài đặt port này.
- Thêm `WorkspaceRepo` vào ports. `ToolService` tự giải `workspace_id` thành đường dẫn và kiểm tra `allow_write`. Client không bao giờ gửi đường dẫn.
- Thêm timeout `ask` (mặc định 300 giây) và `delegate` (mặc định 900 giây) vào `Settings.timeoutsMs`. Thêm `cliConcurrency` (mặc định 2) dùng cho limiter của provider CLI, không dùng chung `perProviderConcurrency`.

### D8. Danh sách file thay đổi ở chế độ write
- Ưu tiên lấy từ sự kiện có cấu trúc của CLI (Codex có sự kiện thay đổi file).
- Nếu workspace là git repo, so `git status --porcelain` trước và sau khi chạy. Thao tác này chỉ đọc, chạy bằng `@modelbridge/proc`.
- Không xác định được thì bỏ trường này, không đoán.

### D9. Lưu trữ: migration v3
- `providers`: thêm 4 cột ở D5; chèn hai dòng `claude-cli` và `codex-cli` với `enabled = 1`.
- Bảng mới `workspaces(id TEXT PK, name TEXT NOT NULL, root_path TEXT NOT NULL UNIQUE, allow_write INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT)`.
- `requests`: thêm `workspace_id TEXT NULL` và `agent_mode TEXT NULL`. Đây là metadata, không phải nội dung.
- Nguồn usage `subscription` hay `api` suy ra từ `PROVIDER_KIND` khi tổng hợp, không cần cột mới trong `usage_daily`.
- Kiểm tra đường dẫn workspace (`realpath`, không phải gốc ổ đĩa, home hay thư mục dữ liệu) nằm ở storage/app, không nằm trong `core`.

### D10. Đăng nhập từ app
App không tự nhập thông tin đăng nhập. Nút "Đăng nhập" mở terminal của hệ điều hành chạy lệnh đăng nhập cố định trong profile:
- Windows: `cmd.exe /c start "" cmd /k <exe> <args>`, với đường dẫn exe đã được giải tuyệt đối và argv cố định, không có dữ liệu người dùng;
- macOS: `osascript` mở Terminal.

Sau đó người dùng bấm "Kiểm tra lại". Đây là chỗ duy nhất dùng shell, và đầu vào là hằng số.

### D11. CLI quản trị
Thêm các lệnh:
- `modelbridge provider status|check|set-path <claude-cli|codex-cli>`;
- `modelbridge workspace add|list|rename|remove|allow-write|deny-write`. Riêng `allow-write` cần `--yes` hoặc xác nhận tương tác.

## Risks / Trade-offs

- **[Flag CLI đổi theo phiên bản]** → Profile có dải phiên bản đã kiểm chứng, và UI cảnh báo khi phiên bản nằm ngoài dải. Fixture test dùng đầu ra thật đã ghi lại. Trước khi phát hành, chạy test live tùy chọn (`MODELBRIDGE_LIVE_CLI=1`).
- **[CLI không tắt được MCP hoặc tool một cách tin cậy]** → Theo spec, provider đó coi như chưa sẵn sàng cho `ask_*` và `delegate_task`. Spike phải chứng minh bằng test "prompt yêu cầu gọi tool".
- **[Tiến trình con dùng API key trong env thay vì subscription]** → Xóa biến theo D4, có test kiểm tra env truyền cho tiến trình con.
- **[Khởi động CLI chậm, vài giây mỗi lần]** → Timeout riêng cho `ask` và `delegate`. Không hứa độ trễ thấp.
- **[Dùng chung hạn mức subscription]** → Giới hạn đồng thời, rate limit theo client có sẵn, và thông báo trên UI.
- **[Agent ở chế độ write sửa nhầm file]** → Cần opt-in theo từng workspace kèm xác nhận, không có Bash, sandbox giới hạn trong workspace. Khuyến nghị dùng workspace là git repo để dễ hoàn tác, và UI hiện danh sách file đã đổi.
- **[Prompt injection từ file trong workspace]** → Kết quả được đánh dấu là nội dung không tin cậy (requirement hiện có). Chế độ read không ghi được gì. Chế độ write không có Bash.
- **[Điều khoản sử dụng]** → Chỉ gọi CLI chính chủ, không đọc token, chỉ dùng cá nhân trên máy local. README ghi rõ người dùng tự chịu trách nhiệm tuân thủ điều khoản của Anthropic và OpenAI.

## Migration Plan

1. Archive `add-local-mcp-server` và `add-desktop-app` (sau khi hoàn tất task còn lại) để main spec có các capability bị MODIFIED.
2. Migration v3 chỉ thêm bảng, cột và dòng, nên DB v2 lên v3 không mất dữ liệu. CLI/app bản cũ đọc DB v3 vẫn chạy với provider API key, vì bản cũ chỉ biết `openai` và `anthropic`. Cần test tương thích như `db-v2-compat.test.ts`.
3. Client đã kết nối từ trước không tự có tool mới. Màn hình Connections gợi ý cấp quyền `ask_*`, `delegate_task` và `list_workspaces`.
4. Rollback: cài lại bản cũ. Các cột và bảng thừa bị bỏ qua. Không có migration xuống.

## Open Questions

- Lệnh kiểm tra đăng nhập không tốn lượt của Claude Code ở phiên bản hiện hành là gì? Nếu không có, trạng thái để `unknown` và dựa vào lỗi thật (D5 đã xử lý).
- Codex CLI có lệnh liệt kê model không? Nếu không, chỉ dùng `default` cộng danh sách trong ADR (D6 đã xử lý).
