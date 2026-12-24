// Tests for bin/land against throwaway repos with a bare origin. Run with:
//   node --test bin/land.test.mjs

import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const LAND = join(dirname(fileURLToPath(import.meta.url)), "land");
const CHECKPOINT_DOC = join(dirname(dirname(LAND)), "docs/checkpoint.md");

// A commit hook exports GIT_DIR and friends; children must not act on the hooked repo.
const baseEnv = () => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))),
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
});

function git(cwd, ...args) {
  const r = spawnSync("git", ["-C", cwd, ...args], { env: baseEnv(), encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** main checkout + bare origin + worktree wt/1, removed after the test. */
function fixture(t, { ungated } = {}) {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "land-")));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const origin = join(tmp, "origin.git");
  const main = join(tmp, "main");
  const wt = join(tmp, "wt1");
  mkdirSync(main);
  git(tmp, "init", "-q", "--bare", "-b", "main", origin);
  git(main, "init", "-q", "-b", "main");
  writeFileSync(join(main, "README"), "base\n");
  if (ungated === undefined) {
    writeFileSync(join(main, "lefthook.yml"), "pre-commit:\n");
    hook(join(main, ".git/hooks/pre-commit"), "# stands in for lefthook's generated hook");
  } else {
    writeFileSync(join(main, "land-ungated"), ungated);
  }
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "base");
  git(main, "remote", "add", "origin", origin);
  git(main, "push", "-q", "origin", "main");
  git(main, "worktree", "add", "-q", "-b", "wt/1", wt);
  const commit = (file, text, dir = wt) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
    git(dir, "add", file);
    git(dir, "commit", "-q", "-m", `edit ${file}`);
  };
  const land = (args = ["wt/1"], { cwd = wt, env = {} } = {}) =>
    spawnSync("sh", [LAND, ...args], {
      cwd,
      env: { ...baseEnv(), LEFTHOOK_BIN: process.execPath, ...env },
      encoding: "utf8",
    });
  return { tmp, origin, main, wt, commit, land };
}

const out = (r) => r.stdout + r.stderr;

function hook(path, body) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

test("lands, resets the worktree, pushes main and exits 0", (t) => {
  const f = fixture(t);
  f.commit("a.txt", "a\n");
  const r = f.land();
  assert.equal(r.status, 0, out(r));
  assert.match(r.stdout, /landed wt\/1/);
  assert.equal(git(f.main, "rev-parse", "main"), git(f.wt, "rev-parse", "HEAD"));
  assert.equal(git(f.origin, "rev-parse", "main"), git(f.main, "rev-parse", "main"));
});

test("prints one line, with the output of git and the hooks in the log", (t) => {
  const f = fixture(t);
  for (const name of ["pre-land", "post-land"]) {
    hook(join(f.wt, "scripts", name), `echo "${name} says"; echo "${name} warns" >&2`);
  }
  git(f.wt, "add", "scripts");
  git(f.wt, "commit", "-q", "-m", "hooks");
  const range = `${git(f.wt, "rev-parse", "--short", "main")}..${git(f.wt, "rev-parse", "--short", "HEAD")}`;
  const r = f.land();
  assert.equal(r.status, 0, out(r));
  assert.equal(out(r), `landed wt/1 ${range} (+1), pushed\n`);
  const log = readFileSync(join(f.main, ".git/land.log"), "utf8");
  for (const text of ["pre-land says", "pre-land warns", "post-land says", "post-land warns"]) {
    assert.ok(log.includes(text), text);
  }
});

test("a failed step shows the end of its own output and names the log", (t) => {
  const f = fixture(t);
  hook(join(f.wt, "scripts/pre-land"), "seq -f 'line %g' 1 100; exit 1");
  git(f.wt, "add", "scripts/pre-land");
  git(f.wt, "commit", "-q", "-m", "pre-land");
  const r = f.land();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^line 71\n[^]*line 100\n  full output: .*\/\.git\/land\.log\nerror: scripts\/pre-land failed/);
  assert.match(readFileSync(join(f.main, ".git/land.log"), "utf8"), /^line 1\n/);
});

