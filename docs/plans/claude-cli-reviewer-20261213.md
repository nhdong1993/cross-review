# Reviewer mới `claude-cli`: Claude CLI với token Keychain

## Plan schema
loop-plan/v1

## Target
Dùng cho cả review lẫn implement (`delegate-impl`). Thêm một lựa chọn reviewer mới, `claude-cli` (nhãn "Claude CLI"), **bên cạnh** `codex`, `claude`, `agy`, `grok`. Reviewer này chạy cùng CLI `claude` như reviewer `claude`, nhưng dùng tài khoản mà `claude` ở terminal đang dùng: token OAuth trong macOS Keychain, item `claude-oauth-token`, account `$USER` (đúng cách `~/.zshrc` export `CLAUDE_CODE_OAUTH_TOKEN`). Reviewer `claude` giữ nguyên.

## Hướng làm đã duyệt
Người dùng chốt ngày 12/12/2026, qua AskUserQuestion và tin nhắn: "là thêm 1 option mới", "chứ không phải replace option cũ", cách lấy là "Token Keychain", tên là `claude-cli`, "thêm cho implement luôn". Bằng chứng:
- Runner chuyển nguyên env của tiến trình gọi cho reviewer (`review-runner.js` `launchReviewer`, `env: { ...process.env, CROSS_REVIEW_REVIEWER }`).
- Env của app Claude Code (và MCP server do app mở) không có `CLAUDE_CODE_OAUTH_TOKEN` và không nạp `~/.zshrc`, nên `claude -p` chạy bằng `/login` (`authMethod: claude.ai`). Có token Keychain thì `claude auth status` cho `authMethod: oauth_token`, tức tài khoản khác.

Thang thay đổi nhỏ nhất: (1) cần có, người dùng yêu cầu; (2) adapter `claude.js` đã có đủ dòng lệnh, đọc log, nhận diện tiến trình, danh sách model, nên `claude-cli.js` dùng `export * from "./claude.js"` và chỉ ghi đè `name`, `label`, `cliInfo`, cộng hook tùy chọn mới `launchEnv`; registry, MCP enum, config và dashboard đều đi theo `REVIEWER_NAMES`; (3) đọc Keychain bằng lệnh `security` của macOS; (6) code mới tối thiểu.

## Phạm vi
- **`lib/reviewers/claude-cli.js`** (mới): `export * from "./claude.js"`; `name = "claude-cli"`, `label = "Claude CLI"`.
  - `launchEnv(env, { platform = process.platform, user = os.userInfo().username } = {})` trả **env mới** (không sửa env truyền vào): `CLAUDE_CODE_OAUTH_TOKEN = <token>`; bỏ các biến chọn nguồn xác thực khác, để env giống terminal của người dùng (`~/.zshrc` unset `ANTHROPIC_BASE_URL ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN`): `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_SIMPLE` (bare mode không đọc OAuth token), và sáu công tắc provider đã liệt kê rõ: `CLAUDE_CODE_USE_BEDROCK`, `_VERTEX`, `_FOUNDRY`, `_ANTHROPIC_AWS`, `_ANTHROPIC_GOOGLE_CLOUD`, `_MANTLE` (không dùng wildcard, vì `CLAUDE_CODE_USE_POWERSHELL_TOOL` không liên quan xác thực); các biến khác giữ nguyên.
  - Đọc token: `execFileSync("security", ["find-generic-password", "-s", "claude-oauth-token", "-a", user, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10000 })`, rồi trim. stdout và stderr đều bắt lại, không đi ra stderr của runner. `platform !== "darwin"`, lệnh lỗi/hết giờ, hoặc token rỗng → throw `Error` với thông báo cố định (vd. `Claude CLI reviewer: cannot read Keychain item "claude-oauth-token" for <user> (exit N | timed out | empty)`), không kèm stdout/stderr của `security`. Không quay về `/login`.
  - `cliInfo()` (dashboard): version như `claude` (async `execFile`, timeout 5 s); `loggedIn: null` (không khẳng định đã đăng nhập) và `keychain`: `true` khi lệnh thành công, `false` **chỉ** khi `security` thoát 44 (item không có), `null` khi lệnh lỗi khác/hết giờ/không chạy được (dashboard khi đó chỉ hiện version). Lệnh dò thuộc tính dùng theo đúng argv `["find-generic-password", "-s", "claude-oauth-token", "-a", <user>]` (không `-w`, không `-g`: chỉ đọc thuộc tính, không đọc secret), async, timeout 5 s; không phải macOS → `keychain: false` mà không chạy lệnh nào. Dashboard vì vậy không bao giờ đọc token và không chặn event loop.
  - `ui/app.js` `cliLine`: khi `cli.keychain` là boolean thì nối `, Keychain item found` / `, Keychain item not found` (không nói "signed in"); các reviewer khác giữ nguyên cách hiển thị.
