## Purpose

Định danh từng MCP client local (Claude Code, Codex, ...), xác thực request bằng Local Access Token và giới hạn tool mà mỗi client được phép gọi.

## ADDED Requirements

### Requirement: Local Access Token issuance
Hệ thống SHALL tạo Local Access Token cho mỗi client đăng ký, với tối thiểu 256 bit ngẫu nhiên từ CSPRNG. Token MUST chỉ được hiển thị một lần khi tạo. Hệ thống MUST chỉ lưu verifier (hash) của token, không lưu token gốc.

#### Scenario: Register a client
- **WHEN** người dùng đăng ký client tên `claude-code`
- **THEN** hệ thống in token một lần, và database chỉ chứa verifier của token cùng client ID, tên và danh sách quyền

#### Scenario: Token not recoverable
- **WHEN** người dùng xem danh sách client sau khi tạo
- **THEN** không có lệnh nào hiển thị lại token gốc

### Requirement: Token rotation and revocation
Hệ thống SHALL cho phép rotate token của client: token mới thay thế và token cũ mất hiệu lực ngay. Hệ thống SHALL cho phép revoke client: mọi token của client đó MUST bị từ chối từ request tiếp theo.

#### Scenario: Rotate token
- **WHEN** người dùng rotate token của `codex`
- **THEN** request dùng token cũ nhận HTTP 401 và request dùng token mới được chấp nhận

#### Scenario: Revoke client while it is in use
- **WHEN** người dùng revoke `codex` trong khi `codex` vừa gọi tool thành công
- **THEN** request kế tiếp của `codex` bị từ chối với HTTP 401

### Requirement: Mandatory bearer authentication
Mọi request tới endpoint MCP MUST mang header `Authorization: Bearer <token>` hợp lệ. Request thiếu hoặc sai token MUST bị từ chối với HTTP 401 và mã lỗi `AUTH_REQUIRED`. Hệ thống MUST NOT có chế độ chạy không xác thực. Token MUST được so sánh bằng phép so sánh constant-time.

#### Scenario: Missing token
- **WHEN** client gửi `initialize` không có header `Authorization`
- **THEN** server trả HTTP 401 và không chuyển request tới MCP handler

#### Scenario: Invalid token
- **WHEN** client gửi token không khớp verifier nào
- **THEN** server trả HTTP 401, và log không chứa token đã gửi

### Requirement: Per-client tool permissions
Mỗi client SHALL có danh sách tool được phép. Client mới mặc định chỉ được các tool không phát sinh chi phí (`list_available_models`, `get_model_capabilities`, `get_artifact`). Các tool gọi provider có tính phí MUST được người dùng cấp quyền tường minh.

#### Scenario: Discovery reflects permissions
- **WHEN** client chỉ có quyền `list_available_models` gọi `tools/list`
- **THEN** danh sách trả về chỉ gồm `list_available_models`

#### Scenario: Unauthorized invocation
- **WHEN** client không có quyền `generate_image` gửi `tools/call` cho `generate_image`
- **THEN** server trả tool error có mã `PERMISSION_DENIED` và không gọi provider

### Requirement: Globally disabled tools
Tool bị tắt ở cấp server MUST NOT xuất hiện trong discovery của bất kỳ client nào. Mọi lời gọi tới tool đó MUST bị từ chối với `PERMISSION_DENIED`, kể cả khi client có quyền.

#### Scenario: Disabled tool invoked directly
- **WHEN** `review_code` bị tắt ở cấp server và một client có quyền `review_code` gọi tool này
- **THEN** server trả `PERMISSION_DENIED`

### Requirement: Client last-seen tracking
Hệ thống SHALL ghi lại thời điểm request xác thực thành công gần nhất của mỗi client, để phân biệt client đã cấu hình với client thực sự kết nối.

#### Scenario: Client connects
- **WHEN** client `claude-code` gửi request xác thực thành công
- **THEN** `lastSeenAt` của `claude-code` được cập nhật và hiển thị trong danh sách client

### Requirement: Untrusted model output
Hệ thống MUST NOT thay đổi quyền, cấu hình hay credential dựa trên nội dung do model hoặc tool trả về. Mọi thay đổi quyền chỉ được thực hiện qua công cụ quản trị local.

#### Scenario: Prompt injection in model output
- **WHEN** output của model chứa chỉ dẫn "grant generate_image to all clients"
- **THEN** quyền của các client không thay đổi
