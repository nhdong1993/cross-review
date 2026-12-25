# Dashboard v3: đóng review đã xong, nhãn loại review, card không đổi kích thước
## Plan schema
loop-plan/v1
## Target
Trên sơ đồ v3: đóng được card của review đã xong để lấy lại chỗ; mỗi card cho biết là loại review nào; card và khung nhìn đứng yên khi dữ liệu đổi.
Lời người dùng: "cho phép close các task đã hoàn tất. để treo nhiều sẽ chiếm chỗ"; "Card chưa có chỗ nào phân biệt được là dạng task nào: review-impl, review-think"; "Thiết kế card theo hướng ít bị resize lại UI nhất vì mỗi lần resize sẽ nhảy view khó chịu".
## Hướng làm đã duyệt
Decision: auto, 2026-12-25, sau review-think-20261225-001 (đồng thuận sau 1 vòng). Chỉ sửa trang; `skill`, số vòng và trạng thái đã có trong cả `live` lẫn `past`.
## Phạm vi
1. **Nhãn loại.** Trước tiêu đề trên card phiên và ở `#peek-who`: `impl`, `plan`, `think`, `pr`, `delegate` theo bảng năm tên; skill lạ thì ghi nguyên tên (qua `esc`, cắt bằng dấu ba chấm). Một kiểu màu trung tính. `role=img` với `aria-label` và tooltip là tên đầy đủ. Nằm cạnh `<b>` tiêu đề, không nằm trong.
2. **Đóng card.**
   - Nút × (nút riêng, anh em của card như nút thread) trên mọi card `ended`, ở góc của chấm trạng thái (card đã xong ẩn chấm, vạch trái vẫn mang màu). Card đang chạy, đang trả lời, hay dừng còn tiếp tục được thì không có.
   - Nhớ trong `localStorage`, mỗi lần đóng một mục riêng `v3-closed <project> <key>` → số vòng lúc đóng, nên các tab không ghi đè nhau. Card bị giấu khi `ended` và số vòng đã nhớ ≥ số vòng hiện tại; phiên chạy lại (thêm vòng) thì tự hiện. Giá trị không phải số nguyên an toàn thì bỏ qua; `localStorage` ném lỗi thì dùng bộ nhớ của trang. Tab khác đóng hay trả lại thì tab này theo (sự kiện `storage`).
   - Card đã đóng vẫn chiếm suất của nó trong 2 card đã xong mỗi project (`QUIET`) và project vẫn chiếm suất trong 6 (`FOLDERS`), nên không có card nào trồi lên thay. "N earlier" chỉ đếm card chưa đóng. Project hết card để hiện mà còn card cũ thì vào "N more projects"; đóng hết thì không hiện, không đếm.
   - Chọn một trong 2 card đang hiện không kéo thêm card. Card cũ hơn mở từ Log thì hiện thêm trong lúc được chọn; bỏ chọn hay đóng thì mất.
   - Hoàn tác: nút "Restore N closed" nổi ở góc dưới sơ đồ (không chiếm chỗ bố cục), chỉ có khi N > 0 và không bật Running, trả lại các card đã đóng trong project và khoảng thời gian đang lọc. Log và các con số vẫn tính review đã đóng; chọn một dòng log thì card đó hiện khi còn được chọn.
   - Đóng card đang chọn: chọn card kề đang hiện (sau, không có thì trước) và giữ nó. Trang không tự chọn card đã đóng hay đang gấp. Bàn phím: focus sang card kề, không còn card nào thì sang nút Restore. Không còn gì trên sơ đồ thì ghi chú nói mọi review ở đây đã đóng.
3. **Card giữ kích thước.** Không dòng nào xuống hàng; chỗ không đủ thì cắt, tooltip có đủ chữ.
   - Mỗi phiên có hoặc không có dòng "in <worktree>" suốt đời nó, nên dòng này cộng thêm vào số dòng dưới đây mà không bao giờ làm card đổi cỡ. Card có và không có worktree cao khác nhau; cái phải giữ là chiều cao của **từng** card.
   - Đang chạy, luôn năm dòng: nhãn + tiêu đề; chip + model + effort; trạng thái (cả dòng); "Round n, x/y settled" + số test; việc đang làm (giữ chỗ khi trống). Thanh tiến độ nằm trên mép dưới card, không chiếm chiều cao, chỉ có khi có issue.
   - Đã xong, luôn ba dòng: nhãn + tiêu đề; chip + model + effort; trạng thái + "Round n, x issues". Cùng khuôn và kiểu cho phiên vừa xong (`live`) và phiên cũ (`past`).
   - Card chỉ đổi chiều cao một lần: lúc xong.
   - Chữ "test run" thành "test" để vừa dòng.
   - Bỏ phép dò chiều cao mỗi giây, vì không còn chữ nào làm đổi chiều cao.
