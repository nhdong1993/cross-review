// The dashboard page: hash routes, the Sessions view (live "In progress" and filtered
// History), the session page (status, steps, conversation, issues, live activity), the Plans
// view and a plan's page (progress and the plan itself), Settings and the header. Each view has
// at most one stream open; clocks tick here, against the server's clock.

import { ic } from "./icons.js";
import { esc, renderField, renderInline, renderMarkdown } from "./markdown.js";
import { PAGE, applyPage, groupReads, mergeActivity, newFeed, onSnapshot, visible } from "./feed.js";
import { OTHER, REVIEWERS, SKILLS, effectiveReviewer, effortOptions, hasNoEfforts, inheritedValue, mergeForm, modelOptions, resolveHere, saveBanner } from "./settings.js";

const $ = sel => document.querySelector(sel);
/** Escaped text with `code` spans, as titles quote file names that way. */
const inline = s => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");
const clock = s => {
  s = Math.max(0, Math.floor(s));
  return s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const st = (kind, label) => `<span class="st ${esc(kind)}">${ic(kind)}${esc(label)}</span>`;
const skillIc = skill => `<span class="skill" title="${esc(skill)}">${ic(skill)}</span>`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

let data = null;
let stream = null; // this tab's one EventSource
let streamUrl = null;
let view = null; // the open session page
let pv = null; // the open plan page
let skew = 0; // server clock minus this clock, in seconds
const nowS = () => Date.now() / 1000 + skew;

// ---------- routes ----------

export function parseRoute(hash) {
  const parts = String(hash || "").replace(/^#\/?/, "").split("/");
  if (parts.length === 1 && parts[0] === "") return { view: "sessions" };
  if (parts[0] === "s" && (parts.length === 3 || (parts.length === 4 && /^ISSUE-\d+$/.test(parts[3]))) && parts[1] && parts[2]) {
    try {
      return { view: "detail", ws: decodeURIComponent(parts[1]), id: parts[2], issue: parts[3] || null };
    } catch {
      return null;
    }
  }
  if (parts[0] === "plans" && parts.length === 1) return { view: "plans" };
  if (parts[0] === "tests" && parts.length === 1) return { view: "tests" };
  if (parts[0] === "p") {
    // a plan: #/p/<ws>/<file>, or its Plan tab with /plan; anything else under p goes to the list
    if ((parts.length === 3 || (parts.length === 4 && parts[3] === "plan")) && parts[1] && parts[2]) {
      try {
        return { view: "plan", ws: decodeURIComponent(parts[1]), file: decodeURIComponent(parts[2]), tab: parts[3] === "plan" ? "doc" : "progress" };
      } catch {}
    }
    return { view: "plans", redirect: true };
  }
  if (parts[0] === "settings" && parts.length <= 2) {
    try {
      return { view: "settings", ws: parts[1] ? decodeURIComponent(parts[1]) : null };
    } catch {
      return null;
    }
  }
  return null;
}

export const sessionHref = (ws, id) => `#/s/${encodeURIComponent(ws)}/${id}`;
export const planHref = (ws, file, tab = "progress") => `#/p/${encodeURIComponent(ws)}/${encodeURIComponent(file)}${tab === "doc" ? "/plan" : ""}`;

function route() {
  const r = parseRoute(location.hash);
  if (!r) {
    location.replace("#/");
    return;
  }
  if (r.redirect) {
    location.replace("#/plans");
    return;
  }
  const same = r.view === "detail" && view && view.ws === r.ws && view.id === r.id;
  document.querySelectorAll(".view").forEach(v => v.classList.toggle("on", v.id === r.view));
  // a session's page lights the Sessions tab; a plan's page the Plans tab
  const tab = r.view === "settings" ? "settings" : r.view === "tests" ? "tests" : r.view === "plans" || r.view === "plan" ? "plans" : "sessions";
  document.querySelectorAll(".top nav a").forEach(a => a.classList.toggle("on", a.dataset.nav === tab));
  // a plan page left for any other page, a session's included, stops following its plan
  if (r.view !== "plan") pv = null;
  if (r.view === "detail") {
    if (same) {
      if (r.issue) flashIssue(r.issue.slice(6));
      return;
    }
    window.scrollTo(0, 0);
    return openDetail(r);
  }
  view = null;
  // the list stream feeds Sessions, Plans and a plan's page
  const list = () => connect("/api/stream?view=list", { sessions: e => apply(JSON.parse(e.data)) });
  if (r.view === "plan") {
    list();
    return openPlan(r);
  }
  window.scrollTo(0, 0);
  if (r.view === "sessions") {
    // the page size depends on the visible layout
    if (data) renderHistory();
    list();
  } else if (r.view === "plans") {
    if (data) renderPlans();
    list();
  } else if (r.view === "tests") {
    if (data) renderTests();
    list();
  }
  else connect(null);
  if (r.view === "settings") openSettings(r);
}

/** Open `url` as the tab's stream, closing the one before; null closes it. */
function connect(url, handlers = {}) {
  if (url && url === streamUrl) return;
  if (stream) stream.close();
  stream = null;
  streamUrl = url;
  if (!url) return;
  stream = new EventSource(url);
  for (const [name, fn] of Object.entries(handlers)) stream.addEventListener(name, fn);
}

const getJson = async url => {
  try {
    const res = await fetch(url);
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
};

// ---------- header ----------

// ---------- updates ----------

let update = null; // /api/update: { current, latest, available, checked_at, error, checking, auto }

/** Load the update answer; `wait` waits for a check in flight (one the server started at launch or on a save). */
async function loadUpdate(wait = false) {
  const u = await getJson(wait ? "/api/update?wait=1" : "/api/update");
  if (!u) return;
  update = u;
  renderUpdate();
  if (u.checking && !wait) loadUpdate(true);
}

/** The footer's Update link and Settings' line about the last check. */
function renderUpdate() {
  const u = update;
  const link = $("#update-link");
  link.textContent = u && u.available ? `Update available: ${u.latest}` : "Update";
  link.classList.toggle("new", Boolean(u && u.available));
  link.title = u && u.available ? `Version ${u.latest} is out; you have ${u.current}. Run npx @tlelabs/cross-review@latest to update.` : "";
  const help = $("#update-help");
  $("#check-update").disabled = Boolean(u && u.checking);
  if (!u) help.textContent = "";
  else if (u.checking) help.textContent = "Checking…";
  else if (u.error) help.textContent = `You have ${u.current}. The last check failed${u.checked_at ? ` ${ago(u.checked_at)}` : ""}: ${u.error}.`;
  else if (u.available) help.textContent = `Version ${u.latest} is out; you have ${u.current}. Run npx @tlelabs/cross-review@latest to update.`;
  else if (u.latest) help.textContent = `You have the latest version, ${u.current} (checked ${ago(u.checked_at)}).`;
  else help.textContent = `You have ${u.current}. Not checked yet.`;
}

function renderWhere() {
  const n = data.workspaces.length;
  const where = $("#where");
  where.textContent = where.title = [
    data.rootDisplay,
    `scanned ${data.depth} levels down`,
    `${n} ${n === 1 ? "workspace" : "workspaces"}`,
  ].join(" · ");
  $("#pack").textContent = data.version || "";
}

// ---------- Sessions ----------

function when(epoch) {
  if (!epoch) return "";
  const d = new Date(epoch * 1000);
  const today = new Date(nowS() * 1000);
  const day = x => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  if (day(d) === day(today)) return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (day(d) === day(yesterday)) return "yesterday";
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === today.getFullYear() ? "" : ` ${d.getFullYear()}`}`;
}

/** The session's model, else its reviewer's default model when the page knows it. */
const modelOf = s => {
  if (s.model) return s.model;
  const label = own(REVIEWERS, s.reviewer) || s.reviewer;
  const c = own(catalogInfo, s.reviewer);
  return c && c.defaultModel ? `${modelName(c.defaultModel, c.models)} · ${label} default` : `${label} default`;
};

// Effort tag colours, low to high; a level not listed here is grey
const EFFORT_TONE = { minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max", ultra: "ultra" };

/**
 * The effort a review ran at. A recorded one (what the runner passed) is shown as is; an older
 * session's requested one only when its model has effort levels (not agy's variants), per today's list.
 */
function effortShown(reviewer, model, effort, recorded) {
  if (recorded) return effort || null;
  const c = own(catalogInfo, reviewer) || {};
  return effort && !hasNoEfforts(c.models, model || c.defaultModel) ? effort : null;
}

/** The effort as a coloured tag; "" when it does not apply. */
function effortTag(s) {
  const e = effortShown(s.reviewer, s.model, s.effort, s.effortRecorded);
  return e ? `<span class="eff ${own(EFFORT_TONE, e) || "other"}">${esc(e)}</span>` : "";
}

/** In progress: all issues so far and what the latest finished review left open (new, reopened,
 * still open after a fix, kept after a dispute); "" before the first review. */
function issuesNow(s) {
  const n = s.newIssues;
  if (!n) return "";
  if (!s.issueCount) return `No issues in round ${n.round}`;
  // a server from before `text` sends only count
  const text = n.text ?? (n.count ? `${n.count} new` : "");
  return `${s.issueCount} ${s.issueCount === 1 ? "issue" : "issues"} · ${text || "none new"} in round ${n.round}`;
}

function activeRow(s) {
  const eff = effortTag(s);
  const effort = effortShown(s.reviewer, s.model, s.effort, s.effortRecorded);
  const where = `${s.wsName} · ${s.skill} · round ${s.round}${s.state === "waiting" ? " returned" : ""} · ${modelOf(s)}`;
  const issues = issuesNow(s);
  // the warning shares the second line with the issues, so every row keeps two lines
  const line2 = [issues && esc(issues), s.warn && `<span class="warn with-i">${ic("warn")}${esc(s.warn)}</span>`].filter(Boolean).join(" · ");
  return `<tr data-go="${esc(sessionHref(s.ws, s.id))}"><td>${st(s.state, s.label)}${duo(s, " sm")}</td><td class="w-who">${duo(s)}</td>
    <td class="clip" title="${esc(`${s.title}\n${where}${effort ? ` · effort ${effort}` : ""}`)}">${skillIc(s.skill)}${inline(s.title)}<div class="line2 with-eff"><span class="ell">${esc(where)}</span>${eff}</div></td>
    <td class="soft clip" title="${esc([s.now, issues, s.warn].filter(Boolean).join("\n"))}">${esc(s.now)}${line2 ? `<div class="line2">${line2}</div>` : ""}</td>
    <td class="num mono" data-since="${Number(s.since) || 0}">${clock(nowS() - s.since)}</td></tr>`;
}

const SUMMARY_ONLY = "Showing the last saved summary. This dashboard has not found the session's details (its folder may have been removed with a worktree).";

/** An archived row: no page to open, and its model as recorded, never today's default. */
function historyRow(s) {
  const open = s.archived ? `title="${esc(SUMMARY_ONLY)}"` : `data-go="${esc(sessionHref(s.ws, s.id))}"`;
  const model = s.archived ? s.model || `${own(REVIEWERS, s.reviewer) || s.reviewer} default` : modelOf(s);
  // the effort on a line of its own keeps the Model column narrow
  const eff = effortTag(s);
  return `<tr data-row ${open}><td>${st(s.state, s.label)}${duo(s, " sm")}</td><td class="w-who">${duo(s)}</td>
    <td class="brk">${skillIc(s.skill)}${inline(s.title)}<div class="line2">${esc(`${s.wsName} · ${s.skill}${s.archived ? " · summary only" : ""}`)}</div></td>
    <td class="num">${s.rounds}</td><td class="soft">${esc(s.issues)}</td><td class="soft nw">${esc(model)}${eff ? `<div class="line2 eff-line">${eff}</div>` : ""}</td>
    <td class="num mono nw">${s.reviewerSeconds ? clock(s.reviewerSeconds) : "—"}</td><td class="num line2 nw">${esc(when(s.endedAt || s.since || s.createdAt))}</td></tr>`;
}

const EMPTY_ACTIVE = `<tr class="empty"><td colspan="5"><div class="empty-state">Nothing in progress.</div></td></tr>`;

function renderFilters(id = "#f-ws") {
  const sel = $(id);
  const keep = sel.value;
  // History also filters by a removed worktree's archived rows; Plans only by live workspaces
  const list = id === "#f-ws" ? [...data.workspaces, ...(data.archivedWorkspaces || [])] : data.workspaces;
  sel.innerHTML = `<option value="">All workspaces</option>` +
    list.map(w => `<option value="${esc(w.ws)}" title="${esc(w.path)}">${esc(w.name)}</option>`).join("");
  sel.value = list.some(w => w.ws === keep) ? keep : "";
}

// Pages that fit the window (user decisions 2026-10-15 for History, 2026-10-16 for Plans): from
// `offset`, as many rows as fit with the pager under them, so the page does not scroll; at least
// PAGE_MIN_ROWS. Rows wrap differently, so a page is measured on the rows it shows. The forward
// link moves the offset past the rows shown; the back link measures, for the window as it is now,
// the page that ends right before the first row shown (user decision 2026-11-30), so a resize
// between turns skips nothing.
const PAGE_MIN_ROWS = 3;
const PAGE_MAX_ROWS = 100; // more rows than any window holds; bounds the rows laid out to measure

function paintPage(pg, rows, count, pager, measuring = false) {
  const shown = rows.slice(pg.offset, pg.offset + count);
  $(pg.body).innerHTML = shown.length ? shown.map(pg.row).join("") : pg.empty();
  // links without href take no keyboard focus: a button role and tabindex; a live repaint keeps the focus,
  // carried past fitPage's measuring paint (which shows every remaining row, so Older is off there)
  const box = $(pg.pager);
  const had = box.contains(document.activeElement) ? document.activeElement.getAttribute(`data-${pg.attr}`) : pg.refocus ?? null;
  const link = (dir, off, text) => `<a data-${pg.attr}="${dir}" role="button"${off ? ' class="off" aria-disabled="true"' : ' tabindex="0"'}>${text}</a>`;
  box.innerHTML = pager
    ? `${link(-1, pg.offset === 0, `‹ ${pg.back}`)}<span>${pg.offset + 1}–${pg.offset + shown.length} of ${rows.length}</span>${link(1, pg.offset + shown.length >= rows.length, `${pg.forward} ›`)}`
    : "";
  pg.refocus = measuring ? had : null;
  if (had !== null && !measuring) (box.querySelector(`a[data-${pg.attr}="${had}"]:not(.off)`) || box.querySelector("a:not(.off)"))?.focus({ preventScroll: true });
  pg.shown = shown.length;
  if (pg.painted) pg.painted();
}

function fitPage(pg, rows) {
  // a saved end belongs to the list it was measured on: a list of another length drops it for good, shown or not
  if (pg.untilOf !== rows.length) pg.until = null;
  // back link: the page ends before row `end`; the candidates are the rows before it
  const end = pg.backFrom ? Math.min(pg.backFrom, rows.length) : null;
  pg.backFrom = null;
  if (end !== null) pg.offset = Math.max(0, end - PAGE_MAX_ROWS);
  pg.offset = Math.max(0, Math.min(pg.offset, rows.length - 1));
  const left = rows.length - pg.offset;
  if (!$(pg.section).classList.contains("on")) {
    // hidden: nothing to measure; the route renders again when it shows
    if (end !== null) pg.offset = Math.max(0, end - 10);
    paintPage(pg, rows, Math.min(rows.length - pg.offset, 10), rows.length > 10);
    return;
  }
  // Lay out the candidates with the pager, then keep the rows that end above the pager's place
  paintPage(pg, rows, end !== null ? end - pg.offset : Math.min(left, PAGE_MAX_ROWS), true, true);
  const pager = $(pg.pager);
  const main = pager.closest("main");
  // the footer stays in the window too
  const foot = $(".site-foot");
  const footH = foot ? foot.getBoundingClientRect().height + (parseFloat(getComputedStyle(foot).marginTop) || 0) : 0;
  const room = pager.getBoundingClientRect().height + (parseFloat(getComputedStyle(pager).marginTop) || 0);
  const budget = window.innerHeight - (parseFloat(getComputedStyle(main).paddingBottom) || 0) - footH - room;
  const laid = [...$(pg.body).querySelectorAll("tr[data-row]")];
  // the rows on a page set its column widths, so a choice is checked on the page as painted
  const bottom = () => {
    const shown = $(pg.body).querySelectorAll("tr[data-row]");
    return shown[shown.length - 1].getBoundingClientRect().bottom + window.scrollY;
  };
  if (end !== null) {
    // from the last candidate up, as many rows as fit when the first of them starts where the page starts
    const top = laid[0].getBoundingClientRect().top + window.scrollY, last = laid[laid.length - 1].getBoundingClientRect().bottom;
    let k = 0;
    while (k < laid.length && top + last - laid[laid.length - 1 - k].getBoundingClientRect().top <= budget) k++;
    // the estimate is checked on the page itself: one row less or more
    const lowest = Math.min(PAGE_MIN_ROWS, end);
    const fits = n => {
      pg.offset = end - n;
      paintPage(pg, rows, n, true, true);
      return bottom() <= budget;
    };
    k = Math.max(lowest, k);
    while (k > lowest && !fits(k)) k--;
    while (k < end && fits(k + 1)) k++;
    // the page keeps this end through live repaints of the same list, so Older comes back to the page it left
    pg.until = end;
    pg.untilOf = rows.length;
    if (k < end) {
      pg.offset = end - k;
      paintPage(pg, rows, k, true);
      return;
    }
    // back at the newest rows: the first page, filled as usual up to that end
    pg.offset = 0;
    fitPage(pg, rows);
    return;
  }
  let fit = 0;
  for (const row of laid) {
    if (row.getBoundingClientRect().bottom + window.scrollY > budget) break;
    fit++;
  }
  // every row fits in the room the pager would take: no pager needed (user decision 2026-11-30)
  if (pg.offset === 0 && fit < left && laid.length === left && laid[left - 1].getBoundingClientRect().bottom + window.scrollY <= budget + room) fit = left;
  // a page the back link measured shows the same rows again, unless every row fits with no pager;
  // the check on the painted page below shortens it only when those rows really overflow
  const saved = pg.until > pg.offset && !(pg.offset === 0 && fit >= left);
  if (saved) fit = pg.until - pg.offset;
  // the three-row minimum never reaches past a saved end into the page Older returns to
  const lowest = Math.min(PAGE_MIN_ROWS, saved ? fit : left);
  fit = Math.max(lowest, fit);
  // everything from the first row fits: no pager
  let paged = !(pg.offset === 0 && fit >= left);
  paintPage(pg, rows, fit, paged);
  while (fit > lowest && bottom() > (paged ? budget : budget + room)) {
    fit--;
    paged = true;
    paintPage(pg, rows, fit, true);
  }
}

function turnPage(pg, dir) {
  pg.until = null;
  if (dir > 0) pg.offset += pg.shown;
  else pg.backFrom = pg.offset;
}

const hist = {
  offset: 0, section: "#sessions", body: "#history", pager: "#h-pager", attr: "hpage", back: "Newer", forward: "Older",
  row: historyRow,
  empty: () => `<tr class="empty"><td colspan="8" class="soft">${data.history.length ? "No session matches." : "No finished sessions yet."}</td></tr>`,
};

function filteredHistory() {
  const ws = $("#f-ws").value;
  const skill = $("#f-skill").value;
  const result = $("#f-result").value;
  const q = $("#f-search").value.trim().toLowerCase();
  return data.history.filter(s => (!ws || s.ws === ws) && (!skill || s.skill === skill) && (!result || s.label === result)
    && (!q || s.searchText.includes(q) || s.wsName.toLowerCase().includes(q) || s.id.includes(q)));
}

const renderHistory = () => fitPage(hist, filteredHistory());

// What agent-rules' observer measured. A missing figure is "—", never 0; memory is the physical footprint.
const DASH = "—";
const memText = mb => (mb === null || mb === undefined ? DASH : mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`);
const coresText = pct => (pct === null || pct === undefined ? DASH : `${(pct / 100).toFixed(1)} cores`);
const SHADOW_WAIT = {
  incomplete: "not enough figures yet", incumbent_unmeasured: "the running task has no measured budget",
  candidate_unmeasured: "this command has no measured budget", same_repo: "same repository as the running task",
  pressure: "memory pressure", swapout: "the machine is swapping out", cpu: "CPU", memory: "memory",
};
const ALONE_WHY = {
  no_repository: "not in a Git repository", no_arbiter: "parallel admission is off", one_slot: "one parallel slot",
  slots: "one parallel slot", observer: "no usable observer", owner_file: "its seat could not be recorded",
  listing: "could not read the test queue",
};
/** Why a waiter on the wrapper's serial path runs alone. no_repository with a repo name: inside Git, but the wrapper
 *  could not compute the repository id. */
export function aloneText(r) {
  const why = r.alone === "no_repository" && r.repo ? "repository identity unavailable" : ALONE_WHY[r.alone];
  return `runs alone${why ? `: ${why}` : ""}`;
}
const SHADOW_TITLE ="An observation only: nothing is admitted. Whether these repositories may run together is not known.";
/** The resource line of a run: what it uses (running) or what it is expected to need (waiting). */
function usageLine(r) {
  if (r.state === "running") {
    if (r.exited) return "ended";
    const u = r.usage;
    if (!u) return "";
    if (u.stale) return "figures are stale";
    const t = u.tree, p = u.peak || {};
    // a figure that could only be read in part is a lower bound, and says so
    const mem = (mb, low) => (mb === null || mb === undefined ? DASH : `${low ? "at least " : ""}${memText(mb)}`);
    return `CPU ${coresText(t ? t.cpuPct : null)} · memory ${mem(t ? t.memMb : null, t && t.memLow)} now, ${mem(p.memMb, p.memLow)} peak${u.partial ? " · partial" : ""}`;
  }
  const e = r.est;
  const need = !e ? "" : e.state === "measured" ? `≈ ${memText(e.mb)} · ${e.cores === null ? DASH : e.cores.toFixed(1)} cores · ${e.seconds === null ? DASH : clock(e.seconds)} (${e.n} runs)`
    : e.state === "overrun" ? "over its budget" : e.state === "unknown" ? DASH : "not measured yet";
  const sh = r.shadow;
  const dec = "alone" in r ? esc(aloneText(r)) : !sh ? "" : `<span title="${esc(SHADOW_TITLE)}">${esc(sh.passed ? "resource checks passed (if both repos were eligible)" : `resource checks: waiting for ${SHADOW_WAIT[sh.reason] || sh.reason}`)}</span>`;
  return [esc(need), r.stopped ? "stopped" : "", dec].filter(Boolean).join(" · ");
}

function hostStrip(t) {
  if (t.observer !== "running") return "";
  const h = t.host, v = t.vm;
  if (!h) return `<div class="strip soft">Machine figures appear while a test runs.</div>`;
  const pressure = { 1: "Normal", 2: "Warning", 4: "Critical" }[h.pressure] || DASH;
  const cell = (k, val) => `<span><b>${esc(k)}</b> ${esc(val)}</span>`;
  return `<div class="strip">${[
    cell("Memory headroom", `≈ ${memText(h.availMb)}`), cell("Pressure", pressure),
    cell("Idle cores", h.idleCores === null ? DASH : `${h.idleCores.toFixed(1)} of ${h.ncpu ?? DASH}`),
    cell("Swap-out", h.swapoutPagesS === null ? DASH : `${Math.round(h.swapoutPagesS)} pages/s`),
    v && v.n ? `<span title="All VM work on this machine, not this run"><b>VM processes</b> ${v.n} · ${esc(coresText(v.cpuPct))} · ${esc((v.memLow ? "at least " : "") + memText(v.memMb))} (all VM work, not this run)</span>` : "",
  ].join("")}</div>`;
}

/** A finished run: one cell per figure; under Run only a note when there is one, and on a phone the columns it hides. */
function testHistoryRow(h) {
  const where = h.repo ? `${h.repo} · ${h.worktree}` : h.worktree;
  const waited = h.waitS === null ? DASH : clock(h.waitS);
  const ran = h.durS === null ? DASH : clock(h.durS);
  const mem = `${h.memLow ? "at least " : ""}${memText(h.peakMemMb)}`;
  const cpu = coresText(h.peakCpuPct);
  const heads = h.heads ? `${h.headsExact ? "" : "at least "}${h.headsPassed} of ${h.headsExact ? "" : "at least "}${h.heads} waiting heads passed resource checks` : "";
  const note = [h.partial ? "partial" : "", heads].filter(Boolean).join(" · ");
  const all = [where, `waited ${waited}`, `ran ${ran}`, `peak ${mem}, ${cpu}`, note].filter(Boolean).join(" · ");
  const exit = h.exit === null ? DASH : h.exit === 0 ? "0" : `<span class="bad">${h.exit}</span>`;
  return `<tr data-row><td class="run" title="${esc(`${h.label}\n${all}`)}"><span class="nw">${esc(h.label)}</span>${note ? `<div class="line2">${esc(note)}</div>` : ""}<div class="line2 sm-only">${esc([where, `waited ${waited}`, cpu].filter(Boolean).join(" · "))}</div></td>
    <td class="soft brk sm-hide">${esc(where || DASH)}</td><td class="num mono sm-hide">${waited}</td><td class="num mono">${ran}</td><td class="num">${h.memLow ? "at least " : ""}<span class="nw">${esc(memText(h.peakMemMb))}</span></td><td class="num nw sm-hide">${esc(cpu)}</td>
    <td class="num soft">${esc(changed(h.endedAt))}</td><td class="num mono">${exit}</td></tr>`;
}

const testsPage = {
  offset: 0, section: "#tests", body: "#test-history", pager: "#t-pager", attr: "tpage", back: "Newer", forward: "Older",
  row: testHistoryRow, empty: () => "",
};

const CLS_TIP = { light: "Light by its own or its family's (repository and label) measured history: may share the machine with a run from another repository", heavy: "Heavy: runs with no other heavy or unknown run", unknown: "No light history for this command or its family (repository and label): treated as heavy" };
/** The run's class (light, heavy, unknown) and, while it runs in parallel, its seat; nothing for a value it does not know. */
const runClass = r => `${Object.hasOwn(CLS_TIP, r.cls) ? ` <span class="cls cls-${r.cls}" title="${CLS_TIP[r.cls]}">${r.cls}</span>` : ""}${r.state === "running" && [1, 2, 3, 4].includes(r.seat) ? ` <span class="seat">seat ${r.seat}</span>` : ""}`;

/** A test-slot run: Waited stops at the moment it got the slot; only the cells that still count carry data-since. */
function testRow(r) {
  const running = r.state === "running";
  const where = r.repo ? `${r.repo} · ${r.worktree}` : r.worktree;
  const step = r.step ? [r.step.program, r.step.script].filter(Boolean).join(" ") : "";
  const line2 = [where, step].filter(Boolean).join(" · ");
  const line3 = usageLine(r);
  const waited = running
    ? `<td class="num mono">${clock(Math.max(0, r.runningAt - r.queuedAt))}</td>`
    : `<td class="num mono" data-since="${Number(r.queuedAt) || 0}">${clock(nowS() - r.queuedAt)}</td>`;
  const ran = running ? `<td class="num mono" data-since="${Number(r.runningAt) || 0}">${clock(nowS() - r.runningAt)}</td>` : `<td class="num soft">—</td>`;
  return `<tr><td>${st(running ? "running" : "waiting", running ? "running" : "waiting")}</td>
    <td class="run">${esc(r.label)}${runClass(r)}${line3 ? `<div class="line2 usage">${r.state === "running" ? esc(line3) : line3}</div>` : ""}${line2 ? `<div class="line2 sm-only">${esc(line2)}</div>` : ""}</td>
    <td class="soft brk sm-hide">${esc(where)}</td><td class="soft brk sm-hide">${esc(step || DASH)}</td>${waited}${ran}</tr>`;
}

/** The Tests tab: its link shows only where test-slot is set up (run/test-slot.d), so the page is the same as
 *  before for everyone else; opened directly without it, the tab says so. */
function renderTests() {
  const t = data.tests || { available: false };
  $('.top nav a[data-nav="tests"]').hidden = t.available !== true;
  const empty = text => `<tr class="empty"><td colspan="6"><div class="empty-state">${text}</div></td></tr>`;
  $("#test-runs").innerHTML = !t.available ? empty("test-slot is not set up on this computer (no ~/.agents/run/test-slot.d).")
    : t.error ? empty("Test queue unreadable.") : t.runs.length ? t.runs.map(testRow).join("") : empty("No active (instrumented) test runs.");
  const on = t.available === true && !t.error;
  $("#test-observer").hidden = !(on && t.observer !== "running");
  $("#test-host").innerHTML = on ? hostStrip(t) : "";
  const h = !on || t.history === undefined ? [] : t.history; // null: unreadable; absent: no observer data at all
  $("#test-history-block").hidden = !(on && (h === null || h.length));
  // a live update keeps the page shown; once that page is gone, start again from the newest run
  if (!h || testsPage.offset >= h.length) testsPage.offset = testsPage.until = 0;
  if (h && h.length) fitPage(testsPage, h);
  else {
    $("#test-history").innerHTML = h === null ? `<tr class="empty"><td colspan="8"><div class="empty-state">Run history unreadable (${DASH}).</div></td></tr>` : "";
    $("#t-pager").innerHTML = "";
  }
}

function renderSessions() {
  $("#active").innerHTML = data.active.length ? data.active.map(activeRow).join("") : EMPTY_ACTIVE;
  renderTests();
  renderFilters();
  renderHistory();
}

function tickClocks() {
  const t = nowS();
  document.querySelectorAll("[data-since]").forEach(el => { el.textContent = clock(t - Number(el.dataset.since)); });
}

// ---------- Plans ----------

const PLAN_KIND = { progress: "progress", review: "running", ready: "ready", draft: "draft", done: "done", doc: "doc" };
const SESSION_LABEL = { approve: "approved", consensus: "consensus", stalemate: "stalemate", running: "reviewer working", waiting: "agent's turn", stopped: "stopped" };
const VERDICT_LABEL = { APPROVE: ["approve", "approved"], REVISE: ["revise", "changes asked"], STALEMATE: ["stalemate", "stalemate"], CONSENSUS: ["consensus", "consensus"] };
const gitShort = tracked => (tracked === true ? "in git" : tracked === false ? "local only" : "no git");
const gitLong = tracked => (tracked === true ? "in git" : tracked === false ? "local only — git ignores it" : "not in a git repository");
/** 2026-10-14 → 14 Oct (with the year when it is not this one). */
function isoDay(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return String(iso || "");
  const year = new Date(nowS() * 1000).getFullYear();
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}${Number(m[1]) === year ? "" : ` ${m[1]}`}`;
}
function changed(epoch) {
  const s = nowS() - epoch;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return when(epoch);
}

function planLabel(p) {
  if (p.state === "progress") return `phase ${p.progress.current} of ${p.progress.phasesTotal}`;
  return { review: "in review", ready: "ready to start", draft: "draft", done: "done", doc: "document" }[p.state] || p.state;
}

function progressText(p) {
  const pr = p.progress;
  if (!pr) return "not a loop-plan file";
  if (!pr.acsMet && !pr.phasesDone) return `${pr.phasesTotal} ${pr.phasesTotal === 1 ? "phase" : "phases"} · not started`;
  return `${pr.phasesDone} of ${pr.phasesTotal} phases · ${pr.acsMet} of ${pr.acsTotal} criteria`;
}

// a phase's share is set as --p through the CSSOM after painting: the CSP blocks style attributes
const pbar = bar => `<div class="pbar">${(bar || []).map(f => (f >= 1 ? `<i class="done"></i>` : f > 0 ? `<i class="part" data-p="${Math.round(f * 100)}"></i>` : "<i></i>")).join("")}</div>`;
const setShares = root => root.querySelectorAll("i[data-p]").forEach(i => i.style.setProperty("--p", `${Number(i.dataset.p)}%`));

function reviewCell(p) {
  if (p.format !== "loop-plan") return `<span class="soft">—</span>`;
  if (p.reviewSession) return `${st("running", `round ${p.reviewSession.round}`)}<div class="line2 mono">${esc(p.reviewSession.id)}</div>`;
  const r = p.planReview || {};
  if (r.verdict === "APPROVE" && r.session) return `${st("approve", "approved")}<div class="line2 mono">${esc(r.session)}</div>`;
  if (r.verdict === "APPROVE" && r.user) return `${st("approve", "approved by you")}<div class="line2">${esc(isoDay(r.user))}</div>`;
  if (r.verdict === "REVISE") return st("revise", "changes asked");
  return `<span class="st draft">${ic("draft")}${r.verdict === "APPROVE" ? "approval without a source" : "not reviewed"}</span>`;
}

function planRow(p) {
  const sub = `${p.wsName} · ${p.file} · ${gitShort(p.tracked)}`;
  return `<tr data-row data-go="${esc(planHref(p.ws, p.file))}"><td>${st(own(PLAN_KIND, p.state) || "draft", planLabel(p))}</td>
    <td>${inline(p.title)}<div class="line2">${esc(sub)}</div></td>
    <td>${p.format === "loop-plan" ? pbar(p.bar) : `<span class="soft">—</span>`}<div class="line2">${esc(progressText(p))}</div></td>
    <td>${reviewCell(p)}</td><td class="num line2 nw">${esc(changed(p.changedAt))}</td></tr>`;
}

const plansPage = {
  offset: 0, section: "#plans", body: "#plan-list", pager: "#p-pager", attr: "ppage", back: "Previous", forward: "Next",
  row: planRow,
  empty: () => `<tr class="empty"><td colspan="5" class="soft">${data.plans.length ? "No plan matches." : "No plans yet. loop-plan writes them to .cross-review/plans/."}</td></tr>`,
  painted: () => setShares($("#plan-list")),
};

function filteredPlans() {
  const ws = $("#pf-ws").value;
  const state = $("#pf-state").value;
  const q = $("#pf-search").value.trim().toLowerCase();
  return (data.plans || []).filter(p => (!ws || p.ws === ws) && (!state || p.state === state)
    && (!q || p.searchText.includes(q) || p.wsName.toLowerCase().includes(q) || p.file.toLowerCase().includes(q)));
}

function renderPlans() {
  renderFilters("#pf-ws");
  fitPage(plansPage, filteredPlans());
}

// ----- one plan -----

const phaseMet = p => p.acs.filter(a => a.met).length;
const phaseDone = p => p.acs.length > 0 && p.acs.every(a => a.met);
const words = list => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`);
const SESSION_ID = /\b[a-z]+(?:-[a-z]+)*-\d{8}-\d{3}\b/g;

/** A session id as a link when the plan's workspace has that session, else as text. */
function sessionRef(d, id) {
  return d.sessions && d.sessions.some(x => x.id === id)
    ? `<a class="mono" href="${esc(sessionHref(d.ws, id))}">${esc(id)}</a>` : `<span class="mono">${esc(id)}</span>`;
}

/** Inline markdown with session ids linked (outside tags only). */
const withSessions = (d, text) => renderInline(text).split(/(<[^>]+>)/)
  .map(part => (part.startsWith("<") ? part : part.replace(SESSION_ID, id => sessionRef(d, id)))).join("");

function planStatus(d) {
  const ph = d.phases;
  const pr = d.progress;
  if (d.state === "progress") {
    const p = ph.find(x => x.n === pr.current) || ph[0];
    const done = ph.filter(phaseDone).map(x => x.n);
    const before = !done.length ? "No phase is done yet." : done.length === 1 ? `Phase ${done[0]} is done.` : `Phases ${words(done)} are done.`;
    return { kind: "progress", what: esc(`Phase ${p.n} of ${ph.length} — ${p.name}: ${phaseMet(p)} of ${p.acs.length} criteria met.`),
      next: esc(before + (p.checkpoint ? " A review-impl checkpoint follows this phase." : "")) };
  }
  if (d.state === "done") return { kind: "done", what: esc(`Done: all ${ph.length} phases and ${pr.acsTotal} criteria met.`), next: "loop-implement finished every phase." };
  if (d.state === "review") {
    const rs = d.reviewSession;
    return { kind: "running", what: "In review: the plan is not approved yet.",
      next: `review-plan is in round ${Number(rs.round)}; ${sessionRef(d, rs.id)}. loop-implement starts once the plan is approved.` };
  }
  if (d.state === "ready") return { kind: "ready", what: "Ready to start: the plan is approved.", next: "loop-implement starts at the first phase." };
  return { kind: "draft", what: "Draft: the plan is not approved yet.",
    next: d.planReview && d.planReview.verdict === "REVISE"
      ? "The last plan review asked for changes. Run review-plan again, or approve the plan yourself."
      : "Run review-plan, or approve the plan yourself. loop-implement starts once the plan is approved." };
}

function checkpointText(d, p) {
  if (!p.checkpoint) return "No checkpoint: covered by the next one";
  if (!phaseDone(p)) return "Checkpoint: review-impl after this phase";
  const ids = d.log.filter(e => e.phase === p.n).flatMap(e => e.sessions).filter(id => id.startsWith("review-impl-"));
  const id = ids[ids.length - 1];
  const s = id && d.sessions.find(x => x.id === id);
  if (!s) return id ? `Checkpoint: review-impl · ${sessionRef(d, id)}` : "Checkpoint: review-impl";
  const label = own(SESSION_LABEL, s.state) || s.state;
  // the last verdict, unless the state says it already or a new round is under way
  const verdict = s.state !== "running" && own(VERDICT_LABEL, s.verdict);
  const result = verdict && verdict[1] !== label ? ` · ${st(verdict[0], verdict[1])}` : "";
  return `Checkpoint: review-impl · ${st(s.state, label)}${result} · ${sessionRef(d, id)}`;
}

function depsText(p) {
  const dep = String(p.dependencies || "").trim().replace(/\.$/, "");
  if (!dep || /^none$/i.test(dep)) return "No dependencies";
  return `Depends on ${renderInline(dep.replace(/^./, c => c.toLowerCase()))}`;
}

function planReviewFact(d) {
  if (d.state === "review" && d.reviewSession) return `${st("running", `round ${Number(d.reviewSession.round)}`)} · ${sessionRef(d, d.reviewSession.id)}`;
  const r = d.planReview || {};
  if (r.verdict === "APPROVE" && r.session) return `<span title="${esc(r.session)}">${st("approve", "approved")}</span>`;
  if (r.verdict === "APPROVE" && r.user) return st("approve", `approved by you, ${isoDay(r.user)}`);
  if (r.verdict === "REVISE") return st("revise", "changes asked");
  return `<span class="st draft">${ic("draft")}not reviewed</span>`;
}

function logHtml(d) {
  // newest first: by date, then later lines first; lines without a date last
  const entries = d.log.map((e, i) => ({ e, i }))
    .sort((a, b) => Number(Boolean(b.e.date)) - Number(Boolean(a.e.date)) || (b.e.date || "").localeCompare(a.e.date || "") || b.i - a.i);
  if (!entries.length) return `<div class="sub">Nothing yet: loop-implement writes a line per finished phase.</div>`;
  return entries.map(({ e }) => {
    const label = e.kind === "decision" ? "Decision" : e.kind === "discovery" ? "Discovery" : e.kind === "phase" ? `Phase ${e.phase}` : "";
    let text = e.text.replace(/^\d{4}-\d{2}-\d{2}\s*/, "");
    if (e.kind === "decision") text = text.replace(/^Decision:\s*/, "");
    if (e.kind === "discovery") text = text.replace(/^Discovery:\s*/, "");
    if (e.kind === "phase") text = text.replace(/^Phase \d+\s*:?\s*/, "").replace(/^./, c => c.toUpperCase());
    return `<div>${e.date ? `<span class="d">${esc(isoDay(e.date))}</span>` : ""}${label ? `<span class="k ${esc(e.kind)}">${esc(label)}</span>` : ""}${text.split("\n").map(line => withSessions(d, line)).join("<br>")}</div>`;
  }).join("");
}

function renderPlanProgress(v) {
  const d = v.d;
  const pr = d.progress;
  const s = planStatus(d);
  const box = $("#p-status");
  box.className = `status ${s.kind}`;
  box.innerHTML = `<div class="what"><span>${ic(s.kind)}</span>${s.what}</div><div class="next">${s.next}</div>`;
  $("#p-steps").innerHTML = d.phases.map(p => {
    const m = phaseMet(p);
    const all = phaseDone(p);
    return `<span class="s ${all ? "done" : m ? "progress" : "todo"}" data-jump="ph${Number(p.n)}">${all ? ic("done") : ""}<b>${Number(p.n)}</b> ${renderInline(p.name)}${m && !all ? ` ${m}/${p.acs.length}` : ""}</span>`;
  }).join(`<span class="arrow">→</span>`);
  // the current phase opens when it becomes current; nothing closes on its own, and a phase the reader closed stays closed
  if (pr.current && pr.current !== v.current) {
    v.current = pr.current;
    if (!v.closed.has(pr.current)) v.opened.add(pr.current);
  }
  $("#phases").innerHTML = d.phases.map(p => {
    const m = phaseMet(p);
    const all = phaseDone(p);
    const cls = all ? "done" : m ? "progress" : "todo";
    const open = v.opened.has(p.n);
    const icon = all ? `<span class="st done">${ic("done")}</span>` : m ? `<span class="st progress">${ic("progress")}</span>` : `<span class="st draft">${ic("box")}</span>`;
    return `<div class="phase ${cls}${open ? " open" : ""}" id="ph${Number(p.n)}" data-phase="${Number(p.n)}">
      <div class="ph-head">${icon}<span class="n">Phase ${Number(p.n)}</span><span>${renderInline(p.name)}</span><span class="cnt">${m} / ${p.acs.length} criteria</span></div>
      ${p.goal ? `<div class="ph-goal">${renderInline(p.goal)}</div>` : ""}
      <ul class="acs">${p.acs.map(a => `<li${a.met ? ' class="met"' : ""}>${ic(a.met ? "boxed" : "box")}<span class="id">${esc(a.id || "")}</span><span>${renderInline(a.text)}</span></li>`).join("")}</ul>
      <div class="ph-foot">${checkpointText(d, p)}${all && p.commit.sha ? ` · commit <span class="mono">${esc(p.commit.sha)}</span>` : ""}<br>${depsText(p)} · <a data-read="d-phase-${Number(p.n)}">read phase ${Number(p.n)} in the plan</a></div></div>`;
  }).join("");
  $("#p-done").innerHTML = d.completion ? renderMarkdown(d.completion) : `<p class="sub">None listed.</p>`;
  $("#p-wsname").textContent = d.wsName;
  $("#p-review").innerHTML = planReviewFact(d);
  $("#p-phases").textContent = `${pr.phasesDone} of ${pr.phasesTotal} done`;
  $("#p-acs").textContent = `${pr.acsMet} of ${pr.acsTotal} met`;
  const cps = d.phases.filter(p => p.checkpoint).map(p => p.n);
  $("#p-cps").textContent = cps.length ? `after ${words(cps)}` : "none named";
  $("#p-git2").textContent = gitShort(d.tracked);
  $("#p-changed").textContent = changed(d.changedAt);
  $("#plog").innerHTML = logHtml(d);
}

function renderPlanDoc(d) {
  // what comes before the first H2 renders first, without an entry in the contents
  $("#doc").innerHTML = d.sections.map(sec => (sec.title == null ? renderMarkdown(sec.md)
    : `<h2 id="d-${esc(sec.id)}">${renderInline(sec.title)}</h2>${renderMarkdown(sec.md)}`)).join("");
  $("#toc").innerHTML = d.sections.filter(sec => sec.title != null)
    .map(sec => `<a${sec.phase != null ? ' class="sub"' : ""} data-toc="d-${esc(sec.id)}">${renderInline(sec.title)}</a>`).join("");
}

function setPlanTab(v, tab) {
  v.tab = tab;
  const shown = v.d && v.d.format !== "loop-plan" ? "doc" : tab;
  document.querySelectorAll("#plan .ptabs a").forEach(a => a.classList.toggle("on", a.dataset.ptab === shown));
  $("#pane-progress").classList.toggle("on", shown === "progress");
  $("#pane-doc").classList.toggle("on", shown === "doc");
}

function renderPlan(v) {
  const d = v.d;
  const isPlan = d.format === "loop-plan";
  $("#p-body").hidden = false;
  $("#p-gone").hidden = true;
  $("#plan").classList.toggle("fallback", !isPlan);
  $("#p-ws").textContent = d.wsName;
  $("#p-title").innerHTML = inline(d.title);
  $("#p-path").textContent = `.cross-review/plans/${d.file}`;
  $("#p-git").textContent = gitLong(d.tracked);
  $("#p-kind").textContent = isPlan ? `${d.progress.phasesTotal} phases · ${d.progress.acsTotal} acceptance criteria` : "markdown";
  $("#p-note").hidden = isPlan;
  $("#p-target").innerHTML = isPlan && d.target ? `Target: ${renderInline(d.target)}` : "";
  renderPlanDoc(d);
  if (isPlan) renderPlanProgress(v);
  setPlanTab(v, v.tab);
}

function openPlan(r) {
  if (pv && pv.ws === r.ws && pv.file === r.file) {
    setPlanTab(pv, r.tab);
    return;
  }
  const v = { ws: r.ws, file: r.file, tab: r.tab, d: null, sig: null, gone: false, seq: 0, opened: new Set(), closed: new Set(), current: null };
  pv = v;
  window.scrollTo(0, 0);
  $("#p-ws").textContent = r.ws;
  $("#p-title").textContent = r.file;
  for (const id of ["#p-path", "#p-git", "#p-kind", "#p-target", "#p-steps", "#phases", "#doc", "#toc", "#plog", "#p-done"]) $(id).innerHTML = "";
  $("#p-status").className = "status";
  $("#p-status").innerHTML = "";
  setPlanTab(v, r.tab);
  reloadPlan(v);
}

/** Load the plan again; the reader's tab, open phases and scroll stay. */
async function reloadPlan(v) {
  const seq = ++v.seq;
  const res = await fetch(`/api/plan?ws=${encodeURIComponent(v.ws)}&file=${encodeURIComponent(v.file)}`).catch(() => null);
  if (pv !== v || seq !== v.seq || !res) return;
  if (!res.ok) {
    if (res.status !== 404) return;
    // a plan that was never there goes back to the list; one that disappeared says so
    if (!v.d) {
      location.replace("#/plans");
      return;
    }
    v.gone = true;
    v.sig = null;
    $("#p-body").hidden = true;
    $("#p-gone").hidden = false;
    return;
  }
  const d = await res.json();
  if (pv !== v || seq !== v.seq) return;
  v.gone = false;
  if (d.sig === v.sig) return;
  const first = !v.d;
  const y = window.scrollY;
  v.sig = d.sig;
  v.d = d;
  renderPlan(v);
  if (!first) window.scrollTo(0, y);
}

/** A list payload arrived: reload the open plan when what its page shows changed. */
function followPlan() {
  if (!pv || !data) return;
  const it = (data.plans || []).find(p => p.ws === pv.ws && p.file === pv.file);
  if (it ? it.sig !== pv.sig : pv.d && !pv.gone) reloadPlan(pv);
}

const scrollToId = id => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

function onPlanClick(e) {
  const v = pv;
  if (!v) return;
  const t = e.target;
  const tab = t.closest("[data-ptab]");
  if (tab) {
    setPlanTab(v, tab.dataset.ptab);
    history.replaceState(null, "", planHref(v.ws, v.file, tab.dataset.ptab));
  }
  const head = t.closest(".ph-head");
  if (head) {
    const n = Number(head.parentElement.dataset.phase);
    const open = !head.parentElement.classList.contains("open");
    if (open) {
      v.opened.add(n);
      v.closed.delete(n);
    } else {
      v.closed.add(n);
      v.opened.delete(n);
    }
    head.parentElement.classList.toggle("open", open);
  }
  const jump = t.closest("[data-jump]");
  if (jump) scrollToId(jump.dataset.jump);
  const read = t.closest("[data-read]");
  if (read) {
    setPlanTab(v, "doc");
    history.replaceState(null, "", planHref(v.ws, v.file, "doc"));
    scrollToId(read.dataset.read);
  }
  const toc = t.closest("[data-toc]");
  if (toc) scrollToId(toc.dataset.toc);
}

// ---------- session page ----------

const AVATAR = { rv: "avatars/reviewer.png", ag: "avatars/agent.png", us: "avatars/you.png" };
const NAME = { rv: "Reviewer", ag: "Agent", us: "You" };
const REVIEWER_LETTERS = { codex: "CX", claude: "CC", agy: "AG", grok: "GK", "claude-cli": "CL" };
// MCP clients that are one of the reviewer CLIs: their letters and chip colour
const CALLER_FAMILY = { "claude-code": "claude", "codex-mcp-client": "codex", "antigravity-client": "agy" };
const CALLER_LETTERS = Object.fromEntries(Object.entries(CALLER_FAMILY).map(([name, fam]) => [name, REVIEWER_LETTERS[fam]]));
/** table[key] for the table's own keys only: names from session data can be "constructor" or "__proto__". */
const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : undefined);

