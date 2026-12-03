# ModelBridge — Local System Design Requirements

> **Slogan:** Connect Agents. Combine Intelligence.  
> **Version:** 1.0 — Draft for implementation  
> **Scope:** Local-first desktop application / MVP  
> **Platforms:** Windows 11 x64, macOS ARM64 and x64  
> **Audience:** Software architects, developers, Claude Code, Codex

---

## 1. Vai trò và mục tiêu

Act as a Senior Software Architect, Electron Developer and MCP Engineer. Hãy sử dụng tài liệu này làm nguồn yêu cầu chính để thiết kế và triển khai ModelBridge theo từng milestone. Không triển khai toàn bộ chức năng cùng lúc.

ModelBridge là ứng dụng Electron chạy trên máy người dùng, cung cấp MCP Server để các AI Agent như Claude Code, Claude Desktop và Codex có thể gọi model của nhà cung cấp khác qua API chính thức.

Ví dụ:

- Claude Code gọi OpenAI Image API để tạo gameplay background, icon hoặc game asset, lưu file trực tiếp vào thư mục được phép trên máy.
- Claude Code gọi OpenAI text model để phân tích code hoặc tạo nội dung.
- Codex gọi Anthropic API để Claude review code, phân tích kiến trúc hoặc đưa ra ý kiến phản biện.
- Claude và Codex gọi model local qua Ollama trong phiên bản mở rộng.

ModelBridge không phải chatbot độc lập, không thay thế model đang điều phối cuộc hội thoại và không yêu cầu tự host model GPT/Claude. MCP Tool là cơ chế giao nhiệm vụ; nhà cung cấp API thực hiện inference.

## 2. Phạm vi sản phẩm

### 2.1 MVP bắt buộc

- Electron desktop app với giao diện quản lý local.
- MCP Server chạy local, hỗ trợ Streamable HTTP và stdio bridge cho client cần stdio.
- OpenAI và Anthropic Provider qua API Key chính thức (BYOK — Bring Your Own Key).
- Text generation, image generation, model discovery/configuration, code review và artifact retrieval.
- Kết nối Claude Code và Codex; Claude Desktop được hỗ trợ sau khi xác minh tương thích transport của phiên bản client thực tế.
- Quản lý API Key an toàn, phân quyền tool, cấu hình model mặc định theo capability.
- Lưu hình ảnh local, lịch sử request, trạng thái server, log đã loại bỏ thông tin bí mật.
- Chạy nền qua system tray/menu bar; explicit Quit dừng toàn bộ process do ứng dụng quản lý.
- Build installer Windows và macOS.

### 2.2 Ngoài phạm vi MVP

- Public MCP endpoint, VPS, cloud hosting, multi-tenant, database online, tài khoản ModelBridge online, billing/subscription riêng.
- Managed API Key dùng chung cho nhiều người.
- Đăng nhập tài khoản ChatGPT/Claude subscription để proxy API, đọc token từ CLI/browser, reverse-engineer endpoint riêng tư.
- Agent-to-agent qua Codex App Server hoặc CLI: chỉ xem xét sau khi xác minh cơ chế chính thức, điều khoản và capability; không phải dependency của MVP.
- Gemini, Ollama, OpenRouter, image editing, audio, embeddings: mở rộng sau MVP.
- Auto-update, tự cấu hình mọi loại IDE và workflow nhiều agent tự trị.

### 2.3 Nguyên tắc local-first

Mỗi người cài một bản ModelBridge và sử dụng API Key của chính mình. Không cần PC của nhà phát triển chạy để người khác sử dụng. Máy của người dùng phải bật và server phải chạy khi họ gọi MCP; cần Internet đối với OpenAI/Anthropic. Dữ liệu cấu hình và artifact lưu local, nhưng nội dung gửi đến API được xử lý bên ngoài máy. Không quảng cáo ứng dụng là offline AI.

## 3. Kiến trúc tổng quan

```mermaid
flowchart TD
    C[Claude Code / Claude Desktop] --> T[MCP Transport]
    D[Codex CLI / IDE] --> T
    UI[Electron Renderer] --> P[Preload IPC]
    P --> M[Electron Main / Lifecycle Manager]
    M --> W[Managed Local Server Process]
    W --> T
    T --> A[Authentication and Authorization]
    A --> R[Tool Registry / Request Manager]
    R --> MR[Model Router]
    MR --> O[OpenAI Adapter]
    MR --> AN[Anthropic Adapter]
    O --> OA[OpenAI API]
    AN --> AA[Anthropic API]
    R --> S[Storage Ports]
    S --> DB[Local SQLite]
    S --> F[Local Artifact Files]
    M --> K[OS-backed Secure Credential Store]
    K --> W
```

