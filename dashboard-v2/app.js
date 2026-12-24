// The page: at the left every session as it is now, at the right the picked one in full. The server sends each session as handoffs
// (relay.mjs); timeline.js turns them into a clock. A row in the list has its own, always at the present; the picked one's plays, pauses and scrubs.

import { ic as lucide } from "./icons.js";
import { buildTimeline, fateOf, realAt, stateAt } from "./timeline.js";

// the shipped dashboard's Lucide set, and two it lacks
const OWN = { pause: '<path d="M8 4v16"/><path d="M16 4v16"/>', ask: '<path d="M9 9a3 3 0 1 1 4 2.8c-.7.3-1 .9-1 1.7V14"/><path d="M12 18h.01"/>' };
const ic = n => (OWN[n] ? `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${OWN[n]}</svg>` : lucide(n));
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const put = (el, html) => { if (el._h !== html) { el.innerHTML = html; el._h = html; } };
const count = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;
const nowS = () => Date.now() / 1000;
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

const PAGE = 60; // past sessions listed at a time

/** A session's clock. What the page learns of it later plays now, after everything it has shown. */
const clock = () => ({ s: null, tl: buildTimeline([]), pos: 0 });
const atEnd = c => c.pos >= c.tl.end - .01;
function feed(c, s) {
  const first = !c.s, old = c.tl, wasEnd = atEnd(c), here = old.evs.findLast(e => e.v <= c.pos);
  c.s = s;
  c.tl = buildTimeline([s]);
  const next = first ? null : c.tl.evs[old.evs.length], mark = here && c.tl.evs.find(e => e.key === here.key);
  if (first || (wasEnd && !next)) c.pos = c.tl.end;
  else if (wasEnd) c.pos = Math.max(0, next.v - .05);
  else if (!here) c.pos = Math.min(c.pos, c.tl.end); // a replay that has not reached its first handoff
  else if (!mark) c.pos = c.tl.end;
  else c.pos = Math.min(c.tl.end, next ? next.v : c.tl.end, mark.v + c.pos - here.v); // not into what just came
}

let live = null; // the server's sessions now; null until the first answer
let past = null;
let desk = clock(); // the picked session's
let playing = true, speed = 1, pausedAt = 0; // the picked session's: pausedAt is the real time it stands still at
let pastShown = PAGE;
let sel = null; // key of the picked session

let known = false; // the list has been read once
let atWork = false; // what the desk shows is the picked session as it is now, not a past one
let news = null; // the picked session as it is by now, while the desk is paused on an older picture: { s, atWork }
const latest = () => !news && (!atWork || (playing && atEnd(desk)));
const faceFile = f => `avatars/${f}.${["claude", "codex", "you"].includes(f) ? "png" : "svg"}`;
const chipOf = a => `<span class="chip k-${a.face}">${esc(a.chip)}</span>`;
const agentName = (s, id) => (id === "you" ? "You" : id === s.caller.id ? s.caller.name : s.worker.name);

/** The model and effort a reviewer runs at; only the model may be cut. */
const runOf = s => `<span>${esc(s.model)}</span>${s.effort ? `<em class="eff e-${esc(s.effort)}">${esc(s.effort)}</em>` : ""}`;
const issuesOf = x => Object.entries(x.slips).filter(([k]) => /^\d+$/.test(k)).map(([, i]) => i);
/** "Round 3 of 5" while a later one is known, and how many issues there are and settled: a fix counts once it is verified. */
function tallyOf(s, x) {
  const last = Math.max(0, ...s.events.map(e => e.r || 0)), issues = issuesOf(x);
  return [x.round ? `Round ${x.round}${last > x.round ? ` of ${last}` : ""}` : "", issues.length ? `${count(issues.length, "issue")}, ${issues.filter(i => fateOf(i).settled).length} settled` : ""];
}

/** The test runs its reviewer had started by real time t: one for each command with tests in it. */
const ranBy = (s, t) => s.tests.filter(x => x.t <= t);
const endBy = (x, t) => (x.end && x.done !== null && x.done <= t ? x.end : "running");

// ---------- the list: a lane for each task ----------

