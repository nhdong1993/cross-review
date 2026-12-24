# Dashboard v2/v3: nhận phiên đang chạy ở ngoài --root
## Plan schema
loop-plan/v1
## Target
Đang có review chạy thì v3 (và v2) phải hiện nó, kể cả khi thư mục nằm ngoài `--root`. Lời người dùng: "sao đang có task nhưng v3 ko nhận", "v1 có nhận", rồi "sửa đi".
## Hướng làm đã duyệt
- Nguyên nhân: v2 chỉ dò `--root` (sâu 3 cấp) và worktree của các repo trong đó. v1 nhận thêm thư mục vì `begin`/`reply` báo cho dashboard trong `~/.cross-review/dashboard.json`; v2 cố ý không ghi tệp đó.
- Cách sửa: mỗi `RESCAN_MS` (10 giây), cạnh vòng `checkouts()` trong `board()`, đọc `loadHistory()` rồi với các bản ghi của **từng repo** (`Map.groupBy` theo `repositoryOf`) gọi `activeSessions(records, { now: watcher.now(), isAlive: watcher.isAlive })` có sẵn và `watcher.addWorkspace` cho workspace của từng phiên đang mở. Dùng đồng hồ và cách kiểm tiến trình của watcher, không dùng tham số thô của `startV2` (dòng lệnh không truyền chúng). Mỗi repo một `try`: một repo hỏng chỉ mất chính nó, lần dò sau thử lại.
- Một thư mục có phiên đang mở thì vào danh sách như mọi thư mục khác, **kể cả các phiên cũ của chính nó** và, như v1, các dòng lịch sử đã lưu trữ của thư mục nằm bên dưới nó (nhờ vậy lịch sử của worktree đã xóa không mất).
- Khác đề xuất ban đầu với người dùng (theo dõi mọi repo trong kho): chỉ theo thư mục có phiên đang mở. Theo dõi tất cả làm lần tải đầu chậm thêm 6,5 giây, lịch sử từ 1.681 lên 2.535 dòng, và vẫn không thấy repo chưa từng có trong kho.
## Bất biến
- v2/v3 không ghi gì ra đĩa, không có tệp báo danh; `skill-packs/` không đổi.
- Lỗi khi **dò** (kho hỏng, một repo ngoài làm `activeSessions` ném lỗi) không làm mất phiên trong `--root` hay repo ngoài khác.
## Bằng chứng khả thi (2026-12-24)
- Cùng code, `--root ~/Coding/Projects` và `--root ~`: không thấy phiên đang chạy; `--root` hai cấp trên repo đó: thấy.
- Spike của reviewer với HOME tạm: `activeSessions` + `addWorkspace` đưa được worktree ngoài `--root` vào danh sách.
- Số đo ở mục Cố ý không làm; quy mô: 143 repo, 1.981 bản ghi, một người dùng.
## Phạm vi
Dò thêm thư mục có phiên đang mở; test; một dòng tài liệu trong CLAUDE.md.
## Ngoài phạm vi
Phiên cũ của thư mục ngoài `--root`; v1; `skill-packs/`; tùy chọn dòng lệnh mới.
## Cố ý không làm
- Repo ngoài `--root` chưa từng kết thúc lượt review nào: chưa có trong kho nên chưa thấy. Muốn thấy phải có tệp báo danh như v1.
- Thư mục ngoài `--root` không có phiên nào đang mở: không hiện. Thư mục đã thấy lúc có phiên chạy thì ở lại tới khi tắt server.
- Không chặn tệp phiên kiểu named pipe: watcher có sẵn đọc như vậy với mọi thư mục nó theo dõi, trong `--root` lẫn khi v1 nhận báo danh; 1.471 `state.json` thật ở các repo trong kho đều là tệp thường, runner không tạo pipe.
- Không vá việc dựng danh sách khi một thư mục **đã theo dõi** có mốc thời gian không phải số: đây là lỗi có sẵn trong `lib/dashboard/server.js` với mọi thư mục, kể cả trong `--root`. Trang khi đó báo không đọc được, giữ dữ liệu cũ và tự hồi khi tệp được sửa. Runner chỉ ghi số; 1.471 `state.json` thật: không tệp nào hỏng JSON, không mốc nào là object. Muốn sửa thì sửa ở `skill-packs/`, thành việc riêng.
- Không ghi nhớ kho giữa các lần đọc: đọc 1.981 tệp mất 31–38 ms, dò 143 repo khoảng 370 ms (gộp một lần: 110 ms, nhưng một repo hỏng làm mất hết), mỗi 10 giây và chỉ khi có trang đang mở.
## Tệp và symbol
- `dashboard-v2/server.mjs`: `board()` trong `startV2` (GitNexus: CRITICAL, 4 nơi gọi trực tiếp, đều là test và dòng lệnh; đã báo người dùng trước khi sửa); chú thích đầu tệp về phạm vi đọc.
- `tests/dashboard-v2.test.js`: ca mới.
- `CLAUDE.md`: dòng lệnh dashboard v2.
## Thay đổi dữ liệu
N/A (chỉ đọc)
## Phân công song song
Làm tuần tự trong phiên này
## Kiểm thử và kiểm chứng
- Lệnh hẹp cho AC-1 đến AC-6: `~/.agents/bin/test-slot node --test --test-name-pattern="outside the root, known from the archive" tests/dashboard-v2.test.js`. Hai ca: `a review running outside the root, known from the archive: …` (AC-1, 3, 4, 5, 6) và `the command line finds a review outside the root, known from the archive` (AC-2, AC-6). Phải chạy đúng 2 ca và đạt; đỏ khi bỏ phần dò.
- `~/.agents/bin/test-slot node --test tests/dashboard-v2.test.js tests/active-sessions.test.js`: mọi ca đạt.
- `~/.agents/bin/test-slot node tests/dashboard-v2-ui.mjs` và `~/.agents/bin/test-slot node tests/dashboard-v3-ui.mjs`: in `ok`, mã thoát 0.
- Kịch bản hoàn tất là ca `the command line finds …`: test tự tạo HOME và USERPROFILE tạm, một bản ghi kho hợp lệ, một repo ngoài `--root` có phiên `running` với pid là chính tiến trình test (sống suốt ca), chưa có thread; chạy `node dashboard-v2/server.mjs --root <thư mục trống> --no-open`, lấy địa chỉ server in ra, mở để nhận cookie, đọc `/api/stream?view=list` và thấy phiên đó trong `active`; so cây tệp trước và sau; tắt tiến trình và xóa thư mục tạm.
## Rollback
Revert một commit; không có dữ liệu phải hoàn tác.
## Tài liệu chức năng
N/A — repo không có tài liệu chức năng; luồng người dùng không đổi.
## Review checkpoint
`/ponytail-review` (tới khi đạt) → `/review-impl`. Trọng tâm: kho thiếu hoặc hỏng, một thư mục hỏng không làm mất các thư mục khác, không ghi gì ra đĩa.
## Plan Review
APPROVE (review-plan review-plan-20261224-001, 2026-12-24)
## Phase 1: Dò thư mục có phiên đang mở
### Goal
v2/v3 hiện phiên đang chạy ở repo ngoài `--root` khi repo đó có trong kho review.
### Các bước
1. Viết ca test trong `tests/dashboard-v2.test.js` và thấy nó đỏ.
2. Thêm vào nhánh `RESCAN_MS` của `board()` như mục Hướng làm; không có kho hoặc không đọc được kho thì coi như kho rỗng.
3. Sửa chú thích đầu tệp và dòng CLAUDE.md: trang hiện cả phiên đang mở ở ngoài `--root`, nên chạy tay với dữ liệu mẫu thì đặt `HOME` tạm.
### Acceptance criteria
- [x] AC-1: Review đang chạy trong worktree của repo ngoài `--root`, repo có trong kho, hiện ở `/board/stream` và `/api/stream?view=list`, mở được bằng `/board/session` và `/api/session` — ca mới trong `tests/dashboard-v2.test.js` — đạt: ca mới 2/2, 24/12
- [x] AC-2: Với tùy chọn mặc định của dòng lệnh (không truyền `now`, `isAlive`): phiên có pid sống, chưa có thread thì hiện; repo chỉ có phiên chờ trả lời quá một giờ thì không — ca mới — đạt: ca mới 2/2, 24/12
- [x] AC-3: Repo ngoài chưa được theo dõi: không có lúc mở trang, có phiên chạy thì hiện sau lần dò kế tiếp, phiên kết thúc thì vẫn ở lại — ca mới — đạt: ca mới 2/2, 24/12
- [x] AC-4: Repo ngoài chỉ có phiên đã kết thúc, và repo không có trong kho, đều không hiện (trừ dòng lưu trữ của thư mục nằm bên dưới một thư mục đang theo dõi, như v1); phiên cũ của thư mục đang có phiên chạy thì hiện cùng — ca mới — đạt: ca mới 2/2, 24/12
- [x] AC-5: Không có kho thì trang vẫn có phiên trong `--root`; một repo có `started_at` là object (làm `activeSessions` ném `TypeError`, test xác nhận điều đó) và một bản ghi kho hỏng không làm mất phiên trong `--root` lẫn repo ngoài khác — ca mới — đạt: ca mới 2/2, 24/12
- [x] AC-6: Không ghi gì ra đĩa khi có repo ngoài (so cây tệp trước và sau); test cũ của v2, v3 và kịch bản hoàn tất đều đạt — đạt: 36/36, giao diện v2 và v3 đạt, 24/12
### Review
Checkpoint cuối, gồm toàn bộ thay đổi: `/ponytail-review` → `/review-impl`
### Commit
`fix(dashboard-v2): a review running outside the root is on the page`
## Progress Log
- 2026-12-24: /review-think review-think-20261224-001: đồng thuận sau 1 vòng.
- 2026-12-24: Decision: auto — Cổng A: hướng nhẹ (chỉ thư mục có phiên đang mở), theo số đo và đồng thuận của reviewer.
- 2026-12-24: Tài nguyên: worktree `.claude/worktrees/v3-nhan-thu-muc`, nhánh `claude/v3-nhan-thu-muc` (từ `fork/main` 76241f2), chỉ mục GitNexus `cr-v3-nhan`.
- 2026-12-24: /review-plan vòng 1: REVISE, 6 issue; nhận 1, 2, 4, 5, 6; bác 3 (named pipe) bằng số liệu.
- 2026-12-24: /review-plan vòng 2: REVISE, 2 issue; nhận 6; 7 (lỗi có sẵn khi dựng danh sách) thu hẹp bất biến và ghi vào Cố ý không làm.
- 2026-12-24: /review-plan APPROVE vòng 3.
- 2026-12-24: Decision: auto — Cổng B theo APPROVE của /review-plan. Worker implement: tự implement (mặc định auto).
- 2026-12-24: Phase 1 — đã sửa và test: ca mới 2/2, v2 và active-sessions 36/36, giao diện v2 và v3 đạt, 5 lần làm hỏng đều bị bắt. Dữ liệu thật (chỉ đọc): bản cũ không thấy phiên ngoài `--root`, bản mới thấy.
- 2026-12-24: /ponytail-review: Ship ngay lượt 1.
- 2026-12-24: /review-impl vòng 1: REVISE, 3 issue; sửa 2 và 3 (test dòng lệnh).
- 2026-12-24: Decision: auto — ISSUE-1: giữ dòng lưu trữ của thư mục con như v1, làm rõ AC-4 và thêm ca kiểm; lọc riêng sẽ khác v1 và mất lịch sử worktree đã xóa.
- 2026-12-24: /review-impl APPROVE vòng 2.
- 2026-12-24: Phase 1 — đạt 6/6 tiêu chí; chưa commit; chờ nghiệm thu (Cổng C).
- 2026-12-24: Accepted (user, 2026-12-24).
