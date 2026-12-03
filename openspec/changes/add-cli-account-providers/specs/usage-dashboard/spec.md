## MODIFIED Requirements

### Requirement: Optional estimated cost
Người dùng SHALL nhập được bảng giá cho mỗi model của provider dùng API key (giá trên 1 triệu input tokens, trên 1 triệu output tokens, trên ảnh, đơn vị USD). Chỉ khi có bảng giá, UI mới hiển thị chi phí, luôn kèm nhãn "Ước tính" và ghi chú rằng hóa đơn thật nằm ở trang billing của provider. Request không có usage MUST bị loại khỏi ước tính, và UI nêu rõ việc loại này. Request qua provider phiên CLI (nguồn subscription) MUST NOT được quy ra tiền; UI chỉ hiển thị token và số request của chúng, kèm nhãn "Subscription".

#### Scenario: No price configured
- **WHEN** chưa nhập bảng giá cho model nào
- **THEN** UI không hiển thị số tiền, chỉ hiển thị token và gợi ý nhập bảng giá nếu muốn ước tính

#### Scenario: Estimate with price
- **WHEN** model có giá 3 USD/1M input và 15 USD/1M output, và đã dùng 1.000.000 input cùng 100.000 output tokens
- **THEN** UI hiển thị "Ước tính: 4,50 USD"

#### Scenario: Subscription usage
- **WHEN** trong kỳ có 50 request qua `codex-cli` với tổng 200.000 tokens
- **THEN** UI hiển thị số request và token đó dưới nhãn "Subscription", không có ô nhập giá và không có số tiền