const lanes = new Map(); // session key → its element and its clock: no row waits for what another one shows
const slipFace = (id, tone, extra = "") => `<span class="slip t-${tone}${extra}">${/^\d+$/.test(id) ? id : ic(tone === "blocked" ? "ask" : tone === "ok" ? "approve" : "doc")}</span>`;
const ease = p => (p < .5 ? 2 * p * p : 1 - (2 - 2 * p) ** 2 / 2);
const lasted = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const openIssues = x => issuesOf(x).filter(i => !i.closed).length;
/** The slips on an agent's desk. One just settled shows its stamp for a moment, then leaves; results stay with you. */
const heldBy = (x, id, pos, keep = false) => Object.entries(x.slips).filter(([k, i]) => i.holder === id && k !== "M" && (keep || !i.closed || pos - i.closed < 1.8));
const slipOf = ([k, i]) => slipFace(k, i.tone, i.closed ? " stamp" : "");

const faceOf = a => `<span class="mug"><img src="${faceFile(a.face)}" alt=""${a.twin ? ' class="twin"' : ""}>${chipOf(a)}</span>`;
/** The list, open sessions first and the newest on top: a session keeps its place while it runs. */
function syncLanes() {
  const order = [...live].sort((a, b) => a.over - b.over || (b.events[0]?.t || 0) - (a.events[0]?.t || 0)), was = new Map(lanes);
  lanes.clear(); // and filled again in this order
  order.forEach((s, n) => {
    const lane = was.get(s.key) || { el: document.createElement("li"), c: clock() }, { el, c } = lane;
    if (!was.delete(s.key)) {
      el.innerHTML = `<button type="button" class="lane" data-s="${esc(s.key)}">
        <b class="what"></b><b class="round"></b>
        <span class="road"><i class="wire"></i><span class="pal l">${faceOf(s.caller)}</span><span class="pal r"><i class="halo"></i>${faceOf(s.worker)}</span><span class="fly"></span></span>
        <b class="now"></b><small class="tally"></small><small class="run"></small></button>`;
      if (known) feed(c, { ...s, events: s.events.slice(0, -1) }); // one that joins shows its latest handoff
    }
    feed(c, s);
    lanes.set(s.key, lane);
    if ($("#lanes").children[n] !== el) $("#lanes").insertBefore(el, $("#lanes").children[n] || null);
  });
  for (const { el } of was.values()) el.remove();
  known = true;
}

/** What is going on in a task at real time t: who is lit, and one line of it; the lit head says who. */
function status(s, x, t, edge) {
  const open = openIssues(x);
  if (x.end) return { look: "end", text: x.slips.Q?.tone === "blocked" ? "Waiting for your decision" : x.end };
  if (!x.turn) return { look: "", text: "Not started" };
  if (x.stopped) return { look: "stop", text: "Stopped, can be resumed" };
  if (x.turn === s.worker.id) {
    return { look: "r", text: `Working ${lasted(Math.max(0, t - x.sentAt))}`, who: s.worker.name };
  }
  if (s.warn && edge) return { look: "late", text: `Silent for ${Math.round((t - s.since) / 60)} min`, who: s.caller.name };
  return { look: "l", text: open ? `Answering ${count(open, "issue")}` : "Reading the answer", who: s.caller.name };
}

