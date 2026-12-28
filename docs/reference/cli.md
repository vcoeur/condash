---
title: CLI · condash reference
description: The condash command-line surface — list projects, search, manage worktrees, install skills, the CLI companion to the desktop dashboard.
---

# CLI

> **Audience.** Daily user and Developer.

`condash` is the command-line companion to the dashboard. A single binary on PATH dispatches both modes: bare `condash` (no args, or `condash gui`) launches the packaged Electron GUI; `condash <noun> <verb> [args]` runs the bundled CLI script with no window — output goes to stdout / stderr.

```
condash <noun> <verb> [args] [--flags]
```

The CLI exists because skills (`/projects`, `/knowledge`) and shell scripts need a programmatic surface that shares condash's parser, validator, and indexer — without re-implementing them in `bash + grep + sed`.

## At a glance

| Invocation | What it does |
|---|---|
| `condash` | Launch the packaged Electron GUI against the saved conception tree |
| `condash --help` | Print the top-level CLI help |
| `condash --version` | Print the CLI version |
| `condash <noun> <verb>` | Run a CLI verb against the resolved conception path |

For running condash from a source clone (`make install`, `make dev`, `make package`), see [Dev launch](../guides/dev-launch.md).

## How dispatch works

One binary, one launcher: the `condash` entry on PATH inspects its argv. With no positional argument (or with the literal `gui` first), it boots the Electron GUI. **Anything else** runs the bundled CLI script in plain-Node mode (no Chromium, no window) — the dispatcher is deliberately not noun-aware (`src/main/dispatch.ts`), so it is the CLI itself that reports an unknown noun and exits with code 2 (usage).

CLI nouns (Daily):

```
init   projects   knowledge   search   repos   applications   worktrees   audit   sync   logs   skills   mdx   notes   config   help
```

Maintenance — hidden from the top-level help's Daily list, fully functional:

```
dirty
```

`projects backfill-closed`, `projects rewrite-headers`, and `projects scan-promotions` are one-shot migrations marked `[internal]` in the top-level help; the invocations are unchanged.

A typo (`condash projct list`) reports an unknown noun and exits with code 2 (usage).

