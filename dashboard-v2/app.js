// The page: a lane for each task, slips travelling between its two agents, and the picked task in full. The server sends each session as
// handoffs (relay.mjs); timeline.js turns them into a clock that plays, pauses and scrubs.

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

let live = null; // the server's sessions on the table; null until the first answer
let past = [];
let pausedAt = 0; // the real time a paused live view stands still at
let replay = null; // a past session shown alone
let tl = buildTimeline([]);
let pos = 0, playing = true, speed = 1;
let pastShown = PAGE;
let sel = null; // key of the session whose issues are listed

const follows = () => !replay && playing && pos >= tl.end - 0.01; // showing the present
const byKey = k => tl.sessions.find(s => s.key === k);
const faceFile = f => `avatars/${f}.${["claude", "codex", "you"].includes(f) ? "png" : "svg"}`;
const chipOf = a => `<span class="chip k-${a.face}">${esc(a.chip)}</span>`;
const agentName = (s, id) => (id === "you" ? "You" : id === s.caller.id ? s.caller.name : s.worker.name);

/** The model and effort a reviewer runs at; only the model may be cut. */
const runOf = s => `<span>${esc(s.model)}</span>${s.effort ? `<em class="eff e-${esc(s.effort)}">${esc(s.effort)}</em>` : ""}`;
const issuesOf = x => Object.entries(x.slips).filter(([k]) => /^\d+$/.test(k)).map(([, i]) => i);
/** "Round 3 of 5" while a later one is known, and how many issues there are and settled: a fix counts once it is verified. */
function tallyOf(s, x) {
  const all = Math.max(0, ...s.events.map(e => e.r || 0)), issues = issuesOf(x);
  return [x.round ? `Round ${x.round}${all > x.round ? ` of ${all}` : ""}` : "", issues.length ? `${count(issues.length, "issue")}, ${issues.filter(i => fateOf(i).settled).length} settled` : ""];
}

// ---------- the list: a lane for each task ----------

const lanes = new Map(); // session key → its element
const slipFace = (id, tone, extra = "") => `<span class="slip t-${tone}${extra}">${/^\d+$/.test(id) ? id : ic(tone === "blocked" ? "ask" : tone === "ok" ? "approve" : "doc")}</span>`;
const ease = p => (p < .5 ? 2 * p * p : 1 - (2 - 2 * p) ** 2 / 2);
const lasted = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const openIssues = x => issuesOf(x).filter(i => !i.closed).length;
/** The slips on an agent's desk. One just settled shows its stamp for a moment, then leaves; results stay with you. */
const heldBy = (x, id, keep = false) => Object.entries(x.slips).filter(([k, i]) => i.holder === id && k !== "M" && (keep || !i.closed || pos - i.closed < 1.8));
const slipOf = ([k, i]) => slipFace(k, i.tone, i.closed ? " stamp" : "");

const faceOf = a => `<span class="mug"><img src="${faceFile(a.face)}" alt=""${a.twin ? ' class="twin"' : ""}>${chipOf(a)}</span>`;
function syncLanes() {
  for (const [k, el] of lanes) if (!byKey(k)) { el.remove(); lanes.delete(k); }
  for (const s of tl.sessions) {
    let el = lanes.get(s.key);
    if (!el) {
      el = document.createElement("li");
      el.innerHTML = `<button type="button" class="lane" data-s="${esc(s.key)}">
        <span class="what"><b></b><small></small></span>
        <span class="road"><i class="wire"></i><span class="pal l">${faceOf(s.caller)}</span><span class="pal r"><i class="halo"></i>${faceOf(s.worker)}</span><span class="hold l"></span><span class="hold r"></span><span class="fly"></span></span>
        <span class="tally"><b></b><small></small></span><span class="now"><b></b><small></small></span></button>`;
      lanes.set(s.key, el);
    }
  }
  tl.sessions.forEach((s, n) => { const el = lanes.get(s.key); if ($("#lanes").children[n] !== el) $("#lanes").insertBefore(el, $("#lanes").children[n] || null); });
}

