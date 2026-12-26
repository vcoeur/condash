# /projects — update

Append notes, bump status, add timeline entries on an existing item. The CLI owns status writes and the dirty-marker; the skill handles editorial decisions and free-form notes.

Trigger: `/projects update <slug>` or implicit ("add a note to <slug>", "change <slug> status to review").

## Steps

1. **Resolve slug:** `condash projects resolve <slug> --json`. Exit code 6 → ambiguous (the JSON `data.candidates` carries the disambiguation list).

2. **Read the item:** `condash projects read <slug> --with-notes --json`. Use `data.title`, `data.kind`, `data.status`, `data.steps`, and `data.notes[]` to understand current state.

3. **Decide the write:**

   - **New finding** → write a `notes/NN-<slug>.md` or `notes/NN-<slug>.note.html` file through `/notes` (next available number from `data.notes[]`). When a note needs supporting files, place them in `notes/NN-<slug>/`. Then point to it from the README:
     - Under `## Notes`, one line with the note's actual extension: `` - [`notes/<name>.md`](notes/<name>.md) — <one-line hook>. `` or `` - [`notes/<name>.note.html`](notes/<name>.note.html) — <one-line hook>. ``.
     - When a step has this note behind it, end the step line with `— see note NN`, the two-digit prefix of the note: `- [ ] do X — see note 02`.
     - When the note is a designated deliverable, a line under `## Deliverables`: [SKILL.md](SKILL.md) says what counts as one and gives the form of the line.
   - **Status change** → `condash projects status set <slug> <value> --json`. CLI validates the enum, rewrites the header line idempotently, touches `projects/.index-dirty`. Record it in the timeline entry of the event that caused it, and add a separate entry only when no other entry covers it. A move into or out of `done` already writes a `Closed.` / `Reopened.` entry: give the outcome in `--summary` (one line) instead of adding a second entry.
   - **Who moves it next** → `condash projects next set`, when what the project waits for changes: see [below](#who-moves-the-project-next). No timeline entry.
   - **Field edit** (Apps, Branch, Severity, …) → edit the header line + a timeline entry if material. Run `condash dirty touch projects --json` if Apps or Branch changed.
   - **Step completion** → flip `[ ]` → `[x]` (or `[~]`/`[!]`). Record the flip in the timeline entry of the event that caused it — one entry per event, not one per flip.
   - **Follow-ups parked elsewhere** → put under `## Notes` or `## Follow-ups`. If kept in `## Steps` for visibility, tag with `(outside this item)`, `(out of scope)`, `(follow-up)`, or `(tracked in <slug>)` so `/projects close` doesn't flag them.

4. **Timeline entries.** `<YYYY-MM-DD> — <what happened>`, in a few sentences: what happened, how it ended, and the evidence that proves it (a test count, a commit, a PR). Do not narrate how you got there (commands run, things checked and found unchanged), and do not list every value observed — keep the one or two that prove the outcome. Detail goes in a note about that work, which the entry names: the note that already covers it, or a new note whose name describes a subject (`NN-tls-rollout`), not an event or a date (`NN-2026-10-28-deploy-details`). Never repeat the note in the entry, and never create a note only to hold the rest of an entry.

5. **Worktree check.** If the update involves code and `branch` is set, enforce branch isolation (edits go through `<worktrees_path>/<branch>/<repo>/`).

## Who moves the project next

`next` says what the project waits for **now**. A write replaces the state, the reason and the blocking projects together, so first read all three (`next`, `nextReason`, `nextBlockedBy` in `condash projects read <slug> --json`), then write what is new **and** everything you read that still holds.

Write it at these moments only. Anything else, such as adding an unrelated note, leaves it as it is.

| Moment | Write |
|---|---|
| What the project waited for arrives (an answer, a delivery), even if you only record it | What it waits for now |
| You take up the project's own work (its steps) | `working`, and remember what you read: this erases it |
| You stop that work, whatever the reason | What it waits for now, including everything you read at the start that is still unanswered or still blocks |
| Nothing is left to do, or the project is closed | `clear` |
| The project is reopened | What it waits for now, or `clear`: the state from before the close is back |

If it already says `working` and you did not set it, another session may be on the project, or one stopped without a word. Ask the user before you take it up, unless they have just told you to continue this project.

What it waits for now is one of these:

- **The user**, even if other things are awaited too; the reason then names them all: `condash projects next set <slug> user --reason "Choose option A or B in note 02"`
- **Something else**: `condash projects next set <slug> blocked --by <slug-a>,<slug-b>`, or `--reason "<what>"` when it is not a project, or both. A project that is `done` no longer blocks.
- **Nothing**, an agent can go on: `condash projects next set <slug> agent`. This does not authorise anyone to start: wait until the user asks.

The reason is one line that the user understands without opening the project: name the decision or the action, not "waiting". Always use the command, never edit these lines by hand. It refuses a README with an old bold-prose header: `condash projects rewrite-headers` converts **every** old header of the tree, so ask the user before running it.

## Rules

- Read before writing.
- One topic per note file.
- Don't commit.
- **README structural fields** (`Date`, `Status`, `Steps`, `Timeline`, …) are always English — condash parses them by name. **Note and other-doc headings follow the body language**: a non-English note has non-English headings too.

## Promoting durable knowledge

After every notes write — not just at close — re-read the paragraph you just wrote and apply the three-yes durability test (canonical definition: the `/knowledge` skill's `promotion.md`):

1. Does it hold beyond this task? (Not specific to the in-flight work.)
2. Does it apply to more than one app, or to the ecosystem?
3. Does it stay true regardless of the current PR's outcome?

Three yes → invoke `/knowledge update` now (don't wait for `/projects close`), link the resulting body file under `## Notes` in the project README, and stamp the origin paragraph in the note: `**Transferred:** YYYY-MM-DD → <knowledge-path>`. Any no → leave it in `notes/` only.

Catching durable findings at write-time keeps `knowledge/` fresh while context is loaded; deferring them all to `/projects close` risks losing the fact in heuristic-grep blind spots. `/projects close` still performs a final pass and stamping for anything that slipped through.

### Deferred promotion — when the *only* failing answer is #3

A finding can be durable (#1) and cross-cutting (#2) yet fail #3 because its truth is *established by this PR* (a field rename, a new convention, a behaviour the change introduces) — until the PR merges, writing it to `knowledge/` would assert something a review could still invalidate. Don't promote it, but don't silently drop it either: record a **deferred promotion** so it gets re-tested after merge.

Append a `## Timeline` entry carrying the open marker, naming the fact and the candidate location:

```
- YYYY-MM-DD — [knowledge-recheck:pending] <fact one-liner>; re-test after PR #NNN merges → candidate knowledge/<path>.md
```

When the PR merges, re-run the three-question test. Whatever the outcome — promote via `/knowledge update`, or drop because it didn't survive review — append the closing marker:

```
- YYYY-MM-DD — [knowledge-recheck:done] promoted → knowledge/<path>.md   (or: dropped — <reason>)
```

The `check-knowledge-deferred` audit check (`condash audit`, `/knowledge verify`) flags any `[knowledge-recheck:pending]` not matched by a later `[knowledge-recheck:done]`, **including in `done` projects** — so a deferral closing the project doesn't bury it. Matching is by chronological order (each close resolves the most recent open), so re-deferral and multiple concurrent deferrals both work.
