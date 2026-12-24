import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  SKILL_TEMPLATES,
  beginSession,
  capActivities,
  computeNext,
  endSession,
  parseReviewInput,
  hooks,
  replySession,
  skillKind,
  waitSession,
} from "../skill-packs/cross-review/scripts/lib/review-core.js";
import { followInDashboard } from "../skill-packs/cross-review/scripts/lib/dashboard/follow.js";
import { writeFakeCodex } from "./helpers/fake-codex.js";
import { writeFakeClaude } from "./helpers/fake-claude.js";
import { SECRET_MARKER, writeFakeSecurity } from "./helpers/fake-security.js";
import { writeFakeAgy } from "./helpers/fake-agy.js";
import { writeFakeGrok } from "./helpers/fake-grok.js";
import * as codex from "../skill-packs/cross-review/scripts/lib/reviewers/codex.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUNNER = path.join(ROOT, "skill-packs/cross-review/scripts/review-runner.js");
const SKILLS_DIR = path.join(ROOT, "skill-packs/cross-review/skills");

let tmp;
let workDir;
let logPath;
let outputPath;

const savedHome = process.env.HOME;
const savedUserProfile = process.env.USERPROFILE;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "review-core-test-"));
  // begin reads ~/.cross-review/config.json: never the real one
  process.env.HOME = path.join(tmp, "home");
  // os.homedir() reads USERPROFILE on Windows
  process.env.USERPROFILE = process.env.HOME;
  fs.mkdirSync(process.env.HOME);
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  writeFakeCodex(bin);
  writeFakeClaude(bin);
  writeFakeAgy(bin);
  writeFakeGrok(bin);
  writeFakeSecurity(bin);
  workDir = path.join(tmp, "work");
  fs.mkdirSync(workDir);
  logPath = path.join(tmp, "codex-log.jsonl");
  outputPath = path.join(tmp, "codex-output.md");
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
  process.env.FAKE_CODEX_LOG = logPath;
  process.env.FAKE_CODEX_OUTPUT = outputPath;
  process.env.FAKE_CLAUDE_LOG = path.join(tmp, "claude-log.jsonl");
  process.env.FAKE_CLAUDE_OUTPUT = path.join(tmp, "claude-output.md");
  process.env.FAKE_AGY_LOG = path.join(tmp, "agy-log.jsonl");
  process.env.FAKE_AGY_OUTPUT = path.join(tmp, "agy-output.md");
  process.env.FAKE_GROK_LOG = path.join(tmp, "grok-log.jsonl");
  process.env.FAKE_GROK_OUTPUT = path.join(tmp, "grok-output.md");
  process.env.FAKE_SECURITY_LOG = path.join(tmp, "security-log.jsonl");
  process.env.FAKE_SECURITY_TOKEN_FILE = path.join(tmp, "keychain-token");
});

after(() => {
  process.env.HOME = savedHome;
  if (savedUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = savedUserProfile;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function setCodexOutput(text) {
  fs.writeFileSync(outputPath, text);
}

function codexCalls() {
  if (!fs.existsSync(logPath)) return [];
  return fs.readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l));
}

function resetLog() {
  fs.rmSync(logPath, { force: true });
}

// Input supplying every placeholder of the skill, so required ones are always present.
function inputFor(skill, tag) {
  const md = fs.readFileSync(path.join(SKILLS_DIR, skill, "references", "prompts.md"), "utf8");
  const names = [...new Set([...md.matchAll(/\{([A-Z][A-Z_0-9]+)\}/g)].map(m => m[1]))]
    .filter(n => n !== "OUTPUT_FORMAT" && n !== "ANALYSIS_FORMAT");
  return names.map(n => `## ${n}\n${tag}-${n}\nsecond line\n`).join("\n");
}

function renderExpected(skill, template, input) {
  const names = new Set([...fs.readFileSync(path.join(SKILLS_DIR, skill, "references", "prompts.md"), "utf8")
    .matchAll(/\{([A-Z][A-Z_0-9]+)\}/g)].map(m => m[1]));
  const values = parseReviewInput(input, names);
  return execFileSync(process.execPath, [RUNNER, "render", "--skill", skill, "--template", template, "--skills-dir", SKILLS_DIR], {
    input: JSON.stringify(values),
    encoding: "utf8",
  });
}

// ---------- computeNext ----------

const PLAN = { skill_name: "review-plan" };
const PR = { skill_name: "review-pr" };
const THINK = { skill_name: "review-think" };

test("codex matchesCmdline: only `exec` turns of codex, codex.exe or a node-hosted codex.js", () => {
  for (const yes of [
    "codex exec --skip-git-repo-check --json --sandbox danger-full-access -C /w",
    "node /opt/homebrew/bin/codex exec --json",
    // a `#!/usr/bin/env node` script shows this for a moment after it starts
    "/usr/bin/env node /x/bin/codex exec --json",
    "C:\\tools\\codex.exe exec --json",
    "\"C:\\Program Files\\nodejs\\node.exe\" \"C:\\Users\\x y\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js\" exec --json resume t -",
  ]) assert.equal(codex.matchesCmdline(yes), true, yes);
  for (const no of [
    "codex",
    "codex login status",
    "code.exe C:\\x\\codex.md exec",
    "vim codex exec",
    "codex-helper exec --json",
    "/usr/bin/env node /x/bin/codex login status",
    "/usr/bin/env node /x/bin/codex-helper exec --json",
  ]) assert.equal(codex.matchesCmdline(no), false, no);
});

test("computeNext: running tells the caller to keep waiting", () => {
  const r = computeNext({ status: "running" }, PLAN);
  assert.equal(r.next, "running");
  assert.equal(r.next_reason, "reviewer_running");
  assert.match(r.next_action, /nothing notifies you/);
  assert.match(r.next_action, /review_wait/);
});

test("computeNext: APPROVE ends a plan review", () => {
  const r = computeNext({ status: "completed", review: { blocks: [], verdict: { status: "APPROVE" } } }, PLAN);
  assert.deepEqual(r, { next: "done", next_reason: "approved" });
});

test("computeNext: REVISE with issues asks for a response", () => {
  const r = computeNext({ status: "completed", review: { blocks: [{ id: 1 }], verdict: { status: "REVISE" } } }, PLAN);
  assert.equal(r.next, "respond");
});

test("computeNext: issues without a verdict still need a response", () => {
  assert.equal(computeNext({ status: "completed", review: { blocks: [{ id: 1 }], verdict: null } }, PLAN).next, "respond");
});

test("computeNext: completed without verdict or issues asks the user, never done", () => {
  const r = computeNext({ status: "completed", review: { format: "unknown", raw_markdown: "prose" } }, PLAN);
  assert.deepEqual(r, { next: "ask_user", next_reason: "missing_verdict" });
});

test("computeNext: convergence stalemate ends the review", () => {
  const r = computeNext({ status: "completed", review: { blocks: [{ id: 1 }], verdict: { status: "REVISE" } }, convergence: { stalemate: true } }, PLAN);
  assert.deepEqual(r, { next: "done", next_reason: "stalemate" });
});

test("computeNext: STALEMATE status without the convergence flag ends the review", () => {
  const r = computeNext({ status: "completed", review: { blocks: [], verdict: { status: "STALEMATE" } }, convergence: { stalemate: false } }, PR);
  assert.deepEqual(r, { next: "done", next_reason: "stalemate" });
});

test("computeNext: think-about suggested_status STALEMATE ends the review", () => {
  const r = computeNext({ status: "completed", review: { format: "think-about", suggested_status: "STALEMATE" } }, THINK);
  assert.equal(r.next, "done");
});

test("computeNext: RESPONSE-only round of a plan review is answered", () => {
  const r = computeNext({ status: "completed", review: { format: "response", blocks: [{ id: 1, prefix: "RESPONSE" }], verdict: { status: "REVISE" } } }, PLAN);
  assert.equal(r.next, "respond");
});

test("computeNext: peer skill with Codex CONSENSUS goes to cross_check, not done", () => {
  const r = computeNext({ status: "completed", review: { blocks: [], verdict: { status: "CONSENSUS" } } }, PR);
  assert.deepEqual(r, { next: "cross_check", next_reason: "peer_verdict_is_advisory" });
  const t = computeNext({ status: "completed", review: { format: "think-about", suggested_status: "CONSENSUS" } }, THINK);
  assert.equal(t.next, "cross_check");
});

test("computeNext: recoverable runner-deadline timeout", () => {
  const r = computeNext({ status: "timeout", timeout_reason: "runner_deadline", recoverable: true, thread_id: "t", progress_observed: true }, PLAN);
  assert.deepEqual(r, { next: "stopped", next_reason: "recoverable_timeout" });
});

test("computeNext: non-recoverable timeout, failure and stall stop", () => {
  assert.deepEqual(computeNext({ status: "timeout", timeout_reason: "runner_deadline", recoverable: false }, PLAN), { next: "stopped", next_reason: "timeout" });
  assert.deepEqual(computeNext({ status: "failed", failure_reason: "reviewer_process_exit" }, PLAN), { next: "stopped", next_reason: "reviewer_process_exit" });
  assert.deepEqual(computeNext({ status: "stalled", failure_reason: "stalled" }, PLAN), { next: "stopped", next_reason: "stalled" });
});

// ---------- input parsing ----------

test("parseReviewInput: front-matter scalars and multi-line sections", () => {
  const names = new Set(["USER_REQUEST", "DIFF_CONTEXT", "PLAN_PATH"]);
  const v = parseReviewInput("---\nPLAN_PATH: /tmp/p.md\n---\n## USER_REQUEST\nDo X\n\n## DIFF_CONTEXT\n+## NOT_A_KEY\n## Not upper\nend\n", names);
  assert.equal(v.PLAN_PATH, "/tmp/p.md");
  assert.equal(v.USER_REQUEST, "Do X");
  assert.equal(v.DIFF_CONTEXT, "+## NOT_A_KEY\n## Not upper\nend");
});

test("parseReviewInput: scalar lines before the first section count without --- fences", () => {
  const names = new Set(["PLAN_PATH", "BASE_BRANCH", "USER_REQUEST"]);
  const v = parseReviewInput("PLAN_PATH: /tmp/p.md\nBASE_BRANCH: main\nNOTE: ignored\n\n## USER_REQUEST\nDo X\nBASE_BRANCH: stays text\n", names);
  assert.deepEqual(v, { PLAN_PATH: "/tmp/p.md", BASE_BRANCH: "main", USER_REQUEST: "Do X\nBASE_BRANCH: stays text" });
});

test("parseReviewInput: CRLF input parses like LF", () => {
  const names = new Set(["USER_REQUEST", "PLAN_PATH"]);
  const v = parseReviewInput("---\r\nPLAN_PATH: /tmp/plan.md\r\n---\r\n## USER_REQUEST\r\nReview this plan\r\nline 2\r\n", names);
  assert.deepEqual(v, { PLAN_PATH: "/tmp/plan.md", USER_REQUEST: "Review this plan\nline 2" });
});

// ---------- poll: a reviewer this process may not signal ----------

test("poll: a reviewer pid that answers EPERM is alive, not an unexpected exit", t => {
  // pid 1 exists everywhere on POSIX and refuses signals from an ordinary user, as a reviewer
  // started outside a sandbox does for a `wait` run inside one
  let code = null;
  try { process.kill(1, 0); } catch (e) { code = e.code; }
  if (code !== "EPERM") return t.skip(`signal 0 to pid 1 gives ${code || "no error"} here`);
  const dir = fs.mkdtempSync(path.join(tmp, "eperm-"));
  const out = execFileSync(process.execPath, [RUNNER, "init", "--skill-name", "review-plan", "--working-dir", dir], { encoding: "utf8" });
  const sessionDir = out.trim().slice("SESSION:".length);
  const stateFile = path.join(sessionDir, "state.json");
  const now = Math.floor(Date.now() / 1000);
  const state = { ...JSON.parse(fs.readFileSync(stateFile, "utf8")), round: 1, pid: 1, pgid: 0, watchdog_pid: 0, started_at: now, timeout: 18000 };
  fs.writeFileSync(stateFile, JSON.stringify(state));
  fs.writeFileSync(path.join(sessionDir, "rounds.json"), JSON.stringify([{ round: 1, status: "running", started_at: now }]));
  const poll = JSON.parse(execFileSync(process.execPath, [RUNNER, "poll", sessionDir, "--min-interval", "0"], { encoding: "utf8" }));
  assert.equal(poll.status, "running", JSON.stringify(poll));
});

// ---------- .gitignore ----------

test("init writes .cross-review/.gitignore once and never overwrites it", () => {
  const dir = fs.mkdtempSync(path.join(tmp, "gi-"));
  execFileSync(process.execPath, [RUNNER, "init", "--skill-name", "review-plan", "--working-dir", dir], { encoding: "utf8" });
  const gi = path.join(dir, ".cross-review", ".gitignore");
  assert.equal(fs.readFileSync(gi, "utf8"), "*\n");
  fs.writeFileSync(gi, "custom\n");
  execFileSync(process.execPath, [RUNNER, "init", "--skill-name", "review-plan", "--working-dir", dir], { encoding: "utf8" });
  assert.equal(fs.readFileSync(gi, "utf8"), "custom\n");
});

// ---------- begin → wait → reply → wait for every skill/mode ----------

const COMBOS = [];
for (const [skill, entry] of Object.entries(SKILL_TEMPLATES)) {
  for (const [mode, templates] of Object.entries(entry.modes)) {
    COMBOS.push({ skill, mode: mode === "default" ? undefined : mode, templates, peer: entry.peer });
  }
}

test("there are 6 skill/mode combinations", () => {
  assert.equal(COMBOS.length, 6);
});

for (const combo of COMBOS) {
  test(`begin → wait → reply → wait: ${combo.skill}${combo.mode ? ` (${combo.mode})` : ""}`, async () => {
    resetLog();
    setCodexOutput("### ISSUE-1: Something\n- Category: correctness\n- Severity: high\n- Problem: p\n\n### VERDICT\n- Status: REVISE\n- Reason: r\n");
    const input1 = inputFor(combo.skill, "r1");
    const begun = await beginSession({ skill: combo.skill, mode: combo.mode, inputText: input1, workingDir: workDir, model: "model-a", effort: "low" });
    assert.equal(begun.status, "running");
    assert.equal(begun.round, 1);
    // begin returns at once: the result itself says a round is running and what to do about it
    const running = computeNext({ status: "running" });
    assert.deepEqual({ next: begun.next, next_reason: begun.next_reason, next_action: begun.next_action }, running);
    if (combo.peer) {
      assert.equal(begun.analysis_prompt, renderExpected(combo.skill, combo.templates.analysis, input1));
    } else {
      assert.equal(begun.analysis_prompt, undefined);
    }

    const w1 = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
    assert.equal(w1.status, "completed");
    assert.equal(w1.next, combo.peer ? "cross_check" : "respond");
    assert.ok(!("next_action" in w1), "a finished round carries no waiting instruction");

    const input2 = inputFor(combo.skill, "r2");
    const replied = await replySession(begun.session_dir, { inputText: input2, expectedKind: skillKind(combo.skill) });
    assert.equal(replied.round, 2);
    assert.equal(replied.status, "started");
    assert.deepEqual({ next: replied.next, next_reason: replied.next_reason, next_action: replied.next_action }, running);
    const w2 = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
    assert.equal(w2.status, "completed");
    assert.ok(!("next_action" in w2));

    const calls = codexCalls();
    assert.equal(calls.length, 2);
    assert.equal(calls[0].prompt, renderExpected(combo.skill, combo.templates.round1, input1));
    assert.equal(calls[1].prompt, renderExpected(combo.skill, combo.templates.reply, input2));
    // reply without flags reuses the model and effort given to begin
    assert.ok(calls[1].args.includes("resume"));
    const mi = calls[1].args.indexOf("--model");
    assert.ok(mi >= 0 && calls[1].args[mi + 1] === "model-a", `resume args: ${calls[1].args.join(" ")}`);
    assert.ok(calls[1].args.includes("model_reasoning_effort=low"));

    await endSession(begun.session_dir);
  });
}

test("a round that failed mid-turn resumes the same reviewer thread after review_end", async () => {
  resetLog();
  process.env.FAKE_CODEX_FAIL = "You've hit your usage limit.";
  let begun;
  try {
    begun = await beginSession({ skill: "review-impl", mode: "working-tree", inputText: inputFor("review-impl", "q1"), workingDir: workDir });
    const failed = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
    assert.equal(failed.next, "stopped");
    assert.equal(failed.thread_id, "thread-fake-1");
    await endSession(begun.session_dir);
  } finally {
    delete process.env.FAKE_CODEX_FAIL;
  }

  // After a new login the user asks to resume: the same thread continues, no new session
  setCodexOutput("### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  const replied = await replySession(begun.session_dir, { inputText: inputFor("review-impl", "q2") });
  assert.equal(replied.round, 2);
  assert.equal(replied.thread_id, "thread-fake-1");
  const done = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  assert.equal(done.next, "done");
  const calls = codexCalls();
  assert.equal(calls.length, 2);
  assert.ok(calls[1].args.includes("resume") && calls[1].args.includes("thread-fake-1"), `resume args: ${calls[1].args.join(" ")}`);
  await endSession(begun.session_dir);
});

test("every review skill starts and resumes Codex with full access for verification commands", async () => {
  setCodexOutput("### Key Insights\n- a\n\n### Suggested Status\nCONTINUE\n");
  resetLog();
  const t = await beginSession({ skill: "review-think", inputText: inputFor("review-think", "sb"), workingDir: workDir });
  await waitSession(t.session_dir, { maxWaitSeconds: 30 });
  setCodexOutput("### ISSUE-1: Something\n- Category: correctness\n- Severity: high\n- Problem: p\n\n### VERDICT\n- Status: REVISE\n");
  const p = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "sb"), workingDir: workDir });
  await waitSession(p.session_dir, { maxWaitSeconds: 30 });
  await replySession(p.session_dir, { inputText: inputFor("review-plan", "sb2") });
  await waitSession(p.session_dir, { maxWaitSeconds: 30 });
  const calls = codexCalls();
  assert.equal(calls.length, 3);
  const [thinkStart, planStart, planResume] = calls;
  for (const call of [thinkStart, planStart]) {
    assert.equal(call.args[call.args.indexOf("--sandbox") + 1], "danger-full-access", call.args.join(" "));
  }
  assert.ok(planResume.args.includes("resume"), "third call resumes the plan review");
  assert.ok(planResume.args.includes('sandbox_mode="danger-full-access"'), planResume.args.join(" "));
  await endSession(t.session_dir);
  await endSession(p.session_dir);
});

