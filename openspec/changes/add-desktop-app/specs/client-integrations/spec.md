## Purpose

Cho phép người dùng kết nối Claude Code, Codex và Claude Desktop với ModelBridge MCP Server bằng một nút bấm, an toàn và có thể hoàn tác, mà không cần tự sửa file cấu hình hay chạy lệnh.

## ADDED Requirements

### Requirement: Client detection
App SHALL phát hiện client nào được cài trên máy (Claude Code, Codex, Claude Desktop) và trạng thái cấu hình ModelBridge của từng client: chưa cấu hình, đã cấu hình, đã kết nối (có request xác thực gần đây), cấu hình lỗi thời (token đã rotate, port khác).

#### Scenario: Codex not installed
- **WHEN** máy không có Codex
- **THEN** thẻ Codex hiển thị "Chưa cài đặt" kèm liên kết hướng dẫn cài đặt chính thức, và nút kết nối bị vô hiệu

#### Scenario: Stale configuration
- **WHEN** cấu hình Claude Code trỏ tới port 17890 nhưng server đang dùng port 17891
- **THEN** thẻ Claude Code hiển thị "Cấu hình lỗi thời" và nút "Cập nhật"

### Requirement: One-click connect
Bấm "Kết nối" cho một client SHALL thực hiện toàn bộ: tạo client ModelBridge và token mới, cấp quyền tool theo lựa chọn của người dùng, rồi ghi cấu hình MCP vào client sau khi người dùng xác nhận preview. Người dùng MUST NOT phải copy token hay chạy lệnh thủ công.

#### Scenario: Connect Claude Code
- **WHEN** người dùng bấm "Kết nối" trên thẻ Claude Code, chọn quyền và xác nhận
- **THEN** cấu hình MCP `modelbridge` được thêm vào Claude Code và thẻ chuyển sang "Đã cấu hình — đang chờ kết nối"

### Requirement: Permission selection during connect
Hộp thoại kết nối SHALL cho chọn tool được phép. Mặc định chỉ chọn tool miễn phí. Chọn tool tính phí (`generate_text`, `generate_image`, `review_code`) MUST kèm cảnh báo chi phí.

#### Scenario: Default permissions
- **WHEN** người dùng mở hộp thoại kết nối Codex
- **THEN** chỉ `list_available_models`, `get_model_capabilities`, `get_artifact` được chọn sẵn

### Requirement: Preview before write
Trước khi ghi, app SHALL hiển thị chính xác thay đổi sẽ được áp dụng: đường dẫn file hoặc lệnh sẽ chạy, và nội dung entry thêm vào, với token đã được che. Người dùng MUST xác nhận thì app mới ghi.

#### Scenario: Cancel at preview
- **WHEN** người dùng bấm Hủy ở bước preview
- **THEN** không file cấu hình nào thay đổi và client/token vừa tạo tạm thời bị xóa

### Requirement: Safe merge and backup
Khi ghi vào file cấu hình của client, app SHALL tạo bản backup có timestamp trước, sau đó chỉ thêm hoặc cập nhật entry `modelbridge`. App MUST giữ nguyên mọi entry và thiết lập khác. Nếu file có cú pháp không hợp lệ, app MUST dừng và không ghi.

#### Scenario: Existing MCP servers preserved
- **WHEN** file cấu hình Codex đã có 3 MCP server khác
- **THEN** sau khi kết nối, file có thêm `modelbridge`, 3 server cũ giữ nguyên nội dung và đã có file backup

#### Scenario: Corrupt config file
- **WHEN** file cấu hình của client không parse được
- **THEN** app báo lỗi, không ghi gì và đề xuất mở file để người dùng tự kiểm tra

### Requirement: Prefer official client mechanisms
Nếu client có lệnh CLI chính thức để thêm MCP server và lệnh đó hỗ trợ cấu hình cần thiết (bao gồm xác thực), app SHALL dùng lệnh đó. Lệnh được chạy với executable và args tường minh, không qua shell. Chỉ khi không có cơ chế chính thức phù hợp, app mới ghi file cấu hình trực tiếp theo quy tắc merge an toàn.

#### Scenario: Claude Code CLI available
- **WHEN** lệnh `claude` có trong PATH và hỗ trợ thêm MCP server có header
- **THEN** app dùng lệnh này với args tường minh thay vì sửa file trực tiếp

### Requirement: Transport selection per client
App SHALL chọn transport đã được xác minh cho từng client: HTTP có bearer token nếu client hỗ trợ, hoặc stdio qua `modelbridge bridge` đi kèm app nếu client chỉ hỗ trợ stdio (ví dụ Claude Desktop). Cấu hình MUST NOT chứa Provider API Key.

#### Scenario: Claude Desktop via stdio
- **WHEN** người dùng kết nối Claude Desktop
- **THEN** cấu hình dùng `command` trỏ tới CLI `modelbridge` đi kèm app với tham số `bridge`, và token chỉ có trong `env` của entry đó

### Requirement: Connection verification
Sau khi ghi cấu hình, app SHALL hướng dẫn người dùng khởi động lại client nếu cần, và theo dõi `lastSeenAt` để chuyển trạng thái sang "Đã kết nối" khi client gửi request xác thực đầu tiên. App MUST NOT báo "Đã kết nối" chỉ vì đã ghi cấu hình.

#### Scenario: Verified connection
- **WHEN** sau khi kết nối, người dùng mở Claude Code và Claude Code gọi `tools/list`
- **THEN** thẻ Claude Code chuyển sang "Đã kết nối" kèm thời điểm

### Requirement: Disconnect and rollback
Người dùng SHALL ngắt kết nối được một client: app gỡ entry `modelbridge` khỏi cấu hình client (không đụng entry khác) và revoke token. Người dùng SHALL khôi phục được cấu hình từ bản backup gần nhất do app tạo.

#### Scenario: Disconnect Codex
- **WHEN** người dùng bấm "Ngắt kết nối" Codex và xác nhận
- **THEN** entry `modelbridge` bị xóa khỏi cấu hình Codex, token bị revoke, và các MCP server khác của Codex không đổi

### Requirement: Manual fallback
Nếu không ghi tự động được (client không hỗ trợ, file bị khóa, không đủ quyền), app SHALL hiển thị hướng dẫn thủ công kèm nút copy cấu hình hoặc lệnh. Token chỉ được hiển thị trong hướng dẫn đó sau khi người dùng bấm hiện.

#### Scenario: Write permission denied
- **WHEN** file cấu hình client không ghi được
- **THEN** app hiển thị lỗi và hướng dẫn thủ công với nút "Copy cấu hình"
