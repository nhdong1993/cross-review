# CLAUDE.md

This repository provides a single-command installer (`npx @tlelabs/cross-review`, npm package `@tlelabs/cross-review`) that installs the `cross-review` skill pack for Claude Code (`~/.claude/skills/`), Codex (`~/.agents/skills/`), and Antigravity (`~/.gemini/config/plugins/cross-review/`), and registers its MCP server with all three clients.

## Project Overview

`cross-review` provides seven skills: four review skills, where a second model (the reviewer: Codex CLI by default, or Claude Code, Antigravity or Grok Build) reviews the orchestrator's work under a compiled 3-layer Principal Reviewer system prompt; one implementation skill, where that second CLI does the work instead and edits the working directory under a 2-layer Delegated Implementer prompt; and two plain planning/execution skills (Claude Code & Antigravity: `/name`, Codex: `$name`):
- `loop-plan` — write a phased, code-grounded implementation plan (`loop-plan/v1`) into `<workspace>/.cross-review/plans/`
- `loop-implement` — execute an approved loop plan phase by phase with TDD, checkpoint reviews, and commits
- `review-plan` — debate plans before implementation
- `review-impl` — review uncommitted changes, unpushed commits, or a branch before commit/push/merge
- `review-think` — peer reasoning/debate on technical topics
- `review-pr` — review someone else's PR as a peer (correctness, description, merge readiness); your own PR goes through `review-impl`
- `delegate-impl` — hand one implementation task to another CLI, which edits files and reports back (`delegate_begin`/`delegate_reply`); the orchestrator checks the diff against the report and then reviews it with `review-impl`

The project was called `codex-review` (repo `lploc94/codex_skill`, skills `codex-*-review`, `codex-think-about`); the installer removes that pack's skills, runtime and MCP registration.

## Distribution Model

- Single command install: `npx @tlelabs/cross-review` (npm); `npx github:lploc94/cross-review` installs the default branch
- One version number: `package.json` `version` equals `skill-packs/cross-review/manifest.json` `version` (a test checks it); `files` leaves out `skill-packs/cross-review/node_modules`
- Installs to `~/.claude/skills/` (skills + shared runtime in `cross-review/`), `~/.agents/skills/` (Codex copies), and `~/.gemini/config/plugins/cross-review/` (Antigravity plugin: `plugin.json`, 6 skills, 4 reviewer agents `cross-reviewer-review-{impl,plan,pr,think}.md`, enabled in `~/.gemini/config/config.json`)
- Runtime dependencies (`@modelcontextprotocol/sdk`, `zod`) are installed with `npm ci --omit=dev` from the committed lock file into `~/.claude/skills/cross-review/node_modules`
- Removes this pack's old copies from Codex's deprecated `$CODEX_HOME/skills`; foreign skills there are left in place

## Requirements

- Node.js >= 22 and npm
- Claude Code CLI, Codex CLI, and/or Antigravity CLI (`agy`)
- At least one reviewer CLI in PATH: `codex` (the default reviewer), `claude`, `agy` (Antigravity) or `grok` (Grok Build, xAI); reviewer `claude-cli` runs `claude` with the macOS Keychain item `claude-oauth-token`
- Windows: the reviewer CLIs as an `.exe` or an npm `.cmd` shim; the `cross-review` command runs in PowerShell 7, cmd and Git Bash

## Development Commands

```bash
npm ci --prefix skill-packs/cross-review                          # MCP SDK for tests and the MCP server
node skill-packs/cross-review/scripts/build-prompts.js             # compile the 3-layer reviewer system prompts
node test-default-timeout.js && node test-stall-recovery.js && node test-timeout-resume.js && node --test "tests/*.test.js"
H=$(mktemp -d) && HOME="$H" USERPROFILE="$H" CODEX_HOME="$H/.codex" node bin/cross-review.js && node tests/install-check.mjs "$H" && rm -rf "$H"
node skill-packs/cross-review/scripts/review-runner.js version     # runner version
node tests/dashboard-ui.mjs                                         # dashboard in headless Chrome (CHROME=<path>)
node tests/dashboard-chips.mjs                                      # caller → worker chips: placement 390–1400px, row heights, archive
node docs/screenshots.mjs                                           # README pictures (docs/images/) from the invented fixture, in OFL fonts (video/fonts.mjs)
node demo/build.mjs <dir>                                           # landing page's dashboard demo: real UI + recorded invented data (demo/story.mjs)
node video/build.mjs                                                # landing page's promo video (video/out/; needs ffmpeg and Chrome)
node skill-packs/cross-review/scripts/review-runner.js dashboard --root <temp fixture dir>   # dashboard by hand
node dashboard-v2/server.mjs [--root D] [--port N] [--no-open]       # dashboard v2 (agents passing issues at a table): separate, not in the npm package, read-only but for v3's Settings; shows the reviews under the root and the home folder (3 levels, not `~/Library`), in the repositories `~/.cross-review/history` names, and in all their git worktrees (invented data: temporary HOME)
node tests/dashboard-v2-ui.mjs                                      # dashboard v2 in headless Chrome (CHROME=<path>)
node tests/dashboard-v3-ui.mjs                                      # dashboard v3 (dashboard-v3/, the sessions as a map, one box for each project: a repository with all its worktrees; served by v2's server at /v3/; its Settings popup is the shipped page and saves through the shipped code) in headless Chrome
```

Never test the installer against the real HOME; use a temporary `HOME` and `CODEX_HOME` (on Windows also `USERPROFILE`, which `os.homedir()` reads, and `npm_config_prefix`, where the command goes). Tests that start a review or the dashboard also set a temporary `HOME` (and `USERPROFILE`), so they never read or write the real `~/.cross-review/` (settings, avatars, `dashboard.json`). Run the dashboard in tests and screenshots with `--root` on a temp fixture dir; fixtures and screenshots use invented data only.

## Architecture

### Installer

`bin/cross-review.js` with `bin/lib/render-skill.js`:
1. Runtime guard: Node.js >= 22; `--auto` adds/refreshes a block in `~/.claude/CLAUDE.md` and `~/.gemini/GEMINI.md` that runs `review-plan`/`review-impl` automatically after any plan/implementation; `-full` only prints a notice
2. Stage the shared runtime (runner, `lib/`, `mcp-server.js`, `build-prompts.js`, `prompts/`, `package.json`, lock), recompile `prompts/compiled/*.compiled.md`, and run `npm ci --omit=dev` in it
3. Render every SKILL.md template for `claude`, `codex`, and `agy`. Review skills get `{{PROTOCOL_CORE}}`, `{{PROTOCOL_VARIANT}}` (from `shared/protocol/`) and `{{RUNNER_PATH}}`; loop skills get `{{CLIENT_*}}` values per client (`claude`, `codex`, `agy`) and `{{RUNNER_PATH}}` (for the `plans` command). Stage the Antigravity plugin (`plugin.json`, `skills/`, and `agents/cross-reviewer-review-{impl,plan,pr,think}.md`). Any leftover `{{` fails the install
4. Verify the runner (`node review-runner.js version`)
5. Atomic swap across all three roots (`~/.claude/skills`, `~/.agents/skills`, `~/.gemini/config/plugins`) with full rollback; enable `cross-review` in `~/.gemini/config/config.json`; delete the old `codex-review` pack (runtime and skills, ownership checked) and this pack's copies in `$CODEX_HOME/skills`
6. Remove the old `codex-review` MCP registration when it points at that pack's runtime, then register MCP server `cross-review` (Claude: `claude mcp remove` + `add -s user`, `REVIEW_WAIT_DEFAULT_S=270`; Codex: `codex mcp add`, `REVIEW_WAIT_DEFAULT_S=270` and `tool_timeout_sec = 300`; Antigravity: `~/.gemini/config/mcp_config.json` with `REVIEW_WAIT_DEFAULT_S=270`). Skipped with a warning when `npm ci` failed. The Node path written here and in the command is the `PATH` entry when that is the running Node, but never fnm's per-shell link (`fnm_multishells/<pid>_<time>`, gone with the shell): fnm's default alias when it is the running Node, else that Node's real path (`stableNodePath`). CLI calls never use a shell: `lib/command.js` `resolveSpawn` runs an npm `.cmd` shim on Windows as node + script or as its `.exe`, and only a batch file that is not a shim (`npm.cmd`) through `cmd.exe /d /s /c`
7. Write the `cross-review` command, each file atomically with a marker line. POSIX: `~/.local/bin/cross-review` (`#!/bin/sh` + marker + `exec <node> <installed runner> "$@"`). Windows: `cross-review.cmd`, `cross-review.ps1` and `cross-review` (sh, for Git Bash) in `npm prefix -g` (`%APPDATA%\npm`, which npm keeps on PATH), each judged on its own; the `.cmd` names paths in the profile through `%USERPROFILE%`, since cmd.exe reads batch files in the console code page, not UTF-8. A file there without the marker, or a link, is left in place with a note; a command folder missing from `PATH` is reported. Failures only warn