### 3.1 Trách nhiệm các thành phần

| Thành phần | Trách nhiệm |
|---|---|
| Renderer | UI; không trực tiếp truy cập filesystem, secret hoặc provider API |
| Preload | IPC allowlist có kiểu dữ liệu và schema validation |
| Main process | Window, tray, lifecycle, OS credential storage, quản lý server process |
| Local server runtime | MCP transport, authentication, health, request lifecycle |
| MCP core | Tool contracts, authorization, routing, capability checks; không import Electron |
| Provider adapters | SDK, request mapping, response normalization, lỗi provider |
| Storage ports | Interface cho settings, credentials, history, artifacts |
| Local storage adapters | SQLite, filesystem, secure credential storage |

MCP core phải chạy/test độc lập không cần Electron. Local server có thể chạy trong Electron utility process hoặc child process được đóng gói; lựa chọn sau spike kỹ thuật. Renderer bị đóng hoặc reload không được làm server dừng. MVP không cần OS service độc lập sau khi người dùng Quit.

## 4. Technology stack đề xuất

| Layer | Technology |
|---|---|
| Desktop | Electron + TypeScript strict |
| Renderer | React + Vite + Tailwind CSS + shadcn/ui |
| UI state | Zustand (chỉ khi cần) |
| MCP | Official TypeScript MCP SDK |
| HTTP | Node.js + Express hoặc transport adapter tương thích SDK |
| Validation | Zod |
| Providers | Official OpenAI SDK / Anthropic SDK |
| Storage | SQLite, filesystem, Electron safeStorage |
| Testing | Vitest, Playwright Electron, MCP Inspector |
| Packaging | electron-builder |
| Workspace | pnpm workspaces |
| CI | GitHub Actions, native Windows/macOS runners |

Chọn và pin phiên bản tương thích sau khi đọc tài liệu chính thức. Không giả định API model ID, SDK method hay MCP transport API còn giống các ví dụ cũ. Với SQLite native module, phải xác minh Electron ABI/rebuild và đóng gói trên từng OS.

## 5. Cấu trúc repository

```text
modelbridge/
├── apps/
│   ├── desktop/
│   │   └── src/{main,preload,renderer}/
│   └── local-server/
├── packages/
│   ├── mcp-core/
│   ├── contracts/
│   ├── model-router/
│   ├── providers/
│   │   ├── openai/
│   │   └── anthropic/
│   ├── tools/
│   ├── storage-local/
│   ├── security/
│   └── client-integrations/
├── tests/{unit,integration,e2e}/
├── docs/
├── scripts/
├── .github/workflows/
├── AGENTS.md
├── CLAUDE.md
├── pnpm-workspace.yaml
└── README.md
```

Đây là cấu trúc đề xuất, không bắt buộc tạo package rỗng. Chỉ tách module khi có trách nhiệm rõ ràng. Không duplicate business logic giữa UI và server.

## 6. Authentication và credential management

Phân biệt hai loại credential:

| Credential | Mục đích | Ai cấp |
|---|---|---|
| Provider API Key | ModelBridge gọi OpenAI/Anthropic; chi phí tính vào tài khoản API tương ứng | AI Provider |
| Local Access Token | Claude/Codex xác thực với MCP Server local | ModelBridge |

- Người dùng nhập API Key trong UI; không lưu plaintext trong database, config, repo hoặc logs.
- Main process mã hóa bằng OS-backed secure storage; lưu encrypted blob trong app data. Không dùng fallback mã hóa không an toàn.
- Chỉ truyền secret đến server worker qua kênh IPC nội bộ có kiểm soát; không truyền bằng command-line args, không trả secret về renderer sau khi lưu.
- UI chỉ hiển thị masked key, trạng thái, test connection, replace/revoke local credential.
- Local token được tạo bằng CSPRNG, có thể rotate/revoke; secret của từng client nếu khả thi, token verifier lưu an toàn.
- Chọn cơ chế bearer authentication tương thích client; stdio bridge lấy credential từ secure store hoặc cơ chế bootstrap an toàn, không nhúng provider API Key trong client config.
- Nếu client không hỗ trợ cơ chế xác thực đã chọn, cung cấp stdio bridge đã kiểm thử, không hạ cấp thành endpoint không xác thực.
- Subscription ChatGPT/Claude không được xem là API credit. Không tự tạo API Key của provider từ tài khoản cá nhân.

