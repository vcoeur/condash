# AGENTS.md — {{ conception_name }}

{{ description }}

## General

<!-- condash owns this file down to the "end condash agents" line and overwrites it on `condash skills install`.
Write below that line, under "Specifics". -->

`## Specifics`, below, wins over this section where the two differ.

A conception is a Markdown tree condash manages: durable reference material under `knowledge/`, and dated work items (projects, incidents, documents) under `projects/`. Both trees are self-describing through their `index.md` files.

condash is the single parser for the tree. Creating, renaming or closing an item, changing its status or what it waits for, and setting up or removing a worktree go through a skill or a `condash` verb: done by hand, they silently break the dashboard. The text inside a file that exists is an ordinary edit: a note, a knowledge page, the steps and the timeline of a README. A new note or knowledge page follows its skill. `index.md` files are generated. You may edit an introduction, or the description and tags of a row: remove its `<!-- draft -->` ending, or condash rewrites the row.

### Layout

- Tree roots: [`projects/index.md`](projects/index.md), [`knowledge/index.md`](knowledge/index.md).
- Skills — drive each kind of work through its slash command: `/projects` (project / incident / document mutations), `/knowledge` (durable reference material), `/pr` (pull requests), `/applications` (app registry), `/notes` (the notes of an item, in Markdown or HTML — findings, plans, designs, reviews, mockups). Invoking it loads the skill — don't open the file to use it.
- [`.condash/settings.json`](.condash/settings.json) — per-conception config overrides. Read paths with `condash config get workspace_path` / `worktrees_path`; never hardcode `~/src/...`.

### Workflow

Work that changes a repo, or that someone will resume or cite later, belongs to a project. An answer in the chat or a simple reading needs none. The `projects` skill has the details.

- **Work in the project that covers it. When none covers it, open one first**, with `/projects` (or `condash projects create`): its README is the unit of tracking and the cold-recovery record.
- **Keep it current as you go.** Update the status, the steps and a dated timeline entry at each event, as the `projects` skill says.
- **Code edits go in the project's worktree**, never the main repo checkout. Set one up with `/projects worktree setup <branch>`, which runs `condash worktrees setup`. Edit a main checkout only when explicitly asked, or for the repos that the `projects` skill names.
- **`now → review → done`.** A project is `now` while active, `review` once work ships and awaits an external signal (for example a PR merge), `done` when that signal lands.

### Committing

The **sweeper**, a timer that runs `condash sync run`, is the conception's **only committer**. Parallel sessions share one `.git/index` and the `index.md` files, and their pushes would race.

- **Everything you write here that is not gitignored is committed and pushed by the next sweep**, a scratch export or a screenshot included. Put scratch in a path that this conception's `.gitignore` covers, or outside the tree.
- **Agents never run a `git` command that changes files, the index, the history or a remote** (`add`, `commit`, `mv`, `restore`, `stash`, `pull`, `push`…), nor any `condash sync` verb. Not to save a README, not to close an item. Reading is fine: `log`, `show`, `git --no-optional-locks status`, `git -c diff.autoRefreshIndex=false diff` (plain `status` and `diff` can write to the index).
- **The sweeper waits** until a file has been left alone for a while (90 s by default), so a live edit is never committed half-written.
- **A repo worktree is a different tree.** `<worktrees_path>/<branch>/<repo>/` is not the conception: commit and push there as normal.

### Generated layers — never hand-edit

- **Skills** under `.agents/skills/` ship from condash and are refreshed by `condash skills install`. To change one, edit it in condash. A conception may add its own skills; condash leaves those alone.
- **Harness views** (`CLAUDE.md`, `.kimi/AGENTS.md`, the per-harness skill dirs, …) are compiled from `AGENTS.md` + `.agents/` at launch and gitignored. Edit `AGENTS.md`; the views follow. A rule written into a view is discarded on the next launch, with no error — so a view is never a destination.
- **Where a durable rule goes.** Instructions that must load every session — workflow rules, team conventions, pre-skill behaviour — go in this conception's `AGENTS.md`, under `## Specifics`. An app's own internals go in that app's `AGENTS.md`. Reference material you look up goes in `knowledge/` through `/knowledge`. Never a harness view, never agent auto-memory.

<!-- end condash agents -->

## Specifics

Conception-specific content lives here, below the marker. condash never reads or rewrites it.

### Notes

Notes live in `notes/` as flat files: `NN-<descriptive-slug>.md`, or `NN-<descriptive-slug>.note.html` for an HTML note (older ones end in `.mdx`). `/notes` writes both. When a note needs supporting files, place them in `notes/NN-<slug>/` (directory named after the note without extension). Keep the item root flat: `README.md` is the only file allowed at the project folder root.
