## Purpose

Định nghĩa contract ổn định của các MCP tool MVP mà agent dùng để gọi model của provider khác: tên, input/output, annotations và hành vi lỗi.

## ADDED Requirements

### Requirement: Tool contract completeness
Mỗi tool SHALL có tên ổn định, description rõ ràng cho agent, input schema được validate chặt (từ chối trường không xác định), output schema cho structured content và annotations chính xác. Tool chỉ đọc dữ liệu local có `readOnlyHint: true`. Tool gọi provider bên ngoài có `openWorldHint: true`.

#### Scenario: Unknown input field
- **WHEN** client gọi `generate_text` có thêm trường `shell_command`
- **THEN** tool trả `INVALID_INPUT` và không gọi provider

#### Scenario: Discovery exposes schemas
- **WHEN** client gọi `tools/list`
- **THEN** mỗi tool trả về có `inputSchema`, `outputSchema` và annotations

### Requirement: Structured results with real data only
Kết quả thành công SHALL chứa structured content tuân theo output schema, gồm tối thiểu `request_id`, `provider`, `model`, `duration_ms`. Tool MUST NOT trả kết quả giả lập. `usage` chỉ có giá trị khi provider trả dữ liệu usage, nếu không thì là `null`.

#### Scenario: Provider omits usage
- **WHEN** provider không trả thông tin usage
- **THEN** trường `usage` trong kết quả là `null`

### Requirement: Tool errors via MCP error mechanism
Lỗi khi thực thi tool SHALL được trả dưới dạng MCP tool error (`isError: true`). Nội dung lỗi gồm mã lỗi chuẩn hóa, thông báo có thể hành động, cờ `retryable` và `request_id`. Lỗi MUST NOT chứa stack trace hay secret.

#### Scenario: Provider rate limit
- **WHEN** OpenAI trả HTTP 429 trong `generate_image`
- **THEN** client nhận tool error với `code: "RATE_LIMITED"`, `retryable: true` và `request_id`

### Requirement: list_available_models
Tool `list_available_models` SHALL trả các model đang enabled cùng provider, capability, cờ default và trạng thái credential của provider. Tool nhận tham số tùy chọn `capability` để lọc. Tool MUST NOT gọi API provider.

#### Scenario: Filter by capability
- **WHEN** client gọi `list_available_models` với `capability: "image-generation"`
- **THEN** kết quả chỉ gồm model enabled có capability `image-generation`

### Requirement: get_model_capabilities
Tool `get_model_capabilities` SHALL nhận `model` (bắt buộc) và `provider` (tùy chọn). Tool trả capability và ràng buộc tham số đã biết của model (ví dụ giá trị `size`, `quality`, `output_format` hợp lệ). Ràng buộc chưa xác minh MUST được đánh dấu là unknown.

#### Scenario: Unknown model
- **WHEN** client hỏi capability của model không có trong registry
- **THEN** tool trả `MODEL_UNAVAILABLE`

### Requirement: generate_text
Tool `generate_text` SHALL nhận `prompt` (bắt buộc) và các tham số tùy chọn `system`, `provider`, `model`, `max_output_tokens`, `temperature`. Tool gọi model có capability `text` qua OpenAI hoặc Anthropic và trả `text`, `finish_reason`, `usage` cùng metadata chung.

#### Scenario: Codex asks Claude
- **WHEN** client gọi `generate_text` với `provider: "anthropic"` và model text đã bật
- **THEN** server gọi Anthropic API và trả văn bản do model sinh ra

#### Scenario: Prompt too large
- **WHEN** `prompt` vượt giới hạn kích thước đã cấu hình
- **THEN** tool trả `INVALID_INPUT` và không gọi provider

### Requirement: generate_image
Tool `generate_image` SHALL nhận `prompt` (bắt buộc) và các tham số tùy chọn `provider`, `model`, `size`, `quality`, `output_format`. Tool gọi model có capability `image-generation`, lưu ảnh vào artifact store, rồi trả `artifact_id`, `mime_type`, `file_path`, `size_bytes` cùng metadata chung.

#### Scenario: Claude Code generates a background
- **WHEN** client có quyền gọi `generate_image` với prompt và `size` hợp lệ cho model default
- **THEN** ảnh được lưu trong thư mục output được cấp quyền và kết quả chứa `artifact_id` cùng đường dẫn file

#### Scenario: Unsupported parameter value
- **WHEN** client truyền `size` không nằm trong ràng buộc đã biết của model
- **THEN** tool trả `INVALID_INPUT` nêu giá trị hợp lệ, không tự bỏ tham số và không gọi provider

#### Scenario: Output directory not configured
- **WHEN** chưa cấu hình thư mục output artifact
- **THEN** tool trả `ARTIFACT_IO_ERROR` trước khi gọi provider

### Requirement: Inline image content limit
Khi trả ảnh, tool SHALL kèm MCP image content nếu kích thước file không vượt giới hạn inline đã cấu hình. Nếu vượt, tool chỉ trả metadata và resource reference.

#### Scenario: Large image
- **WHEN** ảnh tạo ra lớn hơn giới hạn inline
- **THEN** kết quả không chứa base64 của ảnh mà có `artifact_id` và `file_path`

### Requirement: review_code
Tool `review_code` SHALL nhận `code` (bắt buộc, có giới hạn kích thước) và các tham số tùy chọn `language`, `focus` (`correctness`, `security`, `performance`, `readability`), `instructions`, `provider`, `model`. Tool chỉ gửi đoạn code được truyền vào. Kết quả gồm `summary` và `findings` (severity, title, detail, line nếu có).

#### Scenario: Structured review
- **WHEN** client gọi `review_code` với một hàm TypeScript và model đã bật có capability `code-review`
- **THEN** kết quả có `summary` và mảng `findings` theo output schema

#### Scenario: Model output not parseable
- **WHEN** model trả nội dung không parse được thành findings
- **THEN** kết quả có `parse_status: "unstructured"`, `findings` rỗng và văn bản review gốc trong `review_text`, không bịa findings

#### Scenario: No filesystem access
- **WHEN** client truyền đường dẫn file thay vì nội dung code
- **THEN** tool chỉ coi chuỗi đó là text và không đọc file từ đĩa

### Requirement: get_artifact
Tool `get_artifact` SHALL nhận `artifact_id` và tùy chọn `include_content` (mặc định `true`). Tool trả metadata artifact và nội dung ảnh nếu không vượt giới hạn inline. Tool MUST NOT nhận đường dẫn file tùy ý.

#### Scenario: Retrieve own artifact
- **WHEN** client đã tạo artifact gọi `get_artifact` với ID đó
- **THEN** tool trả metadata và nội dung ảnh

### Requirement: No arbitrary execution surface
Không tool nào SHALL nhận shell command, URL tùy ý để fetch hay đường dẫn filesystem tùy ý để đọc.

#### Scenario: Tool list audit
- **WHEN** kiểm tra input schema của mọi tool
- **THEN** không có trường nào được dùng để thực thi lệnh, fetch URL hay đọc file theo đường dẫn do client cung cấp
