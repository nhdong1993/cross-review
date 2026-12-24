# v3 thấy đủ task như v1 và nhận đúng project
## Plan schema
loop-plan/v1
## Target
v3 hiện các review còn tệp phiên trong mọi thư mục tìm được theo mục Hướng làm (nguyên mẫu: đủ 104/104 thư mục của v1), kể cả review đang chạy ở thư mục chưa từng đóng review nào; mỗi ô trên sơ đồ là một project thật, không phải một worktree. Lời người dùng: "v3 vẫn chưa scan hết task như v1. một số task đang chạy không được hiển thị. Nhận diện project chưa đúng lắm".

Bối cảnh đo được 24/12 (chỉ đọc): v1 theo dõi 104 thư mục, v2/v3 70. Review đang chạy bị thiếu nằm ở một thư mục ngoài `--root`, không phải checkout git, chưa đóng review nào: scan, worktree và archive đều không chỉ tới. 104 thư mục đó thuộc khoảng 20 repo và 13 thư mục thường; riêng một repo có 23 thư mục ở năm nơi khác nhau, v3 vẽ thành 23 ô mang tên worktree.
## Hướng làm đã duyệt
1. **Tìm trên đĩa, không hỏi v1.** Mỗi lần nhìn lại (RESCAN_MS, 10 s, chỉ khi có trang mở) `checkouts()` xuất phát từ: cây dưới `--root` như hiện nay; cây dưới thư mục nhà, cùng độ sâu 3, bỏ thư mục ẩn, `node_modules` và `~/Library`; các workspace trong archive review đã đóng và repo của chúng (`repositoryOf`). Từ đó lấy repo git và mọi worktree như hiện nay; theo dõi mọi thư mục có review. Đường dẫn lấy từ archive hay từ `.git/worktrees` chỉ dùng khi nó vẫn là chính nó (`realpath` bằng đường dẫn đã ghi): thư mục cũ nay là symlink thì bỏ qua, đích của nó chỉ vào danh sách khi tự được tìm thấy. Tệp trong `.git` chỉ đọc khi là tệp thường. `followOpen()` và import `activeSessions` bỏ đi.
   - Không hỏi `/api/overview` của v1: đo mỗi 10 s thấy v1 đứng 0,65-0,9 s, lần đầu 4 s, trong khi `begin` chỉ chờ 1 s để đăng ký thư mục; hỏi đều sẽ làm chính v1 sót review.
   - Nguyên mẫu trên máy người dùng: đủ 104/104 thư mục của v1 và thêm 5; 46-76 ms mỗi lần; danh sách tốn 417-470 ms mỗi lần quét lại (trước 322-399), 125 ms mỗi nhịp (trước 97).
2. **Project.** Server gắn cho mỗi session live và past: `project` (định danh), `projectName`, `tree`. Checkout của một thư mục là thư mục gần nhất, tính từ chính nó lên trên, có `.git`. Định danh là thư mục git chung: `.git` khi nó là thư mục; khi `.git` là tệp `gitdir: …` thì là nơi `commondir` của thư mục git đó chỉ tới (worktree), hoặc chính thư mục git đó nếu không có `commondir` (separate git dir, submodule, hay chỗ không còn). `.git` hỏng hoặc không có `.git` nào: định danh là checkout hay thư mục đó.
   - Gốc để đặt tên: checkout chính (không phải worktree) nếu đang theo dõi; không thì thư mục chứa `.git` chung; không nữa (repo bare) thì chính checkout đó.
   - Tên: đoạn cuối đường dẫn ngắn nhất phân biệt được các project đang theo dõi; thư mục không phải git và nằm ngoài `--root` bắt đầu từ hai đoạn (`shop/run-2`).
   - `tree`: rỗng khi thư mục là gốc project; trong worktree là tên worktree, và khi tên đó trùng tên repo (kiểu `~/.codex/worktrees/<id>/<repo>`) thì lấy tên thư mục cha; review chạy ở thư mục con của checkout thì thêm đường dẫn con (`packages/app`, `<worktree>/packages/app`).
3. **v3** gom ô, bộ lọc, nút "earlier", đường nối và phiếu bay theo `project`; card của session trong worktree có một dòng nhỏ `in <tree>`. `ws`, `wsName`, `id`, `key` giữ nguyên: mở thread và chọn session vẫn theo chúng.