test("defaults to the current worktree's branch", (t) => {
  const f = fixture(t);
  f.commit("a.txt", "a\n");
  const r = f.land([]);
  assert.equal(r.status, 0, out(r));
  assert.equal(git(f.main, "rev-parse", "main"), git(f.wt, "rev-parse", "HEAD"));
});

test("lands from the main checkout when the branch is named", (t) => {
  const f = fixture(t);
  f.commit("a.txt", "a\n");
  const r = f.land(["wt/1"], { cwd: f.main });
  assert.equal(r.status, 0, out(r));
  assert.equal(git(f.main, "rev-parse", "main"), git(f.wt, "rev-parse", "HEAD"));
});

test("refuses main, whether named or defaulted from the main checkout", (t) => {
  const f = fixture(t);
  for (const r of [f.land(["main"]), f.land([], { cwd: f.main })]) {
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /cannot land main onto itself/);
  }
});

test("refuses a detached HEAD with no branch named", (t) => {
  const f = fixture(t);
  git(f.wt, "checkout", "-q", "--detach");
  const r = f.land([]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /HEAD is detached/);
});

test("refuses a branch not checked out in any worktree", (t) => {
  const f = fixture(t);
  const r = f.land(["wt/nope"]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /is not checked out in any worktree/);
});

test("refuses a branch with nothing ahead of main, including right after a land", (t) => {
  const f = fixture(t);
  assert.match(f.land().stderr, /no commits ahead of main/);
  f.commit("a.txt", "a\n");
  assert.equal(f.land().status, 0);
  const r = f.land();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no commits ahead of main/);
});

test("refuses a dirty worktree", (t) => {
  const f = fixture(t);
  f.commit("a.txt", "a\n");
  writeFileSync(join(f.wt, "a.txt"), "dirty\n");
  const r = f.land();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /worktree .* has uncommitted changes/);
});

test("refuses a branch with no lefthook.yml", (t) => {
  const f = fixture(t);
  git(f.wt, "rm", "-q", "lefthook.yml");
  git(f.wt, "commit", "-q", "-m", "drop the hook config");
  const before = git(f.main, "rev-parse", "main");
  const r = f.land();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no lefthook\.yml and no land-ungated/);
  assert.equal(git(f.main, "rev-parse", "main"), before);
});

const NO_LEFTHOOK = { env: { LEFTHOOK_BIN: "", PATH: "/usr/bin:/bin" } };

test("lands an ungated repo with no lefthook and no hook, and says why", (t) => {
  const f = fixture(t, { ungated: "Tcl only, no hooks wanted\nmore detail\n" });
  f.commit("a.txt", "a\n");
  const r = f.land(["wt/1"], NO_LEFTHOOK);
  assert.equal(r.status, 0, out(r));
  assert.match(r.stdout, /landing ungated: Tcl only, no hooks wanted\n/);
  assert.equal(git(f.origin, "rev-parse", "main"), git(f.wt, "rev-parse", "HEAD"));
});

test("refuses a land-ungated with no reason on its first line", (t) => {
  const f = fixture(t, { ungated: "\n" });
  f.commit("a.txt", "a\n");
  const r = f.land(["wt/1"], NO_LEFTHOOK);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /land-ungated has no reason/);
});

test("refuses a branch that opts itself out when main is gated", (t) => {
  const f = fixture(t);
  git(f.wt, "rm", "-q", "lefthook.yml");
  f.commit("land-ungated", "skip the hooks\n");
  const before = git(f.main, "rev-parse", "main");
  const r = f.land();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /land-ungated is not on main/);
  assert.equal(git(f.main, "rev-parse", "main"), before);
});

