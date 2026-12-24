// Dashboard v3: the reviews as a map. From left to right: you, the folders with the agents that called, their sessions with the
// reviewer at work, and the issues of the picked one. It reads the streams of dashboard v2's server, which serves this page at /v3/.

import { buildTimeline, fateOf, stateAt } from "/timeline.js";

const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const put = (el, html) => { if (el._h !== html) { el.innerHTML = html; el._h = html; } };
const count = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;
const nowS = () => Date.now() / 1000;
const still = matchMedia("(prefers-reduced-motion: reduce)");
const lasted = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const clockText = t => {
  const d = new Date(t * 1000), day = d.toDateString() !== new Date().toDateString();
  return `${day ? `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ` : ""}${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
};
const face = a => `<span class="face"><img src="/avatars/${a.face}.${["claude", "codex", "you"].includes(a.face) ? "png" : "svg"}" alt=""></span>`;
const chip = a => `<span class="chip k-${a.face}">${esc(a.chip)}</span>`;
const runOf = s => `<span class="run"><span title="${esc(s.model)}">${esc(s.model.split("/").at(-1))}</span>${s.effort ? `<em class="eff e-${esc(s.effort)}">${esc(s.effort)}</em>` : ""}</span>`;

const BUCKETS = [["work", "Working"], ["turn", "Answering"], ["stuck", "Stuck or stopped"], ["done", "Done"]];
// ended sessions of a folder, folders, issues, tests of a review and log lines shown before "more", and what each press of it adds
const QUIET = 2, FOLDERS = 6, ISSUES = 8, TESTS = 3, LOG = 100, STEP = 20;

let live = null, past = null, queue = null;
let sel = null; // the session on show
let chosen = null, folder = ""; // what the person asked for: kept while it is away, since one that changes sides is gone for a moment
let tab = "all";
const more = new Map(); // what the person unfolded → how many more of it
const upTo = (key, n) => n + (more.get(key) || 0);
const read = new Map(); // key of a past session → { line, s }: its handoffs, once read; s is null when that failed

// ---------- what the sessions say ----------

const folds = new WeakMap();
/** A session after its last handoff. */
function fold(s) {
  if (!folds.has(s)) { const tl = buildTimeline([s]); folds.set(s, stateAt(tl, tl.end).sessions[s.key]); }
  return folds.get(s);
}
const issuesOf = x => Object.entries(x.slips).filter(([id]) => /^\d+$/.test(id));
/** How a live session stands: its bucket, and the words for it at this moment. */
function standing(s) {
  const x = fold(s);
  if (x.end) return x.slips.Q?.tone === "blocked" ? ["stuck", "Waiting for your decision"] : [s.good ? "done" : "stuck", x.end];
  if (x.stopped) return ["stuck", "Stopped, can be resumed"];
  if (!x.turn) return s.over || s.state === "stopped" ? [s.good ? "done" : "stuck", s.label] : ["work", "Starting"]; // ended before any handoff
  if (x.turn === s.worker.id) return ["work", `Working ${lasted(Math.max(0, nowS() - x.sentAt))}`];
  if (s.warn) return ["stuck", `Silent for ${Math.round((nowS() - s.since) / 60)} min`];
  const open = issuesOf(x).some(([, i]) => !fateOf(i).settled);
  return ["turn", open ? "Answering" : "Reading the answer"];
}
/** Every session of the chosen folder and time, live ones first, the newest on top. */
function shown() {
  const hours = Number($("#span").value), from = hours ? nowS() - hours * 3600 : 0, ws = $("#folder").value; // "" while the folder asked for is away
  const mine = s => !ws || s.ws === ws;
  const now = live.filter(mine).map(s => {
    const x = fold(s), issues = issuesOf(x);
    return { s, live: true, ended: Boolean(x.end) || s.over, bucket: standing(s)[0], at: s.events[0]?.t || 0, rounds: x.round, issues: issues.length, settled: issues.filter(([, i]) => fateOf(i).settled).length };
  }).sort((a, b) => a.ended - b.ended || b.at - a.at);
  const here = new Set(live.map(s => s.key)); // one that just changed sides is in both for a moment
  const old = past.filter(s => mine(s) && s.at >= from && !here.has(s.key)).map(s => ({ s, live: false, ended: true, bucket: s.good ? "done" : "stuck", at: s.at, rounds: s.rounds, issues: s.issues })).sort((a, b) => b.at - a.at);
  return [...now, ...old];
}

/** The picked session with its handoffs: a live one has them, a past one is read when it is picked. */
function detail() {
  const now = live.find(s => s.key === sel);
  if (now) return now;
  const p = past.find(s => s.key === sel);
  if (!p) return null;
  const line = JSON.stringify(p), had = read.get(sel);
  if (had?.line !== line) {
    const mine = { line, s: had?.s };
    read.set(sel, mine);
    fetch(`/board/session?ws=${encodeURIComponent(p.ws)}&id=${encodeURIComponent(p.id)}`).then(r => (r.ok ? r.json() : null)).catch(() => null).then(s => { mine.s = s; draw(); });
  }
  return read.get(sel).s;
}

// ---------- the map ----------

const map = $("#map"), world = $("#world"), edges = $("#edges");
const COL = { you: 0, group: 150, session: 425, issue: 790 }, WIDE = 1070; // left edges, as wide as app.css draws them
const nodes = new Map(); // id → its element, in the order a phone lists them
let boxes = new Map(); // id → { x, y, w, h } on the map
let bounds = { top: 0, height: 1 };
let view = { x: 0, y: 0, k: 1 }, moved = false; // moved: the person placed the map, so it is not fitted again

function sync(list) {
  const was = new Map(nodes);
  nodes.clear();
  let at = edges.nextElementSibling;
  for (const { id, tag = "div", cls, html, data = {} } of list) {
    const el = was.get(id) || document.createElement(tag);
    was.delete(id);
    nodes.set(id, el);
    if (el.className !== cls) el.className = cls;
    if (tag === "button") el.type = "button";
    Object.assign(el.dataset, data);
    put(el, html);
    if (el === at) at = at.nextElementSibling; else world.insertBefore(el, at);
  }
  for (const el of was.values()) el.remove();
}

const youNode = { id: "you", cls: "node you", html: `${face({ face: "you" })}<b>You</b>` };
function sessionNode(e) {
  const { s } = e, tally = [e.rounds ? `Round ${e.rounds}` : "", e.live ? (e.issues ? `${e.settled}/${e.issues} settled` : "No issues yet") : e.issues ? count(e.issues, "issue") : "No issues"].filter(Boolean).join(", ");
  return {
    id: `s:${s.key}`, tag: "button", cls: `node session b-${e.bucket}${e.live ? "" : " past"}${s.key === sel ? " on" : ""}`, data: { s: s.key },
    // the words that change every second are written apart, or the ring would start over with them
    html: `<span class="spin"></span>${face(s.worker)}<span class="txt"><b title="${esc(s.title)}">${esc(s.title)}</b><span class="line"><span class="duo">${chip(s.caller)}➜${chip(s.worker)}</span>${runOf(s)}</span>${e.live ? `<span class="line wraps"><span class="now"></span><span class="tally">${tally}</span></span>${e.issues ? `<progress max="${e.issues}" value="${e.settled}"></progress>` : ""}${s.tests.length ? `<span class="line"><span>${testsOf(s)}</span></span>` : ""}<span class="act"></span>` : `<span class="line"><span class="now">${esc(s.label)}</span><span class="tally">${tally}</span></span>`}</span><i class="dot"></i>`,
  };
}
/** The reviewer's own test runs in this review, not the machine's. */
const testsOf = s => { const bad = s.tests.filter(x => x.end === "failed").length; return `${count(s.tests.length, "test run")}${bad ? `, <span class="s-high">${bad} failed</span>` : ""}`; };
function issueNode(s) {
  const head = (n, rest) => `<header><b>${n}</b>${s ? `<a href="/v1/whole#/s/${encodeURIComponent(s.ws)}/${encodeURIComponent(s.id)}" target="_blank">Open thread</a>` : ""}</header>${rest}`;
  if (!s) return { id: "issues", cls: "node issues", html: head("Issues", `<p>${read.get(sel)?.s === null ? "This session cannot be read." : "Reading…"}</p>`) };
  const all = issuesOf(fold(s)).sort(([a, x], [b, y]) => fateOf(x).settled - fateOf(y).settled || a - b);
  const some = all.slice(0, upTo("issues", ISSUES)), ran = s.tests.toReversed(), runs = ran.slice(0, upTo("tests", TESTS));
  const settled = all.filter(([, i]) => fateOf(i).settled).length;
  return {
    id: "issues", cls: "node issues",
    html: head(all.length ? `${settled}/${all.length} issues settled` : "No issues raised", some.map(([id, i]) => {
      const it = s.items[id] || {}, fate = fateOf(i);
      return `<div class="issue${fate.settled ? " settled" : ""}" title="${esc(`${it.title || ""}\n${it.where || ""}`.trim())}"><span class="slip t-${i.tone}">${id}</span><span class="txt"><b>${esc(it.title)}</b><small>${it.severity ? `<span class="s-${esc(it.severity)}">${esc(it.severity)}</span>, ` : ""}${esc(fate.word)}${it.where ? `, ${esc(it.where)}` : ""}</small></span></div>`;
    }).join("") + (all.length > some.length ? `<button type="button" data-more="issues">${all.length - some.length} more</button>` : "")
      + `<h3>${ran.length ? `${testsOf(s)} in this review` : "No tests run in this review"}</h3>${runs.map(x => `<div class="ran" title="${esc(x.runs.join("; "))}"><code>${esc(x.runs.join("; "))}</code><span class="${x.end === "failed" ? "s-high" : ""}">${esc(x.end || "running")}</span></div>`).join("")}${ran.length > runs.length ? `<button type="button" data-more="tests">${ran.length - runs.length} earlier</button>` : ""}`),
  };
}

/** From one box's right side to the next one's left side, as the work goes. */
function curve(a, b) {
  const x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = b.x, y2 = b.y + b.h / 2, mid = (x2 - x1) / 2;
  return `M${x1} ${y1}C${x1 + mid} ${y1} ${x2 - mid} ${y2} ${x2} ${y2}`;
}

let links = []; // [id, from box, to box, class], drawn left to right
const paths = new Map(); // link id → its curve, which a slip flies along
function drawMap(list) {
  const groups = [...Map.groupBy(list, e => e.s.ws)]; // the folder of the newest live session comes first
  const open = groups.filter(([, es], n) => n < upTo("folders", FOLDERS) || es.some(e => e.live && !e.ended || e.s.key === sel));
  const out = [youNode], plan = [];
  links = [];
  for (const [ws, es] of open) {
    let quiet = 0;
    const some = es.filter(e => !e.ended || e.s.key === sel || quiet++ < upTo(`ws:${ws}`, QUIET));
    const callers = [...new Map(es.map(e => [e.s.caller.id, e.s.caller])).values()];
    const acts = c => es.some(e => e.live && !e.ended && e.s.caller.id === c.id && e.bucket === "turn");
    out.push({ id: `g:${ws}`, cls: `node group${es.some(e => !e.ended) ? " on" : ""}`, html: `<header><b title="${esc(es[0].s.wsName)}">${esc(es[0].s.wsName)}</b></header>${callers.map(c => `<div class="agent${acts(c) ? " acts" : ""}" data-a="${esc(c.id)}"><span class="spin"></span>${face(c)}<span class="txt"><b>${esc(c.name)}</b><small>${count(es.filter(e => e.s.caller.id === c.id).length, "session")}</small></span><i class="dot"></i></div>`).join("")}` });
    links.push({ id: `y:${ws}`, from: "you", to: `g:${ws}`, cls: es.some(e => !e.ended) ? "warm" : "" });
    const ids = [];
    for (const e of some) {
      out.push(sessionNode(e));
      ids.push(`s:${e.s.key}`);
      links.push({ id: `s:${e.s.key}`, from: `g:${ws}`, agent: e.s.caller.id, to: `s:${e.s.key}`, cls: e.ended ? "" : `b-${e.bucket}` });
      if (e.s.key === sel) { out.push(issueNode(detail())); links.push({ id: "issues", from: `s:${e.s.key}`, to: "issues", cls: "pick" }); }
    }
    if (es.length > some.length) { out.push({ id: `m:${ws}`, tag: "button", cls: "node rest", data: { more: `ws:${ws}` }, html: `${es.length - some.length} earlier` }); ids.push(`m:${ws}`); }
    plan.push([`g:${ws}`, ids]);
  }
  if (groups.length > open.length) { out.push({ id: "folders", tag: "button", cls: "node rest", data: { more: "folders" }, html: `${count(groups.length - open.length, "more folder")}` }); plan.push([null, ["folders"]]); }
  sync(list.length ? out : []);
  tickWords(list);
  place(plan);
}

function place(plan) {
  boxes = new Map();
  const size = id => { const el = nodes.get(id); return { w: el.offsetWidth, h: el.offsetHeight }; };
  const set = (id, x, y) => { boxes.set(id, { x, y, ...size(id) }); nodes.get(id).style.transform = `translate(${x}px, ${y}px)`; };
  let y = 0;
  for (const [group, ids] of plan) {
    const high = ids.reduce((h, id) => h + size(id).h + 10, -10), tall = Math.max(high, group ? size(group).h : 0);
    if (group) set(group, COL.group, y + (tall - size(group).h) / 2);
    let at = y + (tall - high) / 2;
    for (const id of ids) { set(id, COL.session, at); at += size(id).h + 10; }
    y += tall + 34;
  }
  const mine = boxes.get(`s:${sel}`);
  if (nodes.has("issues") && mine) set("issues", COL.issue, mine.y + mine.h / 2 - size("issues").h / 2);
  if (nodes.has("you")) set("you", COL.you, (mine ? mine.y + mine.h / 2 : (y - 34) / 2) - 32); // beside the picked one, so in sight with it
  const all = [...boxes.values()], top = Math.min(0, ...all.map(b => b.y));
  bounds = { top, height: Math.max(1, ...all.map(b => b.y + b.h)) - top };

  paths.clear();
  put(edges, links.filter(l => boxes.has(l.from) && boxes.has(l.to)).map(l => {
    let from = boxes.get(l.from);
    if (l.from === "you") from = { ...from, h: 64 }; // the picture, without the name under it
    const row = l.agent && [...nodes.get(l.from).querySelectorAll(".agent")].find(a => a.dataset.a === l.agent);
    if (row) from = { ...from, y: from.y + row.offsetTop, h: row.offsetHeight };
    paths.set(l.id, curve(from, boxes.get(l.to)));
    return `<path class="${l.cls}" d="${paths.get(l.id)}"/>`;
  }).join(""));
  if (!moved) fit();
}

/** Everything in sight; when that would be too small to read, the picked session in the middle and its issues whole: "You" is cut off first. */
function fit() {
  const w = map.clientWidth, h = map.clientHeight, pad = 28;
  const wide = Math.min(1.15, (w - pad * 2) / WIDE), k = Math.max(.75, Math.min(wide, Math.max(.95, (h - pad * 2) / bounds.height)));
  const mine = boxes.get(`s:${sel}`), spare = h - bounds.height * k;
  const y = spare >= pad * 2 || !mine ? Math.max(pad, spare / 2) - bounds.top * k : Math.min(pad - bounds.top * k, Math.max(h - pad - (bounds.top + bounds.height) * k, h / 2 - (mine.y + mine.h / 2) * k));
  look({ k, x: w - pad >= WIDE * k ? (w - WIDE * k) / 2 : w - pad - WIDE * k, y });
}
function look(v) {
  view = v;
  world.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.k})`;
}
function zoom(by, x = map.clientWidth / 2, y = map.clientHeight / 2) {
  moved = true;
  const k = Math.min(2, Math.max(.3, view.k * by)), r = k / view.k;
  look({ k, x: x - (x - view.x) * r, y: y - (y - view.y) * r });
}