test("the session remembers its reviewer; codex is the default", async () => {
  setCodexOutput("### VERDICT\n- Status: REVISE\n");
  const input = inputFor("review-plan", "rv");
  const named = await beginSession({ skill: "review-plan", inputText: input, workingDir: workDir, reviewer: "codex" });
  const unnamed = await beginSession({ skill: "review-plan", inputText: input, workingDir: workDir });
  for (const s of [named, unnamed]) {
    await waitSession(s.session_dir, { maxWaitSeconds: 30 });
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.session_dir, "state.json"), "utf8")).reviewer, "codex");
    await endSession(s.session_dir);
  }
});

test("an unknown reviewer is rejected before any session is created", async () => {
  const sessions = path.join(workDir, ".cross-review", "sessions");
  const before = fs.existsSync(sessions) ? fs.readdirSync(sessions).length : 0;
  // Names an object inherits are not reviewers either
  for (const reviewer of ["nope", "toString", "constructor", "__proto__"]) {
    await assert.rejects(
      beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "x"), workingDir: workDir, reviewer }),
      e => e.code === "UNKNOWN_REVIEWER" && /Available: codex/.test(e.message),
      reviewer,
    );
  }
  assert.equal(fs.existsSync(sessions) ? fs.readdirSync(sessions).length : 0, before);
});

test("a session whose state predates the reviewer field still resumes with codex", async () => {
  resetLog();
  setCodexOutput("### VERDICT\n- Status: REVISE\n");
  const input = inputFor("review-plan", "old");
  const begun = await beginSession({ skill: "review-plan", inputText: input, workingDir: workDir });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  const stateFile = path.join(begun.session_dir, "state.json");
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  delete state.reviewer;
  fs.writeFileSync(stateFile, JSON.stringify(state));
  await replySession(begun.session_dir, { inputText: input });
  const w = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  assert.equal(w.status, "completed");
  assert.ok(codexCalls()[1].args.includes("resume"));
  await endSession(begun.session_dir);
});

test("reply with a new model updates the stored model", async () => {
  resetLog();
  setCodexOutput("### VERDICT\n- Status: REVISE\n");
  const input = inputFor("review-plan", "m");
  const begun = await beginSession({ skill: "review-plan", inputText: input, workingDir: workDir });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  const first = codexCalls()[0];
  assert.ok(!first.args.includes("--model"), "no model given → Codex default");
  await replySession(begun.session_dir, { inputText: input, model: "model-b" });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  await replySession(begun.session_dir, { inputText: input });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  const calls = codexCalls();
  assert.equal(calls[2].args[calls[2].args.indexOf("--model") + 1], "model-b");
  await endSession(begun.session_dir);
});

test("a relative skillsDir is stored absolute, so reply works from another cwd", async () => {
  setCodexOutput("### VERDICT\n- Status: REVISE\n");
  const input = inputFor("review-plan", "rel");
  const cwd = process.cwd();
  process.chdir(ROOT);
  let begun;
  try {
    begun = await beginSession({ skill: "review-plan", inputText: input, workingDir: workDir, skillsDir: "skill-packs/cross-review/skills" });
  } finally {
    process.chdir(cwd);
  }
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  process.chdir(tmp);
  try {
    const replied = await replySession(begun.session_dir, { inputText: input });
    assert.equal(replied.round, 2);
  } finally {
    process.chdir(cwd);
  }
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  await endSession(begun.session_dir);
});

test("wait returns activities from polls made before its deadline", async () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n");
  process.env.FAKE_CODEX_SLOW_MS = "4000";
  try {
    const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "act"), workingDir: workDir });
    await new Promise(r => setTimeout(r, 500));
    const w1 = await waitSession(begun.session_dir, { maxWaitSeconds: 1 });
    assert.equal(w1.status, "running");
    assert.equal(w1.next_action, computeNext({ status: "running" }).next_action);
    assert.ok(w1.activities.length > 0, "activities from the in-call poll are returned");
    const w2 = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
    assert.equal(w2.status, "completed");
    assert.equal(w2.next, "done");
    await endSession(begun.session_dir);
  } finally {
    delete process.env.FAKE_CODEX_SLOW_MS;
  }
});

// ---------- reply on an unpolled round, activity cap, large stdout ----------

const outputLines = dir => {
  const f = path.join(dir, "output.jsonl");
  return fs.existsSync(f) ? completeLines(f) : 0;
};
function withEnv(vars, fn) {
  Object.assign(process.env, vars);
  return fn().finally(() => { for (const k of Object.keys(vars)) delete process.env[k]; });
}

test("reply closes a finished round that nobody waited for", async () => {
  setCodexOutput("### VERDICT\n- Status: REVISE\n");
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "nw"), workingDir: workDir });
  await until(() => !aliveNow(readJson(path.join(begun.session_dir, "state.json")).pid), 15000, "reviewer exit");
  const replied = await replySession(begun.session_dir, { inputText: inputFor("review-plan", "nw2") });
  assert.equal(replied.status, "started");
  assert.equal(replied.next, "running");
  assert.equal(replied.round, 2);
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  await endSession(begun.session_dir);
});

test("reply closes a round that finished after a poll saw it running", async () => {
  setCodexOutput("### VERDICT\n- Status: REVISE\n");
  await withEnv({ FAKE_CODEX_SLOW_MS: "1500" }, async () => {
    const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "pr"), workingDir: workDir });
    await until(() => outputLines(begun.session_dir) >= 2, 15000, "2 output lines");
    assert.equal((await waitSession(begun.session_dir, { maxWaitSeconds: 0 })).status, "running");
    await until(() => !aliveNow(readJson(path.join(begun.session_dir, "state.json")).pid), 15000, "reviewer exit");
    const replied = await replySession(begun.session_dir, { inputText: inputFor("review-plan", "pr2") });
    assert.equal(replied.status, "started");
    assert.equal(replied.round, 2);
    await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
    await endSession(begun.session_dir);
  });
});

test("reply to a running reviewer that has a thread id refuses without a stall tick (safety control)", async () => {
  setCodexOutput("### VERDICT\n- Status: REVISE\n");
  await withEnv({ FAKE_CODEX_SLOW_MS: "8000" }, async () => {
    const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "rr"), workingDir: workDir });
    await until(() => outputLines(begun.session_dir) >= 2, 15000, "2 output lines");
    await waitSession(begun.session_dir, { maxWaitSeconds: 0 });
    const before = readJson(path.join(begun.session_dir, "state.json"));
    await assert.rejects(replySession(begun.session_dir, { inputText: inputFor("review-plan", "rr2") }), { code: "ROUND_STILL_RUNNING" });
    const afterState = readJson(path.join(begun.session_dir, "state.json"));
    assert.equal(afterState.stall_count, before.stall_count);
    assert.ok(aliveNow(afterState.pid), "the reviewer keeps running");
    await endSession(begun.session_dir);
  });
});

test("reply to a running reviewer that has no thread id yet says the round is still running", async () => {
  setCodexOutput("### VERDICT\n- Status: REVISE\n");
  const gate = path.join(tmp, "gate-cold");
  await withEnv({ FAKE_CODEX_CMDS: "1", FAKE_CODEX_NO_THREAD: "1", FAKE_CODEX_GATE: gate }, async () => {
    const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "cs"), workingDir: workDir });
    try {
      await until(() => outputLines(begun.session_dir) >= 3, 15000, "3 output lines");
      await assert.rejects(replySession(begun.session_dir, { inputText: inputFor("review-plan", "cs2") }), { code: "ROUND_STILL_RUNNING" });
      assert.ok(aliveNow(readJson(path.join(begun.session_dir, "state.json")).pid), "the reviewer keeps running");
      assert.equal(readJson(path.join(begun.session_dir, "rounds.json")).length, 1);
    } finally {
      fs.writeFileSync(gate, "");
    }
    await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
    await endSession(begun.session_dir);
  });
});

