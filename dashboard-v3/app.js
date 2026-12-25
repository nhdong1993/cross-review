// Dashboard v3: the reviews as a map. From left to right: you, the projects with the agents that called, their sessions with the
// reviewer at work, and the issues of the picked one. It reads the streams of dashboard v2's server, which serves this page at /v3/.

import { buildTimeline, fateOf, stateAt } from "/timeline.js";

const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const put = (el, html) => { if (el._h !== html) { el.innerHTML = html; el._h = html; } };
const count = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;
const nowS = () => Date.now() / 1000;
const still = matchMedia("(prefers-reduced-motion: reduce)");
const two = n => String(Math.floor(n)).padStart(2, "0");
const lasted = s => (s < 3600 ? `${Math.floor(s / 60)}:${two(s % 60)}` : `${Math.floor(s / 3600)}:${two(s / 60 % 60)}:${two(s % 60)}`);
const clockText = t => {
  const d = new Date(t * 1000), day = d.toDateString() !== new Date().toDateString();
  return `${day ? `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ` : ""}${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
};
const face = a => `<span class="face"><img src="/avatars/${a.face}.${["claude", "codex", "you"].includes(a.face) ? "png" : "svg"}" alt=""></span>`;
const chip = a => `<span class="chip k-${a.face}">${esc(a.chip)}</span>`;
const KINDS = new Map([["review-impl", "impl"], ["review-plan", "plan"], ["review-think", "think"], ["review-pr", "pr"], ["delegate-impl", "delegate"]]);
const kind = s => `<span class="kind" role="img" aria-label="${esc(s.skill)}" title="${esc(s.skill)}">${esc(KINDS.get(s.skill) || s.skill)}</span>`;
const runOf = s => `<span class="run"><span title="${esc(s.model)}">${esc(s.model.split("/").at(-1))}</span>${s.effort ? `<em class="eff e-${esc(s.effort)}">${esc(s.effort)}</em>` : ""}</span>`;

const BUCKETS = [["work", "Working"], ["turn", "Answering"], ["stuck", "Stuck or stopped"], ["done", "Done"]];
// ended sessions of a project, projects, issues, tests of a review and log lines shown before "more", and what each press of it adds
const QUIET = 2, FOLDERS = 6, ISSUES = 8, TESTS = 3, LOG = 100, STEP = 20;

let live = null, past = null, queue = null;
let sel = null; // the session on show
let lookedUp = null; // the closed one the person asked for by its line in the log: on show in spite of that, until it is restored or closed anew
let chosen = null, folder = ""; // what the person asked for: kept while it is away, since one that changes sides is gone for a moment
let tab = "all", only = false; // only: what runs, not what was
const more = new Map(); // what the person unfolded → how many more of it
const upTo = (key, n) => n + (more.get(key) || 0);
const read = new Map(); // key of a past session → { line, s }: its handoffs, once read; s is null when that failed

// ---------- the reviews the person closed: off the map in this browser, nothing is written to a review ----------

const closed = new Map(); // session → its rounds at that time: one more, and it is back. The end can be written long after the last answer, so no clock tells that
const nameOf = s => `${s.project} ${s.key}`;
const isClosed = e => e.ended && closed.get(nameOf(e.s)) >= e.rounds;
const SLOT = "v3-closed "; // each closing is an item of its own, so tabs do not write over one another
/** One closing as it is now: its rounds, or null when there is none. */
function mark(name, rounds) {
  if (rounds === null) closed.delete(name); else closed.set(name, rounds);
  if (name === lookedUp) lookedUp = null;
}
const hear = (item, value) => mark(item.slice(SLOT.length), /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null);
try { for (const [item, value] of Object.entries(localStorage)) if (item.startsWith(SLOT)) hear(item, value); } catch {} // no storage
addEventListener("storage", e => { // another tab
  if (!e.key?.startsWith(SLOT)) return;
  hear(e.key, e.newValue);
  later(); // Restore sends one for each
});
/** shortcut: the closings only add up, to be pruned when a browser refuses one more; until then that one lasts as long as the page. */
function setClosed(e, on) {
  const name = nameOf(e.s);
  mark(name, on ? e.rounds : null);
  try { if (on) localStorage.setItem(SLOT + name, e.rounds); else localStorage.removeItem(SLOT + name); } catch {}
}
function closeCard(key) {
  const it = () => list.find(e => e.s.key === key), seen = it().rounds;
  draw(); // what was heard since the last drawing first: this one can be at work again, or it or the one beside it gone
  const cards = [...world.querySelectorAll(".session")].map(c => c.dataset.s), at = cards.indexOf(key), e = it();
  let next = at < 0 ? sel : key;
  if (at >= 0 && e.ended && e.rounds === seen) {
    next = cards[at + 1] ?? cards[at - 1];
    setClosed(e, true);
    if (key === sel) sel = chosen = next ?? null;
    draw();
  }
  give(nodes.get(`s:${next}`) || $("#restore:not([hidden])") || $("#running"));
}
function restoreCards() {
  for (const e of shown()) if (isClosed(e)) setClosed(e, false);
  draw();
  give(nodes.get(`s:${sel}`) || $("#running")); // none when what was closed got too old just now
}

// ---------- what the sessions say ----------

const folds = new WeakMap();
/** A session after its last handoff. */
function fold(s) {
  if (!folds.has(s)) { const tl = buildTimeline([s]); folds.set(s, stateAt(tl, tl.end).sessions[s.key]); }
  return folds.get(s);
}
const since = t => lasted(Math.max(0, nowS() - t));
const issuesOf = x => Object.entries(x.slips).filter(([id]) => /^\d+$/.test(id));
/** How a live session stands: its bucket, and the words for it at this moment. */
function standing(s) {
  const x = fold(s);
  if (x.end) return x.slips.Q?.tone === "blocked" ? ["stuck", "Waiting for your decision"] : [s.good ? "done" : "stuck", x.end];
  if (x.stopped) return ["stuck", "Stopped, can be resumed"];
  if (!x.turn) return s.over || s.state === "stopped" ? [s.good ? "done" : "stuck", s.label] : ["work", "Starting"]; // ended before any handoff
  if (x.turn === s.worker.id) return ["work", `Working ${since(x.sentAt)}`];
  if (s.warn) return ["stuck", `Silent for ${Math.round((nowS() - s.since) / 60)} min`];
  const open = issuesOf(x).some(([, i]) => !fateOf(i).settled);
  return ["turn", `${open ? "Answering" : "Reading the answer"} ${since(x.sentAt)}`];
}
/** Every session of the chosen project and time, live ones first, the newest on top. */
function shown() {
  const hours = Number($("#span").value), from = hours ? nowS() - hours * 3600 : 0, of = $("#folder").value; // "" while the project asked for is away
  const mine = s => !of || s.project === of;
  const now = live.filter(mine).map(s => {
    const x = fold(s), issues = issuesOf(x);
    const ended = Boolean(x.end) || s.over;
    return { s, live: true, ended, runs: !ended && !x.stopped && s.state !== "stopped", bucket: standing(s)[0], at: s.events[0]?.t || 0, rounds: x.round, issues: issues.length, settled: issues.filter(([, i]) => fateOf(i).settled).length };
  }).sort((a, b) => a.ended - b.ended || b.at - a.at);
  const here = new Set(live.map(s => s.key)); // one that just changed sides is in both for a moment
  const old = past.filter(s => mine(s) && s.at >= from && !here.has(s.key)).map(s => ({ s, live: false, ended: true, bucket: s.good ? "done" : "stuck", at: s.at, rounds: s.rounds, issues: s.issues })).sort((a, b) => b.at - a.at);
  return [...now, ...old];
}

/** A session with its handoffs, the picked one or that of the small card: a live one has them, a past one is read when it is asked for. */
function detail(key = sel) {
  const now = live.find(s => s.key === key);
  if (now) return now;
  const p = past.find(s => s.key === key);
  if (!p) return null;
  const line = JSON.stringify(p), had = read.get(key);
  if (had?.line !== line) {
    const mine = { line, s: had?.s };
    read.set(key, mine);
    fetch(`/board/session?ws=${encodeURIComponent(p.ws)}&id=${encodeURIComponent(p.id)}`).then(r => (r.ok ? r.json() : null)).catch(() => null).then(s => { mine.s = s; draw(); });
  }
  return read.get(key).s;
}

// ---------- the map ----------

const map = $("#map"), world = $("#world"), edges = $("#edges");
const COL = { you: 0, group: 150, session: 425 }, ISSUE = 41 + 280, PAD = 28, SMALL = .75; // left edges, the issues with the gap before them (as wide as app.css draws them), the margin around it all, the smallest it is fitted to
const CARD = 324, MIN = 270; // a reviewer card is as wide as the person drags it, all of them alike; narrower than MIN its state is cut ("Reading the answer 1:07:26")
let want = CARD, card = CARD; // what was asked for, and what there is room for
try { const w = Number(localStorage.getItem("v3-card")); if (w > 0 && w < Infinity) want = w; } catch {} // no storage: not kept, nothing more
const nodes = new Map(); // id → its element, in the order a phone lists them
let boxes = new Map(); // id → { x, y, w, h } on the map
let bounds = { top: 0, height: 1 };
let view = { x: 0, y: 0, k: 1 }, moved = false; // moved: the person placed the map, so it is not fitted again
let origin = 0; // where the map began on the page at the last placing: the numbers above it can push it
let beside = 0; // the issues' top, from the picked card's: it stays, and they grow downwards
let aim = "fit", aimed = null; // what the next drawing does to the view: "fit" it, look after the one just "pick"ed, or nothing: then the picked card stays where it is on the screen; aimed: the one picked at the last
const refit = () => { moved = false; aim = "fit"; };
let sizing = false; // a card's edge is being dragged: the map holds still under it

let given = false; // the page moves the focus, nobody went there: the map does not follow
const give = el => { given = true; el.focus({ preventScroll: true }); given = false; };
const room = () => Math.max(MIN, Math.floor((map.clientWidth - PAD * 2) / SMALL - ISSUE)); // as wide as a fitted map still shows whole, with its issues
function sync(list) {
  const was = new Map(nodes), focus = document.activeElement;
  nodes.clear();
  let at = edges.nextElementSibling;
  for (const { id, tag = "div", cls, html, data = {}, props } of list) {
    const el = was.get(id) || document.createElement(tag);
    was.delete(id);
    nodes.set(id, el);
    if (el.className !== cls) el.className = cls;
    if (tag === "button") el.type = "button";
    Object.assign(el.dataset, data);
    Object.assign(el, props);
    put(el, html);
    if (el === at) at = at.nextElementSibling; else world.insertBefore(el, at);
  }
  for (const el of was.values()) el.remove();
  if (focus !== document.activeElement && world.contains(focus)) give(focus); // moving it took the focus away
}

const youNode = { id: "you", cls: "node you", html: `${face({ face: "you" })}<b>You</b>` };
const threadOf = s => `#/s/${encodeURIComponent(s.ws)}/${encodeURIComponent(s.id)}`; // the shipped page's address for it
/** On the card's corner, but not in it: the card is a button itself. */
const threadNode = ({ s }) => ({ id: `t:${s.key}`, tag: "button", cls: "thread", data: { peek: s.key }, html: `<svg viewBox="0 0 24 24" role="img" aria-label="Open the thread of ${esc(s.title)}"><title>Open thread</title><path d="M21 12a8 8 0 0 1-8 8H4l1.8-3.2A8 8 0 1 1 21 12Z"/></svg>` });
/** The card's right edge, to drag or to move with the arrow keys; the keyboard stops at the picked one's only. */
const gripNode = ({ s }) => ({ id: `e:${s.key}`, cls: "grip", html: "", data: { grip: s.key }, props: { role: "separator", ariaOrientation: "vertical", ariaLabel: "Width of the reviewer cards", ariaHidden: s.key === sel ? null : "true", tabIndex: s.key === sel ? 0 : -1 } });
/** Its height is the same for as long as it runs, and the same from its end on: no line comes, goes or wraps with what it says, or the whole map would jump. */
function sessionNode(e) {
  const { s } = e, tally = [e.rounds ? `Round ${e.rounds}` : "", !e.issues ? (e.ended ? "No issues" : "No issues yet") : e.ended ? count(e.issues, "issue") : `${e.settled}/${e.issues} settled`].filter(Boolean).join(", ");
  const tree = s.tree ? `<span class="line"><span class="text tree" title="${esc(s.tree)}">in ${esc(s.tree)}</span></span>` : "", told = `<span class="tally" title="${tally}">${tally}</span>`;
  return {
    id: `s:${s.key}`, tag: "button", cls: `node session b-${e.bucket}${e.ended ? " past" : ""}${s.key === sel ? " on" : ""}`, data: { s: s.key },
    // the words that change every second are written apart, or the ring would start over with them
    html: `<span class="spin"></span>${face(s.worker)}<span class="txt"><span class="title">${kind(s)}<b title="${esc(s.title)}">${esc(s.title)}</b></span><span class="line"><span class="duo">${chip(s.caller)}➜${chip(s.worker)}</span>${runOf(s)}</span>${e.ended ? `<span class="line"><span class="now">${esc(e.live ? standing(s)[1] : s.label)}</span>${told}</span>${tree}` : `<span class="line"><span class="now"></span></span><span class="line">${told}${s.tests.length ? `<span>${testsOf(s)}</span>` : ""}</span>${tree}<span class="act"></span>`}</span><i class="dot"></i>${!e.ended && e.issues ? `<progress max="${e.issues}" value="${e.settled}"></progress>` : ""}`,
  };
}
/** In the corner of a card that is over; beside it, not in it, as the thread's button is. */
const closeNode = ({ s }) => ({ id: `x:${s.key}`, tag: "button", cls: "close-card", data: { close: s.key }, html: `<svg viewBox="0 0 24 24" role="img" aria-label="Close ${esc(s.title)}"><title>Close: off the map, still in the log</title><path d="M6 6l12 12M18 6 6 18"/></svg>` });
/** The reviewer's own test runs in this review, not the machine's. */
const testsOf = s => { const bad = s.tests.filter(x => x.end === "failed").length; return `${count(s.tests.length, "test")}${bad ? `, <span class="s-high">${bad} failed</span>` : ""}`; };
function issueNode(s) {
  const head = (n, rest) => `<header><b>${n}</b>${s ? `<button type="button" data-peek="${esc(s.key)}">Open thread</button>` : ""}</header>${rest}`;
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

/** What of a list the map shows: of each project what runs, the picked one and the newest ended, up to a place. A closed one keeps its place, or the next would come up in it and no room be won; an older one is there for as long as it is picked. */
function folded(list) {
  const groups = [...Map.groupBy(list, e => e.s.project)].map(([id, es]) => { // the project of the newest live session comes first
    const ended = es.filter(e => e.ended), near = new Set(ended.slice(0, upTo(`ws:${id}`, QUIET)).filter(e => !isClosed(e)));
    const some = es.filter(e => !e.ended || e.s.key === sel || near.has(e));
    return { id, es, ended, some, earlier: ended.filter(e => !isClosed(e) && !some.includes(e)).length };
  });
  const open = groups.filter(({ some, earlier }, n) => some.some(e => !e.ended || e.s.key === sel) || (n < upTo("folders", FOLDERS) && (some.length || (earlier && more.has("folders")))));
  return { groups, open, away: groups.filter(g => !open.includes(g) && (g.some.length || g.earlier)).length };
}
/** The next ones of a project, or the next projects: past those on the map already or with nothing left to show, or a press would do nothing. */
function unfold(key) {
  const { groups, open } = folded(list), group = groups.find(g => `ws:${g.id}` === key), first = group ? QUIET : FOLDERS;
  const of = group ? group.ended : groups, adds = x => (group ? !isClosed(x) && !group.some.includes(x) : !open.includes(x) && (x.some.length || x.earlier));
  let upto = upTo(key, first);
  for (let n = STEP; upto < of.length && n; upto++) if (adds(of[upto])) n--;
  more.set(key, upto - first);
}

let plan = []; // [group, what stands beside it], top to bottom
let links = []; // [id, from box, to box, class], drawn left to right
const paths = new Map(); // link id → its curve, which a slip flies along
function drawMap({ open, away }) {
  const out = [youNode];
  plan = [];
  links = [];
  for (const { id, es, some, earlier } of open) {
    const callers = [...new Map(es.map(e => [e.s.caller.id, e.s.caller])).values()];
    // since when an agent has the turn; of all it has to answer, the one that waits longest
    const waits = c => Math.min(...es.filter(e => e.live && !e.ended && e.bucket === "turn" && e.s.caller.id === c.id).map(e => fold(e.s).sentAt));
    out.push({ id: `g:${id}`, cls: `node group${es.some(e => !e.ended) ? " on" : ""}`, html: `<header><b title="${esc(es[0].s.projectName)}">${esc(es[0].s.projectName)}</b></header>${callers.map(c => [c, waits(c)]).map(([c, t]) => `<div class="agent${t < Infinity ? " acts" : ""}" data-a="${esc(c.id)}"><span class="spin"></span>${face(c)}<span class="txt"><b>${esc(c.name)}</b><small>${count(es.filter(e => e.s.caller.id === c.id).length, "session")}${t < Infinity ? `<span class="clock" data-since="${t}"></span>` : ""}</small></span><i class="dot"></i></div>`).join("")}` });
    links.push({ id: `y:${id}`, from: "you", to: `g:${id}`, cls: es.some(e => !e.ended) ? "warm" : "" });
    const ids = [];
    for (const e of some) {
      out.push(sessionNode(e), threadNode(e), ...(e.ended ? [closeNode(e)] : []), gripNode(e));
      ids.push(`s:${e.s.key}`);
      links.push({ id: `s:${e.s.key}`, from: `g:${id}`, agent: e.s.caller.id, to: `s:${e.s.key}`, cls: e.ended ? "" : `b-${e.bucket}` });
      if (e.s.key === sel) { out.push(issueNode(detail())); links.push({ id: "issues", from: `s:${e.s.key}`, to: "issues", cls: "pick" }); }
    }
    if (earlier) { out.push({ id: `m:${id}`, tag: "button", cls: "node rest", data: { more: `ws:${id}` }, html: `${earlier} earlier` }); ids.push(`m:${id}`); }
    plan.push([`g:${id}`, ids]);
  }
  if (away) { out.push({ id: "folders", tag: "button", cls: "node rest", data: { more: "folders" }, html: `${count(away, "more project")}` }); plan.push([null, ["folders"]]); }
  sync(open.length || away ? out : []);
  tickWords(list); // before they are measured: a line without words has no height
  place();
}

function place() {
  const was = boxes.get(`s:${sel}`);
  if (sel !== aimed) { aim ||= "pick"; aimed = sel; }
  card = Math.max(MIN, Math.min(want, room()));
  world.style.setProperty("--card", `${card}px`);
  boxes = new Map();
  const size = id => { const el = nodes.get(id); return { w: el.offsetWidth, h: el.offsetHeight }; };
  const set = (id, x, y) => { boxes.set(id, { x, y, ...size(id) }); nodes.get(id).style.transform = `translate(${x}px, ${y}px)`; };
  let y = 0;
  for (const [group, ids] of plan) {
    const high = ids.reduce((h, id) => h + size(id).h + 10, -10), tall = Math.max(high, group ? size(group).h : 0);
    if (group) set(group, COL.group, y + (tall - size(group).h) / 2);
    let at = y + (tall - high) / 2;
    for (const id of ids) {
      set(id, COL.session, at);
      const b = boxes.get(id);
      if (id.startsWith("s:")) {
        const thread = id.replace("s", "t");
        set(thread, b.x + b.w - size(thread).w - 6, at + 27);
        if (nodes.has(id.replace("s", "x"))) set(id.replace("s", "x"), b.x + b.w - 32, at + 2);
      }
      at += b.h + 10;
    }
    y += tall + 34;
  }
  const mine = boxes.get(`s:${sel}`), max = room();
  if (nodes.has("issues") && mine) {
    if (aim) beside = (mine.h - size("issues").h) / 2;
    set("issues", mine.x + mine.w + 41, mine.y + beside);
  }
  if (nodes.has("you")) set("you", COL.you, (mine ? mine.y + mine.h / 2 : (y - 34) / 2) - 32); // beside the picked one, so in sight with it
  for (const [id, b] of boxes) if (id.startsWith("s:")) { // after all the measuring: a height set in between makes the browser lay out again for every card
    const grip = Object.assign(nodes.get(id.replace("s", "e")), { ariaValueNow: card, ariaValueMin: MIN, ariaValueMax: max });
    Object.assign(grip.style, { height: `${b.h}px`, transform: `translate(${b.x + b.w - 4}px, ${b.y}px)` });
  }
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
  if (held || !boxes.size) return; // the pointer has the map; or there is nothing to look at yet
  const ready = !sel || detail() || read.get(sel)?.s === null; // its issues are read, or cannot be
  const kept = { ...view, y: view.y + (was && mine ? (was.y - mine.y) * view.k : 0) + origin - map.offsetTop };
  origin = map.offsetTop;
  if (!moved && (aim === "fit" || (aim === "pick" && ready && !inSight(kept)))) fit(); else look(kept);
  aim = aim && !ready ? "pick" : ""; // one not picked just now is only read again, as when it becomes a past one
}
/** Whether the picked one and its issues are whole on the screen, seen like that. */
const inSight = ({ x, y, k }) => [`s:${sel}`, "issues"].every(id => { const b = boxes.get(id); return !b || (b.y * k + y >= 0 && (b.y + b.h) * k + y <= map.clientHeight && b.x * k + x >= 0 && (b.x + b.w) * k + x <= map.clientWidth); });

/** Everything in sight; when that would be too small to read, the picked session in the middle and its issues whole: "You" is cut off first. */
function fit() {
  const w = map.clientWidth, h = map.clientHeight, pad = PAD, all = COL.session + card + ISSUE;
  const wide = Math.min(1.15, (w - pad * 2) / all), k = Math.max(SMALL, Math.min(wide, Math.max(.95, (h - pad * 2) / bounds.height)));
  const mine = boxes.get(`s:${sel}`), spare = h - bounds.height * k;
  const y = spare >= pad * 2 || !mine ? Math.max(pad, spare / 2) - bounds.top * k : Math.min(pad - bounds.top * k, Math.max(h - pad - (bounds.top + bounds.height) * k, h / 2 - (mine.y + mine.h / 2) * k));
  look({ k, x: w - pad >= all * k ? (w - all * k) / 2 : w - pad - all * k, y });
}
function look(v) {
  view = v;
  world.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.k})`;
}
function zoom(by, x = map.clientWidth / 2, y = map.clientHeight / 2) {
  if (sizing) return;
  moved = true;
  const k = Math.min(2, Math.max(.3, view.k * by)), r = k / view.k;
  look({ k, x: x - (x - view.x) * r, y: y - (y - view.y) * r });
}

/** What a handoff carries flies along the line between the two. */
function fly(s, e) {
  const you = e.from === "you" || e.to === "you", d = paths.get(you ? `y:${s.project}` : `s:${s.key}`);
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

const nameIn = (s, id) => (id === "you" ? "You" : id === s.caller.id ? s.caller.name : s.worker.name);
function drawLog(list) {
  const lines = list.flatMap(e => {
    const { s } = e;
    if (!e.live) return [{ t: s.at, s, tone: e.bucket, text: `${esc(s.label)}, ${count(s.rounds, "round")}${s.issues ? `, ${count(s.issues, "issue")}` : ""}`, run: true }];
    if (!s.events.length) return [{ t: s.since || e.at, s, tone: e.bucket, text: esc(s.label) }]; // ended before any handoff
    const silent = e.bucket === "stuck" && s.warn && !e.ended ? [{ t: s.since, s, tone: "stuck", text: `<b>${esc(s.caller.name)}</b> has not answered since` }] : [];
    return [...silent, ...s.events.map(x => ({ t: x.t, s, tone: x.stopped ? "stuck" : x.end ? e.bucket : x.from === s.worker.id ? "turn" : "work", text: `<b>${esc(nameIn(s, x.from))}</b> ${esc(x.text)}`, say: x.say }))];
  }).sort((a, b) => b.t - a.t);
  const stuck = lines.filter(l => l.tone === "stuck");
  put($("#tabs"), [["all", "All", lines], ["stuck", "Stuck or stopped", stuck]].map(([id, name, of]) => `<button type="button" data-tab="${id}" aria-pressed="${tab === id}">${name} <small>${of.length}</small></button>`).join(""));
  const of = tab === "all" ? lines : stuck, some = of.slice(0, upTo(`log:${tab}`, LOG));
  put($("#log"), (some.map(l => `<button type="button" class="entry b-${l.tone}" data-s="${esc(l.s.key)}" aria-current="${l.s.key === sel}" title="${esc(l.say || l.s.title)}"><span class="head"><i class="dot"></i><time>${esc(clockText(l.t))}</time><b>${esc(l.s.title)}</b></span><span class="line"><span class="text">${l.text}</span>${l.run ? `<span class="duo">${chip(l.s.caller)}➜${chip(l.s.worker)}</span>` : ""}</span>${l.run ? `<span class="line">${runOf(l.s)}</span>` : ""}</button>`).join("") || `<p>${tab === "all" ? only ? "Nothing is running." : "Nothing in this time." : "Nothing is stuck."}</p>`) + (of.length > some.length ? `<button type="button" class="older" data-more="log:${tab}">${of.length - some.length} older</button>` : ""));
}

/** What moves every second: how long, and what the reviewer does right now. */
function tickWords(list) {
  const write = (at, text) => { if (at.textContent !== text) at.textContent = at.title = text; };
  for (const { s, live, ended, bucket } of list) {
    const el = live && !ended && nodes.get(`s:${s.key}`);
    if (!el) continue;
    write(el.querySelector(".now"), standing(s)[1]);
    write(el.querySelector(".act"), bucket === "work" ? s.acts.findLast(a => a[3].startsWith(`${fold(s).round}:`))?.[1] || "" : "");
  }
  for (const el of world.querySelectorAll(".clock")) write(el, since(Number(el.dataset.since)));
  if (watched) write(peek.querySelector(".now"), peekWords()[1]);
}

// ---------- the small card: one thread as it runs, whatever the map shows ----------

const peek = $("#peek"), feed = $("#feed");
let watched = null; // the session it is about
let opener = null, follow = true; // what opened it; follow: the reader is at the end, where the news comes
const listed = key => [...live, ...past].find(s => s.key === key);
/** How its session stands, on the map or not. In neither list it is gone, or on its way from one to the other: no clock runs for it. */
function peekWords() {
  const s = detail(watched);
  if (s) return standing(s);
  return ["", !listed(watched) ? "Not in the list now" : read.get(watched).s === null ? "This session cannot be read." : "Reading…"];
}
function drawPeek() {
  if (!watched) return;
  const s = detail(watched), known = listed(watched);
  if (known) $("#peek-title").textContent = $("#peek-title").title = known.title; // it can begin without one, too
  peek.className = `peek b-${peekWords()[0]}`;
  if (!s) return; // what was read stays
  put($("#peek-who"), `<span class="spin"></span>${face(s.worker)}<span class="txt"><span class="line"><span class="duo">${chip(s.caller)}➜${chip(s.worker)}</span>${runOf(s)}</span><span class="line">${kind(s)}<span class="now"></span></span></span>`);
  if (!follow) return; // the server thins out the older lines as more come: the place would be lost
  // by round, not by time: one can begin in the second the one before it ended
  put(feed, s.events.map(x => `<p><time>${esc(clockText(x.t))}</time> <b>${esc(nameIn(s, x.from))}</b> ${esc(x.text)}${x.say ? `<small>${esc(x.say)}</small>` : ""}</p>${x.to === s.worker.id ? s.acts.filter(a => a[3].startsWith(`${x.r}:`)).map(a => `<p class="did"><time>${esc(clockText(a[0]))}</time> ${esc(a[1])}</p>`).join("") : ""}`).join(""));
  feed.scrollTop = feed.scrollHeight;
}
let box = ""; // the list's size, as it was last looked after: when that changes the end can come and go without any scrolling, or a scroll event be nobody's doing
const boxOf = () => `${feed.clientWidth} ${feed.clientHeight}`;
feed.onscroll = () => {
  if (boxOf() !== box) return; // the observer comes next
  const was = follow;
  follow = feed.scrollHeight - feed.scrollTop - feed.clientHeight <= 1; // whole numbers of what need not be whole
  if (follow && !was) drawPeek(); // only on the way back, or a slow way up would be pulled down again
};
new ResizeObserver(() => { box = boxOf(); if (follow) feed.scrollTop = feed.scrollHeight; else feed.onscroll(); }).observe(feed);
function openPeek(key, by) {
  if (!listed(key)) return; // on its way from one list to the other, its button about to be drawn anew
  if (read.get(key)?.s === null) read.delete(key); // it could not be read: asked again
  watched = key;
  opener = by;
  follow = true;
  put(feed, "");
  $("#peek-full").dataset.open = threadOf(listed(key));
  put($("#peek-who"), `<span class="line">${kind(listed(key))}<span class="now"></span></span>`);
  peek.hidden = false;
  draw();
  $("#peek-full").focus();
}
function closePeek() {
  const mine = peek.contains(document.activeElement) || document.activeElement === document.body, key = watched;
  watched = null;
  peek.hidden = true;
  // back to what opened it, or to the same session's own button when that was drawn anew
  if (mine) (opener.isConnected ? opener : [...world.querySelectorAll(".thread")].find(b => b.dataset.peek === key) || $("#all")).focus({ preventScroll: true });
}

let list = [], expires = Infinity; // what is on the page, and when the first of it gets too old for the chosen time
function draw() {
  if (!live || !past) return;
  for (const key of read.keys()) if (!past.some(s => s.key === key)) read.delete(key); // gone, or at work again
  const projects = new Map([...live, ...past].map(s => [s.project, s.projectName]));
  put($("#folder"), `<option value="">All projects</option>${[...projects].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`).join("")}`);
  $("#folder").value = projects.has(folder) ? folder : "";
  const all = shown(), runs = all.filter(e => e.runs);
  list = only ? runs : all;
  put($("#running"), `Running ${runs.length}`);
  $("#running").setAttribute("aria-pressed", only);
  const hours = Number($("#span").value);
  expires = hours ? Math.min(...all.filter(e => !e.live).map(e => e.at + hours * 3600)) : Infinity;
  const has = key => list.find(e => e.s.key === key), first = list.find(e => e.bucket === "work");
  if (has(chosen) && isClosed(has(chosen)) && lookedUp !== nameOf(has(chosen).s)) chosen = null; // closed since, in another tab
  if (has(chosen)) sel = chosen;
  else if (!has(sel) || isClosed(has(sel)) || (has(sel).ended && first)) { // nobody asked for it: one that is over makes room
    sel = null;
    sel = (first || folded(list).open.flatMap(g => g.some)[0])?.s.key ?? null;
  }
  const gone = only ? 0 : all.filter(isClosed).length, shape = folded(list);
  $("#restore").hidden = !gone;
  put($("#restore"), `Restore ${gone} closed`);
  $("#note").hidden = shape.open.length + shape.away > 0;
  put($("#note"), list.length ? "Every review here is closed. The log still lists them." : all.length ? 'Nothing is running right now. <button type="button" data-all>Show all</button>' : live.length + past.length ? "No review in this time. Choose a longer time or another project above." : "No reviews found. Start one, or run the dashboard with --root on the folder that holds your projects.");
  drawNumbers(all);
  drawPeek(); // before the words are written
  drawMap(shape);
  drawLog(list);
}

