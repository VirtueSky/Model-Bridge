## Purpose

Quản lý vòng đời của mỗi tool call từ lúc nhận đến lúc kết thúc: trạng thái, giới hạn đồng thời, timeout, cancellation, retry, chuẩn hóa lỗi và ghi lịch sử chỉ gồm metadata.

## ADDED Requirements

### Requirement: Request identity and states
Mỗi tool call SHALL được gán một request ID duy nhất. Request đi qua các trạng thái `pending → validating → authorized → running`, rồi kết thúc ở đúng một trạng thái cuối: `completed`, `failed`, `cancelled` hoặc `timed_out`.

#### Scenario: Single terminal state under race
- **WHEN** provider trả kết quả cùng lúc với tín hiệu cancel
- **THEN** request chỉ ghi nhận đúng một trạng thái cuối và client nhận kết quả nhất quán với trạng thái đó

### Requirement: Concurrency limits and bounded queue
Server SHALL giới hạn số request chạy đồng thời toàn server (mặc định 2) và theo từng provider. Cả hai giới hạn đều cấu hình được. Request vượt giới hạn chờ trong hàng đợi có kích thước tối đa. Khi hàng đợi đầy, request mới MUST bị từ chối ngay với `RATE_LIMITED`.

#### Scenario: Queue full
- **WHEN** đã có 2 request đang chạy, hàng đợi đầy và có thêm một `generate_image`
- **THEN** request mới nhận `RATE_LIMITED`, `retryable: true` và không gọi provider

### Requirement: Per-client rate limit
Server SHALL giới hạn số tool call của mỗi client trong một cửa sổ thời gian (cấu hình được). Request vượt giới hạn MUST bị từ chối với `RATE_LIMITED`.

#### Scenario: Client exceeds rate
- **WHEN** một client gửi số request vượt giới hạn trong cửa sổ hiện tại
- **THEN** request vượt bị từ chối với `RATE_LIMITED`, còn client khác không bị ảnh hưởng

### Requirement: Timeout
Mỗi request SHALL có timeout cấu hình được theo loại tool. Khi hết timeout, lời gọi provider bị hủy qua abort signal, request chuyển sang `timed_out` và client nhận lỗi `TIMEOUT`.

#### Scenario: Slow provider
- **WHEN** provider không phản hồi trước khi hết timeout của `generate_image`
- **THEN** client nhận `TIMEOUT` kèm `request_id` và history ghi trạng thái `timed_out`

### Requirement: Cancellation
Khi client ngắt HTTP request đang chờ kết quả, hoặc gửi MCP cancellation notification (`notifications/cancelled`) cho một request đang chờ hoặc đang chạy, server SHALL hủy request đó: bỏ khỏi hàng đợi, hoặc abort lời gọi provider theo kiểu best-effort, và ghi trạng thái `cancelled`. Hệ thống MUST NOT cam kết hoàn phí cho request đã gửi tới provider.

#### Scenario: Client disconnects during a call
- **WHEN** client đóng kết nối HTTP trong khi `generate_text` của nó đang chạy
- **THEN** lời gọi provider bị abort và history ghi `cancelled`

#### Scenario: Cancel queued request
- **WHEN** client cancel một request đang trong hàng đợi
- **THEN** request không bao giờ được gửi tới provider và history ghi `cancelled`

### Requirement: Safe retry policy
Server SHALL chỉ tự retry lỗi transient xảy ra trước khi provider nhận request (ví dụ lỗi kết nối khi thiết lập), với số lần retry có giới hạn. Server MUST NOT tự retry request generation có tính phí khi không chắc lần gọi trước đã thất bại (ví dụ timeout sau khi đã gửi, lỗi 5xx).

#### Scenario: Server error after submission
- **WHEN** `generate_image` nhận HTTP 500 từ provider
- **THEN** server không tự gọi lại mà trả lỗi với `retryable` phù hợp để client quyết định

