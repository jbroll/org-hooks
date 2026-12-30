// The language checks, each listed once. scripts/build-profiles.mjs writes them
// into the flat profiles (ts.yml, python.yml, kotlin.yml, rust.yml, sh.yml) and into the
// marked job lists of sci-tiered.yml. After any edit: node scripts/build-profiles.mjs
//
// A key at the top of a check is the same in both families. Where the families
// differ, the key appears under both `flat` and `tiered` and nowhere else.
// `only` names the one family a check belongs to. `tier` places it in
// sci-tiered.yml. A `run` array is written folded and read joined by spaces.

const lines = (text) => text.trim().split("\n");
const hygiene = (check) => `"\${ORG_HOOKS}/scripts/hygiene.sh" ${check} {staged_files}`;
const shell = (check) => `"\${ORG_HOOKS}/scripts/check-shell.sh" ${check} {staged_files}`;
const pyRun = (command) => `"\${ORG_HOOKS}/scripts/py-run.sh" "${command}" {staged_files}`;

export const packs = {
  ts: {
    file: "profiles/ts.yml",
    header: lines(`
TypeScript / JavaScript language pack.
A repo opts in with:  extends: [profiles/ts.yml]

All static-analysis checks run pre-commit so breakage is caught immediately.
There is no pre-push section — repos that want a push safety net can add one
in their own lefthook.yml.

Convention — required npm scripts in each repo's package.json:
  type-check   runs tsc --noEmit for ALL tsconfigs the project needs
               (app, backend, tests, scripts, etc.). org-hooks calls this
               script so each project controls which configs are checked.
               Example: "tsc -p tsconfig.app.json && tsc -p tsconfig.backend.json"

  knip         runs knip dead-code analysis with project-specific configuration.
               Configure knip.json and/or knip flags in this script.
               Example: "knip --no-progress" (with knip.json for ignore lists)

Other tools are invoked via \`npx --no-install\` so each repo pins its own
versions in package.json. Recommended devDeps:
  @biomejs/biome  typescript  knip  dpdm

Test-class commands (unit-tests, e2e-tests, …) are NOT defined here —
they belong in the repo's committed lefthook.yml with project-specific
globs and run commands. See examples/lefthook.stub.yml.
`),
  },
  py: {
    file: "profiles/python.yml",
    header: lines(`
Python language pack.
A repo opts in with:  extends: [profiles/python.yml]

Mirrors profiles/ts.yml: ALL static-analysis checks run pre-commit (parallel)
so breakage is caught immediately. There is NO pre-push section — a repo that
wants a push safety net adds one in its own lefthook.yml.

ruff is host-installed (format + lint + import-sort + security S-rules,
replacing black/isort/flake8/pyupgrade/bandit). vulture / deptry /
import-linter run via \`uv tool run\` so no repo-level install is required; a
repo may instead pin them in its own dev extras and drop the \`uv tool run\`.
pyright runs via \`uv run --with pyright\`, in the repo's own environment, so
third-party imports resolve whether or not the repo pins pyright.

Per-tool config is repo-local: every tool reads its settings from the repo's
pyproject.toml ([tool.ruff], [tool.pyright], [tool.vulture], …). org-hooks
supplies only the invocation + glob gate, so each repo controls strictness —
the same contract as the TS pack delegating to repo npm scripts.

Glob-gated like the TS pack: a commit with no .py (or no dep manifest change,
for py-deps) skips that command — no pyright/vulture/deptry cost on unrelated
commits. pyright/vulture/deptry scan the project (\`.\`), not just the staged
files, because they need whole-module context (mirrors tsc/knip).

Type checker: pyright, so the gate matches the checker the editor and LSP run.
It checks the bodies of unannotated functions and infers return types, which
mypy skips by default, and it is faster on a whole-project run. Its pip package
is a Node wrapper that downloads Node on first use; this is a deliberate
exception to the README's "no Node tax" line. Strictness is the repo's:
[tool.pyright] or pyrightconfig.json, basic by default.

deptry = unused/missing deps. import-linter enforces
architecture / no-cycle contracts (the dpdm analog) and runs ONLY when the
repo defines a contract (.importlinter or [tool.importlinter]); otherwise it
is a no-op, so zero cost for repos that don't use it.
`),
  },
  kt: {
    file: "profiles/kotlin.yml",
    header: lines(`
Kotlin language pack.
A repo opts in with:  extends: [profiles/kotlin.yml]

Mirrors profiles/ts.yml and profiles/python.yml: ALL static-analysis checks
run pre-commit (parallel) so breakage is caught immediately. There is NO
pre-push section — a repo that wants a push safety net adds one in its own
lefthook.yml.

COMPILE / TEST are NOT defined here. Kotlin compilation and unit tests need
Gradle (and, for Android, the SDK), which a fast local pre-commit hook cannot
run. They belong in the repo's committed lefthook.yml — and, exactly like the
TS pack dispatches coverage to a build host, an Android repo should dispatch
\`./gradlew :core:test\` / \`:app:assembleDebug\` to the machine that has the SDK.
This pack does lint / static-analysis / hygiene only — the parts that run on a
plain JDK with no Gradle.

Host-installed standalone JVM tools (JDK 17+), the ruff-of-this-pack:
  ktlint  format + lint, reads the repo's .editorconfig
          https://github.com/pinterest/ktlint  (self-executable)
  detekt  AST static analysis, reads the repo's detekt.yml
          https://detekt.dev  (detekt-cli-<ver>-all.jar; wrap as \`detekt\`)
Provision once per host (mirrors ruff being host-installed):
  curl -sSLo /usr/local/bin/ktlint <release>/ktlint && chmod +x /usr/local/bin/ktlint
  java -jar detekt-cli-<ver>-all.jar …  (wrapper script named \`detekt\` on PATH)

Per-tool config is repo-local: ktlint reads .editorconfig
([*.{kt,kts}] ktlint_* keys); detekt reads detekt.yml (copy config/detekt.base.yml
to start). org-hooks supplies only the invocation + glob gate, so each repo
controls strictness — the same contract as the TS/Python packs.

Java: the same shape with spotless/google-java-format + checkstyle belongs in a
separate profiles/java.yml pack; add it when a repo has *.java sources.
`),
  },
  rs: {
    file: "profiles/rust.yml",
    header: lines(`
Rust language pack.
A repo opts in with:  extends: [profiles/rust.yml]

Mirrors profiles/ts.yml, profiles/python.yml and profiles/kotlin.yml: ALL
static-analysis checks run pre-commit (parallel) so breakage is caught
immediately. There is NO pre-push section — a repo that wants a push safety net
adds one in its own lefthook.yml.

Cargo.lock must be committed: rs-clippy runs with --locked, so a missing or
stale lockfile fails the commit instead of silently resolving dependencies.
Rust tests (cargo test) and any build step belong in the repo's committed
lefthook.yml, exactly as the TS and Kotlin packs leave test commands to the repo.

rustfmt is file-scoped: rs-format-lint runs on the staged .rs files only, with
--edition 2024 and skip_children=true, so children reached through a \`mod\` tree
are formatted when they are themselves staged, never implicitly.
Rust tooling is host-installed: rustfmt and cargo clippy come with the rustup
toolchain (edition 2024 needs Rust 1.85+).
`),
  },
  sh: {
    file: "profiles/sh.yml",
    header: lines(`
Shell language pack.
A repo opts in with:  extends: [profiles/sh.yml]

Two read-only checks run pre-commit, in parallel, on the staged shell files.
Test suites belong in the repo's own lefthook.yml.

shellcheck is host-installed. It reads the repo's .shellcheckrc, where a repo can
turn off more rules. What blocks: docs/user-manual.md, "Shell checks".
`),
  },
};