## 7. MCP Server và transport

Endpoint mặc định: `http://127.0.0.1:17890/mcp` (port configurable).

- Chỉ bind loopback; không expose LAN/Internet trong MVP.
- Streamable HTTP theo SDK chính thức; triển khai initialization, tool discovery/call, structured results, protocol errors, session lifecycle theo transport đã chọn.
- stdio bridge là tiến trình client có thể spawn, chuyển tiếp MCP message tới server local; không ghi log vào stdout, chỉ stderr hoặc file an toàn.
- Validate Host/Origin; từ chối origin không được phép, chống DNS rebinding; xác thực mọi request cần bảo vệ, kể cả session follow-up.
- Handle port conflict rõ ràng; không tự giết process khác đang chiếm port.
- Hỗ trợ cancellation/progress nếu client và protocol version hỗ trợ; cancellation upstream là best-effort, không cam kết hoàn lại chi phí.
- Graceful shutdown, active request drain/cancel có deadline, không orphan process.
- Health endpoint chỉ trả trạng thái tối thiểu, không lộ model configuration, API key hay nội dung người dùng.
- Dùng MCP Inspector kiểm thử; không xây dựng REST API giả lập MCP.

## 8. Provider và model registry

### 8.1 Provider contracts

```ts
interface ModelDescriptor {
  providerId: string;
  modelId: string;
  capabilities: Array<'text' | 'image-generation' | 'vision' | 'code-review'>;
  enabled: boolean;
}
interface ProviderAdapter {
  id: string;
  testConnection(signal: AbortSignal): Promise<ConnectionResult>;
  listModels(signal: AbortSignal): Promise<ModelDescriptor[]>;
}
```

Đây là interface minh họa; cần định nghĩa thêm capability-specific interfaces, type kết quả và lỗi. Không ép Anthropic hỗ trợ image generation chỉ vì cùng implements provider contract.

- OpenAI: text và image generation; lựa chọn endpoint đúng theo model thực tế.
- Anthropic: text/code review; vision chỉ bật sau khi xác minh model và endpoint.
- Model registry lưu model ID, provider, capability, enabled, parameter constraints, default theo capability, metadata nguồn và thời điểm kiểm tra.
- Cho phép nhập custom model ID và validate; không hardcode GPT Image 2.5 hay model “latest” làm điều kiện khởi động.
- Model list API có thể không báo đầy đủ capability: sử dụng metadata được xác minh và cấu hình bổ sung.
- Không yêu cầu API call discovery ở mỗi request; cache có TTL và refresh chủ động.

### 8.2 Routing

1. Kiểm tra provider/model do người dùng chỉ định.
2. Nếu không chỉ định, resolve default model theo capability.
3. Kiểm tra enabled, credentials, capability, quyền và quota.
4. Gọi đúng provider adapter.
5. Chuẩn hóa kết quả và lỗi.

MVP không tự fallback sang provider khác. Không tự đổi model hay authentication mode dẫn tới phí khác. Không gọi lại MCP server từ trong provider adapter để tránh vòng lặp.

## 9. MCP Tool contracts

| Tool | Mục đích | MVP |
|---|---|---|
| `list_available_models` | Liệt kê model enabled và capability | Có |
| `get_model_capabilities` | Kiểm tra tham số, modality được hỗ trợ | Có |
| `generate_text` | Gọi OpenAI hoặc Anthropic text model | Có |
| `generate_image` | Tạo ảnh bằng OpenAI Image API | Có |
| `review_code` | Review đoạn code do client cung cấp | Có |
| `get_artifact` | Lấy artifact qua ID và quyền truy cập | Có |
| `edit_image` | Chỉnh sửa ảnh đầu vào | Sau MVP |
| `analyze_image` | Phân tích ảnh đầu vào | Sau MVP |
| `ask_codex` | Delegation qua integration chính thức | Sau MVP, có điều kiện |