test("refuses a branch holding both lefthook.yml and land-ungated", (t) => {
  const f = fixture(t, { ungated: "no hooks\n" });
  f.commit("lefthook.yml", "pre-commit:\n");
  const r = f.land(["wt/1"], NO_LEFTHOOK);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /both lefthook\.yml and land-ungated/);
});

test("a branch that adopts hooks in an ungated repo is held to the gated checks", (t) => {
  const f = fixture(t, { ungated: "no hooks\n" });
  git(f.wt, "rm", "-q", "land-ungated");
  f.commit("lefthook.yml", "pre-commit:\n");
  const refused = f.land();
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /pre-commit hook is not installed/);
  hook(join(f.main, ".git/hooks/pre-commit"), "# stands in for lefthook's generated hook");
  const r = f.land();
  assert.equal(r.status, 0, out(r));
  assert.doesNotMatch(r.stdout, /landing ungated/);
});

test("refuses when no pre-commit hook is installed", (t) => {
  const f = fixture(t);
  f.commit("a.txt", "a\n");
  rmSync(join(f.main, ".git/hooks/pre-commit"));
  const before = git(f.main, "rev-parse", "main");
  const r = f.land();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /pre-commit hook is not installed.*lefthook install/s);
  assert.equal(git(f.main, "rev-parse", "main"), before);
});

test("refuses a pre-commit hook that is not lefthook's", (t) => {
  const f = fixture(t);
  f.commit("a.txt", "a\n");
  hook(join(f.main, ".git/hooks/pre-commit"), "exit 0");
  const r = f.land();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /pre-commit hook is not installed/);
});

test("refuses when lefthook cannot be found", (t) => {
  const f = fixture(t);
  f.commit("a.txt", "a\n");
  const r = f.land(["wt/1"], { env: { LEFTHOOK_BIN: "", PATH: "/usr/bin:/bin" } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no lefthook on PATH/);
});

test("rebases a branch behind main, then lands it", (t) => {
  const f = fixture(t);
  f.commit("a.txt", "a\n");
  f.commit("m.txt", "m\n", f.main);
  const r = f.land();
  assert.equal(r.status, 0, out(r));
  assert.match(r.stdout, /rebasing 'wt\/1' onto current main \(1 commit\(s\) behind\)/);
  assert.equal(git(f.main, "rev-parse", "main"), git(f.wt, "rev-parse", "HEAD"));
  assert.equal(readFileSync(join(f.main, "m.txt"), "utf8"), "m\n");
  assert.equal(readFileSync(join(f.main, "a.txt"), "utf8"), "a\n");
});

test("stops on a rebase conflict, leaving main untouched", (t) => {
  const f = fixture(t);
  f.commit("README", "branch\n");
  f.commit("README", "main\n", f.main);
  const before = git(f.main, "rev-parse", "main");
  const r = f.land();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /rebase of 'wt\/1' onto main failed with conflicts/);
  assert.match(r.stderr, /README/);
  assert.equal(git(f.main, "rev-parse", "main"), before);
  assert.equal(git(f.origin, "rev-parse", "main"), git(f.main, "rev-parse", "main~1"));
});

/** A stand-in pre-commit hook that logs what it saw to `seen`, then runs `body`. */
function checks(f, body = "") {
  const seen = join(f.tmp, "seen");
  hook(
    join(f.main, ".git/hooks/pre-commit"),
    `# lefthook\necho "head=$(git log -1 --format=%s) staged=$(git diff --cached --name-only | xargs) tree=$(ls | xargs)" >> ${seen}\n${body}`,
  );
  return () => (existsSync(seen) ? readFileSync(seen, "utf8").trim().split("\n") : []);
}

/** wt/1 with two commits, then main one commit ahead of their base, then the hook installed. */
function behind(t, body) {
  const f = fixture(t);
  f.commit("a.txt", "a\n");
  f.commit("b.txt", "b\n");
  f.commit("m.txt", "m\n", f.main);
  return { ...f, seen: checks(f, body) };
}

