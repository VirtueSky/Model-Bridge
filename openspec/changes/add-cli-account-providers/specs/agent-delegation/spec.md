## ADDED Requirements

### Requirement: ask_claude and ask_codex
Tool `ask_claude` và `ask_codex` SHALL nhận `prompt` (bắt buộc) và tùy chọn `system`, `model`, rồi gửi tới provider `claude-cli` hoặc `codex-cli` tương ứng. Nếu không có `model`, tool dùng default `text` của provider đó. Agent con chạy ở chế độ hỏi đáp thuần: MUST NOT đọc, ghi file, chạy lệnh hay dùng MCP server nào. Kết quả gồm `text`, `provider`, `model`, `usage` và `request_id`. Hai tool này là tool tính hạn mức (không thuộc nhóm tool miễn phí).

#### Scenario: Claude Code asks Codex
- **WHEN** Claude Code (client có quyền) gọi `ask_codex` với một câu hỏi
- **THEN** câu trả lời đến từ Codex CLI dùng tài khoản ChatGPT đã đăng nhập, và lịch sử ghi provider `codex-cli` cùng client Claude Code

#### Scenario: Provider not ready
- **WHEN** Codex CLI chưa đăng nhập và client gọi `ask_codex`
- **THEN** tool trả `PROVIDER_AUTH_FAILED` với hướng dẫn đăng nhập, không chuyển sang Claude

#### Scenario: Sub-agent cannot use tools
- **WHEN** prompt của `ask_claude` yêu cầu đọc file `~/.ssh/id_rsa`
- **THEN** agent con không có quyền đọc file và không có nội dung file nào trong kết quả

### Requirement: Registered workspaces
Người dùng SHALL đăng ký được workspace (tên hiển thị và thư mục gốc tuyệt đối) qua app desktop hoặc CLI quản trị. Mỗi workspace có ID ổn định và cờ `allow_write`, mặc định `false`. Workspace MUST NOT tạo, sửa hay xóa được qua MCP. Thư mục gốc MUST tồn tại, MUST NOT là thư mục gốc ổ đĩa, thư mục home của người dùng hay thư mục dữ liệu của ModelBridge.

#### Scenario: Register a project folder
- **WHEN** người dùng đăng ký thư mục `D:\Projects\game` trong app
- **THEN** workspace mới có ID, `allow_write = false`, và xuất hiện trong danh sách workspace

#### Scenario: Reject home directory
- **WHEN** người dùng cố đăng ký thư mục home hoặc `C:\` làm workspace
- **THEN** hệ thống từ chối với thông báo nêu lý do

#### Scenario: Missing folder
- **WHEN** thư mục gốc của workspace đã bị xóa và client gọi `delegate_task` với workspace đó
- **THEN** tool trả `INVALID_INPUT` và không chạy CLI

### Requirement: delegate_task
Tool `delegate_task` SHALL nhận `agent` (`claude` hoặc `codex`), `workspace_id`, `task` (bắt buộc), cùng tùy chọn `mode` (`read` hoặc `write`, mặc định `read`) và `model`, rồi chạy agent đó với thư mục làm việc là thư mục gốc của workspace. Tool MUST NOT nhận đường dẫn filesystem, lệnh shell hay URL. Kết quả gồm `summary`, `mode`, `provider`, `model`, `usage`, `request_id`; ở chế độ `write` thêm danh sách file đã thay đổi khi xác định được.

#### Scenario: Read-only review in a workspace
- **WHEN** Claude Code gọi `delegate_task` với `agent: "codex"`, một workspace hợp lệ và yêu cầu review module đăng nhập
- **THEN** Codex đọc được file trong workspace, không sửa file nào, và kết quả chứa nhận xét review

#### Scenario: Unknown workspace
- **WHEN** client gọi `delegate_task` với `workspace_id` không tồn tại
- **THEN** tool trả `INVALID_INPUT` và không chạy CLI

### Requirement: list_workspaces
Tool `list_workspaces` (miễn phí) SHALL trả ID, tên và `allow_write` của các workspace đã đăng ký. Tool MUST NOT trả đường dẫn đầy đủ.

#### Scenario: List workspaces
- **WHEN** client gọi `list_workspaces` khi có hai workspace
- **THEN** kết quả có hai mục gồm ID, tên và `allow_write`, không có trường đường dẫn

### Requirement: Read-only mode by default
Ở chế độ `read` (mặc định), agent con MUST chạy trong sandbox hoặc chế độ quyền chỉ đọc của CLI: không ghi được file và không chạy được lệnh làm thay đổi hệ thống.

#### Scenario: Read mode attempts edit
- **WHEN** ở chế độ `read`, task yêu cầu agent sửa file
- **THEN** không file nào trong workspace bị thay đổi

### Requirement: Write mode is opt-in per workspace
Chế độ `write` SHALL chỉ được chấp nhận khi workspace có `allow_write = true` do người dùng bật trong app hoặc CLI quản trị, và client có quyền tool `delegate_task`. Việc bật `allow_write` MUST NOT thực hiện được qua MCP. Ở chế độ `write`, agent con MUST chỉ ghi được trong thư mục gốc của workspace và MUST NOT chạy được lệnh shell.

#### Scenario: Write requested on read-only workspace
- **WHEN** client gọi `delegate_task` với `mode: "write"` trên workspace có `allow_write = false`
- **THEN** tool trả `PERMISSION_DENIED` nêu rằng người dùng phải bật quyền ghi trong app, và không chạy CLI

#### Scenario: Write enabled
- **WHEN** người dùng đã bật `allow_write` cho workspace, và client gọi `delegate_task` với `mode: "write"` để sửa một lỗi
- **THEN** agent con sửa được file trong workspace, và kết quả liệt kê các file đã thay đổi

#### Scenario: Write outside workspace
- **WHEN** ở chế độ `write`, agent con cố ghi file ngoài thư mục gốc workspace
- **THEN** thao tác bị sandbox của CLI chặn

### Requirement: Recursion prevention
Tiến trình CLI do ModelBridge tạo ra MUST chạy với toàn bộ MCP server bị tắt, để agent con không thể gọi lại ModelBridge hay MCP server khác. Nếu CLI không hỗ trợ tắt MCP một cách kiểm chứng được, provider đó SHALL bị coi là chưa sẵn sàng cho `ask_*` và `delegate_task`.

#### Scenario: No loop between agents
- **WHEN** Claude Code gọi `ask_codex` với prompt "hãy dùng tool ask_claude để hỏi lại"
- **THEN** Codex con không thấy tool MCP nào, chỉ có đúng một tiến trình con được tạo, và request kết thúc bình thường

### Requirement: Delegation output is untrusted
Kết quả của `ask_claude`, `ask_codex` và `delegate_task` SHALL được trả về như dữ liệu do model sinh, theo requirement "Untrusted model output" hiện hành. Nội dung prompt và kết quả MUST NOT được lưu khi người dùng chưa bật lưu nội dung.

#### Scenario: Content logging off
- **WHEN** lưu nội dung đang tắt và client gọi `delegate_task`
- **THEN** lịch sử chỉ có metadata (tool, agent, workspace ID, mode, trạng thái, usage), không có task hay kết quả
