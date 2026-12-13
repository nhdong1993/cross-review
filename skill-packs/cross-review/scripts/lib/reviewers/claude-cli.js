// Claude CLI with the account the terminal `claude` uses: the OAuth token kept in the macOS
// Keychain (item "claude-oauth-token", account = the OS user), the way a shell profile exports
// CLAUDE_CODE_OAUTH_TOKEN. Everything else is the `claude` reviewer's: command line, event log,
// process identity, models. A process started by the Claude Code app has no such token, so the
// `claude` reviewer runs on the app's /login; this one never falls back to it.

import { execFile, execFileSync } from "node:child_process";
import os from "node:os";
import { debuglog } from "node:util";

import { resolveSpawn } from "../command.js";

export * from "./claude.js";

export const name = "claude-cli";
export const label = "Claude CLI";

// shortcut: item Keychain cố định claude-oauth-token, thêm setting khi có người lưu token dưới tên khác.
export const KEYCHAIN_SERVICE = "claude-oauth-token";

// Variables that would make Claude authenticate some other way than the OAuth token (a key, a
// gateway, a cloud provider, or bare mode, which skips the token). A terminal profile that exports
// the token unsets the first three; the rest come from the environment of whoever started the runner.
export const CONFLICTING_ENV = [
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_SIMPLE",
  "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_ANTHROPIC_AWS", "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD", "CLAUDE_CODE_USE_MANTLE",
];

/**
 * The reviewer's environment: env with the Keychain token and without CONFLICTING_ENV (env itself
 * is not changed). Throws when the token cannot be read; the message never carries the helper's
 * output, which is captured, not passed on.
 */
export function launchEnv(env, { platform = process.platform, user = os.userInfo().username } = {}) {
  const what = `Claude CLI reviewer: cannot read Keychain item "${KEYCHAIN_SERVICE}" for ${user}`;
  if (platform !== "darwin") throw new Error(`${what} (the Keychain is macOS only; use reviewer "claude" here)`);
  // NODE_DEBUG=child_process makes this process print every spawn's environment to stderr, token included
  if (debuglog("child_process").enabled) throw new Error(`${what} (refused: NODE_DEBUG=child_process would print the token)`);
  let token;
  try {
    token = execFileSync("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", user, "-w"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10000,
    }).trim();
  } catch (e) {
    const why = e.code === "ETIMEDOUT" ? "timed out" : e.signal ? `interrupted by ${e.signal}` : typeof e.status === "number" ? `security exit ${e.status}` : e.code || "failed";
    throw new Error(`${what} (${why})`);
  }
  if (!token) throw new Error(`${what} (empty)`);
  const out = { ...env, CLAUDE_CODE_OAUTH_TOKEN: token };
  for (const k of CONFLICTING_ENV) delete out[k];
  return out;
}

function run(cmd, args) {
  return new Promise(resolve => {
    const r = resolveSpawn(cmd, args);
    execFile(r.cmd, r.args, { encoding: "utf8", timeout: 5000 }, (err, stdout) =>
      resolve({ ok: !err, status: err ? (typeof err.code === "number" ? err.code : null) : 0, stdout: stdout || "" }));
  });
}

/**
 * `claude --version`, and whether the Keychain item exists: true, false (security exit 44, not
 * found) or null (any other failure). Reads the item's attributes only, never the token, so it
 * signs in nothing; loggedIn stays null.
 */
export async function cliInfo({ platform = process.platform, user = os.userInfo().username } = {}) {
  const version = await run("claude", ["--version"]);
  if (!version.ok) return { version: null, loggedIn: null, keychain: null };
  let keychain = false;
  if (platform === "darwin") {
    const item = await run("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", user]);
    keychain = item.ok ? true : item.status === 44 ? false : null;
  }
  return { version: version.stdout.trim() || null, loggedIn: null, keychain };
}
