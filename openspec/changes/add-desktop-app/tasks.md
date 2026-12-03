# Tasks

> Điều kiện tiên quyết: change `add-local-mcp-server` đã hoàn tất (CLI, control channel, `usage_daily` hoạt động và test pass).

## 1. Technical spike

- [x] 1.1 Chọn và pin phiên bản Electron có Node ≥ 22.13. Viết PoC xác minh `node:sqlite` và `@napi-rs/keyring` chạy trong main và trong chế độ `--cli`, kể cả khi đóng gói asar/asarUnpack. Ghi `docs/ADR/0005-electron-runtime.md`; nếu thất bại thì chốt phương án dự phòng trước khi tiếp tục
- [x] 1.2 PoC chế độ `ModelBridge.exe --cli`: spawn server không có cửa sổ, bridge qua pipe stdio, shim `.cmd` in được ra terminal Windows khi fuse `RunAsNode` tắt. Ghi kết quả vào ADR 0005
- [x] 1.3 Xác minh trên phiên bản client hiện hành: cú pháp `claude mcp add/remove` (HTTP có header), `codex mcp add/remove` (stdio có env và/hoặc HTTP có header), vị trí và định dạng file cấu hình Claude Code, Codex, Claude Desktop trên Windows/macOS. Ghi `docs/ADR/0006-client-integrations.md`, phần chưa xác minh được ghi rõ

## 2. Scaffolding desktop

- [x] 2.1 Tạo `apps/desktop` (main/preload/shared/renderer) với electron-vite hoặc phương án đã chốt, React, Tailwind, shadcn/ui, TanStack Query, i18n vi/en. Xác minh `pnpm --filter desktop dev` mở cửa sổ trống và `pnpm -r typecheck` pass
- [x] 2.2 Cấu hình bảo mật cửa sổ (sandbox, contextIsolation, nodeIntegration false, CSP, chặn navigation/window.open, custom protocol `app://`). Test Playwright Electron: điều hướng ra URL ngoài bị chặn
- [x] 2.3 Định nghĩa IPC contract bằng Zod trong `src/shared/ipc.ts`, preload expose `invoke`, main validate sender và payload. Unit test: channel lạ và payload sai bị từ chối

## 3. Storage migration v2

- [x] 3.1 Thêm migration v2 trong `storage-local`: bảng `model_prices`, các cột `clients.integration`, `clients.integration_applied_at`, `clients.token_rotated_at`. Integration test: DB v1 có dữ liệu lên v2 không mất dữ liệu, và CLI của change 1 vẫn chạy được trên DB v2

## 4. Desktop shell và server supervision

- [x] 4.1 Implement single instance, tray/menu bar với trạng thái và menu, close-to-tray có thông báo lần đầu, launch at login, tự bật server. Test Playwright Electron cho close-to-tray và instance thứ hai
- [x] 4.2 Implement entry chế độ `--cli` chuyển tiếp tới CLI của `apps/local-server`. Test: `--cli status` chạy không tạo cửa sổ và trả exit code đúng
- [x] 4.3 Implement `ServerSupervisor`: state machine, attach server ngoài qua `control.json` và `/_control/status`, spawn `--cli serve`, chỉ đặt `running` sau health, restart có backoff và giới hạn. Integration test: attach server do `modelbridge start` chạy, crash 3 lần dẫn tới `error`, port bận dẫn tới `error` mà không kill process khác
- [x] 4.4 Implement Quit theo ownership: graceful shutdown qua control, kill đúng child khi quá deadline, hỏi người dùng khi server do terminal khởi động. Test: sau Quit không còn process ModelBridge (kiểm tra danh sách process); reload renderer không ảnh hưởng request đang chạy

## 5. Management UI

- [x] 5.1 Dựng layout sidebar, theme sáng/tối/hệ thống, trạng thái rỗng/tải/lỗi chung, điều hướng bàn phím. Test Playwright: điều hướng toàn bộ sidebar bằng Tab/Enter
- [x] 5.2 Màn hình Providers (thêm/thay/xóa key qua IPC, masked, test connection, giải thích tính phí API). Test: renderer không bao giờ nhận key đầy đủ (kiểm tra response IPC)
- [x] 5.3 Màn hình Models (list, refresh, thêm custom, gán capability, bật/tắt, default, nhãn "cần cấu hình"). Test với fake adapter
- [x] 5.4 Màn hình Clients và Tools (configured vs connected, quyền có xác nhận chi phí, rotate, xóa, bật/tắt tool, xem schema). Test xác nhận chi phí khi cấp tool tính phí
- [x] 5.5 Màn hình Artifacts (preview qua `mb-artifact://` có kiểm tra containment, mở thư mục, xóa có xác nhận). Test: ID không tồn tại hoặc file nằm ngoài thư mục output trả lỗi, không lộ đường dẫn
- [x] 5.6 Màn hình Request History (lọc trạng thái, client, provider, thời gian; không hiện nội dung khi chưa opt-in) và Overview (status, endpoint, uptime, request/token hôm nay, lỗi gần đây). Test với dữ liệu mẫu
- [x] 5.7 Màn hình Settings với validate giống CLI và đề nghị restart khi đổi port. Test: giá trị không hợp lệ không được lưu; đổi port rồi restart thì endpoint mới hiển thị
- [x] 5.8 Trình hướng dẫn lần đầu 6 bước (bỏ qua được, quay lại được, chặn bước 3 khi key lỗi). Test Playwright E2E với provider mock: hoàn thành wizard thì server `running` và có default model

