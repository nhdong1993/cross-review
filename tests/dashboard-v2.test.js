// Dashboard v2 (dashboard-v2/): sessions told as handoffs, the replay clock, and its read-only server.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { clip, firstLine, relay, sides } from "../dashboard-v2/relay.mjs";
import { startV2, withoutLists } from "../dashboard-v2/server.mjs";
import { shellCommands, testQueue, testRuns } from "../dashboard-v2/tests.mjs";
import { buildTimeline, fateOf, realAt, stateAt } from "../dashboard-v2/timeline.js";
import { createListWatcher } from "../skill-packs/cross-review/scripts/lib/dashboard/server.js";
import { readSession } from "../skill-packs/cross-review/scripts/lib/dashboard/model.js";
import { buildFixture, buildPlans, buildReviewerFixture, writeSession } from "./helpers/dashboard-fixture.js";

const NOW = 1_797_000_000;
const LIVE = 4242;
const isAlive = pid => pid === LIVE;
const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
let tmp, root, fx;

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dash-v2-")));
  process.env.HOME = process.env.USERPROFILE = path.join(tmp, "home");
  root = path.join(tmp, "projects");
  fs.mkdirSync(process.env.HOME);
  fx = buildFixture(root, { now: NOW, livePid: LIVE });
  buildReviewerFixture(root, { now: NOW });
});
after(() => {
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const tell = dir => relay(readSession(dir), { now: NOW, isAlive });
const words = slips => Object.fromEntries(Object.entries(slips || {}).map(([id, [, word]]) => [id, word]));

/** Every slip leaves from the desk it lies on; returns the state after the last handoff. */
function follow(r) {
  const tl = buildTimeline([{ ...r, key: "k" }]);
  for (const e of tl.evs) {
    const held = stateAt(tl, e.v - 1e-6).sessions.k.slips;
    for (const id of Object.keys(e.go)) if (id !== "M" && held[id]) assert.equal(held[id].holder, e.from, `${r.id}: ${id} at "${e.text}"`);
    for (const id of Object.keys(e.settle || {})) assert.ok(held[id] && !held[id].closed, `${r.id}: settles ${id}, which is there and open`);
  }
  return stateAt(tl, tl.end).sessions.k;
}

test("a review as handoffs: raised, fixed and disputed, verified and withdrawn, approved, returned", () => {
  const r = tell(fx.sessions.approved);
  assert.deepEqual(r.events.map(e => [e.from, e.to, words(e.go), words(e.settle), e.text]), [
    ["you", "claude", { Q: "asked" }, {}, "asked for this"],
    ["claude", "codex", { T: "handed over" }, {}, "asked for a review"],
    ["codex", "claude", { 1: "raised", 2: "raised" }, {}, "raised 2 issues"],
    ["claude", "codex", { 1: "fixed", 2: "disputed" }, {}, "fixed 1 issue, disputed 1"],
    ["codex", "claude", { 3: "raised" }, { 1: "verified", 2: "withdrawn" }, "verified 1, withdrew 1, raised 1 new"],
    ["claude", "codex", { 3: "fixed" }, {}, "fixed 1 issue"],
    ["codex", "claude", { T: "approved" }, { 3: "verified" }, "approved: verified 1"],
    ["claude", "you", { Q: "returned" }, {}, "returned the result"],
  ]);
  assert.equal(r.events.at(-1).end, "approved");
  assert.equal(r.items[1].where, "scripts/lib/config.js:41");
  const end = follow(r);
  assert.ok(Object.values(end.slips).every(x => x.closed), "nothing is left open");
});

test("a running round is still with the reviewer; its activity has real times", () => {
  const r = tell(fx.sessions.running);
  const last = r.events.at(-1);
  assert.deepEqual([last.from, last.to, words(last.go), last.end], ["claude", "codex", { 3: "fixed" }, undefined]);
  assert.equal(follow(r).turn, "codex");
  assert.ok(r.acts.length > 3 && r.acts.every(([t], i) => t > NOW - 2000 && (!i || t >= r.acts[i - 1][0])));
});

test("a stopped round gives the slips back unchecked; a stalemate goes to you", () => {
  const stopped = tell(fx.sessions.stopped);
  assert.deepEqual(words(stopped.events.at(-1).go), { 3: "not checked" });
  const slip = follow(stopped).slips[3];
  assert.deepEqual([slip.holder, slip.tone, slip.closed], [stopped.caller.id, "fixed", null], "it keeps the colour of the fix nobody checked");
  const stale = tell(fx.sessions.stalemate);
  assert.deepEqual([stale.events.at(-1).to, stale.events.at(-1).go], ["you", { Q: ["blocked", "yours to decide"] }]);
});

test("every kind of stored session keeps its slips where they lie", () => {
  for (const dir of Object.values(fx.sessions)) follow(tell(dir));
});

test("a round without a verdict hands the open issues back, an unanswered issue travels too, the caller's consensus settles the rest", () => {
  const issue = n => `### ISSUE-${n}: Gap ${n}\n- Category: correctness\n- Severity: low\n- Location: a.js:${n}\n- Problem: Invented.\n`;
  const sess = path.join(tmp, "edge", ".cross-review", "sessions");
  const round = (i, review) => ({ status: "completed", started: NOW - 3000 + i * 300, elapsed: 60, review });
  const silent = tell(writeSession(sess, "review-impl-20261201-001", {
    skill: "review-impl", mode: "working-tree", created: NOW - 3000,
    inputs: ["## USER_REQUEST\nInvented.\n", "## FIXED_ITEMS\nISSUE-1: Gap 1 — fixed in a.js:1\n\n## DISPUTED_ITEMS\nNone\n", "## FIXED_ITEMS\nISSUE-2: Gap 2 — fixed in a.js:2\n\n## DISPUTED_ITEMS\nNone\n"],
    rounds: [round(0, `${issue(1)}\n${issue(2)}\n### VERDICT\n- Status: REVISE\n- Reason: Two gaps.\n`), round(1, "I looked around."), round(2, "### VERDICT\n- Status: APPROVE\n- Reason: Fine.\n")],
  }));
  assert.deepEqual(silent.events.slice(3, 6).map(e => words(e.go)), [
    { 1: "fixed", 2: "not answered" }, { 1: "not checked", 2: "not checked" }, { 1: "not answered", 2: "fixed" },
  ]);
  assert.ok(Object.values(follow(silent).slips).filter(x => x.word !== "asked").every(x => x.closed));

  const debate = tell(writeSession(sess, "review-think-20261201-001", {
    skill: "review-think", created: NOW - 3000, meta: "CONSENSUS", inputs: ["## QUESTION\nInvented?\n"], state: { ended_at: NOW - 2000, end_outcome: "finalized" },
    rounds: [round(0, "### Position\nYes.\n\n### Suggested Status\nCONTINUE\n")],
  }));
  assert.deepEqual(words(debate.events.at(-1).settle), { T: "settled" });
  assert.ok(Object.values(follow(debate).slips).every(x => x.closed));
});

test("a peer's verdict is advice: only the caller's end settles a debate, and DONE ends only a delegated task", () => {
  const sess = path.join(tmp, "verdicts", ".cross-review", "sessions");
  const issue = "### ISSUE-1: Gap\n- Category: correctness\n- Severity: low\n- Location: a.js:1\n- Problem: Invented.\n\n";
  const one = (id, skill, review, more = {}) => tell(writeSession(sess, id, {
    skill, created: NOW - 900, inputs: ["## QUESTION\nInvented?\n\n## USER_REQUEST\nInvented.\n\n## TASK\nInvented.\n"], rounds: [{ status: "completed", started: NOW - 900, elapsed: 60, review }], ...more,
  }));
  const says = s => `### Position\nYes.\n\n### Key Insights\n- One.\n\n### Suggested Status (advisory)\n- ${s}\n`;
  const ended = { state: { ended_at: NOW - 100, end_outcome: "finalized" } };

  const advice = one("review-think-20261202-001", "review-think", says("CONSENSUS"));
  assert.deepEqual([advice.events.at(-1).text, words(advice.events.at(-1).go), advice.over], ["suggested consensus", { T: "answered" }, false]);
  assert.equal(follow(advice).slips.T.closed, null);
  const split = one("review-think-20261202-002", "review-think", says("CONSENSUS"), { ...ended, meta: "STALEMATE" });
  assert.deepEqual(split.events.slice(-2).map(e => e.text), ["suggested consensus", "left the decision to you"]);

  const done = one("review-impl-20261202-001", "review-impl", `${issue}### VERDICT\n- Status: DONE\n- Reason: Odd.\n`, { mode: "working-tree" });
  assert.equal(done.events.at(-1).text, "raised 1 issue");
  const task = one("delegate-impl-20261202-001", "delegate-impl", "### SUMMARY\nBuilt.\n\n### VERDICT\n- Status: DONE\n- Reason: Built.\n");
  assert.deepEqual([task.events.at(-1).text, words(task.events.at(-1).go)], ["finished the task", { T: "done" }]);

  const pr = one("review-pr-20261202-001", "review-pr", `${issue}### VERDICT\n- Status: CONTINUE\n- Reason: One.\n`, { ...ended, meta: "CONSENSUS" });
  assert.deepEqual(words(pr.events.at(-1).settle), { 1: "settled", T: "settled" });
  assert.ok(Object.values(follow(pr).slips).every(x => x.closed), "the task the reviewer still held is done too");
});

test("a session ended before any round settles nothing it never had", () => {
  const dir = path.join(tmp, "zero", ".cross-review", "sessions", "review-impl-20261203-001");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ skill_name: "review-impl", round: 0, created_at: NOW - 60, ended_at: NOW - 50, reviewer: "codex" }));
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ verdict: "APPROVE" }));
  const r = tell(dir);
  assert.ok(r.events.every(e => !Object.keys(e.settle || {}).length));
  follow(r);
});