const clockText = t => {
  const d = new Date(t * 1000), day = d.toDateString() !== new Date().toDateString();
  return `${day ? `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ` : ""}${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
};
/** 0 at the caller's end of the track, 1 at the reviewer's. */
function spot(s, x) {
  const end = a => (a === s.worker.id ? 1 : 0);
  return x.holder ? end(x.holder) : end(x.from) + (end(x.to) - end(x.from)) * (still ? 1 : ease(x.p));
}

/** Every session as it is now, whatever the picked one shows. */
function drawLanes() {
  for (const { el, c } of lanes.values()) {
    const { s, tl, pos } = c, st = stateAt(tl, pos), edge = st.last === tl.evs.length - 1, t = edge ? nowS() : realAt(tl, pos);
    const x = st.sessions[s.key], now = status(s, x, t, edge);
    const cls = `task ${now.look}${s.key === sel ? " open" : ""}${x.end ? (s.good ? " good" : " over") : ""}`;
    if (el.className !== cls) el.className = cls;
    el.firstElementChild.setAttribute("aria-current", s.key === sel);
    el.title = `${s.title}\n${now.who ? `${now.who}: ` : ""}${now.text}`;
    const issues = issuesOf(x), ran = ranBy(s, t).length;
    put(el.querySelector(".what"), esc(s.title));
    put(el.querySelector(".round"), tallyOf(s, x)[0]);
    put(el.querySelector(".now"), esc(now.text));
    put(el.querySelector(".tally"), [issues.length ? `${issues.filter(i => fateOf(i).settled).length}/${issues.length} settled` : "No issues", ran ? count(ran, "test run") : ""].filter(Boolean).join(", "));
    put(el.querySelector(".run"), `<span>${esc(s.wsName)}, ${esc(s.skill)}, </span>${runOf(s)}`);
    const fl = still ? [] : st.flights.filter(f => !f.wait && f.id !== "Q"), box = el.querySelector(".fly");
    put(box, fl.map(f => slipFace(f.id, f.tone)).join(""));
    fl.forEach((f, n) => { const at = f.from === s.worker.id ? 1 - ease(f.p) : ease(f.p); box.children[n].style.left = `calc(26px + (100% - 56px) * ${at})`; });
  }
}

// ---------- the picked task: on the table, or as the shipped dashboard shows it ----------

const mat = $("#mat"), SAY = 4.2, LOG_LINES = 3, SMALL = 720; // a desk this narrow has its table drawn as on a phone (app.css says the same)
let whole = false; // the page shows v1, not the table
let mode = "table"; // or "thread": the shipped dashboard's session page
let seats = new Map(); // agent id → { x, y, el }; the three of the picked task
let seated = null; // the task they sit for
let placed = ""; // the desk and table widths they were placed in
const small = () => $("#v-table").offsetWidth <= SMALL, widths = () => `${$("#v-table").offsetWidth} ${mat.clientWidth}`; // a scrollbar narrows the table alone

/** The person, the caller and the reviewer, in the order the work goes. */
function seat(s) {
  mat.replaceChildren();
  mat.innerHTML = '<svg class="cables" aria-hidden="true"><line class="you"/><line/></svg>';
  seats = new Map();
  for (const [a, side] of [[{ id: "you", name: "You", chip: "You", face: "you" }, "up"], [s.caller, "left"], [s.worker, "right"]]) {
    const el = document.createElement("div");
    el.innerHTML = `<div class="lamp"></div><div class="ring"></div><div class="face"><img src="${faceFile(a.face)}" alt="">${chipOf(a)}<span class="kind"></span></div><div class="log" aria-hidden="true"></div><div class="dots" aria-hidden="true"><i></i><i></i><i></i></div><div class="who"><b>${esc(a.name)}</b><span></span><div class="tray" aria-hidden="true"></div></div>`;
    mat.append(el);
    seats.set(a.id, { agent: a, side, el });
  }
  seated = s.key;
  placed = "";
}
function place() {
  placed = widths();
  const w = mat.clientWidth, narrow = small();
  mat.style.setProperty("--room", `${narrow ? w - 16 : Math.min(320, Math.round(w * .38) - 50)}px`); // for the reviewer's log: at its right, on a phone under all three
  const spots = narrow ? [[60, 40], [w / 2, 40], [w - 60, 40]] : [[Math.max(w * .07, 105), 98], [w * .34, 98], [w * .62, 98]];
  const at = [...seats.values()];
  at.forEach((seat, n) => { [seat.x, seat.y] = spots[n]; seat.el.style.transform = `translate(${seat.x}px, ${seat.y}px)`; });
  for (const seat of at) { const b = seat.el.querySelector(".say"); if (b) placeSay(b, seat.x); }
  mat.querySelectorAll("line").forEach((l, n) => { for (const [k, v] of Object.entries({ x1: at[n].x, y1: at[n].y, x2: at[n + 1].x, y2: at[n + 1].y })) l.setAttribute(k, v); });
}

/** Above the speaker's head, clear of the cable the slips ride, and inside the table. */
function placeSay(b, seatX) {
  const w = b.offsetWidth, x = Math.round(Math.min(mat.clientWidth - w - 8, Math.max(8, seatX - w / 2)) - seatX);
  b.style.left = `${x}px`; b.style.setProperty("--tail", `${-x - 6}px`);
}

/** What one seat says about itself, and its look: busy (its log runs), turn (it has to answer, which nobody logs), calm, idle. */
function seatLine(a, s, x, t, edge) {
  if (a.id === "you") return x.slips.Q?.holder === "you" ? [x.slips.Q.tone === "blocked" ? "Has a decision to make" : "Has the result", "calm"] : ["Nothing to do", "idle"];
  if (!x.turn || x.end) return ["Nothing to do", "idle"];
  if (x.stopped) return [`Stopped in round ${x.round}`, "calm"];
  if (x.turn !== a.id) return [`Waiting for ${agentName(s, x.turn)}`, "calm"];
  if (a.id === s.worker.id) return [`Working for ${lasted(Math.max(0, t - x.sentAt))}`, "busy"];
  if (s.warn && edge) return [`Silent for ${Math.round((t - s.since) / 60)} min`, "calm"];
  const n = openIssues(x);
  return [n ? `Has ${count(n, "issue")} to answer` : "Has an answer to read", "turn"];
}

function drawTable(s, st, t, edge) {
  const { tl, pos } = desk, x = st.sessions[s.key], fit = small() ? 3 : 6; // slips a desk has room for
  const said = tl.evs.findLast(e => e.s === s.key && e.say && e.v <= pos && pos < e.v + SAY);
  for (const [id, { agent, side, el }] of seats) {
    const [text, look] = seatLine(agent, s, x, t, edge);
    const cls = `node ${look} ${side}${agent.twin ? " twin" : ""}`;
    if (el.className !== cls) el.className = cls;
    const log = look === "busy" ? s.acts.filter(a => a[0] <= t && a[0] >= x.sentAt).slice(-LOG_LINES) : [];
    put(el.querySelector(".kind"), look === "busy" ? ic(log.at(-1)?.[2] || "running") : "");
    const paper = el.querySelector(".log"), lines = JSON.stringify(log);
    if (paper._lines !== lines) {
      const had = new Set([...paper.children].map(p => p.dataset.k)); // only a line that was not there slides in
      paper._lines = lines;
      paper.innerHTML = log.map(([, words, kind, key]) => `<p data-k="${esc(key)}"${had.has(String(key)) ? "" : ' class="new"'}>${ic(kind)}<span>${esc(words)}</span></p>`).join("");
    }
    const line = el.querySelector(".who > span");
    if (line.textContent !== text) line.textContent = text;
    const held = heldBy(x, id, pos, id === "you");
    put(el.querySelector(".tray"), held.slice(0, fit).map(slipOf).join("") + (held.length > fit ? `<span>+${held.length - fit}</span>` : ""));
    const mine = said?.from === id ? said : null, bubble = el.querySelector(".say");
    if (bubble && bubble.dataset.k !== mine?.key) bubble.remove();
    if (mine && !el.querySelector(".say")) {
      const b = document.createElement("div");
      b.className = "say"; b.dataset.k = mine.key; b.innerHTML = `<p>${esc(mine.say)}</p>`;
      el.append(b);
      placeSay(b, seats.get(id).x);
    }
  }
  const going = x.turn && !x.end && !x.stopped;
  mat.querySelector("line:not(.you)").setAttribute("class", going ? `open${x.turn === s.worker.id ? " flow" : ""}` : "");
  const flights = still ? [] : st.flights.filter(f => f.s === s.key && !f.wait);
  mat.querySelectorAll(".flight").forEach(el => flights.some(f => f.key === el.dataset.k) || el.remove());
  for (const f of flights) {
    let el = [...mat.querySelectorAll(".flight")].find(e => e.dataset.k === f.key);
    if (!el) {
      el = document.createElement("div");
      el.className = "flight"; el.dataset.k = f.key; el.setAttribute("aria-hidden", "true");
      el.innerHTML = slipFace(f.id, f.tone);
      mat.append(el);
    }
    const a = seats.get(f.from), b = seats.get(f.to), p = ease(f.p);
    el.style.transform = `translate(${a.x + (b.x - a.x) * p}px, ${a.y + (b.y - a.y) * p}px) rotate(${Math.sin(f.p * Math.PI * 2) * 9}deg)`;
  }
  for (const el of document.querySelectorAll("#rows [data-id]")) {
    const slip = x.slips[el.dataset.id];
    if (slip) el.style.left = `calc(14px + (100% - 28px) * ${spot(s, slip)})`;
  }
}

function drawDetail(s, st, t, edge) {
  const thread = mode === "thread";
  $("#v-table").hidden = thread; $("#v-thread").hidden = !thread;
  for (const b of document.querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed", b.dataset.mode === mode);
  load("#v-thread", thread && !whole ? `/v1/#/s/${encodeURIComponent(s.ws)}/${encodeURIComponent(s.id)}` : "");
  if (seated !== s.key && !thread) seat(s);
  if (thread || whole) return;
  if (placed !== widths()) place(); // sized while it was hidden, or the window changed
  drawTable(s, st, t, edge);
  // the tests come between two handoffs: they follow the clock, not the handoffs
  const ran = ranBy(s, t), bad = ran.filter(x => endBy(x, t) === "failed").length;
  put($("#r-count"), `Tests in this review<span title="One run for each command of the reviewer with tests in it; failed: the command ended with an error">${ran.length ? `${count(ran.length, "run")}${bad ? `, <em>${bad} failed</em>` : ""}` : "none run"}</span>`);
  put($("#ran"), ran.toReversed().map(x => {
    const what = x.runs.join("; "), end = endBy(x, t);
    return `<div class="ranrow" title="${esc(what)}${end === "failed" && x.runs.length > 1 ? "\n\nThe command they share ended with an error: not all of them may have run" : ""}"><time>${esc(clockText(x.t).slice(-5))}</time><code>${esc(what)}</code><span class="${end === "failed" ? "bad" : ""}">${end}</span></div>`;
  }).join(""));
}

