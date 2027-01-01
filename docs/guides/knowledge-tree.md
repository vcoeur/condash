---
title: The knowledge tree · condash guide
description: Put durable reference material under `knowledge/` and see it render as a browsable pane.
---

# The knowledge tree

> **Audience.** Daily user.

**When to read this.** Your conception tree has grown, you keep writing the same note twice across items, and you want a place for durable reference material that outlives any one project.

`knowledge/` is a sibling of `projects/` under your conception root. condash walks it recursively and renders it as the **Knowledge** pane — a plain file explorer for durable docs that don't belong to any single item.

## What goes there

Unlike item notes (which belong to one project and age out of relevance when the project closes), `knowledge/` content is for material that stays useful across items:

- Team conventions, coding standards, decision records.
- Topic deep-dives written once and linked from many items.
- Per-app operational knowledge — how to run, deploy, debug.
- External reference material you want to keep offline with the rest of the tree.

If you find yourself copy-pasting the same explanatory paragraph into three different item notes, extract it to a knowledge file and wikilink into it instead (see [Link items with wikilinks](wikilinks.md)).

## Suggested layout

A shape that has held up in practice:

```
knowledge/
├── index.md                 # optional — overview / entry point
├── conventions.md           # team-wide rules, picked up from session
├── apps.md                  # short per-app descriptions
├── topics/
│   ├── index.md
│   ├── ops/
│   │   ├── index.md
│   │   └── dev-ports.md     # nested arbitrarily deep — condash doesn't cap depth
│   ├── security/
│   │   ├── index.md
│   │   └── legal-privacy.md
│   └── testing/
│       ├── index.md
│       └── playwright-sandbox.md
├── internal/
│   ├── index.md
│   └── helio.md             # per-app internal runbook
└── external/
    └── index.md
```

The three-folder split (`topics/`, `internal/`, `external/`) is not enforced by condash — it's a convention:

- **`topics/`** — cross-cutting technical reference. Sub-categorise further when it helps (`topics/ops/`, `topics/security/`, `topics/testing/`, …); condash renders any depth.
- **`internal/`** — per-app operational knowledge that only makes sense to the team.
- **`external/`** — references copied in from outside (upstream docs, vendor runbooks).

Put `conventions.md` at the root because it's the first thing a new teammate opens.

There is no cap on subdirectory depth — `knowledge/topics/ops/dev-ports.md` works the same as `knowledge/conventions.md`.

