// A review session as handoffs: who passed which slip to whom, and when. A slip is the task (T),
// the user's request (Q), one issue (its number) or a plain message (M). It reads what the shipped
// dashboard's model already works out and writes nothing.
//
//   relay(parsed, {now, isAlive, wsName}) → { key parts, caller, worker, state, items, events, acts, tests }

import { classify } from "../skill-packs/cross-review/scripts/lib/dashboard/model.js";
import { attachTimes } from "../skill-packs/cross-review/scripts/lib/dashboard/activity.js";
import { readLineTimes } from "../skill-packs/cross-review/scripts/lib/line-times.js";
import { testRuns } from "./tests.mjs";

// MCP client name → its CLI, as in the shipped dashboard's CALLER_FAMILY (ui/app.js)
const CALLER_CLI = { "claude-code": "claude", "codex-mcp-client": "codex", "antigravity-client": "agy", devin: "devin" };
const AGENTS = {
  claude: ["Claude Code", "CC"], codex: ["Codex", "CX"], agy: ["Antigravity", "AG"],
  grok: ["Grok Build", "GK"], "claude-cli": ["Claude CLI", "CL"], devin: ["Devin", "D"],
};
const initial = name => (Array.from(name)[0] || "?").toUpperCase();
const agentOf = cli => ({ id: cli, name: AGENTS[cli][0], chip: AGENTS[cli][1], face: cli });

/** The two sides of a session, and what the reviewer runs. A CLI that calls itself gets a second seat ("codex~2"). */
export function sides({ caller, reviewer, model, effort }) {
  let from;
  if (!caller) from = { id: "unknown", name: "Unknown agent", chip: "?", face: "unknown" };
  else if (Object.hasOwn(CALLER_CLI, caller.name)) from = agentOf(CALLER_CLI[caller.name]);
  else {
    const name = String(caller.title || caller.name).trim() || "Unknown agent";
    from = { id: `other:${caller.name}`, name, chip: initial(name), face: "unknown" };
  }
  // a damaged state.json can hold anything here
  const cli = typeof reviewer === "string" ? reviewer.trim() : "";
  const to = Object.hasOwn(AGENTS, cli) ? agentOf(cli) : { id: `other:${cli}`, name: cli || "Unknown agent", chip: initial(cli), face: "unknown" };
  const said = x => (typeof x === "string" ? x : "");
  return { caller: from, worker: from.id === to.id ? { ...to, id: `${to.id}~2`, name: `${to.name} (second)`, twin: to.id } : to, model: said(model) || `${to.name} default`, effort: said(effort) };
}

// what the model's ledger says of an issue → the slip's colour and whether it is settled
const REVIEWED = { raised: "finding", reopened: "finding", "still open": "finding", maintained: "finding", open: "finding", verified: "ok", closed: "ok", withdrawn: "withdrawn" };
const SETTLED = new Set(["verified", "closed", "withdrawn"]);
const ANSWERED = new Set(["fixed", "disputed"]);

const ASK = { "review-plan": "asked for a plan review", "review-think": "opened a debate", "review-pr": "asked for a PR review", "delegate-impl": "handed over the task" };
const SAY_MAX = 110;
const ACTS_MAX = 150;
const LOG_LINES = 3; // what the page's log paper shows (app.js)

/** Cut at a word when one is near, never inside a character. */
export function clip(text, max = SAY_MAX) {
  const chars = Array.from(String(text || ""));
  if (chars.length <= max) return chars.join("");
  const cut = chars.slice(0, max).join("");
  const space = cut.lastIndexOf(" ");
  return `${space > cut.length / 2 ? cut.slice(0, space) : cut}…`;
}

/** The first line, for a speech bubble, as it was written: marks and code stay, and a cut is always shown. */
export function firstLine(text, max = SAY_MAX) {
  const [line = "", ...more] = String(text || "").trim().split(/\r?\n/);
  const cut = clip(line, max);
  return more.length && !cut.endsWith("…") ? `${cut} …` : cut;
}

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function reviewText(words, { success, peer, verdict, round }) {
  const n = (...w) => Object.values(words).filter(x => w.includes(x)).length;
  const parts = [
    n("verified") && `verified ${n("verified")}`, n("withdrawn") && `withdrew ${n("withdrawn")}`, n("closed") && `closed ${n("closed")}`,
    n("raised") && `raised ${round > 1 ? `${n("raised")} new` : count(n("raised"), "issue")}`, n("reopened") && `reopened ${n("reopened")}`,
    n("still open", "open") && `sent ${n("still open", "open")} back`, n("maintained") && `held firm on ${n("maintained")}`,
  ].filter(Boolean).join(", ");
  if (success) return verdict === "DONE" ? "finished the task" : `approved${parts ? `: ${parts}` : ""}`;
  // a peer's verdict is advice: the caller decides how the debate ends
  const advice = peer && { CONSENSUS: "suggested consensus", STALEMATE: "suggested ending without agreement" }[verdict];
  if (parts || advice) return [parts, advice].filter(Boolean).join(", ");
  if (verdict === "BLOCKED") return "is blocked and asked a question";
  return peer ? "answered with a position" : "replied";
}

