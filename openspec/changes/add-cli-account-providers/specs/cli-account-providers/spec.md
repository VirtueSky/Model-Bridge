## ADDED Requirements

### Requirement: CLI session providers
Hệ thống SHALL có hai provider dùng phiên đăng nhập của CLI chính chủ: `claude-cli` (Claude Code CLI, tài khoản Claude) và `codex-cli` (Codex CLI, tài khoản ChatGPT). Hai provider này MUST NOT yêu cầu API key. Provider `openai` và `anthropic` dùng API key SHALL tiếp tục hoạt động như trước, độc lập với provider CLI.

#### Scenario: No API key configured
- **WHEN** người dùng chưa nhập API key nào, Claude Code CLI đã cài và đã đăng nhập, và model default cho `text` thuộc `claude-cli`
- **THEN** `generate_text` chạy thành công qua `claude-cli`

#### Scenario: API key provider unchanged
- **WHEN** người dùng có OpenAI API key và gọi `generate_text` với `provider: "openai"`
- **THEN** request đi qua OpenAI API như trước, không chạy CLI nào

### Requirement: CLI login tokens are never touched
ModelBridge MUST NOT đọc, sao chép, lưu hay truyền đi file hoặc token đăng nhập của Claude Code CLI và Codex CLI. Mọi lời gọi model qua tài khoản cá nhân SHALL đi qua chính CLI đó.

#### Scenario: Audit of file access
- **WHEN** kiểm tra mã nguồn và log của một request qua `claude-cli` hoặc `codex-cli`
- **THEN** không có thao tác đọc file credential của CLI và không có token đăng nhập nào trong DB, log hay keychain của ModelBridge

### Requirement: CLI detection and status
Với mỗi provider CLI, hệ thống SHALL xác định được: đã tìm thấy executable chưa (trong PATH hoặc đường dẫn người dùng chỉ định), phiên bản, trạng thái đăng nhập (`logged_in`, `logged_out`, `unknown`) và thời điểm kiểm tra gần nhất. Phiên bản chưa nằm trong dải đã kiểm chứng SHALL được đánh dấu cảnh báo nhưng vẫn cho dùng. Kiểm tra trạng thái MUST NOT tiêu tốn lượt gọi model của subscription.

#### Scenario: CLI not installed
- **WHEN** `codex` không có trong PATH và người dùng chưa chỉ định đường dẫn
- **THEN** provider `codex-cli` có trạng thái "chưa cài", và request tới nó trả `MODEL_UNAVAILABLE` kèm hướng dẫn cài đặt

#### Scenario: CLI installed but logged out
- **WHEN** Claude Code CLI đã cài nhưng chưa đăng nhập
- **THEN** trạng thái là `logged_out`, và request tới `claude-cli` trả `PROVIDER_AUTH_FAILED` kèm hướng dẫn chạy lệnh đăng nhập

#### Scenario: Custom executable path
- **WHEN** người dùng chỉ định đường dẫn tới executable `claude` không nằm trong PATH
- **THEN** hệ thống dùng đường dẫn đó cho phát hiện, kiểm tra và request

### Requirement: Safe CLI process execution
Khi gọi provider CLI, hệ thống SHALL chạy executable trực tiếp, không qua shell. Prompt và nội dung do client gửi MUST được truyền qua stdin, không qua tham số dòng lệnh. Khi request bị hủy, quá timeout hoặc server tắt, hệ thống SHALL kết thúc tiến trình con cùng mọi tiến trình cháu của nó. Tiến trình con MUST NOT hiện cửa sổ console trên Windows.

#### Scenario: Prompt with shell metacharacters
- **WHEN** prompt chứa `"; rm -rf ~ & echo` và ký tự xuống dòng
- **THEN** prompt tới CLI nguyên văn qua stdin, không có lệnh nào khác được thực thi

#### Scenario: Large prompt on Windows
- **WHEN** prompt dài 100.000 ký tự (trong giới hạn `maxPromptChars`) trên Windows
- **THEN** request chạy bình thường, không lỗi do giới hạn độ dài dòng lệnh

