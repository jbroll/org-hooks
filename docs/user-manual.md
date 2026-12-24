# org-hooks user manual

## `land`

```
land [BRANCH]
land --checkpoint [COMMIT]
```

Fast-forwards `main` in a repo's main checkout onto `BRANCH`, resets `BRANCH`'s worktree to the
new `main`, pushes `main` to `origin`, and runs the repo's post-land hook. `BRANCH` defaults to the
branch checked out in the current directory's worktree. It runs from any worktree of the repo or
from the main checkout.

The main checkout is the parent of the repo's common git dir (`git rev-parse --git-common-dir`),
so every worktree of a repo lands into the same place.

`BRANCH` may be checked out in the main checkout itself. `land` then rebases it there, switches
the main checkout to `main` before the merge, and skips the reset in step 8. The main checkout
ends on `main` at the landed tip. While the main checkout is on any other branch, every land in
the repo is refused.

### Order of operations

1. Refuse `main` and a detached HEAD with no `BRANCH` given.
2. Take an exclusive `flock` on `<common git dir>/land.lock`, waiting up to `LOCK_TIMEOUT`
   seconds (default 900) and saying so when it has to wait. Each repo has its own lock, so lands in different repos never wait on
   each other. The lock is taken before any state is read: an edit made while waiting is caught
   by the checks below instead of being thrown away by the reset in step 8.