## 6. Usage dashboard

- [x] 6.1 Implement query tổng hợp `usage_daily` theo khoảng ngày và group-by provider/model/client, tính chi phí ước tính bằng micro-USD từ `model_prices`, đếm request không có usage. Unit test: tổng khớp dữ liệu mẫu, không có bảng giá thì không có tiền, ví dụ 3/15 USD ra 4,50 USD
- [x] 6.2 Màn hình Usage: bộ chọn khoảng thời gian, lọc/nhóm, biểu đồ cột input/output theo ngày (theo skill dataviz), bảng chi tiết, hiển thị "Không rõ" cho request không có usage, liên kết billing của provider, live refresh 3 giây khi đang hiển thị. Test Playwright: một request mock hoàn tất thì tổng hôm nay tăng mà không cần reload
- [x] 6.3 Form nhập bảng giá theo model, có nhãn "Ước tính", và xuất CSV (UTF-8 BOM, chạy trong worker). Test: tổng các cột CSV khớp UI, CSV không chứa prompt/secret

## 7. Client integrations (một chạm)

- [x] 7.1 Tạo `packages/client-integrations` với interface adapter, tiện ích backup (giữ 10 bản), ghi atomic và `execFile` không shell có timeout và sanitize output. Unit test backup/restore và sanitize token
- [x] 7.2 Adapter Claude Code theo cú pháp đã xác minh ở 1.3 (detect, inspect, plan, apply, remove). Test với CLI giả lập (fake executable ghi lại args): đúng args, không qua shell, token bị che trong preview
- [x] 7.3 Adapter Codex: ưu tiên `codex mcp add`, fallback sửa khối `[mcp_servers.modelbridge]` trong `config.toml` giữ nguyên các phần khác, có validate parse trước và sau. Test với fixture có 3 MCP server khác, chú thích và file TOML hỏng
- [x] 7.4 Adapter Claude Desktop (thử nghiệm, stdio): merge `mcpServers.modelbridge` vào JSON, command trỏ tới ModelBridge.exe với `--cli bridge`, token trong `env`. Test với fixture có server khác và JSON hỏng
- [x] 7.5 UI thẻ client: trạng thái (chưa cài, chưa cấu hình, đã cấu hình, đã kết nối, lỗi thời), hộp thoại chọn quyền (mặc định chỉ tool miễn phí, có cảnh báo chi phí), preview, xác nhận, hủy (xóa client tạm), cập nhật (rotate rồi apply lại), ngắt kết nối, khôi phục backup, hướng dẫn thủ công khi lỗi. Test Playwright với adapter giả
- [ ] 7.6 Xác minh thủ công trên Windows với Claude Code và Codex thật: một chạm, khởi động lại client, `tools/list` chạy được, thẻ chuyển sang "Đã kết nối", ngắt kết nối không ảnh hưởng MCP server khác. Ghi kết quả thực vào `docs/TESTING.md`

## 8. Packaging và CI

- [ ] 8.1 Cấu hình electron-builder (NSIS per-user Windows x64, DMG arm64/x64, asarUnpack keyring, fuses), shim `modelbridge` trong `resources/bin`, tùy chọn thêm vào PATH có xác nhận và gỡ khi uninstall, uninstaller gọi `--cli stop`. Xác minh: build installer Windows chạy được trên máy không có Node.js
- [ ] 8.2 GitHub Actions matrix Windows/macOS arm64/macOS x64: frozen install, lint, typecheck, test, build, đóng gói, upload artifact. Xác minh pipeline xanh trên một PR thử
- [ ] 8.3 Viết `docs/BUILD_RELEASE.md` (cách build, mục "Bản chưa ký" có cảnh báo SmartScreen/Gatekeeper, uninstall giữ dữ liệu và cách xóa thủ công) và cập nhật `README.md` với hướng dẫn cho người dùng không chuyên kèm ảnh chụp màn hình. Cập nhật `docs/SECURITY.md` (IPC, fuses, token trong cấu hình client). Xác minh có người làm theo README trên máy sạch

## 9. Kiểm thử tích hợp cuối

- [ ] 9.1 Smoke test trên Windows 11 x64 sạch: cài installer → wizard → kết nối Claude Code một chạm → (khi người dùng cho phép phí API) gọi `generate_image` thật → thấy artifact và token/ảnh trên Usage → Quit thì không còn process → gỡ cài đặt giữ dữ liệu. Ghi kết quả thực
- [ ] 9.2 Chạy test tự động trên CI macOS. Ghi rõ smoke test thủ công macOS là "Not tested" nếu chưa có thiết bị
