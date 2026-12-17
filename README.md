# YT Vietsub

Extension Chrome dịch phụ đề YouTube sang tiếng Việt bằng LLM. Nó được làm cho các bài giảng chuyên ngành như Stanford CS329Z, nơi bản dịch tự động của YouTube hay dịch sai thuật ngữ.

## Vì sao dịch tốt hơn bản dịch tự động của YouTube

- **Dịch theo đoạn, có ngữ cảnh.** Mỗi lần extension gửi khoảng 40 dòng, kèm vài dòng trước và sau, cùng tên khóa học và tiêu đề video.
- **Gộp câu bị cắt vụn.** Phụ đề gốc thường bị chia giữa câu. Model gộp các mảnh thành câu hoàn chỉnh rồi mới dịch, và thời gian hiển thị được tính lại theo từng câu.
- **Bảng thuật ngữ bắt buộc.** Bạn quyết định từ nào giữ nguyên tiếng Anh (agent, prompt, token…) và từ nào dịch. Bảng mặc định được soạn sẵn cho CS329Z.
- **Thuật ngữ nhất quán trong cả video.** Mỗi đoạn, model trả về các thuật ngữ nó đã dùng. Các đoạn sau phải dùng đúng cách dịch đó.
- **Sửa lỗi nhận dạng giọng nói và bỏ từ đệm** (um, uh, you know…).

## Giao diện

- **Phụ đề trên video.** Chữ to, nền mờ, tự né thanh điều khiển và hoạt động cả khi toàn màn hình. Kéo khung phụ đề để đổi vị trí. Rê chuột vào để xem câu gốc.
- **Chế độ song ngữ.** Câu tiếng Anh màu vàng nằm dưới (hoặc trên) câu tiếng Việt.
- **Bảng transcript bên phải video.** Câu đang phát được tô sáng và bảng tự cuộn theo. Bấm vào câu bất kỳ để tua tới đó. Có ô tìm kiếm EN/VI. Nếu bạn tự cuộn, bảng hiện nút “↓ Về câu đang phát”.
- **Dịch dần.** Extension dịch đoạn đang xem trước. Đoạn nào chưa dịch xong thì tạm hiện câu gốc.
- **Lưu bản dịch.** Bản dịch được lưu lại, nên lần sau mở video thì có ngay và không tốn thêm request.
- **Xuất `.srt`** (chỉ tiếng Việt hoặc song ngữ), mở file `.srt`/`.vtt` có sẵn, và dịch lại đoạn đang xem.
- **Phím tắt:** `Alt+V` bật/tắt phụ đề, `Alt+B` bật/tắt song ngữ.

## Cài đặt

1. Giải nén file zip.
2. Mở `chrome://extensions`, bật **Developer mode** (góc phải trên).
3. Bấm **Load unpacked** và chọn thư mục `yt-vietsub` (thư mục chứa `manifest.json`).
4. Trang Cài đặt tự mở ra. Chọn nhà cung cấp, dán API key, bấm **Kiểm tra kết nối**, rồi bấm **Lưu**.
   - Gemini có gói miễn phí. Lấy key tại https://aistudio.google.com/apikey.
   - Nếu model mặc định báo lỗi 404, bấm **Tải danh sách model** rồi chọn model *flash* mới nhất.
5. Mở một video bài giảng. Bảng **Vietsub** hiện bên phải video. Bấm **Dịch**, hoặc để extension tự dịch nếu tiêu đề có “CS329Z”.

Edge, Brave, Cốc Cốc và Arc cũng dùng được, vì đều chạy trên Chromium bản 111 trở lên.

## Cách lấy phụ đề gốc

YouTube hiện đòi một token chống bot (PoToken) cho endpoint `timedtext`, nên gọi URL phụ đề trực tiếp thường trả về rỗng. Extension xử lý theo thứ tự sau:

1. Thử gọi URL phụ đề trực tiếp.
2. Nếu không được, `inject.js` lấy phản hồi `timedtext` mà chính player YouTube đã tải (đã kèm token hợp lệ).
3. Nếu player chưa tải phụ đề, extension tự bật CC rồi bắt phản hồi đó. Phụ đề gốc của YouTube sau đó được ẩn đi.

Nếu cả ba bước đều thất bại, bạn bật CC bằng tay (phím `C`), rồi chọn **⋯ → Lấy lại phụ đề gốc**.

## Cấu trúc

```
manifest.json
src/inject.js      MAIN world: bắt response timedtext và đọc danh sách track của player
src/content.js     lấy phụ đề, overlay, bảng transcript, đồng bộ theo thời gian video
src/content.css
src/core.js        parse json3/xml/srt/vtt, chia đoạn, prompt, gộp nhóm câu, xuất srt
src/background.js  gọi LLM (OpenAI-compatible / Anthropic), hàng đợi song song, retry 429, cache
options/           trang cài đặt
```

## Mẹo

- Gặp lỗi 429 (vượt giới hạn) thì giảm “Số request song song” xuống 1–2.
- Muốn đổi cách dịch một thuật ngữ: sửa bảng thuật ngữ, chọn **⋯ → Xóa bản dịch đã lưu**, rồi bấm Dịch lại.
- Video của môn khác: sửa ô “Ngữ cảnh khóa học” và bảng thuật ngữ cho phù hợp.

## Phát triển

```bash
npm test     # test phần parse/chia đoạn/gộp câu và pipeline dịch với model giả (cần Node 18+)
npm run zip  # đóng gói để chia sẻ
```

Sau khi sửa code: vào `chrome://extensions`, bấm ↻ ở extension, rồi tải lại tab YouTube.