test("a stopped review shows as stopped until a later round starts", () => {
  const r = tell(fx.sessions.stopped);
  assert.equal(follow(r).stopped, true);
  const resumed = { ...r, events: [...r.events, { t: NOW, r: 4, from: r.caller.id, to: r.worker.id, go: {}, text: "answered" }] };
  assert.equal(follow(resumed).stopped, false);
});

test("a long round never crowds out a short one's activity", () => {
  const act = n => Array.from({ length: n }, (_, i) => ({ kind: "command", command: `echo ${i}`, exit: 0 }));
  const sess = path.join(tmp, "acts", ".cross-review", "sessions");
  for (const n of [149, 150, 151, 152, 400]) {
    const r = tell(writeSession(sess, `review-impl-20261204-${n}`, {
      skill: "review-impl", mode: "working-tree", created: NOW - 9000, inputs: ["## USER_REQUEST\nInvented.\n"],
      rounds: [act(1), act(n)].map((acts, i) => ({ status: "completed", started: NOW - 9000 + i * 4000, elapsed: 3000, acts, review: "### VERDICT\n- Status: REVISE\n- Reason: More.\n" })),
    }));
    assert.ok(r.acts.some(a => a[0] < NOW - 5000), `round 1 keeps its line beside ${n}`);
    assert.ok(r.acts.length <= 150);
    assert.deepEqual(r.acts.slice(-3).map(a => a[1]), [n - 3, n - 2, n - 1].map(i => `Ran echo ${i}`), "the newest three are the real last three");
  }
});

test("text is shown as it was written: a cut is marked, nothing else changes", () => {
  for (const literal of ["Run `node --test \"tests/*.test.js\"`. Then stop.", "src/**/a.js and x**2, jobs[i](x)", "Keep `const empty = ``;`", "`printf 'a.  b'`"]) assert.equal(firstLine(literal), literal);
  assert.equal(firstLine("Keep `` const x = `a` +\n`b`; `` here."), "Keep `` const x = `a` + …");
  assert.equal(firstLine("\n  One line.\n"), "One line.");
  assert.equal(firstLine(undefined), "");
  assert.equal(clip(`${"x".repeat(109)}😀😀😀`), `${"x".repeat(109)}😀…`);
  const r = tell(fx.sessions.approved);
  assert.equal(r.title, "Review phase 2 of `dashboard-plan.md` before moving on.");
  assert.equal(r.events[0].say, r.title);
});

test("a command counts as a test run when it runs one, however it is wrapped, and not when it only names one", () => {
  const runs = { // written as reviewers write them
    "/bin/zsh -lc 'cd web && ~/.agents/bin/test-slot npx vitest run src/a.test.ts'": ["npx vitest run src/a.test.ts"],
    "~/.agents/bin/test-slot env GOFLAGS=-mod=mod go test -count=1 -run 'TestA|TestB' ./internal/x 2>&1 | tail -5": ["go test -count=1 -run 'TestA|TestB' ./internal/x"],
    'slot="$HOME/.agents/bin/test-slot"; "$slot" go -C backend test ./...': ["go -C backend test ./..."],
    'env -u DATABASE_URL CI=1 "$py" -B -m pytest -q tests/unit': ["$py -B -m pytest -q tests/unit"],
    "node --test --test-name-pattern 'a b' tests/x.test.js": ["node --test --test-name-pattern 'a b' tests/x.test.js"],
    "npm --prefix web test": ["npm --prefix web test"], "npm run test:unit": ["npm run test:unit"], "pnpm exec playwright test a.spec.ts": ["pnpm exec playwright test a.spec.ts"], "pnpm --dir web vitest run": ["pnpm --dir web vitest run"],
    "node node_modules/vitest/vitest.mjs run": ["node node_modules/vitest/vitest.mjs run"], "node tests/dashboard-ui.mjs": ["node tests/dashboard-ui.mjs"],
    "scripts/test-backend.sh --only TestA > out.log": ["scripts/test-backend.sh --only TestA"], "cargo test --locked": ["cargo test --locked"], "swift test -j 2": ["swift test -j 2"],
    "if go test ./a; then echo ok; fi": ["go test ./a"], 'out="$(go test ./a 2>&1)"; echo "$out"': ["go test ./a"],
    // quoted scripts, a here-document that ends at once, what is forwarded to the tests
    '~/.agents/bin/test-slot node "$PWD/tests/x-ui.mjs" live': ["node $PWD/tests/x-ui.mjs live"],
    "cat <<E\nE\ngo test ./...\ncat <<E\nnpm test\nE": ["go test ./..."],
    "go test ./... -args -c": ["go test ./... -args -c"], "npm test -- --help": ["npm test -- --help"],
    // substitutions, sums that look like a here-document, and whose option is whose
    'out="`npm test --silent`"': ["npm test --silent"], "n=$((1 << 2))\nnpm test --silent": ["npm test --silent"], "x=$( (cd a; ls); go test ./a )": ["go test ./a"], "(( n << 2 )); npm test": ["npm test"],
    "bash tests/test-ui.sh -c config": ["bash tests/test-ui.sh -c config"], "bash -o pipefail -c 'npm test | tail'": ["npm test"],
    "vitest -t list run": ["vitest -t list run"], "go test -test.run --help": ["go test -test.run --help"], "pnpm -w test": ["pnpm -w test"], "npm -w web test": ["npm -w web test"], "node --run test": ["node --run test"],
    // each of several, never only the first
    "node test-a.js && node test-b.js; node lint.js && node --test \"tests/*.test.js\"": ["node test-a.js", "node test-b.js", "node --test tests/*.test.js"],
  };
  for (const [command, what] of Object.entries(runs)) assert.deepEqual(testRuns(command), what, command);
  for (const command of ["rg -n 'npm test' README.md", "cat tests/x.test.js", "sed -n 1,80p scripts/test-backend.sh", "test -f tests/a.js && echo yes", "git diff -- tests/", "a=web/tests/run.mjs", "go help test",
    "~/.agents/bin/test-slot go build ./...", "npx tsc --noEmit", "echo 'go test ./...'", "cat <<'EOF' > plan.md\ngo test ./...\nEOF", "cat <<-EOF\n\tgo test ./...\n\tEOF", "node server.mjs --root tests/data", "npm install", "docker exec test-db psql",
    "echo hi # later; npm test", 'bash lint.sh -c "npm test"', "args=(go test ./a)", "node --run build", "node tests/helpers/seed.js", "node -e 'x' tests/a.js", "node --check tests/a.test.js", "",
    // what lists, compiles or explains tests
    "go test -list . ./...", "go test -c ./a", "go test -h", "cargo test --help", "cargo test --no-run", "cargo test -- --list", "vitest list", "vitest -r ./pkg list", "go test -test.list=TestCart ./...", "npx jest --listTests", "python3 -m pytest --collect-only", "pytest --co -q", "npx playwright test --list", "swift test list", "npm test --help"]) assert.deepEqual(testRuns(command), [], command);
  assert.deepEqual(testRuns(undefined), []);
  // whatever is thrown at it, it ends
  const bits = ["'", '"', "\\", "$(", ")", "`", "<<E", "\n", "E", "#", ">", "&", ";", " ", "go test", "<(", "{", "2>&1"];
  let seed = 7;
  for (let n = 0; n < 3000; n++) assert.ok(Array.isArray(shellCommands(Array.from({ length: 12 }, () => bits[(seed = (seed * 48271) % 2147483647) % bits.length]).join(""))));
});

