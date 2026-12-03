## Purpose

Cho phép ứng dụng desktop khởi động, gắn vào, giám sát và dừng MCP Server local một cách tin cậy, với trạng thái phản ánh process thật và không để lại process mồ côi.

## ADDED Requirements

### Requirement: Server state machine
App SHALL quản lý server theo các trạng thái `stopped`, `starting`, `running`, `stopping` và `error`. App MUST NOT hiển thị `running` trước khi health check của server thành công.

#### Scenario: Start from UI
- **WHEN** người dùng bấm Start
- **THEN** trạng thái chuyển `starting`, và chỉ chuyển `running` sau khi health check đạt

#### Scenario: Start fails due to port conflict
- **WHEN** port cấu hình đang bị process khác chiếm
- **THEN** trạng thái chuyển `error` với thông báo xung đột port, gợi ý đổi port, và app không kết thúc process kia

### Requirement: Attach to externally started server
Nếu đã có server chạy cho cùng thư mục dữ liệu (ví dụ do `modelbridge start` khởi động), app SHALL phát hiện và gắn vào server đó qua kênh điều khiển, thay vì khởi động server thứ hai. Server được gắn vào được đánh dấu là "khởi động từ bên ngoài".

#### Scenario: Server started from terminal
- **WHEN** người dùng đã chạy `modelbridge start` rồi mới mở app
- **THEN** app hiển thị `running` với nguồn "terminal" và không spawn thêm server

### Requirement: Ownership-aware quit
Khi Quit, app SHALL dừng gracefully server **do app khởi động**, qua kênh điều khiển: ngừng nhận request, drain/cancel theo deadline, sau đó app thoát. Với server khởi động từ bên ngoài, app MUST hỏi người dùng có dừng server hay để nó tiếp tục chạy. App MUST NOT kết thúc process không thuộc ModelBridge.

#### Scenario: Quit with app-owned server
- **WHEN** người dùng chọn Quit ở tray trong khi server do app khởi động đang chạy
- **THEN** server dừng gracefully, sau đó không còn process ModelBridge nào chạy

#### Scenario: Quit with terminal-started server
- **WHEN** người dùng chọn Quit khi server được khởi động từ terminal
- **THEN** app hỏi "Dừng server hay để server tiếp tục chạy?" và thực hiện theo lựa chọn

#### Scenario: Graceful stop timeout
- **WHEN** server không thoát trong deadline sau lệnh stop
- **THEN** app chỉ buộc dừng đúng process con do chính app spawn và ghi log sự cố

### Requirement: Crash detection and bounded restart
Nếu server do app quản lý thoát bất thường, app SHALL tự khởi động lại với backoff, tối đa số lần cấu hình được trong một cửa sổ thời gian. Vượt giới hạn thì app chuyển `error` và thông báo cho người dùng kèm đường dẫn log.

#### Scenario: Repeated crash
- **WHEN** server crash 3 lần liên tiếp trong 1 phút với giới hạn là 3
- **THEN** app ngừng tự khởi động lại, hiển thị `error` và nút xem log

### Requirement: Renderer independence
Đóng, ẩn hoặc reload cửa sổ renderer MUST NOT làm dừng hay khởi động lại server.

#### Scenario: Reload UI
- **WHEN** renderer reload trong khi một `generate_image` đang chạy
- **THEN** request vẫn hoàn tất bình thường

### Requirement: Restart for configuration changes
Khi người dùng đổi port hoặc thiết lập cần khởi động lại, app SHALL thông báo và cho phép restart server ngay. Thay đổi không cần restart (key, model, quyền) MUST có hiệu lực mà không restart.

#### Scenario: Change port
- **WHEN** người dùng đổi port từ 17890 sang 17891 trong Settings
- **THEN** app hỏi có restart server không, và sau khi restart thì endpoint hiển thị là port mới