/** The picked task's title, issues and handoffs. */
function drawFacts(s, st) {
  const x = st.sessions[s.key];
  $("#h-title").textContent = $("#h-title").title = s.title;
  put($("#h-meta"), `<b>${tallyOf(s, x)[0] || "Not started"}, </b><span>${esc(s.wsName)}, </span>${runOf(s)}`);
  const words = Object.entries(Object.groupBy(issuesOf(x), i => fateOf(i).word)).map(([w, l]) => `<span class="c-${l[0].tone}">${l.length} ${esc(w)}</span>`).join(", ");
  const known = Object.keys(s.items).filter(id => x.slips[id]);
  const ids = known.some(id => id !== "T") ? known.filter(id => id !== "T") : known;
  ids.sort((a, b) => fateOf(x.slips[a]).settled - fateOf(x.slips[b]).settled || a - b); // open ones first
  $("#rows").classList.toggle("done", Boolean(x.end)); // nobody holds an issue any more: a plain list
  $("#rows").classList.toggle("same", new Set(issuesOf(x).map(i => fateOf(i).word)).size === 1); // the line over the list has said it
  put($("#rows"), ids.length ? `<div class="row head"><span>${ids[0] === "T" ? "Task" : `<b>${tallyOf(s, x)[1]}</b>: ${words}`}</span><span class="track">${chipOf(s.caller)}${chipOf(s.worker)}</span><span class="stt">State</span></div>${ids.map(id => {
    const it = s.items[id], y = x.slips[id], word = id === "T" ? y.word : fateOf(y).word, was = y.trail.slice(0, y.trail.lastIndexOf(word)).slice(-2);
    const closed = id !== "T" && fateOf(y).settled; // one line, its place in the tooltip; an open one shows all
    return `<div class="row${closed ? " closed" : ""}"${closed ? ` title="${esc(`${it.title}\n${it.where}`.trim())}"` : ""}><div><div class="ti">${esc(it.title)}</div><div class="wh"${closed ? "" : ` title="${esc(it.where)}"`}>${it.severity ? `<span class="sev s-${esc(it.severity)}">${esc(it.severity)}</span>` : ""}${closed ? "" : esc(it.where)}</div></div>
      <div class="track">${slipFace(id, y.tone).replace("<span ", `<span data-id="${id}" `)}</div>
      <div class="stt c-${y.tone}"${was.length ? ` title="was ${esc(was.join(", "))}"` : ""}>${esc(word)}</div></div>`;
  }).join("")}` : '<div class="empty">Not handed over yet.</div>');

  put($("#feed"), desk.tl.evs.slice(0, st.last + 1).reverse().map((e, n) => `<button type="button" class="ev" data-e="${esc(e.key)}" title="${esc(e.say || "")}"><time title="${esc(clockText(e.t))}">${esc(clockText(e.t).slice(-5))}</time><span><b>${esc(agentName(s, e.from))}</b> ${esc(e.text)}${e.say && !n ? `<small>${esc(e.say)}</small>` : ""}</span></button>`).join("") || '<div class="empty">Nothing handed over yet.</div>');
}

