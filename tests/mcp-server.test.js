import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createHash } from "node:crypto";

import { writeSession } from "./helpers/dashboard-fixture.js";
import { writeFakeClaude } from "./helpers/fake-claude.js";
import { writeFakeCodex } from "./helpers/fake-codex.js";
import { writeFakeSecurity } from "./helpers/fake-security.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACK = path.join(ROOT, "skill-packs/cross-review");
const SERVER = path.join(PACK, "scripts/mcp-server.js");

// The SDK is a dependency of the skill pack, not of the repo root: resolve it from there.
const packRequire = createRequire(path.join(PACK, "package.json"));
let Client;
let StdioClientTransport;
try {
  ({ Client } = await import(pathToFileURL(packRequire.resolve("@modelcontextprotocol/sdk/client/index.js")).href));
  ({ StdioClientTransport } = await import(pathToFileURL(packRequire.resolve("@modelcontextprotocol/sdk/client/stdio.js")).href));
} catch (e) {
  throw new Error(`MCP SDK not installed for the skill pack. Run: npm ci --prefix skill-packs/cross-review (${e.message})`);
}

let tmp;
let workDir;
let env;
let outputPath;

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-server-test-"));
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  writeFakeCodex(bin);
  writeFakeClaude(bin);
  writeFakeSecurity(bin);
  workDir = path.join(tmp, "work");
  fs.mkdirSync(workDir);
  outputPath = path.join(tmp, "codex-output.md");
  fs.mkdirSync(path.join(tmp, "home"));
  env = {
    ...process.env,
    // begin reads ~/.cross-review/config.json: never the real one
    HOME: path.join(tmp, "home"),
    USERPROFILE: path.join(tmp, "home"),
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    FAKE_CODEX_LOG: path.join(tmp, "codex-log.jsonl"),
    FAKE_CODEX_OUTPUT: outputPath,
    FAKE_CLAUDE_LOG: path.join(tmp, "claude-log.jsonl"),
    FAKE_CLAUDE_OUTPUT: path.join(tmp, "claude-output.md"),
    FAKE_SECURITY_LOG: path.join(tmp, "security-log.jsonl"),
    FAKE_SECURITY_TOKEN_FILE: path.join(tmp, "keychain-token"),
  };
});

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function connect(extraEnv = {}, clientInfo = { name: "mcp-server-test", version: "1.0.0" }) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    env: { ...env, ...extraEnv },
    stderr: "pipe",
  });
  const client = new Client(clientInfo);
  await client.connect(transport);
  return { client, transport };
}

async function call(client, name, args) {
  const res = await client.callTool({ name, arguments: args });
  return { isError: Boolean(res.isError), body: JSON.parse(res.content[0].text) };
}

const PLAN_INPUT = "---\nPLAN_PATH: /tmp/plan.md\n---\n## USER_REQUEST\nReview the plan\n";

const TOOL_NAMES = ["delegate_begin", "delegate_reply", "review_begin", "review_end", "review_reply", "review_stats", "review_wait"];

test("lists the five review tools and the two delegate tools, hinted by what they do", async () => {
  const { client } = await connect();
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(t => t.name).sort(), TOOL_NAMES);
    // Claude Code plan mode refuses MCP tools that are not marked read-only: the review verbs and
    // the shared wait/end are read-only, the two tools that make a CLI edit files are not.
    for (const t of tools) {
      const writes = t.name.startsWith("delegate_");
      assert.equal(t.annotations?.readOnlyHint, !writes, `${t.name} readOnlyHint`);
    }
    const begin = tools.find(t => t.name === "review_begin");
    assert.deepEqual(begin.inputSchema.properties.reviewer.enum, ["codex", "claude", "agy", "grok", "claude-cli"]);
    assert.ok(!begin.inputSchema.required.includes("reviewer"));
    // An implementation skill must not be reachable through the read-only-hinted review entry point
    assert.deepEqual(begin.inputSchema.properties.skill.enum.sort(),
      ["review-impl", "review-plan", "review-pr", "review-think"]);
    const delegate = tools.find(t => t.name === "delegate_begin");
    assert.ok(!("skill" in delegate.inputSchema.properties), "delegate_begin has no skill parameter");
    assert.deepEqual(delegate.inputSchema.properties.reviewer.enum, ["codex", "claude", "agy", "grok", "claude-cli"]);
    // begin and reply return while the reviewer still works and nothing wakes the caller: every
    // description says so, and none calls it background work (which clients report back on)
    const text = name => tools.find(t => t.name === name).description;
    for (const t of tools) assert.ok(!t.description.includes("in the background"), `${t.name}: no "in the background"`);
    for (const name of ["review_begin", "review_reply", "delegate_begin", "delegate_reply"]) {
      for (const re of [/nothing notifies you/, /review_wait/, /end your turn/]) assert.match(text(name), re, name);
    }
    assert.match(text("review_wait"), /do not end your turn/);
  } finally {
    await client.close();
  }
});