test("a review's tests: from when until when each ran, and how its command ended", () => {
  const sess = path.join(tmp, "ran", ".cross-review", "sessions"), run = (command, exit) => ({ kind: "command", command, exit });
  const acts = [run("cat a.js", 0), run("go test ./a | tail -3", 1), run("npm test && node test-x.js", 0), run("npx vitest run", 0)];
  const at = (id, state, round) => { writeSession(sess, id, { skill: "review-impl", created: NOW - 600, inputs: ["## USER_REQUEST\nCart.\n"], state, rounds: [{ started: NOW - 500, elapsed: 0, acts, ...round }] }); return tell(path.join(sess, id)); };
  // the fixture stamps line n at the round's start + 2n: two lines before the first command, two for each
  const s = n => NOW - 500 + 2 * n, r = at("review-impl-20261222-001", { pid: LIVE }, { status: "running", openLast: true });
  assert.deepEqual(r.tests, [
    { t: s(5), runs: ["go test ./a"], end: "failed", done: s(6) }, { t: s(7), runs: ["npm test", "node test-x.js"], end: "ended", done: s(8) }, { t: s(9), runs: ["npx vitest run"], end: "", done: null }]);
  // the paper on the table does not say how a test ended before it did, nor "passed" for what a pipe hides
  assert.deepEqual(r.acts.filter(a => a[2] === "test").map(a => a[1]), ["Ran tests: go test ./a", "Ran tests: npm test; node test-x.js", "Ran tests: npx vitest run"]);
  // a reviewer that died, unpolled, runs nothing any more
  const dead = at("review-impl-20261222-002", { pid: 1 }, { status: "running", openLast: true });
  assert.match(dead.label, /^stopped/);
  assert.deepEqual([dead.tests.at(-1).end, dead.tests.at(-1).done >= s(9)], ["stopped", true]);
  // an end nobody stamped is the round's, never before the start
  const unstamped = path.join(sess, "review-impl-20261222-003", "outputs", "times-round-001.jsonl");
  at("review-impl-20261222-003", {}, { status: "completed", elapsed: 90, review: "### VERDICT\n- Status: APPROVE\n- Reason: Fine.\n" });
  fs.writeFileSync(unstamped, [[5, NOW - 440]].map(x => JSON.stringify(x)).join("\n"));
  assert.deepEqual(tell(path.dirname(path.dirname(unstamped))).tests.slice(0, 1), [{ t: NOW - 440, runs: ["go test ./a"], end: "failed", done: NOW - 410 }]);
  fs.rmSync(unstamped);
  assert.ok(tell(path.dirname(path.dirname(unstamped))).tests.every(x => x.t === NOW - 500 && x.done === NOW - 410));
  // what only lists tests is a command like any other
  writeSession(sess, "review-impl-20261222-004", { skill: "review-impl", created: NOW - 600, inputs: ["## USER_REQUEST\nCart.\n"], state: {}, rounds: [{ status: "completed", started: NOW - 500, elapsed: 90, acts: [run("go test -list . ./...", 0)], review: "### VERDICT\n- Status: APPROVE\n- Reason: Fine.\n" }] });
  const lists = tell(path.join(sess, "review-impl-20261222-004"));
  assert.deepEqual([lists.tests, lists.acts.find(a => /-list/.test(a[1])).slice(1, 3)], [[], ["Ran go test -list . ./...", "run"]]);
  // a log line stamped after the round's end does not keep its test running
  const late = at("review-impl-20261222-003", {}, { status: "completed", elapsed: 13, review: "### VERDICT\n- Status: APPROVE\n- Reason: Fine.\n" });
  assert.ok(late.tests.every(x => x.done <= NOW - 487), JSON.stringify(late.tests));
});

test("the machine's test queue: what runs and waits, today's count, and no queue at all", () => {
  const today = Date.now() / 1000, midnight = new Date().setHours(0, 0, 0, 0) / 1000;
  const h = (endedAt, exit) => ({ endedAt, repo: "shop", worktree: "", label: "vitest", durS: 4, exit });
  const q = testQueue(() => ({ available: true, history: [h(today, 0), h(today, 1), h(today, null), h(midnight - 1, 1)], runs: [
    { state: "running", label: "go test", repo: "shop", worktree: "shop-fix", queuedAt: 10, runningAt: 20 }, { state: "waiting", label: "custom", repo: "shop", worktree: "", queuedAt: 30, runningAt: null }, { state: "running", exited: true, label: "x", queuedAt: 1, runningAt: 2 }] }));
  assert.deepEqual(q.runs, [{ label: "go test", where: "shop-fix", running: true, since: 20 }, { label: "custom", where: "shop", running: false, since: 30 }]);
  assert.deepEqual([q.today, q.more, q.failed, q.ended.map(x => x.failed)], [3, false, 1, [false, true, false, true]], "an exit nobody recorded is no failure");
  assert.equal(testQueue(() => ({ available: true, runs: [], history: [h(today, 0)] })).more, true, "a history all of today may have lost older rows");
  assert.equal(testQueue(() => ({ available: false })), null);
  assert.deepEqual(testQueue(() => ({ available: true, runs: [], history: null })), { error: false, runs: [], today: 0, more: false, failed: 0, ended: null }, "a history that cannot be read is not an empty one");
  assert.equal(testQueue(() => ({ available: true, runs: [], history: Array.from({ length: 100 }, () => h(today, 1)) })).ended.length, 100, "every failure counted can be found");
});

test("seats: a CLI that calls itself gets a second one; unknown callers and odd names are safe", () => {
  const { caller, worker } = sides({ caller: { name: "codex-mcp-client", title: "Codex" }, reviewer: "codex" });
  assert.deepEqual([caller.id, worker.id, worker.twin], ["codex", "codex~2", "codex"]);
  assert.equal(sides({ caller: null, reviewer: "grok" }).caller.id, "unknown");
  const odd = sides({ caller: { name: "constructor", title: null }, reviewer: "toString" });
  assert.deepEqual([odd.caller.id, odd.worker.id], ["other:constructor", "other:toString"]);
  for (const reviewer of [42, "", " ", null, ["codex"], { toString: "bad" }]) {
    assert.deepEqual(sides({ caller: { name: " ", title: "" }, reviewer }).worker, { id: "other:", name: "Unknown agent", chip: "?", face: "unknown" });
  }
});

test("a session says which model and effort its reviewer runs at; one that names no model runs its CLI's default", () => {
  const ran = s => { const { model, effort } = sides(s); return [model, effort]; };
  assert.deepEqual(ran({ reviewer: "codex", model: "vip/gpt-6-astra", effort: "xhigh" }), ["vip/gpt-6-astra", "xhigh"]);
  assert.deepEqual(ran({ caller: { name: "codex-mcp-client" }, reviewer: "codex", model: null, effort: null }), ["Codex default", ""]);
  assert.deepEqual(ran({ reviewer: "agy", model: { odd: 1 }, effort: 7 }), ["Antigravity default", ""]); // a damaged state.json
  const running = tell(fx.sessions.running);
  assert.deepEqual([running.model, running.effort], ["Codex default", "xhigh"]);
});

test("agreeing on a finding does not settle it: what became of an issue is its last review word", () => {
  const review = "### ISSUE-1: Empty header\n- Category: bug\n- Severity: high\n- Location: src/a.js:1\n- Problem: Invented.\n\n### Overall Assessment\n- Merge recommendation: request changes\n\n### VERDICT\n- Status: CONSENSUS\n- Reason: Agreed.\n";
  const dir = writeSession(path.join(tmp, "agreed", ".cross-review", "sessions"), "review-pr-20261222-001", { skill: "review-pr", created: NOW - 900, meta: "CONSENSUS", inputs: ["PR_TITLE: Add export\n"], state: { ended_at: NOW - 100, end_outcome: "finalized" }, rounds: [{ status: "completed", started: NOW - 900, elapsed: 60, review }] });
  const agreed = follow(tell(dir)).slips[1];
  assert.deepEqual([fateOf(agreed), agreed.tone], [{ word: "raised", settled: false }, "finding"]);
  const { slips } = follow(tell(fx.sessions.approved));
  assert.deepEqual([1, 2, 3].map(n => fateOf(slips[n])), [{ word: "verified", settled: true }, { word: "withdrawn", settled: true }, { word: "verified", settled: true }]);
});

test("the clock: hours become seconds, handoffs keep their order and never leave before they land", () => {
  const { evs, end, ...tl } = buildTimeline(["approved", "running"].map(k => ({ ...tell(fx.sessions[k]), key: k })));
  assert.ok(end < 90, `replays in ${end}s`);
  evs.forEach((e, i) => {
    if (i) assert.ok(e.v >= evs[i - 1].v && e.t >= evs[i - 1].t);
    const before = evs.slice(0, i).findLast(x => x.s === e.s);
    if (before) assert.ok(e.v >= before.v + 1.8);
  });
  assert.equal(realAt({ evs, end, ...tl }, evs[3].v), evs[3].t);
  assert.equal(realAt({ evs, end, ...tl }, end), evs.at(-1).t);
  assert.deepEqual(buildTimeline([]).end, 0);
});

const get = (port, url, headers = {}, method = "GET", sent) => new Promise((resolve, reject) => {
  http.request({ host: "127.0.0.1", port, path: url, headers, method }, res => {
    let body = "";
    res.on("data", c => { body += c; if (/^event: (live|sessions)\ndata: .*\n\n/m.test(body)) { resolve({ status: res.statusCode, headers: res.headers, body }); res.destroy(); } });
    res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
  }).on("error", reject).setTimeout(3000, function () { this.destroy(new Error(`no answer: ${url}`)); }).end(sent);
});
const read = (body, name) => JSON.parse(body.match(new RegExp(`^event: ${name}\\ndata: (.*)$`, "m"))[1]);
const tree = dir => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => {
  const f = path.join(e.parentPath, e.name), s = fs.statSync(f);
  return `${f}:${s.size}:${s.mtimeMs}`;
}).sort();

