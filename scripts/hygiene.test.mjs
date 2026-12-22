// Tests for hygiene.sh's large-files and eof-ws allowlists, via subprocess in a scratch
// directory. Run with:
//   node --test scripts/hygiene.test.mjs

import "./clear-git-env.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "hygiene.sh");

function scratch(files) {
  const dir = mkdtempSync(join(tmpdir(), "hygiene-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

const run = (dir, ...args) =>
  spawnSync(SCRIPT, args, { cwd: dir, encoding: "utf8", env: { ...process.env, LF_MAX: "10" } });

test("large-files fails a file over the limit", () => {
  const r = run(scratch({ "data/big.json": "x".repeat(11) }), "large-files", "data/big.json");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /large file: data\/big\.json/);
});

test("large-files passes a file named in .large-files-allow and still fails others", () => {
  const dir = scratch({
    "data/big.json": "x".repeat(11),
    "other.json": "x".repeat(11),
    ".large-files-allow": "# shipped projects embed their floor images\ndata/  # reason\n",
  });
  assert.equal(run(dir, "large-files", "data/big.json").status, 0);
  const r = run(dir, "large-files", "data/big.json", "other.json");
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout, /data\/big\.json/);
});

test("eof-ws fails a file with no final newline", () => {
  const r = run(scratch({ "data/p.json": "{}" }), "eof-ws", "data/p.json");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /no final newline: data\/p\.json/);
});

test("eof-ws passes a file named in .eof-ws-allow and still fails others", () => {
  const dir = scratch({ "data/p.json": "{} \n{}", "q.json": "{}", ".eof-ws-allow": "data/p.json\n" });
  assert.equal(run(dir, "eof-ws", "data/p.json").status, 0);
  assert.equal(run(dir, "eof-ws", "data/p.json", "q.json").status, 1);
});

test("size-cap still honors .size-cap-allow", () => {
  const dir = scratch({ "src/long.ts": "x\n".repeat(501), "src/also.ts": "x\n".repeat(501), ".size-cap-allow": "src/long.ts\n" });
  assert.equal(run(dir, "size-cap", "src/long.ts").status, 0);
  assert.equal(run(dir, "size-cap", "src/also.ts").status, 1);
});

test("size-cap caps Rust production files at 500 lines and honors .size-cap-allow", () => {
  const dir = scratch({
    "src/ok.rs": "x\n".repeat(500),
    "src/long.rs": "x\n".repeat(501),
    "src/allowed.rs": "x\n".repeat(501),
    ".size-cap-allow": "src/allowed.rs\n",
  });
  const ok = run(dir, "size-cap", "src/ok.rs");
  assert.equal(ok.status, 0, ok.stdout);
  const r = run(dir, "size-cap", "src/ok.rs", "src/long.rs");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /src\/long\.rs: 501 lines/);
  assert.equal(run(dir, "size-cap", "src/allowed.rs").status, 0);
});

test("test-size-cap caps Rust integration tests at 800 lines", () => {
  const dir = scratch({
    "tests/ok.rs": "x\n".repeat(800),
    "tests/long.rs": "x\n".repeat(801),
    "crates/a/tests/long.rs": "x\n".repeat(801),
  });
  assert.equal(run(dir, "test-size-cap", "tests/ok.rs").status, 0);
  for (const f of ["tests/long.rs", "crates/a/tests/long.rs"]) {
    const r = run(dir, "test-size-cap", f);
    assert.equal(r.status, 1, f);
    assert.match(r.stdout, /: 801 lines/);
  }
});

test("comment-hygiene with an allow file passes a clean file and still fails a tagged one", () => {
  const dir = scratch({
    "src/sw.js": "/** @param {string} p */\nexport const f = (p) => p;\n",
    "src/clean.ts": "export const a = 1;\n",
    "src/tagged.ts": "/** @returns one */\nexport const b = () => 1;\n",
    ".no-jsdoc-tags-allow": "src/sw.js  # typed through JSDoc\n",
  });
  const ok = run(dir, "comment-hygiene", "src/sw.js", "src/clean.ts");
  assert.equal(ok.status, 0, ok.stdout);
  const r = run(dir, "comment-hygiene", "src/sw.js", "src/clean.ts", "src/tagged.ts");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /src\/tagged\.ts/);
  assert.doesNotMatch(r.stdout, /src\/(sw\.js|clean\.ts)/);
});