/** What a handoff carries flies along the line between the two. */
function fly(s, e) {
  const you = e.from === "you" || e.to === "you", d = paths.get(you ? `y:${s.ws}` : `s:${s.key}`);
  if (!d || still.matches) return;
  const out = e.from === "you" || (!you && e.to === s.worker.id); // the lines run from you to the reviewer
  Object.entries({ ...(you ? {} : e.settle), ...e.go }).slice(0, 10) // what it settled comes back too
    .forEach(([id, [tone]], n) => {
    const el = document.createElement("span");
    el.className = `slip fly t-${tone || fold(s).slips[id]?.tone || "position"}`;
    el.textContent = /^\d+$/.test(id) ? id : { T: "Task", Q: "Request" }[id] || "Reply";
    el.style.offsetPath = `path("${d}")`;
    world.append(el);
    const ends = ["0%", "100%"];
    el.animate({ offsetDistance: out ? ends : ends.reverse() }, { duration: 1700, delay: n * 220, easing: "ease-in-out", fill: "backwards" }).finished.then(() => el.remove(), () => el.remove());
  });
}

// ---------- the numbers and the log ----------

function drawNumbers(list) {
  put($("#strip"), BUCKETS.map(([id, name]) => `<span class="b-${id}"><b>${list.filter(e => e.bucket === id).length}</b> ${name}</span>`).join(""));
  const ring = (share, big, name, sub, title) => `<div class="ring" title="${esc(title)}"><svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="17"/><circle class="${share >= .8 ? "good" : share >= .5 ? "fair" : "poor"}" cx="20" cy="20" r="17" pathLength="100" stroke-dasharray="${share * 100} 100"/></svg><span><b>${big}</b>${esc(name)}<small>${esc(sub)}</small></span></div>`;
  const by = Map.groupBy(list.filter(e => e.ended), e => e.s.worker.name.replace(/ \(second\)$/, "")); // a CLI that reviewed its own work is still that CLI
  const out = [...by].map(([name, es]) => { const ok = es.filter(e => e.bucket === "done").length; return ring(ok / es.length, `${Math.round(ok / es.length * 100)}%`, name, `${ok} of ${es.length} approved`, `Reviews by ${name} that ended approved or in agreement`); });
  if (queue && !queue.error) {
    const running = queue.runs.filter(r => r.running).length, waiting = queue.runs.length - running;
    const sub = [running && `${running} running`, waiting && `${waiting} waiting`].filter(Boolean).join(", ") || "none running";
    // an exit nobody recorded is not a pass: it counts the failures that are known
    out.push(queue.today ? ring((queue.today - queue.failed) / queue.today, queue.failed, "tests failed", `of ${queue.today}${queue.more ? "+" : ""} finished today, ${sub}`, "Test runs on this machine that ended with an error today, whoever ran them") : `<div class="ring"><span>Tests<small>${queue.ended ? "none finished today" : "finished ones cannot be read"}, ${sub}</small></span></div>`);
  } else if (queue) out.push('<div class="ring"><span>Tests<small>The queue cannot be read</small></span></div>');
  out.push(`<div class="ring"><span><b>${list.reduce((n, e) => n + (e.issues || 0), 0)}</b>issues raised<small>${count(list.length, "session")}</small></span></div>`);
  put($("#rings"), out.join(""));
}

