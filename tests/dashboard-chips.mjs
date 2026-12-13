#!/usr/bin/env node
// Caller → worker chips in headless Chrome, on invented sessions under a temporary HOME:
// every row of In progress and History, the 600/601px switch between the Who column and the
// State cell, row heights with and without the chips, the session page's facts and thread,
// and one session's chips surviving as a summary-only row once its folder is gone.
//
//   node tests/dashboard-chips.mjs        (CHROME=<path> to pick the browser)

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { writeSession } from "./helpers/dashboard-fixture.js";
import { findChrome, launchChrome } from "./helpers/chrome.js";

const bin = findChrome();
if (!bin) {
  console.error("dashboard-chips: no Chrome found; set CHROME=<path>");
  process.exit(1);
}

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dashboard-chips-")));
const shots = fs.mkdtempSync(path.join(os.tmpdir(), "dashboard-chips-shots-"));
// settings, avatars and the archive live under HOME: never the real one
process.env.HOME = path.join(tmp, "home");
process.env.USERPROFILE = process.env.HOME; // os.homedir() reads USERPROFILE on Windows
delete process.env.CROSS_REVIEW_AGENTS_DIR;
fs.mkdirSync(process.env.HOME);
const { startDashboard } = await import("../skill-packs/cross-review/scripts/lib/dashboard/server.js");
const { archiveSession } = await import("../skill-packs/cross-review/scripts/lib/history.js");

const now = Math.floor(Date.now() / 1000);
const APPROVE = "### VERDICT\n- Status: APPROVE\n- Reason: Invented approval.\n";
const REVISE = "### ISSUE-1: Invented defect\n- Category: correctness\n- Severity: medium\n- Location: src/a.js:1\n- Problem: Invented.\n\n### VERDICT\n- Status: REVISE\n- Reason: One invented defect.\n";
const REPLY = "## FIXED_ITEMS\nISSUE-1: Invented defect — fixed in src/a.js:1\n\n## DISPUTED_ITEMS\nNone — all issues addressed\n";
const CLAUDE = { name: "claude-code", title: "Claude Code", version: "2.0.0" };
const CODEX = { name: "codex-mcp-client", title: "Codex", version: "0.1.0" };

/** A finished two-round review: the agent's reply sits between the reviewer's two answers. */
function ended(ws, id, { title, caller, reviewer = "codex", t, state = {} }) {
  return writeSession(path.join(ws, ".cross-review", "sessions"), id, {
    skill: "review-impl", reviewer, created: t, meta: "APPROVE",
    inputs: [`## USER_REQUEST\n${title}\n`, REPLY],
    state: { ended_at: t + 300, end_outcome: "finalized", ...(caller ? { caller } : {}), ...state },
    rounds: [{ status: "completed", started: t, elapsed: 60, review: REVISE, acts: [] }, { status: "completed", started: t + 200, elapsed: 40, review: APPROVE, acts: [] }],
  });
}

