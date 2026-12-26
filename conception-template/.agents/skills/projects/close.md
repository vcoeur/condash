# /projects — close

Mark an item as `done`. Under the flat layout, this is a status change only — no folder move. The whole ritual is **write-files-only**: the sweeper picks the close up on its next tick and mints the `Close <slug>. Outcome: …` milestone commit.

Trigger: `/projects close <slug>`.

## Steps

1. **Resolve slug:** `condash projects resolve <slug> --json`.

2. **Read state:** `condash projects read <slug> --with-notes --json`. Use `data.steps`, `data.status`, `data.notes[]` to assess.

3. **Sanity check.** If any step is still `[ ]` or `[~]` and the user hasn't said the item is done despite incomplete steps, ask:

   > "Steps N and M are still open. Close anyway, mark them done, or leave the item in `review` status?"

   Ask too when `data.next` still names something awaited, or is `working` and you did not set it (another session may be on the project): closing erases it.

   **Exception — intentional deferrals.** Treat as silently complete any step whose text carries `(outside this item)`, `(out of scope)`, `(follow-up)`, or `(tracked in <slug>)`.

4. **Knowledge promotion review.** Editorial step — the agent reads, the CLI is a backstop.

   a. **Read the README and every note body (`.md`, `.mdx`, `.note.html`)** returned by step 2's `read --with-notes` (an HTML note comes back as its visible text), and apply the three-yes durability test to each candidate paragraph — canonically defined in the `/knowledge` skill's `promotion.md`, summarised here only to keep the sequence readable:

      1. Holds beyond this task? (Not specific to the in-flight work.)
      2. Applies to more than one app, or to the ecosystem?
      3. Stays true regardless of this PR's outcome? (Survives both merge and abandonment.)

      Three yes → keep. Any no → drop silently — **except** when the only failing answer is #3 (the finding is durable and cross-cutting, but its truth is *established by* the not-yet-merged PR). That is a **deferred promotion**, handled in sub-step (d), not a drop. Findings often hide outside the heuristic's reach — `## Description`, `## Steps` prose, `## Timeline`, or observation-phrased notes — so don't rely on the backstop alone.

   b. **Run the heuristic backstop:**

      ```bash
      condash projects scan-promotions <slug> --json
      ```

      Grep-walks `notes/*.md`, `notes/*.mdx` and the visible text of `notes/*.note.html` for `always|never|must|convention|rule|pattern|whenever|all (apps|sites|projects)` and returns `data.candidates[]` with `relPath`, `line`, `match`, and the surrounding `paragraph`. `line` is `null` for an HTML note: find the paragraph by its text. Re-apply the three-question test on anything new. Skip paragraphs already carrying a `**Transferred:**` stamp (in an HTML note, `Transferred:` in the same `paragraph`).

   c. **Present surviving candidates** (yours + new) as a numbered list with `<file>:<line>`, the exact paragraph, and the proposed `knowledge/` location (bucket-picking rubric in `knowledge/SKILL.md`). Per row: *"Promote to `knowledge/<path>`? (y / n / edit-first)"*.

   - **y** → `/knowledge update`, then stamp the origin paragraph with `**Transferred:** YYYY-MM-DD → <knowledge-path>` (in an HTML note, `<strong>Transferred:</strong> YYYY-MM-DD → <knowledge-path>` at the end of the same `<p>`, before `</p>`: a stamp in a paragraph of its own is not seen by the scan).
   - **edit-first** → refine wording or target, re-present, re-ask.
   - **n** → skip.

   Zero candidates from both reading and scan → say so and move on. Don't synthesise a prompt to fish for one.

    d. **Deferred promotions.** A candidate that fails *only* #3 (durable and cross-cutting, but its truth is established by this not-yet-merged PR) is not a drop — record it exactly as `/projects update` does: append a `[knowledge-recheck:pending]` `## Timeline` marker naming the fact, the blocking PR, and the candidate `knowledge/` path. The `check-knowledge-deferred` audit (`/knowledge verify`) re-surfaces it after the PR merges — **including in `done` projects**, so deferring at close never buries it. Marker format and the closing `[knowledge-recheck:done]` step live in [update.md](update.md) — use that form, not a prose checklist, or the audit can't see it.

