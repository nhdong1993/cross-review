# Ngưỡng "lệnh nhẹ" của test-slot chỉnh được trong Settings → Testing
## Plan schema
loop-plan/v1
## Target
Người dùng chỉnh được ngưỡng phân loại lệnh test "nhẹ" (hiện cứng `CLASS_MB, CLASS_CORES = 1536, 3` ở `~/.agents/bin/test-slot-usage:50`) từ dashboard cross-review, mục Settings → Testing. Lưu xong, tiến trình theo dõi (observer) dùng ngưỡng mới từ vòng quét kế tiếp (~5 s) cho `classes.keys` và `classes.families`; wrapper không cảnh báo về hai khóa mới.

## Hướng làm đã duyệt
Cổng A duyệt 2026-12-12 (review-think `review-think-20261211-001`, đồng thuận 1 vòng):
- Hai khóa chỉ đọc từ file `<agents>/test-slot.conf` (biến môi trường không ghi đè): `TEST_SLOT_LIGHT_MB` mặc định 1536, hợp lệ ≥ 513; `TEST_SLOT_LIGHT_CORES` mặc định 3, hợp lệ ≥ 3. Trần: quy tắc 15 chữ số có sẵn.
- Observer đọc conf mỗi tick theo đúng hợp đồng của wrapper/dashboard (theo symlink, đọc tới EOF, chỉ tệp thường, mở non-blocking), từ thư mục cha của `--root`; mỗi khóa thiếu/sai dùng mặc định riêng, không giữ giá trị cũ.
- Snapshot `veto` (cho observer cũ) giữ ngưỡng cố định 1536/3.
- Wrapper: chỉ sửa parser Perl (nhận + kiểm khoảng, không dùng giá trị). Bash giữ nguyên.
- Dashboard: 2 ô mới, sửa câu chú thích "except Parallel slots" và README.

## Phạm vi
- agent-rules (`~/.agents`, worktree `~/.agents/.claude/worktrees/nguong-task-nhe`, nhánh `claude/nguong-task-nhe` từ `de4a9e3`): `bin/test-slot-usage`, `bin/test-slot` (Perl `read_conf` + chú thích), `bin/test-slot-usage-selftest`, `bin/test-slot-selftest`, `README.md`, `test-run.md`.
- cross-review (worktree này, nhánh `worktree-nguong-task-nhe` từ `aac678a`): `skill-packs/cross-review/scripts/lib/dashboard/test-slot.js`, `skill-packs/cross-review/scripts/lib/dashboard/ui/index.html`, `skill-packs/cross-review/scripts/lib/dashboard/ui/app.js`, `tests/dashboard-test-slot.test.js`, `tests/dashboard-ui.mjs`, `README.md`, `CLAUDE.md`.

## Ngoài phạm vi
- Hiện ngưỡng đang dùng trên tab Tests; đưa MARGIN / MIN_RUNS / WINDOW / FLOOR vào setting.
- Đổi luật nhận lượt (admission) hay schema `classes` (`v` giữ 1).
- Cài bản mới lên máy (merge agent-rules dưới barrier, restart launch agent) — chỉ làm khi người dùng chọn ở Cổng C.

## Cố ý không làm
- Không trần riêng cho MB/cores: ngưỡng cao chỉ làm nhiều lệnh đã đo thành nhẹ (vẫn cần 3 lượt đo đủ, vẫn mỗi lúc 1 lượt mỗi repo) — lựa chọn của người dùng.
- Không công bố ngưỡng trong `observer.json` (wrapper kiểm `classes` chặt; không ai cần đọc).