test("capActivities keeps the newest 20, shortens details and counts what it drops", () => {
  const list = Array.from({ length: 25 }, (_, i) => ({ time: i, type: "command_started", detail: `a${i} ` + "y".repeat(400) }));
  const capped = capActivities(list);
  assert.equal(capped.activities.length, 20);
  assert.equal(capped.activities[0].time, 5);
  assert.ok(capped.activities.every(a => a.detail.length === 153 && a.detail.endsWith("...")));
  assert.equal(capped.activities_omitted, 5);
  assert.deepEqual(capActivities(capped.activities, capped.activities_omitted), capped);
  assert.deepEqual(capActivities([{ time: 1, type: "thinking", detail: "short" }]), { activities: [{ time: 1, type: "thinking", detail: "short" }] });
  assert.equal(capActivities(list, 7).activities_omitted, 12);
});

test("wait caps activities summed over several polls", async () => {
  setCodexOutput("### VERDICT\n- Status: REVISE\n");
  const gate = path.join(tmp, "gate-two-polls");
  await withEnv({ FAKE_CODEX_CMDS: "25", FAKE_CODEX_GATE: gate }, async () => {
    const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "tp"), workingDir: workDir });
    // the first poll must see the whole first burst, or every activity would reach wait in one poll
    await until(() => outputLines(begun.session_dir) >= 52, 15000, "52 output lines");
    const waiting = waitSession(begun.session_dir, { maxWaitSeconds: 60 });
    await until(() => readJson(path.join(begun.session_dir, "state.json")).last_poll_at, 15000, "first poll");
    fs.writeFileSync(gate, "");
    const w = await waiting;
    assert.equal(w.status, "completed");
    // turn.started + 100 command events, newest 20 kept: the last 10 command pairs
    assert.equal(w.activities_omitted, 81);
    const expected = [];
    for (let i = 41; i <= 50; i++) expected.push(`cmd-${i}`, `cmd-${i}`);
    assert.deepEqual(w.activities.map(a => a.detail.split(" ")[0]), expected);
    assert.ok(w.activities.every(a => a.detail.length <= 153));
    await endSession(begun.session_dir);
  });
});

test("wait caps activities when its deadline passes while the round runs", async () => {
  setCodexOutput("### VERDICT\n- Status: REVISE\n");
  const gate = path.join(tmp, "gate-deadline");
  await withEnv({ FAKE_CODEX_CMDS: "25", FAKE_CODEX_GATE: gate }, async () => {
    const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "dl"), workingDir: workDir });
    try {
      await until(() => outputLines(begun.session_dir) >= 52, 15000, "52 output lines");
      const w = await waitSession(begun.session_dir, { maxWaitSeconds: 2 });
      assert.equal(w.status, "running");
      assert.equal(w.activities.length, 20);
      assert.equal(w.activities_omitted, 31);
    } finally {
      fs.writeFileSync(gate, "");
    }
    await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
    await endSession(begun.session_dir);
  });
});

// Pipes are written asynchronously on POSIX (macOS, Linux) and synchronously on Windows
// (https://nodejs.org/docs/latest-v24.x/api/process.html#a-note-on-process-io): without the drain
// before exit, output past 64 KiB is lost on POSIX only.
test("runner output larger than 64 KiB reaches a pipe whole", async () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n");
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "big"), workingDir: workDir });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  await endSession(begun.session_dir);
  const big = "z".repeat(200000) + "END-OF-REVIEW";
  fs.writeFileSync(path.join(begun.session_dir, "final.txt"), JSON.stringify({ status: "completed", round: 1, review: { raw_markdown: big } }));
  const run = (args, input) => new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [RUNNER, ...args], { maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => err ? reject(err) : resolve(stdout));
    child.stdin.end(input || "");
  });
  assert.equal(JSON.parse(await run(["poll", begun.session_dir])).review.raw_markdown, big);
  const value = "w".repeat(100000) + "END-OF-VALUE";
  const rendered = await run(["render", "--skill", "review-plan", "--template", "round1", "--skills-dir", SKILLS_DIR],
    JSON.stringify({ PLAN_PATH: value, USER_REQUEST: "r", SESSION_CONTEXT: "c" }));
  assert.ok(rendered.includes("END-OF-VALUE"), `render output cut at ${rendered.length} characters`);
});

// ---------- end ----------

test("end after APPROVE finalizes a plan review with the last round's verdict", async () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "e"), workingDir: workDir });
  const w = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  assert.equal(w.next, "done");
  const ended = await endSession(begun.session_dir);
  assert.equal(ended.finalized, true);
  assert.equal(ended.verdict, "APPROVE");
  const meta = JSON.parse(fs.readFileSync(path.join(begun.session_dir, "meta.json"), "utf8"));
  assert.equal(meta.verdict, "APPROVE");
});

test("end while a plan review still needs a response only stops", async () => {
  setCodexOutput("### ISSUE-1: x\n- Severity: high\n\n### VERDICT\n- Status: REVISE\n");
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "e"), workingDir: workDir });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  const ended = await endSession(begun.session_dir);
  assert.equal(ended.finalized, false);
  assert.ok(!fs.existsSync(path.join(begun.session_dir, "meta.json")));
});

test("peer end with outcome consensus finalizes as CONSENSUS; without outcome only stops", async () => {
  setCodexOutput("### ISSUE-1: x\n- Severity: low\n\n### Overall Assessment\n- Code quality: ok\n\n### VERDICT\n- Status: CONSENSUS\n");
  const input = inputFor("review-pr", "p");
  const a = await beginSession({ skill: "review-pr", inputText: input, workingDir: workDir });
  await waitSession(a.session_dir, { maxWaitSeconds: 30 });
  const endedA = await endSession(a.session_dir, { outcome: "consensus" });
  assert.equal(endedA.finalized, true);
  assert.equal(endedA.verdict, "CONSENSUS");

  const b = await beginSession({ skill: "review-pr", inputText: input, workingDir: workDir });
  await waitSession(b.session_dir, { maxWaitSeconds: 30 });
  const endedB = await endSession(b.session_dir);
  assert.equal(endedB.finalized, false);
  assert.ok(!fs.existsSync(path.join(b.session_dir, "meta.json")));
});

// ---------- history archive: a summary that outlives the session folder ----------

const historyDir = () => path.join(process.env.HOME, ".cross-review", "history");
const archiveOf = dir => {
  const key = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")).history_key;
  return { key, file: path.join(historyDir(), `${key}.json`) };
};
const ARCHIVE_FIELDS = ["createdAt", "effort", "endedAt", "history_key", "id", "issueCount", "issues", "model", "reviewer", "reviewerSeconds", "rounds", "skill", "state", "title", "v", "workspace"];

test("end archives one allow-listed summary per session under ~/.cross-review/history", async () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  // a non-default effort, so an archive that falls back to the default cannot pass
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "ha"), workingDir: workDir, effort: "low" });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  const ended = await endSession(begun.session_dir);
  assert.equal(ended.archive_warning, undefined);
  const { key, file } = archiveOf(begun.session_dir);
  assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  const rec = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(rec).sort(), ARCHIVE_FIELDS);
  assert.equal(rec.v, 1);
  assert.equal(rec.id, path.basename(begun.session_dir));
  assert.equal(rec.state, "approve");
  assert.equal(rec.rounds, 1);
  assert.equal(rec.effort, "low");
  // the runner records the effort it passed to the reviewer, which the dashboard shows
  assert.equal(JSON.parse(fs.readFileSync(path.join(begun.session_dir, "state.json"), "utf8")).effort_applied, "low");
  assert.equal(rec.workspace, fs.realpathSync(workDir));
  assert.equal(typeof rec.endedAt, "number");
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(historyDir()).mode & 0o777, 0o700);
  }
});

test("an end that only stops archives state stopped", async () => {
  setCodexOutput("### ISSUE-1: x\n- Severity: high\n\n### VERDICT\n- Status: REVISE\n");
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "hs"), workingDir: workDir });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  await endSession(begun.session_dir);
  assert.equal(JSON.parse(fs.readFileSync(archiveOf(begun.session_dir).file, "utf8")).state, "stopped");
});

test("end, reply, end rewrites the same archive with the latest close", async () => {
  setCodexOutput("### ISSUE-1: x\n- Severity: low\n\n### Overall Assessment\n- Code quality: ok\n\n### VERDICT\n- Status: CONSENSUS\n");
  const begun = await beginSession({ skill: "review-pr", inputText: inputFor("review-pr", "hr"), workingDir: workDir });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  await endSession(begun.session_dir, { outcome: "consensus" });
  const { file } = archiveOf(begun.session_dir);
  const first = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(first.state, "consensus");
  assert.equal(first.rounds, 1);
  await replySession(begun.session_dir, { inputText: inputFor("review-pr", "hr2") });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  await endSession(begun.session_dir);
  assert.equal(archiveOf(begun.session_dir).file, file);
  const second = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(second.state, "stopped");
  assert.equal(second.rounds, 2);
  assert.equal(fs.readdirSync(historyDir()).filter(f => f.startsWith(first.history_key)).length, 1);
});

test("end gives a session from before history_key one key on its first end", async () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "hl"), workingDir: workDir });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  const stateFile = path.join(begun.session_dir, "state.json");
  const st = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  delete st.history_key;
  fs.writeFileSync(stateFile, JSON.stringify(st));
  await endSession(begun.session_dir);
  const { key, file } = archiveOf(begun.session_dir);
  assert.ok(key);
  assert.ok(fs.existsSync(file));
});

test("a blocked archive path is a warning, never an end error", async () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "hb"), workingDir: workDir });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  const saved = historyDir() + ".saved";
  if (fs.existsSync(historyDir())) fs.renameSync(historyDir(), saved);
  fs.mkdirSync(path.dirname(historyDir()), { recursive: true });
  fs.writeFileSync(historyDir(), "not a folder");
  try {
    const ended = await endSession(begun.session_dir);
    assert.equal(ended.finalized, true);
    assert.equal(ended.error, undefined);
    assert.ok(ended.archive_warning);
    const st = JSON.parse(fs.readFileSync(path.join(begun.session_dir, "state.json"), "utf8"));
    assert.equal(st.end_outcome, "finalized");
    assert.ok(st.ended_at);
  } finally {
    fs.rmSync(historyDir(), { force: true });
    if (fs.existsSync(saved)) fs.renameSync(saved, historyDir());
  }
});

test("the archive uses the key the session got at init, and makes an existing history folder private", async () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  if (process.platform !== "win32") {
    fs.mkdirSync(historyDir(), { recursive: true });
    fs.chmodSync(historyDir(), 0o755);
  }
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "hk"), workingDir: workDir });
  const initKey = JSON.parse(fs.readFileSync(path.join(begun.session_dir, "state.json"), "utf8")).history_key;
  assert.match(String(initKey), /^[0-9a-f-]{36}$/);
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  await endSession(begun.session_dir);
  assert.ok(fs.existsSync(path.join(historyDir(), `${initKey}.json`)));
  if (process.platform !== "win32") assert.equal(fs.statSync(historyDir()).mode & 0o777, 0o700);
});

test("a malformed history_key or a blocked destination warns, writes nothing and leaves no temp file", async () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  const a = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "hm"), workingDir: workDir });
  await waitSession(a.session_dir, { maxWaitSeconds: 30 });
  const stateFile = path.join(a.session_dir, "state.json");
  const key = JSON.parse(fs.readFileSync(stateFile, "utf8")).history_key;
  fs.writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(stateFile, "utf8")), history_key: [key] }));
  const endedA = await endSession(a.session_dir);
  assert.ok(endedA.archive_warning);
  assert.equal(endedA.error, undefined);
  assert.ok(!fs.existsSync(path.join(historyDir(), `${key}.json`)));

  const b = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "ht"), workingDir: workDir });
  await waitSession(b.session_dir, { maxWaitSeconds: 30 });
  const keyB = JSON.parse(fs.readFileSync(path.join(b.session_dir, "state.json"), "utf8")).history_key;
  fs.mkdirSync(path.join(historyDir(), `${keyB}.json`), { recursive: true });
  try {
    const endedB = await endSession(b.session_dir);
    assert.ok(endedB.archive_warning);
    assert.deepEqual(fs.readdirSync(historyDir()).filter(f => f.endsWith(".tmp")), []);
  } finally {
    fs.rmSync(path.join(historyDir(), `${keyB}.json`), { recursive: true, force: true });
  }
});

test("a linked history folder is refused and its target keeps its mode", { skip: process.platform === "win32" }, async () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "hn"), workingDir: workDir });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  const saved = historyDir() + ".saved";
  if (fs.existsSync(historyDir())) fs.renameSync(historyDir(), saved);
  const target = path.join(tmp, "shared-folder");
  fs.mkdirSync(target, { recursive: true });
  fs.chmodSync(target, 0o755);
  fs.mkdirSync(path.dirname(historyDir()), { recursive: true });
  fs.symlinkSync(target, historyDir());
  try {
    const ended = await endSession(begun.session_dir);
    assert.ok(ended.archive_warning);
    assert.equal(fs.statSync(target).mode & 0o777, 0o755);
    assert.deepEqual(fs.readdirSync(target), []);
  } finally {
    fs.rmSync(historyDir(), { force: true });
    if (fs.existsSync(saved)) fs.renameSync(saved, historyDir());
  }
});

