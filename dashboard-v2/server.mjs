#!/usr/bin/env node
// Dashboard v2, a page of its own next to the shipped dashboard: agents at a table, passing tasks and
// issues to each other. It reads the same session files through the shipped dashboard's scanner and
// model, and writes no session, discovery file or history. Only v3's Settings page saves anything, and
// it is the shipped dashboard's own page and code that do.
//
//   node dashboard-v2/server.mjs [--root <dir>] [--port <n>] [--no-open]
//
// It shows the reviews in the folders under the root and under the home folder (three levels, as the shipped
// dashboard looks), in the repositories the archive of closed reviews names (~/.cross-review/history), and in
// all their git worktrees: try it on invented data under a temporary HOME.
//
// Bound to 127.0.0.1 and guarded like the shipped one: a token per run (link → cookie), a Host check, and
// an Origin check on what saves.

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream";
import { setImmediate, setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { createListWatcher, openBrowser, startDashboard } from "../skill-packs/cross-review/scripts/lib/dashboard/server.js";
import { readSession } from "../skill-packs/cross-review/scripts/lib/dashboard/model.js";
import { isWorkspace, SCAN_DEPTH, sessionsDir } from "../skill-packs/cross-review/scripts/lib/dashboard/scan.js";
import { isWithin, loadHistory, repositoryOf } from "../skill-packs/cross-review/scripts/lib/history.js";
import { relay, sides } from "./relay.mjs";
import { testQueue } from "./tests.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const V1 = "../skill-packs/cross-review/scripts/lib/dashboard/ui"; // the shipped page, shown in a frame
// browsers send a cookie to every port of 127.0.0.1: not the shipped dashboard's name (cr_token)
const COOKIE = "cr2_token";
const JUST_ENDED_S = 600; // long enough to see the result come back, then it is one of the past
const RESCAN_MS = 10000;
const BACKLOG_MAX = 8 * 1024 * 1024;
// what the shipped session page asks for; anything else it asks is not found, and it copes
const V1_API = ["/api/session", "/api/activity", "/api/prompt", "/api/stream"];
// what the shipped Settings page asks and saves. Only for that page: the others ask for the settings too, in the
// background, and the first to ask makes every reviewer CLI list its models
const SETTINGS = { GET: ["/api/settings", "/api/models", "/api/update"], POST: ["/api/settings", "/api/test-slot", "/api/update/check"] };
const BODY_MAX = 64 * 1024; // the shipped server's own limit

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml" };
// the only files the server hands out
const STATIC = new Map([["/", "index.html"], ...["app.js", "timeline.js", "app.css"].map(f => [`/${f}`, f]),
  ["/v3/", "../dashboard-v3/index.html"], ...["app.js", "app.css", "popup.css", "popup.js"].map(f => [`/v3/${f}`, `../dashboard-v3/${f}`]), // the same sessions as a map
  ["/icons.js", `${V1}/icons.js`], ["/v1/", `${V1}/index.html`], ["/v1/whole", `${V1}/index.html`], ["/v1/v3", `${V1}/index.html`], ["/v1/settings", `${V1}/index.html`], ["/v1/embed.css", "embed.css"],
  ...fs.readdirSync(path.join(HERE, V1), { recursive: true }).filter(f => TYPES[path.extname(f)]).map(f => [`/v1/${f.split(path.sep).join("/")}`, `${V1}/${f}`]),
  ...fs.readdirSync(path.join(HERE, "avatars")).filter(f => TYPES[path.extname(f)]).map(f => [`/avatars/${f}`, `avatars/${f}`])]);
const HEADERS = { "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'self'", "Referrer-Policy": "no-referrer" };

/** A file of git's. Only a plain one is read: a pipe in its place would hold the page forever. */
function line(file) {
  if (!fs.statSync(file).isFile()) throw new Error(`${file} is not a file`);
  return fs.readFileSync(file, "utf8").trim();
}

/** The nearest checkout from dir up: its folder, the git folder it shares with its worktrees (null: its .git names none), and whether it is one of those. */
function checkoutOf(dir) {
  for (let top = dir; ; top = path.dirname(top)) {
    const git = path.join(top, ".git");
    if (!fs.existsSync(git)) {
      if (top === path.dirname(top)) return null;
      continue;
    }
    try {
      if (fs.statSync(git).isDirectory()) return { top, git, linked: false };
      const own = path.resolve(top, line(git).match(/^gitdir: (.+)/)[1]); // a worktree, a submodule, or --separate-git-dir
      const linked = fs.existsSync(path.join(own, "commondir"));
      return { top, git: linked ? path.resolve(own, line(path.join(own, "commondir"))) : own, linked };
    } catch {
      return { top, git: null, linked: false };
    }
  }
}

/**
 * Every folder with reviews the page can know of: under the root and the home folder as deep as the shipped scan
 * goes, those the archive of closed reviews names, and all checkouts of their repositories. Agents work in
 * worktrees, and those lie where no scan looks: a hidden folder, or anywhere else. Read from .git; git is not run.
 */
function reviewed(root) {
  const ls = d => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };
  const real = d => { try { return fs.realpathSync(d); } catch { return null; } };
  const home = real(os.homedir()), dirs = new Set(), gits = new Set();
  const walk = (dir, depth) => {
    dirs.add(dir);
    if (fs.existsSync(path.join(dir, ".git"))) gits.add(checkoutOf(dir).git);
    // ~/Library is the system's, and macOS asks the person before it lets a program look into other apps' folders
    if (depth < SCAN_DEPTH) for (const e of ls(dir)) if (e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules" && !(dir === home && e.name === "Library")) walk(path.join(dir, e.name), depth + 1);
  };
  for (const from of new Set([root, home])) if (from) walk(from, 0);
  // an address written down once may lead to another folder now, which is not the one that was meant
  const named = dir => real(dir) === dir && dirs.add(dir);
  let records = [];
  try { records = loadHistory(); } catch {} // no archive
  for (const dir of new Set(records.flatMap(r => [r.workspace, repositoryOf(r.workspace)]))) if (named(dir)) gits.add(checkoutOf(dir)?.git);
  for (const git of gits) if (git) {
    if (path.basename(git) === ".git") named(path.dirname(git));
    for (const e of ls(path.join(git, "worktrees"))) try {
      const own = path.join(git, "worktrees", e.name);
      named(path.dirname(path.resolve(own, line(path.join(own, "gitdir")))));
    } catch {}
  }
  return [...dirs].filter(isWorkspace);
}

/**
 * Whose work a folder's reviews are: a repository with all its worktrees is one project, known by the git folder
 * they share. folders: key → path. Returns key → { project, projectName, tree }; tree: where in it, "" for its root.
 */
function projectsOf(folders, root) {
  const found = [...folders].map(([ws, dir]) => {
    const { top = dir, git, linked, loose = false } = checkoutOf(dir) || { loose: true };
    return { ws, dir, top, linked, loose, id: git || top };
  });
  const homes = new Map(); // project → the folder it is named after
  for (const [id, of] of Map.groupBy(found, f => f.id)) homes.set(id, of.find(f => !f.linked)?.top || (path.basename(id) === ".git" ? path.dirname(id) : of[0].top));
  const tail = (dir, n) => dir.split(path.sep).filter(Boolean).slice(-n).join("/");
  const names = new Map([...homes].map(([id, home]) => {
    let n = found.some(f => f.id === id && f.loose) && !isWithin(root, home) ? 2 : 1; // "run-2" alone says little
    while (n < home.split(path.sep).length && [...homes.values()].some(h => h !== home && tail(h, n) === tail(home, n))) n++;
    return [id, tail(home, n)];
  }));
  return new Map(found.map(({ ws, dir, top, id }) => {
    const home = homes.get(id), name = path.basename(top);
    const tree = top === home ? "" : name === path.basename(home) ? path.basename(path.dirname(top)) : name; // Codex: <id>/<repository>
    return [ws, { project: id, projectName: names.get(id), tree: [tree, ...path.relative(top, dir).split(path.sep)].filter(Boolean).join("/") }];
  }));
}

/**
 * A session as v1's page can take it. The page puts what it gets into text as it is, so one damaged state.json would
 * blank every row, or leave another session's facts standing: only what the model itself built (kept) stays an object.
 */
const flat = (o, ...kept) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v && typeof v === "object" && !kept.includes(k) ? null : v]));
const plain = (s, ...kept) => ({ ...flat(s, "caller", ...kept), reviewer: typeof s.reviewer === "string" ? s.reviewer : "unknown" });
/** v1's list, its sessions only: v2 has no page for plans or the test queue. */
const sessionsOnly = ({ serverTime, ...list }) => ({ ...list, active: list.active.map(s => plain(s, "newIssues")), history: list.history.map(s => plain(s, "newIssues")), plans: [], tests: null });