/**
 * Everything the page needs to replay one session. The ledger's trail says what happened to an
 * issue but not when, so the session is classified once per round, on the rounds up to it: what a
 * round adds to the trail is that round's doing.
 */
export function relay(parsed, { now, isAlive = () => false, wsName = "" } = {}) {
  const { summary, detail } = classify(parsed, { now, isAlive });
  const { caller, worker, model, effort } = sides(summary);
  const c = caller.id;
  const w = worker.id;
  const events = [];
  const ask = detail.thread.find(m => m.who === "us");
  const start = summary.createdAt || (parsed.rounds[0] && parsed.rounds[0].entry.started_at) || now;
  if (ask) events.push({ t: start, from: "you", to: c, go: { Q: ["task", "asked"] }, text: "asked for this", say: firstLine(ask.md) });

  const seen = new Map(); // issue id → length of its trail so far
  const open = new Set(); // issues not settled
  const task = { issued: false, at: c, closed: false };
  const acts = [];
  const tests = []; // the reviewer's commands that ran tests: from when, until when, and how the whole command ended ("" while it runs)
  let clock = start;
  const at = t => (clock = Math.max(clock, t || 0)); // files can disagree by a second; handoffs keep their order

  parsed.rounds.forEach((r, i) => {
    const upTo = i + 1 === parsed.rounds.length ? detail : classify({ ...parsed, meta: null, rounds: parsed.rounds.slice(0, i + 1) }, { now, isAlive }).detail;
    const answers = {};
    const reviewed = {};
    for (const issue of upTo.ledger) {
      for (const word of issue.trail.slice(seen.get(issue.id) || 0)) (ANSWERED.has(word) ? answers : reviewed)[issue.id] = word;
      seen.set(issue.id, issue.trail.length);
    }

    // the caller sends the round
    const sent = {};
    for (const id of open) sent[id] = answers[id] ? [answers[id], answers[id]] : parsed.peer ? ["position", "discussed"] : ["finding", "not answered"];
    if (!Object.keys(sent).length) sent[task.at === c ? "T" : "M"] = [i ? "position" : "task", i ? "answered" : "handed over"];
    if (sent.T) Object.assign(task, { issued: true, at: w });
    const reply = [...upTo.thread].reverse().find(m => m.kind === "reply" && m.round === r.round - 1);
    const items = reply && !reply.reply.peer ? [...reply.reply.disputed, ...reply.reply.fixed] : [];
    const fixed = Object.values(answers).filter(x => x === "fixed").length;
    const disputed = Object.values(answers).filter(x => x === "disputed").length;
    const startedAt = at(r.entry.started_at);
    events.push({
      t: startedAt, r: r.round, from: c, to: w, go: sent,
      text: !i ? ASK[parsed.skill] || "asked for a review" : [fixed && `fixed ${count(fixed, "issue")}`, disputed && `disputed ${disputed}`].filter(Boolean).join(", ") || "answered",
      say: i ? firstLine(items[0] && items[0].text) : "",
    });

    const last = [...upTo.thread].reverse().find(m => m.who === "rv" && m.round === r.round), running = last?.kind === "running";
    const over = r.entry.completed_at || r.lastTime || startedAt;
    const ran = new Map(); // the round's commands that ran tests → which
    for (const it of r.items) { const found = it.raw ? testRuns(it.raw) : []; if (found.length) ran.set(it, found); }
    const ends = ran.size ? attachTimes([...ran.keys()].map(it => ({ line: it.lastLine })), readLineTimes(parsed.dir, r.round), r.entry.started_at) : [];
    [...ran].forEach(([it, found], n) => {
      const open = it.status === "in_progress", stamp = t => (t === null ? null : running ? r.entry.started_at + t : Math.min(over, r.entry.started_at + t)); // no log line outlasts its round
      const from = stamp(it.t) ?? startedAt, done = open ? null : stamp(ends[n].t);
      // a reviewer that is gone finishes nothing: its open command stopped with it
      tests.push({ t: from, runs: found, end: open ? (running ? "" : "stopped") : it.exitCode || it.status === "failed" ? "failed" : "ended", done: running && done === null ? null : Math.max(from, done ?? over) }); // an end nobody stamped: by the round's
    });

    // enough activity to follow along: every round gets a share of ACTS_MAX and keeps its newest lines
    const timed = r.entry.started_at ? r.items.filter(it => it.t !== null) : [];
    const share = Math.max(1, Math.floor(ACTS_MAX / parsed.rounds.length) - LOG_LINES);
    const step = Math.ceil((timed.length - LOG_LINES) / share);
    timed.forEach((it, n) => {
      const older = timed.length - LOG_LINES - n;
      if (older <= 0 || older % step === 0) acts.push([r.entry.started_at + it.t, clip(ran.has(it) ? `Ran tests: ${ran.get(it).join("; ")}` : it.kind === "test" ? `Ran ${it.what}` : it.text, 90), ran.has(it) ? "test" : it.kind === "test" ? "run" : it.kind, it.key]);
    });

    // the reviewer hands it back
    if (!last || running) return;
    const doneAt = at(over);
    const back = {};
    if (last.kind === "stopped") {
      // nothing was checked: the slips come back as they were
      for (const id of open) back[id] = [null, "not checked"];
      if (!open.size && task.at === w) { back.T = ["blocked", "stopped"]; task.at = c; }
      events.push({ t: doneAt, r: r.round, from: w, to: c, go: back, stopped: true, text: "stopped before finishing", say: firstLine(last.error) });
      return;
    }
    const verdict = last.verdict.label.toUpperCase();
    // what ends a session by itself (computeNext in review-core.js)
    const success = !parsed.peer && (verdict === "APPROVE" || (verdict === "DONE" && parsed.skill === "delegate-impl"));
    const settle = {};
    for (const [id, word] of Object.entries(reviewed)) {
      if (SETTLED.has(word)) { settle[id] = [REVIEWED[word], word]; open.delete(Number(id)); }
      else { back[id] = [REVIEWED[word] || "finding", word]; open.add(Number(id)); }
    }
    // a round without a verdict or findings checked nothing: its slips come back as they were
    for (const id of open) if (!back[id]) back[id] = [null, "not checked"];
    if (task.at === w && (success || !Object.keys(back).length)) {
      back.T = success ? ["ok", verdict === "DONE" ? "done" : "approved"] : verdict === "BLOCKED" ? ["blocked", "blocked"] : ["position", "answered"];
      Object.assign(task, { at: c, closed: success });
    }
    if (!Object.keys(back).length) back.M = [success ? "ok" : "position", "answered"];
    const review = r.final && r.final.review;
    events.push({
      t: doneAt, r: r.round, from: w, to: c, go: back, settle, ...(success ? { closes: true } : {}),
      text: reviewText(reviewed, { success, peer: parsed.peer, verdict, round: r.round }),
      say: firstLine(last.reasonMd || (review && review.verdict && review.verdict.reason) || ""),
    });
  });

  const over = summary.group === "history";
  const good = summary.state === "approve" || summary.state === "consensus";
  if (parsed.state.ended_at && (good || summary.state === "stalemate")) {
    // the caller settled it without a last approval (a debate, a peer review): what still lies about is put away; an issue keeps the colour of how it was left
    const settle = {};
    if (good) for (const id of [...open, ...(task.issued && !task.closed ? ["T"] : [])]) settle[id] = [id === "T" ? "ok" : null, "settled"];
    events.push({ t: at(parsed.state.ended_at), from: c, to: "you", go: ask ? { Q: good ? ["ok", "returned"] : ["blocked", "yours to decide"] } : {}, settle, closes: true, text: good ? (parsed.peer ? "settled it and returned the result" : "returned the result") : "left the decision to you", say: good ? "" : firstLine(detail.status.what) });
  }
  if (over && events.length) events[events.length - 1].end = summary.label;

  const items = { T: { title: summary.title, where: parsed.skill } };
  for (const x of detail.ledger) items[x.id] = { title: x.title, where: x.location || "", severity: x.severity };
  return {
    id: summary.id, title: summary.title, wsName, skill: parsed.skill, caller, worker, model, effort, state: summary.state, label: summary.label, good, over,
    warn: Boolean(summary.warn), since: summary.since, items, events, acts, tests,
  };
}