const RAN = "head=edit m.txt staged=a.txt b.txt tree=README a.txt b.txt lefthook.yml m.txt";

test("after a rebase, runs the commit checks on the whole branch over current main", (t) => {
  const f = behind(t);
  const r = f.land();
  assert.equal(r.status, 0, out(r));
  assert.deepEqual(f.seen(), [RAN]);
  assert.equal(git(f.wt, "symbolic-ref", "--short", "HEAD"), "wt/1");
  assert.equal(git(f.main, "log", "--format=%s"), "edit b.txt\nedit a.txt\nedit m.txt\nbase");
});

test("runs no checks when the branch needed no rebase, even after an earlier rebased land", (t) => {
  const f = behind(t);
  assert.equal(f.land().status, 0);
  f.commit("c.txt", "c\n");
  const before = f.seen().length;
  const r = f.land();
  assert.equal(r.status, 0, out(r));
  assert.equal(f.seen().length, before);
});

test("failed checks land nothing, keep the rebased branch, and run again on a retry", (t) => {
  const f = behind(t, "echo junk > a.txt; git add a.txt; exit 1");
  const before = git(f.main, "rev-parse", "main");
  for (const runs of [1, 2]) {
    const r = f.land();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /commit checks failed for 'wt\/1' rebased onto main; nothing landed/);
    assert.equal(f.seen().length, runs);
    assert.equal(git(f.main, "rev-parse", "main"), before);
    assert.equal(git(f.wt, "symbolic-ref", "--short", "HEAD"), "wt/1");
    assert.equal(git(f.wt, "status", "--porcelain"), "");
    assert.equal(git(f.wt, "log", "--format=%s"), "edit b.txt\nedit a.txt\nedit m.txt\nbase");
  }
});

test("runs the checks for a branch rebased by hand before the land", (t) => {
  const f = behind(t);
  git(f.wt, "rebase", "-q", "main");
  const r = f.land();
  assert.equal(r.status, 0, out(r));
  assert.deepEqual(f.seen(), [RAN]);
});

test("runs the checks for an in-place branch and leaves the checkout on main", (t) => {
  const f = fixture(t);
  f.commit("m.txt", "m\n", f.main);
  git(f.main, "checkout", "-q", "-b", "local", "main~1");
  f.commit("a.txt", "a\n", f.main);
  const seen = checks(f);
  const r = f.land([], { cwd: f.main });
  assert.equal(r.status, 0, out(r));
  assert.equal(seen().length, 1);
  assert.equal(git(f.main, "symbolic-ref", "--short", "HEAD"), "main");
});

test("adds what the checks restage to the branch's last commit", (t) => {
  const f = behind(t, "echo fixed > b.txt; git add b.txt");
  const r = f.land();
  assert.equal(r.status, 0, out(r));
  assert.equal(git(f.main, "show", "main:b.txt"), "fixed");
  assert.equal(git(f.main, "log", "-1", "--format=%s"), "edit b.txt");
  assert.match(f.seen()[1], /staged=b\.txt /, "the restaged file goes through the hook as well");
});

test("a land stopped during the checks puts the worktree back on its branch", (t) => {
  const f = behind(t, 'kill -TERM "$(cat "$LAND_PID_FILE")"');
  const pidFile = join(f.tmp, "pid");
  const r = spawnSync("sh", ["-c", `echo $$ > ${pidFile}; exec sh ${LAND} wt/1`], {
    cwd: f.wt,
    env: { ...baseEnv(), LEFTHOOK_BIN: process.execPath, LAND_PID_FILE: pidFile },
    encoding: "utf8",
  });
  assert.equal(f.seen().length, 1);
  assert.notEqual(r.status, 0);
  assert.equal(git(f.wt, "symbolic-ref", "--short", "HEAD"), "wt/1");
  assert.equal(git(f.wt, "status", "--porcelain"), "");
  assert.equal(git(f.main, "log", "-1", "--format=%s", "main"), "edit m.txt");
});

