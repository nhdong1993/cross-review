# Nhận diện Claude Code khi gọi review qua CLI
## Plan schema
loop-plan/v1
## Target
Dashboard hiện đúng ai gọi review cho các phiên như một phiên thật ở dự án khác. Phiên đó do Claude Code CLI (terminal) gọi runner qua CLI, Codex là reviewer; `state.json` không có `caller` nên dashboard hiện `? ➜ CX`. Sau khi sửa, phiên mới gọi theo cách này hiện `CC ➜ CX`.
## Hướng làm đã duyệt
Một nhánh trong `cmdBegin`: `CLAUDECODE === "1"` → `{name: "claude-code", title: "Claude Code"}` (đúng tên Claude Code gửi qua MCP). Đứng sau Codex và Antigravity, trước Devin. `Decision: auto`, đồng thuận với reviewer ở review-think-20261224-001 (vòng 1).
- `CLAUDECODE=1` có tài liệu chính thức (code.claude.com/docs/en/env-vars) và đã thấy ở tiến trình thật với entrypoint `cli`, `claude-desktop`, `sdk-cli`.
- Codex trước: `codex exec` do Claude Code chạy thừa hưởng `CLAUDECODE` và tự đặt `CODEX_THREAD_ID`.
- Trước Devin: Claude Code chạy trong terminal của Devin thừa hưởng bundle id của app.
## Phạm vi
Nhánh nhận diện, test của nó, các dòng CLAUDE.md liệt kê caller.
## Ngoài phạm vi
Vì sao phiên đó dùng CLI dù có MCP; cài pack vào máy (hỏi ở Cổng C).
## Cố ý không làm
- Không ghi `version`: không có biến nào chứa riêng phiên bản Claude Code.
- Không sửa phiên cũ, kể cả phiên một phiên thật ở dự án khác đã lưu: vẫn hiện `?`.
- Claude Code khởi động bên trong shell của Codex hoặc của agent Antigravity vẫn hiện theo app ngoài; không thứ tự cố định nào phân xử được cả hai chiều. Comment `shortcut:` sẵn có được mở rộng cho cả hai.
- Không sửa dashboard: `ui/app.js` và `dashboard-v2/relay.mjs` đã có `claude-code`.
## Tệp và symbol
- `skill-packs/cross-review/scripts/review-runner.js` · `cmdBegin`
- `tests/review-core.test.js` · các test "CLI begin …"
- `CLAUDE.md` · mô tả `state.caller` và mục Breaking Changes về chip caller
## Thay đổi dữ liệu
N/A
## Phân công song song
Làm tuần tự trong phiên này
## Kiểm thử và kiểm chứng
Đỏ trước rồi xanh. Mọi test đặt hoặc xóa rõ cả bốn biến, để chạy từ shell nào cũng như nhau:
- Claude Code (mới): `CLAUDECODE=1`, chạy hai lần, với bundle id `com.apple.Terminal` (ca của một phiên thật ở dự án khác) và với bundle id của Devin; cả hai phải ra Claude Code.
- Devin: `CLAUDECODE=0`, vẫn ra Devin (chỉ `1` mới tính).
- Không caller: xóa `CLAUDECODE`.
- Codex, Antigravity: `CLAUDECODE=1`, vẫn ra Codex, Antigravity.

Kiểm cả chuỗi: `begin` thật với reviewer giả, rồi đưa `state.json` qua `sides()` của `dashboard-v2/relay.mjs`; chip của dashboard chính đã có `tests/dashboard-chips.mjs` kiểm `claude-code` ra `CC`. Không có thay đổi UI nên không cần ảnh render.
## Rollback
Revert commit; phiên đã ghi `caller` vẫn đọc được vì giá trị này đã dùng qua MCP.
## Tài liệu chức năng
N/A — flow không đổi
## Review checkpoint
`/ponytail-review` (tới khi đạt) → `/review-impl`
## Plan Review
APPROVE (review-plan review-plan-20261224-001, 2026-12-24)
## Phase 1: Nhánh nhận diện Claude Code
### Goal
`begin` qua CLI từ Claude Code lưu caller Claude Code.
### Các bước
1. Viết test, sửa môi trường của bốn test cũ, chạy và thấy test mới đỏ (Terminal: không có caller).
2. Thêm nhánh và cập nhật comment `shortcut:`; chạy lại.
3. Cập nhật CLAUDE.md.
### Acceptance criteria
- [x] AC-1: `begin` qua CLI với `CLAUDECODE=1` lưu `{name: "claude-code", title: "Claude Code"}`, với bundle id của Terminal và của Devin — chứng minh bằng `node --test --test-name-pattern="CLI begin" tests/review-core.test.js` — đạt: 7/7 test, 24/12
- [x] AC-2: Codex và Antigravity vẫn thắng khi có `CLAUDECODE=1`; Devin giữ nguyên khi `CLAUDECODE=0`, không biến nào thì không có caller — cùng lệnh trên, chạy từ shell Claude Code — đạt: 7/7 test, 24/12
- [x] AC-3: các bộ test đi qua `begin` vẫn xanh — `node --test tests/review-core.test.js tests/follow.test.js` — đạt: 115/115 test, 24/12
- [x] AC-4: phiên tạo bằng `begin` thật từ shell Claude Code này, reviewer giả, HOME tạm, cho ra cặp Claude Code → Codex — chứng minh bằng `sides(state)` trả caller `claude`, worker `codex` — đạt: claude CC → codex CX, bản lưu history giữ caller, 24/12
### Review
Checkpoint: `/ponytail-review` → `/review-impl`
### Commit
`fix(review): a CLI begin from Claude Code records it as the caller`
## Completion Criteria
AC-1 đến AC-4 đạt trên cùng bản code sau lần sửa cuối; `/ponytail-review` đạt và `/review-impl` APPROVE trên toàn bộ thay đổi của nhánh; người dùng nghiệm thu ở Cổng C.
## Progress Log
- 2026-12-24: Decision: auto — Cổng A, một nhánh CLAUDECODE, reviewer đồng thuận vòng 1.
- 2026-12-24: review-plan-20261224-001 APPROVE sau 2 vòng: 1 issue đã sửa, 1 issue sửa một phần và bác phần còn lại.
- 2026-12-24: Decision: auto — Cổng B theo verdict của reviewer. Worker implement: tự implement (mặc định auto).
- 2026-12-24: Phase 1 — xong. Test mới đỏ trước (không caller; devin), rồi xanh. ponytail-review Ship sau 1 lượt; review-impl-20261224-001 APPROVE sau 2 vòng, 1 issue low đã sửa (cô lập biến môi trường ở hai test cũ). GitNexus không có trên máy: impact/detect_changes thay bằng grep nơi gọi cmdBegin và git diff.
- 2026-12-24: Accepted (user, 2026-12-24)
