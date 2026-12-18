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
- **Xuất `.srt`** (chỉ tiếng Việt hoặc song ngữ), **nạp bản dịch tự làm** (`.srt`/`.vtt`/`.json`, xem bên dưới), và dịch lại đoạn đang xem.
- **Phím tắt:** `Alt+V` bật/tắt phụ đề, `Alt+B` bật/tắt song ngữ, `Alt+N` bật/tắt giải thích.

## Chế độ giải thích 💡

Ngoài bản dịch, extension có thể kèm **giải thích ngắn** cho những câu nhắc tới thuật ngữ, bài báo, hệ thống hay bối cảnh mà sinh viên dễ không biết (ReAct, MCP, Toolformer, reward hacking…).

- **Thẻ 💡 Giải thích** nằm dưới thanh trạng thái của panel, hiện giải thích của câu đang phát. Nếu câu đó không có giải thích, thẻ giữ lại giải thích của vài câu ngay trước để bạn kịp đọc. Bấm vào thẻ để tua lại đúng câu đó.
- **Trong transcript**, câu có giải thích hiện thêm dòng 💡 bên dưới. Ô tìm kiếm cũng tìm cả trong phần giải thích.
- **Trên video:** chọn **⋯ → Bật/tắt giải thích trên video** thì giải thích hiện ở góc phải trên.
- Nút **💡** trên panel (hoặc `Alt+N`) bật/tắt toàn bộ phần giải thích.

**Nguồn giải thích:**
- **Dịch bằng API:** bật "nhờ model viết thêm giải thích" trong Cài đặt (mặc định đã bật; tốn thêm khoảng 20–30% token). Các đoạn đã dịch từ trước chưa có giải thích: dùng **⋯ → Dịch lại đoạn đang xem**, hoặc xóa bản dịch đã lưu rồi dịch lại.
- **Nạp từ file:** JSON thêm trường `"note"`; SRT thêm một dòng bắt đầu bằng `💡` hoặc `Giải thích:` trong khối.

## Cài đặt

1. Giải nén file zip.
2. Mở `chrome://extensions`, bật **Developer mode** (góc phải trên).
3. Bấm **Load unpacked** và chọn thư mục `yt-vietsub` (thư mục chứa `manifest.json`).
4. Trang Cài đặt tự mở ra. Chọn nhà cung cấp, dán API key, bấm **Kiểm tra kết nối**, rồi bấm **Lưu**.
   - Gemini có gói miễn phí. Lấy key tại https://aistudio.google.com/apikey.
   - Nếu model mặc định báo lỗi 404, bấm **Tải danh sách model** rồi chọn model *flash* mới nhất.
5. Mở một video bài giảng. Bảng **Vietsub** hiện bên phải video. Bấm **Dịch**, hoặc để extension tự dịch nếu tiêu đề có “CS329Z”.

Edge, Brave, Cốc Cốc và Arc cũng dùng được, vì đều chạy trên Chromium bản 111 trở lên.

## Cập nhật tự động

Extension cài bằng **Load unpacked** đọc file thẳng từ thư mục trên máy. Cứ mỗi phút extension kiểm tra file của chính nó. Thấy file đổi (vừa `git pull`), nó tự nạp lại và thay bản mới vào các tab YouTube đang mở. Bạn không phải bấm ↻ trong `chrome://extensions` nữa.

**Thiết lập một lần:** biến thư mục Chrome đang dùng thành bản clone của repo. Giữ nguyên đường dẫn thì API key, cài đặt và bản dịch đã lưu vẫn còn. Chạy trong PowerShell:

```powershell
cd "$HOME\Downloads\yt-vietsub\yt-vietsub"   # thư mục bạn đã chọn khi Load unpacked
git init -b main
git remote add origin https://github.com/dungvuColder/ytb-translate-extension.git
git fetch origin
git reset --hard origin/main
git branch --set-upstream-to=origin/main main
```

Sau đó vào `chrome://extensions`, bấm ↻ **một lần cuối**.

**Từ đó trở đi**, chọn một trong hai cách:
- Bấm đúp `scripts\update.bat` mỗi khi muốn cập nhật.
- Bấm đúp `scripts\enable-autoupdate.bat` một lần. Từ đó mỗi lần đăng nhập Windows, máy tự chạy `git pull` ẩn. Muốn tắt thì chạy `scripts\disable-autoupdate.bat`.

Nếu một tab YouTube vẫn hiện "Extension vừa được cập nhật — tải lại trang (F5)…", bấm F5 tab đó.

## Dịch trước bằng script riêng rồi nạp vào (không tốn API của extension)

Cách này hợp khi bạn muốn dịch cả khóa bằng script, chatbot hay model của riêng mình, rồi chỉ dùng extension để xem.

**1. Lấy phụ đề gốc**, có hai cách:
- Từng video: trong panel chọn **⋯ → Tải phụ đề gốc (.srt) để tự dịch**. File tải về đã có sẵn ID video trong tên.
- Cả playlist, dùng [yt-dlp](https://github.com/yt-dlp/yt-dlp):
  ```bash
  yt-dlp --skip-download --write-subs --write-auto-subs --sub-langs en --convert-subs srt \
         -o "%(title)s [%(id)s].%(ext)s" "<link playlist CS329Z>"
  ```

**2. Dịch bằng script của bạn.** Bắt buộc giữ nguyên số thứ tự và mốc thời gian, chỉ thay phần chữ. Extension đọc được các dạng sau:

| Định dạng | Nội dung |
|---|---|
| `.srt` / `.vtt` chỉ tiếng Việt | câu tiếng Anh được ghép lại tự động từ phụ đề gốc theo thời gian |
| `.srt` / `.vtt` song ngữ | mỗi khối: các dòng tiếng Việt trước, dòng tiếng Anh sau |
| `.json` | `[{"start": 12.3, "end": 15.0, "vi": "...", "en": "...", "note": "giải thích (tùy chọn)"}]`; cũng nhận `s/e`, `text`, thời gian dạng `"00:00:12,300"` |

Đặt tên file có ID video, ví dụ `Lecture 3 [dQw4w9WgXcQ].vi.srt` hoặc `dQw4w9WgXcQ.vi.srt`.

Gợi ý prompt cho script: *"Dịch file SRT bài giảng sau sang tiếng Việt. Giữ nguyên số thứ tự và mốc thời gian, mỗi khối chỉ thay phần chữ. Thuật ngữ theo bảng: … (dán bảng thuật ngữ trong Cài đặt). Chỉ trả về nội dung SRT."* Nên gửi khoảng 100–150 khối mỗi lần để model không bỏ sót.

**3. Nạp vào extension:**
- Một video: mở video, chọn **⋯ → Nạp bản dịch có sẵn**.
- Nhiều video: vào **Cài đặt → Nạp bản dịch có sẵn**, rồi chọn cùng lúc nhiều file.

Mở video là bản dịch hiện ngay, overlay, transcript và tìm kiếm chạy như bình thường, không gọi API. Bản đã nạp được ưu tiên hơn bản dịch bằng API. Muốn quay lại dịch bằng API thì chọn **⋯ → Bỏ bản dịch đã nạp**.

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
scripts/           update.bat, enable-autoupdate.bat, disable-autoupdate.bat (Windows)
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

Sau khi sửa code, extension tự nạp lại trong vòng 1 phút (xem mục Cập nhật tự động).