#### Scenario: Cancellation kills process tree
- **WHEN** client hủy một request `codex-cli` đang chạy
- **THEN** request kết thúc ở trạng thái `cancelled` và không còn tiến trình Codex nào do request đó tạo ra

#### Scenario: Timeout
- **WHEN** CLI không trả kết quả trong thời gian timeout của request
- **THEN** request kết thúc ở `timed_out` và tiến trình con bị kết thúc

### Requirement: CLI error mapping
Hệ thống SHALL ánh xạ kết quả của CLI sang mã lỗi chuẩn đã có, không thêm mã mới: chưa đăng nhập hoặc phiên hết hạn thành `PROVIDER_AUTH_FAILED`; chạm giới hạn sử dụng của gói subscription thành `QUOTA_EXCEEDED`; bị giới hạn tốc độ ngắn hạn thành `RATE_LIMITED`; không tìm thấy executable hoặc model không được CLI chấp nhận thành `MODEL_UNAVAILABLE`; đầu ra không đọc được hoặc exit code lạ thành `INTERNAL_ERROR`. Thông điệp lỗi MUST được redact theo quy tắc hiện hành.

#### Scenario: Subscription limit reached
- **WHEN** Claude Code CLI báo đã chạm giới hạn sử dụng của gói
- **THEN** tool trả `QUOTA_EXCEEDED` với thông điệp dễ hiểu, và không tự thử lại bằng provider khác

#### Scenario: Unparseable output
- **WHEN** CLI thoát với exit code 0 nhưng đầu ra không phải JSON hợp lệ
- **THEN** tool trả `INTERNAL_ERROR`, không trả nội dung thô chưa kiểm tra

### Requirement: Real usage from CLI output
Hệ thống SHALL ghi usage (input, output, cached input tokens) từ đầu ra có cấu trúc của CLI khi có. Khi CLI không cung cấp số liệu, usage MUST được ghi là `unknown`, không phải 0. Request qua provider CLI SHALL được đánh dấu nguồn `subscription` để phân biệt với request dùng API key.

#### Scenario: Usage reported by CLI
- **WHEN** Codex CLI trả sự kiện hoàn tất có 1.200 input và 300 output tokens
- **THEN** lịch sử request và `usage_daily` ghi đúng 1.200 và 300 cho provider `codex-cli`

#### Scenario: Usage missing
- **WHEN** đầu ra của CLI không có thông tin token
- **THEN** request được tính vào số request "Không rõ" usage

### Requirement: CLI provider models
Danh sách model của provider CLI SHALL gồm các model hoặc alias mà CLI chấp nhận và đã được kiểm chứng trong ADR, cộng với model ID người dùng tự thêm. Model của provider CLI SHALL có capability `text` và `code-review`, MUST NOT có `image-generation`. Hệ thống MUST NOT gọi model trả phí chỉ để liệt kê model.

#### Scenario: Add custom Codex model
- **WHEN** người dùng thêm model ID tùy chỉnh cho `codex-cli`
- **THEN** model xuất hiện trong danh sách với nguồn `user` và dùng được khi gọi `generate_text` với model đó

#### Scenario: Image generation on CLI provider
- **WHEN** client gọi `generate_image` với `provider: "codex-cli"`
- **THEN** tool trả `CAPABILITY_UNSUPPORTED`

### Requirement: CLI concurrency limit
Hệ thống SHALL giới hạn số tiến trình CLI chạy đồng thời theo từng provider CLI bằng một cài đặt riêng, mặc định 2. Request vượt giới hạn SHALL xếp hàng theo hàng đợi chung và bị từ chối theo quy tắc hàng đợi hiện hành của request-lifecycle khi hàng đợi đầy.

#### Scenario: Too many parallel requests
- **WHEN** giới hạn là 2 và có 3 request `claude-cli` đến cùng lúc
- **THEN** tối đa 2 tiến trình `claude` chạy cùng lúc, request thứ 3 chờ tới khi có slot trống