test("an end through a folder alias archives the session's real id", { skip: process.platform === "win32" }, async () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "hy"), workingDir: workDir });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  const alias = path.join(tmp, "session-link");
  fs.symlinkSync(begun.session_dir, alias);
  await endSession(alias);
  assert.equal(JSON.parse(fs.readFileSync(archiveOf(begun.session_dir).file, "utf8")).id, path.basename(begun.session_dir));
});

test("CLI end exits non-zero when finalize fails", async () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n");
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "ef"), workingDir: workDir });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  fs.mkdirSync(path.join(begun.session_dir, "meta.json", "blocker"), { recursive: true });
  let failed = null;
  try {
    execFileSync(process.execPath, [RUNNER, "end", begun.session_dir], { encoding: "utf8" });
  } catch (e) {
    failed = e;
  }
  assert.ok(failed, "end must exit non-zero");
  const out = JSON.parse(failed.stdout);
  assert.equal(out.finalized, false);
  assert.ok(out.error);
});

test("begin rejects a missing or unknown mode", async () => {
  await assert.rejects(
    beginSession({ skill: "review-impl", inputText: "", workingDir: workDir }),
    e => e.code === "INVALID_INPUT",
  );
  await assert.rejects(
    beginSession({ skill: "review-nope", inputText: "", workingDir: workDir }),
    e => e.code === "UNKNOWN_SKILL",
  );
});

// ---------- CLI ----------

test("CLI begin/wait/end round-trip with --input - and version 15", () => {
  assert.equal(execFileSync(process.execPath, [RUNNER, "version"], { encoding: "utf8" }).trim(), "15");
  setCodexOutput("### VERDICT\n- Status: APPROVE\n");
  const begun = JSON.parse(execFileSync(process.execPath, [RUNNER, "begin", "--skill", "review-plan", "--input", "-", "--working-dir", workDir], {
    input: inputFor("review-plan", "cli"),
    encoding: "utf8",
  }));
  assert.equal(begun.status, "running");
  const waited = JSON.parse(execFileSync(process.execPath, [RUNNER, "wait", begun.session_dir, "--max-wait", "30"], { encoding: "utf8" }));
  assert.equal(waited.next, "done");
  const ended = JSON.parse(execFileSync(process.execPath, [RUNNER, "end", begun.session_dir], { encoding: "utf8" }));
  assert.equal(ended.finalized, true);
});

// ---------- records for the dashboard ----------

const readJson = f => JSON.parse(fs.readFileSync(f, "utf8"));
const completeLines = f => (fs.readFileSync(f, "utf8").match(/\n/g) || []).length;
const timesRows = (dir, round) => {
  const f = path.join(dir, "outputs", `times-round-${String(round).padStart(3, "0")}.jsonl`);
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];
};
const lastCount = rows => (rows.length ? rows[rows.length - 1][0] : 0);
const aliveNow = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(cond, ms, label) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.fail(`timed out waiting for ${label}`);
}

test("begin and reply keep each round's raw input", async () => {
  setCodexOutput("### ISSUE-1: x\n- Severity: high\n\n### VERDICT\n- Status: REVISE\n");
  const a = "---\nPLAN_PATH: /tmp/a-plan.md\n---\n## USER_REQUEST\nfirst  round\r\n\ttabs kept\n";
  const b = "PLAN_PATH: /tmp/a-plan.md\n## FIXED_ITEMS\nISSUE-1: x — fixed in a.md:3\n\n## DISPUTED_ITEMS\nNone — all issues addressed\n";
  const begun = await beginSession({ skill: "review-plan", inputText: a, workingDir: workDir });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  await replySession(begun.session_dir, { inputText: b });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  assert.equal(fs.readFileSync(path.join(begun.session_dir, "inputs", "round-001.md"), "utf8"), a);
  assert.equal(fs.readFileSync(path.join(begun.session_dir, "inputs", "round-002.md"), "utf8"), b);
  await endSession(begun.session_dir);
});

test("a reply whose resume fails writes no input file", async () => {
  setCodexOutput("### ISSUE-1: x\n- Severity: high\n\n### VERDICT\n- Status: REVISE\n");
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "nf"), workingDir: workDir });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  const savedPath = process.env.PATH;
  process.env.PATH = "/usr/bin:/bin";
  try {
    await assert.rejects(replySession(begun.session_dir, { inputText: inputFor("review-plan", "nf2") }), e => e.code === "REVIEWER_NOT_FOUND");
  } finally {
    process.env.PATH = savedPath;
  }
  assert.ok(fs.existsSync(path.join(begun.session_dir, "inputs", "round-001.md")));
  assert.ok(!fs.existsSync(path.join(begun.session_dir, "inputs", "round-002.md")));
  await endSession(begun.session_dir);
});

test("end records ended_at and outcome; a later reply clears them", async () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  const ok = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "ea"), workingDir: workDir });
  await waitSession(ok.session_dir, { maxWaitSeconds: 30 });
  const before = Math.floor(Date.now() / 1000);
  await endSession(ok.session_dir);
  let st = readJson(path.join(ok.session_dir, "state.json"));
  assert.equal(st.end_outcome, "finalized");
  assert.ok(st.ended_at >= before && st.ended_at <= before + 30);

  setCodexOutput("### ISSUE-1: x\n- Severity: high\n\n### VERDICT\n- Status: REVISE\n");
  const rev = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "eb"), workingDir: workDir });
  await waitSession(rev.session_dir, { maxWaitSeconds: 30 });
  await endSession(rev.session_dir);
  st = readJson(path.join(rev.session_dir, "state.json"));
  assert.equal(st.end_outcome, "stopped");
  assert.ok(st.ended_at > 0);

  await replySession(rev.session_dir, { inputText: inputFor("review-plan", "ec") });
  st = readJson(path.join(rev.session_dir, "state.json"));
  assert.equal(st.ended_at, null);
  assert.equal(st.end_outcome, null);
  await waitSession(rev.session_dir, { maxWaitSeconds: 30 });
  await endSession(rev.session_dir);
});

test("CLI begin stores no caller outside Codex, Antigravity, Claude Code and Devin", () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n");
  const env = { ...process.env };
  delete env.CODEX_THREAD_ID;
  delete env.ANTIGRAVITY_CONVERSATION_ID;
  delete env.CLAUDECODE;
  delete env.__CFBundleIdentifier;
  const begun = JSON.parse(execFileSync(process.execPath, [RUNNER, "begin", "--skill", "review-plan", "--input", "-", "--working-dir", workDir], {
    input: inputFor("review-plan", "nc"), encoding: "utf8", env,
  }));
  assert.equal(readJson(path.join(begun.session_dir, "state.json")).caller, undefined);
  execFileSync(process.execPath, [RUNNER, "end", begun.session_dir], { encoding: "utf8" });
});

test("CLI begin from a Codex shell (Codex App, Codex CLI) stores Codex as caller", () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n");
  const env = { ...process.env, CODEX_THREAD_ID: "t-1", CODEX_VERSION: "0.173.0", CLAUDECODE: "1" };
  delete env.ANTIGRAVITY_CONVERSATION_ID;
  delete env.__CFBundleIdentifier;
  const begun = JSON.parse(execFileSync(process.execPath, [RUNNER, "begin", "--skill", "review-plan", "--input", "-", "--working-dir", workDir], {
    input: inputFor("review-plan", "cx"), encoding: "utf8", env,
  }));
  assert.deepEqual(readJson(path.join(begun.session_dir, "state.json")).caller, { name: "codex-mcp-client", title: "Codex", version: "0.173.0" });
  execFileSync(process.execPath, [RUNNER, "end", begun.session_dir], { encoding: "utf8" });
});

test("CLI begin from an Antigravity shell stores Antigravity as caller", () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n");
  const env = { ...process.env, ANTIGRAVITY_CONVERSATION_ID: "c-1", CLAUDECODE: "1" };
  delete env.CODEX_THREAD_ID;
  delete env.__CFBundleIdentifier;
  const begun = JSON.parse(execFileSync(process.execPath, [RUNNER, "begin", "--skill", "review-plan", "--input", "-", "--working-dir", workDir], {
    input: inputFor("review-plan", "ag"), encoding: "utf8", env,
  }));
  assert.deepEqual(readJson(path.join(begun.session_dir, "state.json")).caller, { name: "antigravity-client", title: "Antigravity" });
  execFileSync(process.execPath, [RUNNER, "end", begun.session_dir], { encoding: "utf8" });
});

for (const [where, bundle] of [["Terminal", "com.apple.Terminal"], ["Devin's terminal", "com.exafunction.windsurf"]]) {
  test(`CLI begin from Claude Code in ${where} stores Claude Code as caller`, () => {
    setCodexOutput("### VERDICT\n- Status: APPROVE\n");
    const env = { ...process.env, CLAUDECODE: "1", __CFBundleIdentifier: bundle };
    delete env.CODEX_THREAD_ID;
    delete env.ANTIGRAVITY_CONVERSATION_ID;
    const begun = JSON.parse(execFileSync(process.execPath, [RUNNER, "begin", "--skill", "review-plan", "--input", "-", "--working-dir", workDir], {
      input: inputFor("review-plan", "cc"), encoding: "utf8", env,
    }));
    assert.deepEqual(readJson(path.join(begun.session_dir, "state.json")).caller, { name: "claude-code", title: "Claude Code" });
    execFileSync(process.execPath, [RUNNER, "end", begun.session_dir], { encoding: "utf8" });
  });
}

test("CLI begin from a Devin shell stores Devin as caller", () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n");
  const env = { ...process.env, CLAUDECODE: "0", __CFBundleIdentifier: "com.exafunction.windsurf" };
  delete env.CODEX_THREAD_ID;
  delete env.ANTIGRAVITY_CONVERSATION_ID;
  const begun = JSON.parse(execFileSync(process.execPath, [RUNNER, "begin", "--skill", "review-plan", "--input", "-", "--working-dir", workDir], {
    input: inputFor("review-plan", "dv"), encoding: "utf8", env,
  }));
  assert.deepEqual(readJson(path.join(begun.session_dir, "state.json")).caller, { name: "devin", title: "Devin" });
  execFileSync(process.execPath, [RUNNER, "end", begun.session_dir], { encoding: "utf8" });
});

test("the watchdog stamps output lines and exits after the reviewer", async () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n");
  process.env.FAKE_CODEX_STEPS = "4";
  process.env.FAKE_CODEX_STEP_MS = "1200";
  try {
    // Low-level start without any poll: only the watchdog can stamp lines and notice the exit
    const init = execFileSync(process.execPath, [RUNNER, "init", "--skill-name", "review-plan", "--working-dir", workDir], { encoding: "utf8" }).trim();
    const dir = init.slice("SESSION:".length);
    execFileSync(process.execPath, [RUNNER, "start", dir], { input: "prompt", encoding: "utf8" });
    const st = readJson(path.join(dir, "state.json"));
    await until(() => !aliveNow(st.pid), 20000, "reviewer exit");
    const done = Math.floor(Date.now() / 1000);
    await until(() => !aliveNow(st.watchdog_pid), 5000, "watchdog exit");
    const rows = timesRows(dir, 1);
    assert.ok(rows.length >= 2, `rows: ${JSON.stringify(rows)}`);
    for (let i = 1; i < rows.length; i++) {
      assert.ok(rows[i][0] > rows[i - 1][0], "counts strictly increase");
      assert.ok(rows[i][1] >= rows[i - 1][1], "epochs never decrease");
    }
    assert.ok(rows[rows.length - 1][1] > rows[0][1], "rows come from different seconds");
    assert.ok(rows[0][1] >= st.started_at && rows[rows.length - 1][1] <= done + 2);
    assert.equal(lastCount(rows), completeLines(path.join(dir, "output.jsonl")));
    execFileSync(process.execPath, [RUNNER, "stop", dir], { encoding: "utf8" });
  } finally {
    delete process.env.FAKE_CODEX_STEPS;
    delete process.env.FAKE_CODEX_STEP_MS;
  }
});

// Windows stops the reviewer with taskkill /F, which sends no SIGTERM to write on_term after; the drain after a
// plain exit is covered by the next two tests
test("output written while the deadline stops the reviewer is stamped", { skip: process.platform === "win32" && "needs SIGTERM" }, async () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n");
  process.env.FAKE_CODEX_TERM_LINE = "1";
  try {
    const init = execFileSync(process.execPath, [RUNNER, "init", "--skill-name", "review-plan", "--working-dir", workDir], { encoding: "utf8" }).trim();
    const dir = init.slice("SESSION:".length);
    execFileSync(process.execPath, [RUNNER, "start", dir, "--timeout", "2"], { input: "prompt", encoding: "utf8" });
    const st = readJson(path.join(dir, "state.json"));
    // Deadline at 2 s, then the watchdog's SIGTERM, a 2 s grace period and the watchdog's exit; no poll
    await until(() => !aliveNow(st.watchdog_pid), 15000, "watchdog exit");
    const out = fs.readFileSync(path.join(dir, "output.jsonl"), "utf8");
    assert.ok(out.includes("on_term"), "the reviewer wrote while being stopped");
    assert.equal(lastCount(timesRows(dir, 1)), completeLines(path.join(dir, "output.jsonl")));
    execFileSync(process.execPath, [RUNNER, "stop", dir], { encoding: "utf8" });
  } finally {
    delete process.env.FAKE_CODEX_TERM_LINE;
  }
});

