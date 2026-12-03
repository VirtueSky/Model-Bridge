# ADR 0006 — Kết nối MCP một chạm (Claude Code, Codex, Claude Desktop)

- **Trạng thái**: Accepted (spike 2026-12-03, Windows 11 x64)
- **Nguồn**:
  - `--help` và các lệnh đọc (`mcp get`, `mcp list --json`) của **Claude Code 2.1.322** và **Codex CLI 0.171.0** trên máy dev.
  - Đọc cấu trúc (chỉ tên khóa) của `~/.claude.json`, `~/.codex/config.toml` và `claude_desktop_config.json`.
  - **Không** chạy lệnh `add`/`remove` nào và **không** sửa file cấu hình nào trong spike.
- Bổ sung cho ADR 0003 (cú pháp kết nối thủ công).

## Lưu ý chung trên Windows: không spawn `.cmd`

Node từ chối `execFile`/`spawn` một file `.cmd`/`.bat` khi không có `shell: true` (bản vá CVE-2024-27980 trả `EINVAL`). Mặt khác, adapter **không được** dùng shell (spec client-integrations). Do đó adapter resolve file thực thi như sau:

1. Tìm trên `PATH`, chỉ nhận file `.exe`. Ví dụ Claude Code native install: `%USERPROFILE%\.local\bin\claude.exe`.
2. Nếu chỉ tìm thấy npm shim (`codex.cmd`), adapter dò binary gốc trong gói npm: `<thư mục shim>\node_modules\@openai\codex\node_modules\@openai\codex-win32-<arch>\vendor\<triple>\bin\codex.exe`. Đã xác minh `codex.exe --version` và `codex.exe mcp get … --json` chạy trực tiếp được.
3. Không tìm được `.exe` thì xem như "CLI không dùng được". Khi đó Codex chuyển sang sửa file, còn Claude Code chuyển sang hướng dẫn thủ công.

## Claude Code 2.1.322

- **Thêm** (đã xác minh qua `claude mcp add --help`, đúng dạng ví dụ trong help):
  ```
  claude mcp add --transport http --scope user modelbridge http://127.0.0.1:<port>/mcp --header "Authorization: Bearer <TOKEN>"
  ```
  `-H/--header <header...>` là option dạng variadic. Vì vậy adapter đặt nó **sau cùng**, sau tên và URL, để nó không nuốt nhầm các đối số positional.
- **Gỡ** (đã xác minh qua `claude mcp remove --help`): `claude mcp remove --scope user modelbridge`.
- **Kiểm tra** (inspect): `claude mcp get <name>` có thực hiện health check (gọi server), nên **không** dùng để inspect. Adapter đọc **chỉ-đọc** `~/.claude.json` (hoặc `$CLAUDE_CONFIG_DIR/.claude.json`), khóa `mcpServers.modelbridge` (scope user). Đã xác minh có dạng `{ type: 'http', url, headers }` hoặc `{ type: 'stdio', command, args, env }`. Adapter **không bao giờ ghi** file này (Claude Code ghi file liên tục).
- Khi không có CLI: hiển thị hướng dẫn thủ công (lệnh ở trên) và cho phép sao chép.

## Codex CLI 0.171.0

- `codex mcp add` **không** có tùy chọn header tĩnh cho HTTP, chỉ có `--bearer-token-env-var`. Cách đó cần biến môi trường toàn cục nên không phù hợp "một chạm". Vì vậy chọn **stdio**:
  ```
  codex mcp add modelbridge --env MODELBRIDGE_TOKEN=<TOKEN> -- <ModelBridge.exe> --cli bridge
  ```
- `codex mcp add` **không** đặt được `tool_timeout_sec` (`-c` chỉ ghi đè cho lần chạy đó). Sau khi `add`, adapter vẫn sửa khối `[mcp_servers.modelbridge]` để thêm `tool_timeout_sec = 300`, dùng cùng cơ chế sửa khối như fallback.
- **Gỡ**: `codex mcp remove modelbridge` (đã xác minh help).
- **Kiểm tra**: `codex mcp get modelbridge --json` trả JSON `{ name, enabled, transport: { type, command, args, env, … }, tool_timeout_sec, … }`. Khi chưa có thì exit code 1 với `Error: No MCP server named 'modelbridge' found.`. Không có CLI thì parse `config.toml`.
- **File cấu hình**: `$CODEX_HOME/config.toml`, mặc định `~/.codex/config.toml`. Đã xác minh dạng `[mcp_servers.<name>]` và sub-table `[mcp_servers.<name>.env]`. File thực có nhiều section khác (`[projects.'…']`, `[windows]`, …) nên fallback phải giữ nguyên byte-for-byte mọi phần ngoài khối `modelbridge`.

## Claude Desktop (thử nghiệm, stdio)

- Định dạng: JSON với `mcpServers.<name> = { command, args, env }`. Đã xác minh file thật có các khóa top-level khác (`preferences`, …), nên phải merge.
- Đường dẫn:
  - **Windows, bản MSIX/Store** (máy dev, gói `Claude_pzs8sxrjxfjjc`): `%LOCALAPPDATA%\Packages\Claude_<id>\LocalCache\Roaming\Claude\claude_desktop_config.json`. File ghi vào `%APPDATA%\Claude` bị app MSIX che bởi bản ảo hóa này, nên adapter ưu tiên đường dẫn MSIX khi thư mục gói `Claude_*` tồn tại.
  - Windows, bản cài thường: `%APPDATA%\Claude\claude_desktop_config.json`.
  - macOS: `~/Library/Application Support/Claude/claude_desktop_config.json` (**theo tài liệu, chưa xác minh**).
- Entry:
  ```json
  { "command": "<ModelBridge.exe>", "args": ["--cli", "bridge"], "env": { "MODELBRIDGE_TOKEN": "<TOKEN>" } }
  ```

## Quyết định

1. Claude Code dùng HTTP có header qua CLI chính thức. Không có CLI thì hướng dẫn thủ công. Inspect bằng cách đọc `~/.claude.json`.
2. Codex dùng stdio qua `codex mcp add`, sau đó sửa khối để thêm `tool_timeout_sec`. Fallback là thay toàn khối trong `config.toml`, có parse TOML trước và sau khi sửa.
3. Claude Desktop dùng stdio bằng cách merge JSON, có phát hiện đường dẫn MSIX.
4. Adapter kiểm tra `--version`. Lệnh ngoài chạy bằng `execFile` với args mảng, timeout 20 giây và không qua shell.
5. **Chưa xác minh**:
   - Kết nối end-to-end thật (task 7.6).
   - Toàn bộ đường dẫn và cú pháp trên macOS.
   - Claude Desktop MSIX có spawn được `ModelBridge.exe` ngoài sandbox gói hay không.
   - Hành vi của các phiên bản client khác 2.1.322 và 0.171.0. Nếu `--help` của phiên bản khác không còn chứa các option ở trên thì adapter chuyển sang hướng dẫn thủ công.