// ---------- controls ----------

$("#span").onchange = () => { refit(); draw(); };
$("#running").onclick = () => { only = !only; refit(); draw(); };
$("#folder").onchange = () => { folder = $("#folder").value; refit(); draw(); };
document.addEventListener("click", e => {
  const at = q => e.target.closest(q)?.dataset;
  const o = at("[data-open]"), s = at("[data-s]"), m = at("[data-more]"), t = at("[data-tab]"), z = at("[data-zoom]");
  if (o) openPopup(o.open, e.target.closest("[data-open]"));
  if (at("[data-peek]")) openPeek(at("[data-peek]").peek, e.target.closest("[data-peek]"));
  if (e.target.closest("#peek .close")) closePeek();
  if (at("[data-close]")) closeCard(at("[data-close]").close);
  if (e.target.closest("#restore")) restoreCards();
  if (at("[data-all]")) { $("#running").click(); $("#running").focus(); }
  if (s) {
    if (read.get(s.s)?.s === null) read.delete(s.s); // it could not be read: asked again
    if (s.s !== sel) { more.delete("issues"); more.delete("tests"); }
    sel = chosen = s.s; folder = $("#folder").value; // picked with another project away: that one is not waited for any more
    const mine = list.find(x => x.s.key === sel);
    lookedUp = isClosed(mine) ? nameOf(mine.s) : null;
    if (e.target.closest(".entry")) { moved = false; aim ||= "pick"; } // it may lie out of sight
  }
  if (m) { if (/^(ws:|folders$)/.test(m.more)) unfold(m.more); else more.set(m.more, (more.get(m.more) || 0) + (m.more.startsWith("log:") ? LOG : STEP)); }
  if (t) tab = t.tab;
  if (z) { if (Number(z.zoom)) zoom(Number(z.zoom)); else if (!sizing) { refit(); place(); } }
  if (s || m || t) draw();
  if (s && flat.matches && e.target.closest(".entry")) nodes.get(`s:${sel}`)?.scrollIntoView({ block: "start" }); // the map lies above the log there
});
const setTheme = dark => { document.documentElement.dataset.theme = dark ? "dark" : "light"; $("#theme").textContent = dark ? "Light" : "Dark"; };
$("#theme").onclick = () => setTheme(document.documentElement.dataset.theme !== "dark");

