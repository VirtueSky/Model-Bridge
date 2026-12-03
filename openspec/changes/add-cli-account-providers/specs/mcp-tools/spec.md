## MODIFIED Requirements

### Requirement: No arbitrary execution surface
Không tool nào SHALL nhận shell command, URL tùy ý để fetch hay đường dẫn filesystem tùy ý để đọc. Ngoại lệ duy nhất là `delegate_task`: tool này cho một agent CLI làm việc trong thư mục gốc của một workspace, nhưng chỉ nhận ID của workspace do người dùng đã đăng ký trong app hoặc CLI quản trị, không nhận đường dẫn, lệnh hay URL từ client.

#### Scenario: Tool list audit
- **WHEN** kiểm tra input schema của mọi tool
- **THEN** không có trường nào được dùng để thực thi lệnh, fetch URL hay đọc file theo đường dẫn do client cung cấp

#### Scenario: delegate_task rejects paths
- **WHEN** client gọi `delegate_task` với `workspace_id` là một đường dẫn như `C:\Windows`
- **THEN** tool trả `INVALID_INPUT` vì không có workspace nào mang ID đó, và không chạy CLI
