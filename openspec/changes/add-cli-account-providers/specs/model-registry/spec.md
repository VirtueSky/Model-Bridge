## MODIFIED Requirements

### Requirement: Deterministic routing
Với mỗi tool call, router SHALL áp dụng lần lượt: (1) dùng provider/model client chỉ định nếu có, (2) nếu không, resolve default theo capability, (3) kiểm tra enabled, credential, capability và quyền, (4) gọi đúng adapter. Ở bước (3), "credential" nghĩa là API key đã lưu đối với provider dùng API key, và là CLI đã được phát hiện và không ở trạng thái `logged_out` đối với provider phiên CLI. Router MUST NOT tự fallback sang provider hay model khác khi có lỗi, kể cả giữa provider phiên CLI và provider API key của cùng hãng.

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

#### Scenario: CLI provider without API key
- **WHEN** default `text` thuộc `claude-cli`, CLI đã đăng nhập và không có API key nào được lưu
- **THEN** router chọn adapter `claude-cli` và không báo thiếu API key

#### Scenario: No fallback from CLI to API key
- **WHEN** `claude-cli` trả `QUOTA_EXCEEDED` và người dùng có Anthropic API key
- **THEN** tool trả `QUOTA_EXCEEDED`, không tự gọi provider `anthropic`