// key → [caller letters, caller family, worker letters, worker family, tooltip]
const LONG = `[c-long] ${"An invented title long enough to wrap. ".repeat(3)}`.trim();
const CASES = [
  ["c-claude", "alpha", CLAUDE, "codex", ["CC", "claude", "CX", "codex", "Claude Code → Codex"]],
  ["c-codex", "alpha", CODEX, "claude", ["CX", "codex", "CC", "claude", "Codex → Claude Code"]],
  // no title in clientInfo: the model names Antigravity's client
  ["c-agy", "alpha", { name: "antigravity-client", version: "1.0.0" }, "agy", ["AG", "agy", "AG", "agy", "Antigravity → Antigravity"]],
  ["c-blank-title", "alpha", { name: "codex-mcp-client", title: "   " }, "grok", ["CX", "codex", "GK", "grok", "codex-mcp-client → Grok Build"]],
  ["c-claude-cli", "alpha", CLAUDE, "claude-cli", ["CC", "claude", "CL", "claude-cli", "Claude Code → Claude CLI"]],
  ["c-amp", "alpha", { name: "zed", title: "A&B" }, "codex", ["A", "other", "CX", "codex", "A&B → Codex"]],
  ["c-lt", "alpha", { name: "x", title: "<b>" }, "codex", ["<", "other", "CX", "codex", "<b> → Codex"]],
  ["c-ctor", "beta", { name: "constructor", title: "Invented Agent" }, "codex", ["I", "other", "CX", "codex", "Invented Agent → Codex"]],
  ["c-zed", "beta", { name: "zed", version: "1" }, "codex", ["Z", "other", "CX", "codex", "zed → Codex"]],
  ["c-quote", "beta", { name: "q", title: 'A"B' }, "codex", ["A", "other", "CX", "codex", 'A"B → Codex']],
  ["c-blank", "beta", { name: "  ", title: "   " }, "codex", ["?", "none", "CX", "codex", "unknown caller → Codex"]],
  ["c-none", "beta", null, "codex", ["?", "none", "CX", "codex", "unknown caller → Codex"]],
  ["c-long", "beta", CLAUDE, "codex", ["CC", "claude", "CX", "codex", "Claude Code → Codex"]],
];
const ARCHIVED = [
  ["arch-A", CLAUDE, ["CC", "claude", "CX", "codex", "Claude Code → Codex"]],
  ["arch-B", null, ["?", "none", "CX", "codex", "unknown caller → Codex"]],
];
const LIVE = [
  ["a-run", CLAUDE, ["CC", "claude", "CX", "codex", "Claude Code → Codex"]],
  ["a-wait", CODEX, ["CX", "codex", "CX", "codex", "Codex → Codex"]],
];

const root = path.join(tmp, "root");
const ws = name => path.join(root, name);
CASES.forEach(([key, w, caller, reviewer], i) => ended(ws(w), `review-impl-20261015-${700 + i}`, {
  title: key === "c-long" ? LONG : `[${key}] Invented review.`, caller, reviewer, t: now - 90000 + i * 600,
  // an unbroken model name in the session page's facts: it must wrap, not scroll the sidebar sideways
  ...(key === "c-claude" ? { state: { model: "enterprise_code_review_instruct_snapshot_20261015" } } : {}),
}));
// a peer review: its "independent analysis" header is the widest one a thread has
const PEER = "### Position\nStart with a fixed set.\n\n### Key Insights\n- Fewer migrations.\n\n### Suggested Status\nCONSENSUS\n";
writeSession(path.join(ws("alpha"), ".cross-review", "sessions"), "review-think-20261015-780", {
  skill: "review-think", created: now - 80000, meta: "CONSENSUS",
  inputs: ["## QUESTION\n[c-think] Should tags be user-defined?\n", "## AGREED_POINTS\n- Fixed tags first.\n\n## DISAGREED_POINTS\n- None left.\n\n## NEW_PERSPECTIVES\n- None.\n\n## CONTINUE_OR_CONSENSUS_OR_STALEMATE\nCONSENSUS\n"],
  analysis: "### FINDING-1: Fixed tags first\nUser-defined tags can come later.\n",
  state: { ended_at: now - 79000, end_outcome: "finalized", caller: CLAUDE },
  rounds: [{ status: "completed", started: now - 80000, elapsed: 60, review: PEER, acts: [] }, { status: "completed", started: now - 79600, elapsed: 40, review: PEER, acts: [] }],
});
const live = path.join(ws("beta"), ".cross-review", "sessions");
writeSession(live, "review-impl-20261015-790", {
  skill: "review-impl", created: now - 300, inputs: ["## USER_REQUEST\n[a-run] Invented running review.\n"],
  state: { pid: process.pid, pgid: process.pid, caller: CLAUDE },
  rounds: [{ status: "running", started: now - 60, elapsed: 0, acts: [] }],
});
writeSession(live, "review-impl-20261015-791", {
  skill: "review-impl", created: now - 600, inputs: ["## USER_REQUEST\n[a-wait] Invented waiting review.\n"],
  state: { caller: CODEX },
  rounds: [{ status: "completed", started: now - 600, elapsed: 60, review: REVISE, acts: [] }],
});
// summary-only rows: their folder is gone, each marked by a key in its title
const hist = path.join(process.env.HOME, ".cross-review", "history");
fs.mkdirSync(hist, { recursive: true });
ARCHIVED.forEach(([key, caller], i) => {
  const r = {
    v: 1, history_key: crypto.randomUUID(), id: `review-impl-20261014-${800 + i}`, skill: "review-impl", workspace: ws("gone"),
    title: `[${key}] Invented archived review.`, state: "approve", rounds: 1, issues: "none", issueCount: 0, model: null,
    reviewer: "codex", reviewerSeconds: 30, createdAt: now - 99000 + i, endedAt: now - 98900 + i, ...(caller ? { caller: { name: caller.name, title: caller.title } } : {}),
  };
  fs.writeFileSync(path.join(hist, `${r.history_key}.json`), JSON.stringify(r));
});
const HISTORY_ROWS = CASES.length + ARCHIVED.length + 1;
const EXPECT = Object.fromEntries([["c-think", ["CC", "claude", "CX", "codex", "Claude Code → Codex"]], ...CASES.map(([k, , , , e]) => [k, e]), ...ARCHIVED.map(([k, , e]) => [k, e]), ...LIVE.map(([k, , e]) => [k, e])]);