test("the server asks for its token, serves only its files and sessions, and writes nothing", async () => {
  writeSession(path.join(root, "apps", "blueberry", "harbor-app", ".cross-review", "sessions"), "review-impl-20261222-001", { skill: "review-impl", mode: "working-tree", created: NOW - 60, inputs: ["## USER_REQUEST\nSame name.\n"], state: { pid: LIVE }, rounds: [{ status: "running", started: NOW - 50, elapsed: 0, acts: [] }] });
  buildPlans(fx);
  // a folder that shares its name only with one that is gone, known from the archive
  writeSession(path.join(root, "app", "solo", ".cross-review", "sessions"), "review-impl-20261222-002", { skill: "review-impl", mode: "working-tree", created: NOW - 60, inputs: ["## USER_REQUEST\nHere.\n"], state: { pid: LIVE, model: { toString: "bad" }, reviewer: 42, settings_sources: { effort: { toString: "bad" } } }, rounds: [{ status: "running", started: NOW - 50, elapsed: 0, acts: [] }] });
  const archive = path.join(process.env.HOME, ".cross-review", "history"), key = "00000000-0000-4000-8000-000000000001";
  fs.mkdirSync(archive, { recursive: true });
  fs.writeFileSync(path.join(archive, `${key}.json`), JSON.stringify({ v: 1, history_key: key, id: "review-impl-20261015-901", skill: "review-impl", workspace: path.join(root, "old", "solo"), title: "Gone.", state: "approve", rounds: 2, issues: "1: 1 fixed", issueCount: 1, model: null, reviewer: "codex", reviewerSeconds: 90, createdAt: NOW - 9000, endedAt: NOW - 8900 }));
  const files = tree(tmp);
  const d = await startV2({ root, now: () => NOW, isAlive, tickMs: 50 });
  try {
    assert.equal((await get(d.port, "/")).status, 401);
    assert.equal((await get(d.port, "/board/stream")).status, 401);
    assert.equal((await get(d.port, "/?t=wrong")).status, 401);
    const link = await get(d.port, `/?t=${d.token}`);
    const Cookie = link.headers["set-cookie"][0].split(";")[0];
    assert.deepEqual([link.status, link.headers.location, Cookie.split("=")[0]], [303, "/", "cr2_token"]);
    assert.equal((await get(d.port, "/", { Cookie, Host: "evil.example" })).status, 403);
    assert.match((await get(d.port, "/", { Cookie })).body, /id="lanes"/);
    for (const url of ["/server.mjs", "/avatars/../server.mjs", "/avatars/%2e%2e/server.mjs"]) assert.equal((await get(d.port, url, { Cookie })).status, 404, url);

    const { body } = await get(d.port, "/board/stream", { Cookie });
    const live = read(body, "live"), { past } = read(body, "past");
    assert.ok(live.some(s => s.id === "review-impl-20261015-002" && !s.over));
    assert.ok(past.some(s => s.id === "review-impl-20261015-001") && !past.some(s => live.some(l => l.key === s.key)));

    const told = past.find(s => s.id === "review-impl-20261015-001");
    assert.deepEqual([told.model, told.effort, told.rounds, told.issues, told.outcome], ["Codex default", "high", 3, 3, "3: 2 fixed, 1 withdrawn"]);
    const one = await get(d.port, "/board/session?ws=harbor-app&id=review-impl-20261015-001", { Cookie });
    assert.equal(JSON.parse(one.body).events.length, 8);
    assert.equal((await get(d.port, "/board/session?ws=harbor-app&id=../../x", { Cookie })).status, 404);
    assert.equal((await get(d.port, "/board/session?ws=nowhere&id=review-impl-20261015-001", { Cookie })).status, 404);

    // the shipped dashboard's session page, for the picked task: its own files and four of its reads, nothing else of it
    const page = await get(d.port, "/v1/", { Cookie });
    assert.match(page.body, /id="thread"/);
    assert.match(page.body, /<link rel="stylesheet" href="embed.css">\n<\/head>/);
    assert.equal((await get(d.port, "/v1/app.js", { Cookie })).body, fs.readFileSync(new URL("../skill-packs/cross-review/scripts/lib/dashboard/ui/app.js", import.meta.url), "utf8"));
    const q = "ws=harbor-app&id=review-impl-20261015-001";
    const shown = await get(d.port, `/api/session?${q}`, { Cookie });
    assert.deepEqual([shown.status, JSON.parse(shown.body).id, shown.headers["set-cookie"]], [200, "review-impl-20261015-001", undefined]);
    assert.ok(JSON.parse((await get(d.port, `/api/activity?${q}&round=1`, { Cookie })).body).items.length);
    assert.equal((await get(d.port, `/api/session?${q}`)).status, 401);
    // the whole of v1: the same page with its list, told by this server's own reader; no test queue, and nothing it could save
    assert.match((await get(d.port, "/v1/whole", { Cookie })).body, /^<!doctype html>\n<html class="whole" lang="en">/);
    assert.doesNotMatch(page.body, /class="whole"/);
    const list = read((await get(d.port, "/api/stream?view=list", { Cookie })).body, "sessions");
    assert.ok(list.active.some(s => s.ws === "harbor-app" && s.id === "review-impl-20261015-002") && list.history.some(s => s.id === "review-impl-20261015-001"));
    assert.deepEqual([list.tests, list.plans, list.serverTime], [null, [], NOW]);
    // folders of one name are told apart in the list, and on the session's page
    const twin = "ws=apps%2Fblueberry%2Fharbor-app&id=review-impl-20261222-001";
    const page2 = JSON.parse((await get(d.port, `/api/session?${twin}`, { Cookie })).body);
    assert.deepEqual([page2.ws, page2.wsName, list.active.find(s => s.id === page2.id).wsName], ["apps/blueberry/harbor-app", "apps/blueberry/harbor-app", "apps/blueberry/harbor-app"]);
    const solo = JSON.parse((await get(d.port, "/api/session?ws=app%2Fsolo&id=review-impl-20261222-002", { Cookie })).body);
    assert.deepEqual([solo.wsName, list.active.find(s => s.ws === "app/solo").wsName, live.find(s => s.ws === "app/solo").wsName], ["app/solo", "app/solo", "app/solo"]);
    // what a damaged state.json holds is left out of the session's facts too; what the model built stays
    assert.deepEqual([solo.facts.reviewer, solo.facts.model, solo.facts.sources], ["unknown", null, { effort: null }]);
    assert.equal(JSON.parse(shown.body).facts.caller.title, "Claude Code");
    assert.equal((await get(d.port, "/api/stream?view=list")).status, 401);
    assert.equal((await get(d.port, "/api/stream?view=other", { Cookie })).status, 404);
    for (const url of ["/api/reveal", "/api/workspaces", "/api/avatars/you", "/api/update", "/board/stream", "/"]) assert.equal((await get(d.port, url, { Cookie }, "POST")).status, 405, url);
    for (const method of ["PUT", "DELETE", "OPTIONS"]) assert.equal((await get(d.port, "/api/settings", { Cookie }, method)).status, 405, method);
    for (const url of ["/api/settings", "/api/test-slot", "/api/update/check"]) assert.equal((await get(d.port, url, { Cookie }, "POST")).status, 404, `${url}: only for the Settings page`);
    assert.equal((await get(d.port, "/api/session?ws=nowhere&id=review-impl-20261015-001", { Cookie })).status, 404);
    for (const url of ["/api/settings", "/api/update", "/api/sessions", "/api/avatars", "/v1/../server.js", "/v1/%2e%2e/server.js"]) assert.equal((await get(d.port, url, { Cookie })).status, 404, url);
  } finally {
    await d.close();
  }
  assert.deepEqual(tree(tmp), files);
});

test("a review just approved stays on the table before its end is recorded; one damaged session takes nothing down", async () => {
  const at = path.join(tmp, "fresh"), sess = path.join(at, "shop", ".cross-review", "sessions");
  const round = started => [{ status: "completed", started, elapsed: 60, review: "### VERDICT\n- Status: APPROVE\n- Reason: Fine.\n" }];
  const put = (id, started, more = {}) => writeSession(sess, id, { skill: "review-impl", mode: "working-tree", created: started, inputs: ["## USER_REQUEST\nInvented.\n"], rounds: round(started), ...more });
  put("review-impl-20261205-001", NOW - 200);
  put("review-impl-20261205-002", NOW - 600 - 61);
  put("review-impl-20261205-003", NOW - 90000, { state: { reviewer: { toString: "bad" }, model: { toString: "bad" }, effort: [{}] } });
  const d = await startV2({ root: at, now: () => NOW, isAlive, tickMs: 50 });
  try {
    const { body } = await get(d.port, "/board/stream", { Cookie: `cr2_token=${d.token}` });
    assert.deepEqual(read(body, "live").map(s => [s.id, s.label]), [["review-impl-20261205-001", "approved"]]);
    assert.deepEqual(read(body, "past").past.map(s => s.id), ["review-impl-20261205-002", "review-impl-20261205-003"]);
    // v1's page turns what a row holds into text as it is: only words, numbers and what the model built reach it
    const { history } = read((await get(d.port, "/api/stream?view=list", { Cookie: `cr2_token=${d.token}` })).body, "sessions");
    const bad = history.find(s => s.id === "review-impl-20261205-003");
    assert.deepEqual([bad.reviewer, bad.model, bad.effort], ["unknown", null, null]);
  } finally {
    await d.close();
  }
});