test("a review that ends before the first tick still has every line stamped", async () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n");
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "ft"), workingDir: workDir });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  assert.equal(lastCount(timesRows(begun.session_dir, 1)), completeLines(path.join(begun.session_dir, "output.jsonl")));
  await endSession(begun.session_dir);
});

test("stop and resume flush the round's line times", async () => {
  setCodexOutput("### ISSUE-1: x\n- Severity: high\n\n### VERDICT\n- Status: REVISE\n");
  process.env.FAKE_CODEX_SLOW_MS = "20000";
  let begun;
  try {
    begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "sr"), workingDir: workDir });
    await until(() => fs.existsSync(path.join(begun.session_dir, "output.jsonl")) && completeLines(path.join(begun.session_dir, "output.jsonl")) >= 2, 10000, "first events");
    // One poll records the thread id, so the stopped round can be resumed
    await waitSession(begun.session_dir, { maxWaitSeconds: 0 });
    // Kill the watchdog first, so only stop itself can stamp the line written next
    const wd = readJson(path.join(begun.session_dir, "state.json")).watchdog_pid;
    process.kill(wd, "SIGKILL");
    await until(() => !aliveNow(wd), 3000, "watchdog killed");
    fs.appendFileSync(path.join(begun.session_dir, "output.jsonl"), JSON.stringify({ type: "item.completed", item: { id: "late", type: "reasoning", text: "late" } }) + "\n");
    // Stop right away: the watchdog may not have ticked since the last line appeared
    await endSession(begun.session_dir);
  } finally {
    delete process.env.FAKE_CODEX_SLOW_MS;
  }
  const r1Lines = completeLines(path.join(begun.session_dir, "output.jsonl"));
  assert.equal(lastCount(timesRows(begun.session_dir, 1)), r1Lines);

  await replySession(begun.session_dir, { inputText: inputFor("review-plan", "sr2") });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  assert.equal(lastCount(timesRows(begun.session_dir, 1)), completeLines(path.join(begun.session_dir, "outputs", "output-round-001.jsonl")));
  const r2 = timesRows(begun.session_dir, 2);
  assert.ok(r2.length >= 1);
  assert.equal(lastCount(r2), completeLines(path.join(begun.session_dir, "output.jsonl")));
  await endSession(begun.session_dir);
});

test("flushLineTimes adds at most one row when nothing new was written", async () => {
  const { flushLineTimes, readLineTimes } = await import("../skill-packs/cross-review/scripts/lib/line-times.js");
  const dir = fs.mkdtempSync(path.join(tmp, "lt-"));
  fs.mkdirSync(path.join(dir, "outputs"));
  fs.writeFileSync(path.join(dir, "output.jsonl"), "{\"a\":1}\n{\"b\":2}\n{\"partial\":");
  assert.equal(flushLineTimes(dir, 1), 2);
  assert.equal(flushLineTimes(dir, 1), 2);
  assert.equal(readLineTimes(dir, 1).length, 1);
  fs.appendFileSync(path.join(dir, "output.jsonl"), "3}\n");
  const cursor = {};
  assert.equal(flushLineTimes(dir, 1, cursor), 3);
  assert.equal(flushLineTimes(dir, 1, cursor), 3);
  assert.deepEqual(readLineTimes(dir, 1).map(r => r[0]), [2, 3]);
  // No output file, bad round: no row, no throw
  assert.equal(flushLineTimes(path.join(dir, "missing"), 1), null);
  assert.equal(flushLineTimes(dir, 0), null);
});

// ---------- settings from the two config levels ----------

const globalConfig = () => path.join(process.env.HOME, ".cross-review", "config.json");
function putConfig(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
}
function freshWorkspace(name) {
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(tmp, `${name}-`)));
  return ws;
}
const stateOf = dir => JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));
const argAfter = (args, flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);

test("global effort reaches the reviewer with its source; a requested effort wins", async () => {
  const ws = freshWorkspace("global-effort");
  putConfig(globalConfig(), { effort: "xhigh" });
  setCodexOutput("### VERDICT\n- Status: APPROVE\n");
  try {
    resetLog();
    const a = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "ge"), workingDir: ws });
    await waitSession(a.session_dir, { maxWaitSeconds: 30 });
    assert.equal(argAfter(codexCalls()[0].args, "--config"), "model_reasoning_effort=xhigh");
    assert.equal(argAfter(codexCalls()[0].args, "--model"), undefined, "no model configured: Codex picks");
    assert.deepEqual(stateOf(a.session_dir).settings_sources, { reviewer: "default", model: "default", effort: "global", open_dashboard: "default" });
    resetLog();
    const b = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "ge"), workingDir: ws, effort: "low" });
    await waitSession(b.session_dir, { maxWaitSeconds: 30 });
    assert.equal(argAfter(codexCalls()[0].args, "--config"), "model_reasoning_effort=low");
    assert.equal(stateOf(b.session_dir).settings_sources.effort, "requested");
    assert.equal(stateOf(b.session_dir).effort, "low");
    // a reply that names a model and effort records them as requested; the reviewer keeps its source
    await replySession(a.session_dir, { inputText: inputFor("review-plan", "ge2"), model: "model-invented-2", effort: "medium" });
    await waitSession(a.session_dir, { maxWaitSeconds: 30 });
    assert.ok(
      codexCalls().every(c => c.args.some(arg => arg.startsWith('model_instructions_file=') && arg.includes('review-plan.compiled.md'))),
      "both initial and resumed Codex turns receive the compiled skill system prompt via model_instructions_file"
    );
    assert.deepEqual(stateOf(a.session_dir).settings_sources, { reviewer: "default", model: "requested", effort: "requested", open_dashboard: "default" });
    await endSession(a.session_dir);
    await endSession(b.session_dir);
  } finally {
    fs.rmSync(globalConfig(), { force: true });
  }
});

test("a workspace per-skill model is passed as --model; other skills there keep the default", async () => {
  const ws = freshWorkspace("ws-model");
  putConfig(path.join(ws, ".cross-review", "config.json"), { skills: { "review-impl": { model: "model-invented-1" } } });
  setCodexOutput("### VERDICT\n- Status: APPROVE\n");
  resetLog();
  const s = await beginSession({ skill: "review-impl", mode: "working-tree", inputText: inputFor("review-impl", "wm"), workingDir: ws });
  await waitSession(s.session_dir, { maxWaitSeconds: 30 });
  assert.equal(argAfter(codexCalls()[0].args, "--model"), "model-invented-1");
  assert.equal(stateOf(s.session_dir).settings_sources.model, "workspace:review-impl");
  resetLog();
  const p = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "wm"), workingDir: ws });
  await waitSession(p.session_dir, { maxWaitSeconds: 30 });
  assert.equal(argAfter(codexCalls()[0].args, "--model"), undefined);
  await endSession(s.session_dir);
  await endSession(p.session_dir);
});

test("a broken config rejects begin with CONFIG_INVALID before any session exists", async () => {
  const ws = freshWorkspace("broken");
  putConfig(path.join(ws, ".cross-review", "config.json"), "{ broken");
  resetLog();
  await assert.rejects(
    beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "bc"), workingDir: ws }),
    e => e.code === "CONFIG_INVALID" && e.message.includes(path.join(ws, ".cross-review", "config.json")),
  );
  assert.equal(fs.existsSync(path.join(ws, ".cross-review", "sessions")), false);
  putConfig(globalConfig(), { skills: { "review-nope": {} } });
  try {
    await assert.rejects(beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "bc"), workingDir: freshWorkspace("broken-g") }), e => e.code === "CONFIG_INVALID");
  } finally {
    fs.rmSync(globalConfig(), { force: true });
  }
  assert.equal(codexCalls().length, 0);
});

test("open_dashboard: a dashboard that cannot start only adds dashboard_error; unset, nothing is called", async () => {
  const ws = freshWorkspace("follow");
  const saved = hooks.follow;
  let calls = 0;
  try {
    hooks.follow = () => { calls++; return { url: "unused" }; };
    setCodexOutput("### VERDICT\n- Status: APPROVE\n");
    const quiet = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "of"), workingDir: ws });
    assert.equal(calls, 0);
    assert.equal(quiet.dashboard_url, undefined);
    await waitSession(quiet.session_dir, { maxWaitSeconds: 30 });
    await endSession(quiet.session_dir);

    putConfig(path.join(ws, ".cross-review", "config.json"), { open_dashboard: true });
    const opened = [];
    hooks.follow = args => followInDashboard({ ...args, spawnDashboard: () => {}, waitMs: 300, openBrowser: url => opened.push(url) });
    resetLog();
    const s = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "of"), workingDir: ws });
    assert.ok(s.session_dir);
    assert.match(s.dashboard_error, /did not start/);
    assert.equal(s.dashboard_url, undefined);
    assert.deepEqual(opened, []);
    assert.equal(stateOf(s.session_dir).settings_sources.open_dashboard, "workspace");
    const done = await waitSession(s.session_dir, { maxWaitSeconds: 30 });
    assert.equal(done.next, "done", "the reviewer ran anyway");

    hooks.follow = () => { throw new Error("invented failure"); };
    const t = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "of"), workingDir: ws });
    assert.match(t.dashboard_error, /invented failure/);
    await waitSession(t.session_dir, { maxWaitSeconds: 30 });
    await endSession(s.session_dir);
    await endSession(t.session_dir);
  } finally {
    hooks.follow = saved;
  }
});

test("Follow reviews off: begin and every reply register the workspace with a running dashboard; a failure changes nothing", async () => {
  const ws = freshWorkspace("register");
  const saved = { follow: hooks.follow, register: hooks.register };
  const registered = [];
  try {
    hooks.follow = () => { throw new Error("follow must not run"); };
    hooks.register = args => { registered.push(args.workingDir); return { ws: "x" }; };
    setCodexOutput("### ISSUE-1: Something\n- Category: correctness\n- Severity: high\n- Problem: p\n\n### VERDICT\n- Status: REVISE\n");
    const s = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "rg"), workingDir: ws });
    assert.deepEqual(registered, [ws]);
    assert.equal(s.dashboard_url, undefined);
    assert.equal(s.dashboard_error, undefined);
    await waitSession(s.session_dir, { maxWaitSeconds: 30 });
    await replySession(s.session_dir, { inputText: inputFor("review-plan", "rg2") });
    assert.deepEqual(registered, [ws, ws]);
    await waitSession(s.session_dir, { maxWaitSeconds: 30 });

    hooks.register = () => { throw new Error("invented failure"); };
    const replied = await replySession(s.session_dir, { inputText: inputFor("review-plan", "rg3") });
    assert.equal(replied.round, 3);
    await waitSession(s.session_dir, { maxWaitSeconds: 30 });
    const t = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "rg"), workingDir: ws });
    assert.ok(t.session_dir);
    assert.equal(t.dashboard_error, undefined);
    await waitSession(t.session_dir, { maxWaitSeconds: 30 });
    await endSession(s.session_dir);
    await endSession(t.session_dir);

    // Follow reviews on: begin follows (and registers through it), so register is not called at begin
    putConfig(path.join(ws, ".cross-review", "config.json"), { open_dashboard: true });
    registered.length = 0;
    hooks.register = args => { registered.push(args.workingDir); return { ws: "x" }; };
    hooks.follow = () => ({ url: "http://127.0.0.1:1/invented" });
    const f = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "rg"), workingDir: ws });
    assert.equal(f.dashboard_url, "http://127.0.0.1:1/invented");
    assert.deepEqual(registered, []);
    await waitSession(f.session_dir, { maxWaitSeconds: 30 });
    await endSession(f.session_dir);
  } finally {
    Object.assign(hooks, saved);
  }
});

// ---------- reviewer environment and nested reviews ----------

function sessionCount(ws) {
  const dir = path.join(ws, ".cross-review", "sessions");
  return fs.existsSync(dir) ? fs.readdirSync(dir).length : 0;
}

test("begin refuses inside a reviewer (CROSS_REVIEW_REVIEWER) before creating a session", async () => {
  const ws = fs.mkdtempSync(path.join(tmp, "nested-"));
  resetLog();
  process.env.CROSS_REVIEW_REVIEWER = "claude";
  try {
    await assert.rejects(
      beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "n"), workingDir: ws }),
      e => e.code === "NESTED_REVIEW" && /CROSS_REVIEW_REVIEWER=claude/.test(e.message),
    );
  } finally {
    delete process.env.CROSS_REVIEW_REVIEWER;
  }
  assert.equal(sessionCount(ws), 0);
  assert.equal(fs.existsSync(path.join(ws, ".cross-review")), false);
  assert.equal(codexCalls().length, 0);
});