const cat = { listModels: async () => [], defaultModel: () => null, cliInfo: async () => ({ version: "invented", loggedIn: true }) };
const catalogs = { codex: cat, claude: cat, agy: cat, grok: cat, "claude-cli": cat };
// started inside the try below, so a Chrome that does not start still leaves nothing behind
let d = null;
let browser = null;
const done = new Set();
const ok = name => {
  done.add(name);
  console.log(`ok ${name}`);
};

// one row's chips as the page lays them out; key from the "[key]" its title starts with
const ROWS = `(() => {
  const shown = el => el.getClientRects().length > 0;
  return [...document.querySelectorAll("#active tr[data-go], #history tr[data-row]")].map(tr => {
    const r = tr.getBoundingClientRect();
    const duos = [...tr.querySelectorAll(".duo")].filter(shown);
    const dd = duos[0];
    const cell = dd ? dd.closest("td") : null;
    const a = dd ? dd.getBoundingClientRect() : null;
    const b = cell ? cell.getBoundingClientRect() : null;
    const chips = dd ? [...dd.querySelectorAll(".chip")] : [];
    const nowCell = tr.querySelector("td.soft.clip");
    const nowCs = nowCell && getComputedStyle(nowCell);
    const effOut = [...tr.querySelectorAll(".eff")].filter(shown).map(e => {
      const td = e.closest("td");
      return e.getBoundingClientRect().right - (td.getBoundingClientRect().right - parseFloat(getComputedStyle(td).paddingRight));
    });
    return {
      key: (tr.textContent.match(/\\[([\\w-]+)\\]/) || [])[1], table: tr.closest("tbody").id, go: tr.dataset.go || null, h: r.height,
      shown: duos.length, cell: cell ? cell.cellIndex : -1, afterSt: !!dd && !!dd.previousElementSibling && dd.previousElementSibling.classList.contains("st"),
      left: a && a.left, top: a && a.top - r.top, w: a ? a.width : 0,
      inCell: !!a && a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5,
      letters: chips.map(c => c.textContent), fams: chips.map(c => [...c.classList].find(k => k.startsWith("k-"))),
      kids: chips.reduce((n, c) => n + c.children.length, 0),
      title: dd ? dd.getAttribute("title") : null, aria: dd ? dd.getAttribute("aria-label") : null, role: dd ? dd.getAttribute("role") : null,
      effOut: effOut.length ? Math.max(...effOut) : null,
      now: nowCell ? nowCell.clientWidth - parseFloat(nowCs.paddingLeft) - parseFloat(nowCs.paddingRight) : null,
    };
  });
})()`;
const READY = `document.querySelectorAll("#history tr[data-row]").length === ${HISTORY_ROWS} && document.querySelectorAll("#active tr[data-go]").length === 2`;
const spread = xs => Math.max(...xs) - Math.min(...xs);

