## Purpose

Quản lý an toàn Provider API Key (BYOK) cho OpenAI và Anthropic: lưu trong kho credential của hệ điều hành, không lộ secret và cho phép test, thay thế, thu hồi.

## ADDED Requirements

### Requirement: OS-backed credential storage
Provider API Key SHALL được lưu trong kho credential của hệ điều hành (Windows Credential Manager, macOS Keychain). Database chỉ lưu tham chiếu (`credentialRef`). Nếu kho credential của OS không khả dụng, hệ thống MUST từ chối lưu key và báo lỗi. Hệ thống MUST NOT fallback sang lưu plaintext hay mã hóa yếu.

#### Scenario: Save OpenAI key
- **WHEN** người dùng nhập OpenAI API Key qua công cụ quản trị
- **THEN** key được lưu trong OS credential store, còn database và file cấu hình không chứa chuỗi key

#### Scenario: Secure store unavailable
- **WHEN** OS credential store không truy cập được
- **THEN** lệnh lưu key thất bại với thông báo rõ ràng và không có key nào được ghi ra đĩa

### Requirement: Secret input handling
Công cụ quản trị MUST nhận API Key qua input ẩn (không echo) hoặc qua stdin, không nhận qua tham số dòng lệnh, để tránh lộ key trong shell history và danh sách process.

#### Scenario: Interactive key entry
- **WHEN** người dùng chạy lệnh đặt key cho `openai`
- **THEN** key được nhập ở prompt ẩn và không xuất hiện trong lịch sử dòng lệnh

### Requirement: Masked display only
Sau khi lưu, hệ thống MUST NOT trả lại key đầy đủ qua bất kỳ output nào. Hệ thống chỉ hiển thị dạng masked (tiền tố ngắn và 4 ký tự cuối) cùng trạng thái.

#### Scenario: List providers
- **WHEN** người dùng liệt kê provider
- **THEN** mỗi provider hiển thị trạng thái và key dạng masked, ví dụ `sk-…abcd`

### Requirement: Secret redaction in logs and errors
Log, lịch sử request, tool result và thông báo lỗi MUST NOT chứa Provider API Key, Local Access Token hay header `Authorization`. Lỗi từ provider MUST được sanitize trước khi ghi log hoặc trả cho client.

#### Scenario: Provider echoes key in error
- **WHEN** provider trả lỗi có chứa chuỗi API Key
- **THEN** chuỗi đó được thay bằng `[REDACTED]` trong log và trong tool error trả về client

### Requirement: Test connection
Hệ thống SHALL cho phép test credential của từng provider bằng một lời gọi không phát sinh phí generation (ví dụ list models). Kết quả phân biệt được: thành công, sai key (`PROVIDER_AUTH_FAILED`), lỗi mạng và rate limit.

#### Scenario: Invalid key
- **WHEN** người dùng test connection với key Anthropic không hợp lệ
- **THEN** hệ thống báo `PROVIDER_AUTH_FAILED` và không lộ key trong thông báo

### Requirement: Replace and revoke credential
Hệ thống SHALL cho phép thay thế và xóa key của provider. Sau khi xóa, các tool gọi provider đó MUST thất bại với `PROVIDER_AUTH_FAILED` cho tới khi có key mới. Server đang chạy MUST dùng giá trị mới mà không cần khởi động lại.

#### Scenario: Remove key while server running
- **WHEN** người dùng xóa OpenAI key trong khi server đang chạy, sau đó client gọi `generate_image`
- **THEN** tool trả lỗi `PROVIDER_AUTH_FAILED` với gợi ý cấu hình key

### Requirement: Credential never leaves the process boundary
Provider API Key MUST chỉ được đọc bởi server process để gọi provider. Key MUST NOT được truyền qua tham số dòng lệnh, biến môi trường của process con, cấu hình client hay MCP response.

#### Scenario: Client config inspection
- **WHEN** kiểm tra lệnh kết nối được đề xuất cho Claude Code/Codex
- **THEN** lệnh không chứa Provider API Key
