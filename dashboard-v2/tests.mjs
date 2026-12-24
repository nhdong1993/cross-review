// How many tests ran: in one review, from the reviewer's commands, and on the whole machine, from the test queue.

import { readTests } from "../skill-packs/cross-review/scripts/lib/dashboard/test-slot.js";

/**
 * The simple commands of a shell text, each as its words, quotes taken off: what `$(…)` runs is one of its own, and comments,
 * redirections and here-documents are none. Enough of the grammar to tell what is run from what is only written down.
 */
export function shellCommands(text) {
  const src = String(text ?? ""), out = [];
  let i = 0;
  /** Past an arithmetic `((…))`: its `<<` and names run nothing. */
  const sums = () => { let depth = 0; do { if (src[i] === "(") depth++; else if (src[i] === ")") depth--; i++; } while (depth && i < src.length); };
  /** Up to the closing `end`, or the end of the text. */
  function list(end) {
    let words = [], word = null, skip = false; // skip: the next word is a redirection's file
    const docs = []; // here-documents that start at the next line: [end word, tabs may lead it]
    let doc = null;
    const add = s => { word = (word ?? "") + s; };
    const endWord = () => {
      if (word === null) return;
      if (doc) { docs.push([word, doc === "<<-"]); doc = null; }
      else if (skip) skip = false;
      else words.push(word);
      word = null;
    };
    const endCommand = () => { endWord(); if (words.length) out.push(words); words = []; skip = false; };
    while (i < src.length) {
      const c = src[i];
      if (c === end) { i++; endCommand(); return; }
      if (c === "\\") { if (src[i + 1] !== "\n") add(src[i + 1] ?? ""); i += 2; }
      else if (c === "'") { const to = src.indexOf("'", i + 1), stop = to < 0 ? src.length : to; add(src.slice(i + 1, stop)); i = stop + 1; }
      else if (c === '"') {
        i++; add("");
        while (i < src.length && src[i] !== '"') {
          if (src[i] === "\\" && /["\\$`\n]/.test(src[i + 1] ?? "")) { if (src[i + 1] !== "\n") add(src[i + 1]); i += 2; }
          else if (src.startsWith("$((", i)) { i++; sums(); add("$((…))"); }
          else if (src.startsWith("$(", i)) { i += 2; list(")"); add("$(…)"); }
          else if (src[i] === "`") { i++; list("`"); add("$(…)"); }
          else add(src[i++]);
        }
        i++;
      }
      else if (src.startsWith("$((", i) || (word === null && src.startsWith("((", i))) { if (c === "$") i++; sums(); add("$((…))"); }
      else if (src.startsWith("$(", i) || /^[<>]\(/.test(src.slice(i, i + 2))) { i += 2; list(")"); add("$(…)"); }
      else if (c === "`") { i++; list("`"); add("$(…)"); }
      else if (c === "#" && word === null) while (i < src.length && src[i] !== "\n") i++;
      else if (c === "<" || c === ">" || (c === "&" && src[i + 1] === ">")) {
        if (/^\d+$/.test(word ?? "")) word = null; // the 2 of 2>
        endWord();
        const op = /^(?:<<<|<<-?|&>>?|[<>]&|>>|>\||<>|[<>])/.exec(src.slice(i, i + 3))[0];
        i += op.length;
        if (op === "<<" || op === "<<-") doc = op; else skip = true;
      }
      else if (c === "(") { // a group; or a list of words, which is only written down
        const written = /=$/.test(word ?? "") ? out.length : null;
        if (written === null) endCommand();
        i++; list(")");
        if (written !== null) { out.length = written; add("(…)"); }
      }
      else if (/[;&|)\n]/.test(c)) {
        endCommand(); i++;
        if (c === "\n") for (const [word, tabs] of docs.splice(0)) {
          for (let line = null; line !== word && i < src.length;) {
            const to = src.indexOf("\n", i), stop = to < 0 ? src.length : to;
            line = src.slice(i, stop); if (tabs) line = line.replace(/^\t+/, "");
            i = stop + 1;
          }
        }
      }
      else if (/\s/.test(c)) { endWord(); i++; }
      else { add(c); i++; }
    }
    endCommand();
  }
  while (i < src.length) list(null);
  return out;
}

const HELP = ["-h", "--help", "-help", "--version"];
const ext = /\.(?:[mc]?[jt]s|py|sh)$/;
/** The first word from `at` that is no option; `valued` options take the next word with them. */
const operand = (w, at, valued = "") => { while (at < w.length && /^-./.test(w[at]) && w[at] !== "--") at += valued.split(" ").includes(w[at]) ? 2 : 1; return w[at] === "--" ? at + 1 : at; };
/** A runner's own options, without their values, and its operands: what follows `--` is for the tests. */
function own(args, valued = "", stop = ["--"]) {
  const takes = valued.split(" "), options = [], operands = [];
  for (let i = 0; i < args.length && !stop.includes(args[i]); i++) {
    if (!/^-./.test(args[i])) { operands.push(args[i]); continue; }
    const name = args[i].split("=")[0];
    options.push(name);
    if (name === args[i] && takes.includes(name)) i++;
  }
  return { options, operands };
}
const has = (options, ...names) => options.some(o => names.includes(o) || HELP.includes(o));

// Each runner by its own help: `valued`, options that take the next word (their value is no option and no operand); `none`, options
// that list, compile or explain tests and run none; `when`, what its operands must say.
const RUNNERS = {
  vitest: { valued: "-r --root -c --config -t --testNamePattern --dir --project --reporter --outputFile --environment --pool --maxWorkers --minWorkers --shard --mode --testTimeout --hookTimeout --retry --bail --exclude", none: ["-v"], when: ([a]) => !["list", "init", "bench"].includes(a) },
  jest: { valued: "-t --testNamePattern -c --config --rootDir -w --maxWorkers --testPathPattern --testPathPatterns --selectProjects --shard --reporters --testTimeout", none: ["-v", "--listTests", "--showConfig", "--init", "--clearCache"] },
  mocha: { valued: "-g --grep -f --fgrep -r --require -t --timeout -R --reporter --config --spec -u --ui -j --jobs", none: ["-V", "--list-files", "--dry-run"] },
  pytest: { valued: "-k -m -c -p -o -n -W -r --rootdir --maxfail --tb --durations --junitxml --junit-xml --basetemp --ignore --ignore-glob --deselect --confcutdir --override-ini --dist --timeout --log-level --import-mode", none: ["-V", "--collect-only", "--co", "--fixtures", "--markers", "--setup-plan"] },
  unittest: { valued: "-k -s -p -t --start-directory --pattern --top-level-directory", none: [] },
  playwright: { valued: "-c --config -g --grep --grep-invert --project -j --workers --reporter --retries --repeat-each --shard --timeout --global-timeout --max-failures --output --tag --trace", none: ["--list"], when: ([a]) => a === "test" },
  go: { valued: "-C -run -skip -bench -count -timeout -cpu -parallel -p -tags -mod -modfile -overlay -coverprofile -covermode -coverpkg -exec -o -ldflags -gcflags -asmflags -vet -shuffle -fuzz -fuzztime -fuzzminimizetime -benchtime -outputdir -cpuprofile -memprofile -blockprofile -mutexprofile -trace -toolexec -pkgdir -installsuffix", none: ["-c", "-n", "-list"], stop: ["-args"], when: ([a]) => a === "test" },
  cargo: { valued: "--config --manifest-path --color -C -Z -p --package --test --bench --example --bin -F --features --target --target-dir --exclude -j --jobs --profile --message-format -E --filter-expr --partition --retries --test-threads", none: ["--no-run", "-V"], when: ([a, b]) => ["test", "t"].includes(a) || (a === "nextest" && ["run", "r"].includes(b)) },
  swift: { valued: "--package-path --filter --skip -j --jobs --num-workers -c --configuration --scratch-path --build-path --test-product --xunit-output --triple --sdk -Xswiftc -Xcc -Xlinker", none: ["--list-tests", "-l", "--show-codecov-path"], when: ([a, b]) => a === "test" && !["list", "last"].includes(b) },
};
function runner(name, args) {
  const { valued, none, stop, when = () => true } = RUNNERS[name];
  if (name === "go") args = args.map(a => a.replace(/^--?(?:test\.)?(?=[a-zA-Z])/, "-")); // -run, --run and -test.run are one
  if (name === "cargo") { args = args[0]?.startsWith("+") ? args.slice(1) : args; if (args.includes("--") && has(args.slice(args.indexOf("--")), "--list")) return false; }
  const { options, operands } = own(args, valued, stop);
  return when(operands) && !has(options, ...none);
}
// options of the package managers that take the next word: a `-w` is a workspace's name for npm, and the root for pnpm
const MANAGERS = { npm: "-C --prefix -w --workspace --loglevel", pnpm: "-C --dir -F --filter --filter-prod --reporter --loglevel --workspace-concurrency", yarn: "--cwd", bun: "-c --config --cwd -F --filter" };
const testName = s => /^(?:t|tst|test(?:[:_-].*)?)$/.test(s ?? "");

/** A script that says it is a test, by its folder or its name; what lies in a test folder to help is none. */
const testScript = file => ext.test(file) && !/(?:^|\/)(?:helpers?|fixtures?|support)\//.test(file) && (/(?:^|\/)(?:tests?|__tests__|e2e)\//.test(file) || /(?:^|\/)test[-_.][^/]*$|[-_.]test\.\w+$/.test(file));
function script(file = "", args = []) {
  const name = file.split("/").at(-1).replace(ext, "");
  if (/(?:^|\/)playwright(?:-core)?\/cli\.js$|@playwright\/test\/cli\.js$/.test(file)) return runner("playwright", args);
  if (/(?:^|\/)node_modules\//.test(file)) return Object.hasOwn(RUNNERS, name) && runner(name, args);
  return testScript(file) && !has(own(args).options);
}

/** Whether this command, its wrappers taken off, runs tests. */
function runs([program = "", ...args]) {
  const name = program.split("/").at(-1).replace(/\.(?:cmd|exe)$/, "").replace(/^py\.test$/, "pytest");
  if (Object.hasOwn(RUNNERS, name)) return runner(name, args);
  if (Object.hasOwn(MANAGERS, name)) {
    const valued = MANAGERS[name];
    if (has(own(args, valued).options)) return false;
    let at = operand(args, 0, valued);
    if (name === "yarn" && args[at] === "workspace") at = operand(args, at + 2);
    if (["exec", "x", "dlx"].includes(args[at])) return runs(args.slice(operand(args, at + 1, "-p --package")));
    if (["run", "run-script"].includes(args[at])) at = operand(args, at + 1, valued);
    return testName(args[at]) || (name !== "npm" && at < args.length && runs(args.slice(at)));
  }
  if (["npx", "bunx"].includes(name)) return runs(args.slice(operand(args, 0, "-p --package")));
  if (["uv", "poetry"].includes(name)) return args[operand(args, 0)] === "run" && runs(args.slice(operand(args, args.indexOf("run") + 1, "--with --python -p --group --extra --project --directory")));
  if (name === "node") {
    const at = operand(args, 0, "-r --require --import --loader -C --conditions --env-file --run --test-name-pattern --test-skip-pattern --test-reporter --test-reporter-destination --test-concurrency --test-timeout"), mine = args.slice(0, at), { options } = own(mine);
    if (has(options, "-e", "--eval", "-p", "--print", "-c", "--check", "-v")) return false;
    if (options.includes("--run")) return testName(mine.find(a => a.startsWith("--run=")) ? mine.find(a => a.startsWith("--run=")).slice(6) : mine[mine.indexOf("--run") + 1]);
    return options.includes("--test") || script(args[at], args.slice(at + 1));
  }
  // a variable before `-m` is the Python someone put there
  if (/^python[\d.]*$/.test(name) || (program.startsWith("$") && args.includes("-m"))) {
    const at = operand(args, 0, "-X -W"), module = args.indexOf("-m");
    return module >= 0 && module < at ? runs(args.slice(module + 1)) : !has(own(args.slice(0, at)).options, "-c") && script(args[at], args.slice(at + 1));
  }
  if (["bash", "sh", "zsh"].includes(name)) { const at = operand(args, 0, "-o -O"); return !has(args.slice(0, at), "-n") && script(args[at], args.slice(at + 1)); }
  return /\.sh$/.test(program) && script(program, args);
}

const KEYWORDS = ["if", "then", "elif", "else", "while", "until", "do", "!", "{", "time", "command", "exec", "nohup"];
/** The command without what stands before it: keywords, variables, a time limit, the machine's test queue. */
function bare(w) {
  for (;;) {
    const name = (w[0] ?? "").split("/").at(-1);
    if (KEYWORDS.includes(name) || /^[A-Za-z_]\w*=/.test(w[0] ?? "")) w = w.slice(1);
    else if (name === "env") w = w.slice(operand(w, 1, "-u -C --unset --chdir"));
    else if (name === "timeout") w = w.slice(operand(w, 1, "-k -s") + 1);
    else if (name === "nice") w = w.slice(operand(w, 1, "-n"));
    else if (name === "test-slot" || (/^\$\{?\w+\}?$/.test(w[0] ?? "") && w[1] && !w[1].startsWith("-") && !ext.test(w[1]))) w = w.slice(1);
    else return w;
  }
}

/**
 * The tests in a shell text, each as its command; empty when it has none. A file or a search that only names one is none. Whether the
 * shell came to each of them (`a && b`, `if`) is not to be seen from outside: they count together, as the one command they stand in.
 */
export function testRuns(text) {
  return shellCommands(text).flatMap(words => {
    const w = bare(words), at = operand(w, 1, "-o -O");
    // `sh -c "…"`: the option is the shell's own, not one of a script it is given
    if (/^(?:ba|z)?sh$/.test((w[0] ?? "").split("/").at(-1)) && w.slice(1, at).some(x => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(x))) return testRuns(w[at]);
    return runs(w) ? [w.map(x => (/^[^\s'"|&;()<>]+$/.test(x) ? x : `'${x}'`)).join(" ")] : [];
  });
}

/**
 * The machine's test queue, as the shipped Tests tab reads it: what runs, what waits, what ended lately. null without a
 * queue; `ended` is null when the history cannot be read. What changes at every look (memory, load) is left out.
 */
export function testQueue(read = () => readTests({ step: () => null })) {
  const q = read();
  if (!q?.available) return null;
  const bad = h => Number.isInteger(h.exit) && h.exit !== 0; // an exit nobody recorded is not a failure
  const midnight = new Date().setHours(0, 0, 0, 0) / 1000, ended = Array.isArray(q.history) ? q.history : null, today = (ended || []).filter(h => h.endedAt >= midnight);
  const what = ({ label, repo, worktree }) => ({ label, where: worktree || repo || "" });
  return {
    error: Boolean(q.error),
    runs: q.runs.filter(r => !r.exited).map(r => ({ ...what(r), running: r.state === "running", since: r.runningAt || r.queuedAt })),
    // the history keeps its newest rows only: when all are of today there may have been more
    today: today.length, more: today.length > 0 && today.length === ended.length, failed: today.filter(bad).length,
    ended: ended && ended.map(h => ({ ...what(h), at: h.endedAt, took: h.durS, failed: bad(h) })),
  };
}