test("a session that cannot be read just now is not gone, and is there again once it can be", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async () => {
  const at = path.join(tmp, "locked"), sess = path.join(at, "shop", ".cross-review", "sessions"), id = "review-impl-20261222-001";
  const put = title => writeSession(sess, id, { skill: "review-impl", created: NOW - 60, inputs: [`## USER_REQUEST\n${title}\n`], state: { pid: LIVE }, rounds: [{ status: "running", started: NOW - 50, elapsed: 0, acts: [] }] });
  const dir = put("Cart."), state = path.join(dir, "state.json");
  fs.symlinkSync(dir, path.join(sess, "review-impl-20261222-002"));
  const d = await startV2({ root: at, now: () => NOW, isAlive });
  const ask = (n = 1) => get(d.port, `/board/session?ws=shop&id=review-impl-20261222-00${n}`, { Cookie: `cr2_token=${d.token}` });
  try {
    assert.equal((await ask()).status, 200);
    for (const [locked, mode] of [[sess, 0o300], [dir, 0o600]]) {
      const was = fs.statSync(locked).mode;
      fs.chmodSync(locked, mode);
      try { assert.equal((await ask()).status, 503, `${path.basename(locked)} ${mode.toString(8)}`); } finally { fs.chmodSync(locked, was); }
      assert.equal((await ask()).status, 200);
    }
    // a failed read is not kept: nothing but the permission changes back
    put("A longer title.");
    fs.chmodSync(state, 0);
    assert.equal((await ask()).status, 503);
    fs.chmodSync(state, 0o600);
    assert.match((await ask()).body, /A longer title/);
    assert.equal((await ask(2)).status, 404, "a link is no session");
    fs.rmSync(dir, { recursive: true });
    assert.equal((await ask()).status, 404);
  } finally {
    await d.close();
  }
});

test("a review running in a git worktree is on the table, in a hidden folder or outside the root", async () => {
  const at = path.join(tmp, "trees"), repo = path.join(at, "lab", "shop");
  const trees = [path.join(repo, ".claude", "worktrees", "a"), path.join(tmp, "elsewhere", "b")];
  const running = title => ({ skill: "review-impl", mode: "working-tree", created: NOW - 60, inputs: [`## USER_REQUEST\n${title}\n`], state: { pid: LIVE }, rounds: [{ status: "running", started: NOW - 50, elapsed: 0, acts: [] }] });
  trees.forEach((dir, i) => {
    writeSession(path.join(dir, ".cross-review", "sessions"), "review-impl-20261222-001", running(`Tree ${i}.`));
    const meta = path.join(repo, ".git", "worktrees", path.basename(dir));
    fs.mkdirSync(meta, { recursive: true });
    // git writes an absolute path, or a relative one with worktree.useRelativePaths
    fs.writeFileSync(path.join(meta, "gitdir"), `${i ? path.relative(meta, path.join(dir, ".git")) : path.join(dir, ".git")}\n`);
  });
  // a removed worktree and one without reviews are no trouble
  for (const [name, link] of [["gone", path.join(tmp, "nowhere", ".git")], ["plain", path.join(at, ".git")]]) {
    fs.mkdirSync(path.join(repo, ".git", "worktrees", name));
    fs.writeFileSync(path.join(repo, ".git", "worktrees", name, "gitdir"), `${link}\n`);
  }
  fs.mkdirSync(path.join(repo, ".git", "worktrees", "empty"));
  const d = await startV2({ root: at, now: () => NOW, isAlive, tickMs: 50 });
  try {
    const Cookie = `cr2_token=${d.token}`;
    // v1's list finds them too, asked first and alone; a session there keeps the folder's name the list gave it
    const list = read((await get(d.port, "/api/stream?view=list", { Cookie })).body, "sessions").active;
    assert.deepEqual(list.map(s => s.title).sort(), ["Tree 0.", "Tree 1."]);
    const live = read((await get(d.port, "/board/stream", { Cookie })).body, "live");
    assert.deepEqual(live.map(s => s.title).sort(), ["Tree 0.", "Tree 1."]);
    // the root may be a worktree itself: .git is then a file, and its sisters are found all the same
    fs.writeFileSync(path.join(trees[0], ".git"), `gitdir: ${path.join(repo, ".git", "worktrees", "a")}\n`);
    fs.writeFileSync(path.join(repo, ".git", "worktrees", "a", "commondir"), "../..\n");
    const inside = await startV2({ root: trees[0], now: () => NOW, isAlive, tickMs: 50 });
    const seen = read((await get(inside.port, "/board/stream", { Cookie: `cr2_token=${inside.token}` }).finally(() => inside.close())).body, "live");
    assert.deepEqual(seen.map(s => s.title).sort(), ["Tree 0.", "Tree 1."]);
    // git init --separate-git-dir: the folder beside the git files is nobody's checkout
    const store = path.join(tmp, "store"), apart = path.join(tmp, "apart");
    fs.mkdirSync(path.join(store, "repo.git"), { recursive: true });
    fs.mkdirSync(apart);
    fs.writeFileSync(path.join(apart, ".git"), `gitdir: ${path.join(store, "repo.git")}\n`);
    writeSession(path.join(store, ".cross-review", "sessions"), "review-impl-20261222-001", running("Unrelated."));
    const alone = await startV2({ root: apart, now: () => NOW, isAlive, tickMs: 50 });
    assert.deepEqual(read((await get(alone.port, "/board/stream", { Cookie: `cr2_token=${alone.token}` }).finally(() => alone.close())).body, "live"), []);
    for (const s of live) assert.equal((await get(d.port, `/board/session?ws=${encodeURIComponent(s.ws)}&id=${s.id}`, { Cookie })).status, 200);
  } finally {
    await d.close();
  }
});

/** A home folder of its own for one test, and what puts a repository into its archive of closed reviews. */
function ownHome(t, name) {
  const home = path.join(tmp, name), was = process.env.HOME;
  process.env.HOME = process.env.USERPROFILE = home;
  fs.mkdirSync(home);
  t.after(() => { process.env.HOME = process.env.USERPROFILE = was; });
  let n = 0;
  return workspace => {
    const dir = path.join(home, ".cross-review", "history"), key = `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify({ v: 1, history_key: key, id: "review-impl-20261015-901", skill: "review-impl", workspace, title: `Closed in ${path.basename(workspace)}.`, state: "approve", rounds: 1, issues: "", issueCount: 0, model: null, reviewer: "codex", reviewerSeconds: 9, createdAt: NOW - 9000, endedAt: NOW - 8900 }));
  };
}

test("a repository outside the root, known from the archive: all its reviews are there, whatever else is damaged", async t => {
  const archive = ownHome(t, "home-far"), far = name => path.join(tmp, "far", name), near = path.join(tmp, "near");
  const review = (dir, n, title, state = {}, round = { status: "running", started: NOW - 50, elapsed: 0, acts: [] }) => writeSession(path.join(dir, ".cross-review", "sessions"), `review-impl-20261222-00${n}`, {
    skill: "review-impl", mode: "working-tree", created: NOW - 9000, inputs: [`## USER_REQUEST\n${title}\n`], state: { pid: LIVE, ...state }, rounds: [round],
  });
  const closed = [{ ended_at: NOW - 8000, end_outcome: "finalized" }, { status: "completed", started: NOW - 8900, elapsed: 60, review: "### VERDICT\n- Status: APPROVE\n- Reason: Fine.\n" }];
  review(path.join(near, "app"), 1, "Near.");
  // a worktree the archive does not name: its repository is what it names
  const link = path.join(far("yard"), ".git", "worktrees", "yard-fix");
  fs.mkdirSync(link, { recursive: true });
  fs.writeFileSync(path.join(link, "gitdir"), `${path.join(far("yard-fix"), ".git")}\n`);
  review(far("yard-fix"), 1, "Yard, before.", ...closed);
  review(far("yard-fix"), 2, "Yard.");
  review(far("later"), 1, "Later, before.", ...closed);
  review(far("closed"), 1, "Closed.", ...closed);
  review(far("stranger"), 1, "Stranger."); // never in the archive
  const gone = path.join(far("yard-fix"), "gone"); // archived below a followed folder: its row comes along, as in v1
  const broken = review(far("broken"), 1, "Broken.");
  fs.truncateSync(path.join(broken, "state.json"), 40);

  let late = 0; // the look for folders goes by the machine's clock, not the sessions'
  for (const o of [performance, Date]) { const clock = o.now.bind(o); t.mock.method(o, "now", () => clock() + late); }
  const d = await startV2({ root: near, now: () => NOW, isAlive, tickMs: 50 });
  t.after(() => d.close());
  const Cookie = `cr2_token=${d.token}`;
  const board = async () => { const { body } = await get(d.port, "/board/stream", { Cookie }); return { live: read(body, "live"), past: read(body, "past").past }; };
  const titles = l => l.map(s => s.title).sort();

  assert.deepEqual(titles((await board()).live), ["Near."], "no archive yet");

  for (const dir of [far("broken"), far("yard"), far("later"), far("closed"), gone]) archive(dir); // the broken one is read first
  fs.writeFileSync(path.join(process.env.HOME, ".cross-review", "history", "00000000-0000-4000-8000-000000000000.json"), "{");
  late += 11000;
  const files = tree(tmp);
  const { live, past } = await board();
  assert.deepEqual([titles(live), titles(past)], [["Near.", "Yard."], ["Closed.", "Later, before.", "Yard, before."]]);
  const list = read((await get(d.port, "/api/stream?view=list", { Cookie })).body, "sessions");
  assert.deepEqual([titles(list.active), titles(list.history)], [["Near.", "Yard."], ["Closed in broken.", "Closed in closed.", "Closed in gone.", "Closed in later.", "Closed.", "Later, before.", "Yard, before."]]);
  const yard = live.find(s => s.title === "Yard.");
  for (const url of ["/board/session", "/api/session"]) assert.equal((await get(d.port, `${url}?ws=${encodeURIComponent(yard.ws)}&id=${yard.id}`, { Cookie })).status, 200, url);
  assert.deepEqual(tree(tmp), files, "nothing is written");

  // a folder that is followed shows a new review at once; one nobody knew yet, at the next look
  review(far("later"), 2, "Later.");
  review(far("new"), 1, "New.");
  archive(far("new"));
  assert.deepEqual(titles((await board()).live), ["Later.", "Near.", "Yard."]);
  late += 11000;
  assert.deepEqual(titles((await board()).live), ["Later.", "Near.", "New.", "Yard."]);
  review(far("later"), 2, "Later.", ...closed);
  assert.deepEqual(titles((await board()).past), ["Closed.", "Later, before.", "Later.", "Yard, before."]);
});