## Tệp và symbol
Giới hạn và điểm quyết định (Decision points):
| Điểm | Nguồn | Kiểm hai phía | Khi lỗi |
|---|---|---|---|
| `TEST_SLOT_LIGHT_MB` ≥ 513 | `budget_mb = max(FLOOR_MB=512, ceil(1.5×peak))` (test-slot-usage:382): mọi ngân sách ≥ 512, nên ngưỡng ≤ 512 không cho lệnh nào nhẹ | reviewer đã chạy: 513/3 cho lệnh ngân sách sàn là nhẹ, 512/3 thì không; test lại ở AC-2 | giá trị < 513 → wrapper cảnh báo, dashboard 400, observer dùng 1536 |
| `TEST_SLOT_LIGHT_CORES` ≥ 3 | cores = `max(FLOOR_CORES=2.0, …)`; khóa là số nguyên | 3 nhẹ được lệnh 2.0 core, 2 thì không | < 3 → như trên, observer dùng 3 |
| So sánh `<` ngưỡng (bằng là nặng) | giữ nguyên `over_limits`/`key_class`/`family_light` | 1350 vs 1351 (reviewer) | — |
| Đọc conf | hợp đồng `parseTestSlotConf` (test-slot.js:58) và Perl `read_conf` (test-slot:36): đọc **bytes**, mở `O_RDONLY|O_NONBLOCK` (theo symlink), `fstat` phải là tệp thường, đọc tới EOF, tách theo `b"\n"` (không `splitlines`, không giải mã UTF-8), bỏ đúng một `b"\r"` cuối dòng, bỏ dòng trống/`#`, lần xuất hiện cuối của khóa thắng rồi mới kiểm, chỉ chữ số ASCII, bỏ 0 đầu, ≤ 15 chữ số | symlink và tệp > 2 MiB đọc được (reviewer thấy `read_regular` trả None); comment Latin-1 `# caf\xe9` không làm hỏng khóa hợp lệ; `=2048\r6` là giá trị sai (wrapper coi là một dòng sai) | FIFO/thư mục/lỗi I/O → mặc định cả hai khóa, không treo tick; một khóa sai không kéo khóa kia về mặc định |
| Đường dẫn conf | dashboard `testSlotPaths` (test-slot.js:21): `<agents>/test-slot.conf`, observer chạy với `--root <agents>/run` | `--root` tuyệt đối, có `/` cuối, và `.`/`./` từ chính thư mục run phải ra cùng tệp | — |

Symbol:
- `test-slot-usage`: `over_limits(line, mb=CLASS_MB, cores=CLASS_CORES)`, `key_class(..., limits)`, `family_light(..., limits)` (tham số mặc định = hằng cũ); `History.limits` (mặc định `(CLASS_MB, CLASS_CORES)`), `History.key_class`/`History.family_light` truyền `self.limits`; `History.add` giữ `over_limits(mini)` mặc định (veto cố định); hàm mới `read_limits(path)`; `Observer.__init__` lưu `self.conf = join(dirname(abspath(root)), "test-slot.conf")` (`abspath` cũng chuẩn hóa `/` cuối và `.`); đầu `Observer.tick` gán `self.hist.limits = read_limits(self.conf)`.
- `test-slot`: Perl `read_conf` regex + kiểm khoảng; chú thích đầu tệp (dòng 5, 468-471) nói thêm hai khóa chỉ observer dùng.
- Dashboard: `TEST_SLOT_KEYS`, `TEST_SLOT_DEFAULTS`, `savedValue`, regex trong `parseTestSlotConf`, thông báo lỗi `saveTestSlotKey`; `TS_FIELDS` (app.js:1595); hai hàng form trong `#testing-block` (index.html).

## Thay đổi dữ liệu
N/A — chỉ thêm khóa tùy chọn vào `test-slot.conf` khi người dùng lưu; không sửa history hay snapshot.

## Phân công song song
Làm tuần tự trong phiên này (hai repo nhỏ, dashboard phụ thuộc hợp đồng của wrapper).

## Kiểm thử và kiểm chứng
- Vòng đỏ/xanh agent-rules (trong worktree agent-rules): `S=$(mktemp -d) || exit 1; ~/.agents/bin/test-slot /usr/bin/python3 -I bin/test-slot-usage-selftest bin/test-slot-usage "$S"; rc=$?; rm -rf "$S"; exit $rc` — exit 0 **và** dòng cuối `pure: N checks, 0 failures`, N > số trước khi sửa. Ca FIFO chạy trong tiến trình con có deadline do cha đặt (`subprocess.run(..., timeout=5)`), hết giờ là FAIL chứ không treo.
- Vòng đỏ/xanh cross-review: `~/.agents/bin/test-slot node --test tests/dashboard-test-slot.test.js`; `~/.agents/bin/test-slot node tests/dashboard-ui.mjs` (ảnh Settings 390/768/1400 px). Dashboard chỉ có giao diện sáng (không có `prefers-color-scheme`/theme tối trong `ui/`), nên kiểm tương phản chữ nhãn/help của hai ô mới trên nền sáng và chiều cao bằng ô Workers.
- Cổng cuối: mục Global Gates.

## Rollback
- Xóa hai dòng `TEST_SLOT_LIGHT_*` khỏi `test-slot.conf` → observer về 1536/3 ở tick kế tiếp.
- Quay về bản cũ: xóa hai dòng trước, rồi cài wrapper/observer/pack cũ (wrapper cũ cảnh báo mỗi lượt nếu còn dòng; observer cũ bỏ qua). Ghi vào CLAUDE.md Breaking Changes.

