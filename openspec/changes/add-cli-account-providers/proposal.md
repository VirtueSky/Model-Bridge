# Proposal

## Why

ModelBridge hiện chỉ gọi model qua **API key** của OpenAI/Anthropic. Người dùng mục tiêu lại thường chỉ có **tài khoản cá nhân** (Claude Pro/Max và ChatGPT Plus/Pro) đã đăng nhập sẵn trong Claude Code và Codex CLI trên máy, không có API credit. Với họ, ModelBridge hiện không dùng được. Change này cho phép ModelBridge làm MCP trung gian nối hai tài khoản đó với nhau: Claude Code nhờ được Codex và ngược lại, không cần API key.

Phụ thuộc: xây trên `add-local-mcp-server` và `add-desktop-app`. Hai change đó cần được archive trước change này để các delta MODIFIED áp được vào main spec.

## What Changes

- **Provider dạng phiên CLI**: thêm hai provider `claude-cli` và `codex-cli`. ModelBridge chạy CLI chính chủ (`claude -p`, `codex exec`) làm tiến trình con, nên lời gọi dùng tài khoản đã đăng nhập trên máy. ModelBridge không đọc, sao chép hay lưu token đăng nhập của các CLI.
- **Phát hiện và kiểm tra**: tìm CLI trong PATH (hoặc đường dẫn người dùng chỉ định), đọc phiên bản, kiểm tra trạng thái đăng nhập, ánh xạ lỗi "chưa đăng nhập" và "hết hạn mức subscription" sang mã lỗi chuẩn.
- **Usage thật**: số token lấy từ đầu ra JSON của CLI. Không có thì ghi "Không rõ". Request qua subscription không hiển thị chi phí.
- **Tool MCP mới**:
  - `ask_claude` và `ask_codex`: hỏi đáp văn bản, không cho agent con dùng tool.
  - `list_workspaces` (miễn phí): liệt kê workspace đã đăng ký.
  - `delegate_task`: giao một việc cho agent kia trong một **workspace người dùng đã đăng ký trong app**. Mặc định **chỉ đọc**. Quyền ghi phải được bật riêng cho từng workspace trong app.
- **Chống gọi vòng**: tiến trình con chạy với MCP bị tắt, cộng thêm giới hạn số tiến trình CLI chạy đồng thời.
- **API key thành tùy chọn nâng cao**: provider `openai` và `anthropic` dùng API key vẫn giữ nguyên hành vi, nhưng chuyển xuống mục "Nâng cao". `generate_image` chỉ chạy khi có OpenAI API key, nếu không thì báo `CAPABILITY_UNSUPPORTED`.
- **UI**: wizard lần đầu mặc định chọn "Dùng tài khoản đã đăng nhập". Màn hình Providers có thẻ trạng thái cho hai tài khoản kèm nút đăng nhập và kiểm tra lại. Có màn hình quản lý workspace cho `delegate_task`. Usage tách nguồn subscription và API.
- **BREAKING (spec)**: requirement "No arbitrary execution surface" được nới cho `delegate_task`: tool chỉ nhận ID workspace đã đăng ký, không nhận đường dẫn tùy ý. Wizard không còn bắt buộc nhập API key.

**Ngoài phạm vi**: hội thoại nhiều lượt (`resume`), tạo ảnh qua tài khoản ChatGPT, provider CLI khác (Gemini…), đọc hay tái sử dụng token OAuth của CLI, chạy trên máy khác.

## Capabilities

### New Capabilities
- `cli-account-providers`: Provider dùng phiên đăng nhập của CLI chính chủ: phát hiện, kiểm tra đăng nhập, chạy tiến trình con an toàn (stdin, không shell, timeout, hủy), ánh xạ lỗi, usage, danh sách model, routing không cần credential.
- `agent-delegation`: Tool `ask_claude`, `ask_codex`, `delegate_task`; đăng ký workspace; chế độ chỉ đọc mặc định và quyền ghi bật riêng; chống gọi vòng và giới hạn đồng thời.

### Modified Capabilities
- `model-registry`: "Deterministic routing": bước kiểm tra credential chấp nhận phiên CLI đã đăng nhập thay cho API key.
- `mcp-tools`: "No arbitrary execution surface": ngoại lệ có kiểm soát cho `delegate_task` qua ID workspace. (`generate_image` không đổi requirement: routing hiện hành đã trả `CAPABILITY_UNSUPPORTED` khi model không có capability ảnh.)
- `management-ui`: "First-run setup wizard", "Explain API billing", "Providers screen": mặc định dùng tài khoản đã đăng nhập, API key chuyển thành tùy chọn nâng cao.
- `usage-dashboard`: "Optional estimated cost": không ước tính chi phí cho request qua subscription.

## Impact

- **Code**:
  - `packages/core`: types, router, tool schemas/service, permission.
  - `packages/providers`: thư mục mới `src/cli/`.
  - `packages/storage-local`: migration v3 gồm cột provider cho CLI và bảng `workspaces`.
  - `apps/local-server`: context wiring, lệnh CLI `provider`/`workspace`.
  - `apps/desktop`: Providers, Wizard, Usage, màn hình Workspaces mới, i18n.
- **Phụ thuộc ngoài**: Claude Code CLI và Codex CLI do người dùng tự cài và đăng nhập. Flag của chúng có thể đổi theo phiên bản, nên cần spike kiểm chứng và ghi ADR 0007.
- **Tài khoản người dùng**: lời gọi qua bridge dùng chung hạn mức subscription với lúc người dùng dùng trực tiếp.
- **Bảo mật**: `delegate_task` mở quyền cho agent đọc (và có thể ghi) file trong workspace. Rủi ro này được giới hạn bằng allowlist workspace, read-only mặc định và xác nhận trong app.
- **Tài liệu**: README, ARCHITECTURE, MCP_CONTRACTS, SECURITY và ADR 0007 mới.