test("reviews outside the root that no archive names: the ones the shipped dashboard finds from the home folder", async t => {
  ownHome(t, "home-wide");
  const home = process.env.HOME, near = path.join(tmp, "wide");
  fs.mkdirSync(near);
  const put = (dir, n, title, state, round) => writeSession(path.join(dir, ".cross-review", "sessions"), `review-impl-20261222-00${n}`, { skill: "review-impl", mode: "working-tree", created: NOW - 900, inputs: [`## USER_REQUEST\n${title}\n`], state, rounds: [{ started: NOW - 800, elapsed: 60, ...round }] });
  const plain = path.join(home, "audits", "shop", "run-2"), working = { status: "running", elapsed: 0, acts: [] };
  put(plain, 1, "Running.", { pid: LIVE }, working);
  put(plain, 2, "Waiting.", {}, { status: "completed", review: "### ISSUE-1: Gap\n- Category: correctness\n- Severity: low\n- Location: a.js:1\n- Problem: Invented.\n\n### VERDICT\n- Status: REVISE\n- Reason: One gap.\n" });
  put(plain, 3, "Stopped.", {}, { status: "stopped" });
  put(path.join(home, "other"), 1, "Same number.", { pid: LIVE }, working);
  put(path.join(home, "a", "b", "c", "deep"), 1, "Too deep.", { pid: LIVE }, working);
  put(path.join(home, "Library", "tool"), 1, "The system's.", { pid: LIVE }, working);
  // what is no file of git's is passed over: reading a pipe would hold the page forever
  if (process.platform !== "win32") {
    fs.mkdirSync(path.join(home, "pipes", "a"), { recursive: true });
    fs.mkdirSync(path.join(home, "pipes", "b", ".git", "worktrees", "w"), { recursive: true });
    execFileSync("mkfifo", [path.join(home, "pipes", "a", ".git"), path.join(home, "pipes", "b", ".git", "worktrees", "w", "gitdir")]);
  }
  const files = tree(tmp);
  const d = await startV2({ root: near, now: () => NOW, isAlive, tickMs: 50 });
  t.after(() => d.close());
  const list = read((await get(d.port, "/api/stream?view=list", { Cookie: `cr2_token=${d.token}` })).body, "sessions");
  const at = (from, l) => l.active.map(s => `${path.resolve(from, s.ws)} ${s.id}`).filter(k => !k.startsWith(path.join(home, "Library"))).sort();
  const shipped = createListWatcher({ root: home, now: () => NOW, isAlive }).snapshot();
  assert.equal(at(home, shipped).length, 4);
  assert.deepEqual(at(near, list), at(home, shipped));
  assert.deepEqual(list.workspaces.map(w => w.name).sort(), ["other", "run-2"]);
  assert.deepEqual(tree(tmp), files, "nothing is written");
});

test("an address that leads elsewhere now: its target is not taken for the folder, nor written", async t => {
  const at = path.join(tmp, "alias"), other = path.join(at, "other"), old = path.join(at, "old"), tree1 = path.join(at, "tree"), repo = path.join(at, "repo"), link = path.join(repo, ".git", "worktrees", "tree");
  const { d, page, home, save } = await withSettings(t, "home-alias", archive => {
    writeSession(path.join(other, ".cross-review", "sessions"), "review-impl-20261222-001", { skill: "review-impl", mode: "working-tree", created: NOW - 9000, inputs: ["## USER_REQUEST\nOther.\n"], state: { ended_at: NOW - 8000 }, rounds: [{ status: "completed", started: NOW - 8900, elapsed: 60, review: "### VERDICT\n- Status: APPROVE\n- Reason: Fine.\n" }] });
    for (const dir of [old, tree1]) fs.symlinkSync(other, dir, "junction"); // both were folders with reviews once
    fs.mkdirSync(link, { recursive: true });
    fs.writeFileSync(path.join(link, "gitdir"), `${path.join(tree1, ".git")}\n`);
    for (const dir of [old, repo]) archive(dir);
  });
  const names = async () => read((await get(d.port, "/api/stream?view=list", page)).body, "sessions").workspaces.map(w => w.name).sort();
  assert.deepEqual(await names(), ["home-alias-far # %é", "orchard", "shop"]);
  assert.equal((await save("/api/settings", { scope: "global", config: { track_plans: true }, touched: ["track_plans"] }))[0], 200);
  assert.equal(fs.existsSync(path.join(other, ".cross-review", ".gitignore")), false);
  assert.equal(fs.existsSync(path.join(home, "..", "home-alias-work", "shop", ".cross-review", ".gitignore")), true, "the folders that are followed are");
});

test("a project is a repository with all its worktrees, wherever they lie", async t => {
  const archive = ownHome(t, "home-projects"), home = process.env.HOME, near = path.join(home, "code"), git = (dir, ...a) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.com", ...a], { cwd: dir, stdio: "ignore" });
  const make = (dir, ...a) => { fs.mkdirSync(dir, { recursive: true }); git(dir, "init", ...a); git(dir, "commit", "--allow-empty", "-m", "x"); return dir; };
  fs.mkdirSync(path.join(home, "store"));
  const shop = make(path.join(near, "shop")), apart = make(path.join(near, "apart"), `--separate-git-dir=${path.join(home, "store", ".git")}`), inner = make(path.join(shop, "vendor", "till"));
  git(make(path.join(near, "solo")), "worktree", "add", path.join(near, "solo-fix")); // reviewed in its worktree only
  git(shop, "worktree", "add", path.join(shop, ".claude", "worktrees", "fix-cart"));
  git(shop, "worktree", "add", "-b", "b", path.join(home, ".agents-trees", "7f3a", "shop"));
  git(apart, "worktree", "add", "-b", "c", path.join(near, "apart-fix"));
  make(path.join(home, "old", "team", "yard"));
  make(path.join(home, "new", "team", "yard"));
  for (const [dir, text] of [["bad", "../shop/.git"], ["dangling", "gitdir: ../gone/.git"]]) { fs.mkdirSync(path.join(near, dir)); fs.writeFileSync(path.join(near, dir, ".git"), text); }
  const where = {
    "code/shop": ["shop", ""], "code/shop/packages/app": ["shop", "packages/app"], "code/shop/vendor/till": ["till", ""],
    "code/shop/.claude/worktrees/fix-cart": ["shop", "fix-cart"], ".agents-trees/7f3a/shop": ["shop", "7f3a"], ".agents-trees/7f3a/shop/packages/app": ["shop", "7f3a/packages/app"],
    "code/apart": ["apart", ""], "code/apart-fix": ["apart", "apart-fix"], "code/solo-fix": ["solo", "solo-fix"], "code/bad": ["bad", ""], "code/dangling": ["dangling", ""], "code/plain": ["plain", ""],
    "audits/shop/run-2": ["shop/run-2", ""], "old/team/yard": ["old/team/yard", ""], "new/team/yard": ["new/team/yard", ""],
  };
  // the ones no look would find are named by the archive; half of the reviews run, half are over
  Object.keys(where).forEach((dir, i) => {
    writeSession(path.join(home, dir, ".cross-review", "sessions"), "review-impl-20261222-001", { skill: "review-impl", mode: "working-tree", created: NOW - 9000, inputs: [`## USER_REQUEST\n${dir}\n`], state: i % 2 ? { ended_at: NOW - 8000 } : { pid: LIVE }, rounds: [i % 2 ? { status: "completed", started: NOW - 8900, elapsed: 60, review: "### VERDICT\n- Status: APPROVE\n- Reason: Fine.\n" } : { status: "running", started: NOW - 50, elapsed: 0, acts: [] }] });
    archive(path.join(home, dir));
  });
  const d = await startV2({ root: near, now: () => NOW, isAlive, tickMs: 50 });
  t.after(() => d.close());
  const { body } = await get(d.port, "/board/stream", { Cookie: `cr2_token=${d.token}` }), all = [...read(body, "live"), ...read(body, "past").past];
  assert.deepEqual(Object.fromEntries(all.map(s => [s.title, [s.projectName, s.tree]])), where);
  const ids = Map.groupBy(all, s => s.project);
  assert.deepEqual([...ids.values()].map(l => l.length).sort(), [1, 1, 1, 1, 1, 1, 1, 1, 2, 5], "one identity for each project");
});

