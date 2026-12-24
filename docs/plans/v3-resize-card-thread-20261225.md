# Dashboard v3: kéo rộng card reviewer, card nhỏ theo dõi thread
## Plan schema
loop-plan/v1
## Target
Trên sơ đồ v3, kéo cạnh phải một card reviewer thì mọi card reviewer cùng rộng ra hoặc hẹp lại theo. Nút "Open thread" mở một card nhỏ, cập nhật liên tục thread đang chạy tới đâu, trong khi sơ đồ vẫn sống.
Lời người dùng: "v3 Card reviewer cho phep resize width nhưng đồng bộ width các card cùng loại"; "Nút open thread => mở card nhỏ cập nhật running của thread".
## Hướng làm đã duyệt
Decision: auto, 2026-12-24, sau review-think-20261224-001 (đồng thuận sau 2 vòng). Chỉ sửa trang; máy chủ đã gửi đủ dữ liệu.
Vì sao cần: tiêu đề phiên thường dài hơn 100 ký tự, card 324px chỉ hiện khoảng 38.
## Phạm vi
1. **Một chiều rộng cho mọi card phiên** (đang chạy và đã xong), biến CSS `--card` trên `#world`.
   - Mỗi card có một tay nắm ở cạnh phải: phần tử anh em như nút thread (card là một button), khóa `e:<key>`, cao bằng card, không chạm biểu tượng thread. Kéo bằng chuột/chạm: chiều rộng = chiều rộng đang hiệu lực lúc bắt đầu + quãng kéo / độ phóng của sơ đồ. Dùng chung mã kéo sơ đồ (`pointerdown` của `#map`), kể cả thả ngoài cửa sổ và `pointercancel`. Mỗi lúc chỉ một thao tác giữ con trỏ (kéo sơ đồ hoặc kéo card): lần chạm thứ hai bị bỏ qua; đang kéo card thì lăn chuột, phóng và nút Fit không đổi sơ đồ. Mọi đường kết thúc đều trả lại quyền này.
   - Bàn phím: `role=separator`, `aria-orientation=vertical`, tên, `aria-valuenow/min/max`; ← → đổi 16px tính từ chiều rộng đang hiệu lực, rồi đưa tay nắm vào khung nếu nó ra ngoài (dùng lại phần `focusin` có sẵn, không `fit()` sơ đồ người dùng đã đặt). Chỉ tay nắm của card đang chọn nằm trong thứ tự Tab, các tay nắm khác `aria-hidden`.
   - Chiều rộng muốn có `want` (mặc định 324) và chiều rộng hiệu lực `max(MIN, min(want, room))`, tính trong `place()`. `room = (chiều rộng sơ đồ − 56) / 0,75 − 321`: ở độ phóng nhỏ nhất của `fit()` cạnh trái card vẫn trong khung (1440 → 1101, 1186 → 837, 820 → 698). Giới hạn này chỉ bảo đảm cho sơ đồ tự canh; sơ đồ người dùng tự phóng hay kéo thì có thể ra ngoài khung như mọi hộp khác, nút Fit đưa về. Cửa sổ rộng lại thì `want` trở lại. `MIN` = 240, theo phép đo ở mục Bất biến.
   - Cột issue và bề rộng cả sơ đồ (`COL.issue`, `WIDE`) tính theo chiều rộng hiệu lực, giữ khoảng cách 41px và cột issue 280px. Đường nối, nút thread theo `place()` có sẵn.
   - Trong lúc kéo không `fit()` qua đường nào (stream, `ResizeObserver`); kéo xong thì `fit()` nếu người dùng chưa tự đặt sơ đồ. `ResizeObserver` gọi `place()` thay cho `fit()`.
   - Nhớ bằng `localStorage` (theo địa chỉ và cổng). Chỉ nhận số hữu hạn lớn hơn 0; thiếu, hỏng, hay `localStorage` ném lỗi khi đọc thì 324; ném lỗi khi ghi thì vẫn giữ trong bộ nhớ trang.
   - Điện thoại (≤ 760px): card rộng hết khung như nay, không có tay nắm.
