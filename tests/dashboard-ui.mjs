#!/usr/bin/env node
// Sessions page in headless Chrome: builds the invented fixture in a temp dir, serves it,
// opens the printed link (Chrome follows the 303 and keeps the cookie), checks the DOM,
// and writes a 1400px screenshot outside the repo for a side-by-side look with the mock.
//
//   node tests/dashboard-ui.mjs        (CHROME=<path> to pick the browser)

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { spawnSync } from "node:child_process";

import { PLANS, buildFixture, buildPlans, buildReviewerFixture, writePlan, writeSession } from "./helpers/dashboard-fixture.js";
import { findChrome, launchChrome } from "./helpers/chrome.js";
import { startDashboard } from "../skill-packs/cross-review/scripts/lib/dashboard/server.js";
import { GITIGNORE } from "../skill-packs/cross-review/scripts/lib/config.js";
import { parsePlan } from "../skill-packs/cross-review/scripts/lib/plans.js";
import { readTestRuns, readTests, testSlotPaths } from "../skill-packs/cross-review/scripts/lib/dashboard/test-slot.js";

/** A saved settings file with Codex's fields (written under reviewers.codex) read at the top level. */
const savedCodex = file => {
  const c = JSON.parse(fs.readFileSync(file, "utf8"));
  return { ...c, ...((c.reviewers && c.reviewers.codex) || {}) };
};