- **`lib/reviewers/index.js`**: đăng ký `"claude-cli"` (cuối danh sách); comment hợp đồng nêu hook `launchEnv(env)`.
- **`review-runner.js`**: lệnh `start` và `resume` theo thứ tự: kiểm `isAvailable()` → **đọc hết prompt từ stdin vào bộ nhớ** (để tiến trình cha không bị `EPIPE` khi lệnh thoát sớm) → dựng env của reviewer → rồi mới ghi `prompt.txt`, lưu trữ artifact vòng trước, mở `output.jsonl`. Env: `env = { ...(reviewer.launchEnv ? reviewer.launchEnv(process.env) : process.env), CROSS_REVIEW_REVIEWER: reviewer.name }`. Lỗi → `LAUNCH_FAILED`, session để nguyên như trước lệnh (vòng trước, transcript, thread id, số vòng). `launchReviewer` nhận `env` qua tham số tùy chọn thay vì tự dựng. Mỗi lượt đọc lại token.
- **Dashboard**: nhãn `"claude-cli": "Claude CLI"` (`ui/settings.js` `REVIEWERS`), chữ chip `"claude-cli": "CL"` (`ui/app.js` `REVIEWER_LETTERS`), màu `.chip.k-claude-cli` (`ui/app.css`). `CALLER_FAMILY` không đổi.
- **Mô tả cho orchestrator**: `shared/protocol/core.md` và `skills/delegate-impl/SKILL.md`, dòng liệt kê `reviewer`, thêm `` `claude-cli` for the Claude CLI with its Keychain login``.
- **`CLAUDE.md`**: Requirements, Reviewer adapters (hook `launchEnv`), Breaking Changes mục unreleased.

## Ngoài phạm vi
- Đổi reviewer `claude` hiện có.
- Keychain/credential store của Windows và Linux.
- Mô tả frontmatter của các review skill ("Claude Code ... on request"): giữ nguyên.
- `apiKeyHelper` hoặc `env` trong file settings của Claude: áp dụng như nhau cho `claude` ở terminal, nên reviewer cũng theo đúng như vậy (mục tiêu là "giống terminal"). Hiện `~/.claude/settings.json` không có hai mục này (đã kiểm ngày 12/12).

## Cố ý không làm
- Tên item Keychain và account cố định (`claude-oauth-token`, user hệ thống), khớp `~/.zshrc`. `shortcut: item Keychain cố định claude-oauth-token, thêm setting khi có người lưu token dưới tên khác.`
- Không cache token: mỗi lượt đọc lại.
- Dashboard không xác minh token còn hạn hay đúng tài khoản; nó chỉ báo item có tồn tại.
- `matchesCmdline` dùng chung với `claude`: cả hai chạy cùng chương trình `claude -p … stream-json`.