/** What is going on in a task at real time t: who is lit, one line of it, and the latest detail. */
function status(s, x, t, edge) {
  const open = openIssues(x);
  if (x.end) return { look: "end", text: x.slips.Q?.tone === "blocked" ? "Waiting for your decision" : x.end, sub: "" };
  if (!x.turn) return { look: "", text: "Not started", sub: "" };
  if (x.stopped) return { look: "stop", text: "Stopped, can be resumed", sub: "" };
  if (x.turn === s.worker.id) {
    const act = s.acts.findLast(a => a[0] <= t && a[0] >= x.sentAt);
    return { look: "r", text: `${s.worker.name} working ${lasted(Math.max(0, t - x.sentAt))}`, sub: act ? `${ic(act[2])}<span>${esc(act[1])}</span>` : "" };
  }
  if (s.warn && edge) return { look: "late", text: `${s.caller.name} silent for ${Math.round((t - s.since) / 60)} min`, sub: open ? `${count(open, "issue")} to answer` : "" };
  return { look: "l", text: open ? `${s.caller.name} answering ${count(open, "issue")}` : `${s.caller.name} reading the answer`, sub: "" };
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

function drawLanes(st, t, edge) {
  // slips shown beside an agent: what fits between the two heads, a "+3" for the rest
  const road = lanes.get(tl.sessions[0]?.key)?.querySelector(".road").clientWidth || 0, fit = Math.max(0, Math.min(5, Math.floor((road - 130) / 40)));
  for (const s of tl.sessions) {
    const el = lanes.get(s.key), x = st.sessions[s.key], now = status(s, x, t, edge);
    const cls = `task ${now.look}${s.key === sel ? " open" : ""}${x.end ? (s.good ? " good" : " over") : ""}`;
    if (el.className !== cls) el.className = cls;
    el.firstElementChild.setAttribute("aria-pressed", s.key === sel);
    put(el.querySelector(".what b"), esc(s.title));
    put(el.querySelector(".what small"), `<span>${esc(s.wsName)}, ${esc(s.skill)}, </span>${runOf(s)}`);
    const [round, issues] = tallyOf(s, x);
    put(el.querySelector(".tally b"), round); put(el.querySelector(".tally small"), issues);
    put(el.querySelector(".now b"), esc(now.text));
    put(el.querySelector(".now small"), now.sub);
    for (const [side, id] of [["l", s.caller.id], ["r", s.worker.id]]) {
      const held = heldBy(x, id).filter(([k]) => k !== "Q");
      put(el.querySelector(`.hold.${side}`), held.slice(0, fit).map(slipOf).join("") + (held.length > fit ? `<em>+${held.length - fit}</em>` : ""));
    }
    const fl = still ? [] : st.flights.filter(f => f.s === s.key && !f.wait && f.id !== "Q"), box = el.querySelector(".fly");
    put(box, fl.map(f => slipFace(f.id, f.tone)).join(""));
    fl.forEach((f, n) => { const at = f.from === s.worker.id ? 1 - ease(f.p) : ease(f.p); box.children[n].style.left = `calc(30px + (100% - 60px) * ${at})`; });
  }
}

// ---------- the picked task: on the table, or as the shipped dashboard shows it ----------

const mat = $("#mat"), SAY = 4.2, LOG_LINES = 3;
let whole = false; // the page shows v1, not the table
let mode = "table"; // or "thread": the shipped dashboard's session page
let seats = new Map(); // agent id → { x, y, el }; the three of the picked task
let seated = null; // the task they sit for
let placed = ""; // the window and table widths they were placed in
const widths = () => `${innerWidth} ${mat.clientWidth}`; // both: past the phone width the table can stay as wide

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
  const w = mat.clientWidth, small = innerWidth <= 760;
  mat.style.setProperty("--room", `${small ? w - 16 : Math.min(320, Math.round(w * .38) - 50)}px`); // for the reviewer's log: at its right, on a phone under all three
  const spots = small ? [[60, 40], [w / 2, 40], [w - 60, 40]] : [[Math.max(w * .07, 105), 98], [w * .34, 98], [w * .62, 98]];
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
  const x = st.sessions[s.key], fit = innerWidth <= 760 ? 3 : 6; // slips a desk has room for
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
    const held = heldBy(x, id, id === "you");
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

function drawDetail(st, t, edge) {
  const s = byKey(sel), thread = Boolean(s) && mode === "thread";
  $("#detail").hidden = !s;
  $("#v-table").hidden = thread; $("#v-thread").hidden = !thread;
  for (const b of document.querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed", b.dataset.mode === mode);
  load("#v-thread", thread && !whole ? `/v1/#/s/${encodeURIComponent(s.ws)}/${encodeURIComponent(s.id)}` : "");
  if (!s) { seated = null; return; }
  if (seated !== s.key && !thread) seat(s);
  if (thread || whole) return;
  if (placed !== widths()) place(); // sized while it was hidden, or the window changed
  drawTable(s, st, t, edge);
}

/** The picked task's title, issues and handoffs. */
function drawFacts(st) {
  const s = byKey(sel), x = s && st.sessions[sel];
  if (!s) return;
  $("#h-title").textContent = $("#h-title").title = s.title;
  put($("#h-meta"), `<span>${tallyOf(s, x)[0] || "Not started"}, </span>${runOf(s)}`); // its row in the list says where it is
  const words = Object.entries(Object.groupBy(issuesOf(x), i => fateOf(i).word)).map(([w, l]) => `<span class="c-${l[0].tone}">${l.length} ${esc(w)}</span>`).join(", ");
  const all = Object.keys(s.items).filter(id => x.slips[id]);
  const ids = all.some(id => id !== "T") ? all.filter(id => id !== "T") : all;
  ids.sort((a, b) => fateOf(x.slips[a]).settled - fateOf(x.slips[b]).settled || a - b); // open ones first
  put($("#rows"), ids.length ? `<div class="row head"><span>${ids[0] === "T" ? "Task" : `<b>${tallyOf(s, x)[1]}</b>: ${words}`}</span><span class="track">${chipOf(s.caller)}${chipOf(s.worker)}</span><span class="stt">State</span></div>${ids.map(id => {
    const it = s.items[id], y = x.slips[id], word = id === "T" ? y.word : fateOf(y).word, was = y.trail.slice(0, y.trail.lastIndexOf(word)).slice(-2);
    return `<div class="row"><div><div class="ti">${esc(it.title)}</div><div class="wh${id === "T" ? " words" : ""}" title="${esc(it.where)}">${it.severity ? `<span class="sev">${esc(it.severity)}</span> ` : ""}${esc(it.where)}</div></div>
      <div class="track">${slipFace(id, y.tone).replace("<span ", `<span data-id="${id}" `)}</div>
      <div class="stt c-${y.tone}">${esc(word)}${was.length ? `<small>was ${esc(was.join(", "))}</small>` : ""}</div></div>`;
  }).join("")}` : '<div class="empty">Not handed over yet.</div>');

  put($("#feed"), tl.evs.slice(0, st.last + 1).filter(e => e.s === sel).reverse().map(e => `<button type="button" class="ev" data-e="${esc(e.key)}"><time title="${esc(clockText(e.t))}">${esc(clockText(e.t).slice(-5))}</time><span><b>${esc(agentName(s, e.from))}</b> ${esc(e.text)}${e.say ? `<small>${esc(e.say)}</small>` : ""}</span></button>`).join("") || '<div class="empty">Nothing handed over yet.</div>');
}

function drawLists(st) {
  drawFacts(st);
  const q = $("#find").value.trim().toLowerCase();
  const found = q ? past.filter(s => `${s.title} ${s.wsName} ${s.skill} ${s.id}`.toLowerCase().includes(q)) : past;
  $("#s-count").textContent = replay ? "replay" : live ? `${live.filter(s => !s.over).length} in progress${live.some(s => s.over) ? `, ${live.filter(s => s.over).length} just ended` : ""}` : "";
  $("#p-count").textContent = q ? `${found.length} found` : `${past.length}, click to replay`;
  put($("#past"), (found.length ? '<div class="oldhead"><span>Who</span><span>Task</span><span>Result</span><span>Rounds, issues</span><span>Model, effort</span><span class="ws">Folder</span><time>When</time></div>' : "") + found.slice(0, pastShown).map(s => `<button type="button" class="old" data-s="${esc(s.key)}" title="${esc(`${s.title}\n${s.wsName}, ${s.model}${s.effort ? `, ${s.effort}` : ""}${s.issues ? `\nIssues ${s.outcome}` : ""}`)}"><span class="duo">${chipOf(s.caller)}➜${chipOf(s.worker)}</span><b>${esc(s.title)}</b><span class="${s.good ? "done" : "turn"}">${esc(s.label)}</span><span class="sum">${count(s.rounds, "round")}${s.issues ? `, ${count(s.issues, "issue")}` : ""}</span><span class="run">${runOf(s)}</span><span class="ws">${esc(s.wsName)}</span><time>${esc(clockText(s.at))}</time></button>`).join("")
    + (found.length > pastShown ? `<button type="button" class="btn more" data-more>Show ${Math.min(PAGE, found.length - pastShown)} older</button>` : ""));
}

let drawn = "";
function draw() {
  const st = stateAt(tl, pos);
  // half-second steps: squeezed waits would flash an agent's activity too fast to read
  // after the last live handoff it is now, also while its slips are still landing
  const edge = !replay && tl.evs.length > 0 && st.last === tl.evs.length - 1;
  const present = playing ? nowS() : pausedAt;
  const t = edge ? present : realAt(tl, Math.floor(pos * 2) / 2);
  $("#scrub").max = tl.end; $("#scrub").value = pos;
  $("#clock").textContent = tl.evs.length ? clockText(edge ? present : realAt(tl, pos)) : "";
  const key = `${sel}|${pastShown}|${st.last}|${st.flights.map(f => f.key + f.wait).join()}|${$("#find").value}`;
  if (key !== drawn) { drawn = key; drawLists(st); }
  drawLanes(st, t, edge);
  drawDetail(st, t, edge);

  document.body.classList.toggle("paused", !playing);
  const over = pos >= tl.end;
  put($("#play"), playing && !(replay && over) ? `${ic("pause")}Pause` : `${ic("ready")}${over ? "Replay" : "Play"}`);
  $("#play").disabled = $("#scrub").disabled = !tl.evs.length;
  $("#live").hidden = !replay && (follows() || !tl.evs.length || !(live || []).length);
  $("#live").textContent = replay && !(live || []).length ? "Close replay" : "Back to live";
  $("#note").hidden = Boolean(tl.sessions.length);
  if (live && !tl.sessions.length) put($("#note"), past.length ? `<span>No review is running right now.</span><button class="btn" type="button" data-s="${esc(past[0].key)}">${ic("ready")}Replay the latest one</button>` : "<span>No reviews found in this folder. Start one, or run this page with --root on the folder that holds your projects.</span>");
}

// ---------- the clock ----------

let before = 0, frame = 0;
function tick(ts) {
  frame = 0;
  // a frame's timestamp can be a hair older than the click that started it
  pos = Math.min(tl.end, pos + Math.max(0, Math.min(.1, (ts - before) / 1000)) * speed);
  before = ts;
  draw();
  run();
}
function run() {
  if (!playing || pos >= tl.end || frame) return;
  before = performance.now();
  frame = requestAnimationFrame(tick);
}
const show = () => { drawn = ""; draw(); run(); };

/** The table's sessions as they are now: the picked one always has a place. */
function setTable(sessions) {
  if (!sessions.some(s => s.key === sel)) sel = null;
  // open tasks first, the newest on top; a task keeps its place while it runs
  const kept = [...sessions].sort((a, b) => a.over - b.over || (b.events[0]?.t || 0) - (a.events[0]?.t || 0));
  tl = buildTimeline(kept, k => batches.get(k) || 0);
  syncLanes();
}

const batches = new Map(); // event key → the update that brought it (0: known when the live view opened)
let batch = 0;
let stale = false; // data came while the page was paused

/** New data for the live table: what the page has not shown yet plays now, after everything it has. */
function liveChanged() {
  stale = false;
  const first = !setTable.live, old = tl, wasEnd = pos >= old.end - .01;
  const here = old.evs.findLast(e => e.v <= pos), had = new Set(old.sessions.map(s => s.key));
  if (first) { batches.clear(); batch = 0; } else batch++;
  for (const s of live) s.events.forEach((e, i) => {
    const key = `${s.key}#${i}`;
    // a session that joins with a past of its own does not replay it, only its latest handoff
    if (!batches.has(key)) batches.set(key, had.has(s.key) || i === s.events.length - 1 ? batch : 0);
  });
  setTable.live = true;
  setTable(live);
  const next = first ? null : tl.evs.find(e => batches.get(e.key) === batch);
  const mark = here && tl.evs.find(e => e.key === here.key);
  if (first || (wasEnd && !next)) pos = tl.end;
  else if (wasEnd) pos = Math.max(0, next.v - .05);
  else if (!here) pos = Math.min(pos, tl.end); // a replay that has not reached its first handoff
  else if (!mark) pos = tl.end; // its session left the table
  else pos = Math.min(tl.end, next ? next.v : tl.end, mark.v + pos - here.v); // not into what just came
}

function goLive() {
  supersede();
  replay = null; setTable.live = false; playing = true;
  liveChanged();
  show();
}

// what is wrong, each until its own cause is gone; the most serious one shows
const trouble = { stream: "", board: "", replay: "" };
function tell(what, text) {
  trouble[what] = text;
  $("#status").textContent = trouble.stream || trouble.board || trouble.replay;
}

let asked = 0; // only the last session asked for is shown
/** The person moved on: a replay still loading must not take the table, and one that failed is old news. */
function supersede() {
  asked++;
  tell("replay", "");
}
async function openPast(key) {
  const s = past.find(p => p.key === key);
  const mine = ++asked;
  const got = await fetch(`/board/session?ws=${encodeURIComponent(s.ws)}&id=${encodeURIComponent(s.id)}`).then(r => (r.ok ? r.json() : null)).catch(() => null);
  if (mine !== asked) return;
  if (!got) { tell("replay", `Could not open "${s.title}". Its files may be gone, or the dashboard has stopped.`); return; }
  tell("replay", "");
  replay = got;
  sel = replay.key; setTable([replay]);
  pos = still ? tl.end : 0; playing = !still;
  show();
  scrollTo({ top: 0 });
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
  cancelAnimationFrame(frame); // a frame already asked for would still move on
  frame = 0;
}
/** The picked task may lie below the window's edge. */
const look = () => sel && $(mode === "thread" ? "#v-thread" : "#mat").scrollIntoView({ block: "nearest", behavior: still ? "auto" : "smooth" });
/** Play on; a page paused while data came takes it in first. */
function resume() {
  playing = true;
  if (!replay && stale) liveChanged();
}
$("#play").onclick = () => {
  if (playing && (pos < tl.end || !replay)) pause();
  else { if (pos >= tl.end && (replay || !stale)) pos = 0; resume(); }
  show();
};
$("#live").onclick = goLive;
$("#scrub").oninput = e => { pos = Number(e.target.value); pause(); draw(); };
$("#speed").onchange = e => { speed = Number(e.target.value); };
$("#find").oninput = () => { pastShown = PAGE; draw(); };
document.addEventListener("click", e => {
  const s = e.target.closest("[data-s]"), ev = e.target.closest("[data-e]");
  const m = e.target.closest("[data-mode]"), v = e.target.closest("[data-view]");
  if (v) setView(v.dataset.view === "v1");
  if (m) { mode = m.dataset.mode; show(); look(); }
  if (e.target.closest("[data-more]")) { pastShown += PAGE; draw(); }
  if (s || ev) supersede();
  if (s) {
    const key = s.dataset.s;
    if (byKey(key)) { sel = sel === key ? null : key; show(); look(); }
    else if ((live || []).some(x => x.key === key)) { sel = key; goLive(); }
    else openPast(key);
  }
  if (ev) {
    const x = tl.evs.find(i => i.key === ev.dataset.e);
    sel = x.s; pos = x.v;
    resume();
    show();
  }
});
const setTheme = dark => { document.documentElement.dataset.theme = dark ? "dark" : "light"; $("#theme").textContent = dark ? "Light" : "Dark"; };
$("#theme").onclick = () => setTheme(document.documentElement.dataset.theme !== "dark");
setTheme(matchMedia("(prefers-color-scheme: dark)").matches);
addEventListener("resize", () => draw());
setInterval(() => { if (follows()) draw(); }, 1000); // "silent for n min" and the clock move on their own

const es = new EventSource("/board/stream");
es.addEventListener("past", e => {
  const d = JSON.parse(e.data);
  past = d.past;
  $("#where").textContent = `${d.root}, read only`;
  if (live) { if (!tl.sessions.length) setTable([]); show(); }
});
es.addEventListener("live", e => {
  live = JSON.parse(e.data);
  if (!replay && !tl.evs.length) playing = true; // an empty table has nothing to hold still
  // paused means a still picture: new handoffs wait for Play or Back to live
  if (!replay && !playing && setTable.live) stale = true;
  else if (!replay) liveChanged();
  show();
});
es.addEventListener("reading", e => { tell("board", e.data === "true" ? "" : "Could not read the session files. Showing the last state."); });
es.onerror = () => tell("stream", "Lost the dashboard. Reconnecting…");
es.onopen = () => tell("stream", "");
