## Purpose

Giúp người dùng kiểm tra lượng token và số ảnh đã tiêu tốn khi agent gọi model qua ModelBridge, theo thời gian, provider, model và client, và chỉ dùng dữ liệu thật mà provider trả về.

## ADDED Requirements

### Requirement: Usage totals by period
Màn hình Usage SHALL hiển thị tổng input tokens, output tokens, cached input tokens, số ảnh và số request cho khoảng thời gian chọn: hôm nay, 7 ngày, 30 ngày, tháng này hoặc khoảng tùy chọn. Ngày được tính theo múi giờ local của máy.

#### Scenario: Last 7 days
- **WHEN** người dùng chọn "7 ngày"
- **THEN** UI hiển thị tổng token input/output, số ảnh và số request đúng bằng tổng của bảng usage theo ngày trong 7 ngày đó

### Requirement: Breakdown by provider, model and client
Màn hình Usage SHALL cho phép nhóm và lọc theo provider, model và client. Màn hình có biểu đồ token theo ngày và bảng chi tiết theo nhóm.

#### Scenario: Which client uses the most tokens
- **WHEN** người dùng nhóm theo client trong 30 ngày
- **THEN** bảng hiển thị từng client (ví dụ Claude Code, Codex) với token input/output và số request, sắp xếp giảm dần

#### Scenario: Filter by model
- **WHEN** người dùng lọc một model Anthropic cụ thể
- **THEN** biểu đồ và tổng chỉ tính request của model đó

### Requirement: Honest unknown usage
UI SHALL hiển thị số request không có dữ liệu usage (provider không trả). UI MUST NOT ước lượng token cho các request đó. Giá trị thiếu hiển thị là "Không rõ", không phải 0.

#### Scenario: Image requests without token data
- **WHEN** trong khoảng chọn có 5 request `generate_image` không có token data
- **THEN** UI hiển thị "5 request không có dữ liệu token" và các ô token tương ứng là "Không rõ"

### Requirement: Optional estimated cost
Người dùng SHALL nhập được bảng giá cho mỗi model (giá trên 1 triệu input tokens, trên 1 triệu output tokens, trên ảnh, đơn vị USD). Chỉ khi có bảng giá, UI mới hiển thị chi phí, luôn kèm nhãn "Ước tính" và ghi chú rằng hóa đơn thật nằm ở trang billing của provider. Request không có usage MUST bị loại khỏi ước tính, và UI nêu rõ việc loại này.

#### Scenario: No price configured
- **WHEN** chưa nhập bảng giá cho model nào
- **THEN** UI không hiển thị số tiền, chỉ hiển thị token và gợi ý nhập bảng giá nếu muốn ước tính

#### Scenario: Estimate with price
- **WHEN** model có giá 3 USD/1M input và 15 USD/1M output, và đã dùng 1.000.000 input cùng 100.000 output tokens
- **THEN** UI hiển thị "Ước tính: 4,50 USD"

### Requirement: Link to provider billing
Màn hình Usage SHALL có liên kết tới trang usage/billing chính thức của từng provider đã cấu hình, để người dùng đối chiếu số liệu thật.

#### Scenario: Open provider billing
- **WHEN** người dùng bấm "Xem trên OpenAI"
- **THEN** trình duyệt mặc định mở trang usage của OpenAI

### Requirement: CSV export
Người dùng SHALL xuất dữ liệu usage của khoảng và bộ lọc đang chọn ra file CSV, gồm các cột ngày, provider, model, client, request, input tokens, output tokens, cached input tokens, ảnh và số request không rõ usage. File không chứa prompt hay secret.

#### Scenario: Export
- **WHEN** người dùng xuất CSV 30 ngày và chọn nơi lưu
- **THEN** file CSV UTF-8 được ghi và tổng các cột khớp với số hiển thị trên UI

### Requirement: Live refresh
Dashboard Usage và Overview SHALL cập nhật trong vài giây sau khi một request kết thúc, khi màn hình đang mở, mà người dùng không phải tải lại.

#### Scenario: Request completes while viewing
- **WHEN** Claude Code gọi `generate_text` thành công trong lúc màn hình Usage đang mở
- **THEN** tổng token hôm nay tăng tương ứng mà người dùng không phải bấm refresh