Thang thay đổi nhỏ nhất: (1) cần cả hai phần, đều được yêu cầu; (2) dùng lại `checkouts`, `commonGitDir`, `isWorkspace`, `loadHistory`, `repositoryOf`; (3) `os.homedir()` có sẵn; còn lại là code mới tối thiểu, một hàm đặt tên project.
## Phạm vi
Server v2 (phần tìm thư mục và dữ liệu của `/board/stream`), trang v3, test của hai phần, ghi chú trong CLAUDE.md. Trang v2 và popup danh sách nhận thêm session nhờ dùng chung server.
## Ngoài phạm vi
`skill-packs/` (v1, runner). Tên hiển thị trong trang v2 và popup kiểu v1 (vẫn là tên thư mục). Thời gian mở trang lần đầu.
## Cố ý không làm
- Không gọi API hay đọc token của v1.
- Không tìm được: thư mục sâu hơn 3 cấp dưới cả hai gốc hoặc trong thư mục ẩn, không phải worktree của repo đã biết, và đang chạy review đầu tiên. Nó hiện khi review đó đóng và được lưu. v1 thấy vì `begin` tự đăng ký.
- Không giới hạn theo `--root` nữa: review đã đóng ở ngoài gốc cũng hiện, như v1; bộ lọc thời gian và project để thu hẹp.
- Không tách danh sách riêng cho Settings: cùng các thư mục và cùng code lưu như v1. Lưu Global vẫn cập nhật `.gitignore` do cross-review quản lý ở mọi thư mục đang theo dõi, kể cả khi mục được sửa không phải Plans in git.
- Không cô lập tệp phiên được viết tay để phá (`started_at: {"toString":"bad"}`), thứ `followOpen()` từng né ở ngoài gốc: nó làm hỏng danh sách của chính v1 và runner không bao giờ ghi ra. Hỏng thật (tệp rỗng, bị cắt, sai kiểu; 17 dạng đã thử) không làm mất danh sách.
- Review chỉ còn bản tóm tắt trong archive (thư mục đã xóa) không lên sơ đồ, như hiện nay; popup danh sách giữ nó khi nó nằm dưới `--root` hoặc dưới thư mục đã theo dõi từ lúc server chạy, đúng luật của v1.
- Thư mục đang theo dõi mà bị thay bằng symlink khi server đang chạy: vẫn hiện nội dung của đích tới khi khởi động lại, như v1. Settings không ghi vào đó vì `followed()` kiểm `realpath` mỗi lần lưu (test có sẵn).
- Khe đua có sẵn khi thư mục bị thay bằng symlink đúng lúc dashboard phía sau Settings khởi động: không đổi trong task này.
## Tệp và symbol
- `dashboard-v2/server.mjs`: `commonGitDir`, `checkouts`, `board`, thêm `projectsOf`; bỏ `followOpen`; ghi chú đầu tệp.
- `dashboard-v3/app.js`: `shown`, `drawMap`, `sessionNode`, `fly`, `draw`; `dashboard-v3/index.html`: chữ của bộ lọc.
- `tests/dashboard-v2.test.js`, `tests/dashboard-v3-ui.mjs`, `CLAUDE.md`.
## Thay đổi dữ liệu
N/A. Tìm thư mục và vẽ trang chỉ đọc.
## Phân công song song
Làm tuần tự trong phiên này.
## Kiểm thử và kiểm chứng
Lệnh (test nặng qua `~/.agents/bin/test-slot`, trong worktree):
- server: `node --test tests/dashboard-v2.test.js tests/active-sessions.test.js` (nay 41 test, thêm ít nhất 2);
- trang: `node tests/dashboard-v3-ui.mjs --shots <thư mục>`, `node tests/dashboard-v2-ui.mjs`;
- v1 không đổi: `git status --porcelain -- skill-packs` và `git diff fork/main -- skill-packs` đều rỗng.

Kịch bản hoàn tất: trong test trang, một HOME tạm có repo với hai worktree và một thư mục thường, đều ngoài `--root` và chưa đóng review; mở `/v3/`, thấy một ô cho repo và một ô cho thư mục thường, lọc theo project, mở thread của session trong worktree.

Kỳ vọng cũ phải đổi theo hành vi mới (không nới lỏng):
- `a review running outside the root…`: review đã đóng của repo trong archive nay cũng hiện; phần "not before the next look" chuyển sang một thư mục thật sự chưa được tìm thấy; thư mục hỏng dùng tệp bị cắt;
- `the command line finds…`: có cả hai thư mục;
- test trang: chọn bộ lọc và nút "earlier" theo project, giữ nguyên các ca biến mất rồi quay lại.