/** The past sessions, one line each, with a word on one that did not end well; the picked one tells how it went. */
function drawPast() {
  const q = $("#find").value.trim().toLowerCase(), known = past || [];
  const found = q ? known.filter(s => `${s.title} ${s.wsName} ${s.skill} ${s.id}`.toLowerCase().includes(q)) : known;
  $("#p-count").textContent = q ? `${found.length} found` : known.length;
  put($("#past"), found.slice(0, pastShown).map(s => `<button type="button" class="old" data-s="${esc(s.key)}" aria-current="${s.key === sel}" title="${esc(`${s.title}\n${s.label}, ${count(s.rounds, "round")}\n${s.wsName}, ${s.model}${s.effort ? `, ${s.effort}` : ""}${s.issues ? `\nIssues ${s.outcome}` : ""}`)}"><span class="duo">${chipOf(s.caller)}➜${chipOf(s.worker)}</span><b>${esc(s.title)}</b><time>${s.good || s.key === sel ? "" : `<em class="turn">${esc(s.label)}</em>`}${esc(clockText(s.at))}</time>${s.key !== sel ? "" : `<span class="how"><span class="${s.good ? "good" : "turn"}">${esc(s.label)}</span><span class="sum">${count(s.rounds, "round")}${s.issues ? `, ${count(s.issues, "issue")}` : ""}</span><span class="run">${runOf(s)}</span></span>`}</button>`).join("")
    + (found.length > pastShown ? `<button type="button" class="btn more" data-more>Show ${Math.min(PAGE, found.length - pastShown)} older</button>` : ""));
}

