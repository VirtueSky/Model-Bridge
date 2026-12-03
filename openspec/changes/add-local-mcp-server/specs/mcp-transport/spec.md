## Purpose

Cung cấp kết nối MCP local an toàn cho AI agent (Claude Code, Codex) qua Streamable HTTP trên loopback và qua stdio bridge, đồng thời quản lý vòng đời server.

## ADDED Requirements

### Requirement: Loopback-only Streamable HTTP endpoint
Server SHALL phục vụ MCP qua Streamable HTTP theo đặc tả MCP tại đường dẫn `/mcp`. Server MUST chỉ bind vào địa chỉ loopback `127.0.0.1`, port mặc định là `17890` và có thể cấu hình.

#### Scenario: Start with default configuration
- **WHEN** server khởi động mà không có cấu hình port
- **THEN** server lắng nghe tại `http://127.0.0.1:17890/mcp`

#### Scenario: Not reachable from non-loopback interface
- **WHEN** một máy khác trong LAN kết nối tới IP LAN của máy chạy server ở port đã cấu hình
- **THEN** kết nối bị từ chối vì server không bind vào interface đó

#### Scenario: Reject non-loopback bind configuration
- **WHEN** người dùng cấu hình host bind là `0.0.0.0` hoặc một địa chỉ không phải loopback
- **THEN** server từ chối khởi động và báo lỗi cấu hình

### Requirement: Host and Origin validation
Server MUST từ chối request có header `Host` không thuộc danh sách loopback hợp lệ (`127.0.0.1:<port>`, `localhost:<port>`). Server MUST từ chối request có header `Origin` không nằm trong allowlist, để chống DNS rebinding. Request không có `Origin` (client không phải trình duyệt) được phép đi tiếp tới bước xác thực.

#### Scenario: DNS rebinding attempt
- **WHEN** request tới `/mcp` có `Host: evil.example.com:17890`
- **THEN** server trả HTTP 403 và không xử lý MCP message

#### Scenario: Disallowed browser origin
- **WHEN** request có `Origin: https://evil.example.com`
- **THEN** server trả HTTP 403

#### Scenario: CLI client without Origin
- **WHEN** request có `Host: 127.0.0.1:17890`, không có `Origin` và có token hợp lệ
- **THEN** request được xử lý bình thường

### Requirement: MCP protocol lifecycle
Server SHALL hỗ trợ `tools/list`, `tools/call`, structured tool results và protocol errors theo SDK MCP chính thức. Server phục vụ revision 2026-07-28 (stateless theo request) và client đời 2025 qua handshake `initialize` ở chế độ stateless. Server MUST NOT cấp hay yêu cầu `Mcp-Session-Id`.

#### Scenario: Modern client discovers tools
- **WHEN** client đã xác thực dùng revision 2026-07-28 gửi `tools/list`
- **THEN** danh sách tool chỉ gồm các tool đang bật mà client được phép dùng

#### Scenario: Legacy client handshake
- **WHEN** client đã xác thực gửi `initialize` với protocol version 2025 rồi gửi `tools/call` ở request sau
- **THEN** server trả `InitializeResult` hợp lệ không kèm session ID, và `tools/call` được xử lý mà không cần session

#### Scenario: Session-only methods
- **WHEN** client gửi HTTP `DELETE` hoặc `GET` (SSE độc lập) tới `/mcp`
- **THEN** server trả HTTP 405

### Requirement: Per-request authentication context
Mỗi HTTP request MUST được xác thực độc lập. Danh tính client và quyền tool MUST được xác định từ token của chính request đó, không suy ra từ request trước.

#### Scenario: Two clients interleaved
- **WHEN** client A và client B gửi request xen kẽ tới cùng endpoint
- **THEN** mỗi request chỉ thấy và gọi được các tool mà client sở hữu token của request đó được phép

### Requirement: Bounded request body
Server MUST giới hạn kích thước body của HTTP request. Request vượt giới hạn MUST bị từ chối trước khi parse.

#### Scenario: Oversized payload
- **WHEN** client gửi body lớn hơn giới hạn đã cấu hình
- **THEN** server trả HTTP 413 và không chuyển request tới tool

### Requirement: Minimal health endpoint
Server SHALL cung cấp endpoint `GET /health` trên cùng địa chỉ loopback. Endpoint chỉ trả trạng thái tối thiểu (status, version) và MUST NOT trả cấu hình model, thông tin credential, danh sách client hay nội dung người dùng.

#### Scenario: Health check
- **WHEN** gọi `GET http://127.0.0.1:17890/health`
- **THEN** server trả HTTP 200 với JSON chỉ chứa `status` và `version`

### Requirement: Port conflict handling
Nếu port đã bị process khác chiếm, server MUST thoát với thông báo lỗi rõ ràng gồm port bị xung đột. Server MUST NOT kết thúc hay can thiệp vào process khác.

#### Scenario: Port in use
- **WHEN** port 17890 đang bị process khác sử dụng và server khởi động
- **THEN** server thoát với exit code khác 0 và thông báo gợi ý đổi port, process kia vẫn chạy bình thường

### Requirement: Graceful shutdown
Khi nhận tín hiệu dừng (SIGINT/SIGTERM hoặc lệnh dừng), server SHALL ngừng nhận request mới. Request đang chạy được chờ hoàn tất trong một deadline, hết deadline thì bị cancel. Sau đó server đóng database rồi thoát mà không để lại child process.

#### Scenario: Shutdown with in-flight request
- **WHEN** server nhận SIGTERM trong khi một `generate_text` đang chạy
- **THEN** server từ chối request mới, chờ request đó tới deadline rồi cancel nếu chưa xong, ghi trạng thái cuối vào history và thoát

### Requirement: stdio bridge
Hệ thống SHALL cung cấp lệnh stdio bridge cho MCP client spawn. Bridge chuyển tiếp MCP message giữa stdin/stdout và endpoint HTTP local, đồng thời xác thực bằng Local Access Token. Bridge MUST chỉ ghi MCP message vào stdout; mọi log MUST ghi ra stderr.

#### Scenario: Client uses stdio
- **WHEN** MCP client spawn bridge với token hợp lệ trong biến môi trường rồi gửi `initialize` và `tools/list` qua stdin
- **THEN** client nhận được response MCP hợp lệ qua stdout giống như khi dùng HTTP trực tiếp

#### Scenario: Server not running
- **WHEN** bridge được spawn nhưng server local không chạy
- **THEN** bridge ghi lỗi rõ ràng ra stderr, trả MCP error cho request đang chờ và không ghi dữ liệu không phải MCP ra stdout

#### Scenario: Bridge has no provider key
- **WHEN** kiểm tra cấu hình cần thiết để chạy bridge
- **THEN** cấu hình chỉ chứa Local Access Token hoặc tham chiếu tới token đó, không bao giờ chứa Provider API Key
