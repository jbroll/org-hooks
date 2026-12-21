// Run with:
//   node --test scripts/check-no-reexports.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "check-no-reexports.mjs");

/** Writes `text` as src/a.ts in a scratch folder and runs the guard over src. */
function scan(text) {
  const dir = mkdtempSync(join(tmpdir(), "no-reexports-"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "a.ts"), text);
  return spawnSync("node", [SCRIPT, "src"], { cwd: dir, encoding: "utf8" });
}

const flagged = (text, line) => {
  const r = scan(text);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, new RegExp(`src/a\\.ts:${line} `));
};

test("a one-line export from is flagged", () => flagged('export { a } from "./x";\n', 1));

test("a multi-line export from is flagged at its first line", () =>
  flagged('const z = 1;\nexport {\n  a,\n  b,\n} from "./x";\n', 2));

test("export * as ns from is flagged and printed whole", () => {
  flagged('export * as ns from "./x";\n', 1);
  assert.match(scan('export * as ns from "./x";\n').stderr, /export \* as ns from "\.\/x";/);
});

test("an export from with a trailing comment is flagged", () => flagged('export { a } from "./x"; // x\n', 1));

test("a bare export of an imported name with a trailing comment is flagged", () =>
  flagged('import { a } from "./x";\nexport { a }; // note\n', 2));

test("a regex literal holding a backtick does not hide a later re-export", () =>
  flagged('const r = /`([^`]+)`/g;\nexport { a } from "./x";\n', 2));

test("a regex literal holding /* does not hide a later re-export", () =>
  flagged('const r = /a\\/*b/;\nexport { a } from "./x";\n', 2));

test("an escaped / does not end the regex literal", () =>
  flagged('const r = /\\/`/;\nexport { a } from "./x";\n', 2));

test("a / inside a regex character class does not end the literal", () =>
  flagged('const r = /[/`]/;\nexport { a } from "./x";\n', 2));

test("a division is not read as a regex literal", () =>
  flagged('const h = w / 2, s = "/`";\nexport { a } from "./x";\n', 2));

test("an import renamed with as is flagged under its local name", () =>
  flagged('import { a as b } from "./x";\nexport { b };\n', 2));

test("export type of an imported name is flagged", () =>
  flagged('import type { A } from "./x";\nexport type { A };\n', 2));

test("a multi-line bare export of imported names is flagged", () =>
  flagged('import { a, b } from "./x";\nexport {\n  a,\n  b,\n};\n', 2));

test("a namespace import exported bare is flagged", () =>
  flagged('import * as ns from "./x";\nexport { ns };\n', 2));

test("a default import exported bare is flagged", () =>
  flagged('import d from "./x";\nexport { d };\n', 2));

test("export type { } from is flagged", () => flagged('export type { A } from "./x";\n', 1));

test("export { type A } of an imported name is flagged", () =>
  flagged('import { A } from "./x";\nexport { type A };\n', 2));

test("a bare export without a semicolon is flagged", () =>
  flagged('import { a } from "./x";\nexport { a }\n', 2));

test("a quoted backtick does not hide a later re-export", () =>
  flagged("const t = '`';\nexport { a } from \"./x\";\n", 2));

test("an escaped backtick in a template does not hide a later re-export", () =>
  flagged('const t = `a\\`b`;\nexport { a } from "./x";\n', 2));

test("a regex after return does not hide a later re-export", () =>
  flagged('function f(s) {\n  return /`/.test(s);\n}\nexport { a } from "./x";\n', 4));

test("a backtick in a JSDoc block does not hide a later re-export", () =>
  flagged('/** uses ` here */\nexport { a } from "./x";\n', 2));

const passes = (text) => {
  const r = scan(text);
  assert.equal(r.status, 0, r.stderr);
};

test("inline exports and the empty module marker pass", () =>
  passes("export const a = 1;\nexport type B = { c: number };\nexport function d() {}\nexport {};\n"));

test("a bare export of local names passes, one line or several", () =>
  passes('import { z } from "./x";\nconst a = z;\nconst b = 2;\nexport { a };\nexport {\n  a,\n  b,\n};\n'));

test("export type of a local type passes", () => passes("type A = { x: 1 };\nexport type { A };\n"));

test("export default passes", () => passes("export default function f() {}\n"));

test("export { in a string passes", () =>
  passes('const s = "export { a } from \'./x\'";\nconst t = `\nexport { a } from "./x";\n`;\n'));

test("export { in a line comment passes", () => passes('// export { a } from "./x";\n'));

test("export { in a block comment passes", () => passes('/*\nexport { a } from "./x";\nexport * from "./y";\n*/\n'));
