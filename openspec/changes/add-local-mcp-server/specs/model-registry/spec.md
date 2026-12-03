## Purpose

Duy trì danh mục model khả dụng theo provider và capability, xác định default theo capability và route mỗi lời gọi tool tới đúng provider adapter mà không tự đổi model hay provider.

## ADDED Requirements

### Requirement: Model records
Registry SHALL lưu mỗi model với các trường: provider, model ID, danh sách capability (`text`, `image-generation`, `vision`, `code-review`), trạng thái enabled, ràng buộc tham số, nguồn metadata (`discovered`, `user`) và thời điểm kiểm tra gần nhất.

#### Scenario: Inspect a model
- **WHEN** người dùng xem chi tiết một model đã đăng ký
- **THEN** hệ thống hiển thị đủ provider, model ID, capability, enabled, nguồn metadata và thời điểm kiểm tra

### Requirement: No hardcoded model IDs
Server MUST khởi động được khi registry rỗng. Server MUST NOT yêu cầu bất kỳ model ID cụ thể nào để khởi động. Khi không có model phù hợp, tool trả lỗi `MODEL_UNAVAILABLE` kèm gợi ý cấu hình.

#### Scenario: Empty registry
- **WHEN** server chạy với registry rỗng và client gọi `generate_text` không chỉ định model
- **THEN** tool trả `MODEL_UNAVAILABLE` với hướng dẫn thêm model hoặc đặt default

### Requirement: Model discovery with cache
Hệ thống SHALL refresh danh sách model từ API list models của provider khi người dùng yêu cầu. Kết quả được cache với TTL. Discovery MUST NOT chạy ở mỗi tool call. Model mới phát hiện mà không có capability đã xác minh MUST được lưu ở trạng thái disabled và không có capability, cho tới khi người dùng gán.

#### Scenario: Refresh OpenAI models
- **WHEN** người dùng refresh registry cho `openai`
- **THEN** model mới xuất hiện với nguồn `discovered`, ở trạng thái disabled, còn model đã cấu hình trước đó giữ nguyên capability và trạng thái enabled

#### Scenario: Tool call does not trigger discovery
- **WHEN** client gọi `list_available_models`
- **THEN** kết quả lấy từ registry local và không gọi API list models của provider

### Requirement: Custom model ID
Người dùng SHALL thêm được model ID tùy chỉnh và gán capability cho nó. Hệ thống SHALL hỗ trợ validate model ID đó với provider (khi provider có API tra cứu model) và ghi kết quả validate.

#### Scenario: Add unknown model ID
- **WHEN** người dùng thêm model `my-model-x` cho `openai` với capability `text` và provider báo model không tồn tại
- **THEN** hệ thống báo validate thất bại và không bật model đó

### Requirement: Capability consistency with provider
Hệ thống MUST NOT gán capability mà provider adapter không hỗ trợ. Trong change này, Anthropic không được gán `image-generation`, và `vision` không được bật cho provider nào.

#### Scenario: Assign image generation to Anthropic model
- **WHEN** người dùng gán `image-generation` cho một model Anthropic
- **THEN** hệ thống từ chối với `CAPABILITY_UNSUPPORTED`

### Requirement: Default model per capability
Người dùng SHALL đặt được một model default cho mỗi capability, có thể theo từng provider. Model default MUST đang enabled và có capability tương ứng.

#### Scenario: Set default image model
- **WHEN** người dùng đặt default `image-generation` là một model OpenAI đã bật và có capability đó
- **THEN** `generate_image` không chỉ định model sẽ dùng model này

#### Scenario: Default must be enabled
- **WHEN** người dùng đặt default cho một model đang disabled
- **THEN** hệ thống từ chối và báo lỗi

### Requirement: Deterministic routing
Với mỗi tool call, router SHALL áp dụng lần lượt: (1) dùng provider/model client chỉ định nếu có, (2) nếu không, resolve default theo capability, (3) kiểm tra enabled, credential, capability và quyền, (4) gọi đúng adapter. Router MUST NOT tự fallback sang provider hay model khác khi có lỗi.

#### Scenario: Requested model disabled
- **WHEN** client gọi `generate_text` với model đang disabled
- **THEN** tool trả `MODEL_UNAVAILABLE` và không gọi model nào khác

#### Scenario: Capability mismatch
- **WHEN** client gọi `generate_image` với một model chỉ có capability `text`
- **THEN** tool trả `CAPABILITY_UNSUPPORTED`

#### Scenario: Provider error does not fallback
- **WHEN** OpenAI trả lỗi 500 cho `generate_text`
- **THEN** tool trả lỗi đã chuẩn hóa và không thử gọi Anthropic

#### Scenario: Provider and model mismatch
- **WHEN** client chỉ định `provider: "anthropic"` với một model ID chỉ được đăng ký cho `openai`
- **THEN** tool trả `MODEL_UNAVAILABLE`