/** The caller's chip: a known CLI's letters, else the first letter of its title or name, else "?". */
function callerChip(c) {
  const name = String((c && c.name) || "").trim();
  const title = String((c && c.title) || "").trim();
  if (!name && !title) return { letters: "?", fam: "none", tip: "unknown caller" };
  const fam = own(CALLER_FAMILY, name);
  return { letters: fam ? REVIEWER_LETTERS[fam] : Array.from(title || name)[0].toUpperCase(), fam: fam || "other", tip: title || name };
}
function workerChip(r) {
  const letters = own(REVIEWER_LETTERS, r);
  return { letters: letters || String(r).slice(0, 2).toUpperCase(), fam: letters ? r : "other", tip: own(REVIEWERS, r) || r };
}
const chip = (p, side = "") => `<span class="chip ${side} k-${p.fam}">${esc(p.letters)}</span>`;
/** Who called whom: `x` is a session summary or facts ({caller, reviewer, running}). */
function duo(x, extra = "") {
  const c = callerChip(x.caller);
  const w = workerChip(x.reviewer);
  const tip = esc(`${c.tip} → ${w.tip}`);
  return `<span class="duo${x.running ? " run" : ""}${extra}" role="img" title="${tip}" aria-label="${tip}">${chip(c, "c")}<span class="to" aria-hidden="true">➜</span>${chip(w, "w")}</span>`;
}