const flat = matchMedia("(max-width: 760px)"); // the map is a list there, and scrolls like one
map.addEventListener("wheel", e => {
  if (flat.matches) return;
  e.preventDefault();
  if (sizing) return;
  const box = map.getBoundingClientRect();
  if (e.ctrlKey || e.metaKey) return zoom(Math.exp(-e.deltaY / 200), e.clientX - box.left, e.clientY - box.top);
  moved = true;
  look({ ...view, x: view.x - e.deltaX, y: view.y - e.deltaY });
}, { passive: false });
/** All reviewer cards as wide as w, as far as there is room. */
function resize(w) {
  want = Math.max(MIN, Math.min(Math.round(w), room()));
  aim = "fit"; // once the edge is let go
  place();
}
const keep = () => { try { localStorage.setItem("v3-card", want); } catch {} };
let held = false; // one pointer at a time has the map, or a card's edge
map.addEventListener("pointerdown", e => {
  if (held || flat.matches || e.button || e.target.closest(".zoom")) return;
  const from = { x: e.clientX, y: e.clientY }, was = view, wide = e.target.closest(".grip") && card;
  let drag = false;
  held = true;
  sizing = Boolean(wide); // from here on, not from the first move: the width is reckoned from where the map is now
  const move = p => {
    if (p.pointerId !== e.pointerId) return;
    if (!p.buttons) return up(); // let go where nobody saw it
    const dx = p.clientX - from.x, dy = p.clientY - from.y;
    if (!drag && !wide && Math.hypot(dx, dy) < 5) return; // a click that shook
    if (!drag) {
      drag = true;
      if (wide) map.classList.add("sizing"); else moved = true;
      map.setPointerCapture(e.pointerId);
    }
    if (wide) resize(wide + dx / was.k); else look({ ...was, x: was.x + dx, y: was.y + dy });
  };
  const up = p => {
    if (p && p.pointerId !== e.pointerId) return;
    for (const [name, f] of [["pointermove", move], ["pointerup", up], ["pointercancel", up]]) removeEventListener(name, f);
    held = sizing = false;
    map.classList.remove("sizing");
    if (wide && drag) keep();
    if (wide) place();
  };
  for (const [name, f] of [["pointermove", move], ["pointerup", up], ["pointercancel", up]]) addEventListener(name, f);
});
// what the keyboard reaches comes into sight by moving the map, not by scrolling its frame
map.addEventListener("scroll", () => { if (!flat.matches) map.scrollTo(0, 0); });
function reveal(el) {
  const b = el.getBoundingClientRect(), m = map.getBoundingClientRect();
  if (b.left >= m.left && b.top >= m.top && b.right <= m.right && b.bottom <= m.bottom) return;
  moved = true;
  look({ ...view, x: view.x + (m.left + m.right - b.left - b.right) / 2, y: view.y + (m.top + m.bottom - b.top - b.bottom) / 2 });
}
map.addEventListener("focusin", e => {
  if (given) return;
  if (!flat.matches) map.scrollTo(0, 0); // before it is measured
  if (!flat.matches && e.target.matches(":focus-visible") && world.contains(e.target)) reveal(e.target);
});
map.addEventListener("keydown", e => {
  const by = { ArrowLeft: -16, ArrowRight: 16 }[e.key];
  if (!by || !e.target.closest(".grip")) return;
  e.preventDefault();
  resize(card + by);
  keep();
  reveal(e.target);
});
let screen = "";
new ResizeObserver(() => { // more room or less for the cards, too; a map that only the numbers above it pushed is not fitted anew
  const now = `${innerWidth} ${innerHeight}`;
  if (screen !== now) aim = "fit";
  screen = now;
  place();
}).observe(map);
flat.addEventListener("change", draw);
setInterval(() => {
  if (nowS() > expires) return draw();
  tickWords(list);
}, 1000);