test("the reviewer process gets CROSS_REVIEW_REVIEWER and Codex stdin stays the raw prompt", async () => {
  resetLog();
  setCodexOutput("### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  const input = inputFor("review-plan", "env");
  const begun = await beginSession({ skill: "review-plan", inputText: input, workingDir: workDir });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  const [call] = codexCalls();
  assert.equal(call.reviewerEnv, "codex");
  assert.equal(call.prompt, fs.readFileSync(path.join(begun.session_dir, "prompts", "round-001.txt"), "utf8"));
  assert.equal(fs.existsSync(path.join(begun.session_dir, "prompt.stdin")), false);
  assert.equal(process.env.CROSS_REVIEW_REVIEWER, undefined, "only the reviewer's environment carries it");
  await endSession(begun.session_dir);
});

// ---------- Claude Code as the reviewer ----------

function claudeCalls() {
  const f = process.env.FAKE_CLAUDE_LOG;
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l));
}

test("claude reviewer round trip: begin → wait → reply resumes the same session → end", async () => {
  fs.rmSync(process.env.FAKE_CLAUDE_LOG, { force: true });
  resetLog();
  fs.writeFileSync(process.env.FAKE_CLAUDE_OUTPUT, "### ISSUE-1: Something\n- Category: correctness\n- Severity: high\n- Problem: p\n\n### VERDICT\n- Status: REVISE\n- Reason: r\n");
  const input1 = inputFor("review-impl", "c1");
  const begun = await beginSession({ skill: "review-impl", mode: "working-tree", inputText: input1, workingDir: workDir, reviewer: "claude", effort: "max" });
  const w1 = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  assert.equal(w1.status, "completed");
  assert.equal(w1.next, "respond");
  assert.equal(w1.thread_id, "session-fake-1");
  assert.equal(w1.review.blocks.length, 1);
  const st = stateOf(begun.session_dir);
  assert.deepEqual([st.reviewer, st.sandbox, st.effort], ["claude", "danger-full-access", "max"]);

  fs.writeFileSync(process.env.FAKE_CLAUDE_OUTPUT, "### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  const input2 = inputFor("review-impl", "c2");
  await replySession(begun.session_dir, { inputText: input2 });
  const w2 = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  assert.equal(w2.next, "done");

  const calls = claudeCalls();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].prompt, renderExpected("review-impl", "working-tree-round1", input1));
  assert.equal(calls[1].prompt, renderExpected("review-impl", "rebuttal-working-tree", input2));
  assert.ok(!calls[0].args.includes("--resume"));
  assert.equal(argAfter(calls[1].args, "--resume"), "session-fake-1");
  assert.equal(argAfter(calls[1].args, "--effort"), "max");
  assert.ok(calls.every(c => (argAfter(c.args, "--system-prompt-file") || "").endsWith("review-impl.compiled.md") && c.args.includes("--disable-slash-commands")));
  assert.ok(calls.every(c => c.args.includes("--dangerously-skip-permissions") && c.reviewerEnv === "claude"));
  assert.equal(codexCalls().length, 0, "Codex is not started for a Claude review");
  const end = await endSession(begun.session_dir);
  assert.equal(end.finalized, true);
});

test("claude rejects an unknown effort before any session exists", async () => {
  const ws = fs.mkdtempSync(path.join(tmp, "claude-effort-"));
  fs.rmSync(process.env.FAKE_CLAUDE_LOG, { force: true });
  await assert.rejects(
    beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "e"), workingDir: ws, reviewer: "claude", effort: "huge" }),
    e => e.code === "INVALID_SELECTION" && /low, medium, high, xhigh, max/.test(e.message),
  );
  assert.equal(sessionCount(ws), 0);
  assert.equal(claudeCalls().length, 0);
});

test("claude reply rejects an unknown effort and leaves the session as it was", async () => {
  fs.rmSync(process.env.FAKE_CLAUDE_LOG, { force: true });
  fs.writeFileSync(process.env.FAKE_CLAUDE_OUTPUT, "### ISSUE-1: Something\n- Category: correctness\n- Severity: high\n- Problem: p\n\n### VERDICT\n- Status: REVISE\n");
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "r1"), workingDir: workDir, reviewer: "claude" });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  const files = ["state.json", "rounds.json"].map(f => path.join(begun.session_dir, f));
  const before = files.map(f => fs.readFileSync(f, "utf8"));
  await assert.rejects(
    replySession(begun.session_dir, { inputText: inputFor("review-plan", "r2"), effort: "huge" }),
    e => e.code === "INVALID_SELECTION",
  );
  assert.deepEqual(files.map(f => fs.readFileSync(f, "utf8")), before);
  assert.equal(claudeCalls().length, 1);
  assert.equal(fs.existsSync(path.join(begun.session_dir, "inputs", "round-002.md")), false);

  await replySession(begun.session_dir, { inputText: inputFor("review-plan", "r2"), effort: "max" });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  const calls = claudeCalls();
  assert.equal(calls.length, 2);
  assert.equal(argAfter(calls[1].args, "--effort"), "max");
  assert.equal(argAfter(calls[1].args, "--resume"), "session-fake-1");
  await endSession(begun.session_dir);
});

test("a failed Claude turn (is_error) stops the round with its message", async () => {
  fs.writeFileSync(process.env.FAKE_CLAUDE_OUTPUT, "unused");
  process.env.FAKE_CLAUDE_ERROR = "There's an issue with the selected model (gpt-x).";
  try {
    const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "f"), workingDir: workDir, reviewer: "claude" });
    const w = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
    assert.equal(w.next, "stopped");
    assert.match(w.error, /Claude Code turn failed: There's an issue with the selected model/);
    assert.equal(w.thread_id, "session-fake-1");
    await endSession(begun.session_dir);
  } finally {
    delete process.env.FAKE_CLAUDE_ERROR;
  }
});

// ---------- Antigravity (agy) as the reviewer ----------

function agyCalls() {
  const f = process.env.FAKE_AGY_LOG;
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l));
}

test("agy: a resume on a variant passes no effort, and the runner and archive record none", async () => {
  fs.rmSync(process.env.FAKE_AGY_LOG, { force: true });
  fs.writeFileSync(process.env.FAKE_AGY_OUTPUT, "### ISSUE-1: Something\n- Category: correctness\n- Severity: high\n- Problem: p\n\n### VERDICT\n- Status: REVISE\n- Reason: r\n");
  const begun = await beginSession({ skill: "review-impl", mode: "working-tree", inputText: inputFor("review-impl", "v1"), workingDir: workDir, reviewer: "agy", model: "gemini-x-flash", effort: "low" });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  assert.equal(stateOf(begun.session_dir).effort_applied, "low");
  fs.writeFileSync(process.env.FAKE_AGY_OUTPUT, "### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  await replySession(begun.session_dir, { inputText: inputFor("review-impl", "v2"), model: "gemini-x-flash-low", effort: "high" });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  const last = agyCalls().at(-1);
  assert.equal(argAfter(last.args, "--model"), "gemini-x-flash-low");
  assert.ok(!last.args.includes("--effort"));
  const st = stateOf(begun.session_dir);
  assert.deepEqual([st.effort, st.effort_applied], ["high", null]);
  await endSession(begun.session_dir);
  const rec = JSON.parse(fs.readFileSync(path.join(process.env.HOME, ".cross-review", "history", `${st.history_key}.json`), "utf8"));
  assert.ok(Object.hasOwn(rec, "effort"));
  assert.equal(rec.effort, null);
});

test("agy reviewer round trip: NDJSON on stdin, resumed by --conversation", async () => {
  fs.rmSync(process.env.FAKE_AGY_LOG, { force: true });
  resetLog();
  fs.writeFileSync(process.env.FAKE_AGY_OUTPUT, "### ISSUE-1: Something\n- Category: correctness\n- Severity: high\n- Problem: p\n\n### VERDICT\n- Status: REVISE\n- Reason: r\n");
  const input1 = inputFor("review-impl", "a1");
  const begun = await beginSession({ skill: "review-impl", mode: "working-tree", inputText: input1, workingDir: workDir, reviewer: "agy", model: "gemini-x-flash", effort: "low" });
  const w1 = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  assert.equal(w1.status, "completed", JSON.stringify(w1));
  assert.equal(w1.next, "respond");
  assert.equal(w1.thread_id, "conv-fake-1");
  assert.equal(w1.review.blocks.length, 1);
  const st = stateOf(begun.session_dir);
  assert.deepEqual([st.reviewer, st.sandbox, st.model, st.effort], ["agy", "danger-full-access", "gemini-x-flash", "low"]);
  // the stored prompt stays plain text; only the reviewer's stdin is encoded
  const raw = fs.readFileSync(path.join(begun.session_dir, "prompts", "round-001.txt"), "utf8");
  assert.equal(raw, renderExpected("review-impl", "working-tree-round1", input1));
  const stdinFile = fs.readFileSync(path.join(begun.session_dir, "prompt.stdin"), "utf8");
  assert.deepEqual(JSON.parse(stdinFile), { event: "user", message: { role: "user", content: raw } });

  fs.writeFileSync(process.env.FAKE_AGY_OUTPUT, "### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  const input2 = inputFor("review-impl", "a2");
  await replySession(begun.session_dir, { inputText: input2 });
  const w2 = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  assert.equal(w2.next, "done");

  const calls = agyCalls();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].prompt, raw);
  assert.equal(calls[1].prompt, renderExpected("review-impl", "rebuttal-working-tree", input2));
  assert.ok(!calls[0].args.includes("--conversation"));
  assert.equal(argAfter(calls[1].args, "--conversation"), "conv-fake-1");
  assert.equal(calls[1].args.at(-1), "--print=");
  assert.ok(calls.every(c => argAfter(c.args, "--model") === "gemini-x-flash" && argAfter(c.args, "--effort") === "low"));
  assert.ok(calls.every(c => argAfter(c.args, "--agent") === "cross-reviewer-review-impl" && c.args.includes("--disable-slash-commands")));
  assert.ok(calls.every(c => c.args.includes("--dangerously-skip-permissions") && c.reviewerEnv === "agy"));
  assert.equal(codexCalls().length, 0, "Codex is not started for an agy review");
  assert.equal(stateOf(begun.session_dir).effort_applied, "low");
  const end = await endSession(begun.session_dir);
  assert.equal(end.finalized, true);
});

test("agy rejects an effort the model lacks before any session exists", async () => {
  const ws = fs.mkdtempSync(path.join(tmp, "agy-effort-"));
  fs.rmSync(process.env.FAKE_AGY_LOG, { force: true });
  await assert.rejects(
    beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "e"), workingDir: ws, reviewer: "agy", model: "gemini-x-flash", effort: "max" }),
    e => e.code === "INVALID_SELECTION" && /gemini-x-flash supports effort: high, medium, low/.test(e.message),
  );
  await assert.rejects(
    beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "e"), workingDir: ws, reviewer: "agy", model: "no-such-model" }),
    e => e.code === "INVALID_SELECTION" && /Unknown Antigravity model no-such-model/.test(e.message),
  );
  assert.equal(sessionCount(ws), 0);
  assert.equal(agyCalls().length, 0);
});

test("a failed agy turn (status ERROR) stops the round with its error", async () => {
  fs.writeFileSync(process.env.FAKE_AGY_OUTPUT, "unused");
  process.env.FAKE_AGY_ERROR = "quota exhausted for gemini-x-flash";
  try {
    const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "f"), workingDir: workDir, reviewer: "agy", model: "claude-y" });
    const w = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
    assert.equal(w.next, "stopped");
    assert.match(w.error, /Antigravity turn failed: quota exhausted/);
    assert.equal(w.thread_id, "conv-fake-1");
    assert.ok(!agyCalls().at(-1).args.includes("--effort"), "claude-y has no effort levels");
    await endSession(begun.session_dir);
  } finally {
    delete process.env.FAKE_AGY_ERROR;
  }
});

// ---------- Grok Build as the reviewer ----------

function grokCalls() {
  const f = process.env.FAKE_GROK_LOG;
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l));
}

/** Runs fn with a fake Grok that leaves a command open until it is stopped. */
async function withHangingGrok(fn) {
  process.env.FAKE_GROK_HANG = "1";
  try {
    return await fn();
  } finally {
    delete process.env.FAKE_GROK_HANG;
  }
}

const grokLog = dir => fs.readFileSync(path.join(dir, "output.jsonl"), "utf8");

