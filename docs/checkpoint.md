# Checkpoint review

`land` has said `CHECKPOINT DUE`. Do these steps in order, before starting any other new work.
Work that already runs goes on.

1. Run `land --checkpoint` in the repo. It marks the tip of `main` and prints the range to review,
   `OLD..NEW`.
2. Start three read-only reviewers at the same time, all three on that range. Each writes its
   findings to a file in the plan's workspace, with the evidence for each.
   - **Process**: what do the commits, briefs, reports and reviews show about how the work is run?
     Its brief is `~/.claude/skills/running-rounds/process-review.md`.
   - **Seams**: do the changes that landed separately work together? It runs probes on the paths
     where they meet, and on code that several of them use.
     It also counts, for each step that many files write (arguments, opening files, messages, test
     setup), the users of the shared piece and the hand-written copies, and gives the command that
     counts them. A sample of files is no answer.
   - **Checks**: could a broken program still pass a test, a gate or a comparison?
3. Go on with other work while they run. Lands are allowed.
4. When they report, verify each finding yourself, once if two reviewers have it.
   - A fault in the code gets a test that fails first, then the fix.
   - A process finding gets `Adopted: FILE WHAT CHANGED` or `Declined: REASON` below it in the
     review file. Make the adopted edits before you start the next worker.

The checkpoint is then finished. The count started again at step 1, and there is nothing to record.