function drawLog(list) {
  const lines = list.flatMap(e => {
    const { s } = e;
    if (!e.live) return [{ t: s.at, s, tone: e.bucket, text: `${esc(s.label)}, ${count(s.rounds, "round")}${s.issues ? `, ${count(s.issues, "issue")}` : ""}`, run: true }];
    const name = id => (id === "you" ? "You" : id === s.caller.id ? s.caller.name : s.worker.name);
    if (!s.events.length) return [{ t: s.since || e.at, s, tone: e.bucket, text: esc(s.label) }]; // ended before any handoff
    const silent = e.bucket === "stuck" && s.warn && !e.ended ? [{ t: s.since, s, tone: "stuck", text: `<b>${esc(s.caller.name)}</b> has not answered since` }] : [];
    return [...silent, ...s.events.map(x => ({ t: x.t, s, tone: x.stopped ? "stuck" : x.end ? e.bucket : x.from === s.worker.id ? "turn" : "work", text: `<b>${esc(name(x.from))}</b> ${esc(x.text)}`, say: x.say }))];
  }).sort((a, b) => b.t - a.t);
  const stuck = lines.filter(l => l.tone === "stuck");
  put($("#tabs"), [["all", "All", lines], ["stuck", "Stuck or stopped", stuck]].map(([id, name, of]) => `<button type="button" data-tab="${id}" aria-pressed="${tab === id}">${name} <small>${of.length}</small></button>`).join(""));
  const of = tab === "all" ? lines : stuck, some = of.slice(0, upTo(`log:${tab}`, LOG));
  put($("#log"), (some.map(l => `<button type="button" class="entry b-${l.tone}" data-s="${esc(l.s.key)}" aria-current="${l.s.key === sel}" title="${esc(l.say || l.s.title)}"><span class="head"><i class="dot"></i><time>${esc(clockText(l.t))}</time><b>${esc(l.s.title)}</b></span><span class="line"><span class="text">${l.text}</span>${l.run ? `<span class="duo">${chip(l.s.caller)}➜${chip(l.s.worker)}</span>` : ""}</span>${l.run ? `<span class="line">${runOf(l.s)}</span>` : ""}</button>`).join("") || `<p>${tab === "all" ? "Nothing in this time." : "Nothing is stuck."}</p>`) + (of.length > some.length ? `<button type="button" class="older" data-more="log:${tab}">${of.length - some.length} older</button>` : ""));
}