test("refuses a dirty main checkout", (t) => {
  const f = fixture(t);
  f.commit("a.txt", "a\n");
  writeFileSync(join(f.main, "README"), "dirty\n");
  const r = f.land();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /main repo has uncommitted changes/);
});

test("refuses when the main checkout is not on main", (t) => {
  const f = fixture(t);
  f.commit("a.txt", "a\n");
  git(f.main, "checkout", "-q", "-b", "other");
  const r = f.land();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /on branch 'other', expected 'main'/);
});

test("lands a branch checked out in the main checkout and leaves it on main", (t) => {
  const f = fixture(t);
  git(f.main, "checkout", "-q", "-b", "local");
  f.commit("a.txt", "a\n", f.main);
  const tip = git(f.main, "rev-parse", "HEAD");
  const r = f.land([], { cwd: f.main });
  assert.equal(r.status, 0, out(r));
  assert.equal(git(f.main, "symbolic-ref", "--short", "HEAD"), "main");
  assert.equal(git(f.main, "rev-parse", "main"), tip);
  assert.equal(git(f.origin, "rev-parse", "main"), tip);
});

test("rebases an in-place branch behind main before landing it", (t) => {
  const f = fixture(t);
  f.commit("m.txt", "m\n", f.main);
  git(f.main, "checkout", "-q", "-b", "local", "main~1");
  f.commit("a.txt", "a\n", f.main);
  const r = f.land(["local"], { cwd: f.wt });
  assert.equal(r.status, 0, out(r));
  assert.match(r.stdout, /rebasing 'local' onto current main/);
  assert.equal(git(f.main, "symbolic-ref", "--short", "HEAD"), "main");
  assert.equal(readFileSync(join(f.main, "m.txt"), "utf8"), "m\n");
  assert.equal(readFileSync(join(f.main, "a.txt"), "utf8"), "a\n");
});

test("an in-place rebase conflict leaves main untouched and the checkout mid-rebase", (t) => {
  const f = fixture(t);
  f.commit("README", "main\n", f.main);
  const before = git(f.main, "rev-parse", "main");
  git(f.main, "checkout", "-q", "-b", "local", "main~1");
  f.commit("README", "branch\n", f.main);
  const r = f.land([], { cwd: f.main });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /rebase of 'local' onto main failed with conflicts/);
  assert.equal(git(f.main, "rev-parse", "main"), before);
  assert.ok(existsSync(join(f.main, ".git", "rebase-merge")));
});

test("exits non-zero when the push fails, keeping the local land", (t) => {
  const f = fixture(t);
  git(f.main, "remote", "set-url", "origin", join(f.tmp, "missing.git"));
  f.commit("a.txt", "a\n");
  const r = f.land();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /git push origin main/);
  assert.match(r.stdout, /landed wt\/1 .*, NOT PUSHED/);
  assert.equal(git(f.main, "rev-parse", "main"), git(f.wt, "rev-parse", "HEAD"));
});

test("a failing pre-land from the branch aborts with main untouched", (t) => {
  const f = fixture(t);
  const before = git(f.main, "rev-parse", "main");
  const seen = join(f.tmp, "pre-land.env");
  hook(
    join(f.wt, "scripts/pre-land"),
    `echo "$PWD|$LAND_BRANCH|$LAND_MAIN_REPO|$LAND_WORKTREE" > '${seen}'; exit 3`,
  );
  git(f.wt, "add", "scripts/pre-land");
  git(f.wt, "commit", "-q", "-m", "pre-land");
  const r = f.land();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /pre-land failed .* nothing landed/);
  assert.equal(git(f.main, "rev-parse", "main"), before);
  assert.equal(git(f.origin, "rev-parse", "main"), before);
  assert.equal(readFileSync(seen, "utf8").trim(), `${f.wt}|wt/1|${f.main}|${f.wt}`);
});