/** The machine's test queue: what runs and waits, and today's count. */
let queue = null;
function drawTests() {
  $("#tests").hidden = !queue;
  if (!queue) return;
  const running = queue.runs.filter(r => r.running).length, waiting = queue.runs.length - running;
  $("#t-count").textContent = queue.error ? "The test queue cannot be read" : queue.runs.length ? [running && `${running} running`, waiting && `${waiting} waiting`].filter(Boolean).join(", ") : "None running";
  // "custom" is how the queue calls a command it has no name for: the folder says more
  const line = (r, end, bad) => `<div class="ranrow"><b>${esc(r.where || r.label)}</b><span>${r.where && r.label !== "custom" ? esc(r.label) : ""}</span><span class="${bad}">${end}</span></div>`;
  put($("#t-runs"), queue.runs.map(r => line(r, `${r.running ? "running" : "waiting"} ${lasted(Math.max(0, nowS() - r.since))}`, r.running ? "on" : "")).join(""));
  $("#tests details").hidden = queue.ended?.length === 0;
  put($("#t-today"), !queue.ended ? "Finished tests cannot be read" : `${queue.today}${queue.more ? "+" : ""} finished today${queue.failed ? `, <em>${queue.failed} failed</em>` : ""}`);
  if (queue.told) return; // up to a hundred rows, which change only with the queue
  queue.told = true;
  put($("#t-ended"), (queue.ended || []).map(r => line(r, `${r.failed ? "failed" : "ended"} ${esc(clockText(r.at))}`, r.failed ? "bad" : "")).join(""));
}

let drawn = "", listed = "";
function draw() {
  const some = (live || []).length;
  $("#s-count").textContent = live ? `${live.filter(s => !s.over).length} in progress${live.some(s => s.over) ? `, ${live.filter(s => s.over).length} just ended` : ""}` : "";
  $("#note").hidden = some > 0;
  if (live && past && !some) $("#note").textContent = past.length ? "No review is running right now." : "No reviews found in this folder. Start one, or run this page with --root on the folder that holds your projects.";
  drawLanes(); drawTests();
  const rows = `${pastShown}|${$("#find").value}`;
  if (rows !== listed) { listed = rows; drawPast(); }

  const s = desk.s;
  $("#detail").hidden = !s;
  if (!s) return load("#v-thread", ""); // nobody sees it any more
  const { tl, pos } = desk, st = stateAt(tl, pos), now = atWork;
  // half-second steps: squeezed waits would flash an agent's activity too fast to read
  // after the last live handoff it is now, also while its slips are still landing
  const edge = now && tl.evs.length > 0 && st.last === tl.evs.length - 1;
  const present = playing ? nowS() : pausedAt;
  const t = edge ? present : realAt(tl, Math.floor(pos * 2) / 2);
  $("#scrub").max = tl.end; $("#scrub").value = pos;
  $("#clock").textContent = tl.evs.length ? clockText(edge ? present : realAt(tl, pos)) : "";
  const key = `${sel}|${st.last}|${st.flights.map(f => f.key + f.wait).join()}`;
  if (key !== drawn) { drawn = key; drawFacts(s, st); }
  drawDetail(s, st, t, edge);

  $("#detail").classList.toggle("paused", !playing);
  const over = pos >= tl.end;
  put($("#play"), playing && (now || !over) ? `${ic("pause")}Pause` : `${ic("ready")}${over && !news ? "Replay" : "Play"}`);
  $("#play").disabled = $("#scrub").disabled = !tl.evs.length;
  $("#live").hidden = latest();
  $("#live").textContent = (news || { atWork }).atWork ? "Back to live" : "Show the result";
}

