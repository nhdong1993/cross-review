# MCP thống kê: công cụ `review_stats`
## Plan schema
loop-plan/v1
## Target
Agent gọi được một công cụ MCP để thống kê dữ liệu review đang có (mọi repo), và người dùng được xem số liệu thật ngay trong chat. Yêu cầu gốc: "Tạo mcp để agent có thể thống kê dữ liệu hiện tại. view lên cho tôi xem".
## Hướng làm đã duyệt
Đồng thuận `/review-think` vòng 1; Cổng A: `Decision: auto`.
- Thêm tool chỉ đọc `review_stats` vào MCP server `cross-review` sẵn có.
- Nguồn: `loadHistory()` (`~/.cross-review/history`), bản tóm tắt của lần đóng gần nhất được lưu thành công của mỗi phiên. Không phải số liệu trực tiếp: phiên chưa từng đóng (hoặc lưu lỗi) không có; phiên đã đóng rồi mở lại vẫn mang kết quả của lần đóng trước. Mô tả tool, README và phần trình bày trong chat đều nói rõ điều này.
- Tham số, đều tùy chọn: `group_by` (`skill` mặc định, `reviewer`, `model`, `effort`, `caller`, `workspace`, `state`, `day`), `days` (số nguyên dương, N × 24 giờ gần nhất theo `endedAt`), `workspace` (đường dẫn tuyệt đối, tính cả thư mục con), `skill` (4 skill review và `delegate-impl`). Schema strict: tham số lạ bị từ chối, không lặng lẽ thành truy vấn toàn bộ. Ngoại lệ: `__proto__`, SDK bỏ trước khi kiểm.
- Kết quả: `{source, filter, group_by, first_day, last_day, total, groups}`. `total` và mỗi nhóm có `sessions, approve, consensus, stalemate, stopped, avg_rounds, issues, reviewer_hours`; nhóm thêm `key`. `issues` cộng từ `issueCount` (số), không phải chuỗi `issues`; `avg_rounds` và `reviewer_hours` tính từ số vòng và số giây gốc của chính nhóm đó, chỉ làm tròn (2 chữ số) ở kết quả. Không có phiên nào: các số đếm 0, `avg_rounds`, `first_day`, `last_day` là null, `groups` rỗng. Nhóm `caller` theo `caller.name`. Sắp theo số phiên giảm dần rồi theo `key`; nhóm `day` mới nhất trước, `unknown` cuối.
- Trả đủ mọi nhóm, không cắt. Không trả tiêu đề, id, history_key.
### Phiên đang mở (Phase 2, người dùng duyệt 19/12: "ok làm đi")
- Hợp đồng: `active` là các phiên đang mở **trong các repo tìm được** (mục Nơi tìm), không hứa cả máy. Mô tả tool, README và CLAUDE.md nói đúng câu này và cách thấy repo mới: truyền `workspace`.
- Kết quả thêm `active`: các phiên chưa `end` mà dashboard xếp vào In progress (`classify`, cùng luật và cùng mốc 3600 giây), mỗi phiên `{state, skill, reviewer, caller, workspace, round, minutes}`. `state`: `running` (reviewer đang làm), `waiting` (chờ agent), `stopped` (dừng giữa chừng, tiếp tục được). `minutes` tính từ `summary.since` của `classify` theo đúng công thức tuổi của dashboard (model.js): `Math.max(1, Math.round((now - since) / 60))`; giờ máy lệch về sau vẫn ra 1. `caller` là `caller.name` hoặc null. `workspace` là thư mục thật, không gộp worktree. Sắp như dashboard: `since` giảm dần, rồi id giảm dần, rồi `workspace`. Không trả tiêu đề, id.
- `active` theo bộ lọc `workspace` và `skill`; `days` và `group_by` chỉ áp cho phần lịch sử. `active` không cộng vào `total`.
- `active_unread`: số thư mục hoặc phiên không đọc được (quyền, lỗi I/O, `state.json` hỏng). Khác 0 nghĩa là `active` có thể thiếu. Thứ không tồn tại (`ENOENT`, `ENOTDIR`: worktree đã xóa, thư mục phiên chưa có `state.json`) không tính.
- Nơi tìm, không chạy git:
  1. Tập gốc: `workspace` của mọi bản ghi lịch sử, cộng thư mục trong bộ lọc `workspace`.
  2. Với mỗi gốc, đọc `<gốc>/.git`. Là thư mục: đó là git dir chung. Là tệp `gitdir: <đường dẫn>` (tương đối thì tính từ gốc) có tệp `commondir` trong đó (worktree) thì git dir chung là nơi tệp này trỏ tới; không có (`git init --separate-git-dir`, submodule) thì chính đường dẫn đó là git dir chung. Không có `.git` (gốc là thư mục con, hoặc đã xóa) thì chỉ giữ chính gốc đó. Bản ghi có worktree đã xóa nằm trong repo (`repositoryOf`) thì thêm cả repo đó làm gốc.
  3. Từ mỗi git dir chung: thêm thư mục repo chính khi git dir chung tên là `.git` (cha của nó; git dir tách riêng không ghi repo chính ở đâu, nên repo đó chỉ có khi tự nó là gốc) và từng `<chung>/worktrees/*/gitdir` (tương đối thì tính từ thư mục chứa tệp đó), bỏ đuôi `/.git`. Mục đã cũ trỏ tới thư mục không còn thì tự rơi ra ở bước đọc phiên.
  4. Bỏ trùng theo đường dẫn thật.