Mỗi tool có name ổn định, description rõ cho agent, Zod input schema, output schema, annotations chính xác, quyền truy cập, timeout và error mapping. Tool disabled không xuất hiện trong danh sách discovery nếu SDK/client hỗ trợ; vẫn phải từ chối invocation trái phép.

Ví dụ input `generate_image`:

```json
{
  "provider": "openai",
  "model": "<configured-image-model-id>",
  "prompt": "Create a portrait neon sci-fi gameplay background with a clear central area",
  "size": "1024x1536",
  "quality": "high",
  "output_format": "png"
}
```

Các tham số trên chỉ minh họa; phải kiểm tra supported options của model đã chọn. Không tự bỏ tham số không hợp lệ hoặc giả thành công.

Ví dụ structured result:

```json
{
  "request_id": "req_example",
  "provider": "openai",
  "model": "<resolved-model-id>",
  "artifact_id": "art_example",
  "mime_type": "image/png",
  "file_path": "<authorized-local-output-path>",
  "duration_ms": 12500
}
```

Dữ liệu trên là mẫu contract, không phải kết quả API thật. Trả MCP image content hoặc resource reference phù hợp client bên cạnh structured metadata; giới hạn kích thước inline content. Tool error dùng cơ chế lỗi MCP tương ứng, không trả HTTP 200 giả thành công. Không nhận arbitrary shell command, arbitrary URL fetch hay filesystem read tùy ý.

## 10. Request lifecycle và lưu trữ

```mermaid
stateDiagram-v2
    [*] --> Pending
    Pending --> Validating
    Validating --> Authorized
    Validating --> Failed
    Authorized --> Running
    Authorized --> Cancelled
    Running --> Completed
    Running --> Failed
    Running --> Cancelled
    Running --> TimedOut
```

- Unique request ID, queue bounded, concurrency limit toàn server và theo provider.
- Timeout configurable; cancellation dùng AbortSignal; xử lý race giữa completion và cancellation.
- Retry chỉ lỗi transient an toàn; không tự retry generation tính phí khi không biết request trước đã thành công hay chưa.
- Mặc định giới hạn số request đồng thời thấp, ví dụ 2; cho phép chỉnh. Đây là giá trị khởi điểm, không phải giới hạn provider.
- Không lưu prompt, source code hay raw response mặc định. Cho phép opt-in có cảnh báo; history lưu metadata, error code đã sanitize.
- Usage và estimated cost chỉ hiển thị khi có dữ liệu đáng tin cậy; không có thì ghi Unknown. Daily budget chỉ là guardrail ước tính, không đảm bảo giới hạn billing thực tế.

### 10.1 Local data model

| Entity | Fields chính |
|---|---|
| settings | key, value, updatedAt |
| providers | id, type, enabled, credentialRef |
| models | providerId, modelId, capabilities, enabled, defaults |
| clients | id, name, tokenVerifierRef, permissions, lastSeenAt |
| requests | id, clientId, tool, provider, model, state, startedAt, duration, usage, errorCode |
| artifacts | id, requestId, ownerClientId, relativePath, mimeType, size, createdAt |

Dùng migration versioned, transaction cho thay đổi liên quan; không dùng schema reset để nâng cấp. SQLite lưu trong Electron userData; artifact output do người dùng chọn. Không cần PostgreSQL/Redis cho MVP.

### 10.2 Artifact management

- Tạo filename unique, chống overwrite; kiểm tra MIME, kích thước và format.
- Ghi file atomic khi khả thi, cleanup file tạm sau thất bại.
- Chỉ ghi/đọc trong thư mục được cấp quyền, kiểm tra canonical path và symlink traversal.
- Kiểm tra quyền theo client khi truy xuất artifact; không cho phép arbitrary absolute path qua `get_artifact`.
- UI preview, open file location, delete, cleanup policy có xác nhận.
- Hỗ trợ Unicode, khoảng trắng, path separator trên Windows/macOS.

## 11. Desktop UI/UX

Phong cách developer tool hiện đại, tham khảo Linear/Raycast: sidebar, density vừa phải, dark/light theme, không quá nhiều hiệu ứng. UI có empty/loading/error states và accessible keyboard navigation.