const trouble = { stream: "Connecting", board: "" };
function tell(what, text) {
  trouble[what] = text;
  $("#pill").textContent = trouble.stream || trouble.board || "Live";
  $("#pill").classList.toggle("bad", Boolean(trouble.stream || trouble.board));
}
// one tick of the server comes as several events: they are drawn together, or a session that changes sides would be gone for a moment
let due = 0, news = [];
const later = () => { due ||= setTimeout(() => { due = 0; draw(); for (const [s, x] of news.splice(0)) fly(s, x); }, 40); };
let es, begun; // begun: this stream has sent its first list
function listen() {
  tell("stream", "Connecting");
  es = new EventSource("/board/stream");
  begun = false;
  es.addEventListener("past", e => { const d = JSON.parse(e.data); past = d.past; $("#where").textContent = d.root; later(); });
  es.addEventListener("live", e => {
    const had = begun && new Map(live.map(s => [s.key, s.events.length]));
    begun = true; // the first list is where it starts: what happened before does not fly
    live = JSON.parse(e.data);
    if (had) for (const s of live) for (const x of s.events.slice(had.get(s.key) ?? -1)) news.push([s, x]); // one that joins shows its latest
    later();
  });
  es.addEventListener("tests", e => { queue = JSON.parse(e.data); later(); });
  es.addEventListener("reading", e => tell("board", e.data === "true" ? "" : "Cannot read the files"));
  es.onerror = () => tell("stream", es.readyState === EventSource.CLOSED ? "Disconnected: open the link from the terminal again" : "Reconnecting");
  es.onopen = () => tell("stream", "");
}
listen();