/** Letters (the image's alt and fallback) and tooltip of each side. */
function party(who, d) {
  if (who === "us") return { letters: "Y", tip: "You" };
  if (who === "rv") {
    const r = d.facts.reviewer;
    return { letters: own(REVIEWER_LETTERS, r) || r.slice(0, 2).toUpperCase(), tip: own(REVIEWERS, r) || r };
  }
  const c = d.facts.caller || {};
  return { letters: own(CALLER_LETTERS, c.name) || initial(c.title), tip: (c.title || "").trim() || "Agent" };
}

/** An agent's letter: the first character of its title, else "AG" (no title, or a blank one). */
const initial = title => String(title || "").trim().charAt(0).toUpperCase() || "AG";

/** The avatars key of each side: the user's image when one is uploaded. */
function partyKey(who, d) {
  if (who === "us") return "you";
  if (who === "rv") return `reviewer:${d.facts.reviewer}`;
  return `agent:${(d.facts.caller && normalCaller(d.facts.caller.name)) || "unknown"}`;
}

const mark = (who, d) => {
  const p = party(who, d);
  // the reviewer's or the caller's chip sits on the avatar's corner, taking no room from the header
  const badge = who === "us" ? "" : chip(who === "rv" ? workerChip(d.facts.reviewer) : callerChip(d.facts.caller));
  return `<div class="mark ${who}" title="${esc(p.tip)}"><img src="${avatarSrc(who, partyKey(who, d))}" alt="${esc(p.letters)}">${badge}</div>`;
};