`code` is **not** a CLI noun: `condash code` reports `Unknown noun: code` and exits 2. The Code pane is GUI-only — the CLI equivalent is [`worktrees`](#worktrees) (`setup`, `check`, `mismatch`, `remove`), [`repos list`](#repos), and `audit --include worktrees` for the same lifecycle checks. And `condash --list` does not exist either: `--list` is not a valid flag, so there is no way to ask the CLI to enumerate its nouns — `condash help` prints them.

## Universal flags

Available on every noun:

| Flag | Meaning |
|---|---|
| `--conception <path>` | Override the conception root for this invocation only |
| `--json` | Emit a single JSON envelope on stdout |
| `--ndjson` | Emit one JSON object per line (streaming-friendly) |
| `--quiet`, `-q` | Suppress diagnostics on stderr |
| `--no-color` | Disable ANSI styling |
| `--help`, `-h` | Show help for this noun / verb |
| `--version`, `-v` | Show version |

`--json` and `--ndjson` are mutually exclusive. When neither is set, stdout is human-readable text.

## Exit codes

```
0  ok
1  runtime
2  usage
3  validation
4  not-found
5  no-conception
6  ambiguous
```

Code 5 means the CLI could not resolve a conception path — pass `--conception <path>` or set `lastConceptionPath` via `condash config set lastConceptionPath <path>`.

## Conception-path resolution

The CLI uses the following precedence, with explicit selections treated as hard choices:

1. `--conception <path>` flag.
2. `CONDASH_CONCEPTION_PATH` environment variable (legacy alias `CONDASH_CONCEPTION` still accepted).
3. `CLAUDE_PROJECT_DIR` environment variable (back-compat for Claude Code sessions).
4. Walk-up from the current working directory looking for `.condash/settings.json`, `condash.json`, or `configuration.json` next to a `projects/` directory.
5. `lastConceptionPath` in `${XDG_CONFIG_HOME:-~/.config}/condash/settings.json` (or platform equivalent).
6. Hard error (exit 5).

An invalid supplied `--conception`, `CONDASH_CONCEPTION_PATH`, or legacy `CONDASH_CONCEPTION` stops immediately with `NO_CONCEPTION` (exit 5), including the selected path and detection reason in the diagnostic. It never falls through to a different tree. A valid flag wins over environment overrides; the canonical environment name wins over the legacy alias. With no explicit selection, `CLAUDE_PROJECT_DIR`, the cwd walk and the saved path remain advisory fallbacks. Empty flag values retain the usage-error contract (exit 2).

Help/version and `condash init` do not require an existing resolved tree. `condash config conception-path --help` also bypasses resolution, but the ordinary `condash config conception-path` invocation resolves normally and only prints the selected path and source; an invalid explicit selection therefore fails with exit 5. It never sets a path. Change the saved path with `condash config set lastConceptionPath <path>`.

## Nouns

### `init`

Bootstrap a conception tree from the bundled template — the CLI equivalent of the GUI's first-launch init dialog ([Get started — first launch](../get-started/index.md#let-condash-build-the-tree-for-you)).

```bash
condash init              # initialise the current directory
condash init --path <dir> # initialise <dir> (created if missing)
```

`init` lays down the whole template: `AGENTS.md` (with the `{{ conception_name }}` / `{{ description }}` tokens filled from the target directory name), the shipped skills under `.agents/skills/`, `knowledge/`, `projects/`, and a `.condash/settings.json` materialised from the shipped `.example`.

Existing files are **never overwritten** — the same guarantee as the GUI init. Re-running `init` on an already-initialised tree creates nothing, reports the paths that were created (none) and that existing files were left untouched, and exits 0. The verb is the CLI cold-start fix: it is the one way to create a conception without launching the GUI.

### `projects`

Item lifecycle and reads.

| Verb | What it does |
|---|---|
| `list` | List items, optionally filtered by `--status`, `--kind`, `--apps`, `--branch`, `--parent`, `--next`, and sorted by `--sort` (`status` (default) \| `slug` \| `date`). `--parent <slug>` lists one plan's spin-off subprojects — the slug is resolved leniently, so a short form works. `--next user,blocked` keeps the items in one of these [states](readme-format.md#next), and prints under each one its reason and the items that block it, or that the block is lifted. In `--json`, every row has `next`, `nextReason`, `nextBlockedBy` and `nextLifted` |
| `read <slug> [--with-notes]` | Read one item by slug or path. `--with-notes` also returns the contents of the notes: `.md` and `.mdx` as written, `.note.html` as its visible text |
| `activity [--begin <YYYY-MM-DD>] [--end <YYYY-MM-DD>] [--format md]` | Generic project-tree activity over a date range (default: last 7 days): every `## Timeline` beat parsed into items + dated events + day/week/month/app indices. `--json` is the reusable data layer for digest tooling and dashboards; plain output is a one-look summary; `--format md` emits a no-frills markdown digest |
| `resolve <slug>` | Resolve a slug to its absolute path |
| `search <query>` | Full-text search across items, optional `--status` / `--kind` / `--limit` |
| `validate [<slug>]` | Validate header fields against the schema; pass `--all` for the whole tree, or `--path <readme>` to check one specific README (must be inside `<conception>/projects/`) |
| `status get <slug>` / `status set <slug> <new-status>` | Read or change the `status` field; a done-edge appends the same `Closed.` / `Reopened.` timeline entry as the verbs below, annotated with `--summary <text>` when given |
| `next set <slug> <value> [--reason "<text>"] [--by <slug-a>,<slug-b>]` / `next clear <slug>` | State [who or what moves the item next](readme-format.md#next), or remove that. [↓](#next) |
| `close <slug>` | Set status to `done` (or `--status <name>`) and append a `Closed.` timeline entry, annotated with `--summary <text>` when given. Ordinary close does **not** record a knowledge-promotion acknowledgement. Pass `--knowledge-checked` only after the editorial review and only with a `done` target; it appends dated `Checked knowledge promotion` after `Closed.` as the last timeline entry. `--no-touch-dirty` skips touching `projects/.index-dirty`, for a caller that regenerates the indexes itself |
| `reopen <slug>` | Move `done` back to `now` (or `--status <s>`) and append a `Reopened.` timeline entry, annotated with `--summary <text>` when given |
| `backfill-closed [--dry-run]` | Append a `Closed.` timeline entry to legacy `done` items missing one |
| `index [--dry-run] [--rewrite-aggregated]` | Regenerate every `projects/**/index.md` from the on-disk tree; clear `projects/.index-dirty` |
| `create --kind <k> --slug <s> --title "<t>" [--apps "<a>"] [flags]` | Create a new project / incident / document folder + README from the canonical template. `--apps` is optional (defaults to `[]` — the GUI create modal omits the field; a fresh tree with an empty registry gets a one-line stderr nudge pointing at `condash applications add`). `--status` accepts `now \| review \| later \| backlog` (default `now`); `done` is rejected — use `condash projects close` to flip status to done. `--date <YYYY-MM-DD>` overrides today (it picks both the `YYYY-MM/` bucket and the folder's date prefix), `--branch <name>` and `--base <ref>` seed the matching header fields, and `--parent <slug>` records the plan this item spins off from — the slug is resolved against the tree and stored in its canonical dated form, so a short form works and an unknown one exits 4 / 6. Incidents add `--severity` + `--severity-impact` + `--environment`. Every create also emits a **Prior art** block — the two most recent items sharing an app, and up to five `knowledge/` lines matching the title — so what the tree already knows arrives without anyone remembering to go and look for it (`priorArt` in the JSON envelope; omitted entirely when nothing matches) |
| `export <slug> --output <file>` | Write the README and the notes as [one HTML file that works offline](../guides/projects-pane.md#export), then print what is in it. `--json` gives the same list. The output path is treated as in [`notes export`](#notes). MDX notes and Mermaid diagrams stay as text, with a warning: export from the app to draw them. An HTML visual note with errors stops the export, as does a file that would exceed 30 MB: both exit 3 and write nothing |
| `rename <old-slug> <new-slug> [--dry-run]` | Rename an item: move `projects/<month>/<YYYY-MM-DD>-<old>/` to `…/<YYYY-MM-DD>-<new>/` (date prefix and month directory never change; gitignored content under the item moves along) and rewrite every inbound reference — `[[dated-slug]]` wikilinks (with `\|label`, `#anchor`, `/path`), `parent:` / `**Parent**:` and `next_blocked_by:` header fields, and `projects/<month>/<slug>/` path text (relative links, backticked citations, `**Verified:**` stamps) — across `.md`/`.mdx`/`.note.html` files under `projects/`, `knowledge/` and `docs/`, generated `index.md` files excluded. The full dated slug is the match key on a slug boundary, so renaming `…-foo` never touches `…-foo-bar`; short-form wikilinks (`[[foo]]`) are deliberately **not** rewritten (substring collisions). Then regenerates the projects indexes. `--dry-run` prints every planned edit as `file:line old → new` plus the move and writes nothing |
| `scan-promotions <slug>` | Walk a closed item's notes for "always / never / next time / use X" cues that suggest a knowledge promotion; print suggestions. Reads `.md`, `.mdx` and the visible text of `.note.html` notes; `line` is `null` for the last, whose text has other lines than its source |
| `check-knowledge <slug> [--record]` | Signal whether a `done` project still needs a knowledge-promotion check (read-only). `--record` remains the standalone recorder: after a real review it appends dated `Checked knowledge promotion` as the last timeline entry. `close --knowledge-checked` is the equivalent recorder when closing after that review. No mass/backfill writer: the marker is only ever written for a project that was actually reviewed |
| `rewrite-headers [--dry-run]` | One-shot migration of legacy bold-prose headers to YAML frontmatter; idempotent (already-YAML files are no-ops). Skips any README whose body has unexpected content between the meta block and the first `##` heading |

Slug forms accepted:

- Full dated: `2026-04-17-foo` — exact folder name, minus the month dir.
- Short: `foo` — any part of the slug after the date prefix.
- Month-qualified: `2026-04/2026-04-17-foo`.

`rename` keeps the tree's history intact in two ways. The directory move and
every rewritten reference land as ordinary working-tree changes, so the
sweeper commits them; a detected move (one item's paths all deleted, another
item's all new, identical per-file shapes) commits as a **single** commit
keyed by the new slug, so `git log --follow` walks straight through the
rename. References outside the tree (tracker cards, other repos) are out of
reach — run `audit --include links` afterwards if you want a residual-dangle
check.

`--summary` (on `close`, `reopen`, and `status set`) must be **single-line**: the
text is written into one `## Timeline` bullet, so a carriage return, newline, or
U+2028 / U+2029 line separator surviving the surrounding whitespace trim is a
hard error and nothing is written. Leading and trailing breaks are trimmed away
and are fine — only an interior one fails. Worth knowing when the value comes
from a shell variable or a paste: `--summary "$(…)"` and text copied out of a PDF
or web page are the usual sources. The flag is validated on every transition,
including ones that write no timeline entry at all.

#### `projects next` { #next }

`next set` takes `user`, `agent`, `working` or `blocked`, and replaces the value, the
reason and the blocking items together: what you leave out is removed. It writes no
timeline entry, because this state changes often. A comment on the lines of these three
fields is lost.

```bash
condash projects next set fix-login user --reason "Choose option A or B in note 02"
condash projects next set new-cart blocked --by new-api,new-schema
condash projects next clear new-cart
```

Use `--by` only when the item waits for other items and nothing else: the block is lifted
once all of them are done, whatever the reason says. Otherwise use `--reason` alone, and
name everything in it.

Put the reason between quotes, and write `--reason="--…"` when it starts with two dashes.

It writes nothing and fails when:

- words are left over, as after a reason without quotes, or `--by` is empty (exit 2);
- the value is unknown, or the reason has more than one line;
- `user` has no `--reason`, or `blocked` has neither `--reason` nor `--by`;
- `--by` comes with another value, names the item itself, or names an item that is
  unknown (exit 4) or ambiguous (exit 6);
- the item is `done` (`clear` still works there);
- the README has a bold-prose header: run `condash projects rewrite-headers` first;
- the YAML of the header is invalid: correct it by hand;
- the three fields have a layout that the command cannot edit safely, such as a blank line
  or an unindented comment inside `next_blocked_by`: edit them by hand.

### `knowledge`

Knowledge-tree operations.

| Verb | What it does |
|---|---|
| `tree` | Render the knowledge index as a tree, depth-limited via `--depth` (default: unlimited) |
| `verify [--max-age <days>]` | Audit verification stamps (`**Verified:** YYYY-MM-DD`) and report any file whose **oldest** stamp is older than `--max-age` days (default 90). A file with several stamps is reported once, on its oldest, with its newest named alongside |
| `retrieve <query>` | Find relevant knowledge for a topic, by `--mode` (`triage`, `grep`, `both`; default `both`). `both` runs **both** layers — the index-keyword triage walk and a full-text grep — and never suppresses one because the other matched. Grep scores each line by how many query tokens it carries, weighted by how rare each token is across the tree, with an exact-phrase bonus on top |
| `stamp <path> --where <text>` | Add or refresh a verification stamp on a knowledge file. **`--where` is required** — it is the provenance string written into the stamp (e.g. `"condash@abc1234 on main"`). `--date <iso>` overrides today; `--line <n>` names the 1-based line of the stamp to replace, and is **required when the file carries more than one** (the verb refuses rather than guess — `verify` reports the line of the stale stamp); `--insert-after "<heading>"` names the heading to insert below when the file carries no stamp yet. `<path>` must resolve inside the conception tree |
| `index [--dry-run] [--rewrite-aggregated]` | Regenerate every `knowledge/**/index.md` from the on-disk tree; clear `knowledge/.index-dirty` |

### `search`

Cross-tree full-text search.

```bash
condash search "session cookie" --scope all
```

`--scope` accepts `all`, `projects`, `knowledge`, `resources`, `skills`, `logs`. Defaults to `all`, which forwards the four indexed markdown scopes (projects, knowledge, resources, skills) — terminal-session logs are disk-scanned and only searched under the explicit `--scope logs`. `--limit <n>` caps the hit count.

### `repos`

List configured repositories from `.condash/settings.json` (or the legacy `condash.json`).

```bash
condash repos list                       # configured repos
condash repos list --include-worktrees   # … each one's worktrees too (slower)
```

`--include-worktrees` runs a `git worktree list` per repo, so it costs an extra process per entry — off by default. [`condash worktrees list`](#worktrees) is an alias for exactly this invocation.

### `applications`

The app registry — one canonical `#handle` per app, with its `label` + `path`. The handle is the single reference used in card pills, project README `apps:` lists, the generated AGENTS.md Apps table, the colour hash, and search. Live apps are the `repositories[]` entries — **submodules included**: a `submodules[]` entry is a first-class app whose handle resolves everywhere a handle is expected, carrying its parent's handle in `parent`. Defunct handles that closed projects still reference live in `retired_apps`. Either may carry `aliases` (legacy spellings that resolve to the handle).

| Verb | What it does |
|---|---|
| `list` | List every registered app (live + retired), with handle, label, path; submodules render indented under their parent (`↳ #child`) |
| `add <handle> --path <p> [--label <l>] [--purpose <t>]` | Register a new live app (top-level only — there is no parent flag, so a submodule cannot be created here). `--purpose` is deprecated — no effect since v4.139.0 (the Apps table no longer renders it); kept for compatibility |
| `set <handle> [--label <l>] [--purpose <t>] [--path <p>]` | Update a registered app — any handle `list` shows, submodules included. An entry written as a bare string is widened to object form so it can hold the field; its handle is unchanged. `--path ""` is rejected because a registered app must keep a non-empty locator. `--purpose` is deprecated — no effect since v4.139.0; kept for compatibility (an empty value still clears the stored field) |
| `rename <old> <new>` | Rename a handle; records the old as an alias and rewrites every project README `apps:` reference that pointed at it |
| `sync-docs [--export]` | Regenerate the Apps table in `AGENTS.md` between the `condash:apps` sentinels from the registry — App, Repo, AGENTS.md (workspace-relative), Knowledge; submodule rows render right after their parent with a `↳`-prefixed App cell (agent-specific files like CLAUDE.md are virtual [agedum](skill.md#the-harness-launcher-agedum) renders of AGENTS.md — never written to disk). `--export` instead writes the registry to the committed file `condash-apps.json` at the conception root — when that file exists, `sync-docs` reads the table from it, so the committed table no longer depends on per-machine settings; while it exists, `add` / `set` / `rename` also re-export it in the same operation, and without it nothing is created implicitly |
| `validate [--fix]` | Every project README `apps:` value must resolve to a known `#handle` (live or retired) or an existing absolute path; unknown handles exit 3, alias hits are reported with a suggested rewrite. `--fix` canonicalises every resolvable value to its `#handle` (bare names and legacy aliases alike) and leaves only the unresolvable ones for a human |

```bash
condash applications list --json
condash applications validate            # exit 3 on an unresolved reference
condash applications rename fovea fovea-web
```

### `worktrees`

Worktree-centric operations on top of the conception's configured repositories (`.condash/settings.json`, or legacy `condash.json`).

| Verb | What it does |
|---|---|
| `list` | Print every worktree, grouped by primary, with branch + dirty status. An alias for [`repos list --include-worktrees`](#repos) — same payload, no extra flags of its own |
| `check <branch>` | Per-branch state: which items declare it, per-repo `worktree✓`/`branch✓`/`primary-on-branch`/`pinned` flags, missing or orphan dirs |
| `mismatch` | Report worktrees referenced by an item's `branch` field that don't exist on disk (or vice versa) |
| `setup <branch> [--repo <r>...] [--no-env] [--no-install] [--base <ref>]` | Create the worktree for `<branch>` in every primary (or the listed `--repo` subset). `--no-env` skips env wiring; `--no-install` skips the per-repo `install:` hook (which runs by default); `--base <ref>` overrides the base. With no `--base`, the base comes from the declaring items' `base:` header fields (which must agree); with no base at all, each repo branches from its own default-branch tip — `origin/HEAD`, else local `main` / `master`, else the primary checkout's HEAD. No fetch is run, so a base ref trailing its upstream only earns a **warning**. Re-running setup on an already-present worktree backfills only the declared env files that worktree is missing — an existing copy is never overwritten, and `install:` does not re-run; `--no-env` suppresses that backfill too. Exit code: 1 (runtime) when any per-repo `install:` command fails; blocked repos (pinned, primary-on-branch, missing base ref) are expected outcomes reported under `blocked` and do **not** affect the exit code |
| `remove <branch> [--repo <r>...] [--force] [--force-rm]` | Tear down `<branch>` worktrees and (if safe) the local branch. `--force` passes through to `git worktree remove --force` (deletes even if dirty); `--force-rm` implies `--force` and `rm -rf`'s the leftover dir if git deregistered the worktree but left files behind (typical with `node_modules`). Without `--force-rm`, half-removed entries are reported under `partiallyRemoved[]` so the caller can distinguish them from genuinely protected repos |

A declaring item's `apps:` tokens and explicit `--repo` values resolve to a repo by its `#handle`, its directory name, or a configured alias — so a repo whose handle differs from its directory (e.g. `#vcoeur` → `vcoeur.com`) is matched either way. The worktree directory is always named after the canonical directory name, so every spelling lands on the same `<worktrees_path>/<branch>/<dir>/`.

`remove` refuses outright when `<branch>` matches [`long_lived_branches`](config.md#workspace-keys) (default `main` + `master`, glob patterns accepted): every requested repo comes back under `protected[]` with a "remove manually if really intended" reason, and nothing is deleted — `--force` does not override it.

### `audit`

Tree-wide health checks. **CLI-only** — the GUI has no audit surface, so this noun (and the `/knowledge verify` skill action that wraps it) is the whole story.

```bash
condash audit                       # run every check
condash audit --include lfs,binaries
condash audit --include links        # check relative Markdown links and anchors
```

| Check | What it flags |
|---|---|
| `lfs` | Files that should probably live in Git LFS but are tracked as blobs |
| `binaries` | Binary files (PDF, .docx, images > size threshold) that may need migrating |
| `cross-repo` | Sibling app instruction files (`AGENTS.md`, `CLAUDE.md`, `.claude/CLAUDE.md` — every one that exists is scanned) with relative paths that escape the conception and no longer resolve |
| `worktrees` | Same shape as `worktrees mismatch` — items declaring a `branch` with no on-disk worktree, or vice versa |
| `index` | Structural `index.md` problems under `knowledge/` — missing index, dangling links, orphan body files |
| `links` | Relative Markdown links under `knowledge/` and `projects/` whose target or heading anchor no longer resolves. CommonMark AST positions provide exact link and reference-link lines; GitHub-compatible slugs cover decoded fragments, duplicate headings, combining marks, and image alt text. Explicit HTML `id` / `name` anchors are supported; fenced and inline-code examples plus external schemes are ignored. Also flags broken `**Transferred:**` targets in bare-backticked and Markdown-link forms — every backticked or linked target of a marker on the marker's own line, matched anywhere on a line — resolved against the conception root, the containing file, `workspace_path`, and each configured repository; a miss a missing workspace or uncloned repository could explain reports `info`, a verified miss reports `error`. Never auto-fixed because a valid repair needs editorial judgment |
| `stale-index` | `index.md` files under `projects/` or `knowledge/` whose content has drifted from the tree (a regen would rewrite them); autofix re-runs `condash <tree> index` |
| `stale-verification` | Knowledge body files whose oldest `**Verified:**` stamp is older than the freshness threshold (default 90 days). Shares its engine with `condash knowledge verify`, so the two agree on what counts as stale. Never auto-fixed — a stale stamp means a human must reread the source, not bump the date |
| `check-knowledge-deferred` | Projects with a deferred knowledge promotion (a `[knowledge-recheck:pending]` timeline marker) never resolved by a later `[knowledge-recheck:done]`. Checked across all statuses, `done` included |
| `check-knowledge` | `done` projects whose last timeline entry isn't `Checked knowledge promotion` — the explicit promotion-review acknowledgement is missing or stale. Resolve by doing the real `/knowledge` review, then `projects check-knowledge <slug> --record`; when the review is completed before closing, `projects close <slug> --knowledge-checked` records it last. Legacy done projects stay flagged until actually reviewed (no backfill shortcut) |
| `hooks` | A hook script under `.claude/hooks/` that no settings file registers (`.claude/settings.json`, `.claude/settings.local.json`). The file is present and executable and reads as live, while nothing runs it — so a skill calling it a backstop is promising something the tree does not deliver. Never auto-fixed: registering it or deleting it is a judgment call |

`--include <list>` restricts to a comma-separated subset (or `all`).

Each issue in `--json` mode carries a `fix` object: `{ action, autoFix, ...payload }`. `autoFix: true` flags issues a wrapping skill (e.g. `/knowledge verify`) can mechanically apply once batched confirmation is given; `autoFix: false` flags items that need human judgment. The same shape is shared with `condash knowledge verify --json`'s `issues[]` array, so triage skills consume audit + verify uniformly.

### `dirty`

Read or touch the dirty-index sentinels (`projects/.index-dirty`, `knowledge/.index-dirty`).

| Verb | What it does |
|---|---|
| `list` | Show which trees have a dirty marker |
| `touch <tree>` | Mark a tree dirty — `<tree>` is `projects` or `knowledge` |
| `clear <tree\|all>` | Clear one tree's marker, or all of them |

The skills (`/projects index`, `/knowledge index`) clear these after they regenerate.

### `sync`

The conception's **single writer** to git. When several agent sessions work in one checkout, each on its own item, and each commits its own work, they corrupt each other three ways:

1. **The git index is shared process-wide.** Session A runs `git add`, session B runs `git commit` a second later, and B's commit carries A's staged files. Path-scoping B's commit doesn't help — the pathspec scopes what is matched, not what is committed out of the index.
2. **`index.md` files are fan-in.** `projects/index.md` and `projects/<YYYY-MM>/index.md` are regenerated from every item's front-matter, so whoever commits one commits every other session's status flips. No session considers them theirs, so they sit dirty.
3. **Pushes race.** Concurrent pushes reject non-fast-forward, and the reflex `git pull --rebase` rewrites the working tree under a session that is mid-edit.

A conception has one author — or a small team, each on their own checkout, all pushing to one remote — and no CI, so if exactly one process ever commits, all three dissolve at once: one writer means no index race, the writer owns `index.md` and regenerates it before committing, and nothing else writes the remote so every push is a fast-forward.

| Verb | What it does |
|---|---|
| `run [--dry-run] [--no-push] [--quiet-period <secs>]` | The sweeper — commit settled changes and push. `sync run` executes; bare `condash sync` is a dry-run |
| `commit <item> --message "<subject>" [--dry-run] [--no-push]` | Manual milestone commit for one item, under the same lock |

**Bare `condash sync` (no verb) is a dry-run**: it reports exactly what a sweep would commit and push — the `would commit …` lines, the would-be index regenerations, the skipped paths — and writes no git state. That is the safe default: a bare invocation can never commit-and-push a tree by accident. Use `sync run` when you mean to execute; the sweeper and the auto-commit engine already call `sync run` explicitly. `--dry-run` keeps working on `run` for an explicit plan.

`run`, in order:

1. Takes an exclusive, **non-blocking** lock at `<git-dir>/condash-sync.lock`. If held, exits 0 — the next tick picks the work up.
2. Refuses (exit 3) mid-merge, mid-rebase, mid-cherry-pick, mid-revert, or with a conflicted tree.
3. **Fetches and integrates upstream** (when integration is on and pushing): fetching updates remote-tracking refs; an ahead-only remote fast-forwards. The default `autoSync.integration: 'ff-only'` refuses divergence. Opt-in `safe-merge` joins both histories with a two-parent merge when there are no conflicts or only safely regenerable drafted-index conflicts. Preparation happens in a disposable repository from committed snapshots, preserving clean prose and curated changes; dirty/staged/untracked work, handwritten conflicts, unsupported modes and changed tips refuse recovery. `off`, `--dry-run`, `--no-push` and no upstream skip recovery. Both CLI sync verbs forward the machine's setting.
4. Considers **every tracked, non-gitignored change** in the tree. `git status` already omits gitignored paths, so the per-harness *generated* views (`.claude/*`, `.pi/*`, `CLAUDE.md`, `.kimi/`, …), `resources/local/`, `projects/**/local/`, and the `.index-dirty` sentinels never even reach the sweeper. Everything that remains gets a committer: item and `knowledge/` paths as today, and anything outside those two trees — root `AGENTS.md`, `.agents/**`, config files (`opencode.json`, `.claude/settings.json`, …), `resources/` — swept into one `meta: sync` commit. That is the point: once a checkout adopts "`sync` is the only committer," any file the sweeper skipped would have *no* committer at all, so it skips nothing but the gitignored. A malformed path *inside* a tree (say `projects/stray.md`) is the one exception — reported `unresolved`, never committed, because a misplaced file is a mistake worth surfacing.
5. **Skips any path whose mtime is younger than the quiet period** (default 90 s). A session mid-write is left alone and swept next tick — the property that makes `run` safe on a timer while sessions are live. `--quiet-period 0` disables it.
6. Regenerates a tree's indexes if its `.index-dirty` marker is present or the sweep commits content in that tree — **unless step 5 held back a path of that tree that HEAD has never held** (an untracked or staged-new item or knowledge file). An index is fan-in over every item, so regenerating one while a brand-new item is still mid-write would commit a `projects/index.md` whose bullets point at a directory the sweep deliberately didn't commit. When that happens that tree's index step is deferred, the marker stays set, and the next tick that finds the new path settled does it; the report names the path. A held-back path that is already in HEAD cannot dangle, so it never defers: the tree regenerates, its bullet may reflect the mid-write file for one tick, and the marker is kept set until a regeneration finds every path in the tree settled, which re-derives the bullet. (Only quiet-period skips defer, only *tree* ones, and only new ones — a mid-write `AGENTS.md` is never referenced by an index, and an `unresolved` path never becomes eligible, so neither may wedge the indexes forever.)
7. Groups eligible paths: one commit per item (`<YYYY-MM-DD-slug>: sync`), one for knowledge (`knowledge: sync`), one for every non-tree change (`meta: sync`), one for the regenerated indexes (`indexes: sync`) — the index commit always lands after the item commits it refers to. One exception to the item subject: a sweep that introduces the item README's `Closed.` timeline entry (comparing HEAD to the worktree) is that item's **close**, and gets a synthesized `Close <slug>. Outcome: <summary>.` milestone subject — the summary comes from the closing entry itself, so closing an item is write-files-only.
8. Pushes, when the branch ends up ahead of its upstream — unless the integration step refused it. Any integration error stops the pipeline **before** regeneration, staging or commits, in both `run` and `commit`. Explicit `ff-only` divergence without an integration error still commits local work but does **not** push.

`commit` takes the same lock and commits just that item's paths under a caller-chosen subject line, and cannot race the sweeper. Two differences from `run`: no quiet period applies, and a held lock is an error (exit 3) rather than a silent skip — a milestone that quietly did nothing is worse than one that says so. There is no `-m` short flag; condash's short flags are boolean-only. It is a **manual escape hatch for humans**: agents never run sync verbs — the sweeper synthesizes the close milestone subject on its own when it sweeps the closing entry.

A rejected ordinary push is a **warning, not a failure** (exit stays 0, `pushError` is set in `--json`); its local commits wait for a later run. Ordinary failed integration also exits 0 but returns **empty commits/regeneration/deferred fields** and skips push in both sync verbs. A guarded transaction instead reports any already-observed generation/commit/push effects and retains unfinished evidence; a failed or uncertain effect is not automatically retried. `behind`, `diverged`, `integrateError` and current `ahead` describe the refusal. Diagnostics retain up to 12 nonempty lines and 4096 UTF-8 bytes, including a truncation marker. A dirty opt-in `safe-merge` refusal gates commits too: explicit `--no-push` can settle ordinary work only when no unfinished evidence exists. Otherwise reconcile manually once work is settled; preserve human prose/curated rows and local commits, never take an entire index side blindly. `sync` never rebases, force-pushes, or stashes/resets/cleans user work. See [safe-merge safeguards](../guides/auto-commit.md#safe-merge-recovery).

Private publication version 2 requires a durably established recovery-purpose token. Final manifest descriptors identify exact generation/transaction/owner/location prerequisites, not acknowledgment. Every journal prerequisite and final verification precedes exact owned-token removal; prior failures retain it even when emergency recording fails. Generic cleanup cannot remove it, and root absence does not hide it. Actual authorized removal acknowledges the durable journal; later parent/helper errors report **cleanup uncertainty** through existing `integrateError`/warnings without denying actual commits/push, promising integration replay or mutating finalized evidence. Automatic deferred claim requires v2 plus an absent token under lease; dead matching/foreign claimant tokens and legacy v1 require inspected manual closure. That closure preserves original evidence and strictly publishes a non-admissible resolving barrier before old-token removal/new administrative ownership. Historical acknowledged archives remain compatible with a later ordinary nonce, subject to aggregate bounds. See the guide for the cooperating-process/persistence limits.

For a behind-only checkout, pushing `sync run` with `ff-only` or `safe-merge` may recover a fully qualified batch of overlapping strict generated draft deltas: save private evidence, temporarily write exact pinned HEAD bytes, run one guarded live fast-forward, then guard actual bottom-up generation and actual staged/committed objects. Human raw segments must match local/HEAD before normalization; every potential/selected output must be inert at local/incoming/current attributes. Unsupported known states refuse before candidate replacement (initial fetch may update tracking refs). `sync commit` does not recover dirty overlap. Source-only trusted conversions adopt actual checkout bytes; intentional incoming output replacements supersede old prose. Non-draft raw segments are protected as written: since 2026-11-18 the ordinary generator preserves fenced code-block content and non-draft loose rows (a row matching only the `- [name](link)` head whose canonical key is not an on-disk child) verbatim, and duplicate same-head loose rows collapse to the first occurrence. Where the generator's ownership still disagrees with recovery's protected-span classification — a drafted loose row with a missing target, or a loose row with a real target the engine canonically repairs — the guarded recovery refuses with `Protected recovery sequence lost` and retains manual-reconciliation evidence rather than writing that loss. Post-FF guard failures can leave advanced HEAD and earlier safe writes, block later effects and require manual reconciliation. Actual partial commits/uncertain push are reported, not undone. See [guarded dirty-index support and limits](../guides/auto-commit.md#guarded-dirty-index-fast-forward).

Recovery preserves original quiet eligibility only across verified own transitions; observable external stat drift refreshes it. Opaque executable post-merge hooks warm pre-existing outputs even if bytes equal incoming. Any held tree or quiet-ineligible pre-existing output defers the **whole invocation**, including unrelated groups, with no commits/push; safe generated writes may already exist. A later owned continuation accepts only a fresh finite nonnegative quiet period/formatting change, with push on, no dry-run and the same integration/root/full refs/index; it never refetches or repeats FF/hooks and retains all old plus new protected requirements. Ordinary quiet/default/off/no-push/dry-run/no-upstream behavior stays unchanged. The sync lock is not an arbitrary-writer lock.

Recovery evidence is checked **before ordinary status/fetch/lock routing** in both verbs. Only an exact durably relinquished deferred record may take the exclusive claim/continuation path. Partial roots, invalid/missing authoritative metadata or immutable data, other active records and pending archives refuse with validation exit **3**; dry-run, no-push, integration off, milestones and behind-zero cannot bypass them. Diagnostics are bounded and escape the private evidence location, with phase/generation and validated expected HEAD/pending count where available. Only a fully validated terminal inventory unblocks ordinary sync. No public repair command, missing-evidence reconstruction or evidence deletion is provided.

Paths under `projects/` or `knowledge/` that match no known shape (say `projects/stray.md`) are reported under `skipped[]` with reason `unresolved` and are never committed. Every other tracked, non-gitignored change is committed — under its item, `knowledge`, or `meta`. To keep a file out of sync, gitignore it.

**The CLI has no scheduler** — `sync run` is the deliverable, and headless scheduling is the operator's business. A `systemd --user` timer:

```ini
# ~/.config/systemd/user/condash-sync.service
[Service]
Type=oneshot
ExecStart=%h/.local/bin/condash sync run --conception %h/src/vcoeur/conception

# ~/.config/systemd/user/condash-sync.timer
[Timer]
OnBootSec=2min
OnUnitActiveSec=2min

[Install]
WantedBy=timers.target
```

**The GUI does have one** — an opt-in auto-commit engine that runs `sync run` on a timer while a conception is open (**Settings → Auto-commit**, off by default). It's the same sweep with the same safety; it just needs the app running. Use the timer above when you want commits to happen headless too. See [`autoSync`](config.md#auto-commit) in the config reference.

### `logs`

Navigate the per-conception terminal-session logs that the GUI writes under `.condash/logs/YYYY/MM/DD/HHMMSS-<sid>.txt` (a `# condash:` JSON header line, the rendered xterm buffer, and — once the pty exits — a `# condash:` footer line). The noun is **read-only**: it never deletes a log (deletion stays a Logs-surface affordance). Logging is opt-in (`terminal.logging.enabled`), so the tree is empty until you turn it on.

| Verb | What it does |
|---|---|
| `days [--month YYYY-MM] [--year YYYY]` | List days that hold sessions (newest first) with session count + size. The default verb — bare `condash logs` runs it |
| `list [<day>] [filters]` | List sessions, newest spawn-time first |
| `read <sid\|day/sid\|path> [selector]` | Output a session transcript |
| `tail [--sid s,s] [--repo n] [--lines n] [--all]` | Last lines (default 20) of the active tabs |

`list` filters: `--since <when>` / `--until <when>` (by spawn time), `--modified-since <when>` (by file mtime — catches a long-running session that spawned earlier but is still being written), `--repo <name>`, `--active` (only sessions with no footer — still running), `--sid <prefix>`, `--limit <n>`. A `<when>` is an ISO date (`2026-05-30`) or datetime (`2026-05-30T14:00`), a relative span (`30m`, `2h`, `3d`, `1w` — ago from now), or `today` / `yesterday`.

Every `list` row and `read` result carries a **`kind`**: `transcript` (the in-band OSC agent transcript — append-only, so a `--from-byte` cursor advanced to `nextByte` is reliable and lands on a message boundary) or `grid` (the rendered xterm buffer — a plain shell's scrollback or an alternate-screen TUI's frame). A grid body is appended too, but only up to its **frozen watermark**: the trailing live-tail region — the viewport, up to ~10 KB — is truncated and rewritten on every flush. A cursor at or below the watermark is stable. A cursor inside the live tail is **not**: because the tail is rewritten, a later read can both repeat rows it has already returned and, when the tail shrinks (a `clear`, a smaller TUI frame), **skip rows entirely** — the cursor sits past content that no longer exists at that offset, and `rotated` is only reported when the cursor is past EOF, which a rewrite-in-place does not trigger. Nothing exposes the watermark, so treat any `grid` cursor as approximate and re-read the tail if you need it exactly. The writer stamps `kind` in the header; logs written before the field fall back to a first-line heuristic.

`read` selectors are mutually exclusive: `--head <n>`, `--tail <n>`, `--lines <a-b>` (inclusive 1-based; also `a-` to end, or `a` for one line), `--from-byte <n>` (raw bytes from offset `n` to EOF — the stateless "what changed since I last looked" cursor; the JSON `nextByte` is the offset to store for next time, and `rotated: true` flags a janitor-trimmed file), `--meta` (only the parsed header/footer). `--with-meta` keeps the `# condash:` lines in the body. `--redact` masks obvious secret shapes (provider API keys, bearer tokens, JWTs, secret-named assignments, PEM private keys) in the emitted body — do the masking once here rather than in every consumer that ships a slice off-machine. A bare `<sid>` is prefix-matched across days, newest first — an ambiguous prefix exits 6.

`tail` is the "what's live right now" glance: it prints the last lines of every **active** session (no footer). `--all` includes ended sessions; `--sid` / `--repo` narrow the set; `--redact` masks secrets as on `read`.

```
condash logs list --since today --active
condash logs read t-a1b2c3d4 --tail 40
condash logs read t-a1b2 --from-byte 31044 --json    # delta since the stored cursor
condash logs read t-a1b2 --from-byte 31044 --redact  # … with secrets masked
condash logs tail --repo condash
```

### `skills`

Install (or refresh) what condash ships into a conception. condash does three things with agent config:

- **Ship skill sources** under `<conception>/.agents/skills/<name>/` — `SKILL.md` plus any task `.md` files and an optional `SKILL.<harness>.md` overlay, placed verbatim with refuse-on-edit. condash does **not** compile skills to per-harness directories; the harness launcher renders them per agent at run time.
- **Maintain the `AGENTS.md` marker region** at the conception root — regenerate everything from line 1 through `<!-- end condash agents -->`, preserve the `## Specifics` tail verbatim. The line above the marker, `<!-- condash version: X.Y.Z -->`, names the last release that wrote this part. A condash that ships the same text leaves the file untouched, except that a release adds the line when it is missing.
- **Ship one hook script**, `.claude/hooks/knowledge-retrieve-reminder.sh`, as a whole file with refuse-on-edit.

The conception's `.gitignore` is entirely user-owned: condash does not ship one.

| Verb | What it does |
|---|---|
| `list` | Print every shipped skill, with install status |
| `install [<skill\|file\|AGENTS.md>…]` | Copy shipped skill sources into `.agents/skills/`, install the hook script and regenerate the `AGENTS.md` head. With no positionals, installs everything. Refuses on locally-edited sources without `--force`. Deletes a file that a skill no longer ships, unless you edited it, or edited another file of that skill so that it is refused. With no positionals, also deletes a skill that is no longer shipped, then its folder. All its files stay while you have an edited one among them (even with `--force`), or while the skill that replaces it is refused. A file you added stays without holding back the others. An old folder that the manifest does not know, as in a conception made by `condash init`, is reported and never deleted. The output says what stays and what to do |
| `status` | Per-skill install state (tracked, edited, missing on source, or `newer`: installed by a [newer condash](#skills-from-a-newer-condash)) |
| `validate [<skill>…]` | Lint shipped skills — each must have a `SKILL.md` carrying a `description` |

A file that is already present and has never been tracked by condash — the state every conception is in the first time a file joins the shipped set — is reported as *left alone* and the install still exits 0; `--diff` compares it with the shipped copy and `--force` adopts it. A file condash *has* tracked and the user then edited is refused, which does fail the install until `--force` or a reconcile.

Install flags: `--dest <path>` (retarget the install dir; default the resolved conception or cwd), `--force` (overwrite edited files, and the files of a newer condash), `--diff` (show a unified diff per refused item), `--dry-run` (report without writing), `--prune` (stop tracking what is no longer shipped but stayed because you edited it; with a skill name, only for that skill. Harness views are left alone: they are rendered from these sources at launch, so retiring the source retires the view).

Skill sources and the hook script flow through one manifest at `.agents/.condash-skills.json` (v3 schema: `skills.<name>.source` per source file, `files.<path>` per other shipped file; a `files` entry condash no longer ships, such as a `.gitignore` from condash ≤ 4.0.1, is cleared by `--prune`), tracking the shipped version and SHA256 per file so a re-install can detect local edits. A per-skill entry left by an earlier schema (one with no `source` map) is re-seeded on read, so upgrading condash never crashes the install. `AGENTS.md` is deterministic (the marker is the boundary) and not manifest-tracked.

#### Skills from a newer condash

The highest version in the manifest says which condash installed the skills and the hook script. `AGENTS.md` names its own version, because git may share it without the manifest; if a merge left several version lines, the highest counts. When the version is higher than the running one, `install` looks at each target: a skill file, a file to delete, the hook script, or the head of `AGENTS.md` when its text differs.

| Target | `install` | `install --force` |
|---|---|---|
| Shared through git (not ignored) | Left as it is and listed; the command exits 3 | Installed |
| Ignored by git, or no git repository | Installed, with a warning | Installed |

A target that is already identical is unchanged, and does not make the command fail. Git is asked from the folder of the file, so a repository inside the conception answers for its own files. A file that git cannot judge, for example because git is not installed, counts as shared. `--dry-run` reports the same without writing, and `--prune` keeps the entries of the files left. `--force` also overwrites the files you changed by hand.

The number of files left counts only those of the newer condash. A file you changed is refused as usual. When this condash does not ship it, it is listed apart and always stays, even with `--force`.

`status` and `install` both print `Skills are from condash X, this is Y: update condash`, as a warning on stderr or in `warnings` with `--json`. The JSON data has the two versions in `newer`, which is `null` when there is nothing to update; `install` adds the paths `left` and `edited`.

A manifest or an `AGENTS.md` without a readable version is updated as before, and a development build (`dev`, `0.0.0`) counts as the newest. A build that is not a release writes no version in `AGENTS.md`; the next release adds its own. Versions of condash released before this rule do not follow it.

### `mdx`

Older visual notes, written as MDX (`.mdx`). The format is frozen: these verbs keep
working, and new notes are [HTML](#notes). See the
[visual notes guide](../guides/plan-documents.md#older-notes-in-mdx).

| Verb | Behaviour |
|------|-----------|
| `check <path>` | Validate a `.mdx` file (or a folder holding `plan.mdx`) against the block schemas the in-app viewer renders. Errors exit 3 (validation) with per-issue line numbers; unsupported `canvas.mdx` / `prototype.mdx` siblings warn |
| `blocks` | Print the block-vocabulary reference generated from the registry. The `/notes` skill sends an agent here to edit an old note |

The parser, the zod schemas, the viewer, and this verb are one code path
(`src/shared/plan-blocks/`), so a green `check` means the document parses and
matches the viewer by construction. It does not guarantee visible content —
`check` warns on a block with an empty payload (an unfolded diagram, an empty
`code`/`diff`, a wireframe with no html). For an `svg` block it goes one step
further: a missing ```svg fence or a first element that is not `<svg>` is an
error (an XML prolog, DOCTYPE or comment before the root is accepted, as a
tool export carries), and it warns on a root without `viewBox`, a block
without `alt`, and any element the viewer's sanitizer will strip — `<style>`,
`<script>`, `<foreignObject>`, `<use>`, `<animate>`, `<animateMotion>`,
`<animateTransform>`, `<set>` (one list, `SVG_STRIPPED_ELEMENTS`, shared with
the sanitizer). Nested svg blocks inside `tabs` get the same checks.

### `notes`

Visual notes: files named `NN-slug.note.html`, written with plain elements, a few
shared classes and inline SVG. The `/notes` skill writes them.

| Verb | Behaviour |
|------|-----------|
| `check <path>...` | Check one or more `.note.html` files. A path is absolute, or relative to the current directory or the conception root. Errors exit 3 (validation), with line numbers; warnings alone exit 0. A path without a regular file, or a file that cannot be read, exits 4, and the other files are still reported |
| `export <note> --output <file>` | Write a note as [one HTML file that works offline](../guides/plan-documents.md#export-a-note-as-one-html-file). The note path is read as in `check`; the output path is relative to the current directory. An existing file there is replaced in one step, never changed in place, so a file linked to it keeps its content. A note (`.md`, `.mdx` or `.note.html`), a file that is being exported, a symbolic link to either, and a directory exit 2; a folder that does not exist exits 4. An export that would exceed 30 MB, because its images are too heavy, exits 3 and writes nothing. A note with errors is not exported, and exits 3 as in `check` |
| `classes` | Print the reference of shared classes, allowed elements and allowed CSS, as Markdown. The `/notes` skill ships the same text as `classes.md` |

`check` reports as errors:

- a script, an event handler, or any element or attribute outside the allowed list (`condash notes classes` prints the elements);
- an unsafe address (`javascript:`, `data:text/html`, `//host`), an absolute path or `file:` address, a path with a backslash or a malformed percent escape, and any file loaded from the web by an image, an SVG or CSS. Ordinary links to the web are fine;
- in CSS, any function or at-rule outside the allowed lists, such as `image-set()` or `@import` (`condash notes classes` prints the lists), an `attr()` with more than an attribute name, and a `url()` that is neither `#id` nor an embedded bitmap;
- a question without a name, with a name used more than once, with options that have no value or the same value, or whose radio buttons do not repeat its name;
- `<template class="live">`, which is not supported yet;
- a note that does not begin with `<meta charset="utf-8">` (only `<!doctype html>`, `<html>` with ordinary attributes and `<head>` may come before it), another encoding, or a NUL character: a browser could read another text than the one checked;
- an SVG `<use>` that points at an element that is or holds another `<use>`, or whose address is not a plain `#id`, and more than 10,000 elements copied by all the `<use>` of a note;
- more than 256 elements nested in one another, or more than 50,000 elements in all, counting the ones that a formatting tag left open, such as `<b>`, makes again in each later paragraph;
- a file that is not valid UTF-8, or a Git LFS pointer whose content was not fetched.

It warns about a class that is neither shared nor styled by the note, a fixed
colour in a `<style>`, a `style` attribute or an SVG without `class="light"`
(a `<mask>` may use any), an answer field outside a question, a missing `<title>`
or `<meta name="condash-note">`, a comment or `<title>` left open, a missing local image or linked
file, an image outside the conception, and a file stored in Git LFS.

With `--json`, the data is `{ "notes": [{ path, title, kind, errors, warnings }] }`.
On errors the same `notes` array is under `error` in the failure envelope.

`export` reports the warnings of `check`, one for each Mermaid diagram, which it
leaves as text (the app draws them), and one for each image it could not embed.
With `--json`, the data is `{ path, title, kind, warnings, output, bytes }`. On
errors the envelope is the one of `check`.

### `config`

Read or change condash configuration.

| Verb | What it does |
|---|---|
| `conception-path` | Print the resolved conception path |
| `path` | Print both config file paths (`settings.json` + `.condash/settings.json`) |
| `list [--global\|--effective]` | Print every key. Default reads `.condash/settings.json` (with legacy `condash.json` / `configuration.json` as read fallbacks); `--global` reads `settings.json`; `--effective` shows the merged view (conception ⊕ global) |
| `get <key> [--global\|--effective]` | Print one key's value, dot-separated path (`terminal.shell`). Same flag axis as `list` |
| `set <key> <value>` | Write a key. **The target file is chosen by the key, not by a flag** — see below |
| `migrate` | Copy legacy `condash.json` / `configuration.json` content into `.condash/settings.json`, tombstone the source, and gitignore `.condash/` (the same auto-migration the GUI runs on first open) |

`set` does not take a target selector. Since the two config files carry [disjoint schemas](config.md#all-config-keys), every key has exactly one home and condash derives the file from the key's first dotted segment:

- A **personal** key (`terminal`, `theme`, `uiFonts`, `autoSync`, `open_with`, `agents`, `pdf_viewer`, `layout`, …) writes the global `settings.json`.
- A **this-tree** key (`workspace_path`, `worktrees_path`, `repositories`, `retired_apps`, `long_lived_branches`) writes the conception's `.condash/settings.json`.
- Passing `--global` on a conception-owned key is a contradiction and **exits 2** with `<key> is a per-conception setting … Drop --global`. The flag is honoured only for a key the schema does not recognise (a typo, or the `$schema_doc` pointer), where it picks the file; without it such a key defaults to the conception file.

`--global` / `--effective` remain real target selectors on `list` and `get`, which only read.

The value is parsed as JSON when it starts with an optionally-negative digit, `"`, `[`, or `{`, or is the bare token `true` / `false` / `null` (so `condash config set autoSync.enabled true` writes a real boolean), and treated as a literal string otherwise — so `condash config set terminal.shell /bin/zsh` needs no quoting. Quote the value (`condash config set key '"true"'`) to force the literal string. Array-index segments (`repositories[0].path`) are **read-only**: set the whole array as one JSON value instead.

`config conception-path` is read-only: it resolves a conception using the normal precedence and validation, then prints its path/source. It fails if no valid tree resolves. `init` creates a tree without requiring an existing one; help (including `config conception-path --help`) and version bypass resolution. Use `config set lastConceptionPath <path>` to change the saved path, not `config conception-path`. A running condash app stays on the conception it has open and uses the new path at its next start; the CLI uses it at once.

### `help`

`condash help` prints the top-level help. `condash help <noun>` re-dispatches to the noun's `--help` path so there's only one source of help text per noun — every noun shows its full `Verbs:` overview, `condash help help` points back at the top-level help, and `condash help <noun> <verb>` is the per-verb alias — equivalent to `condash <noun> <verb> --help`.

Per-verb help is always printable: `condash <noun> <verb> --help` short-circuits before any required-flag or positional check, so you can read the usage without filling in arguments.

### Unknown-flag suggestions

When you mistype a flag, condash reports `Unknown flag: --foo (did you mean --bar?)` if a valid flag for the same noun is within Levenshtein distance ≤ 2. The suggestion pool is the union of every flag known to the noun (across its verbs), so a typo of a sibling-verb flag still gets surfaced. The check runs **before** required-flag validation — so `condash projects create --app foo` reports the typo of `--apps` before any other check. (An unknown noun reports `Unknown noun: X — run \`condash help\` for commands`.)

## Output modes

Default output is human-readable text aligned for a terminal. `--json` emits a single envelope:

```json
{
  "ok": true,
  "data": [/* … */],
  "warnings": []
}
```

`--ndjson` emits one object per line — useful for piping into `jq`:

```bash
condash projects list --ndjson | jq 'select(.status == "now")'
```

When neither is set and stdout is a TTY, ANSI styling is on. When stdout is piped, styling is off automatically (or override with `--no-color`).

## Worked examples

```bash
# What's currently active?
condash projects list --status now,review

# All items for one app, sorted by date.
condash projects list --apps notes.vcoeur.com --sort date

# Resolve a slug, then open the README in $EDITOR.
$EDITOR "$(condash projects resolve fuzzy-search-v2)"/README.md

# Validate every item in the tree.
condash projects validate --all

# Search across both trees for a phrase.
condash search "session cookie" --scope all --limit 20

# Update shipped skills after upgrading condash.
condash skills install

# Pipe to jq.
condash projects list --json | jq '.data[] | select(.kind == "incident")'
```

## What's not in the CLI

- **Headless GUI mode.** The CLI never opens a window. There's no embedded HTTP server and no browser-friendly URL to point Playwright at.
- **A daemon / background watcher.** The CLI is one-shot per invocation. The chokidar watcher runs only when the GUI is open.
- **Step toggles and note edits.** Status changes (`status set`, `close`, `reopen`), the next state (`next set`, `next clear`), creation (`create`), and timeline backfills (`backfill-closed`) are wired into the CLI. Step toggles, note bodies, and config-file edits stay GUI-only — use the [`/projects` skill](skill.md) from an AI agent session for anything richer.
- **A server mode.** condash is local on purpose — no server, no accounts; collaboration works through git, each collaborator on their own checkout — see [Non-goals](../explanation/non-goals.md).

## See also

- [Configuration files](config.md) — the JSON schemas the CLI shares with the GUI.
- [Environment variables](env.md) — what the binary reads from the environment.
- [Management skill](skill.md) — skills for AI coding agents that wrap the CLI.
