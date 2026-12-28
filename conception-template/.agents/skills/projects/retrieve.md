# /projects — retrieve (list / read / search / validate / export)

Actions that change nothing in the `projects/` tree. They all delegate the mechanical work to the `condash` CLI; the skill keeps only the editorial layer (slug disambiguation, summary phrasing, follow-up prompts).

## `list`

Trigger: `/projects list [kind=<k>] [status=<s>] [apps=<a>] [branch=<b>] [next=<n>]`.

```bash
condash projects list [--kind <k>] [--status <s>] [--apps <a>] [--branch <b>] [--next <n>] --json
```

The CLI returns one row per item with parsed `kind` / `status` / `apps` / `branch` / `date` / `stepCounts` / `headerWarnings`, sorted by status (urgency-first `now → review → later → backlog → done`), then slug. Multiple values are comma-separated (`--kind incident,document`).

Render to the user as:

```
<status>  <kind>  <title>  — projects/<month>/<slug>/  [apps]  (branch)
```

Truncate title and apps to keep one line each. If long, print counts per status at the top. Surface any `headerWarnings` rows with the bad fields named.

`--next` filters on who or what moves the project next (`user`, `agent`, `working`, `blocked`). Every row has `next`, `nextReason`, `nextBlockedBy` and `nextLifted`, which is true when every blocking project is done:

- "What needs me?" → `condash projects list --next user,working --json`: the `user` rows, and the `working` rows whose reason names something for the user. Give the reasons.
- "What can be launched?" → `condash projects list --next agent,blocked --json`: the `agent` rows, and the `blocked` rows whose `nextLifted` is true. List them; start one only when the user asks.

Fast path — no filters: `condash projects list --status now,review --json` is usually what the user means.

## `read`

Trigger: `/projects read <slug>`.

1. **Resolve the slug** with `condash projects resolve <slug> --json`. Exit code 4 → no match (re-prompt). Exit code 6 → ambiguous (the JSON `data.candidates` list carries the disambiguation).
2. **Read the README + notes** in one shot:

   ```bash
   condash projects read <slug> --with-notes --json
   ```

   The CLI returns the full header (title / kind / status / date / apps / branch / base / next), `summary`, `steps`, `deliverables`, and a `notes[]` array of `{relPath, content}`.
3. **Summarise** the item to the user: title, kind, status, apps, branch, what's done, what's pending, recent timeline entries. Keep the editorial framing in the skill — the CLI gives you the raw fields.

## `search`

Trigger: `/projects search <keyword> [kind=<k>] [status=<s>]`.

```bash
condash projects search "<query>" [--kind <k>] [--status <s>] --limit 50 --json
```

The CLI runs the same scoring/snippet engine the dashboard uses, scoped to projects, and decorates each hit with `headerKind` / `headerStatus` / `headerApps` so the user can triage without a second round-trip. Report one line per match:

```
<month>/<slug>: <file>: <snippet>   [kind, status]
```

`--kind=` / `--status=` filters apply against the item's parsed header before reporting.

## `validate`

Trigger: `/projects validate [<slug>]` or "is the header valid?".

```bash
condash projects validate [<slug>] --json
```

With a slug, validates one item's header against the canonical Status/Kind enums and the date↔folder invariant. Without a slug, walks the whole tree and reports every header with drift. Returns `{errors[], warnings[]}` per file: errors are exit-3-worthy (enum miss, regex miss), warnings are surfaced but never fail the call (missing field, soft date drift).

Use this when a user asks "did I write the header right?" or before a tree-wide migration.

## `export`

Trigger: `/projects export <slug>` or "send this project to someone".

```bash
condash projects export <slug> --output <file>.html
```

Writes the README and the notes directly in `notes/` as one HTML file that works offline. Nothing is read from `local/`. Write the file outside the conception, or in the item's `local/` if this conception's `.gitignore` covers it.

1. Run the command. Exit code 3 → nothing is written: an HTML visual note has errors (fix them with `/notes`), or the images are too heavy.
2. **Give the user the printed list** before the file goes to anyone: absolute paths in the text, images and links from outside the project, links that became text, missing images. It finds the usual paths, maybe not all. Do not send the file yourself.
3. If the list says that an MDX note or a Mermaid diagram is left as text, tell the user that the app draws them: open the project, then **More → Export as HTML**.

## Notes on performance

The CLI shells out once and parses once across the whole tree — no repeated globs, no per-hit re-parses. If a folder layout violation surfaces (item directly under `projects/` with no month dir), `list`/`read` report it through `headerWarnings`; surface that to the user and suggest moving the folder into the right month bucket before continuing.