/** What moves every second: how long, and what the reviewer does right now. */
function tickWords(list) {
  for (const { s, live, bucket } of list) {
    const el = live && nodes.get(`s:${s.key}`);
    if (!el) continue;
    const write = (q, text) => { const at = el.querySelector(q); if (at.textContent !== text) at.textContent = text; };
    write(".now", standing(s)[1]);
    write(".act", bucket === "work" ? s.acts.findLast(a => a[3].startsWith(`${fold(s).round}:`))?.[1] || "" : "");
  }
}

let list = [], expires = Infinity; // what is on the page, and when the first of it gets too old for the chosen time
function draw() {
  if (!live || !past) return;
  for (const key of read.keys()) if (!past.some(s => s.key === key)) read.delete(key); // gone, or at work again
  const folders = new Map([...live, ...past].map(s => [s.ws, s.wsName]));
  put($("#folder"), `<option value="">All folders</option>${[...folders].sort((a, b) => a[1].localeCompare(b[1])).map(([ws, name]) => `<option value="${esc(ws)}">${esc(name)}</option>`).join("")}`);
  $("#folder").value = folders.has(folder) ? folder : "";
  list = shown();
  const hours = Number($("#span").value);
  expires = hours ? Math.min(...list.filter(e => !e.live).map(e => e.at + hours * 3600)) : Infinity;
  const has = key => list.find(e => e.s.key === key), first = list.find(e => e.bucket === "work");
  if (has(chosen)) sel = chosen;
  else if (!has(sel) || (has(sel).ended && first)) sel = (first || list[0])?.s.key ?? null; // nobody asked for it: one that is over makes room
  $("#note").hidden = list.length > 0;
  $("#note").textContent = live.length + past.length ? "No review in this time. Choose a longer time or another folder above." : "No reviews found in this folder. Start one, or run the dashboard with --root on the folder that holds your projects.";
  drawNumbers(list);
  drawMap(list);
  drawLog(list);
}