HOME tạm, dữ liệu bịa cho mọi test. Test đỏ trước khi viết code. Ảnh render ở 1440, 820, 390, nền tối và sáng. Đối chiếu một lần trên máy thật do phiên chính chạy (không phải reviewer): cùng việc đọc mà dashboard vẫn làm khi người dùng mở nó, chỉ in thư mục, id và trạng thái. Nguồn chuẩn: `active` của `/api/sessions` do chính v1 đang chạy trả lời một lần (script thử một lần; sản phẩm không gọi API này). So theo `realpath` của thư mục cộng id; dòng thiếu chỉ chấp nhận khi thuộc các loại trừ đã nêu. Đối chứng âm: cùng script trên code gốc `fork/main` phải báo thiếu, hoặc khi lúc đó không có review nào ở vùng cũ bỏ sót thì bỏ bớt một dòng của v3 và script phải báo thiếu.
## Rollback
Bỏ commit của task; không có dữ liệu phải trả lại.
## Tài liệu chức năng
N/A — repo không có thư mục tài liệu chức năng; CLAUDE.md được cập nhật.
## Review checkpoint
`/ponytail-review` (tới khi đạt) → `/review-impl`. Trọng tâm: thư mục hỏng không che thư mục khác, tên project, chọn/lọc khi session đổi bên.
Security: không thêm đường ghi, không đọc token của v1, đường dẫn chỉ tới trang có cookie của lần chạy.
## Plan Review
APPROVE (review-plan review-plan-20261224-001, 2026-12-24)
## Phase 1: Đủ thư mục, đúng project
### Goal
v3 hiện các review nêu ở Target và mỗi ô là một project.
### Các bước
1. Test server đỏ → sửa `checkouts`, bỏ `followOpen` → xanh.
2. Test project đỏ → `projectsOf` và ba trường trong `board` → xanh.
3. Test trang đỏ → gom theo `project` trong v3 → xanh, xem ảnh.
4. CLAUDE.md, ghi chú đầu tệp; đối chiếu trên máy thật.
### Acceptance criteria
- [x] AC-1: Review đang chạy, đang chờ và đã dừng còn tiếp tục được trong thư mục thường sâu 3 cấp dưới thư mục nhà, ngoài `--root`, chưa có trong archive, hiện ngay lần nhìn đầu và khớp (thư mục, id) với danh sách của watcher v1 có gốc là thư mục nhà; thư mục sâu 4 cấp và dưới `~/Library` thì không — chứng minh bằng test server. — đạt: test server 44/44; bỏ từng chốt (thư mục nhà, ~/Library, sâu thêm 1 cấp) đều làm test đỏ, 24/12
- [x] AC-2: Repo có trong archive ở ngoài `--root` được theo dõi cùng mọi worktree, gồm cả review đã đóng; thư mục hỏng hoặc đã mất và named pipe ở chỗ `.git` không che hay treo thư mục khác; đường dẫn trong archive hoặc `.git/worktrees` nay là symlink không đưa đích vào danh sách và lưu Settings không ghi vào đích; tìm thư mục không ghi tệp nào — chứng minh bằng test server. — đạt: test server 44/44; bỏ kiểm pipe thì treo, bỏ kiểm đường dẫn thật thì đỏ, 24/12
- [x] AC-3: Repo và các worktree của nó (trong repo, ngoài repo, kiểu `<id>/<repo>`) có cùng `project`, đúng `projectName` và `tree`; review ở thư mục con thuộc project của checkout; repo lồng nhau là project riêng; separate git dir, kể cả tên `.git` và có thêm worktree, là một project mang tên checkout chính; thư mục không git, `.git` trỏ sai hoặc trỏ vào chỗ không còn là project của chính nó — chứng minh bằng test server. — đạt: test server 44/44; bỏ từng luật nhận diện thì đỏ, 24/12
- [x] AC-4: Hai project trùng tên hiện đoạn đường dẫn ngắn nhất phân biệt được, kể cả khi trùng cả hai đoạn cuối — chứng minh bằng test server. — đạt: test server 44/44; bỏ luật tên phân biệt thì đỏ, 24/12
- [x] AC-5: v3 vẽ một ô cho repo có nhiều worktree; bộ lọc liệt kê project và lọc ra session của mọi worktree; card trong worktree có dòng `in <tree>`, card ở gốc thì không — chứng minh bằng `node tests/dashboard-v3-ui.mjs`. — đạt: node tests/dashboard-v3-ui.mjs, exit 0, 24/12
- [x] AC-6: Mở thread, chọn session, phiếu bay và "earlier" vẫn đúng khi nhiều thư mục chung một ô và id session trùng nhau; không tràn ngang ở 1440/820/390 nền tối và sáng — chứng minh bằng `node tests/dashboard-v3-ui.mjs` và ảnh. — đạt: node tests/dashboard-v3-ui.mjs, exit 0, ảnh 1440/1186/820/390 tối và sáng, 24/12
- [x] AC-7: Trên máy thật, chỉ đọc: mọi review v1 xếp In progress đều có trong v3; thời gian mỗi nhịp được ghi lại — chứng minh bằng script đối chiếu. — đạt: mọi review v1 xếp In progress đều có trên v3 ở các lần so 19:16 và 22:04; bỏ thử một dòng thì báo thiếu; khối lâu nhất 659 ms, CPU 14,6% lúc máy tải nặng, 24/12
- [x] AC-8: Test cũ của v2/v3 đạt; `skill-packs/` không đổi — chứng minh bằng `node --test tests/dashboard-v2.test.js tests/active-sessions.test.js`, `node tests/dashboard-v2-ui.mjs`, `git diff --stat fork/main -- skill-packs`. — đạt: server 44/44, trang v2 exit 0, skill-packs/ không đổi, 24/12
### Review
Checkpoint: `/ponytail-review` → `/review-impl`
### Commit
`feat(dashboard-v3): the reviews outside the root too, one box for each project`
## Progress Log
- 2026-12-24: review-think-20261224-001, đồng thuận sau 2 vòng: bỏ cầu HTTP tới v1, tìm trên đĩa.
- 2026-12-24: Decision: auto — Cổng A: tìm trên đĩa và gom theo repo git; quét từ thư mục nhà thay vì gốc của v1 để v3 độc lập với v1.
- 2026-12-24: Decision: auto — không tách thư mục cho Settings, vì cùng thư mục và cùng cách lưu như v1.
- 2026-12-24: review-plan vòng 1: REVISE, 9 điểm. Nhận 2, 3, 4, 5, 7, 8; nhận một phần 6, 9; bác 1 (thử 18 dạng hỏng: chỉ `started_at: {"toString":"bad"}` làm hỏng danh sách, và v1 cũng vậy).
- 2026-12-24: review-plan vòng 2: REVISE, 4 điểm (2, 4, 7, 9); nhận, trừ phần thư mục bị thay lúc server đang chạy (chỉ hiện, Settings đã chặn).
- 2026-12-24: review-plan vòng 3: APPROVE.
- 2026-12-24: Decision: auto — Cổng B: plan đạt review, không chạm điểm phải hỏi. Worker implement: tự implement (mặc định auto).
- 2026-12-24: Phase 1 — bỏ thử 16 chốt của server: 13 làm test đỏ; thêm ca repo chỉ có review ở worktree; bỏ kiểm tồn tại của thư mục git đích vì thừa.
- 2026-12-24: /ponytail-review: Ship ngay lượt 1; 1 mục Có thì tốt (đầu trang vẫn ghi --root), giữ nguyên.
- 2026-12-24: Phase 1 — /review-impl vòng 1: APPROVE (review-impl-20261224-001), 0 issue. Chờ slot để chạy lại test trên bản cuối.
- 2026-12-24: Phase 1 — detect-changes: chỉ symbol trong 7 tệp của task, critical vì startV2 là điểm vào của server (đã biết). skill-packs/ không đổi, không có shortcut mới. Ba lượt test bản cuối vẫn chờ slot: một lượt của phiên khác giữ slot từ 19:25, gần như không dùng CPU.
- 2026-12-24: Phase 1 — bản cuối: server 44/44, trang v2 đạt, trang v3 đạt (test đổi thứ tự cỡ màn hình vì vòng 1440 kết thúc một review), đối chiếu máy thật khớp. 8/8 tiêu chí. Chờ nghiệm thu ở Cổng C.
- 2026-12-24: Accepted (user, 2026-12-24).