### Skill Pack Layout

```text
skill-packs/cross-review/
├── manifest.json
├── package.json, package-lock.json   ← runtime dependencies (MCP server only)
├── prompts/
│   ├── production-reviewer-base.md   ← Layer 1 (review): core reviewer methodology, 6 system taxonomies, Anti-Dogma
│   ├── implementer-base.md           ← Layer 1 (implement): mandate, scope discipline, verification duty, git discipline
│   ├── reviewer-system.md            ← Layer 1 + Layer 2 standalone prompt (Layer 2: always-on recon and spike tactics)
│   ├── skills/                       ← Layer 3: review-{impl,plan,pr,think}.system.md rubrics + delegate-impl.system.md
│   └── compiled/                     ← review-{impl,plan,pr,think}.compiled.md (3 layers) and delegate-impl.compiled.md (2)
├── shared/protocol/                  ← core.md, apply-rebut.md, cross-analysis.md (inlined at install)
├── scripts/
│   ├── review-runner.js               ← runner CLI (stdlib only)
│   ├── mcp-server.js                 ← MCP stdio server: review_begin/wait/reply/end, review_stats
│   ├── build-prompts.js              ← compiles 3-layer reviewer prompts (stdlib only)
│   └── lib/                          ← parse.js, review-core.js (the four verbs), config.js (review and plan settings), plans.js (plans and the `plans` command), command.js (find and start a CLI without a shell), reviewers/ (one adapter per reviewer CLI)
│       └── dashboard/                ← server.js (node:http, SSE), scan.js, model.js, follow.js, avatars.js, discovery.js, ui/ (static page, no build)
└── skills/
    ├── review-plan/, review-impl/, review-think/, review-pr/
    │   ├── SKILL.md                  ← template
    │   └── references/               ← prompts.md, output-format.md, analysis templates
    ├── delegate-impl/                ← SKILL.md (its own loop, no shared protocol) + references/
    └── loop-plan/, loop-implement/
        ├── SKILL.md                  ← three-client template (claude, codex, agy)
        └── agents/openai.yaml        ← Codex UI metadata
```

### Installed Output

```text
~/.claude/skills/
├── cross-review/        ← runtime: scripts/, prompts/, node_modules/, package.json (shared by all clients)
├── review-*/            ← SKILL.md (rendered) + references/
└── loop-plan/, loop-implement/
~/.agents/skills/
├── review-*/            ← SKILL.md only; points at the shared runtime
└── loop-plan/, loop-implement/   ← SKILL.md + agents/openai.yaml
~/.gemini/config/
├── config.json          ← plugins["cross-review"].enabled = true
├── mcp_config.json      ← mcpServers["cross-review"]
└── plugins/cross-review/
    ├── plugin.json
    ├── skills/          ← 6 rendered SKILL.md files (review-*, loop-plan, loop-implement)
    └── agents/          ← 4 reviewer agents: cross-reviewer-review-{impl,plan,pr,think}.md
~/.local/bin/cross-review  ← runs the installed runner: `cross-review dashboard`, `cross-review version`, …
%APPDATA%\npm\cross-review.cmd, cross-review.ps1, cross-review   ← the same on Windows (npm's global folder)
```

### Core Execution Flow

1. A review skill calls `review_begin` (MCP) or `review-runner.js begin` (CLI fallback) with the skill, mode, optional reviewer, model and effort, and a markdown input of placeholder values. Values not given come from the review settings (see Review settings)
2. `begin` renders round 1 from `references/prompts.md`, resolves the compiled 3-layer system prompt (`prompts/compiled/<skill>.compiled.md`), starts the reviewer detached (Codex: `codex exec --json --sandbox danger-full-access --config model_instructions_file=... --config web_search="live"` plus bloat-disable flags; Claude Code: `claude -p --output-format stream-json --verbose --disallowedTools ReportFindings --system-prompt-file ... --disable-slash-commands --dangerously-skip-permissions`; agy: `agy --input-format stream-json --output-format stream-json --agent cross-reviewer-<skill> --disable-slash-commands --dangerously-skip-permissions --print=`), and returns `session_dir` (peer skills also get `analysis_prompt`)
3. `wait` polls until the round ends and returns `next`: `running`, `respond`, `cross_check`, `done`, `ask_user`, or `stopped`
4. The orchestrator fixes/rebuts (`respond`, plan/impl) or compares its own analysis (`cross_check`, peer skills), then calls `reply`; the runner renders the right reply template and resumes the same reviewer thread with the stored reviewer, model, effort and sandbox
5. `end` finalizes (`meta.json`), stops, and records `ended_at` and `end_outcome` (`finalized` | `stopped`) in `state.json`; a later `reply` clears them. Session state lives in `.cross-review/sessions/<skill>-<yyyymmdd>-<NNN>/`; the runner writes `.cross-review/.gitignore` (`*`)

Besides the prompts and outputs, a session keeps what the dashboard needs to retell it: `inputs/round-NNN.md` (each round's input as received), `outputs/times-round-NNN.jsonl` (`[complete lines, epoch s]` rows stamping the reviewer's event log), `state.caller` (`{name, title?, version?}` from the MCP client's `clientInfo`; the CLI records `{name: "codex-mcp-client", title: "Codex", version?}` (the name Codex sends over MCP) when run from a Codex shell (`CODEX_THREAD_ID`, Codex App or CLI), `{name: "antigravity-client", title: "Antigravity"}` from an Antigravity agent's shell (`ANTIGRAVITY_CONVERSATION_ID`), `{name: "claude-code", title: "Claude Code"}` from a Claude Code shell (`CLAUDECODE=1`), `{name: "devin", title: "Devin"}` from a process Devin Desktop started (macOS `__CFBundleIdentifier` `com.exafunction.windsurf`), otherwise none), and `state.settings_sources` (where reviewer, model, effort and `open_dashboard` came from).

### Review settings

