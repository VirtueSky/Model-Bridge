# MCP Contracts — ModelBridge Local Server

Tài liệu này mô tả contract của các MCP tool mà ModelBridge cung cấp. Schema đầy đủ của từng tool nằm trong [`tools.json`](../crates/modelbridge/assets/tools.json): server dùng chính file đó để trả `tools/list` và kiểm tra tham số, và `tests/contract` so khớp với nó.

## Endpoint và transport

- HTTP: `POST http://127.0.0.1:17890/mcp` (cấu hình được port), dùng Streamable HTTP theo MCP **2026-07-28**, stateless theo từng request.
- Client đời 2025 (`initialize` với protocol `2025-xx`) cũng được phục vụ, nhưng **không có `Mcp-Session-Id`**. `GET` và `DELETE` trả `405`.
- stdio: lệnh `modelbridge bridge` (đọc token từ biến môi trường `MODELBRIDGE_TOKEN`).
- Mọi request bắt buộc có `Authorization: Bearer <Local Access Token>`. Thiếu hoặc sai token thì nhận HTTP `401`.

## Quyền và discovery

- `tools/list` chỉ trả các tool vừa đang bật ở cấp server vừa được cấp cho client của token đó.
- Gọi một tool không được phép trả tool error với mã `PERMISSION_DENIED`.
- Client mới mặc định chỉ có các tool miễn phí: `list_available_models`, `get_model_capabilities`, `get_artifact`, `list_workspaces`.
- Các tool tốn API credit hoặc hạn mức subscription (`generate_text`, `generate_image`, `review_code`, `ask_claude`, `ask_codex`, `delegate_task`) phải được người dùng cấp quyền tường minh.

## Kết quả thành công

- `structuredContent` theo output schema bên dưới, luôn có `request_id`, `provider`, `model`, `duration_ms` (`provider`/`model` là `null` với tool không gọi provider).
- `content[0]` là text chứa JSON của `structuredContent`, dành cho client không đọc structured content.
- `generate_image` và `get_artifact` có thêm block `image` (base64) nếu file không vượt giới hạn inline (mặc định 4 MB). Nếu vượt, chỉ có `file_path` và `artifact_id`.
- `usage` là `null` khi provider không trả số liệu usage. ModelBridge không ước lượng token.

## Lỗi

Lỗi khi thực thi tool được trả dưới dạng `CallToolResult` với `isError: true`. `content[0].text` là JSON:

```json
{ "code": "RATE_LIMITED", "message": "The openai API rate limit was reached. Retry later.", "retryable": true, "request_id": "req_..." }
```

Lỗi không bao giờ chứa stack trace, API key hay Local Access Token.

| Mã | Ý nghĩa |
|---|---|
| `AUTH_REQUIRED` | Thiếu hoặc sai token (HTTP 401, ở tầng transport) |
| `PERMISSION_DENIED` | Client không được cấp tool này, hoặc tool đang bị tắt |
| `INVALID_INPUT` | Input sai schema hoặc vượt giới hạn, tham số model không hỗ trợ, artifact không tồn tại |
| `MODEL_UNAVAILABLE` | Model chưa đăng ký, đang tắt, chưa có default, hoặc provider đang tắt |
| `CAPABILITY_UNSUPPORTED` | Model hoặc provider không có capability cần thiết |
| `PROVIDER_AUTH_FAILED` | Chưa cấu hình API key, provider từ chối key, hoặc CLI (`claude-cli`/`codex-cli`) chưa đăng nhập |
| `RATE_LIMITED` | Hàng đợi đầy, client vượt rate limit, hoặc provider trả 429 |
| `QUOTA_EXCEEDED` | Tài khoản provider hết quota hoặc credit, hoặc gói subscription chạm giới hạn sử dụng |
| `TIMEOUT` | Quá thời gian chờ đã cấu hình |
| `CANCELLED` | Client hủy request (ngắt HTTP hoặc gửi `notifications/cancelled`) hoặc server tắt |
| `ARTIFACT_IO_ERROR` | Thư mục output chưa cấu hình hoặc không ghi được, hoặc file artifact đã mất |
| `INTERNAL_ERROR` | Lỗi nội bộ, hoặc provider trả 5xx / lỗi kết nối (`retryable: true`) |

