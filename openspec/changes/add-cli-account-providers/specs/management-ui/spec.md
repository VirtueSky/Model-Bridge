## MODIFIED Requirements

### Requirement: First-run setup wizard
Khi chưa có provider nào sẵn sàng, app SHALL hiển thị trình hướng dẫn gồm các bước: (1) chọn cách kết nối, mặc định là "Dùng tài khoản đã đăng nhập" (Claude Code CLI và/hoặc Codex CLI), với "API Key (nâng cao)" là lựa chọn phụ; (2) kiểm tra: với tài khoản thì kiểm tra CLI đã cài và đã đăng nhập, với API key thì test connection; (3) chọn model mặc định cho từng capability; (4) chọn thư mục output artifact; (5) bật server; (6) kết nối Claude Code/Codex bằng một chạm. Người dùng SHALL bỏ qua được và quay lại wizard sau. Wizard MUST NOT bắt buộc nhập API key.

#### Scenario: Complete wizard with logged-in accounts
- **WHEN** người dùng mới chọn "Dùng tài khoản đã đăng nhập", Claude Code CLI và Codex CLI đều đã đăng nhập, và hoàn thành đủ 6 bước
- **THEN** server ở trạng thái `running`, có default `text` cho `claude-cli` và `codex-cli`, Claude Code và Codex đã được cấu hình kết nối, và không có API key nào được yêu cầu

#### Scenario: Complete wizard with API key
- **WHEN** người dùng mới chọn "API Key (nâng cao)" và hoàn thành đủ 6 bước với một OpenAI key hợp lệ
- **THEN** server ở trạng thái `running`, có default model cho capability đã chọn và Claude Code đã được cấu hình kết nối

#### Scenario: CLI logged out in wizard
- **WHEN** ở bước 2, Codex CLI đã cài nhưng ở trạng thái `logged_out`
- **THEN** wizard hiển thị nút mở terminal chạy lệnh đăng nhập của Codex và nút "Kiểm tra lại", và không cho sang bước 3 với `codex-cli` cho tới khi kiểm tra thành công

#### Scenario: Invalid key in wizard
- **WHEN** test connection ở bước 2 trả `PROVIDER_AUTH_FAILED` cho một API key
- **THEN** wizard hiển thị lỗi dễ hiểu kèm liên kết trang quản lý API key của provider, và không cho sang bước 3 với provider đó

### Requirement: Explain API billing
Ở form nhập API key và trên màn hình Providers, UI SHALL giải thích rằng các lời gọi dùng API Key tính phí vào tài khoản API của người dùng, và gói subscription ChatGPT/Claude không thay thế API credit. Với tài khoản đã đăng nhập, UI SHALL giải thích rằng lời gọi qua ModelBridge dùng chung hạn mức subscription với lúc người dùng dùng Claude Code/Codex trực tiếp.

#### Scenario: Key entry notice
- **WHEN** người dùng mở form nhập API Key
- **THEN** UI hiển thị thông báo về tính phí API

#### Scenario: Subscription notice
- **WHEN** người dùng xem thẻ tài khoản Claude hoặc Codex
- **THEN** UI hiển thị thông báo rằng lời gọi qua ModelBridge trừ vào hạn mức của gói đang dùng

### Requirement: Providers screen
Màn hình Providers SHALL hiển thị trước tiên hai thẻ tài khoản "Claude (Claude Code)" và "ChatGPT (Codex)". Mỗi thẻ có: trạng thái đã cài hay chưa, phiên bản (kèm cảnh báo nếu chưa kiểm chứng), trạng thái đăng nhập, thời điểm kiểm tra, nút "Kiểm tra lại", nút mở terminal chạy lệnh đăng nhập, ô chỉ định đường dẫn executable, và bật/tắt provider. Phần API key SHALL nằm trong mục "Nâng cao (tùy chọn)" và cho phép thêm, thay, xóa API Key (xóa có xác nhận), test connection, bật/tắt provider, hiển thị key ở dạng masked.

#### Scenario: Replace key
- **WHEN** người dùng thay OpenAI key bằng key mới trong mục Nâng cao
- **THEN** key mới có hiệu lực cho request tiếp theo mà không cần restart server

#### Scenario: Login from app
- **WHEN** Claude Code CLI ở trạng thái `logged_out` và người dùng bấm nút đăng nhập trên thẻ Claude
- **THEN** app mở cửa sổ terminal chạy lệnh đăng nhập của Claude Code; sau khi người dùng đăng nhập xong và bấm "Kiểm tra lại", thẻ chuyển sang `logged_in`

#### Scenario: CLI not found
- **WHEN** không tìm thấy Codex CLI
- **THEN** thẻ ChatGPT hiển thị "Chưa cài" kèm liên kết hướng dẫn cài đặt và ô chỉ định đường dẫn

## ADDED Requirements

### Requirement: Workspaces screen
App SHALL có màn hình Workspaces để thêm, đổi tên, xóa workspace và bật/tắt quyền ghi cho `delegate_task`. Bật quyền ghi MUST hiện hộp thoại xác nhận nêu rõ rằng agent (Claude hoặc Codex) sẽ sửa được file trong thư mục đó. Màn hình hiển thị cho từng workspace số lần `delegate_task` gần đây theo chế độ đọc/ghi.

#### Scenario: Enable write with confirmation
- **WHEN** người dùng bật quyền ghi cho workspace "game"
- **THEN** app hiện hộp thoại xác nhận; chỉ khi người dùng xác nhận thì `allow_write` mới thành `true`

#### Scenario: Cancel enabling write
- **WHEN** người dùng bấm hủy trong hộp thoại xác nhận
- **THEN** `allow_write` giữ nguyên `false`
