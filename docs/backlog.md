# Backlog

Outstanding work only. What the hooks do today is described in `README.md`; what was done
and when is in the git log.

## Coverage

- **Whole-baseline gating needs a per-file "exercised" signal.** `coverage-ratchet.mjs
  --check-all` (`COVERAGE_CHECK_ALL=1`) treats presence in the lcov as evidence the run
  measured a file, and presence is not measurement. A suite that selects tests by impact
  still *loads* files it never exercises, so they land in the lcov at or near zero while
  the baseline holds the high-water mark an earlier run — one that did exercise them —
  ratcheted up. On KinoQ's impact-selected tier-2 union, 71 of 197 baselined files read as
  regressions on that basis; `packages/sim-bridge/src/secret.ts` arrives as `LF:20 LH:0`
  against a 100% mark. The flag is therefore usable only by a repo whose gate runs the full
  suite every time.

  The fix is to carry an exercised flag per file out of the union merge, which is the only
  stage that sees each input suite separately and already distinguishes real coverage from
  incidental instrumentation in `scrubIncidentalUnit`. Gating on whether the measured line
  total matches the baseline's is worse: the baseline stores a percentage, not a total, so
  the comparison has nothing to anchor to, and any edit to a file changes its total without
  saying anything about whether the run exercised it. Gating against a persisted full-run
  union rather than the per-commit one is worse too: it moves the check onto data that can
  be several commits stale, so it reports regressions against code that no longer exists
  and misses the ones a commit just introduced.

- **The coverage ratchet's documentation is behind its code.** `README.md` documents the
  baseline format as bare numbers, lists the per-file rules, and gives an env-var list
  ending at `COVERAGE_LINE_TOLERANCE`. Missing: the `COVERAGE_BRANCHES`,
  `COVERAGE_CHECK_ALL` and `COVERAGE_BRANCH_TOLERANCE` environment variables; the
  `--branches`, `--check-all` and `--branch-tolerance` flags; the `{ lines, branches }`
  per-file baseline form that a bare number still remains valid alongside; and that the
  absolute slack differs per metric — 5 lines against 2 branches. The
  `COVERAGE_REGRESSION_WAIVER_DROP` paragraph spells out a boundary case (a file falling
  from 100% to exactly 95%) that a float epsilon now tolerates, so the described edge is no
  longer where the boundary actually falls. In `scripts/coverage-ratchet-lib.mjs`,
  `checkOne`'s JSDoc has `branchTolerance` and `branches` inserted mid-sentence through
  `regressionWaiver`'s description, and its `@param` options type does not list either
  field.

- **A branch gate switches itself off silently when branch records vanish.** `branchPct`
  reports 100% for a file with zero branches, which is right for a file that genuinely has
  none. A file carrying a recorded branch figure that arrives with no branch records at all
  reads the same way and passes — which is what happens if a scrub drops them, an input
  loses instrumentation, or the branch union regresses. The line side treats the analogous
  case, a file absent from the lcov, as a regression to zero. The guard in `ratchetUp` (only
  recording a branch mark when `branchesFound > 0`) stops this from corrupting the
  baseline, so the damage is silence, not bad data. A fix has to tell a file that
  legitimately lost every branch to a refactor from one whose records merely disappeared —
  failing both would make a routine refactor unpassable. A loud warning naming the affected
  files is preferable to a failure.

## Profiles

- **Seven consumers cannot move to the tiered profile.** checklist, drop-notes,
  jbr-jazz, rowboat, rosa-house and sticky, plus rosa-house-signup when it exists
  as a worktree, stay on the flat `profiles/ts.yml` because they skip or replace
  checks through lefthook overrides, which `profiles/sci-tiered.yml` cannot accept
  (README, "Why zero overrides"). Five of them skip `ts-jazz-waist`, two replace
  checks only to point them at `packages`, and four add a repo check such as
  `schema-lock`. Moving them needs per-repo settings the profile reads from the
  environment, a skip list and extra checks per tier, in place of lefthook
  overrides.

- **Two consumers are pinned and get no changes made here.** jscad-ai-studio is
  pinned to v0.7.24 and ci-selftest to v0.7.26. ci-selftest's rc file also does
  not source `rc.sh`.

- **`rc.sh` gives a stale reason for setting `LEFTHOOK_OUTPUT` in the
  environment.** Its header says lefthook does not merge a top-level `output:`
  from a remote config. On 2.3.2 it does: a remote profile's `output: [summary]`
  took effect in a consumer, both under `lefthook run` and from the installed
  hook. Either move the default into the profiles or correct the comment.

- **`ts-comment-hygiene` is still opt-in in the tiered profile.** It runs only
  when `TS_COMMENT_HYGIENE=1`, the one check whose flat and tiered forms differ
  for a reason other than where the sources live. KinoQ (1 tracked file), rkr-blog
  (2) and wicketmap (1) still hold banned tags. Once they are clean, give the
  check one `run` in `profiles/checks.mjs` and delete the variable from the
  profile header and the README.

## Consumers

- **Rowboat's `ci/test` header claims a pre-push wiring that does not exist.**
  `ci/test:2-5` says "Wired into `git push` via the pre-push hook in
  lefthook.yml", but rowboat's `lefthook.yml` has no `pre-push:` block and
  neither does the `profiles/ts.yml` it pulls. Fix the comment or wire the
  hook; while here, confirm no other consumer carries the same stale claim.

- **rkrouter: move from mypy to pyright.** Replace `[tool.mypy] strict = true` with
  `[tool.pyright]` (strict if wanted) and fix the findings when its org-hooks pin
  (v0.7.25) is bumped.