- Tự liệt kê `.cross-review/sessions` theo `SESSION_ID_RE` (không dùng `listSessions` vì nó nuốt lỗi đọc), đọc `state.json` của mọi phiên, chỉ đọc đầy đủ phiên chưa có `ended_at`. Đo thật: 74 thư mục, 1.513 phiên, 22 phiên chưa đóng; tìm 24 ms, liệt kê 7 ms, đọc `state.json` 187 ms.
## Phạm vi
Tool, hàm gộp số, danh sách tool của installer, test, README, CLAUDE.md, và trình bày số thật trong chat.
## Ngoài phạm vi
Trang dashboard, lệnh CLI, server MCP thứ hai, cài bản mới vào `~/.claude/skills` (cần người dùng đồng ý ở Cổng C).
## Cố ý không làm
- Phiên đang mở ở repo chưa từng có phiên nào được lưu, và không được nêu trong `workspace`, thì không thấy: quét cả ổ đĩa mất 54 giây. Mô tả tool nói rõ giới hạn.
- Chỉ gộp worktree nằm trong repo (`<repo>/.claude/worktrees/<x>`, `<repo>/.worktrees/<x>`). Worktree đặt ngoài repo (vd. `~/.codex/worktrees`) giữ nguyên đường dẫn, vì tên thư mục không chứng minh được nó thuộc repo nào.
- Không cache, không phân trang: đọc 1.614 tệp mất 337 ms, 107 nhóm workspace khoảng 30 KB.
## Tệp và symbol
- `skill-packs/cross-review/scripts/lib/history.js`: thêm `STATS_GROUPS`, `historyStats(records, opts)`. `loadHistory()` không đổi.
- `skill-packs/cross-review/scripts/mcp-server.js`: đăng ký `review_stats` (`ANNOTATIONS` chỉ đọc); trước khi đọc, `fs.accessSync(dir, R_OK | X_OK)` như dashboard: `ENOENT` là rỗng, lỗi khác ở mức thư mục trả lỗi (thư mục liệt kê được nhưng không vào được thì `loadHistory()` lặng lẽ trả 0). Từng tệp hỏng hoặc không đọc được vẫn bị bỏ qua như hiện nay. Bộ lọc `workspace` đi theo symlink như lúc `begin` ghi đường dẫn (thư mục đã xóa thì so nguyên văn); `filter.workspace` trả đường dẫn đã dùng. `source` là `archived-sessions`.
- `skill-packs/cross-review/scripts/lib/active.js` (mới): `activeSessions(records, {workspace, skill, now, isAlive})`, dùng `sessionsDir`/`SESSION_ID_RE` (scan.js), `readSession`/`classify` (model.js). Trả `{active, active_unread}`; một phiên hoặc repo hỏng được đếm vào `active_unread`, không làm hỏng cả kết quả. Bài kiểm thư mục lồng nhau chuyển ra một hàm dùng chung với `historyStats`.
- `skill-packs/cross-review/scripts/lib/review-core.js`: export `isAlive` sẵn có (`process.kill(pid, 0)`, EPERM là còn sống, cùng nghĩa với `pidAlive` của dashboard). Tool truyền hàm này vào `activeSessions`; `activeSessions` không có giá trị mặc định cho `isAlive`.
- `bin/cross-review.js`: thêm vào `MCP_TOOLS`.
- `tests/active-sessions.test.js` (mới), `tests/history-stats.test.js` (mới), `tests/mcp-server.test.js` (danh sách tool và phép kiểm `tools.length === TOOL_NAMES.length` sau lỗi, hiện là 7), `tests/install-check.mjs` (`TOOLS`), `README.md`, `CLAUDE.md`.
## Limits and decision points
| Điểm | Nguồn | Kiểm hai phía | Khi sai |
|---|---|---|---|
| Regex gộp worktree: hậu tố đúng một cấp `/.claude/worktrees/<x>` hoặc `/.worktrees/<x>` ở cuối, cả `\` | 420 workspace thật: còn 107 | gộp cả hai dạng; không gộp `~/.codex/worktrees/a/b`, `~/Coding/worktrees/a/b`, thư mục con sâu hơn | giữ nguyên đường dẫn |
| Lọc `workspace` bằng `path.relative`, trước khi gộp | `archiveInScope` trong dashboard/server.js | `/a/repo` nhận `/a/repo/.claude/worktrees/x`, không nhận `/a/repo-2` | không khớp thì 0 phiên |
| `days` | `endedAt` (giây) | biên đúng N×86400 được tính, thêm 1 giây thì không; `endedAt` null bị loại khi có `days` | |
| Ngày của nhóm `day`, `first_day`, `last_day` | giờ địa phương của máy: 307 bản ghi đổi ngày nếu dùng UTC | test đặt `TZ` | null thành nhóm `unknown` |
| Thiếu `model`/`effort`/`caller` | 60 / 205 / 469 bản ghi thật | nhóm `unknown`; các số đếm (`sessions`, 4 trạng thái, `issues`) của các nhóm cộng lại bằng `total` | |
| Phiên nào là đang mở | `classify` của dashboard, thêm điều kiện chưa `ended_at` | running có pid sống; pid chết mà log đã xong là waiting; waiting 3600 giây còn, 3601 giây hết; đã `end` không hiện | phiên đọc lỗi tăng `active_unread` |
| Tìm worktree qua `.git` | định dạng git: `.git` là thư mục hoặc tệp `gitdir: …`; `.git/worktrees/<tên>/gitdir` | gốc là repo chính; gốc là worktree trong repo; gốc là worktree ngoài repo; repo `--separate-git-dir` có worktree ngoài; submodule có worktree; `gitdir` tương đối; mục cũ; gốc đã xóa; không có `.git`; `.git` không đọc được | `active_unread` tăng khi có lỗi đọc, còn lại giữ chính gốc |
## Thay đổi dữ liệu
N/A (chỉ đọc).
## Phân công song song
Làm tuần tự trong phiên này.
## Kiểm thử và kiểm chứng
- `npm ci --prefix skill-packs/cross-review`
- `~/.agents/bin/test-slot node --test tests/history-stats.test.js tests/mcp-server.test.js tests/installer.test.js`
- Cài thử: `sh .cross-review/spikes/mcp-thong-ke/install.sh`. Script dừng với mã 3 trước khi tạo thư mục nếu không có `codex` (AC-4 ghi `chưa kiểm`); sau đó tạo HOME tạm, đặt `trap` xóa đúng thư mục đó, chạy bộ cài qua `test-slot env HOME=… USERPROFILE=… CODEX_HOME=…` (biến đặt sau wrapper) và `install-check.mjs` với cùng ba biến; `set -e` giữ mã lỗi của từng bước.
- Số thật: chép `~/.cross-review/history` vào `$H/.cross-review/history` của một HOME tạm (ảnh chụp không đổi khi phiên khác đóng), chạy `node .cross-review/spikes/mcp-thong-ke/real.mjs "$H"`: mở server qua stdio, gọi `review_stats` với `{}` và một truy vấn có lọc, so từng số với `jq` đếm thẳng từ các tệp JSON; in `khớp`. Xóa HOME tạm sau đó.
- Phase 2: `~/.agents/bin/test-slot node --test tests/active-sessions.test.js tests/history-stats.test.js tests/mcp-server.test.js`: mã thoát 0, mọi test tên trong `active-sessions.test.js` có chạy, 0 fail. Repo và worktree trong test tạo bằng `git worktree add` thật (repo chính, worktree trong repo, worktree ngoài repo, thư mục mới chưa có lịch sử); đường dẫn mong đợi ghi sẵn trong test.
- Phase 2, dữ liệu thật: `node .cross-review/spikes/mcp-thong-ke/active.mjs`. Script gọi tool qua stdio trên HOME thật (chỉ đọc), rồi cho `createListWatcher` của dashboard đọc một tập thư mục lập **độc lập với tool**: mọi `workspace` trong lịch sử (lấy bằng `jq`) còn tồn tại, cộng kết quả `git worktree list --porcelain` chạy trong từng thư mục đó; bỏ phiên đã `end`, rồi gọi tool lần nữa. Hai lần gọi tool khác nhau (có phiên vừa đổi) thì làm lại, tối đa 5 lần. In `khớp N phiên` và thời gian; thoát 1 khi lệch hoặc khi một lần gọi từ 2.000 ms trở lên.
- Cả bộ một lượt ở cuối theo Development Commands.
## Rollback
Revert commit; không có dữ liệu cần khôi phục.
## Tài liệu chức năng
N/A: repo dùng README.md và CLAUDE.md; cập nhật hai tệp đó.
## Review checkpoint
`/ponytail-review` (tới khi đạt) → `/review-impl`. Trọng tâm: số gộp đúng, tham số sai bị từ chối, không lộ tiêu đề phiên.
## Plan Review
APPROVE (review-plan review-plan-20261219-002, 2026-12-19)
## Phase 1: Tool review_stats
### Goal
Agent gọi `review_stats` và nhận số liệu đúng của archive.
### Các bước
1. Test đỏ cho `historyStats` và cho tool qua stdio.
2. Viết `historyStats`, đăng ký tool, thêm vào `MCP_TOOLS`.
3. Sửa hai danh sách tool trong test, README, CLAUDE.md.
4. Gọi trên dữ liệu thật và trình bày trong chat.
### Acceptance criteria
- [x] AC-1: trên dữ liệu mẫu có các nhóm lệch cỡ, mọi `group_by` ra đúng khóa và đúng từng số ghi sẵn; số đếm cộng lại bằng `total`; trung bình và giờ tính từ số gốc; bản ghi thiếu giá trị vào `unknown`; tập rỗng ra 0/null — chứng minh bằng `tests/history-stats.test.js` — đạt: history-stats 6/6 test, 19/12
- [x] AC-2: lọc `days` (cả mốc sau hiện tại), `workspace`, `skill` đúng ở hai phía của biên, worktree trong repo gộp về repo — chứng minh bằng `tests/history-stats.test.js` — đạt: history-stats 6/6 test, 19/12
- [x] AC-3: qua stdio trên archive mẫu: gọi mặc định ra đúng tổng; gọi kết hợp bộ lọc với `group_by` khác mặc định ra đúng `filter` và đúng nhóm; truy vấn không khớp ra 0; tham số lạ hoặc sai bị từ chối (`isError`); archive chưa có trả 0 phiên; thư mục không đọc được hoặc không vào được trả lỗi rồi đọc lại được khi trả quyền (POSIX); không có tiêu đề, id, history_key trong kết quả; tool ghi chỉ đọc — chứng minh bằng `tests/mcp-server.test.js` — đạt: mcp-server 11/11 test, 19/12
- [x] AC-4: bản cài mới cấp quyền tool cho Codex và liệt kê đủ 7 tool — chứng minh bằng `tests/install-check.mjs` trên HOME tạm — đạt: install.sh: install-check ok, 19/12
- [x] AC-5: số liệu trên archive thật khớp phép đếm độc lập và đã hiển thị cho người dùng — chứng minh bằng `real.mjs` trên ảnh chụp archive — đạt: 4 phép gộp (5, 4, 5, 107 nhóm) khớp jq trên 1.621 phiên, đã vẽ trong chat, 19/12
### Review
Checkpoint: `/ponytail-review` → `/review-impl`
### Commit
`feat(mcp): review_stats, statistics over the archived sessions`
## Phase 2: Phiên đang mở
### Goal
`review_stats` trả thêm `active`, các phiên đang mở lúc gọi trong các repo tìm được, và `active_unread`.
### Các bước
1. Test đỏ cho `activeSessions` và cho `active` qua stdio.
2. Viết `lib/active.js`, gọi trong tool, sửa mô tả tool, README, CLAUDE.md.
3. Đối chiếu với dashboard trên dữ liệu thật.
### Acceptance criteria
- [x] AC-6: đúng phiên và đúng trạng thái ở từng phía của bảng quyết định; worktree mới của repo đã biết được thấy, kể cả đặt ngoài repo; `workspace` trả ra đúng đường dẫn; `minutes` ở 0, 29, 89, 90 giây và thứ tự khi trùng `since` đúng giá trị ghi sẵn; thư mục, `.git` hoặc `state.json` không đọc được làm `active_unread` tăng mà không lỗi cả kết quả, thứ không tồn tại thì không — chứng minh bằng `tests/active-sessions.test.js` — đạt: active-sessions 9/9 test, 19/12
- [x] AC-7: qua stdio, `active` theo `workspace` và `skill`, không theo `days`, không cộng vào `total`, không có tiêu đề hay id; thư mục trong `workspace` chưa từng có lịch sử vẫn thấy phiên đang mở; phiên có pid sống thật là `running`, pid đã chết thì không — chứng minh bằng `tests/mcp-server.test.js` — đạt: mcp-server 11/11 test, 19/12
- [x] AC-8: trên dữ liệu thật, `active` khớp danh sách In progress của dashboard trong cùng các thư mục, và một lần gọi dưới 2 giây — chứng minh bằng `.cross-review/spikes/mcp-thong-ke/active.mjs` (đối chiếu `createListWatcher` của dashboard, bỏ phiên đã `end`) — đạt: active.mjs khớp dashboard, 72 thư mục, 518–720 ms, 19/12
### Review
Checkpoint: `/ponytail-review` → `/review-impl`
### Commit
`feat(mcp): review_stats, statistics over the archived sessions and the ones open now`
## Progress Log
- 2026-12-19: `/review-think` đồng thuận sau 1 vòng (bỏ giới hạn 50 nhóm, schema strict, lọc trước khi gộp).
- 2026-12-19: plan gọn theo mục Bước 3 của quy-trinh-task: mượn khung `loop-plan/v1` cho dashboard, không chạy `/loop-implement`.
- 2026-12-19: Decision: auto — Cổng A, reviewer đồng thuận, không chạm điểm quan trọng.
- 2026-12-19: Decision: auto — "dữ liệu hiện tại" là lịch sử review đã lưu; "view lên" là hiển thị trong chat.
- 2026-12-19: `/review-plan` APPROVE sau 3 vòng: 7 issue, 7 đã sửa (1 phần của ISSUE-6 bác, reviewer chấp nhận).
- 2026-12-19: Decision: auto — Cổng B, reviewer APPROVE, không chạm điểm quan trọng. Worker implement: tự implement (mặc định auto).
- 2026-12-19: Phase 1 — test đỏ (thiếu STATS_GROUPS, thiếu tool) rồi xanh 17/17; cài thử đạt; số trên ảnh chụp 1.619 phiên khớp jq (skill, reviewer có lọc, caller), đọc 520 ms. GitNexus chưa index repo này: soát nơi gọi bằng tay.
- 2026-12-19: `/ponytail-review` đạt sau 1 lượt; 1 mục Có thì tốt để lại (đoạn kiểm thư mục lồng nhau trùng với dashboard).
- 2026-12-19: Phase 1 — `/review-impl` APPROVE sau 3 vòng: 10 issue, 9 đã sửa, 1 bác và reviewer chấp nhận (FIFO trong archive). Cả bộ test 500 đạt, 6 bỏ qua, 0 lỗi; cài thử đạt.
- 2026-12-19: Decision: user, 2026-12-19 — thêm phiên đang mở vào `review_stats` ("ok làm đi"); thêm Phase 2, chạy lại `/review-plan`. Plan Phase 1 đã APPROVE ở review-plan-20261219-001.
- 2026-12-19: Decision: auto — một tool, một trường `active`, không thêm tham số.
- 2026-12-19: `/review-plan` cho Phase 2: APPROVE sau 4 vòng, 9 issue đã sửa.
- 2026-12-19: Decision: auto — Cổng B Phase 2, reviewer APPROVE. Worker implement: tự implement (mặc định auto).
- 2026-12-19: Phase 2 — test đỏ (10 lỗi khi tắt phần active) rồi xanh 29/29; `active` khớp dashboard trên dữ liệu thật. Đổi nhỏ so với plan: tìm git dir chung qua tệp `commondir` của git.
- 2026-12-19: Phase 2 — `/ponytail-review` đạt 1 lượt; `/review-impl` APPROVE sau 3 vòng: 2 issue, đã sửa (tệp đặc biệt ở `.git`, `commondir`, `gitdir`, `state.json` không còn treo server); phần named pipe trong thư mục phiên bị agent bác bằng số liệu (0 trên 30.967 tệp), không phải quyết định của người dùng. Cả bộ 510 đạt, 6 bỏ qua, 0 lỗi; cài thử đạt; `active` khớp dashboard trên 71 thư mục.
- 2026-12-19: Accepted (user, 2026-12-19).
- 2026-12-19: Decision: user, 2026-12-19 — commit, merge vào main, push lên fork, dọn worktree và nhánh, cài bản mới vào máy.