2. **Card nhỏ** `#peek`, trong cột Log, anh em của `#log`, không nằm trên sơ đồ.
   - Mở từ "Open thread" ở khung issue và từ biểu tượng thread trên mọi card (cùng tên nên cùng tác dụng); `data-peek=<key>` thay `data-open` ở hai chỗ này. Một card mỗi lúc; mở cái khác thì thay nội dung. Giữ phiên của nó khi chọn phiên khác, lọc hay đổi project.
   - Đầu card (HTML cố định): tiêu đề, nút "Full thread" mở popup v1 như nay, nút đóng. Dưới: ảnh reviewer với vòng quay khi đang chạy, cặp chip, model, effort, trạng thái có đồng hồ từ `standing()`, chạy mỗi giây, tính từ `live`/`past` chưa lọc nên phiên bị lọc khỏi sơ đồ vẫn chạy.
   - Danh sách: đi theo `events`; sau lượt giao vòng n là các `acts` của vòng n, cũ ở trên, mới ở dưới. Không xếp theo giờ (hai vòng có thể chung một giây). Không liệt kê test riêng vì đã nằm trong `acts`.
   - Đang ở cuối thì bám cuối. Cuộn lên thì danh sách đứng yên (trạng thái và đồng hồ vẫn chạy) tới khi người đọc về cuối: máy chủ lấy mẫu lại dòng cũ nên thay giữa chừng sẽ làm mất chỗ đang đọc.
   - Phiên đã xong đọc qua `/board/session` như khung issue: `detail(key)` nhận khóa. Đang chạy rồi xong: nội dung giữ tới khi đọc được bản mới. Không đọc được thì trạng thái ghi "This session cannot be read.", mở lại thì hỏi lại. Tạm vắng ở cả hai danh sách (past → live đến thành hai sự kiện) hoặc bị xóa: giữ danh sách cuối, không tự đóng, nhưng trạng thái ghi "Not in the list now", hết vòng quay và đồng hồ; có lại thì chạy tiếp.
   - Đóng bằng ×, hoặc Escape khi popup không mở. Focus vào "Full thread" lúc mở; lúc đóng về nút đã mở, nút đó đã bị vẽ lại thì về biểu tượng thread của cùng phiên, không còn thì về "View all". Focus đang ở chỗ khác thì không giành.
   - Popup giờ chỉ mở từ ba nút cố định (View all, Settings, Full thread) nên chúng không bị vẽ lại: `openPopup` focus nút vừa bấm trước `showModal()` (Safari không focus nút khi bấm) và trình duyệt trả focus về đó. Bỏ `refocus()` và `from`, phần tìm nút theo khóa chuyển sang lúc đóng card nhỏ.
   - Bố cục: trên 1060px là phần dưới cột Log, cao `min(50%, 340px)`; 761–1060px là cột thứ hai cạnh Log, hàng Log giữ 32% như nay nên mở card không đổi kích thước sơ đồ; cửa sổ thấp thì đầu card nhỏ luôn hiện và cả card cuộn được tới danh sách (cao ít nhất 60px); ≤ 760px cố định ở đáy, cao tối đa 45dvh, có `scroll-padding-bottom` ở gốc và đệm đáy trang bằng chiều cao đó.
