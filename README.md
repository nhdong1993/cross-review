<h1 align="center"><b>cross-review</b></h1>

<p align="center"><a href="https://cross-review.tlelabs.com">cross-review.tlelabs.com</a> · <a href="https://www.npmjs.com/package/@tlelabs/cross-review">npm</a></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@tlelabs/cross-review"><img alt="npm version" src="https://img.shields.io/npm/v/@tlelabs/cross-review"></a>
  <a href="https://github.com/lploc94/cross-review/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/lploc94/cross-review/ci.yml?branch=main&label=CI"></a>
  <a href="https://github.com/lploc94/cross-review/actions/workflows/release.yml"><img alt="Release" src="https://img.shields.io/github/actions/workflow/status/lploc94/cross-review/release.yml?label=release"></a>
  <a href="https://www.npmjs.com/package/@tlelabs/cross-review"><img alt="Node.js version" src="https://img.shields.io/node/v/@tlelabs/cross-review"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/npm/l/@tlelabs/cross-review"></a>
</p>

Cross-model review skills for [Claude Code](https://docs.anthropic.com/en/docs/claude-code), [OpenAI Codex CLI](https://github.com/openai/codex), and [Antigravity CLI](https://antigravity.google/docs): the agent you work with orchestrates, and a second model reviews its plans, code and reasoning under a compiled 3-layer Principal Reviewer system prompt. The reviewer is the Codex CLI by default; Claude Code (`claude`) and Antigravity (`agy`) can review too. The runner drives each reviewer CLI through its own adapter (`scripts/lib/reviewers/`).

![A review session in the dashboard: the reviewer's rounds, the agent's replies, the issue ledger](docs/images/session.png)

Seven skills (Claude Code & Antigravity: `/name`, Codex: `$name`):
- `loop-plan` — write a phased, code-grounded implementation plan for large, multi-feature work
- `loop-implement` — execute an approved loop plan phase by phase with TDD, checkpoint reviews, and commits
- `review-plan` — debate implementation plans before coding
- `review-impl` — review uncommitted changes, unpushed commits, or a branch before commit/push/merge
- `review-think` — peer reasoning/debate on technical topics
- `review-pr` — review someone else's PR as a peer (correctness, description, merge readiness); your own PR goes through `review-impl`
- `delegate-impl` — hand one implementation task to another CLI: it **edits files** in the working directory you give it, reports what it changed, and answers your change requests. Give parallel tasks a git worktree each, check the real diff against the report, then run `review-impl` on the result

This project was called **codex-review** (`lploc94/codex_skill`, skills `codex-plan-review`, `codex-impl-review`, `codex-think-about`, `codex-commit-review`, `codex-pr-review`). Installing removes that pack's skills, runtime and MCP server registration. Finish any review that is still running before you update: sessions started under the old names cannot be resumed.

## Benchmark: which reviewer to pick

We gave the same 168 pull requests (144 with planted bugs, clean ones and decoys, plus 24 real bugs from open source) to Codex (`gpt-6-astra`), Claude Code (`claude-opus-5-5`) and Antigravity (`gemini-4-argon`), three runs each at effort `high`, all through `review-impl`, and graded every finding blind with a three-judge panel and an audit. The method was pre-registered. Full write-up: [cross-review.tlelabs.com/benchmark](https://cross-review.tlelabs.com/benchmark/); code, public tasks and report: [lploc94/cross-review-bench](https://github.com/lploc94/cross-review-bench).

- **Codex and Claude Code find the most bugs**: about 90% of the planted bug weight, with no significant gap between them.
- **Antigravity raises the fewest false alarms**: 87% of its findings were real, and it asked for changes on 5% of correct pull requests, against 21% for Claude Code and 48% for Codex. That gives it the best F1, but it misses more of the hard bugs.
- **Claude Code is the best all-rounder**: Codex-level detection, less than half of Codex's false alarms, and the fastest median run (141 s).
- **On real bugs Codex leads** (F1 0.58, Claude Code 0.53, Antigravity 0.45).
- **A second model did not fix more bugs**: when Claude Code or Codex fixed buggy pull requests, adding a reviewer did not raise the share fixed over the agent reviewing its own work.

Planted corpus (144 pull requests); brackets are 95% bootstrap intervals over tasks:

![F1, recall and precision by reviewer on the planted corpus](docs/images/benchmark/leaderboard.svg)

Detection against noise (the dotted curves are equal F1):

![Precision against recall for the three reviewers](docs/images/benchmark/tradeoff.svg)

False alarms: the share of correct pull requests (clean or decoy) on which the reviewer asked for changes over something that was not a bug:

![False alarms by reviewer](docs/images/benchmark/false-alarms.svg)

Recall by difficulty, from L1 (visible in the diff) to L4 (needs running the code):

![Recall by difficulty level](docs/images/benchmark/difficulty.svg)

Real defects nobody planted, confirmed by the audit (60 in all):

![Unplanted real defects found by each reviewer](docs/images/benchmark/unplanted.svg)

Real bugs from public repositories, fixed after every model's training cutoff (21 scored):

![F1, recall and precision on real bugs](docs/images/benchmark/real-bugs.svg)

The second round: does the reviewer accept a correct fix, catch a wrong one, and hold against a false rebuttal?

![Second-round behavior by scenario](docs/images/benchmark/second-round.svg)

Fix loops: share of bugs fixed when Claude Code or Codex fixes 40 buggy pull requests alone or with each reviewer:

![Share of bugs fixed with and without a reviewer](docs/images/benchmark/fix-loops.svg)

Median time per review run:

![Median time per review run](docs/images/benchmark/time.svg)

Pick Codex or Claude Code when a missed bug costs more than a false alarm, Antigravity when noise is the problem, and Claude Code for a balance of both. See [Choosing the reviewer](#choosing-the-reviewer-optional).

## Requirements

- Node.js >= 22 and npm
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code) CLI and/or [Codex CLI](https://github.com/openai/codex)
- At least one reviewer CLI in PATH, signed in:
  - `codex` ([Codex CLI](https://github.com/openai/codex), an OpenAI account or API key): the default reviewer
  - `claude` ([Claude Code](https://docs.anthropic.com/en/docs/claude-code))
  - `agy` ([Antigravity CLI](https://antigravity.google/docs))
  - `grok` (xAI's Grok Build CLI: `curl -fsSL https://x.ai/cli/install.sh | bash`), signed in with `grok login` or with `XAI_API_KEY` set (see [Choosing the reviewer](#choosing-the-reviewer-optional)); macOS and Linux only
- macOS, Linux or Windows. On Windows the reviewer CLIs may be `.exe` files or npm installs (`.cmd`), and the `cross-review` command works in PowerShell 7, cmd and Git Bash

## Install

```bash
npx @tlelabs/cross-review
```

From GitHub instead: `npx github:lploc94/cross-review`.

### What it does
1. Installs the skills for Claude Code into `~/.claude/skills/`, for Codex into `~/.agents/skills/`, and for Antigravity (`agy`) as the `cross-review` plugin into `~/.gemini/config/plugins/cross-review/` (including 6 skills, 4 reviewer agents `cross-reviewer-review-{impl,plan,pr,think}`, and enabling the plugin in `~/.gemini/config/config.json`)
2. Installs the shared runtime (runner, MCP server, `build-prompts.js`, compiled 3-layer reviewer prompts, and dependencies from the lock file) into `~/.claude/skills/cross-review/`
3. Renders each SKILL.md with the shared review protocol and the absolute runner path
4. Registers the `cross-review` MCP server with Claude Code (user scope), Codex, and Antigravity (`~/.gemini/config/mcp_config.json`)
5. Swaps directories atomically with rollback on failure; removes the old `codex-review` pack and this pack's copies in `~/.codex/skills`
6. Writes the `cross-review` command, a small script that runs the installed runner: `~/.local/bin/cross-review` on macOS and Linux; on Windows `cross-review.cmd`, `cross-review.ps1` and `cross-review` (for Git Bash) in npm's global folder (`npm prefix -g`, usually `%APPDATA%\npm`, which is on your `PATH`). A file of that name the installer did not write is left alone. When the folder is not on your `PATH`, the installer says so

Windows PowerShell 5.1 blocks `.ps1` files by default: type `cross-review.cmd` there, or allow local scripts with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`. PowerShell 7 runs them as they are.

### Verify
```bash
node ~/.claude/skills/cross-review/scripts/review-runner.js version   # 15
claude mcp get cross-review
codex mcp get cross-review
```

### Reinstall / Update
```bash
npx @tlelabs/cross-review@latest
```
Re-running is safe: the MCP registration is replaced, not duplicated.

### Automatic reviews (optional)
```bash
npx @tlelabs/cross-review --auto
```
Adds a block to `~/.claude/CLAUDE.md` and `~/.gemini/GEMINI.md` that has Claude Code and Antigravity use the `review-plan` skill after finishing any plan and the `review-impl` skill after finishing any implementation, without asking first. This applies to every plan and implementation, not only `loop-plan` and `loop-implement`. It skips trivial changes, reviews a loop skill already ran, and reviews you asked it to skip. The other skills are never run automatically. Idempotent — safe to re-run. Every install, with or without `--auto`, refreshes a block that is already there, including one written by the old codex-review pack.

## Usage

- `loop-plan` writes a `loop-plan/v1` plan with review checkpoints into `<repo>/.cross-review/plans/`; it is approved by `review-plan` or by you.
- `loop-implement` executes the approved plan, ticks each acceptance criterion it meets (`- [x]`), and runs `review-impl` at the plan's checkpoints.
- The review skills use the MCP tools `review_begin`, `review_wait`, `review_reply`, `review_end`. Without MCP, or in a mode that refuses the tools, they run the same verbs through the CLI: `node ~/.claude/skills/cross-review/scripts/review-runner.js begin|wait|reply|end`.
- Ask the agent for review statistics ("how many reviews this week, by reviewer?") and it calls the MCP tool `review_stats`: sessions, results, average rounds, issues and reviewer hours, grouped by skill, reviewer, model, effort, caller, workspace, state or day, and filtered by days, folder or skill. It counts the summaries in `~/.cross-review/history/` over every repository: the latest close of each session, so a session never closed is missing and a reopened one keeps its previous result. `active` lists the sessions open right now (running, waiting for the agent, or stopped and resumable), in the repositories those summaries name and their git worktrees; name a folder to look in a repository that has no summary yet. Titles are never returned. Worktrees in `<repo>/.claude/worktrees/` and `<repo>/.worktrees/` count as the repository; a worktree kept elsewhere counts as its own folder.
- Review sessions and plans live in `<repo>/.cross-review/`, which ignores itself in git. Plans stay out of git too unless you turn on **Plans in git** (below).

The reviewer runs with full access so it can run tests and network commands (`curl`, `npm view`, `git fetch`) to check its findings; its prompts forbid changing project files.

Decision points: every regex, parser, guard, allow/deny list, default, fallback, timeout, retry or numeric bound a change adds needs a grounded source (real samples, a cited specification, or an exhaustive test) and a check of what it misses and what legitimate input it blocks. The reviewer blocks approval on an ungrounded one and lists each in a `### Decision Ledger` table; a test that still passes with the fix disabled is a `high` finding.

### Choosing the reviewer (optional)

Codex reviews unless you choose another reviewer:
- for one review, name it when you ask ("review this with Claude Code"); the skill passes `reviewer` (`codex`, `claude`, `agy` or `grok`) to `review_begin`, and the session keeps it for every round;
- as a default, set `"reviewer"` in `~/.cross-review/config.json` or `<workspace>/.cross-review/config.json`, or pick it in the dashboard's Settings.

Each reviewer keeps its own model and effort under `reviewers.<name>`, so switching reviewers never hands one CLI another's model:

```json
{
  "reviewer": "claude",
  "reviewers": {
    "codex": { "model": "<codex model>", "effort": "high" },
    "claude": { "model": "opus", "effort": "max", "skills": { "review-pr": { "effort": "high" } } },
    "agy": { "model": "<agy model family>", "effort": "low" },
    "grok": { "model": "<grok model>", "effort": "high" }
  }
}
```

- **Codex**: the models `codex debug models` lists; effort as Codex names it.
- **Claude Code**: the aliases (`opus`, `sonnet`, …) or a full model name; effort `low`, `medium`, `high`, `xhigh` or `max`.
- **Antigravity**: `agy models` lists one model per effort (`<family>-low`, `<family>-high`, …). Pick the family and an effort, and the runner passes both to agy (`--model <family> --effort <level>`); a model listed without levels takes no effort. A level the family lacks fails before the review starts.
- **Grok Build**: the models `grok models` lists, or any other model name (Other… in Settings; a custom model whose name has spaces cannot be saved in a settings file, so name it per review); pick one, because with an API key Grok's own default may be a model that does not reason. Effort levels depend on the model: Grok ignores the effort for a model that has none, and a wrong level or model name stops the turn with Grok's message. With an API key, `XAI_API_KEY` must be in the environment of the process that starts the review (the MCP server your agent runs, or the shell for the CLI); the runner passes its own environment on and stores no key. Every turn is billed to that key. Settings shows no sign-in state for Grok. Grok writes a command to its log when the command ends, so live activity shows it then, not when it starts. Reviews with Grok do not run on Windows yet: the reviewer prompt goes on the command line, which Windows limits to 32,767 characters.

`model`, `effort` and `skills` at the top of a file are the older form of `reviewers.codex` and are still read that way; the dashboard saves them under `reviewers.codex`.

A reviewer never starts a review of its own: the runner marks the reviewer's environment (`CROSS_REVIEW_REVIEWER`), and a `begin` inside it fails with `NESTED_REVIEW`. This matters most when Claude Code reviews, since the cross-review skills are installed for it too.

### Choose a model (optional)

Name a model or effort when you ask for a review (or in a plan's review checkpoint). The skill passes it to `review_begin`; the runner stores it and reuses it for every later round. Without one, the runner applies the dashboard settings (below) for the chosen reviewer, else the reviewer CLI's default model and effort `high`.

## Dashboard

```bash
cross-review dashboard                             # the command the installer writes (~/.local/bin, or npm's folder on Windows)
npx @tlelabs/cross-review dashboard               # without installing
```

![Sessions: reviews in progress and the history](docs/images/sessions.png)

| Plans: a plan's progress | Settings |
| --- | --- |
| ![A plan's phases, criteria and progress log](docs/images/plan.png) | ![Reviewer, model and effort per level and per skill](docs/images/settings.png) |

Starts a local web page and opens it in your browser. It lists the review sessions and plans in the folder you start it from and up to 3 levels below. Options: `--root <dir>` scans another folder, `--port <n>` picks the port (default: a random free one), `--no-open` only prints the link, `--idle-exit <s>` stops the server after that many seconds with no page open, `--keep-token` reuses a token across starts.

With `--keep-token`, the token stays in `~/.cross-review/dashboard-token` (0600 on POSIX), so a tab open before a restart keeps working when the dashboard comes back on the same address and the browser still has its cookie. Use `--port` to keep the address the same. A leaked link, log line or cookie stays valid across restarts; browsers send the cookie to every server on `127.0.0.1`, whatever the port. To rotate it, stop the dashboard, delete the file and start again; deleting it alone does not change a running dashboard. A damaged or unreadable file stops the start, with no repair or fallback token. After you quit the browser, open the printed link again.

- **Sessions**: reviews in progress (reviewer working, waiting for the agent, stopped) update live; History lists the finished ones with filters, the latest to finish first. A review left waiting for the agent, or stopped, for over an hour moves to History (`no reply` or `stopped`) and comes back when the agent resumes it. A session's page shows the conversation round by round, the issue ledger, and what the reviewer is doing right now. The dashboard only reads sessions; it never starts, stops or answers one. Each `end` also saves a one-line summary of that close (title, result, rounds, issues, reviewer, model, times and the workspace path) to `~/.cross-review/history/`, so a session whose folder is gone, such as one in a removed worktree, stays in History as a row marked *summary only* that has no page to open. It shows the last `end` only, and only for workspaces under the dashboard's root or a folder it follows. Delete `~/.cross-review/history` to clear these summaries. A summary rewritten in the same millisecond as the dashboard last read the folder appears after the next change or a restart.
- **Plans**: every plan in `.cross-review/plans/` with its state (draft, in review, ready, phase N of M, done) and progress, live. A plan's page has two tabs: **Progress** (phases, their criteria, checkpoints, commits, the progress log) and **Plan** (the whole file with its contents). Another `.md` file in that folder shows as a plain document. Plans elsewhere in the repository are not shown.
- **Settings**: the reviewer, and each reviewer's model and effort, that a review uses when you do not name them, saved as you change them, globally (`~/.cross-review/config.json`) or for one workspace (`<workspace>/.cross-review/config.json`, ignored by git), with overrides per skill. **Model and effort for** picks which reviewer's values the form shows. First match wins: what you tell the agent in chat · workspace, this skill · workspace · global, this skill · global · the reviewer's default model and effort `high`. Model lists come from `codex debug models` and `agy models` (kept in `~/.cross-review/models.json` and `models-agy.json`, so Settings opens at once while it asks again); Claude Code shows its aliases, and **Other…** takes a full model name.
- **Follow reviews**: when on, every review that starts opens its page in your browser, starting the dashboard if it is not running; that dashboard closes itself after 30 minutes with no page open. When off, a review that starts or gets a reply while the dashboard runs still shows up in it, also from a folder outside the scan (deeper, or hidden like `.claude/worktrees/`); no page opens.
- **Follow plans**: when on, each plan `loop-plan` finishes opens on its Plan tab the same way, so you can read it before you approve it.
- **Plans in git**: off by default. On adds an exception for `plans/` to `.cross-review/.gitignore`, so `loop-implement` commits the plan with each phase; sessions and settings stay out of git. A root `.gitignore` that ignores `.cross-review/` itself overrides that exception: change it to `.cross-review/*` and add `!.cross-review/plans/` (the dashboard and `loop-plan` warn when this happens). Turning it off later does not remove plans already committed: run `git rm --cached` on them.
- **Check for updates**: off by default. When on, the dashboard reads the latest version on npm when it starts (at most every 3 days) and every 6 hours while it runs, and the footer says when a newer one is out; **Check now** asks at any time. Nothing about you or your sessions is sent.
- **Avatars**: pick an image for you, the reviewer and each agent (PNG, JPEG, WebP or GIF, up to 1 MB). Images stay in `~/.cross-review/avatars/`.
- **Tests** (a tab of its own, shown only where the `test-slot` queue from agent-rules is set up, that is `~/.agents/run/test-slot.d` exists): the heavy test or build that holds the machine's one test slot, and the runs waiting for it, live. Each row shows a fixed task label (`cargo test`, `vitest`, `pytest`, … or `custom`), the repo and worktree, and for the running one the program and script it is in (`node ./stage.mjs`); never the command's arguments, which can hold credentials. **Waited** stops when a run gets the slot; **Running** counts from then. Read-only: it never starts, stops or kills a run.
  When agent-rules' resource observer is loaded (`bin/test-slot-usage`, a launchd agent; setup in the agent-rules README), the tab also shows what it measured, and only shows it: the dashboard measures and decides nothing itself. For the running task: CPU in cores and memory now and at its peak (memory is the physical footprint, compressed and swapped pages included; "at least" marks a figure that could only be read in part, "partial" a run the observer did not watch whole). For each waiting task: what the same command needed before (`≈ 0.6 GB · 2.0 cores · 0:40 (5 runs)`), "not measured yet" until that exact command has three complete runs, or "over its budget" after it exceeded its estimate. Above the table: the machine's memory headroom estimate, memory pressure, idle cores, swap-out rate, and VM processes as one figure for all VM work on the machine. Below it: the recent runs with their wait, duration, peaks and exit status. The oldest waiting task also shows an observation: **resource checks passed (if both repos were eligible)** or what it would wait for (memory, CPU, swapping, …). It means only that the machine had room for it beside the running task at that moment; nothing is admitted, the queue still runs one task at a time, and whether those two repositories may run together is not known. Without the observer the tab says so and shows the queue as before.
- **Testing** (global Settings, same condition): the queue's defaults for the next runs on this computer: workers per run, how long a run waits for the slot, and how long a cancelled run gets before it is killed; Parallel slots; and the light limits, below which the observer counts a measured command as light (memory budget, default 1536 MB, from 513; CPU, default 3 cores, from 3; the observer re-reads them within seconds). Saved one field at a time to `~/.agents/test-slot.conf`; a `TEST_SLOT_*` variable set for a run still wins for workers, wait and kill grace, never for Parallel slots or the light limits. `CROSS_REVIEW_AGENTS_DIR` points the dashboard at another agent-rules folder.

The server listens on `127.0.0.1` only. The link it prints carries a token (new at every start unless `--keep-token`) that every request needs, so other web pages cannot read your sessions or change settings.

## License

MIT
