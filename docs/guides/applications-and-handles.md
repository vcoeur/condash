---
title: Applications and handles · condash guide
description: How condash identifies each app by one canonical #handle, where the registry lives, and how to manage it from the CLI.
---

# Applications and handles

> **Audience.** Daily user managing more than one repo.

**When to read this.** A project README's `apps:` value shows up wrong on the card, you renamed a repo and old references broke, or you're adding a new app and want it to read consistently everywhere.

## One app, one `#handle`

Every app condash knows about has exactly one canonical **`#handle`** — a short, lowercase token (`#condash`, `#kasten`, `#painting-manager`). The handle is the single identity used in:

- the coloured label on Code-pane cards (`#handle`) and on project cards (without the `#`), coloured by a stable hash of the handle,
- a project README's `apps:` list,
- the generated Apps table in `AGENTS.md`,
- cross-tree search.

!!! note "The sigil is `#`, not `@`"
    Earlier versions used `@handle`. condash switched to `#` in v4.8.0 because a leading `@` triggers file-path autocompletion in agent CLIs, which mangled handles mid-prompt; `#` is unbound. A stray `@`-prefixed value no longer resolves and `validate` flags it. In a YAML `apps:` list a `#` value **must be quoted** (an unquoted leading `#` is a YAML comment):

    ```yaml
    apps:
      - "#condash"
      - "#kasten"
      - "~/src/other/Thing"   # unregistered repo → absolute path
    ```

## Where the registry lives

The registry is your config's **`repositories[]`** array — a conception-owned key, so it lives in this tree's `.condash/settings.json` (and nowhere else). Each entry's `handle` defaults to the directory name — sigil-stripped and lowercased — so simple repos need set nothing. Domain-style or camelCase repos should pin one explicitly:

```json
{
  "repositories": [
    "condash",
    { "handle": "kasten", "path": "notes.vcoeur.com" },
    { "handle": "painting-manager", "path": "PaintingManager", "aliases": ["PaintingManager"] }
  ]
}
```

- **`handle`** — the canonical identity. Omit it and you get `appHandle(name)` (directory name, sigil-stripped + lowercased).
- **`name`** / **`path`** — an entry needs at least one of them. `name` is a bare directory name under `workspace_path`; `path` locates a repo directly, and the directory name is then its `basename` — which is why the entries above give `path` and no `name`.
- **`aliases`** — legacy spellings that still resolve to this handle. `validate` flags a README `apps:` value matching an alias and suggests the `#handle` rewrite; `rename` records the old handle here for you.
- **`label`** — an optional human title rendered as a secondary subtitle; the primary pill is always the `#handle`.
- **`submodules`** — nested repo entries are apps in their own right: each gets a handle by the same rules and resolves everywhere a handle is expected (a project may depend on a single submodule of a repo). `list` and the generated Apps table render them under their parent, prefixed `↳`.
  > **A submodule's `path` is relative to its parent, but `list` prints it relative to the workspace.** `{ "handle": "gamma", "path": "gamma" }` under parent `beta` resolves to `<workspace>/beta/gamma`, which `list` shows as `beta/gamma`. Do **not** feed that displayed value back to `set --path` — `beta/gamma` under `beta` resolves to `<workspace>/beta/beta/gamma`. Pass the path as it is written in the file, relative to the parent directory.

> **Not every array element is a repo.** `repositories[]` also accepts **section markers** — `{ "section": "Services" }` — which group the Code pane's cards and the Settings modal's rows under a heading. They carry no identity and no behaviour, and the config walker strips them before any consumer sees the list, so `applications list` will never show one. Expect them if you hand-edit a registry someone else wrote.

### Retired apps

A repo that no longer exists but is still referenced by closed-project READMEs goes in the top-level **`retired_apps`** list:

```json
{ "retired_apps": [{ "handle": "kasten-manager", "label": "KastenManager", "aliases": ["KastenManager"] }] }
```

Retired handles **resolve** (so history stays valid) but are never rendered as cards and never appear in the generated Apps table. A handle is either live (in `repositories`) or retired (here) — never both.

### The committed registry file

`sync-docs` normally reads the table from this gitignored, per-machine settings file — which makes the committed Apps table a function of local configuration. The optional committed file `condash-apps.json` at the conception root fixes that: when it exists, `sync-docs` reads the table's registry from it alone. Adopt it with `condash applications sync-docs --export`; the file's schema and rules are in **[Config files → `condash-apps.json`](../reference/config.md#condash-appsjson--the-committed-apps-registry)**. While the file exists, `applications add` / `set` / `rename` refresh it automatically in the same operation — the registry you mutate and the committed file never diverge.

## How `apps:` values resolve

A project README's `apps:` entry must be one of:

- a live `#handle` (in `repositories` — top-level or submodule),
- a retired `#handle` (in `retired_apps`),
- or an absolute path to an unregistered repo outside the workspace (`~/src/other/Thing`).

A bare directory name, a domain (`notes.vcoeur.com`), a label, or a sub-path are **legacy forms** — `condash applications validate` flags each and suggests the canonical `#handle`.

## Managing it from the CLI

```bash
condash applications list                # every app, live + retired
condash applications add fovea --path fovea --label "Fovea"
condash applications set kasten --label "Kasten"
condash applications rename fovea fovea-web   # cascades into README apps: refs
condash applications validate            # exit 3 on an unresolved reference
condash applications validate --fix      # canonicalise every resolvable value
condash applications sync-docs           # regenerate the AGENTS.md Apps table
condash applications sync-docs --export  # write the committed condash-apps.json registry
```

| Verb | What it does |
|------|--------------|
| `list` | List every registered app (live + retired) with handle, label, path; submodules render indented under their parent (`↳ #child`). |
| `add <handle> --path <p> [--label <l>] [--purpose <t>]` | Register a new live app (top-level only — there is no parent flag, so a submodule cannot be created here). `--purpose` is deprecated — no effect since v4.139.0; kept for compatibility. |
| `set <handle> [--label <l>] [--purpose <t>] [--path <p>]` | Update a registered app — any handle `list` shows, submodules included. An entry written as a bare string is widened to object form so it can hold the field; its handle is unchanged. `--path ""` is rejected because a registered app must keep a non-empty locator. `--purpose` is deprecated — no effect since v4.139.0; kept for compatibility. |
| `rename <old> <new>` | Rename a handle; records the old as an alias **and** rewrites every project README `apps:` reference that pointed at it. |
| `sync-docs [--export]` | Regenerate the Apps table in `AGENTS.md` between the `condash:apps` sentinels from the registry. (Agent-specific files like `CLAUDE.md` are virtual renders of `AGENTS.md` and are never written to disk.) `--export` writes the registry to the committed file `condash-apps.json` instead — once that file exists, `sync-docs` reads the table from it, making the committed table reproducible from the repository alone. While the file exists, `add` / `set` / `rename` also re-export it in the same operation (same validation as `--export`), so it never drifts from the settings registry; without it, those verbs create nothing implicitly. The AGENTS.md table itself is only regenerated by `sync-docs`. |
| `validate [--fix]` | Check every README `apps:` value resolves to a known `#handle` or existing path. `--fix` canonicalises every resolvable value (bare names and aliases alike), leaving only the unresolvable ones for a human. |

→ Schema details for `repositories[]` and `retired_apps` are in **[Config files → repositories](../reference/config.md#repositories)**. The full CLI surface is in **[CLI → applications](../reference/cli.md#applications)**. How handles read inside an `AGENTS.md` `## Specifics` section: **[AGENTS.md style guide](../reference/agents-md-style.md)**.