### Requirement: Normalized error codes
Mọi lỗi trả cho client SHALL được ánh xạ về một trong các mã: `AUTH_REQUIRED`, `PERMISSION_DENIED`, `INVALID_INPUT`, `MODEL_UNAVAILABLE`, `CAPABILITY_UNSUPPORTED`, `PROVIDER_AUTH_FAILED`, `RATE_LIMITED`, `QUOTA_EXCEEDED`, `TIMEOUT`, `CANCELLED`, `ARTIFACT_IO_ERROR`, `INTERNAL_ERROR`.

#### Scenario: Provider quota exhausted
- **WHEN** provider báo tài khoản hết quota hoặc hết credit
- **THEN** client nhận `QUOTA_EXCEEDED` với thông báo kiểm tra billing của provider

#### Scenario: Unexpected exception
- **WHEN** xảy ra exception không lường trước trong tool handler
- **THEN** client nhận `INTERNAL_ERROR` với `request_id`, không có stack trace, còn chi tiết đã sanitize được ghi ở log local

### Requirement: Metadata-only request history
Server SHALL ghi lịch sử mỗi request gồm: ID, client, tool, provider, model, trạng thái, thời điểm bắt đầu, thời lượng, usage (nếu provider trả về) và mã lỗi. Mặc định, server MUST NOT lưu prompt, source code hay raw response. Usage và chi phí không có dữ liệu tin cậy MUST được ghi là unknown.

#### Scenario: History after review_code
- **WHEN** client gọi `review_code` thành công
- **THEN** history có bản ghi với metadata và không chứa nội dung code hay review

### Requirement: Optional content logging opt-in
Người dùng SHALL bật được việc lưu prompt và response vào history qua cấu hình tường minh. Hệ thống hiển thị cảnh báo khi bật. Nội dung lưu vẫn MUST được redaction secret.

#### Scenario: Enable content logging
- **WHEN** người dùng bật lưu nội dung
- **THEN** hệ thống hiển thị cảnh báo về dữ liệu nhạy cảm, và từ đó history lưu prompt/response đã redaction

### Requirement: History retention
Hệ thống SHALL xóa bản ghi history cũ hơn thời hạn lưu giữ đã cấu hình.

#### Scenario: Retention cleanup
- **WHEN** thời hạn lưu giữ là 30 ngày và có bản ghi 31 ngày tuổi
- **THEN** bản ghi đó bị xóa trong lần dọn dẹp kế tiếp

### Requirement: Normalized usage recording
Với mỗi request đã gửi tới provider, hệ thống SHALL ghi usage ở dạng chuẩn hóa: `input_tokens`, `output_tokens`, `cached_input_tokens` (nếu có), `image_count` và nguồn usage (`provider` hoặc `unknown`). Giá trị nào provider không trả về MUST được ghi là null, không ước lượng hay bịa số. Request thất bại hoặc bị hủy vẫn được ghi usage nếu provider đã trả usage.

#### Scenario: Anthropic text usage
- **WHEN** `generate_text` qua Anthropic hoàn tất và provider trả số token input/output
- **THEN** bản ghi request có `input_tokens` và `output_tokens` đúng như provider trả, nguồn usage là `provider`

#### Scenario: Image without token data
- **WHEN** `generate_image` hoàn tất nhưng provider không trả thông tin token
- **THEN** bản ghi có `image_count` bằng số ảnh đã tạo, các trường token là null và nguồn usage là `unknown`

### Requirement: Usage aggregates survive history retention
Hệ thống SHALL duy trì bảng tổng hợp usage theo ngày, provider, model và client. Bảng này được cập nhật khi request kết thúc và MUST NOT bị xóa khi dọn history theo retention, để thống kê dài hạn vẫn đúng.

#### Scenario: History pruned, usage kept
- **WHEN** bản ghi request 31 ngày tuổi bị xóa theo retention
- **THEN** tổng token của ngày đó trong bảng tổng hợp không thay đổi