## Ngoài phạm vi
Sửa máy chủ, v1 (`skill-packs/`), v2; đổi chiều rộng khung project hay khung issue; ghi nhớ card nhỏ qua lần tải lại.
## Cố ý không làm
- Không có cách đổi chiều rộng bằng chuột mà không kéo: có bàn phím. Nâng cấp khi có người không kéo được.
- Card nhỏ là bản tóm tắt: dòng hoạt động do máy chủ cắt ở 90 ký tự và lấy mẫu phần cũ (3 dòng mới nhất luôn đủ). Đủ chữ thì bấm Full thread.
- Không mở nhiều card nhỏ cùng lúc.
- Không nhớ chiều rộng khi máy chủ chạy ở cổng khác.
- Không nhúng trang v1 vào card nhỏ: thêm một stream mỗi tab, đã đo là làm treo khi nhiều tab.
## Tệp và symbol
- `dashboard-v3/app.js`: `detail`, `sync`, `threadNode`, `issueNode`, `drawMap`, `place`, `fit`, `drawLog` (tách tên người giao), `tickWords`, `draw`, `pointerdown`, `ResizeObserver`, `openPopup`; bỏ `refocus`; thêm tay nắm và card nhỏ. GitNexus `impact`: tất cả LOW, chỉ trong `dashboard-v3/app.js`.
- `dashboard-v3/app.css`, `dashboard-v3/index.html`, `tests/dashboard-v3-ui.mjs`.
## Bất biến và bằng chứng
- Stream của sơ đồ (`/board/stream`): 1 khi card nhỏ mở, 0 khi popup mở (trang trong popup có stream riêng của nó), 1 khi đóng. Card nhỏ không tạo iframe hay stream nào. Mỗi tab nhiều nhất một stream (popup Settings không có cái nào).
- Mọi chữ từ phiên qua `esc()`.
- `MIN`: đo bằng `.cross-review/spikes/v3-resize/width.mjs` (trang thật, dữ liệu bịa): bề rộng nhỏ nhất mà không phần tử nào tràn khỏi card; script kiểm bề rộng thật trước khi đo (CSP chặn thẻ style nên đặt qua CSSOM). Kết quả (2026-12-24, trang thật với dữ liệu bịa, trạng thái dài nhất "Reading the answer 1:07:26" và "Round 12, 10/12 settled"): 240 đạt, 230 cắt dòng trạng thái, 180 thì có phần tử tràn khỏi card. Card đã xong cần cho dòng này xuống hàng như card đang chạy.
- Tải: một người xem, tối đa vài chục card và khoảng 150 dòng hoạt động; không cần giới hạn thêm.
## Thay đổi dữ liệu
N/A
## Phân công song song
Làm tuần tự trong phiên này (chung một tệp `app.js`).
## Kiểm thử và kiểm chứng
- `~/.agents/bin/test-slot node tests/dashboard-v3-ui.mjs --shots <scratchpad>/shots` (thư mục có sẵn), dữ liệu bịa, HOME tạm. Ca mới viết trước, thấy đỏ, rồi code. Các ca popup có sẵn giữ nguyên ý, đi qua "Full thread".
- `~/.agents/bin/test-slot node --test tests/dashboard-v2.test.js`: máy chủ không đổi nên chỉ chạy một lần để chắc trang tĩnh vẫn được phục vụ đúng.
- Xem ảnh thật: 1440, 1186, 820, 390, nền tối và sáng, card nhỏ mở, card kéo rộng và hẹp nhất; thêm 900×480 và 844×390.
- Bỏ thử từng chốt (không fit khi kéo, chặn trên, đứng yên khi cuộn lên, thứ tự theo vòng, giữ khi vắng) để thấy test đỏ.
## Completion Criteria
Kịch bản cuối (cùng tệp test, sau lần sửa cuối, đi từ link v2 vào `/v3/`): kéo rộng card → Open thread → hoạt động mới hiện trong card → bật Running → Full thread → đóng → sơ đồ và card nhỏ sống tiếp, chiều rộng còn nguyên. Đạt khi in `dashboard-v3-ui: ok`, mã thoát 0.
## Rollback
Bỏ commit; `localStorage` còn một số không ai đọc.
## Tài liệu chức năng
N/A — repo không có tài liệu chức năng; trang xem, không đổi luồng nghiệp vụ.
## Review checkpoint
`/ponytail-review` (tới khi đạt) → `/review-impl` trên diff so với 64e2433. Trọng tâm: kéo cùng lúc stream vẽ lại, vòng đời card nhỏ khi phiên đổi bên, focus, số stream.
Security: không thêm đường mạng hay đường ghi; chỉ dùng dữ liệu trang đã có.
## Plan Review
APPROVE (review-plan review-plan-20261224-001, 2026-12-24)
## Phase 1: Chiều rộng chung và card nhỏ
### Goal
Kéo một card thì mọi card reviewer đổi theo; Open thread mở card nhỏ sống cùng sơ đồ.
### Các bước
1. Sửa và thêm ca trong `tests/dashboard-v3-ui.mjs`, chạy thấy đỏ đúng lý do.
2. Chiều rộng chung: `--card`, tay nắm, `place()`, `fit()`, kéo, bàn phím, ghi nhớ.
3. Card nhỏ: HTML, CSS ba bố cục, `detail(key)`, vẽ, đóng mở, focus; bỏ `refocus()`.
4. Chạy test, xem ảnh, bỏ thử từng chốt.
### Acceptance criteria
- [x] AC-1: Kéo tay nắm của một card (đang chạy hoặc đã xong) ở độ phóng khác 1 thì cạnh card theo con trỏ, mọi card phiên có cùng chiều rộng, cột issue dời theo, không hộp nào đè nhau, sơ đồ không trôi và không card nào bị chọn — chứng minh bằng `node tests/dashboard-v3-ui.mjs`. — đạt: dashboard-v3-ui ok, 25/12
- [x] AC-2: Stream vẽ lại giữa lúc kéo không làm đứt kéo hay đổi độ phóng; lăn chuột hay chạm thứ hai trong lúc kéo không đổi sơ đồ; thả ra ngoài hoặc bị hủy thì không còn dính con trỏ và thao tác sau chạy bình thường — chứng minh bằng `node tests/dashboard-v3-ui.mjs`. — đạt: dashboard-v3-ui ok, 25/12
- [x] AC-3: Chiều rộng không nhỏ hơn MIN; ở sơ đồ tự canh, rộng nhất thì card và khung issue vẫn trong khung ở 1440/1186/820; cửa sổ hẹp lại thì card co, rộng lại thì trở về; tải lại trang vẫn giữ; giá trị lưu hỏng, hay đọc/ghi ném lỗi, thì trang vẫn chạy và kéo được — chứng minh bằng `node tests/dashboard-v3-ui.mjs`. — đạt: dashboard-v3-ui ok, 25/12
- [x] AC-4: ← → trên tay nắm của card đang chọn đổi chiều rộng và `aria-valuenow`; Tab chỉ dừng ở một tay nắm; sơ đồ đã phóng thì tay nắm vẫn trong khung sau mỗi phím; đang bị chặn trên thì phím đầu tiên có tác dụng ngay — chứng minh bằng `node tests/dashboard-v3-ui.mjs`. — đạt: dashboard-v3-ui ok, 25/12
- [x] AC-5: "Open thread" và biểu tượng thread mở card nhỏ đúng phiên (kể cả hai phiên trùng id ở hai thư mục), sơ đồ vẫn nhận tin (1 stream của sơ đồ, không iframe); hoạt động mới của reviewer hiện trong card và đồng hồ chạy mà không bấm gì — chứng minh bằng `node tests/dashboard-v3-ui.mjs`. — đạt: dashboard-v3-ui ok, 25/12
- [x] AC-6: Dòng của mỗi vòng nằm đúng giữa lượt giao và lượt trả của vòng đó, kể cả hai vòng chung một giây; cuộn lên thì chỗ đang đọc không đổi khi reviewer từ 150 lên 151 hoạt động (máy chủ lấy mẫu lại), về cuối thì có dòng mới nhất — chứng minh bằng `node tests/dashboard-v3-ui.mjs`. — đạt: dashboard-v3-ui ok, 25/12
- [x] AC-7: Card nhỏ giữ phiên khi chọn phiên khác, khi lọc (vẫn cập nhật), khi phiên xong và khi chạy lại (past đến trước live 200 ms); phiên bị xóa thì hết đồng hồ và vòng quay, có lại thì chạy tiếp; phiên không đọc được thì nói vậy — chứng minh bằng `node tests/dashboard-v3-ui.mjs`. — đạt: dashboard-v3-ui ok, 25/12
- [x] AC-8: Full thread mở popup v1 của đúng phiên (0 stream của sơ đồ), đóng về Full thread kể cả khi trước đó focus ở chỗ khác (1 stream); Escape đóng popup trước rồi tới card nhỏ; focus về nút đã mở, hoặc biểu tượng cùng phiên, hoặc View all — chứng minh bằng `node tests/dashboard-v3-ui.mjs`. — đạt: dashboard-v3-ui ok, 25/12
- [x] AC-9: Không tràn ngang, card nhỏ không che sơ đồ ở 1440/1186/820, ở 390 cuộn được tới hết trang và phần tử được focus không nằm dưới card; ở 900×480 và 844×390 với card nhỏ mở, nút của card nhỏ trong khung và bấm được, `#map` cùng kích thước như lúc chưa mở (nên ba nút phóng như cũ), danh sách cao ít nhất 60px và tới được; nền tối và sáng — chứng minh bằng `node tests/dashboard-v3-ui.mjs --shots <scratchpad>/shots` và xem ảnh. — đạt: dashboard-v3-ui ok và ảnh ở 6 cỡ, 2 nền, 25/12
- [x] AC-10: Các ca cũ đạt; `skill-packs/` và `dashboard-v2/` không đổi — chứng minh bằng `node tests/dashboard-v3-ui.mjs`, `node --test tests/dashboard-v2.test.js`, `git diff --stat 64e2433 -- skill-packs dashboard-v2`. — đạt: dashboard-v3-ui ok 25/12; dashboard-v2.test.js 34/34 24/12 (tệp không đổi); diff skill-packs, dashboard-v2 rỗng
### Review
Checkpoint: `/ponytail-review` → `/review-impl`
### Commit
`feat(dashboard-v3): reviewer cards share a width you can drag, and Open thread shows a small live card`
## Progress Log
- 2026-12-24: review-think-20261224-001, đồng thuận sau 2 vòng: card nhỏ nằm ở cột Log thay vì đè sơ đồ, chặn trên theo khung, không tự đóng, danh sách đứng yên khi cuộn lên.
- 2026-12-24: Decision: auto — Cổng A: hướng trên. Biểu tượng thread cùng mở card nhỏ vì cùng tên "Open thread"; thread đầy đủ còn cách một cú bấm.
- 2026-12-24: review-plan-20261224-001: APPROVE vòng 4; 10 issue, 9 đã sửa, 1 (ISSUE-9) sửa một phần và bác phần còn lại, reviewer chấp nhận.
- 2026-12-24: Decision: auto — Cổng B: plan đạt review, không chạm điểm phải hỏi. Worker implement: tự implement (mặc định auto).
- 2026-12-24: tài nguyên test: server xem thử `spikes/v3-resize/serve.mjs` cổng 24817, thư mục scratchpad `old/`, `shots/`; dọn khi xong.
- 2026-12-24: Tài liệu chức năng: không cần (trang xem, không đổi luồng nghiệp vụ).
- 2026-12-24: Decision: auto — thêm vạch nắm luôn hiện ở card đang chọn, để biết card kéo được; dòng trạng thái của card đã xong được xuống hàng, nhờ đó MIN 240 không cắt chữ.
- 2026-12-24: ponytail-review: Ship sau 2 lượt; 1 Nên sửa và 2 Có thì tốt, đã sửa hết.
- 2026-12-25: review-impl-20261224-001: APPROVE vòng 3; 6 issue, 5 đã sửa, 1 bác bằng số đo (ISSUE-4, reviewer rút). Khi sửa ISSUE-1 tìm thêm lỗi: khung đổi cỡ bị hiểu nhầm là người đọc cuộn lên.
- 2026-12-25: Phase 1 — 10/10 tiêu chí đạt; bỏ thử 20 chốt khác nhau đều đỏ (một chốt phụ thuộc thời điểm, có lần lọt). Chưa kiểm Safari, Firefox. Đã dừng server xem thử cổng 24817.
- 2026-12-25: Accepted (user, 2026-12-25)