## Tệp và symbol
- `skill-packs/cross-review/scripts/lib/reviewers/claude-cli.js` (mới)
- `skill-packs/cross-review/scripts/lib/reviewers/index.js` · `REVIEWERS`
- `skill-packs/cross-review/scripts/review-runner.js` · `launchReviewer`, các lệnh `start`, `resume`
- `skill-packs/cross-review/scripts/lib/dashboard/ui/settings.js` · `REVIEWERS`; `ui/app.js` · `REVIEWER_LETTERS`, `cliLine`; `ui/app.css` · `.chip.k-*`
- `skill-packs/cross-review/shared/protocol/core.md`, `skill-packs/cross-review/skills/delegate-impl/SKILL.md`
- Test: `tests/helpers/fake-claude.js` (ghi `oauth: <sha256 của token> | null` và có hay không các biến bị bỏ; không ghi giá trị token), `tests/helpers/fake-security.js` (mới: in giá trị trong tệp `FAKE_SECURITY_TOKEN_FILE`, hoặc thoát 44 kèm một chuỗi bí mật giả ra stderr khi tệp không có; ghi số lần gọi; chỉ trả thuộc tính khi không có `-w`), `tests/reviewer-claude-cli.test.js` (mới), `tests/review-core.test.js`, `tests/mcp-server.test.js`, `tests/config.test.js`, `tests/dashboard-server.test.js`, `tests/skill-templates.test.js`, `tests/dashboard-ui.mjs`, `tests/dashboard-chips.mjs`
- `CLAUDE.md`

## Thay đổi dữ liệu
N/A. Session lưu `reviewer: "claude-cli"`; pack cũ không đọc được tên này (như mọi reviewer mới trước đây).

## Phân công song song
Làm tuần tự trong phiên này.

## Kiểm thử và kiểm chứng
Điều kiện trước: `npm ci --prefix skill-packs/cross-review` trong worktree (MCP SDK cho test). Test nặng chạy qua `~/.agents/bin/test-slot`.

- **Không đọc secret thật trong test.** Test của `claude-cli` đặt `security` giả đầu PATH; fake ghi argv mỗi lần gọi và **từ chối** (thoát 2) lệnh dò thuộc tính nếu có `-w` hoặc `-g`. Test `cliInfo` so khớp argv chính xác. Các test khởi động dashboard mà không truyền catalog vẫn có thể gọi `security` thật để **dò thuộc tính** (biết item có tồn tại không, không đọc secret); test không bảo đảm "không chạm Keychain", chỉ bảo đảm "không đọc secret".
- **Nền tảng.** Unit test `launchEnv` với `platform` `"linux"`/`"win32"` chạy ở mọi OS (throw, `security` giả không được gọi). Các ca đọc token (thành công, rỗng, khoảng trắng, lỗi) cần `security` giả chạy thẳng được, nên `skip` trên win32 (`.cmd` shim không chạy được qua `execFileSync` không shell); mỗi ca kiểm fake **đã chạy** (log argv) và lỗi đúng loại (`empty`, `exit 44`), cùng một ca thành công làm đối chứng. Test tích hợp gọi runner thật (review-core, mcp-server) chỉ chạy trên darwin. Bằng chứng tích hợp chỉ có trên macOS, và được ghi rõ như vậy.

## Rollback
Revert commit. Trước khi về pack cũ, đổi `"reviewer": "claude-cli"` và xóa `reviewers["claude-cli"]` trong mọi `config.json`.

## Tài liệu chức năng
N/A: repo không có `docs/chuc-nang/`; `CLAUDE.md` là tài liệu kiến trúc và được cập nhật.

## Global Gates
- `~/.agents/bin/test-slot sh -c 'node test-default-timeout.js && node test-stall-recovery.js && node test-timeout-resume.js && node --test "tests/*.test.js"'` → 0 fail.
- `node tests/dashboard-ui.mjs` và `node tests/dashboard-chips.mjs` → exit 0.
- Install check với HOME tạm (Development Commands của `CLAUDE.md`) → exit 0.

## Review checkpoint
`/ponytail-review` (tới khi đạt) → `/review-impl`. Trọng tâm: token không lọt ra log, state, `error.log`, stderr hay thông báo lỗi; lỗi Keychain không làm hỏng session; không âm thầm quay về `/login`; reviewer `claude` không đổi hành vi.

## Plan Review
APPROVE (review-plan review-plan-20261212-001, 2026-12-12)

