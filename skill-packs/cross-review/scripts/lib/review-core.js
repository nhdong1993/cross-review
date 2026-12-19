// Review session core: four high-level verbs (begin / wait / reply / end) on top of
// the low-level runner commands (init, render, start, poll, resume, finalize, stop).
//
// The verbs call review-runner.js as a child process, so the low-level commands keep
// exactly one implementation and their behavior is unchanged. Used by the runner CLI
// and by the MCP server.

import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getReviewer } from "./reviewers/index.js";
import { resolveSettings } from "./config.js";

const SCRIPTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUNNER = path.join(SCRIPTS_DIR, "review-runner.js");

// Same cadence as `poll`'s default --min-interval. The runner counts one stall tick per
// poll without new output, so polling faster would trip stall detection early.
export const POLL_INTERVAL_S = 120;
export const DEFAULT_MAX_WAIT_S = 110;
const CHECK_INTERVAL_MS = 2000;
// Reviewers run tests, builds and network commands (curl, npm view, git fetch) to verify
// claims, so sessions use the reviewer's full-access sandbox; the prompts forbid changing
// project files. The low-level `start` keeps the reviewer's default sandbox.

/**
 * Template names per skill and mode. `round1` starts the session, `reply` renders
 * every later round, `analysis` is the orchestrator's independent analysis (peer skills).
 *
 * `kind` is "review" (the default) or "implement": an implement skill makes the CLI change
 * project files, so its sessions are driven by the delegate_* MCP tools and end on DONE.
 */
export const SKILL_TEMPLATES = {
  "review-plan": {
    peer: false,
    modes: { default: { round1: "round1", reply: "rebuttal" } },
  },
  "review-impl": {
    peer: false,
    modes: {
      "working-tree": { round1: "working-tree-round1", reply: "rebuttal-working-tree" },
      branch: { round1: "branch-round1", reply: "rebuttal-branch" },
    },
  },
  "review-think": {
    peer: true,
    modes: { default: { round1: "round1", reply: "round2+", analysis: "analysis" } },
  },
  "review-pr": {
    peer: true,
    modes: { default: { round1: "round1", reply: "round2+", analysis: "analysis" } },
  },
  "delegate-impl": {
    peer: false,
    kind: "implement",
    modes: { default: { round1: "round1", reply: "revision" } },
  },
};

/** "review" (default) or "implement". */
export function skillKind(skill) {
  return SKILL_TEMPLATES[skill]?.kind || "review";
}

export function isImplementSkill(skill) {
  return skillKind(skill) === "implement";
}

export const REVIEW_SKILL_NAMES = Object.keys(SKILL_TEMPLATES).filter(s => !isImplementSkill(s));
export const IMPLEMENT_SKILL_NAMES = Object.keys(SKILL_TEMPLATES).filter(isImplementSkill);

/** Replaceable in tests: the Follow reviews step and the register-only step (default: dashboard/follow.js, loaded on first use). */
export const hooks = { follow: null, register: null };

export class ReviewError extends Error {
  constructor(message, code = "UNKNOWN_ERROR") {
    super(message);
    this.code = code;
  }
}

function resolveTemplates(skill, mode) {
  const entry = SKILL_TEMPLATES[skill];
  if (!entry) {
    throw new ReviewError(`Unknown skill: ${skill}. Known: ${Object.keys(SKILL_TEMPLATES).join(", ")}`, "UNKNOWN_SKILL");
  }
  const modeNames = Object.keys(entry.modes);
  const key = mode || (modeNames.length === 1 ? modeNames[0] : null);
  if (!key || !entry.modes[key]) {
    throw new ReviewError(`Skill ${skill} needs --mode, one of: ${modeNames.join(", ")}`, "INVALID_INPUT");
  }
  return { peer: entry.peer, mode: key, templates: entry.modes[key] };
}

export function isPeerSkill(skill) {
  return Boolean(SKILL_TEMPLATES[skill]?.peer);
}

/**
 * Default skills dir: installed layout keeps prompts at <skills>/<skill>/references and
 * the runner at <skills>/cross-review/scripts; the repo keeps them under ../skills.
 */
export function defaultSkillsDir(skill) {
  const installed = path.resolve(SCRIPTS_DIR, "..", "..");
  if (fs.existsSync(path.join(installed, skill, "references", "prompts.md"))) return installed;
  return path.resolve(SCRIPTS_DIR, "..", "skills");
}

