---
name: projects
description: Manage projects, incidents, and documents in the conception tree (`projects/YYYY-MM/YYYY-MM-DD-slug/`), plus the worktrees that back their code work. Every mechanical operation goes through `condash`. Invoke as /projects <action> [args].
---

# /projects — conception items + worktrees

Every conception item — feature project, incident, or document — lives at `projects/YYYY-MM/YYYY-MM-DD-slug/` with a `README.md` and a `notes/` directory. Items never move once created; the `status` field alone signals done-ness.

The skill is editorial only. **Every mechanical step shells out to `condash`.** This guarantees one parser owns every read and write of the tree — the dashboard, the CLI, and this skill all see the same canonical view.

## Command surface

```
/projects <action> [args]
```

| Action     | Trigger                                                                     | Details file               |
|------------|-----------------------------------------------------------------------------|----------------------------|
| `list`     | `/projects list [kind=<k>] [status=<s>] [apps=<a>] [branch=<b>] [parent=<slug>] [next=<n>]` | [retrieve.md](retrieve.md) |
| `read`     | `/projects read <slug>`                                                     | [retrieve.md](retrieve.md) |
| `search`   | `/projects search <keyword>`                                                | [retrieve.md](retrieve.md) |
| `validate` | `/projects validate [<slug>]` — header sanity check                         | [retrieve.md](retrieve.md) |
| `export`   | `/projects export <slug>` — one HTML file to send to someone               | [retrieve.md](retrieve.md) |
| `create`   | `/projects create <kind>` — kind ∈ {project, incident, document}            | [create.md](create.md)     |
| `update`   | `/projects update <slug>`                                                   | [update.md](update.md)     |
| `close`           | `/projects close <slug>`                                                    | [close.md](close.md)       |
| `check-knowledge` | `/projects check-knowledge <slug>` — signal; `--record` stamps the dated marker after a real review | [close.md](close.md)       |
| `reopen`          | `/projects reopen <slug>` — done → now (or `--status <s>`)                  | [close.md](close.md)       |
| `index`           | `/projects index`                                                           | [index.md](index.md)       |
| `worktree` | `/projects worktree <setup\|remove\|check\|list\|status> [branch]`          | [worktree.md](worktree.md) |

Reading a file directly is always fine. **Writing** follows the shipped `## General` region of this conception's `AGENTS.md`: creating, renaming or closing an item, changing `status` or `next`, and setting up or removing a worktree go through this skill or a `condash` verb. The text inside a file that exists is an ordinary edit: the body of a note, or the README lines that [update.md](update.md) tells you to edit.

One-off CLI verb without a skill action: `condash projects backfill-closed [--dry-run]` appends a `Closed.` timeline entry to legacy done items missing one. Run by hand on a tree-wide migration; the action isn't surfaced because it's not part of the day-to-day flow.

## README header

```markdown
---
date: YYYY-MM-DD
kind: project    # or incident | document
status: now      # now | review | later | backlog | done
apps:
  - app1
  - app2/sub-path
branch: branch-name   # optional
base: branch-name     # optional
parent: 2026-07-15-plan-slug   # optional — the plan this project spins off from
next: blocked         # optional — user | agent | working | blocked
next_reason: "One line that says why"   # optional
next_blocked_by:      # optional, only with blocked — projects that must be done first
  - 2026-07-15-other-slug
---

# <Title>
```

Legacy bold-prose headers (`**Date**: …`, etc.) are still accepted by the parser; YAML is canonical.

Status meanings:

- `now` — actively being worked on.
- `review` — code shipped or proposal drafted; awaiting an external signal (PR merge, deploy, stakeholder ack) before close. Closes on signal, reverts to `now` if negative.
- `later` — queued; will be picked up.
- `backlog` — acknowledged but not scheduled.
- `done` — finished. Folder does not move. A completed knowledge-promotion review is acknowledged only when `Checked knowledge promotion` is its last timeline entry; without that explicit acknowledgement, or after a later entry, `condash audit --include check-knowledge` reports it.

