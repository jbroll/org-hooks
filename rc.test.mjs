// Run with:
//   node --test rc.test.mjs

import "./scripts/clear-git-env.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const RC = join(dirname(fileURLToPath(import.meta.url)), "rc.sh");

function binDir(withLefthook) {
  const dir = mkdtempSync(join(tmpdir(), "rc-"));
  if (withLefthook) {
    writeFileSync(join(dir, "lefthook"), "#!/bin/sh\n");
    chmodSync(join(dir, "lefthook"), 0o755);
  }
  return dir;
}

const source = (env) =>
  spawnSync("/bin/sh", ["-c", `. "${RC}"; echo sourced`], { encoding: "utf8", env });

test("sources when lefthook is on PATH", () => {
  const r = source({ PATH: binDir(true) });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /sourced/);
});

test("exits 1 when lefthook is not on PATH", () => {
  const r = source({ PATH: binDir(false) });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no lefthook on PATH/);
  assert.doesNotMatch(r.stdout, /sourced/);
});

test("sources when LEFTHOOK_BIN names an executable and PATH has none", () => {
  const bin = join(binDir(true), "lefthook");
  assert.equal(source({ PATH: binDir(false), LEFTHOOK_BIN: bin }).status, 0);
});

test("exits 1 when LEFTHOOK_BIN names a missing file", () => {
  const r = source({ PATH: binDir(true), LEFTHOOK_BIN: "/nonexistent/lefthook" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /LEFTHOOK_BIN/);
});