function runRunner(args, input = "") {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [RUNNER, ...args], {
      encoding: "utf8",
      // the runner checks it got all of it (a late or short stdin is STDIN_READ_FAILED, not "no input")
      env: input ? { ...process.env, CROSS_REVIEW_STDIN_BYTES: String(Buffer.byteLength(input)) } : process.env,
      maxBuffer: 64 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      // a runner that succeeded without taking all of its input worked on part of it: a failure
      if (!error && inputError) {
        resolve({ code: 1, stdout: "", stderr: `the runner did not read all of its input (${inputError.code || inputError.message})` });
        return;
      }
      resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout, stderr });
    });
    // The runner may answer and exit before reading a large input (a missing CLI, a failed
    // credential lookup): then its own JSON error is the result, not this pipe's EPIPE
    let inputError = null;
    child.stdin.on("error", e => { inputError = e; });
    child.stdin.end(input);
  });
}

function runnerFailure(result, fallbackCode) {
  try {
    const parsed = JSON.parse(result.stdout);
    if (parsed && parsed.error) return new ReviewError(parsed.error, parsed.code || fallbackCode);
  } catch {}
  const msg = (result.stderr || result.stdout || "").trim() || `runner exited with code ${result.code}`;
  return new ReviewError(msg, fallbackCode);
}

async function runnerJson(args, input = "", fallbackCode = "RUNNER_ERROR") {
  const result = await runRunner(args, input);
  if (result.code !== 0) throw runnerFailure(result, fallbackCode);
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new ReviewError(`Runner returned invalid JSON for ${args[0]}: ${result.stdout.slice(0, 200)}`, "RUNNER_ERROR");
  }
}

function readState(sessionDir) {
  return JSON.parse(fs.readFileSync(path.join(sessionDir, "state.json"), "utf8"));
}

/** The skill a session was started with, from its state on disk. INVALID_SESSION when unreadable. */
export function readSessionSkill(sessionDir) {
  try {
    return readState(sessionDir).skill_name;
  } catch (e) {
    throw new ReviewError(`Cannot read session state: ${e.message}`, "INVALID_SESSION");
  }
}

function updateState(sessionDir, updates) {
  const file = path.join(sessionDir, "state.json");
  const state = { ...readState(sessionDir), ...updates };
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

/** Keep the round's input exactly as received (the dashboard reads replies and titles from it). */
function writeRoundInput(sessionDir, round, text) {
  const dir = path.join(sessionDir, "inputs");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `round-${String(round).padStart(3, "0")}.md`);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, file);
}

export function placeholderNames(skillsDir, skill) {
  const promptsPath = path.join(skillsDir, skill, "references", "prompts.md");
  let md;
  try {
    md = fs.readFileSync(promptsPath, "utf8");
  } catch (e) {
    throw new ReviewError(`Cannot read ${promptsPath}: ${e.message}`, "IO_ERROR");
  }
  return new Set([...md.matchAll(/\{([A-Z][A-Z_0-9]+)\}/g)].map(m => m[1]));
}

/**
 * Parse review input markdown into placeholder values.
 *
 * Optional front-matter (`---` lines) holds single-line `NAME: value` pairs. The body
 * holds multi-line values as `## NAME` sections; only headings that name a placeholder
 * of the skill start a section, so other `##` lines stay inside the value.
 */