async function open(width, height, hash = "#/", ready = READY) {
  const page = await browser.newPage(width, height);
  await page.goto(`${d.url}${hash}`);
  await page.waitFor(ready, 20000).catch(async e => {
    const seen = await page.evaluate(`({ history: document.querySelectorAll("#history tr[data-row]").length, active: document.querySelectorAll("#active tr[data-go]").length, pager: document.querySelector(".pager")?.textContent.trim(), inner: innerHeight })`).catch(() => null);
    throw new Error(`${e.message} at ${width}x${height}: ${JSON.stringify(seen)}`);
  });
  // the live clock and the History pager settle
  await new Promise(r => setTimeout(r, 400));
  return page;
}

// Runs fn with every element matching sel taken out of the layout, through the CSSOM: the page's
// CSP refuses a <style> element, which would leave the chips in place and measure them twice.
const HIDE = `((sel, fn) => {
  const els = [...document.querySelectorAll(sel)];
  const was = els.map(e => e.style.display);
  els.forEach(e => { e.style.display = "none"; });
  try {
    if (!els.length) throw new Error("hide: nothing matches " + sel);
    if (els.some(e => e.getClientRects().length)) throw new Error("hide: " + sel + " still laid out");
    return fn();
  } finally {
    els.forEach((e, i) => { e.style.display = was[i]; });
  }
})`;

/** Row heights with the chips laid out and with them taken out, keyed by row; grow: one pair made 100px tall first. */
async function heightsWithout(page, grow = false) {
  return page.evaluate(`(() => {
    const read = () => Object.fromEntries([...document.querySelectorAll("#active tr[data-go], #history tr[data-row]")].map(tr => [(tr.textContent.match(/\\[([\\w-]+)\\]/) || [])[1], tr.getBoundingClientRect().height]));
    const big = ${grow} ? [...document.querySelectorAll(".duo")].find(e => e.getClientRects().length) : null;
    if (big) big.style.height = "100px";
    try {
      return { on: read(), off: ${HIDE}(".duo", read) };
    } finally {
      if (big) big.style.height = "";
    }
  })()`);
}
const taller = ({ on, off }) => Object.keys(on).filter(k => on[k] > off[k] + 0.5);