// ---------- the clock ----------

let before = 0, frame = 0;
function tick(ts) {
  frame = 0;
  // a frame's timestamp can be a hair older than the click that started it
  const dt = Math.max(0, Math.min(.1, (ts - before) / 1000));
  for (const { c } of lanes.values()) c.pos = Math.min(c.tl.end, c.pos + dt);
  if (playing) desk.pos = Math.min(desk.tl.end, desk.pos + dt * speed);
  before = ts;
  draw();
  run();
}
function run() {
  const goes = c => c.pos < c.tl.end;
  if (frame || !((playing && goes(desk)) || [...lanes.values()].some(l => goes(l.c)))) return;
  before = performance.now();
  frame = requestAnimationFrame(tick);
}
const show = () => { drawn = listed = ""; draw(); run(); };

let wanted = false; // a past session someone asked for is still loading
/** Put a session on the desk, as it stands now. Whatever was still loading for it comes too late. */
function open(s, now) {
  asked++; wanted = false;
  sel = s.key; desk = clock(); playing = true; atWork = now; news = null; tell("follow", "");
  feed(desk, s);
  show();
}
function catchUp() {
  feed(desk, news.s); atWork = news.atWork; news = null;
}
function hear(s, now) {
  const has = news || { s: desk.s, atWork };
  if (has.atWork === now && JSON.stringify(has.s) === JSON.stringify(s)) return; // the news were another session's
  news = { s, atWork: now };
  if (playing) catchUp(); // paused means a still picture: it waits for Play or the button beside it
}
const fetchSession = s => fetch(`/board/session?ws=${encodeURIComponent(s.ws)}&id=${encodeURIComponent(s.id)}`);
let seen = ""; // the picked past session's line in the list, when its files were last read
const lineOf = key => JSON.stringify(past.find(p => p.key === key) || null);
/** What became of the picked session: it may be at work, be past, have changed there, or be gone. */
async function followPicked() {
  if (!sel) return openFirst();
  const mine = desk, now = live.find(s => s.key === sel), line = lineOf(sel);
  if (now) { tell("follow", ""); return hear(now, true); }
  if (!(news || { atWork }).atWork && line === seen && line !== "null") return tell("follow", "");
  const turn = ++follows, r = await fetchSession(desk.s).catch(() => null), s = r?.ok ? await r.json().catch(() => null) : null;
  if (desk !== mine || turn !== follows || live.some(x => x.key === sel)) return; // someone moved on, asked again, or it is back
  if (line !== lineOf(sel)) return followPicked(); // an answer about what it was meanwhile
  if (!s && r?.status !== 404) { // it still shows what was read before, and says so until it can be read
    tell("follow", `Could not read what became of "${desk.s.title}". Trying again…`);
    setTimeout(() => desk === mine && turn === follows && followPicked(), 2000);
    return;
  }
  tell("follow", "");
  if (s) { seen = line; hear(s, false); }
  else { sel = null; desk = clock(); news = null; openFirst(); }
  show();
}
let follows = 0;
/** Nobody picked yet: the newest review at work, else the latest past one. */
function openFirst() {
  if (wanted) return;
  if (live.length) open(lanes.values().next().value.c.s, true);
  else if (past.length) openPast(past[0].key, false);
}

// what is wrong, each until its own cause is gone; the most serious one shows
const trouble = { stream: "", board: "", follow: "", replay: "" };
function tell(what, text) {
  trouble[what] = text;
  $("#status").textContent = trouble.stream || trouble.board || trouble.follow || trouble.replay;
}