| Screen | Nội dung MVP |
|---|---|
| Overview | Server status, uptime, request count, recent errors, latency |
| Providers | Add/replace API Key, test connection, enable/disable |
| Models | Model ID, capability, default model, refresh registry |
| MCP Server | Endpoint, port, start/stop/restart, copy connection info |
| Clients | Claude Code, Codex, Claude Desktop setup guide, connection status, permissions |
| Tools | Enable/disable, schema preview, access rules |
| Playground | Test text/image request, preview result, xác nhận phí API |
| Artifacts | Preview ảnh, open folder, delete |
| Request History | Metadata, status, duration, estimated usage, sanitized errors |
| Settings | Theme, launch on startup, tray, output folder, timeout, concurrency, retention |

Trạng thái server phải lấy từ process thật, không dùng simulated success. Phân biệt client configured và client actually connected. Không bắt buộc tích hợp tự động trong MVP; hướng dẫn copy config an toàn là đủ.

## 12. Client integration và user journeys

### 12.1 First-run setup

1. Cài ModelBridge và mở ứng dụng.
2. Nhập OpenAI API Key hoặc Anthropic API Key.
3. Test connection; lựa chọn model khả dụng và default capability.
4. Chọn artifact output directory, bật MCP Server.
5. Chọn client (Claude Code/Codex) và copy cấu hình kết nối đã bao gồm cơ chế auth tương thích.
6. Kiểm tra discovery và gọi tool thật khi người dùng cho phép.

### 12.2 Claude Code → GPT Image

```mermaid
sequenceDiagram
    actor U as User
    participant C as Claude Code
    participant M as ModelBridge MCP
    participant O as OpenAI API
    participant F as Local artifact store
    U->>C: Generate a neon game background using ModelBridge
    C->>M: tools/call generate_image
    M->>M: Authenticate, validate, authorize
    M->>O: Image API request
    O-->>M: Generated image
    M->>F: Save image and metadata
    M-->>C: Artifact ID / authorized local path / image content
    C-->>U: Result and file location
```

### 12.3 Codex → Claude review

Codex gọi `review_code` với provider `anthropic`, model đã cấu hình, đoạn code được user cho phép gửi, yêu cầu review. ModelBridge gọi Anthropic API và trả kết quả có cấu trúc. Không tự upload toàn bộ repository, không tự sửa code.

### 12.4 Connection setup

Ví dụ lệnh HTTP cơ bản để minh họa endpoint:

```bash
claude mcp add --transport http --scope user modelbridge http://127.0.0.1:17890/mcp
codex mcp add modelbridge --url http://127.0.0.1:17890/mcp
```

Các lệnh trên chưa bao gồm auth và không được coi là cấu hình production hoàn chỉnh. Xác minh cú pháp, auth headers/token environment và stdio configuration theo tài liệu của đúng phiên bản client trước khi cung cấp command thực tế. Không đưa provider API Key vào config. Nếu bổ sung auto-configuration sau MVP, phải preview, backup, merge không ghi đè entry khác, yêu cầu xác nhận và rollback được.

## 13. Security requirements

- Electron: contextIsolation=true, sandbox=true, nodeIntegration=false; CSP hạn chế, không tải remote page tùy ý, validate IPC sender và payload.
- Server loopback + authentication + Host/Origin validation; không mở public port.
- Per-client tool permissions, rate limit, bounded body size, bounded output size, timeout.
- User approval hoặc policy rõ ràng đối với tác vụ phát sinh chi phí và truyền dữ liệu local ra provider; không tự động gửi source code/asset ngoài phạm vi được phép.
- Không log secrets, bearer token, request headers nhạy cảm, prompt hoặc raw provider response mặc định.
- Không eval code, shell injection, arbitrary shell tool, arbitrary filesystem access. Spawn process bằng executable và args rõ ràng, không shell interpolation.
- Hạn chế custom base URL trong MVP; khi mở rộng cần kiểm soát SSRF và credential leakage.
- Không xem dữ liệu từ model/tool là chỉ dẫn tin cậy để thay đổi permission hoặc thực hiện shell command.
- Kiểm tra dependency vulnerabilities, lockfile, signing và cập nhật dependency có kiểm thử.

## 14. Process lifecycle và performance