test("the command line finds the reviews outside the root, known from the archive", async t => {
  const archive = ownHome(t, "home-cli"), at = path.join(tmp, "cli"), empty = path.join(at, "empty"), now = Math.floor(Date.now() / 1000);
  fs.mkdirSync(empty, { recursive: true });
  const review = (name, state, threadId, round) => {
    writeSession(path.join(at, name, ".cross-review", "sessions"), "review-impl-20261222-001", { skill: "review-impl", mode: "working-tree", created: now - 9000, inputs: [`## USER_REQUEST\n${name}\n`], threadId, state, rounds: [{ started: now - 9000, elapsed: 60, ...round }] });
    archive(path.join(at, name));
  };
  review("running", { pid: process.pid }, null, { status: "running", acts: [] }); // no thread yet: only its process tells it is alive
  review("forgotten", {}, undefined, { status: "completed", review: "### ISSUE-1: Gap\n- Category: correctness\n- Severity: low\n- Location: a.js:1\n- Problem: Invented.\n\n### VERDICT\n- Status: REVISE\n- Reason: One gap.\n" });
  const files = tree(tmp);
  const child = spawn(process.execPath, [fileURLToPath(new URL("../dashboard-v2/server.mjs", import.meta.url)), "--root", empty, "--no-open"], { stdio: ["ignore", "pipe", "inherit"] });
  const gone = once(child, "exit");
  t.after(() => { child.kill(); return gone; });
  const [line] = await Promise.race([once(createInterface({ input: child.stdout }), "line"), gone.then(() => assert.fail("the server stopped before it gave its link"))]);
  const link = new URL(line.match(/http:\S+/)[0]);
  const Cookie = (await get(link.port, link.pathname + link.search)).headers["set-cookie"][0].split(";")[0];
  const list = read((await get(link.port, "/api/stream?view=list", { Cookie })).body, "sessions");
  assert.deepEqual([list.active.map(s => s.title), list.workspaces.map(w => w.name)], [["running"], ["forgotten", "running"]]);
  assert.deepEqual(tree(tmp), files, "nothing is written");
});

test("the shipped session stream comes without the workspace's list, ends when its source does, and an idle dashboard is put away", async () => {
  const d = await startV2({ root, now: () => NOW, isAlive, tickMs: 50, idleS: .3 });
  const Cookie = `cr2_token=${d.token}`, q = "ws=harbor-app&id=review-impl-20261015-002";
  const settle = async (ok, what) => { for (let i = 0; i < 60 && !ok(); i++) await new Promise(r => setTimeout(r, 50)); assert.ok(ok(), what); };
  try {
    let body = "", ended = false;
    http.get({ host: "127.0.0.1", port: d.port, path: `/api/stream?view=session&${q}`, headers: { Cookie } }, res => {
      res.on("data", c => { body += c; }).on("error", () => {}).on("close", () => { ended = true; });
    });
    await settle(() => /^event: snapshot$/m.test(body), "the stream starts");
    await new Promise(r => setTimeout(r, 700)); // past the idle time: an open stream keeps its dashboard
    assert.deepEqual([d.shipped.size, ended, /event: sessions/.test(body)], [1, false, false]);
    // a session that is not there is said as the shipped server says it
    const none = await get(d.port, "/api/stream?view=session&ws=harbor-app&id=review-impl-20261015-999", { Cookie });
    assert.deepEqual([none.status, JSON.parse(none.body)], [404, { error: "no such session" }]);
    // one lost connection fails alone: the dashboard that serves the stream stays, and stays known
    const before = [...d.shipped.values()], inner = await before[0], real = http.get;
    http.get = (o, ...more) => { const r = real(o, ...more); if (o.port === inner.port) r.destroy(new Error("reset")); return r; };
    await assert.rejects(get(d.port, `/api/session?${q}`, { Cookie })).finally(() => { http.get = real; });
    assert.deepEqual([[...d.shipped.values()][0] === before[0], d.shipped.size, ended], [true, 1, false]);
    await inner.close();
    await settle(() => ended, "the page's stream ends with its source");
    // the next look starts another, and one nobody looks at goes away
    assert.equal((await get(d.port, `/api/session?${q}`, { Cookie })).status, 200);
    assert.equal(d.shipped.size, 1);
    await settle(() => d.shipped.size === 0, "an idle dashboard is closed");
  } finally {
    await d.close();
  }
});

test("lists are taken out of the stream wherever it is cut, and a long one costs its length once", async () => {
  const keep = ["event: snapshot\ndata: {\"round\":1}\n\n", ": ping\n\n", "event: activity\ndata: \"đủ 😀\"\n\n"], list = "event: sessions\ndata: [1,2,3]\n\n";
  const whole = list + keep[0] + list + list + keep[1] + keep[2] + list;
  const out = async chunks => { let s = ""; for await (const c of withoutLists(chunks)) s += c; return s; };
  for (let n = 0; n <= whole.length; n++) assert.equal(await out([whole.slice(0, n), whole.slice(n)]), keep.join(""));
  assert.equal(await out([...whole]), keep.join(""));
  const t0 = performance.now(), part = "x".repeat(65536);
  assert.equal(await out(["event: sessions\ndata: ", ...Array(1024).fill(part), "\n\n", keep[0]]), keep[0]); // 64 MB
  assert.ok(performance.now() - t0 < 1000, "in proportion to its length");
});

test("a lost request is not asked again for someone who left, nor once the server stops", async () => {
  const q = "ws=harbor-app&id=review-impl-20261015-002", nap = ms => new Promise(r => setTimeout(r, ms)), real = http.get;
  for (const leave of ["the page", "the server", null]) {
    const d = await startV2({ root, now: () => NOW, isAlive, tickMs: 50 });
    const Cookie = `cr2_token=${d.token}`;
    try {
      assert.equal((await get(d.port, `/api/session?${q}`, { Cookie })).status, 200);
      const inner = await [...d.shipped.values()][0];
      let asked = 0, status = null;
      http.get = (o, ...more) => { const r = real(o, ...more); if (o.port !== d.port && ++asked === 1) r.destroy(new Error("reset")); return r; };
      const req = real({ host: "127.0.0.1", port: d.port, path: `/api/session?${q}`, headers: { Cookie } }, r => { status = r.statusCode; r.resume(); }).on("error", () => {});
      await nap(60);
      assert.equal(asked, 1);
      if (leave === "the page") { req.destroy(); await nap(60); }
      if (leave === "the server") await d.close(); else await inner.close();
      await nap(300);
      // the third time everyone is still there: its dashboard had closed, and another answers
      assert.deepEqual([asked, status, d.shipped.size], leave ? [1, null, 0] : [2, 200, 1], leave || "nobody left");
    } finally {
      http.get = real;
      await d.close();
    }
  }
});

/** v3's server with Settings on invented model lists and versions, in a home of its own; `far` is a folder outside the root it follows. */
async function withSettings(t, name, before = () => {}) {
  const archive = ownHome(t, name), agents = path.join(tmp, name, ".agents"), was = process.env.CROSS_REVIEW_AGENTS_DIR;
  process.env.CROSS_REVIEW_AGENTS_DIR = agents;
  t.after(() => { if (was === undefined) delete process.env.CROSS_REVIEW_AGENTS_DIR; else process.env.CROSS_REVIEW_AGENTS_DIR = was; });
  fs.mkdirSync(path.join(agents, "run", "test-slot.d"), { recursive: true });
  fs.writeFileSync(path.join(agents, "run", "test-slot.lock"), "");
  const at = path.join(tmp, `${name}-work`), far = path.join(tmp, `${name}-far # %é`);
  for (const ws of [path.join(at, "shop"), path.join(at, "orchard")]) writeSession(path.join(ws, ".cross-review", "sessions"), "review-impl-20261222-001", { skill: "review-impl", mode: "working-tree", created: NOW - 60, inputs: ["## USER_REQUEST\nHere.\n"], state: { pid: LIVE }, rounds: [{ status: "running", started: NOW - 50, elapsed: 0, acts: [] }] });
  writeSession(path.join(far, ".cross-review", "sessions"), "review-impl-20261222-001", { skill: "review-impl", mode: "working-tree", created: NOW - 60, inputs: ["## USER_REQUEST\nFar.\n"], state: { pid: LIVE }, rounds: [{ status: "running", started: NOW - 50, elapsed: 0, acts: [] }] });
  archive(far);
  before(archive);
  const asked = { models: 0, version: 0 };
  const d = await startV2({ root: at, now: () => NOW, isAlive, tickMs: 50, desk: {
    catalogs: { codex: { listModels: async () => (asked.models++, [{ slug: "gpt-6.3-astra", efforts: ["high"], defaultEffort: "high" }]), defaultModel: () => "gpt-6.3-astra" } },
    latestVersion: async () => (asked.version++, "99.0.0"),
  } });
  t.after(() => d.close());
  const base = `http://127.0.0.1:${d.port}`, page = { Cookie: `cr2_token=${d.token}`, Referer: `${base}/v1/settings`, Origin: base };
  await get(d.port, "/board/stream", page); // the map is open: it follows the far folder
  const read = async url => { const r = await get(d.port, url, page); return [r.status, JSON.parse(r.body)]; };
  const save = async (url, body, headers = page) => { const r = await get(d.port, url, headers, "POST", typeof body === "string" ? body : JSON.stringify(body)); return [r.status, r.body.startsWith("{") ? JSON.parse(r.body) : r.body]; };
  const follow = (scope, ws) => ({ scope, ws, config: { open_dashboard: true }, touched: ["open_dashboard"] });
  const config = dir => { try { return JSON.parse(fs.readFileSync(path.join(dir, ".cross-review", "config.json"), "utf8")); } catch { return null; } };
  return { d, base, page, asked, at, far, agents, home: path.join(tmp, name), read, save, follow, config };
}