const DELEGATE_INPUT = "## TASK\nAdd a hello function\n\n## ACCEPTANCE\nnode -e \"1\"\n";

test("delegate_begin → review_wait → review_end: DONE finalizes the session", async () => {
  fs.writeFileSync(outputPath, "### SUMMARY\ndid it\n\n### VERDICT\n- Status: DONE\n- Reason: ok\n");
  const { client } = await connect();
  try {
    const begun = await call(client, "delegate_begin", { input: DELEGATE_INPUT, working_dir: workDir });
    assert.equal(begun.isError, false);
    assert.equal(begun.body.status, "running");
    assert.equal(begun.body.next, "running");
    const state = JSON.parse(fs.readFileSync(path.join(begun.body.session_dir, "state.json"), "utf8"));
    assert.equal(state.skill_name, "delegate-impl");
    const waited = await call(client, "review_wait", { session_dir: begun.body.session_dir, max_wait_seconds: 30 });
    assert.equal(waited.body.next, "done");
    assert.equal(waited.body.next_reason, "completed");
    const ended = await call(client, "review_end", { session_dir: begun.body.session_dir });
    assert.equal(ended.body.finalized, true);
  } finally {
    await client.close();
  }
});

// The runner reads process.platform and the fake `security` needs a direct executable: macOS only.
test("delegate with claude-cli: two rounds, full access, the same thread, the Keychain token of each turn", { skip: process.platform !== "darwin" }, async () => {
  const sha = s => createHash("sha256").update(s).digest("hex");
  fs.writeFileSync(env.FAKE_SECURITY_TOKEN_FILE, "token-A");
  fs.writeFileSync(env.FAKE_CLAUDE_OUTPUT, "### SUMMARY\nhalf\n\n### VERDICT\n- Status: BLOCKED\n- Reason: need input\n");
  const { client } = await connect();
  try {
    const begun = await call(client, "delegate_begin", { input: DELEGATE_INPUT, working_dir: workDir, reviewer: "claude-cli" });
    assert.equal(begun.isError, false, JSON.stringify(begun.body));
    const dir = begun.body.session_dir;
    assert.equal((await call(client, "review_wait", { session_dir: dir, max_wait_seconds: 30 })).body.next, "respond");
    fs.writeFileSync(env.FAKE_SECURITY_TOKEN_FILE, "token-B");
    fs.writeFileSync(env.FAKE_CLAUDE_OUTPUT, "### SUMMARY\ndone\n\n### VERDICT\n- Status: DONE\n- Reason: ok\n");
    const replied = await call(client, "delegate_reply", { session_dir: dir, input: "## CHANGE_REQUESTS\nfinish it\n" });
    assert.equal(replied.isError, false, JSON.stringify(replied.body));
    assert.equal((await call(client, "review_wait", { session_dir: dir, max_wait_seconds: 30 })).body.next, "done");
    assert.equal((await call(client, "review_end", { session_dir: dir })).body.finalized, true);
    const state = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));
    assert.deepEqual([state.reviewer, state.skill_name, state.sandbox], ["claude-cli", "delegate-impl", "danger-full-access"]);
    const calls = fs.readFileSync(env.FAKE_CLAUDE_LOG, "utf8").trim().split("\n").map(l => JSON.parse(l));
    assert.equal(calls.length, 2);
    assert.match(calls[0].prompt, /Add a hello function/);
    assert.match(calls[1].prompt, /finish it/);
    assert.ok(calls.every(c => c.args.includes("--dangerously-skip-permissions") && c.reviewerEnv === "claude-cli"));
    assert.equal(calls[1].args[calls[1].args.indexOf("--resume") + 1], "session-fake-1");
    assert.deepEqual(calls.map(c => c.oauth), [sha("token-A"), sha("token-B")]);
  } finally {
    await client.close();
  }
});