const msg = (d, who, head, body, anchor) => `<div class="m ${who === "rv" ? "" : "r"} ${who === "us" ? "us" : ""}"${anchor ? ` id="${esc(anchor)}"` : ""}>
  ${mark(who, d)}<div class="bubble"><div class="who"><b>${NAME[who]}</b>${head}</div>${body}</div></div>`;

const roundLabel = n => `<div class="round-label">ROUND ${Number(n)}</div>`;

const LOCATION = /((?:[\w.-]+\/)*[\w.-]+\.[A-Za-z0-9]+:\d+(?:-\d+)?)/g;
/** Inline markdown with file:line references set in mono (outside tags only). */
const withLocations = text => renderInline(text).split(/(<[^>]+>)/)
  .map(part => (part.startsWith("<") ? part : part.replace(LOCATION, '<span class="mono">$1</span>'))).join("");

function finding(i) {
  const sev = i.severity ? `<span class="sev ${esc(i.severity)}">${esc(i.severity)}</span>` : "";
  const rows = (i.location ? `<dt>Where</dt><dd class="mono">${esc(i.location)}</dd>` : "")
    + i.rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${renderField(v)}</dd>`).join("");
  return `<div class="finding" data-issue="${Number(i.id)}"><div class="t">ISSUE-${Number(i.id)} ${renderInline(i.title)}${sev}</div>${rows ? `<dl>${rows}</dl>` : ""}</div>`;
}

function foot(x) {
  const links = [
    x.activityCount ? `<a data-past="${Number(x.round)}">activity (${Number(x.activityCount)})</a>` : "",
    x.hasPrompt ? `<a data-prompt="${Number(x.round)}">prompt sent</a>` : "",
  ].filter(Boolean);
  if (!links.length) return "";
  return `<div class="foot">${links.join(" · ")}</div><div class="past" id="past-${Number(x.round)}"></div><div class="past" id="promptbox-${Number(x.round)}"></div>`;
}

function replyBody(reply) {
  if (!reply) return "";
  if (reply.peer) {
    return reply.sections.length
      ? reply.sections.map(s => `<div class="reply-sec"><span class="k">${esc(s.name)}</span>${renderMarkdown(s.md)}</div>`).join("")
      : "<p>Replied.</p>";
  }
  const lines = [
    ...reply.fixed.map(x => `<div class="reply-line"><span class="k fixed">Fixed</span>ISSUE-${Number(x.id)} — ${withLocations(x.text)}</div>`),
    ...reply.disputed.map(x => `<div class="reply-line"><span class="k disputed">Disputed</span>ISSUE-${Number(x.id)} — ${withLocations(x.text)}</div>`),
  ];
  return lines.length ? lines.join("") : "<p>Replied without ISSUE lines.</p>";
}

/** The running round's first line: what the reviewer is looking at. */
function runningLine(d) {
  if (d.currentRound <= 1) return "Reviewing.";
  const reply = [...d.thread].reverse().find(x => x.kind === "reply");
  if (reply && reply.reply && !reply.reply.peer) {
    const ids = [...reply.reply.fixed, ...reply.reply.disputed].map(x => `ISSUE-${x.id}`);
    if (ids.length) return `Checking the reply to ${ids.join(", ")}.`;
  }
  return "Reading the agent's reply.";
}

function messageHtml(d, x) {
  if (x.kind === "ask") return msg(d, "us", "<span>asked the agent</span>", renderMarkdown(x.md));
  if (x.kind === "analysis") return msg(d, "ag", "<span>independent analysis</span>", renderMarkdown(x.md));
  if (x.kind === "reply") return msg(d, "ag", "<span>reply</span>", replyBody(x.reply), x.anchor);
  if (x.kind === "review") {
    const body = (x.reasonMd ? renderMarkdown(x.reasonMd) : "") + x.issues.map(finding).join("") + (x.rawMd ? renderMarkdown(x.rawMd) : "");
    return msg(d, "rv", `${st(x.verdict.kind, x.verdict.label)}<span>${x.secs != null ? clock(x.secs) : ""}</span>`, body + foot(x), x.anchor);
  }
  if (x.kind === "stopped") {
    const why = x.failed ? `The turn failed: <span class="mono">${esc(x.error)}.</span>` : `Stopped: ${esc(x.error)}.`;
    return msg(d, "rv", `${st("stopped", "stopped")}<span>${x.secs != null ? clock(x.secs) : ""}</span>`, `<p>${why}</p>${foot(x)}`, x.anchor);
  }
  if (x.kind === "running") {
    return msg(d, "rv", `${st("running", "working")}<span class="run-clock" data-since="${Number(x.startedAt) || 0}"></span>`,
      `${esc(runningLine(d))}<div class="acts" id="acts"></div><div class="actbar"><a id="earlier"></a><span id="act-count"></span></div>`, "s-live");
  }
  return "";
}

/**
 * The conversation in reverse, newest message on top (user decision 2026-10-15). A round is
 * the message that opened it (the user's ask, or the agent's reply) and what the reviewer
 * answered; each round's label sits above its messages, the reviewer's newest first.
 */
export function roundGroups(thread) {
  const groups = [];
  for (const x of thread) {
    const prev = groups[groups.length - 1];
    // a round opens with the ask or the agent's reply; without them (a session that kept no
    // inputs) the reviewer's next round opens it
    const nextRound = prev && prev.round != null && x.who === "rv" && x.round != null && x.round !== prev.round;
    if (x.kind === "ask" || x.kind === "reply" || !prev || nextRound) groups.push({ round: null, items: [] });
    const g = groups[groups.length - 1];
    if (g.round === null && x.round != null && x.who === "rv") g.round = x.round;
    g.items.unshift(x);
  }
  return groups.reverse();
}

function threadHtml(d) {
  return roundGroups(d.thread)
    .map(g => (g.round != null ? roundLabel(g.round) : "") + g.items.map(x => messageHtml(d, x)).join(""))
    .join("");
}

// newest issue first, like the thread's newest round first (user decision 18/11/2026)
function ledgerHtml(d) {
  return [...d.ledger].reverse().map(i => {
    const trail = [...i.trail.map(esc), ...(i.pending ? [`<b>${esc(i.pending)}</b>`] : [])].join(" <i>→</i> ");
    const sev = i.severity ? `<span class="sev ${esc(i.severity)}">${esc(i.severity)}</span>` : "";
    return `<div class="iss" data-issue-go="${Number(i.id)}"><div class="it">ISSUE-${Number(i.id)}${sev}</div>
      <div>${renderInline(i.title)}</div>${i.location ? `<div class="loc">${esc(i.location)}</div>` : ""}<div class="trail">${trail}</div></div>`;
  }).join("");
}

function started(epoch) {
  if (!epoch) return "—";
  const d = new Date(epoch * 1000);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function renderFacts(d) {
  const f = d.facts;
  const reviewer = own(REVIEWERS, f.reviewer) || f.reviewer;
  $("#f-reviewer").textContent = reviewer;
  const c = own(catalogInfo, f.reviewer) || {};
  const fallback = c.defaultModel ? `${modelName(c.defaultModel, c.models)} · ${reviewer} default` : `${reviewer} default`;
  $("#f-model").textContent = f.model ? modelName(f.model, c.models) : fallback;
  const src = f.sources && f.sources.effort ? String(f.sources.effort).split(":").join(", ") : null;
  const effort = effortShown(f.reviewer, f.model, f.effort, f.effortRecorded);
  $("#f-effort").textContent = effort ? `${effort}${src ? ` · ${src}` : ""}` : "—";
  $("#f-caller").textContent = (f.caller && f.caller.title) || "Agent";
  $("#f-duo").innerHTML = duo({ caller: f.caller, reviewer: f.reviewer });
  $("#f-time").textContent = clock(f.reviewerSeconds || 0) + (f.runningSince ? " + running" : "");
  $("#f-started").textContent = started(f.startedAt);
}

// ----- activity lines -----

function actLine(g) {
  const a = g.items[0];
  const code = s => `<span class="mono">${esc(s)}</span>`;
  if (g.kind === "read" && g.items.length > 1) return `Read ${g.items.length} files: ${g.items.map(x => code(x.what)).join(", ")}`;
  switch (g.kind) {
    case "think": return `<span class="think">Thinking: <i>${esc(a.what)}</i></span>`;
    case "test": return `Ran tests — ${a.failed ? `<span class="bad">${esc(a.result)}</span>` : esc(a.result)}`;
    case "read": return `Read ${code(a.what)}`;
    case "search": return `Searched for ${code(a.what)}`;
    case "diff": return `Looked at the change in ${code(a.what)}`;
    case "scratch": return "Worked in a scratch dir";
    case "run": return `Ran ${code(a.what)}`;
    case "tool": return `Used ${code(a.what)}`;
    case "change": return `Changed ${code(a.what)}`;
    default: return esc(a.text);
  }
}

/** Activity lines, newest first (user decision 2026-10-15); reads are folded in log order first. */
function actsHtml(items, opened, fresh) {
  return groupReads(items).reverse().map(g => {
    const key = g.items[0].key;
    const raws = g.items.map(x => x.raw).filter(Boolean);
    const cls = ["act", opened.has(key) ? "open" : "", g.items.some(x => fresh.has(x.key)) ? "new" : ""].filter(Boolean).join(" ");
    const t = g.items[0].t;
    return `<div class="${cls}" data-act="${esc(key)}" data-n="${g.items.length}"${raws.length ? " data-raw" : ""}><span class="tm">${t != null ? clock(t) : ""}</span><span class="ai">${ic(g.kind)}</span>
      <span>${actLine(g)}</span>${raws.length ? `<span class="raw">${esc(raws.map(r => `$ ${r}`).join("\n"))}</span>` : ""}</div>`;
  }).join("");
}

const earlierText = feed => {
  const left = feed.total - Math.min(feed.shown, feed.order.length);
  return left > 0 ? `show ${Math.min(PAGE, left)} earlier` : "";
};
const countText = feed => `latest ${visible(feed).length} of ${feed.total} events`;

function renderActs(v) {
  const box = $("#acts");
  if (!box || !v.feed || !v.detail || v.feed.round !== v.detail.currentRound) return;
  box.innerHTML = actsHtml(visible(v.feed), v.opened, v.fresh);
  v.fresh.clear();
  $("#earlier").textContent = earlierText(v.feed);
  $("#act-count").textContent = countText(v.feed);
}

function renderPast(v, round) {
  const box = $(`#past-${round}`);
  const p = v.past.get(round);
  if (!box) return;
  if (!p || !p.open || !p.feed) {
    box.innerHTML = "";
    return;
  }
  box.innerHTML = `<div class="acts">${actsHtml(visible(p.feed), v.opened, new Set())}</div>
    <div class="actbar"><a data-past-earlier="${round}">${earlierText(p.feed)}</a><span>${countText(p.feed)}</span></div>`;
}

