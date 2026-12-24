#!/usr/bin/env node
// Dashboard v2 in headless Chrome, on invented sessions that change while the page watches.
//
//   node tests/dashboard-v2-ui.mjs [--shots <dir>] [<scenario> ...]        (CHROME=<path> to pick the browser)
//
// Scenarios: live, past, follow, sizes, log, phone, tests, whole. Each runs in a process and a browser of its own, side by side:
// servers on 127.0.0.1 share their cookies within one browser, and flights need the front tab.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { startV2 } from "../dashboard-v2/server.mjs";
import { findChrome, launchChrome } from "./helpers/chrome.js";
import { buildFixture, buildReviewerFixture, writeSession } from "./helpers/dashboard-fixture.js";

const bin = findChrome();
if (!bin) { console.error("dashboard-v2-ui: no Chrome found; set CHROME=<path>"); process.exit(1); }
const args = process.argv.slice(2);
const shots = args[0] === "--shots" ? args.splice(0, 2)[1] : null;
const names = args.length ? args : ["live", "past", "follow", "sizes", "log", "phone", "tests", "whole"];
if (names.length > 1) {
  const run = name => new Promise(done => spawn(process.execPath, [fileURLToPath(import.meta.url), ...(shots ? ["--shots", shots] : []), name], { stdio: "inherit" }).on("exit", done));
  process.exit((await Promise.all(names.map(run))).every(code => code === 0) ? 0 : 1);
}
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dash-v2-ui-")));
process.env.HOME = process.env.USERPROFILE = path.join(tmp, "home");
fs.mkdirSync(process.env.HOME);
const now = Math.floor(Date.now() / 1000);
const activity = n => Array.from({ length: n }, (_, i) => ({ kind: "command", command: `cat src/part-${i}.js`, exit: 0 }));
const nap = ms => new Promise(r => setTimeout(r, ms));
const caller = { name: "claude-code", title: "Claude Code" };
const issue = n => `### ISSUE-${n}: Gap ${n} <img src=x onerror=alert(1)>\n- Category: correctness\n- Severity: high\n- Location: src/cart.js:${n}\n- Problem: Invented.\n\n`;
const verdict = (s, why) => `### VERDICT\n- Status: ${s}\n- Reason: ${why}\n`;
const EDGE = "document.querySelector('#scrub').max - document.querySelector('#scrub').value < .001";
const servers = [];
let chrome;

