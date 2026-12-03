## Purpose

Lưu và truy xuất an toàn các file do model tạo ra (ví dụ hình ảnh) trong thư mục do người dùng cấp quyền, với kiểm soát quyền theo client.

## ADDED Requirements

### Requirement: Authorized output directory
Artifact SHALL chỉ được ghi vào thư mục output do người dùng cấu hình qua công cụ quản trị. Đường dẫn ghi MUST được canonicalize (resolve symlink) và MUST nằm trong thư mục đó.

#### Scenario: Symlink escape
- **WHEN** trong thư mục output có symlink trỏ ra ngoài và hệ thống chuẩn bị ghi artifact qua đường dẫn đó
- **THEN** thao tác ghi bị từ chối với `ARTIFACT_IO_ERROR`

### Requirement: Unique non-overwriting filenames
Mỗi artifact SHALL có tên file duy nhất do hệ thống sinh ra, không dựa trên input thô của client. Hệ thống MUST NOT ghi đè file đã tồn tại.

#### Scenario: Concurrent image generation
- **WHEN** hai `generate_image` hoàn tất cùng lúc
- **THEN** hai file khác nhau được tạo và không file nào bị ghi đè

### Requirement: Atomic write with cleanup
Artifact SHALL được ghi vào file tạm trong cùng thư mục rồi đổi tên thành file cuối. Nếu ghi thất bại, file tạm MUST bị xóa và không có bản ghi artifact nào được tạo.

#### Scenario: Disk full
- **WHEN** ghi artifact thất bại giữa chừng
- **THEN** không còn file tạm, không có metadata artifact và client nhận `ARTIFACT_IO_ERROR`

### Requirement: Content validation
Trước khi lưu, hệ thống SHALL kiểm tra dữ liệu ảnh khớp MIME type khai báo (qua magic bytes) và không vượt kích thước tối đa đã cấu hình.

#### Scenario: Mismatched content
- **WHEN** provider trả dữ liệu không phải ảnh PNG trong khi định dạng yêu cầu là `png`
- **THEN** artifact không được lưu và tool trả lỗi đã chuẩn hóa

### Requirement: Artifact metadata
Mỗi artifact SHALL được ghi metadata gồm: ID, request ID, client sở hữu, đường dẫn tương đối so với thư mục output, MIME type, kích thước và thời điểm tạo. Dữ liệu ảnh MUST NOT được lưu trong database.

#### Scenario: Metadata stored
- **WHEN** một ảnh được tạo thành công
- **THEN** database chứa metadata với đường dẫn tương đối, không chứa base64 của ảnh

### Requirement: Per-client artifact access
Client chỉ SHALL truy xuất được artifact do chính nó tạo. Khi client yêu cầu artifact của client khác, hệ thống MUST trả lỗi như thể artifact không tồn tại, để không lộ sự tồn tại của artifact đó.

#### Scenario: Cross-client access
- **WHEN** client `codex` gọi `get_artifact` với ID artifact do `claude-code` tạo
- **THEN** tool trả lỗi giống hệt trường hợp ID không tồn tại

### Requirement: Path handling across platforms
Hệ thống SHALL hoạt động đúng với thư mục output chứa ký tự Unicode và khoảng trắng trên cả Windows lẫn macOS. `file_path` trả về là đường dẫn tuyệt đối theo định dạng của hệ điều hành.

#### Scenario: Unicode output directory
- **WHEN** thư mục output là `D:\Dự án\Ảnh game`
- **THEN** artifact được ghi và đọc lại thành công, `file_path` hiển thị đúng

### Requirement: Missing artifact file
Nếu metadata còn nhưng file đã bị xóa hoặc di chuyển ngoài hệ thống, việc truy xuất MUST trả `ARTIFACT_IO_ERROR` và không crash.

#### Scenario: File deleted manually
- **WHEN** người dùng xóa file ảnh trong Explorer rồi client gọi `get_artifact`
- **THEN** tool trả `ARTIFACT_IO_ERROR` với thông báo file không còn tồn tại

### Requirement: Artifact deletion
Người dùng SHALL xóa được artifact qua công cụ quản trị, sau khi xác nhận. Thao tác này xóa cả file lẫn metadata.

#### Scenario: Delete artifact
- **WHEN** người dùng xóa một artifact và xác nhận
- **THEN** file và metadata bị xóa, và `get_artifact` sau đó trả lỗi không tồn tại