function renderPrompt(v, round) {
  const box = $(`#promptbox-${round}`);
  const p = v.prompts.get(round);
  if (box) box.innerHTML = p && p.open && p.text !== null ? `<pre id="prompt-${round}">${esc(p.text)}</pre>` : "";
}

// ----- loading -----

const sessionQuery = v => `ws=${encodeURIComponent(v.ws)}&id=${encodeURIComponent(v.id)}`;

function openDetail(r) {
  const v = { ws: r.ws, id: r.id, issue: r.issue ? r.issue.slice(6) : null, detail: null, feed: null, loading: 0, buffer: [],
    opened: new Set(), fresh: new Set(), past: new Map(), prompts: new Map() };
  view = v;
  $("#d-ws").textContent = r.ws;
  $("#d-title").textContent = r.id;
  $("#d-meta").innerHTML = `<span class="mono">${esc(r.id)}</span>`;
  for (const id of ["#status", "#steps", "#thread", "#ledger"]) $(id).innerHTML = "";
  $("#status").className = "status";
  $("#issues-box").classList.remove("on");
  reloadDetail(v);
  connect(`/api/stream?view=session&${sessionQuery(v)}`, {
    sessions: e => apply(JSON.parse(e.data)), // the list too, for the tab counts
    // a session gone from disk refuses a reconnect for good: the page stays, the counts follow the list stream
    error: e => {
      if (view === v && e.target === stream && e.target.readyState === EventSource.CLOSED) connect("/api/stream?view=list", { sessions: ev => apply(JSON.parse(ev.data)) });
    },
    snapshot: e => {
      if (view !== v) return;
      const snap = JSON.parse(e.data);
      for (const action of onSnapshot(v, snap)) {
        if (action === "resetFeed") v.feed = newFeed(snap.round);
        else if (action === "reloadDetail") reloadDetail(v);
        else if (action === "fetchActivity") fetchActivity(v);
      }
    },
    activity: e => {
      if (view !== v || !v.feed) return;
      const ev = JSON.parse(e.data);
      if (v.loading) {
        v.buffer.push(ev);
        return;
      }
      if (mergeActivity(v.feed, ev) === "add") v.fresh.add(ev.key);
      renderActs(v);
    },
    session: e => {
      if (view !== v) return;
      const { round } = JSON.parse(e.data);
      reloadDetail(v);
      if (!v.feed || v.feed.round !== round) {
        v.feed = newFeed(round);
        fetchActivity(v);
      }
    },
  });
}