let asked = 0; // only the last session asked for is shown
/** The person moved on: a past session still loading must not take the desk, and one that failed is old news. */
function supersede() {
  asked++; wanted = false;
  tell("replay", "");
}
async function openPast(key, asks = true) {
  const s = past.find(p => p.key === key), line = lineOf(key);
  const mine = ++asked;
  wanted = asks;
  const got = await fetchSession(s).then(r => (r.ok ? r.json() : null)).catch(() => null);
  if (mine !== asked) return;
  wanted = false;
  const now = live?.find(x => x.key === key);
  if (!now && (!got || !past.some(p => p.key === key))) {
    tell(asks ? "replay" : "follow", `Could not open "${s.title}". Its files may be gone, or the dashboard has stopped.`);
    // the place it was to take may still be empty: another takes it, or this one when it can be read
    if (asks && !sel && live) openFirst();
    else if (!asks) setTimeout(() => mine === asked && !sel && openFirst(), 2000);
    return;
  }
  if (asks) tell("replay", "");
  open(now || got, Boolean(now));
  seen = line;
  if (live) followPicked(); // it may have changed while it was read
  if (asks) look();
}

/**
 * What a frame shows; "" for nothing. A page of v1 follows its sessions by itself, so one nobody looks at must go,
 * and its steps in the browser's history with it: Back would bring it to life unseen. Only a new frame does both.
 */
function load(frame, src) {
  const old = $(frame);
  if ((old.getAttribute("src") || "") === src) return;
  const next = old.cloneNode();
  if (src) next.src = src; else next.removeAttribute("src");
  old.replaceWith(next);
}
/** The whole page as v2 or as v1. */
function setView(v1) {
  whole = v1;
  load("#v1", v1 ? "/v1/whole" : "");
  $("main").hidden = v1; $("#v1").hidden = !v1;
  for (const b of document.querySelectorAll("[data-view]")) b.setAttribute("aria-pressed", (b.dataset.view === "v1") === v1);
  show();
}

// ---------- controls ----------

function pause() {
  if (playing) pausedAt = nowS();
  playing = false;
}
/** In a narrow window the desk lies below the list. */
const look = () => innerWidth <= 760 && $("#detail").scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" });
/** Play on; a desk paused while news came takes it in first. */
function resume() {
  playing = true;
  if (news) catchUp();
}
$("#play").onclick = () => {
  if (playing && (desk.pos < desk.tl.end || atWork)) pause();
  else { if (desk.pos >= desk.tl.end && !news) desk.pos = 0; resume(); }
  show();
};
$("#live").onclick = () => { // the same desk at its end: what is still being read for it goes on
  supersede();
  if (news) catchUp();
  playing = true; desk.pos = desk.tl.end;
  show();
};
$("#scrub").oninput = e => { desk.pos = Number(e.target.value); pause(); draw(); };
$("#speed").onchange = e => { speed = Number(e.target.value); };
$("#find").oninput = () => { pastShown = PAGE; draw(); };
document.addEventListener("click", e => {
  const s = e.target.closest("[data-s]"), ev = e.target.closest("[data-e]");
  const m = e.target.closest("[data-mode]"), v = e.target.closest("[data-view]");
  if (v) setView(v.dataset.view === "v1");
  if (m) { mode = m.dataset.mode; show(); }
  if (e.target.closest("[data-more]")) { pastShown += PAGE; draw(); }
  if (s || ev) supersede();
  if (s) {
    const key = s.dataset.s, now = live?.find(x => x.key === key);
    if (!now) openPast(key);
    else { if (key !== sel) open(now, true); look(); }
  }
  if (ev) {
    desk.pos = desk.tl.evs.find(i => i.key === ev.dataset.e).v;
    resume();
    show();
  }
});
const setTheme = dark => { document.documentElement.dataset.theme = dark ? "dark" : "light"; $("#theme").textContent = dark ? "Light" : "Dark"; };
$("#theme").onclick = () => setTheme(document.documentElement.dataset.theme !== "dark");
setTheme(matchMedia("(prefers-color-scheme: dark)").matches);
addEventListener("resize", () => draw());
setInterval(draw, 1000); // "working 1:20", "silent for n min" and the clock move on their own

const es = new EventSource("/board/stream");
es.addEventListener("past", e => {
  const d = JSON.parse(e.data);
  past = d.past;
  $("#where").textContent = `${d.root}, read only`;
  show();
  if (live) followPicked();
});
es.addEventListener("live", e => {
  live = JSON.parse(e.data);
  syncLanes();
  show();
  if (past) followPicked();
});
es.addEventListener("tests", e => { queue = JSON.parse(e.data); draw(); });
es.addEventListener("reading", e => { tell("board", e.data === "true" ? "" : "Could not read the session files. Showing the last state."); });
es.onerror = () => tell("stream", "Lost the dashboard. Reconnecting…");
es.onopen = () => tell("stream", "");
