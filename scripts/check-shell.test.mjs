// Run with:
//   node --test scripts/check-shell.test.mjs

import "./clear-git-env.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "check-shell.sh");

const has = (tool) => spawnSync("sh", ["-c", `command -v ${tool}`]).status === 0;
const needs = (...tools) => {
  const missing = tools.filter((t) => !has(t));
  return { skip: missing.length > 0 && `not on PATH: ${missing.join(", ")}` };
};

function scratch(files) {
  const dir = mkdtempSync(join(tmpdir(), "check-shell-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

const run = (dir, args, env = {}) => spawnSync(SCRIPT, args, { cwd: dir, encoding: "utf8", env: { ...process.env, ...env } });

const UNCLOSED = "if true; then\n";

function assertSelected(name, text) {
  const r = run(scratch({ [name]: text }), ["syntax", name]);
  assert.equal(r.status, 1, `${name} was not checked: ${JSON.stringify(text)}`);
  assert.ok(r.stderr.includes(name), r.stderr);
}

function assertLeftOut(dir, name) {
  for (const check of ["syntax", "lint"]) {
    const r = run(dir, [check, name]);
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, "", ""], `${check} ${name}`);
  }
}

test("a file is shell when its first line runs sh, bash or dash", needs("dash"), () => {
  for (const first of [
    "#!/bin/sh",
    "#!/bin/bash",
    "#!/usr/bin/dash",
    "#! /bin/sh",
    "#!/bin/sh\r",
    "#!/bin/bash -eu",
    "#!/usr/bin/env bash",
    "#!/usr/bin/env -S bash -e",
    "#!/usr/bin/env -i LANG=C bash",
  ]) {
    assertSelected("tool", `${first}\n${UNCLOSED}`);
  }
});

test("a .sh or .bash file without a first line of that kind is shell", () => {
  assertSelected("lib/env.sh", UNCLOSED);
  assertSelected("env.bash", UNCLOSED);
});

test("names with spaces and a leading dash are checked", () => {
  assertSelected("my tool", `#!/bin/sh\n${UNCLOSED}`);
  assertSelected("-n", `#!/bin/sh\n${UNCLOSED}`);
  assertSelected("--help.sh", UNCLOSED);
});

test("a shell file with bytes that are not UTF-8 is checked", () => {
  assertSelected("latin1", Buffer.from(`#!/bin/sh\n# caf\xe9\n${UNCLOSED}`, "latin1"));
});

test("other languages, other shells, binary and empty files are left out", () => {
  const files = {
    "a.py": "#!/usr/bin/env python3\nif True:\n",
    "a.zsh": `#!/bin/zsh\n${UNCLOSED}`,
    "zsh.sh": `#!/usr/bin/env zsh\n${UNCLOSED}`,
    "a.fish": "#!/usr/bin/fish\nif true\n",
    "notes.md": `${UNCLOSED}`,
    "bash": UNCLOSED,
    "binary.sh": `#!/bin/sh\n\0\0${UNCLOSED}`,
    "empty.sh": "",
    "bare.sh": `#!\n${UNCLOSED}`,
  };
  const dir = scratch(files);
  for (const name of Object.keys(files)) assertLeftOut(dir, name);
});

test("a ksh file is left to lint", needs("shellcheck"), () => {
  const dir = scratch({ "tool": `#!/bin/ksh\n${UNCLOSED}` });
  assert.equal(run(dir, ["syntax", "tool"]).status, 0);
  const r = run(dir, ["lint", "tool"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^tool:\d+:\d+: error: /);
});

test("symlinks and deleted files are left out", () => {
  const dir = scratch({ "real": `#!/bin/sh\n${UNCLOSED}` });
  symlinkSync("real", join(dir, "link.sh"));
  assertLeftOut(dir, "link.sh");
  assertLeftOut(dir, "deleted.sh");
});

test("no file at all passes without output", () => {
  for (const check of ["syntax", "lint"]) {
    const r = run(scratch({}), [check]);
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, "", ""]);
  }
});

test("an unknown check is an error", () => {
  assert.equal(run(scratch({}), ["sytnax", "a.sh"]).status, 2);
});

test("syntax is checked by the shell that runs the file", needs("dash"), () => {
  const arrays = "a=(1 2)\necho \"${a[0]}\"\n";
  const dir = scratch({ "in-bash": `#!/bin/bash\n${arrays}`, "in-dash": `#!/usr/bin/env dash\n${arrays}`, "lib.sh": arrays });
  assert.equal(run(dir, ["syntax", "in-bash", "lib.sh"]).status, 0);
  assert.equal(run(dir, ["syntax", "in-dash"]).status, 1);
});