`lib/config.js` reads `~/.cross-review/config.json` (global) and `<working_dir>/.cross-review/config.json` (workspace): `{reviewer?, open_dashboard?, check_updates?, track_plans?, open_plans?, reviewers?: {codex?|claude?|agy?: {model?, effort?, skills?: {<skill>: {model?, effort?}}}}}`; unknown keys and reviewer names are errors, and an effort outside a reviewer's fixed levels (Claude Code) is one. Top-level `model`, `effort` and `skills` are the older form of `reviewers.codex`: `readConfig` and `writeConfig` move them there (`normalizeConfig`; a field already in `reviewers.codex` wins), so a file is rewritten in the new form only when something saves it. The reviewer resolves first: requested (`review_begin`/`--reviewer`) · workspace · global · `codex`. Its model and effort then resolve key by key through `reviewers.<that reviewer>`, first match wins: requested (`--model`/`--effort`) · `workspace:<skill>` · `workspace` · `global:<skill>` · `global` · default (the reviewer's own model, effort `high`); another reviewer's entries are never read. Before anything starts, the adapter's `checkSelection` refuses a model or effort the reviewer cannot run (`INVALID_SELECTION`). `open_dashboard` reads workspace then global, default `false`. A broken file fails `begin` with `CONFIG_INVALID` before any session is created. Two plan settings sit in the same files, global and workspace only (`resolvePlanSettings`; workspace, then global, default `false`): `track_plans` (Plans in git) and `open_plans` (Follow plans). With `open_dashboard: true`, `begin` opens the session in the dashboard (`lib/dashboard/follow.js`: reuse the running one from `~/.cross-review/dashboard.json`, else start one with `--idle-exit 1800`) and returns `dashboard_url` or `dashboard_error`; it never fails because of it. Otherwise `begin`, and every `reply` whatever the setting, only registers the workspace with a dashboard that is already running (`registerWithDashboard`: the discovery file's pid is alive and `/api/health` answers with that pid; 1 s per request, no retry): it starts none, opens nothing, adds nothing to the result and ignores any failure, so reviews in folders outside the scan show up, also again after a dashboard restart.

### Plans

`lib/plans.js` owns plans: `loop-plan` writes `<workspace>/.cross-review/plans/<name>-plan.md`, and the runner's `plans` command creates that folder, keeps `.cross-review/.gitignore` in step with `track_plans` (`*` or `*` + `!plans/` + `!plans/**`; a hand-edited file is left alone and reported as `custom`), and prints each plan's summary. A `.md` file with `## Plan schema` `loop-plan/v1` is a plan (`format: "loop-plan"`: phases, criteria ticked `- [x]` by `loop-implement`, Plan Review, Progress Log); any other `.md` file there is `format: "markdown"`, shown as a plain document. Whether git keeps a plan comes from `git check-ignore` (never the setting); a root `.gitignore` rule that still ignores new plans is reported as `blocked_by` with a `warning`. A phase's commit SHA is the one commit in the last 2000 whose subject is the phase's planned message. `loop-implement` stages the plan only when `git check-ignore -q` exits 1. `--finished <file>` with `open_plans` on opens the plan's Plan tab through `lib/dashboard/follow.js`.

### Dashboard

`review-runner.js dashboard` (or `cross-review dashboard`, or `npx @tlelabs/cross-review dashboard`) serves a local page on `127.0.0.1` (random port 20000–30000, token in cookie or Bearer (per run unless `--keep-token`), Host check, Origin check on writes). It scans `--root` (default cwd) and 3 levels below for `.cross-review/sessions/` or `.cross-review/plans/` (skipping hidden folders); workspaces outside that come in through `POST /api/workspaces` (`begin`, `reply`, Follow plans), in memory only, and leave at the next scan once their folder is no longer a workspace. It only reads sessions and plans (git commands it runs are read-only); it writes `~/.cross-review/dashboard.json` (port, token, pid), the settings files, `.cross-review/.gitignore` when Plans in git is saved, avatars in `~/.cross-review/avatars/`, the model lists in `~/.cross-review/models.json` (Codex) and `models-agy.json` (agy), and the last update check in `~/.cross-review/update.json`. Its one network request is the update check (`lib/dashboard/update.js`: `https://registry.npmjs.org/@tlelabs/cross-review/latest`): at start when the global `check_updates` is true and the last answer is over 3 days old or failed, every 6 hours while it runs with `check_updates` on, and on Check now (`POST /api/update/check`); `/api/update` reports it (an open page asks again hourly) and the footer's Update link shows a newer version (its tooltip gives the update command). Sessions are grouped from their files and the clock, never by writing a status (`sessionStatus` in `lib/dashboard/model.js`): a running round is In progress; the agent's turn is In progress for `ACTIVE_WINDOW_S` (3600 s, then History as `no reply`), with a warning after `WARN_AFTER_S` (1200 s); a stopped round with a reviewer thread is In progress (`stopped, resumable`) for the same hour, then History as `stopped`; a resumed round is running again, so the session comes back. The Sessions, Plans and Tests tabs carry a count of what is active now (In progress rows; plans in progress or in review; test runs running or waiting whose process has not exited), white on blue, hidden at 0, floating at the label's top right (on phones the icon's corner) so it takes no width and the header never moves, each kind in the tab's tooltip (`Test queue unreadable.` when the queue cannot be read); it changes with the list stream, which a session page's stream also carries (`sessions` events after its snapshot); Settings has none. Routes are hash routes (`#/`, `#/s/<ws>/<session>[/ISSUE-N]`, `#/plans`, `#/p/<ws>/<file>[/plan]`, `#/settings[/<ws>]`); updates arrive over SSE (`/api/stream?view=list|session`). Each reviewer's model list comes from its adapter (Codex: `codex debug models`, then `--bundled`, else none; agy: `agy models` grouped into families with their effort levels; Claude Code: its fixed aliases, plus any full name under Other…), asked at start and again on each `GET /api/settings` (so a CLI upgraded meanwhile shows its new models): the list the last run saved answers at once (`reviewers.<name>.modelsRefreshing: true`), `/api/models?reviewer=<name>` waits for the new one, and a failed ask keeps the saved list; only a first run with none waits. Settings writes model and effort only under `reviewers.<name>`; **Model and effort for** picks which reviewer the form edits (default: the one used at that level). The UI follows `mockups/dashboard.html`: system fonts only, Lucide icons (ISC, `ui/LICENSE-lucide.txt`), the owl mascot (`ui/avatars/reviewer.png`) as logo and tab icon, no brand logos (the footer links to GitHub in plain text). Who called whom shows as two letter chips (`duo()` in `ui/app.js`: caller → worker, each CLI its own colour, `?` without a caller): a Who column in In progress and History from 601px, under the state on phones, at the right of the session page's Session heading, and, in the thread, the worker's chip on the Reviewer avatar and the caller's on the Agent avatar.

`--keep-token` reads `~/.cross-review/dashboard-token` (`lib/dashboard/token.js`), creating it whole and private (0600 on POSIX) only when missing; concurrent starts use the same token. A tab open before a restart keeps working on the same address (`--port`) while the browser still has its session cookie. A leaked link, log line or cookie stays valid across restarts, and browsers send the cookie to every server on `127.0.0.1`, whatever the port. To rotate, stop the dashboard, delete the file and start again; deleting alone does not change a running dashboard. A malformed or unreadable file stops the start, with no repair or per-run fallback. Without the flag no token file is read or created; dashboards started by Follow stay per run.

### Key Design Decisions