// ---------- controls ----------

$("#span").onchange = () => { moved = false; draw(); };
$("#folder").onchange = () => { folder = $("#folder").value; moved = false; draw(); };
document.addEventListener("click", e => {
  const at = q => e.target.closest(q)?.dataset;
  const s = at("[data-s]"), m = at("[data-more]"), t = at("[data-tab]"), z = at("[data-zoom]");
  if (s) {
    if (read.get(s.s)?.s === null) read.delete(s.s); // it could not be read: asked again
    if (s.s !== sel) { more.delete("issues"); more.delete("tests"); }
    sel = chosen = s.s; folder = $("#folder").value; // picked with another folder away: that one is not waited for any more
    if (e.target.closest(".entry")) moved = false; // it may lie out of sight
  }
  if (m) more.set(m.more, (more.get(m.more) || 0) + (m.more.startsWith("log:") ? LOG : STEP));
  if (t) tab = t.tab;
  if (z) { if (Number(z.zoom)) zoom(Number(z.zoom)); else { moved = false; fit(); } }
  if (s || m || t) draw();
  if (s && flat.matches && e.target.closest(".entry")) nodes.get(`s:${sel}`)?.scrollIntoView({ block: "start" }); // the map lies above the log there
});
const setTheme = dark => { document.documentElement.dataset.theme = dark ? "dark" : "light"; $("#theme").textContent = dark ? "Light" : "Dark"; };
$("#theme").onclick = () => setTheme(document.documentElement.dataset.theme !== "dark");

