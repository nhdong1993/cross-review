// ~/.cross-review/history: one summary per session, written by the runner at each end, so the
// dashboard's History keeps the row after the session folder (a removed worktree) is gone.
// shortcut: never pruned (~1 KB per session), add a cleanup when it passes ~10k files

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { classify, readSession } from "./dashboard/model.js";

export const historyDir = () => path.join(os.homedir(), ".cross-review", "history");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STATES = new Set(["approve", "consensus", "stalemate", "stopped"]);

/** Write the summary of the close that just happened; `finalized` false archives it as stopped. */
export function archiveSession(sessionDir, { finalized }) {
  // the canonical folder: its name is the session's public id (an MCP caller may pass an alias)
  const parsed = readSession(fs.realpathSync(sessionDir), { logs: false });
  if (!parsed) throw new Error("cannot read the session state");
  const key = parsed.state.history_key;
  if (typeof key !== "string" || !UUID.test(key)) throw new Error(`invalid history_key ${JSON.stringify(key)}`);
  const { summary: s } = classify(parsed);
  const record = {
    v: 1,
    history_key: key,
    id: s.id,
    skill: s.skill,
    workspace: parsed.state.working_dir,
    title: s.title,
    state: finalized ? s.state : "stopped",
    rounds: s.rounds,
    issues: s.issues,
    issueCount: s.issueCount,
    model: s.model,
    // only an effort the runner recorded at launch: one inferred from the request could be wrong
    ...(s.effortRecorded ? { effort: s.effort } : {}),
    reviewer: s.reviewer,
    // the MCP client that ran it, for the History row's chips; the CLI records none
    ...(s.caller ? { caller: s.caller } : {}),
    reviewerSeconds: s.reviewerSeconds,
    createdAt: s.createdAt,
    endedAt: parsed.state.ended_at || null,
  };
  // never publish what the dashboard would skip: the previous summary stays instead
  if (!validRecord(record)) throw new Error("the summary does not match the archive format");
  const dir = historyDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // a link would make the chmod below change some other folder
  if (!fs.lstatSync(dir).isDirectory()) throw new Error(`${dir} is not a folder`);
  // mode applies on creation only: an existing folder is made private too
  if (process.platform !== "win32") fs.chmodSync(dir, 0o700);
  const file = path.join(dir, `${key}.json`);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  // created here, exclusively: only a file this writer made is removed on failure
  const fd = fs.openSync(tmp, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(record) + "\n");
    } finally {
      fs.closeSync(fd);
    }
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  return file;
}

const str = v => typeof v === "string";
const num = v => typeof v === "number" && Number.isFinite(v);
const numOrNull = v => v === null || num(v);
/** A caller as the dashboard model gives it: {name, title or null}. */
const validCaller = c => Boolean(c) && typeof c === "object" && str(c.name) && (c.title === null || str(c.title));

/** A record exactly as archiveSession writes it; anything else is skipped. */
export function validRecord(r) {
  return Boolean(r) && typeof r === "object" && r.v === 1 && str(r.history_key) && UUID.test(r.history_key)
    && str(r.workspace) && path.isAbsolute(r.workspace) && str(r.id) && str(r.skill) && str(r.title)
    && str(r.issues) && str(r.reviewer) && STATES.has(r.state) && num(r.rounds) && num(r.issueCount)
    && num(r.reviewerSeconds) && numOrNull(r.createdAt) && numOrNull(r.endedAt) && (r.model === null || str(r.model))
    // effort and caller came later: a summary written before them has none
    && (r.effort === undefined || r.effort === null || str(r.effort))
    && (r.caller === undefined || validCaller(r.caller));
}

/** Every valid record under its own name, <history_key>.json; throws when the folder cannot be listed. */
export function loadHistory(dir = historyDir()) {
  const records = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      const r = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
      // a damaged caller costs the row its chips, never the row
      if (r && typeof r === "object" && Object.hasOwn(r, "caller") && !validCaller(r.caller)) delete r.caller;
      // a copy under another name (a backup, a sync conflict) would list one session twice
      if (validRecord(r) && name === `${r.history_key}.json`) records.push(r);
    } catch {}
  }
  return records;
}

const pad = n => String(n).padStart(2, "0");
/** Epoch seconds as a calendar day of this machine's zone; null for none, or one no Date can hold. */
function localDay(t) {
  const d = new Date(t === null ? NaN : t * 1000);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// A worktree kept inside its repository; one kept elsewhere does not name its repository in its path
// (a backslash separates folders on Windows only; elsewhere it may be part of a name)
const IN_REPO_WORKTREE = path.sep === "\\"
  ? /[\\/](?:\.claude[\\/]worktrees|\.worktrees)[\\/][^\\/]+$/
  : /\/(?:\.claude\/worktrees|\.worktrees)\/[^/]+$/;

/** The repository of an in-repo worktree, else the folder itself; a drive or share root stays whole. */
export function repositoryOf(ws) {
  return ws.slice(0, Math.max(ws.replace(IN_REPO_WORKTREE, "").length, path.parse(ws).root.length));
}

const GROUP_KEY = {
  skill: r => r.skill,
  reviewer: r => r.reviewer,
  model: r => r.model,
  effort: r => r.effort,
  caller: r => r.caller?.name,
  workspace: r => repositoryOf(r.workspace),
  state: r => r.state,
  day: r => localDay(r.endedAt),
};
export const STATS_GROUPS = Object.keys(GROUP_KEY);

// scaled before the division: 522 s is 0.145 h, which a rounded quotient would give as 0.14
const ratio2 = (n, d) => Math.round((n * 100) / d) / 100;

function tally(records) {
  const sum = f => records.reduce((t, r) => t + f(r), 0);
  return {
    sessions: records.length,
    ...Object.fromEntries([...STATES].map(s => [s, sum(r => (r.state === s ? 1 : 0))])),
    avg_rounds: records.length ? ratio2(sum(r => r.rounds), records.length) : null,
    issues: sum(r => r.issueCount),
    reviewer_hours: ratio2(sum(r => r.reviewerSeconds), 3600),
  };
}

/** `dir` is `base` or below it, by path alone. */
export function isWithin(base, dir) {
  const rel = path.relative(base, dir);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** Counts over loadHistory()'s records: the ones the filters keep, in total and per group. No title or id. */
export function historyStats(records, { groupBy = "skill", days = null, workspace = null, skill = null, now = Math.floor(Date.now() / 1000) } = {}) {
  const kept = records.filter(r => (days === null || (r.endedAt !== null && r.endedAt >= now - days * 86400 && r.endedAt <= now))
    && (workspace === null || isWithin(workspace, r.workspace))
    && (skill === null || r.skill === skill));
  const groups = Map.groupBy(kept, r => GROUP_KEY[groupBy](r) ?? "unknown");
  const list = [...groups].map(([key, rs]) => ({ key, ...tally(rs) }));
  const byKey = (a, b) => (a.key < b.key ? -1 : 1);
  if (groupBy === "day") list.sort((a, b) => (a.key === "unknown") - (b.key === "unknown") || byKey(b, a));
  else list.sort((a, b) => b.sessions - a.sessions || byKey(a, b));
  const ended = kept.map(r => localDay(r.endedAt)).filter(Boolean).sort();
  return {
    source: "archived-sessions",
    group_by: groupBy,
    filter: { days, workspace, skill },
    first_day: ended[0] ?? null,
    last_day: ended.at(-1) ?? null,
    total: tally(kept),
    groups: list,
  };
}