const bin = findChrome();
if (!bin) {
  console.error("dashboard-ui: no Chrome found; set CHROME=<path>");
  process.exit(1);
}

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dashboard-ui-")));
const shots = fs.mkdtempSync(path.join(os.tmpdir(), "dashboard-shots-"));
const root = path.join(tmp, "root");
const fx = buildFixture(root, { now: Math.floor(Date.now() / 1000), livePid: process.pid });
// Settings and avatars live under HOME: never the real one
process.env.HOME = path.join(tmp, "home");
delete process.env.CROSS_REVIEW_AGENTS_DIR; // test-slot under the temporary HOME, never this machine's
// os.homedir() reads USERPROFILE on Windows
process.env.USERPROFILE = process.env.HOME;
fs.mkdirSync(process.env.HOME);
// An invented model catalog instead of asking the codex CLI
const catalog = {
  listModels: async () => [
    { slug: "model-a", name: "Model A", description: "An invented model.", efforts: ["low", "medium", "high", "xhigh"] },
    { slug: "model-b", name: "Model B", description: "Another invented model.", efforts: ["low", "high"] },
  ],
  defaultModel: () => "model-a",
  cliInfo: async () => ({ version: "codex-cli 9.9.9-invented", loggedIn: true }),
};
let cliKeychain = true;
// Claude Code lists aliases and takes any full name; agy groups its models into families, one without levels
const catalogs = {
  codex: catalog,
  claude: {
    listModels: async () => ["opus", "sonnet"].map(slug => ({ slug, name: slug[0].toUpperCase() + slug.slice(1), description: `The invented ${slug} alias.`, efforts: ["low", "medium", "high", "xhigh", "max"] })),
    defaultModel: () => null,
    cliInfo: async () => ({ version: "9.9.9-invented (Claude Code)", loggedIn: false }),
  },
  agy: {
    listModels: async () => [
      { slug: "fam-x", name: "Fam X", description: "", efforts: ["low", "high"] },
      { slug: "solo-y", name: "Solo Y", description: "", efforts: [] },
    ],
    defaultModel: () => "Fam X (High)",
    cliInfo: async () => ({ version: "agy 9.9.9-invented", loggedIn: null }),
  },
  // Grok lists model ids and takes any other name; the levels of one model are not known
  grok: {
    listModels: async () => [
      { slug: "g-known", name: "g-known", description: "", efforts: ["none", "low", "high"] },
      { slug: "g-unknown", name: "g-unknown", description: "", efforts: null },
    ],
    defaultModel: () => null,
    cliInfo: async () => ({ version: "grok 9.9.9 (invented)", loggedIn: null }),
  },
  // Whether the Keychain item exists, not a sign-in; the test switches `cliKeychain` to see each wording
  "claude-cli": {
    listModels: async () => [{ slug: "opus", name: "Opus", description: "", efforts: ["low", "high"] }],
    defaultModel: () => null,
    cliInfo: async () => ({ version: "9.9.9 (Claude CLI, invented)", loggedIn: null, keychain: cliKeychain }),
  },
};
const d = await startDashboard({ root, port: 0, open: false, discoveryFile: null, catalogs });
// Settings save as they change; this note says when every save is done
const SAVED = `document.getElementById("save-state").classList.contains("saved")`;
const browser = await launchChrome(bin, path.join(tmp, "profile"));
// A full-page shot draws the fixed footer where the window ends, over the page; put it back at the page end for the
// shot (through the stylesheet: the page's CSP refuses an added <style>)
const FOOT_AT_END = `(() => { const s = document.styleSheets[0]; s.insertRule("body { padding-bottom: 0 !important; }", s.cssRules.length); s.insertRule(".site-foot { position: static !important; }", s.cssRules.length); })()`;
const FOOT_FIXED = `(() => { const s = document.styleSheets[0]; s.deleteRule(s.cssRules.length - 1); s.deleteRule(s.cssRules.length - 1); })()`;
const newPage = browser.newPage;
browser.newPage = async (...args) => {
  const p = await newPage(...args);
  const screenshot = p.screenshot;
  p.screenshot = async (file, opts = {}) => {
    if (opts.fullPage === false) return screenshot(file, opts);
    await p.evaluate(FOOT_AT_END);
    try {
      await screenshot(file, opts);
    } finally {
      await p.evaluate(FOOT_FIXED);
    }
  };
  return p;
};
try {
  const sessions = await (await fetch(`http://127.0.0.1:${d.port}/api/sessions`, { headers: { Authorization: `Bearer ${d.token}` } })).json();
  const page = await browser.newPage(1400, 1300);
  await page.goto(`${d.url}#/`);
  await page.waitFor(`document.querySelectorAll("#history tr[data-go]").length > 0`);
  assert.equal(await page.evaluate("location.search"), "", "the token left the address bar");

  const dom = await page.evaluate(`(() => ({
    logo: (() => { const i = document.querySelector(".top .wrap .name img.logo"); return i && i.complete && i.naturalWidth > 0 ? i.getAttribute("src") : null; })(),
    icon: document.querySelector("link[rel=icon]")?.getAttribute("href"),
    foot: document.querySelector(".site-foot").textContent.replace(/\\s+/g, " ").trim(),
    links: [...document.querySelectorAll(".site-foot a")].map(a => [a.textContent, a.href, a.target, a.rel]),
    nav: [...document.querySelectorAll(".top nav a:not([hidden])")].map(a => ({ nav: a.dataset.nav, svg: !!a.querySelector("svg"), on: a.classList.contains("on") })),
    where: document.getElementById("where").textContent,
    counts: Object.fromEntries([...document.querySelectorAll(".top nav a")].map(a => { const b = a.querySelector(".count"); return [a.dataset.nav, b ? { n: b.hidden ? 0 : Number(b.textContent), tip: a.title } : null]; })),
    active: [...document.querySelectorAll("#active tr")].map(tr => ({
      st: !!tr.querySelector(".st svg"), skill: !!tr.querySelector(".skill svg"), warn: !!tr.querySelector(".warn"),
      go: tr.dataset.go, forText: tr.querySelector("[data-since]")?.textContent,
      where: tr.cells[2]?.querySelector(".line2")?.textContent, now2: tr.cells[3]?.querySelector(".line2")?.textContent,
    })),
    history: document.querySelectorAll("#history tr[data-go]").length,
    demo: !!document.getElementById("demo"),
    inlineStyle: document.querySelectorAll("[style]").length,
  }))()`);

  // header: the owl as logo and tab icon, three nav entries with icons, Sessions on
  assert.equal(dom.logo, "avatars/reviewer.png");
  assert.equal(dom.icon, "avatars/reviewer.png");
  assert.deepEqual(dom.nav, [{ nav: "sessions", svg: true, on: true }, { nav: "plans", svg: true, on: false }, { nav: "settings", svg: true, on: false }]);
  assert.match(dom.where, /scanned 3 levels down · 3 workspaces$/);
  // each tab counts what is active now, by kind in its tooltip; Settings has no count
  const tally = kinds => { const by = {}; for (const k of kinds) by[k] = (by[k] || 0) + 1; return Object.entries(by).map(([k, n]) => `${n} ${k}`).join(" · "); };
  const livePlans = sessions.plans.filter(p => p.state === "progress" || p.state === "review");
  assert.ok(sessions.active.length > 0, "the fixture has active sessions");
  assert.deepEqual(dom.counts, {
    sessions: { n: sessions.active.length, tip: tally(sessions.active.map(s => s.label)) },
    plans: { n: livePlans.length, tip: tally(livePlans.map(p => (p.state === "review" ? "in review" : "in progress"))) },
    tests: { n: 0, tip: "" }, settings: null,
  });
  // footer: the pack's version and the project's links, opened in a new tab
  assert.match(dom.foot, /^cross-review \d+\.\d+\.\d+ · GitHub · Update · Report a problem$/);
  const repo = "https://github.com/lploc94/cross-review";
  assert.deepEqual(dom.links, [["GitHub", repo, "_blank", "noopener noreferrer"], ["Update", `${repo}#reinstall--update`, "_blank", "noopener noreferrer"], ["Report a problem", `${repo}/issues`, "_blank", "noopener noreferrer"]]);

  // In progress: one row per active session, each with a state mark and a skill icon
  assert.equal(dom.active.length, sessions.active.length);
  for (const row of dom.active) {
    assert.ok(row.st && row.skill, JSON.stringify(row));
    assert.match(row.forText, /^\d+:\d\d$|^\d+h \d+m$/);
  }
  assert.equal(dom.active.filter(r => r.warn).length, sessions.active.filter(s => s.warn).length);
  assert.ok(dom.active.some(r => r.warn), "the fixture has a warned session");
  // Each row's second lines: the model after the round, the issues so far and what the latest review raised
  for (const row of dom.active) assert.ok(row.where.split(" · ").length >= 4, row.where);
  const runningRow = dom.active.find(r => r.go.endsWith(`/${path.basename(fx.sessions.running)}`));
  assert.equal(runningRow.now2, "3 issues · 1 new in round 2");
  // the effort the review runs at, as a coloured tag after the model
  assert.equal(await page.evaluate(`document.querySelector('#active tr[data-go$="/${path.basename(fx.sessions.running)}"] .line2 .eff')?.outerHTML`), '<span class="eff xhigh">xhigh</span>');
  // a line too long for the cell shortens its text and keeps the tag in view; the tooltip names it
  const longLine = await page.evaluate(`(() => {
    const row = document.querySelector('#active tr[data-go$="/${path.basename(fx.sessions.running)}"]');
    row.querySelector(".with-eff .ell").textContent = "an-invented-workspace-with-a-very-long-name · review-impl · round 3 · An Invented Model With A Long Name · Codex default".repeat(2);
    const cell = row.cells[2].getBoundingClientRect(), tag = row.querySelector(".with-eff .eff").getBoundingClientRect();
    return { inside: tag.width > 0 && tag.right <= cell.right + 0.5, title: row.cells[2].title.endsWith(" · effort xhigh") };
  })()`);
  assert.deepEqual(longLine, { inside: true, title: true });
  assert.ok(dom.active.filter(r => r.warn).every(r => r.now2.includes(" new in round ")), JSON.stringify(dom.active));

  // History: the newest finished sessions, a page that fits the window; filters work in the page
  const pagerText = await page.evaluate(`document.getElementById("h-pager").textContent`);
  if (dom.history < sessions.history.length) assert.equal(pagerText, `‹ Newer1–${dom.history} of ${sessions.history.length}Older ›`);
  else assert.equal(pagerText, "");
  assert.ok(dom.history >= 3);
  assert.equal(dom.demo, false);
  assert.equal(dom.inlineStyle, 0);
  const noReply = sessions.history.filter(s => s.label === "no reply").length;
  assert.equal(await page.evaluate(`(() => { const f = document.getElementById("f-result"); f.value = "no reply"; f.dispatchEvent(new Event("change")); return document.querySelectorAll("#history tr[data-go]").length; })()`), noReply);
  assert.equal(await page.evaluate(`(() => { document.getElementById("f-result").value = ""; const q = document.getElementById("f-search"); q.value = "Model list cached"; q.dispatchEvent(new Event("input")); return document.querySelectorAll("#history tr[data-go]").length; })()`),
    sessions.history.filter(s => s.searchText.includes("model list cached")).length);
  await page.evaluate(`(() => { const q = document.getElementById("f-search"); q.value = ""; q.dispatchEvent(new Event("input")); })()`);
  await page.screenshot(path.join(shots, "sessions-1400.png"));

  // A shorter window: History shows a page that fits, no scrolling; In progress rows keep one line per field
  const short = await browser.newPage(1400, 1000);
  await short.goto(`${d.url}#/`);
  await short.waitFor(`document.querySelectorAll("#history tr[data-go]").length > 0`);
  const fit = await short.evaluate(`({
    rows: document.querySelectorAll("#history tr[data-go]").length,
    pager: document.getElementById("h-pager").textContent,
    scrolls: document.documentElement.scrollHeight > window.innerHeight + 1, sh: document.documentElement.scrollHeight, ih: window.innerHeight, pagerBottom: document.getElementById("h-pager").getBoundingClientRect().bottom,
    heights: [...document.querySelectorAll("#active tr")].map(tr => Math.round(tr.getBoundingClientRect().height)),
    first: document.querySelector("#history tr[data-go]").dataset.go,
  })`);
  assert.ok(fit.rows >= 3 && fit.rows < sessions.history.length, JSON.stringify(fit));
  assert.equal(fit.pager, `‹ Newer1–${fit.rows} of ${sessions.history.length}Older ›`);
  assert.equal(fit.scrolls, false, `the Sessions page fits the window: ${JSON.stringify(fit)}`);
  assert.equal(new Set(fit.heights).size, 1, `one height for every In progress row: ${fit.heights}`);
  await short.evaluate(`document.querySelector('#h-pager a[data-hpage="1"]').click()`);
  const next = await short.evaluate(`({ first: document.querySelector("#history tr[data-go]").dataset.go, pager: document.getElementById("h-pager").textContent })`);
  assert.notEqual(next.first, fit.first);
  assert.match(next.pager, new RegExp(`^‹ Newer${fit.rows + 1}–\\d+ of ${sessions.history.length}Older ›$`));
  await short.screenshot(path.join(shots, "sessions-1000.png"));

  // Routes: a row opens its session with the Sessions tab lit; an unknown hash goes home
  const waitingId = path.basename(fx.sessions.waiting);
  // the counts stay live on a session page: its stream brings the list too
  await page.evaluate(`document.querySelector('.top nav a[data-nav="sessions"] .count').textContent = "stale"`);
  await page.evaluate(`document.querySelector('#active tr[data-go$="${waitingId}"] td').click()`);
  await page.waitFor(`location.hash === "#/s/harbor-app/${waitingId}" && document.getElementById("detail").classList.contains("on")`);
  await page.waitFor(`document.querySelector('.top nav a[data-nav="sessions"] .count').textContent === "${sessions.active.length}"`);
  assert.equal(await page.evaluate(`document.querySelector('.top nav a[data-nav="sessions"]').classList.contains("on")`), true);
  // a session that is not on disk: its stream is refused for good, so the page follows the list stream for the counts
  await page.evaluate(`document.querySelector('.top nav a[data-nav="sessions"] .count').textContent = "stale"`);
  await page.evaluate(`location.hash = "#/s/harbor-app/review-impl-20991231-999"`);
  await page.waitFor(`/not in the scanned workspaces/.test(document.getElementById("thread").textContent)`);
  await page.waitFor(`document.querySelector('.top nav a[data-nav="sessions"] .count').textContent === "${sessions.active.length}"`);
  assert.equal(await page.evaluate("location.hash"), "#/s/harbor-app/review-impl-20991231-999", "the page stays");
  await page.evaluate(`location.hash = "#/settings"`);
  await page.waitFor(`document.getElementById("settings").classList.contains("on") && document.querySelector('.top nav a.on').dataset.nav === "settings"`);
  await page.evaluate(`location.hash = "#/no/such/place"`);
  await page.waitFor(`location.hash === "#/" && document.getElementById("sessions").classList.contains("on")`);

  // ---------- session pages ----------
  const open = async (key, suffix = "") => {
    const id = path.basename(fx.sessions[key]);
    const ws = encodeURIComponent(path.relative(root, path.dirname(path.dirname(path.dirname(fx.sessions[key])))));
    await page.evaluate(`location.hash = "#/s/${ws}/${id}${suffix}"`);
    await page.waitFor(`document.getElementById("detail").classList.contains("on") && document.querySelector("#d-meta > .mono")?.textContent === "${id}" && document.querySelector("#status .what")`);
  };
  const statusOf = () => page.evaluate(`({ cls: document.getElementById("status").className, what: document.querySelector("#status .what").textContent.trim() })`);

  // Running: status, five steps ending "Round 3 in progress", both sides, the finding, 20 live events
  await open("running");
  await page.waitFor(`document.querySelectorAll("#acts .act").length > 0`);
  const run = await page.evaluate(`(() => ({
    status: document.getElementById("status").className,
    spin: !!document.querySelector("#status .what svg"),
    steps: [...document.querySelectorAll("#steps .s")].map(s => s.textContent.trim()),
    you: document.querySelector("#thread .m.r.us .mark")?.title,
    rvLeft: [...document.querySelectorAll("#thread .m")].some(m => !m.classList.contains("r") && m.querySelector(".mark.rv")),
    finding3: !!document.querySelector('#thread .finding[data-issue="3"]'),
    lines: document.querySelectorAll("#acts .act").length,
    events: [...document.querySelectorAll("#acts .act")].reduce((n, a) => n + Number(a.dataset.n), 0),
    earlier: document.getElementById("earlier").textContent,
    count: document.getElementById("act-count").textContent,
    ledger: document.getElementById("ledger").textContent,
    ledgerIds: [...document.querySelectorAll("#ledger .iss")].map(e => e.dataset.issueGo),
    avatars: [...document.querySelectorAll("#thread .mark img")].every(i => i.complete && i.naturalWidth > 0),
    clock: document.querySelector("#status .next .run-clock")?.textContent,
    rounds: [...document.querySelectorAll("#thread .round-label")].map(l => l.textContent),
    liveFirst: document.querySelector("#thread .m")?.id === "s-live",
    firstLabel: document.getElementById("thread").firstElementChild?.textContent,
    lastIsAsk: [...document.querySelectorAll("#thread .m")].pop()?.classList.contains("us"),
    askInRound1: (() => {
      const r1 = [...document.querySelectorAll("#thread .round-label")].find(l => l.textContent === "ROUND 1");
      const us = document.querySelector("#thread .m.us");
      return Boolean(r1 && us && (r1.compareDocumentPosition(us) & Node.DOCUMENT_POSITION_FOLLOWING));
    })(),
    inlineStyle: document.querySelectorAll("[style]").length,
  }))()`);
  assert.equal(run.status, "status running");
  // newest round first; the user's request closes the oldest round at the bottom
  assert.deepEqual(run.rounds, ["ROUND 3", "ROUND 2", "ROUND 1"]);
  assert.ok(run.askInRound1, "the user's request sits in round 1, at the bottom");
  assert.ok(run.liveFirst, "the reviewer working is the first message");
  assert.equal(run.firstLabel, "ROUND 3");
  assert.ok(run.lastIsAsk, "the user's request is the last message");
  assert.ok(run.spin);
  assert.equal(run.steps.length, 5);
  assert.equal(run.steps[4], "Round 3 in progress");
  assert.equal(run.you, "You");
  assert.ok(run.rvLeft, "the reviewer speaks from the left");
  assert.ok(run.finding3);
  assert.equal(run.events, 20, "the window holds the latest 20 events");
  assert.ok(run.lines <= 20 && run.lines > 0);
  assert.equal(run.earlier, "show 20 earlier");
  assert.equal(run.count, "latest 20 of 45 events");
  assert.match(run.ledger, /checking now/);
  assert.deepEqual(run.ledgerIds, ["3", "2", "1"], "newest issue first");
  assert.ok(run.avatars, "default avatars load");
  assert.match(run.clock, /^\d+:\d\d$/);
  assert.equal(run.inlineStyle, 0);
  await page.screenshot(path.join(shots, "detail-running-1400.png"));

  // A new event arrives live; "show 20 earlier" grows the window; a line opens its raw command
  // (and the tab counts take the list that changed with it, without leaving the page)
  await page.evaluate(`document.querySelector('.top nav a[data-nav="sessions"] .count').textContent = "stale"`);
  fs.appendFileSync(path.join(fx.sessions.running, "output.jsonl"), JSON.stringify({ type: "item.completed", item: { id: "ui_new", type: "reasoning", text: "Invented live thought." } }) + "\n");
  await page.waitFor(`document.getElementById("act-count").textContent === "latest 20 of 46 events"`);
  await page.waitFor(`document.querySelector('.top nav a[data-nav="sessions"] .count').textContent === "${sessions.active.length}"`);
  assert.match(await page.evaluate(`document.querySelector("#acts .act").textContent`), /Invented live thought/, "the newest line is on top");
  await page.evaluate(`document.getElementById("earlier").click()`);
  await page.waitFor(`document.getElementById("act-count").textContent === "latest 40 of 46 events"`);
  await page.evaluate(`document.querySelector("#acts .act[data-raw]").click()`);
  assert.equal(await page.evaluate(`document.querySelector("#acts .act[data-raw]").classList.contains("open")`), true);
  fs.appendFileSync(path.join(fx.sessions.running, "output.jsonl"), JSON.stringify({ type: "item.completed", item: { id: "ui_new2", type: "reasoning", text: "Second live thought." } }) + "\n");
  await page.waitFor(`document.getElementById("act-count").textContent === "latest 40 of 47 events"`);
  assert.equal(await page.evaluate(`document.querySelector("#acts .act[data-raw]").classList.contains("open")`), true, "an open line stays open");

  // A finished round: activity (N) and prompt sent open in place
  await page.evaluate(`document.querySelector('#thread [data-past="1"]').click()`);
  await page.waitFor(`document.querySelectorAll('#past-1 .act').length > 0`);
  await page.evaluate(`document.querySelector('#thread [data-prompt="1"]').click()`);
  await page.waitFor(`document.querySelector('#prompt-1')?.textContent === "Invented prompt for round 1.\\n"`);

  // Approved, deep link to ISSUE-2: the finding flashes
  await open("approved", "/ISSUE-2");
  await page.waitFor(`document.querySelector('#thread .finding[data-issue="2"]')?.classList.contains("flash")`);
  await page.screenshot(path.join(shots, "detail-approve-1400.png"));

  // The other states read like the mock
  const expect = {
    approved: ["status approve", "Approved in round 3."],
    waiting: ["status waiting", "Round 2 left one issue open. The agent has to fix or dispute it."],
    stopped: ["status stopped", /^Stopped in round 3: /],
    stalemate: ["status stalemate", "Stalemate on ISSUE-3. You decide."],
    think: ["status consensus", "Consensus in round 2."],
  };
  for (const [key, [cls, what]] of Object.entries(expect)) {
    await open(key);
    const s = await statusOf();
    assert.equal(s.cls, cls, key);
    if (what instanceof RegExp) assert.match(s.what, what, key); else assert.equal(s.what, what, key);
    await page.screenshot(path.join(shots, `detail-${key}-1400.png`));
  }
  // The peer session: the reviewer's text as written, the agent's own analysis, no ledger
  const think = await page.evaluate(`({
    h3: document.querySelector("#thread .bubble h3")?.textContent,
    analysis: [...document.querySelectorAll("#thread .m.r .who")].some(w => /independent analysis/.test(w.textContent)),
    ledger: document.getElementById("issues-box").classList.contains("on"),
    last: document.querySelector("#thread .who .st")?.textContent,
  })`);
  assert.equal(think.last, "consensus");
  assert.equal(think.h3, "Position");
  assert.ok(think.analysis);
  assert.equal(think.ledger, false);

  // ---------- settings ----------
  await page.evaluate(`location.hash = "#/settings"`);
  await page.waitFor(`document.querySelectorAll("#per-skill tr").length === 5 && document.querySelectorAll("#avatars tr").length >= 2`);
  const set = await page.evaluate(`({
    follow: !!document.querySelector(".form #f-follow"),
    buttons: [...document.querySelectorAll("#settings button")].map(b => b.id),
    avatars: document.getElementById("avatars-block").classList.contains("on"),
    model: document.querySelector("#f-model-set option").textContent,
    models: document.querySelectorAll("#f-model-set option").length,
    help: document.getElementById("reviewer-help").textContent,
    explain: document.getElementById("explain").textContent,
    inlineStyle: document.querySelectorAll("[style]").length,
    gutter: getComputedStyle(document.documentElement).scrollbarGutter,
  })`);
  assert.equal(set.gutter, "stable", "Sessions and Settings keep the same width");
  assert.ok(set.follow);
  assert.deepEqual(set.buttons, ["check-update", "clear-ws"], "no Save or Discard: a change saves by itself");
  assert.equal(set.avatars, true);
  assert.equal(set.model, "Codex default (Model A)");
  assert.equal(set.models, 3);
  assert.equal(set.help, "codex-cli 9.9.9-invented, signed in");
  assert.match(set.explain, /\.cross-review\/config\.json/);
  assert.equal(set.inlineStyle, 0);
  await page.screenshot(path.join(shots, "settings-1400.png"));

  // Each change saves at once: Follow reviews on, review-impl on Model B; the file holds only
  // those, and the note says Saved
  await page.evaluate(`(() => {
    const f = document.getElementById("f-follow"); f.value = "on"; f.dispatchEvent(new Event("change", { bubbles: true }));
    const m = document.querySelector('#per-skill select[data-path="reviewers.codex.skills.review-impl.model"]'); m.value = "model-b"; m.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  assert.match(await page.evaluate(`document.querySelectorAll("#per-skill tr")[1].textContent`), /set here[\s\S]*Model B · high/);
  await page.waitFor(SAVED);
  assert.equal(await page.evaluate(`document.getElementById("save-state").textContent`), "Saved");
  await page.screenshot(path.join(shots, "settings-saved-1400.png"));
  const globalFile = path.join(process.env.HOME, ".cross-review", "config.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(globalFile, "utf8")), { open_dashboard: true, reviewers: { codex: { skills: { "review-impl": { model: "model-b" } } } } });

  // A workspace: inherits the global values, no avatars, saves to its own file
  await page.evaluate(`location.hash = "#/settings/harbor-app"`);
  await page.waitFor(`document.getElementById("preview-title").textContent === "Show harbor-app/.cross-review/config.json"`);
  const ws = await page.evaluate(`({
    avatars: document.getElementById("avatars-block").classList.contains("on"),
    follow: document.querySelector("#f-follow option").textContent,
    impl: document.querySelectorAll("#per-skill tr")[1].querySelector("td:last-child").textContent,
    scope: document.querySelector("#settings input[value=workspace]").checked,
  })`);
  assert.equal(ws.avatars, false);
  assert.equal(ws.follow, "Inherit — on");
  assert.match(ws.impl, /^Model B · high/);
  assert.equal(ws.scope, true);
  await page.evaluate(`(() => { const e = document.getElementById("f-effort-set"); e.value = "low"; e.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  const wsFile = path.join(fx.workspaces.harbor, ".cross-review", "config.json");
  for (let i = 0; i < 50 && !fs.existsSync(wsFile); i++) await new Promise(r => setTimeout(r, 100));
  assert.deepEqual(JSON.parse(fs.readFileSync(wsFile, "utf8")), { reviewers: { codex: { effort: "low" } } });
  await page.screenshot(path.join(shots, "settings-workspace-1400.png"));
  // Clear this workspace asks first, then saves the empty level (which removes the file)
  await page.evaluate(`(() => { window.confirm = () => false; document.getElementById("clear-ws").click(); })()`);
  assert.match(await page.evaluate(`document.getElementById("preview").textContent`), /"effort": "low"/, "cancelled: nothing changes");
  await page.evaluate(`(() => { window.confirm = () => true; document.getElementById("clear-ws").click(); })()`);
  await page.waitFor(SAVED);
  assert.equal(fs.existsSync(wsFile), false);
  assert.equal(await page.evaluate(`document.getElementById("preview").textContent.trim()`), "{}");

  // One save at a time: a change made while a save is out is saved after it, in order
  await page.evaluate(`location.hash = "#/settings"`);
  await page.waitFor(`document.getElementById("preview-title").textContent === "Show ~/.cross-review/config.json"`);
  await page.evaluate(`(() => {
    const native = window.fetch;
    window.fetch = async (...args) => {
      const res = await native(...args);
      if (args[0] === "/api/settings" && args[1] && args[1].method === "POST" && !window.held2) {
        window.held2 = true;
        await new Promise(r => { window.releaseSave2 = r; });
      }
      return res;
    };
    const e = document.getElementById("f-effort-set"); e.value = "low"; e.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await page.waitFor(`typeof window.releaseSave2 === "function"`);
  assert.equal(await page.evaluate(`document.getElementById("save-state").textContent`), "Saving…");
  await page.evaluate(`(() => { const e = document.getElementById("f-effort-set"); e.value = "xhigh"; e.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  assert.equal(savedCodex(globalFile).effort, "low", "the second change waits for the first save");
  await page.evaluate(`window.releaseSave2()`);
  await page.waitFor(SAVED);
  assert.equal(savedCodex(globalFile).effort, "xhigh");
  assert.match(await page.evaluate(`document.getElementById("preview").textContent`), /"effort": "xhigh"/);

  // A save whose answer cannot be read does not strand the change queued behind it; a last
  // save that fails says so
  await page.evaluate(`(() => {
    const native = window.fetch;
    window.posts = 0;
    window.breakSaves = true;
    window.fetch = async (...args) => {
      if (window.breakSaves && args[0] === "/api/settings" && args[1] && args[1].method === "POST" && ++window.posts !== 2) {
        await native(...args);
        await new Promise(r => { window.breakBody = r; });
        return { ok: true, json: () => Promise.reject(new TypeError("invented body failure")) };
      }
      return native(...args);
    };
    const e = document.getElementById("f-effort-set"); e.value = "low"; e.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await page.waitFor(`typeof window.breakBody === "function"`);
  await page.evaluate(`(() => { const e = document.getElementById("f-effort-set"); e.value = "high"; e.dispatchEvent(new Event("change", { bubbles: true })); const b = window.breakBody; window.breakBody = null; b(); })()`);
  await page.waitFor(SAVED);
  assert.equal(await page.evaluate(`window.posts`), 2);
  assert.equal(savedCodex(globalFile).effort, "high");
  await page.evaluate(`(() => { const e = document.getElementById("f-effort-set"); e.value = "xhigh"; e.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await page.waitFor(`typeof window.breakBody === "function"`);
  await page.evaluate(`(() => { const b = window.breakBody; window.breakBody = null; b(); })()`);
  await page.waitFor(`document.getElementById("save-state").classList.contains("failed")`);
  assert.match(await page.evaluate(`document.getElementById("save-state").textContent`), /^Not saved: /);
  await page.evaluate(`(() => { window.breakSaves = false; })()`);

  // Switching to a workspace while a global save is in flight: the answer goes to the global
  // level only, and the workspace form starts from the workspace's own (empty) file
  await page.evaluate(`location.hash = "#/settings"`);
  await page.waitFor(`document.getElementById("preview-title").textContent === "Show ~/.cross-review/config.json"`);
  await page.evaluate(`(() => {
    const native = window.fetch;
    window.fetch = async (...args) => {
      const res = await native(...args);
      if (args[0] === "/api/settings" && args[1] && args[1].method === "POST" && !window.held) {
        window.held = true;
        await new Promise(r => { window.releaseSave = r; });
      }
      return res;
    };
    const e = document.getElementById("f-effort-set"); e.value = "medium"; e.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await page.waitFor(`typeof window.releaseSave === "function"`);
  await page.evaluate(`location.hash = "#/settings/inkwell"`);
  await page.evaluate(`window.releaseSave()`);
  await page.waitFor(`document.getElementById("preview-title").textContent === "Show inkwell/.cross-review/config.json"`);
  await page.waitFor(`document.getElementById("preview").textContent.trim() === "{}" && document.querySelector("#f-effort-set option").textContent === "Inherit — medium"`);
  assert.equal(savedCodex(globalFile).effort, "medium");
  await page.evaluate(`(() => { const f = document.getElementById("f-follow"); f.value = "off"; f.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  const inkFile = path.join(fx.workspaces.inkwell, ".cross-review", "config.json");
  for (let i = 0; i < 50 && !fs.existsSync(inkFile); i++) await new Promise(r => setTimeout(r, 100));
  assert.deepEqual(JSON.parse(fs.readFileSync(inkFile, "utf8")), { open_dashboard: false });

  // Settings loads that answer out of order: the older load is dropped, the newer page and
  // its edits stay
  await page.evaluate(`location.hash = "#/settings"`);
  await page.waitFor(`document.getElementById("preview-title").textContent === "Show ~/.cross-review/config.json"`);
  await page.evaluate(`(() => {
    const native = window.fetch;
    window.fetch = async (...args) => {
      const res = await native(...args);
      if (args[0] === "/api/settings" && !args[1] && !window.held3) {
        window.held3 = true;
        await new Promise(r => { window.releaseLoad = r; });
      }
      return res;
    };
    location.hash = "#/settings/harbor-app";
  })()`);
  await page.waitFor(`typeof window.releaseLoad === "function"`);
  await page.evaluate(`location.hash = "#/settings/inkwell"`);
  await page.waitFor(`document.getElementById("preview-title").textContent === "Show inkwell/.cross-review/config.json"`);
  await page.evaluate(`(() => { const e = document.getElementById("f-effort-set"); e.value = "low"; e.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await page.evaluate(`(async () => { window.releaseLoad(); await new Promise(r => setTimeout(r, 300)); })()`);
  assert.equal(await page.evaluate(`document.getElementById("preview-title").textContent`), "Show inkwell/.cross-review/config.json");
  assert.match(await page.evaluate(`document.getElementById("preview").textContent`), /"effort": "low"/);
  // ... and a load that answers after the user left Settings does not pull them back
  await page.evaluate(`(() => { window.held3 = false; window.releaseLoad = null; location.hash = "#/settings/no-such-workspace"; })()`);
  await page.waitFor(`typeof window.releaseLoad === "function"`);
  await page.evaluate(`location.hash = "#/"`);
  await page.evaluate(`(async () => { window.releaseLoad(); await new Promise(r => setTimeout(r, 300)); })()`);
  assert.equal(await page.evaluate(`location.hash`), "#/");

  // An uploaded avatar replaces the default picture in the session thread
  await page.evaluate(`location.hash = "#/settings"`);
  await page.waitFor(`document.getElementById("avatars-block").classList.contains("on") && document.querySelector('#avatars input[data-av="you"]')`);
  await page.evaluate(`(async () => {
    const blob = await (await fetch("avatars/agent.png")).blob();
    const dt = new DataTransfer();
    dt.items.add(new File([blob], "me.png", { type: "image/png" }));
    const input = document.querySelector('#avatars input[data-av="you"]');
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await page.waitFor(`[...document.querySelectorAll("#avatars a[data-av-clear]")].some(a => a.dataset.avClear === "you")`);
  assert.ok(fs.existsSync(path.join(process.env.HOME, ".cross-review", "avatars", "you.png")));
  await open("running");
  await page.waitFor(`document.querySelector("#thread .m.us .mark img")`);
  assert.match(await page.evaluate(`document.querySelector("#thread .m.us .mark img").getAttribute("src")`), /^avatars\/you\?v=\d+$/);
  assert.match(await page.evaluate(`document.querySelector("#thread .mark.rv img").getAttribute("src")`), /^avatars\/reviewer\.png$/);
  // each avatar in the thread sits in a 40px rounded square frame
  for (const who of ["rv", "ag", "us"]) {
    const frame = await page.evaluate(`(() => { const s = getComputedStyle(document.querySelector("#thread .mark.${who}")); return [s.width, s.height, s.borderRadius, s.borderTopWidth, s.borderTopStyle]; })()`);
    assert.deepEqual(frame, ["40px", "40px", "8px", "1px", "solid"], who);
  }

  // Reviewers: Claude Code with an alias, then a full name under Other…; Antigravity's model
  // without levels turns the effort off. Each lands under reviewers.<name> in the file, and
  // Codex's entry stays as it was
  await page.evaluate(`location.hash = "#/settings"`);
  await page.waitFor(`document.getElementById("preview-title").textContent === "Show ~/.cross-review/config.json" && document.querySelectorAll("#f-reviewer-set option").length === 5`);
  const readGlobal = () => JSON.parse(fs.readFileSync(globalFile, "utf8"));
  const untilFile = async check => {
    for (let i = 0; i < 50 && !check(readGlobal()); i++) await new Promise(r => setTimeout(r, 100));
    return readGlobal();
  };
  const change = (sel, value) => page.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  const codexBefore = readGlobal().reviewers.codex;
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll("#f-reviewer-set option")].map(o => o.textContent)`), ["Codex", "Claude Code", "Antigravity", "Grok Build", "Claude CLI"]);
  assert.equal(await page.evaluate(`document.getElementById("f-target").value`), "codex");
  await change("#f-reviewer-set", "claude");
  const claudeForm = await page.evaluate(`({
    target: document.getElementById("f-target").value,
    help: document.getElementById("reviewer-help").textContent,
    modelHelp: document.getElementById("model-help").textContent,
    options: [...document.querySelectorAll("#f-model-set option")].map(o => o.value),
    efforts: [...document.querySelectorAll("#f-effort-set option")].map(o => o.value),
  })`);
  assert.equal(claudeForm.target, "claude", "Model and effort for follows the reviewer");
  assert.equal(claudeForm.help, "9.9.9-invented (Claude Code), not signed in");
  assert.match(claudeForm.modelHelp, /Claude Code aliases; pick Other… for a full model name\.$/);
  assert.deepEqual(claudeForm.options, ["", "opus", "sonnet", "__other__"], "Other… stays with a list");
  assert.deepEqual(claudeForm.efforts, ["", "low", "medium", "high", "xhigh", "max"]);
  await change("#f-model-set", "opus");
  let file = await untilFile(f => f.reviewers && f.reviewers.claude && f.reviewers.claude.model === "opus");
  assert.equal(file.reviewer, "claude");
  assert.equal(file.reviewers.claude.model, "opus");
  await change("#f-model-set", "__other__");
  await page.evaluate(`(() => { const o = document.getElementById("f-model-other"); o.value = "claude-opus-5-5"; o.blur(); o.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  file = await untilFile(f => f.reviewers.claude.model === "claude-opus-5-5");
  assert.equal(file.reviewers.claude.model, "claude-opus-5-5");
  await page.waitFor(`document.querySelector("#f-model-set option:checked").textContent === "claude-opus-5-5"`);
  assert.deepEqual(file.reviewers.codex, codexBefore, "Codex's entry is untouched");
  // Claude CLI reports its Keychain item, never a sign-in; a lookup that failed shows the version only
  await change("#f-reviewer-set", "claude-cli");
  await untilFile(f => f.reviewer === "claude-cli");
  assert.equal(await page.evaluate(`document.getElementById("reviewer-help").textContent`), "9.9.9 (Claude CLI, invented), Keychain item found");
  for (const [keychain, help] of [[false, "9.9.9 (Claude CLI, invented), Keychain item not found"], [null, "9.9.9 (Claude CLI, invented)"]]) {
    cliKeychain = keychain;
    await page.evaluate(`fetch("/api/models?reviewer=claude-cli").then(() => location.reload())`);
    await page.waitFor(`document.getElementById("reviewer-help") && document.getElementById("reviewer-help").textContent === ${JSON.stringify(help)}`);
  }
  cliKeychain = true;
  await change("#f-reviewer-set", "claude");
  await untilFile(f => f.reviewer === "claude");
  // a skill row writes under the reviewer shown
  await change(`#per-skill select[data-path="reviewers.claude.skills.review-pr.effort"]`, "max");
  file = await untilFile(f => f.reviewers.claude.skills && f.reviewers.claude.skills["review-pr"]);
  assert.deepEqual(file.reviewers.claude.skills, { "review-pr": { effort: "max" } });
  await change("#f-target", "agy");
  const agyForm = await page.evaluate(`({
    reviewer: document.getElementById("f-reviewer-set").value,
    modelHelp: document.getElementById("model-help").textContent,
    efforts: [...document.querySelectorAll("#f-effort-set option")].map(o => o.value),
    disabled: document.getElementById("f-effort-set").disabled,
  })`);
  assert.equal(agyForm.reviewer, "claude", "showing another reviewer's model does not change the reviewer");
  assert.match(agyForm.modelHelp, /^Listed by agy models, /);
  assert.deepEqual(agyForm.efforts, ["", "low", "high"], "agy's default family offers its own levels");
  assert.equal(agyForm.disabled, false);
  await change("#f-model-set", "solo-y");
  await page.waitFor(`document.getElementById("f-effort-set").disabled`);
  assert.equal(await page.evaluate(`document.getElementById("effort-help").textContent`), "This model has no effort levels.");
  file = await untilFile(f => f.reviewers.agy && f.reviewers.agy.model === "solo-y");
  assert.equal(file.reviewers.agy.model, "solo-y");
  // Grok: a list plus Other…; a model whose levels are not known keeps the effort on, with the usual levels
  await change("#f-target", "grok");
  await page.waitFor(`document.querySelector("#f-model-set").dataset.path === "reviewers.grok.model"`);
  const grokForm = () => page.evaluate(`({
    help: document.getElementById("reviewer-help").textContent,
    modelHelp: document.getElementById("model-help").textContent,
    options: [...document.querySelectorAll("#f-model-set option")].map(o => o.value),
    efforts: [...document.querySelectorAll("#f-effort-set option")].map(o => o.value),
    disabled: document.getElementById("f-effort-set").disabled,
  })`);
  let gf = await grokForm();
  assert.match(gf.modelHelp, /^Listed by grok models, .* Pick Other… for any other model name\.$/);
  assert.deepEqual(gf.options, ["", "g-known", "g-unknown", "__other__"]);
  await change("#f-model-set", "g-known");
  await page.waitFor(`document.querySelectorAll("#f-effort-set option").length === 4`);
  assert.deepEqual((await grokForm()).efforts, ["", "none", "low", "high"]);
  await change("#f-model-set", "g-unknown");
  await page.waitFor(`document.querySelectorAll("#f-effort-set option").length === 5`);
  gf = await grokForm();
  assert.deepEqual([gf.efforts, gf.disabled], [["", "low", "medium", "high", "xhigh"], false]);
  file = await untilFile(f => f.reviewers.grok && f.reviewers.grok.model === "g-unknown");
  assert.equal(file.reviewers.grok.model, "g-unknown");
  // back to Codex: the default reviewer leaves the key out, and the form shows Codex again
  await change("#f-reviewer-set", "codex");
  file = await untilFile(f => !Object.hasOwn(f, "reviewer"));
  assert.equal(Object.hasOwn(file, "reviewer"), false);
  assert.equal(await page.evaluate(`document.getElementById("f-target").value`), "codex");
  await page.waitFor(SAVED);

  // Sessions by Claude Code and Antigravity: the list names each reviewer's default model, the
  // session page its name and letters; a model without levels shows no effort
  const rvRoot = path.join(tmp, "reviewers");
  const rvFx = buildReviewerFixture(rvRoot);
  const dR = await startDashboard({ root: rvRoot, port: 0, open: false, discoveryFile: null, catalogs });
  const rvPage = await browser.newPage(1400, 1200);
  try {
    await rvPage.goto(`${dR.url}#/`);
    await rvPage.waitFor(`document.querySelectorAll("#history tr[data-go]").length === 4`);
    await rvPage.waitFor(`/Fam X \\(High\\) · Antigravity default/.test(document.getElementById("history").textContent)`);
    const models = await rvPage.evaluate(`[...document.querySelectorAll("#history tr[data-go]")].map(tr => tr.children[5].firstChild.textContent)`);
    assert.deepEqual(models, ["g-unknown", "Fam X (High) · Antigravity default", "solo-y", "Claude Code default"]);
    // the effort tag sits on the Model cell's second line, except where the model has no levels
    // (solo-y); agy's default model runs with --effort, so its stored level is the one used
    const tones = await rvPage.evaluate(`[...document.querySelectorAll("#history tr[data-go]")].map(tr => tr.children[5].querySelector(".line2 > .eff")?.className || null)`);
    assert.deepEqual(tones, ["eff xhigh", "eff low", null, "eff max"]);
    const facts = async id => {
      await rvPage.evaluate(`location.hash = "#/s/lantern/${id}"`);
      await rvPage.waitFor(`document.querySelector("#thread .mark.rv img") && document.getElementById("f-reviewer").textContent !== ""`);
      return rvPage.evaluate(`({
        reviewer: document.getElementById("f-reviewer").textContent,
        model: document.getElementById("f-model").textContent,
        effort: document.getElementById("f-effort").textContent,
        letters: document.querySelector("#thread .mark.rv img").getAttribute("alt"),
      })`);
    };
    assert.deepEqual(await facts(path.basename(rvFx.sessions.claude)), { reviewer: "Claude Code", model: "Claude Code default", effort: "max", letters: "CC" });
    await facts(path.basename(rvFx.sessions.agySolo));
    // the model's name and its missing levels come with agy's list, loaded in the background
    await rvPage.waitFor(`document.getElementById("f-model").textContent === "Solo Y"`);
    assert.deepEqual(await facts(path.basename(rvFx.sessions.agySolo)), { reviewer: "Antigravity", model: "Solo Y", effort: "—", letters: "AG" });
    assert.deepEqual(await facts(path.basename(rvFx.sessions.grok)), { reviewer: "Grok Build", model: "g-unknown", effort: "xhigh", letters: "GK" });
    await rvPage.evaluate(`location.hash = "#/settings"`);
    await rvPage.waitFor(`document.querySelectorAll("#avatars tr").length >= 4`);
    const parties = await rvPage.evaluate(`[...document.querySelectorAll("#avatars tr")].map(tr => [tr.querySelector("img").getAttribute("alt"), tr.children[0].textContent])`);
    assert.deepEqual(parties.filter(([, label]) => label.startsWith("Reviewer")), [["CC", "Reviewer · Claude Code"], ["AG", "Reviewer · Antigravity"], ["GK", "Reviewer · Grok Build"]]);
  } finally {
    await dR.close();
  }

  // Many finished sessions whose titles wrap differently: every page fits the window, Older
  // always moves forward, Newer comes back to the same rows
  const manyRoot = path.join(tmp, "many");
  const manyNow = Math.floor(Date.now() / 1000);
  for (let i = 0; i < 40; i++) {
    const long = i % 3 === 0 ? " Then explain how the invented workspace settings interact with the invented global defaults across every skill." : "";
    writeSession(path.join(manyRoot, "atlas", ".cross-review", "sessions"), `review-impl-20261015-${String(400 + i).padStart(3, "0")}`, {
      skill: "review-impl", mode: "branch", created: manyNow - 1000 - i * 60, meta: "APPROVE",
      inputs: [`## USER_REQUEST\nInvented request number ${i}.${long}\n`],
      rounds: [{ status: "completed", started: manyNow - 1000 - i * 60, elapsed: 1, review: "### VERDICT\n- Status: APPROVE\n- Reason: Invented approval.\n" }],
    });
  }
  // Five archived summaries of a removed worktree mixed in: counted by the pager, not clickable
  const histDir = path.join(process.env.HOME, ".cross-review", "history");
  fs.mkdirSync(histDir, { recursive: true });
  for (let i = 0; i < 5; i++) {
    const key = `00000000-0000-4000-8000-${String(500 + i).padStart(12, "0")}`;
    fs.writeFileSync(path.join(histDir, `${key}.json`), JSON.stringify({
      v: 1, history_key: key, id: `review-impl-20261015-${500 + i}`, skill: "review-impl", workspace: path.join(manyRoot, "gone-wt"),
      title: `Invented archived request ${i}.`, state: "approve", rounds: 1, issues: "No issues", issueCount: 0,
      model: null, reviewer: "codex", reviewerSeconds: 1, createdAt: manyNow - 1030 - i * 600, endedAt: manyNow - 1000 - i * 600,
    }));
  }
  const d3 = await startDashboard({ root: manyRoot, port: 0, open: false, discoveryFile: null, catalogs });
  const many = await browser.newPage(1400, 1200);
  try {
    await many.goto(`${d3.url}#/`);
    await many.waitFor(`/ of 45/.test(document.getElementById("h-pager").textContent)`);
    const pageOf = () => many.evaluate(`({
      range: document.getElementById("h-pager").querySelector("span").textContent,
      scrolls: document.documentElement.scrollHeight > window.innerHeight + 1,
      older: !document.querySelector('#h-pager a[data-hpage="1"]').classList.contains("off"),
    })`);
    const seen = [];
    for (let guard = 0; guard < 40; guard++) {
      const p = await pageOf();
      assert.equal(p.scrolls, false, `page ${p.range} fits the window`);
      const [from, to] = p.range.replace(/ of 45$/, "").split("–").map(Number);
      assert.equal(from, seen.length ? seen[seen.length - 1][1] + 1 : 1, `pages continue: ${JSON.stringify(seen)} then ${p.range}`);
      seen.push([from, to]);
      if (!p.older) break;
      await many.evaluate(`document.querySelector('#h-pager a[data-hpage="1"]').click()`);
    }
    assert.equal(seen[seen.length - 1][1], 45);
    assert.ok(seen.length >= 3, JSON.stringify(seen));
    await many.evaluate(`document.querySelector('#h-pager a[data-hpage="-1"]').click()`);
    const back = await pageOf();
    assert.equal(back.range, `${seen[seen.length - 2][0]}–${seen[seen.length - 2][1]} of 45`);

    // The removed worktree is a History filter option; the choice survives a list update
    const pick = await many.evaluate(`(() => {
      const f = document.getElementById("f-ws");
      f.value = "gone-wt";
      f.dispatchEvent(new Event("change"));
      const rows = [...document.querySelectorAll("#history tr[data-row]")];
      return { value: f.value, rows: rows.length, clickable: rows.filter(r => r.dataset.go).length,
        line2: rows[0].children[2].querySelector(".line2").textContent, model: rows[0].children[5].textContent,
        plans: [...document.getElementById("pf-ws").options].some(o => o.value === "gone-wt") };
    })()`);
    assert.deepEqual(pick, { value: "gone-wt", rows: 5, clickable: 0, line2: "gone-wt · review-impl · summary only", model: "Codex default", plans: false });
    // a new workspace reaches the page at the next rescan: the filter is rebuilt around the choice
    writeSession(path.join(manyRoot, "late-ws", ".cross-review", "sessions"), "review-impl-20261015-499", {
      skill: "review-impl", mode: "branch", created: manyNow, meta: "APPROVE", inputs: ["## USER_REQUEST\nInvented late request.\n"],
      rounds: [{ status: "completed", started: manyNow, elapsed: 1, review: "### VERDICT\n- Status: APPROVE\n- Reason: Invented approval.\n" }],
    });
    await many.waitFor(`[...document.getElementById("f-ws").options].some(o => o.value === "late-ws")`, 20000);
    assert.equal(await many.evaluate(`document.getElementById("f-ws").value`), "gone-wt", "the archived workspace stays selected after an update");
    assert.equal(await many.evaluate(`document.querySelectorAll("#history tr[data-row]").length`), 5);
  } finally {
    await d3.close();
  }

  // Odd names from session data: a caller with a blank name and title falls back to "AG"; a
  // caller named "constructor" and a workspace named "__proto__" are plain keys, not
  // properties every object inherits
  const blankRoot = path.join(tmp, "blank");
  for (const [ws, id, caller] of [["quill", "review-impl-20261015-500", { name: "  ", title: "   ", version: "1.0.0" }], ["__proto__", "review-impl-20261015-501", { name: "constructor", title: "Invented Agent", version: "1.0.0" }]]) writeSession(path.join(blankRoot, ws, ".cross-review", "sessions"), id, {
    skill: "review-impl", mode: "branch", created: manyNow - 600, meta: "APPROVE",
    state: { caller },
    inputs: ["## USER_REQUEST\nInvented request with a blank caller.\n", "## FIXED_ITEMS\nISSUE-1: Invented defect — fixed in src/a.js:1\n\n## DISPUTED_ITEMS\nNone — all issues addressed\n"],
    rounds: [
      { status: "completed", started: manyNow - 600, elapsed: 1, review: "### ISSUE-1: Invented defect\n- Category: bug\n- Severity: low\n- Location: `src/a.js:1`\n- Problem: Invented.\n- Suggested fix: Invented.\n\n### VERDICT\n- Status: REVISE\n- Reason: Invented.\n" },
      { status: "completed", started: manyNow - 300, elapsed: 1, review: "### VERDICT\n- Status: APPROVE\n- Reason: Invented approval.\n" },
    ],
  });
  // A session without stored inputs (no ask, no replies): each reviewer round still gets its
  // own label, newest on top
  writeSession(path.join(blankRoot, "quill", ".cross-review", "sessions"), "review-impl-20261015-502", {
    skill: "review-impl", mode: "branch", created: manyNow - 900, meta: "APPROVE",
    state: { caller: { name: "  ", title: "   ", version: "1.0.0" } },
    rounds: [
      { status: "completed", started: manyNow - 900, elapsed: 1, review: "### ISSUE-1: Invented defect\n- Category: bug\n- Severity: low\n- Location: `src/a.js:1`\n- Problem: Invented.\n- Suggested fix: Invented.\n\n### VERDICT\n- Status: REVISE\n- Reason: Invented.\n" },
      { status: "completed", started: manyNow - 800, elapsed: 1, review: "### ISSUE-2: Another invented defect\n- Category: bug\n- Severity: low\n- Location: `src/b.js:2`\n- Problem: Invented.\n- Suggested fix: Invented.\n\n### VERDICT\n- Status: REVISE\n- Reason: Invented.\n" },
      { status: "completed", started: manyNow - 700, elapsed: 1, review: "### VERDICT\n- Status: APPROVE\n- Reason: Invented approval.\n" },
    ],
  });
  const d4 = await startDashboard({ root: blankRoot, port: 0, open: false, discoveryFile: null, catalogs });
  const blank = await browser.newPage(1400, 900);
  try {
    await blank.goto(`${d4.url}#/s/quill/review-impl-20261015-500`);
    await blank.waitFor(`document.querySelectorAll("#thread .m").length > 0 && document.querySelector("#thread .mark.ag")`);
    assert.equal(await blank.evaluate(`document.querySelector("#thread .mark.ag img").alt`), "AG");
    await blank.evaluate(`location.hash = "#/s/quill/review-impl-20261015-502"`);
    await blank.waitFor(`document.querySelectorAll("#thread .m").length === 3`);
    assert.deepEqual(await blank.evaluate(`[...document.querySelectorAll("#thread .round-label")].map(e => e.textContent)`), ["ROUND 3", "ROUND 2", "ROUND 1"]);
    await blank.evaluate(`location.hash = "#/s/__proto__/review-impl-20261015-501"`);
    await blank.waitFor(`document.querySelector("#thread .mark.ag img")?.alt === "I"`);
    await blank.evaluate(`location.hash = "#/settings"`);
    await blank.waitFor(`document.querySelectorAll("#avatars tr").length === 4`);
    assert.deepEqual(await blank.evaluate(`[...document.querySelectorAll("#avatars tr")].slice(2).map(tr => tr.querySelector("img").alt).sort()`), ["AG", "I"]);
    fs.writeFileSync(path.join(blankRoot, "__proto__", ".cross-review", "config.json"), JSON.stringify({ effort: "low" }));
    await blank.evaluate(`location.hash = "#/settings/__proto__"`);
    await blank.waitFor(`document.getElementById("preview-title").textContent === "Show __proto__/.cross-review/config.json"`);
    assert.equal(await blank.evaluate(`document.getElementById("settings-error").textContent`), "");
    assert.match(await blank.evaluate(`document.getElementById("preview").textContent`), /"effort": "low"/);
    // A broken file shows its error until a save replaces it
    const quillFile = path.join(blankRoot, "quill", ".cross-review", "config.json");
    fs.writeFileSync(quillFile, "{ broken");
    await blank.evaluate(`location.hash = "#/settings/quill"`);
    await blank.waitFor(`document.getElementById("preview-title").textContent === "Show quill/.cross-review/config.json"`);
    assert.match(await blank.evaluate(`document.getElementById("settings-error").textContent`), /not valid JSON/);
    await blank.evaluate(`(() => { const e = document.getElementById("f-effort-set"); e.value = "low"; e.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    for (let i = 0; i < 50 && fs.readFileSync(quillFile, "utf8").includes("broken"); i++) await new Promise(r => setTimeout(r, 100));
    await blank.waitFor(SAVED);
    assert.deepEqual(JSON.parse(fs.readFileSync(quillFile, "utf8")), { reviewers: { codex: { effort: "low" } } });
    assert.equal(await blank.evaluate(`document.getElementById("settings-error").textContent`), "");
  } finally {
    await d4.close();
  }

  // In progress names what the latest review kept open: an issue the agent fixed that still
  // reproduces, and one it disputed that the reviewer kept
  const openRoot = path.join(tmp, "open-kinds");
  const openNow = Math.floor(Date.now() / 1000);
  const block = id => `### ISSUE-${id}: Invented defect ${id}\n- Category: bug\n- Severity: medium\n- Problem: Invented.\n`;
  const revise = ids => ids.map(block).join("\n") + "\n### VERDICT\n- Status: REVISE\n- Reason: Invented.\n";
  writeSession(path.join(openRoot, "ledger", ".cross-review", "sessions"), "review-impl-20261015-600", {
    skill: "review-impl", mode: "working-tree", created: openNow - 600,
    inputs: ["## USER_REQUEST\nInvented request.\n", "## FIXED_ITEMS\nISSUE-1: Invented — fixed in src/a.js:1\n\n## DISPUTED_ITEMS\nISSUE-2: Invented — not a defect\n"],
    rounds: [{ status: "completed", started: openNow - 500, elapsed: 30, review: revise([1, 2]) }, { status: "completed", started: openNow - 300, elapsed: 30, review: revise([1, 2]) }],
  });
  // ultra has a colour of its own (plum), not the grey of an unlisted level
  writeSession(path.join(openRoot, "ledger", ".cross-review", "sessions"), "review-impl-20261015-620", {
    skill: "review-impl", mode: "working-tree", created: openNow - 9500, meta: "APPROVE", inputs: ["## USER_REQUEST\nInvented ultra review.\n"],
    state: { effort: "ultra", effort_applied: "ultra", ended_at: openNow - 9400, end_outcome: "finalized" },
    rounds: [{ status: "completed", started: openNow - 9450, elapsed: 30, review: "### VERDICT\n- Status: APPROVE\n- Reason: Invented.\n" }],
  });
  // an agy review whose launch recorded the effort it passed: shown as recorded, even on a model
  // today's list says has no levels (and the same model without a record shows none)
  for (const [id, state] of [["review-impl-20261015-610", { effort: "low", effort_applied: "low" }], ["review-impl-20261015-611", { effort: "low" }]]) {
    writeSession(path.join(openRoot, "lamp", ".cross-review", "sessions"), id, {
      skill: "review-impl", mode: "working-tree", reviewer: "agy", created: openNow - 9000, meta: "APPROVE", inputs: ["## USER_REQUEST\nInvented agy review.\n"],
      state: { model: "solo-y", ended_at: openNow - 8800, end_outcome: "finalized", ...state },
      rounds: [{ status: "completed", started: openNow - 8900, elapsed: 30, review: "### VERDICT\n- Status: APPROVE\n- Reason: Invented.\n" }],
    });
  }
  // summary-only rows (a removed worktree) on the same no-level model: a recorded "low" keeps its
  // tag on line two; a recorded null and a summary without the key have none
  const openHist = path.join(process.env.HOME, ".cross-review", "history");
  fs.mkdirSync(openHist, { recursive: true });
  for (const [n, extra] of [[1, { effort: "low" }], [2, { effort: null }], [3, {}]]) {
    const key = `00000000-0000-4000-8000-${String(700 + n).padStart(12, "0")}`;
    fs.writeFileSync(path.join(openHist, `${key}.json`), JSON.stringify({
      v: 1, history_key: key, id: `review-impl-20261015-${700 + n}`, skill: "review-impl", workspace: path.join(openRoot, "gone-lamp"),
      title: `Invented archived agy review ${n}.`, state: "approve", rounds: 1, issues: "No issues", issueCount: 0,
      model: "solo-y", reviewer: "agy", reviewerSeconds: 1, createdAt: openNow - 7000 - n, endedAt: openNow - 6900 - n, ...extra,
    }));
  }
  const d5 = await startDashboard({ root: openRoot, port: 0, open: false, discoveryFile: null, catalogs });
  const openPage = await browser.newPage(1400, 900);
  try {
    await openPage.goto(`${d5.url}#/`);
    await openPage.waitFor(`document.querySelectorAll("#active tr[data-go]").length === 1`);
    assert.equal(await openPage.evaluate(`document.querySelector("#active tr[data-go]").cells[3].querySelector(".line2").textContent`), "2 issues · 1 still open, 1 maintained in round 2");
    // once agy's list is in, the unrecorded row loses its tag; the recorded one keeps it
    await openPage.waitFor(`!document.querySelector('#history tr[data-go$="/review-impl-20261015-611"] .eff')`);
    const agyTags = await openPage.evaluate(`Object.fromEntries([...document.querySelectorAll("#history tr[data-go]")].map(tr => [tr.dataset.go.split("/").pop(), tr.children[5].querySelector(".eff")?.textContent || null]))`);
    assert.deepEqual(agyTags, { "review-impl-20261015-610": "low", "review-impl-20261015-611": null, "review-impl-20261015-620": "ultra" });
    const ultra = await openPage.evaluate(`(() => { const t = document.querySelector('#history tr[data-go$="/review-impl-20261015-620"] .eff'); return { cls: t.className, plum: getComputedStyle(t).color === getComputedStyle(document.documentElement).getPropertyValue("--plum").trim().replace(/^#(..)(..)(..)$/, (_, r, g, b) => \`rgb(\${parseInt(r, 16)}, \${parseInt(g, 16)}, \${parseInt(b, 16)})\`) }; })()`);
    assert.deepEqual(ultra, { cls: "eff ultra", plum: true });
    const archivedTags = await openPage.evaluate(`[...document.querySelectorAll("#history tr[data-row]:not([data-go])")].map(tr => [tr.children[2].textContent.match(/archived agy review (\\d)/)?.[1], tr.children[5].querySelector(".line2 > .eff")?.textContent || null]).sort()`);
    assert.deepEqual(archivedTags, [["1", "low"], ["2", null], ["3", null]]);
  } finally {
    await d5.close();
  }

  // Nothing in progress: the words alone
  const empty = await browser.newPage(1400, 900);
  const emptyRoot = path.join(tmp, "empty");
  fs.mkdirSync(path.join(emptyRoot, ".cross-review", "sessions"), { recursive: true });
  const d2 = await startDashboard({ root: emptyRoot, port: 0, open: false, discoveryFile: null, catalogs });
  try {
    await empty.goto(`${d2.url}#/`);
    await empty.waitFor(`document.querySelector("#active .empty-state")`);
    assert.equal(await empty.evaluate(`document.querySelector("#active .empty-state").textContent.trim()`), "Nothing in progress.");
    assert.equal(await empty.evaluate(`document.querySelectorAll("#active .empty-state img").length`), 0, "the words alone, no pictures");
  } finally {
    await d2.close();
  }

  await settingsAtOnceChecks(browser);
  await otherModelChecks(browser);
  await updateChecks(browser);
  await lateCatalogChecks(browser);

  await plansChecks(browser);
  await testSlotChecks(browser);
  await testObservationChecks(browser);
  await testHistoryPageChecks(browser);

  console.log(`dashboard-ui: ok (${dom.active.length} in progress, ${dom.history} of ${sessions.history.length} in history on the first page)`);
  console.log(`screenshots: ${shots}`);
} finally {
  await browser.close();
  await d.close();
  // Chrome helpers can still be writing into the profile for a moment after the kill
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

// ---------- Settings without waiting ----------

/**
 * Settings show at once: from the model list an earlier run saved while the reviewer is asked
 * again, and on a later visit from what the page loaded before; what the server answers then
 * replaces every field the user did not touch.
 */
async function settingsAtOnceChecks(browser) {
  const cacheFile = path.join(tmp, "models-cache.json");
  fs.writeFileSync(cacheFile, JSON.stringify({ models: [{ slug: "model-old", name: "Model Old", description: "An invented saved model.", efforts: ["high"] }], reviewer: { version: "codex-cli 9.9.8-invented", loggedIn: true }, fetchedAt: Math.floor(Date.now() / 1000) - 3600 }));
  let release;
  const slow = { ...catalog, listModels: () => new Promise(r => { release = () => r(catalog.listModels()); }) };
  const d8 = await startDashboard({ root, port: 0, open: false, discoveryFile: null, catalogs: { codex: slow }, catalogCaches: { codex: cacheFile } });
  const options = `[...document.querySelectorAll("#f-model-set option")].map(o => o.textContent)`;
  const holdLoad = `(() => {
    const native = window.fetch;
    window.fetch = async (...args) => {
      const res = await native(...args);
      if (args[0] === "/api/settings" && !args[1] && !window.held) {
        window.held = true;
        await new Promise(r => { window.releaseLoad = r; });
      }
      return res;
    };
  })()`;
  const page = await browser.newPage(1400, 1000);
  try {
    // The saved list shows while Codex is still being asked; a field touched meanwhile stays
    await page.goto(`${d8.url}#/settings`);
    await page.waitFor(`${options}.includes("Model Old")`);
    assert.equal(await page.evaluate(`document.getElementById("reviewer-help").textContent`), "codex-cli 9.9.8-invented, signed in");
    await page.evaluate(`(() => { const f = document.getElementById("f-showplans"); f.value = "on"; f.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    release();
    await page.waitFor(`${options}.includes("Model A")`);
    assert.equal((await page.evaluate(options)).includes("Model Old"), false);
    assert.equal(await page.evaluate(`document.getElementById("reviewer-help").textContent`), "codex-cli 9.9.9-invented, signed in");
    assert.equal(await page.evaluate(`document.getElementById("f-showplans").value`), "on");
    assert.match(await page.evaluate(`document.getElementById("preview").textContent`), /"open_plans": true/);
    assert.equal(JSON.parse(fs.readFileSync(cacheFile, "utf8")).models[0].slug, "model-a", "the new list replaced the saved one");

    // A new page loads Settings in the background, so Settings opens filled in before its own
    // load answers; that answer then brings a change made outside the page, and keeps the
    // field touched meanwhile
    const globalFile = path.join(process.env.HOME, ".cross-review", "config.json");
    const before = JSON.parse(fs.readFileSync(globalFile, "utf8"));
    const beforeEffort = savedCodex(globalFile).effort;
    const fresh = await browser.newPage(1400, 1000);
    try {
      await fresh.goto(`${d8.url}#/`);
      await fresh.waitFor(`performance.getEntriesByType("resource").some(e => e.name.endsWith("/api/settings") && e.responseEnd > 0)`);
      fs.writeFileSync(globalFile, JSON.stringify({ ...before, reviewers: { ...before.reviewers, codex: { ...(before.reviewers && before.reviewers.codex), effort: "xhigh" } } }));
      await fresh.evaluate(holdLoad);
      await fresh.evaluate(`location.hash = "#/settings"`);
      await fresh.waitFor(`typeof window.releaseLoad === "function"`);
      assert.equal(await fresh.evaluate(`document.querySelectorAll("#per-skill tr").length`), 5, "the form is filled while the load is held");
      assert.equal(await fresh.evaluate(`document.getElementById("preview-title").textContent`), "Show ~/.cross-review/config.json");
      assert.match(await fresh.evaluate(`document.getElementById("preview").textContent`), new RegExp(`"effort": "${beforeEffort}"`));
      assert.ok(await fresh.evaluate(`${options}.includes("Model A")`));
      await fresh.evaluate(`(() => { const f = document.getElementById("f-showplans"); f.value = "on"; f.dispatchEvent(new Event("change", { bubbles: true })); window.releaseLoad(); })()`);
      await fresh.waitFor(`/"effort": "xhigh"/.test(document.getElementById("preview").textContent)`);
      assert.equal(await fresh.evaluate(`document.getElementById("f-showplans").value`), "on");
      assert.match(await fresh.evaluate(`document.getElementById("preview").textContent`), /"open_plans": true/);
    } finally {
      fs.writeFileSync(globalFile, JSON.stringify(before));
    }

    // A save made while the page's own load is held: the load that answers afterwards predates
    // the save, so it is asked again and the saved value stays
    try {
      await page.evaluate(`location.hash = "#/"`);
      await page.waitFor(`document.getElementById("sessions").classList.contains("on")`);
      await page.evaluate(holdLoad);
      await page.evaluate(`location.hash = "#/settings"`);
      await page.waitFor(`typeof window.releaseLoad === "function"`);
      await page.evaluate(`(() => { const e = document.getElementById("f-effort-set"); e.value = "low"; e.dispatchEvent(new Event("change", { bubbles: true })); })()`);
      for (let i = 0; i < 50 && savedCodex(globalFile).effort !== "low"; i++) await new Promise(r => setTimeout(r, 100));
      await page.waitFor(SAVED);
      await page.evaluate(`(async () => { window.releaseLoad(); await new Promise(r => setTimeout(r, 400)); })()`);
      assert.equal(await page.evaluate(`document.getElementById("f-effort-set").value`), "low");
      assert.match(await page.evaluate(`document.getElementById("preview").textContent`), /"effort": "low"/);
    } finally {
      fs.writeFileSync(globalFile, JSON.stringify(before));
    }
  } finally {
    await d8.close();
  }

  // A session page opened first names its model once the background load and the reviewer's
  // new list arrive
  let release2;
  const slow2 = { ...catalog, listModels: () => new Promise(r => { release2 = () => r(catalog.listModels()); }) };
  fs.writeFileSync(cacheFile, JSON.stringify({ models: [{ slug: "model-old", name: "Model Old", description: "An invented saved model.", efforts: ["high"] }], reviewer: null, fetchedAt: 1000 }));
  const d9 = await startDashboard({ root, port: 0, open: false, discoveryFile: null, catalogs: { codex: slow2 }, catalogCaches: { codex: cacheFile } });
  try {
    const id = path.basename(fx.sessions.waiting);
    const ws = encodeURIComponent(path.relative(root, path.dirname(path.dirname(path.dirname(fx.sessions.waiting)))));
    const detail = await browser.newPage(1400, 1000);
    await detail.goto(`${d9.url}#/s/${ws}/${id}`);
    await detail.waitFor(`/^model-a · /.test(document.getElementById("f-model").textContent)`);
    release2();
    await detail.waitFor(`/^Model A · /.test(document.getElementById("f-model").textContent)`);
  } finally {
    await d9.close();
  }
}

/** A model list that arrives after the Sessions page drew names the default model in In progress too, not only in History. */
async function lateCatalogChecks(browser) {
  let release;
  const late = { ...catalog, listModels: () => new Promise(r => { release = () => r([{ slug: "model-a", name: "Model A", description: "", efforts: ["high"] }]); }) };
  const d12 = await startDashboard({ root, port: 0, open: false, discoveryFile: null, catalogs: { codex: late } });
  const page = await browser.newPage(1400, 1000);
  try {
    await page.goto(`${d12.url}#/`);
    await page.waitFor(`document.querySelectorAll("#active tr[data-go]").length > 0`);
    // the model's words only, without the effort tag after them
    const noTag = el => `(e => { const c = e.cloneNode(true); c.querySelectorAll(".eff").forEach(t => t.remove()); return c.textContent.trimEnd(); })(${el})`;
    const before = await page.evaluate(noTag(`document.querySelector("#active tr[data-go] .line2")`));
    assert.match(before, / · Codex default$/);
    release();
    await page.waitFor(`document.getElementById("history").textContent.includes("Model A · Codex default")`);
    const active = await page.evaluate(`[...document.querySelectorAll("#active tr[data-go]")].map(tr => ${noTag(`tr.cells[2].querySelector(".line2")`)})`);
    assert.ok(active.every(s => s.endsWith(" · Model A · Codex default")), JSON.stringify(active));
  } finally {
    await d12.close();
  }
}

/** A model name typed under Other… stays while an earlier change finishes saving, and saves when the field is left. */
async function otherModelChecks(browser) {
  const otherRoot = path.join(tmp, "other");
  fs.mkdirSync(path.join(otherRoot, ".cross-review", "sessions"), { recursive: true });
  const d10 = await startDashboard({ root: otherRoot, port: 0, open: false, discoveryFile: null, catalogs: { codex: { ...catalog, listModels: async () => null } } });
  const globalFile = path.join(process.env.HOME, ".cross-review", "config.json");
  const before = fs.readFileSync(globalFile, "utf8");
  const page = await browser.newPage(1400, 1000);
  try {
    await page.goto(`${d10.url}#/settings`);
    await page.waitFor(`[...document.querySelectorAll("#f-model-set option")].some(o => o.value === "__other__")`);
    await page.evaluate(`(() => {
      const native = window.fetch;
      window.fetch = async (...args) => {
        const res = await native(...args);
        if (args[0] === "/api/settings" && args[1] && args[1].method === "POST" && !window.held) {
          window.held = true;
          await new Promise(r => { window.releaseSave = r; });
        }
        return res;
      };
      const e = document.getElementById("f-effort-set"); e.value = "low"; e.dispatchEvent(new Event("change", { bubbles: true }));
      const m = document.getElementById("f-model-set"); m.value = "__other__"; m.dispatchEvent(new Event("change", { bubbles: true }));
      document.getElementById("f-model-other").value = "model-half";
    })()`);
    await page.waitFor(`typeof window.releaseSave === "function"`);
    await page.evaluate(`window.releaseSave()`);
    await page.waitFor(SAVED);
    const other = await page.evaluate(`(() => { const o = document.getElementById("f-model-other"); return { on: o.classList.contains("on"), value: o.value, focused: document.activeElement === o }; })()`);
    assert.deepEqual(other, { on: true, value: "model-half", focused: true });
    assert.equal(savedCodex(globalFile).model, undefined, "the half-typed name is not saved");
    await page.evaluate(`(() => { const o = document.getElementById("f-model-other"); o.value = "model-whole"; o.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await page.waitFor(SAVED);
    assert.equal(savedCodex(globalFile).model, "model-whole");
  } finally {
    fs.writeFileSync(globalFile, before);
    await d10.close();
  }
}

/** Check for updates: the footer link, Settings' Check now, and the global tick. */
async function updateChecks(browser) {
  const updRoot = path.join(tmp, "updates");
  fs.mkdirSync(path.join(updRoot, "quarry", ".cross-review", "sessions"), { recursive: true });
  let answer;
  const latestVersion = () => new Promise(r => { answer = r; });
  const d11 = await startDashboard({ root: updRoot, port: 0, open: false, discoveryFile: null, catalogs, latestVersion, updateCache: path.join(tmp, "update-cache.json") });
  const globalFile = path.join(process.env.HOME, ".cross-review", "config.json");
  const before = fs.readFileSync(globalFile, "utf8");
  const page = await browser.newPage(1400, 1000);
  const help = () => page.evaluate(`document.getElementById("update-help").textContent`);
  try {
    await page.goto(`${d11.url}#/settings`);
    await page.waitFor(`document.getElementById("updates-block").classList.contains("on") && /Not checked yet/.test(document.getElementById("update-help").textContent)`);
    assert.equal(await page.evaluate(`document.getElementById("f-updates").checked`), false, "off by default");
    assert.equal(await page.evaluate(`document.getElementById("update-link").textContent`), "Update");
    // Check now: Checking… while npm is asked, then the newer version, here and in the footer
    await page.evaluate(`document.getElementById("check-update").click()`);
    await page.waitFor(`document.getElementById("update-help").textContent === "Checking…" && document.getElementById("check-update").disabled`);
    answer("99.0.0");
    await page.waitFor(`/Version 99\\.0\\.0 is out/.test(document.getElementById("update-help").textContent)`);
    assert.match(await help(), /you have \d+\.\d+\.\d+\. Run npx @tlelabs\/cross-review@latest to update\.$/);
    assert.deepEqual(await page.evaluate(`(() => { const a = document.getElementById("update-link"); return [a.textContent, a.classList.contains("new")]; })()`), ["Update available: 99.0.0", true]);
    // the link's tooltip gives the command
    assert.match(await page.evaluate(`document.getElementById("update-link").title`), /^Version 99\.0\.0 is out; you have \d+\.\d+\.\d+\. Run npx @tlelabs\/cross-review@latest to update\.$/);
    await page.screenshot(path.join(shots, "settings-updates-1400.png"));
    // the tick saves to the global file; a workspace has no Updates block
    await page.evaluate(`(() => { const c = document.getElementById("f-updates"); c.checked = true; c.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await page.waitFor(SAVED);
    assert.equal(savedCodex(globalFile).check_updates, true);
    await page.evaluate(`location.hash = "#/settings/quarry"`);
    await page.waitFor(`document.getElementById("preview-title").textContent === "Show quarry/.cross-review/config.json"`);
    assert.equal(await page.evaluate(`document.getElementById("updates-block").classList.contains("on")`), false);
    // another page opened later shows the kept answer in its footer at once
    const other = await browser.newPage(1400, 900);
    await other.goto(`${d11.url}#/`);
    await other.waitFor(`document.getElementById("update-link").textContent === "Update available: 99.0.0"`);
    // in a narrow window the footer keeps to one line, so --foot (what body and the sidebar keep clear) is its height
    const narrow = await browser.newPage(420, 700);
    await narrow.goto(`${d11.url}#/`);
    await narrow.waitFor(`document.getElementById("update-link").textContent === "Update available: 99.0.0"`);
    const foot = await narrow.evaluate(`(() => { const p = document.createElement("div"); p.style.height = "var(--foot)"; document.body.append(p); const want = p.getBoundingClientRect().height; p.remove(); return { got: document.querySelector(".site-foot").getBoundingClientRect().height, want }; })()`);
    assert.ok(Math.abs(foot.got - foot.want) < 0.5, `footer ${foot.got}px, --foot ${foot.want}px`);
  } finally {
    fs.writeFileSync(globalFile, before);
    await d11.close();
  }
}

// ---------- Plans (dashboard-plans plan, Phase 4) ----------

async function plansChecks(browser) {
  const GIT_ENV = { GIT_AUTHOR_NAME: "Invented", GIT_AUTHOR_EMAIL: "invented@example.invalid", GIT_COMMITTER_NAME: "Invented", GIT_COMMITTER_EMAIL: "invented@example.invalid" };
  const git = (ws, ...args) => {
    const r = spawnSync("git", ["-C", ws, ...args], { encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // scrolled to the element (just under the pinned top bar), or as far as the page goes
  const reached = id => `(Math.abs(document.getElementById("${id}").getBoundingClientRect().top - document.querySelector(".top").getBoundingClientRect().bottom) < 40 || (window.scrollY > 0 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2))`;
  const t = Math.floor(Date.now() / 1000);
  const planRoot = path.join(tmp, "plans");
  const pfx = buildFixture(planRoot, { now: t, livePid: process.pid });
  const ppl = buildPlans(pfx);
  const { harbor, orchard, inkwell } = pfx.workspaces;
  // harbor: a repo that keeps its plans, with phase 1's commit; orchard: a repo that ignores them
  git(harbor, "init", "-q");
  git(harbor, "commit", "-q", "--allow-empty", "-m", "feat(export): one row model behind CSV and JSON");
  const sha1 = git(harbor, "log", "-1", "--format=%h");
  git(orchard, "init", "-q");
  fs.writeFileSync(path.join(orchard, ".cross-review", ".gitignore"), "*\n");
  // the checkpoint session the Progress Log names
  writeSession(path.join(harbor, ".cross-review", "sessions"), "review-impl-20261013-004", {
    skill: "review-impl", mode: "branch", created: t - 9000, meta: "APPROVE", state: { ended_at: t - 8000, end_outcome: "finalized" },
    inputs: ["BASE_BRANCH: a1b2c3d\n\n## USER_REQUEST\nInvented checkpoint after phase 1.\n"],
    rounds: [{ status: "completed", started: t - 9000, elapsed: 60, review: "### VERDICT\n- Status: APPROVE\n- Reason: Invented.\n", acts: [] }],
  });
  // fallback documents: one with an intro, a table and two sections; one without a title
  const notes = writePlan(pl(ppl), "notes.md", "# Sync notes\n\nAn invented opening line.\n\n## Options\n\n| Option | Cost |\n|---|---|\n| Merge | A diff |\n\n## Open questions\n\n- Tombstones?\n");
  writePlan(pl(ppl), "untitled.md", "Only a line of invented text.\n");
  function pl(x) {
    return x.atlas;
  }
  const d5 = await startDashboard({ root: planRoot, port: 0, open: false, discoveryFile: null, catalogs, tickMs: 300, rescanMs: 1000 });
  const page = await browser.newPage(1400, 1300);
  try {
    const api = async p => (await fetch(`http://127.0.0.1:${d5.port}${p}`, { headers: { Authorization: `Bearer ${d5.token}` } })).json();
    const list = await api("/api/sessions");
    await page.goto(`${d5.url}#/plans`);
    await page.waitFor(`document.getElementById("plans").classList.contains("on") && document.querySelectorAll("#plan-list tr[data-go]").length > 0`);
    assert.equal(await page.evaluate(`document.querySelector('.top nav a.on').dataset.nav`), "plans");
    const rows = await page.evaluate(`[...document.querySelectorAll("#plan-list tr[data-go]")].map(tr => ({
      go: tr.dataset.go, st: tr.querySelector(".st").textContent.trim(), plan: tr.cells[1].textContent, prog: tr.cells[2].textContent,
      bars: tr.querySelectorAll(".pbar i").length, done: tr.querySelectorAll(".pbar i.done").length, part: [...tr.querySelectorAll(".pbar i.part")].map(i => i.style.getPropertyValue("--p")),
      review: tr.cells[3].textContent,
    }))`);
    assert.equal(rows.length, list.plans.length);
    // the Plans tab counts the plans in progress or in review
    const live = list.plans.filter(p => p.state === "progress" || p.state === "review");
    assert.ok(live.length > 0);
    assert.deepEqual(await page.evaluate(`(() => { const a = document.querySelector('.top nav a[data-nav="plans"]'); return [a.querySelector(".count").textContent, a.title]; })()`),
      [String(live.length), [["in progress", "progress"], ["in review", "review"]].map(([k, v]) => [k, live.filter(p => p.state === v).length]).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(" · ")]);
    const row = file => rows.find(r => r.go.endsWith(`/${encodeURIComponent(file)}`));
    const ex = row("export-formats-plan.md");
    assert.equal(ex.st, "phase 3 of 5");
    assert.deepEqual([ex.bars, ex.done, ex.part], [5, 2, ["50%"]]);
    assert.match(ex.prog, /2 of 5 phases · 9 of 16 criteria/);
    assert.match(ex.plan, /harbor-app · export-formats-plan\.md · in git/);
    assert.match(ex.review, /approved.*review-plan-20261012-002/);
    assert.equal(row("shared-notebooks-plan.md").st, "ready to start");
    assert.match(row("shared-notebooks-plan.md").plan, /local only/);
    assert.match(row("shared-notebooks-plan.md").prog, /2 phases · not started/);
    assert.match(row("shared-notebooks-plan.md").review, /approved by you.*14 Oct/);
    assert.equal(row("sync-offline-plan.md").st, "draft");
    assert.match(row("sync-offline-plan.md").review, /not reviewed/);
    assert.equal(row("search-by-date-plan.md").st, "done");
    assert.match(row("search-by-date-plan.md").plan, /no git/);
    const doc = row("sync notes.md");
    assert.equal(doc.st, "document");
    assert.match(doc.prog, /—\s*not a loop-plan file/);
    assert.equal(doc.review.trim(), "—");
    assert.equal(row("notes.md").st, "document");
    // filters: state, and words only in the Target or only in a phase name; a document's body is not
    // searched, only its title and section titles
    const count = async (state, q) => page.evaluate(`(() => {
      const s = document.getElementById("pf-state"); s.value = ${JSON.stringify(state)}; s.dispatchEvent(new Event("change"));
      const q = document.getElementById("pf-search"); q.value = ${JSON.stringify(q)}; q.dispatchEvent(new Event("input"));
      return [...document.querySelectorAll("#plan-list tr[data-go]")].map(tr => decodeURIComponent(tr.dataset.go.split("/").pop()));
    })()`);
    assert.deepEqual(await count("done", ""), ["search-by-date-plan.md"]);
    assert.deepEqual((await count("doc", "")).sort(), ["notes.md", "sync notes.md", "untitled.md"]);
    assert.deepEqual(await count("", "toolbar"), ["export-formats-plan.md"]);
    assert.deepEqual(await count("", "streaming"), ["export-formats-plan.md"]);
    assert.deepEqual(await count("", "paragraph"), []);
    await count("", "");
    await page.screenshot(path.join(shots, "plans-1400.png"));

    // a row opens its plan; the Plans tab stays lit
    await page.evaluate(`document.querySelector('#plan-list tr[data-go$="export-formats-plan.md"] td').click()`);
    await page.waitFor(`location.hash === "#/p/harbor-app/export-formats-plan.md" && document.querySelector("#phases .phase")`);
    assert.equal(await page.evaluate(`document.querySelector('.top nav a.on').dataset.nav`), "plans");
    const exportText = fs.readFileSync(ppl.files.progress, "utf8");
    const metInFile = parsePlan(exportText).phases.reduce((n, p) => n + p.acs.filter(a => a.met).length, 0);
    const prog = await page.evaluate(`({
      title: document.getElementById("p-title").textContent, status: document.getElementById("p-status").className,
      what: document.querySelector("#p-status .what").textContent.trim(), target: document.getElementById("p-target").textContent,
      open: [...document.querySelectorAll("#phases .phase.open")].map(p => p.dataset.phase), met: document.querySelectorAll("#phases li.met").length,
      steps: document.querySelectorAll("#p-steps .s[data-jump]").length,
      foot1: document.querySelector('#phases .phase[data-phase="1"] .ph-foot').textContent, foot3: document.querySelector('#phases .phase[data-phase="3"] .ph-foot').textContent,
      log: [...document.querySelectorAll("#plog > div")].map(e => ({ d: e.querySelector(".d")?.textContent || "", k: e.querySelector(".k")?.className || "" })),
      link: document.querySelector('#plog a[href="#/s/harbor-app/review-impl-20261013-004"]')?.textContent,
      acs: document.getElementById("p-acs").textContent, git: document.getElementById("p-git").textContent,
      doneWhen: document.querySelectorAll("#p-done li").length,
    })`);
    assert.equal(prog.title, "CSV and JSON export");
    assert.equal(prog.status, "status progress");
    assert.match(prog.what, /^Phase 3 of 5 — Streaming large exports: 2 of 4 criteria met\.$/);
    assert.match(prog.target, /toolbar/);
    assert.deepEqual(prog.open, ["3"]);
    assert.equal(prog.met, metInFile);
    assert.equal(prog.steps, 5);
    assert.match(prog.foot1, new RegExp(`commit ${sha1}`));
    assert.match(prog.foot1, /review-impl-20261013-004/);
    assert.doesNotMatch(prog.foot3, /commit/);
    assert.equal(prog.log[0].d, "15 Oct");
    assert.ok(prog.log.some(l => /decision/.test(l.k)) && prog.log.some(l => /discovery/.test(l.k)));
    assert.equal(prog.link, "review-impl-20261013-004");
    assert.equal(prog.acs, `${metInFile} of 16 met`);
    assert.match(prog.git, /in git/);
    assert.equal(prog.doneWhen, 2);
    // the phase strip jumps to its phase; a closed phase opens on click
    await page.evaluate(`document.querySelector('#p-steps .s[data-jump="ph5"]').click()`);
    await page.waitFor(reached("ph5"));
    await page.evaluate(`document.querySelector('#phases .phase[data-phase="1"] .ph-head').click()`);
    assert.equal(await page.evaluate(`document.querySelector('#phases .phase[data-phase="1"]').classList.contains("open")`), true);
    await page.screenshot(path.join(shots, "plan-progress-1400.png"));

    // live: tick AC-3.3 on disk; the tab, the open phases and the scroll stay
    await page.evaluate(`window.scrollTo(0, 260)`);
    await sleep(800);
    const y = await page.evaluate(`window.scrollY`);
    assert.ok(y > 0);
    fs.writeFileSync(ppl.files.progress, exportText.replace("- [ ] AC-3.3", "- [x] AC-3.3"));
    await page.waitFor(`document.getElementById("p-acs").textContent === "${metInFile + 1} of 16 met"`);
    assert.deepEqual(await page.evaluate(`({ open: [...document.querySelectorAll("#phases .phase.open")].map(p => p.dataset.phase), tab: document.querySelector(".ptabs a.on").dataset.ptab, y: window.scrollY })`),
      { open: ["1", "3"], tab: "progress", y });
    // live: phase 3 completes and its checkpoint asks for changes; phase 3 stays open, phase 4 opens as the new current one
    writeSession(path.join(harbor, ".cross-review", "sessions"), "review-impl-20261016-007", {
      skill: "review-impl", mode: "branch", created: t - 600, inputs: ["BASE_BRANCH: a1b2c3d\n\n## USER_REQUEST\nInvented checkpoint after phase 3.\n"],
      rounds: [{ status: "completed", started: t - 600, elapsed: 60, review: "### VERDICT\n- Status: REVISE\n- Reason: Invented.\n", acts: [] }],
    });
    fs.writeFileSync(ppl.files.progress, `${exportText.replace("- [ ] AC-3.3", "- [x] AC-3.3").replace("- [ ] AC-3.4", "- [x] AC-3.4").trimEnd()}\n- 2026-10-16 Phase 3 checkpoint: review-impl-20261016-007 asked for changes.\n`);
    await page.waitFor(`document.getElementById("p-acs").textContent === "${metInFile + 2} of 16 met" && /review-impl-20261016-007/.test(document.querySelector('#phases .phase[data-phase="3"] .ph-foot').textContent)`);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll("#phases .phase.open")].map(p => p.dataset.phase)`), ["1", "3", "4"]);
    assert.match(await page.evaluate(`document.querySelector('#phases .phase[data-phase="3"] .ph-foot').textContent`), /^Checkpoint: review-impl · agent's turn · changes asked · review-impl-20261016-007/);
    assert.match(prog.foot1, /^Checkpoint: review-impl · approved · review-impl-20261013-004/, "an approved checkpoint says it once");

    // the Plan tab: every H2 in order, contents, "read phase N", and the /plan route
    await page.evaluate(`document.querySelector('.ptabs a[data-ptab="doc"]').click()`);
    const sections = parsePlan(fs.readFileSync(ppl.files.progress, "utf8")).sections.filter(x => x.title);
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll("#doc h2")].map(h => h.textContent)`), sections.map(x => x.title));
    assert.equal(await page.evaluate(`document.querySelectorAll("#toc a").length`), sections.length);
    assert.equal(await page.evaluate(`document.querySelectorAll("#toc a.sub").length`), 5);
    await page.evaluate(`document.querySelector('#toc a[data-toc="d-capacity"]').click()`);
    await page.waitFor(reached("d-capacity"));
    await page.screenshot(path.join(shots, "plan-doc-1400.png"));
    await page.evaluate(`document.querySelector('.ptabs a[data-ptab="progress"]').click()`);
    await page.evaluate(`document.querySelector('#phases .phase[data-phase="3"] [data-read]').click()`);
    await page.waitFor(`document.querySelector(".ptabs a.on").dataset.ptab === "doc" && location.hash.endsWith("/plan") && ${reached("d-phase-3")}`);
    await page.evaluate(`location.hash = "#/p/inkwell/search-by-date-plan.md/plan"`);
    await page.waitFor(`document.getElementById("p-title").textContent === "Search by date" && document.querySelector(".ptabs a.on").dataset.ptab === "doc" && document.querySelector("#doc h2")`);

    // live with the file unchanged: a review-plan session on the draft plan, round 1 → 2 → ended
    await page.evaluate(`location.hash = "#/p/harbor-app/sync-offline-plan.md"`);
    await page.waitFor(`document.getElementById("p-title").textContent === "Offline drafts" && document.getElementById("p-status").className === "status draft"`);
    await page.evaluate(`document.querySelector('.ptabs a[data-ptab="doc"]').click(); window.scrollTo(0, 200)`);
    // a smooth scroll from the steps before can still land; the mark is where the page settles
    await sleep(800);
    const y2 = await page.evaluate(`window.scrollY`);
    assert.ok(y2 > 0);
    const review = (rounds, end) => writeSession(path.join(harbor, ".cross-review", "sessions"), "review-plan-20261016-009", {
      skill: "review-plan", created: t - 300, inputs: [`PLAN_PATH: ${ppl.files.draft}\n`],
      state: { pid: process.pid, pgid: process.pid, ...(end ? { ended_at: Math.floor(Date.now() / 1000), end_outcome: "finalized" } : {}) }, meta: end ? "REVISE" : null,
      rounds: Array.from({ length: rounds }, (_, i) => (i === rounds - 1 && !end
        ? { status: "running", started: t - 60, elapsed: 0, acts: [] }
        : { status: "completed", started: t - 300 + i * 60, elapsed: 30, review: "### VERDICT\n- Status: REVISE\n- Reason: Invented.\n", acts: [] })),
    });
    review(1, false);
    await page.waitFor(`document.getElementById("p-status").className === "status running" && /round 1/.test(document.getElementById("p-review").textContent)`);
    review(2, false);
    await page.waitFor(`/round 2/.test(document.getElementById("p-review").textContent)`);
    review(2, true);
    await page.waitFor(`document.getElementById("p-status").className === "status draft"`);
    assert.deepEqual(await page.evaluate(`({ tab: document.querySelector(".ptabs a.on").dataset.ptab, y: window.scrollY })`), { tab: "doc", y: y2 });

    // fallback documents
    await page.evaluate(`location.hash = "#/p/atlas-notes/notes.md"`);
    await page.waitFor(`document.getElementById("p-title").textContent === "Sync notes" && document.getElementById("plan").classList.contains("fallback")`);
    const fb = await page.evaluate(`({
      tabs: getComputedStyle(document.querySelector(".ptabs")).display, target: getComputedStyle(document.getElementById("p-target")).display,
      note: !document.getElementById("p-note").hidden, kind: document.getElementById("p-kind").textContent,
      first: document.querySelector("#doc").firstElementChild.tagName, intro: document.querySelector("#doc p").textContent,
      h2: [...document.querySelectorAll("#doc h2")].map(h => h.textContent), toc: document.querySelectorAll("#toc a").length, table: !!document.querySelector("#doc .tbl > table"),
    })`);
    assert.deepEqual(fb, { tabs: "none", target: "none", note: true, kind: "markdown", first: "P", intro: "An invented opening line.", h2: ["Options", "Open questions"], toc: 2, table: true });
    await page.screenshot(path.join(shots, "plan-fallback-1400.png"));
    await page.evaluate(`location.hash = "#/p/atlas-notes/untitled.md/plan"`);
    await page.waitFor(`document.getElementById("p-title").textContent === "untitled.md"`);
    await page.evaluate(`location.hash = "#/p/atlas-notes/notes.md"`);
    await page.waitFor(`document.getElementById("p-title").textContent === "Sync notes"`);
    fs.appendFileSync(notes, "\n## Plan schema\nloop-plan/v1\n\n## Phase 1: Write it down\n### Acceptance criteria\n- [ ] AC-1.1: The notes exist\n");
    await page.waitFor(`!document.getElementById("plan").classList.contains("fallback") && getComputedStyle(document.querySelector(".ptabs")).display !== "none" && document.querySelector("#phases .phase")`);
    // a plan that disappears, and a plan that never existed
    fs.rmSync(notes);
    await page.waitFor(`!document.getElementById("p-gone").hidden && document.getElementById("p-body").hidden`);
    assert.match(await page.evaluate(`document.getElementById("p-gone").textContent`), /^This plan is no longer in \.cross-review\/plans\/\. Back to Plans$/);
    await page.evaluate(`location.hash = "#/p/atlas-notes/never-plan.md"`);
    await page.waitFor(`location.hash === "#/plans"`);

    // no inline style but --p
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll("[style]")].map(e => e.getAttribute("style")).filter(s => !/^--p: ?[0-9]+%;?$/.test(s))`), []);

    // Settings: Plans in git and Follow plans
    fs.writeFileSync(path.join(orchard, ".cross-review", ".gitignore"), "custom\n");
    git(inkwell, "init", "-q");
    fs.writeFileSync(path.join(inkwell, ".gitignore"), ".cross-review/\n");
    await page.evaluate(`location.hash = "#/settings"`);
    await page.waitFor(`document.getElementById("preview-title").textContent === "Show ~/.cross-review/config.json" && document.getElementById("f-plans").options.length === 2`);
    await page.evaluate(`(() => {
      for (const [id, v] of [["f-plans", "on"], ["f-showplans", "on"]]) { const s = document.getElementById(id); s.value = v; s.dispatchEvent(new Event("change", { bubbles: true })); }
    })()`);
    await page.waitFor(`/edited by hand/.test(document.getElementById("plans-warn").textContent)`);
    const warn = await page.evaluate(`document.getElementById("plans-warn").textContent`);
    assert.match(warn, /services\/orchard-api|orchard-api/);
    assert.match(warn, /\.gitignore:1:\.cross-review\/.*Change it to \.cross-review\/\* and add !\.cross-review\/plans\//);
    const globalFile = path.join(process.env.HOME, ".cross-review", "config.json");
    const saved = JSON.parse(fs.readFileSync(globalFile, "utf8"));
    assert.deepEqual([saved.open_plans, saved.track_plans], [true, true]);
    assert.equal(fs.readFileSync(path.join(harbor, ".cross-review", ".gitignore"), "utf8"), GITIGNORE.track);
    assert.equal(fs.readFileSync(path.join(orchard, ".cross-review", ".gitignore"), "utf8"), "custom\n");
    await page.screenshot(path.join(shots, "settings-plans-1400.png"));
    // a workspace inherits; choosing On and then Inherit again removes the key from its file
    await page.evaluate(`location.hash = "#/settings/harbor-app"`);
    await page.waitFor(`document.getElementById("preview-title").textContent === "Show harbor-app/.cross-review/config.json"`);
    assert.deepEqual(await page.evaluate(`[document.getElementById("f-plans").selectedOptions[0].text, document.getElementById("f-showplans").selectedOptions[0].text]`), ["Inherit — on", "Inherit — on"]);
    const wsFile = path.join(harbor, ".cross-review", "config.json");
    const pick = async (id, v) => page.evaluate(`(() => { const s = document.getElementById("${id}"); s.value = "${v}"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await pick("f-showplans", "off");
    for (let i = 0; i < 50 && !fs.existsSync(wsFile); i++) await sleep(100);
    await page.waitFor(SAVED);
    assert.deepEqual(JSON.parse(fs.readFileSync(wsFile, "utf8")), { open_plans: false });
    await pick("f-showplans", "");
    for (let i = 0; i < 50 && fs.existsSync(wsFile); i++) await sleep(100);
    assert.equal(fs.existsSync(wsFile), false, "Inherit removes the key (and the empty file)");
    fs.rmSync(globalFile, { force: true });
  } finally {
    await d5.close();
  }

  // Thirty plans: pages fit a short window, Next and Previous; a tall window has no pager
  const manyPlans = path.join(tmp, "many-plans");
  for (let i = 0; i < 30; i++) {
    const f = writePlan(path.join(manyPlans, "atlas"), `invented-${String(i).padStart(2, "0")}-plan.md`, PLANS.draft.replace(/^# .*$/m, `# Invented plan ${i}${i % 4 === 0 ? " with a much longer title that wraps onto a second line in the plan column of the list" : ""}`));
    fs.utimesSync(f, t - i * 60, t - i * 60);
  }
  const d6 = await startDashboard({ root: manyPlans, port: 0, open: false, discoveryFile: null, catalogs });
  try {
    const short = await browser.newPage(1400, 700);
    await short.goto(`${d6.url}#/plans`);
    await short.waitFor(`/ of 30/.test(document.getElementById("p-pager").textContent)`);
    const p1 = await short.evaluate(`({ rows: document.querySelectorAll("#plan-list tr[data-go]").length, pager: document.getElementById("p-pager").textContent,
      scrolls: document.documentElement.scrollHeight > window.innerHeight + 1, first: document.querySelector("#plan-list tr[data-go]").dataset.go })`);
    assert.ok(p1.rows >= 3 && p1.rows < 30, JSON.stringify(p1));
    assert.equal(p1.pager, `‹ Previous1–${p1.rows} of 30Next ›`);
    assert.equal(p1.scrolls, false);
    await short.evaluate(`document.querySelector('#p-pager a[data-ppage="1"]').click()`);
    assert.match(await short.evaluate(`document.getElementById("p-pager").textContent`), new RegExp(`^‹ Previous${p1.rows + 1}–\\d+ of 30Next ›$`));
    await short.evaluate(`document.querySelector('#p-pager a[data-ppage="-1"]').click()`);
    assert.equal(await short.evaluate(`document.querySelector("#plan-list tr[data-go]").dataset.go`), p1.first);
    const tall = await browser.newPage(1400, 4000);
    await tall.goto(`${d6.url}#/plans`);
    await tall.waitFor(`document.querySelectorAll("#plan-list tr[data-go]").length === 30`);
    assert.equal(await tall.evaluate(`document.getElementById("p-pager").textContent`), "");
  } finally {
    await d6.close();
  }

  // No plans: the empty line
  const noPlans = path.join(tmp, "no-plans");
  fs.mkdirSync(path.join(noPlans, ".cross-review", "sessions"), { recursive: true });
  const d7 = await startDashboard({ root: noPlans, port: 0, open: false, discoveryFile: null, catalogs });
  try {
    const p = await browser.newPage(1400, 900);
    await p.goto(`${d7.url}#/plans`);
    await p.waitFor(`document.querySelector("#plan-list .empty")`);
    assert.equal(await p.evaluate(`document.querySelector("#plan-list .empty").textContent.trim()`), "No plans yet. loop-plan writes them to .cross-review/plans/.");
  } finally {
    await d7.close();
  }
}

// ---------- Tests on this machine and Testing (dashboard-test-slot plan) ----------

async function testSlotChecks(browser) {
  const tsRoot = path.join(tmp, "ts-root");
  fs.mkdirSync(path.join(tsRoot, "quarry", ".cross-review", "sessions"), { recursive: true });
  const install = name => {
    const p = testSlotPaths({ CROSS_REVIEW_AGENTS_DIR: path.join(tmp, name) });
    fs.mkdirSync(p.dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(p.lock, "");
    return p;
  };
  const p = install("agents");
  const now = Math.floor(Date.now() / 1000);
  const rec = r => fs.writeFileSync(path.join(p.dir, `${r.pid}.json`), JSON.stringify({ v: 1, pstart: "A", ...r }));
  rec({ pid: 1001, state: "running", queued_at: now - 30, running_at: now - 10, payload: 1003, label: "cargo test", repo: "app", worktree: "feature" });
  rec({ pid: 1002, state: "waiting", queued_at: now - 5, label: "vitest", repo: "", worktree: "scratch" });
  let rows = [{ pid: 1001, ppid: 1, lstart: "A" }, { pid: 1002, ppid: 1, lstart: "A" }, { pid: 1003, ppid: 1001, lstart: "x" }, { pid: 1004, ppid: 1002, lstart: "x" }];
  const testRuns = () => readTestRuns({ paths: p, processRows: () => rows, step: () => ({ program: "node", script: "./stage.mjs" }) });
  const d = await startDashboard({ root: tsRoot, port: 0, open: false, discoveryFile: null, catalogs, tickMs: 300, testSlot: p, testRuns });
  const cells = `[...document.querySelectorAll("#test-runs tr")].map(tr => [...tr.cells].map(c => c.innerText.replace(/\\s+/g, " ").trim()))`;
  try {
    const page = await browser.newPage(1400, 1000);
    await page.goto(`${d.url}#/`);
    // its own tab, shown because test-slot is set up; nothing about tests on Sessions
    await page.waitFor(`!document.querySelector('.top nav a[data-nav="tests"]').hidden`);
    assert.equal(await page.evaluate(`document.querySelector("#sessions").textContent.includes("Tests on this machine")`), false);
    await page.evaluate(`document.querySelector('.top nav a[data-nav="tests"]').click()`);
    await page.waitFor(`location.hash === "#/tests" && document.getElementById("tests").classList.contains("on") && document.querySelector('.top nav a[data-nav="tests"]').classList.contains("on") && document.querySelectorAll("#test-runs tr").length === 2`);
    let t = await page.evaluate(cells);
    // State · Run · Workspace · Command · Waited · Running
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll("#tests table.gap th")].map(th => th.innerText.trim())`), ["State", "Run", "Workspace", "Command", "Waited", "Running"]);
    assert.deepEqual(t[0].slice(0, 5), ["running", "cargo test", "app · feature", "node ./stage.mjs", "0:20"], "waited: frozen at running_at − queued_at");
    assert.deepEqual(t[1], ["waiting", "vitest", "scratch", "—", t[1][4], "—"]);
    const testCount = `(() => { const a = document.querySelector('.top nav a[data-nav="tests"]'), b = a.querySelector(".count"); return [b.hidden ? 0 : b.textContent, a.title]; })()`;
    assert.deepEqual(await page.evaluate(testCount), ["2", "1 running · 1 waiting"]);
    const navBoxes = `[...document.querySelectorAll(".top nav a")].map(a => { const r = a.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width), Math.round(r.height)]; })`;
    const boxesWith = await page.evaluate(navBoxes);
    assert.equal(await page.evaluate(`document.querySelector("#test-runs tr").cells[4].hasAttribute("data-since")`), false);
    await page.screenshot(path.join(shots, "tests-tab-1400.png"));
    const phone = await browser.newPage(390, 844);
    await phone.goto(`${d.url}#/tests`);
    await phone.waitFor(`document.querySelectorAll("#test-runs tr").length === 2`);
    const wide = await phone.evaluate(`(() => { const r = {}; r.w = innerWidth; r.page = document.documentElement.scrollWidth; r.table = document.querySelector("#tests table").getBoundingClientRect().right; r.nav = document.querySelector(".top nav").getBoundingClientRect().right; const l = document.querySelector('.top nav a[data-nav="tests"]'); l.hidden = true; r.pageNoTab = document.documentElement.scrollWidth; l.hidden = false; return r; })()`);
    assert.ok(wide.table <= wide.w + 1, `the Tests table fits a phone: ${JSON.stringify(wide)}`);
    // a phone hides Workspace and Command and shows them under Run; State and both clocks stay
    const ph = await phone.evaluate(cells);
    assert.deepEqual(ph.map(r => r.slice(0, 2)), [["running", "cargo test app · feature · node ./stage.mjs"], ["waiting", "vitest scratch"]]);
    assert.deepEqual(await phone.evaluate(`[...document.querySelectorAll("#tests table.gap tr")].map(tr => [...tr.cells].map(c => getComputedStyle(c).display !== "none"))`),
      Array(3).fill([true, true, false, false, true, true]), "header and rows: Workspace and Command hidden");
    // every tab, Tests and Settings included, is on screen (icons only on a phone, the label stays its name)
    const tabs = await phone.evaluate(`[...document.querySelectorAll(".top nav a:not([hidden])")].map(a => ({ nav: a.dataset.nav, right: a.getBoundingClientRect().right, name: [...a.childNodes].filter(n => !n.classList?.contains("count")).map(n => n.textContent).join("").trim(), count: a.querySelector(".count")?.getAttribute("aria-hidden") }))`);
    assert.deepEqual(tabs.map(t => t.nav), ["sessions", "plans", "tests", "settings"]);
    for (const t of tabs) assert.ok(t.right <= 390, `${t.nav} tab off screen at ${t.right}px`);
    assert.equal(tabs[2].name, "Tests");
    assert.equal(tabs[2].count, "true", "the count stays out of the tab's name; its tooltip says it");
    // the widest case: all three counts at two digits; no tab moves and every one stays on screen
    const phoneBoxes = `[...document.querySelectorAll(".top nav a")].map(a => { const r = a.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right), Math.round(r.height)]; })`;
    const before = await phone.evaluate(phoneBoxes);
    await phone.evaluate(`document.querySelectorAll(".top nav .count").forEach(b => { b.textContent = "99"; b.hidden = false; })`);
    const full = await phone.evaluate(phoneBoxes);
    assert.deepEqual(full, before, "counts on a phone take no width");
    for (const [, right] of full) assert.ok(right <= 390, `tab off screen at ${right}px with every count shown`);
    for (const b of await phone.evaluate(`[...document.querySelectorAll(".top nav .count")].map(b => b.getBoundingClientRect().right)`)) assert.ok(b <= 390);
    await phone.screenshot(path.join(shots, "tests-tab-390.png"));
    // the holder finishes and the waiter gets the slot: Waited stops, Running counts on
    fs.rmSync(path.join(p.dir, "1001.json"));
    rec({ pid: 1002, state: "running", queued_at: now - 5, running_at: now - 1, payload: 1004, label: "vitest", repo: "", worktree: "scratch" });
    await page.waitFor(`document.querySelectorAll("#test-runs tr").length === 1 && document.querySelector("#test-runs tr").cells[0].textContent.trim() === "running"`);
    const first = await page.evaluate(cells);
    await new Promise(r => setTimeout(r, 2200));
    const later = await page.evaluate(cells);
    assert.equal(later[0][4], first[0][4], "Waited is frozen once running");
    assert.equal(first[0][4], "0:04");
    assert.notEqual(later[0][5], first[0][5], "Running advances");
    assert.deepEqual(await page.evaluate(testCount), ["1", "1 running"]);
    // nothing running
    fs.rmSync(path.join(p.dir, "1002.json"));
    await page.waitFor(`document.querySelector("#test-runs .empty-state") && document.querySelector("#test-runs .empty-state").textContent === "No active (instrumented) test runs."`);
    assert.deepEqual(await page.evaluate(testCount), [0, ""]);
    // the queue cannot be read: no number, the tooltip says so; readable again, it clears
    const saved = rows;
    rows = null; // the process table cannot be read while a record waits
    rec({ pid: 1005, state: "waiting", queued_at: now - 2, label: "pytest", repo: "", worktree: "scratch" });
    await page.waitFor(`document.querySelector('.top nav a[data-nav="tests"]').title === "Test queue unreadable."`);
    assert.equal(await page.evaluate(`document.querySelector('.top nav a[data-nav="tests"] .count').hidden`), true);
    fs.rmSync(path.join(p.dir, "1005.json"));
    rows = saved;
    await page.waitFor(`document.querySelector('.top nav a[data-nav="tests"]').title === ""`);
    assert.deepEqual(await page.evaluate(navBoxes), boxesWith, "a count coming or going never moves or resizes a tab");
    // and none at three digits, even in a narrow desktop window: counts take no width and never cover the next tab
    for (const n of ["99", "100"]) {
      await page.evaluate(`document.querySelectorAll(".top nav .count").forEach(b => { b.textContent = "${n}"; b.hidden = false; })`);
      assert.deepEqual(await page.evaluate(navBoxes), boxesWith, `counts of ${n} move no tab`);
    }
    const narrow = await browser.newPage(680, 600);
    await narrow.goto(`${d.url}#/tests`);
    await narrow.waitFor(`!document.querySelector('.top nav a[data-nav="tests"]').hidden`);
    await narrow.evaluate(`document.querySelectorAll(".top nav .count").forEach(b => { b.textContent = "100"; b.hidden = false; })`);
    const fit = await narrow.evaluate(`[...document.querySelectorAll(".top nav a")].map(a => [Math.round(a.getBoundingClientRect().right), Math.round(a.querySelector(".count")?.getBoundingClientRect().right ?? 0), Math.round(a.nextElementSibling?.getBoundingClientRect().left ?? 1e9)])`);
    for (const [right, badge, next] of fit) assert.ok(right <= 680 && badge <= 680 && badge <= next, `header at 680px: ${JSON.stringify(fit)}`);

    // Testing: global only, one key per save into test-slot.conf
    await page.goto(`${d.url}#/settings`);
    await page.waitFor(`document.getElementById("testing-block").classList.contains("on") && document.getElementById("f-ts-jobs").value === "2"`);
    assert.equal(await page.evaluate(`document.getElementById("f-ts-wait").value`), "100");
    assert.equal(await page.evaluate(`document.getElementById("f-ts-grace").value`), "10");
    const set = (id, v) => page.evaluate(`(() => { const i = document.getElementById(${JSON.stringify(id)}); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await set("f-ts-jobs", "4");
    await set("f-ts-grace", "3");
    await page.waitFor(SAVED);
    await page.waitFor(`document.getElementById("f-ts-grace").value === "3"`);
    assert.equal(fs.readFileSync(p.conf, "utf8"), "TEST_SLOT_JOBS=4\nTEST_SLOT_KILL_GRACE=3\n");
    await page.screenshot(path.join(shots, "settings-testing-1400.png"));
    await set("f-ts-jobs", "0");
    await page.waitFor(`/Not saved: Workers must be a whole number from 1/.test(document.getElementById("save-state").textContent)`);
    assert.equal(fs.readFileSync(p.conf, "utf8"), "TEST_SLOT_JOBS=4\nTEST_SLOT_KILL_GRACE=3\n");
    // a later save of another field does not hide that Workers was not saved; saving Workers clears it
    await set("f-ts-grace", "5");
    for (let i = 0; i < 100 && !/TEST_SLOT_KILL_GRACE=5/.test(fs.readFileSync(p.conf, "utf8")); i++) await new Promise(r => setTimeout(r, 50));
    await page.waitFor(`!/Saving/.test(document.getElementById("save-state").textContent)`);
    assert.match(fs.readFileSync(p.conf, "utf8"), /TEST_SLOT_KILL_GRACE=5/);
    assert.match(await page.evaluate(`document.getElementById("save-state").textContent`), /Not saved: Workers must be a whole number from 1/);
    // nor does a settings-file save that works meanwhile
    await page.evaluate(`(() => { const f = document.getElementById("f-follow"); f.value = "on"; f.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    for (let i = 0; i < 100 && !fs.existsSync(path.join(process.env.HOME, ".cross-review", "config.json")); i++) await new Promise(r => setTimeout(r, 50));
    await page.waitFor(`!/Saving/.test(document.getElementById("save-state").textContent)`);
    assert.match(await page.evaluate(`document.getElementById("save-state").textContent`), /Not saved: Workers must be a whole number from 1/);
    await set("f-ts-jobs", "6");
    await page.waitFor(SAVED);
    assert.equal(fs.readFileSync(p.conf, "utf8"), "TEST_SLOT_JOBS=6\nTEST_SLOT_KILL_GRACE=5\n");
    await page.evaluate(`location.hash = "#/settings/quarry"`);
    await page.waitFor(`document.getElementById("preview-title").textContent === "Show quarry/.cross-review/config.json"`);
    assert.equal(await page.evaluate(`document.getElementById("testing-block").classList.contains("on")`), false, "no Testing per workspace");
  } finally {
    await d.close();
  }

  // Parallel slots: a light run on seat 2, a heavy one on seat 1 and a waiter the observer does not know (unknown);
  // every chip fits at 390, 768 and 1400 px and its text reaches 4.5:1 against what is behind it; the setting saves 1-4
  const q = install("agents-par");
  const qrec = r => fs.writeFileSync(path.join(q.dir, `${r.pid}.json`), JSON.stringify({ v: 1, pstart: "A", ...r }));
  qrec({ pid: 2001, state: "running", queued_at: now - 30, running_at: now - 20, payload: 2011, label: "cargo test", repo: "orchard", worktree: "main", mode: "parallel", seat: 1, class: "heavy" });
  qrec({ pid: 2002, state: "running", queued_at: now - 20, running_at: now - 10, payload: 2012, label: "vitest", repo: "quarry", worktree: "feature-long-branch-name", mode: "parallel", seat: 2, class: "light" });
  qrec({ pid: 2003, state: "waiting", queued_at: now - 5, label: "pytest", repo: "meadow", worktree: "main" });
  const qrows = [2001, 2002, 2003].map(pid => ({ pid, ppid: 1, lstart: "A" }));
  // the waiter's class comes from the observer's classes in readTests (unit-tested there); here it is set as readTests would
  const qRuns = () => { const o = readTestRuns({ paths: q, processRows: () => qrows, step: () => null }); for (const r of o.runs) if (r.state === "waiting") r.cls = "unknown"; return o; };
  const d3 = await startDashboard({ root: tsRoot, port: 0, open: false, discoveryFile: null, catalogs, tickMs: 300, testSlot: q, testRuns: qRuns });
  try {
    const ratio = `(() => {
      const lum = c => { const [r, g, b] = c.match(/[\\d.]+/g).slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const bg = e => { for (; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (!/rgba\\(.*, 0\\)$|transparent/.test(c)) return c; } return "rgb(255, 255, 255)"; };
      return [...document.querySelectorAll("#test-runs .cls")].map(e => { const a = lum(getComputedStyle(e).color), b = lum(bg(e)); return [e.textContent, (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)]; });
    })()`;
    for (const [w, h] of [[1400, 900], [768, 1000], [390, 844]]) {
      const pg = await browser.newPage(w, h);
      await pg.goto(`${d3.url}#/tests`);
      await pg.waitFor(`document.querySelectorAll("#test-runs .cls").length === 3`);
      assert.deepEqual(await pg.evaluate(`[...document.querySelectorAll("#test-runs tr")].map(tr => [...tr.querySelectorAll(".cls, .seat")].map(e => e.textContent))`),
        [["heavy", "seat 1"], ["light", "seat 2"], ["unknown"]], `chips at ${w}px`);
      for (const [cls, r] of await pg.evaluate(ratio)) assert.ok(r >= 4.5, `${cls} chip contrast ${r}:1 at ${w}px`);
      const m = await pg.evaluate(`(() => ({ w: innerWidth, page: document.documentElement.scrollWidth, right: Math.max(...[...document.querySelectorAll("#tests table, #test-runs .cls, #test-runs .seat")].map(e => e.getBoundingClientRect().right)) }))()`);
      assert.ok(m.page <= m.w && m.right <= m.w + 1, `Tests tab with chips fits ${w}px: ${JSON.stringify(m)}`);
      await pg.screenshot(path.join(shots, `tests-tab-slots-${w}.png`));
      await pg.goto(`${d3.url}#/settings`);
      await pg.waitFor(`document.getElementById("testing-block").classList.contains("on") && document.getElementById("f-ts-slots").value === "1"`);
      // the Testing block itself (its long conf path included); other Settings blocks are not part of this change
      const s = await pg.evaluate(`(() => { const r = id => document.getElementById(id).getBoundingClientRect(); return { w: innerWidth, block: Math.max(...[...document.querySelectorAll("#testing-block, #testing-block *")].map(e => e.getBoundingClientRect().right)), slots: r("f-ts-slots").height, jobs: r("f-ts-jobs").height, right: r("f-ts-slots").right }; })()`);
      assert.ok(s.block <= s.w && s.right <= s.w && s.slots === s.jobs, `Parallel slots field at ${w}px: ${JSON.stringify(s)}`);
      await pg.evaluate(`document.getElementById("f-ts-slots").scrollIntoView({ block: "center" })`);
      await pg.screenshot(path.join(shots, `settings-slots-${w}.png`));
      // light limits: defaults shown, same height as Workers, inside the page, labels and values readable on the
      // light surface (the shared .help text of every Settings row is not part of this change)
      const lt = await pg.evaluate(`(() => {
        const lum = c => { const [r, g, b] = c.match(/[\\d.]+/g).slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        const bg = e => { for (; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (!/rgba\\(.*, 0\\)$|transparent/.test(c)) return c; } return "rgb(255, 255, 255)"; };
        const cr = e => { const a = lum(getComputedStyle(e).color), b = lum(bg(e)); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); };
        const ids = ["f-ts-light-mb", "f-ts-light-cores"];
        const els = ids.flatMap(id => [document.getElementById(id), document.querySelector("label[for=" + id + "]")]);
        return { w: innerWidth, block: Math.max(...[...document.querySelectorAll("#testing-block, #testing-block *")].map(e => e.getBoundingClientRect().right)), values: ids.map(id => document.getElementById(id).value),
          heights: ids.map(id => document.getElementById(id).getBoundingClientRect().height), jobs: document.getElementById("f-ts-jobs").getBoundingClientRect().height,
          right: Math.max(...els.map(e => e.getBoundingClientRect().right)), contrast: els.map(cr) };
      })()`);
      assert.deepEqual(lt.values, ["1536", "3"], `light limits defaults at ${w}px`);
      assert.ok(lt.heights.every(x => x === lt.jobs) && lt.right <= lt.w && lt.block <= lt.w, `light limit fields at ${w}px: ${JSON.stringify(lt)}`);
      assert.ok(lt.contrast.every(x => x >= 4.5), `light limit labels and values contrast at ${w}px: ${JSON.stringify(lt.contrast)}`);
      await pg.evaluate(`document.getElementById("f-ts-light-cores").scrollIntoView({ block: "center" })`);
      await pg.screenshot(path.join(shots, `settings-light-limits-${w}.png`));
    }
    const page = await browser.newPage(1400, 900);
    await page.goto(`${d3.url}#/settings`);
    await page.waitFor(`document.getElementById("f-ts-slots").value === "1"`);
    assert.match(await page.evaluate(`document.querySelector("#testing-block p.sub").textContent`), /still wins, except Parallel slots and the light limits\./);
    const set = (id, v) => page.evaluate(`(() => { const i = document.getElementById(${JSON.stringify(id)}); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await set("f-ts-slots", "3");
    await page.waitFor(SAVED);
    assert.equal(fs.readFileSync(q.conf, "utf8"), "TEST_SLOT_SLOTS=3\n");
    await set("f-ts-slots", "5");
    await page.waitFor(`/Not saved: Parallel slots must be a whole number from 1 to 4/.test(document.getElementById("save-state").textContent)`);
    assert.equal(fs.readFileSync(q.conf, "utf8"), "TEST_SLOT_SLOTS=3\n");
    await set("f-ts-slots", "3"); // that field saves again, so the next refusal is the only one shown
    await page.waitFor(SAVED);
    await set("f-ts-light-mb", "2048");
    await page.waitFor(SAVED);
    await set("f-ts-light-cores", "4");
    await page.waitFor(SAVED);
    assert.equal(fs.readFileSync(q.conf, "utf8"), "TEST_SLOT_SLOTS=3\nTEST_SLOT_LIGHT_MB=2048\nTEST_SLOT_LIGHT_CORES=4\n");
    await set("f-ts-light-mb", "512");
    await page.waitFor(`/Not saved: Light memory must be a whole number of MB from 513/.test(document.getElementById("save-state").textContent)`);
    await set("f-ts-light-mb", "2048");
    await page.waitFor(SAVED);
    await set("f-ts-light-cores", "2");
    await page.waitFor(`/Not saved: Light cores must be a whole number from 3/.test(document.getElementById("save-state").textContent)`);
    assert.equal(fs.readFileSync(q.conf, "utf8"), "TEST_SLOT_SLOTS=3\nTEST_SLOT_LIGHT_MB=2048\nTEST_SLOT_LIGHT_CORES=4\n");
  } finally {
    await d3.close();
  }

  // not set up: no panel, no Testing
  const bare = testSlotPaths({ CROSS_REVIEW_AGENTS_DIR: path.join(tmp, "no-agents") });
  const d2 = await startDashboard({ root: tsRoot, port: 0, open: false, discoveryFile: null, catalogs, testSlot: bare });
  try {
    const page = await browser.newPage(1400, 900);
    await page.goto(`${d2.url}#/`);
    await page.waitFor(`document.querySelectorAll("#active tr").length > 0`);
    assert.equal(await page.evaluate(`document.querySelector('.top nav a[data-nav="tests"]').hidden`), true, "no Tests tab");
    assert.equal(await page.evaluate(`getComputedStyle(document.querySelector('.top nav a[data-nav="tests"]')).display`), "none");
    await page.goto(`${d2.url}#/tests`);
    await page.waitFor(`/not set up on this computer/.test(document.getElementById("test-runs").textContent)`);
    await page.goto(`${d2.url}#/settings`);
    await page.waitFor(`document.getElementById("updates-block").classList.contains("on")`);
    assert.equal(await page.evaluate(`document.getElementById("testing-block").classList.contains("on")`), false);
  } finally {
    await d2.close();
  }
}

// ---------- Tests tab: what the observer measured (test-resource-observation plan) ----------

async function testObservationChecks(browser) {
  const root = path.join(tmp, "obs-root");
  fs.mkdirSync(path.join(root, "quarry", ".cross-review", "sessions"), { recursive: true });
  const p = testSlotPaths({ CROSS_REVIEW_AGENTS_DIR: path.join(tmp, "obs-agents") });
  fs.mkdirSync(p.dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(p.lock, "");
  const runRoot = path.dirname(p.dir);
  const now = Math.floor(Date.now() / 1000);
  const rec = r => fs.writeFileSync(path.join(p.dir, `${r.pid}.json`), JSON.stringify({ v: 1, pstart: "A", ...r }));
  rec({ pid: 2001, state: "running", queued_at: now - 60, running_at: now - 40, payload: 2011, label: "cargo test", repo: "app", worktree: "feature" });
  rec({ pid: 2002, state: "waiting", queued_at: now - 30, label: "vitest", repo: "web", worktree: "main" });
  rec({ pid: 2003, state: "waiting", queued_at: now - 20, label: "go test", repo: "svc", worktree: "main" });
  rec({ pid: 2004, state: "waiting", queued_at: now - 10, label: "pytest", repo: "tool", worktree: "main" });
  rec({ pid: 2005, state: "waiting", queued_at: now - 5, label: "custom", repo: "old", worktree: "main" });
  const rows = [2001, 2002, 2003, 2004, 2005].map(pid => ({ pid, ppid: 1, stat: pid === 2005 ? "T" : "S", lstart: "A" })).concat([{ pid: 2900, ppid: 1, stat: "S", lstart: "O" }]);
  const sample = (f = {}) => ({
    v: 1, pid: 2900, pstart: "O", at: Math.floor(Date.now() / 1000), dt: 5, cost: { ticks: 9, cpu_s: 0.3 },
    host: { ncpu: 14, idle_cores: f.idle ?? 9.25, pressure: 2, avail_mb: f.avail ?? 2900, swapout_pages_s: 0, swapin_pages_s: 3 },
    vm: { n: 2, cpu_pct: 140, mem_mb: 1400, mem_low: false },
    runs: [{ pid: 2001, pstart: "A", tree: { n: 4, cpu_pct: f.cpu ?? 210, mem_mb: f.mem ?? 812, rss_mb: 300, mem_low: false }, peak: { cpu_pct: 260, mem_mb: f.peak ?? 1536, samples: 7, mem_low: false }, partial: false }],
    waiters: [
      { pid: 2002, pstart: "A", est_state: "measured", est_mb: 614, est_cores: 2, est_s: 40, est_n: 5 },
      { pid: 2003, pstart: "A", est_state: "unmeasured" }, { pid: 2004, pstart: "A", est_state: "unknown" }, { pid: 2005, pstart: "A", est_state: "overrun" },
    ],
    shadow: { pid: 2002, pstart: "A", incumbent: { pid: 2001, pstart: "A" }, passed: f.passed ?? false, reason: f.passed ? "passed" : "memory" },
  });
  const put = doc => fs.writeFileSync(path.join(runRoot, "test-slot.observer.json"), JSON.stringify(doc));
  const hl = (i, o = {}) => JSON.stringify({ v: 1, id: `h${i}`, key: "k", started_at: now - 600 + i, ended_at: now - 500 + i * 60, repo: "app", worktree: "feature", label: "cargo test", wait_s: 12, dur_s: 95, exit: 0, est_mb: 512, peak: { mem_mb: 1228.8, cpu_pct: 230, samples: 9, mem_low: false }, partial: false, heads_total: 0, heads_passed: 0, heads_exact: true, shadow: [], ...o });
  fs.writeFileSync(path.join(runRoot, "test-slot.history.jsonl"), [hl(1, { peak: { mem_mb: 1228.8, cpu_pct: 230, samples: 9, mem_low: true } }), hl(2, { exit: 101, label: "vitest", repo: "web", worktree: "main", heads_total: 3, heads_passed: 1 }), hl(3, { label: "go test", repo: "svc", peak: null, partial: true, heads_total: 200, heads_passed: 2, heads_exact: false })].join("\n") + "\n");
  put(sample());
  const testRuns = () => readTests({ paths: p, processRows: () => rows, step: () => null });
  const d = await startDashboard({ root, port: 0, open: false, discoveryFile: null, catalogs, tickMs: 300, testSlot: p, testRuns });
  const runs = `[...document.querySelectorAll("#test-runs tr")].map(tr => tr.cells[1].innerText.replace(/\\s+/g, " ").trim())`;
  const hist = `[...document.querySelectorAll("#test-history tr")].map(tr => [...tr.cells].map(c => c.innerText.replace(/\\s+/g, " ").trim()))`;
  const strip = `document.getElementById("test-host").innerText.replace(/\\s+/g, " ").trim()`;
  try {
    const page = await browser.newPage(1400, 1100);
    await page.goto(`${d.url}#/tests`);
    await page.waitFor(`document.querySelectorAll("#test-runs tr").length === 5 && document.querySelectorAll("#test-history tr").length === 3`);
    let r = await page.evaluate(runs);
    assert.equal(r[0], "cargo test CPU 2.1 cores · memory 812 MB now, 1.5 GB peak");
    assert.equal(r[1], "vitest ≈ 614 MB · 2.0 cores · 0:40 (5 runs) · resource checks: waiting for memory");
    assert.equal(r[2], "go test not measured yet");
    assert.equal(r[3], "pytest —");
    assert.equal(r[4], "custom over its budget · stopped");
    const tCount = `(() => { const a = document.querySelector('.top nav a[data-nav="tests"]'), b = a.querySelector(".count"); return [b.hidden ? 0 : b.textContent, a.title]; })()`;
    assert.deepEqual(await page.evaluate(tCount), ["5", "1 running · 4 waiting"], "a stopped waiter still waits");
    // the holder exits before its record goes: shown as ended, no longer counted
    rows[0].stat = "Z";
    await page.waitFor(`document.querySelector("#test-runs tr").innerText.includes("ended")`);
    assert.deepEqual(await page.evaluate(tCount), ["4", "4 waiting"]);
    rows[0].stat = "S";
    await page.waitFor(`!document.querySelector("#test-runs tr").innerText.includes("ended")`);
    assert.match(await page.evaluate(`document.querySelector("#test-runs tr:nth-child(2) .usage span").title`), /observation only.*nothing is admitted/);
    assert.equal(await page.evaluate(strip), "Memory headroom ≈ 2.8 GB Pressure Warning Idle cores 9.3 of 14 Swap-out 0 pages/s VM processes 2 · 1.4 cores · 1.4 GB (all VM work, not this run)");
    assert.equal(await page.evaluate(`document.getElementById("test-observer").hidden`), true);
    // Run · Workspace · Waited · Ran · Peak memory · Peak CPU · Ended · Exit; a note under Run only when there is one
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll("#test-history-block th")].map(th => th.innerText.trim())`), ["Run", "Workspace", "Waited", "Ran", "Peak memory", "Peak CPU", "Ended", "Exit"]);
    const h = await page.evaluate(hist);
    for (const row of h) assert.match(row[6], /^\d+ min ago$/);
    assert.deepEqual(h.map(row => row.filter((_, i) => i !== 6)), [
      ["go test partial · at least 2 of at least 200 waiting heads passed resource checks", "svc · feature", "0:12", "1:35", "—", "—", "0"],
      ["vitest 1 of 3 waiting heads passed resource checks", "web · main", "0:12", "1:35", "1.2 GB", "2.3 cores", "101"],
      ["cargo test", "app · feature", "0:12", "1:35", "at least 1.2 GB", "2.3 cores", "0"],
    ]);
    assert.equal(await page.evaluate(`document.querySelector("#test-history tr:nth-child(2) td:last-child .bad") !== null`), true, "a non-zero exit is marked");
    assert.equal(await page.evaluate(`document.querySelector("#test-history tr:nth-child(3) td").innerText.trim()`), "cargo test", "an ordinary run is one line");
    assert.equal(await page.evaluate(`document.getElementById("t-pager").innerText.trim()`), "", "three runs fit: no pager");
    await page.screenshot(path.join(shots, "tests-observed-1400.png"));
    // other numbers give other text; a passed decision says under which assumption; a real zero is 0.0, not a dash
    put(sample({ cpu: 0, mem: 2048, peak: 2048, idle: 0, avail: 512, passed: true }));
    await page.waitFor(`/2\\.0 GB now/.test(document.querySelector("#test-runs tr").cells[1].innerText)`);
    r = await page.evaluate(runs);
    assert.equal(r[0], "cargo test CPU 0.0 cores · memory 2.0 GB now, 2.0 GB peak");
    assert.equal(r[1], "vitest ≈ 614 MB · 2.0 cores · 0:40 (5 runs) · resource checks passed (if both repos were eligible)");
    assert.match(await page.evaluate(strip), /^Memory headroom ≈ 512 MB Pressure Warning Idle cores 0\.0 of 14 /);
    // missing figures are a dash; a lower bound says so; a partial run is marked
    const low = sample();
    low.runs[0].tree = null;
    low.runs[0].peak = { cpu_pct: null, mem_mb: 700, samples: 2, mem_low: true };
    low.runs[0].partial = true;
    low.host.idle_cores = null;
    low.host.swapout_pages_s = null;
    low.vm = { n: 0, cpu_pct: null, mem_mb: null, mem_low: false };
    put(low);
    await page.waitFor(`/partial/.test(document.querySelector("#test-runs tr").cells[1].innerText)`);
    assert.equal((await page.evaluate(runs))[0], "cargo test CPU — · memory — now, at least 700 MB peak · partial");
    assert.equal(await page.evaluate(strip), "Memory headroom ≈ 2.8 GB Pressure Warning Idle cores — Swap-out —");
    // phone and tablet: nothing wider than the screen
    for (const [w, hgt, name] of [[390, 844, "390"], [768, 1024, "768"]]) {
      put(sample());
      const small = await browser.newPage(w, hgt);
      await small.goto(`${d.url}#/tests`);
      await small.waitFor(`document.querySelectorAll("#test-runs tr").length === 5 && document.querySelectorAll("#test-history tr").length === 3 && document.getElementById("test-host").innerText.length > 20`);
      const m = await small.evaluate(`(() => ({ w: innerWidth, page: document.documentElement.scrollWidth, right: Math.max(...[...document.querySelectorAll("#tests table, #tests .strip")].map(e => e.getBoundingClientRect().right)) }))()`);
      assert.ok(m.page <= m.w + 1 && m.right <= m.w + 1, `Tests tab fits ${name}px: ${JSON.stringify(m)}`);
      await small.screenshot(path.join(shots, `tests-observed-${name}.png`));
    }
    // the observer stops: its sample ages out; rows and history stay, with a notice and no stale numbers shown as live
    const old = sample();
    old.at -= 60;
    put(old);
    await page.waitFor(`!document.getElementById("test-observer").hidden`);
    assert.match(await page.evaluate(`document.getElementById("test-observer").innerText`), /Resource observer is not running/);
    r = await page.evaluate(runs);
    assert.equal(r[0], "cargo test figures are stale");
    assert.equal(r[1], "vitest");
    assert.equal(await page.evaluate(strip), "");
    assert.equal((await page.evaluate(hist)).length, 3, "history does not depend on the observer");
    // no observer file at all
    fs.rmSync(path.join(runRoot, "test-slot.observer.json"));
    await page.waitFor(`document.querySelector("#test-runs tr").cells[1].innerText.replace(/\\s+/g, " ").trim() === "cargo test"`);
    // an empty queue with a running observer: no strip figures, one line instead, history still there
    for (const f of fs.readdirSync(p.dir)) fs.rmSync(path.join(p.dir, f));
    put({ ...sample(), host: null, vm: null, runs: [], waiters: [], shadow: null });
    await page.waitFor(`document.querySelector("#test-runs .empty-state") && document.getElementById("test-host").innerText.trim() === "Machine figures appear while a test runs." && document.getElementById("test-observer").hidden`);
    assert.equal((await page.evaluate(hist)).length, 3);
    await page.screenshot(path.join(shots, "tests-observed-idle-1400.png"));
  } finally {
    await d.close();
  }
}

// ---------- Tests tab: Recent runs in pages that fit the window, long names on phone and tablet ----------

async function testHistoryPageChecks(browser) {
  const root = path.join(tmp, "page-root");
  fs.mkdirSync(path.join(root, "quarry", ".cross-review", "sessions"), { recursive: true });
  const p = testSlotPaths({ CROSS_REVIEW_AGENTS_DIR: path.join(tmp, "page-agents") });
  fs.mkdirSync(p.dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(p.lock, "");
  const histFile = path.join(path.dirname(p.dir), "test-slot.history.jsonl");
  const now = Math.floor(Date.now() / 1000);
  // invented names with no place to break them
  const longWt = "invented-worktree-with-a-very-long-name-that-has-no-spaces-0123456789";
  const longScript = "tools/an-invented-script-path-that-keeps-going/without-any-break-at-all.mjs";
  fs.writeFileSync(path.join(p.dir, "3001.json"), JSON.stringify({ v: 1, pstart: "A", pid: 3001, state: "running", queued_at: now - 30, running_at: now - 20, payload: 3002, label: "vitest", repo: "atlas", worktree: longWt }));
  const rows = [{ pid: 3001, ppid: 1, stat: "S", lstart: "A" }, { pid: 3002, ppid: 3001, stat: "S", lstart: "x" }];
  // the newest run carries ordinary figures that are wide on a phone: a lower bound and minutes ago
  const line = i => JSON.stringify({ v: 1, id: `p${i}`, key: "k", started_at: now - 4270 + i * 60, ended_at: now - 4260 + i * 60, repo: "atlas", worktree: i % 2 ? longWt : "main", label: `playwright-${i}`, wait_s: 3, dur_s: 50, exit: 0, est_mb: null, peak: { mem_mb: i === 60 ? 11571 : 500, cpu_pct: 150, samples: 4, mem_low: i === 60 }, partial: false, heads_total: 0, heads_passed: 0, heads_exact: true, shadow: [] });
  const writeRuns = n => fs.writeFileSync(histFile, Array.from({ length: n }, (_, i) => line(i + 1)).join("\n") + "\n");
  writeRuns(60);
  const testRuns = () => readTests({ paths: p, processRows: () => rows, step: () => ({ program: "node", script: longScript }) });
  const d = await startDashboard({ root, port: 0, open: false, discoveryFile: null, catalogs, tickMs: 300, testSlot: p, testRuns });
  const pageOf = pg => pg.evaluate(`(() => {
    const span = document.querySelector("#t-pager span");
    return { range: span ? span.textContent : "", rows: document.querySelectorAll("#test-history tr").length,
      first: document.querySelector("#test-history tr td") ? document.querySelector("#test-history tr td").innerText.split("\\n")[0] : "",
      scrolls: document.documentElement.scrollHeight > window.innerHeight + 1,
      older: !!document.querySelector('#t-pager a[data-tpage="1"]:not(.off)') };
  })()`);
  let pg;
  // a live update that changes only the figures: every run waited `w` seconds
  const refigure = async (pg2, w) => {
    fs.writeFileSync(histFile, fs.readFileSync(histFile, "utf8").replace(/"wait_s":\d+/g, `"wait_s":${w}`));
    await pg2.waitFor(`document.querySelector("#test-history tr").cells[2].innerText === "0:${String(w).padStart(2, "0")}"`);
  };
  const click = (p2, dir) => p2.evaluate(`document.querySelector('#t-pager a[data-tpage="${dir}"]').click()`);
  try {
    const page = await browser.newPage(1400, 1000);
    await page.goto(`${d.url}#/tests`);
    await page.waitFor(`/ of 60$/.test((document.querySelector("#t-pager span") || {}).textContent || "")`);
    // every page fits and the next one continues where it stopped; the last shows exactly what is left
    const seen = [];
    for (let guard = 0; guard < 30; guard++) {
      const pg = await pageOf(page);
      assert.equal(pg.scrolls, false, `page ${pg.range} fits the window`);
      const [from, to] = pg.range.replace(/ of 60$/, "").split("–").map(Number);
      assert.equal(from, seen.length ? seen[seen.length - 1][1] + 1 : 1, `pages continue: ${JSON.stringify(seen)} then ${pg.range}`);
      assert.equal(pg.rows, to - from + 1);
      seen.push([from, to]);
      if (!pg.older) break;
      await click(page, 1);
    }
    assert.ok(seen[0][1] > 3, `a tall window shows more than three runs: ${JSON.stringify(seen)}`);
    assert.equal(seen[seen.length - 1][1], 60);
    assert.ok(seen.length >= 2, JSON.stringify(seen));
    await click(page, -1);
    assert.equal((await pageOf(page)).range, `${seen[seen.length - 2][0]}–${seen[seen.length - 2][1]} of 60`, "Newer comes back to the same runs");
    await page.screenshot(path.join(shots, "tests-pages-1400.png"), { fullPage: false }); // a full-page capture resizes the window
    // back to page 2, one page at a time: a live update keeps the page; a new run only shifts the count
    for (let k = seen.length - 3; k >= 1; k--) {
      await click(page, -1);
      assert.equal((await pageOf(page)).range, `${seen[k][0]}–${seen[k][1]} of 60`);
    }
    // the pager works from the keyboard: a fresh Enter or Space turns the page, a held key does not, the focus stays
    assert.ok(seen.length >= 5, `enough pages for the keyboard walk: ${JSON.stringify(seen)}`);
    const press = async (key, code, vk) => { for (const type of ["keyDown", "keyUp"]) await page.call("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: vk }); };
    const at = (r, total) => page.waitFor(`document.querySelector("#t-pager span").textContent === "${r[0]}–${r[1]} of ${total}"`);
    await page.evaluate(`document.querySelector('#t-pager a[data-tpage="1"]').focus()`);
    assert.equal(await page.evaluate(`document.activeElement === document.querySelector('#t-pager a[data-tpage="1"]')`), true, "Older takes focus");
    await press("Enter", "Enter", 13);
    await at(seen[2], 60);
    assert.equal(await page.evaluate(`document.activeElement.getAttribute("data-tpage")`), "1", "focus stays on Older");
    await press(" ", "Space", 32);
    await at(seen[3], 60);
    await page.evaluate(`document.querySelector('#t-pager a[data-tpage="-1"]').focus()`);
    for (let k = 2; k >= 1; k--) {
      await press("Enter", "Enter", 13);
      await at(seen[k], 60);
    }
    await page.call("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, autoRepeat: true });
    await page.call("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await new Promise(r => setTimeout(r, 300));
    assert.equal((await pageOf(page)).range, `${seen[1][0]}–${seen[1][1]} of 60`, "a held Enter does not turn the page again");
    fs.appendFileSync(histFile, line(61) + "\n");
    await page.waitFor(`/ of 61$/.test(document.querySelector("#t-pager span").textContent)`);
    assert.equal((await pageOf(page)).range.split("–")[0], String(seen[1][0]), "the page stays where it was");
    assert.equal(await page.evaluate(`document.activeElement.getAttribute("data-tpage")`), "-1", "the live repaint keeps the focus");
    // a resize between turns: Newer shows the runs right before the page, measured for the window as it is now
    const startOf = async () => Number((await pageOf(page)).range.split("–")[0]);
    await click(page, 1);
    await click(page, 1);
    const inner = await startOf();
    assert.equal(inner, seen[3][0]);
    await page.call("Emulation.setDeviceMetricsOverride", { width: 1400, height: 700, deviceScaleFactor: 1, mobile: false });
    await page.waitFor(`document.querySelectorAll("#test-history tr").length < ${seen[3][1] - seen[3][0] + 1}`);
    assert.equal((await pageOf(page)).scrolls, false, "the resized page fits");
    assert.equal(await startOf(), inner, "a resize keeps the first run shown");
    await click(page, -1);
    pg = await pageOf(page);
    assert.equal(Number(pg.range.split("–")[1].split(" ")[0]), inner - 1, `Newer after a resize ends right before run ${inner}: ${pg.range}`);
    assert.equal(pg.scrolls, false);
    await refigure(page, 5);
    assert.equal((await pageOf(page)).range, pg.range, "a live update keeps the page Newer measured");
    await click(page, 1);
    assert.equal(await startOf(), inner, "and Older comes back to it");
    // the same from a last page of one run: four full pages at 1000px and one run more
    await page.call("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
    await page.waitFor(`innerHeight === 1000`);
    let total = 48;
    writeRuns(total);
    await page.waitFor(`/ of ${total}$/.test(document.querySelector("#t-pager span").textContent)`);
    for (let k = 0; k < 20 && await page.evaluate(`!!document.querySelector('#t-pager a[data-tpage="-1"]:not(.off)')`); k++) await click(page, -1);
    for (let k = 0; k < 20 && (await pageOf(page)).older; k++) await click(page, 1);
    // drop the oldest runs but one of this last page: the pages before it stay as they are
    const extra = (await pageOf(page)).rows - 1;
    fs.writeFileSync(histFile, Array.from({ length: total - extra }, (_, k) => line(k + 1 + extra)).join("\n") + "\n");
    total -= extra;
    await page.waitFor(`/ of ${total}$/.test(document.querySelector("#t-pager span").textContent)`);
    pg = await pageOf(page);
    assert.deepEqual([pg.rows, pg.range, pg.older], [1, `${total}–${total} of ${total}`, false], "a last page of one run");
    await page.call("Emulation.setDeviceMetricsOverride", { width: 1400, height: 700, deviceScaleFactor: 1, mobile: false });
    await page.waitFor(`innerHeight === 700`);
    assert.equal((await pageOf(page)).range, `${total}–${total} of ${total}`, "a resize keeps the one run");
    await click(page, -1);
    assert.equal(Number((await pageOf(page)).range.split("–")[1].split(" ")[0]), total - 1, "Newer from the last page ends right before it");
    await click(page, 1);
    assert.equal((await pageOf(page)).range, `${total}–${total} of ${total}`, "and Older comes back to it");
    // a taller window near the start: Newer may reach the first run, and still ends right before the page it left
    await click(page, -1);
    for (let k = 0; k < 20 && await page.evaluate(`!!document.querySelector('#t-pager a[data-tpage="-1"]:not(.off)')`); k++) await click(page, -1);
    await click(page, 1);
    const second = await startOf();
    await page.call("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
    await page.waitFor(`innerHeight === 1000`);
    await click(page, -1);
    pg = await pageOf(page);
    assert.equal(pg.range, `1–${second - 1} of ${total}`, "Newer to the first run ends right before the page it left");
    await refigure(page, 6);
    assert.equal((await pageOf(page)).range, `1–${second - 1} of ${total}`, "a live update keeps that end");
    await click(page, 1);
    assert.equal(await startOf(), second, "and Older comes back to it");
    // that end belongs to the list it was measured on: one run more and back drops it for good
    await click(page, -1);
    assert.equal((await pageOf(page)).range, `1–${second - 1} of ${total}`);
    const listed = fs.readFileSync(histFile, "utf8");
    // written whole (a rewrite in place can be read empty for a moment, which resets the page)
    const restore = () => {
      fs.writeFileSync(`${histFile}.tmp`, listed);
      fs.renameSync(`${histFile}.tmp`, histFile);
    };
    fs.appendFileSync(histFile, line(total + extra + 1) + "\n");
    await page.waitFor(`/ of ${total + 1}$/.test(document.querySelector("#t-pager span").textContent)`);
    const grown = (await pageOf(page)).range;
    restore();
    await page.waitFor(`/ of ${total}$/.test(document.querySelector("#t-pager span").textContent)`);
    assert.equal((await pageOf(page)).range, grown.replace(/ of \d+$/, ` of ${total}`), "the old end does not come back with the old length");
    // the same while another tab is open: a saved end again (page 2 at 700px, Newer at 1000px)
    const size = async h => {
      await page.call("Emulation.setDeviceMetricsOverride", { width: 1400, height: h, deviceScaleFactor: 1, mobile: false });
      await page.waitFor(`innerHeight === ${h}`);
    };
    await size(700);
    await click(page, 1);
    const again = await startOf();
    await size(1000);
    await click(page, -1);
    assert.equal((await pageOf(page)).range, `1–${again - 1} of ${total}`);
    await page.evaluate(`location.hash = "#/"`);
    await page.waitFor(`document.getElementById("sessions").classList.contains("on")`);
    fs.appendFileSync(histFile, line(total + extra + 1) + "\n");
    await page.waitFor(`/ of ${total + 1}$/.test(document.querySelector("#t-pager span").textContent)`);
    restore();
    await page.waitFor(`/ of ${total}$/.test(document.querySelector("#t-pager span").textContent)`);
    await page.evaluate(`location.hash = "#/tests"`);
    await page.waitFor(`document.getElementById("tests").classList.contains("on")`);
    assert.equal((await pageOf(page)).range, grown.replace(/ of \d+$/, ` of ${total}`), "nor while Tests was hidden");
    // a saved end two runs from the top: the first page holds those two, not a third from the page left
    const full = Number((await pageOf(page)).range.split("–")[1].split(" ")[0]);
    // the window height where the first page holds two runs more
    let tall = 1000;
    for (; tall < 1300 && (await pageOf(page)).range.split(" ")[0] !== `1–${full + 2}`; tall += 4) {
      await size(tall + 4);
      await new Promise(r => setTimeout(r, 60)); // the resize handler repaints after the new size
    }
    assert.equal((await pageOf(page)).range.split(" ")[0], `1–${full + 2}`, "a window with room for two runs more");
    await click(page, 1);
    assert.equal(await startOf(), full + 3, "two rows more room: the second page starts two runs later");
    await page.call("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
    await page.waitFor(`innerHeight === 1000`);
    await click(page, -1);
    assert.equal((await pageOf(page)).range, `3–${full + 2} of ${total}`);
    await click(page, -1);
    assert.equal((await pageOf(page)).range, `1–2 of ${total}`, "two runs before the saved end: a page of two");
    await click(page, 1);
    assert.equal((await pageOf(page)).range, `3–${full + 2} of ${total}`, "and Older comes back to the page it left");
    // a window the queue nearly fills still shows three runs
    await page.call("Emulation.setDeviceMetricsOverride", { width: 1400, height: 380, deviceScaleFactor: 1, mobile: false });
    await page.waitFor(`document.querySelectorAll("#test-history tr").length === 3`);
    // a live repaint keeps the focus on the pager without scrolling the page back to it
    await page.evaluate(`(() => { document.querySelector('#t-pager a:not(.off)').focus({ preventScroll: true }); window.scrollTo(0, 0); })()`);
    assert.ok(await page.evaluate(`document.documentElement.scrollHeight > innerHeight + 50`), "the page scrolls at this height");
    fs.appendFileSync(histFile, line(total + 1) + "\n");
    await page.waitFor(`/ of ${total + 1}$/.test(document.querySelector("#t-pager span").textContent)`);
    assert.deepEqual(await page.evaluate(`[window.scrollY, document.getElementById("t-pager").contains(document.activeElement)]`), [0, true], "no scroll, focus kept");
    // runs that fill the window exactly without the pager: all shown, no pager (user decision 2026-11-30)
    writeRuns(12);
    await page.call("Emulation.setDeviceMetricsOverride", { width: 1400, height: 2000, deviceScaleFactor: 1, mobile: false });
    await page.waitFor(`/ of 12$/.test((document.querySelector("#t-pager span") || {}).textContent || "") || !document.querySelector("#t-pager span")`);
    for (let k = 0; k < 20 && await page.evaluate(`!!document.querySelector('#t-pager a[data-tpage="-1"]:not(.off)')`); k++) await click(page, -1);
    await page.waitFor(`document.querySelectorAll("#test-history tr").length === 12 && !document.querySelector("#t-pager span")`);
    // the content's own height (scrollHeight is the window's while the content is shorter)
    const exact = await page.evaluate(`Math.ceil(document.querySelector("#tests").closest("main").getBoundingClientRect().bottom + parseFloat(getComputedStyle(document.body).paddingBottom))`);
    await page.call("Emulation.setDeviceMetricsOverride", { width: 1400, height: exact, deviceScaleFactor: 1, mobile: false });
    await page.waitFor(`innerHeight === ${exact}`);
    await new Promise(r => setTimeout(r, 300));
    pg = await pageOf(page);
    assert.deepEqual([pg.rows, pg.range, pg.scrolls], [12, "", false], `12 runs fit ${exact}px without a pager`);
    await page.call("Emulation.setDeviceMetricsOverride", { width: 1400, height: exact - 120, deviceScaleFactor: 1, mobile: false });
    await page.waitFor(`/ of 12$/.test((document.querySelector("#t-pager span") || {}).textContent || "")`);
    assert.equal((await pageOf(page)).scrolls, false, "less room: the pager comes back and still fits");
    writeRuns(61);
    await page.call("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
    await page.waitFor(`/ of 61$/.test((document.querySelector("#t-pager span") || {}).textContent || "")`);
    // the list shrinks below the page shown: back to its start, no pager when it fits
    await click(page, 1);
    writeRuns(4);
    await page.waitFor(`document.querySelectorAll("#test-history tr").length === 4`);
    pg = await pageOf(page);
    assert.deepEqual([pg.range, pg.first], ["", "playwright-4"]);
    // from an older page to an unreadable history and back to a short one
    writeRuns(60);
    await page.waitFor(`/ of 60$/.test((document.querySelector("#t-pager span") || {}).textContent || "")`);
    await click(page, 1);
    await page.waitFor(`!/^1–/.test(document.querySelector("#t-pager span").textContent)`);
    fs.rmSync(histFile);
    fs.mkdirSync(histFile);
    await page.waitFor(`/Run history unreadable/.test(document.getElementById("test-history").innerText)`);
    assert.equal(await page.evaluate(`document.getElementById("t-pager").innerText.trim()`), "", "no pager for an unreadable history");
    assert.equal(await page.evaluate(`document.querySelector("#test-history td").colSpan`), 8);
    fs.rmdirSync(histFile);
    writeRuns(4);
    await page.waitFor(`document.querySelectorAll("#test-history tr").length === 4`);
    pg = await pageOf(page);
    assert.deepEqual([pg.range, pg.first], ["", "playwright-4"], "starts at the newest run again");
    // an empty history hides the block
    fs.writeFileSync(histFile, "");
    await page.waitFor(`document.getElementById("test-history-block").hidden`);
    writeRuns(60);

    // tablet: every column shows and long names wrap; phone: secondary columns fold under Run
    const shown = `(sel => [...document.querySelectorAll(sel)].map(tr => [...tr.cells].map(c => getComputedStyle(c).display !== "none")))`;
    for (const [w, hgt] of [[768, 1024], [390, 844]]) {
      const small = await browser.newPage(w, hgt);
      await small.goto(`${d.url}#/tests`);
      await small.waitFor(`/ of 60$/.test((document.querySelector("#t-pager span") || {}).textContent || "") && document.querySelectorAll("#test-runs tr").length === 1`);
      const m = await small.evaluate(`(() => ({ w: innerWidth, page: document.documentElement.scrollWidth, right: Math.max(...[...document.querySelectorAll("#tests table")].map(e => e.getBoundingClientRect().right)) }))()`);
      assert.ok(m.page <= m.w + 1 && m.right <= m.w + 1, `long names fit ${w}px: ${JSON.stringify(m)}`);
      const active = await small.evaluate(`${shown}("#tests table.gap tr")`);
      const hist = await small.evaluate(`${shown}("#test-history-block tr")`);
      const phoneLines = await small.evaluate(`[...document.querySelectorAll("#tests .sm-only")].filter(e => getComputedStyle(e).display !== "none").length`);
      const run1 = await small.evaluate(`document.querySelector("#test-runs tr").cells[1].innerText.replace(/\\s+/g, " ").trim()`);
      const hist1 = await small.evaluate(`document.querySelector("#test-history tr").cells[0].innerText.replace(/\\s+/g, " ").trim()`);
      if (w === 768) {
        for (const r of active) assert.deepEqual(r, Array(6).fill(true));
        for (const r of hist) assert.deepEqual(r, Array(8).fill(true));
        assert.equal(phoneLines, 0, "no phone lines on a tablet");
        assert.equal(run1, "vitest");
      } else {
        for (const r of active) assert.deepEqual(r, [true, true, false, false, true, true]);
        for (const r of hist) assert.deepEqual(r, [true, false, false, true, true, false, true, true]);
        assert.equal(run1, `vitest atlas · ${longWt} · node ${longScript}`);
        assert.equal(hist1, "playwright-60 atlas · main · waited 0:03 · 1.5 cores");
        assert.deepEqual(await small.evaluate(`[...document.querySelector("#test-history tr").cells].filter(c => getComputedStyle(c).display !== "none").map(c => c.innerText.replace(/\\s+/g, " ").trim()).slice(2)`), ["at least 11.3 GB", "11 min ago", "0"]);
      }
      await small.screenshot(path.join(shots, `tests-pages-${w}.png`));
    }
    // tablet, rows of mixed widths and notes: each page fits after Older, Newer and a live repaint of figures only.
    // A rare very long worktree among the rows not shown widens the Workspace column while a page is measured;
    // without checking the page as painted, these pages overflowed by up to 86px.
    const mixed = (n, wait) => fs.writeFileSync(histFile, Array.from({ length: n }, (_, k) => {
      const i = k + 1, heads = i % 5 === 0;
      return JSON.stringify({ ...JSON.parse(line(i)), worktree: i % 13 === 0 ? longWt : i % 2 ? "a-medium-invented-worktree" : "another-medium-sized-invented-branch-name",
        label: i % 4 ? "vitest" : "playwright", wait_s: wait + i, dur_s: 50 + i, peak: { mem_mb: 300 + i * 37, cpu_pct: 150, samples: 4, mem_low: i % 6 === 0 },
        heads_total: heads ? 200 : 0, heads_passed: 2, heads_exact: !heads });
    }).join("\n") + "\n");
    mixed(80, 3);
    // an empty queue leaves the room to the runs: no page is held at the three-run minimum
    fs.rmSync(path.join(p.dir, "3001.json"));
    const tab = await browser.newPage(768, 1000);
    await tab.goto(`${d.url}#/tests`);
    await tab.waitFor(`/ of 80$/.test((document.querySelector("#t-pager span") || {}).textContent || "")`);
    const waitedCell = `document.querySelector("#test-history tr").cells[2].innerText`;
    let turn = 0;
    const step = async dir => {
      await click(tab, dir);
      const r = await pageOf(tab);
      // a page held at the three-run minimum may scroll (the plan's one exception)
      assert.ok(!r.scrolls || r.rows === 3, `tablet page ${r.range} fits after ${dir > 0 ? "Older" : "Newer"}`);
      // the Waited column is monospaced: the new figures keep its width
      const was = await tab.evaluate(waitedCell);
      mixed(80, ++turn % 2 ? 4 : 3);
      await tab.waitFor(`${waitedCell} !== ${JSON.stringify(was)}`);
      const after = await pageOf(tab);
      assert.equal(after.range, r.range, "a live repaint of figures keeps the whole page");
      assert.ok(!after.scrolls || after.rows === 3, `tablet page ${after.range} still fits after a live repaint`);
    };
    // every page, older and back, in two window heights
    for (const height of [1000, 850]) {
      await tab.call("Emulation.setDeviceMetricsOverride", { width: 768, height, deviceScaleFactor: 1, mobile: false });
      await tab.waitFor(`innerHeight === ${height}`);
      for (let k = 0; k < 40 && (await pageOf(tab)).older; k++) await step(1);
      for (let k = 0; k < 40 && await tab.evaluate(`!!document.querySelector('#t-pager a[data-tpage="-1"]:not(.off)')`); k++) await step(-1);
    }
  } finally {
    await d.close();
  }
}