One consequence worth knowing before you nest deeply: **wikilinks key off the basename alone**, at any depth. `knowledge/topics/ops/dev-ports.md` is `[[dev-ports]]` and nothing else — the directories are not part of the link target, and two files with the same basename in different subtrees collide. See [Link items with wikilinks](wikilinks.md#how-a-target-resolves).

## How condash scans the tree

On every render condash walks `knowledge/` recursively:

- Every `.md` file becomes a node.
- A file named `index.md` becomes the **index card** for its directory — its title and first paragraph are shown at the top of that level.
- Non-markdown files are skipped.
- Dot-files and dot-directories are skipped.
- Empty subtrees (no `.md` anywhere below) are pruned so the explorer doesn't render lone headings.

Titles come from the first `# Heading` line of the file. If the file has no top-level heading, the filename (minus extension, spaces for hyphens) is used.

## The Knowledge pane

Knowledge is a **right-slot working surface**, sharing that slot with the other panes of the right bar. Open it from the right bar's **Knowledge** button (or **View → Working pane → Show Knowledge**) — the selection is persisted, so Knowledge is where you left it on the next launch.

The explorer shows the tree's top level as tiles, with subdirectories as collapsible folders:

![Knowledge pane — conventions.md tile plus Internal and Topics folders](../assets/screenshots/knowledge-pane-light.png#only-light)
![Knowledge pane — conventions.md tile plus Internal and Topics folders](../assets/screenshots/knowledge-pane-dark.png#only-dark)

Click a card to open the file. Click a folder header to expand it; the folder's `index.md` (if any) renders as an `INDEX`-badged summary row at the top of that level. Each directory header carries the count of `.md` files **directly** inside it — `INTERNAL 3`, `TOPICS 3`, `TOPICS · OPS 2` in the shot above. The tree root itself has no header and no total: what you see is the top level's contents, not a summary of them.

With the keyboard, `Tab` reaches the cards and the arrows of the folders, and `Enter` or `Space` acts on them. Closing a file gives the focus back to its card.

A card carries a bucket-coloured stripe (general / internal / topics / external, derived from the top-level directory), the file's title, and its first-paragraph summary.

### Notes save themselves

A note has no **Save** button. What you type in a Markdown note, and each answer in a [visual note](plan-documents.md), is saved one second after the last key, and at once when you leave the field, go to **Read**, close the note or press `Ctrl+S`. The top bar says **Saving…** from the first key, and **Saved** once condash has read the file again and found your text in it.

Nothing asks when you close a note, follow a link, go back, open another note, switch conception, reload, close the condash window or quit: the note is saved first.

- **If it cannot be saved**, or if the disk has not answered after five seconds, the top bar says **Not saved** and a red bar gives the reason. condash tries again every few seconds, and the red bar goes once your text is on disk. **Try again** does it now, and **Copy my text** puts what you typed on the clipboard. If you were leaving the note, it stays open and the red bar has one more button, **Discard**, which leaves without your last changes.
- **If the file changed on disk while you were typing**, nobody's text is overwritten. The file keeps the other version, and yours goes at once to a new file beside it, such as `02-plan-conflict-2026-12-30-0845.md`. You go on writing in that copy, at the same place, and **Open the other version** shows the other one. In a visual note, your answers are put into the new version of the file instead; a copy is made only when the same answer changed on both sides, or when its question is gone.
- **If the file was deleted** while you were typing, your text goes to such a copy too.
- **If a program replaces what you typed** and was already saved, as an agent can do that read the note before you typed, a visual note puts your answer into the new version again. A Markdown note shows the version of the program, and keeps yours aside: a line says so, **Show my version** shows your text below it, and **Copy my text** puts it on the clipboard. This happens each time a line that you typed or changed in this window is not in the new version as you wrote it, so also when a program corrects or tidies that line on purpose. Changes of other lines show nothing. The line stays until you press **Dismiss** or close the window; when several versions are kept, it starts with the oldest. A note that is closed is not protected.
    - Each version kept is a file named after the note, such as `02-plan-2026-12-30-084512.md`, in the `replaced-notes` folder beside the [`settings.json` of condash](../reference/config.md): `~/.config/condash/replaced-notes/` on Linux. It is never put beside the note. The newest 100 stay, for all notes together.
    - If that file cannot be written, the line says that only this window has your version: copy it before you close the window.
- **If the file is not valid UTF-8**, it is never saved, because some of its characters would be lost. The red bar says so.

Read-only documents are never written. A settings file is never saved by itself either: a half-typed one could stop condash from working.

### Open-document freshness

An open note, skill or text file follows its file:

- **When it changes on disk**, the note updates by itself. The paragraph you are reading, the selection, the caret and the search in the note stay where they are, as long as their text is still there, also when one save changes several places. After a very large change (more than 1000 places, or 100 in a file without formatting), the place can be lost. A file without formatting, such as a `.txt`, keeps its scroll position instead: lines added above move the text down.
- **While your last edits cannot be saved**, nothing is overwritten. The top bar says **Changed on disk**, and its **Reload** takes the version on disk once you press **Discard** in the red bar. If you undo your edits instead, the note updates.
- **When the file is deleted**, the top bar says **Deleted on disk** and the window keeps the last text. If you type in it, your text goes to a copy. **Reload** is off until the file is back. If the file comes back, the note follows it again.
- **When the file cannot be read again**, the top bar says **Changed on disk**; **Reload** shows the reason.

This holds also in `resources/local/`, in the `local/` folder of a project, in `docs/` or at the root of the conception, and when the folder of the file goes and comes back. When `projects/`, `knowledge/`, `resources/` or the skills folder itself is deleted and put back, as a `git checkout` can do, everything follows again after a few seconds at most. The skills of the User scope are outside of the conception and are not watched: they are checked when the condash window gets the focus, after a save, or with **Reload** in the menu of the window. A document outside the conception is read once and does not follow its file.

**Images.** The images of a document are read from the conception only, `resources/` and `local/` folders included, by a relative or an absolute path. In place of any other image, the document shows its alternative text with the mark of a missing image. A Mermaid diagram that names such an image stays as its source.

An image that an open document shows follows its own file. Only the image changes: your unsaved text or answers and your place in the document stay. A file that is half written does not replace the image. When the file is deleted, the document shows the mark of a missing image until it is back.

The other viewers follow their file too: see [visual notes](plan-documents.md) for the answers, and [the Resources pane](resources-pane.md#viewers-follow-their-file) for web pages, PDF and images. A drawing that is open in full screen keeps the images it had when you opened it.

### Verification stamps

A knowledge file can carry a **verification date** — the last time somebody checked its claims still hold. When present, the pane renders it as a `Verified <date>` chip on the file's card, and as a bare date on a directory's `INDEX` row, with the full date in the tooltip. The chip is colour-graded by age:

| Age | Reads as |
|---|---|
| under 90 days | fresh |
| 90 days – 1 year | stale |
| over a year | old |

That grading is the whole point of the mechanism: a knowledge tree with no freshness signal quietly rots, and a year-old runbook that *looks* the same as yesterday's is worse than no runbook. The CLI applies the same bar as the chip: `condash knowledge verify` (and the `stale-verification` audit check, which shares its engine) flags any stamp older than the freshness threshold of **90 days** — the same cutoff that turns the chip *stale* (`--max-age` on verify overrides it). The chip is a coarse glance for browsing, verify is the enforcement point, and the two agree on what counts as stale: a stamp that reads *stale* on the chip is the same stamp verify flags. The chip's over-a-year "old" tier is a display-only distinction for browsing — verify treats everything past the 90-day window as one stale class.

**A file may carry several stamps** — one per section is the recommended shape when sections were verified on different dates. Freshness is then judged on the **oldest** of them, so an aged claim cannot hide behind a recently re-stamped header, and every reader agrees on which date describes the file: the chip, `knowledge tree`, and `verify` all show the oldest. `verify` additionally names the newest stamp and its line, so a flagged file that *has* been partly re-verified reads as what it is — "section 4 is old", not "nothing here has been read in months".

### Creating files in place

The pane is not read-only. Every directory header carries two buttons:

- **`+ md`** — create a new Markdown file in that directory, naming it in a prompt. The new file opens straight away.
- **`+ dir`** — create a subdirectory.

Both write directly into the tree, so the tree stays the source of truth — there is no import step and no separate "add to index" action.

## Writing style

Three conventions that make the knowledge pane usable at scale:

- **Give every file a real `# Heading`.** Search weights an H1 hit twenty times a body hit, and the pane uses it as the card title — a file whose H1 is `# Notes` is unfindable and unreadable at once. A one-sentence "what this is" line under it becomes the card's summary.
- **Cross-link with wikilinks**, not relative paths. `[[pdf-pipeline]]` survives the file moving between subtrees; `../../knowledge/topics/pdf-pipeline.md` does not. Remember the target is the **basename only** — no directories, no `.md`.
- **Keep basenames unique across the tree.** Because wikilinks key off the basename, two `index.md`-adjacent files called `setup.md` in different subtrees are one collision waiting to happen.

Use `index.md` files as signposts, not walls of prose. Two lines of "what's here, pick the right subtree" is worth more than a comprehensive TOC — the explorer already shows the TOC visually.

## Gardening the tree

A tree that only ever grows quietly rots: duplicates accumulate, files outlive their purpose, and single-app notes drift in disguised as topics. `/knowledge garden` is the whole-tree improvement pass — it audits every body file for duplicates, app-docs-in-disguise, oversized or stub files, index/keyword quality, and stale or broken references, then proposes a ranked report of changes.

`garden` does not run anything new — it orchestrates the existing CLI verbs (`condash knowledge tree` / `verify`, `condash audit --include all`, `condash applications list`) plus a full read-pass of every file, and it applies only the batches you approve. Want the mechanical sweep alone — stamps, LFS, orphaned index entries, dangling links? That is `/knowledge verify`; `garden` subsumes its signals as the floor and adds the content-level read on top.

## Optional tree

> **Prototype note.** Knowledge opens from the right bar's **Knowledge** button and is the persisted right-slot choice.

The `knowledge/` directory is optional. When it's missing the pane renders an empty state — *"No knowledge/ directory under the selected conception path."* There's no setup step to "enable knowledge mode"; the directory's presence is the signal.

To start: `mkdir -p <conception_path>/knowledge` and add a `conventions.md`. Refresh the dashboard, and the tree appears.

## Search

Knowledge is one of the four Markdown sources in the **search modal** (`Ctrl+K` / `Ctrl+Shift+F`) — there is no History pane. Every `.md` under `knowledge/` is indexed at any depth, and ranking keys off *where in the file* the match landed: a hit in the H1 is worth twenty in the body. See [Search](search.md#ranking) for the weights.

## Next

- [Link items with wikilinks](wikilinks.md) — cross-link from an item's notes into `knowledge/` so the reference material is one click away.
- [Search](search.md) — find that convention you half-remember writing six months ago.