/** The latest `shown` items of the feed's round; live events that arrive meanwhile wait, then merge by key. */
async function fetchActivity(v) {
  const feed = v.feed;
  if (!feed) return;
  v.loading++;
  const page = await getJson(`/api/activity?${sessionQuery(v)}&round=${feed.round}&limit=${feed.shown}`);
  if (view !== v) return;
  if (page && v.feed === feed) applyPage(feed, page, { latest: true });
  for (const ev of v.buffer) mergeActivity(v.feed, ev);
  v.buffer = [];
  v.loading--;
  renderActs(v);
}

async function reloadDetail(v) {
  const res = await fetch(`/api/session?${sessionQuery(v)}`).catch(() => null);
  if (view !== v || !res) return;
  if (!res.ok) {
    $("#thread").innerHTML = `<p class="notfound">This session is not in the scanned workspaces.</p>`;
    return;
  }
  const d = await res.json();
  if (view !== v) return;
  skew = (d.serverTime || Date.now() / 1000) - Date.now() / 1000;
  // Unchanged detail (a reconnect, a second load on open): keep the page as it is, flash included
  const sig = JSON.stringify({ ...d, serverTime: 0 });
  if (sig === v.sig) return;
  v.sig = sig;
  v.detail = d;
  renderDetail(v);
}

function renderDetail(v) {
  const d = v.detail;
  $("#d-ws").textContent = d.wsName || v.ws;
  $("#d-title").innerHTML = inline(d.title);
  $("#d-meta").innerHTML = `<span>${esc(d.meta.text)}${d.meta.code ? ` <span class="mono">${esc(d.meta.code)}</span>` : ""}</span><span class="mono">${esc(d.id)}</span>`;

  const box = $("#status");
  box.className = `status ${d.status.state}`;
  const next = esc(d.status.next).replace("{clock}", `<span class="run-clock" data-since="${Number(d.roundStartedAt) || 0}"></span>`);
  box.innerHTML = `<div class="what"><span>${ic(d.status.state)}</span>${esc(d.status.what)}</div><div class="next">${next}</div>`;

  $("#steps").innerHTML = d.steps.map(s => `<span class="s${s.tone ? ` ${esc(s.tone)}` : ""}"${s.jump ? ` data-jump="${esc(s.jump)}"` : ""}>${s.strong ? `<b>${esc(s.strong)}</b> ` : ""}${esc(s.text)}</span>`)
    .join(`<span class="arrow">→</span>`);
  $("#thread").innerHTML = threadHtml(d);
  $("#ledger").innerHTML = ledgerHtml(d);
  $("#issues-box").classList.toggle("on", d.ledger.length > 0);
  renderFacts(d);

  // A reload keeps what the reader opened
  renderActs(v);
  for (const round of v.past.keys()) renderPast(v, round);
  for (const round of v.prompts.keys()) renderPrompt(v, round);
  tickClocks();
  if (v.issue) {
    flashIssue(v.issue);
    v.issue = null;
  }
}