test("syntax reports every faulty file", () => {
  const dir = scratch({ "a.sh": UNCLOSED, "b.sh": UNCLOSED, "ok.sh": "true\n" });
  const r = run(dir, ["syntax", "a.sh", "ok.sh", "b.sh"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /a\.sh/);
  assert.match(r.stderr, /b\.sh/);
});

const lintNeeds = needs("shellcheck");
const lint = (body, extra = {}) => run(scratch({ "tool": `#!/bin/bash\n${body}`, ...extra }), ["lint", "tool"]);

const BLOCKED = {
  SC2086: 'x=$1\nrm $x\n',
  SC2115: 'rm -rf "$1/home"\n',
  SC2166: 'if [ "$1" = a -a "$2" = b ]; then echo; fi\n',
  SC2034: "unused=1\n",
  SC2068: 'ls $@\n',
};

const OFF = {
  SC2337: 'set -o pipefail\nif pwd | grep -q x; then echo; fi\n',
  SC2155: 'f() { local d=$(pwd); echo "$d"; }\nf\n',
  SC1090: '. "$1"\n',
  SC1091: ". ./absent.sh\n",
  SC2016: "echo '$HOME'\n",
  SC2006: "x=`pwd`\necho \"$x\"\n",
};

const codes = (dir) => {
  const r = spawnSync("shellcheck", ["-f", "gcc", "tool"], { cwd: dir, encoding: "utf8" });
  return [...new Set([...r.stdout.matchAll(/\[(SC\d+)\]/g)].map((m) => m[1]))];
};

test("each blocked rule fails with one line that has file, line and code", lintNeeds, () => {
  for (const [code, body] of Object.entries(BLOCKED)) {
    const r = lint(body);
    assert.equal(r.status, 1, code);
    const found = r.stdout.trim().split("\n");
    assert.equal(found.length, 1, r.stdout);
    assert.match(found[0], new RegExp(`^tool:\\d+:\\d+: \\w+: .*\\[${code}\\]$`));
  }
});

test("each rule that is off passes without output", lintNeeds, () => {
  for (const [code, body] of Object.entries(OFF)) {
    assert.ok(codes(scratch({ "tool": `#!/bin/bash\n${body}` })).includes(code), `the sample no longer triggers ${code}`);
    const r = lint(body);
    assert.deepEqual([r.status, r.stdout], [0, ""], code);
  }
});

test("a file that is sourced needs no first line", lintNeeds, () => {
  const r = run(scratch({ "env.sh": "export A=1\n" }), ["lint", "env.sh"]);
  assert.deepEqual([r.status, r.stdout], [0, ""]);
});

test("a repo's .shellcheckrc turns off more, and the pack's own exclusions stay", lintNeeds, () => {
  const rc = { ".shellcheckrc": "disable=SC2034,SC2086\n" };
  assert.equal(lint(BLOCKED.SC2034 + BLOCKED.SC2086 + OFF.SC2155, rc).status, 0);
  assert.equal(lint(BLOCKED.SC2115, rc).status, 1);
});

test("a shellcheck that cannot run its check fails the commit", () => {
  const bin = scratch({});
  writeFileSync(join(bin, "shellcheck"), "#!/bin/sh\necho 'bad option' >&2\nexit 3\n", { mode: 0o755 });
  const r = run(scratch({ "a.sh": "true\n" }), ["lint", "a.sh"], { PATH: `${bin}:${process.env.PATH}` });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /bad option/);
});

test("without shellcheck, lint names the package to install", () => {
  const bin = scratch({});
  for (const tool of ["bash", "grep"]) symlinkSync(spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim(), join(bin, tool));
  const dir = scratch({ "a.sh": "true\n", "a.md": "text\n" });
  const r = run(dir, ["lint", "a.sh"], { PATH: bin });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /shellcheck.*package/);
  assert.equal(run(dir, ["lint", "a.md"], { PATH: bin }).status, 0);
});

test("the profile checks a staged script that has no .sh name", needs("lefthook", "shellcheck"), () => {
  const dir = scratch({ "bin/my tool": `#!/bin/sh\n${BLOCKED.SC2086}`, "notes.md": "text\n" });
  const git = (...args) => assert.equal(spawnSync("git", args, { cwd: dir }).status, 0, args.join(" "));
  cpSync(join(ROOT, "profiles", "sh.yml"), join(dir, "lefthook.yml"));
  const hook = () => spawnSync("lefthook", ["run", "pre-commit"], { cwd: dir, encoding: "utf8", env: { ...process.env, ORG_HOOKS: ROOT } });
  git("init", "-q");
  git("add", "notes.md");
  assert.equal(hook().status, 0);
  git("add", "bin/my tool");
  const r = hook();
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /bin\/my tool:3:4: note: .*\[SC2086\]/);
});