const LISTS = "event: sessions\n";
/** The shipped session stream without its `sessions` events: the workspace's whole list, for tabs the frame hides. */
export async function* withoutLists(stream) {
  let rest = "", skip = false; // skip: inside a list, which is passed over as it comes, never kept
  for await (const chunk of stream) {
    rest += chunk;
    for (;;) {
      const end = rest.indexOf("\n\n");
      if (skip && end < 0) { rest = rest.slice(-1); break; }
      if (skip) { rest = rest.slice(end + 2); skip = false; continue; }
      if (rest.startsWith(LISTS)) { skip = true; continue; }
      if (end < 0) break;
      yield rest.slice(0, end + 2);
      rest = rest.slice(end + 2);
    }
  }
}

/** now, isAlive, tickMs, idleS, queue and desk (options of the dashboard behind Settings) are for tests. */
export async function startV2({ root = process.cwd(), port = 0, now, isAlive, tickMs = 2000, idleS = 60, queue = testQueue, desk = {} } = {}) {
  const watcher = createListWatcher({ root, now, isAlive });
  const token = crypto.randomBytes(32).toString("hex");
  const tokenOk = x => typeof x === "string" && Buffer.byteLength(x) === token.length && crypto.timingSafeEqual(Buffer.from(x), Buffer.from(token));
  const cookieOk = req => String(req.headers.cookie || "").split(";").some(p => {
    const [k, v] = p.trim().split("=");
    return k === COOKIE && tokenOk(v);
  });

  /** One session's handoffs, or null when it cannot be read. */
  function session(dir, ws, id, wsName, listing = false) {
    // the watcher keeps a failed read until the file changes: one session asked for by itself is read again
    const parsed = dir && (watcher.parsedFor(dir, listing) || (!listing && readSession(dir)));
    if (!parsed) return null;
    try {
      return { key: `${ws}/${id}`, ws, ...relay(parsed, { now: watcher.now(), isAlive: watcher.isAlive, wsName }) };
    } catch {
      return null; // a session file this version cannot tell as a story
    }
  }

  /** Whether a session's files are there, or that cannot be told (no permission, a read error): then it is not gone. */
  function there(ws, id) {
    const abs = watcher.workspacePath(ws);
    if (!abs || !/^[\w-]+$/.test(id ?? "")) return false;
    const dir = path.join(sessionsDir(abs), id);
    try { return !fs.lstatSync(dir).isSymbolicLink() && fs.statSync(path.join(dir, "state.json")).isFile(); } catch (e) { return !["ENOENT", "ENOTDIR"].includes(e.code); }
  }

  /** What the page shows: sessions on the table (in progress, or just ended), and the rest by name. */
  let treesAt = -Infinity;
  let names = new Map(); // folder key → the name the list last gave it, which tells it from gone ones too
  const nameOf = ws => names.get(ws) || watcher.wsName(ws);
  function board() {
    if (performance.now() - treesAt > RESCAN_MS) {
      for (const dir of reviewed(watcher.root)) try { watcher.addWorkspace(dir); } catch {} // gone meanwhile
      treesAt = performance.now();
    }
    const list = watcher.snapshot({ maxScanAgeMs: RESCAN_MS });
    names = new Map(list.workspaces.map(w => [w.ws, w.name]));
    const t = watcher.now();
    // an approval counts from its own time: the caller records the end (endedAt) only later, or never
    const recent = s => s.group === "active" || t - (s.endedAt || s.since || 0) <= JUST_ENDED_S;
    const open = [...list.active, ...list.history].filter(s => !s.archived); // an archived summary has no story left
    const folders = watcher.workspaceMap(), places = projectsOf(folders, watcher.root);
    // ids come from the list just read, so their folders need no second look-up
    const live = open.filter(recent).map(s => session(path.join(sessionsDir(folders.get(s.ws)), s.id), s.ws, s.id, s.wsName, true)).filter(Boolean).map(s => ({ ...s, ...places.get(s.ws) }));
    const past = open.filter(s => !recent(s)).flatMap(s => {
      try {
        return [{
          key: `${s.ws}/${s.id}`, ws: s.ws, id: s.id, title: s.title, wsName: s.wsName, skill: s.skill, label: s.label,
          good: s.state === "approve" || s.state === "consensus", at: s.endedAt || s.since || s.createdAt, rounds: s.rounds, issues: s.issueCount, outcome: s.issues, ...places.get(s.ws), ...sides(s),
        }];
      } catch {
        return []; // one damaged session does not hide the others
      }
    });
    return { live, past, list };
  }

  function tests() {
    try { return queue(); } catch { return { error: true, runs: [], ended: null }; } // the sessions are still there to see
  }

  // one build per tick for every open page, and none while nobody looks
  const pages = new Map(); // how to write to it → the events it asked for
  let timer = null;
  let last = { reading: "true" };
  function tick(opening = []) {
    let next;
    try {
      const { live, past, list } = board();
      next = { reading: "true", past: JSON.stringify({ past, root: list.rootDisplay }), live: JSON.stringify(live), tests: JSON.stringify(tests()) };
      if ([opening, ...pages.values()].some(names => names.includes("sessions"))) next.sessions = JSON.stringify(sessionsOnly(list));
    } catch {
      next = { ...last, reading: "false" }; // the pages say so and keep what they have; the next tick reads again
    }
    for (const name of Object.keys(next)) if (next[name] !== last[name]) for (const [write, names] of pages) if (names.includes(name)) write(name, next[name]);
    last = next;
  }
  function stream(res, names) {
    res.writeHead(200, { ...HEADERS, "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" });
    // a tab that stopped reading is dropped, not queued for without end; it reconnects by itself
    const write = (name, json) => (res.writableLength > BACKLOG_MAX ? res.destroy() : res.write(`event: ${name}\ndata: ${name === "sessions" ? `{"serverTime":${watcher.now()},${json.slice(1)}` : json}\n\n`));
    tick(names);
    for (const name of names) if (last[name]) write(name, last[name]);
    pages.set(write, names);
    timer ??= setInterval(tick, tickMs);
    res.on("close", () => {
      pages.delete(write);
      if (!pages.size) { clearInterval(timer); timer = null; }
    });
  }

  // The shipped dashboard, for one workspace each and only once its page is opened. It asks no reviewer for
  // models and no registry for updates, writes no discovery file, and is reached through this server alone:
  // its token never leaves, so its cookie cannot replace the one of a dashboard the person runs.
  const shipped = new Map(); // workspace folder (behind Settings: the list of them) → the promise of its dashboard
  const ours = { port: 0, discoveryFile: null, testRuns: () => null, now, isAlive };
  const oneFolder = abs => startDashboard({ ...ours, root: abs, idleExitSeconds: idleS, catalogs: {}, latestVersion: () => new Promise(() => {}) });
  function dashboardFor(key, start = oneFolder) {
    if (!shipped.has(key)) {
      const p = start(key);
      const forget = () => { if (shipped.get(key) === p) shipped.delete(key); };
      shipped.set(key, p);
      p.then(d => d.closed).then(forget, forget); // nobody looked for a while: the next look starts another
    }
    return shipped.get(key);
  }
  let stopping = false;
  async function v1(res, url, again = false) {
    if (stopping) return void res.destroy();
    const abs = watcher.workspacePath(url.searchParams.get("ws"));
    if (!abs) return void res.writeHead(404, HEADERS).end();
    const starting = dashboardFor(abs), d = await starting;
    if (stopping || res.destroyed) return void res.destroy(); // nobody waits for it any more
    // that dashboard knows its one folder as "."; the page gets the key and the name the list has for it
    const ws = url.searchParams.get("ws");
    const fitted = async function* (body) {
      const s = JSON.parse((await body.toArray()).join(""));
      yield JSON.stringify({ ...s, ws, wsName: nameOf(ws), facts: { ...plain(s.facts), sources: flat(s.facts.sources || {}) } });
    };
    const to = new URL(url);
    to.searchParams.set("ws", ".");
    const up = http.get({ host: "127.0.0.1", port: d.port, path: to.pathname + to.search, headers: { Authorization: `Bearer ${d.token}` } }, r => {
      res.writeHead(r.statusCode, r.headers);
      // either side gone ends the other, so the page knows it lost its stream and asks again
      const events = String(r.headers["content-type"]).startsWith("text/event-stream");
      const one = url.pathname === "/api/session" && r.statusCode === 200;
      pipeline(...(events ? [r.setEncoding("utf8"), withoutLists, res] : one ? [r.setEncoding("utf8"), fitted, res] : [r, res]), () => {});
    });
    up.on("error", async () => {
      if (again || res.headersSent || res.destroyed) return void res.destroy();
      // it may have met one just closing: that one is gone in a moment, and another answers
      await Promise.race([d.closed, sleep(500)]);
      await setImmediate();
      if (stopping || res.destroyed || shipped.get(abs) === starting) return void res.destroy();
      v1(res, url, true).catch(() => res.destroy());
    });
    res.on("close", () => up.destroy());
  }

  // Behind Settings: one shipped dashboard that does ask for models and updates, and knows the folders followed
  // here and no other, since a global save writes in each. Its root is a file, under which its own scan finds
  // nothing; and it never forgets a folder, so when they change another takes its place.
  const askOf = (d, to, method, body) => fetch(`http://127.0.0.1:${d.port}${to}`, { method, body, headers: { Authorization: `Bearer ${d.token}` } });
  async function deskOver(key) {
    const d = await startDashboard({ ...ours, ...desk, root: fileURLToPath(import.meta.url) });
    try {
      for (const folder of JSON.parse(key)) if (!(await askOf(d, "/api/workspaces", "POST", JSON.stringify({ path: folder }))).ok) throw new Error(`not followed: ${folder}`);
      return d;
    } catch (e) {
      await d.close();
      throw e;
    }
  }
  // a folder moved away, its old address now a link to another, is not the one that was followed
  const followed = () => JSON.stringify([...watcher.workspaceMap().values()].filter(f => isWorkspace(f) && fs.realpathSync(f) === f).sort());
  const asking = new Map(); // folders → how many requests their dashboard is answering
  async function settings(req, to) {
    const body = req.method === "POST" ? Buffer.concat(await req.toArray()) : undefined;
    if (stopping) throw new Error("stopping");
    const key = followed(); // only now: a folder can go while the body is on its way
    asking.set(key, (asking.get(key) || 0) + 1);
    try {
      const r = await askOf(await dashboardFor(key, deskOver), to, req.method, body);
      return [r.status, await r.text()];
    } finally {
      asking.set(key, asking.get(key) - 1);
      const current = followed();
      for (const [k, n] of asking) if (!n && k !== current) { asking.delete(k); shipped.get(k)?.then(d => d.close(), () => {}); }
    }
  }

  let hosts = [];
  const server = http.createServer((req, res) => {
    const send = (status, body, type = "text/plain", extra = {}) => {
      res.writeHead(status, { ...HEADERS, "Content-Type": `${type}${/^(text|application)/.test(type) ? "; charset=utf-8" : ""}`, "Cache-Control": "no-store", ...extra });
      res.end(body);
    };
    try {
      if (!hosts.includes(req.headers.host)) return send(403, "Forbidden host.\n");
      const url = new URL(req.url, "http://127.0.0.1"), forSettings = SETTINGS[req.method]?.includes(url.pathname);
      if (req.method !== "GET" && !forSettings) return send(405, "Method not allowed.\n");
      if (url.pathname === "/" && tokenOk(url.searchParams.get("t"))) return send(303, "", "text/plain", { Location: "/", "Set-Cookie": `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/` });
      if (!cookieOk(req)) return send(401, "Open the dashboard from the link printed in the terminal.\n");
      if (forSettings) {
        const self = `http://${req.headers.host}`, saves = req.method === "POST";
        if (req.headers.referer !== `${self}/v1/settings`) return send(404, "Not found.\n");
        // a page on any other port of this machine is the same site to the browser, and gets the cookie sent along
        if (saves && req.headers.origin !== self) return send(403, "Forbidden origin.\n");
        if (saves && !(Number(req.headers["content-length"] ?? NaN) <= BODY_MAX)) return send(413, "Too large, or of no stated length.\n", "text/plain", { Connection: "close" });
        return void settings(req, url.pathname + url.search).then(([status, body]) => send(status, body, "application/json"), () => send(500, "Internal error.\n"));
      }
      if (STATIC.has(url.pathname)) {
        const file = STATIC.get(url.pathname), body = fs.readFileSync(path.join(HERE, file));
        const form = url.pathname === "/v1/settings", v3 = form || url.pathname === "/v1/v3"; // in v3's popup, in its look
        const whole = v3 || url.pathname === "/v1/whole"; // its list too, not one session under v2's own title
        const extra = `<link rel="stylesheet" href="embed.css">\n${v3 ? '<link rel="stylesheet" href="/v3/popup.css">\n<script src="/v3/popup.js"></script>\n' : ""}</head>`;
        return send(200, whole || url.pathname === "/v1/" ? String(body).replace("<html", whole ? '<html class="whole"' : "<html").replace("</head>", extra) : body, TYPES[path.extname(file)], form ? { "Referrer-Policy": "same-origin" } : {});
      }
      if (url.pathname === "/board/stream") return stream(res, ["reading", "tests", "past", "live"]);
      if (url.pathname === "/api/stream" && url.searchParams.get("view") === "list") return stream(res, ["sessions"]);
      if (V1_API.includes(url.pathname) && (url.pathname !== "/api/stream" || url.searchParams.get("view") === "session")) return void v1(res, url).catch(() => (res.headersSent ? res.destroy() : send(500, "Internal error.\n")));
      if (url.pathname === "/board/session") {
        const ws = url.searchParams.get("ws");
        const id = url.searchParams.get("id");
        const dir = watcher.resolve(ws, id), s = session(dir, ws, id, nameOf(ws));
        if (s) return send(200, JSON.stringify(s), "application/json");
        // there, but not readable just now: worth asking again
        return there(ws, id) ? send(503, "This session cannot be read.\n") : send(404, "No such session.\n");
      }
      return send(404, "Not found.\n");
    } catch {
      return res.headersSent ? res.end() : send(500, "Internal error.\n");
    }
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
  const at = server.address().port;
  hosts = [`127.0.0.1:${at}`, `localhost:${at}`];
  return {
    url: `http://127.0.0.1:${at}/?t=${token}`, port: at, token, shipped,
    close: () => (stopping = true, Promise.allSettled([...shipped.values()].map(p => p.then(x => x.close())))).then(() => new Promise(resolve => {
      clearInterval(timer);
      watcher.close();
      server.close(resolve);
      server.closeAllConnections();
    })),
  };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opts = { open: true };
  const usage = why => { console.error(`dashboard-v2: ${why}\nUsage: node dashboard-v2/server.mjs [--root <dir>] [--port <n>] [--no-open]`); process.exit(1); };
  while (args.length) {
    const a = args.shift();
    if (a === "--root") opts.root = args.shift() ?? usage("--root needs a folder");
    else if (a === "--port") opts.port = Number(args.shift());
    else if (a === "--no-open") opts.open = false;
    else usage(`unknown argument ${a}`);
  }
  if (opts.root && !fs.statSync(opts.root, { throwIfNoEntry: false })?.isDirectory()) usage(`--root is not a folder: ${opts.root}`);
  if (opts.port !== undefined && !(Number.isInteger(opts.port) && opts.port >= 0 && opts.port <= 65535)) usage("--port must be a port number");
  const d = await startV2(opts).catch(e => usage(e.message));
  console.log(`cross-review dashboard v2: ${d.url}`);
  if (opts.open) openBrowser(d.url);
  for (const sig of ["SIGINT", "SIGTERM"]) process.once(sig, () => d.close().then(() => process.exit(0)));
}