3. Check, in order, and stop with an error on the first failure:
   - the main checkout is on `main` or on `BRANCH`
   - the main checkout has no uncommitted changes to tracked files
   - `BRANCH` is checked out in a worktree or the main checkout, and that directory exists
   - that worktree has no uncommitted changes to tracked files
   - the repo is gated or has opted out, as described under
     [Gated and ungated repos](#gated-and-ungated-repos)
   - `BRANCH` has commits ahead of `main`
   - `BRANCH` is rebased onto the current `main` (its merge base is `main`'s head). If it is
     behind, `land` runs `git rebase main` in the worktree. A conflict stops the land with `main`
     untouched and the worktree mid-rebase; the error lists the conflicted files and the commands
     to resolve and continue, or to abort. After a clean rebase `BRANCH` must still have commits
     ahead of `main`.
4. In a gated repo, run the repo's `pre-commit` hook if the branch was rebased, as described under
   [Checks after a rebase](#checks-after-a-rebase).
5. Run `scripts/pre-land` from the worktree, if it is executable. A non-zero exit stops the land
   with `main` untouched.
6. `git merge --ff-only BRANCH` in the main checkout, after `git switch main` if the main
   checkout was on `BRANCH`.
7. Check that `main`'s new head is `BRANCH`'s head.
8. `git reset --hard main` in the worktree. Skipped when `BRANCH` was in the main checkout.
9. `git push origin main`. simple-ci bases every job on `origin/HEAD`, so a stale `origin/main`
   makes CI test against an old base.
10. Run `scripts/post-land` from the main checkout, if it is executable.
11. Warn if the main checkout has tracked changes, since the next land would refuse. Untracked
    files are ignored, as they are by the checks in step 3.
12. Say `CHECKPOINT DUE` if a checkpoint review is due. See [Checkpoints](#checkpoints).

The land is complete after step 8. A failure in step 9 or 10 is reported with the command to
re-run and makes `land` exit 1, but nothing is rolled back.

`land` unsets `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_COMMON_DIR`,
`GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES` and `GIT_PREFIX` first. A commit hook
exports them, and a `land` started from one would otherwise act on the hooked repo.

### Checks after a rebase

Each commit passed the `pre-commit` hook on the `main` it was made on. A branch that needed no
rebase lands without running it again. After a rebase the code is combined with commits it was
never checked against, so `land` runs the hook once more, with `HEAD` on `main` and the branch's
whole diff staged. The lock is held while it runs.

This covers any rebase since the branch's tip was last on `main`: `land`'s own, one
resolved by hand after a conflict, and one made with `git rebase` before the land. It is read from
the branch's reflog.

- Pass: the land goes on. Files the hook restages, such as a formatter's fix, are added to the
  branch's last commit, and that commit runs the hook on them.
- Fail: nothing lands and `land` exits 1. The branch stays rebased in its worktree. Fix, commit and
  run `land` again, which repeats the checks.

The tiered profile's `fully-staged` check also refuses untracked files that git does not ignore.
Ungated repos run no checks.

### Gated and ungated repos

`land` looks at two files in the root of `BRANCH`'s worktree.

| `lefthook.yml` | `land-ungated` | Result |
|---|---|---|
| yes | no | Gated. `lefthook` must be on PATH (or `LEFTHOOK_BIN` must name an executable), and the repo's `pre-commit` hook must be the one `lefthook install` writes. A clone where `lefthook install` was never run commits unchecked, and this is the only place that catches it. |
| no | yes | Ungated. The lefthook checks are skipped and `land` prints `landing ungated: <reason>`. Every other step runs. |
| no | no | Refused. A repo that should be gated but was never set up looks like this. |
| yes | yes | Refused. Keep one. |

`land-ungated` is a plain text file whose first line says why the repo has no hooks. An empty
first line is refused.

The opt-out counts only when `land-ungated` is also on `main`. A branch that adds the file to a
gated repo is refused, so a branch cannot remove the gate it is about to pass through. To opt a
repo out, commit `land-ungated` to `main` directly, once:

```sh
echo "Tcl only, no org-hooks profile applies" > land-ungated
git add land-ungated
git commit -m "Mark the repo as landing without hooks"
git push origin main
```

To gate an ungated repo later, land a branch that deletes `land-ungated` and adds `lefthook.yml`,
after running `lefthook install`. That branch is held to the gated checks.

### Hooks

Both hooks are optional executables in the repo, run with these variables set:

| Variable | Value |
|---|---|
| `LAND_BRANCH` | the branch being landed |
| `LAND_MAIN_REPO` | absolute path of the main checkout |
| `LAND_WORKTREE` | absolute path of the branch's worktree, or of the main checkout when the branch is there |

| Hook | Copy that runs | Working directory | When | On failure |
|---|---|---|---|---|
| `scripts/pre-land` | the branch's, in the worktree | the worktree | after the checks, before the merge, under the lock | nothing lands; exit 1 |
| `scripts/post-land` | the landed one, in the main checkout | the main checkout | after the push | land and push stand; exit 1 |

Use `pre-land` for checks that depend on the machine rather than the code, such as a toolchain
version that would make `post-land` rewrite a lockfile. Use `post-land` to refresh the main
checkout, such as `npm install && npm run build` for local consumers that link its build output
through `file:` dependencies.

### Checkpoints

In a repo whose landed work is reviewed every so many commits, `land` keeps count. When a review is
due, the land ends with:

```
CHECKPOINT DUE: 61 commits since the last one. Follow /home/john/src/org-hooks/docs/checkpoint.md
```

[checkpoint.md](checkpoint.md) has the steps of the review.

`land --checkpoint` marks the tip of `main` with a tag, pushes the tag, and prints the commits to
review, from the checkpoint before to this one:

```
checkpoint marked; review 0394ba3..d150c3c
```

`land --checkpoint COMMIT` marks an earlier commit of `main`. The tag is named after the date and
hash of the commit, such as `checkpoint-20261224-0394ba3`. Running it twice changes nothing.

The first `land --checkpoint` starts the counting. Before it `land` says nothing about checkpoints.
A checkpoint that is due does not stop a land or change the exit status. It is due after 30
commits, or as set in the clone:

```sh
git config land.checkpointEvery 60
```

### Output

A land that needed no rebase prints one line:

```
landed wt/1 d150c3c..a0ce814 (+3), pushed
```

The output of git, the commit checks, `pre-land` and `post-land` goes to `<common git dir>/land.log`,
which holds the last land only. When a step fails, `land` prints the last 30 lines of that step, the
path of the log and the error.

Run `land` bare. In `land BRANCH | tail` the exit status is that of `tail`, so a failed land looks like
a success.

### Exit status

| Status | Meaning |
|---|---|
| 0 | landed, pushed, and `post-land` (if any) passed |
| 1 | refused before landing, or landed but the push or `post-land` failed; the output says which |

## Profile checks

`profiles/checks.mjs` lists every TypeScript, Python, Kotlin, Rust and shell check once.
`scripts/build-profiles.mjs` writes six files from it:

| File | Generated part |
|---|---|
| `profiles/ts.yml`, `profiles/python.yml`, `profiles/kotlin.yml`, `profiles/rust.yml`, `profiles/sh.yml` | the whole file; the header comment comes from `packs` in the list |
| `profiles/sci-tiered.yml` | the job lists between `# BEGIN generated checks: instant` / `# END generated checks: instant` and the same pair for `static`. The header, the base hygiene jobs, the tier structure and tier 2 are written by hand. |

```
node scripts/build-profiles.mjs           # rewrite the files that differ
node scripts/build-profiles.mjs --check   # write nothing; exit 1 naming each file that differs
```

To add or change a check: edit `profiles/checks.mjs`, run
`node scripts/build-profiles.mjs`, and commit the list and the regenerated
profiles in one commit. `scripts/build-profiles.test.mjs` runs `--check`, and this
repo's pre-commit hook runs the tests, so a hand edit to a generated part, or a
list edit without regenerating, cannot be committed.

### A check's keys

| Key | Meaning |
|---|---|
| `name` | the command name in the flat profile and the job name in the tiered one |
| `lang` | `ts`, `py`, `kt`, `rs` or `sh`: which flat profile the check goes in |
| `tier` | `instant` or `static`: which local tier of `sci-tiered.yml` it goes in. Checks keep the list's order. |
| `glob`, `run`, `stage_fixed` | written to lefthook as they are |
| `comment` | lines written above the check |
| `flat`, `tiered` | the keys that differ between the two families. A key under one must be under the other and not at the top level. `comment` is the exception: a family's comment lines follow the shared ones. |
| `only` | `flat` or `tiered`, for a check that one family does not have |

`run` takes three shapes. A one-line string is written quoted. An array is written
as a folded block, which lefthook reads as the lines joined by single spaces. A
string holding newlines is written as a literal block and must end with one
newline. The generator stops on a key it does not know, so a check that needs
another lefthook key such as `env` or `exclude` needs the generator taught to
write it first.

## Shell checks

`profiles/sh.yml` runs `scripts/check-shell.sh` twice, in parallel, on the staged files. The
checks are not in `profiles/sci-tiered.yml`: the repos on that profile would be blocked at once by
findings in old scripts.

| Check | Runs | Fails on |
|---|---|---|
| `sh-syntax` | `sh -n`, `bash -n` or `dash -n`, whichever shell the file names | a syntax error |
| `sh-lint` | `shellcheck` | the findings below |

A staged file is a shell file when its first line runs `sh`, `bash`, `dash` or `ksh`, directly or
through `env`, with or without options. A file with no `#!` line is one when its name ends in `.sh`
or `.bash`, and its syntax is checked by `bash`. Everything else is ignored, including zsh and fish
scripts, symlinks, deleted files and binary files. `sh-syntax` skips ksh files, whose syntax errors
`sh-lint` reports.

`sh-lint` fails on every shellcheck error and warning except these:

| Off | Finding |
|---|---|
| SC1090 | the path of a sourced file is not constant |
| SC2148 | no first line, as in a file that is sourced |
| SC2155 | `local x=$(cmd)` hides the status of `cmd` |
| SC2337 | `grep -q` in a pipeline under `pipefail` |

Of the notes and style advice only SC2086, an unquoted variable, fails the commit. The others are
not printed. Each finding is one line, `file:line:column: severity: message [code]`.

A repo turns off more rules in a `.shellcheckrc` at its root (`disable=SC2034`), or for one line
with `# shellcheck disable=SC2034` above it. With a shell file staged and no `shellcheck` on PATH,
`sh-lint` fails and names the package to install.

To run both over a whole repo:

```sh
git ls-files -z | xargs -0 "$ORG_HOOKS/scripts/check-shell.sh" syntax
git ls-files -z | xargs -0 "$ORG_HOOKS/scripts/check-shell.sh" lint
```