## Phase 1: Reviewer claude-cli
### Goal
`reviewer: "claude-cli"` chạy Claude CLI bằng token Keychain ở mọi lượt, cho review và delegate-impl; `claude` giữ nguyên.
### Các bước
1. Test đỏ: fake `security`, unit test `claude-cli`, round trip review-core, lỗi khi resume, MCP delegate hai vòng, sửa các test danh sách và test dashboard.
2. `claude-cli.js`, đăng ký trong `index.js`, dựng env sớm trong `start`/`resume`.
3. Dashboard: nhãn, chữ chip, màu.
4. core.md, delegate-impl SKILL.md, `CLAUDE.md`.
5. Global Gates, kiểm tay với Keychain thật.
### Acceptance criteria
- [x] AC-1: `REVIEWER_NAMES` là `codex, claude, agy, grok, claude-cli`; schema MCP của `review_begin` và `delegate_begin` nhận `claude-cli`; config nhận `reviewer: "claude-cli"` và `reviewers["claude-cli"]` — chứng minh bằng `node --test tests/mcp-server.test.js tests/config.test.js` — đạt: mcp-server 10/10, config 11/11, 12/12
- [x] AC-2: round trip review `claude-cli` (begin → wait → reply → wait → end) với env có sẵn **mọi** biến bị bỏ (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_SIMPLE`, `CLAUDE_CODE_USE_BEDROCK`, `_VERTEX`, `_FOUNDRY`, `_ANTHROPIC_AWS`, `_ANTHROPIC_GOOGLE_CLOUD`, `_MANTLE`) và biến đối chứng `CLAUDE_CODE_USE_POWERSHELL_TOOL=1` (phải còn nguyên) và token Keychain giả đổi A → B giữa hai vòng: lượt 1 nhận hash(A), lượt 2 nhận hash(B), không lượt nào có các biến bị bỏ, biến khác còn nguyên, `process.env` của cha không đổi, `CROSS_REVIEW_REVIEWER=claude-cli`, `state.reviewer = "claude-cli"`, full-access — chứng minh bằng `node --test --test-name-pattern "claude-cli" tests/review-core.test.js` — đạt: review-core claude-cli round trip, 12/12
- [x] AC-2b: qua MCP `delegate_begin {reviewer: "claude-cli"}` → `review_wait` → `delegate_reply` → `review_wait` → `review_end`: prompt implementer, `--dangerously-skip-permissions`, lượt 2 `--resume` cùng thread, token đổi theo Keychain — chứng minh bằng `node --test --test-name-pattern "claude-cli" tests/mcp-server.test.js` — đạt: mcp-server delegate claude-cli, 12/12
- [x] AC-3: Keychain lỗi (thoát 44, stderr chứa bí mật giả) → `begin` trả `LAUNCH_FAILED` có cấu trúc (cả với prompt 1 MiB, không `EPIPE`), `claude` không được gọi; sau vòng 1 thành công, `reply` (prompt 1 MiB) gặp Keychain lỗi → `LAUNCH_FAILED`, session để nguyên (round, thread id, `output.jsonl`, `final.txt`, `review.md`, bản lưu vòng 1 giữ nguyên byte); khôi phục token → `reply` chạy được vòng 2; chuỗi bí mật giả không có trong kết quả lỗi, stderr bắt được hay bất kỳ tệp nào của session — chứng minh bằng `node --test --test-name-pattern "claude-cli" tests/review-core.test.js` — đạt: review-core; đỏ với runner cũ và khi dựng env trước stdin, 12/12
- [x] AC-4: reviewer `claude` không đọc Keychain (`security` giả không được gọi) và không sửa env xác thực: env giống app (không có token) → con không có token; env giống terminal (có token giả trong `CLAUDE_CODE_OAUTH_TOKEN`) → con nhận đúng token đó; các test `claude` hiện có vẫn xanh — chứng minh bằng `node --test --test-name-pattern "claude" tests/review-core.test.js` — đạt: review-core 6/6 test claude, 12/12
- [x] AC-5: `launchEnv` với `platform` `"linux"`/`"win32"` → throw, không gọi `security`; token rỗng hoặc chỉ khoảng trắng → throw lỗi `empty` sau khi fake đã chạy, token hợp lệ → thành công (non-win32); `cliInfo` gọi `security` đúng argv thuộc tính (không `-w`/`-g`), trả `loggedIn: null` và `keychain` = `true` (thoát 0) / `false` (thoát 44) / `null` (thoát khác hoặc `security` không chạy được) — chứng minh bằng `node --test tests/reviewer-claude-cli.test.js` — đạt: reviewer-claude-cli 5/5, 12/12
- [x] AC-6: dashboard: Settings có 5 reviewer kèm nhãn "Claude CLI"; session `claude-cli` hiện chip `CL`, family `claude-cli`, tooltip "Claude CLI"; 5 màu chip worker khác nhau; dòng CLI của Claude CLI ghi "Keychain item found"/"Keychain item not found" (không có "signed in"), các reviewer khác giữ chữ cũ — chứng minh bằng `node tests/dashboard-ui.mjs`, `node tests/dashboard-chips.mjs`, `node --test tests/dashboard-server.test.js` — đạt: dashboard-ui ok, dashboard-chips ok, dashboard-server xanh, 12/12
- [x] AC-7: Global Gates xanh — chứng minh bằng các lệnh ở mục Global Gates — đạt: 477 pass, 0 fail, 5 skip; install-check ok, 12/12
- [x] AC-8: Keychain thật: `claude auth status` chạy với env do `launchEnv(process.env)` dựng cho `authMethod: "oauth_token"`; và `begin --reviewer claude-cli` qua runner của worktree, với một input review-think nhỏ, chạy hết một lượt và kết thúc bằng `end` — chứng minh bằng lệnh kiểm tay — đạt: authMethod oauth_token (claude: claude.ai); một lượt review-think thật completed, token không có trong 11 tệp session, 12/12
### Review
Checkpoint: `/ponytail-review` → `/review-impl`
### Commit
`feat(reviewers): claude-cli, the Claude CLI reviewer with the Keychain OAuth token`

## Progress Log
- 2026-12-12: Worktree `.claude/worktrees/claude-reviewer-keychain-token`, nhánh `worktree-claude-reviewer-keychain-token`, đặt lại về `main` 69dadf7 (EnterWorktree đã tạo từ origin/main 8e71a12).
- 2026-12-12: Decision: user — reviewer mới `claude-cli` bên cạnh `claude` (không thay thế), lấy token Keychain `claude-oauth-token`; "thêm cho implement luôn" (AC-2b).
- 2026-12-12: Decision: auto — chế độ đủ (skill quy-trinh-task-auto bắt buộc đủ). `/review-think` bỏ qua: người dùng tự chọn hướng giữa các phương án qua AskUserQuestion; `/review-plan` vẫn chạy.
- 2026-12-12: review-plan vòng 1 REVISE, 8 issue: sửa plan cho ISSUE-1, 3, 4, 5, 6, 7; ISSUE-2 và 8 sửa một phần (lý do ở phần trả lời reviewer).
- 2026-12-12: review-plan vòng 2 REVISE: reviewer chấp nhận các phần đã bác của ISSUE-2/8. Sửa ISSUE-2 (bỏ mọi `CLAUDE_CODE_USE_*` và `CLAUDE_CODE_SIMPLE`), 4 (argv chính xác, fake từ chối `-w`/`-g`), 7 (ca đọc token skip trên win32, kiểm fake đã chạy), 9 (đọc stdin trước khi dựng env), 10 (dashboard ghi "Keychain item found", `loggedIn: null`).
- 2026-12-12: review-plan vòng 3 REVISE: ISSUE-11 (danh sách provider tường minh, đối chứng `CLAUDE_CODE_USE_POWERSHELL_TOOL`), ISSUE-12 (`keychain: null` khi dò thất bại, `false` chỉ khi thoát 44).
- 2026-12-12: review-plan vòng 4 APPROVE (4 vòng, 12 issue: 10 sửa hết, 2 sửa một phần và reviewer chấp nhận phần đã bác).
- 2026-12-12: Decision: auto — Cổng B tự chốt sau APPROVE của review-plan, không chạm điểm quan trọng. Worker implement: tự implement (mặc định auto).
- 2026-12-12: Phase 1 — implement xong: `claude-cli.js`, hook `launchEnv` trong runner (sau stdin, trước khi ghi session), dashboard (nhãn, chip CL, Keychain item found/not found), core.md, delegate-impl SKILL.md, CLAUDE.md. Test đỏ đã thấy: registry thiếu `claude-cli`; runner cũ (không token); dựng env trước stdin (EPIPE với prompt 1 MiB). Global Gates: 477 pass/0 fail/5 skip, dashboard-ui ok, dashboard-chips ok, install-check ok. Kiểm tay: `oauth_token`, một lượt review-think thật hoàn tất. GitNexus: không có công cụ trong phiên này, không chạy impact/detect_changes.
- 2026-12-12: Tài liệu chức năng: không cần (repo không có docs/chuc-nang; CLAUDE.md đã cập nhật).
- 2026-12-12: Tài nguyên test do task tạo: thư mục scratchpad `e2e` (session review-think-20261212-001 thật), tạm, ngoài repo.
- 2026-12-12: review-impl vòng 1 REVISE, 10 issue. Sửa: ISSUE-1 (từ chối khi NODE_DEBUG=child_process), 2 (cmdResume kiểm lại round/ended_at/số round sau bước đọc Keychain → `SESSION_CHANGED`), 4–7 (test stderr thô của runner, snapshot đầy đủ, nền chip khác trong suốt, fake claude dùng danh sách 10 biến độc lập), 8 (cliInfo lỗi version → null), 9 (signal ≠ timeout). Kiểm đỏ bằng mutation cho từng bản sửa. Bộ đầy đủ: 483 pass, 0 fail, 5 skip.
- 2026-12-12: Decision: auto — ISSUE-3 (EPIPE khi thiếu CLI, lỗi có sẵn ở mọi reviewer) sửa tập trung bằng một dòng `child.stdin.on("error")` trong `review-core.js` `runRunner`; nội bộ, đảo ngược được, không đổi hợp đồng. Mã lỗi mới `SESSION_CHANGED` chỉ xuất hiện ở đường `claude-cli` mới.
- 2026-12-12: ISSUE-10 (GitNexus impact): ngoại lệ — repo không có index `.gitnexus` và phiên không có công cụ GitNexus. Đã tự dò nơi gọi: `launchReviewer` có 2 nơi gọi (cmdStart, cmdResume), `cliLine` có 1 (renderSettings), `runRunner` dùng chung cho mọi verb.
- 2026-12-12: review-impl vòng 2 REVISE: ISSUE-1/2 (lộ token kế thừa khi NODE_DEBUG; khóa nguyên tử cho mỗi session) bị bác vì là hành vi có sẵn ở HEAD với mọi reviewer, reviewer chấp nhận ở vòng 3. ISSUE-11 (nuốt lỗi stdin) sửa ở vòng 2 và 3: `readStdinSync` ném `STDIN_READ_FAILED` khi đọc lỗi giữa chừng (EOF/EBADF và EAGAIN lúc chưa có dữ liệu vẫn tính là không có input như trước), `start`/`resume` trả lỗi JSON trước khi động vào session; `runRunner` coi runner thoát 0 mà chưa đọc hết input là thất bại. Test lỗi EIO cho 72 KiB, 1 MiB và lượt resume trên session đã finalize; kiểm đỏ bằng mutation. Bộ đầy đủ: 485 pass, 0 fail, 5 skip.
- 2026-12-12: review-impl vòng 4 REVISE (EBADF giữa chừng; render/finalize ném lỗi chưa bắt), sửa và kiểm đỏ bằng mutation; vòng 5 APPROVE (session review-impl-20261212-001, 5 vòng, 12 issue: 10 sửa hết, 2 bác và được reviewer chấp nhận). Bộ đầy đủ cuối: 486 pass, 0 fail, 5 skip.
- 2026-12-12: /review-impl lần 2 (người dùng gọi): session review-impl-20261212-002 — vòng 1 REVISE (1 issue: stdin tới trễ làm resume dùng lại prompt.txt cũ), sửa bằng kích thước kỳ vọng `CROSS_REVIEW_STDIN_BYTES` từ runRunner (runner xóa khỏi env ngay), 3 test mới, kiểm đỏ bằng mutation; vòng 2 APPROVE. Bộ đầy đủ: 489 pass, 0 fail, 5 skip.
- 2026-12-13: Accepted (user, 2026-12-13).