test("a reply tool refuses the other kind of session, before launching anything", async () => {
  fs.writeFileSync(outputPath, "### VERDICT\n- Status: DONE\n- Reason: ok\n");
  const { client } = await connect();
  try {
    const delegated = await call(client, "delegate_begin", { input: DELEGATE_INPUT, working_dir: workDir });
    await call(client, "review_wait", { session_dir: delegated.body.session_dir, max_wait_seconds: 30 });
    const review = await call(client, "review_begin", { skill: "review-plan", input: PLAN_INPUT, working_dir: workDir });
    await call(client, "review_wait", { session_dir: review.body.session_dir, max_wait_seconds: 30 });

    const before = fs.readFileSync(path.join(delegated.body.session_dir, "state.json"), "utf8");
    const calls = fs.readFileSync(env.FAKE_CODEX_LOG, "utf8");

    // read-only review_reply must not be able to resume a session whose CLI edits files
    const wrongWay = await call(client, "review_reply", { session_dir: delegated.body.session_dir, input: "## CHANGE_REQUESTS\nx\n" });
    assert.equal(wrongWay.isError, true);
    assert.equal(wrongWay.body.code, "SESSION_KIND_MISMATCH");
    // ...and the reverse, so a delegate tool cannot drive a review session either
    const otherWay = await call(client, "delegate_reply", { session_dir: review.body.session_dir, input: "## CHANGE_REQUESTS\nx\n" });
    assert.equal(otherWay.isError, true);
    assert.equal(otherWay.body.code, "SESSION_KIND_MISMATCH");

    assert.equal(fs.readFileSync(path.join(delegated.body.session_dir, "state.json"), "utf8"), before, "refused reply left state unchanged");
    assert.equal(fs.readFileSync(env.FAKE_CODEX_LOG, "utf8"), calls, "refused reply launched no CLI");

    for (const dir of [delegated.body.session_dir, review.body.session_dir]) {
      await call(client, "review_end", { session_dir: dir });
    }
  } finally {
    await client.close();
  }
});