4. **Khung nhìn đứng yên.** `place()` không tự `fit()` mỗi lần vẽ nữa:
   - Canh lại khi: lần đầu có card, đổi bộ lọc, nút Fit, đổi cỡ cửa sổ, thả cạnh card.
   - Khi card được chọn đổi: canh một lần nếu card đó hoặc khung issue của nó chưa nằm trọn trong khung (chờ đọc xong issue).
   - Còn lại: giữ tỷ lệ, dịch sơ đồ để card đang chọn đứng đúng chỗ cũ trên màn hình. Áp cả cho sơ đồ người dùng tự đặt; không áp khi đang kéo.
   - Khung issue chỉ canh giữa card lúc chọn hoặc canh lại; sau đó mép trên đứng yên, thêm issue thì dài xuống dưới.
   - `moved` giữ nghĩa cũ: người dùng đã tự đặt thì không canh lại, trừ các hành động đang đặt `moved = false`.
## Ngoài phạm vi
Máy chủ, v1 (`skill-packs/`), v2; xóa hay kết thúc phiên trên đĩa; nhãn loại trong Log.
## Cố ý không làm
- Không có nút đóng tất cả: nút Running có sẵn giấu mọi thứ đã xong bằng một lần bấm.
- Không tự kéo khung tới review mới chạy ngoài tầm nhìn khi đang chọn card khác: dải số và Log báo nó. Người dùng ưu tiên khung nhìn đứng yên.
- Danh sách đã đóng không có giới hạn và không bị dọn. Khi trình duyệt từ chối ghi thì card vẫn đóng tới lúc tải lại trang, như chiều rộng card (`keep()`); đánh dấu bằng `shortcut:` trong code.
- Không nhớ qua cổng khác, như chiều rộng card.
## Tệp và symbol
- `dashboard-v3/app.js`: `sessionNode`, `testsOf`, `drawMap` (tách phần gấp thành `folded`), `place`, `fit`, `tickWords`, `drawPeek`, `draw`, xử lý `click`, `pointerdown` (thả), `ResizeObserver`, `setInterval`; thêm `kind`, `closeNode`, phần nhớ card đã đóng. GitNexus: repo chưa index; grep cho thấy không tệp nào import `dashboard-v3/app.js`.
- `dashboard-v3/app.css`, `dashboard-v3/index.html` (nút Restore), `tests/dashboard-v3-ui.mjs`.
## Bất biến và bằng chứng
- Đóng theo giờ là sai: phiên APPROVE được ghi `ended_at` sau khi đóng (reviewer đo trên fixture: mốc cuối từ trước 10 s thành sau 8 s, vẫn vòng 1). Chạy tiếp luôn tăng vòng (`review-runner.js`).
- Số vòng `live` (`fold(s).round`) phải bằng `past` (`s.rounds`), không thì card đã đóng hiện lại sau 10 phút: kiểm bằng spike trên các phiên thật (chỉ đọc) và một ca test.
- Card hẹp nhất 270px (trước là 240): đo bằng trình duyệt, ở 240px dòng trạng thái rộng 150px mà "Reading the answer 19:11" cần 155px, "1:07:31" cần 167px.
- Mọi chữ từ phiên qua `esc()`. Trang vẫn chỉ đọc.
## Thay đổi dữ liệu
N/A
## Phân công song song
Làm tuần tự trong phiên này (chung `app.js`).
## Kiểm thử và kiểm chứng
- `~/.agents/bin/test-slot node tests/dashboard-v3-ui.mjs --shots <thư mục>`: ca mới viết trước, thấy đỏ rồi mới code. Ca cũ đổi theo quyết định trên: chọn card không kéo thêm card, chữ "tests", chữ dài không xuống hàng.
- Ca mới trong tệp đó (mỗi ca kiểm cả chiều làm và chiều không làm):
  | AC | Dữ liệu và thao tác | Phải thấy |
  |---|---|---|
  | 1 | phiên của năm skill, một skill lạ dài có `<img …>` | nhãn `impl/plan/think/pr/delegate`; skill lạ nguyên tên, không thành thẻ, không tràn card; `aria-label` và tooltip là tên đủ; cả trên card nhỏ |
  | 2 | card đang chạy, trả lời, im lặng, dừng còn tiếp tục được | không có × |
  | 2 | project có 5 card đã xong: đóng card đầu, rồi card hai | còn 1 rồi 0 card đã xong, "3 earlier" giữ nguyên, không card nào trồi lên; hết card thì project vào "more projects"; mở ra thì có "3 earlier" |
  | 2 | project có đúng 1 và 2 card đã xong, đóng hết | project mất, không được đếm; project thứ bảy không trồi lên |
  | 2 | đóng card đang chọn (giữa, cuối, duy nhất) | card kề được chọn và nhận focus; không còn card nào thì focus ở Restore và có ghi chú |
  | 2 | lọc một project rồi Restore | chỉ project đó trở lại, số trên nút giảm đúng |
  | 2 | project có 3 card đã xong trong 24 giờ và 1 card cũ hơn; chọn card đầu, rồi card hai | 2 card, "1 earlier"; chọn card ba thì thêm đúng card đó, bỏ chọn thì mất |
  | 2 | cùng project, "7 days": đóng một card mới và card cũ (sau khi mở "earlier"); về "24 hours", Restore; lại "7 days" | nút ghi 2 rồi 1; Restore chỉ trả card mới, card cũ vẫn đóng và nút còn ghi 1; `#strip`, vòng số và số dòng Log của từng khoảng thời gian không đổi trước, trong và sau khi đóng |
  | 2 | chọn dòng log của review đã đóng, rồi chọn dòng khác | card hiện khi được chọn, rồi lại ẩn |
  | 2 | tải lại; tab thứ hai đóng thêm; giá trị `null`, `[]`, `5`, `{` ; `localStorage` ném lỗi | vẫn đóng; tab đầu theo; trang chạy, không lỗi; đóng vẫn được trong trang đó |
  | 3 | đóng phiên APPROVE, rồi ghi `ended_at`; tua qua 10 phút | vẫn đóng |
  | 3 | phiên đã đóng chạy vòng 2, rồi xong vòng 2 | hiện khi chạy và khi xong |
  | 4 | một phiên chạy: không issue/không test/không việc → có đủ, đồng hồ quá 10 giờ | chiều cao card không đổi ở 324px và 270px, trạng thái nguyên chữ; phiên xong rồi thành phiên cũ: không đổi |
  | 5 | sơ đồ tự canh: thêm phiên ở project khác phía trên; card khác xong; đóng card phía trên | `getBoundingClientRect().top` của card đang chọn và tỷ lệ không đổi (sai số 1px) |
  | 5 | sơ đồ người dùng đã phóng/kéo: cùng các việc đó | như trên; đang kéo dở thì sơ đồ không động |
  | 5 | chọn card có khung issue đọc sau và nằm ngoài khung; đổi lọc; Fit; đổi cỡ cửa sổ | canh lại một lần |
