// Fake macOS `security` for tests: appends each call's argv to FAKE_SECURITY_LOG. A password read
// (`find-generic-password ... -w`) prints the content of FAKE_SECURITY_TOKEN_FILE, or exits 44 with a
// secret marker on stderr when that file is missing. An attribute lookup (no -w) exits
// FAKE_SECURITY_ATTR_EXIT (default 0) and refuses (exit 2) any -w or -g, which would read the secret.
// FAKE_SECURITY_HOLD_DIR holds the first password read until a test releases it;
// FAKE_SECURITY_SIGNAL makes a password read kill itself with that signal.
// Tests that start a dashboard without it may still run the real `security` for an attribute
// lookup: that never reads the secret.
import { writeFakeCli } from "./fake-cli.js";

export const SECRET_MARKER = "FAKE-SECURITY-SECRET-MARKER";

export function writeFakeSecurity(binDir) {
  return writeFakeCli(binDir, "security", `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (process.env.FAKE_SECURITY_LOG) fs.appendFileSync(process.env.FAKE_SECURITY_LOG, JSON.stringify(args) + "\\n");
if (args.includes("-w")) {
  // FAKE_SECURITY_HOLD_DIR: the first password read (the one that creates <dir>/held) waits for <dir>/go
  const hold = process.env.FAKE_SECURITY_HOLD_DIR;
  let held = false;
  if (hold) try { fs.mkdirSync(hold + "/held"); held = true; } catch {}
  while (held && !fs.existsSync(hold + "/go")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  if (process.env.FAKE_SECURITY_SIGNAL) process.kill(process.pid, process.env.FAKE_SECURITY_SIGNAL);
  let token;
  try { token = fs.readFileSync(process.env.FAKE_SECURITY_TOKEN_FILE, "utf8"); } catch {}
  if (token === undefined) {
    process.stderr.write("security: SecKeychainSearchCopyNext: ${SECRET_MARKER}\\n");
    process.exit(44);
  }
  process.stdout.write(token + "\\n");
  process.exit(0);
}
if (args.includes("-g")) process.exit(2);
process.stdout.write('keychain: "/fake/login.keychain-db"\\n');
process.exit(Number(process.env.FAKE_SECURITY_ATTR_EXIT || 0));
`);
}