Kind-specific additions (incidents only): `environment: <PROD/STAGING/DEV>`, `severity: <low/medium/high — impact>`.

`apps` is a YAML list (one entry per line). `branch`'s value is authoritative. `date` always matches the month directory — changing it requires a `git mv`, which is the user's step (agents run no `git` command that writes in the conception checkout).

`parent` links a spin-off implementation project to the plan it derives from — its value is the parent item's slug (short or full dated form; `condash projects create --parent <slug>` resolves and stores the canonical dated slug, rejecting a slug that doesn't resolve). The reverse edge is never stored: a plan's subprojects are derived by scanning, shown in the dashboard as a "Subprojects" section on the parent and a "Part of …" banner on each child. List a plan's children with `condash projects list --parent <slug>`.

`next` says who or what moves the project next, which `status` does not:

- `user` — only the user can: a decision, a test, an approval, a release. Needs a reason.
- `agent` — nothing blocks it; an agent could start or continue. **It does not authorise you to start.**
- `working` — an agent is on the project's steps now, not just adding a note. The reason names what is still open, if anything.
- `blocked` — something else must come first. Name the blocking projects when it waits only for projects; otherwise give a reason alone that names everything. Once all the blocking projects are `done`, condash shows the block as lifted, whatever the reason says; the README does not change.

condash ignores the three fields on a `done` project, and shows them again once it is reopened. Write them only with `condash projects next set` / `clear`, never by hand: an unquoted colon in the reason makes condash lose the whole header. When to set them: [update.md](update.md).

## Deliverables

A `## Deliverables` section lists **only the outputs you explicitly designate as deliverables** — not every artefact the work produces or touches. Intermediate files, scratch renders, supporting notes, and incidental outputs stay out of the section (and so off the project card and the Deliverables pane); when unsure, leave it off and ask. condash renders the listed ones on the project card and in the **Deliverables** pane, and opens each by type. One bullet per item, in one of two forms:

```markdown
- [<label>](<target>) — <optional comment>      # local file or http(s) URL
- [[<slug>]] — <optional comment>                # wikilink (or [[<slug>|<label>]])
```

- **Target** — a local file relative to the item's directory (any extension: pdf, md, html, image, …), an `http(s)://` URL kept verbatim, or a `[[slug]]` wikilink to another conception item. `mailto:` and in-page `#anchor` links are ignored.
- **Comment** — optional, after ` — ` (or `-` / `:`); shown next to the label in the Deliverables pane.
- **Opens by type**: wikilink → navigates within condash; URL → external browser; `.pdf` / `.html` → in-app viewer; `.md` → read-only; anything else → OS default app.
- Links **are allowed** here — this is the one README section exempt from the "no links in `## Steps`" rule, because deliverables are meant to be links.

## Slug resolution

Item folder names match `^\d{4}-\d{2}-\d{2}-[a-z0-9-]+$`. `<slug>` accepts three forms:

- Full dated: `2026-04-17-foo`
- Short: `foo` (substring after the date prefix)
- Month-qualified: `2026-04/2026-04-17-foo`

`condash projects resolve <slug> --json` returns the canonical match (or `AMBIGUOUS` with the candidate list).

## Branch isolation

Code work needs a `branch` field and its worktree, unless the user asks for the main checkout or the repo is one of the two kinds below. With no `branch` yet, add one to the header, then set up the worktree.

1. Code edits go through the worktree at `<worktrees_path>/<branch>/<repo>/`. Both paths come from `.condash/settings.json` at the conception root (`condash config get worktrees_path`, `condash config get workspace_path`).
2. **Do not edit code in `<workspace_path>/<repo>/`** — those are the main checkouts on different branches.
3. Use `condash worktrees check <branch>` to inspect state, `condash worktrees setup <branch>` to create, `condash worktrees remove <branch>` to clean up. `condash worktrees mismatch` lists every active item declaring a `branch` that has no on-disk worktree — run it when something feels off.

