# ADR 0001 — MCP SDK và transport

- **Trạng thái**: Accepted (spike 2026-12-03)
- **Bối cảnh**: design.md D3 giả định SDK v1 (`@modelcontextprotocol/sdk`) với Streamable HTTP **có session** (`Mcp-Session-Id`, HTTP DELETE). Spike này xác minh lại với SDK hiện hành.

## Phát hiện (đã xác minh bằng PoC chạy thật)

Nguồn: README trong package, tài liệu https://ts.sdk.modelcontextprotocol.io/v2/ (trang serving/http, sessions-state-scaling, legacy-clients, servers/tools) và type definitions trong `dist/*.d.mts`.

1. SDK hiện hành là **v2**, chia thành nhiều package: `@modelcontextprotocol/server@2.4.0`, `@modelcontextprotocol/client@2.4.0` và adapter `@modelcontextprotocol/node@2.1.2`. SDK v2 cài đặt **MCP spec 2026-07-28**. Package `@modelcontextprotocol/sdk@1.32.2` (v1) vẫn còn nhưng không còn là dòng chính.
2. Spec 2026-07-28 **không còn session HTTP**: mỗi request là độc lập. `createMcpHandler(factory, opts)` gọi `factory({ era, authInfo, requestInfo })` cho **từng request** và trả `{ fetch, close, notify, bus }`.
3. Client đời 2025 (Claude Code v1 runtime, Codex) được phục vụ bằng `legacy: 'stateless'` (mặc định): `initialize` trả `InitializeResult` 2025 nhưng **không cấp `Mcp-Session-Id`**. HTTP `GET` và `DELETE` trả `405`.
   - PoC: client SDK v2 mặc định đàm phán `2025-11-25` (era `legacy`). Một request raw `initialize` với `2025-06-18` nhận 200 và `tools/call` sau đó chạy được mà không có session.
4. Xác thực: handler **không** đọc header. Ta phải tự verify bearer rồi truyền `authInfo` (qua `req.auth` khi dùng `toNodeHandler`). Tool handler đọc qua `ctx.http.authInfo`.
5. `registerTool(name, { title, description, inputSchema, outputSchema, annotations }, (args, ctx) => …)`:
   - Input schema dùng `z.object(...).strict()`. Khi có trường lạ, SDK tự trả `isError: true` với "Input validation error" (PoC xác nhận).
   - Import Zod qua `zod/v4` (zod 4.6.7).
6. Hủy request: `ctx.mcpReq.signal` (AbortSignal). PoC xác nhận client abort fetch thì handler nhận `abort`. Với client legacy gửi `notifications/cancelled` bằng một POST riêng, request đó tới một instance khác, nên SDK **không** tự nối được (xem quyết định 4).
7. `localhostHostValidation()` của `@modelcontextprotocol/node` trả **400** cho Host lạ (spec của ta yêu cầu 403). `localhostOriginValidation()` trả 403. `toNodeHandler(handler, { maxRequestBodySize })` trả **413** khi body vượt giới hạn.
8. Tool bị `disable()` vẫn bị ẩn khỏi `tools/list`, nhưng khi gọi thì nhận **lỗi protocol** `-32602 "Tool X disabled"`. Lỗi này không phải tool error có mã `PERMISSION_DENIED`.
9. `tools/list_changed`: `handler.notify.toolsChanged()` (qua `ServerEventBus`, chỉ tới client đang `subscriptions/listen`).

## Quyết định

1. Dùng `@modelcontextprotocol/server@2.4.0`, `@modelcontextprotocol/node@2.1.2` và `@modelcontextprotocol/client@2.4.0` (client dùng cho bridge và test), pin chính xác. Dùng `zod@4.6.7`, import từ `zod/v4`.
2. Phục vụ HTTP **stateless theo request** với `createMcpHandler(factory, { legacy: 'stateless' })` và `toNodeHandler` trên `node:http`. **Bỏ session** khỏi thiết kế. Hệ quả:
   - Không còn "session hijack". Mỗi request tự mang bearer token và được xác thực lại.
   - Revoke và rotate có hiệu lực ngay từ request kế tiếp.
   - `DELETE`/`GET` trả 405 theo SDK.
3. Bảo vệ HTTP do ta tự làm trước SDK: Host allowlist (trả **403**), Origin allowlist (403), giới hạn body (413, do cả adapter lẫn ta kiểm tra), bearer auth (401).
4. Phân quyền tool: factory trả về `Server` cấp thấp (API công khai) và tự xử lý `tools/list` (lọc theo quyền, JSON Schema sinh bằng `z.toJSONSchema`) cùng `tools/call` (kiểm quyền → `PERMISSION_DENIED`; validate Zod → `INVALID_INPUT`; validate output). Lý do: `McpServer.registerTool` ném `Input validation error` (không phải mã chuẩn) và trả lỗi protocol `-32602` cho tool bị disable (đã đọc trong `dist/mcp-*.mjs`). Cách này không phụ thuộc nội bộ SDK.
5. Hủy request:
   - Era modern và mọi client: hủy khi HTTP request bị đóng, qua `ctx.mcpReq.signal`.
   - Era legacy: lớp HTTP của ta chặn POST `notifications/cancelled` và ánh xạ `(clientId, requestId)` sang AbortController của request đang chạy. Đây là best-effort: nếu hai instance của cùng một client dùng trùng request id thì có thể nhầm.
6. stdio bridge: dùng `serveStdio` phía stdin/stdout và `Client` + `StreamableHTTPClientTransport` phía HTTP **không** phù hợp vì phải khai báo lại tool. Thay vào đó bridge là **proxy JSON-RPC thô**: đọc từng dòng JSON từ stdin, POST tới `/mcp` kèm bearer, đọc response (JSON hoặc SSE `data:`) rồi ghi từng message ra stdout. Header `MCP-Protocol-Version` được giữ theo giá trị đàm phán trong `initialize`.

## Tác động lên artifact

Spec `mcp-transport` ("MCP protocol lifecycle", "Session bound to authenticated client"), spec `client-access` (scenario revoke có session) và design D3 phải sửa để phản ánh mô hình stateless. Xem đề xuất cập nhật trong change.