test("review_begin → review_wait → review_end over stdio", async () => {
  fs.writeFileSync(outputPath, "### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  const { client } = await connect();
  try {
    const begun = await call(client, "review_begin", { skill: "review-plan", input: PLAN_INPUT, working_dir: workDir });
    assert.equal(begun.isError, false);
    assert.equal(begun.body.status, "running");
    assert.equal(begun.body.next, "running");
    assert.match(begun.body.next_action, /review_wait/);
    const waited = await call(client, "review_wait", { session_dir: begun.body.session_dir, max_wait_seconds: 30 });
    assert.equal(waited.body.status, "completed");
    assert.equal(waited.body.next, "done");
    const ended = await call(client, "review_end", { session_dir: begun.body.session_dir });
    assert.equal(ended.body.finalized, true);
    assert.equal(ended.body.verdict, "APPROVE");
  } finally {
    await client.close();
  }
});

test("review_begin over MCP stores the client's name, title and version as caller", async () => {
  fs.writeFileSync(outputPath, "### VERDICT\n- Status: APPROVE\n- Reason: ok\n");
  const { client } = await connect({}, { name: "test-client", title: "Test Client", version: "9.9.9" });
  try {
    const begun = await call(client, "review_begin", { skill: "review-plan", input: PLAN_INPUT, working_dir: workDir });
    const state = JSON.parse(fs.readFileSync(path.join(begun.body.session_dir, "state.json"), "utf8"));
    assert.deepEqual(state.caller, { name: "test-client", title: "Test Client", version: "9.9.9" });
    await call(client, "review_wait", { session_dir: begun.body.session_dir, max_wait_seconds: 30 });
    await call(client, "review_end", { session_dir: begun.body.session_dir });
  } finally {
    await client.close();
  }
});

test("tool errors come back as isError results and the server keeps serving", async () => {
  const { client } = await connect();
  try {
    const bad = await call(client, "review_wait", { session_dir: path.join(tmp, "missing-session") });
    assert.equal(bad.isError, true);
    assert.equal(bad.body.code, "INVALID_SESSION");
    const badMode = await call(client, "review_begin", { skill: "review-impl", input: "", working_dir: workDir });
    assert.equal(badMode.isError, true);
    assert.equal(badMode.body.code, "INVALID_INPUT");
    const { tools } = await client.listTools();
    assert.equal(tools.length, TOOL_NAMES.length);
  } finally {
    await client.close();
  }
});

test("review_end reports a failed finalize as isError and still stops the session", async () => {
  fs.writeFileSync(outputPath, "### VERDICT\n- Status: APPROVE\n");
  const { client } = await connect();
  try {
    const begun = await call(client, "review_begin", { skill: "review-plan", input: PLAN_INPUT, working_dir: workDir });
    await call(client, "review_wait", { session_dir: begun.body.session_dir, max_wait_seconds: 30 });
    // A non-empty directory where meta.json goes makes finalize fail
    fs.mkdirSync(path.join(begun.body.session_dir, "meta.json", "blocker"), { recursive: true });
    const ended = await call(client, "review_end", { session_dir: begun.body.session_dir });
    assert.equal(ended.isError, true);
    assert.equal(ended.body.finalized, false);
    assert.ok(ended.body.error);
    const rounds = JSON.parse(fs.readFileSync(path.join(begun.body.session_dir, "rounds.json"), "utf8"));
    assert.notEqual(rounds.at(-1).status, "running");
  } finally {
    await client.close();
  }
});

test("a review survives the server being killed; a new server continues it", async () => {
  fs.writeFileSync(outputPath, "### VERDICT\n- Status: APPROVE\n");
  const first = await connect({ FAKE_CODEX_SLOW_MS: "3000" });
  const begun = await call(first.client, "review_begin", { skill: "review-plan", input: PLAN_INPUT, working_dir: workDir });
  const pid = first.transport.pid;
  assert.ok(pid, "server pid is known");
  process.kill(pid, "SIGKILL");
  await first.transport.close().catch(() => {});

  const second = await connect();
  try {
    const waited = await call(second.client, "review_wait", { session_dir: begun.body.session_dir, max_wait_seconds: 30 });
    assert.equal(waited.body.status, "completed");
    assert.equal(waited.body.next, "done");
    await call(second.client, "review_end", { session_dir: begun.body.session_dir });
  } finally {
    await second.client.close();
  }
});

test("review_wait default comes from REVIEW_WAIT_DEFAULT_S", async () => {
  const { client } = await connect({ REVIEW_WAIT_DEFAULT_S: "7" });
  try {
    const { tools } = await client.listTools();
    const wait = tools.find(t => t.name === "review_wait");
    assert.match(wait.description, /default 7\)/);
  } finally {
    await client.close();
  }
});

