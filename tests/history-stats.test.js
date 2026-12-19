// The numbers review_stats gives: grouping, filters and missing values of the archived summaries.
// The zone is fixed before any date is read: groups by day follow the local calendar.
process.env.TZ = "Asia/Ho_Chi_Minh";

import { test } from "node:test";
import assert from "node:assert/strict";
import { STATS_GROUPS, historyStats } from "../skill-packs/cross-review/scripts/lib/history.js";

const NOW = Date.UTC(2026, 11, 19, 3) / 1000; // 19 Dec 2026, 10:00 in the zone above
const DAY = 86400;
const rec = (o) => ({
  skill: "review-impl", state: "approve", rounds: 1, issueCount: 0, issues: "none", reviewer: "codex",
  model: "m1", effort: "high", caller: { name: "claude-code", title: "Claude Code" },
  reviewerSeconds: 60, endedAt: NOW - 60, workspace: "/a/repo", title: "SECRET", id: "x", ...o,
});
const keys = s => s.groups.map(g => g.key);

// Unequal groups: an average of averages, or a sum of rounded hours, gives other numbers
const SAMPLE = [
  rec({ rounds: 5, issueCount: 4, reviewerSeconds: 50 }),
  rec({ rounds: 2, issueCount: 3, reviewerSeconds: 50, state: "stopped", effort: undefined }),
  rec({ rounds: 1, reviewerSeconds: 50, caller: { name: "claude-code", title: null } }),
  rec({ skill: "review-think", state: "consensus", rounds: 1, reviewerSeconds: 50, model: null, caller: undefined }),
  rec({ skill: "review-think", state: "stalemate", rounds: 3, reviewerSeconds: 3600, effort: null, reviewer: "agy" }),
];

test("groups by skill: exact counts, averages and hours from the raw values", () => {
  const s = historyStats(SAMPLE, { now: NOW });
  assert.equal(s.source, "archived-sessions");
  assert.equal(s.group_by, "skill");
  assert.deepEqual(s.filter, { days: null, workspace: null, skill: null });
  assert.equal(s.first_day, "2026-12-19");
  assert.equal(s.last_day, "2026-12-19");
  assert.deepEqual(s.total, { sessions: 5, approve: 2, consensus: 1, stalemate: 1, stopped: 1, avg_rounds: 2.4, issues: 7, reviewer_hours: 1.06 });
  assert.deepEqual(s.groups, [
    { key: "review-impl", sessions: 3, approve: 2, consensus: 0, stalemate: 0, stopped: 1, avg_rounds: 2.67, issues: 7, reviewer_hours: 0.04 },
    { key: "review-think", sessions: 2, approve: 0, consensus: 1, stalemate: 1, stopped: 0, avg_rounds: 2, issues: 0, reviewer_hours: 1.01 },
  ]);
});

test("every grouping keeps every session; a missing value is the group unknown", () => {
  const expected = {
    skill: ["review-impl", "review-think"],
    reviewer: ["codex", "agy"],
    model: ["m1", "unknown"],
    effort: ["high", "unknown"],
    caller: ["claude-code", "unknown"],
    workspace: ["/a/repo"],
    state: ["approve", "consensus", "stalemate", "stopped"],
    day: ["2026-12-19"],
  };
  assert.deepEqual([...STATS_GROUPS].sort(), Object.keys(expected).sort());
  for (const groupBy of STATS_GROUPS) {
    const s = historyStats(SAMPLE, { groupBy, now: NOW });
    assert.deepEqual(keys(s), expected[groupBy], groupBy);
    for (const n of ["sessions", "approve", "consensus", "stalemate", "stopped", "issues"]) {
      assert.equal(s.groups.reduce((t, g) => t + g[n], 0), s.total[n], `${groupBy} ${n}`);
    }
  }
});

test("days: a rolling window, the edge included; undated sessions only without it", () => {
  const at = t => rec({ endedAt: t });
  const all = [at(NOW - 2 * DAY), at(NOW - 2 * DAY - 1), at(NOW), at(NOW + 1), at(null)];
  const s = historyStats(all, { days: 2, now: NOW });
  assert.equal(s.total.sessions, 2);
  assert.equal(s.filter.days, 2);
  assert.equal(historyStats(all, { now: NOW }).total.sessions, 5);
});

