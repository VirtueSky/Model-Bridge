# Tasks

> Điều kiện tiên quyết: `add-local-mcp-server` và `add-desktop-app` đã hoàn tất và được archive, để main spec có `model-registry`, `mcp-tools`, `management-ui`, `usage-dashboard`.

## 1. Spike kiểm chứng CLI (làm trước mọi việc khác)

- [ ] 1.1 Viết script spike (ngoài `src/`, ví dụ `scripts/spike-cli/`) chạy Claude Code CLI và Codex CLI thật trên Windows. Ghi lại phiên bản và đầu ra JSON/JSONL thật cho ba chế độ `ask`, `delegate-read`, `delegate-write`: text cuối, usage, sự kiện thay đổi file, lỗi khi chưa đăng nhập, lỗi khi truyền model sai. Lưu đầu ra (đã xóa thông tin cá nhân) làm fixture trong `packages/providers/test/fixtures/cli/`. Xác minh: có fixture cho cả hai CLI và cả ba chế độ
- [ ] 1.2 Kiểm chứng cơ chế an toàn bằng thử nghiệm thật: (a) tắt toàn bộ MCP ở tiến trình con, bằng prompt yêu cầu gọi một tool MCP; (b) chế độ `ask` không đọc được file, bằng prompt đọc một file cạnh cwd; (c) `delegate-read` không ghi được; (d) `delegate-write` không ghi được ra ngoài workspace và không chạy được lệnh shell; (e) xóa `ANTHROPIC_API_KEY`/`OPENAI_API_KEY` khỏi env làm CLI dùng subscription. Xác minh: bảng kết quả pass/fail cho từng mục
- [ ] 1.3 Tìm lệnh kiểm tra đăng nhập không tốn lượt và lệnh đăng nhập của mỗi CLI, cách hoạt động khi prompt truyền qua stdin, và thời gian khởi động trung bình. Ghi toàn bộ 1.1–1.3 vào `docs/ADR/0007-cli-account-providers.md` (flag đã chọn, dải phiên bản đã kiểm chứng, phần chưa xác minh). Mục nào ở 1.2 fail thì cập nhật design trước khi sang nhóm 2. Xác minh: ADR được review

## 2. Package `@modelbridge/proc`

- [ ] 2.1 Tạo `packages/proc`. Chuyển `findExecutable`, phần giải shim npm và `runCommand` từ `client-integrations/src/util.ts` sang; `client-integrations` import lại. Xác minh: toàn bộ test hiện có của `client-integrations` vẫn pass, và `boundaries.test.ts` vẫn pass
- [ ] 2.2 Thêm `runStreaming`: `shell: false`, `windowsHide`, prompt qua stdin, đọc theo dòng, giới hạn dung lượng đầu ra, timeout, `AbortSignal`, kill cả cây tiến trình (Windows dùng `taskkill /T /F`, POSIX kill process group), lọc env theo danh sách bỏ. Test với fixture node script: prompt có ký tự shell đặc biệt tới nguyên văn; prompt 100.000 ký tự; abort thì tiến trình cháu cũng chết (kiểm tra PID); timeout; đầu ra vượt giới hạn; env con không có các biến bị bỏ

## 3. Core: kiểu, router, ports

- [ ] 3.1 Thêm `claude-cli` và `codex-cli` vào `PROVIDER_IDS`; thêm `PROVIDER_KIND`; thêm capability `['text','code-review']` cho hai provider này; thêm các trường CLI vào `ProviderRecord`; thêm `cliConcurrency` và timeout `ask`/`delegate` vào `Settings`; thêm port `AgentRunner` và `WorkspaceRepo`. Xác minh: `pnpm -r typecheck` pass, unit test cho giá trị mặc định
- [ ] 3.2 Sửa `ModelRouter.resolve` theo D5: kiểm tra credential theo loại provider, không fallback giữa CLI và API key. Unit test cho các scenario của delta `model-registry` (CLI không key, CLI `logged_out`, CLI chưa tìm thấy, `QUOTA_EXCEEDED` không fallback) và các scenario cũ vẫn pass
- [ ] 3.3 Limiter của `RequestManager` dùng `cliConcurrency` cho provider `cli-session`. Test: giới hạn 2, ba request cùng lúc thì request thứ ba phải chờ