## Tài liệu chức năng
N/A — repo không có thư mục tài liệu chức năng; luồng được tả trong README (cross-review `README.md` mục Testing, agent-rules `README.md:100-101`, `test-run.md:20`) và `CLAUDE.md` Breaking Changes — cập nhật các chỗ đó.

## Global Gates
Chạy một lượt trên bản code sau lần sửa cuối, mỗi lệnh một lần qua slot:
1. agent-rules (worktree agent-rules): `~/.agents/bin/test-slot /usr/bin/perl -e 'alarm 720; exec @ARGV' bin/test-slot-selftest` (theo README:106-109; nó gọi luôn selftest observer và kiểm số check > 0) — kết thúc không có dòng `FAIL`.
2. cross-review: `npm ci --prefix skill-packs/cross-review` (chuẩn bị, một lần) rồi `~/.agents/bin/test-slot node test-default-timeout.js && ~/.agents/bin/test-slot node test-stall-recovery.js && ~/.agents/bin/test-slot node test-timeout-resume.js && ~/.agents/bin/test-slot node --test "tests/*.test.js"` (thứ tự như CI `.github/workflows/ci.yml:30`, mỗi lệnh một lần giữ slot) và `~/.agents/bin/test-slot node tests/dashboard-ui.mjs` — exit 0, số test > 0, 0 fail.

## Completion Criteria
- [x] AC-9: lưu qua dashboard thật đổi lớp observer công bố, không cần lượt chạy mới hay khởi động lại — chứng minh bằng script e2e một lần `node <scratch>/e2e-light.mjs <agents worktree>` (đặt trong thư mục scratch của phiên, không commit): tạo thư mục agents tạm (`run/test-slot.d`, `run/test-slot.lock`), chạy `node skill-packs/cross-review/scripts/review-runner.js dashboard --root <fixture> --no-open` với `HOME`, `USERPROFILE` tạm và `CROSS_REVIEW_AGENTS_DIR=<agents tạm>`, một tiến trình Python nạp observer của worktree agent-rules, tạo **một** `Observer("<agents tạm>/run", …)` có history gieo sẵn (một khóa và một nhóm ngân sách 1600 MB / 2.0 core), gọi `tick()`, đọc `run/test-slot.observer.json` và in `before heavy/absent`; rồi `POST /api/test-slot` có token (như `tests/dashboard-test-slot.test.js:700-710`) lưu `TEST_SLOT_LIGHT_MB=2048`, yêu cầu HTTP 200 và `values.TEST_SLOT_LIGHT_MB === 2048`; rồi gọi `tick()` lần nữa trên **cùng** observer đó và in `after light/present`. Kết quả mong đợi: `before heavy/absent` → `after light/present`, exit 0; dashboard được dừng ở cuối (như `tests/dashboard-server.test.js:624-635`). — đạt: e2e before heavy/absent, POST 200, after light/present; đối chứng observer cũ heavy/absent, 12/12

## Review checkpoint
`/ponytail-review` (tới khi đạt) → `/review-impl` trên cả hai worktree. Trọng tâm: hợp đồng đọc conf giống nhau ở 3 nơi (Perl, JS, Python); veto snapshot vẫn dùng 1536/3; tick không bao giờ treo/chết vì conf (FIFO, symlink hỏng, quyền).

## Plan Review
APPROVE (review-plan review-plan-20261211-001, 2026-12-12)

