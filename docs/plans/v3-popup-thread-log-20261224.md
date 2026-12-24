# Dashboard v3: đồng hồ, bộ lọc đang chạy, popup nhật ký và thread
## Plan schema
loop-plan/v1
## Target
Dashboard v3 có đồng hồ cho agent đang trả lời, nút lọc chỉ hiện phiên đang chạy, và một popup theo style v3 để xem danh sách phiên như v1 và xem thread chi tiết như trang phiên của v1. Popup thread mở được từ thẻ reviewer và từ "Open thread" có sẵn, không phải sang v1.
Lời người dùng: "chưa có bộ đếm thời gian working"; "Lọc lại hiển thị task đang running"; "Popup view List tag log để view lại chi tiết giống data v1"; "Mở view thread giống view chi tiết task v1 nhưng thiết kế mở và popup theo style v3 có thể mở từ card của reviewer"; "có open thread sẵn rồi, có thể mở popup view thread từ đó mà ko phải mở v1".
## Hướng làm đã duyệt
Decision: auto, 2026-12-24, sau review-think-20261224-001 (đồng thuận).
- Một `<dialog>` native chứa một iframe cùng gốc trỏ tới trang v1, khoác CSS v3. Không viết lại thread: hơn 400 dòng của v1 phải chép rồi chạy theo định dạng dữ liệu của v1.
- Thang nhỏ nhất: codebase đã có (trang v1, `embed.css`, proxy `/api/*` trong `dashboard-v2/server.mjs`) và nền tảng (`<dialog>`, `prefers-color-scheme` thừa kế vào iframe). Code mới: một đường dẫn, một tệp CSS, phần mở/đóng popup.
## Phạm vi
1. **Đồng hồ.** `standing()`: "Answering m:ss" và "Reading the answer m:ss" tính từ `sentAt`; từ 1 giờ là `h:mm:ss`. Dòng agent đang tới lượt trong khung thư mục giữ "n sessions" và thêm đồng hồ bên phải, lấy phiên chờ lâu nhất của agent đó trong thư mục. Chỉ `tickWords` viết chữ mỗi giây. Thẻ đổi chiều cao vì chữ dài hơn thì xếp lại sơ đồ.
2. **Bộ lọc.** Nút "Running n" ở đầu trang (`aria-pressed`). Một điều kiện duy nhất, tính trong `shown()`: phiên trên board, chưa kết thúc (`x.end`, `s.over`) và không bị dừng (`x.stopped`, `s.state === "stopped"`). Gồm Working, Starting, Answering, Reading the answer, Silent. `draw()` tạo hai danh sách: cả danh sách (thanh trạng thái, vòng tròn, mốc hết hạn, số n) và danh sách đang xem (`Running` bật thì lọc) cho việc chọn phiên, khung issue, sơ đồ, nhật ký và `tickWords`. `chosen` không bị xóa khi phiên bị lọc: tắt lọc thì phiên đã chọn trở lại. Phiên kết thúc khi đang lọc thì rời sơ đồ và phiên đang chạy kế tiếp được chọn. Không có phiên nào: "Nothing is running right now." và nút "Show all". Mặc định tắt.
3. **Popup.** Máy chủ thêm `/v1/v3`: trang v1 với class `whole v3`, `embed.css`, rồi `/v3/popup.css`. `openPopup(hash)` tạo iframe với `src` sẵn là `/v1/v3` + hash rồi `showModal()`. Đóng (nút ×, Escape trong hay ngoài khung, bấm nền): gỡ iframe, trả focus.
   - `#/s/<ws>/<id>` (hai phần đều `encodeURIComponent`): từ nút trên mọi thẻ phiên và từ "Open thread" trong khung issue.
   - `#/`: từ nút "View all" ở đầu cột Log. Bấm một dòng mở thread trong cùng popup; đường dẫn "Sessions" của v1, dính trên đầu popup, quay lại danh sách, giữ bộ lọc và trang đang xem của nó.
   - Bước đi trong khung: `/v3/popup.js` (chỉ trang `/v1/v3` nạp) bắt click ở pha capture trên `tr[data-go]` và link `#/…` (dòng tóm tắt đã lưu trữ không có `data-go` nên không bị bắt), chặn xử lý của v1, rồi `location.replace`. Chạy trong khung nên hash được hiểu theo trang của khung. Cũng tệp này nghe Escape. Lịch sử trình duyệt không dài thêm.
   - Thread không đọc được: v1 để trống `#status` và giữ thông tin phiên trước ở cột bên. `popup.css` ẩn cột bên khi `#status` rỗng (đang tải hoặc lỗi); câu báo của v1, nút quay lại và nút đóng vẫn còn.
   - Popup mở thì trang đóng `/board/stream`, bỏ các lượt bay đang chờ, và nút trạng thái ghi "Paused". Đóng popup thì mở stream mới; ảnh chụp đầu tiên của stream mới là mốc, không lượt nào đã lỡ được bay lại, lượt sau đó bay như thường.
   - Focus: `<dialog>` trả về nút đã mở. `reading`, `past`, `tests`, `live` đến thành sự kiện riêng, nên chỉ xét lại focus ở lần vẽ đầu tiên sau khi stream mới đã gửi cả `past` lẫn `live`. Lúc đó nút đã bị thay (focus rơi về trang) thì focus theo khóa (nút thread của cùng phiên), không còn phiên thì về "View all".
   - Popup theo nền tối/sáng của v3 (iframe thừa kế `color-scheme`); điện thoại thì đầy màn hình, không tràn ngang.