test("Settings: the shipped page, its six requests, and what it saves", async t => {
  const { d, page, asked, at, far, agents, home, read, save, follow, config } = await withSettings(t, "home-set");
  const html = await get(d.port, "/v1/settings", page);
  assert.match(html.body, /<html class="whole"[^]*\/v3\/popup\.css[^]*\/v3\/popup\.js[^]*id="f-reviewer-set"/);
  assert.equal(html.headers["referrer-policy"], "same-origin");
  assert.match(html.headers["content-security-policy"], /frame-ancestors 'self'/);
  assert.deepEqual([asked.models, d.shipped.size], [0, 0], "the page alone asks nobody");

  const shop = path.join(at, "shop"), orchard = path.join(at, "orchard");
  const [status, s] = await read("/api/settings");
  assert.deepEqual([status, Object.keys(s.workspaces).sort(), s.names[shop], s.testSlot.values.TEST_SLOT_JOBS], [200, [far, orchard, shop].sort(), "shop", 2]);
  assert.ok(!html.body.includes(d.token) && !JSON.stringify(s).includes((await [...d.shipped.values()][0]).token));

  assert.equal((await save("/api/settings", follow("global")))[0], 200);
  assert.equal((await save("/api/settings", { scope: "workspace", ws: far, config: { reviewers: { codex: { effort: "low" } } }, touched: ["reviewers.codex.effort"] }))[0], 200);
  assert.deepEqual([config(home), config(far), config(shop)], [{ open_dashboard: true }, { reviewers: { codex: { effort: "low" } } }, null]);
  assert.equal((await save("/api/test-slot", { key: "TEST_SLOT_WAIT", value: "17" }))[1].values.TEST_SLOT_WAIT, 17);
  assert.match(fs.readFileSync(path.join(agents, "test-slot.conf"), "utf8"), /^TEST_SLOT_WAIT=17$/m);
  // what the shipped code refuses comes back as it says it
  assert.equal((await save("/api/settings", { scope: "global", config: { reviewer: "nobody" }, touched: ["reviewer"] }))[0], 400);
  assert.deepEqual(await save("/api/settings", "{"), [400, { error: "body must be JSON" }]);

  const models = asked.models;
  assert.equal((await read("/api/models?reviewer=codex&refresh=1"))[1].models[0].slug, "gpt-6.3-astra");
  assert.equal(asked.models, models + 1);
  assert.equal((await read("/api/models?reviewer=nobody"))[0], 400);
  assert.equal((await read("/api/update"))[1].latest, null);
  assert.equal(asked.version, 0);
  assert.deepEqual([(await save("/api/update/check", {}))[1].latest, asked.version], ["99.0.0", 1]);
  assert.equal((await read("/api/update?wait=1"))[1].latest, "99.0.0");
  assert.equal(d.shipped.size, 1, "one dashboard behind it all");
});

test("Settings: only this server's own page, with this run's cookie, reads or saves them", async t => {
  const { d, base, page, asked, home, save, follow, config } = await withSettings(t, "home-ref");
  const { Cookie, Referer, Origin } = page, body = JSON.stringify(follow("global")), other = `http://127.0.0.1:${d.port + 1}`;
  const files = tree(path.join(tmp, "home-ref"));
  const tries = [
    [403, { ...page, Host: "evil.example" }], [403, { ...page, Host: `127.0.0.1:${d.port + 1}` }],
    [401, { Referer, Origin }], [401, { ...page, Cookie: "cr2_token=wrong" }],
    [404, { Cookie, Origin }], [404, { ...page, Referer: `${base}/v1/v3` }], [404, { ...page, Referer: `${base}/v1/settings/x` }], [404, { ...page, Referer: `${other}/v1/settings` }], [404, { ...page, Referer: `${base}/` }],
    [403, { Cookie, Referer }], [403, { ...page, Origin: other }], [403, { ...page, Origin: "null" }], [403, { ...page, Origin: "https://evil.example" }],
    [413, { ...page, "Content-Length": 65537 }], [413, { ...page, "Transfer-Encoding": "chunked" }],
  ];
  for (const url of ["/api/settings", "/api/test-slot", "/api/update/check"]) for (const [status, headers] of tries) {
    const sent = headers["Content-Length"] ? " ".repeat(65537) : body;
    assert.equal((await save(url, sent, headers))[0], status, `${url} ${JSON.stringify(headers)}`);
  }
  for (const url of ["/api/settings", "/api/models?reviewer=codex", "/api/update"]) for (const [status, headers] of tries.slice(0, 9)) assert.equal((await get(d.port, url, headers)).status, status, `${url} ${JSON.stringify(headers)}`);
  // v1's other pages ask for the settings in the background
  assert.equal((await get(d.port, "/v1/v3", page)).headers["referrer-policy"], "no-referrer");
  assert.deepEqual([d.shipped.size, asked.models, asked.version, tree(path.join(tmp, "home-ref"))], [0, 0, 0, files], "nothing started, nothing written");
  // the largest that is allowed; and the address people type
  assert.equal((await save("/api/settings", body.padEnd(65536)))[0], 200);
  const named = `http://localhost:${d.port}`;
  assert.equal((await save("/api/settings", body, { Cookie, Host: `localhost:${d.port}`, Origin: named, Referer: `${named}/v1/settings` }))[0], 200);
  assert.deepEqual(config(home), { open_dashboard: true });
});

test("Settings: a folder that is gone or no longer reviewed is never written", async t => {
  const { d, page, at, far, read, save, follow } = await withSettings(t, "home-gone");
  const shop = path.join(at, "shop"), orchard = path.join(at, "orchard"), track = v => ({ scope: "global", config: { track_plans: v }, touched: ["track_plans"] });
  await read("/api/settings");
  const before = [...d.shipped.values()][0];
  // removed while the body of the request is still on its way
  const body = JSON.stringify(follow("workspace", far));
  const late = new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: d.port, path: "/api/settings", method: "POST", headers: { ...page, "Content-Length": Buffer.byteLength(body) } }, r => { r.resume(); resolve(r.statusCode); }).on("error", reject);
    req.write(body.slice(0, 9));
    setTimeout(() => { fs.rmSync(far, { recursive: true }); req.end(body.slice(9)); }, 100);
  });
  assert.deepEqual([await late, fs.existsSync(far)], [400, false]);
  fs.mkdirSync(far); // the path used again for something else
  fs.rmSync(path.join(orchard, ".cross-review"), { recursive: true });
  for (const ws of [far, orchard]) assert.equal((await save("/api/settings", follow("workspace", ws)))[0], 400);
  assert.deepEqual([(await save("/api/settings", track(true)))[0], fs.readdirSync(far), fs.existsSync(path.join(orchard, ".cross-review"))], [200, [], false]);
  assert.match(fs.readFileSync(path.join(shop, ".cross-review", ".gitignore"), "utf8"), /plans/, "the one still followed is kept");
  assert.deepEqual(Object.keys((await read("/api/settings"))[1].workspaces), [shop]);
  await (await before).closed;
  assert.equal(d.shipped.size, 1, "the dashboard that knew them is closed");
  // moved, and its old address now leads to another folder: what is saved for the one is not written in the other
  const elsewhere = path.join(tmp, "home-gone-else");
  fs.mkdirSync(path.join(elsewhere, ".cross-review", "sessions"), { recursive: true });
  fs.renameSync(shop, `${shop}-moved`);
  fs.symlinkSync(elsewhere, shop, "junction");
  assert.equal((await save("/api/settings", follow("workspace", shop)))[0], 400);
  assert.equal((await save("/api/settings", track(false)))[0], 200);
  assert.deepEqual(fs.readdirSync(path.join(elsewhere, ".cross-review")), ["sessions"]);
});

test("Settings: a folder removed while the dashboard behind them starts is not made again", async t => {
  const { d, at, save, follow } = await withSettings(t, "home-start");
  const shop = path.join(at, "shop"), real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (url, o) => {
    const r = await real(url, o);
    if (String(url).endsWith("/api/workspaces") && JSON.parse(o.body).path === shop) fs.rmSync(shop, { recursive: true }); // just made known
    return r;
  };
  assert.deepEqual([(await save("/api/settings", follow("workspace", shop)))[0], fs.existsSync(shop)], [400, false]);
});

test("Settings: a save cut off is not sent again, and a dashboard is closed only after its last request", async t => {
  const { d, at, read, save, follow } = await withSettings(t, "home-cut");
  await read("/api/settings");
  const inner = await [...d.shipped.values()][0], real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  let sent = 0, release;
  globalThis.fetch = async (url, o) => {
    if (o?.method === "POST" && String(url).endsWith("/api/settings")) { sent++; throw new TypeError("cut off"); }
    if (String(url).includes("/api/models")) await new Promise(r => { release = r; });
    return real(url, o);
  };
  assert.deepEqual([(await save("/api/settings", follow("global")))[0], sent], [500, 1]);
  const slow = read("/api/models?reviewer=codex");
  while (!release) await new Promise(r => setTimeout(r, 10));
  fs.rmSync(path.join(at, "orchard"), { recursive: true });
  await read("/api/settings");
  let closed = false;
  inner.closed.then(() => { closed = true; });
  await new Promise(r => setTimeout(r, 100));
  assert.deepEqual([closed, d.shipped.size], [false, 2]);
  release();
  assert.equal((await slow)[0], 200);
  await inner.closed;
  await new Promise(r => setTimeout(r, 0));
  assert.equal(d.shipped.size, 1);
});