test("grok reviewer round trip: prompt by --prompt-file, resumed by --resume, any model name", async () => {
  fs.rmSync(process.env.FAKE_GROK_LOG, { force: true });
  resetLog();
  fs.writeFileSync(process.env.FAKE_GROK_OUTPUT, "### ISSUE-1: Something\n- Category: correctness\n- Severity: high\n- Problem: p\n\n### VERDICT\n- Status: REVISE\n- Reason: r\n");
  const input1 = inputFor("review-impl", "g1");
  // grok-unlisted is not in `grok models`: Grok decides, not the runner
  const begun = await beginSession({ skill: "review-impl", mode: "working-tree", inputText: input1, workingDir: workDir, reviewer: "grok", model: "grok-unlisted", effort: "xhigh" });
  const w1 = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  assert.equal(w1.status, "completed");
  assert.equal(w1.next, "respond");
  assert.equal(w1.thread_id, "session-grok-1");
  assert.equal(w1.review.blocks.length, 1);
  const st = stateOf(begun.session_dir);
  assert.deepEqual([st.reviewer, st.sandbox, st.model, st.effort], ["grok", "danger-full-access", "grok-unlisted", "xhigh"]);
  // Grok decides the effort per model: the runner records none, so the dashboard falls back
  assert.ok(!Object.hasOwn(st, "effort_applied"));

  fs.writeFileSync(process.env.FAKE_GROK_OUTPUT, "### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  const input2 = inputFor("review-impl", "g2");
  // a value left by an earlier launch must not survive a Grok resume, nor turn into null
  const stateFile = path.join(begun.session_dir, "state.json");
  fs.writeFileSync(stateFile, JSON.stringify({ ...stateOf(begun.session_dir), effort_applied: "low" }));
  await replySession(begun.session_dir, { inputText: input2 });
  const w2 = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  assert.equal(w2.next, "done");
  const resumed = stateOf(begun.session_dir);
  assert.equal(resumed.effort, "xhigh");
  assert.ok(!Object.hasOwn(resumed, "effort_applied"));

  const calls = grokCalls();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].prompt, renderExpected("review-impl", "working-tree-round1", input1));
  assert.equal(calls[1].prompt, renderExpected("review-impl", "rebuttal-working-tree", input2));
  assert.ok(!calls[0].args.includes("--resume"));
  assert.equal(argAfter(calls[1].args, "--resume"), "session-grok-1");
  for (const c of calls) {
    assert.deepEqual(c.args.slice(0, 2), ["--output-format", "streaming-messages-json"]);
    assert.equal(argAfter(c.args, "--prompt-file"), path.join(begun.session_dir, "prompt.txt"));
    assert.deepEqual([argAfter(c.args, "-m"), argAfter(c.args, "--effort"), argAfter(c.args, "--sandbox")], ["grok-unlisted", "xhigh", "off"]);
    assert.ok(c.args.includes("--always-approve"));
    assert.ok(c.args.at(-1).startsWith("--system-prompt-override=# System Role: Autonomous Principal Technical Reviewer"), "the compiled prompt, last");
    assert.equal(c.reviewerEnv, "grok");
  }
  assert.equal(codexCalls().length, 0, "Codex is not started for a Grok review");
  const end = await endSession(begun.session_dir);
  assert.equal(end.finalized, true);
  const rec = JSON.parse(fs.readFileSync(path.join(process.env.HOME, ".cross-review", "history", `${resumed.history_key}.json`), "utf8"));
  assert.ok(!Object.hasOwn(rec, "effort"), "an unknown effort is not archived");
});

test("a failed Grok turn (is_error with errors) stops the round with Grok's message", async () => {
  fs.writeFileSync(process.env.FAKE_GROK_OUTPUT, "unused");
  process.env.FAKE_GROK_ERROR = "Couldn't set model 'no-such-model': Invalid params: \"unknown model id\".";
  try {
    const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "gf"), workingDir: workDir, reviewer: "grok", model: "no-such-model" });
    const w = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
    assert.equal(w.next, "stopped");
    assert.match(w.error, /Grok Build turn failed: Couldn't set model 'no-such-model'/);
    assert.equal(w.thread_id, "session-grok-1");
    await endSession(begun.session_dir);
  } finally {
    delete process.env.FAKE_GROK_ERROR;
  }
});

// Grok ends a turn it is told to stop with an error result, stop_reason "cancelled". Windows stops
// the reviewer with taskkill /F, which gives it no chance to write that line.
const NO_SIGTERM = process.platform === "win32" && "needs SIGTERM";

test("a Grok turn stopped at the runner's deadline is a timeout that can be resumed", { skip: NO_SIGTERM }, () => withHangingGrok(async () => {
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "gd"), workingDir: workDir, reviewer: "grok", timeout: 2 });
  const st = stateOf(begun.session_dir);
  await until(() => !aliveNow(st.pid), 20000, "reviewer exit");
  assert.match(grokLog(begun.session_dir), /"stop_reason":"cancelled"/, "Grok wrote its cancelled result");
  const w = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  assert.deepEqual([w.status, w.recoverable, w.next, w.next_reason, w.thread_id], ["timeout", true, "stopped", "recoverable_timeout", "session-grok-1"]);
  await endSession(begun.session_dir);
}));

test("a Grok turn cancelled from outside, with no deadline reached, is a failed turn", { skip: NO_SIGTERM }, () => withHangingGrok(async () => {
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "gc"), workingDir: workDir, reviewer: "grok" });
  const st = stateOf(begun.session_dir);
  await until(() => grokLog(begun.session_dir).includes("sleep 97"), 10000, "the open command");
  process.kill(st.pid, "SIGTERM");
  await until(() => !aliveNow(st.pid), 10000, "reviewer exit");
  const w = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  assert.equal(w.status, "failed");
  assert.match(w.error, /Grok Build turn failed: cancelled/);
  await endSession(begun.session_dir);
}));

// The runner kills only a process it recognises, from `ps` output where arguments are not quoted
test("end stops the Grok process of a workspace whose path has a quote in it", { skip: process.platform === "win32" && "no quote in Windows paths" }, () => withHangingGrok(async () => {
  const ws = path.join(tmp, "odd\"name");
  fs.mkdirSync(ws);
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "gq"), workingDir: ws, reviewer: "grok" });
  const st = stateOf(begun.session_dir);
  await until(() => grokLog(begun.session_dir).includes("sleep 97"), 10000, "the open command");
  assert.ok(aliveNow(st.pid));
  await endSession(begun.session_dir);
  await until(() => !aliveNow(st.pid), 10000, "reviewer stopped");
}));

// ---------- settings per reviewer ----------

test("begin reads the chosen reviewer's settings from reviewers.<name>", async () => {
  const ws = freshWorkspace("chosen-reviewer");
  fs.rmSync(process.env.FAKE_CLAUDE_LOG, { force: true });
  fs.writeFileSync(process.env.FAKE_CLAUDE_OUTPUT, "### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  // a legacy global model is Codex's: it must not reach Claude
  putConfig(globalConfig(), { model: "gpt-legacy", effort: "low" });
  putConfig(path.join(ws, ".cross-review", "config.json"), { reviewer: "claude", reviewers: { claude: { model: "sonnet" } } });
  try {
    const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "cr"), workingDir: ws });
    await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
    const [call] = claudeCalls();
    assert.equal(argAfter(call.args, "--model"), "sonnet");
    assert.equal(argAfter(call.args, "--effort"), "high");
    const st = stateOf(begun.session_dir);
    assert.deepEqual([st.reviewer, st.settings_sources.reviewer, st.settings_sources.model, st.settings_sources.effort], ["claude", "workspace", "workspace", "default"]);
    await endSession(begun.session_dir);
  } finally {
    fs.rmSync(globalConfig(), { force: true });
  }
});

// ---------- Claude CLI (claude-cli): the Keychain token ----------

// The runner reads process.platform itself, and the fake `security` cannot run as a .cmd shim
// without a shell: these run the real runner on macOS only (launchEnv's own tests cover the rest).
const DARWIN = process.platform === "darwin";
const sha = s => createHash("sha256").update(s).digest("hex");
const securityCalls = () => {
  const f = process.env.FAKE_SECURITY_LOG;
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];
};
const AUTH_SEEDS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_SIMPLE",
  "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CODE_USE_ANTHROPIC_AWS",
  "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD", "CLAUDE_CODE_USE_MANTLE"];

/** Runs fn with extra variables in process.env (the runner and the reviewer inherit them), then restores it. */
async function withSavedEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

/** Every file of a session, path → content, for "nothing changed" checks. */
function snapshot(dir) {
  const out = {};
  for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (e.isFile()) { const f = path.join(e.parentPath ?? e.path, e.name); out[path.relative(dir, f)] = fs.readFileSync(f, "utf8"); }
  }
  return out;
}

test("claude-cli round trip: each turn gets the current Keychain token and none of the other auth variables", { skip: !DARWIN }, async () => {
  fs.rmSync(process.env.FAKE_CLAUDE_LOG, { force: true });
  fs.rmSync(process.env.FAKE_SECURITY_LOG, { force: true });
  const tokenFile = process.env.FAKE_SECURITY_TOKEN_FILE;
  fs.writeFileSync(tokenFile, "token-A");
  // two controls with the providers' prefix that are not auth switches: both must survive
  const seeds = { ...Object.fromEntries(AUTH_SEEDS.map(k => [k, "seed"])), CLAUDE_CODE_USE_POWERSHELL_TOOL: "1", CLAUDE_CODE_USE_UNRELATED_CONTROL: "1", CLAUDE_CODE_OAUTH_TOKEN: "inherited" };
  await withSavedEnv(seeds, async () => {
    const parentBefore = { ...process.env };
    fs.writeFileSync(process.env.FAKE_CLAUDE_OUTPUT, "### ISSUE-1: Something\n- Category: correctness\n- Severity: high\n- Problem: p\n\n### VERDICT\n- Status: REVISE\n");
    const begun = await beginSession({ skill: "review-impl", mode: "working-tree", inputText: inputFor("review-impl", "k1"), workingDir: workDir, reviewer: "claude-cli" });
    const w1 = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
    assert.equal(w1.next, "respond");
    assert.deepEqual([stateOf(begun.session_dir).reviewer, stateOf(begun.session_dir).sandbox], ["claude-cli", "danger-full-access"]);

    fs.writeFileSync(tokenFile, "token-B");
    fs.writeFileSync(process.env.FAKE_CLAUDE_OUTPUT, "### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
    await replySession(begun.session_dir, { inputText: inputFor("review-impl", "k2") });
    assert.equal((await waitSession(begun.session_dir, { maxWaitSeconds: 30 })).next, "done");
    await endSession(begun.session_dir);
    assert.deepEqual({ ...process.env }, parentBefore, "the parent environment is not changed");
  });
  const calls = claudeCalls();
  assert.deepEqual(calls.map(c => c.oauth), [sha("token-A"), sha("token-B")]);
  assert.ok(calls.every(c => c.authEnv.length === 0 && c.power === "1" && c.unrelated === "1" && c.reviewerEnv === "claude-cli" && c.args.includes("--dangerously-skip-permissions")));
  assert.equal(argAfter(calls[1].args, "--resume"), "session-fake-1");
  assert.equal(securityCalls().length, 2);
});

test("claude-cli: a Keychain failure is LAUNCH_FAILED on begin and on reply, even with a 1 MiB prompt, and leaves the session as it was", { skip: !DARWIN }, async () => {
  fs.rmSync(process.env.FAKE_CLAUDE_LOG, { force: true });
  const tokenFile = process.env.FAKE_SECURITY_TOKEN_FILE;
  const big = tag => inputFor("review-plan", tag) + `\n## SESSION_CONTEXT\n${"x".repeat(1024 * 1024)}\n`;
  const noSecret = text => assert.ok(!String(text).includes(SECRET_MARKER), "the helper's output never leaks");

  fs.rmSync(tokenFile, { force: true });
  let err;
  await beginSession({ skill: "review-plan", inputText: big("b"), workingDir: workDir, reviewer: "claude-cli" }).catch(e => { err = e; });
  assert.equal(err && err.code, "LAUNCH_FAILED");
  assert.match(err.message, /Keychain item "claude-oauth-token".*\(security exit 44\)/);
  noSecret(err.message);
  assert.equal(claudeCalls().length, 0, "claude never ran");

  fs.writeFileSync(tokenFile, "token-A");
  fs.writeFileSync(process.env.FAKE_CLAUDE_OUTPUT, "### ISSUE-1: Something\n- Category: correctness\n- Severity: high\n- Problem: p\n\n### VERDICT\n- Status: REVISE\n");
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "r1"), workingDir: workDir, reviewer: "claude-cli" });
  const w1 = await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  assert.equal(w1.next, "respond");
  const before = snapshot(begun.session_dir);
  const st = stateOf(begun.session_dir);

  fs.rmSync(tokenFile, { force: true });
  err = undefined;
  await replySession(begun.session_dir, { inputText: big("r2") }).catch(e => { err = e; });
  assert.equal(err && err.code, "LAUNCH_FAILED");
  noSecret(err.message);
  // every file, prompt.txt included, and no new one
  assert.deepEqual(snapshot(begun.session_dir), before);
  assert.equal(claudeCalls().length, 1);

  fs.writeFileSync(tokenFile, "token-B");
  fs.writeFileSync(process.env.FAKE_CLAUDE_OUTPUT, "### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  await replySession(begun.session_dir, { inputText: inputFor("review-plan", "r2") });
  assert.equal((await waitSession(begun.session_dir, { maxWaitSeconds: 30 })).next, "done");
  assert.equal(stateOf(begun.session_dir).round, st.round + 1);
  assert.equal(claudeCalls()[1].oauth, sha("token-B"));
  await endSession(begun.session_dir);
});

test("the claude reviewer reads no Keychain and passes its caller's auth environment through", async () => {
  fs.writeFileSync(process.env.FAKE_CLAUDE_OUTPUT, "### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  for (const [vars, oauth] of [[{}, null], [{ CLAUDE_CODE_OAUTH_TOKEN: "terminal-token" }, sha("terminal-token")]]) {
    fs.rmSync(process.env.FAKE_CLAUDE_LOG, { force: true });
    fs.rmSync(process.env.FAKE_SECURITY_LOG, { force: true });
    const saved = process.env.CLAUDE_CODE_OAUTH_TOKEN;
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    try {
      await withSavedEnv(vars, async () => {
        const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "cl"), workingDir: workDir, reviewer: "claude" });
        await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
        await endSession(begun.session_dir);
      });
    } finally {
      if (saved !== undefined) process.env.CLAUDE_CODE_OAUTH_TOKEN = saved;
    }
    assert.equal(claudeCalls()[0].oauth, oauth);
    assert.equal(securityCalls().length, 0);
  }
});

