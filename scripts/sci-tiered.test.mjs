// Run with:
//   node --test scripts/sci-tiered.test.mjs

import "./clear-git-env.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const PROFILE = join(dirname(fileURLToPath(import.meta.url)), "..", "profiles", "sci-tiered.yml");
const skip = spawnSync("lefthook", ["version"]).status !== 0 && "no lefthook on PATH";

/** Stages `files` in a scratch repo and runs the coverage-union job against an `sci` that logs and refuses. */
function coverageUnion(files) {
  const dir = mkdtempSync(join(tmpdir(), "sci-tiered-"));
  const repo = join(dir, "repo");
  const log = join(dir, "sci.log");
  const sci = join(dir, "sci");
  writeFileSync(sci, `#!/bin/sh\necho "$*" >>"${log}"\nexit 1\n`, { mode: 0o755 });
  mkdirSync(join(repo, "ci"), { recursive: true });
  cpSync(PROFILE, join(repo, "lefthook.yml"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), text, { mode: 0o755 });
  }
  spawnSync("git", ["init", "-q"], { cwd: repo });
  spawnSync("git", ["add", ...Object.keys(files)], { cwd: repo });
  const r = spawnSync("lefthook", ["run", "pre-commit", "--job", "coverage-union"], {
    cwd: repo,
    env: { ...process.env, SCI_BIN: sci, SCI_WT: "repo" },
    encoding: "utf8",
  });
  const pushed = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  rmSync(dir, { recursive: true, force: true });
  return { status: r.status, output: r.stdout + r.stderr, pushed };
}

test("a commit staging only an extensionless ci/ script reaches tier 2", { skip }, () => {
  assert.deepEqual(coverageUnion({ "ci/test": "#!/bin/sh\n" }).pushed, ["push repo/ci/test"]);
});

test("a commit staging only a TypeScript file in a subfolder reaches tier 2", { skip }, () => {
  assert.deepEqual(coverageUnion({ "app/src/a.ts": "export {};\n" }).pushed, ["push repo/ci/test"]);
});

test("a commit staging only a stylesheet in a subfolder reaches tier 2", { skip }, () => {
  assert.deepEqual(coverageUnion({ "app/src/style.css": "a {}\n" }).pushed, ["push repo/ci/test"]);
});

test("a commit staging only a PNG in a subfolder reaches tier 2", { skip }, () => {
  assert.deepEqual(coverageUnion({ "app/e2e/shot.png": "png\n" }).pushed, ["push repo/ci/test"]);
});

test("a commit staging only docs does not reach tier 2", { skip }, () => {
  assert.deepEqual(coverageUnion({ "notes.md": "x\n" }).pushed, []);
});

test("a failing ci/before-test-push fails the commit before anything is dispatched", { skip }, () => {
  const r = coverageUnion({ "a.ts": "export {};\n", "ci/before-test-push": "#!/bin/sh\necho no manifest\nexit 9\n" });
  assert.notEqual(r.status, 0);
  assert.match(r.output, /no manifest/);
  assert.deepEqual(r.pushed, []);
});

test("a passing ci/before-test-push is followed by the dispatch", { skip }, () => {
  const r = coverageUnion({ "a.ts": "export {};\n", "ci/before-test-push": "#!/bin/sh\n" });
  assert.deepEqual(r.pushed, ["push repo/ci/test"]);
});
