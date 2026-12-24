#!/usr/bin/env node
// Dashboard v3 (the map) in headless Chrome, on invented sessions that change while the page watches.
//
//   node tests/dashboard-v3-ui.mjs [--shots <dir>]        (CHROME=<path> to pick the browser)

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { startV2 } from "../dashboard-v2/server.mjs";
import { findChrome, launchChrome } from "./helpers/chrome.js";
import { writeSession } from "./helpers/dashboard-fixture.js";

const bin = findChrome();
if (!bin) { console.error("dashboard-v3-ui: no Chrome found; set CHROME=<path>"); process.exit(1); }
const shots = process.argv[2] === "--shots" ? process.argv[3] : null;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dash-v3-ui-")));
process.env.HOME = process.env.USERPROFILE = path.join(tmp, "home");
fs.mkdirSync(process.env.HOME);
const agents = process.env.CROSS_REVIEW_AGENTS_DIR = path.join(tmp, "agents"); // Settings → Testing writes there
fs.mkdirSync(path.join(agents, "run", "test-slot.d"), { recursive: true });
fs.writeFileSync(path.join(agents, "run", "test-slot.lock"), "");
// a folder outside the root with a review open now, its repository known from the archive
const FAR = path.join(tmp, "far # %é"), closedKey = "00000000-0000-4000-8000-000000000001";
fs.mkdirSync(path.join(process.env.HOME, ".cross-review", "history"), { recursive: true });

const MIN = 240; // the narrowest a reviewer card gets
const now = Math.floor(Date.now() / 1000), root = path.join(tmp, "work"), pid = process.pid;
const CC = { name: "claude-code", title: "Claude Code" }, CX = { name: "codex-mcp-client", title: "Codex" };
const TITLES = ["Cart total ignores the discount", "A failed payment keeps the lock", "Retry can charge twice <img src=x onerror=alert(1)>", "The empty cart has no way back", "Currency is rounded per line", "The coupon field takes any length", "Two tabs overwrite each other", "The receipt misses the tax", "Old carts are never removed", "The total flickers on load"];
const issue = (n, sev = "high") => `### ISSUE-${n}: ${TITLES[n - 1]}\n- Category: correctness\n- Severity: ${sev}\n- Location: src/checkout/cart.js:${n * 7}\n- Problem: Invented.\n\n`;
const verdict = (s, why) => `### VERDICT\n- Status: ${s}\n- Reason: ${why}\n`;
const acts = n => Array.from({ length: n }, (_, i) => ({ kind: "command", command: i % 3 ? `cat src/part-${i}.js` : `node --test tests/part-${i}.test.js`, exit: i === 3 ? 1 : 0 }));
const put = (ws, id, { caller = CC, model = "gpt-6.3-astra", effort = "xhigh", ago = 900, title, inputs = [], state = {}, at = root, ...more }) => writeSession(path.join(at, ws, ".cross-review", "sessions"), id, { skill: "review-impl", mode: "working-tree", created: now - ago, inputs: [`## USER_REQUEST\n${title}\n`, ...inputs], state: { caller, model, effort, ...state }, ...more });

const r1 = { status: "completed", started: now - 880, elapsed: 300, review: TITLES.map((_, i) => issue(i + 1, i % 3 ? "medium" : "high")).join("") + verdict("REVISE", "Ten gaps in the cart.") };
const fixes = `## FIXED_ITEMS\n${TITLES.slice(0, 6).map((t, i) => `ISSUE-${i + 1}: ${t} — fixed`).join("\n")}\n\n## DISPUTED_ITEMS\nISSUE-7: ${TITLES[6]} — by design\n`;
const cart = more => put("shop-web", "review-impl-20261222-001", { title: "Move the cart to the new checkout", inputs: [fixes], ...more });
cart({ state: { pid }, rounds: [r1, { status: "running", started: now - 250, elapsed: 0, acts: acts(7), openLast: true }] });
put("shop-web", "review-impl-20261222-002", { caller: CX, title: "Show the delivery date", effort: "high", ago: 700, rounds: [{ status: "completed", started: now - 690, elapsed: 200, review: issue(1) + issue(2, "medium") + verdict("REVISE", "Two gaps.") }] });
for (let i = 3; i < 8; i++) put("shop-web", `review-impl-20261222-00${i}`, { title: `Earlier change ${i} to the cart`, ago: 3600 * i, meta: "APPROVE", state: { ended_at: now - 3600 * i + 400, end_outcome: "finalized" }, rounds: [{ status: "completed", started: now - 3600 * i, elapsed: 300, review: verdict("APPROVE", "Fine.") }] });
put("harbor-app", "review-impl-20261222-001", { title: "Berth map loads in one request", effort: "medium", ago: 9000, meta: "APPROVE", state: { ended_at: now - 8000 }, rounds: [{ status: "completed", started: now - 9000, elapsed: 500, review: verdict("APPROVE", "Good.") }] });
put("orchard", "review-impl-20261222-001", { title: "Harvest report by week", caller: CX, ago: 20000, rounds: [{ status: "completed", started: now - 20000, elapsed: 500, review: issue(1) + verdict("REVISE", "One gap.") }] });
put("orchard", "review-impl-20261201-001", { title: "An older change", ago: 86400 * 3, meta: "APPROVE", state: { ended_at: now - 86400 * 3 }, rounds: [{ status: "completed", started: now - 86400 * 3, elapsed: 500, review: verdict("APPROVE", "Good.") }] });