function flashIssue(n) {
  const el = document.querySelector(`#thread .finding[data-issue="${Number(n)}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.remove("flash");
  void el.offsetWidth;
  el.classList.add("flash");
}

async function showEarlier(v, feed, round) {
  // earlier lines go below the list, so the reader's place does not move
  feed.shown += PAGE;
  if (feed.order.length < feed.shown && feed.order.length < feed.total) {
    const first = feed.byKey.get(feed.order[0]);
    const page = await getJson(`/api/activity?${sessionQuery(v)}&round=${round}&before=${first.line}&limit=${feed.shown - feed.order.length}`);
    if (view !== v) return;
    if (page) applyPage(feed, page);
  }
  if (round === (v.feed && v.feed.round) && feed === v.feed) renderActs(v); else renderPast(v, round);
}

async function togglePast(v, round) {
  const p = v.past.get(round) || { open: false, feed: null };
  v.past.set(round, p);
  p.open = !p.open;
  if (p.open && !p.feed) {
    const page = await getJson(`/api/activity?${sessionQuery(v)}&round=${round}&limit=${PAGE}`);
    if (view !== v || !page) return;
    p.feed = newFeed(round);
    applyPage(p.feed, page);
  }
  renderPast(v, round);
}

async function togglePrompt(v, round) {
  const p = v.prompts.get(round) || { open: false, text: null };
  v.prompts.set(round, p);
  p.open = !p.open;
  if (p.open && p.text === null) {
    const res = await fetch(`/api/prompt?${sessionQuery(v)}&round=${round}`).catch(() => null);
    if (view !== v) return;
    p.text = res && res.ok ? await res.text() : "The prompt file is missing.";
  }
  renderPrompt(v, round);
}

function onDetailClick(e) {
  const v = view;
  if (!v) return;
  const t = e.target;
  const jump = t.closest("[data-jump]");
  if (jump) document.getElementById(jump.dataset.jump)?.scrollIntoView({ behavior: "smooth", block: "start" });
  const issue = t.closest("[data-issue-go]");
  if (issue) {
    flashIssue(issue.dataset.issueGo);
    history.replaceState(null, "", `${sessionHref(v.ws, v.id)}/ISSUE-${Number(issue.dataset.issueGo)}`);
  }
  const act = t.closest("[data-act][data-raw]");
  if (act) {
    const key = act.dataset.act;
    if (v.opened.has(key)) v.opened.delete(key); else v.opened.add(key);
    act.classList.toggle("open", v.opened.has(key));
  }
  if (t.id === "earlier" && v.feed) showEarlier(v, v.feed, v.feed.round);
  const pastEarlier = t.closest("[data-past-earlier]");
  if (pastEarlier) {
    const round = Number(pastEarlier.dataset.pastEarlier);
    const p = v.past.get(round);
    if (p && p.feed) showEarlier(v, p.feed, round);
  }
  const past = t.closest("[data-past]");
  if (past) togglePast(v, Number(past.dataset.past));
  const prompt = t.closest("[data-prompt]");
  if (prompt) togglePrompt(v, Number(prompt.dataset.prompt));
  if (t.closest("#reveal")) {
    fetch("/api/reveal", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ws: v.ws, id: v.id }) }).catch(() => {});
  }
}

// ---------- Settings ----------

let settings = null; // /api/settings
let catalogInfo = {}; // reviewer → { models, defaultModel }: model names on session pages and the list
let avatars = { keys: [], parties: [] };
let avatarStamp = Date.now();
// target: the reviewer whose model and effort the form shows (null: the one used at this level)
const sv = { scope: "global", ws: null, draft: {}, touched: new Set(), refreshed: false, target: null };
let pendingSave = null; // saves queued or in flight (see saveSoon): the page reloads settings after them
let settingsLoad = 0; // counts openSettings calls; only the latest one applies its answer
let savesStarted = 0; // counts saves sent; a settings load that saw one start meanwhile is asked again

const ALL_PATHS = ["reviewer", "open_dashboard", "open_plans", "track_plans", "check_updates",
  ...Object.keys(REVIEWERS).flatMap(r => [`reviewers.${r}.model`, `reviewers.${r}.effort`, ...SKILLS.flatMap(s => [`reviewers.${r}.skills.${s}.model`, `reviewers.${r}.skills.${s}.effort`])])];
/** Where each reviewer's model list comes from (one without an entry lists aliases and takes any name). */
const MODEL_SOURCE = { codex: "codex debug models", agy: "agy models", grok: "grok models" };
const clone = x => JSON.parse(JSON.stringify(x || {}));
const modelName = (slug, models) => {
  const m = slug && models ? models.find(x => x.slug === slug) : null;
  return m ? m.name : slug;
};
const savedConfig = () => (sv.scope === "global" ? settings.global : settings.workspaces[sv.ws] || {});
const globalHere = () => (sv.scope === "global" ? sv.draft : settings.global);
const workspaceHere = () => (sv.scope === "workspace" ? sv.draft : null);

function ago(epoch) {
  const s = Math.max(0, Math.floor(nowS() - epoch));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.floor(m / 60);
  return `${h} hour${h === 1 ? "" : "s"} ago`;
}

function setPath(obj, p, value) {
  const keys = p.split(".");
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k] = o[k] && typeof o[k] === "object" ? o[k] : {};
  if (value === undefined || value === "") delete o[keys[keys.length - 1]]; else o[keys[keys.length - 1]] = value;
}

const optionsHtml = opts => opts.map(o => `<option value="${esc(o.value)}"${o.selected ? " selected" : ""}>${esc(o.label)}</option>`).join("");

const onSettings = () => parseRoute(location.hash)?.view === "settings";

/** Point the form at the route's level; false when the route names a workspace the page does not know. */
function pickScope(r) {
  const names = Object.keys(settings.workspaces);
  if (r.ws && !names.includes(r.ws)) return false;
  sv.scope = r.ws ? "workspace" : "global";
  sv.ws = r.ws || (sv.ws && names.includes(sv.ws) ? sv.ws : names[0] || null);
  return true;
}

const labelOf = name => own(REVIEWERS, name) || name;
/** A reviewer's entry in /api/settings (label, models, defaultModel, cli, efforts, allowCustomModel). */
const reviewerInfo = name => (settings && own(settings.reviewers, name)) || { label: labelOf(name), models: null, defaultModel: null, cli: null, efforts: null, allowCustomModel: false };
const catalogsOf = s => Object.fromEntries(Object.entries(s.reviewers || {}).map(([n, r]) => [n, { models: r.models, defaultModel: r.defaultModel }]));
/** The reviewer the form edits: the one picked under "Model and effort for", else the one used here. */
const targetReviewer = () => sv.target || effectiveReviewer({ global: globalHere(), workspace: workspaceHere() });

/** Take one reviewer's model list from /api/models. */
function applyCatalog(m) {
  if (!own(settings.reviewers, m.reviewer)) return;
  Object.assign(settings.reviewers[m.reviewer], { models: m.models, modelsFetchedAt: m.fetchedAt, modelsRefreshing: m.refreshing, defaultModel: m.defaultModel, cli: m.cli });
  catalogInfo = { ...catalogInfo, [m.reviewer]: { models: m.models, defaultModel: m.defaultModel } };
}

async function openSettings(r) {
  const load = ++settingsLoad;
  sv.target = null;
  // Settings loaded before show at once; the answer below then replaces what nobody touched
  const early = Boolean(settings && !pendingSave && pickScope(r));
  if (early) {
    resetDraft();
    renderSettings();
  }
  let s, a;
  for (;;) {
    // the count is taken before waiting, so a save started while this load waits makes it wait and ask again
    const saves = savesStarted;
    if (pendingSave) await pendingSave.catch(() => null);
    await tsChain;
    if (saves !== savesStarted) continue;
    [s, a] = await Promise.all([getJson("/api/settings"), getJson("/api/avatars")]);
    // a newer Settings page was opened meanwhile, or the user left Settings
    if (load !== settingsLoad || !onSettings()) return;
    // an answer that may predate a save made meanwhile is asked again
    if (saves === savesStarted) break;
  }
  if (!s) {
    $("#settings-error").textContent = "The settings could not be loaded.";
    return;
  }
  settings = s;
  catalogInfo = catalogsOf(s);
  if (a) avatars = a;
  if (!pickScope(r)) {
    location.replace("#/settings");
    return;
  }
  // the fields the user changed while this loaded stay as they are
  if (early && sv.touched.size) sv.draft = mergeForm(savedConfig(), sv.draft, sv.touched);
  else resetDraft();
  renderSettings();
  followCatalog(s);
}

/** A list in `s` is the one the server saved last time and it is asking that reviewer again: take the new one when it comes. */
function followCatalog(s) {
  for (const [name, r] of Object.entries(s.reviewers || {})) {
    if (!r.modelsRefreshing) continue;
    getJson(`/api/models?reviewer=${encodeURIComponent(name)}`).then(m => {
      if (!m || settings !== s) return;
      applyCatalog(m);
      if (onSettings()) renderSettings();
      redrawFacts();
    });
  }
}

/** Session pages and the History list name models from the catalogs: draw them again when one changes. */
function redrawFacts() {
  if (data) renderSessions();
  if (view && view.detail) {
    view.sig = null;
    renderDetail(view);
  }
}

function resetDraft() {
  sv.draft = clone(savedConfig());
  sv.touched = new Set();
  $("#plans-warn").textContent = "";
}

/** The model a review by `reviewer` would use here (for the effort levels and the help line). */
function effectiveModel(reviewer) {
  return resolveHere({ global: globalHere(), workspace: workspaceHere(), skill: null, key: "model", reviewer }).value || reviewerInfo(reviewer).defaultModel;
}

/**
 * The CLI line under Reviewer: version and sign-in (agy and grok report no sign-in), or the CLI
 * missing. claude-cli reports whether its Keychain item exists instead, which is not a sign-in.
 */
function cliLine(name) {
  const cli = reviewerInfo(name).cli;
  if (!cli || !cli.version) return `The ${name} CLI was not found.`;
  if (typeof cli.keychain === "boolean") return `${cli.version}, Keychain item ${cli.keychain ? "found" : "not found"}`;
  return typeof cli.loggedIn === "boolean" ? `${cli.version}, ${cli.loggedIn ? "signed in" : "not signed in"}` : cli.version;
}

function renderSettings() {
  if (!settings) return;
  const ws = sv.ws;
  const workspace = sv.scope === "workspace";
  const name = ws ? settings.names[ws] || ws : "";
  const d = sv.draft;
  document.querySelectorAll("#settings input[name=scope]").forEach(el => { el.checked = el.value === sv.scope; });
  $("#ws").innerHTML = Object.keys(settings.workspaces).map(w => `<option value="${esc(w)}"${w === ws ? " selected" : ""}>${esc(settings.names[w] || w)}</option>`).join("");
  $("#ws").disabled = !ws;
  $("#settings input[value=workspace]").disabled = !ws;
  $("#explain").innerHTML = workspace
    ? `<span class="path">${esc(settings.paths[ws])}</span><br>Used only in <b>${esc(name)}</b>. Fields left on Inherit take the global value. The file sits next to this workspace's sessions, so git ignores it.`
    : `<span class="path">${esc(settings.globalPath)}</span><br>Used by every workspace unless the workspace sets its own value. Anything you tell the agent in chat still comes first.`;
  $("#settings-error").textContent = (workspace ? own(settings.errors.workspaces, ws) : settings.errors.global) || "";

  // Defaults
  const names = settings.reviewerNames || Object.keys(settings.reviewers);
  const used = effectiveReviewer({ global: globalHere(), workspace: workspaceHere() });
  const reviewerOpts = workspace
    ? [{ value: "", label: `Inherit — ${labelOf(effectiveReviewer({ global: settings.global, workspace: null }))}`, selected: !d.reviewer }]
    : [];
  for (const n of names) reviewerOpts.push({ value: n, label: labelOf(n), selected: workspace ? d.reviewer === n : used === n });
  $("#f-reviewer-set").innerHTML = optionsHtml(reviewerOpts);
  $("#reviewer-help").textContent = cliLine(used);

  // Model and effort of the reviewer picked under "Model and effort for", saved under reviewers.<name>
  const target = targetReviewer();
  const info = reviewerInfo(target);
  const models = info.models;
  const base = `reviewers.${target}`;
  const entry = (d.reviewers && own(d.reviewers, target)) || {};
  $("#f-target").innerHTML = optionsHtml(names.map(n => ({ value: n, label: labelOf(n), selected: n === target })));
  const ownDefault = info.defaultModel ? `${info.label} default (${modelName(info.defaultModel, models)})` : `${info.label} default`;
  const inhModel = inheritedValue({ global: settings.global, workspace: workspaceHere(), skill: null, key: "model", reviewer: target });
  const modelInherit = workspace ? `Inherit — ${inhModel ? modelName(inhModel, models) : `${info.label} default`}` : ownDefault;
  const other = $("#f-model-other");
  // a name being typed under Other… stays open until the field is left
  const typing = other.classList.contains("on") && document.activeElement === other;
  $("#f-model-set").innerHTML = optionsHtml(modelOptions({ catalog: models, saved: entry.model, inherited: modelInherit, allowCustom: info.allowCustomModel }));
  $("#f-model-set").dataset.path = `${base}.model`;
  if (typing) $("#f-model-set").value = OTHER;
  other.classList.toggle("on", $("#f-model-set").value === OTHER);
  const em = effectiveModel(target);
  const desc = models && models.find(m => m.slug === em);
  const about = desc && desc.description ? `${desc.description} ` : "";
  const listed = own(MODEL_SOURCE, target);
  const source = listed || `${target} models`;
  $("#model-help").textContent = info.allowCustomModel && !listed
    ? `${about}${info.label} aliases; pick Other… for a full model name.`
    : models
      ? `${about}Listed by ${source}, ${ago(info.modelsFetchedAt)}.${info.allowCustomModel ? " Pick Other… for any other model name." : ""}`
      : `The model list is unavailable (${source} failed). Pick Other… to type a model name.`;
  $("#refresh").lastChild.textContent = sv.refreshed ? "refreshed just now" : "refresh list";

  const inhEffort = inheritedValue({ global: settings.global, workspace: workspaceHere(), skill: null, key: "effort", reviewer: target });
  const levels = info.efforts || undefined;
  const none = hasNoEfforts(models, em);
  $("#f-effort-set").innerHTML = optionsHtml(effortOptions({ catalog: models, model: em, saved: entry.effort, inherited: workspace ? `Inherit — ${inhEffort || "high"}` : "high (default)", fallback: levels }));
  $("#f-effort-set").dataset.path = `${base}.effort`;
  $("#f-effort-set").disabled = none;
  $("#effort-help").textContent = none ? "This model has no effort levels." : "Only the levels the model supports.";

  const follow = d.open_dashboard;
  const globalFollow = settings.global.open_dashboard === true;
  $("#f-follow").innerHTML = optionsHtml([
    ...(workspace ? [{ value: "", label: `Inherit — ${globalFollow ? "on" : "off"}`, selected: follow === undefined }] : []),
    { value: "on", label: "On — open each new review", selected: follow === true },
    { value: "off", label: "Off", selected: follow === false || (!workspace && follow !== true) },
  ]);
  const showPlans = d.open_plans;
  $("#f-showplans").innerHTML = optionsHtml([
    ...(workspace ? [{ value: "", label: `Inherit — ${settings.global.open_plans === true ? "on" : "off"}`, selected: showPlans === undefined }] : []),
    { value: "on", label: "On — open each finished plan", selected: showPlans === true },
    { value: "off", label: "Off", selected: showPlans === false || (!workspace && showPlans !== true) },
  ]);
  const track = d.track_plans;
  $("#f-plans").innerHTML = optionsHtml([
    ...(workspace ? [{ value: "", label: `Inherit — ${settings.global.track_plans === true ? "on" : "off"}`, selected: track === undefined }] : []),
    { value: "off", label: "Off — git ignores plans (default)", selected: track === false || (!workspace && track !== true) },
    { value: "on", label: "On — commit plans with the code", selected: track === true },
  ]);

  // Per skill
  $("#per-skill").innerHTML = SKILLS.map(s => {
    const o = (entry.skills && own(entry.skills, s)) || {};
    const here = { global: globalHere(), workspace: workspaceHere(), skill: s, reviewer: target };
    const model = resolveHere({ ...here, key: "model" });
    const effort = resolveHere({ ...here, key: "effort" });
    const below = { global: workspace ? settings.global : sv.draft, workspace: workspaceHere(), skill: s, reviewer: target };
    const im = inheritedValue({ ...below, key: "model" });
    const ie = inheritedValue({ ...below, key: "effort" });
    const runs = model.value || info.defaultModel;
    const noLevels = hasNoEfforts(models, runs);
    const mOpts = modelOptions({ catalog: models, saved: o.model, inherited: `Inherit — ${im ? modelName(im, models) : `${info.label} default`}`, allowCustom: info.allowCustomModel });
    const eOpts = effortOptions({ catalog: models, model: runs, saved: o.effort, inherited: `Inherit — ${ie || "high"}`, fallback: levels });
    const shown = runs ? modelName(runs, models) : `${info.label} default`;
    return `<tr><td>${esc(s)}${o.model || o.effort ? `<span class="set">set here</span>` : ""}</td>
      <td><select data-path="${esc(`${base}.skills.${s}.model`)}" aria-label="${esc(s)} model">${optionsHtml(mOpts)}</select></td>
      <td><select data-path="${esc(`${base}.skills.${s}.effort`)}" aria-label="${esc(s)} effort"${noLevels ? " disabled" : ""}>${optionsHtml(eOpts)}</select></td>
      <td class="soft">${esc(shown)} · ${esc(noLevels ? "—" : effort.value)}<div class="line2">${esc(model.source)}${noLevels ? "" : `; ${esc(effort.source)}`}</div></td></tr>`;
  }).join("");

  $("#preview-title").textContent = workspace ? `Show ${name}/.cross-review/config.json` : `Show ${settings.globalPath}`;
  $("#preview").textContent = JSON.stringify(mergeForm(savedConfig(), sv.draft, sv.touched), null, 2);
  $("#avatars-block").classList.toggle("on", !workspace);
  $("#updates-block").classList.toggle("on", !workspace);
  renderTesting(workspace);
  $("#f-updates").checked = !workspace && d.check_updates === true;
  renderUpdate();
  renderAvatarTable();
  $("#clear-ws").classList.toggle("off", !workspace);
}

// ----- avatars -----

const normalCaller = name => String(name || "").toLowerCase().replace(/[^a-z0-9._-]/g, "-");
const avatarSrc = (who, key) => (avatars.keys.includes(key) ? `avatars/${encodeURIComponent(key)}?v=${avatarStamp}` : AVATAR[who]);

function renderAvatarTable() {
  $("#avatars").innerHTML = avatars.parties.map(p => {
    const has = avatars.keys.includes(p.key);
    const letters = p.who === "us" ? "Y" : p.who === "rv" ? own(REVIEWER_LETTERS, p.key.replace(/^reviewer:/, "")) || "RV" : p.name ? own(CALLER_LETTERS, p.name) || initial(p.label.split(" · ")[1]) : "AG";
    return `<tr><td><div class="mark ${p.who}"><img src="${avatarSrc(p.who, p.key)}" alt="${esc(letters)}"></div>${esc(p.label)}</td>
      <td class="soft">${esc(p.seenIn)}</td>
      <td class="right"><label><a>${has ? "Change" : "Upload image"}</a><input type="file" accept="image/png,image/jpeg,image/webp,image/gif" data-av="${esc(p.key)}" hidden></label>${has ? ` · <a data-av-clear="${esc(p.key)}">remove</a>` : ""}</td></tr>`;
  }).join("");
}

async function reloadAvatars() {
  const a = await getJson("/api/avatars");
  if (a) avatars = a;
  avatarStamp = Date.now();
  renderAvatarTable();
  if (view && view.detail) {
    view.sig = null;
    renderDetail(view);
  }
}

async function uploadAvatar(input) {
  const file = input.files[0];
  if (!file) return;
  if (file.size > 1024 * 1024) {
    alert("That image is over 1 MB. Pick a smaller one.");
    return;
  }
  const res = await fetch(`/api/avatars/${encodeURIComponent(input.dataset.av)}`, { method: "POST", body: file }).catch(() => null);
  if (!res || !res.ok) {
    const msg = res ? (await res.json().catch(() => ({}))).error : null;
    alert(msg || "The image could not be saved.");
    return;
  }
  reloadAvatars();
}

// ----- events -----

// ---------- Testing (test-slot defaults; global only, saved one key at a time) ----------

const TS_FIELDS = { "f-ts-jobs": "TEST_SLOT_JOBS", "f-ts-wait": "TEST_SLOT_WAIT", "f-ts-grace": "TEST_SLOT_KILL_GRACE", "f-ts-slots": "TEST_SLOT_SLOTS", "f-ts-light-mb": "TEST_SLOT_LIGHT_MB", "f-ts-light-cores": "TEST_SLOT_LIGHT_CORES" };
let tsChain = Promise.resolve(); // never rejects: each save catches its own failure
let tsPending = 0;
const tsFailed = new Map(); // Testing key → why its last save failed, until a later save of that key works
const tsNotices = []; // cleanup notices from saves that worked, kept until shown

function renderTesting(workspace) {
  const t = settings.testSlot || { available: false };
  $("#testing-block").classList.toggle("on", !workspace && t.available === true);
  if (!t.available) return;
  $("#ts-path").textContent = t.path || "";
  for (const id of Object.keys(TS_FIELDS)) $(`#${id}`).disabled = !!t.error;
  if (t.error) {
    $("#ts-invalid").textContent = "The test-slot settings could not be read, so they cannot be shown or changed here.";
    return;
  }
  for (const [id, key] of Object.entries(TS_FIELDS)) if (document.activeElement !== $(`#${id}`)) $(`#${id}`).value = t.values[key];
  $("#ts-invalid").textContent = t.invalid ? "The file has lines test-slot ignores; saving rewrites only the field you change." : "";
}

/** Saves go out one after another, so two quick edits cannot overwrite each other. A failed save stays reported
 *  until that field saves; "Saved" shows only when nothing is pending and nothing failed. */
function saveTesting(input) {
  const key = TS_FIELDS[input.id];
  const value = input.value.trim();
  savesStarted++; // a settings load already in flight is asked again
  tsPending++;
  showSaveState("saving");
  tsChain = tsChain.then(async () => {
    try {
      const res = await fetch("/api/test-slot", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key, value }) });
      const answer = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(answer.error || "the Testing setting could not be saved.");
      if (!answer.values) throw new Error("the Testing setting could not be confirmed.");
      tsFailed.delete(key);
      if (answer.warning) tsNotices.push(answer.warning);
      settings.testSlot = { ...settings.testSlot, ...answer };
    } catch (e) {
      tsFailed.set(key, e instanceof TypeError ? "the Testing setting could not be saved." : e.message);
    } finally {
      tsPending--;
    }
    settleSaveState();
    if (!tsPending && onSettings()) renderSettings();
  });
}