## Ghi chú hành vi

- **Không tự fallback**: model hoặc provider lỗi thì trả lỗi, không chuyển sang model khác.
- **Retry**: server chỉ tự retry lỗi xảy ra *trước khi* request tới được provider (ví dụ `ECONNREFUSED`). Lỗi 5xx và timeout không được tự retry để tránh bị tính phí hai lần.
- **`review_code`** chỉ gửi đúng chuỗi `code` mà client truyền vào. Nếu model trả về nội dung không parse được thì `parse_status` là `"unstructured"` và văn bản gốc nằm ở `review_text`.
- **`get_artifact`**: artifact của client khác được báo lỗi giống hệt artifact không tồn tại.
- **`ask_claude` / `ask_codex`** chạy Claude Code CLI / Codex CLI đã đăng nhập trên máy (provider `claude-cli` / `codex-cli`). Agent con không có tool nào và không có MCP server nào. Tốn hạn mức subscription của người dùng.
- **`delegate_task`** chỉ nhận `workspace_id` của workspace người dùng đã đăng ký trong app hoặc bằng `modelbridge workspace add`, không nhận đường dẫn. Mặc định `mode: "read"` (không sửa được file). `mode: "write"` chỉ chạy khi người dùng đã bật quyền ghi cho workspace; agent con không có Bash/shell. `changed_files` là đường dẫn tương đối trong workspace, `null` khi không xác định được.
- **`list_workspaces`** không bao giờ trả đường dẫn thư mục.

## Các tool

| Tool | Tham số (`*` = bắt buộc) | Mô tả |
|---|---|---|
| `list_available_models` | `capability` | List the enabled models ModelBridge can call (OpenAI, Anthropic), with capabilities and defaults. Free; does not call any provider. |
| `get_model_capabilities` | `model`*, `provider` | Show capabilities and supported image parameters (size, quality, output_format) of one model. Free; reads local registry only. |
| `generate_text` | `prompt`*, `system`, `provider`, `model`, `max_output_tokens`, `temperature` | Generate text with another provider's model (e.g. ask Claude via Anthropic, or an OpenAI model). Billed to the user's API key. |
| `generate_image` | `prompt`*, `provider`, `model`, `size`, `quality`, `output_format` | Generate an image with an OpenAI image model and save it to the user's authorized output folder. Returns an artifact id and file path. Billed to the user's API key. |
| `review_code` | `code`*, `language`, `focus`, `instructions`, `provider`, `model` | Ask another provider's model to review the code you pass in `code` (only that text is sent). Returns a summary and structured findings. Billed to the user's API key. |
| `get_artifact` | `artifact_id`*, `include_content` | Get an artifact (e.g. generated image) previously created by this client, by artifact id. |
| `ask_claude` | `prompt`*, `system`, `model` | Ask Claude (through the user's logged-in Claude Code CLI) a question. Answer-only: the sub-agent cannot read files, run commands or use tools. Uses the user's Claude subscription quota. |
| `ask_codex` | `prompt`*, `system`, `model` | Ask Codex (through the user's logged-in Codex CLI) a question. Answer-only: the sub-agent cannot read files, run commands or use tools. Uses the user's ChatGPT subscription quota. |
| `list_workspaces` | — | List the workspaces the user registered for delegate_task (id, name, whether writes are allowed). Free; no paths are returned. |
| `delegate_task` | `agent`*, `workspace_id`*, `task`*, `mode`, `model` | Give a task to the other agent (Claude Code or Codex) inside a workspace the user registered. Read-only by default; mode "write" works only if the user allowed writes for that workspace, and never runs shell commands. Uses the user's subscription quota. |

## Mã lỗi

`AUTH_REQUIRED`, `PERMISSION_DENIED`, `INVALID_INPUT`, `MODEL_UNAVAILABLE`, `CAPABILITY_UNSUPPORTED`, `PROVIDER_AUTH_FAILED`, `RATE_LIMITED`, `QUOTA_EXCEEDED`, `TIMEOUT`, `CANCELLED`, `ARTIFACT_IO_ERROR`, `INTERNAL_ERROR`.