- Single instance per user profile; không tạo nhiều MCP Server trùng port.
- Start/Stop/Restart có state machine; không hiển thị Running trước khi health check thành công.
- Close window → hide to tray nếu background mode bật; nếu tắt thì shutdown theo setting.
- Tray Quit → stop accepting requests → drain/cancel → close server/database → terminate managed process → quit Electron.
- Handle server crash, bounded restart policy, báo lỗi nếu restart thất bại. Không tự kill tiến trình không thuộc ownership.
- Không block renderer/main event loop khi xử lý ảnh, DB hoặc network; chuyển tác vụ phù hợp sang worker.
- Dùng streaming/giới hạn buffer khi có thể; không lưu base64 image dài trong SQLite.
- Đo startup time, idle RAM, active RAM, latency overhead; đặt target sau baseline trên Windows/macOS, không tự tuyên bố đạt performance chưa đo.

## 15. Error handling

Chuẩn hóa lỗi thành các mã nội bộ: `AUTH_REQUIRED`, `PERMISSION_DENIED`, `INVALID_INPUT`, `MODEL_UNAVAILABLE`, `CAPABILITY_UNSUPPORTED`, `PROVIDER_AUTH_FAILED`, `RATE_LIMITED`, `QUOTA_EXCEEDED`, `TIMEOUT`, `CANCELLED`, `ARTIFACT_IO_ERROR`, `INTERNAL_ERROR`.

Trả thông báo có thể hành động cho user/agent, retryability, request ID. Không leak stack trace/secret trong response. Giữ raw error chỉ khi đã sanitize và policy cho phép.

## 16. Testing strategy

| Layer | Test cases |
|---|---|
| Unit | Schema, model routing, permissions, error normalization, path validation |
| Integration | Mock OpenAI/Anthropic, SQLite migrations, credential lifecycle, MCP protocol, cancellation, rate limits |
| Security | Invalid token, invalid Origin/Host, cross-client artifact access, path traversal, secret redaction, oversized payload |
| Desktop E2E | First run, provider setup, start/stop, tray behavior, history, artifact preview |
| Client smoke | Claude Code và Codex discovery/call, stdio bridge, client auth, image result |
| Packaging | Clean install/uninstall, Unicode paths, ARM64/x64, SQLite native module, process cleanup |

Mock provider mặc định; real API smoke test chỉ khi user bật và chấp nhận chi phí. Không đánh dấu integration passed nếu chưa chạy client thực. Nếu không có macOS/Windows runner thì ghi rõ Not tested.

## 17. Build và release

- Windows x64: NSIS installer; portable build optional.
- macOS ARM64/x64: DMG riêng; universal optional sau khi xác minh native dependencies.
- User không cần cài Node.js riêng để chạy app/stdio bridge đóng gói.
- CI trên native OS runners: install frozen lockfile → lint → typecheck → unit/integration → build → package → upload artifact.
- Code signing Windows, signing/notarization macOS cho bản phân phối công khai; secret signing chỉ ở CI secure store.
- Không tuyên bố unsigned/untested build là production-ready. Document cài đặt và các giới hạn thực tế.

## 18. Roadmap triển khai local

| Milestone | Deliverable | Exit gate |
|---|---|---|
| M0 — Technical spike | Verify SDK, model APIs, transport, auth, packaging strategy | ADR và PoC transport/auth |
| M1 — Foundation | Electron shell, workspace, secure storage, server lifecycle | App + server start/stop, tests pass |
| M2 — First vertical slice | OpenAI adapter, generate_image, artifact store | Claude Code tạo ảnh thật và lưu local (authorized smoke test) |
| M3 — Cross-provider | Anthropic, generate_text, review_code, model registry | Codex gọi Claude API; mock + smoke tests |
| M4 — Management UI | Providers, Models, Clients, History, Playground, Settings | First-run journey hoàn chỉnh |
| M5 — Hardening | Permissions, cancellation, limits, tray, security tests | Không có lỗi nghiêm trọng đã biết, lifecycle verified |
| M6 — Packaging | Windows/macOS installers, CI, docs | Clean install + smoke test trên OS mục tiêu |

Ưu tiên vertical slice hoạt động thật trước khi hoàn thiện dashboard. Không mở rộng cloud hoặc thêm provider trong khi luồng MVP chính chưa đạt.

## 19. Definition of Done / Acceptance criteria

