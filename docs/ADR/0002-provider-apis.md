# ADR 0002 — Provider APIs (OpenAI, Anthropic)

- **Trạng thái**: Accepted (spike 2026-12-03)
- **Nguồn**: type definitions của `openai@7.69.0` và `@anthropic-ai/sdk@1.16.0`. Chưa gọi API thật (không có key, không phát sinh phí).

## OpenAI (`openai@7.69.0`)

- **Text**: Responses API `client.responses.create({ model, input, instructions?, max_output_tokens?, temperature? }, { signal })`. Kết quả có `output_text`. Usage là `ResponseUsage { input_tokens, output_tokens, input_tokens_details.cached_tokens }`.
- **Image**: `client.images.generate({ model, prompt, size?, quality?, output_format?, background?, n? }, { signal })`. Model GPT Image trả `data[].b64_json` mặc định. Response có `output_format`, `usage { input_tokens, output_tokens, total_tokens, input_tokens_details }`, đôi khi thêm `svg_usage`.
  - Giá trị `quality` trong type: `low | medium | high | xhigh | max | auto` (cùng `standard`/`hd` cho dall-e).
  - Giá trị `output_format`: `png | webp | jpeg | gif | svg`.
  - `size`: chuỗi tự do, gợi ý `1024x1024 | 1024x1536 | 1536x1024 | auto`.
  - Union `ImageModel` liệt kê `gpt-image-1`, `gpt-image-1-mini`, `gpt-image-1.5`, `gpt-image-2`, `gpt-image-2.5-*`, `gpt-image-2.6-*`, `chatgpt-image-latest`, `dall-e-2/3`. **Không hardcode** danh sách này làm điều kiện chạy.
- **Models**: `models.list()` và `models.retrieve(id)` trả `{ id, created, owned_by }` và **không có capability**.
- **Lỗi**: `APIError` (có `status`, `code`, `type`), `AuthenticationError` 401, `PermissionDeniedError` 403, `NotFoundError` 404, `RateLimitError` 429 (quota hết khi `code === 'insufficient_quota'`), `InternalServerError` ≥500, `APIConnectionError`, `APIConnectionTimeoutError`, `APIUserAbortError`.

## Anthropic (`@anthropic-ai/sdk@1.16.0`)

- **Text**: `client.messages.create({ model, max_tokens, system?, messages, temperature? }, { signal })`. `max_tokens` là **bắt buộc**. `stop_reason` thuộc `end_turn | max_tokens | stop_sequence | tool_use | pause_turn | refusal | model_context_window_exceeded`. Usage: `input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`.
- **Models**: `models.list()` và `models.retrieve(id)` trả `ModelInfo { id, display_name, capabilities | null, lifecycle, max_input_tokens, max_tokens, deprecated_at, retires_at }`.
- **Lỗi**: cùng phân cấp như OpenAI (`APIError`, 401/403/404/429/5xx, connection, abort). Lỗi hết credit là 400 `invalid_request_error` với thông điệp về credit balance, hoặc 429.

## Quyết định

1. Truyền `maxRetries: 0` và `timeout` lớn hơn timeout của ta cho cả hai SDK. Request manager tự lo timeout và retry.
2. `generate_image` chỉ chấp nhận `output_format` ∈ {`png`, `jpeg`, `webp`}, vì artifact store kiểm tra magic bytes cho 3 định dạng này. `gif`/`svg` trả `INVALID_INPUT`. Mở rộng sau.
3. **Seed ràng buộc tham số** theo *họ* model (khớp tiền tố `gpt-image-`):
   - `size`: `1024x1024 | 1024x1536 | 1536x1024 | auto`
   - `quality`: `low | medium | high | auto`
   - `output_format`: `png | jpeg | webp`
   - Các giá trị như `xhigh`/`max` chỉ có trong type SDK mới nhất, chưa xác minh với model cụ thể, nên **không** seed. Người dùng có thể ghi đè constraints qua CLI.
   - Model không khớp họ nào có constraints `unknown` và không bị validate cứng.
4. Capability khi discovery:
   - OpenAI: model mới **không** được gán capability (API không cung cấp), ở trạng thái disabled.
   - Anthropic: nếu `ModelInfo.lifecycle === 'active'`, gán `text` và `code-review` (provider xác nhận đây là model Messages API), nhưng **vẫn disabled** cho tới khi người dùng bật.
5. `max_tokens` mặc định cho Anthropic là 4096 khi client không truyền `max_output_tokens`.
6. Ánh xạ usage chuẩn hóa:
   - OpenAI text: `cached_input_tokens = input_tokens_details.cached_tokens`.
   - OpenAI image: lấy `input/output_tokens` từ `usage` nếu có; `image_count = data.length`.
   - Anthropic: `cached_input_tokens = cache_read_input_tokens`.