function onSettingsChange(e) {
  const t = e.target;
  if (Object.hasOwn(TS_FIELDS, t.id)) return saveTesting(t);
  if (t.name === "scope") {
    location.hash = t.value === "global" ? "#/settings" : `#/settings/${encodeURIComponent($("#ws").value)}`;
    return;
  }
  if (t.id === "ws") {
    location.hash = `#/settings/${encodeURIComponent(t.value)}`;
    return;
  }
  if (t.dataset.av !== undefined && t.type === "file") return uploadAvatar(t);
  const onOff = { "f-follow": "open_dashboard", "f-showplans": "open_plans", "f-plans": "track_plans" };
  if (Object.hasOwn(onOff, t.id)) {
    // Off at the global level is the default: the key is dropped
    const v = t.value === "on" ? true : t.value === "off" ? (sv.scope === "workspace" ? false : undefined) : undefined;
    setPath(sv.draft, onOff[t.id], v);
    sv.touched.add(onOff[t.id]);
  } else if (t.id === "f-updates") {
    // off is the default: the key is dropped
    setPath(sv.draft, "check_updates", t.checked ? true : undefined);
    sv.touched.add("check_updates");
    // turning it on checks at once (unless the last answer is fresh): show that answer
    if (t.checked) {
      renderSettings();
      saveSoon();
      pendingSave.then(() => loadUpdate(true));
      return;
    }
  } else if (t.id === "f-reviewer-set") {
    // Codex at the global level is the default: the key is dropped
    const v = sv.scope === "global" && t.value === settings.defaultReviewer ? undefined : t.value;
    setPath(sv.draft, "reviewer", v || undefined);
    sv.touched.add("reviewer");
    // "Model and effort for" follows the reviewer chosen
    sv.target = null;
  } else if (t.id === "f-target") {
    sv.target = t.value;
    $("#f-model-other").classList.remove("on");
    renderSettings();
    return;
  } else if (t.dataset.path) {
    let value = t.value;
    if (value === OTHER) {
      if (t.id === "f-model-set") {
        $("#f-model-other").classList.add("on");
        $("#f-model-other").focus();
        return;
      }
      value = (prompt("Model name") || "").trim();
      if (!value) return renderSettings();
    }
    setPath(sv.draft, t.dataset.path, value || undefined);
    sv.touched.add(t.dataset.path);
  } else if (t.id === "f-model-other") {
    const value = t.value.trim();
    const p = $("#f-model-set").dataset.path;
    setPath(sv.draft, p, value || undefined);
    sv.touched.add(p);
  } else {
    return;
  }
  renderSettings();
  saveSoon();
}

async function onSettingsClick(e) {
  const t = e.target;
  const clear = t.closest("[data-av-clear]");
  if (clear) {
    await fetch(`/api/avatars/${encodeURIComponent(clear.dataset.avClear)}`, { method: "DELETE" }).catch(() => null);
    return reloadAvatars();
  }
  if (t.closest("#refresh")) {
    const m = await getJson(`/api/models?reviewer=${encodeURIComponent(targetReviewer())}&refresh=1`);
    if (m && settings) {
      applyCatalog(m);
      sv.refreshed = true;
      renderSettings();
    }
    return;
  }
  if (t.id === "check-update") {
    update = { ...(update || {}), checking: true };
    renderUpdate();
    const u = await fetch("/api/update/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })
      .then(r => (r.ok ? r.json() : null)).catch(() => null);
    update = u || { ...(update || {}), checking: false, error: "the dashboard did not answer" };
    renderUpdate();
    return;
  }
  if (t.id === "clear-ws") {
    const name = settings.names[sv.ws] || sv.ws;
    if (!confirm(`Clear every setting saved for ${name}? It then follows the global settings.`)) return;
    sv.draft = {};
    sv.touched = new Set(ALL_PATHS);
    renderSettings();
    saveSoon();
  }
}

// ----- saving -----
// Every change saves at once. Saves go out one at a time, in order; a change made while one is
// out waits for it, and a newer change at the same level replaces one still waiting (it holds
// every field touched since the form last matched the file).

const saveQueue = [];
const saveFailed = new Map(); // level → why its last save failed
let saveStateTimer = null;
const levelOf = (scope, ws) => (scope === "global" ? "global" : `ws:${ws}`);

function saveSoon() {
  const job = { scope: sv.scope, ws: sv.ws, draft: sv.draft, sent: JSON.stringify(sv.draft), touched: new Set(sv.touched) };
  savesStarted++;
  const waiting = saveQueue.findIndex(j => j.scope === job.scope && j.ws === job.ws);
  if (waiting >= 0) saveQueue[waiting] = job; else saveQueue.push(job);
  showSaveState("saving");
  if (!pendingSave) pendingSave = drainSaves();
}

async function drainSaves() {
  try {
    while (saveQueue.length) {
      const job = saveQueue.shift();
      // an answer cut off after its headers fails this save only; the ones queued behind it still go
      await sendSave(job).catch(() => saveFailed.set(levelOf(job.scope, job.ws), "the settings could not be saved."));
    }
  } finally {
    pendingSave = null;
  }
  settleSaveState();
}

/** The banner once nothing is being saved, from both queues (settings files and Testing): Saved only when no save
 *  of either kind has a failure left. */
function settleSaveState() {
  if (pendingSave || tsPending) return;
  const { state, text } = saveBanner([...saveFailed.values(), ...tsFailed.values()], tsNotices);
  tsNotices.length = 0; // shown now
  showSaveState(state, text);
}

/** Send one save; the answer updates the level it was sent for, and resets the form only when it still shows exactly what was sent. */
async function sendSave({ scope, ws, draft, sent, touched }) {
  // the server puts the touched fields into the file as it is now
  const level = { config: JSON.parse(sent), touched: [...touched] };
  const body = scope === "global" ? { scope: "global", ...level } : { scope: "workspace", ws, ...level };
  const res = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  if (!res || !res.ok) {
    const msg = res ? (await res.json().catch(() => ({}))).error : null;
    saveFailed.set(levelOf(scope, ws), msg || "the settings could not be saved.");
    return;
  }
  saveFailed.delete(levelOf(scope, ws));
  const answer = await res.json();
  // the saved file replaced the one that failed to load
  if (scope === "global") {
    settings.global = answer.config;
    settings.errors.global = undefined;
  } else {
    settings.workspaces[ws] = answer.config;
    delete settings.errors.workspaces[ws];
  }
  const same = sv.scope === scope && sv.ws === ws && sv.draft === draft;
  if (same && JSON.stringify(sv.draft) === sent && !saveQueue.length) resetDraft();
  if (same) $("#plans-warn").textContent = gitignoreNotes(answer.gitignore, touched.has("track_plans"));
  if (onSettings()) renderSettings();
}

function showSaveState(state, why) {
  const el = $("#save-state");
  clearTimeout(saveStateTimer);
  el.className = `save-state on ${state}`;
  el.innerHTML = state === "saving" ? "Saving…" : state === "saved" ? `${ic("done")}Saved` : state === "warn" ? esc(why) : `Not saved: ${esc(why)}`;
  if (state === "saved") saveStateTimer = setTimeout(() => el.classList.remove("on"), 2500);
}

/** What a save did to each workspace's .gitignore that the user should know. */
function gitignoreNotes(gitignore, trackTouched) {
  const lines = [];
  for (const [ws, g] of Object.entries(gitignore || {})) {
    const name = (settings.names && own(settings.names, ws)) || ws;
    if (g.warning) lines.push(`${name}: ${g.warning}`);
    else if (g.result === "custom" && trackTouched) lines.push(`.cross-review/.gitignore of ${name} was edited by hand; it was not changed.`);
    else if (g.result === "error") lines.push(`.cross-review/.gitignore of ${name} could not be written.`);
  }
  return lines.join("\n");
}

// ---------- data ----------

/** A tab's count of what is active now (hidden at 0), with each kind in its tooltip.
 *  shortcut: Settings has no stream, so the counts hold still there until another page opens. */
function setCount(nav, kinds) {
  const a = $(`.top nav a[data-nav="${nav}"]`);
  const b = a.querySelector(".count");
  const by = new Map();
  for (const k of kinds) by.set(k, (by.get(k) || 0) + 1);
  b.textContent = kinds.length;
  b.hidden = !kinds.length;
  a.title = [...by].map(([k, n]) => `${n} ${k}`).join(" · ");
}

function renderCounts() {
  setCount("sessions", data.active.map(s => s.label));
  const plans = data.plans || [];
  setCount("plans", [...plans.filter(p => p.state === "progress").map(() => "in progress"), ...plans.filter(p => p.state === "review").map(() => "in review")]);
  // a run whose process has exited is not counted; an unreadable queue shows no number, only says so
  const t = data.tests || {};
  setCount("tests", t.available && !t.error ? t.runs.filter(r => !r.exited).map(r => (r.state === "running" ? "running" : "waiting")) : []);
  if (t.available && t.error) $('.top nav a[data-nav="tests"]').title = "Test queue unreadable.";
}

function apply(payload) {
  data = payload;
  skew = (payload.serverTime || Date.now() / 1000) - Date.now() / 1000;
  renderWhere();
  renderCounts();
  renderSessions();
  renderPlans();
  followPlan();
}

async function start() {
  document.querySelectorAll("[data-i]").forEach(el => el.insertAdjacentHTML("afterbegin", ic(el.dataset.i)));
  // filtering goes back to the first page
  for (const [pg, render, ids, search] of [[hist, () => renderHistory(), ["#f-ws", "#f-skill", "#f-result"], "#f-search"], [plansPage, () => renderPlans(), ["#pf-ws", "#pf-state"], "#pf-search"], [testsPage, () => renderTests(), [], null]]) {
    const refilter = () => {
      pg.offset = pg.until = 0;
      if (data) render();
    };
    for (const id of ids) $(id).addEventListener("change", refilter);
    if (search) $(search).addEventListener("input", refilter);
    $(pg.pager).addEventListener("click", e => {
      const a = e.target.closest(`a[data-${pg.attr}]`);
      if (!a || !data) return;
      turnPage(pg, Number(a.getAttribute(`data-${pg.attr}`)));
      render();
    });
    $(pg.pager).addEventListener("keydown", e => {
      // a held key repeats on whichever link has the focus now: only a fresh press turns the page
      if ((e.key === "Enter" || e.key === " ") && e.target.closest(`a[data-${pg.attr}]:not(.off)`)) {
        e.preventDefault();
        if (e.repeat) return;
        e.target.click();
      }
    });
  }
  window.addEventListener("resize", () => {
    if (data && $("#sessions").classList.contains("on")) renderHistory();
    if (data && $("#plans").classList.contains("on")) renderPlans();
    if (data && $("#tests").classList.contains("on")) renderTests();
  });
  document.addEventListener("click", e => {
    const row = e.target.closest("tr[data-go]");
    if (row && !e.target.closest("a")) location.hash = row.dataset.go;
    if (e.target.closest("#detail")) onDetailClick(e);
    if (e.target.closest("#plan")) onPlanClick(e);
    if (e.target.closest("#settings")) onSettingsClick(e);
  });
  $("#settings").addEventListener("change", onSettingsChange);
  // An avatar that does not load shows its letters
  document.addEventListener("error", e => {
    const img = e.target;
    if (img.tagName === "IMG" && img.parentElement && img.parentElement.classList.contains("mark")) img.replaceWith(img.alt);
  }, true);
  window.addEventListener("hashchange", route);
  const [first, a] = await Promise.all([getJson("/api/sessions"), getJson("/api/avatars")]);
  if (first) apply(first);
  if (a) avatars = a;
  route();
  loadUpdate();
  // loaded in the background, so Settings opens filled in and session pages name their models
  if (!onSettings()) {
    getJson("/api/settings").then(s => {
      if (!s || settings) return;
      settings = s;
      catalogInfo = catalogsOf(s);
      redrawFacts();
      followCatalog(s);
    });
  }
  setInterval(tickClocks, 1000);
  setInterval(loadUpdate, 3600 * 1000); // an open page asks again hourly, so the footer's Update link shows a new version without a reload
}

if (typeof document !== "undefined") start();
