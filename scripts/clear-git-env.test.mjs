// Run with:  node --test scripts/clear-git-env.test.mjs

import "./clear-git-env.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

test("a git-spawning test file leaves a repo named by GIT_DIR untouched", () => {
  const dir = mkdtempSync(join(tmpdir(), "clear-git-env-"));
  try {
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    };
    execFileSync("git", ["init", "-q", dir], { env: gitEnv });
    execFileSync("git", ["-C", dir, "commit", "-q", "--allow-empty", "-m", "base"], { env: gitEnv });

    const gitDir = join(dir, ".git");
    const snapshot = () => ({
      head: execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }),
      config: readFileSync(join(gitDir, "config"), "utf8"),
      index: readFileSync(join(gitDir, "index")),
    });
    const before = snapshot();

    const { NODE_TEST_CONTEXT: _, ...parentEnv } = process.env;
    const r = spawnSync(process.execPath, ["--test", join(HERE, "ratchet-staged.test.mjs")], {
      env: { ...parentEnv, GIT_DIR: gitDir, GIT_INDEX_FILE: join(gitDir, "index") },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);

    const after = snapshot();
    assert.equal(after.head, before.head);
    assert.equal(after.config, before.config);
    assert.ok(after.index.equals(before.index));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
