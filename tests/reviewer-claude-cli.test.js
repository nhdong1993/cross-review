import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as claude from "../skill-packs/cross-review/scripts/lib/reviewers/claude.js";
import * as cli from "../skill-packs/cross-review/scripts/lib/reviewers/claude-cli.js";
import { getReviewer, REVIEWER_NAMES } from "../skill-packs/cross-review/scripts/lib/reviewers/index.js";
import { writeFakeCli } from "./helpers/fake-cli.js";
import { SECRET_MARKER, writeFakeSecurity } from "./helpers/fake-security.js";

// The fake `security` is a node script; on Windows it is a .cmd shim, which execFileSync cannot run without a shell
const POSIX = process.platform !== "win32";

let tmp;
let tokenFile;
let logFile;
const saved = { PATH: process.env.PATH, log: process.env.FAKE_SECURITY_LOG, tok: process.env.FAKE_SECURITY_TOKEN_FILE };
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "claude-cli-test-"));
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  writeFakeSecurity(bin);
  writeFakeCli(bin, "claude", "process.stdout.write('9.9.9 (Claude Code)\\n');\n");
  tokenFile = path.join(tmp, "token");
  logFile = path.join(tmp, "security.jsonl");
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
  process.env.FAKE_SECURITY_LOG = logFile;
  process.env.FAKE_SECURITY_TOKEN_FILE = tokenFile;
});
after(() => {
  process.env.PATH = saved.PATH;
  for (const [k, v] of [["FAKE_SECURITY_LOG", saved.log], ["FAKE_SECURITY_TOKEN_FILE", saved.tok]]) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

const calls = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : []);
const reset = () => fs.rmSync(logFile, { force: true });

test("claude-cli is a fifth reviewer that shares the claude adapter's command line and process match", () => {
  assert.deepEqual(REVIEWER_NAMES, ["codex", "claude", "agy", "grok", "claude-cli"]);
  const r = getReviewer("claude-cli");
  assert.equal(r.name, "claude-cli");
  assert.equal(r.label, "Claude CLI");
  assert.equal(getReviewer("claude").name, "claude", "the claude reviewer keeps its own name");
  assert.equal(claude.launchEnv, undefined, "the claude reviewer does not touch the environment");
  const opts = { threadId: "t", workingDir: "/w", model: "opus", effort: "high", sandbox: "danger-full-access" };
  assert.deepEqual(r.buildCommand(opts), claude.buildCommand(opts));
  assert.equal(r.matchesCmdline, claude.matchesCmdline);
  assert.deepEqual(r.efforts, claude.efforts);
});

test("launchEnv refuses off macOS without running security", () => {
  reset();
  for (const platform of ["linux", "win32"]) {
    assert.throws(() => cli.launchEnv({}, { platform, user: "u" }), /Keychain is macOS only/);
  }
  assert.equal(calls().length, 0);
});

test("launchEnv: the Keychain token, conflicting auth variables removed, the rest kept, input untouched", { skip: !POSIX }, () => {
  reset();
  fs.writeFileSync(tokenFile, "tok-A");
  const env = Object.fromEntries(cli.CONFLICTING_ENV.map(k => [k, "x"]));
  Object.assign(env, { CLAUDE_CODE_USE_POWERSHELL_TOOL: "1", ANTHROPIC_MODEL: "opus", PATH: process.env.PATH, CLAUDE_CODE_OAUTH_TOKEN: "inherited" });
  const before = { ...env };
  const out = cli.launchEnv(env, { platform: "darwin", user: "someone" });
  assert.deepEqual(env, before, "the input env is not changed");
  assert.equal(out.CLAUDE_CODE_OAUTH_TOKEN, "tok-A");
  for (const k of cli.CONFLICTING_ENV) assert.equal(k in out, false, k);
  assert.equal(out.CLAUDE_CODE_USE_POWERSHELL_TOOL, "1");
  assert.equal(out.ANTHROPIC_MODEL, "opus");
  assert.deepEqual(calls(), [["find-generic-password", "-s", "claude-oauth-token", "-a", "someone", "-w"]]);
});

test("launchEnv fails on an empty token, and on a security failure without its output", { skip: !POSIX }, () => {
  for (const blank of ["", "  \n"]) {
    reset();
    fs.writeFileSync(tokenFile, blank);
    assert.throws(() => cli.launchEnv({}, { platform: "darwin", user: "u" }), /\(empty\)$/);
    assert.equal(calls().length, 1, "the helper ran");
  }
  reset();
  fs.rmSync(tokenFile, { force: true });
  let err;
  try { cli.launchEnv({}, { platform: "darwin", user: "u" }); } catch (e) { err = e; }
  assert.match(err.message, /\(security exit 44\)$/);
  assert.ok(!err.message.includes(SECRET_MARKER) && !String(err.stack).includes(SECRET_MARKER));
  assert.equal(calls().length, 1);
});

test("cliInfo reads the item's attributes only: found, not found (exit 44), unknown (other failures)", { skip: !POSIX }, async () => {
  for (const [exit, keychain] of [["0", true], ["44", false], ["45", null], ["1", null]]) {
    reset();
    process.env.FAKE_SECURITY_ATTR_EXIT = exit;
    const info = await cli.cliInfo({ platform: "darwin", user: "someone" });
    assert.deepEqual(info, { version: "9.9.9 (Claude Code)", loggedIn: null, keychain }, `exit ${exit}`);
    assert.deepEqual(calls(), [["find-generic-password", "-s", "claude-oauth-token", "-a", "someone"]]);
  }
  delete process.env.FAKE_SECURITY_ATTR_EXIT;
  reset();
  assert.deepEqual(await cli.cliInfo({ platform: "linux", user: "u" }), { version: "9.9.9 (Claude Code)", loggedIn: null, keychain: false });
  assert.equal(calls().length, 0);
});

test("cliInfo without a working claude: nothing known, no Keychain lookup", { skip: !POSIX }, async () => {
  const bin = path.join(tmp, "broken-bin");
  fs.mkdirSync(bin, { recursive: true });
  writeFakeCli(bin, "claude", "process.exit(1);\n");
  const saved = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${saved}`;
  reset();
  try {
    assert.deepEqual(await cli.cliInfo({ platform: "darwin", user: "u" }), { version: null, loggedIn: null, keychain: null });
  } finally {
    process.env.PATH = saved;
  }
  assert.equal(calls().length, 0);
});

test("launchEnv: a helper killed by a signal is an interruption, not a timeout", { skip: !POSIX }, () => {
  fs.writeFileSync(tokenFile, "tok");
  process.env.FAKE_SECURITY_SIGNAL = "SIGTERM";
  try {
    assert.throws(() => cli.launchEnv({}, { platform: "darwin", user: "u" }), /\(interrupted by SIGTERM\)$/);
  } finally {
    delete process.env.FAKE_SECURITY_SIGNAL;
  }
});