- **One core, two shells**: `lib/review-core.js` implements `begin/wait/reply/end` on top of the low-level runner commands (called as a child process); the CLI verbs and the MCP server share it
- **Runner is stdlib only**; only the MCP server needs the SDK
- **Reviewer adapters**: everything specific to a reviewer CLI (command line for new and resumed turns, sandbox names, event-log parsing, process identity, model list, CLI status) lives in `scripts/lib/reviewers/<name>.js` (`codex`, `claude`, `agy`, `grok`, `claude-cli`; contract in `reviewers/index.js`); optional exports: `encodePrompt` (stdin for a CLI that does not read plain text: agy takes one NDJSON user message), `launchEnv(env)` (the reviewer process's environment; `claude-cli` adds the Keychain token, and a throw is `LAUNCH_FAILED`). `buildCommand` also gets `promptFile` for a CLI that takes a file, not stdin (grok). grok writes Claude Code's log shape, so `grok.js` reuses `claude.js`'s log reader with its own tool names (`newLogState(tools)`, `parseEvents(…, tools)`), `efforts` (fixed levels, or null when they depend on the model), `checkSelection` (refuse a model/effort before `begin`/`reply` launch anything), `allowCustomModel`. The runner owns spawning (through `lib/command.js`, so an npm `.cmd` shim works on Windows), watchdogs, polling and state; `matchesCmdline` reads the program quote-aware and skips a node host (`"C:\Program Files\…\claude.exe"`, `node …\codex.js`). Sessions store `reviewer`; state without it means `codex`. agy's effort belongs to the model family: `agy models` lists `<family>-<level>` variants, run as `--model <family> --effort <level>`
- **No nested reviews**: the runner starts every reviewer with `CROSS_REVIEW_REVIEWER=<name>`, and `begin` inside that environment (CLI or MCP) fails with `NESTED_REVIEW`, so a reviewer that has the skills installed (Claude Code) cannot start a review of its own
- **Reviewer access**: review skills run the reviewer with its full-access sandbox (Codex: `danger-full-access`; Claude Code and agy: `--dangerously-skip-permissions`; Grok: `--sandbox off --always-approve`) so it can run tests, builds and network commands to verify claims; prompts forbid changing project files. The low-level `start` keeps its `read-only` default
- **The implementer is not contained**: `delegate-impl` runs the CLI with the same full-access sandbox reviewers already get, so its scope limits and its "no commit, no push, no branch switch" rules are prompt instructions, not enforcement. The orchestrator's post-run checks (diff, `git log`, `git status -sb`) detect in-repository violations; a push or a write outside the working directory is outside what this design can catch. Real containment (a restricted sandbox per adapter, or a runner-side audit that can veto `DONE`) is a separate feature, deliberately not part of 11.2.0
- **Skill kinds**: `SKILL_TEMPLATES` entries carry `kind` (`review`, the default, or `implement`). The sandbox is the same for both — only the prompt differs, since review prompts forbid edits and the implementer prompt requires them. The kind decides three things: which MCP tools may drive a session (`review_begin`'s enum lists review skills only; `review_reply` and `delegate_reply` refuse the other kind with `SESSION_KIND_MISMATCH`, checked before anything is rendered or launched), that `DONE` ends an implement session (one branch in `computeNext`, after the peer check; every existing review branch is untouched), and which prompt base the skill compiles from
- **Self-contained SKILL.md**: protocol text is inlined at install; no `references/protocol.md`, no flavor text
- **Built-in output parsers**: ISSUE (PR reviews add Overall Assessment), RESPONSE (older PR rounds) and think-about formats; the verdict is parsed independently of the format, including verdict-only output
- **Review timeout**: default 18,000 s (5 h); a timeout is resumable only when `poll` reports `timeout_reason: "runner_deadline"`, `recoverable: true`, a `thread_id`, and `progress_observed: true`
- **ABSOLUTE USER AUTHORITY**: for review-operation decisions the user's latest explicit instruction is final. It does not authorize unrequested product, API, schema, persistence, or compatibility changes
- **PID-reuse protection**: `verifyReviewer()` and `verifyWatchdog()` check the process cmdline before killing; `programOf` reads `env` directly before a node host as that node-hosted script, which is what a `#!/usr/bin/env node` CLI shows in its first moments
- **Nothing wakes a caller**: `begin` and `reply` return while the reviewer runs detached, and no client is told when it exits. Every result that leaves a round running (`begin`, `reply`, a `wait` that timed out) carries `next: "running"` and `next_action` (`RUNNING` in `lib/review-core.js`), and the tool descriptions and Wait rules say the same: keep calling `wait` before ending the turn, or run the CLI `wait --max-wait` as a background command in a client that wakes on its exit (Claude Code)
- **Atomic install** with staging, rename and rollback

### review-runner.js Commands (v15)

| Command | Input | Output |
|---------|-------|--------|
| `begin --skill S [--mode M] --input <file\|-> [--working-dir D] [--model] [--effort] [--timeout] [--reviewer] [--skills-dir]` | Markdown placeholder values | JSON: `{ session_dir, round, status, next, next_reason, next_action, analysis_prompt? }` |
| `wait <session_dir> [--max-wait <s>]` | (none) | JSON: poll result plus `next`, `next_reason` (and `next_action` while `running`) |
| `reply <session_dir> --input <file\|-> [--model] [--effort]` | Markdown placeholder values | JSON: `{ status, session_dir, round, thread_id, next, next_reason, next_action }` |
| `end <session_dir> [--outcome consensus\|stalemate]` | (none) | JSON: `{ status: "ended", finalized, verdict }` |
| `version` | (none) | Plain text: `15` |
| `dashboard [--root D] [--port N] [--no-open] [--idle-exit S] [--keep-token]` | (none) | Serves the dashboard; prints its link |
| `plans --working-dir D [--finished F]` | (none) | JSON: `{ dir, track_plans, gitignore, git, warning?, plans, dashboard_url?, dashboard_error? }` |
| `init --skill-name X --working-dir Y [--reviewer R]` | (none) | Plain text: `SESSION:/path` |
| `start <session_dir> [--model] [--effort] [--timeout] [--sandbox]` | Prompt on stdin | JSON: `{ status, session_dir, round }` |
| `resume <session_dir> [--model] [--effort] [--timeout]` | Prompt on stdin | JSON: `{ status, session_dir, round, thread_id }` |
| `poll <session_dir>` | (none) | JSON: `{ status, round, elapsed_seconds, review, activities, recovery metadata when terminal }` |
| `stop <session_dir>` | (none) | JSON: `{ status: "stopped", session_dir }` |
| `finalize <session_dir>` | Override JSON on stdin | JSON: `{ status: "finalized", meta }` |
| `status <session_dir>` | (none) | JSON: `{ status, session_id, rounds, ... }` |
| `render --skill X --template Y --skills-dir Z` | Placeholder JSON on stdin | Plain text: rendered prompt |

`start` and `resume --model` store the model in `state.json`; later rounds reuse the stored model, effort and sandbox.

### review-runner.js Exit Codes

| Code | Meaning |
|------|---------|
| 0 | Success |
| 2 | Runner deadline timeout (default 18000s / 5h); recoverability is determined by poll metadata |
| 3 | Turn failed |
| 4 | Stalled (no output for ~3 minutes) |
| 5 | Reviewer CLI not found in PATH (`REVIEWER_NOT_FOUND`) |

## Design Principles

- `SKILL.md` is self-contained: everything the orchestrator must follow is in it after rendering; prompt templates the runner renders stay in `references/`.
- Add a rule to a skill only with evidence that it changes behavior; process decisions the user made go in directly.
- Single shared runtime at skill-pack level, used by both clients.
- `skill-packs/` is the single source of truth for templates, runtime and prompts.

## Breaking Changes

### unreleased: `review_stats`, statistics and open sessions for agents
- **New MCP tool** `review_stats` (read-only): `{group_by?: skill|reviewer|model|effort|caller|workspace|state|day, days?, workspace?, skill?}` over `~/.cross-review/history` (`historyStats` in `lib/history.js`), every repository unless filtered. It returns `source` (`archived-sessions`), `filter` (a `workspace` with its links followed, as sessions record it), `first_day`/`last_day`, `total` and every group with `sessions`, the four states, `avg_rounds`, `issues` (raised) and `reviewer_hours`; never a title, id or history key. A missing value groups as `unknown`; days are the machine's local days.
- **What it counts**: the latest close of each session that was archived. A session never closed is missing, a reopened one keeps its previous result; what runs now is in `active`, outside the counts.
- **Open sessions** (`lib/active.js`): `active` is what the dashboard puts In progress (`classify`, same one-hour window) less the ended ones: `{state, skill, reviewer, caller, workspace, round, minutes}`. It looks in the archive's workspaces, the `workspace` argument and every git worktree of those repositories (read from `.git`, git is not run); a repository with no archived session is seen only when `workspace` names it. `active_unread` counts folders, git files or sessions that exist but cannot be read. `days` and `group_by` do not touch `active`.
- **Strict input**: an unknown argument is an error (except `__proto__`, which the MCP SDK drops first), so a misspelled filter never counts every repository. No archive folder is zero sessions; one that cannot be read is an error.
- **Update**: install again, so Codex gets the tool pre-approved (`MCP_TOOLS`), then start a new client session.

### unreleased: Claude CLI reviewer (`claude-cli`)
- **Reviewer** `claude-cli` ("Claude CLI", chip `CL`) joins `codex`, `claude`, `agy` and `grok`, for reviews and for `delegate-impl` (`review_begin`/`delegate_begin`/`--reviewer`, `reviewer` and `reviewers["claude-cli"]` in the settings files, the dashboard's Settings). It is the `claude` adapter (`export * from "./claude.js"`: same command line, log reader, process match, models and fixed efforts) with another account: the OAuth token the terminal `claude` uses, read from the macOS Keychain (`security find-generic-password -s claude-oauth-token -a <OS user> -w`, 10 s) at every turn and passed as `CLAUDE_CODE_OAUTH_TOKEN`. A process the Claude Code app starts has no such token, so `claude` reviews from the app run on its `/login`; `claude` is unchanged.
- **Environment**: the reviewer runs without `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_SIMPLE` and the six provider switches (`CLAUDE_CODE_USE_BEDROCK`, `_VERTEX`, `_FOUNDRY`, `_ANTHROPIC_AWS`, `_ANTHROPIC_GOOGLE_CLOUD`, `_MANTLE`), which would sign it in some other way; everything else, `CLAUDE_CODE_USE_POWERSHELL_TOOL` included, is kept. Claude's own settings files (`apiKeyHelper`, `env`) apply as they do to the terminal `claude`.
- **No fallback**: off macOS, when the item cannot be read or is empty, or when the runner runs with `NODE_DEBUG=child_process` (which would print the spawn's environment, token included, to stderr), `begin`/`reply` fail with `LAUNCH_FAILED` (a fixed message; the helper's output is never passed on) and nothing runs. The runner builds the environment (adapter hook `launchEnv(env)`) after reading the prompt from stdin and before touching the session, so a failed `reply` leaves the previous round as it was. A `reply` whose session changed during the lookup (another reply launched, or an `end` landed) fails with `SESSION_CHANGED` and launches nothing.
- **All reviewers, stdin**: a runner that answers before reading a large input (`REVIEWER_NOT_FOUND`, `LAUNCH_FAILED`) now returns its JSON error instead of crashing the caller (the MCP server included) with `EPIPE`; a runner that exits 0 without reading all of it is a failure (`lib/review-core.js` `runRunner`). `render`, `start`, `resume` and `finalize` fail with `STDIN_READ_FAILED` (JSON, before anything is written or launched) when stdin fails after part of the input arrived, where they used to go on with that part. `runRunner` passes the size it sends as `CROSS_REVIEW_STDIN_BYTES` (the runner removes it from its environment at once, so no reviewer sees it): the runner then waits for input that is late and fails a short one (`got N of M bytes`), instead of reading "no input" and resuming with the previous `prompt.txt`. Run by hand (no size), no stdin at all (closed, or non-blocking and empty) still reads as empty, so `prompt.txt` stays the fallback.
- **Dashboard**: Claude CLI's line under Reviewer says `Keychain item found` / `not found` (`cliInfo` reads the item's attributes only, never the token: `keychain` true, false on `security` exit 44, null otherwise, `loggedIn` null), not a sign-in.
- **Going back**: change `"reviewer": "claude-cli"` and remove `reviewers["claude-cli"]` in every `config.json` first; a pack without this change rejects them and cannot resume `claude-cli` sessions.

### unreleased: light limits in Settings → Testing
- **Setting**: Testing gains **Light below (memory)** (`TEST_SLOT_LIGHT_MB`, from 513, default 1536) and **Light below (CPU)** (`TEST_SLOT_LIGHT_CORES`, from 3, default 3) in `<agents>/test-slot.conf`, file only like Parallel slots; a save below the floor gets 400 ("Light memory must be a whole number of MB from 513", "Light cores must be a whole number from 3"). The floors are the observer's budget floors (512 MB, 2 cores): below them nothing could be light. The footer now says a `TEST_SLOT_*` variable wins "except Parallel slots and the light limits".
- **Who uses them**: agent-rules' observer (`bin/test-slot-usage` `read_limits`) reads the file each tick (about 5 s) with the same byte contract and classes keys and families against them, each key falling back to its own default; the wrapper (`bin/test-slot`) only checks them, so an invalid value warns like any other key. The history snapshot's `veto` (for older observers) stays on 1536/3.
- **Install order**: agent-rules first (an older wrapper warns on every run about the new keys), then restart the observer once (`launchctl kickstart -k gui/$(id -u)/local.test-slot-usage`); an older observer ignores the keys.
- **Going back**: remove the two `TEST_SLOT_LIGHT_*` lines first (an older pack reports them as ignored lines, an older wrapper warns once per run).

### unreleased: Parallel slots in Settings → Testing; class and seat on the Tests tab
- **Setting**: Testing gains **Parallel slots** (`TEST_SLOT_SLOTS`, 1–4, default 1) in `<agents>/test-slot.conf`; a save outside 1–4 gets 400 ("Parallel slots must be a whole number from 1 to 4"). Unlike the other Testing keys, an environment value never overrides it (agent-rules `bin/test-slot` reads it from the file only). The conf is opened without blocking and read only when it is a regular file: a FIFO or directory there shows the settings as unreadable and a save refuses it, instead of hanging the dashboard.
- **Tests tab**: each run shows its class chip (`light`, `heavy`, `unknown`) and, while it runs in parallel, `seat n`. A running run's class and seat come from its record (`class`, `seat`); a waiter's class from a fresh observer's `classes.keys[<its key>]`, else `light` when `classes.families` lists its `<repo_id>/<label>` (a light family; a repo id that is not 16 lowercase hex has none), only for a record of this protocol (`proto: 2`) still in `mode: "parallel"` (a key in neither is `unknown`; no chip for an older wrapper's record, a run on the serial path, no fresh observer, or a `classes` map the wrapper would reject: version not the number 1, any entry not light/heavy or with a median that is not a plain non-negative number, `families` neither absent, null nor a map, a family not light, one not named `<16 lowercase hex>/<label>` or with label `remote`, or any family beside `truncated: true`). The observer file is read as the wrapper reads it: non-blocking, no symlink, a regular file up to 1 MiB, else no usable observer. A waiting record shows no seat. A value outside those sets shows nothing. The record's key is read but never published.
- **Going back**: set Parallel slots to 1, wait until the running parallel runs end, then remove the `TEST_SLOT_SLOTS` line (an older pack reports the file as having ignored lines; an older wrapper warns once per run).

### unreleased: caller → worker chips; archived summaries keep the caller
- **Dashboard**: In progress and History get a Who column (from 601px; on phones the pair sits under the state) with two letter chips, caller → worker (`CC ➜ CX`: Claude Code called Codex), coloured per CLI; an unknown client shows its first letter, a session with no caller (the CLI) `?`. The session page shows the pair beside its Session heading and puts the worker's chip on the Reviewer avatar and the caller's on the Agent avatar in the thread. The worker chip of a running row bobs (not under reduced motion; it straightens on hover). No row is taller than before. No brand logos.
- **Archive**: `~/.cross-review/history/<key>.json` gains an optional `caller: {name, title|null}`, written at each `end` from now on; `v` stays 1. A summary written before shows `?`; a damaged `caller` is dropped on reading and the row stays.
- **CLI `begin` from Codex**: run from a Codex shell (`CODEX_THREAD_ID` set, Codex App or Codex CLI), the CLI fallback stores `caller: {name: "codex-mcp-client", title: "Codex", version?: CODEX_VERSION}`, the name Codex sends over MCP, so chip, avatar and settings row stay one Codex identity; before, Codex App reviews through the CLI showed `?`.
- **CLI `begin` from Antigravity**: run from an Antigravity agent's shell (`ANTIGRAVITY_CONVERSATION_ID` set; checked after Codex), the CLI fallback stores `caller: {name: "antigravity-client", title: "Antigravity"}`, the name Antigravity sends over MCP. Antigravity agents use the CLI when they have no MCP tool (swarm agents) or lose `call_mcp_tool` mid-conversation; those reviews showed `?`.
- **CLI `begin` from Claude Code**: run from a shell Claude Code started (`CLAUDECODE=1`, terminal and desktop app alike; checked after Codex and Antigravity), the CLI fallback stores `caller: {name: "claude-code", title: "Claude Code"}`, the name Claude Code sends over MCP, without a version; those reviews showed `?`. A Claude Code started inside a Codex or Antigravity shell shows as that agent.
- **CLI `begin` from Devin**: run from a process Devin Desktop started (macOS sets `__CFBundleIdentifier=com.exafunction.windsurf`, Windsurf's id, which Devin.app keeps; checked after Claude Code), the CLI fallback stores `caller: {name: "devin", title: "Devin"}`; the dashboard shows chip `D`. Devin's agent terminals carry no marker of their own that survives its shell integration (it unsets `WINDSURF_CASCADE_TERMINAL`; `WINDSURF_CASCADE_TERMINAL_ID` stays in the workbench). Limits: Windsurf and a CLI run by hand in Devin's terminal also show as Devin; the Devin CLI from another terminal, and Linux/Windows, show `?`; the MCP name `devin` is a guess, since no recorded session shows the clientInfo Devin sends.
- **Going back**: a pack without this change reads these summaries (it ignores the new field).

### unreleased: reply closes an unpolled round; activities capped; stdout drained before exit
- **`reply`** (`review_reply`, `delegate_reply`, CLI `reply`): when the round has no `final.txt` yet, it first polls the way `wait` with `max_wait_seconds: 0` does, so a caller that replies without waiting no longer gets `SESSION_BROKEN` (no thread id) or `ROUND_STILL_RUNNING` for a round that has ended. While the reviewer still runs it answers `ROUND_STILL_RUNNING` without launching anything; a reviewer alive after its turn and polled under 120 s ago also gets that answer, until the next `wait`.
- **Activities**: a new `poll` result and every `wait` result keep the newest 20 activities, each `detail` cut at 150 characters plus `...`, and add `activities_omitted` (the total dropped, over every poll of the wait) when anything was dropped. Busy rounds made `review_wait` results larger than the client accepts (about 50,000 characters). A `final.txt` written by an older runner still prints whole from the low-level `poll`; `wait` caps it.
- **Runner output**: commands exit only once stdout is written. A pipe is written asynchronously on POSIX, so `process.exit` right after a write lost everything past 64 KiB, and a large `poll` result reached `wait` as invalid JSON (cached in `final.txt`, so every later `wait` failed too).

### unreleased: dashboard --keep-token
- **Opt-in kept token**: `dashboard --keep-token` uses `~/.cross-review/dashboard-token` (0600 on POSIX), so an open tab keeps working after a restart on the same address while its cookie remains. Without the flag, tokens stay per run; Follow is unchanged.
- **Security and rotation**: a leaked link, log line or cookie stays valid across restarts; cookies reach every server on `127.0.0.1`, regardless of port. Stop the dashboard, delete the file and start again to rotate; deleting alone does not change a running dashboard. A malformed or unreadable file stops the start instead of being repaired or replaced by a per-run token.
- **Discovery**: cleanup also compares the port, so closing one of two dashboards in the same process sharing a kept token leaves the other's discovery file alone.

### unreleased: callers told to keep waiting; `stop` right after `start`
- **Results**: `begin` and `reply` (`review_begin`, `review_reply`, `delegate_begin`, `delegate_reply` and the CLI verbs) add `next: "running"`, `next_reason: "reviewer_running"` and `next_action`; a `wait` that returns while the round still runs adds `next_action`. `status` is unchanged (`running` for begin, `started` for reply). Callers ended their turn after a begin or reply that said nothing about waiting, and nothing woke them when the reviewer finished.
- **Tool descriptions and skills**: no description says "in the background" any more; each begin/reply tool and the Wait rule (`shared/protocol/core.md`, `delegate-impl`) say that nothing notifies the caller and that it must not end its turn while a round runs. A client that wakes on background-command exit (Claude Code) may run `wait <session_dir> --max-wait 18000` in the background instead and read its result.
- **Runner**: `isAlive` reads EPERM as alive, as `lib/review-core.js` already did, so a `wait` run inside a sandbox no longer reports a reviewer started outside it as `reviewer_process_exit`. A dead reviewer whose pid another user's process took over now ends as `stalled` after the stall threshold instead.
- **`stop`/`end` right after `start`/`resume`**: a `#!/usr/bin/env node` CLI (Codex from npm) is `env node <script>` for a moment after it starts (about 0.3 s measured on macOS); `programOf` now reads that as the script, so the reviewer is recognised and killed. Before, `stop` skipped it as a foreign process and still printed `stopped`, and the reviewer ran to the end of its turn.

### unreleased: Grok Build reviewer
- **Reviewer** `grok` (xAI's Grok Build CLI) joins `codex`, `claude` and `agy`: on `review_begin`/`delegate_begin`/`--reviewer`, in the settings files (`reviewers.grok`) and in the dashboard's Settings. A turn is `grok --output-format streaming-messages-json --verbatim --no-auto-update --no-plan --sandbox off --always-approve --prompt-file <prompt.txt> [-m M] [--effort E] [--resume ID] --system-prompt-override=<compiled prompt>` (read-only: `--sandbox read-only`). Fixed flags come before every variable value, because the runner recognises its process from unquoted `ps` output and a quote in the session path would hide what follows it.
- **No pre-check**: any model name and any effort go to Grok, which rejects a wrong one itself (`is_error` with `errors[]`); `listModels()` reads `grok models` and, for effort levels, Grok's own `models_cache.json` (advisory: `[]` = no levels, `null` = not known). No sign-in state (`cliInfo().loggedIn` is `null`); the runner hands its environment to the reviewer, so `XAI_API_KEY` must be set where the review starts.
- **Runner**: a turn Grok ends as cancelled (`stop_reason: "cancelled"`) is a timeout when the runner's own deadline stopped it, a failed turn otherwise (`parseRoundLog`).
- **Windows**: Grok reviews do not start (the compiled prompt does not fit a 32,767-character command line; no read-only sandbox); `buildCommand` throws and `begin` reports `LAUNCH_FAILED` with the reason.
- **Going back**: remove `"reviewer": "grok"` and `reviewers.grok` from every `config.json` first; a pack without this change rejects them.

### pack 11.2.0: `delegate-impl`, the implementation skill
- **New skill** `delegate-impl`: the orchestrator hands one implementation task to another CLI (`codex`, `claude` or `agy`), which **edits files** in the given working directory and reports back in a `SUMMARY` / `FILES CHANGED` / `VERIFICATION` / `OPEN QUESTIONS` / `VERDICT` format. Transport, sessions, settings, resume and the dashboard are the existing ones; no sandbox change was needed, because reviewers already ran with full access and only the prompt kept them from editing.
- **New MCP tools** `delegate_begin` and `delegate_reply`, annotated `readOnlyHint: false` (Claude Code plan mode refuses them, by design). Polling and closing stay `review_wait` / `review_end`, which only poll and stop. `review_begin`'s `skill` enum now lists the four review skills only, and each reply tool refuses the other kind of session (`SESSION_KIND_MISMATCH`, before rendering or launching), so a read-only-hinted tool can never resume a session whose CLI writes files. Both new tools are in the installer's Codex approval list (`MCP_TOOLS`).
- **Verdicts** `DONE` and `BLOCKED` join `VERDICT_STATUSES`. `DONE` ends an implementation session (`next_reason: "completed"`, shown on the dashboard as a success like an approval); in a review session it is just another verdict and means `respond`. Review behaviour is unchanged across all skill/verdict/convergence combinations (`tests/delegate-impl.test.js`).
- **Prompts**: `prompts/implementer-base.md` (Layer 1: mandate, scope discipline, verification duty, git discipline) + `prompts/skills/delegate-impl.system.md` (Layer 3) compile to a 2-layer `delegate-impl.compiled.md`; the reviewer tactics layer stays review-only, and `tests/install-check.mjs` asserts compiled-prompt and agy-agent content per skill kind.
- **Going back to 11.1.1**: `npx @tlelabs/cross-review@11.1.1`. Finish any `delegate-impl` session first: 11.1.1 does not know the skill and cannot resume or display it.
- `package.json` and `manifest.json` 11.2.0.

### pack 11.1.2: a shell for the Antigravity reviewer
- **Reviewer agents** (`agentMarkdown` in `lib/reviewers/agy.js`, used by the installer and `ensureAgyAgent`): `cross-reviewer-<skill>.md` now declares `tools: [run_command, command_status, send_command_input, view_file, grep_search, list_dir, find_by_name, search_web, read_url_content]`. agy (1.5.3) gives an agent without `tools:` no shell, so every agy review since 11.0.0 ran no test or spike; asked to run `echo`, the reviewer answered that no shell tool was exposed. The names come from agy's `init.tools` event; a name its registry lacks fails the whole turn, and so do `call_mcp_tool`, `list_resources` and `read_resource` (every agent gets them anyway). No file-editing tools.
- **Update**: install again (`npx @tlelabs/cross-review@latest`); the runner rewrites the fallback agents in `~/.gemini/config/agents/` on the next agy review.
- **Going back to 11.1.1**: `npx @tlelabs/cross-review@11.1.1` (agy reviewers lose the shell again).
- `package.json` and `manifest.json` 11.1.2.

### pack 11.1.1: stalemate only after disputes
- **Runner** (`lib/convergence.js`, `poll`): a round is a stalemate (`convergence.stalemate`, `next: done`) only when it repeats the previous round's open ISSUE ids with no new ones, its verdict is not `APPROVE`, and the agent's reply that started it (`inputs/round-NNN.md`) disputed every one of them (`DISPUTED_ITEMS`, or `DISAGREED_POINTS` for the peer skills) without also listing it as fixed. Before, the same ids twice were enough, so an issue reopened after a partial fix, or an `APPROVE` that listed closed issues again, ended the review as a stalemate; all 7 stalemates flagged in 208 stored sessions were of these kinds. A reply line counts only when it starts with `ISSUE-N` (after a list marker or `**`/`` ` ``/`[`), so "None (ISSUE-3 closed)" disputes nothing. A round with no stored reply (low-level `resume`) is never a stalemate.
- **Dashboard**: works convergence out again from the files for every completed round, so sessions an older runner flagged show by the new rule; an `end --outcome stalemate` (`meta.verdict`) still shows as a stalemate. Also: wider layout, scrolling sidebar and issue list, pinned top bar, one-line footer, periodic update check (every 6 hours while it runs).
- **Going back to 11.1.0**: `npx @tlelabs/cross-review@11.1.0`.
- `package.json` and `manifest.json` 11.1.1.

### pack 11.1.0: Decision-Point Gate and Decision Ledger
- **Reviewer** (`production-reviewer-base.md` Section 6 items 9 and 10, the four rubrics, `output-format.md`): every regex, parser, detector, guard, allow/deny list, default, fallback, timeout, retry and numeric bound the work adds or changes needs a grounded source (real samples from the repository or environment, a cited specification, or an exhaustive/property-based test over a stated domain) and a two-sided spike (what it misses, what legitimate input it blocks or truncates). Ungrounded is at least `medium` and blocks approval (`REVISE`; for `review-pr` a blocking `ISSUE` and `Merge recommendation: request changes` with the peer status unchanged; `review-think` challenges the claim and keeps its status); a guard that blocks legitimate input or a bound that cuts valid data is `high`; a test that passes with the fix disabled is `high` (`false-assurance`; the reviewer checks it in a snapshot of the reviewed state). New categories: `naive-heuristic`, `arbitrary-bound`, `over-restrictive-guard`, `false-assurance`. `review-impl`, `review-plan` and `review-pr` outputs carry a `### Decision Ledger` table before the verdict (before `### Overall Assessment` for a PR); the ledger is advisory text the parser ignores, and it does not change the verdict rules.
- **Skills**: `loop-plan` (`Limits and decision points`: Source, Both-sided check, Failure handling), `loop-implement` (tests from the plan's grounded inputs, both-direction run of each decision point), the shared rebuttal protocol (a decision-point finding is disputed only with a rerun on grounded inputs), and `SESSION_CONTEXT` naming where real samples live. Line caps of 112 and 59 unchanged.
- **Going back to 11.0.0**: `npx @tlelabs/cross-review@11.0.0`.
- `package.json` and `manifest.json` 11.1.0.

### pack 11.0.0: 3-layer reviewer system prompts and Antigravity client install
- **3-Layer Reviewer System Prompts**: Every review skill (`review-impl`, `review-plan`, `review-pr`, `review-think`) compiles a 3-layer system prompt (`prompts/compiled/<skill>.compiled.md`) from Layer 1 (`prompts/production-reviewer-base.md`: Principal Reviewer methodology, 6 system taxonomies, Anti-Dogma lifecycle calibration, Audit-Existing-Spikes-First rule), Layer 2 (always-on recon and batched falsification-spike tactics, generated by `scripts/build-prompts.js`), and Layer 3 (`prompts/skills/<skill>.system.md`).
- **Reviewer System Prompt Override**: `review-runner.js` passes `systemPromptFile` and `skillName` into each adapter's `buildCommand`: Claude Code adds `--system-prompt-file <compiled> --disable-slash-commands`; Codex adds `--config model_instructions_file="<compiled>" --config web_search="live"` plus flags disabling interactive instructions/plugins/apps/multi-agent; Antigravity (`agy`) adds `--agent cross-reviewer-<skill> --disable-slash-commands` (provisioning global fallback agents in `~/.gemini/config/agents/` when not yet installed). Direct `buildCommand` calls without `systemPromptFile` retain their exact prior arguments.
- **Antigravity (`agy`) Client Install**: `bin/cross-review.js` and `bin/lib/render-skill.js` (`CLIENTS.agy`) atomically stage and install the `cross-review` plugin into `~/.gemini/config/plugins/cross-review/` (`plugin.json`, 6 skills, 4 reviewer agents), enable it in `~/.gemini/config/config.json`, register the MCP server in `~/.gemini/config/mcp_config.json`, and support `--auto` in `~/.gemini/GEMINI.md` alongside `~/.claude/CLAUDE.md`.
- **Going back to 10.5.1**: `npx @tlelabs/cross-review@10.5.1`, and if you want to remove the Antigravity plugin/MCP registration, delete `~/.gemini/config/plugins/cross-review` and remove `cross-review` from `~/.gemini/config/config.json` and `~/.gemini/config/mcp_config.json`.
- `package.json` and `manifest.json` 11.0.0.

### pack 10.5.1: Claude Code reviewer without ReportFindings
- **Reviewer**: Claude Code turns run with `--disallowedTools ReportFindings`. That tool hands findings to the host UI, so a reviewer that used it left a turn whose findings and verdict never reached the event log (`next: ask_user`, no verdict); it did so in 12 of 168 benchmark reviews.
- `package.json` and `manifest.json` 10.5.1.

### pack 10.5.0: Windows
- **Command**: the installer writes `cross-review.cmd`, `cross-review.ps1` and `cross-review` (sh, for Git Bash) into npm's global folder (`npm prefix -g`, usually `%APPDATA%\npm`, already on PATH), so `cross-review dashboard` works in PowerShell 7, cmd and Git Bash. Windows PowerShell 5.1 blocks `.ps1` files under its default execution policy: run `cross-review.cmd` there, or `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`. A file of the same name without the installer's marker is left alone.
- **Reviewers on Windows**: codex, claude and agy start from an `.exe` or an npm `.cmd` shim without a shell (`lib/command.js`); the runner recognises them by their program name even under a quoted `C:\Program Files\…` path or a node host, so `stop` can kill them.
- **Installer**: no shell for CLI calls on any system (no more `DEP0190`; a node path with spaces is passed to `claude mcp add` as one argument).
- **Checkouts**: `.gitattributes` keeps LF in Windows checkouts.
- **Going back to 10.4.0**: `npx @tlelabs/cross-review@10.4.0`, then delete `cross-review.cmd`, `cross-review.ps1` and `cross-review` from `npm prefix -g` by hand; 10.4.0 does not know them.
- `package.json` and `manifest.json` 10.5.0.

### pack 10.4.0: Claude Code and Antigravity reviewers
- **Reviewers**: `reviewer` may be `codex` (default), `claude` (Claude Code) or `agy` (Antigravity), on `review_begin`/`--reviewer` or in the settings files. Review skills say so in their descriptions, and the protocol rule is now "Pass `reviewer`, `model` or `effort` only when the user names one or the plan's review checkpoint does; otherwise omit them, without asking the user which reviewer to use".
- **Settings per reviewer**: model and effort live under `reviewers.<name>` (with `skills.<skill>` inside). Top-level `model`, `effort` and `skills` are read as `reviewers.codex`; the dashboard and `writeConfig` save them there. A file nothing has saved since 10.4.0 keeps the old form and works as before.
- **Checks before start**: an effort Claude Code does not have, or one an agy model family lacks, or a model agy does not list, fails `begin`/`reply` with `INVALID_SELECTION`; `begin` inside a reviewer fails with `NESTED_REVIEW`.
- **Dashboard**: `/api/settings` returns `reviewers.<name>` (`label`, `models`, `modelsFetchedAt`, `modelsRefreshing`, `defaultModel`, `cli`, `efforts`, `allowCustomModel`), `reviewerNames` and `defaultReviewer` instead of top-level `models`/`codexDefault`/`reviewer`; `/api/models` takes `?reviewer=`; a save accepts only `reviewers.<name>.…` model and effort paths (the old ones get 400). agy's list is kept in `~/.cross-review/models-agy.json`.
- **Installer**: warns only when none of `codex`, `claude`, `agy` is in PATH; without `codex` it notes that Codex is the default.
- **Going back to 10.3.x**: in each `config.json` that 10.4.0 saved, move `reviewers.codex.model`, `.effort` and `.skills` to the top level, delete `reviewers`, and delete `reviewer` when it is `"claude"` or `"agy"` (or set it to `"codex"`); then `npx @tlelabs/cross-review@10.3.2`. Sessions run by Claude Code or agy stay readable on disk but 10.3.x cannot resume or show them correctly.
- `package.json` and `manifest.json` 10.4.0.

### pack 10.3.1: one hour in In progress
- **Dashboard**: a review waiting for the agent, or stopped with a reviewer thread, leaves In progress after one hour instead of 24 (`ACTIVE_WINDOW_S` 3600) and is listed in History as `no reply` or `stopped`; a resumed review comes back. Nothing is written to the session.

### pack 10.3.0: npm package `@tlelabs/cross-review`
- **Install** with `npx @tlelabs/cross-review` (update: `@latest`); `npx github:lploc94/cross-review` still works. The installer and Settings print the npm command.
- **One version**: `package.json` goes from `5.0.0` to the manifest's version, `10.3.0`.
- **Update check** reads the latest version on npm instead of the manifest on GitHub's `main`; its errors say npm. Installs of 10.2.0 keep reading GitHub, which stays in step.

### pack 10.2.0: plans in `.cross-review/plans/`
- **Plans move**: `loop-plan` writes new plans to `<workspace>/.cross-review/plans/` (it runs `plans --working-dir` first); `loop-implement` finds them there with the same command and never runs a plain markdown file. Plans already elsewhere stay where they are and are not shown on the dashboard; give their path to `loop-implement` to keep using them.
- **Not committed by default**: the folder is git-ignored like the rest of `.cross-review/`; `loop-implement` stages the plan only when git does not ignore it, and ticks the criteria it meets (`- [x]`) in each phase commit. `track_plans: true` (Plans in git) adds the exception.
- **Settings** `track_plans` and `open_plans`; **new command** `plans`; the dashboard scans folders that have only `.cross-review/plans/`; `manifest.json` 10.2.0.

### v15 / pack 10.1.0: dashboard and review settings
- **Settings**: `begin` reads `~/.cross-review/config.json` and `<working_dir>/.cross-review/config.json` for reviewer, model and effort when they are not passed; a broken file fails with `CONFIG_INVALID`. The protocol rule is now "Pass `model` or `effort` only when the user names one or the plan's review checkpoint does; otherwise omit them".
- **Session data**: `inputs/round-NNN.md`, `outputs/times-round-NNN.jsonl`, `state.caller`, `state.ended_at`/`end_outcome`, `state.settings_sources`; `review_begin` may return `dashboard_url` or `dashboard_error`.
- **New command** `dashboard`; `manifest.json` 10.1.0.

### v15: cross-review
- **Renamed**: project, runtime dir and MCP server `codex-review` → `cross-review`; skills `codex-plan-review`, `codex-impl-review`, `codex-commit-review`, `codex-pr-review`, `codex-think-about` → `review-plan`, `review-impl`, `review-commit`, `review-pr`, `review-think`; runner `codex-runner.js` → `review-runner.js`; session dir `.codex-review/` → `.cross-review/`; installer `bin/codex-skill.js` → `bin/cross-review.js`; `--auto` markers `codex-auto-review-*` → `cross-review-*` (old blocks are replaced).
- **Reviewer adapter**: `--reviewer` on `begin`/`init`, `reviewer` on `review_begin`, stored in `state.json` and `meta.json`.
- **Renamed codes**: `init` prints `SESSION:` (was `CODEX_SESSION:`); `CODEX_NOT_FOUND` → `REVIEWER_NOT_FOUND`; failure reason `codex_process_exit` → `reviewer_process_exit`; `next_reason` `codex_running` → `reviewer_running`; analysis templates `claude-*` → `analysis*`, `{CLAUDE_ANALYSIS_FORMAT}` → `{ANALYSIS_FORMAT}`.
- Sessions started before v15 cannot be resumed.
- **Removed `review-commit`**: `review-impl` branch mode reviews unpushed or recent commits (base `@{u}` or `HEAD~N`) and your own PR, with fixes; the installer deletes installed `review-commit` copies that point at this pack's runner. `review-pr` now reviews other people's PRs (`HEAD_REF` placeholder; `COMMIT_COUNT` and `COMMIT_LIST` removed; round 2+ returns ISSUE blocks). `ACCEPTANCE_CRITERIA` (review-plan) and `REVIEW_SCOPE` (review-impl) are gone; `SESSION_CONTEXT` is free text for what the reviewer cannot read itself. review-think no longer snapshots the tree around each round. `manifest.json` 10.0.0.

### v14: Review verbs, MCP server, two clients
- **New verbs** `begin`, `wait`, `reply`, `end` and MCP tools `review_begin/wait/reply/end`; skills no longer drive `init/render/start/poll/resume/finalize` themselves (the low-level commands are unchanged).
- **Verdict parsing**: verdict-only output is parsed as `format: "review"` with no blocks; `finalize` uses only the last round's verdict and fails when it has none.
- **Formats removed**: `codebase-cross` (CROSS blocks) and `security-review`; RESPONSE-only output is now `format: "response"` (was `codebase-validation`).
- **Reviewer sandbox**: the verbs start and resume Codex with `danger-full-access`; `resume` now passes the stored sandbox (`-c sandbox_mode=...`).
- **Installer**: installs Codex copies to `~/.agents/skills`, removes this pack's copies from `$CODEX_HOME/skills`, installs the MCP SDK and registers the MCP server with Claude Code and Codex. `shared/flavor-text.md`, `shared/protocol.md` and per-skill `references/protocol.md` are gone.

### v10–v13
- v13: runner-centric architecture; JSON-only output; `finalize`, `status`, `render`; runner manages all session state; `manifest.json` 7.0.0.
- v12: unified session directories `.codex-review/sessions/{skill}-{yyyymmdd}-{NNN}/`; `init` and `resume`.
- v11: `--format` removed; `review.md` is the only output.
- v10: `review.txt` renamed to `review.md`.

## Verification

1. Development Commands above: both gates exit 0
2. `node skill-packs/cross-review/scripts/review-runner.js version` prints `15`
3. Invoke a review skill from a temporary install in Claude Code (`/review-impl`) and Codex (`$review-impl`)

## Releasing

`.github/workflows/ci.yml` runs the tests and a temp-HOME install check on `ubuntu-latest` and `windows-latest` (tests in Git Bash; the Windows install check in pwsh with a temp `HOME`, `USERPROFILE`, `CODEX_HOME` and `npm_config_prefix`), each on Node 22 (the lowest `engines` allows) and 24 for every push to `main` and every pull request; the README shows its badge with the npm version, release, Node and license badges (shields.io, no logos).

`.github/workflows/release.yml` publishes `@tlelabs/cross-review` to npm when a `v<version>` tag is pushed: it checks that the tag, `package.json` and `manifest.json` carry the same version, runs the tests and a temp-HOME install check, packs, publishes with npm trusted publishing (OIDC, provenance; no token) unless that version is already on npm, and creates a GitHub release with the tarball.

1. Bump `version` in `package.json` and `skill-packs/cross-review/manifest.json` together; add a Breaking Changes entry when behavior changes.
2. Commit and push `main`, then `git tag vX.Y.Z && git push origin vX.Y.Z`, and watch the Release workflow.

First-time setup (done once): `npm login`; create the package with a placeholder: in a temp copy (`git archive HEAD | tar -x -C "$T"`), set `version` to `0.0.0-bootstrap.0`, `npm pack`, `npm publish <tgz> --access public --tag bootstrap`. On npmjs.com → `@tlelabs/cross-review` → Settings → Trusted Publisher → GitHub Actions: user `lploc94`, repository `cross-review`, workflow `release.yml`, allow `npm publish`. Push the first real tag within 2 days (npm expires a trusted publisher that no OIDC publish has used). Then `npm unpublish @tlelabs/cross-review@0.0.0-bootstrap.0` (allowed within 72 hours; later, `npm deprecate` it) and `npm dist-tag rm @tlelabs/cross-review bootstrap`.

<!-- gitnexus:start -->
# GitNexus — Code Intelligence

This project is indexed by GitNexus as **codex_skill**. Use the GitNexus MCP tools to understand code, assess impact, and navigate safely.

> If any GitNexus tool warns the index is stale, run `npx gitnexus analyze` in terminal first.

## Always Do

- **MUST run impact analysis before editing any symbol.** Before modifying a function, class, or method, run `gitnexus_impact({target: "symbolName", direction: "upstream"})` and report the blast radius (direct callers, affected processes, risk level) to the user.
- **MUST run `gitnexus_detect_changes()` before committing** to verify your changes only affect expected symbols and execution flows.
- **MUST warn the user** if impact analysis returns HIGH or CRITICAL risk before proceeding with edits.
- When exploring unfamiliar code, use `gitnexus_query({query: "concept"})` to find execution flows instead of grepping. It returns process-grouped results ranked by relevance.
- When you need full context on a specific symbol — callers, callees, which execution flows it participates in — use `gitnexus_context({name: "symbolName"})`.

## When Debugging

1. `gitnexus_query({query: "<error or symptom>"})` — find execution flows related to the issue
2. `gitnexus_context({name: "<suspect function>"})` — see all callers, callees, and process participation
3. `READ gitnexus://repo/codex_skill/process/{processName}` — trace the full execution flow step by step
4. For regressions: `gitnexus_detect_changes({scope: "compare", base_ref: "main"})` — see what your branch changed

## When Refactoring

- **Renaming**: MUST use `gitnexus_rename({symbol_name: "old", new_name: "new", dry_run: true})` first. Review the preview — graph edits are safe, text_search edits need manual review. Then run with `dry_run: false`.
- **Extracting/Splitting**: MUST run `gitnexus_context({name: "target"})` to see all incoming/outgoing refs, then `gitnexus_impact({target: "target", direction: "upstream"})` to find all external callers before moving code.
- After any refactor: run `gitnexus_detect_changes({scope: "all"})` to verify only expected files changed.

## Never Do

- NEVER edit a function, class, or method without first running `gitnexus_impact` on it.
- NEVER ignore HIGH or CRITICAL risk warnings from impact analysis.
- NEVER rename symbols with find-and-replace — use `gitnexus_rename` which understands the call graph.
- NEVER commit changes without running `gitnexus_detect_changes()` to check affected scope.

## Tools Quick Reference

| Tool | When to use | Command |
|------|-------------|---------|
| `query` | Find code by concept | `gitnexus_query({query: "auth validation"})` |
| `context` | 360-degree view of one symbol | `gitnexus_context({name: "validateUser"})` |
| `impact` | Blast radius before editing | `gitnexus_impact({target: "X", direction: "upstream"})` |
| `detect_changes` | Pre-commit scope check | `gitnexus_detect_changes({scope: "staged"})` |
| `rename` | Safe multi-file rename | `gitnexus_rename({symbol_name: "old", new_name: "new", dry_run: true})` |
| `cypher` | Custom graph queries | `gitnexus_cypher({query: "MATCH ..."})` |

## Impact Risk Levels

| Depth | Meaning | Action |
|-------|---------|--------|
| d=1 | WILL BREAK — direct callers/importers | MUST update these |
| d=2 | LIKELY AFFECTED — indirect deps | Should test |
| d=3 | MAY NEED TESTING — transitive | Test if critical path |

## Resources

| Resource | Use for |
|----------|---------|
| `gitnexus://repo/codex_skill/context` | Codebase overview, check index freshness |
| `gitnexus://repo/codex_skill/clusters` | All functional areas |
| `gitnexus://repo/codex_skill/processes` | All execution flows |
| `gitnexus://repo/codex_skill/process/{name}` | Step-by-step execution trace |

## Self-Check Before Finishing

Before completing any code modification task, verify:
1. `gitnexus_impact` was run for all modified symbols
2. No HIGH/CRITICAL risk warnings were ignored
3. `gitnexus_detect_changes()` confirms changes match expected scope
4. All d=1 (WILL BREAK) dependents were updated

## Keeping the Index Fresh

After committing code changes, the GitNexus index becomes stale. Re-run analyze to update it:

```bash
npx gitnexus analyze
```

If the index previously included embeddings, preserve them by adding `--embeddings`:

```bash
npx gitnexus analyze --embeddings
```

To check whether embeddings exist, inspect `.gitnexus/meta.json` — the `stats.embeddings` field shows the count (0 means no embeddings). **Running analyze without `--embeddings` will delete any previously generated embeddings.**

> Claude Code users: A PostToolUse hook handles this automatically after `git commit` and `git merge`.

## CLI

| Task | Read this skill file |
|------|---------------------|
| Understand architecture / "How does X work?" | `.claude/skills/gitnexus/gitnexus-exploring/SKILL.md` |
| Blast radius / "What breaks if I change X?" | `.claude/skills/gitnexus/gitnexus-impact-analysis/SKILL.md` |
| Trace bugs / "Why is X failing?" | `.claude/skills/gitnexus/gitnexus-debugging/SKILL.md` |
| Rename / extract / split / refactor | `.claude/skills/gitnexus/gitnexus-refactoring/SKILL.md` |
| Tools, resources, schema reference | `.claude/skills/gitnexus/gitnexus-guide/SKILL.md` |
| Index, status, clean, wiki CLI commands | `.claude/skills/gitnexus/gitnexus-cli/SKILL.md` |

<!-- gitnexus:end -->