// ---------- the popup: the shipped pages, a thread, the whole list or the settings, in this page's look ----------

const popup = $("#popup");
function openPopup(hash, by) {
  by.focus(); // where the browser puts the keyboard back; not every one does that for a click
  popup.querySelector("iframe")?.remove(); // closed a moment ago, its close event still to come
  es.close(); // a browser opens six streams for one address, over all its tabs: the thread needs one, and what it reads on request another
  news = [];
  tell("stream", "Paused");
  const frame = document.createElement("iframe"), settings = hash === "#/settings";
  popup.ariaLabel = frame.title = settings ? "Settings" : "Reviews";
  frame.src = `/v1/${settings ? "settings" : "v3"}${hash}`;
  popup.append(frame);
  popup.showModal();
}
popup.onclose = () => { // it comes late: by then the popup can be open again, or closed twice
  const frame = popup.querySelector("iframe");
  if (popup.open || !frame) return;
  frame.remove();
  listen();
};
/** Every way out: what the page inside still has to save goes first (popup.js). */
function shut() {
  const page = popup.querySelector("iframe")?.contentDocument; // none when the server is gone and the browser's own error page is there
  if (!page?.defaultView.leave) return popup.close();
  page.activeElement?.blur(); // what is typed counts as a change only then
  page.defaultView.leave(() => popup.close());
}
popup.onclick = e => { if (e.target === popup || e.target.closest(".close")) shut(); }; // beside it, or the cross
popup.oncancel = e => { e.preventDefault(); shut(); }; // the system's way back
document.addEventListener("keydown", e => {
  if (e.key !== "Escape" || e.isComposing) return;
  if (popup.open) { e.preventDefault(); shut(); } // a browser lets a second one through its cancel
  else if (watched) closePeek();
});