let d, d2, chrome;
try {
  let queued = { error: false, runs: [{ label: "node --test", where: "shop-web", running: true, since: now - 20 }], today: 24, more: false, failed: 6, ended: [] };
  const queue = () => queued;
  let lists = 0; // how often a reviewer was asked for its models
  const slugs = ["gpt-6.3-astra", "gpt-6.3-terra"], desk = { catalogs: { codex: { listModels: async () => (lists++, slugs.map(slug => ({ slug, name: slug, efforts: ["low", "high", "xhigh"], defaultEffort: "high" }))), defaultModel: () => slugs[0], cliInfo: () => ({ version: "9.9.9", loggedIn: true }) } }, latestVersion: async () => "99.0.0" };
  d = await startV2({ root, tickMs: 200, queue, desk });
  chrome = await launchChrome(bin, path.join(tmp, "chrome"));
  let p = await chrome.newPage(1440, 860);
  const watch = page => page.call("Page.addScriptToEvaluateOnNewDocument", { source: "window.errs=[];addEventListener('error',e=>errs.push(e.message));addEventListener('unhandledrejection',e=>errs.push(String(e.reason)));addEventListener('securitypolicyviolation',e=>errs.push('csp '+e.violatedDirective));"
    // the streams a page opened, and the server's list of live sessions: it can come well after the past one it belongs to
    + "const add=EventSource.prototype.addEventListener;EventSource.prototype.addEventListener=function(n,f){(window.streams||=new Set).add(this);add.call(this,n,n==='live'?e=>setTimeout(f,window.slow||0,e):f)}" });
  await watch(p);
  const texts = sel => p.evaluate(`[...document.querySelectorAll(${JSON.stringify(sel)})].map(e => e.textContent)`);
  const click = sel => p.evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);
  // the filter is set by its words: its values are addresses
  const project = name => p.evaluate(`(s => { s.value = [...s.options].find(o => o.textContent === ${JSON.stringify(name)}).value; s.onchange(); })(document.querySelector('#folder'))`);
  const chosen = () => p.evaluate("document.querySelector('#folder').selectedOptions[0].textContent");
  const shot = name => shots && p.screenshot(path.join(shots, `v3-${name}.png`), { fullPage: false });
  const clean = async what => {
    assert.equal(await p.evaluate("errs.join()"), "", `${what}: no page errors`);
    assert.ok(await p.evaluate("document.documentElement.scrollWidth <= innerWidth"), `${what}: no sideways scroll`);
  };
  const CART = '.session[data-s="shop-web/review-impl-20261222-001"]';

  // from v2's header to the map
  await p.goto(d.url);
  await p.waitFor("document.querySelector('.modes a[href=\"/v3/\"]')");
  await click('.modes a[href="/v3/"]');
  await p.waitFor("location.pathname === '/v3/' && document.querySelectorAll('.session').length", 15000);
  assert.equal(await p.evaluate("document.querySelector('#pill').textContent"), "Live");

  // the counts: one works, one is answered, one never got its reply, six are done
  assert.deepEqual(await texts("#strip b"), ["1", "1", "1", "6"]);
  assert.deepEqual(await texts(".group header b"), ["shop-web", "harbor-app", "orchard"], "the folder at work comes first");
  // the one at work is picked by itself: who, round, issues, model, effort, what it does, and a ring that turns
  assert.match(await p.evaluate(`document.querySelector('${CART} .now').textContent`), /^Working \d+:\d\d$/);
  assert.equal(await p.evaluate(`document.querySelector('${CART} .tally').textContent`), "Round 2, 0/10 settled");
  assert.deepEqual(await p.evaluate(`(() => { const e = document.querySelector('${CART}'); return [e.querySelector('.run').textContent, e.querySelector('.act').textContent !== '', getComputedStyle(e.querySelector('.spin')).animationName, e.classList.contains('on')] })()`), ["gpt-6.3-astraxhigh", true, "orbit", true]);
  // its own tests, and the machine's: a failure is counted, a pass is not claimed
  assert.match(await p.evaluate(`document.querySelector('${CART}').textContent`), /3 test runs, 1 failed/);
  assert.deepEqual([await texts(".issues h3"), await texts(".ran span")], [["3 test runs, 1 failed in this review"], ["running", "failed", "ended"]]);
  const rings = () => p.evaluate("[...document.querySelectorAll('.ring')].map(e => [e.textContent, e.querySelector('[pathLength]')?.getAttribute('stroke-dasharray').split(' ').map(Math.round).join()])");
  assert.deepEqual(await rings(), [["86%Codex6 of 7 approved", "86,100"], ["6tests failedof 24 finished today, 1 running", "75,100"], ["13issues raised9 sessions", null]]);
  queued = { error: false, runs: [], today: 0, more: false, failed: 0, ended: null };
  await p.waitFor("/Testsfinished ones cannot be read, none running/.test(document.querySelector('#rings').textContent)");
  queued = null;
  await p.waitFor("document.querySelectorAll('.ring').length === 2");
  assert.equal(await p.evaluate("document.querySelectorAll('.agent.acts').length"), 1, "the agent that has to answer is lit");
  assert.deepEqual([(await texts(".issue")).length, await texts(".issues > button")], [8, ["2 more"]]);
  await click(".issues > button");
  assert.equal((await texts(".issue")).length, 10);
  assert.equal(await p.evaluate("document.querySelectorAll('img[src=x]').length"), 0, "titles are text");
  // no box lies on another, and every line has its two ends
  const overlaps = () => p.evaluate("(() => { const b = [...document.querySelectorAll('.node')].map(e => e.getBoundingClientRect()); return b.flatMap((a, i) => b.slice(i + 1).filter(c => a.left < c.right && c.left < a.right && a.top < c.bottom && c.top < a.bottom)).length })()");
  assert.equal(await overlaps(), 0);
  assert.equal(await p.evaluate("document.querySelectorAll('#edges path').length"), 3 + (await texts(".session")).length + 1);
  // it reads from left to right: you, the folder, its session, the issues
  const lefts = await p.evaluate(`['.you', '.group', '${CART}', '.issues'].map(q => document.querySelector(q).getBoundingClientRect()).map(b => [b.left, b.right])`);
  assert.ok(lefts.every(([l], i) => !i || l > lefts[i - 1][1]), JSON.stringify(lefts));
  assert.ok(await p.evaluate("[...document.querySelectorAll('#edges path')].every(e => e.getPointAtLength(0).x < e.getPointAtLength(e.getTotalLength()).x)"), "every line runs to the right");
  // the ring keeps turning while the clock beside it moves
  await p.evaluate(`window.spin = document.querySelector('${CART} .spin'); window.was = document.querySelector('${CART} .now').textContent`);
  await p.waitFor(`document.querySelector('${CART} .now').textContent !== was`);
  assert.ok(await p.evaluate(`spin === document.querySelector('${CART} .spin')`));
  await shot("dark");
  await clean("map");

  // the one that answers has a clock too, on its card and on its agent
  assert.match(await p.evaluate("document.querySelector('.session[data-s=\"shop-web/review-impl-20261222-002\"] .now').textContent"), /^Answering \d+:\d\d$/);
  assert.match(await p.evaluate("document.querySelector('.agent.acts small').textContent"), /^1 session\d+:\d\d$/);
  await p.evaluate("window.was = document.querySelector('.agent.acts .clock').textContent");
  await p.waitFor("(c => c !== was && document.querySelector('.session[data-s=\"shop-web/review-impl-20261222-002\"] .now').textContent === `Answering ${c}`)(document.querySelector('.agent.acts .clock').textContent)");
  // hours are told as such; at ten of them the words take a second line, and the cards below make room
  await p.evaluate(`(() => { const [m, s] = document.querySelector('${CART} .now').textContent.match(/\\d+/g).map(Number), on = (35998 - m * 60 - s) * 1000; window.real = Date.now; Date.now = () => real() + on; })()`);
  await p.waitFor(`/^Working 10:00:0\\d$/.test(document.querySelector('${CART} .now').textContent)`);
  assert.equal(await overlaps(), 0, "no card lies on another past ten hours");
  await p.evaluate("Date.now = real");
  await p.waitFor(`/^Working \\d:\\d\\d$/.test(document.querySelector('${CART} .now').textContent)`);

  // the review comes back: its slips fly, the counts and the log follow, the map stays where it is
  cart({ rounds: [r1, { status: "completed", started: now - 250, elapsed: 200, review: issue(8) + verdict("REVISE", "One is left.") }] });
  await p.waitFor("document.querySelectorAll('.fly').length > 1");
  const slipAt = () => p.evaluate("document.querySelector('.fly').getBoundingClientRect().left"), leaves = await slipAt();
  await nap(700);
  assert.ok(await slipAt() < leaves, "what the reviewer hands back flies to the left");
  await shot("fly");
  await p.waitFor("!document.querySelector('.fly')");
  assert.deepEqual(await texts("#strip b"), ["0", "2", "1", "6"]);
  assert.match((await texts(".entry .text"))[0], /^Codex /);
  assert.ok(await p.evaluate(`document.querySelector('${CART}').classList.contains('on')`));

  // a past one from the log: its issues are read, and it is on the map though it was folded away
  await p.evaluate("[...document.querySelectorAll('.entry')].find(e => /Harvest/.test(e.textContent)).click()");
  await p.waitFor("document.querySelectorAll('.issue').length === 1");
  assert.equal(await p.evaluate("document.querySelector('.session.on b').textContent"), "Harvest report by week");
  await p.evaluate("[...document.querySelectorAll('.entry')].find(e => /change 7/.test(e.textContent)).click()");
  await p.waitFor("/No issues raised/.test(document.querySelector('.issues').textContent)");
  assert.equal(await p.evaluate("document.querySelector('.session.on b').textContent"), "Earlier change 7 to the cart");
  await click('[data-tab="stuck"]');
  assert.deepEqual(await texts(".entry .head b"), ["Harvest report by week"]);
  await click('[data-tab="all"]');

  // a longer time and one folder
  await p.evaluate("(s => { s.value = '168'; s.onchange(); })(document.querySelector('#span'))");
  assert.deepEqual(await texts("#strip b"), ["0", "2", "1", "7"]);
  await project("orchard");
  assert.deepEqual([await texts("#strip b"), await texts(".group header b")], [["0", "0", "1", "1"], ["orchard"]]);
  await project("All projects");

  // dragging moves the map and picks nothing; Fit brings it back
  const at = () => p.evaluate("document.querySelector('#world').style.transform"), home = await at(), on = await p.evaluate("document.querySelector('.session.on').dataset.s");
  const mouse = (type, x, y) => p.call("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  const [x, y] = await p.evaluate("(b => [b.left + 60, b.top + 12])([...document.querySelectorAll('.session:not(.on)')].map(e => e.getBoundingClientRect()).find(b => b.top > document.querySelector('#map').getBoundingClientRect().top))");
  await mouse("mousePressed", x, y); await mouse("mouseMoved", x - 60, y + 20); await mouse("mouseReleased", x - 60, y + 20);
  assert.notEqual(await at(), home);
  assert.equal(await p.evaluate("document.querySelector('.session.on').dataset.s"), on);
  await click('[data-zoom="0"]');
  assert.equal(await at(), home);
  await mouse("mousePressed", x, y); await mouse("mouseReleased", x, y);
  assert.notEqual(await p.evaluate("document.querySelector('.session.on').dataset.s"), on, "a click picks");

  // let go outside the map before it was a drag: nothing sticks to the pointer
  await click('[data-zoom="0"]');
  const edge = await p.evaluate("document.querySelector('#map').getBoundingClientRect().right"), before = await at();
  await mouse("mousePressed", edge - 2, 700); await mouse("mouseMoved", edge + 1, 700); await mouse("mouseReleased", edge + 1, 700);
  await p.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: edge - 80, y: 700, buttons: 0 });
  assert.equal(await at(), before);

  await click(CART);
  await click("#theme");
  await shot("light");
  for (const [w, h] of [[1186, 662], [1920, 1080], [900, 800], [780, 800], [390, 844]]) {
    await p.call("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await nap(250);
    assert.equal(await overlaps(), 0, `${w}: boxes apart`);
    await clean(String(w));
    if (w > 760) assert.ok(await p.evaluate("(m => [...document.querySelectorAll('.issues, .session.on')].map(e => e.getBoundingClientRect()).every(b => b.left >= m.left && b.right <= m.right))(document.querySelector('#map').getBoundingClientRect())"), `${w}: the picked session and its issues are in sight from side to side`);
    await shot(String(w));
  }
  // the keyboard reaches a control of a panel taller than the map
  await p.call("Emulation.setDeviceMetricsOverride", { width: 900, height: 480, deviceScaleFactor: 1, mobile: false });
  await click(CART);
  await click('[data-zoom="0"]');
  assert.ok(await p.evaluate("document.querySelector('.issues [data-peek]').getBoundingClientRect().top < document.querySelector('#map').getBoundingClientRect().top"), "it starts out of sight");
  await p.evaluate("document.querySelector('#folder').focus()");
  for (const goal of [".issues [data-peek]", ".issues > button"]) {
    for (let i = 0; i < 40 && !await p.evaluate(`document.activeElement.matches('${goal}')`); i++) for (const type of ["keyDown", "keyUp"]) await p.call("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await nap(200);
    assert.ok(await p.evaluate(`(() => { const a = document.activeElement.getBoundingClientRect(), m = document.querySelector('#map').getBoundingClientRect(); return document.activeElement.matches('${goal}') && a.top >= m.top && a.bottom <= m.bottom && a.left >= m.left })()`), `${goal} is in sight when the keyboard reaches it`);
  }
  await p.call("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await nap(250);
  // on a phone a line of the log brings its session into sight
  await p.evaluate("[...document.querySelectorAll('.entry')].find(e => /Harvest/.test(e.textContent)).click()");
  await p.waitFor("(b => b.top >= 0 && b.bottom <= innerHeight)(document.querySelector('.session.on').getBoundingClientRect())");

  // ---------- one width for every reviewer card ----------
  const size = (w, h) => p.call("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  const rect = q => p.evaluate(`(b => ({ l: b.left, r: b.right, t: b.top, b: b.bottom, h: b.height }))(document.querySelector(${JSON.stringify(q)}).getBoundingClientRect())`);
  const widths = () => p.evaluate("[...new Set([...document.querySelectorAll('.session')].map(e => e.offsetWidth))]");
  const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1.6, `${what}: ${a} is not ${b}`);
  const pickedIn = () => p.evaluate("(m => [...document.querySelectorAll('.issues, .session.on')].map(e => e.getBoundingClientRect()).every(b => b.left >= m.left - 1 && b.right <= m.right + 1))(document.querySelector('#map').getBoundingClientRect())");
  await size(1440, 860);
  await click(CART);
  await click('[data-zoom="0"]');
  await click('[data-zoom="1.2"]');
  await nap(200);
  assert.deepEqual(await widths(), [324]);
  // the edge of a card nobody picked, one that is over: it follows the pointer on a map that is zoomed, and every card with it
  const OTHER = await p.evaluate("(m => [...document.querySelectorAll('.session.past')].map(e => [e.dataset.s, e.getBoundingClientRect()]).find(([, b]) => b.top > m.top && b.bottom < m.bottom)[0])(document.querySelector('#map').getBoundingClientRect())");
  const EDGE = `.grip[data-grip="${OTHER}"]`, SELF = `.session[data-s="${OTHER}"]`, still = await at();
  let g = await rect(EDGE), gx = (g.l + g.r) / 2, gy = g.t + 8, start = (await rect(SELF)).r;
  await mouse("mousePressed", gx, gy);
  await mouse("mouseMoved", gx + 30, gy);
  await mouse("mouseMoved", gx + 96, gy);
  near((await rect(SELF)).r, start + 96, "the edge under the pointer");
  assert.equal((await widths()).length, 1, "one width");
  assert.ok((await widths())[0] > 380);
  // the wheel, a second finger, the zoom buttons and news from the server: the map stays, and the edge stays with the pointer
  await p.call("Input.dispatchMouseEvent", { type: "mouseWheel", x: gx, y: gy, deltaX: 0, deltaY: 120 });
  await p.evaluate("(m => { const f = (n, x) => m.dispatchEvent(new PointerEvent(n, { pointerId: 99, bubbles: true, buttons: 1, clientX: x, clientY: 500 })); f('pointerdown', 300); f('pointermove', 400); f('pointerup', 400); })(document.querySelector('#map'))");
  await click('[data-zoom="1.2"]');
  await click('[data-zoom="0"]');
  put("harbor-app", "review-impl-20261222-002", { title: "News in the middle of a drag", ago: 60, state: { pid }, rounds: [{ status: "running", started: now - 50, elapsed: 0, acts: acts(2) }] });
  await p.waitFor("/News in the middle/.test(document.querySelector('#world').textContent)");
  assert.equal(await at(), still, "the map did not move");
  await mouse("mouseMoved", gx + 60, gy);
  near((await rect(SELF)).r, start + 60, "the edge after the news");
  await mouse("mouseReleased", gx + 60, gy);
  assert.deepEqual([await at(), await p.evaluate("document.querySelector('.session.on').dataset.s"), await overlaps()], [still, "shop-web/review-impl-20261222-001", 0], "the map as it was placed, nothing picked, no box on another");
  const kept = (await widths())[0];
  await p.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: gx + 200, y: gy, buttons: 0 });
  assert.deepEqual(await widths(), [kept], "let go is let go");
  // taken away by the system: nothing sticks, and the map can be dragged again
  g = await rect(EDGE); gx = (g.l + g.r) / 2; gy = g.t + 8;
  await mouse("mousePressed", gx, gy);
  await mouse("mouseMoved", gx + 20, gy);
  await p.evaluate("dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1 }))");
  const cut = await widths();
  await mouse("mouseMoved", gx + 90, gy);
  await mouse("mouseReleased", gx + 90, gy);
  assert.deepEqual(await widths(), cut);
  await mouse("mousePressed", x, y); await mouse("mouseMoved", x - 60, y + 20); await mouse("mouseReleased", x - 60, y + 20);
  assert.notEqual(await at(), still, "a drag moves the map again");
  // as narrow and as wide as it goes; on a map that places itself the picked one and its issues are whole
  await click('[data-zoom="0"]');
  const pull = async by => { const b = await rect(".session.on ~ .grip[tabindex='0']"), px = (b.l + b.r) / 2, py = Math.max(b.t, (await rect("#map")).t) + 8; await mouse("mousePressed", px, py); await mouse("mouseMoved", px + by, py); await mouse("mouseReleased", px + by, py); await nap(150); return (await widths())[0]; };
  // a map that places itself waits with that until the edge is let go
  const fitted = await at();
  g = await rect(EDGE); gx = (g.l + g.r) / 2; gy = g.t + 8; start = (await rect(SELF)).r;
  await mouse("mousePressed", gx, gy);
  await p.call("Input.dispatchMouseEvent", { type: "mouseWheel", x: gx, y: gy, deltaX: 60, deltaY: 0 }); // before the pointer has moved at all
  await mouse("mouseMoved", gx + 200, gy);
  near((await rect(SELF)).r, start + 200, "the edge on a fitted map");
  assert.equal(await at(), fitted);
  await mouse("mouseReleased", gx + 200, gy);
  assert.notEqual(await at(), fitted, "let go, it is fitted again");
  assert.equal(await pull(-900), MIN);
  assert.equal(await overlaps(), 0);
  assert.ok(await p.evaluate("[...document.querySelectorAll('.session')].every(e => { const b = e.getBoundingClientRect(); return [...e.querySelectorAll('*')].every(x => x.getBoundingClientRect().right <= b.right + 1) && (n => n.scrollWidth <= n.clientWidth + 1)(e.querySelector('.now')); })"), "nothing sticks out of the narrowest card, and its state is whole");
  await shot("narrow");
  const most = await pull(1500);
  assert.ok(most > 900 && await pickedIn(), `${most}`);
  await shot("wide");
  for (const [w, h] of [[1186, 662], [820, 1000]]) {
    await size(w, h);
    await nap(250);
    assert.ok((await widths())[0] < most && await pickedIn(), `${w}: as wide as there is room`);
    await clean(`wide ${w}`);
  }
  // the keys start from the width in effect, not from the one that waits for room
  const TAB = ".grip[tabindex='0']", value = () => p.evaluate(`Number(document.querySelector("${TAB}").ariaValueNow)`), key1 = async k => { for (const type of ["keyDown", "keyUp"]) await p.call("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: { Escape: 27, ArrowLeft: 37, ArrowRight: 39 }[k] }); };
  assert.deepEqual(await p.evaluate("[document.querySelectorAll('.grip').length === document.querySelectorAll('.session').length, document.querySelectorAll('.grip[tabindex=\"0\"]').length, [...document.querySelectorAll('.grip:not([tabindex=\"0\"])')].every(e => e.ariaHidden === 'true')]"), [true, 1, true], "one of them is a stop for the keyboard");
  await size(1440, 860);
  await nap(250);
  assert.deepEqual(await widths(), [most], "the room is back, and so is the width");
  await size(820, 1000);
  await nap(250);
  const held = (await widths())[0];
  await p.evaluate(`document.querySelector("${TAB}").focus()`);
  await key1("ArrowLeft");
  assert.deepEqual([await widths(), await value(), await p.evaluate("document.activeElement.role")], [[held - 16], held - 16, "separator"]);
  // on a map somebody zoomed, the edge stays in sight while the keys push it
  for (let i = 0; i < 14; i++) await key1("ArrowLeft");
  await click('[data-zoom="1.2"]'); await click('[data-zoom="1.2"]');
  const scale = () => p.evaluate("document.querySelector('#world').style.transform.match(/scale.*/)[0]"), k = await scale();
  for (let i = 0; i < 12; i++) await key1("ArrowRight");
  const [e1, m1] = [await rect(TAB), await rect("#map")];
  assert.ok(e1.l >= m1.l && e1.r <= m1.r, `the edge is in sight: ${JSON.stringify([e1, m1])}`);
  assert.equal(await scale(), k, "without fitting the map");
  // kept over a visit; what is no width, or no storage at all, is the first width again
  await size(1440, 860);
  await click('[data-zoom="0"]');
  const last = (await widths())[0], again1 = async () => { await p.goto(`http://127.0.0.1:${d.port}/v3/?${Math.random()}`); await p.waitFor("document.querySelectorAll('.session').length", 15000); };
  await again1();
  assert.deepEqual(await widths(), [last]);
  for (const bad of ["wide", "-5", "", "Infinity"]) {
    await p.evaluate(`localStorage.setItem('v3-card', '${bad}')`);
    await again1();
    assert.deepEqual(await widths(), [324], `kept: "${bad}"`);
  }
  const { identifier } = await p.call("Page.addScriptToEvaluateOnNewDocument", { source: "Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('no', 'SecurityError'); } })" });
  await again1();
  assert.ok(await pull(40) > 324, "without storage it still stretches");
  await clean("no storage");
  await p.call("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  await again1();
  await p.evaluate("(s => { s.value = '168'; s.onchange(); })(document.querySelector('#span'))"); // as it was before the page was loaded anew
  await click("#theme");

  // ---------- the small card: a thread as it runs, beside a map that lives on ----------
  {
    const CRATES = "orchard/review-impl-20261222-005", PEEK = ".thread[data-peek=\"" + CRATES + "\"]";
    const peek = () => p.evaluate("(e => ({ open: !e.hidden, title: e.querySelector('header b').textContent, now: e.querySelector('.now').textContent, spins: getComputedStyle(e.querySelector('.spin')).display !== 'none' }))(document.querySelector('#peek'))");
    const rows = () => texts("#feed > *"), streams = () => p.evaluate("[...streams].filter(s => s.readyState !== 2).length");
    const crates = (n, more = {}) => put("orchard", "review-impl-20261222-005", { title: "Count the crates", ago: 200, state: { pid }, rounds: [{ status: "running", started: now - 190, elapsed: 0, acts: acts(n) }], ...more });
    // two rounds that share a second: the handoff, what was done in that round, the answer, and the next
    crates(0, { inputs: ["## FIXED_ITEMS\nISSUE-1: fixed\n"], rounds: [{ status: "completed", started: now - 190, elapsed: 60, acts: acts(2), review: issue(1) + verdict("REVISE", "One gap.") }, { status: "running", started: now - 130, elapsed: 0, acts: acts(3).slice(1) }] });
    await p.waitFor(`document.querySelector('${PEEK}')`, 20000);
    const before = await rect("#map"), on = await p.evaluate("document.querySelector('.session.on').dataset.s");
    await click(PEEK);
    assert.deepEqual([(await peek()).open, (await peek()).title, (await peek()).spins], [true, "Count the crates", true]);
    assert.match((await peek()).now, /^Working \d+:\d\d$/);
    assert.deepEqual((await p.evaluate("[...document.querySelector('#feed').children].map(e => e.textContent.slice(e.querySelector('time').textContent.length).trim())")).map(t => (/^(You|Claude Code|Codex|Read|Ran)/.exec(t) || [t])[0]), ["You", "Claude Code", "Ran", "Read", "Codex", "Claude Code", "Read", "Read"]);
    assert.deepEqual([await streams(), await p.evaluate("document.querySelectorAll('iframe').length"), await p.evaluate("document.querySelector('.session.on').dataset.s"), await rect("#map")], [1, 0, on, before], "the map keeps its stream, its pick and its size");
    assert.equal(await p.evaluate("document.activeElement.textContent"), "Full thread");
    // time passes, and the reviewer goes on: nobody clicks
    await p.evaluate("window.was = document.querySelector('#peek .now').textContent");
    await p.waitFor("document.querySelector('#peek .now').textContent !== was");
    crates(150);
    await p.waitFor("/part-149/.test(document.querySelector('#feed').lastElementChild.textContent)");
    const end = "(e => e.scrollHeight - e.scrollTop - e.clientHeight <= 1)(document.querySelector('#feed'))";
    assert.ok(await p.evaluate(end), "it follows");
    await shot("peek");
    // scrolled up, the reader keeps the place, though the server sends the older lines anew by halves; the rest goes on
    await p.evaluate("(e => { e.scrollTop = 700; })(document.querySelector('#feed'))");
    await nap(100);
    const read1 = async () => p.evaluate("(e => [e.scrollTop, e.childElementCount, [...e.children].find(x => x.offsetTop >= e.scrollTop + e.offsetTop)?.textContent])(document.querySelector('#feed'))"), place = await read1();
    crates(151);
    await p.waitFor(`/part-150/.test(document.querySelector('.session[data-s="${CRATES}"] .act').textContent)`);
    await nap(300);
    assert.deepEqual(await read1(), place);
    await p.evaluate("(e => { e.scrollTop = e.scrollHeight; })(document.querySelector('#feed'))");
    await p.waitFor("/part-150/.test(document.querySelector('#feed').lastElementChild.textContent)");
    assert.ok(await p.evaluate(end));
    // a few pixels up is up as well, also when they come one by one
    for (let i = 0; i < 5; i++) { await p.evaluate("document.querySelector('#feed').scrollTop--"); await nap(40); }
    assert.equal(await p.evaluate("(e => Math.round(e.scrollHeight - e.scrollTop - e.clientHeight))(document.querySelector('#feed'))"), 5);
    crates(152);
    await p.waitFor(`/part-151/.test(document.querySelector('.session[data-s="${CRATES}"] .act').textContent)`);
    await nap(300);
    assert.ok(!/part-151/.test((await rows()).at(-1)));
    // a window that changes its size: who was at the end stays there, and who sees it all again gets the news again
    crates(7);
    await p.evaluate("(e => { e.scrollTop = e.scrollHeight; })(document.querySelector('#feed'))");
    await p.waitFor("/part-6/.test(document.querySelector('#feed').lastElementChild.textContent)");
    await size(844, 390);
    await nap(250);
    assert.ok(await p.evaluate(end), "still at the end in a low window");
    await p.evaluate("document.querySelector('#feed').scrollTop = 0");
    await nap(100);
    await size(820, 1400);
    await nap(250);
    crates(8);
    await p.waitFor("/part-7/.test(document.querySelector('#feed').lastElementChild.textContent)");
    await size(1440, 860);
    // another one picked, another project on show: it stays with its own, and goes on
    await click(CART);
    await project("shop-web");
    assert.equal(await p.evaluate(`document.querySelector('${PEEK}')`), null);
    crates(12);
    await p.waitFor("/part-11/.test(document.querySelector('#feed').lastElementChild.textContent)");
    assert.equal((await peek()).title, "Count the crates");
    await project("All projects");
    // it ends, and later runs again, the news of it in two parts
    const over = { status: "completed", started: now - 190, elapsed: 100, acts: acts(2), review: verdict("APPROVE", "All there.") };
    crates(0, { ago: 9000, meta: "APPROVE", state: { ended_at: now - 7000 }, rounds: [{ ...over, started: now - 8000 }] });
    await p.waitFor("document.querySelector('#peek .now').textContent === 'approved' && /returned the result/.test(document.querySelector('#feed').textContent)");
    assert.equal((await peek()).spins, false);
    await p.evaluate("window.slow = 200; window.shut = 0; new MutationObserver(() => shut++).observe(document.querySelector('#peek'), { attributeFilter: ['hidden'] })");
    fs.rmSync(path.join(root, "orchard", ".cross-review", "sessions", "review-impl-20261222-005"), { recursive: true });
    crates(4, { ago: 200, title: "Count the crates again" });
    await p.waitFor("/^Working/.test(document.querySelector('#peek .now').textContent) && /part-3/.test(document.querySelector('#feed').textContent)");
    assert.deepEqual([await p.evaluate("shut"), (await peek()).title], [0, "Count the crates again"], "it never closed, and it has the name of what it shows");
    // gone from the disk: no clock runs for it, and what was read stays
    fs.rmSync(path.join(root, "orchard", ".cross-review", "sessions", "review-impl-20261222-005"), { recursive: true });
    await p.waitFor("document.querySelector('#peek .now').textContent === 'Not in the list now'");
    await nap(1200);
    assert.deepEqual([await peek(), /part-3/.test((await rows()).join())], [{ open: true, title: "Count the crates again", now: "Not in the list now", spins: false }, true]);
    crates(5);
    await p.waitFor("/^Working/.test(document.querySelector('#peek .now').textContent)");
    await p.evaluate("window.slow = 0");
    // closed with the key: the keyboard is where it was, also when that button was drawn anew
    await p.evaluate("document.querySelector('#peek .close').focus()");
    await key1("Escape");
    assert.deepEqual([(await peek()).open, await p.evaluate("document.activeElement.dataset.peek")], [false, CRATES]);
    // its button lives a moment longer than the session: a click then opens nothing, and breaks nothing
    await p.evaluate(`(e => { e.dataset.peek = 'orchard/gone'; e.click(); e.dataset.peek = '${CRATES}'; })(document.querySelector('${PEEK}'))`);
    assert.equal((await peek()).open, false);
    await clean("a click on one that is gone");
    // one that cannot be read says so, and is asked for again
    await p.evaluate("window.real = fetch; window.fetch = async () => ({ ok: false })");
    const OLD = '.thread[data-peek="harbor-app/review-impl-20261222-001"]';
    await click(OLD);
    await p.waitFor("document.querySelector('#peek .now').textContent === 'This session cannot be read.'");
    await p.evaluate("window.fetch = real");
    await click(OLD);
    await p.waitFor("/returned the result/.test(document.querySelector('#feed').textContent)");
    await click("#peek .close");
    // Full thread, pressed while the keyboard was elsewhere: that is where the popup gives it back
    await click(PEEK);
    await p.evaluate("document.querySelector('#folder').focus()");
    await click("#peek [data-open]");
    await p.waitFor("/Count the crates/.test(document.querySelector('#popup iframe')?.contentDocument?.querySelector('#d-title')?.textContent)", 15000);
    assert.equal(await streams(), 0);
    await p.evaluate("document.querySelector('#popup .close').focus()");
    await key1("Escape");
    await p.waitFor("!document.querySelector('#popup').open && document.querySelector('#pill').textContent === 'Live'");
    assert.deepEqual([(await peek()).open, await p.evaluate("document.activeElement.textContent"), await streams()], [true, "Full thread", 1]);
    // all of it in one go: a wider card, the thread going on, only what runs, the whole thread and back; the width stays and the news goes on
    await click("#peek .close");
    crates(19); // more than the small card has room for: it opens at the end of it, and stays there
    await p.waitFor(`/part-18/.test(document.querySelector('.session[data-s="${CRATES}"] .act').textContent)`);
    await click('[data-zoom="0"]');
    const wider = await pull(60);
    assert.ok(wider > 340);
    await click(PEEK);
    await nap(200);
    assert.deepEqual([await widths(), await p.evaluate(end)], [[wider], true]);
    crates(20);
    await p.waitFor("/part-19/.test(document.querySelector('#feed').lastElementChild.textContent)");
    await click("#running");
    await click("#peek [data-open]");
    await p.waitFor("/Count the crates/.test(document.querySelector('#popup iframe')?.contentDocument?.querySelector('#d-title')?.textContent)", 15000);
    await click("#popup .close");
    await p.waitFor("!document.querySelector('#popup').open && document.querySelector('#pill').textContent === 'Live'");
    crates(23);
    await p.waitFor(`[document.querySelector('#feed').lastElementChild, document.querySelector('.session[data-s="${CRATES}"] .act')].every(e => /part-22/.test(e.textContent))`);
    assert.deepEqual([await widths(), (await peek()).open, await streams()], [[wider], true, 1]);
    await click("#running");
    // every size and both looks: the map is as large as without it, its buttons are at hand and the list has room
    for (const [w, h] of [[1440, 860], [1186, 662], [820, 1000], [900, 480], [844, 390], [390, 844]]) {
      await size(w, h);
      await nap(250);
      const open = await rect("#map");
      await click("#peek .close");
      await nap(150);
      if (w > 760) assert.deepEqual(await rect("#map"), open, `${w}: the map keeps its size`);
      await click(PEEK);
      await nap(150);
      await clean(`peek ${w}`);
      const [card, full1, close, feed] = [await rect("#peek"), await rect("#peek [data-open]"), await rect("#peek .close"), await rect("#feed")];
      assert.ok([full1, close].every(b => b.t >= card.t && b.b <= Math.min(card.b, h) && b.r <= card.r), `${w}x${h}: its buttons are in sight`);
      assert.ok(feed.h >= 60, `${w}x${h}: room for the list, ${feed.h}`);
      await p.evaluate("document.querySelector('#peek').scrollTop = 9999");
      assert.ok((await rect("#feed")).b <= (await rect("#peek")).b + 1, `${w}x${h}: the list can be reached`);
      if (w > 760) assert.ok((await rect("#peek")).l >= (await rect("#map")).r - 1 || (await rect("#peek")).t >= (await rect("#map")).b - 1, `${w}: not on the map`);
      else {
        await p.evaluate("scrollTo(0, 1e6)");
        assert.ok(await p.evaluate("document.querySelector('.entry:last-of-type').getBoundingClientRect().bottom <= document.querySelector('#peek').getBoundingClientRect().top || document.querySelector('#log').getBoundingClientRect().bottom <= document.querySelector('#peek').getBoundingClientRect().top"), "the end of the page can be reached");
        await p.evaluate("scrollTo(0, 0)");
        for (const q of [".session", ".thread", "#all"]) assert.ok(await p.evaluate(`(e => { e.focus(); return e.getBoundingClientRect().bottom <= document.querySelector('#peek').getBoundingClientRect().top; })([...document.querySelectorAll('${q}')].at(-1))`), `${q} is not under the card`);
        await p.evaluate("scrollTo(0, 0)");
      }
      for (const _ of [1, 2]) { await shot(`peek-${await p.evaluate("document.documentElement.dataset.theme")}-${w}`); await click("#theme"); }
    }
    await click("#peek .close");
    fs.rmSync(path.join(root, "orchard", ".cross-review", "sessions", "review-impl-20261222-005"), { recursive: true });
    fs.rmSync(path.join(root, "harbor-app", ".cross-review", "sessions", "review-impl-20261222-002"), { recursive: true });
    await p.waitFor(`!document.querySelector('${PEEK}')`);
  }

  // ---------- the popup: a thread and the list, on the shipped pages in the map's look ----------
  const inside = expr => p.evaluate(`(w => { const { document, location, getComputedStyle, innerWidth, errs } = w; return ${expr}; })(document.querySelector('#popup iframe').contentWindow)`);
  const until = expr => p.waitFor(`(w => { const { document, location, getComputedStyle, innerWidth, errs } = w; return ${expr}; })(document.querySelector('#popup iframe').contentWindow)`, 15000);
  const press = async q => { await p.evaluate(`(e => { e.focus(); e.click(); })(document.querySelector(${JSON.stringify(q)}))`); };
  const key = async k => { for (const type of ["keyDown", "keyUp"]) await p.call("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: { Escape: 27, ArrowLeft: 37, ArrowRight: 39 }[k] }); };
  const FULL = "#peek [data-open]", full = async q => { await press(q); await press(FULL); }; // from the small card to the whole thread
  const closed = "!document.querySelector('#popup').open && !document.querySelector('#popup iframe')";
  const boards = () => p.evaluate("[...streams].filter(s => s.readyState !== 2).length");
  const focused = () => p.evaluate("document.activeElement.dataset.open || document.activeElement.dataset.peek || document.activeElement.tagName");
  const open = (ws, id) => `#/s/${encodeURIComponent(ws)}/${id}`;
  await size(1440, 860);
  await click("#theme");
  const pear = more => put("services/pear-api", "review-impl-20261222-001", { title: "Pear prices in one call", caller: CX, ago: 300, rounds: [{ status: "completed", started: now - 290, elapsed: 100, acts: acts(3), review: issue(1) + issue(2) + verdict("REVISE", "Two gaps.") }], ...more });
  pear();
  const PEAR = open("services/pear-api", "review-impl-20261222-001"), THREAD = '.thread[data-peek="services/pear-api/review-impl-20261222-001"]';
  await p.waitFor(`document.querySelector('${THREAD}')`, 20000);
  const steps = await p.evaluate("history.length");
  const approvedOnce = { status: "completed", started: now - 86400 * 9, elapsed: 20, review: verdict("APPROVE", "Fine.") };
  // from the card of a session nobody picked: its own thread, and the page stays
  const shownOne = await p.evaluate("document.querySelector('.session.on').dataset.s");
  await full(THREAD);
  await until("document.querySelector('#d-title').textContent === 'Pear prices in one call' && document.querySelectorAll('#thread .finding').length === 2");
  assert.deepEqual([await p.evaluate("location.pathname"), await inside("location.pathname"), await boards()], ["/v3/", "/v1/v3", 0], "the map's stream rests: a browser has six for one address");
  assert.equal(await p.evaluate("document.querySelector('.session.on').dataset.s"), shownOne);
  await inside("document.querySelector('[data-past]').click()");
  await until("/Read 2 files/.test(document.querySelector('#past-1').textContent)");
  await inside("document.querySelector('[data-prompt]').click()");
  await until("/Invented prompt/.test(document.querySelector('#prompt-1')?.textContent)");
  await shot("thread");
  // the list and back again: its search stays, and the browser's way back is not filled with steps
  await inside("document.querySelector('.crumbs a').click()");
  await until("document.querySelectorAll('#active tr[data-go]').length === 3 && document.querySelectorAll('#history tr[data-go]').length");
  await inside("(e => { e.value = 'Harvest'; e.dispatchEvent(new Event('input', { bubbles: true })); })(document.querySelector('#f-search'))");
  await inside("document.querySelector('#history tr[data-go]').click()");
  await until("document.querySelector('#d-title').textContent === 'Harvest report by week' && document.querySelector('#thread .m')");
  await inside("document.querySelector('.crumbs a').click()");
  await until("document.querySelector('#sessions').classList.contains('on')");
  assert.deepEqual([await inside("document.querySelector('#f-search').value"), await inside("location.pathname + location.hash"), await p.evaluate("history.length")], ["Harvest", "/v1/v3#/", steps]);
  // one that is gone says so, without the facts of the one before
  await inside(`location.replace("/v1/v3${open("orchard", "review-impl-20261222-099")}")`);
  await until("document.querySelector('#thread .notfound')");
  assert.deepEqual([await inside("getComputedStyle(document.querySelector('#detail aside')).display"), await inside("document.querySelector('.crumbs a').getClientRects().length")], ["none", 1]);
  // Escape typed inside it closes it, and the keyboard is where it was
  await inside("document.querySelector('.crumbs a').focus()");
  await p.evaluate("document.querySelector('#popup iframe').focus()");
  await key("Escape");
  await p.waitFor(closed);
  await p.waitFor("document.querySelector('#pill').textContent === 'Live'");
  assert.deepEqual([await focused(), await boards()], [PEAR, 1]);

  // closed, opened and closed in one breath: one frame, one stream, never two
  await p.evaluate(`(() => { const o = document.querySelector('${FULL}'), x = document.querySelector('#popup .close'); o.click(); x.click(); o.click(); })()`);
  await until("document.querySelector('#thread .m')");
  await nap(300);
  assert.deepEqual([await p.evaluate("document.querySelectorAll('#popup iframe').length"), await boards(), await p.evaluate("document.querySelector('#pill').textContent")], [1, 0, "Paused"]);
  await p.evaluate(`(() => { const o = document.querySelector('${FULL}'), x = document.querySelector('#popup .close'); x.click(); o.click(); x.click(); })()`);
  await p.waitFor(`${closed} && document.querySelector('#pill').textContent === 'Live'`);
  await nap(300);
  assert.deepEqual([await p.evaluate("document.querySelectorAll('#popup iframe').length"), await boards()], [0, 1]);

  // what happened meanwhile is on the map, but does not fly in late; the keyboard stays with the session though the panel was drawn anew
  await click(CART);
  await p.evaluate("window.slow = 200; window.flew = 0; new MutationObserver(l => { flew += l.flatMap(m => [...m.addedNodes]).filter(e => e.classList?.contains('fly')).length; }).observe(document.querySelector('#world'), { childList: true })");
  await full(".issues [data-peek]");
  await until("document.querySelector('#d-title').textContent === 'Move the cart to the new checkout'");
  const r2 = { status: "completed", started: now - 250, elapsed: 200, review: issue(8) + verdict("REVISE", "One is left.") }, again = [fixes, "## FIXED_ITEMS\nISSUE-8: fixed\n"];
  fs.rmSync(path.join(root, "shop-web", ".cross-review", "sessions", "review-impl-20261222-001", "final.txt")); // as the runner does when a round starts
  cart({ inputs: again, state: { pid }, rounds: [r1, r2, { status: "running", started: now - 20, elapsed: 0, acts: acts(2) }] });
  await until("document.querySelector('#status').classList.contains('running')"); // the thread itself is live
  await p.evaluate("document.querySelector('#popup .close').click()");
  await p.waitFor(`${closed} && document.querySelector('${CART}').classList.contains('b-work')`);
  await nap(500);
  assert.deepEqual([await p.evaluate("flew"), await focused()], [0, open("shop-web", "review-impl-20261222-001")]);
  cart({ inputs: again, rounds: [r1, r2, { status: "completed", started: now - 20, elapsed: 15, review: verdict("REVISE", "Nearly.") }] });
  await p.waitFor("flew > 0");
  assert.match(await p.evaluate(`document.querySelector('${CART} .now').textContent`), /^(Answering|Reading the answer) \d+:\d\d$/);

  // the map kept to what runs, and the session it was opened from ended: closing the small card sends the keyboard to the list's button
  await click("#running");
  await full(THREAD);
  await until("document.querySelector('#thread .m')");
  pear({ meta: "APPROVE", state: { ended_at: now - 100, end_outcome: "finalized" }, rounds: [{ status: "completed", started: now - 290, elapsed: 100, review: verdict("APPROVE", "Fine.") }] });
  await until("document.querySelector('#status').classList.contains('approve')");
  for (const type of ["mousePressed", "mouseReleased"]) await p.call("Input.dispatchMouseEvent", { type, x: 4, y: 400, button: "left", clickCount: 1 }); // beside the popup
  await p.waitFor(`${closed} && !document.querySelector('${THREAD}')`);
  await nap(500);
  assert.equal(await focused(), PEAR, "the small card is still there");
  await key("Escape");
  assert.deepEqual([await focused(), await p.evaluate("document.querySelector('#peek').hidden")], ["#/", true]);
  await click("#running");

  // both pages in both looks, on every width, with words that have no place to break
  const LONG = `packages/${"checkout_".repeat(12)}service/src/index.js`;
  const SESSIONS = path.join(root, "harbor-app", ".cross-review", "sessions");
  writeSession(SESSIONS, "review-impl-20261222-009", { skill: "review-impl", mode: "branch", created: now - 200, state: { caller: CC, model: "gpt-6.3-astra", effort: "xhigh" },
    inputs: [`BASE_BRANCH: feat/${LONG}\n\n## USER_REQUEST\nMove ${LONG}\n\n| Point | Source | Tried |\n|---|---|---|\n| ${LONG} | ${LONG} | both sides |\n`, `## FIXED_ITEMS\nISSUE-1: ${LONG} — fixed\n`],
    rounds: [{ status: "completed", started: now - 190, elapsed: 50, review: issue(1).replace("Invented.", LONG) + verdict("REVISE", LONG) }, { status: "completed", started: now - 90, elapsed: 50, review: issue(1) + verdict("REVISE", "Again.") }] });
  const WIDE = '.thread[data-peek="harbor-app/review-impl-20261222-009"]';
  await p.waitFor(`document.querySelector('${WIDE}')`, 20000);
  const light = () => inside("getComputedStyle(document.body).backgroundColor.match(/\\d+/g).slice(0, 3).every(c => c > 200)");
  for (const [w, h] of [[1440, 860], [1186, 662], [820, 1000], [390, 844]]) {
    await size(w, h);
    for (const look of ["dark", "light"]) {
      assert.equal(await p.evaluate("document.documentElement.dataset.theme"), look);
      for (const [name, from, ready] of [["list", '#all', "document.querySelector('#history tr[data-go]')"], ["thread", WIDE, "document.querySelector('#thread .finding')"]]) {
        await (name === "list" ? press : full)(from);
        await until(ready);
        await nap(100);
        assert.equal(await light(), look === "light", `${name} ${w}: the ${look} look`);
        assert.ok(await inside("document.documentElement.scrollWidth <= innerWidth"), `${name} ${w}: no sideways scroll`);
        if (name === "thread") assert.deepEqual(await inside("[document.querySelector('#d-meta').textContent.includes('feat/packages'), ...[...document.querySelectorAll('#thread .tbl')].map(e => e.scrollWidth > e.clientWidth)]"), [true, true], `${w}: the long branch, and a wide table that scrolls in its own box`);
        if (name === "list") assert.ok(await inside("Math.min(...[...document.querySelectorAll('.sessions td:nth-child(3)')].filter(e => e.getClientRects().length).map(e => e.getBoundingClientRect().width)) >= 200"), `${w}: room for the titles`);
        // the same facts on every width: result, who, title, rounds, issues, model, time, when
        if (name === "list") assert.deepEqual(await inside("[...document.querySelector('#history tr[data-go]').cells].filter(e => e.getClientRects().length).length + document.querySelectorAll('#history tr:first-child .duo').length - [...document.querySelectorAll('#history tr:first-child .duo')].filter(e => e.getClientRects().length).length"), 9, `${w}: every fact, once`);
        assert.equal(await inside("errs.join()"), "", `${name} ${w}: no errors`);
        await shot(`popup-${name}-${look}-${w}`);
        await key("Escape");
        await p.waitFor(closed);
      }
      await click("#theme");
    }
    await clean(`popup ${w}`);
  }
  await click("#peek .close");

  // ---------- Settings: the shipped page in the popup ----------
  assert.deepEqual([lists, /read only/.test(await p.evaluate("document.querySelector('#where').textContent"))], [0, false], "no thread or list asked a reviewer for its models");
  await size(1440, 860);
  const conf = dir => { try { return JSON.parse(fs.readFileSync(path.join(dir, ".cross-review", "config.json"), "utf8")); } catch { return {}; } };
  const HOME = process.env.HOME, SHOP = path.join(root, "shop-web"), GEAR = '#settings-open';
  const pick = (q, v) => `(e => { e.focus(); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event("change", { bubbles: true })); })(document.querySelector(${JSON.stringify(q)}))`;
  const type = (q, v) => `(e => { e.focus(); e.value = ''; })(document.querySelector(${JSON.stringify(q)})), ${JSON.stringify(v)}`;
  const typed = async (q, v) => { await p.evaluate("document.querySelector('#popup iframe').focus()"); await inside(type(q, v)); await p.call("Input.insertText", { text: v }); };
  const banner = () => inside("document.querySelector('#save-state').className");
  const ready = "document.querySelector('#settings.on') && document.querySelector('#explain').textContent && document.querySelector('#f-model-set').options.length";
  // the page's saves wait until they are let go, or come back refused
  const hold = "(w => { const real = w.fetch; w.held = []; w.fetch = (u, o) => o?.method === 'POST' ? new Promise(r => w.held.push(r)).then(no => no ? new w.Response(JSON.stringify({ error: no }), { status: 400 }) : real(u, o)) : real(u, o); })(document.defaultView)";
  const letGo = no => inside(`document.defaultView.held.shift()(${no ? JSON.stringify(no) : ""})`);
  const heldNow = n => until(`document.defaultView.held.length === ${n}`);
  const enter = async () => { await press(GEAR); await until(ready); };
  const ways = {
    cross: () => p.evaluate("document.querySelector('#popup .close').click()"),
    "Escape inside": async () => { await p.evaluate("document.querySelector('#popup iframe').focus()"); await key("Escape"); },
    "Escape outside": async () => { await p.evaluate("document.querySelector('#popup .close').focus()"); await key("Escape"); },
    beside: async () => { for (const type of ["mousePressed", "mouseReleased"]) await p.call("Input.dispatchMouseEvent", { type, x: 4, y: 400, button: "left", clickCount: 1 }); },
    "the system": () => p.evaluate("document.querySelector('#popup').requestClose()"),
  };
  const isOpen = () => p.evaluate("document.querySelector('#popup').open");

  // the plain way: a global value, one of a workspace outside the root, and back on the map with the keyboard where it was
  put(".", "review-impl-20261222-001", { at: FAR, title: "Reviewed elsewhere", state: { pid }, ago: 100, rounds: [{ status: "running", started: now - 90, elapsed: 0, acts: [] }] });
  fs.writeFileSync(path.join(HOME, ".cross-review", "history", `${closedKey}.json`), JSON.stringify({ v: 1, history_key: closedKey, id: "review-impl-20261015-901", skill: "review-impl", workspace: FAR, title: "Closed.", state: "approve", rounds: 1, issues: "", issueCount: 0, model: null, reviewer: "codex", reviewerSeconds: 9, createdAt: now - 9000, endedAt: now - 8900 }));
  await p.waitFor("/Reviewed elsewhere/.test(document.querySelector('#world').textContent)", 20000);
  await enter();
  assert.deepEqual(await inside("[location.pathname, [...document.querySelectorAll('#avatars-block, .top, footer')].some(e => e.getClientRects().length), document.querySelector('#update-help').textContent.length > 0, document.querySelector('#f-ts-jobs').value]"), ["/v1/settings", false, true, "2"]);
  const backs = await p.evaluate("history.length");
  await inside(pick("#f-reviewer-set", "claude"));
  await until("document.querySelector('#save-state').classList.contains('saved')");
  assert.deepEqual(conf(HOME), { reviewer: "claude" });
  await inside(pick("#ws", FAR));
  await until(`decodeURIComponent(location.hash) === '#/settings/${FAR}' && document.querySelector('#explain').textContent.includes('far # %é')`);
  await inside(pick("#f-effort-set", "low"));
  await until("document.querySelector('#save-state').classList.contains('saved')");
  await ways["Escape inside"]();
  await p.waitFor(`${closed} && document.querySelector('#pill').textContent === 'Live'`);
  assert.deepEqual([conf(HOME), conf(FAR), await p.evaluate("document.activeElement.id"), await p.evaluate("history.length"), lists > 0], [{ reviewer: "claude" }, { reviewers: { claude: { effort: "low" } } }, "settings-open", backs, true]);

  fs.rmSync(path.join(HOME, ".cross-review", "history", `${closedKey}.json`)); // the maps below have folders of their own

  // whichever way it is closed: what is typed is saved first, and nothing more can be typed meanwhile
  let wait = 20;
  for (const [way, go] of Object.entries(ways)) {
    await enter();
    await inside(hold);
    await typed("#f-ts-wait", String(++wait));
    await go();
    await heldNow(1);
    await go(); // impatient
    await nap(150);
    assert.deepEqual([await isOpen(), await inside("document.querySelector('.form').closest('[inert]') !== null || document.querySelector('.form').inert"), await inside("document.querySelector('#save-state').closest('[inert]')")], [true, true, null], `${way}: waits for the save`);
    await letGo();
    await p.waitFor(closed);
    assert.match(fs.readFileSync(path.join(agents, "test-slot.conf"), "utf8"), new RegExp(`^TEST_SLOT_WAIT=${wait}$`, "m"), way);
  }
  // refused: it stays, says why, can be edited again; closing once more lets it go
  for (const [way, go] of Object.entries(ways)) {
    await enter();
    await inside(hold);
    await inside(pick("#f-showplans", "on"));
    await go();
    await heldNow(1);
    await letGo("Invented refusal.");
    await until("document.querySelector('#save-state').classList.contains('failed')");
    await nap(150);
    assert.deepEqual([await isOpen(), await inside("/Invented refusal/.test(document.querySelector('#save-state').textContent)"), await inside("document.querySelectorAll('[inert]').length")], [true, true, 0], `${way}: stays with the reason`);
    await go();
    await p.waitFor(closed);
  }
  assert.equal(conf(HOME).open_plans, undefined);

  // another level while a save is on its way: it waits, then what is changed next goes to the level that shows
  await enter();
  await inside(hold);
  await inside(pick("#f-reviewer-set", "agy"));
  await inside(pick("#ws", SHOP));
  await nap(150);
  assert.deepEqual(await inside("[location.hash, document.querySelector('.form').inert]"), ["#/settings", true]);
  await letGo();
  await until(`decodeURIComponent(location.hash) === '#/settings/${SHOP}' && document.querySelector('input[value=workspace]').checked && !document.querySelector('.form').inert`);
  await until(ready);
  await inside(pick("#f-follow", "off"));
  await heldNow(1);
  await letGo();
  await until("document.querySelector('#save-state').classList.contains('saved')");
  assert.deepEqual([conf(HOME), conf(SHOP)], [{ reviewer: "agy" }, { open_dashboard: false }]);
  // refused before the click on the other level even lands: still here, still what was typed; the second click goes
  const TO_GLOBAL = "document.querySelector('input[name=scope][value=global]').click()";
  await inside(pick("#f-showplans", "on"));
  await heldNow(1);
  await letGo("Invented refusal.");
  await until("document.querySelector('#save-state').classList.contains('failed')");
  await inside(TO_GLOBAL);
  await nap(150);
  assert.deepEqual(await inside("[decodeURIComponent(location.hash), document.querySelector('input[value=workspace]').checked, document.querySelector('#ws').value, document.querySelector('#f-showplans').value]"), [`#/settings/${SHOP}`, true, SHOP, "on"]);
  await inside(TO_GLOBAL);
  await until("location.hash === '#/settings' && document.querySelector('input[value=global]').checked");
  assert.equal(await p.evaluate("history.length"), backs);
  await ways.cross();
  await nap(150);
  if (await isOpen()) await ways.cross();
  await p.waitFor(closed);

  // a warning beside a save that worked is read before it goes, also when the page, which reads the files again after a
  // step, clears it: just before the way out, or just after it was held
  fs.writeFileSync(path.join(SHOP, ".cross-review", ".gitignore"), "*\n!mine\n");
  await size(390, 844);
  const lateGet = async () => { await until("document.defaultView.late"); await inside("(w => { const go = w.late; w.late = null; go(); })(document.defaultView)"); };
  const cleared = "!document.querySelector('#plans-warn').textContent";
  const inSight = "(e => /edited by hand/.test(e.textContent) && getComputedStyle(e).opacity === '1' && e.getBoundingClientRect().left >= 0 && e.getBoundingClientRect().bottom <= innerHeight)(document.querySelector('#save-state'))";
  for (const [order, value] of [["before", "on"], ["after", "off"]]) {
    await enter();
    await inside("(w => { const real = w.fetch; w.fetch = (u, o) => u === '/api/settings' && !o ? new Promise(r => { w.late = r; }).then(() => real(u)) : real(u, o); })(document.defaultView)");
    await inside(pick("#ws", SHOP));
    await until("document.querySelector('#explain').textContent.includes('shop-web')");
    await inside(pick("#f-plans", value));
    await until("document.querySelector('#plans-warn').textContent && document.querySelector('#save-state').classList.contains('saved')");
    const again = async () => { await lateGet(); await lateGet(); await until(cleared); }; // asked twice, since a save came in between
    if (order === "before") await again();
    await ways.cross();
    if (order === "after") await again();
    await until(inSight);
    await nap(2700); // past the time a "Saved" shows
    assert.deepEqual([await isOpen(), await inside(inSight)], [true, true], `cleared ${order}: held, with the reason in sight`);
    await shot("popup-settings-held");
    // it lies over no button at the end of the page, and one line for each of many folders scrolls inside it
    for (const lines of [1, 27]) {
      await inside(`document.querySelector('#save-state').textContent = Array(${lines}).fill('.cross-review/.gitignore of shop-web was edited by hand; it was not changed.').join('\\n')`);
      await inside("document.defaultView.scrollTo(0, 1e6)");
      assert.deepEqual(await inside("(b => [b.top >= 0, b.bottom <= innerHeight, ...[...document.querySelectorAll('.actions > *')].filter(e => e.getClientRects().length).map(e => e.getBoundingClientRect().bottom <= b.top)])(document.querySelector('#save-state').getBoundingClientRect())"), [true, true, true, true], `${lines} lines: in sight, over no button`);
      assert.equal(await inside("(e => e.scrollHeight > e.clientHeight + 1 && getComputedStyle(e).overflowY === 'auto' && getComputedStyle(e).pointerEvents === 'auto')(document.querySelector('#save-state'))"), lines > 1);
    }
    await ways.cross();
    await p.waitFor(closed);
  }
  await size(1440, 860);

  // nothing to click before the settings are there, and a failure to load them is said
  await p.call("Page.addScriptToEvaluateOnNewDocument", { source: "if (location.pathname === '/v1/settings') { const real = fetch; window.fetch = (u, o) => u === '/api/settings' && parent.stuck ? new Promise(r => { parent.free = () => r(new Response('', { status: 500 })); }) : real(u, o); }" });
  await p.evaluate("window.stuck = true");
  await press(GEAR);
  await p.waitFor("window.free");
  assert.deepEqual(await inside("[...document.querySelectorAll('#settings :is(input, select, button, a, summary)')].filter(e => e.getClientRects().length).length"), 0);
  assert.match(await inside("getComputedStyle(document.querySelector('#explain'), '::before').content"), /Loading/);
  await p.evaluate("free(); window.stuck = false");
  await until("/could not be loaded/.test(document.querySelector('#settings-error').textContent)");
  assert.equal(await inside("[...document.querySelectorAll('#settings :is(input, select, button)')].filter(e => e.getClientRects().length).length"), 0);
  await ways.cross();
  await p.waitFor(closed);

  // every width, both looks, both levels
  writeSession(path.join(root, "a-folder-with-a-name-that-goes-on-and-on-without-a-stop-anywhere", ".cross-review", "sessions"), "review-impl-20261201-001", { skill: "review-impl", mode: "working-tree", created: now - 86400 * 9, inputs: ["## USER_REQUEST\nLong.\n"], state: { caller: CC, ended_at: now - 86400 * 9 }, meta: "APPROVE", rounds: [approvedOnce] });
  const MODEL = "enterprise_code_review_instruct_snapshot_20261015";
  fs.writeFileSync(path.join(HOME, ".cross-review", "config.json"), JSON.stringify({ reviewers: { codex: { model: MODEL, skills: { "review-plan": { model: `${MODEL}_${MODEL}` } } } } }));
  for (const [w, h] of [[1440, 860], [1186, 662], [820, 1000], [390, 844]]) {
    await size(w, h);
    for (const look of ["dark", "light"]) {
      assert.equal(await p.evaluate("document.documentElement.dataset.theme"), look);
      await enter();
      for (const level of ["global", "workspace"]) {
        if (level === "workspace") { await inside("document.querySelector('input[name=scope][value=workspace]').click()"); await until("/^#.settings.+/.test(location.hash) && document.querySelector('input[value=workspace]').checked"); }
        await nap(100);
        assert.equal(await light(), look === "light", `settings ${w}: the ${look} look`);
        assert.ok(await inside("document.documentElement.scrollWidth <= innerWidth"), `settings ${level} ${w}: no sideways scroll`);
        assert.match(await inside("getComputedStyle(document.querySelector('#f-follow ~ .help'), '::after').content"), /not on this map/);
        const tall = await inside("[...new Set([...document.querySelectorAll('#settings :is(select, input:not([type=radio], [type=checkbox], [type=file]), button)')].filter(e => e.getClientRects().length).map(e => Math.round(e.getBoundingClientRect().height)))]");
        assert.equal(tall.length, 1, `settings ${level} ${w}: fields of one height, not ${tall}`);
        assert.ok(await inside("[...document.querySelectorAll('#settings button')].every(e => e.scrollHeight <= e.clientHeight + 1)"), `settings ${level} ${w}: the words fit their buttons`);
        assert.equal(await inside("errs.join()"), "", `settings ${w}: no errors`);
        await shot(`popup-settings-${level}-${look}-${w}`);
        await inside("document.querySelector('.actions details').open = true");
        assert.ok(await inside("[...document.querySelectorAll('#settings *')].filter(e => e.getClientRects().length).every(e => { const b = e.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth; })"), `settings ${level} ${w}: nothing past either edge, the file shown`);
        if (w <= 820 || w === 1440) { await inside("document.querySelector('.actions').scrollIntoView({ block: 'end' })"); await nap(50); await shot(`popup-settings-${level}-${look}-${w}-end`); }
      }
      await key("Escape");
      await p.waitFor(closed);
      await click("#theme");
    }
    await clean(`settings ${w}`);
  }
  await p.call("Page.close");

  // ---------- sessions that change sides, folders with awkward names, long logs ----------
  const other = path.join(tmp, "other");
  let ahead = 0;
  const clock = () => Math.floor(Date.now() / 1000) + ahead;
  const one = (ws, id, more) => put(ws, `review-impl-20261222-${id}`, { at: other, ...more });
  const approved = { status: "completed", started: now - 30, elapsed: 20, review: verdict("APPROVE", "Fine.") };
  const asked = { status: "completed", started: now - 100, elapsed: 50, acts: acts(1), review: issue(1) + verdict("REVISE", "One gap.") };
  one("gamma", "001", { title: "Just approved", ago: 40, rounds: [approved] });
  one("alpha", "002", { title: "Second round", ago: 110, // sent in the very second the first one ended
    inputs: ["## FIXED_ITEMS\nISSUE-1: fixed\n"], state: { pid, model: "acme/very-long-provider-name/gpt-6.3-astra" }, rounds: [{ ...asked, elapsed: 6 }, { status: "running", started: now - 94, elapsed: 0, acts: [] }] });
  const never = path.join(other, "beta", ".cross-review", "sessions", "review-impl-20261222-001");
  fs.mkdirSync(never, { recursive: true });
  fs.writeFileSync(path.join(never, "state.json"), JSON.stringify({ skill_name: "review-impl", round: 0, created_at: now - 60, ended_at: now - 50, reviewer: "codex" }));
  one("beta", "002", { title: "Waits for its agent", ago: 110, rounds: [asked] });
  one("beta", "003", { title: "Waits longer", ago: 500, rounds: [{ ...asked, started: now - 450 }] });
  one("delta", "001", { title: "Reads the answer", ago: 105, inputs: ["## FIXED_ITEMS\nISSUE-1: fixed\n"], rounds: [{ ...asked, elapsed: 20 }, { status: "completed", started: now - 60, elapsed: 10, review: verdict("REVISE", "Nothing new.") }] });
  one("delta", "003", { title: "Asked by an odd one", caller: { name: "client\rpreview" }, ago: 103, rounds: [asked] }); // HTML makes a line feed of that
  one("delta", "002", { title: "Stopped halfway", ago: 100, rounds: [{ status: "stopped", started: now - 95, elapsed: 20 }] });
  for (let i = 1; i <= 130; i++) one("folders", String(i).padStart(3, "0"), { title: `Old change ${i}`, ago: 4000 + i * 10, rounds: [{ status: "completed", started: now - 4000 - i * 10, elapsed: 5, review: verdict("APPROVE", "Fine.") }], meta: "APPROVE", state: { ended_at: now - 3900 - i * 10 } });
  for (let i = 1; i <= 7; i++) one(`small-${i}`, "001", { title: `Small ${i}`, ago: 9000 + i, rounds: [{ status: "completed", started: now - 9000, elapsed: 5, review: verdict("APPROVE", "Fine.") }], meta: "APPROVE", state: { ended_at: now - 8900 } });
  d2 = await startV2({ root: other, tickMs: 200, queue: () => null, now: clock });
  p = await chrome.newPage(1440, 860);
  await watch(p);
  await p.goto(d2.url);
  await p.waitFor("document.querySelector('.modes a[href=\"/v3/\"]')");
  await click('.modes a[href="/v3/"]');
  await p.waitFor("document.querySelectorAll('.entry').length", 15000);
  const card = title => `[...document.querySelectorAll('.session')].filter(e => e.querySelector('b').textContent === ${JSON.stringify(title)})`;
  const twice = () => p.evaluate("(() => { const k = [...document.querySelectorAll('.session')].map(e => e.dataset.s); return k.length - new Set(k).size + document.querySelectorAll('.issues').length - 1 })()");

  assert.deepEqual(await p.evaluate(`(e => [e.querySelector('.act').textContent, e.querySelector('.run span').textContent, e.querySelector('.run span').title])(${card("Second round")}[0])`), ["", "gpt-6.3-astra", "acme/very-long-provider-name/gpt-6.3-astra"], "round 1's activity is not round 2's");
  assert.ok(await p.evaluate(`document.querySelector('.session[data-s="beta/review-impl-20261222-001"]').classList.contains('b-stuck')`), "a review that never began does not work");
  assert.deepEqual(await p.evaluate("[...document.querySelectorAll('.entry[data-s=\"beta/review-impl-20261222-001\"]')].map(e => e.querySelector('.text').textContent)"), ["stopped"]);
  // two of its sessions wait for the same agent: its clock is that of the longer one
  assert.ok(await p.evaluate(`(small => small.textContent === '2 sessions' + ${card("Waits longer")}[0].querySelector('.now').textContent.replace('Answering ', ''))([...document.querySelectorAll('.group')].find(g => g.querySelector('header b').textContent === 'beta').querySelector('.acts small'))`));
  assert.match(await p.evaluate(`${card("Reads the answer")}[0].querySelector('.now').textContent`), /^Reading the answer \d+:\d\d$/);
  await p.evaluate(`window.was = ${card("Reads the answer")}[0].querySelector('.now').textContent`);
  await p.waitFor(`${card("Reads the answer")}[0].querySelector('.now').textContent !== was`);

  // only what runs: worked on, answered, read or silent, not a stopped or an ended one; the numbers above stay whole
  const cards = async () => (await texts(".session b")).sort();
  const picked = () => p.evaluate("[document.querySelector('.session.on b')?.textContent, document.querySelectorAll('.issues').length]");
  const RUNS = ["Asked by an odd one", "Reads the answer", "Second round", "Waits for its agent", "Waits longer"], strip = await texts("#strip b");
  await p.evaluate(`${card("Just approved")}[0].click()`);
  assert.deepEqual([await p.evaluate("document.querySelector('#running').textContent"), await p.evaluate("document.querySelector('#running').getAttribute('aria-pressed')")], ["Running 5", "false"]);
  await click("#running");
  assert.deepEqual([await cards(), [...new Set(await texts(".entry .head b"))].sort(), await texts("#strip b"), await picked()], [RUNS, RUNS, strip, ["Second round", 1]]);
  await click("#running");
  assert.deepEqual([(await cards()).includes("Stopped halfway"), await picked()], [true, ["Just approved", 1]], "what was picked is back");
  // nothing runs in this folder: it says so, and how to see the rest
  await click("#running");
  await project("folders");
  assert.deepEqual([await cards(), await p.evaluate("document.querySelector('#note').hidden"), await p.evaluate("document.querySelector('#note').textContent")], [[], false, "Nothing is running right now. Show all"]);
  await click("#note button");
  assert.deepEqual([(await cards()).length, await p.evaluate("document.querySelector('#running').getAttribute('aria-pressed')"), await p.evaluate("document.activeElement.id")], [3, "false", "running"], "the newest, picked, and two more");
  await project("All projects");

  // the log shows more on request
  const older = "document.querySelector('.log .older')";
  assert.equal((await texts(".entry")).length, 100);
  await p.evaluate(`${older}.click()`);
  assert.equal(await p.evaluate(`document.querySelectorAll('.entry').length === Number(document.querySelector('#tabs small').textContent) && !${older}`), true);
  // a project called "folders" is not the button for more projects
  await click('[data-more$="/folders"]');
  assert.deepEqual([await p.evaluate("document.querySelectorAll('.session[data-s^=\"folders/\"]').length"), await p.evaluate("Boolean(document.querySelector('[data-more=\"folders\"]'))")], [22, true]);
  await click('[data-more="folders"]');
  assert.equal((await texts(".group")).length, 12);

  // ten minutes on: the approved one is past now, and still one card; the one that waits is silent, on the map and in the log
  await p.evaluate(`${card("Just approved")}[0].click()`);
  await p.waitFor("/No issues raised/.test(document.querySelector('.issues').textContent)");
  await p.evaluate("window.slow = 200");
  ahead = 1300;
  await p.waitFor(`${card("Just approved")}[0]?.classList.contains('past')`);
  await nap(300);
  assert.equal(await twice(), 0, "one card and one panel for a session that changed sides");
  assert.ok(await p.evaluate(`${card("Just approved")}[0].classList.contains('on')`), "it stays picked");
  assert.match(await p.evaluate(`${card("Waits for its agent")}[0].querySelector('.now').textContent`), /^Silent for/);
  // a silent one still runs; one that ends leaves, and the next one is picked
  await click("#running");
  assert.deepEqual(await cards(), RUNS);
  await p.evaluate(`${card("Second round")}[0].click()`);
  one("alpha", "002", { title: "Second round", ago: 110, inputs: ["## FIXED_ITEMS\nISSUE-1: fixed\n"], meta: "APPROVE", state: { ended_at: now + 1290, end_outcome: "finalized" }, rounds: [{ ...asked, elapsed: 6 }, { status: "completed", started: now - 94, elapsed: 60, review: verdict("APPROVE", "Fine.") }] });
  await p.waitFor(`${card("Second round")}.length === 0`);
  assert.deepEqual([await cards(), (await picked())[1]], [RUNS.filter(t => t !== "Second round"), 1]);
  await click("#running");
  await p.evaluate(`${card("Just approved")}[0].click()`);
  await click('[data-tab="stuck"]');
  assert.ok((await texts(".entry")).some(t => /Waits for its agent.*has not answered since/.test(t)));
  await click('[data-tab="all"]');
  // and back to work: the folder and the pick stay
  await project("gamma");
  const first = path.join(other, "gamma", ".cross-review", "sessions", "review-impl-20261222-001");
  fs.rmSync(first, { recursive: true }); // and written anew before the server looks again
  one("gamma", "001", { title: "Just approved", ago: 40, state: { pid }, rounds: [approved, { status: "running", started: now + 1290, elapsed: 0, acts: acts(2) }] });
  await p.waitFor(`${card("Just approved")}[0]?.classList.contains('b-work')`);
  assert.deepEqual([await twice(), await chosen(), await p.evaluate("document.querySelector('.session.on b').textContent")], [0, "gamma", "Just approved"]);
  // gone from the disk, gone from the map; the folder asked for applies again when it is back, unless something else was picked meanwhile
  const gone = async () => {
    fs.rmSync(first, { recursive: true });
    await p.waitFor(`${card("Just approved")}.length === 0`);
    assert.deepEqual([await twice(), await chosen()], [0, "All projects"]);
  };
  const back = async () => {
    one("gamma", "001", { title: "Just approved", ago: 40, state: { pid }, rounds: [approved, { status: "running", started: now + 1290, elapsed: 0, acts: acts(2) }] });
    await p.waitFor(`document.querySelector('#folder option[value$="/gamma"]')`);
    await nap(300);
    return [await chosen(), await p.evaluate("document.querySelector('.session.on b').textContent")];
  };
  await gone();
  await p.evaluate("(s => { s.value = '168'; s.onchange(); })(document.querySelector('#span'))");
  assert.deepEqual(await back(), ["gamma", "Just approved"]);
  await gone();
  await p.evaluate("[...document.querySelectorAll('.entry')].find(e => /Waits for its agent/.test(e.textContent)).click()");
  assert.deepEqual(await back(), ["All projects", "Waits for its agent"]);
  await gone();
  await p.evaluate("(s => { s.value = '24'; s.onchange(); })(document.querySelector('#span'))");

  // ---------- one box for each project ----------
  {
    const HOME2 = path.join(tmp, "home-two"), shop = path.join(HOME2, "code", "shop"), none = path.join(tmp, "nothing-here");
    for (const dir of [shop, none]) fs.mkdirSync(dir, { recursive: true });
    const git = (...a) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.com", ...a], { cwd: shop, stdio: "ignore" });
    git("init");
    git("commit", "--allow-empty", "-m", "x");
    const BRANCH = "fix-the-cart-total-that-ignores-the-discount-of-a-returning-customer";
    git("worktree", "add", path.join(".claude", "worktrees", BRANCH));
    git("worktree", "add", "-b", "b", path.join(HOME2, ".agents-trees", "7f3a", "shop"));
    const at = (dir, id, more) => put(".", `review-impl-20261222-${id}`, { at: path.join(HOME2, dir), ...more }), busy = ago => ({ ago, state: { pid }, rounds: [{ status: "running", started: now - ago + 5, elapsed: 0, acts: acts(2) }] });
    const TREE = `code/shop/.claude/worktrees/${BRANCH}`;
    at(TREE, "001", { title: "Cart in a worktree", ...busy(50) });
    at("code/shop", "001", { title: "Cart in the repository", ...busy(60) });
    at("audits/shop/run-2", "001", { title: "An audit", caller: CX, ...busy(70) });
    for (let i = 2; i < 6; i++) at(i % 2 ? "code/shop" : ".agents-trees/7f3a/shop", `00${i}`, { title: `Earlier ${i}`, ago: 5000 + i, rounds: [approvedOnce], meta: "APPROVE", state: { ended_at: now - 4000 - i } });
    process.env.HOME = process.env.USERPROFILE = HOME2;
    const d3 = await startV2({ root: none, tickMs: 200, queue: () => null });
    try {
      for (const [w, h] of [[1186, 662], [820, 1000], [390, 844], [1440, 860]]) { // the last one ends a review
        const page = await chrome.newPage(w, h), q = p;
        p = page;
        await watch(p);
        await p.goto(d3.url);
        await p.waitFor("location.pathname === '/'");
        await p.goto(`http://127.0.0.1:${d3.port}/v3/`);
        await p.waitFor("document.querySelectorAll('.session').length");
        assert.deepEqual(await texts(".group header b"), ["shop", "shop/run-2"], `${w}: the repository with its worktrees, and the plain folder`);
        assert.deepEqual([await texts("#folder option"), await texts(".group .agent small")], [["All projects", "shop", "shop/run-2"], ["6 sessions", "1 session"]]);
        const tree = "Object.fromEntries([...document.querySelectorAll('.session')].map(e => [e.querySelector('b').textContent, e.querySelector('.tree')?.textContent ?? null]))";
        assert.deepEqual(await p.evaluate(tree), { "Cart in a worktree": `in ${BRANCH}`, "Cart in the repository": null, "Earlier 2": "in 7f3a", "Earlier 3": null, "An audit": null });
        assert.ok(await p.evaluate("[...document.querySelectorAll('.session')].every(e => { const b = e.getBoundingClientRect(); return [...e.querySelectorAll('.line, b')].every(x => x.getBoundingClientRect().right <= b.right + 1); })"), `${w}: a long name stays in its card`);
        for (const look of ["dark", "light"]) { await clean(`projects ${w} ${look}`); await shot(`projects-${look}-${w}`); await click("#theme"); }
        if (w === 1440) {
          assert.equal(await p.evaluate("document.querySelectorAll('#edges .warm').length"), 2, "one line from you to each project");
          await click('[data-more^="ws:"]');
          assert.equal((await texts(".session")).length, 7);
          await project("shop");
          assert.deepEqual([(await texts(".session")).length, await texts(".group header b")], [6, ["shop"]]);
          // two sessions of one number: the one picked is picked, and its own thread opens
          await p.evaluate("[...document.querySelectorAll('.session')].find(e => /Cart in the repository/.test(e.textContent)).click()");
          assert.deepEqual(await texts(".session.on b"), ["Cart in the repository"]);
          await click(".issues [data-peek]");
          assert.match(await p.evaluate("document.querySelector('#peek').textContent"), /Cart in the repository/);
          await click("#peek [data-open]");
          await p.waitFor("/Cart in the repository/.test(document.querySelector('#popup iframe')?.contentDocument?.body?.innerText)", 15000);
          await p.evaluate("document.querySelector('#popup').close()");
          await p.waitFor("document.querySelector('#pill').textContent === 'Live'"); // it listens again
          await nap(400);
          // the answer flies to you along the project's line
          at("code/shop", "001", { title: "Cart in the repository", ago: 60, meta: "APPROVE", state: { ended_at: now }, rounds: [{ status: "completed", started: now - 55, elapsed: 50, review: verdict("APPROVE", "Fine.") }] });
          await p.waitFor("document.querySelector('.fly')");
        }
        await p.call("Page.close");
        p = q;
      }
    } finally {
      process.env.HOME = process.env.USERPROFILE = HOME;
      await d3.close();
    }
  }

  // the server came back with another link: this page will not reconnect, and says what to do
  await clean("other");
  const { port } = d2;
  await d2.close();
  await p.waitFor("document.querySelector('#pill').textContent === 'Reconnecting'");
  // a day later, with nothing heard from the server, the old ones leave by themselves
  await project("folders");
  await p.evaluate("(() => { const real = Date.now; Date.now = () => real() + 86400000; })()");
  await p.waitFor("document.querySelectorAll('.session').length === 0 && !document.querySelector('#note').hidden");
  d2 = await startV2({ root: other, port, queue: () => null });
  await p.waitFor("/^Disconnected: open the link/.test(document.querySelector('#pill').textContent)", 15000);
  console.log("dashboard-v3-ui: ok");
} finally {
  await chrome?.close();
  await d?.close();
  await d2?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

function nap(ms) { return new Promise(r => setTimeout(r, ms)); }