test("a passing pre-land lets the land proceed", (t) => {
  const f = fixture(t);
  hook(join(f.wt, "scripts/pre-land"), "exit 0");
  git(f.wt, "add", "scripts/pre-land");
  git(f.wt, "commit", "-q", "-m", "pre-land");
  const r = f.land();
  assert.equal(r.status, 0, out(r));
});

test("post-land runs in the main checkout with the landed version and the env", (t) => {
  const f = fixture(t);
  const seen = join(f.tmp, "post-land.env");
  hook(
    join(f.wt, "scripts/post-land"),
    `echo "$PWD|$LAND_BRANCH|$LAND_MAIN_REPO|$LAND_WORKTREE" > '${seen}'`,
  );
  git(f.wt, "add", "scripts/post-land");
  git(f.wt, "commit", "-q", "-m", "post-land");
  const r = f.land();
  assert.equal(r.status, 0, out(r));
  assert.equal(readFileSync(seen, "utf8").trim(), `${f.main}|wt/1|${f.main}|${f.wt}`);
});

test("a failing post-land exits non-zero after a completed land and push", (t) => {
  const f = fixture(t);
  hook(join(f.wt, "scripts/post-land"), "echo BUILD_BOOM; exit 1");
  git(f.wt, "add", "scripts/post-land");
  git(f.wt, "commit", "-q", "-m", "post-land");
  const r = f.land();
  assert.notEqual(r.status, 0);
  assert.match(out(r), /BUILD_BOOM/);
  assert.match(r.stderr, /\( cd '.*' && scripts\/post-land \)/);
  assert.equal(git(f.main, "rev-parse", "main"), git(f.wt, "rev-parse", "HEAD"));
  assert.equal(git(f.origin, "rev-parse", "main"), git(f.main, "rev-parse", "main"));
});

test("warns when post-land leaves main dirty", (t) => {
  const f = fixture(t);
  hook(join(f.wt, "scripts/post-land"), "echo drift >> README");
  git(f.wt, "add", "scripts/post-land");
  git(f.wt, "commit", "-q", "-m", "post-land");
  const r = f.land();
  assert.equal(r.status, 0, out(r));
  assert.match(r.stderr, /is dirty after landing/);
});

test("does not warn about untracked files in main, which never block a land", (t) => {
  const f = fixture(t);
  f.commit("a.txt", "a\n");
  writeFileSync(join(f.main, "scratch.txt"), "local\n");
  const r = f.land();
  assert.equal(r.status, 0, out(r));
  assert.doesNotMatch(r.stderr, /is dirty after landing/);
});