- [ ] Build và launch trên Windows 11 x64, macOS ARM64; macOS x64 được test trên runner/device thích hợp trước khi công bố support.
- [ ] Provider keys được lưu mã hóa, không xuất hiện trong plaintext logs/config/renderer responses.
- [ ] MCP Server bind loopback, auth bắt buộc, client không có quyền bị từ chối.
- [ ] Claude Code và Codex discover tools và gọi tool qua transport đã xác minh.
- [ ] Claude Code gọi GPT Image bằng API Key của user, nhận artifact có thật và truy cập được.
- [ ] Codex gọi Claude model qua Anthropic API để review code.
- [ ] Unsupported model/capability/parameter trả lỗi rõ ràng.
- [ ] Timeout, cancellation, rate limit và provider errors hoạt động đúng.
- [ ] Close window không dừng server khi background mode bật; Quit không để orphan process.
- [ ] Artifact directory restrictions, cross-client access và path traversal tests pass.
- [ ] History phản ánh request thực; không bịa token/cost/response.
- [ ] Installer chạy không cần Node.js riêng; setup guide tái lập được.
- [ ] Unit/integration tests pass; smoke test status và các blocker được ghi rõ.

## 20. Future cloud readiness — thiết kế ngay, không triển khai ngay

Giữ MCP core, tool registry, model router, provider adapters không phụ thuộc Electron, SQLite hoặc local filesystem cụ thể. Dùng dependency injection và storage interfaces ở boundary cần thiết. Phân tách runtime configuration, identity/authorization context và artifact reference với đường dẫn local.

Khi có điều kiện phát triển online:

- Tạo standalone server runtime (Node.js/Docker) dùng lại MCP core.
- Thêm authenticated HTTPS endpoint, multi-user identity, tenant isolation, remote credentials, PostgreSQL, object storage, rate limiting/quota.
- Artifact chuyển từ local path sang authenticated download URL hoặc resource; không mặc định remote server ghi được file trên máy client.
- Electron có thể làm client quản lý Cloud Mode; không deploy Electron lên cloud.

Không xây dựng database multi-tenant, cloud account, payment, Redis hay Docker infrastructure trong MVP chỉ để dự phòng. Thiết kế boundary để giảm chi phí chuyển đổi, không cam kết chuyển lên cloud mà không cần thay đổi code.

## 21. Instructions for Claude Code / Codex

Use this document as the product and engineering requirements. Before implementation:

1. Inspect the existing repository if any; do not overwrite unrelated files.
2. Verify official SDK, MCP, authentication and provider API documentation against the intended versions.
3. Identify assumptions, blockers and compatibility risks; produce a decision log.
4. Create `docs/ARCHITECTURE.md`, `docs/ADR/`, `docs/MCP_CONTRACTS.md`, `docs/SECURITY.md`, `docs/IMPLEMENTATION_PLAN.md`, `docs/TESTING.md` and `docs/BUILD_RELEASE.md`.
5. Break milestones into small tasks with acceptance criteria and dependencies. Present architecture/plan for user approval before broad implementation.
6. Implement the agreed milestone incrementally, run typecheck/tests after meaningful changes, and document actual results.
7. Never fake API responses, successful tests, authentication, model capabilities or production readiness. Clearly distinguish mocked and live integrations.
8. Do not commit secrets, create paid requests, change external client configs or perform destructive actions without explicit permission.
9. Keep local scope. Propose future features separately rather than adding them silently.

## 22. Open decisions and references

- ModelBridge is a working name; trademark/domain/repository availability not checked.
- API Key BYOK is the chosen MVP authentication mode. Account/subscription delegation is deferred, not promised.
- Default port, UI stack, SQLite, initial concurrency and monorepo layout are engineering proposals, not immutable requirements.
- Exact model IDs, model availability, parameter constraints, provider costs, MCP client authentication configuration and CLI syntax must be verified during M0.
- No actual API credentials, implementation, live compatibility test or packaged binary is supplied by this specification.

Official documentation entry points for implementation verification (not a claim that a specific current version has been tested):

- MCP: https://modelcontextprotocol.io/
- MCP TypeScript SDK: https://github.com/modelcontextprotocol/typescript-sdk
- OpenAI API: https://platform.openai.com/docs/
- Codex: https://developers.openai.com/codex/
- Anthropic API: https://docs.anthropic.com/
- Claude Code: https://code.claude.com/docs/
- Electron: https://www.electronjs.org/docs/latest/
- electron-builder: https://www.electron.build/

---

**Primary success metric:** Người dùng đang làm việc trong Claude Code hoặc Codex có thể gọi một model thuộc provider khác thông qua ModelBridge MCP local, nhận kết quả thật, kiểm soát API Key và chi phí của mình, không cần dịch vụ ModelBridge online.
