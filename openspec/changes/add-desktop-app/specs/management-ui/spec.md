## Purpose

Giao diện quản lý ModelBridge cho người dùng không chuyên: thiết lập lần đầu có hướng dẫn và các màn hình cấu hình provider, model, client, tool, artifact, lịch sử và cài đặt, không cần dùng terminal.

## ADDED Requirements

### Requirement: First-run setup wizard
Khi chưa có provider nào được cấu hình, app SHALL hiển thị trình hướng dẫn gồm các bước: (1) nhập API Key OpenAI và/hoặc Anthropic, (2) test connection, (3) chọn model mặc định cho từng capability, (4) chọn thư mục output artifact, (5) bật server, (6) kết nối Claude Code/Codex bằng một chạm. Người dùng SHALL bỏ qua được và quay lại wizard sau.

#### Scenario: Complete wizard
- **WHEN** người dùng mới hoàn thành đủ 6 bước với một OpenAI key hợp lệ
- **THEN** server ở trạng thái `running`, có default model cho capability đã chọn và Claude Code đã được cấu hình kết nối

#### Scenario: Invalid key in wizard
- **WHEN** test connection ở bước 2 trả `PROVIDER_AUTH_FAILED`
- **THEN** wizard hiển thị lỗi dễ hiểu kèm liên kết trang quản lý API key của provider, và không cho sang bước 3 với provider đó

### Requirement: Explain API billing
Ở bước nhập key và trên màn hình Providers, UI SHALL giải thích rằng các lời gọi dùng API Key tính phí vào tài khoản API của người dùng, và gói subscription ChatGPT/Claude không thay thế API credit.

#### Scenario: Key entry notice
- **WHEN** người dùng mở form nhập API Key
- **THEN** UI hiển thị thông báo về tính phí API

### Requirement: Overview screen
Màn hình Overview SHALL hiển thị: trạng thái server, endpoint, uptime, số request hôm nay, token hôm nay, lỗi gần đây và các client đã kết nối gần đây.

#### Scenario: Overview with recent error
- **WHEN** request gần nhất thất bại với `RATE_LIMITED`
- **THEN** Overview hiển thị lỗi đó với mã và thời điểm, không có nội dung prompt

### Requirement: Providers screen
Màn hình Providers SHALL cho phép thêm, thay và xóa API Key (xóa có xác nhận), test connection, bật/tắt provider, và hiển thị key ở dạng masked.

#### Scenario: Replace key
- **WHEN** người dùng thay OpenAI key bằng key mới
- **THEN** key mới có hiệu lực cho request tiếp theo mà không cần restart server

### Requirement: Models screen
Màn hình Models SHALL hiển thị danh sách model với provider, capability, enabled, default, nguồn metadata và thời điểm kiểm tra. Màn hình cho phép refresh, thêm model ID tùy chỉnh, gán capability, bật/tắt và đặt default. Model phát hiện mới mà chưa có capability được đánh dấu rõ là "cần cấu hình".

#### Scenario: Refresh adds new models
- **WHEN** người dùng bấm Refresh cho OpenAI
- **THEN** model mới xuất hiện ở trạng thái disabled với nhãn "cần cấu hình"

### Requirement: Clients and Tools screens
Màn hình Clients SHALL liệt kê client, phân biệt rõ "đã cấu hình" với "đã kết nối" (theo `lastSeenAt`), và cho phép cấp/thu hồi quyền tool, rotate token, xóa client. Màn hình Tools SHALL cho phép bật/tắt tool ở cấp server và xem schema của tool. Cấp quyền tool tính phí MUST yêu cầu xác nhận.

#### Scenario: Grant paid tool
- **WHEN** người dùng bật quyền `generate_image` cho Codex
- **THEN** UI hiển thị hộp xác nhận về chi phí API trước khi lưu

### Requirement: Artifacts screen
Màn hình Artifacts SHALL hiển thị lưới ảnh preview, metadata, nút mở thư mục chứa file và nút xóa có xác nhận. Ảnh preview MUST được nạp qua kênh do main process kiểm soát, không qua đường dẫn `file://` tùy ý.

#### Scenario: Open containing folder
- **WHEN** người dùng bấm "Mở thư mục" ở một artifact
- **THEN** trình quản lý file của hệ điều hành mở đúng thư mục và chọn sẵn file đó

### Requirement: Request History screen
Màn hình Request History SHALL hiển thị danh sách request với thời điểm, client, tool, provider, model, trạng thái, thời lượng, token và mã lỗi. Danh sách có lọc theo trạng thái, client, provider và khoảng thời gian. UI MUST NOT hiển thị prompt hay response khi chưa bật opt-in lưu nội dung.

#### Scenario: Filter failed requests
- **WHEN** người dùng lọc trạng thái `failed` trong 7 ngày qua
- **THEN** chỉ các request thất bại trong khoảng đó được hiển thị

### Requirement: Settings screen
Màn hình Settings SHALL cho phép chỉnh: theme (sáng/tối/theo hệ thống), launch at login, background mode, tự bật server, port, thư mục output, timeout, concurrency, retention và opt-in lưu nội dung (có cảnh báo). Mọi giá trị MUST được validate giống CLI.

#### Scenario: Invalid timeout
- **WHEN** người dùng nhập timeout âm
- **THEN** UI báo lỗi tại trường đó và không lưu

### Requirement: UI states and accessibility
Mỗi màn hình SHALL có trạng thái rỗng, đang tải và lỗi rõ ràng. Mọi thao tác chính MUST dùng được bằng bàn phím. Giao diện hỗ trợ tiếng Việt và tiếng Anh.

#### Scenario: Keyboard navigation
- **WHEN** người dùng chỉ dùng Tab/Enter
- **THEN** người dùng điều hướng sidebar, mở được form nhập key và lưu được