try {
  d = await startDashboard({ root, port: 0, open: false, discoveryFile: null, catalogs, latestVersion: async () => null });
  browser = await launchChrome(bin, path.join(tmp, "profile"));
  // ----- AC-1, AC-8: every row's chips at desktop width -----
  let page = await open(1400, 2600);
  let rows = await page.evaluate(ROWS);
  assert.equal(rows.length, HISTORY_ROWS + 2);
  const keys = rows.map(r => r.key).sort();
  assert.deepEqual(keys, Object.keys(EXPECT).sort(), "one row per key");
  for (const r of rows) {
    const [cl, cf, wl, wf, tip] = EXPECT[r.key];
    assert.deepEqual({ key: r.key, letters: r.letters, fams: r.fams, title: r.title, aria: r.aria, role: r.role, kids: r.kids },
      { key: r.key, letters: [cl, wl], fams: [`k-${cf}`, `k-${wf}`], title: tip, aria: tip, role: "img", kids: 0 }, r.key);
  }
  assert.equal(rows.filter(r => r.table === "history" && !r.go).length, ARCHIVED.length, "the summary-only rows have no page");
  ok("AC-1");
  ok("AC-8");
  await page.screenshot(path.join(shots, "list-1400.png"), { fullPage: false });

  // ----- AC-6: colours, tilt and motion -----
  const motion = `(() => {
    const anim = el => getComputedStyle(el).animationName;
    const tilt = el => { const m = getComputedStyle(el).transform.match(/matrix\\(([^)]+)\\)/); return m ? Math.sign(Number(m[1].split(",")[1])) : 0; };
    const run = [...document.querySelectorAll("#active tr[data-go]")].find(tr => tr.textContent.includes("[a-run]"));
    // only the pair laid out at this width: the other copy is display: none
    const shown = el => el.getClientRects().length > 0;
    const runW = [...run.querySelectorAll(".duo .chip.w")].filter(shown);
    const others = [...document.querySelectorAll(".duo .chip")].filter(c => shown(c) && !runW.includes(c));
    const sample = [...[...document.querySelectorAll("#history tr[data-row]")].find(tr => tr.textContent.includes("[c-claude]")).querySelectorAll(".duo")].find(shown);
    const bg = k => getComputedStyle(document.querySelector(".duo .chip.k-" + k)).backgroundColor;
    return {
      running: runW.map(anim), still: [...new Set(others.map(anim))],
      tilt: [tilt(sample.querySelector(".chip.c")), tilt(sample.querySelector(".chip.w"))],
      colours: new Set(["claude", "codex", "agy", "grok", "claude-cli"].map(bg)).size,
      // a chip with no background of its own would also count as a colour of its own
      clear: ["claude", "codex", "agy", "grok", "claude-cli"].filter(k => /^(transparent|rgba\\(0, 0, 0, 0\\))$/.test(bg(k))),
    };
  })()`;
  const m = await page.evaluate(motion);
  assert.equal(m.running.length, 1);
  assert.notEqual(m.running[0], "none", "the running row's worker moves");
  assert.deepEqual(m.still, ["none"], "no other chip moves");
  assert.deepEqual(m.tilt, [-1, 1], "the caller leans left, the worker right");
  assert.equal(m.colours, 5, "one colour per CLI");
  assert.deepEqual(m.clear, [], "every worker chip has its own background");
  await page.call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  assert.deepEqual((await page.evaluate(motion)).running, ["none"], "reduced motion stops it");
  await page.call("Emulation.setEmulatedMedia", { features: [] });
  // hovering a running pair straightens both chips, the moving worker too
  const runPair = `[...[...document.querySelectorAll("#active tr[data-go]")].find(tr => tr.textContent.includes("[a-run]")).querySelectorAll(".duo")].find(e => e.getClientRects().length)`;
  const at = await page.evaluate(`(() => { const r = ${runPair}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await page.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
  await new Promise(r => setTimeout(r, 400));
  const hovered = await page.evaluate(`[...${runPair}.querySelectorAll(".chip")].map(c => [getComputedStyle(c).animationName, getComputedStyle(c).transform])`);
  assert.deepEqual(hovered, [["none", "none"], ["none", "none"]], "hover straightens the running pair");
  await page.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });

  // ----- AC-5: the session page -----
  const href = rows.find(r => r.key === "c-claude").go;
  await page.evaluate(`location.hash = ${JSON.stringify(href)}`);
  await page.waitFor(`document.querySelectorAll("#thread .m").length > 2 && document.querySelector("#facts h3 .duo")`, 20000);
  const detail = await page.evaluate(`(() => {
    const roles = [...document.querySelectorAll("#thread .m")].map(m => ({ who: m.classList.contains("us") ? "us" : m.classList.contains("r") ? "ag" : "rv", chips: [...m.querySelectorAll(".chip")].map(c => c.textContent), onAvatar: [...m.querySelectorAll(".chip")].every(c => c.parentElement.classList.contains("mark")) }));
    const facts = [...document.querySelectorAll("#facts h3 .duo")].map(x => [...x.querySelectorAll(".chip")].map(c => c.textContent));
    const anim = [...document.querySelectorAll("#thread .chip, #facts .chip")].map(c => getComputedStyle(c).animationName);
    const heads = () => [...document.querySelectorAll("#thread .who")].map(w => w.getBoundingClientRect().height);
    const side = document.querySelector("#detail aside");
    return { roles, facts, anim: [...new Set(anim)], on: heads(), off: ${HIDE}("#thread .mark .chip", heads), side: [side.scrollWidth, side.clientWidth] };
  })()`);
  assert.deepEqual(detail.facts, [["CC", "CX"]]);
  // neither the tilted chip beside Session nor the long model name makes the sidebar scroll sideways
  assert.ok(detail.side[0] <= detail.side[1], `sidebar scrolls sideways: ${detail.side}`);
  for (const x of detail.roles) assert.deepEqual(x.chips, x.who === "rv" ? ["CX"] : x.who === "ag" ? ["CC"] : [], JSON.stringify(x));
  assert.ok(detail.roles.every(x => x.onAvatar), "each chip sits on its avatar");
  assert.ok(detail.roles.some(x => x.who === "rv") && detail.roles.some(x => x.who === "ag"));
  assert.deepEqual(detail.anim, ["none"], "AC-6: no chip on the session page moves");
  detail.on.forEach((h, i) => assert.ok(h <= detail.off[i] + 0.5, `message header ${i}: ${h} > ${detail.off[i]}`));
  // 700px, a peer review's "independent analysis" header: the chip must not make it wrap
  const think = await open(700, 1600, rows.find(r => r.key === "c-think").go, `document.querySelectorAll("#thread .m").length > 3`);
  const narrow = await think.evaluate(`(() => {
    const heads = () => [...document.querySelectorAll("#thread .who")].map(w => w.getBoundingClientRect().height);
    return { chips: document.querySelectorAll("#thread .m:not(.us) .mark .chip").length, msgs: document.querySelectorAll("#thread .m:not(.us)").length, analysis: document.getElementById("thread").textContent.includes("independent analysis"), on: heads(), off: ${HIDE}("#thread .mark .chip", heads) };
  })()`);
  assert.ok(narrow.analysis, "the peer review shows its independent analysis");
  assert.equal(narrow.chips, narrow.msgs, "one chip per Reviewer/Agent message");
  narrow.on.forEach((h, i) => assert.ok(h <= narrow.off[i] + 0.5, `700px header ${i}: ${h} > ${narrow.off[i]}`));
  await think.call("Page.close").catch(() => {});
  // a short window: the wrapped model name must not squeeze the issue list to nothing
  const short = await open(932, 430, href, `document.querySelector("#ledger .iss")`);
  const ledger = await short.evaluate(`document.getElementById("ledger").clientHeight`);
  assert.ok(ledger >= 30, `issue list squeezed to ${ledger}px`);
  await short.call("Page.close").catch(() => {});
  ok("AC-5");
  ok("AC-6");
  await page.screenshot(path.join(shots, "session-1400.png"), { fullPage: false });
  await page.call("Page.close").catch(() => {});

  // ----- AC-3, AC-4 and the chips' own height, at each width -----
  for (const width of [390, 600, 601, 720, 820, 1400]) {
    // tall enough for every History row on one page (on phones titles wrap word by word)
    page = await open(width, width <= 600 ? 12000 : width < 1000 ? 6000 : 2600);
    const check = async label => {
      rows = await page.evaluate(ROWS);
      for (const r of rows) {
        assert.equal(r.shown, 1, `${label} ${r.key}: one pair shown`);
        assert.ok(r.inCell && r.w > 0, `${label} ${r.key}: the pair fits its cell`);
        assert.ok(r.effOut === null || r.effOut <= 0.5, `${label} ${r.key}: effort tag out by ${r.effOut}`);
        if (width <= 600) assert.ok(r.cell === 0 && r.afterSt, `${label} ${r.key}: under the state`);
        else assert.equal(r.cell, 1, `${label} ${r.key}: in the Who column`);
      }
      if (width > 600) {
        assert.ok(spread(rows.map(r => r.left)) <= 0.5, `${label}: Who left edges ${rows.map(r => r.left)}`);
        assert.ok(spread(rows.map(r => r.top)) <= 0.5, `${label}: Who tops ${rows.map(r => r.top)}`);
      }
      return rows;
    };
    await check(`${width}px`);
    const whoHead = await page.evaluate(`[...document.querySelectorAll("th.w-who")].map(th => th.getClientRects().length > 0)`);
    assert.deepEqual(whoHead, width <= 600 ? [false, false] : [true, true], `${width}px: Who headers`);
    if (width > 600) {
      // In progress: Session gives Who exactly what it adds (70px less State's 15px), Now keeps the rest as before
      const cols = await page.evaluate(`(() => { const t = document.querySelector("#active").closest("table"); return { table: t.getBoundingClientRect().width, session: t.querySelector("th.w-session").getBoundingClientRect().width }; })()`);
      assert.ok(Math.abs(cols.session - (0.46 * cols.table - 55)) <= 1, `${width}px: Session ${cols.session}px of a ${cols.table}px table`);
    }
    assert.deepEqual(taller(await heightsWithout(page)), [], `${width}px: rows the chips make taller`);
    if (width === 1400) assert.ok(taller(await heightsWithout(page, true)).length > 0, "a 100px pair must fail the height check");
    // the Who column takes its room from Session, not from Now: at 720px f8db56a left Now 58px
    if (width === 720) for (const r of rows.filter(x => x.table === "active")) assert.ok(r.now >= 50, `720px ${r.key}: Now is ${r.now}px wide`);
    if (width > 600) {
      // History filtered to one workspace: other rows, same column
      await page.evaluate(`(() => { const s = document.getElementById("f-ws"); s.value = "beta"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
      await page.waitFor(`[...document.querySelectorAll("#history tr[data-row]")].every(tr => !tr.textContent.includes("[c-claude]"))`);
      const filtered = await check(`${width}px beta`);
      assert.ok(filtered.some(r => r.key === "c-long"));
    }
    await page.screenshot(path.join(shots, `list-${width}.png`), { fullPage: false });
    // tall live pages left open slow every later one down
    await page.call("Page.close").catch(() => {});
  }
  ok("AC-3");
  ok("AC-4");

  // ----- e2e: live row → session page → summary-only row with the same pair -----
  const root2 = path.join(tmp, "root2");
  const solo = path.join(root2, "solo");
  const dir = ended(solo, "review-impl-20261015-899", { title: "[e2e] Invented review to archive.", caller: CLAUDE, t: now - 3000, state: { working_dir: solo, history_key: crypto.randomUUID() } });
  const d2 = await startDashboard({ root: root2, port: 0, open: false, discoveryFile: null, catalogs, latestVersion: async () => null });
  try {
    const p2 = await browser.newPage(1400, 1200);
    await p2.goto(`${d2.url}#/`);
    const e2eRows = `[...document.querySelectorAll("#history tr[data-row]")].filter(tr => tr.textContent.includes("[e2e]"))`;
    await p2.waitFor(`${e2eRows}.length === 1`, 20000);
    const pair = `(() => { const tr = ${e2eRows}[0]; const x = [...tr.querySelectorAll(".duo")].find(e => e.getClientRects().length); return { go: tr.dataset.go || null, letters: [...x.querySelectorAll(".chip")].map(c => c.textContent) }; })()`;
    const first = await p2.evaluate(pair);
    assert.deepEqual(first.letters, ["CC", "CX"]);
    assert.ok(first.go);
    await p2.evaluate(`location.hash = ${JSON.stringify(first.go)}`);
    await p2.waitFor(`document.querySelector("#facts h3 .duo") && document.querySelectorAll("#thread .mark .chip").length > 1`, 20000);
    const seen = await p2.evaluate(`({ facts: [...document.querySelectorAll("#facts h3 .duo .chip")].map(c => c.textContent), thread: [...new Set([...document.querySelectorAll("#thread .m:not(.us) .mark .chip")].map(c => c.textContent))].sort() })`);
    assert.deepEqual(seen, { facts: ["CC", "CX"], thread: ["CC", "CX"] });
    archiveSession(dir, { finalized: true });
    fs.rmSync(solo, { recursive: true, force: true });
    await p2.goto(`${d2.url}#/`);
    await p2.waitFor(`${e2eRows}.length === 1 && !${e2eRows}[0].dataset.go`, 30000);
    assert.deepEqual(await p2.evaluate(pair), { go: null, letters: ["CC", "CX"] });
    ok("e2e");
  } finally {
    await d2.close();
  }
} finally {
  if (browser) await browser.close();
  if (d) await d.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  // the screenshots stay for a look; an empty folder (a run that stopped early) does not
  if (!fs.readdirSync(shots).length) fs.rmdirSync(shots);
}

const missing = ["AC-1", "AC-3", "AC-4", "AC-5", "AC-6", "AC-8", "e2e"].filter(n => !done.has(n));
if (missing.length) {
  console.error(`dashboard-chips: not checked: ${missing.join(", ")}`);
  process.exit(1);
}
console.log(`screenshots: ${shots}`);