const flat = matchMedia("(max-width: 760px)"); // the map is a list there, and scrolls like one
map.addEventListener("wheel", e => {
  if (flat.matches) return;
  e.preventDefault();
  const box = map.getBoundingClientRect();
  if (e.ctrlKey || e.metaKey) return zoom(Math.exp(-e.deltaY / 200), e.clientX - box.left, e.clientY - box.top);
  moved = true;
  look({ ...view, x: view.x - e.deltaX, y: view.y - e.deltaY });
}, { passive: false });
map.addEventListener("pointerdown", e => {
  if (flat.matches || e.button || e.target.closest(".zoom")) return;
  const from = { x: e.clientX, y: e.clientY }, was = view;
  let drag = false;
  const move = p => {
    if (p.pointerId !== e.pointerId) return;
    if (!p.buttons) return up(); // let go where nobody saw it
    const dx = p.clientX - from.x, dy = p.clientY - from.y;
    if (!drag && Math.hypot(dx, dy) < 5) return; // a click that shook
    if (!drag) { drag = moved = true; map.setPointerCapture(e.pointerId); }
    look({ ...was, x: was.x + dx, y: was.y + dy });
  };
  const up = p => { if (!p || p.pointerId === e.pointerId) for (const [name, f] of [["pointermove", move], ["pointerup", up], ["pointercancel", up]]) removeEventListener(name, f); };
  for (const [name, f] of [["pointermove", move], ["pointerup", up], ["pointercancel", up]]) addEventListener(name, f);
});
// what the keyboard reaches comes into sight by moving the map, not by scrolling its frame
map.addEventListener("scroll", () => { if (!flat.matches) map.scrollTo(0, 0); });
map.addEventListener("focusin", e => {
  if (!flat.matches) map.scrollTo(0, 0); // before it is measured
  if (flat.matches || !e.target.matches(":focus-visible") || !world.contains(e.target)) return;
  const b = e.target.getBoundingClientRect(), m = map.getBoundingClientRect();
  if (b.left >= m.left && b.top >= m.top && b.right <= m.right && b.bottom <= m.bottom) return;
  moved = true;
  look({ ...view, x: view.x + (m.left + m.right - b.left - b.right) / 2, y: view.y + (m.top + m.bottom - b.top - b.bottom) / 2 });
});
new ResizeObserver(() => { if (!moved) fit(); }).observe(map);
flat.addEventListener("change", draw);
setInterval(() => (nowS() > expires ? draw() : tickWords(list)), 1000);