/** A claude-cli session at round 1, done and waiting for a reply. */
async function claudeCliRoundOne(tag) {
  fs.writeFileSync(process.env.FAKE_SECURITY_TOKEN_FILE, "token-A");
  fs.writeFileSync(process.env.FAKE_CLAUDE_OUTPUT, "### ISSUE-1: Something\n- Category: correctness\n- Severity: high\n- Problem: p\n\n### VERDICT\n- Status: REVISE\n");
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", tag), workingDir: workDir, reviewer: "claude-cli" });
  assert.equal((await waitSession(begun.session_dir, { maxWaitSeconds: 30 })).next, "respond");
  return begun.session_dir;
}

/** Holds the next Keychain read until release() is called. */
function holdKeychain() {
  const dir = fs.mkdtempSync(path.join(tmp, "hold-"));
  process.env.FAKE_SECURITY_HOLD_DIR = dir;
  return {
    held: () => until(() => fs.existsSync(path.join(dir, "held")), 10000, "the held Keychain read"),
    release: () => { fs.mkdirSync(path.join(dir, "go")); delete process.env.FAKE_SECURITY_HOLD_DIR; },
  };
}

test("claude-cli: an end that lands during the Keychain read wins; the reply launches nothing", { skip: !DARWIN }, async () => {
  fs.rmSync(process.env.FAKE_CLAUDE_LOG, { force: true });
  const dir = await claudeCliRoundOne("e1");
  const hold = holdKeychain();
  const reply = replySession(dir, { inputText: inputFor("review-plan", "e2") }).then(() => null, e => e);
  await hold.held();
  assert.equal((await endSession(dir)).status, "ended");
  hold.release();
  const err = await reply;
  assert.equal(err && err.code, "SESSION_CHANGED");
  assert.equal(claudeCalls().length, 1, "no worker after the end");
  assert.equal(stateOf(dir).round, 1);
  assert.equal(typeof stateOf(dir).ended_at, "number");
});

test("claude-cli: of two replies racing on one round, only one launches", { skip: !DARWIN }, async () => {
  fs.rmSync(process.env.FAKE_CLAUDE_LOG, { force: true });
  const dir = await claudeCliRoundOne("d1");
  const hold = holdKeychain();
  const first = replySession(dir, { inputText: inputFor("review-plan", "A") }).then(() => null, e => e);
  await hold.held();
  delete process.env.FAKE_SECURITY_HOLD_DIR; // B reads at once
  await replySession(dir, { inputText: inputFor("review-plan", "B") });
  await waitSession(dir, { maxWaitSeconds: 30 });
  hold.release();
  const err = await first;
  assert.equal(err && err.code, "SESSION_CHANGED");
  const calls = claudeCalls();
  assert.equal(calls.length, 2);
  assert.match(calls[1].prompt, /B-/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "rounds.json"), "utf8")).length, 2);
  await endSession(dir);
});

test("claude-cli without the claude CLI: REVIEWER_NOT_FOUND for a 1 MiB input, not EPIPE", { skip: process.platform === "win32" }, async () => {
  const big = inputFor("review-plan", "nf") + `\n## SESSION_CONTEXT\n${"x".repeat(1024 * 1024)}\n`;
  let err;
  // `which` stays reachable; no claude lives in /usr/bin or /bin
  await withSavedEnv({ PATH: "/usr/bin:/bin" }, () => beginSession({ skill: "review-plan", inputText: big, workingDir: workDir, reviewer: "claude-cli" }).catch(e => { err = e; }));
  assert.equal(err && err.code, "REVIEWER_NOT_FOUND");
});

test("claude-cli low-level start: on a Keychain failure the runner's own stdout and stderr carry no helper output", { skip: !DARWIN }, () => {
  const session = execFileSync(process.execPath, [RUNNER, "init", "--skill-name", "review-plan", "--working-dir", workDir, "--reviewer", "claude-cli"], { encoding: "utf8" }).trim().replace(/^SESSION:/, "");
  fs.rmSync(process.env.FAKE_SECURITY_TOKEN_FILE, { force: true });
  const r = spawnSync(process.execPath, [RUNNER, "start", session], { input: "a prompt", encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.equal(JSON.parse(r.stdout).code, "LAUNCH_FAILED");
  assert.ok(!r.stdout.includes(SECRET_MARKER) && !r.stderr.includes(SECRET_MARKER), "security's stderr stays captured");

  // NODE_DEBUG=child_process would print the spawn's environment: the launch is refused before the token is read
  fs.writeFileSync(process.env.FAKE_SECURITY_TOKEN_FILE, "token-debug");
  fs.rmSync(process.env.FAKE_SECURITY_LOG, { force: true });
  const d = spawnSync(process.execPath, [RUNNER, "start", session], { input: "a prompt", encoding: "utf8", env: { ...process.env, NODE_DEBUG: "child_process" } });
  assert.equal(JSON.parse(d.stdout).code, "LAUNCH_FAILED");
  assert.match(JSON.parse(d.stdout).error, /NODE_DEBUG/);
  assert.ok(!d.stderr.includes("token-debug") && !d.stdout.includes("token-debug"));
  assert.equal(securityCalls().length, 0);
});

/** A preload for the runner: the second stdin read of its `verb` fails with `code`, after a first 64 KiB. */
function stdinFaultFor(verb, code = "EIO") {
  const preload = path.join(tmp, `stdin-${code}-${verb}.cjs`);
  fs.writeFileSync(preload, `const fs = require("node:fs"); const read = fs.readSync; let n = 0;
fs.readSync = function (fd, ...rest) { if (fd === 0 && process.argv[2] === ${JSON.stringify(verb)} && ++n === 2) { const e = new Error(${JSON.stringify(code)}); e.code = ${JSON.stringify(code)}; throw e; } return read.call(this, fd, ...rest); };\n`);
  return { NODE_OPTIONS: `--require ${preload}` };
}
const withTail = (tag, size) => inputFor("review-plan", tag) + `\n## SESSION_CONTEXT\n${"x".repeat(size)}\nTHE-END\n`;

test("a stdin read that fails part way: begin launches nothing, whether the input fits the pipe or not", { skip: process.platform === "win32" }, async () => {
  setCodexOutput("### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  // EBADF too: only a stdin that is closed from the start reads as "no input"
  for (const [code, size] of [["EIO", 72 * 1024], ["EIO", 1024 * 1024], ["EBADF", 72 * 1024]]) {
    resetLog();
    let err;
    await withSavedEnv(stdinFaultFor("start", code), () =>
      beginSession({ skill: "review-plan", inputText: withTail(`${code}${size}`, size), workingDir: workDir }).catch(e => { err = e; }));
    assert.equal(err && err.code, "STDIN_READ_FAILED", `${code} ${size} bytes`);
    assert.match(err.message, new RegExp(`Cannot read the prompt from stdin \\(${code}\\)`));
    assert.equal(codexCalls().length, 0, `no reviewer for ${code} ${size} bytes`);
  }
});

test("render and finalize answer a failed stdin read with a JSON error, no stack", { skip: process.platform === "win32" }, () => {
  const session = execFileSync(process.execPath, [RUNNER, "init", "--skill-name", "review-plan", "--working-dir", workDir], { encoding: "utf8" }).trim().replace(/^SESSION:/, "");
  const big = JSON.stringify({ USER_REQUEST: "x".repeat(200 * 1024) });
  for (const [verb, args] of [["render", ["render", "--skill", "review-plan", "--template", "round1", "--skills-dir", SKILLS_DIR]], ["finalize", ["finalize", session]]]) {
    const r = spawnSync(process.execPath, [RUNNER, ...args], { input: big, encoding: "utf8", env: { ...process.env, ...stdinFaultFor(verb) } });
    assert.equal(r.status, 1, verb);
    assert.equal(JSON.parse(r.stdout).code, "STDIN_READ_FAILED", verb);
    assert.doesNotMatch(r.stderr, /\n\s+at /, `${verb}: no stack trace`);
  }
});

test("a stdin read that fails part way: reply on a finalized session launches nothing and changes nothing", { skip: process.platform === "win32" }, async () => {
  resetLog();
  setCodexOutput("### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "fin"), workingDir: workDir });
  assert.equal((await waitSession(begun.session_dir, { maxWaitSeconds: 30 })).next, "done");
  await endSession(begun.session_dir);
  const before = snapshot(begun.session_dir);
  for (const code of ["EIO", "EBADF"]) {
    let err;
    await withSavedEnv(stdinFaultFor("resume", code), () =>
      replySession(begun.session_dir, { inputText: withTail(`fin2${code}`, 1024 * 1024) }).catch(e => { err = e; }));
    assert.equal(err && err.code, "STDIN_READ_FAILED", code);
    assert.deepEqual(snapshot(begun.session_dir), before, `${code}: state, rounds, meta.json and every other file as they were`);
    assert.equal(codexCalls().length, 1, `${code}: only round 1 ever ran`);
  }
});

/** A preload for the runner's `verb`: its stdin read number `at` behaves as `how` ("EAGAIN" throws it once; "EOF" returns 0). */
function stdinQuirkFor(verb, at, how) {
  const preload = path.join(tmp, `stdin-${how}-${at}-${verb}.cjs`);
  fs.writeFileSync(preload, `const fs = require("node:fs"); const read = fs.readSync; let n = 0;
fs.readSync = function (fd, ...rest) {
  if (fd === 0 && process.argv[2] === ${JSON.stringify(verb)} && ++n === ${at}) {
    if (${JSON.stringify(how)} === "EOF") return 0;
    const e = new Error("EAGAIN"); e.code = "EAGAIN"; throw e;
  }
  return read.call(this, fd, ...rest);
};\n`);
  return { NODE_OPTIONS: `--require ${preload}` };
}

test("a reply whose stdin is not there yet waits for it: the reviewer gets the new prompt, never the last round's", { skip: process.platform === "win32" }, async () => {
  resetLog();
  setCodexOutput("### ISSUE-1: Something\n- Category: correctness\n- Severity: high\n- Problem: p\n\n### VERDICT\n- Status: REVISE\n");
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "late1"), workingDir: workDir });
  assert.equal((await waitSession(begun.session_dir, { maxWaitSeconds: 30 })).next, "respond");
  for (const size of [0, 1024 * 1024]) {
    setCodexOutput("### ISSUE-1: Something\n- Category: correctness\n- Severity: high\n- Problem: p\n\n### VERDICT\n- Status: REVISE\n");
    const tag = `late-${size}`;
    await withSavedEnv(stdinQuirkFor("resume", 1, "EAGAIN"), () =>
      replySession(begun.session_dir, { inputText: size ? withTail(tag, size) : inputFor("review-plan", tag) }));
    await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
    const last = codexCalls().at(-1);
    assert.ok(last.prompt.includes(`${tag}-`), `${size}: the new reply reached the reviewer`);
  }
  await endSession(begun.session_dir);
});

test("a stdin that ends early is STDIN_READ_FAILED: nothing launched, the session as it was", { skip: process.platform === "win32" }, async () => {
  resetLog();
  setCodexOutput("### ISSUE-1: Something\n- Category: correctness\n- Severity: high\n- Problem: p\n\n### VERDICT\n- Status: REVISE\n");
  let err;
  await withSavedEnv(stdinQuirkFor("start", 2, "EOF"), () =>
    beginSession({ skill: "review-plan", inputText: withTail("short1", 1024 * 1024), workingDir: workDir }).catch(e => { err = e; }));
  assert.equal(err && err.code, "STDIN_READ_FAILED");
  assert.match(err.message, /got 65536 of \d+ bytes/);
  assert.equal(codexCalls().length, 0);

  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "short2"), workingDir: workDir });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  const before = snapshot(begun.session_dir);
  err = undefined;
  await withSavedEnv(stdinQuirkFor("resume", 2, "EOF"), () =>
    replySession(begun.session_dir, { inputText: withTail("short3", 1024 * 1024) }).catch(e => { err = e; }));
  assert.equal(err && err.code, "STDIN_READ_FAILED");
  assert.deepEqual(snapshot(begun.session_dir), before);
  assert.equal(codexCalls().length, 1);
  await endSession(begun.session_dir);
});

test("the expected stdin size never reaches the reviewer", { skip: !DARWIN }, async () => {
  fs.rmSync(process.env.FAKE_CLAUDE_LOG, { force: true });
  fs.writeFileSync(process.env.FAKE_SECURITY_TOKEN_FILE, "token-A");
  fs.writeFileSync(process.env.FAKE_CLAUDE_OUTPUT, "### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  const begun = await beginSession({ skill: "review-plan", inputText: inputFor("review-plan", "nobytes"), workingDir: workDir, reviewer: "claude-cli" });
  await waitSession(begun.session_dir, { maxWaitSeconds: 30 });
  await endSession(begun.session_dir);
  assert.equal(claudeCalls()[0].stdinBytes, null);
});