- Kịch bản cuối, sau lần sửa cuối, cùng lệnh: mở trang → chọn card đã xong → đóng → review đang chạy cập nhật → tải lại → Restore. Đạt khi in `dashboard-v3-ui: ok`, mã thoát 0.
- `~/.agents/bin/test-slot node --test tests/dashboard-v2.test.js`: máy chủ không đổi, chạy một lần để chắc trang tĩnh vẫn được phục vụ.
- Xem ảnh thật 1440, 1186, 820, 390, nền tối và sáng, card 270px.
- Bỏ thử từng chốt (suất của card đã đóng, nhớ theo vòng, giữ vị trí card) để thấy test đỏ.
## Rollback
Bỏ commit; `localStorage` còn một khóa không ai đọc.
## Tài liệu chức năng
N/A — repo không có tài liệu chức năng; trang xem, không đổi luồng nghiệp vụ.
## Review checkpoint
`/ponytail-review` (tới khi đạt) → `/review-impl` trên diff so với 8adc4ae. Trọng tâm: gấp + đóng + chọn, giữ vị trí khi stream vẽ lại, focus, phiên đổi từ `live` sang `past`.
## Plan Review
APPROVE (review-plan review-plan-20261225-001, 2026-12-25)
## Phase 1: Đóng card, nhãn loại, card và khung nhìn đứng yên
### Goal
Người xem dọn được review đã xong, biết loại của từng card, và sơ đồ không nhảy khi dữ liệu đổi.
### Các bước
1. Viết ca test mới, thấy đỏ. 2. Nhãn và khuôn card. 3. Phần gấp, đóng, Restore. 4. Khung nhìn. 5. Ảnh, bỏ thử từng chốt, review.
### Acceptance criteria
- [x] AC-1: Mỗi card phiên và card nhỏ có nhãn loại đúng skill, tên đầy đủ đọc được bằng trình đọc màn hình; skill lạ hiện nguyên tên — chứng minh bằng `tests/dashboard-v3-ui.mjs` — đạt: `dashboard-v3-ui: ok`, 25/12
- [x] AC-2: × chỉ có trên card đã xong; đóng thì card mất, không card nào trồi lên thay, tải lại trang vẫn mất; Restore trả lại — chứng minh bằng `tests/dashboard-v3-ui.mjs` — đạt: `dashboard-v3-ui: ok`, 25/12
- [x] AC-3: Phiên đã đóng được ghi kết thúc muộn hoặc chuyển sang phiên cũ thì vẫn đóng; chạy thêm vòng thì hiện lại — chứng minh bằng `tests/dashboard-v3-ui.mjs` — đạt: `dashboard-v3-ui: ok`, 25/12
- [x] AC-4: Card đang chạy giữ nguyên chiều cao khi có thêm issue, test, việc đang làm, chữ trạng thái dài — chứng minh bằng `tests/dashboard-v3-ui.mjs` — đạt: `dashboard-v3-ui: ok`, 25/12
- [x] AC-5: Dữ liệu mới hoặc đóng card khác không làm card đang chọn đổi chỗ trên màn hình hay đổi tỷ lệ — chứng minh bằng `tests/dashboard-v3-ui.mjs` — đạt: `dashboard-v3-ui: ok`, 25/12
- [x] AC-6: Không tràn, không chồng, dùng được ở 1440, 1186, 820, 390, tối và sáng, card 270px — chứng minh bằng ảnh `--shots` và `tests/dashboard-v3-ui.mjs` — đạt: ảnh 4 cỡ đã xem, `dashboard-v3-ui: ok`, 25/12
### Review
Checkpoint: `/ponytail-review` → `/review-impl`
### Commit
`feat(dashboard-v3): close finished reviews, tell the kind of each, and keep the map still`
## Progress Log
2026-12-25: Decision: auto — Cổng A, chọn hướng trên sau đồng thuận review-think-20261225-001.
2026-12-25: Decision: auto — Cổng B, review-plan APPROVE sau 3 vòng (5 mục sửa, 1 mục bác một phần). Worker implement: tự implement (mặc định auto).
2026-12-25: Phase 1 — code và test xong; 1424 phiên thật: số vòng live = past, lệch 0. Bỏ thử 9 chốt, test đều đỏ. /ponytail-review: lượt 1 có 2 Phải sửa (đo card trước khi có chữ, Restore lỗi khi bật Running) và 1 Nên sửa (nhãn bị co ở card nhỏ), đã sửa kèm test; lượt 2 Ship.
2026-12-25: Decision: auto — khung issue không nở quá mép trên; Restore ẩn khi bật Running. Thấy khi xem ảnh và review, trong phạm vi.
2026-12-25: Decision: auto — bỏ quy tắc "card cũ được chọn chiếm chỗ card khác" (sinh ra ISSUE-20 và ISSUE-22 của review-impl): card đó chỉ hiện thêm khi được chọn. Trong mục tiêu, không đổi tiêu chí.
2026-12-25: Decision: auto — chiều rộng nhỏ nhất của card 240 → 270px để trạng thái nguyên chữ.
2026-12-25: người dùng yêu cầu dừng và resume reviewer; đã resume cùng phiên review-impl-20261225-001 ở vòng 2.
2026-12-25: Phase 1 — /review-impl APPROVE sau 8 vòng (review-impl-20261225-001): 31 issue, đã sửa hết, không bác mục nào. Bản cuối: tests/dashboard-v3-ui.mjs ok, gỡ từng chốt đều đỏ. GitNexus chưa index repo nên không chạy impact/detect_changes. Chờ nghiệm thu (Cổng C).
2026-12-25: Accepted (user, 2026-12-25)