async function open(root, w = 1440, h = 960, opts = {}) {
  fs.mkdirSync(root, { recursive: true });
  const d = await startV2({ root, tickMs: 200, ...opts });
  servers.push(d);
  return { d, page: await view(d, w, h) };
}
async function view(d, w, h) {
  const p = await chrome.newPage(w, h);
  await p.call("Page.addScriptToEvaluateOnNewDocument", { source: "window.errs=[];addEventListener('DOMContentLoaded',()=>{window.early=[...document.querySelectorAll('#play,#scrub')].every(e=>e.disabled)});addEventListener('error',e=>errs.push(e.message));addEventListener('unhandledrejection',e=>errs.push(String(e.reason)));addEventListener('securitypolicyviolation',e=>errs.push('csp '+e.violatedDirective))" });
  await p.goto(d.url);
  await p.waitFor("window.errs && (document.querySelector('.task') || /No review/.test(document.querySelector('#note').textContent))", 15000);
  p.text = sel => p.evaluate(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
  p.click = sel => p.evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);
  p.count = sel => p.evaluate(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
  return p;
}
const clean = async (p, what) => {
  assert.equal(await p.evaluate("errs.join()"), "", `${what}: no page errors`);
  assert.ok(await p.evaluate("document.documentElement.scrollWidth <= innerWidth"), `${what}: no sideways scroll`);
};
/** Pick a session: it opens beside the list. */
const pick = (p, n = 0) => p.evaluate(`document.querySelectorAll('.lane')[${n}].click()`);
const lane = id => `document.querySelector('[data-s="shop/review-impl-20261222-00${id}"]').parentElement`;
const seat = name => `[...document.querySelectorAll('.node')].find(n => n.querySelector('.who b').textContent === ${JSON.stringify(name)})`;

async function live() {
  const root = path.join(tmp, "live"), sess = path.join(root, "shop", ".cross-review", "sessions");
  const { page: p } = await open(root);
  assert.equal(await p.evaluate("early"), true, "nothing to pause before the sessions are read");
  await p.waitFor("/No reviews found/.test(document.querySelector('#note').textContent)");
  const put = (n, more) => writeSession(sess, `review-impl-20261222-00${n}`, { skill: "review-impl", mode: "working-tree", created: now - 600, inputs: [`## USER_REQUEST\nCart ${n}.\n`], ...more });
  const running = { state: { caller, pid: process.pid }, rounds: [{ status: "running", started: now - 590, elapsed: 0, acts: activity(6), openLast: true }] };

  // two reviews start in one update: both tasks are seen crossing their lanes
  put(1, running); put(2, running);
  await p.waitFor("document.querySelectorAll('.task').length === 2");
  await p.waitFor("document.querySelectorAll('.fly .t-task').length === 2");
  await p.waitFor("document.querySelectorAll('.task.r').length === 2 && !document.querySelector('.fly .slip')");
  assert.deepEqual(await p.evaluate(`[...document.querySelectorAll('.task')].map(t => [getComputedStyle(t.querySelector('.halo')).animationName, getComputedStyle(t.querySelector('.wire')).animationName].join())`), ["orbit,run", "orbit,run"]);
  assert.match(await p.evaluate(`${lane(2)}.querySelector('.now').textContent`), /^Working \d+:\d\d$/);
  // the picked one also sits at the table: the lamp and ring are on, a badge and the paper say what it does
  assert.equal(await p.text("#h-title"), await p.text(".task .what"), "the first session opens by itself");
  await p.click('[data-s="shop/review-impl-20261222-001"]');
  await p.waitFor(`${seat("Codex")}?.classList.contains('busy')`);
  assert.deepEqual(await p.evaluate(`(() => { const n = ${seat("Codex")}, css = q => getComputedStyle(n.querySelector(q)); return [css('.ring').animationName, css('.lamp').animationName, css('.kind').display, n.querySelectorAll('.log p').length] })()`), ["orbit", "breathe", "flex", 3]);
  assert.match(await p.evaluate(`${seat("Codex")}.querySelector('.who > span').textContent`), /^Working for \d+:\d\d$/);
  assert.equal(await p.count(".cables .flow"), 1);

  // the findings fly over; titles are text, not markup
  const r1 = { status: "completed", started: now - 590, elapsed: 300, review: issue(1) + issue(2) + verdict("REVISE", "Two gaps in the cart.") };
  put(1, { state: { caller }, rounds: [r1] });
  await p.waitFor("document.querySelectorAll('.flight .t-finding').length === 2 && document.querySelectorAll('.fly .t-finding').length === 2");
  if (shots) await p.screenshot(path.join(shots, "v2-live.png"), { fullPage: false });
  await p.waitFor("document.querySelectorAll('#rows .stt.c-finding').length === 2 && !document.querySelector('.flight')");
  assert.equal(await p.count("img[src=x]"), 0);
  // an open issue shows its place; settled, it is one line with the place in the tooltip
  const places = () => p.evaluate("[...document.querySelectorAll('#rows .row:not(.head)')].map(r => [r.querySelector('.wh').textContent, r.title.split('\\n')[1] || '', r.querySelector('.stt').offsetWidth > 0])");
  assert.deepEqual(await places(), [["highsrc/cart.js:1", "", true], ["highsrc/cart.js:2", "", true]]);
  assert.equal(await p.evaluate(`${seat("Claude Code")}.classList.contains('turn')`), true);

  // the seats speak for the picked task, whatever they do in another
  const line = name => p.evaluate(`${seat(name)}.querySelector('.who > span').textContent`);
  assert.deepEqual([await line("Claude Code"), await line("Codex")], ["Has 2 issues to answer", "Waiting for Claude Code"]);
  assert.equal(await p.evaluate(`${lane(1)}.querySelector('.now').textContent`), "Answering 2 issues");
  await p.click('[data-s="shop/review-impl-20261222-002"]');
  await p.waitFor(`/^Working for/.test(${seat("Codex")}.querySelector('.who > span').textContent)`);
  assert.equal(await line("Claude Code"), "Waiting for Codex");
  await p.click('[data-s="shop/review-impl-20261222-001"]');

  // paused is a still picture, whatever arrives; Back to live takes it in and plays it
  await p.waitFor(EDGE);
  await p.click("#play");
  const picture = () => p.evaluate("[document.querySelector('#rows').textContent, document.querySelector('#mat').textContent, document.querySelector('#clock').textContent, document.querySelector('#scrub').value, document.querySelector('#scrub').max].join('|')");
  const still = await picture();
  await nap(1500); // news comes later, when a running counter would show it
  const reply = "## FIXED_ITEMS\nISSUE-1: Gap 1 — fixed\n\n## DISPUTED_ITEMS\nISSUE-2: Gap 2 — by design\n";
  put(1, { inputs: ["## USER_REQUEST\nCart 1.\n", reply], state: { caller }, rounds: [r1, { status: "completed", started: now - 200, elapsed: 100, review: verdict("APPROVE", "Good now.") }] });
  await p.waitFor(`/approved/.test(${lane(1)}.querySelector('.now').textContent)`); // the list goes on all the same
  assert.equal(await picture(), still);
  await p.click("#play");
  await p.waitFor("document.querySelectorAll('.flight .t-ok').length === 1");
  await p.waitFor("/approved/.test(document.querySelector('.task.open .now').textContent)");
  // the end is recorded later: the session never left, and the result comes back to you
  put(1, { inputs: ["## USER_REQUEST\nCart 1.\n", reply], meta: "APPROVE", state: { caller, ended_at: now, end_outcome: "finalized" }, rounds: [r1, { status: "completed", started: now - 200, elapsed: 100, review: verdict("APPROVE", "Good now.") }] });
  await p.waitFor(`/Has the result/.test(${seat("You")}.textContent)`);
  assert.deepEqual(await places(), [["high", "src/cart.js:1", true], ["high", "src/cart.js:2", true]]);
  await clean(p, "live");

  // a third review works while its replay starts over: more activity does not move the replay
  put(3, running);
  await p.waitFor("document.querySelectorAll('.task').length === 3 && !document.querySelector('.fly .slip')");
  await p.click('[data-s="shop/review-impl-20261222-003"]');
  await p.waitFor(EDGE);
  await p.click("#play");
  await p.evaluate("document.querySelector('#scrub').value = 0; document.querySelector('#scrub').dispatchEvent(new Event('input'))");
  await p.evaluate("document.querySelector('#speed').value = '1'; window.realRaf = requestAnimationFrame; window.requestAnimationFrame = () => 1; document.querySelector('#play').click()"); // held at 0, playing
  put(3, { state: { caller, pid: process.pid }, rounds: [{ status: "running", started: now - 590, elapsed: 0, acts: activity(9), openLast: true }] });
  await nap(700);
  assert.ok(await p.evaluate("document.querySelector('#scrub').value < 1"), "new activity does not skip the replay");
  await clean(p, "replay from zero");
}

async function past() {
  const root = path.join(tmp, "past"), sess = path.join(root, "shop", ".cross-review", "sessions");
  for (let i = 1; i <= 61; i++) {
    writeSession(sess, `review-plan-20261101-${String(i).padStart(3, "0")}`, { skill: "review-plan", created: now - 90000 - i, inputs: ["PLAN_PATH: /work/same-plan.md\n"], rounds: [{ status: "completed", started: now - 90000 - i, elapsed: 60, review: verdict("APPROVE", "Fine.") }] });
  }
  writeSession(sess, "review-impl-20261222-001", { skill: "review-impl", mode: "working-tree", created: now - 60, inputs: ["## USER_REQUEST\nLive one.\n"], state: { caller, pid: process.pid }, rounds: [{ status: "running", started: now - 50, elapsed: 0, acts: activity(3) }] });
  let broken = false;
  const clock = () => { if (broken) throw new Error("unreadable"); return Math.floor(Date.now() / 1000); };
  const { page: p } = await open(root, 1440, 960, { now: clock });
  await p.waitFor("document.querySelectorAll('.old').length === 60");
  // the list takes the rest of the window, whatever its height, and no more
  for (const h of [624, 960]) {
    await p.call("Emulation.setDeviceMetricsOverride", { width: 1183, height: h, deviceScaleFactor: 1, mobile: false });
    await nap(150);
    const [end, page] = await p.evaluate("[document.querySelector('#past').getBoundingClientRect().bottom, document.documentElement.scrollHeight]");
    assert.ok(end > h - 30 && end <= h && page <= h, `${h}: the past list ends at ${end}, the page at ${page}`);
  }
  await p.call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
  await p.click("[data-more]");
  assert.equal(await p.count(".old"), 61, "every past session can be reached");
  assert.equal(await p.count("[data-more]"), 0);

  // a replay that loads slowly does not take the page back from live, and a broken one says so
  await p.evaluate("window.realFetch = fetch; window.slow = () => { window.gate = new Promise(r => { window.letGo = r; }); window.fetch = async (...a) => { const r = await realFetch(...a); await gate; return r; }; }; slow()");
  const old = "document.querySelectorAll('.old')[5].click()";
  await pick(p);
  await p.click("#play"); // so Back to live is there to press
  for (const later of ["#live", '[data-s="shop/review-impl-20261222-001"]', "#feed .ev:last-child"]) {
    await p.evaluate(`slow(); ${old}`);
    await p.click(later);
    await p.evaluate("letGo(); new Promise(r => setTimeout(r, 300))");
    assert.equal(await p.text("#h-title"), "Live one.", `${later} was picked last`);
    await p.waitFor(EDGE);
    await p.evaluate("document.querySelector('#play').textContent === 'Pause' && document.querySelector('#play').click()");
  }
  // paused with news waiting, then a past review: its Replay still works
  writeSession(sess, "review-impl-20261222-001", { skill: "review-impl", mode: "working-tree", created: now - 60, inputs: ["## USER_REQUEST\nLive one.\n"], state: { caller, pid: process.pid }, rounds: [{ status: "running", started: now - 50, elapsed: 0, acts: activity(5) }] });
  await nap(600);
  await p.evaluate(`window.fetch = realFetch; ${old}`);
  await p.waitFor("document.querySelector('#h-title').textContent === 'same-plan.md'");
  await p.evaluate("const x = document.querySelector('#scrub'); x.value = x.max; x.dispatchEvent(new Event('input')); document.querySelector('#play').click()");
  await p.waitFor("document.querySelector('#play').textContent === 'Pause' && document.querySelector('#scrub').value < 3");
  // the past one is open and plays; the session at work stays in sight, and its news comes in
  writeSession(sess, "review-impl-20261222-001", { skill: "review-impl", mode: "working-tree", created: now - 60, inputs: ["## USER_REQUEST\nLive one.\n"], state: { caller }, rounds: [{ status: "completed", started: now - 50, elapsed: 20, review: issue(1) + verdict("REVISE", "One gap.") }] });
  await p.waitFor("/Answering 1 issue/.test(document.querySelector('.task .now').textContent)");
  assert.deepEqual([await p.text("#h-title"), await p.count(".task"), await p.evaluate("document.querySelector('#live').hidden"), await p.count(".old[aria-current=true]")], ["same-plan.md", 1, true, 1]);
  await pick(p);
  assert.equal(await p.text("#h-title"), "Live one.");
  await p.evaluate("window.fetch = async () => ({ ok: true, json: async () => { throw new Error('cut off'); } }); document.querySelectorAll('.old')[5].click()");
  await p.waitFor("/Could not open/.test(document.querySelector('#status').textContent)");
  await p.evaluate("window.fetch = realFetch; document.querySelectorAll('.old')[5].click()");
  await p.waitFor("document.querySelector('#h-title').textContent === 'same-plan.md'");
  assert.equal(await p.text("#status"), "", "a replay that opened clears its own error");
  await p.evaluate("realFetch('/board/session?ws=shop&id=review-plan-20261101-001').then(r => r.json()).then(s => { window.kept = s; })");
  // the board cannot be read: opening a replay does not hide that, recovering does
  await pick(p);
  broken = true;
  await p.waitFor("/Could not read/.test(document.querySelector('#status').textContent)");
  await p.evaluate(`(async () => { const kept = window.kept; window.fetch = async () => ({ ok: true, json: async () => kept }); document.querySelectorAll('.old')[9].click(); await new Promise(r => setTimeout(r, 200)); })()`);
  assert.equal(await p.text("#h-title"), "same-plan.md", "it opened");
  assert.match(await p.text("#status"), /Could not read/);
  broken = false;
  await p.waitFor("document.querySelector('#status').textContent === ''");
  await clean(p, "past");
}

async function sizes() {
  const root = path.join(tmp, "sizes");
  buildFixture(root, { now, livePid: process.pid });
  buildReviewerFixture(root, { now });
  // a long talk, in a folder that shares its name with another
  const chinese = `Move the checkout. ${"请把结账页面移到新的支付地址".repeat(8)}`;
  const wide = `Move the checkout ${Array(6).fill("W".repeat(14)).join(" ")}`; // few letters, many lines
  for (const [at, long] of [["apps/blueberry-dashboard/checkout-web", chinese], ["checkout-web", wide]]) writeSession(path.join(root, at, ".cross-review", "sessions"), "review-impl-20261222-001", { skill: "review-impl", mode: "working-tree", created: now - 300, inputs: [`## USER_REQUEST\n${long}\n`, `## FIXED_ITEMS\nISSUE-1: ${long} — fixed\n\n## DISPUTED_ITEMS\nNone\n`], state: { caller, pid: process.pid, model: "acme/gpt-6.3-astra", effort: "xhigh" }, rounds: [{ status: "completed", started: now - 290, elapsed: 60, review: issue(1) + verdict("REVISE", long) }, { status: "running", started: now - 100, elapsed: 0, acts: activity(3) }] });
  const d = await startV2({ root, tickMs: 200 });
  servers.push(d);
  // three at a time: a browser keeps at most six streams open to one address
  const widths = [[1440, 960], [1160, 900], [1080, 900], [820, 1100], [761, 1024], [390, 844], [1280, 720], [1512, 830], [1920, 1080]];
  for (const some of [widths.slice(0, 3), widths.slice(3, 6), widths.slice(6)]) await Promise.all(some.map(async ([w, h]) => {
    const p = await view(d, w, h);
    await pick(p);
    await p.waitFor("document.querySelector('#rows .ti')");
    assert.ok(await p.evaluate("document.querySelector('#rows .ti').clientWidth") >= 190, `${w}: issue titles can be read`);
    assert.deepEqual(await p.evaluate("(() => { const m = document.querySelector('#mat').getBoundingClientRect(); return [...document.querySelectorAll('.say, .log')].filter(e => e.offsetWidth).map(e => e.getBoundingClientRect()).filter(b => b.left < m.left || b.right > m.right).length })()"), 0, `${w}: bubbles and logs stay on the table`);
    assert.match(await p.evaluate("[...document.querySelectorAll('.now')].map(b => b.textContent).join()"), /Stopped, can be resumed/);
    // a wide window shows everything larger, and the page still ends where the window does
    assert.equal(await p.evaluate("Number(document.documentElement.currentCSSZoom.toFixed(2))"), w >= 1900 ? 1.4 : w >= 1440 ? 1.25 : w >= 1280 ? 1.1 : 1, `${w}: scale`);
    if (w > 760) assert.ok(Math.abs(await p.evaluate("document.querySelector('main').getBoundingClientRect().bottom") - h) < 2, `${w}: as high as the window`);
    if (w >= 1280) assert.ok(await p.evaluate("document.querySelector('.side').getBoundingClientRect().left >= document.querySelector('#rows').getBoundingClientRect().right"), `${w}: the handoffs and tests stay beside the issues`);
    // both agents of every task are whole in their row: the head and its badge, not cut by the road
    assert.deepEqual(await p.evaluate("[...document.querySelectorAll('.road')].flatMap(r => { const b = r.getBoundingClientRect(); return [...r.querySelectorAll('.mug, .mug .chip')].filter(e => { for (const a of e.getAnimations()) a.cancel(); const c = e.getBoundingClientRect(); return c.top < b.top || c.bottom > b.bottom || c.left < b.left || c.right > b.right; }).map(e => e.className) })"), [], `${w}: caller and reviewer are whole`);
    assert.deepEqual(await p.evaluate("(() => { const r = document.createRange(); return [...document.querySelectorAll('.lane .run span:last-of-type, .lane .now, .lane .round')].filter(e => { r.selectNodeContents(e); const a = r.getBoundingClientRect(), b = e.getBoundingClientRect(); return a.width > b.width + .1 || a.height > b.height + 1; }).map(e => e.textContent) })()"), [], `${w}: the model, and who has to answer, are whole in a row`);
    // and who asked whom in the past: each badge with its outline, inside whatever cuts at its edge
    assert.deepEqual(await p.evaluate("[...document.querySelectorAll('.old .chip')].filter(c => { const b = c.getBoundingClientRect(); for (let e = c.parentElement; e.id !== 'past'; e = e.parentElement) { const o = e.getBoundingClientRect(); if (getComputedStyle(e).overflow !== 'visible' && (b.top - 1 < o.top || b.bottom + 1 > o.bottom || b.left - 1 < o.left || b.right + 1 > o.right)) return true; } return false; }).map(c => c.textContent)"), [], `${w}: caller and reviewer are whole in the past list`);
    // Chrome takes a full-page picture of a background tab at its first frame
    if (shots) { await p.call("Page.bringToFront"); await nap(400); await p.screenshot(path.join(shots, `v2-${w}.png`), { fullPage: false }); }
    // the same task as the shipped dashboard shows it, without its header; leaving it closes its stream
    await p.click("[data-mode=thread]");
    const inside = "document.querySelector('#v-thread').contentWindow";
    await p.waitFor(`${inside}.document.querySelector('#thread .m')`);
    assert.equal(await p.evaluate(`${inside}.document.querySelector('#d-title').textContent.slice(0, 20)`), (await p.text("#h-title")).replaceAll("`", "").slice(0, 20));
    assert.deepEqual(await p.evaluate(`(() => { const w = ${inside}, gone = q => w.getComputedStyle(w.document.querySelector(q)).display; return [gone('.top'), gone('footer'), w.errs.join(), w.document.documentElement.scrollWidth <= w.innerWidth] })()`), ["none", "none", "", true]);
    assert.equal(await p.evaluate(`(() => { const [t, a] = ['#thread .bubble', '#facts'].map(q => ${inside}.document.querySelector(q).getBoundingClientRect()); return t.right <= a.left || t.bottom <= a.top })()`), true, `${w}: the thread and its facts lie apart`);
    if (shots) { await p.call("Page.bringToFront"); await nap(400); await p.screenshot(path.join(shots, `v2-thread-${w}.png`), { fullPage: false }); }
    await p.click("[data-mode=table]");
    await p.waitFor(`${inside}.location.href === 'about:blank'`);
    await clean(p, `${w}px`);
    // every bubble of a long talk, in the widest letters, lies on the table and off the slips' way, and the issues need no sideways scroll
    if (w >= 1080) {
      for (const who of ["请把", "WWW"]) {
      const talk = await p.evaluate(`(() => { const l = [...document.querySelectorAll('.lane')].find(l => /${who}/.test(l.textContent)); if (!l.parentElement.classList.contains('open')) l.click(); const s = document.querySelector('#scrub'), m = () => document.querySelector('#mat').getBoundingClientRect(), seen = new Set(), out = []; for (let v = 0; v < Number(s.max); v += .2) { s.value = v; s.dispatchEvent(new Event('input')); for (const e of document.querySelectorAll('.say')) { for (const a of e.getAnimations()) a.finish(); seen.add(e.parentElement.querySelector('.who b').textContent); const b = e.getBoundingClientRect(), t = m(); if (b.left < t.left || b.right > t.right || b.top < t.top || b.bottom > t.bottom || e.firstChild.scrollHeight > e.firstChild.clientHeight || [...document.querySelectorAll('.flight')].some(f => { const r = f.firstChild.getBoundingClientRect(); return r.left < b.right && b.left < r.right && r.top < b.bottom && b.top < r.bottom; })) out.push(['say', b.top - t.top, t.bottom - b.bottom, b.left - t.left, t.right - b.right].map(x => typeof x === 'number' ? Math.round(x) : x).join(' ')); } } return { seen: [...seen].sort(), out: [...new Set(out)] } })()`);
      assert.deepEqual(talk, { seen: ["Claude Code", "Codex", "You"], out: [] }, `${w}: bubbles`);
      }
    }
    // also beside a scrollbar that takes room, which this browser's does not
    assert.ok(await p.evaluate("(() => { const r = document.querySelector('#rows'); r.style.width = `${r.clientWidth - 15}px`; const fits = r.scrollWidth <= r.clientWidth; r.style.width = ''; return fits })()"), `${w}: issue rows fit`);
    await clean(p, `${w}px, long talk`);
    await p.call("Page.close");
  }));
}

/** Scrubbing back and forth: the log stays three lines, in order, and can be read while paused. */
async function log() {
  const root = path.join(tmp, "log"), sess = path.join(root, "shop", ".cross-review", "sessions");
  const same = Array.from({ length: 8 }, () => ({ kind: "command", command: "cat src/cart.js", exit: 0 }));
  writeSession(sess, "review-impl-20261222-001", { skill: "review-impl", mode: "working-tree", created: now - 510, inputs: ["## USER_REQUEST\nCart.\n"], state: { caller }, rounds: [{ status: "completed", started: now - 500, elapsed: 400, acts: [...activity(6), ...same], review: verdict("APPROVE", "Fine.") }] });
  // a debate that ends agreed: the finding both kept is shown as it was left, first, and never as resolved
  const pr = path.join(tmp, "agreed", "shop", ".cross-review", "sessions"), end = (s, why) => `### Overall Assessment\n- Merge recommendation: request changes\n\n${verdict(s, why)}`;
  writeSession(pr, "review-pr-20261222-001", { skill: "review-pr", created: now - 500, meta: "CONSENSUS", inputs: ["PR_TITLE: Add export\n", "## AGREED_POINTS\nISSUE-1 is closed.\n"], state: { caller, ended_at: now - 60, end_outcome: "finalized" }, rounds: [{ status: "completed", started: now - 490, elapsed: 60, review: issue(1) + issue(2) + end("CONTINUE", "Two gaps.") }, { status: "completed", started: now - 300, elapsed: 60, review: issue(2) + end("CONSENSUS", "One stays.") }] });
  const { d: debate, page: a } = await open(path.join(tmp, "agreed"));
  await pick(a);
  await a.waitFor("document.querySelectorAll('#rows .row').length === 3");
  const told = await a.evaluate("[document.querySelector('.tally').textContent, ...[...document.querySelectorAll('#rows .row:not(.head)')].map(r => `${r.querySelector('.slip').textContent} ${r.querySelector('.stt').firstChild.textContent} ${r.querySelector('.stt').className}`)]");
  assert.deepEqual(told, ["1/2 settled", "2 open stt c-finding", "1 closed stt c-ok"]);
  assert.ok(await a.evaluate("[...document.querySelectorAll('#rows .row:not(.head) .stt')].every(e => e.offsetWidth > 0)"), "how each ended shows, since that differs");
  await a.call("Page.close");
  await debate.close();
  const { page: p } = await open(root);
  await pick(p);
  const max = await p.evaluate("Number(document.querySelector('#scrub').max)");
  for (let k = 0; k < 40; k++) {
    await p.evaluate(`document.querySelector('#scrub').value = ${max * ((k * 7) % 40) / 40}; document.querySelector('#scrub').dispatchEvent(new Event('input'))`);
    const got = await p.evaluate("[...document.querySelectorAll('.log')].map(l => l.children.length)");
    assert.ok(got.every(n => n <= 3), `the log keeps to three lines: ${got}`);
  }
  // stop where the reviewer works and speaks, with elements made while paused
  await p.waitFor(`(() => { const s = document.querySelector('#scrub'); s.value = Number(s.value) >= ${max} - .2 ? 0 : Number(s.value) + .2; s.dispatchEvent(new Event('input')); return ${seat("Codex")}.querySelectorAll('.log p').length === 3 })()`);
  await nap(500);
  assert.deepEqual(await p.evaluate("[...new Set([...document.querySelectorAll('.log p, .say')].map(e => getComputedStyle(e).opacity))]"), ["1"]);
  // stopping right before a handoff stays there: a frame already asked for does not cross it
  const stays = await p.evaluate(`(async () => { const s = document.querySelector('#scrub'), play = document.querySelector('#play'), moved = [];
    for (let i = 0; i < 10; i++) { if (play.textContent !== 'Pause') play.click(); await new Promise(r => setTimeout(r, 60)); s.value = 2.292; s.dispatchEvent(new Event('input')); const at = s.value; await new Promise(r => setTimeout(r, 60)); moved.push(s.value !== at); }
    return moved.includes(true); })()`);
  assert.equal(stays, false);
  await clean(p, "log");
}

/** On a phone: slips ride the cable that is drawn, work shows, a lost server is said; and many tasks stay a list. */
async function phone() {
  const sess = name => path.join(tmp, name, "shop", ".cross-review", "sessions");
  const run = (name, n, reviewer, ago = 60, title = "Cart.") => writeSession(sess(name), `review-impl-20261222-00${n}`, { skill: "review-impl", mode: "working-tree", reviewer, created: now - ago, inputs: [`## USER_REQUEST\n${title}\n`], state: { caller, pid: process.pid }, rounds: [{ status: "running", started: now - ago + 10, elapsed: 0, acts: activity(4) }] });
  run("row", 1, "codex");
  const { d, page: q } = await open(path.join(tmp, "row"), 390, 844);
  await pick(q);
  await q.waitFor(`${seat("Codex")}?.querySelectorAll('.log p').length === 3`);
  const inside = sel => q.evaluate(`(() => { const m = document.querySelector('#mat').getBoundingClientRect(), b = document.querySelector('${sel}').getBoundingClientRect(); return b.width > 0 && b.left >= m.left && b.right <= m.right && b.top >= m.top && b.bottom <= m.bottom })()`);
  assert.ok(await inside("#mat .busy .log"), "the log is on the table");
  // in the app's narrow pane one task needs no scrolling: list, table and issues, and the log covers nobody
  await q.call("Emulation.setDeviceMetricsOverride", { width: 461, height: 804, deviceScaleFactor: 1, mobile: false });
  await nap(200);
  assert.ok(await q.evaluate("Math.max(document.querySelector('#rows').getBoundingClientRect().bottom, document.querySelector('#feed').getBoundingClientRect().bottom)") <= 804, "a task fits the pane");
  assert.deepEqual(await q.evaluate("(() => { const l = document.querySelector('.busy .log').getBoundingClientRect(); return [...document.querySelectorAll('.node .face, .node .who')].filter(e => { const b = e.getBoundingClientRect(); return b.bottom > l.top && b.top < l.bottom && b.right > l.left && b.left < l.right; }).map(e => e.className) })()"), [], "the log covers nobody");
  if (shots) await q.screenshot(path.join(shots, "v2-pane.png"), { fullPage: false });
  await q.call("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await nap(200);
  if (shots) await q.screenshot(path.join(shots, "v2-phone.png"), { fullPage: false });
  // the fullest table a phone shows: fourteen issues at the reviewer, a two-line wait, the log under them
  const gaps = Array.from({ length: 14 }, (_, i) => i + 10); // two figures: the widest slips
  writeSession(sess("full"), "review-impl-20261222-001", { skill: "review-impl", mode: "working-tree", reviewer: "claude", created: now - 300, inputs: ["## USER_REQUEST\nCart.\n", `## FIXED_ITEMS\n${gaps.map(n => `ISSUE-${n}: Gap ${n} — fixed`).join("\n")}\n\n## DISPUTED_ITEMS\nNone\n`], state: { caller: { name: "codex-mcp-client", title: "Codex" }, pid: process.pid }, rounds: [{ status: "completed", started: now - 290, elapsed: 60, review: gaps.map(n => issue(n)).join("") + verdict("REVISE", "Fourteen gaps.") }, { status: "running", started: now - 100, elapsed: 0, acts: activity(3) }] });
  // the fixture writes Codex's log; this reviewer's says it in its own words, line for line
  const output = path.join(sess("full"), "review-impl-20261222-001", "output.jsonl");
  const read = i => JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: `t${i}`, name: "Read", input: { file_path: `src/part-${i}.js` } }] } });
  fs.writeFileSync(output, `${fs.readFileSync(output, "utf8").trim().split("\n").map((_, i) => read(i)).join("\n")}\n`);
  const { d: full, page: u } = await open(path.join(tmp, "full"), 390, 844);
  await pick(u);
  await u.waitFor("document.querySelector('.busy .log')?.offsetHeight && document.querySelectorAll('.busy .tray .slip').length > 1");
  assert.deepEqual(await u.evaluate("(() => { const box = q => document.querySelector(q).getBoundingClientRect(), m = box('#mat'), l = box('.busy .log'); return [...document.querySelectorAll('.tray > *')].map(e => e.getBoundingClientRect()).filter(b => b.left < m.left || b.right > m.right || b.bottom > l.top).length })()"), 0, "every slip on a desk is whole");
  // a slip on its way passes behind the agents, wherever it is
  assert.equal(await u.evaluate("(() => { scrollTo({ top: 0, behavior: 'instant' }); const fly = document.querySelector('.lane .fly'); let covered = 0; for (let at = 0; at <= 100; at += 2) { fly.innerHTML = `<span class=\"slip t-finding\" style=\"left: ${at}%\">1</span>`; for (const m of document.querySelectorAll('.lane .mug')) { const b = m.getBoundingClientRect(); if (!document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest('.mug')) covered++; } } fly.innerHTML = ''; return covered })()"), 0, "a slip on its way passes behind the agents");
  await u.click("#live");
  await u.waitFor("document.querySelector('.busy .log')?.offsetHeight");
  if (shots) await u.screenshot(path.join(shots, "v2-full.png"), { fullPage: false });
  await u.call("Page.close");
  await full.close();
  // the task on its way: the slip's middle lies on the drawn cable, in screen pixels
  await q.click("#play");
  const off = await q.evaluate(`(() => { const s = document.querySelector('#scrub'); for (let v = 0; v < Number(s.max); v += .1) { s.value = v; s.dispatchEvent(new Event('input')); const f = document.querySelector('.flight .t-task'); if (!f || ${seat("Codex")}.className.includes('idle')) continue;
    const c = f.getBoundingClientRect(), m = document.querySelector('#mat').getBoundingClientRect(), l = document.querySelector('.cables line:not(.you)'), n = k => Number(l.getAttribute(k)), x = c.left + c.width / 2 - m.left, y = c.top + c.height / 2 - m.top;
    return Math.min(...Array.from({ length: 200 }, (_, i) => Math.hypot(n('x1') + (n('x2') - n('x1')) * i / 199 - x, n('y1') + (n('y2') - n('y1')) * i / 199 - y))); } return null })()`);
  assert.ok(off !== null && off < 4, `the slip is ${off}px off its cable`);
  writeSession(sess("row"), "review-impl-20261222-001", { skill: "review-impl", mode: "working-tree", created: now - 60, inputs: ["## USER_REQUEST\nCart.\n"], state: { caller }, rounds: [{ status: "completed", started: now - 50, elapsed: 20, review: issue(1) + verdict("REVISE", "One.") }] });
  await nap(500);
  await q.click("#live");
  await q.waitFor(`${seat("Claude Code")}.classList.contains('turn')`);
  assert.ok(await inside("#mat .turn .dots"), "the caller's three dots are on the table");
  // speech that is open while the window changes moves with its seat, and what a seat says of itself is never cut
  writeSession(sess("turn"), "review-impl-20261222-001", { skill: "review-impl", mode: "working-tree", created: now - 300, inputs: ["## USER_REQUEST\nMove the checkout.\n"], meta: "STALEMATE", state: { caller, ended_at: now - 5, end_outcome: "stalemate" }, rounds: [{ status: "completed", started: now - 290, elapsed: 60, review: issue(1) + verdict("REVISE", "The old address stops working too soon. ".repeat(3)) }] });
  const { d: turn, page: o } = await open(path.join(tmp, "turn"), 1440, 900);
  await pick(o);
  const edges = sel => o.evaluate(`(() => { const m = document.querySelector('#mat').getBoundingClientRect(), r = document.createRange(); return [...document.querySelectorAll('${sel}')].map(e => { r.selectNodeContents(e); const b = r.getBoundingClientRect(); return Math.round(Math.min(b.left - m.left, m.right - b.right)); }) })()`);
  const width = (w, h = 900) => o.call("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false }).then(() => nap(200));
  await o.waitFor(`(() => { const s = document.querySelector('#scrub'), said = () => ${seat("Codex")}?.querySelector('.say'); if (!said()) { s.value = Number(s.value) >= s.max - .1 ? 0 : Number(s.value) + .1; s.dispatchEvent(new Event('input')); } return said() })()`);
  await o.evaluate("window.mark = document.querySelector('.say')");
  for (const w of [1440, 1075, 1080, 390, 1241]) {
    await width(w);
    if (w >= 1080) assert.ok((await edges(".say p")).every(x => x >= 8), `${w}: the open bubble stays on the table`);
  }
  assert.equal(await o.evaluate("document.querySelector('.say') === mark"), true, "it is the same bubble");
  await width(761);
  await o.evaluate("const s = document.querySelector('#scrub'); s.value = s.max; s.dispatchEvent(new Event('input'))");
  assert.match(await o.evaluate(`${seat("You")}.textContent`), /Has a decision to make/);
  assert.ok((await edges(".who > span")).every(x => x >= 0), "a seat's line is whole");
  await clean(o, "turn");
  await o.call("Page.close");
  await turn.close();
  // a window that changes while the table is hidden still seats everyone where they belong
  await q.click("[data-mode=thread]");
  await q.call("Emulation.setDeviceMetricsOverride", { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
  await nap(200);
  await q.click("[data-mode=table]");
  await nap(200);
  assert.deepEqual(await q.evaluate("(() => { const m = document.querySelector('#mat').getBoundingClientRect(); return [...document.querySelectorAll('.node .face')].map(f => Math.round((f.getBoundingClientRect().left + 23 - m.left) / m.width * 100)) })()"), [13, 34, 62]);
  await clean(q, "phone");
  await d.close();
  await q.waitFor("/Lost the dashboard/.test(document.querySelector('#status').textContent) && document.querySelector('#status').offsetWidth > 0");
  await q.call("Page.close");

  // no task is left out, however many there are
  for (let n = 1; n <= 45; n++) writeSession(sess("crowd"), `review-impl-20261222-${String(n).padStart(3, "0")}`, { skill: "review-impl", mode: "working-tree", created: now - 60, inputs: [`## USER_REQUEST\nTask ${n}.\n`], state: { caller, pid: process.pid }, rounds: [{ status: "running", started: now - 50, elapsed: 0 }] });
  const { d: crowd, page: c } = await open(path.join(tmp, "crowd"), 1440, 960);
  await c.waitFor("document.querySelectorAll('.task').length === 45");
  await clean(c, "crowd");
  await c.call("Page.close");
  await crowd.close();

  // many tasks: small rows, all in sight, each one tappable, and picking one leaves the list as it is
  for (let n = 1; n <= 6; n++) run("many", n, n <= 3 ? "agy" : "codex", 60 * n, `Task ${n} with a title that is longer than its place, wherever it is shown.`);
  const { d: many, page: t } = await open(path.join(tmp, "many"), 390, 844);
  for (const [v, w] of [[t, 390], [await view(many, 768, 1024), 768], [await view(many, 1440, 960), 1440]]) {
    await v.waitFor("document.querySelectorAll('.task').length === 6");
    assert.ok(await v.evaluate("Math.max(...[...document.querySelectorAll('.task')].map(t => t.offsetHeight))") <= 80, `${w}: a task is one small row`);
    await v.evaluate("document.querySelectorAll('.lane')[4].focus(); document.activeElement.click()");
    assert.equal(await v.text("#h-title"), await v.text(".task.open .what"));
    assert.equal(await v.evaluate("document.activeElement === document.querySelectorAll('.lane')[4]"), true, `${w}: the picked task keeps the focus`);
    assert.equal(await v.count(".task"), 6);
    assert.deepEqual(await v.evaluate("[...document.querySelectorAll('.lane')].filter(e => { e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest('.lane') !== e; }).length"), 0, `${w}: every row is under the finger`);
    await clean(v, `many ${w}`);
    if (shots) { await v.evaluate("scrollTo(0, 0)"); await v.call("Page.bringToFront"); await nap(400); await v.screenshot(path.join(shots, `many-${w}.png`), { fullPage: false }); }
  }
}

/** How many tests: of each review, from its reviewer's commands, as far as its clock; and of the machine, from its queue. */
async function tests() {
  const root = path.join(tmp, "tests"), sess = path.join(root, "shop", ".cross-review", "sessions"), slot = "~/.agents/bin/test-slot";
  const run = (command, exit = 0) => ({ kind: "command", command, exit });
  const acts = [run("cat tests/cart.test.js"), run(`${slot} go test -run 'TestCart' ./internal/cart`), run("rg 'npm test' README.md"), run("cd web && npx vitest run", 1)];
  writeSession(sess, "review-impl-20261222-001", { skill: "review-impl", mode: "working-tree", created: now - 300, inputs: ["## USER_REQUEST\nCart.\n"], state: { caller, pid: process.pid }, rounds: [{ status: "running", started: now - 290, elapsed: 0, acts: [...acts, run("npm test")], openLast: true }] });
  let queue = { runs: [{ where: "shop", label: "go test", running: true, since: now - 65 }, { where: "orchard", label: "custom", running: false, since: now - 5 }], today: 12, more: false, failed: 2, ended: Array.from({ length: 100 }, (_, i) => ({ where: "shop", label: "vitest", at: now - 100 - i, took: 5, failed: !i })) };
  for (const [w, h] of [[1440, 900], [1280, 430], [823, 700], [390, 844]]) {
    const { d, page: p } = await open(root, w, h, { queue: () => queue });
    await p.waitFor("document.querySelectorAll('#ran .ranrow').length === 3");
    assert.match(await p.text(".task .tally"), /^No issues, 3 test runs$/);
    assert.equal(await p.text("#r-count span"), "3 runs, 1 failed");
    assert.deepEqual(await p.evaluate("[...document.querySelectorAll('#ran .ranrow')].map(r => [r.children[1].textContent, r.children[2].textContent])"), [["npm test", "running"], ["npx vitest run", "failed"], ["go test -run TestCart ./internal/cart", "ended"]]);
    assert.equal(await p.text("#t-count"), "1 running, 1 waiting");
    assert.match(await p.text("#t-runs"), /^shopgo testrunning 1:\d\dorchardwaiting 0:\d\d$/);
    assert.equal(await p.text("#t-today"), "12 finished today, 2 failed");
    // the finished tests open under those that run, which stay whole, and scroll in what is left
    await p.click("#tests summary");
    assert.deepEqual(await p.evaluate(`(() => { const r = document.querySelector('#t-runs'), d = document.querySelector('#tests details'); return [r.clientHeight >= r.scrollHeight && r.clientHeight >= 38, document.querySelector('#tests').offsetHeight <= Math.max(230, innerHeight * .3), d.scrollHeight > 1000 && d.clientHeight >= 15] })()`), [true, true, true], `${w}x${h}: the queue`);
    // and cost nothing while the table moves
    assert.ok(await p.evaluate("(() => { const real = Date.prototype.toLocaleTimeString, s = document.querySelector('#scrub'); let n = 0; Date.prototype.toLocaleTimeString = function (...a) { n++; return real.apply(this, a); }; for (let i = 0; i < 10; i++) { s.value = i / 10; s.dispatchEvent(new Event('input')); } Date.prototype.toLocaleTimeString = real; return n })()") < 100);
    await p.click("#tests summary"); await p.click("#live");
    // however low the window, the list can be brought into it, some rows high
    assert.deepEqual(await p.evaluate("(() => { const r = document.querySelector('#ran'); r.scrollIntoView({ block: 'end' }); const b = r.getBoundingClientRect(); return [r.clientHeight >= 60, b.top >= 0 && b.bottom <= innerHeight + 1] })()"), [true, true], `${w}: the review's tests are in reach`);
    // before the review was asked for nothing had run
    await p.evaluate("const s = document.querySelector('#scrub'); s.value = 0; s.dispatchEvent(new Event('input'))");
    assert.equal(await p.text("#r-count span"), "none run");
    await p.click("#live");
    if (shots) { await nap(400); await p.screenshot(path.join(shots, `tests-${w}.png`), { fullPage: false }); }
    await clean(p, `tests ${w}`);
    if (w === 390) { queue = { ...queue, today: 0, failed: 0, ended: null }; await p.waitFor("document.querySelector('#t-today').textContent === 'Finished tests cannot be read' && document.querySelector('#t-today').offsetHeight"); }
    if (w === 390) { queue = null; await p.waitFor("document.querySelector('#tests').hidden"); } // a machine without the queue
    await p.call("Page.close");
    await d.close();
  }
  // a replay shows a test running before it shows how it ended
  const slow = path.join(tmp, "slow", "shop", ".cross-review", "sessions"), id = "review-impl-20261222-001";
  writeSession(slow, id, { skill: "review-impl", mode: "working-tree", created: now - 400, inputs: ["## USER_REQUEST\nCart.\n"], state: { caller }, rounds: [{ status: "completed", started: now - 390, elapsed: 100, acts: [run("npm test", 1)], review: verdict("APPROVE", "Good.") }] });
  fs.writeFileSync(path.join(slow, id, "outputs", "times-round-001.jsonl"), [[2, 1], [3, 20], [4, 80], [6, 99]].map(([n, t]) => JSON.stringify([n, now - 390 + t])).join("\n"));
  const { page: s } = await open(path.join(tmp, "slow"));
  const told = await s.evaluate("(() => { const s = document.querySelector('#scrub'), seen = []; for (let v = 0; v <= Number(s.max); v += .25) { s.value = v; s.dispatchEvent(new Event('input')); const is = [document.querySelector('#r-count span').textContent, document.querySelector('#ran span')?.textContent].join(); if (seen.at(-1) !== is) seen.push(is); } return seen })()");
  assert.deepEqual(told, ["none run,", "1 run,running", "1 run, 1 failed,failed"]);
  await clean(s, "slow");
}

/** The picked session, wherever it goes while someone watches, pauses or picks another. */
async function follow() {
  const root = path.join(tmp, "follow"), sess = path.join(root, "shop", ".cross-review", "sessions");
  let skew = 0;
  const run = n => Array.from({ length: n }, () => ({ kind: "command", command: "npm test", exit: 0 }));
  const put = (n, tests, done = false) => writeSession(sess, `review-impl-20261222-00${n}`, { skill: "review-impl", mode: "working-tree", created: now - 100 * n, inputs: [`## USER_REQUEST\nCart ${n}.\n`], state: { caller, pid: process.pid }, rounds: [{ status: done ? "completed" : "running", started: now - 100 * n + 5, elapsed: done ? 60 + tests : 0, acts: run(tests), ...(done ? { review: verdict("APPROVE", "Good.") } : {}) }] });
  for (const n of [1, 2]) put(n, 1);
  const { page: p } = await open(root, 1280, 800, { now: () => Math.floor(Date.now() / 1000) + skew });
  await pick(p, 1);
  await p.waitFor("document.querySelector('#h-title').textContent === 'Cart 2.'");
  await p.click("#play");
  // another session's news leave Replay what it is
  put(1, 3);
  await p.waitFor(`/3 test runs/.test(${lane(1)}.textContent)`);
  assert.equal(await p.text("#play"), "Replay");
  await p.click("#play");
  assert.ok(await p.evaluate("Number(document.querySelector('#scrub').value) < 1"), "it starts over");
  await p.click("#live");
  // it ends and goes to the past while it is paused: the picture stands, and the end is one click away
  await p.click("#play");
  const picture = () => p.evaluate("['#h-title', '#h-meta', '#mat', '#rows', '#feed', '#r-count', '#ran', '#clock'].map(q => document.querySelector(q).textContent).join('|')");
  const still = await picture();
  skew = 5000;
  put(2, 2, true);
  await p.waitFor("document.querySelectorAll('.old').length === 1 && document.querySelector('#live').textContent === 'Show the result'");
  await nap(500);
  assert.equal(await picture(), still);
  assert.equal(await p.text("#play"), "Play", "there is more to see, not only the same again");
  await p.click("#play");
  await p.waitFor("/approved/.test(document.querySelector('#feed').textContent) && document.querySelector('#r-count span').textContent === '2 runs'");
  assert.equal(await p.evaluate("document.querySelector('#live').hidden"), true);
  // the same without a pause: the desk goes along
  await pick(p);
  await p.waitFor("document.querySelector('#h-title').textContent === 'Cart 1.'");
  // its files cannot be read at first: the page says so, and goes on trying
  await p.evaluate("window.real = fetch; window.fetch = async () => new Response('', { status: 503 })");
  put(1, 4, true);
  await p.waitFor("/Trying again/.test(document.querySelector('#status').textContent)");
  await p.evaluate("window.fetch = real");
  await p.waitFor("document.querySelector('#status').textContent === '' && document.querySelectorAll('.old').length === 2 && /approved/.test(document.querySelector('#feed').textContent) && document.querySelector('#r-count span').textContent === '4 runs'");
  // it changes in the past, too
  put(1, 6, true);
  await p.waitFor("document.querySelector('#r-count span').textContent === '6 runs'");
  // files that are there but cannot be read are no deletion
  const state = path.join(sess, "review-impl-20261222-001", "state.json"), whole = fs.readFileSync(state);
  fs.writeFileSync(state, "{");
  await p.waitFor("/Trying again/.test(document.querySelector('#status').textContent)");
  assert.equal(await p.text("#h-title"), "Cart 1.");
  fs.writeFileSync(state, whole);
  await p.waitFor("document.querySelector('#status').textContent === ''");
  // and one whose files are gone makes room for another
  fs.rmSync(path.join(sess, "review-impl-20261222-001"), { recursive: true });
  await p.waitFor("document.querySelector('#h-title').textContent === 'Cart 2.'");
  // the last one gone, nothing is left to follow: neither on the desk nor in the frame it was shown in
  await p.click("[data-mode=thread]");
  await p.waitFor("document.querySelector('#v-thread').contentWindow.document.querySelector('#thread .m')");
  const kept = path.join(sess, "review-impl-20261222-002");
  fs.renameSync(kept, path.join(root, "aside"));
  await p.waitFor("document.querySelector('#detail').hidden && !document.querySelector('#v-thread').getAttribute('src')");
  fs.renameSync(path.join(root, "aside"), kept);
  await p.waitFor("document.querySelector('#h-title').textContent === 'Cart 2.' && !document.querySelector('#detail').hidden");
  await clean(p, "follow");
  await p.call("Page.close");

  // the first moments: a past session picked before the list of running ones is there stays picked
  put(3, 1);
  const early = async source => {
    const q = await chrome.newPage(1280, 800);
    await q.call("Page.addScriptToEvaluateOnNewDocument", { source: `window.errs=[];addEventListener('error',e=>errs.push(e.message));addEventListener('unhandledrejection',e=>errs.push(String(e.reason)));${source}` });
    await q.goto(servers.at(-1).url);
    q.text = sel => q.evaluate(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
    return q;
  };
  const e = await early("const ES = EventSource, held = []; window.EventSource = class extends ES { addEventListener(n, f) { super.addEventListener(n, n === 'live' ? x => (window.go ? f(x) : held.push(() => f(x))) : f); } }; window.release = () => { window.go = true; held.forEach(f => f()); };");
  await e.waitFor("document.querySelector('.old')");
  await e.evaluate("document.querySelector('.old').click()");
  await e.waitFor("document.querySelector('#h-title').textContent === 'Cart 2.'");
  await e.evaluate("release()");
  await e.waitFor("document.querySelector('.task')");
  await nap(300);
  assert.deepEqual([await e.text("#h-title"), await e.evaluate("errs.join()")], ["Cart 2.", ""]);
  await e.call("Page.close");
  // Back to live while the end is still being read, or read again, does not lose it
  for (const [n, first] of [[5, "await new Promise(r => { window.letGo = r; }); return real(...a)"], [6, "return new Response('', { status: 503 })"]]) {
    skew = 0; put(n, 1);
    const b = await early("");
    await b.waitFor(`document.querySelector('[data-s$="-00${n}"]')`);
    await b.evaluate(`document.querySelector('[data-s$="-00${n}"]').click(); document.querySelector('#play').click(); window.real = fetch; window.asks = 0; window.fetch = async (...a) => { if (!asks++) { ${first}; } return real(...a); }`);
    skew = 5000; put(n, 3, true);
    await b.waitFor("window.asks === 1 && document.querySelector('.old')");
    await b.evaluate("document.querySelector('#live').click(); window.letGo?.()");
    await b.waitFor("document.querySelector('#r-count span').textContent === '3 runs' && /approved/.test(document.querySelector('#feed').textContent) && document.querySelector('#status').textContent === ''");
    assert.equal(await b.evaluate("errs.join()"), "");
    await b.call("Page.close");
  }
  // one that changes while it is opened shows what it became
  const c = await early("");
  await c.waitFor(`document.querySelector('.old[data-s$="-005"]')`);
  await c.evaluate(`document.querySelector('.old[data-s$="-006"]').click(); window.real = fetch; window.asks = 0; window.fetch = async (...a) => { const r = await real(...a); if (!asks++) await new Promise(x => { window.letGo = x; }); return r; }`);
  await nap(300);
  await c.evaluate(`asks = 0; document.querySelector('.old[data-s$="-005"]').click()`);
  await c.waitFor("window.letGo");
  const was = await c.evaluate(`document.querySelector('.old[data-s$="-005"]').textContent`);
  put(5, 9, true);
  await c.waitFor(`document.querySelector('.old[data-s$="-005"]').textContent !== ${JSON.stringify(was)}`).catch(() => {}); // the minute it ended may be the same
  await nap(500);
  await c.evaluate("letGo()");
  await c.waitFor("document.querySelector('#h-title').textContent === 'Cart 5.' && document.querySelector('#r-count span').textContent === '9 runs'");
  // and an answer about what it was meanwhile does not stay
  await c.evaluate("window.letGo = null; window.fetch = async (...a) => { const r = await real(...a); if (!window.letGo) await new Promise(x => { window.letGo = x; }); return r; }");
  const five = path.join(sess, "review-impl-20261222-005"), aside = path.join(root, "five"), row = `document.querySelector('.old[data-s$="-005"]')`, line = await c.evaluate(`${row}.outerHTML`);
  fs.cpSync(five, aside, { recursive: true, preserveTimestamps: true });
  writeSession(sess, "review-impl-20261222-005", { skill: "review-impl", mode: "working-tree", created: now - 500, inputs: ["## USER_REQUEST\nMeanwhile.\n"], state: { caller }, rounds: [{ status: "completed", started: now - 495, elapsed: 99, acts: run(2), review: verdict("APPROVE", "Good.") }] });
  await c.waitFor("window.letGo && /Meanwhile/.test(document.querySelector('#past').textContent)");
  fs.rmSync(five, { recursive: true }); fs.cpSync(aside, five, { recursive: true, preserveTimestamps: true });
  await c.waitFor(`${row}?.outerHTML === ${JSON.stringify(line)}`);
  await c.evaluate("letGo()");
  await nap(600);
  assert.deepEqual([await c.text("#h-title"), await c.text("#r-count span"), await c.text("#status")], ["Cart 5.", "9 runs", ""]);
  await c.call("Page.close");
  for (const n of [5, 6]) fs.rmSync(path.join(sess, `review-impl-20261222-00${n}`), { recursive: true });
  // a past one that opens by itself, slowly, does not take the place of a review that starts meanwhile
  fs.rmSync(path.join(sess, "review-impl-20261222-003"), { recursive: true });
  // one that cannot be read when the page opens does so as soon as it can
  const h = await early("const real = fetch; window.asks = 0; window.fetch = async (...a) => (asks++ ? real(...a) : new Response('', { status: 503 }));");
  await h.waitFor("/Could not open/.test(document.querySelector('#status').textContent)");
  await h.waitFor("document.querySelector('#h-title').textContent === 'Cart 2.' && document.querySelector('#status').textContent === ''");
  await h.call("Page.close");
  const f = await early("const real = fetch, gate = new Promise(r => { window.release = r; }); window.asks = 0; window.fetch = async (...a) => { asks++; const r = await real(...a); await gate; return r; };");
  await f.waitFor("window.asks > 0");
  put(4, 1);
  await f.waitFor("document.querySelector('#h-title').textContent === 'Cart 4.'");
  await f.evaluate("release()");
  await nap(400);
  assert.deepEqual([await f.text("#h-title"), await f.evaluate("errs.join()")], ["Cart 4.", ""]);
  // files that go while they are read do not open
  await f.evaluate("window.fetch = async (...a) => { const r = await real(...a); await new Promise(r => { window.letGo = r; }); return r; }; document.querySelector('.old').click()");
  await f.waitFor("window.letGo");
  fs.rmSync(path.join(sess, "review-impl-20261222-002"), { recursive: true });
  await f.waitFor("!document.querySelector('.old')");
  await f.evaluate("letGo()");
  await f.waitFor("/Could not open/.test(document.querySelector('#status').textContent)");
  assert.equal(await f.text("#h-title"), "Cart 4.");
  await f.call("Page.close");
  // a pick that fails before anything is open leaves its place to the review at work
  put(2, 1, true);
  const g = await early("const ES = EventSource, held = []; window.EventSource = class extends ES { addEventListener(n, f) { super.addEventListener(n, n === 'live' ? x => (window.go ? f(x) : held.push(() => f(x))) : f); } }; window.release = () => { window.go = true; held.forEach(f => f()); }; const gate = new Promise(r => { window.letGo = r; }); window.fetch = async () => { await gate; return new Response('', { status: 503 }); };");
  await g.waitFor("document.querySelector('.old')");
  await g.evaluate("document.querySelector('.old').click(); release()");
  await g.waitFor("document.querySelector('.task')");
  assert.equal(await g.evaluate("document.querySelector('#detail').hidden"), true, "its place is kept while it loads");
  await g.evaluate("letGo()");
  await g.waitFor("document.querySelector('#h-title').textContent === 'Cart 4.'");
  assert.match(await g.text("#status"), /Could not open/);
  assert.equal(await g.evaluate("errs.join()"), "");
}

/** The whole page as v1: its list and its session pages, live, with a way back; and v2 as it was left. */
async function whole() {
  const root = path.join(tmp, "whole");
  buildFixture(root, { now, livePid: process.pid });
  // long names of folders and models
  const deep = "apps/blueberry_dashboard_for_every_orchard_and_harbor_team_we_know_and_all_who_join_them_later_this_year/checkout-web";
  for (const at of [deep, "checkout-web"]) writeSession(path.join(root, at, ".cross-review", "sessions"), "review-impl-20261201-001", { skill: "review-impl", mode: "working-tree", created: now - 1000, meta: "APPROVE", inputs: ["## USER_REQUEST\nMove the checkout.\n"], state: { caller, model: "enterprise/region-a/vendor/team/project/acme/gpt-6.3-astra", effort: "xhigh", ended_at: now - 700, end_outcome: "finalized" }, rounds: [{ status: "completed", started: now - 900, elapsed: 60, review: verdict("APPROVE", "Good.") }] });
  for (const [w, h] of [[1440, 960], [761, 900], [461, 804]]) {
    const { d, page: p } = await open(root, w, h);
    await p.evaluate("[...document.querySelectorAll('.lane')].find(l => /phase 2/.test(l.textContent) && /Working/.test(l.textContent)).click()");
    // model and effort: in every row and over the table, the effort never cut
    assert.match(await p.text("#h-meta"), /^Round \d+, harbor-app, Codex default *(xhigh|high)$/);
    // the round and an overview of the issues: in the row and over the issues by what became of them
    assert.deepEqual(await p.evaluate("[...document.querySelectorAll('.lane')].filter(l => /Working/.test(l.textContent) && /phase 2/.test(l.textContent)).map(l => ['.round', '.tally'].map(q => l.querySelector(q).textContent.split(', ')[0]))"), [["Round 3", "2/3 settled"]]);
    assert.match(await p.text("#rows .head"), /^\d issues?, \d settled: \d [a-z]/);
    assert.deepEqual(await p.evaluate("[...document.querySelectorAll('.tally')].filter(e => e.scrollWidth > e.clientWidth).map(e => e.textContent)"), [], `${w}: rounds and issues are whole`);
    assert.deepEqual(await p.evaluate("['.lane .run', '#h-meta'].flatMap(q => [...document.querySelectorAll(q)].filter(e => { const t = e.querySelector('.eff'), a = t?.getBoundingClientRect(), b = e.getBoundingClientRect(); return !t || !/default|gpt/.test(e.textContent) || !a.width || a.right > b.right + 1; }).map(() => q))"), [], `${w}: model and effort`);
    // the round stays whole beside the longest model and folder
    await p.evaluate("[...document.querySelectorAll('.old')].find(o => /Move the checkout/.test(o.textContent)).click()");
    await p.waitFor("/enterprise/.test(document.querySelector('#h-meta').textContent)");
    // the past: one line each, and the picked one tells how it went, on what model and effort
    assert.deepEqual(await p.evaluate("(() => { const all = [...document.querySelectorAll('.old')], me = all.filter(o => o.querySelector('.how')), e = me[0].querySelector('.eff').getBoundingClientRect(), s = me[0].querySelector('.sum'); return [me.length, me[0].getAttribute('aria-current'), me[0].querySelector('.good').textContent, s.textContent, s.scrollWidth <= s.clientWidth, e.width > 0 && e.right <= me[0].getBoundingClientRect().right, all.filter(o => o !== me[0]).every(o => o.offsetHeight < 32 && /rounds?\\n.*(default|gpt)/.test(o.title))] })()"), [1, "true", "approved", "1 round", true, true, true], `${w}: the past`);
    for (const width of [w, 1075, 390]) {
      await p.call("Emulation.setDeviceMetricsOverride", { width, height: h, deviceScaleFactor: 1, mobile: false });
      assert.deepEqual(await p.evaluate("(() => { const m = document.querySelector('#h-meta'), b = m.querySelector('b'), e = m.querySelector('.eff').getBoundingClientRect(); return [b.textContent, b.offsetWidth > 40 && b.scrollWidth <= b.clientWidth, e.right <= m.getBoundingClientRect().right + 1] })()"), ["Round 1, ", true, true], `${width}: the round`);
    }
    await p.call("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await p.evaluate("[...document.querySelectorAll('.lane')].find(l => /phase 2/.test(l.textContent) && /Working/.test(l.textContent)).click()");
    await nap(200);
    const before = await p.evaluate("[...document.querySelectorAll('.node')].map(n => n.style.transform).join()");
    const frame = "document.querySelector('#v1').contentWindow", inside = js => p.evaluate(`(() => { const w = ${frame}, d = w.document; return ${js} })()`);
    // the picked task's own v1 page is open too: it is put away with v2
    await p.click("[data-mode=thread]");
    await p.waitFor("document.querySelector('#v-thread').contentWindow.document.querySelector('#thread .m')");
    const shown = q => inside(`w.getComputedStyle(d.querySelector('${q}')).display !== 'none'`);
    await p.click("[data-view=v1]");
    await p.waitFor(`${frame}.document.querySelector('#active tr[data-go]') && ${frame}.document.querySelector('#history tr[data-go]')`);
    assert.deepEqual(await p.evaluate("[document.querySelector('main').hidden, document.querySelector('[data-view=v1]').getAttribute('aria-pressed'), document.querySelector('[data-view=v2]').getAttribute('aria-pressed')]"), [true, "true", "false"]);
    assert.equal(await p.evaluate("document.querySelector('#v-thread').contentWindow.location.href"), "about:blank");
    assert.ok(await p.evaluate("document.documentElement.scrollHeight <= innerHeight"), `${w}: only the frame scrolls`);
    assert.ok(await inside("d.documentElement.scrollWidth <= w.innerWidth && d.querySelector('#f-search').getBoundingClientRect().right <= w.innerWidth"), `${w}: v1's filters fit`);
    if (shots) await p.screenshot(path.join(shots, `whole-${w}.png`), { fullPage: false });
    assert.ok(await inside("Math.min(...[...d.querySelectorAll('.sessions tr[data-go] td:nth-child(3)')].map(e => e.offsetWidth))") >= 130, `${w}: v1's session titles can be read`);
    // a new review joins the list by itself
    const id = `review-impl-20261222-0${{ 1440: 99, 761: 98, 461: 97 }[w]}`;
    writeSession(path.join(root, "harbor-app", ".cross-review", "sessions"), id, { skill: "review-impl", mode: "working-tree", created: now - 5, inputs: ["## USER_REQUEST\nJust in.\n"], state: { caller, pid: process.pid }, rounds: [{ status: "running", started: now - 4, elapsed: 0, acts: activity(2) }] });
    await p.waitFor(`${frame}.document.querySelector('#active tr[data-go$="${id}"]')`);
    // a session opens with its title, and the crumb leads back to the list
    await inside(`d.querySelector('#active tr[data-go$="${id}"]').click()`);
    await p.waitFor(`${frame}.document.querySelector('#d-title').textContent === 'Just in.' && ${frame}.document.querySelector('#thread .m')`);
    assert.deepEqual([await shown("#d-title"), await shown(".crumbs"), await shown(".top"), await shown("footer"), await inside("w.getComputedStyle(d.querySelector('#reveal').parentElement).display")], [true, true, false, false, "none"]);
    if (shots) await p.screenshot(path.join(shots, `whole-session-${w}.png`), { fullPage: false });
    await inside("d.querySelector('.crumbs a').click()");
    await p.waitFor(`${frame}.document.querySelector('#sessions').classList.contains('on')`);
    assert.deepEqual(await inside("[w.errs.join(), d.documentElement.scrollWidth <= w.innerWidth]"), ["", true]);
    await p.evaluate(`${frame}.location.hash = "#/s/${encodeURIComponent(deep)}/review-impl-20261201-001"`);
    await p.waitFor(`${frame}.document.querySelector('#d-ws').textContent === ${JSON.stringify(deep)}`);
    assert.ok(await inside("d.documentElement.scrollWidth <= w.innerWidth"), `${w}: a long folder wraps`);
    await inside("d.querySelector('.crumbs a').click()");
    // back to v2: the picked task sits where it sat, and v1 is unloaded, so its stream is closed
    await p.click("[data-view=v2]");
    await p.waitFor(`${frame}.location.href === 'about:blank'`);
    // and no step back brings a session to life in a frame nobody sees
    await p.evaluate("window.name = 'here'; history.back()");
    await nap(400);
    if (await p.evaluate("window.name") === "here" && await p.evaluate("Boolean(document.querySelector('#v1'))")) assert.equal(await p.evaluate(`${frame}.location.href`), "about:blank", "Back leaves the hidden frame alone");
    await p.click("[data-mode=table]");
    await nap(200);
    assert.deepEqual(await p.evaluate("[document.querySelector('main').hidden, document.querySelector('#v1').hidden, [...document.querySelectorAll('.node')].map(n => n.style.transform).join()]"), [false, true, before]);
    await clean(p, `whole ${w}`);
    await p.call("Page.close");
    await d.close();
  }
}

try {
  chrome = await launchChrome(bin, path.join(tmp, "chrome"));
  await { live, past, follow, sizes, log, phone, tests, whole }[names[0]]();
  console.log(`dashboard-v2-ui: ${names[0]} ok`);
} finally {
  await chrome?.close();
  await Promise.all(servers.map(d => d.close().catch(() => {})));
  fs.rmSync(tmp, { recursive: true, force: true });
}