## Phase 1: agent-rules — observer đọc ngưỡng, wrapper nhận khóa
### Goal
Observer phân loại theo ngưỡng trong conf; wrapper chấp nhận hai khóa.
### Các bước
1. Test đỏ trước: selftest observer — (a) `read_limits` theo bảng: thiếu tệp, hợp lệ, dưới sàn (512, 2), 0 đầu, 16 chữ số, CRLF, comment Latin-1 `# caf\xe9` trước khóa hợp lệ, `=2048\r6` (sai), khóa cuối thắng, khóa cuối sai → mặc định khóa đó còn khóa kia giữ giá trị không mặc định, symlink tới tệp, tệp > 2 MiB với khóa ở cuối, FIFO (tiến trình con, timeout 5 s), thư mục; `--root` tuyệt đối, có `/` cuối, và `.` từ thư mục run cho cùng ngưỡng; (b) cùng một Observer, history không đổi, có khóa A (ngân sách 1600 MB / 2.0 core) và khóa B (512 MB / 3.0 core), mỗi khóa có nhóm riêng: MB=2048,CORES=4 → A, B light, hai nhóm có mặt; xóa MB **từ 2048** (CORES vẫn 4) → A heavy, nhóm A vắng, B vẫn light; MB=2048, CORES sai `x` (từ 4) → B heavy, nhóm B vắng, A light; mỗi bước kiểm lớp của đúng khóa và nhóm có mặt/vắng mặt; (c) trim dưới ngưỡng không mặc định vẫn ghi veto theo 1536. Selftest wrapper: thêm `conf_case` cho LIGHT_MB 513 / 512 / 0513, LIGHT_CORES 3 / 2, giá trị không phải số — không cảnh báo khi hợp lệ, cảnh báo khi sai, `--jobs` không đổi.
2. Code: thay đổi symbol như mục Tệp và symbol.
3. Docs: README:100-101 (ngưỡng chỉnh được trong `test-slot.conf`/Settings → Testing, mặc định 1536 MB / 3 core, chỉ đọc từ file), test-run.md:20 (một mệnh đề).
### Acceptance criteria
- [x] AC-1: observer dùng từng ngưỡng (MB và cores, độc lập) từ conf ở tick kế tiếp cho cả keys và families; khóa bị xóa hay sai từ giá trị không mặc định về mặc định riêng, khóa kia giữ — chứng minh bằng selftest (b) trong `test-slot-usage-selftest` — đạt: selftest 337/0, 12/12
- [x] AC-2: `read_limits` đọc đúng hợp đồng bytes (symlink, tệp lớn, CRLF, Latin-1, CR giữa giá trị, khóa cuối thắng, sàn 513/3), cùng tệp với `--root` tuyệt đối/`.`, và FIFO không treo (deadline 5 s) — chứng minh bằng selftest (a) — đạt: selftest 337/0 (gồm FIFO 5 s, rò fd), 12/12
- [x] AC-3: veto snapshot vẫn tính theo 1536/3 khi ngưỡng khác — chứng minh bằng selftest (c) — đạt: selftest 337/0, 12/12
- [x] AC-4: wrapper không cảnh báo với khóa hợp lệ, cảnh báo với khóa sai, các khóa khác không đổi — chứng minh bằng `bin/test-slot-selftest` (conf_case mới) — đạt: Gate 1 (conf_case mới) 433 checks 0 failures, 12/12
- [x] AC-5: toàn bộ selftest agent-rules xanh — chứng minh bằng Global Gates 1 — đạt: Gate 1 433 checks 0 failures (alarm 1500, 836 s), 12/12
### Review
Checkpoint: `/ponytail-review` → `/review-impl`
### Commit
`feat(test-slot): light limits come from test-slot.conf (TEST_SLOT_LIGHT_MB, TEST_SLOT_LIGHT_CORES)`

## Phase 2: cross-review — Settings → Testing có hai ô ngưỡng
### Dependencies
Phase 1 (hợp đồng khóa và khoảng của wrapper; observer cho AC-9).
### Goal
Dashboard đọc, hiển thị và lưu hai khóa theo cùng hợp đồng.
### Các bước
1. Test đỏ trước: `tests/dashboard-test-slot.test.js` bảng giá trị cho hai khóa (513/512/0513/16 chữ số; 3/2), mặc định, thông báo 400, lưu giữ các dòng khác; `tests/dashboard-ui.mjs`: hai ô hiện giá trị mặc định, lưu hợp lệ ghi đúng dòng, giá trị dưới sàn báo "Not saved: …", chú thích mới, không tràn ngang và cùng chiều cao với ô Workers ở 390/768/1400 px, nhãn và giá trị ô đủ tương phản (≥ 4.5:1) trên nền sáng; help dùng đúng kiểu `.help` chung của mọi hàng Settings (đo được 3.35:1 — nợ có sẵn của cả form, không đổi riêng hai hàng mới, nêu ở Cổng C); bảng giá trị dùng lại fixture Latin-1 và CR giữa giá trị có sẵn cho hai khóa mới.
2. Code: test-slot.js, app.js `TS_FIELDS`, index.html hai hàng: "Light below" `[ ] MB` và `[ ] cores`, help: "A measured command is light only when its estimated budget (1.5 × its peak, at least 512 MB and 2 cores) is below both; equal is heavy." Chú thích: "… a `TEST_SLOT_*` value set for a run still wins, except Parallel slots and the light limits." Thông báo lỗi: "Light memory must be a whole number of MB from 513", "Light cores must be a whole number from 3".
3. Docs: README mục Testing (thêm Parallel slots và ngưỡng nhẹ, câu "still wins" chỉ cho workers/wait/grace); CLAUDE.md Breaking Changes mục mới (khóa, hợp đồng, thứ tự cài: agent-rules trước, restart launch agent một lần; quay về).
### Acceptance criteria
- [x] AC-6: `parseTestSlotConf`/`savedValue`/`saveTestSlotKey` nhận đúng hai khóa và khoảng như wrapper — chứng minh bằng `node --test tests/dashboard-test-slot.test.js` — đạt: dashboard-test-slot 46/46 + Gate 2, 12/12
- [x] AC-7: Settings → Testing hiện, lưu và từ chối đúng hai ô; bố cục không tràn, cùng chiều cao, nhãn và giá trị đủ tương phản ≥ 4.5:1 ở 390/768/1400 px (dashboard chỉ có giao diện sáng) — chứng minh bằng `node tests/dashboard-ui.mjs` và ảnh chụp — đạt: dashboard-ui ok, ảnh 390/768/1400, 12/12
- [x] AC-8: toàn bộ test cross-review xanh — chứng minh bằng Global Gates 2 — đạt: Gate 2: 473 test, 468 pass, 5 skip, 0 fail + 3 script PASS, 12/12
### Review
Checkpoint: `/ponytail-review` → `/review-impl`
### Commit
`feat(dashboard): Settings → Testing edits the light limits (TEST_SLOT_LIGHT_MB, TEST_SLOT_LIGHT_CORES)`

