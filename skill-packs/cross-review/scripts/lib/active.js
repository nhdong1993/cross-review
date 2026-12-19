// The sessions open right now, for review_stats: what the dashboard lists as In progress, less the
// ones already ended, in every repository the archive names (or the caller does) and its git worktrees.

import fs from "node:fs";
import path from "node:path";
import { classify, readSession } from "./dashboard/model.js";
import { SESSION_ID_RE, sessionsDir } from "./dashboard/scan.js";
import { isWithin, repositoryOf } from "./history.js";

/** A regular file's text: reading anything else (a named pipe) could hold the MCP server forever. */
function readText(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error(`${file} is not a file`);
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}
const firstLine = file => readText(file).split("\n")[0].trim();

/**
 * Open sessions, the last to change state first, and how many folders or sessions could not be
 * read: above 0, `active` may be short. `isAlive(pid)` tells a working reviewer from a dead one.
 */
export function activeSessions(records, { workspace = null, skill = null, now = Math.floor(Date.now() / 1000), isAlive }) {
  let unread = 0;
  /** fn's result; `none` when what it reads is not there, or cannot be read (counted). */
  const read = (fn, none) => {
    try {
      return fn();
    } catch (e) {
      if (e.code !== "ENOENT" && e.code !== "ENOTDIR") unread++;
      return none;
    }
  };

  /** The git folder a repository's worktrees share. */
  function commonGitDir(root) {
    const git = path.join(root, ".git");
    if (fs.statSync(git).isDirectory()) return git;
    const line = firstLine(git);
    if (!line.startsWith("gitdir: ")) throw new Error(`${git} is not a git file`);
    const dir = path.resolve(root, line.slice("gitdir: ".length));
    // only a worktree's own git folder has a commondir file
    const common = read(() => firstLine(path.join(dir, "commondir")), null);
    return common === null ? dir : path.resolve(dir, common);
  }

  const roots = new Set(records.flatMap(r => [r.workspace, repositoryOf(r.workspace)]));
  if (workspace) roots.add(workspace);
  const gitDirs = new Set([...roots].map(r => read(() => commonGitDir(r), null)).filter(Boolean));
  for (const git of gitDirs) {
    if (path.basename(git) === ".git") roots.add(path.dirname(git));
    const trees = path.join(git, "worktrees");
    for (const name of read(() => fs.readdirSync(trees), [])) {
      const link = read(() => firstLine(path.join(trees, name, "gitdir")), null);
      if (link) roots.add(path.dirname(path.resolve(trees, name, link)));
    }
  }
  const folders = new Set([...roots].map(r => read(() => fs.realpathSync(r), null)).filter(Boolean));

  const open = [];
  for (const ws of folders) {
    if (workspace && !isWithin(workspace, ws)) continue;
    for (const entry of read(() => fs.readdirSync(sessionsDir(ws), { withFileTypes: true }), [])) {
      if (!entry.isDirectory() || !SESSION_ID_RE.test(entry.name)) continue;
      const dir = path.join(sessionsDir(ws), entry.name);
      // state.json alone rules out nearly every session: reading all of one is much slower
      const s = read(() => (JSON.parse(readText(path.join(dir, "state.json"))).ended_at ? null : classify(readSession(dir), { now, isAlive }).summary), null);
      if (s && s.group === "active" && (skill === null || s.skill === skill)) open.push({ ...s, ws, since: s.since ?? now });
    }
  }
  open.sort((a, b) => b.since - a.since || (a.id < b.id ? 1 : a.id > b.id ? -1 : a.ws < b.ws ? -1 : 1));
  return {
    active: open.map(s => ({
      state: s.state,
      skill: s.skill,
      reviewer: s.reviewer,
      caller: s.caller?.name ?? null,
      workspace: s.ws,
      round: s.round,
      minutes: Math.max(1, Math.round((now - s.since) / 60)),
    })),
    active_unread: unread,
  };
}
