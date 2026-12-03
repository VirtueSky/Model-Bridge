## Purpose

Cung cấp công cụ dòng lệnh local để người dùng cấu hình và vận hành ModelBridge MCP Server khi chưa có giao diện desktop: credential, model, client, cấu hình, lịch sử, artifact, chạy server và stdio bridge.

## ADDED Requirements

### Requirement: Local data initialization
CLI SHALL tạo thư mục dữ liệu ứng dụng theo chuẩn của hệ điều hành (Windows: `%APPDATA%`, macOS: `~/Library/Application Support`). Thư mục này có thể ghi đè bằng biến môi trường, và database được khởi tạo bằng migration versioned. Lần chạy sau SHALL áp dụng migration mới mà không xóa dữ liệu cũ.

#### Scenario: First run
- **WHEN** người dùng chạy lệnh bất kỳ lần đầu
- **THEN** thư mục dữ liệu và database được tạo, schema ở phiên bản mới nhất

#### Scenario: Upgrade
- **WHEN** database ở phiên bản schema cũ hơn bản cài mới
- **THEN** các migration còn thiếu được áp dụng trong transaction và dữ liệu hiện có được giữ nguyên

### Requirement: Provider commands
CLI SHALL có các lệnh: đặt hoặc thay key (input ẩn hoặc stdin), xóa key, test connection, bật/tắt provider và liệt kê provider kèm key dạng masked.

#### Scenario: Set and test key
- **WHEN** người dùng đặt OpenAI key rồi chạy test connection
- **THEN** CLI báo kết quả test, còn output và shell history không chứa key

### Requirement: Model commands
CLI SHALL có các lệnh: liệt kê model, refresh từ provider, thêm custom model ID kèm capability, bật/tắt model, gán capability và đặt default theo capability.

#### Scenario: Configure default image model
- **WHEN** người dùng refresh model OpenAI, bật một model image, gán `image-generation` rồi đặt default
- **THEN** `list_available_models` trả model đó với cờ default cho `image-generation`

### Requirement: Client commands
CLI SHALL có các lệnh: thêm client (in token một lần cùng hướng dẫn kết nối), liệt kê client kèm `lastSeenAt`, cấp/thu hồi quyền tool, rotate token và revoke client. Khi cấp quyền tool tính phí, CLI MUST hiển thị cảnh báo chi phí.

#### Scenario: Add client and show connection guide
- **WHEN** người dùng thêm client `claude-code`
- **THEN** CLI in token một lần, kèm hướng dẫn kết nối HTTP và stdio cho Claude Code và Codex có tham chiếu token qua biến môi trường. Hướng dẫn không chứa Provider API Key

#### Scenario: Grant paid tool
- **WHEN** người dùng cấp quyền `generate_image` cho một client
- **THEN** CLI cảnh báo rằng mỗi lời gọi tính phí vào tài khoản API của người dùng và yêu cầu xác nhận

### Requirement: Configuration commands
CLI SHALL cho phép xem và đặt cấu hình: port, thư mục output artifact, giới hạn đồng thời, kích thước hàng đợi, timeout, rate limit, giới hạn inline, thời hạn lưu history, bật/tắt tool ở cấp server và opt-in lưu nội dung. Giá trị MUST được validate trước khi lưu.

#### Scenario: Invalid port
- **WHEN** người dùng đặt port `70000`
- **THEN** CLI từ chối và giữ nguyên giá trị cũ

#### Scenario: Output directory must exist and be writable
- **WHEN** người dùng đặt thư mục output không tồn tại hoặc không ghi được
- **THEN** CLI báo lỗi và không lưu cấu hình

### Requirement: Serve command
CLI SHALL có lệnh chạy MCP Server ở foreground. Lệnh chỉ báo trạng thái "running" sau khi server đã lắng nghe thành công và health check đạt. Lệnh dừng gracefully khi nhận Ctrl+C.

#### Scenario: Start server
- **WHEN** người dùng chạy lệnh serve với cấu hình hợp lệ
- **THEN** CLI in endpoint `http://127.0.0.1:<port>/mcp` chỉ sau khi health check thành công

