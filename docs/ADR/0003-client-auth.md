# ADR 0003 — Cấu hình kết nối và xác thực client

- **Trạng thái**: Accepted (spike 2026-12-03)
- **Nguồn**: tài liệu https://code.claude.com/docs/en/mcp, https://learn.chatgpt.com/docs/extend/mcp?surface=cli, và `--help` của Claude Code **2.1.322** và Codex CLI **0.171.0** cài trên máy dev. Chỉ đọc help, **không** sửa cấu hình client nào.

## Claude Code (2.1.322)

- **HTTP** (đã xác minh qua `claude mcp add --help`):
  ```
  claude mcp add --transport http --scope user modelbridge http://127.0.0.1:17890/mcp --header "Authorization: Bearer <TOKEN>"
  ```
- **stdio**:
  ```
  claude mcp add --transport stdio --scope user -e MODELBRIDGE_TOKEN=<TOKEN> modelbridge -- modelbridge bridge
  ```
  Theo tài liệu, phải đặt một option khác giữa `--env` và tên server.
- `.mcp.json` hỗ trợ `${VAR}` trong `headers`, ví dụ `"Authorization": "Bearer ${MODELBRIDGE_TOKEN}"`. Lưu ý: Claude Code để trống một số biến có tên "credential" như `ANTHROPIC_API_KEY`, nhưng `MODELBRIDGE_TOKEN` không thuộc danh sách đó.
- Gỡ: `claude mcp remove modelbridge --scope user`.
- Phiên bản v2 runtime của Claude Code dùng SDK 2.0 và đàm phán revision 2026-07-28. Với server không hỗ trợ, nó quay về handshake cũ. Server của ta hỗ trợ cả hai era (ADR 0001).

## Codex CLI (0.171.0)

- **HTTP** (đã xác minh qua `codex mcp add --help`):
  ```
  codex mcp add modelbridge --url http://127.0.0.1:17890/mcp --bearer-token-env-var MODELBRIDGE_TOKEN
  ```
  Cách này yêu cầu biến môi trường `MODELBRIDGE_TOKEN` có sẵn khi Codex chạy. Thay vào đó có thể sửa `config.toml` với `http_headers = { "Authorization" = "Bearer <TOKEN>" }`.
- **stdio**:
  ```
  codex mcp add modelbridge --env MODELBRIDGE_TOKEN=<TOKEN> -- modelbridge bridge
  ```
- `config.toml`: `[mcp_servers.modelbridge]` có các khóa `command`/`args`/`env` hoặc `url`/`bearer_token_env_var`/`http_headers`. **`tool_timeout_sec` mặc định 60 giây** là quá ngắn cho `generate_image`, nên hướng dẫn đặt `tool_timeout_sec = 300`.
- Gỡ: `codex mcp remove modelbridge`. Lệnh này có trong `codex mcp --help`, chưa đọc help riêng của `remove`.

## Quyết định

1. Hướng dẫn mà CLI `client add` in ra gồm 2 lựa chọn cho mỗi client: HTTP có bearer token và stdio có `MODELBRIDGE_TOKEN`.
   - Với Claude Code, khuyến nghị HTTP.
   - Với Codex, khuyến nghị **stdio** vì không phụ thuộc biến môi trường toàn cục, kèm ghi chú đặt `tool_timeout_sec = 300`.
2. Token chỉ được in một lần. Lệnh mẫu chứa token thật (người dùng tự chạy). Provider API Key không bao giờ xuất hiện trong lệnh.
3. **Chưa xác minh**:
   - Kết nối end-to-end thật giữa từng client và server ModelBridge (task 13.2/13.3).
   - Cú pháp trên macOS.
   - Help chi tiết của `codex mcp remove`.