5. **Worktree + branch cleanup.** If the item has a `branch` field:

   ```bash
   condash worktrees check <branch> --json
   condash worktrees remove <branch> --json
   ```

   `worktrees check` shows which repos still have worktrees on this branch. `worktrees remove` is **protected-set aware**: it only removes worktrees for repos in the closing item's `apps` that no other active item still claims on the same branch.

   The CLI does **not** delete local branches — that stays here so the `git -C <repo> branch -d` refusal can surface to the user. After `worktrees remove` reports success, for each `data.removed[].repo`:

   ```bash
   git -C <workspace_path>/<repo> branch -d <branch>
   ```

   If `-d` refuses (branch not merged), surface the message and **stop**. Don't fall back to `-D`. Don't touch the remote branch — `origin/<branch>` is GitHub's responsibility.

   **Record the cleanup in the README** so the facts live in the item: append one terse `## Timeline` entry naming what went away, e.g.

   ```
   - YYYY-MM-DD — Removed worktrees: <branch>/<repo>, …; deleted local branches: <branch> (<repo>).
   ```

    Nothing removed or deleted → no entry. Cleanup runs **before** the status flip so an explicit `--knowledge-checked` acknowledgement remains last.

6. **Flip status + append timeline.** If the README has a `next` by now, first clear it, or it would show again after a reopen. This writes no timeline entry:

    ```bash
     condash projects next clear <slug> --json
    ```

    Then close:

    ```bash
     condash projects close <slug> --summary "<one-line outcome>" --knowledge-checked --json
    ```

     The ordinary CLI command sets the status to `done` and appends `- YYYY-MM-DD — Closed. <summary>.` under `## Timeline`; it does **not** automatically attest to the editorial review. Only if step 4 was completed in this close, pass `--knowledge-checked`: it then appends `- YYYY-MM-DD — Checked knowledge promotion` after `Closed.` as the last entry. Skip `--summary` to land a bare `- YYYY-MM-DD — Closed.`. For an already-done item, complete the review and use `condash projects check-knowledge <slug> --record` instead.

7. **Refresh dirty indexes.**

   ```bash
   condash dirty list --json
   ```

   - If `data.projects.present` is true → `condash projects index --json`.
   - If `data.knowledge.present` is true → `condash knowledge index --json`.

8. **Report** what changed: status, knowledge promotions, worktrees removed, branches deleted, indexes refreshed. The sweeper mints the `Close <slug>. Outcome: …` milestone commit from the closing timeline entry on its next tick.

## Rules

- **No folder move.** Done items stay in their creation-month bucket.
- **No commits, no sync verbs** — the `## General` region of this conception's `AGENTS.md` owns the rule, including for `/commit`. Closing needs no exception: the sweeper synthesizes the milestone subject itself.
- **Transfer stamps are historical.** They never expire; no `/verify` action checks them.

## Reopen

Trigger: `/projects reopen <slug>` or "reopen <slug>".

```bash
condash projects reopen <slug> [--status <now|review|later|backlog>] [--summary "<reason>"] --json
```

Default target status is `now`. The CLI flips the status (in either YAML or bold-prose form), appends `- YYYY-MM-DD — Reopened. <summary>.` under `## Timeline`, and touches `projects/.index-dirty`. Skip `--summary` to land a bare `- YYYY-MM-DD — Reopened.` — but a reopen almost always has a reason (a deferred follow-up came due, an external signal landed, the close was premature), so pass one. If the item carried a `branch` whose worktrees were torn down at close time, offer `/projects worktree setup <branch>` afterwards — reopen is a status edit only, it never re-creates worktrees.

Then say what the project waits for now with `condash projects next set`, or `clear` it: a state left from before the close shows again. See [update.md](update.md#who-moves-the-project-next).