test("days are local calendar days, newest first, unknown last", () => {
  const midnight = Date.UTC(2026, 11, 17, 17) / 1000; // 00:00 on the 18th in the zone
  const s = historyStats([null, midnight - 1, midnight, NOW].map(endedAt => rec({ endedAt })), { groupBy: "day", now: NOW });
  assert.deepEqual(keys(s), ["2026-12-19", "2026-12-18", "2026-12-17", "unknown"]);
  assert.deepEqual([s.first_day, s.last_day], ["2026-12-17", "2026-12-19"]);
});

test("workspace: the folder and what is below it; worktrees inside a repository count as it", () => {
  const all = ["/a/repo", "/a/repo/.claude/worktrees/x", "/a/repo/.worktrees/y", "/a/repo/sub", "/a/repo-2",
    "/a/..b", "/h/.codex/worktrees/z/repo", "/h/worktrees/repo/z", "/a/repo/.worktrees/y/deep"]
    .map(workspace => rec({ workspace }));
  assert.deepEqual(historyStats(all, { groupBy: "workspace", now: NOW }).groups.map(g => [g.key, g.sessions]), [
    ["/a/repo", 3], ["/a/..b", 1], ["/a/repo-2", 1], ["/a/repo/.worktrees/y/deep", 1], ["/a/repo/sub", 1],
    ["/h/.codex/worktrees/z/repo", 1], ["/h/worktrees/repo/z", 1],
  ]);
  const of = workspace => historyStats(all, { workspace, now: NOW }).total.sessions;
  assert.equal(of("/a/repo"), 5);
  assert.equal(of("/a/repo/"), 5);
  // filtered by its real folder, before it is counted as the repository
  assert.equal(of("/a/repo/.worktrees/y"), 2);
  assert.equal(of("/a"), 7);
  assert.equal(of("/nowhere"), 0);
});

test("two decimals, half up: the exact ratio is rounded, not a float next to it", () => {
  const hours = s => historyStats([rec({ reviewerSeconds: s })], { now: NOW }).total.reviewer_hours;
  assert.deepEqual([521, 522, 523, 2034, 3617, 3618].map(hours), [0.14, 0.15, 0.15, 0.57, 1, 1.01]);
  const rounds = [...Array(39).fill(2), 9].map(r => rec({ rounds: r })); // 87 rounds over 40 sessions
  assert.equal(historyStats(rounds, { now: NOW }).total.avg_rounds, 2.18);
});

test("a time no Date can hold is undated, never a made-up day", () => {
  const s = historyStats([1e15, 0, NOW].map(endedAt => rec({ endedAt })), { groupBy: "day", now: NOW });
  assert.deepEqual(keys(s), ["2026-12-19", "1970-01-01", "unknown"]);
  assert.deepEqual([s.first_day, s.last_day], ["1970-01-01", "2026-12-19"]);
});

const folded = ws => keys(historyStats([rec({ workspace: ws })], { groupBy: "workspace", now: NOW }))[0];

test("a backslash is part of a name outside Windows", { skip: process.platform === "win32" }, () => {
  assert.equal(folded("/a/actual\\.worktrees\\branch"), "/a/actual\\.worktrees\\branch");
  assert.equal(folded("/a/actual/.worktrees/branch\\two"), "/a/actual");
  assert.equal(folded("/.worktrees/x"), "/");
});

test("a backslash separates folders on Windows", { skip: process.platform !== "win32" }, () => {
  assert.equal(folded("C:\\w\\repo\\.claude\\worktrees\\x"), "C:\\w\\repo");
  assert.equal(folded("R:\\.worktrees\\x"), "R:\\");
  assert.equal(folded("\\\\srv\\share\\.worktrees\\x"), "\\\\srv\\share\\");
});

test("skill, and no session left: zero counts, null averages and days", () => {
  assert.equal(historyStats(SAMPLE, { skill: "review-think", now: NOW }).total.sessions, 2);
  const s = historyStats(SAMPLE, { skill: "delegate-impl", now: NOW });
  assert.deepEqual(s.total, { sessions: 0, approve: 0, consensus: 0, stalemate: 0, stopped: 0, avg_rounds: null, issues: 0, reviewer_hours: 0 });
  assert.deepEqual([s.groups, s.first_day, s.last_day], [[], null, null]);
});