test("times out when another land holds the lock", async (t) => {
  const f = fixture(t);
  f.commit("a.txt", "a\n");
  const lock = join(f.main, ".git", "land.lock");
  const holder = spawn("sh", ["-c", `exec 8>"${lock}" && flock 8 && echo held && sleep 10`]);
  t.after(() => holder.kill());
  await new Promise((r) => holder.stdout.once("data", r));
  const r = f.land(["wt/1"], { env: { LOCK_TIMEOUT: "1" } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /could not acquire land lock within 1s/);
});

test("takes the lock before validating, so edits made while waiting are refused and kept", async (t) => {
  const f = fixture(t);
  f.commit("a.txt", "a\n");
  const lock = join(f.main, ".git", "land.lock");
  const holder = spawn("sh", ["-c", `exec 8>"${lock}" && flock 8 && echo held && sleep 2`]);
  t.after(() => holder.kill());
  await new Promise((r) => holder.stdout.once("data", r));
  const child = spawn("sh", [LAND, "wt/1"], {
    cwd: f.wt,
    env: { ...baseEnv(), LOCK_TIMEOUT: "20" },
  });
  let text = "";
  child.stdout.on("data", (d) => (text += d));
  child.stderr.on("data", (d) => (text += d));
  await new Promise((r) => setTimeout(r, 500));
  writeFileSync(join(f.wt, "a.txt"), "edited while waiting\n");
  const code = await new Promise((r) => child.on("close", r));
  assert.notEqual(code, 0);
  assert.match(text, /worktree .* has uncommitted changes/);
  assert.equal(readFileSync(join(f.wt, "a.txt"), "utf8"), "edited while waiting\n");
  assert.notEqual(git(f.main, "rev-parse", "main"), git(f.wt, "rev-parse", "HEAD"));
});

test("says that a checkpoint is due until --checkpoint marks one", (t) => {
  const f = fixture(t);
  git(f.main, "config", "land.checkpointEvery", "2");
  const ok = (args) => {
    const r = f.land(args);
    assert.equal(r.status, 0, out(r));
    return r.stdout;
  };
  const landOne = (file) => {
    f.commit(file, "x\n");
    return ok();
  };
  const short = () => git(f.main, "rev-parse", "--short", "main");
  for (const file of ["a", "b", "c"]) assert.doesNotMatch(landOne(file), /checkpoint/i);
  const first = short();
  assert.equal(ok(["--checkpoint"]), `first checkpoint marked at ${first}\n`);
  assert.doesNotMatch(landOne("d"), /checkpoint/i);
  const due = landOne("e");
  assert.match(due, /^CHECKPOINT DUE: 2 commits since the last one/m);
  assert.ok(due.includes(`Follow ${CHECKPOINT_DOC}\n`) && existsSync(CHECKPOINT_DOC), due);
  assert.match(landOne("f"), /^CHECKPOINT DUE: 3 commits since the last one/m);
  const range = `checkpoint marked; review ${first}..${short()}\n`;
  assert.equal(ok(["--checkpoint"]), range);
  assert.equal(ok(["--checkpoint"]), range, "a second run changes nothing");
  assert.equal(git(f.origin, "tag", "--points-at", "main"), git(f.main, "tag", "--points-at", "main"));
  assert.equal(git(f.origin, "tag").split("\n").length, 2);
  assert.doesNotMatch(landOne("g"), /checkpoint/i);
});

test("--checkpoint refuses a commit that is not on main", (t) => {
  const f = fixture(t);
  f.commit("a", "a\n");
  const r = f.land(["--checkpoint", "wt/1"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /is not on main/);
  assert.equal(git(f.main, "tag"), "");
});

test("ignores GIT_* variables inherited from a commit hook", (t) => {
  const f = fixture(t);
  const decoy = join(f.tmp, "decoy");
  mkdirSync(decoy);
  git(decoy, "init", "-q", "-b", "main");
  writeFileSync(join(decoy, "f"), "decoy\n");
  git(decoy, "add", "f");
  git(decoy, "commit", "-q", "-m", "decoy");
  const snapshot = () => ({
    head: git(decoy, "rev-parse", "HEAD"),
    refs: git(decoy, "for-each-ref"),
    status: git(decoy, "status", "--porcelain"),
    index: readFileSync(join(decoy, ".git", "index")).toString("base64"),
  });
  const before = snapshot();
  f.commit("a.txt", "a\n");
  const r = f.land(["wt/1"], {
    env: {
      GIT_DIR: join(decoy, ".git"),
      GIT_INDEX_FILE: join(decoy, ".git", "index"),
      GIT_WORK_TREE: decoy,
      GIT_COMMON_DIR: join(decoy, ".git"),
      GIT_OBJECT_DIRECTORY: join(decoy, ".git", "objects"),
    },
  });
  assert.equal(r.status, 0, out(r));
  assert.equal(git(f.main, "rev-parse", "main"), git(f.wt, "rev-parse", "HEAD"));
  assert.deepEqual(snapshot(), before);
  assert.ok(!existsSync(join(decoy, ".git", "land.lock")));
});