export function parseReviewInput(text, knownNames) {
  const values = {};
  let body = (text || "").replace(/\r\n?/g, "\n");
  const fm = body.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  if (fm) {
    for (const line of fm[1].split("\n")) {
      const m = line.match(/^([A-Z][A-Z_0-9]+)[ \t]*:[ \t]*(.*)$/);
      if (m) values[m[1]] = m[2].trim();
    }
    body = body.slice(fm[0].length);
  }
  let current = null;
  let buffer = [];
  const flush = () => {
    if (current) values[current] = buffer.join("\n").trim();
  };
  for (const line of body.split("\n")) {
    const m = line.match(/^##[ \t]+([A-Z][A-Z_0-9]+)[ \t]*$/);
    if (m && knownNames.has(m[1])) {
      flush();
      current = m[1];
      buffer = [];
    } else if (current) {
      buffer.push(line);
    } else {
      // `NAME: value` lines before the first section, written without --- fences
      const scalar = line.match(/^([A-Z][A-Z_0-9]+)[ \t]*:[ \t]*(.*)$/);
      if (scalar && knownNames.has(scalar[1])) values[scalar[1]] = scalar[2].trim();
    }
  }
  flush();
  return values;
}

const namesByDir = new Map();
/** Placeholder names in <skillsDir>/<skill>/references/prompts.md, as the runner reads them; null when missing. */
function skillNames(skill, skillsDir) {
  const dir = skillsDir || defaultSkillsDir(skill);
  const key = `${dir}\0${skill}`;
  if (!namesByDir.has(key)) {
    let names = null;
    try {
      names = placeholderNames(dir, skill);
    } catch {}
    namesByDir.set(key, names);
  }
  return namesByDir.get(key);
}

/**
 * Placeholder values of a stored round input, split the way the runner split it: only the
 * placeholders of the session's prompts (state.skills_dir, else the default) start a
 * section, so other `## HEADINGS` stay inside the value. Without the prompts, every
 * `## NAME` and `NAME:` counts.
 */
export function inputValues(text, skill, skillsDir = null) {
  if (!text) return {};
  let names = skill ? skillNames(skill, skillsDir) : null;
  if (!names) {
    names = new Set();
    for (const m of text.matchAll(/^##[ \t]+([A-Z][A-Z_0-9]+)[ \t]*$/gm)) names.add(m[1]);
    for (const m of text.matchAll(/^([A-Z][A-Z_0-9]+)[ \t]*:/gm)) names.add(m[1]);
  }
  return parseReviewInput(text, names);
}

/** Placeholder values of the input stored for `round` (inputs/round-NNN.md); null when there is none. */
export function roundInputValues(sessionDir, round, skill, skillsDir = null) {
  let text;
  try {
    text = fs.readFileSync(path.join(sessionDir, "inputs", `round-${String(round).padStart(3, "0")}.md`), "utf8");
  } catch {
    return null;
  }
  return inputValues(text, skill, skillsDir);
}

async function render(skill, template, skillsDir, values) {
  const result = await runRunner(
    ["render", "--skill", skill, "--template", template, "--skills-dir", skillsDir],
    JSON.stringify(values),
  );
  if (result.code !== 0) throw runnerFailure(result, "RENDER_FAILED");
  return result.stdout;
}

function readInput({ inputText, inputFile }) {
  if (typeof inputText === "string") return inputText;
  if (inputFile) {
    try {
      return fs.readFileSync(inputFile === "-" ? 0 : inputFile, "utf8");
    } catch (e) {
      throw new ReviewError(`Cannot read input: ${e.message}`, "IO_ERROR");
    }
  }
  throw new ReviewError("Review input is required", "INVALID_INPUT");
}

/** Settings for a new session; a broken config file is CONFIG_INVALID, before any session exists. */
function sessionSettings(skill, workingDir, explicit) {
  try {
    return resolveSettings({ skill, workingDir, explicit });
  } catch (e) {
    if (e.code === "CONFIG_INVALID") throw new ReviewError(e.message, "CONFIG_INVALID");
    throw e;
  }
}

/** The reviewer's own check of a model and effort (e.g. an effort the model lacks); INVALID_SELECTION when it fails. */
function checkSelection(reviewerModule, model, effort) {
  if (!reviewerModule.checkSelection) return;
  const r = reviewerModule.checkSelection({ model: model || null, effort });
  if (r && r.ok === false) throw new ReviewError(r.message, "INVALID_SELECTION");
}

// The workspace as init resolved it: <ws>/.cross-review/sessions/<id>
const workspaceOf = sessionDir => path.dirname(path.dirname(path.dirname(path.resolve(sessionDir))));

/** Follow reviews: open the session in the dashboard. Failures only become dashboard_error. */
async function follow(sessionDir) {
  try {
    const fn = hooks.follow || (await import("./dashboard/follow.js")).followInDashboard;
    const r = await fn({ sessionDir, workingDir: workspaceOf(sessionDir) });
    // a page that exists but did not open is an error; its text carries the link
    return r && r.url && !r.error ? { dashboard_url: r.url } : { dashboard_error: (r && r.error) || "the dashboard did not answer" };
  } catch (e) {
    return { dashboard_error: e.message };
  }
}

/** List the session's workspace in a dashboard that is already running; silent, never fails. */
async function register(sessionDir) {
  try {
    const fn = hooks.register || (await import("./dashboard/follow.js")).registerWithDashboard;
    await fn({ workingDir: workspaceOf(sessionDir) });
  } catch {
    // no dashboard, or it did not answer: the review goes on
  }
}

/**
 * Start a review: init the session, render round 1, launch the reviewer (default codex).
 * Returns { session_dir, round: 1, status: "running", next: "running", next_reason, next_action, analysis_prompt?, dashboard_url? | dashboard_error? }.
 * Reviewer, model and effort not passed come from the config (workspace, then global);
 * `caller` ({name, title?, version?}, from the MCP client) is stored for the dashboard.
 */
export async function beginSession({ skill, mode, inputText, inputFile, workingDir, model, effort, timeout, reviewer, skillsDir, caller }) {
  // The runner sets this for every reviewer it starts: a reviewer must not open reviews of its own
  if (process.env.CROSS_REVIEW_REVIEWER) {
    throw new ReviewError(`A review cannot start inside a reviewer (CROSS_REVIEW_REVIEWER=${process.env.CROSS_REVIEW_REVIEWER})`, "NESTED_REVIEW");
  }
  const resolved = resolveTemplates(skill, mode);
  const settings = sessionSettings(skill, workingDir || process.cwd(), { reviewer, model, effort });
  const reviewerModule = getReviewer(settings.reviewer);
  checkSelection(reviewerModule, settings.model, settings.effort);
  // Absolute, so later replies from another working directory find the same prompts
  const dir = path.resolve(skillsDir || defaultSkillsDir(skill));
  const raw = readInput({ inputText, inputFile });
  const values = parseReviewInput(raw, placeholderNames(dir, skill));

  const prompt = await render(skill, resolved.templates.round1, dir, values);
  const analysisPrompt = resolved.templates.analysis
    ? await render(skill, resolved.templates.analysis, dir, values)
    : null;

  const init = await runRunner(["init", "--skill-name", skill, "--working-dir", workingDir || process.cwd(), "--reviewer", reviewerModule.name]);
  const line = init.stdout.trim();
  if (init.code !== 0 || !line.startsWith("SESSION:")) throw runnerFailure(init, "INIT_FAILED");
  const sessionDir = line.slice("SESSION:".length);

  updateState(sessionDir, { skills_dir: dir, mode: resolved.mode, settings_sources: settings.sources, ...(caller ? { caller } : {}) });

  const startArgs = ["start", sessionDir, "--effort", settings.effort];
  if (settings.model) startArgs.push("--model", settings.model);
  if (timeout) startArgs.push("--timeout", String(timeout));
  startArgs.push("--sandbox", reviewerModule.fullAccessSandbox);
  await runnerJson(startArgs, prompt, "START_FAILED");
  writeRoundInput(sessionDir, 1, raw);

  const out = { session_dir: sessionDir, round: 1, status: "running", ...RUNNING };
  if (analysisPrompt !== null) out.analysis_prompt = analysisPrompt;
  if (settings.open_dashboard === true) Object.assign(out, await follow(sessionDir));
  else await register(sessionDir);
  return out;
}

function roundStatus(review) {
  if (!review) return null;
  return (review.verdict && review.verdict.status) || review.suggested_status || null;
}

// begin and reply return at once and the reviewer runs detached: nothing wakes a caller that ends its turn
const RUNNING = {
  next: "running",
  next_reason: "reviewer_running",
  next_action: "This round is still running and nothing notifies you when it ends. Do not end your turn before review_wait (CLI: wait) returns a next other than running, unless a background `wait` command your client tracks will wake you.",
};

/**
 * Decide the orchestrator's next step from a poll result.
 * Returns { next, next_reason }, plus next_action while the round is running.
 */
export function computeNext(pollJson, state = {}) {
  const status = pollJson && pollJson.status;
  if (status === "running") return { ...RUNNING };

  if (status === "completed") {
    const review = pollJson.review || null;
    const verdict = roundStatus(review);
    if ((pollJson.convergence && pollJson.convergence.stalemate) || verdict === "STALEMATE") {
      return { next: "done", next_reason: "stalemate" };
    }
    if (isPeerSkill(state.skill_name)) {
      return { next: "cross_check", next_reason: "peer_verdict_is_advisory" };
    }
    const issues = review && Array.isArray(review.blocks) ? review.blocks.length : 0;
    // An implementation session ends on DONE; everything below is the unchanged review contract
    if (isImplementSkill(state.skill_name) && verdict === "DONE") return { next: "done", next_reason: "completed" };
    if (verdict === "APPROVE") return { next: "done", next_reason: "approved" };
    if (verdict || issues > 0) return { next: "respond", next_reason: verdict ? `verdict_${verdict.toLowerCase()}` : "open_issues" };
    return { next: "ask_user", next_reason: "missing_verdict" };
  }

  if (status === "timeout" && pollJson.timeout_reason === "runner_deadline" && pollJson.recoverable === true
    && pollJson.thread_id && pollJson.progress_observed === true) {
    return { next: "stopped", next_reason: "recoverable_timeout" };
  }
  return { next: "stopped", next_reason: (pollJson && (pollJson.failure_reason || status)) || "unknown" };
}

export function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// shortcut: fixed 20 newest / 150 chars, make configurable if callers need more history
const MAX_ACTIVITIES = 20;
const MAX_DETAIL = 150;

/**
 * Keeps a result small enough for an MCP client (about 50,000 characters): the newest activities,
 * each detail cut the way the adapters cut reasoning. Idempotent; activities_omitted adds up what
 * this and any earlier cut dropped, and is present only when something was.
 */
export function capActivities(list = [], omitted = 0) {
  const dropped = Math.max(0, list.length - MAX_ACTIVITIES);
  const activities = list.slice(dropped).map(a =>
    typeof a.detail === "string" && a.detail.length > MAX_DETAIL ? { ...a, detail: a.detail.slice(0, MAX_DETAIL) + "..." } : a);
  const total = omitted + dropped;
  return total > 0 ? { activities, activities_omitted: total } : { activities };
}

/**
 * Wait up to maxWaitSeconds for the current round. Polls at the runner's cadence, and
 * immediately once the reviewer process has exited. Returns the poll JSON plus next/next_reason.
 */
export async function waitSession(sessionDir, { maxWaitSeconds = DEFAULT_MAX_WAIT_S } = {}) {
  const deadline = Date.now() + maxWaitSeconds * 1000;
  const finalFile = path.join(sessionDir, "final.txt");
  let state;
  try {
    state = readState(sessionDir);
  } catch (e) {
    throw new ReviewError(`Cannot read session state: ${e.message}`, "INVALID_SESSION");
  }

  // Each poll returns only activities new since the previous poll; keep the newest of all of them
  let capped = capActivities();
  for (;;) {
    state = readState(sessionDir);
    const now = Math.floor(Date.now() / 1000);
    const due = !state.last_poll_at || now - state.last_poll_at >= POLL_INTERVAL_S;
    if (fs.existsSync(finalFile) || !isAlive(state.pid) || due) {
      const pollJson = await runnerJson(["poll", sessionDir, "--min-interval", "0"], "", "POLL_FAILED");
      capped = capActivities([...capped.activities, ...(pollJson.activities || [])],
        (capped.activities_omitted || 0) + (pollJson.activities_omitted || 0));
      if (pollJson.status !== "running" || Date.now() >= deadline) {
        return { ...pollJson, ...capped, ...computeNext(pollJson, readState(sessionDir)) };
      }
    }
    if (Date.now() + CHECK_INTERVAL_MS > deadline) {
      const elapsed = state.started_at ? now - state.started_at : null;
      return { status: "running", round: state.round, elapsed_seconds: elapsed, ...capped, ...computeNext({ status: "running" }, state) };
    }
    await sleep(CHECK_INTERVAL_MS);
  }
}

/**
 * Send the next round: render the skill's round-2+ template from the input and resume.
 * Model and effort default to the session's stored values; passing one updates the store.
 */
export async function replySession(sessionDir, { inputText, inputFile, model, effort, expectedKind = "review" } = {}) {
  const state = readState(sessionDir);
  const skill = state.skill_name;
  // A reply resumes whatever skill the session holds, and an implement session's CLI writes files.
  // Every caller therefore says which kind it means to drive, and the default is the safe one, so
  // a review-side path (the MCP review_reply, the CLI `reply`) can never launch an implementer.
  if (skillKind(skill) !== expectedKind) {
    throw new ReviewError(
      `This is a ${skillKind(skill)} session (skill ${skill}); a ${expectedKind} reply cannot drive it`
        + (expectedKind === "review" ? ". Use delegate_reply, or the CLI with --kind implement" : ". Use review_reply, or the CLI without --kind"),
      "SESSION_KIND_MISMATCH",
    );
  }
  const resolved = resolveTemplates(skill, state.mode);
  // `start`/`resume` record effort and model in state.json
  const useEffort = effort || state.effort || "high";
  const useModel = model || state.model || null;
  // before anything is rendered or launched, so a refused reply leaves the session as it was
  checkSelection(getReviewer(state.reviewer), useModel, useEffort);

  const dir = state.skills_dir || defaultSkillsDir(skill);
  const raw = readInput({ inputText, inputFile });
  const values = parseReviewInput(raw, placeholderNames(dir, skill));
  const prompt = await render(skill, resolved.templates.reply, dir, values);

  const args = ["resume", sessionDir, "--effort", useEffort];
  if (useModel) args.push("--model", useModel);
  if (state.timeout) args.push("--timeout", String(state.timeout));
  // Only a poll closes a round (thread id, review, final.txt), and callers reply without waiting:
  // close it here at wait's own cadence, so a live reviewer gets no extra stall tick.
  if (!fs.existsSync(path.join(sessionDir, "final.txt"))
    && (await waitSession(sessionDir, { maxWaitSeconds: 0 })).status === "running") {
    throw new ReviewError("The reviewer is still working on this round: call wait until next is not running, then reply", "ROUND_STILL_RUNNING");
  }
  const result = await runnerJson(args, prompt, "RESUME_FAILED");
  writeRoundInput(sessionDir, result.round, raw);
  // The session is open again, so its finalization is stale: meta.json would otherwise keep the
  // dashboard showing the old verdict (an approved review, a finished delegation) over this round.
  fs.rmSync(path.join(sessionDir, "meta.json"), { force: true });
  const sources = { ...(state.settings_sources || {}) };
  if (model) sources.model = "requested";
  if (effort) sources.effort = "requested";
  updateState(sessionDir, { ended_at: null, end_outcome: null, ...(model || effort ? { settings_sources: sources } : {}) });
  // a dashboard restarted since `begin` lists this workspace again
  await register(sessionDir);
  // the runner's own status ("started") stays; computeNext would read it as a stopped round
  return { ...result, ...RUNNING };
}

/**
 * End the session. Finalizes when the review reached a normal end — the reviewer's
 * verdict for plan/impl review, the orchestrator's `outcome` for peer skills — then stops.
 */
export async function endSession(sessionDir, { outcome } = {}) {
  const state = readState(sessionDir);
  const peer = isPeerSkill(state.skill_name);
  let finalVerdict = null;

  if (peer) {
    if (outcome) {
      const normalized = String(outcome).toLowerCase();
      if (normalized !== "consensus" && normalized !== "stalemate") {
        throw new ReviewError("--outcome must be consensus or stalemate", "INVALID_INPUT");
      }
      finalVerdict = normalized.toUpperCase();
    }
  } else {
    let last = null;
    try {
      last = JSON.parse(fs.readFileSync(path.join(sessionDir, "final.txt"), "utf8"));
    } catch {}
    if (last && computeNext(last, state).next === "done") finalVerdict = "";
  }

  let finalized = false;
  let verdict;
  let error;
  if (finalVerdict !== null) {
    const stdin = finalVerdict ? JSON.stringify({ verdict: finalVerdict }) : "";
    try {
      const out = await runnerJson(["finalize", sessionDir], stdin, "FINALIZE_FAILED");
      finalized = true;
      verdict = out.meta && out.meta.verdict;
    } catch (e) {
      error = { message: e.message, code: e.code };
    }
  }
  await runnerJson(["stop", sessionDir], "", "STOP_FAILED");
  updateState(sessionDir, { ended_at: Math.floor(Date.now() / 1000), end_outcome: finalized ? "finalized" : "stopped" });
  const out = { status: "ended", session_dir: sessionDir, finalized };
  if (verdict) out.verdict = verdict;
  if (error) out.error = error;
  // The History summary is optional: its failure never makes the end itself an error
  try {
    // shortcut: a session from before history_key gets one here, read-then-write; two ends of the
    // same old session at once can leave two files. Only sessions started before this version.
    if (!readState(sessionDir).history_key) updateState(sessionDir, { history_key: crypto.randomUUID() });
    const { archiveSession } = await import("./history.js");
    archiveSession(sessionDir, { finalized });
  } catch (e) {
    out.archive_warning = `History summary not saved: ${e.message}`;
  }
  return out;
}