4. Thẻ phiên vẫn là một nút (chọn phiên); nút thread là một phần tử anh em đặt ở góc thẻ, có khóa riêng nên không bị thay khi thẻ đổi nội dung.
## Ngoài phạm vi
Sửa v1 (`skill-packs/`), v2, trang chi tiết hay dữ liệu; mở thread tới đúng một issue; ghi nhớ bộ lọc qua lần tải lại.
## Cố ý không làm
- Bàn phím tới từng dòng trong danh sách của v1 và link "prompt sent": giới hạn sẵn có của trang v1. Thread vẫn mở được bằng bàn phím từ thẻ và khung issue.
- Không dựng thread native. Nâng cấp khi v1 đổi khung trang làm CSS không khoác được nữa.
- Danh sách trong popup là danh sách phiên của v1 (In progress và History), không phải từng lượt; nhật ký từng lượt vẫn ở cột Log.
- Phiên bị xóa khỏi đĩa **trong lúc** đang mở thread: thread giữ nội dung vừa đọc, như trang của v1. Danh sách và sơ đồ thì bỏ phiên đó. Nâng cấp khi v1 tự báo phiên đã mất.
## Tệp và symbol
- `dashboard-v3/app.js`: `lasted`, `standing`, `shown`, `sessionNode`, `issueNode`, `drawMap`, `drawLog`, `tickWords`, `draw`, nối stream, `openPopup` mới.
- `dashboard-v3/index.html`: nút Running, View all, `<dialog>`. `dashboard-v3/app.css`. `dashboard-v3/popup.css`, `dashboard-v3/popup.js` mới.
- `dashboard-v2/server.mjs`: `STATIC` và chỗ gắn class/CSS cho trang v1.
- `tests/dashboard-v3-ui.mjs`; `CLAUDE.md` chỉ khi lệnh đổi (không).
- GitNexus chạy bằng CLI (MCP không có trong phiên): đã lập chỉ mục riêng cho worktree (`analyze --index-only --name cr-v3-popup`, không ghi vào CLAUDE.md), `impact` cho `standing`, `shown`, `tickWords`, `drawMap`, `sessionNode`, `issueNode`, `drawLog`, `draw`, `lasted`: đều LOW, chỉ trong `dashboard-v3/app.js` và test. `startV2` trong `dashboard-v2/server.mjs` (chỗ trả trang tĩnh) báo CRITICAL: 12 symbol, 4 nơi gọi trực tiếp, 7 luồng, gồm máy chủ và các test của nó. Báo người dùng ngày 2026-12-24, sau khi đã sửa (muộn hơn quy định của repo). Thay đổi chỉ thêm một nhánh cho `/v1/v3`; `/v1/` và `/v1/whole` phải trả đúng nội dung như cũ, giữ bằng AC-8. Trước khi commit chạy lại `analyze --index-only` và `detect-changes`.
- Trạng thái đầu: a496124, `tests/dashboard-v3-ui.mjs` đạt.
## Bất biến và bằng chứng
- `skill-packs/` không đổi; máy chủ vẫn chỉ GET, sau cookie và kiểm Host.
- Mỗi địa chỉ có tối đa 6 stream trong một trình duyệt (HTTP/1.1). Đo ở review-think: 5 tab v3 và 1 popup làm activity, prompt treo; đóng một stream là chạy lại. Vì vậy một tab chỉ có một stream tại một thời điểm.
- Escape khi focus ở trong khung không đóng `<dialog>` (đo trên Chrome 159): cần nghe phím ở tài liệu con.
- Đi list → thread → list bằng hash làm `history.length` 3 → 5; `location.replace` với địa chỉ của khung giữ 3.
- "Working 59:59" → "1:00:00" làm thẻ cao 124 → 141px trong khi khoảng cách là 10px: cần xếp lại.
- Answering chuyển thành Silent sau 1201 giây, nên mốc một giờ chỉ gặp ở Working.
## Thay đổi dữ liệu
N/A
## Phân công song song
Làm tuần tự trong phiên này (chung một tệp `app.js`).
## Kiểm thử và kiểm chứng
- `~/.agents/bin/test-slot node tests/dashboard-v3-ui.mjs` (dữ liệu bịa). Viết ca mới trước, thấy đỏ, rồi code.
- `~/.agents/bin/test-slot node --test tests/dashboard-v2.test.js` và `~/.agents/bin/test-slot node tests/dashboard-v2-ui.mjs` vì `server.mjs` đổi.
- Ảnh render: `~/.agents/bin/test-slot node tests/dashboard-v3-ui.mjs --shots <thư mục>`; xem popup danh sách và thread, tối và sáng, 1440, 1186, 820, 390; sơ đồ có bộ lọc.
- Ca hai phía: Answering, Reading, Silent và Working nằm trong Running; stopped, vừa xong và phiên cũ thì không. Hai phiên cùng một agent chờ khác thời gian, và một agent khác thư mục.
- Không chạy cả bộ test của repo: không đụng `skill-packs/`.
## Rollback
Bỏ commit; không có dữ liệu hay cấu hình nào đổi.
## Tài liệu chức năng
N/A — repo không có tài liệu chức năng; đây là trang xem, không đổi luồng nghiệp vụ.
## Review checkpoint
Một phase nên checkpoint cuối phase cũng là checkpoint cuối: `/ponytail-review` (tới khi đạt) → `/review-impl` trên toàn bộ diff so với a496124. Plan gọn, phiên này tự thực hiện, không chạy qua `/loop-implement`. Trọng tâm: vòng đời iframe và stream, chọn phiên khi lọc, bàn phím, đường dẫn mới sau cookie.
## Plan Review
APPROVE (review-plan review-plan-20261224-001, 2026-12-24)
## Phase 1: Đồng hồ, bộ lọc, popup
### Goal
Bốn yêu cầu chạy trên dữ liệu thật ở trang v3, v1 và v2 không đổi.
### Các bước
1. Ca kiểm tra cho đồng hồ, bộ lọc, popup (đỏ).
2. Đồng hồ và xếp lại khi thẻ đổi chiều cao.
3. Bộ lọc.
4. Đường dẫn `/v1/v3`, `popup.css`, `<dialog>`, ba chỗ mở, tạm dừng stream.
5. Xem ảnh, chỉnh CSS.
### Acceptance criteria
- [x] AC-1: Thẻ phiên đang chờ agent ghi "Answering m:ss" tăng theo giây; dòng agent giữ số phiên và có đồng hồ của phiên chờ lâu nhất — chứng minh bằng `tests/dashboard-v3-ui.mjs` — đạt: `dashboard-v3-ui: ok`, exit 0, 24/12
- [x] AC-2: Working từ 1 giờ hiện `h:mm:ss`; khi chữ dài hơn làm thẻ cao thêm (mốc 10 giờ) thì không thẻ nào đè thẻ khác — chứng minh bằng `tests/dashboard-v3-ui.mjs` — đạt: `dashboard-v3-ui: ok`, exit 0, 24/12
- [x] AC-3: Bật Running: sơ đồ, nhật ký, phiên được chọn và khung issue chỉ lấy từ các phiên đang chạy (đúng từng khóa, có Silent, không có stopped), thanh trạng thái giữ nguyên số; tắt thì phiên đã chọn trở lại; phiên xong giữa chừng thì rời đi; không còn phiên thì có câu báo và "Show all" — chứng minh bằng `tests/dashboard-v3-ui.mjs` — đạt: `dashboard-v3-ui: ok`, exit 0, 24/12
- [x] AC-4: Nút thread trên thẻ và "Open thread" mở popup có thread của đúng phiên (cả khi thư mục có dấu `/`), có finding, activity và prompt đọc được, trang không rời `/v3/`; phiên đã bị xóa trước khi mở thì có câu báo và không hiện thông tin của phiên trước — chứng minh bằng `tests/dashboard-v3-ui.mjs` — đạt: `dashboard-v3-ui: ok`, exit 0, 24/12
- [x] AC-5: "View all" mở danh sách có In progress và History; bấm dòng mở thread, "Sessions" quay lại với ô tìm còn nguyên, khung vẫn ở `/v1/v3`, `history.length` không đổi — chứng minh bằng `tests/dashboard-v3-ui.mjs` — đạt: `dashboard-v3-ui: ok`, exit 0, 24/12
- [x] AC-6: Popup mở thì stream của trang đóng thật (máy chủ không còn trang nào đọc board); Escape khi focus ở trong khung đóng popup và gỡ iframe; một phiên có lượt mới trong lúc popup mở thì sau khi đóng không có lượt bay lại, focus ở nút thread của phiên đó, kể cả khi sự kiện `live` đến trễ 200 ms, lượt mới kế tiếp vẫn bay — chứng minh bằng `tests/dashboard-v3-ui.mjs` — đạt: `dashboard-v3-ui: ok`, exit 0, 24/12
- [x] AC-7: Popup đổi theo nền tối/sáng, không tràn ngang ở 1440, 820 và 390 — chứng minh bằng `tests/dashboard-v3-ui.mjs` và ảnh render — đạt: `dashboard-v3-ui: ok`, exit 0, 24/12 và ảnh 1440, 1186, 820, 390
- [x] AC-8: V2 không đổi — chứng minh bằng `node --test tests/dashboard-v2.test.js` và `node tests/dashboard-v2-ui.mjs` — đạt: `dashboard-v2.test.js` 24/24, `dashboard-v2-ui` đạt, 24/12
### Review
Checkpoint: `/ponytail-review` → `/review-impl`
### Commit
`feat(dashboard-v3): a clock for the answering agent, a running filter, and threads and the list in a popup`
## Completion scenario
Đặt `HOME` và `USERPROFILE` là một thư mục tạm, bỏ mọi biến `TEST_SLOT_*` và `CROSS_REVIEW_AGENTS_DIR` khỏi môi trường, chạy `node dashboard-v2/server.mjs --root <thư mục mẫu> --no-open`, mở link máy chủ in ra rồi bấm v3; xong thì dừng máy chủ và xóa thư mục tạm. thẻ đang chờ agent có đồng hồ; bật Running còn đúng các phiên chạy; bấm nút thread trên thẻ thấy hội thoại theo round như v1 trong popup nền v3; Escape về lại sơ đồ; "View all" → một dòng → "Sessions" → ×. Địa chỉ luôn là `/v3/`.
## Progress Log
- 2026-12-24: Decision: auto — làm trong worktree `.claude/worktrees/v3-popup`, nhánh `claude/v3-popup`, xuất phát từ `feat/dashboard-v2` a496124 vì v3 chưa có trên `main`.
- 2026-12-24: Decision: auto — Cổng A tự chốt sau review-think (đồng thuận). Bộ lọc mặc định tắt (Codex đề nghị bật): người dùng từng phàn nàn khi thông tin biến mất, và phần lớn thời gian không có phiên chạy.
- 2026-12-24: Tài nguyên: worktree và nhánh trên; chưa có gì khác.
- 2026-12-24: review-plan vòng 1 bị ngắt vì lỗi tunnel của proxy (HTTP 530), tiếp tục cùng phiên khi đường đã lên lại.
- 2026-12-24: Decision: auto — nhận ISSUE-1 đến 4 và 6, một phần ISSUE-5 của review-plan; chi tiết ở Phạm vi, Bất biến và các AC.
- 2026-12-24: review-plan vòng 3: nhận ISSUE-1, 3, 6, 7; sửa đường dẫn "Sessions /", mốc trả focus, cảnh báo CRITICAL của `startV2`, HOME tạm khi thử tay.
- 2026-12-24: Tài nguyên: chỉ mục GitNexus `cr-v3-popup` (`.gitnexus/` trong worktree và một dòng trong `~/.gitnexus/registry.json`), gỡ bằng `gitnexus clean` khi dọn worktree.
- 2026-12-24: Decision: auto — Cổng B tự chốt sau review-plan (APPROVE vòng 5, 7 issue đã sửa). Worker implement: tự implement (mặc định auto).
- 2026-12-24: Decision: auto — trong khung dùng `popup.js` thay cho việc trang cha gắn sự kiện sau khi khung tải: không có khoảng trống trước lúc tải xong, và hash được hiểu đúng trang. Dùng lại link "Sessions" của v1 thay cho nút "All sessions" mới. Nút thread là phần tử anh em của thẻ. Thẻ rộng 324px (trước 310) để đồng hồ không xuống dòng.
- 2026-12-24: Phase 1 — code xong; `dashboard-v3-ui` đạt, `dashboard-v2.test.js` 24/24, `dashboard-v2-ui` đạt; 10 phép thử bỏ logic đều làm test đỏ. Thử trên dữ liệu thật (chỉ đọc): danh sách 457 ms, thread 291 ms.
- 2026-12-24: `/ponytail-review` lượt 1: Ship; 2 mục "Có thì tốt" đã sửa (trả focus không cuộn trang, Escape khi đang gõ dấu).
- 2026-12-24: `/ponytail-review` lượt 2 (hai chỗ vừa sửa): Ship. `detect-changes`: mức critical chỉ do `startV2`; symbol đổi đều thuộc `dashboard-v2/server.mjs`, `dashboard-v3/` và test.
- 2026-12-24: `/review-impl` vòng 1 (review-impl-20261224-001): 7 issue. Sửa 1, 2, 4, 5, 6 (mở lại popup quá nhanh, chữ dài không ngắt, tên agent lạ, hai ca kiểm tra chưa chặt); từng ca mới đều thấy đỏ trước khi sửa.
- 2026-12-24: Decision: auto — ISSUE-3 (xóa phiên trong lúc đang xem): không làm, ghi ở Cố ý không làm; v1 cũng vậy, và sửa cần thêm một kênh theo dõi riêng cho trường hợp hiếm.
- 2026-12-24: ISSUE-7: đã ghi nhận cảnh báo `startV2` báo muộn; từ đây không sửa thêm `dashboard-v2/server.mjs`.
- 2026-12-24: `/review-impl` vòng 2: sửa tiếp ISSUE-2 (tên nhánh dài) và ISSUE-8 (ca kiểm tra bảng rộng chưa vẽ ra bảng).
- 2026-12-24: Tài liệu chức năng: không cần (flow không đổi).
- 2026-12-24: `/review-impl` APPROVE vòng 3: 8 issue, 7 đã xử lý (ISSUE-7 chỉ ghi nhận), 1 bác được chấp nhận (ISSUE-3).
- 2026-12-24: Phase 1 — đạt 8/8 tiêu chí; chưa commit; chờ người dùng nghiệm thu (Cổng C). Tài nguyên test tạm đã hết; còn worktree, nhánh và chỉ mục GitNexus.
- 2026-12-24: Accepted (user, 2026-12-24)