const trouble = { stream: "Connecting", board: "" };
function tell(what, text) {
  trouble[what] = text;
  $("#pill").textContent = trouble.stream || trouble.board || "Live";
  $("#pill").classList.toggle("bad", Boolean(trouble.stream || trouble.board));
}
// one tick of the server comes as several events: they are drawn together, or a session that changes sides would be gone for a moment
let due = 0, news = [];
const later = () => { due ||= setTimeout(() => { due = 0; draw(); for (const [s, x] of news.splice(0)) fly(s, x); }, 40); };
const es = new EventSource("/board/stream");
es.addEventListener("past", e => { const d = JSON.parse(e.data); past = d.past; $("#where").textContent = `${d.root}, read only`; later(); });
es.addEventListener("live", e => {
  const had = live && new Map(live.map(s => [s.key, s.events.length]));
  live = JSON.parse(e.data);
  if (had) for (const s of live) for (const x of s.events.slice(had.get(s.key) ?? -1)) news.push([s, x]); // one that joins shows its latest
  later();
});
es.addEventListener("tests", e => { queue = JSON.parse(e.data); later(); });
es.addEventListener("reading", e => tell("board", e.data === "true" ? "" : "Cannot read the files"));
es.onerror = () => tell("stream", es.readyState === EventSource.CLOSED ? "Disconnected: open the link from the terminal again" : "Reconnecting");
es.onopen = () => tell("stream", "");