Two kinds of repo are edited in their main checkout: one with a `pinned_branch` in `.condash/settings.json`, and one whose own `AGENTS.md` says to work on its main branch.

## Shared rules

- Read before writing.
- Notes go in `notes/` as `NN-<descriptive-slug>.md`, or `NN-<descriptive-slug>.note.html` for an HTML note (older ones end in `.mdx`). `/notes` chooses the format and writes them. When a note needs supporting files, place them in `notes/NN-<slug>/` (directory named after the note without extension).
- **README structural fields** (`Date`, `Status`, `Steps`, `Timeline`, …) are always English — condash parses them by name. **Note and other-doc headings follow the body language**: a non-English note has non-English headings too.
- **Do not commit or push.** The `## General` region of this conception's `AGENTS.md` owns this rule — read it there. What is specific to closing an item: a sweep that introduces the `Closed.` timeline entry mints the `Close <slug>. Outcome: …` subject itself, so there is nothing to write by hand.
- `## Steps` stays high-level (3–8 milestones). Per-file work goes in `notes/`. Each step line is **one short sentence** — the Projects tab card renders the steps verbatim, and verbose lines blow up the card height. Long-form scope, suggested wording, and acceptance criteria belong in a notes file at `notes/NN-<descriptive-slug>.md` or `notes/NN-<descriptive-slug>.note.html`, not in the step line itself. A `## Step details` section in the README is acceptable only for short clarifications that fit in a few lines; anything longer goes to notes.
- **Link steps to their notes.** A step that has a backing note names it, and a `## Notes` section near the bottom of the README indexes every note (`.md`, `.note.html`, `.mdx`): [update.md](update.md), step 3, gives both lines. The README stays a thin coordinator — Goal, Scope, milestone Steps, Timeline, Notes index — and the cold reader can jump straight from a step to its detail.
- **No links inside step lines.** No markdown `[label](path)` and no wikilinks (`[[…]]`) — the card renderer surfaces them as raw text and they wrap unhelpfully. The `— see note NN` ending is plain prose, which is fine; a backticked code/path token in essential cases is fine too. Put the actual link in `## Notes` (or `## Step details` when used) and have the step line refer to it by name.
- **Knowledge promotion check.** An ordinary `condash projects close` does not record `Checked knowledge promotion`. After the real review, either close with `--knowledge-checked` or, for an already-done project, run `condash projects check-knowledge <slug> --record` — never hand-type the marker. Both write it last; a later entry invalidates the acknowledgement. The gate itself is defined once, in the `/knowledge` skill's `promotion.md`; the close-time sequence is in [close.md](close.md).
- **Transfer stamps** (`**Transferred:** YYYY-MM-DD → <knowledge-path>`) mark passages promoted to `knowledge/`. Historical, never expire.
- Status markers in checklists: `[ ]`, `[~]`, `[x]`, `[!]`, `[-]`.
- **Project folder root**: the only file at the root of an item folder is `README.md` — everything else lives in a subdirectory. `notes/` holds the narrative content (numbered `NN-*.md`, `NN-*.note.html` or older `NN-*.mdx` notes, plus `.pdf` / images when they support a note). `local/` is for raw inputs and intermediate renders: check that this conception's `.gitignore` covers it, or they are committed and pushed. **Sibling directories** alongside `notes/` and `local/` (`scripts/`, `pictures/`, `files/`, `deliverables/`, …) are fine when they organise topic-specific assets that don't fit `notes/` — keep them flat next to `notes/`, don't fold them under it. A loose file at the root (a stray `rapport.md` / `rapport.pdf` pair, a deliverable PDF, …) belongs in `notes/`, or in a sibling like `deliverables/` if that's where it actually lives — not at the root.

$ARGUMENTS