### Requirement: Background mode
CLI SHALL có lệnh `start` để chạy server nền, tách khỏi terminal. Trên Windows, server nền không mở cửa sổ console. Lệnh `start` chỉ trả về thành công sau khi health check của server nền đạt. Output của server nền ghi vào file log trong thư mục dữ liệu. Server nền vẫn chạy khi đóng terminal đã khởi động nó.

#### Scenario: Start in background and close terminal
- **WHEN** người dùng chạy `modelbridge start` rồi đóng cửa sổ terminal
- **THEN** server vẫn phục vụ tại endpoint đã cấu hình và `modelbridge status` ở terminal mới báo `running`

#### Scenario: Background start fails
- **WHEN** server nền không vượt qua health check trong thời gian chờ (ví dụ port bị chiếm)
- **THEN** `start` thoát với exit code khác 0, in lý do lỗi và đường dẫn file log, và không để lại process nền

### Requirement: Status command
CLI SHALL có lệnh `status` hiển thị: trạng thái (`running`/`stopped`), endpoint, PID, uptime và phiên bản. Trạng thái MUST lấy từ server thật qua health check và kênh điều khiển, không suy đoán từ file.

#### Scenario: Stale lock file
- **WHEN** file lock còn tồn tại nhưng process đã chết
- **THEN** `status` báo `stopped` và cho biết lock cũ đã được dọn

### Requirement: Authenticated local control channel
Server SHALL cung cấp kênh điều khiển local cho các thao tác quản trị runtime (status chi tiết, graceful stop). Kênh này MUST chỉ nghe trên loopback và MUST yêu cầu một admin secret được sinh ngẫu nhiên mỗi lần server khởi động. Secret chỉ lưu trong thư mục dữ liệu, với quyền file giới hạn cho user hiện tại. MCP client token MUST NOT dùng được cho kênh này.

#### Scenario: MCP token on control channel
- **WHEN** một request tới kênh điều khiển dùng Local Access Token của client MCP
- **THEN** request bị từ chối với HTTP 401

#### Scenario: Stop via control channel
- **WHEN** người dùng chạy `modelbridge stop`
- **THEN** CLI gửi lệnh stop qua kênh điều khiển, server thực hiện graceful shutdown, và CLI chỉ báo `stopped` sau khi process đã thoát

#### Scenario: Stop when not running
- **WHEN** người dùng chạy `modelbridge stop` khi không có server nào chạy
- **THEN** CLI báo server không chạy và không kết thúc process nào khác

### Requirement: Single server instance per profile
Trên cùng một thư mục dữ liệu, chỉ SHALL có một MCP Server chạy tại một thời điểm. Lần khởi động thứ hai MUST thoát với thông báo rằng server đã chạy.

#### Scenario: Second instance
- **WHEN** server đang chạy và người dùng chạy serve lần nữa với cùng profile
- **THEN** lần chạy thứ hai thoát với exit code khác 0 và server đầu tiên vẫn chạy

### Requirement: Bridge command
CLI SHALL có lệnh chạy stdio bridge, dùng được làm `command` trong cấu hình MCP của client.

#### Scenario: Bridge invoked by client
- **WHEN** MCP client spawn lệnh bridge với token trong biến môi trường
- **THEN** bridge kết nối tới server local và chuyển tiếp MCP message

### Requirement: History and artifact commands
CLI SHALL cho phép xem lịch sử request gần đây (chỉ metadata), liệt kê artifact và xóa artifact có xác nhận.

#### Scenario: View history
- **WHEN** người dùng xem 20 request gần nhất
- **THEN** CLI hiển thị ID, client, tool, provider, model, trạng thái, thời lượng, usage (hoặc `unknown`) và mã lỗi

### Requirement: Config changes apply without restart
Thay đổi về client, quyền, model, default, tool bật/tắt và credential qua CLI SHALL có hiệu lực với server đang chạy từ request tiếp theo. Riêng thay đổi port và host yêu cầu khởi động lại; CLI MUST thông báo điều đó.

#### Scenario: Revoke permission while running
- **WHEN** server đang chạy và người dùng thu hồi quyền `generate_text` của `codex`
- **THEN** lời gọi `generate_text` kế tiếp của `codex` bị từ chối với `PERMISSION_DENIED`