export const checks = [
  {
    name: "ts-format-lint",
    lang: "ts",
    tier: "instant",
    comment: [
      "Auto-fix (format + SAFE lint fixes) and re-stage, so a formatting-only",
      "diff self-heals at commit time instead of failing the commit and bouncing",
      "back to the author (or an agent) for a manual reformat + recommit. biome",
      "--write applies only safe fixes; anything needing --unsafe still surfaces",
      "as an error and blocks the commit, as does any remaining lint warning.",
    ],
    glob: "*.{ts,tsx,js,jsx,mjs,cjs,json,css}",
    run: "npx --no-install biome check --write --error-on-warnings --no-errors-on-unmatched {staged_files}",
    stage_fixed: true,
    flat: {
      comment: [
        "",
        "CAVEAT (parallel: true): this command WRITES while the read-only checks",
        "(ts-typecheck/ts-deadcode/ts-circular/...) read the same tree. biome only",
        "rewrites files that actually need formatting, so the common case (already-",
        "formatted staged files) writes nothing and cannot race. In the rarer case",
        "where a staged file is reformatted, a concurrent reader could see it mid-",
        "write and fail THIS commit; a retry then passes (file is already",
        "formatted) — strictly better than the previous guaranteed fail-and-bounce.",
      ],
    },
  },
  {
    name: "ts-dup-types",
    lang: "ts",
    tier: "instant",
    glob: "*.{ts,tsx}",
    flat: { run: `node "\${ORG_HOOKS}/scripts/check-duplicate-types.mjs" src 'packages/*/src'` },
    tiered: {
      comment: [
        "No explicit roots: the scanner resolves TS_SCAN_ROOTS from the",
        "environment, falling back to src + packages/*/src + backend/src.",
      ],
      run: 'node "${ORG_HOOKS}/scripts/check-duplicate-types.mjs"',
    },
  },
  {
    name: "ts-no-reexports",
    lang: "ts",
    tier: "instant",
    glob: "*.{ts,tsx,js,jsx,mjs}",
    flat: { run: `node "\${ORG_HOOKS}/scripts/check-no-reexports.mjs" src 'packages/*/src'` },
    tiered: { run: 'node "${ORG_HOOKS}/scripts/check-no-reexports.mjs"' },
  },
  {
    name: "ts-jazz-waist",
    lang: "ts",
    tier: "instant",
    glob: "*.{ts,tsx,js,jsx,mjs}",
    flat: { run: `node "\${ORG_HOOKS}/scripts/check-jazz-value-import-ban.mjs" src backend/src 'packages/*/src'` },
    tiered: { run: 'node "${ORG_HOOKS}/scripts/check-jazz-value-import-ban.mjs"' },
  },
  {
    name: "ts-size-cap",
    lang: "ts",
    tier: "instant",
    glob: "*.{ts,tsx,js,jsx,mjs,cjs}",
    run: hygiene("size-cap"),
  },
  {
    name: "ts-test-size-cap",
    lang: "ts",
    tier: "instant",
    glob: "*.{test,spec}.{ts,tsx,js,jsx}",
    run: hygiene("test-size-cap"),
  },
  {
    name: "ts-comment-hygiene",
    lang: "ts",
    tier: "instant",
    comment: [
      "Block TS-redundant / rot-prone TSDoc tags (@example/@param/@returns/",
      "@type/@typedef) in source AND tests — a test is itself an example, so",
      "it never needs the tag. Fail-on-touch (no grandfather); escape hatch in",
      ".no-jsdoc-tags-allow.",
    ],
    glob: "*.{ts,tsx,js,jsx,mjs,cjs}",
    run: hygiene("comment-hygiene"),
  },
  {
    name: "ts-typecheck",
    lang: "ts",
    tier: "static",
    glob: "*.{ts,tsx,json}",
    run: "npm run type-check",
  },
  {
    name: "ts-deadcode",
    lang: "ts",
    tier: "static",
    glob: "*.{ts,tsx,json}",
    run: "npm run knip",
  },
  {
    name: "ts-circular",
    lang: "ts",
    tier: "static",
    glob: "*.{ts,tsx}",
    flat: {
      run: [
        "npx --no-install dpdm --no-warning --no-tree",
        '--exit-code circular:1 "src/**/*.{ts,tsx}" "packages/*/src/**/*.{ts,tsx}"',
      ],
    },
    tiered: {
      comment: [
        "The exit policy is the DPDM_CIRCULAR env var (default strict) and the",
        'entries come from TS_SCAN_ROOTS (default "src packages/*/src',
        'backend/src"). A repo with known cycles exports',
        "DPDM_CIRCULAR=circular:0 from its rc: file; a repo with more source",
        "roots extends TS_SCAN_ROOTS the same way.",
      ],
      run: [
        'entries=""; for r in ${TS_SCAN_ROOTS:-src packages/*/src backend/src}; do entries="$entries \\"$r/**/*.{ts,tsx}\\""; done;',
        'eval "npx --no-install dpdm --no-warning --no-tree --exit-code \\"${DPDM_CIRCULAR:-circular:1}\\" $entries"',
      ],
    },
  },

  {
    name: "py-format-lint",
    lang: "py",
    tier: "instant",
    comment: [
      "Auto-fix (safe lint fixes + format) and re-stage, so a formatting-only",
      "diff self-heals at commit time instead of bouncing the author/agent for",
      "a manual reformat + recommit. `ruff check --fix` applies only SAFE fixes;",
      "anything needing --unsafe-fixes still surfaces as an error and blocks.",
    ],
    glob: "*.py",
    run: ["ruff check --fix --no-cache {staged_files}", "&& ruff format {staged_files}"],
    stage_fixed: true,
    flat: {
      comment: [
        "",
        "CAVEAT (parallel: true): this WRITES while the read-only checks",
        "(py-typecheck/py-deadcode/...) read the same tree. ruff only rewrites",
        "files that actually need it, so the common case (already-clean staged",
        "files) writes nothing and cannot race; in the rare reformat case a",
        "concurrent reader could see a mid-write file and fail THIS commit — a",
        "retry then passes. Same tradeoff as ts-format-lint.",
      ],
    },
    tiered: {
      comment: [
        "",
        "ruff resolves config from each file's own path. The whole-project",
        "Python tools in tier1-static do not, so there they run once per Python",
        "project through scripts/py-run.sh: in a polyglot repo the",
        "pyproject.toml sits in a subdirectory.",
      ],
    },
  },
  {
    name: "py-size-cap",
    lang: "py",
    tier: "instant",
    comment: [
      "Per-file line cap on production source (hygiene.sh exempts tests and",
      "only caps src/bin/lib paths). Shared with the TS pack.",
    ],
    glob: "*.py",
    run: hygiene("size-cap"),
  },
  {
    name: "py-test-size-cap",
    lang: "py",
    tier: "instant",
    comment: [
      "Per-file line cap on pytest modules. Glob is broad (*.py); the script",
      "selects test_*.py / *_test.py / conftest.py and skips everything else.",
    ],
    glob: "*.py",
    run: hygiene("test-size-cap"),
  },
  {
    name: "py-typecheck",
    lang: "py",
    tier: "static",
    comment: [
      "Whole-project type check, glob-gated so it only runs when a .py is",
      "staged. Configure strictness in [tool.pyright] in the repo's",
      "pyproject.toml. pyright runs in the project's own env (`uv run`) and",
      "comes from `--with`, so the project need not pin it.",
    ],
    glob: "*.py",
    flat: { run: "uv run --with pyright pyright" },
    tiered: { run: pyRun("uv run --with pyright pyright") },
  },
  {
    name: "py-deadcode",
    lang: "py",
    tier: "static",
    glob: "*.py",
    flat: { run: "uv tool run vulture . --min-confidence 80" },
    tiered: { run: pyRun("uv tool run vulture . --min-confidence 80") },
  },
  {
    name: "py-deps",
    lang: "py",
    tier: "static",
    comment: [
      "Unused / missing / misplaced dependencies. Gated on .py AND manifests",
      "so a pure-manifest edit (adding a dep) is checked too.",
    ],
    flat: { glob: "{*.py,*pyproject.toml,*.txt}", run: "uv tool run deptry ." },
    tiered: { glob: "{*.py,*pyproject.toml}", run: pyRun("uv tool run deptry .") },
  },
  {
    name: "py-circular",
    lang: "py",
    tier: "static",
    comment: [
      "Architecture / no-cycle contracts (the dpdm analog). Runs ONLY when the",
      "repo defines a contract; otherwise skips with no error. import-linter",
      "reads contracts from .importlinter or [tool.importlinter] in pyproject.",
    ],
    glob: "*.py",
    flat: {
      run: `if [ -f .importlinter ] || grep -qs '^\\[tool\\.importlinter' pyproject.toml; then
  uv tool run --from import-linter lint-imports
else
  echo "py-circular: no import-linter contract (.importlinter / [tool.importlinter]); skipping"
fi
`,
    },
    tiered: {
      run: [
        '"${ORG_HOOKS}/scripts/py-run.sh"',
        `'if [ -f .importlinter ] || grep -qs "^\\[tool\\.importlinter" pyproject.toml; then uv tool run --from import-linter lint-imports; else echo "py-circular: no import-linter contract; skipping"; fi'`,
        "{staged_files}",
      ],
    },
  },
  {
    name: "py-test",
    lang: "py",
    tier: "static",
    only: "tiered",
    comment: [
      "Here rather than in tier 2 because a Python suite runs locally in about",
      "a second: there is nothing to dispatch, and a red suite should gate the",
      "GPU tier like everything else in tier 1. pytest is pinned in the repo's",
      "dev group. The flat pack leaves test commands to the repo.",
    ],
    glob: "*.py",
    run: pyRun("uv run pytest -q"),
  },

  {
    name: "kt-format-lint",
    lang: "kt",
    tier: "instant",
    comment: [
      "Auto-fix (format + safe lint) and re-stage, so a style-only diff self-",
      "heals at commit instead of bouncing the author/agent for a manual",
      "reformat + recommit. ktlint --format rewrites fixable violations;",
      "anything unfixable still errors and blocks.",
    ],
    glob: "*.{kt,kts}",
    run: "ktlint --format --relative {staged_files}",
    stage_fixed: true,
    flat: {
      comment: [
        "",
        "CAVEAT (parallel: true): this WRITES while the read-only kt-static reads",
        "the same tree. ktlint only rewrites files that actually need it, so the",
        "common case (already-formatted staged files) writes nothing and cannot",
        "race; a rare reformat could make a concurrent reader fail THIS commit and",
        "a retry passes. Same tradeoff as ts-format-lint.",
      ],
    },
    tiered: {
      comment: [
        "",
        "Gradle compile/test is tier 2's kotlin-core-test: it is far too slow",
        "for an instant tier.",
      ],
    },
  },
  {
    name: "kt-size-cap",
    lang: "kt",
    tier: "instant",
    comment: [
      "Per-file line cap on production source (hygiene.sh exempts tests and only",
      "caps src/main paths). Shared with the TS and Python packs.",
    ],
    glob: "*.{kt,kts}",
    run: hygiene("size-cap"),
  },
  {
    name: "kt-test-size-cap",
    lang: "kt",
    tier: "instant",
    comment: ["Per-file line cap on Kotlin test sources (src/test/**, *Test.kt)."],
    glob: "*Test.kt",
    run: hygiene("test-size-cap"),
  },
  {
    name: "kt-static",
    lang: "kt",
    tier: "static",
    comment: [
      "AST static analysis (the pyright/vulture analog). detekt needs source-set",
      "context, so it scans the tree (excluding build output), glob-gated to run",
      "only when a .kt is staged. --build-upon-default-config means the repo's",
      "detekt.yml only overrides defaults; with no detekt.yml it runs pure",
      "defaults, so the check is zero-config-safe.",
    ],
    glob: "*.{kt,kts}",
    flat: {
      run: [
        "detekt --build-upon-default-config --input .",
        '--excludes "**/build/**,**/.gradle/**,**/generated/**"',
        '$([ -f detekt.yml ] && printf -- "--config detekt.yml")',
      ],
    },
    tiered: {
      run: [
        "detekt --build-upon-default-config --input .",
        '--excludes "**/node_modules/**,**/dist/**,**/build/**,**/.gradle/**,**/generated/**"',
        '$([ -f detekt.yml ] && printf -- "--config detekt.yml")',
      ],
    },
  },

  {
    name: "rs-format-lint",
    lang: "rs",
    tier: "instant",
    comment: [
      "Auto-fix (format) and re-stage, so a style-only diff self-heals at",
      "commit instead of bouncing the author/agent for a manual reformat +",
      "recommit. rustfmt is file-scoped: it formats only the staged files and",
      "skip_children keeps it from pulling in an unstaged module.",
    ],
    glob: "*.rs",
    run: "rustfmt --edition 2024 --config skip_children=true {staged_files}",
    stage_fixed: true,
    flat: {
      comment: [
        "",
        "CAVEAT (parallel: true): this WRITES while the read-only checks",
        "(rs-size-cap/rs-clippy) read the same tree. rustfmt only rewrites files",
        "that actually need it, so the common case (already-formatted staged",
        "files) writes nothing and cannot race; a rare reformat could make a",
        "concurrent reader fail THIS commit and a retry passes. Same tradeoff as",
        "ts-format-lint.",
      ],
    },
  },
  {
    name: "rs-size-cap",
    lang: "rs",
    tier: "instant",
    comment: [
      "Per-file line cap on production source (hygiene.sh exempts tests and only",
      "caps src/bin/lib paths). Shared with the TS, Python and Kotlin packs.",
    ],
    glob: "*.rs",
    run: hygiene("size-cap"),
  },
  {
    name: "rs-test-size-cap",
    lang: "rs",
    tier: "instant",
    comment: [
      "Per-file line cap on Cargo integration tests (tests/*.rs, */tests/*.rs).",
      "Glob is broad (*.rs); the script selects those paths and skips the rest.",
    ],
    glob: "*.rs",
    run: hygiene("test-size-cap"),
  },
  {
    name: "rs-clippy",
    lang: "rs",
    tier: "static",
    comment: [
      "Whole-workspace lint, run when a file clippy reads is staged. The files are",
      "named because other tools have .toml and .lock files too. * matches across",
      "folders. --locked requires a committed Cargo.lock; warnings are errors.",
    ],
    glob: "{*.rs,*Cargo.toml,*Cargo.lock,*clippy.toml,*rust-toolchain.toml,*.cargo/config.toml}",
    run: "cargo clippy --workspace --all-targets --locked -- -D warnings",
  },

  {
    name: "sh-syntax",
    lang: "sh",
    tier: "instant",
    only: "flat",
    comment: [
      "Each file is parsed by the shell its first line names. The glob takes every",
      "file because many scripts have no .sh name; check-shell.sh keeps the shell",
      "files.",
    ],
    glob: "*",
    run: shell("syntax"),
  },
  {
    name: "sh-lint",
    lang: "sh",
    tier: "instant",
    only: "flat",
    comment: ["shellcheck errors and warnings, less four rules, plus SC2086."],
    glob: "*",
    run: shell("lint"),
  },
];