## Progress Log
- 2026-12-12: Cổng A duyệt (user). Worktree cross-review `.claude/worktrees/nguong-task-nhe` (nhánh `worktree-nguong-task-nhe`, từ `aac678a`); worktree agent-rules `~/.agents/.claude/worktrees/nguong-task-nhe` (nhánh `claude/nguong-task-nhe`, từ `de4a9e3`) — tạo bởi task này.
- 2026-12-12: review-plan vòng 1 (REVISE): sửa ISSUE-1 (abspath root), 2 (AC-1 độc lập từng ngưỡng), 3 (đọc bytes), 4 (đường dẫn, Dependencies, Global Gates, Completion AC-9), 5 (lệnh cổng cuối), 6 (deadline FIFO + alarm 720), 7 (tương phản; dashboard không có giao diện tối).
- 2026-12-12: review-plan vòng 2 (REVISE): sửa ISSUE-4 (AC-9 tick trước và sau khi lưu trên cùng observer), 5 (mỗi lệnh Gate 2 một slot), 8 (giữ exit code, bỏ alarm 120), 9 (tương phản đo cho nhãn/giá trị; help giữ kiểu chung, nợ báo ở Cổng C).
- 2026-12-12: review-plan vòng 3 (REVISE): sửa ISSUE-10 (`mktemp -d || exit 1`).
- 2026-12-12: Cổng B duyệt (user). Worker implement: tự implement.
- 2026-12-12: Phase 1+2 code xong. Selftest observer 336 checks 0 failures; dashboard-test-slot 46/46; dashboard-ui ok (ảnh 390/768/1400); AC-9 e2e ok (đối chứng observer cũ: after heavy/absent). Tài nguyên test: chỉ thư mục mktemp do script/test tự xóa; 2 thư mục e2e-light-* sót đã xóa sau khi kiểm không còn tiến trình. ponytail-review lượt 1: Ship, sửa 1 Nice to have (chú thích test-slot.js:102). Lệch plan: kiểm tràn ngang ở 390 px đo theo khối Testing (trang rộng 511 px do khối khác, có sẵn).
- 2026-12-12: review-impl review-impl-20261211-001 APPROVE sau 3 vòng: sửa ISSUE-2 (đọc conf từng dòng, 6,9 KB thay 23 MB), ISSUE-3 (so tương phản không làm tròn, cả chỗ có sẵn :1542), ISSUE-4 (chú thích wrapper), ISSUE-5 (rò descriptor khi conf là thư mục, do sửa ISSUE-2; thêm test hồi quy); bác ISSUE-1 (realpath chọn sai conf khi run là symlink; abspath khớp dashboard và wrapper). Bản cuối: Gate 2 xanh, AC-9 ok, Gate 1 đang chạy.
- 2026-12-12: Gate 1 trên bản cuối: test-slot selftest 433 checks, 0 failures, 836 s. Lệch plan: alarm 720 (README) quá ngắn từ khi có bộ parallel (riêng bộ đó 272\/0, ~350 s); chạy với alarm 1500. Hai lượt 720 trước bị dừng (rc 142, không FAIL), không tính.
- 2026-12-12: Accepted (user, 2026-12-12).