## 4. Storage: migration v3

- [ ] 4.1 Migration v3 theo D9 (cột provider, hai dòng provider mới, bảng `workspaces`, cột `requests.workspace_id` và `agent_mode`). Thêm repo provider cho trường mới và `WorkspaceRepo` có kiểm tra đường dẫn (tồn tại, `realpath`, không phải gốc ổ đĩa, home hay thư mục dữ liệu ModelBridge). Test: DB v2 có dữ liệu lên v3 không mất dữ liệu; bản đọc của v2 vẫn chạy trên DB v3 (như `db-v2-compat.test.ts`); từ chối `C:\` và home; trùng `root_path` bị từ chối
- [ ] 4.2 Tổng hợp usage có thêm chiều nguồn (`subscription` hoặc `api`) suy ra từ `PROVIDER_KIND`. Unit test cho aggregate

## 5. Adapter provider CLI

- [ ] 5.1 Viết `claude-profile.ts` và `codex-profile.ts` theo ADR 0007 (argv cho từng chế độ, parser, ánh xạ lỗi, dải phiên bản, alias model) cùng `createCliAdapter` dùng chung (`testConnection` = phát hiện + phiên bản + trạng thái đăng nhập, `listModels`, `validateModel`, `text`, `agent`). Test bằng fixture ở 1.1: parse đúng text và usage; usage thiếu thì `unknown`; chưa đăng nhập thì `PROVIDER_AUTH_FAILED`; hết hạn mức thì `QUOTA_EXCEEDED`; đầu ra hỏng thì `INTERNAL_ERROR`; thông điệp lỗi đã redact đường dẫn home
- [ ] 5.2 Kiểm tra argv sinh ra cho từng chế độ bằng fake CLI ghi lại args, env và stdin (mở rộng `fake-cli.cjs`): có cờ tắt MCP; `ask` không có tool; `delegate-read` không có tool ghi; `delegate-write` không có Bash; cwd đúng; prompt chỉ nằm trong stdin, không có trong argv
- [ ] 5.3 Danh sách file thay đổi theo D8 (sự kiện của CLI, fallback so `git status --porcelain`). Test với repo git tạm và với thư mục không phải git
- [ ] 5.4 Nối adapter vào `apps/local-server/src/context.ts`. Làm mới trạng thái đăng nhập khi khởi động và khi gặp `PROVIDER_AUTH_FAILED`. Biến `MODELBRIDGE_CLAUDE_PATH`/`MODELBRIDGE_CODEX_PATH` và đường dẫn trong DB ghi đè PATH. Integration test: server với fake CLI trả `generate_text` thành công khi không có API key nào

## 6. Tool MCP mới

- [ ] 6.1 Thêm schema Zod, contract và handler cho `ask_claude`, `ask_codex`, `list_workspaces`, `delegate_task`. Phân loại tool miễn phí/tính hạn mức; ghi `workspace_id` và `agent_mode` vào lịch sử; tôn trọng tùy chọn lưu nội dung. Cập nhật `docs/MCP_CONTRACTS.md` để `contracts-doc.test.ts` pass. Unit test cho từng scenario của spec `agent-delegation`: workspace không tồn tại, `workspace_id` là đường dẫn, write trên workspace chỉ đọc thì `PERMISSION_DENIED`, `list_workspaces` không lộ đường dẫn
- [ ] 6.2 Cập nhật test audit "No arbitrary execution surface" cho phép đúng một ngoại lệ là `delegate_task.workspace_id`. Không tool nào có trường path, command hay url. Xác minh: test audit pass
- [ ] 6.3 Integration test end-to-end qua HTTP MCP với fake CLI: Claude Code giả gọi `ask_codex` và `delegate_task` (read và write); hủy giữa chừng thì không còn tiến trình con; lịch sử và `usage_daily` ghi đúng provider, client và nguồn `subscription`

## 7. CLI quản trị

- [ ] 7.1 Thêm lệnh `modelbridge provider status|check|set-path` cho provider CLI, và `modelbridge workspace add|list|rename|remove|allow-write|deny-write`. `allow-write` cần `--yes` hoặc xác nhận. Test trong `apps/local-server/test/cli.test.ts`, và cập nhật phần CLI của README

## 8. Desktop UI

- [ ] 8.1 IPC và handler cho trạng thái provider CLI, kiểm tra lại, đặt đường dẫn, mở terminal đăng nhập theo D10, CRUD workspace và bật quyền ghi. Unit test handler: payload sai bị từ chối; lệnh mở terminal chỉ dùng argv cố định của profile
- [ ] 8.2 Màn hình Providers: hai thẻ tài khoản đặt trên cùng; API key chuyển vào mục "Nâng cao (tùy chọn)"; có thông báo về hạn mức subscription. Test Playwright với fake CLI: các trạng thái chưa cài, `logged_out`, `logged_in`; "Kiểm tra lại" cập nhật thẻ
- [ ] 8.3 Wizard: bước 1 chọn cách kết nối (mặc định dùng tài khoản); bước 2 kiểm tra CLI; bước 3 cho chọn default từ `claude-cli`/`codex-cli`; không bắt buộc API key. Test Playwright: hoàn thành wizard chỉ với fake CLI, không nhập key; luồng API key cũ vẫn pass
- [ ] 8.4 Màn hình Workspaces: thêm (chọn thư mục), đổi tên, xóa, bật quyền ghi có hộp thoại xác nhận. Test Playwright: hủy xác nhận thì `allow_write` vẫn `false`; thư mục home bị từ chối
- [ ] 8.5 Usage: tách nhãn Subscription/API; không có ô giá và không có số tiền cho provider CLI. Màn hình Connections gợi ý cấp quyền tool mới cho client cũ. Test với dữ liệu mẫu
- [ ] 8.6 Thêm toàn bộ chuỗi i18n mới cho vi và en. Xác minh: test kiểm tra hai file i18n có cùng tập key

## 9. Tài liệu và kiểm thử thật

- [ ] 9.1 Viết lại `README.md`: dùng tài khoản đã đăng nhập là đường chính, API key là tùy chọn nâng cao; thêm lưu ý hạn mức subscription và điều khoản sử dụng. Cập nhật `docs/ARCHITECTURE.md` (sơ đồ có provider CLI và `@modelbridge/proc`) và `docs/SECURITY.md` (workspace, write opt-in, chống đệ quy, lọc env). Xác minh: link nội bộ không gãy
- [ ] 9.2 Test live tùy chọn (`MODELBRIDGE_LIVE_CLI=1`, không chạy trên CI) gọi CLI thật cho `ask_claude`, `ask_codex` và `delegate_task` read. Xác minh: chạy pass trên máy thật, ghi kết quả vào `docs/TESTING.md`
- [ ] 9.3 Smoke test thủ công trên Windows 11 với tài khoản thật: cài app → wizard chọn tài khoản → kết nối Claude Code và Codex → từ Claude Code gọi `ask_codex`; từ Codex gọi `ask_claude`; `delegate_task` read rồi write trên một git repo thử → xem lịch sử và Usage → Quit thì không còn tiến trình `claude`/`codex` mồ côi. Ghi kết quả thật vào `docs/TESTING.md`

## Workflow follow-up

- Sau khi hoàn tất: archive change này sau `add-local-mcp-server` và `add-desktop-app`.
- Bản sau: hội thoại nhiều lượt (`resume`), streaming tiến độ của agent con.