test("review_stats: counts the archived sessions, forwards its filters, refuses wrong ones", async () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(tmp, "stats-home-")));
  const dir = path.join(home, ".cross-review", "history");
  const { client } = await connect({ HOME: home, USERPROFILE: home });
  try {
    // no archive yet: nothing to count, not an error
    const none = await call(client, "review_stats", {});
    assert.equal(none.isError, false);
    assert.equal(none.body.total.sessions, 0);

    fs.mkdirSync(dir, { recursive: true });
    const now = Math.floor(Date.now() / 1000);
    const repo = path.join(home, "repo");
    const add = (n, o) => {
      const history_key = `00000000-0000-4000-8000-00000000000${n}`;
      fs.writeFileSync(path.join(dir, `${history_key}.json`), JSON.stringify({
        v: 1, history_key, id: `SECRET-ID-${n}`, skill: "review-impl", workspace: repo, title: "SECRET-TITLE", state: "approve",
        rounds: 2, issues: "1: 1 fixed", issueCount: 1, model: "m1", reviewer: "codex", reviewerSeconds: 3600,
        createdAt: now - 100, endedAt: now - 50, ...o,
      }));
    };
    add(1, {});
    add(2, { skill: "delegate-impl", reviewer: "agy", workspace: path.join(repo, ".claude", "worktrees", "x") });
    add(3, { skill: "delegate-impl", endedAt: now - 10 * 86400 });
    add(4, { skill: "delegate-impl", workspace: path.join(home, "repo-2") });

    const all = await call(client, "review_stats", {});
    assert.deepEqual(all.body.groups.map(g => [g.key, g.sessions]), [["delegate-impl", 3], ["review-impl", 1]]);
    assert.doesNotMatch(JSON.stringify(all.body), /SECRET|00000000-0000/);

    const some = await call(client, "review_stats", { group_by: "reviewer", days: 7, workspace: repo, skill: "delegate-impl" });
    assert.deepEqual(some.body.filter, { days: 7, workspace: repo, skill: "delegate-impl" });
    assert.deepEqual(some.body.groups.map(g => [g.key, g.sessions]), [["agy", 1]]);
    assert.equal((await call(client, "review_stats", { skill: "review-pr" })).body.total.sessions, 0);

    // begin records the folder with its links followed: asking by the link finds the same sessions
    const of = async workspace => (await call(client, "review_stats", { workspace })).body.total.sessions;
    assert.equal(await of(repo), 3); // the folder is gone, or never was: matched as written
    fs.mkdirSync(repo);
    fs.symlinkSync(repo, path.join(home, "link"), "junction");
    assert.equal(await of(path.join(home, "link")), 3);

    // a wrong argument must not quietly become a count over every repository
    for (const args of [{ working_dir: repo }, { workspace: "repo" }, { workspace: `${home}\0/..` }, { days: 0 }, { days: 1.5 }, { skill: "nope" }, { group_by: "title" }]) {
      const res = await client.callTool({ name: "review_stats", arguments: args });
      assert.equal(res.isError, true, JSON.stringify(args));
    }

    // open sessions: by folder and skill, whatever `days` is, and never in the totals
    const open = (ws, skill, pid) => writeSession(path.join(ws, ".cross-review", "sessions"), `${skill}-20270115-001`, {
      skill, created: now - 600, inputs: ["## USER_REQUEST\nSECRET-TITLE\n"], rounds: [{ status: "running", started: now - 600, elapsed: 0 }], state: { pid },
    });
    const fresh = path.join(home, "fresh");
    open(repo, "review-plan", process.pid);
    open(path.join(home, "repo-2"), "review-impl", 2 ** 30); // no such process
    open(fresh, "delegate-impl", process.pid);
    const now1 = (await call(client, "review_stats", { days: 1, group_by: "day" })).body;
    // the dead one counts from its last event, a few seconds after the start: the later change is first
    assert.deepEqual(now1.active, [{ state: "stopped", skill: "review-impl", reviewer: "codex", caller: null, workspace: path.join(home, "repo-2"), round: 1, minutes: 10 },
      { state: "running", skill: "review-plan", reviewer: "codex", caller: null, workspace: repo, round: 1, minutes: 10 }]);
    assert.equal(now1.active_unread, 0);
    assert.equal(now1.total.sessions, 3);
    assert.doesNotMatch(JSON.stringify(now1), /SECRET|20270115/);
    const named = (await call(client, "review_stats", { workspace: fresh })).body;
    assert.deepEqual([named.total.sessions, named.active.map(x => [x.state, x.workspace])], [0, [["running", fresh]]]);
    assert.deepEqual((await call(client, "review_stats", { skill: "review-plan" })).body.active.map(x => x.workspace), [repo]);

    // a folder that can be listed but not read through would count as empty
    if (process.platform !== "win32" && process.getuid() !== 0) {
      for (const mode of [0o400, 0o000]) {
        fs.chmodSync(dir, mode);
        try {
          const blocked = await call(client, "review_stats", {});
          assert.equal(blocked.isError, true);
          assert.equal(blocked.body.code, "EACCES");
        } finally {
          fs.chmodSync(dir, 0o700);
        }
      }
      assert.equal((await call(client, "review_stats", {})).body.total.sessions, 4);
    }
  } finally {
    await client.close();
  }
});
