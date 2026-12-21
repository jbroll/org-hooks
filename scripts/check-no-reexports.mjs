#!/usr/bin/env node
// Re-export guard (generalised from rkr-blog's check-no-reexports.ts).
//
// Re-exports add zero value when you control all callers, and several
// costs: they hide where a symbol is actually defined (breaks
// go-to-definition / grep), create import-path drift (half the codebase
// imports from A, half from re-exporter B), and are a duplicate-typedef
// vector if the re-exporter renames.
//
// Flags:
//   export { x } from './y'        (incl. `export type { … } from`)
//   export * from './y'            (barrel, incl. `export * as ns from`)
//   export { x }                   (bare, when x was imported in the same
//                                   file; incl. `export type { x }`)
// A brace list may span lines. Comments and string contents are ignored.
// A bare export of names declared in the file passes.
// Allowed: inline-declaration exports (`export function/const/class/
//   interface/type/enum/default`).
//
// Usage:  node check-no-reexports.mjs [srcDir...]
//   Default roots: src, packages/*/src. A root may contain one `*`
//   segment. Non-existent roots are skipped.
// Allowlist: `.no-reexports-allow` in repo root, one path-substring per
// line ('#' comments) — e.g. an intentional public barrel `src/index.ts`.
// Zero deps (node builtins only).

import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, extname } from "node:path";
import { resolveRoots } from "./source-roots-lib.mjs";

const roots = resolveRoots(process.argv.slice(2));

const allow = [];
if (existsSync(".no-reexports-allow")) {
  for (const line of readFileSync(".no-reexports-allow", "utf8").split("\n")) {
    const t = line.replace(/#.*/, "").trim();
    if (t) allow.push(t);
  }
}
const allowed = (f) => allow.some((a) => f.includes(a));

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if ([".ts", ".tsx", ".js", ".jsx", ".mjs"].includes(extname(p)))
      out.push(p);
  }
  return out;
}

// `export ... from '...'`  or  `export * [as ns] from`  or bare `export { ... }`
// (not followed by `from`, and not an inline declaration). Matched over the
// whole file, since Biome wraps a long brace list across lines.
// `export {}` (empty braces) is excluded — it's a TypeScript module marker.
const FROM = /^[ \t]*export\s+(?:type\s+)?(?:\{[^}]*\}|\*(?:\s+as\s+\w+)?)\s+from\s+['"]/gm;
const BARE = /^[ \t]*export\s+(?:type\s+)?\{(\s*\w[^}]*)\}[ \t]*;?[ \t]*$/gm;
const IMPORT = /^[ \t]*import\s+(?:type\s+)?([^'";]*?)\s+from\s+['"]/gm;

// A `/` after one of these, or first on a line, starts a regex literal, not a division.
const REGEX_AFTER = /(?:^|[(,=:[!&|?{};]|\breturn|\n)\s*$/;

// The index of the `/` closing a regex literal opened at `start`, or -1.
function regexEnd(text, start) {
  let inClass = false;
  for (let j = start + 1; j < text.length; j++) {
    const ch = text[j];
    if (ch === "\n") return -1;
    if (ch === "\\") j++;
    else if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) return j;
  }
  return -1;
}

// Comments, the insides of strings and regex literals become spaces, newlines
// kept, so offsets and line numbers still match the file. A '/" string ends
// at the line's end.
function blank(text) {
  let out = "";
  let mode = "code";
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (mode === "code") {
      if (c === "/" && (n === "/" || n === "*")) {
        mode = n === "/" ? "line" : "block";
        out += "  ";
        i++;
      } else if (c === "/" && REGEX_AFTER.test(out.slice(-200)) && regexEnd(text, i) > 0) {
        const end = regexEnd(text, i);
        out += `/${" ".repeat(end - i - 1)}/`;
        i = end;
      } else {
        if (c === '"' || c === "'" || c === "`") [mode, quote] = ["str", c];
        out += c;
      }
    } else if (c === "\n") {
      if (mode === "line" || (mode === "str" && quote !== "`")) mode = "code";
      out += c;
    } else if (mode === "block" && c === "*" && n === "/") {
      mode = "code";
      out += "  ";
      i++;
    } else if (mode === "str" && c === "\\" && n !== "\n" && n !== undefined) {
      out += "  ";
      i++;
    } else if (mode === "str" && c === quote) {
      mode = "code";
      out += c;
    } else out += " ";
  }
  return out;
}

// The local names an import binds: `a`, `b` of `{ a as b }`, `D` of `type D`, ns, default.
function importedNames(code) {
  const names = new Set();
  for (const [, clause] of code.matchAll(IMPORT)) {
    const braced = /\{([^}]*)\}/.exec(clause);
    for (const el of braced ? braced[1].split(",") : []) names.add(el.trim().split(/\s+/).pop());
    for (const m of clause.replace(/\{[^}]*\}/, "").matchAll(/(\w+)\s*(?:,|$)/g)) names.add(m[1]);
  }
  return names;
}

// The local name of each element: `a` of `a as b`, `A` of `type A`.
const exportedNames = (list) =>
  list.split(",").map((el) => el.trim().replace(/^type\s+/, "").split(/\s+/)[0]).filter(Boolean);

let failed = 0;
for (const file of roots.flatMap((r) => walk(r))) {
  if (allowed(file)) continue;
  const text = readFileSync(file, "utf8");
  const code = blank(text);
  const imported = importedNames(code);
  const hits = [...code.matchAll(FROM)].map((m) => m.index);
  for (const m of code.matchAll(BARE)) {
    if (exportedNames(m[1]).some((n) => imported.has(n))) hits.push(m.index);
  }
  const lines = text.split("\n");
  for (const at of hits.sort((a, b) => a - b)) {
    const line = code.slice(0, at).split("\n").length;
    console.error(`  re-export  ${file}:${line}  ${lines[line - 1].trim()}`);
    failed++;
  }
}

if (failed) {
  console.error(
    `\n${failed} re-export(s). Use inline exports at the definition ` +
      `site, or allowlist an intentional barrel in .no-reexports-allow.`
  );
  process.exit(1);
}
