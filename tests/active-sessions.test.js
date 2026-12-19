// The sessions review_stats reports as open: which count, where they are found, what cannot be read.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { activeSessions } from "../skill-packs/cross-review/scripts/lib/active.js";
import { writeSession } from "./helpers/dashboard-fixture.js";

const NOW = 1_800_000_000;
const LIVE = 4242;
const isAlive = pid => pid === LIVE;
const REVISE = "### ISSUE-1: Invented\n- Severity: low\n- Problem: x\n\n### VERDICT\n- Status: REVISE\n";
const posixUser = process.platform !== "win32" && process.getuid() !== 0;

let tmp;
before(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "active-sessions-"))); });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

let seq = 0;
const folder = name => {
  const dir = path.join(tmp, `${++seq}-${name}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const sessions = ws => path.join(ws, ".cross-review", "sessions");
/** A session whose last round ended `ago` seconds before NOW (or started then, when it still runs). */
function session(ws, { id = "review-impl-20270115-001", ago = 60, status = "completed", ...state } = {}) {
  const elapsed = status === "running" ? 0 : 10;
  return writeSession(sessions(ws), id, {
    skill: state.skill_name || "review-impl", created: NOW - ago - elapsed,
    rounds: [{ status, started: NOW - ago - elapsed, elapsed, review: status === "completed" ? REVISE : null, error: "boom" }], state,
  });
}
const rec = workspace => ({ workspace });
const open = (workspaces, o = {}) => activeSessions(workspaces.map(rec), { now: NOW, isAlive, ...o });
const found = (workspaces, o) => open(workspaces, o).active.map(a => a.workspace).sort();

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe" });
function repo(name, ...init) {
  const dir = folder(name);
  git(dir, "init", "-q", ...init);
  git(dir, "commit", "-q", "--allow-empty", "-m", "x");
  return dir;
}
function worktree(main, dir) {
  git(main, "worktree", "add", "-q", "--detach", dir);
  session(dir);
  return dir;
}

test("an open session: what is reported, and nothing that names it", () => {
  const ws = folder("one");
  session(ws, { ago: 600, caller: { name: "claude-code", title: "Claude Code" }, reviewer: "agy" });
  assert.deepEqual(open([ws]), {
    active: [{ state: "waiting", skill: "review-impl", reviewer: "agy", caller: "claude-code", workspace: ws, round: 1, minutes: 10 }],
    active_unread: 0,
  });
});

test("which sessions are open, on both sides of each rule", () => {
  const state = o => { const ws = folder("state"); session(ws, o); return open([ws]).active.map(a => a.state); };
  assert.deepEqual(state({ status: "running", pid: LIVE, ago: 9000 }), ["running"]);
  assert.deepEqual(state({ ago: 3600 }), ["waiting"]);
  assert.deepEqual(state({ ago: 3601 }), []);
  assert.deepEqual(state({ status: "failed", ago: 3600 }), ["stopped"]);
  assert.deepEqual(state({ status: "failed", ago: 3601 }), []);
  assert.deepEqual(state({ ended_at: NOW - 5 }), []);
  assert.deepEqual(state({ status: "failed", ended_at: NOW - 5 }), []);

  // the reviewer finished but nobody polled: rounds.json still says running, its process is gone
  const ws = folder("unpolled");
  const dir = session(ws, {});
  fs.rmSync(path.join(dir, "final.txt"));
  const rounds = path.join(dir, "rounds.json");
  fs.writeFileSync(rounds, JSON.stringify(JSON.parse(fs.readFileSync(rounds, "utf8")).map(r => ({ ...r, status: "running", completed_at: null, elapsed_seconds: null }))));
  assert.deepEqual(open([ws]).active.map(a => a.state), ["waiting"]);
});

test("minutes round as the dashboard's do; newest change first, ties by id then folder", () => {
  const minutes = ago => { const ws = folder("age"); session(ws, { ago }); return open([ws]).active[0].minutes; };
  assert.deepEqual([0, 29, 89, 90, -300].map(minutes), [1, 1, 1, 2, 1]);
  const [a, b] = [folder("a"), folder("b")];
  session(b, { id: "review-impl-20270115-001" });
  session(a, { id: "review-impl-20270115-001" });
  session(a, { id: "review-impl-20270115-002" });
  session(a, { id: "review-plan-20270115-001", skill_name: "review-plan", ago: 30 });
  assert.deepEqual(open([b, a]).active.map(x => [x.workspace, x.skill]), [[a, "review-plan"], [a, "review-impl"], [a, "review-impl"], [b, "review-impl"]]);
});

test("git worktrees of a known repository are found, inside and outside it", () => {
  const main = repo("main");
  session(main);
  const inside = worktree(main, path.join(main, ".claude", "worktrees", "in"));
  const outside = worktree(main, path.join(folder("elsewhere"), "out"));
  const all = [main, inside, outside].sort();
  // from the repository, from either worktree, or from one that is gone
  for (const known of [main, inside, outside, path.join(main, ".worktrees", "gone")]) assert.deepEqual(found([known]), all, known);
  // a removed worktree's entry points nowhere: not an error
  fs.rmSync(outside, { recursive: true });
  assert.deepEqual(open([main]).active_unread, 0);
  assert.deepEqual(found([main]), [main, inside].sort());
});

test("relative links, a separate git folder and a submodule's lead to their worktrees too", () => {
  const main = repo("relative");
  const wt = worktree(main, path.join(folder("rel"), "wt"));
  const entry = path.join(main, ".git", "worktrees", "wt");
  fs.writeFileSync(path.join(wt, ".git"), `gitdir: ${path.relative(wt, entry)}\n`);
  fs.writeFileSync(path.join(entry, "gitdir"), `${path.relative(entry, path.join(wt, ".git"))}\n`);
  session(main);
  assert.deepEqual(found([main]), [main, wt].sort());
  assert.deepEqual(found([wt]), [main, wt].sort());

  for (const gitDir of [path.join(folder("store"), "repo.git"), path.join(main, ".git", "modules", "worktrees", "sub")]) {
    fs.mkdirSync(path.dirname(gitDir), { recursive: true });
    const sep = repo("separate", `--separate-git-dir=${gitDir}`);
    session(sep);
    const out = worktree(sep, path.join(folder("sep"), "out"));
    assert.deepEqual(found([sep]), [sep, out].sort());
  }
});

test("workspace and skill narrow the list; a folder with no history is found when named", () => {
  const ws = folder("known");
  const fresh = folder("fresh");
  session(ws);
  session(ws, { id: "delegate-impl-20270115-001", skill_name: "delegate-impl" });
  session(fresh);
  assert.deepEqual(found([ws]), [ws, ws]);
  assert.deepEqual(found([ws], { workspace: fresh }), [fresh]);
  assert.deepEqual(open([ws], { skill: "delegate-impl" }).active.map(a => a.skill), ["delegate-impl"]);
});

test("the same folder by two names is read once", () => {
  const ws = folder("real");
  session(ws);
  const link = path.join(tmp, "link");
  fs.symlinkSync(ws, link, "junction");
  assert.deepEqual(found([ws, link]), [ws]);
});

test("what is missing is nothing; what cannot be read is counted, and the rest still comes back", () => {
  const ws = folder("half");
  session(ws);
  fs.mkdirSync(path.join(sessions(ws), "review-impl-20270115-009")); // begin has not written state.json yet
  assert.equal(open([ws, path.join(tmp, "never")]).active_unread, 0);
  fs.writeFileSync(path.join(sessions(ws), "review-impl-20270115-009", "state.json"), '{"cut');
  fs.writeFileSync(path.join(ws, ".git"), "not a git file");
  const s = open([ws]);
  assert.deepEqual([s.active.length, s.active_unread], [1, 2]);
});

test("a named pipe where a file belongs is counted, never waited on", { skip: process.platform === "win32" }, () => {
  const main = repo("pipes");
  const pipe = (...p) => { fs.mkdirSync(path.join(...p, ".."), { recursive: true }); execFileSync("mkfifo", [path.join(...p)]); };
  session(main);
  pipe(main, ".git", "worktrees", "x", "gitdir");
  pipe(sessions(main), "review-impl-20270115-009", "state.json");
  const other = folder("pipe-git");
  pipe(other, ".git");
  const sep = repo("pipe-sep", `--separate-git-dir=${path.join(folder("store"), "r.git")}`);
  pipe(fs.readFileSync(path.join(sep, ".git"), "utf8").slice("gitdir: ".length).trim(), "commondir");
  // in a child: a read that waits would hang this process too
  const script = `import { activeSessions } from ${JSON.stringify(new URL("../skill-packs/cross-review/scripts/lib/active.js", import.meta.url).href)};
    const s = activeSessions(${JSON.stringify([main, other, sep].map(rec))}, { now: ${NOW}, isAlive: () => false });
    console.log(JSON.stringify([s.active.length, s.active_unread]));`;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 10000 });
  assert.deepEqual(JSON.parse(out), [1, 4]);
});

test("a folder without permission is counted", { skip: !posixUser }, () => {
  const [ws, shut] = [folder("open"), folder("shut")];
  session(ws);
  session(shut);
  fs.chmodSync(sessions(shut), 0);
  try {
    const s = open([ws, shut]);
    assert.deepEqual([s.active.length, s.active_unread], [1, 1]);
  } finally {
    fs.chmodSync(sessions(shut), 0o700);
  }
  assert.equal(open([ws, shut]).active.length, 2);
});
