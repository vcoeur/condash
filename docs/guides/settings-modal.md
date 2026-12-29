---
title: The Settings modal · condash guide
description: Where condash keeps its configuration — one scrolling modal, two files with disjoint schemas, and which setting lives where.
---

# The Settings modal

> **Audience.** Daily user.

**When to read this.** You want to change something — your theme, your shell, the repos on the Code pane, an agent launcher — and you'd rather click than hand-edit JSON. Or you set a value and it didn't take, and you need to understand which file won.

Open it from the **Settings** icon in the top bar, **File → Settings**, or `Ctrl+,`. It's a full-viewport modal, not a popover. Everything it edits is plain JSON on disk — the modal is a convenience over the same two files documented in **[Config files](../reference/config.md)**; nothing here is exclusive to the UI.

![Settings modal — the left rail grouped under Personal · this machine and This conception, with the Appearance section and its scope chip on the right](../assets/screenshots/settings-modal-light.png#only-light)
![Settings modal — the left rail grouped under Personal · this machine and This conception, with the Appearance section and its scope chip on the right](../assets/screenshots/settings-modal-dark.png#only-dark)

## One modal, two files

There are no tabs. The modal is a single scrolling surface; the left rail groups its sections under two scope headers, one per file. **Every setting has exactly one home** — the two files have disjoint schemas, so a setting is never in both, and there is nothing to override or inherit. The scope header decides **which file** the sections under it write to:

| Scope group | Writes to | Holds |
|-----|-----------|-------|
| **Personal · this machine** | `settings.json` in the OS user-data directory (per-machine) | Everything personal to you and this machine — appearance, terminal, launchers, open-with — plus the active conception path and recents list. |
| **This conception** | `<conception>/.condash/settings.json` (per-tree, per-host) | Only what describes *this* tree: its workspace / worktree paths and its repo list. |

Each section also carries a **scope chip** naming the file it writes. The active conception path and the recents list are personal-only — they describe your machine, not any one tree.

## Which sections live where

The left rail lists every section once, under its scope group:

- **Personal · this machine** — Recent conceptions · Appearance · Terminal · Launchers · Open with · Auto-commit
- **This conception** — Workspace & paths · Repositories

Below the rail sit two buttons — **Open settings.json** and **Open .condash/settings.json** — that hand the raw file to your **OS default editor** for that file type (not `$EDITOR`; this is `shell.openPath`, so it's whatever your desktop opens a `.json` with).

| Section | Scope group | Config key(s) | Guide |
|---------|-------------|---------------|-------|
| Recent conceptions | Personal | *(managed outside the file)* | [Configure the conception path](configure-conception-path.md) |
| Appearance | Personal | `theme`, `uiFonts`, `cardMinWidth` | — |
| Terminal | Personal | `terminal` | [Embedded terminal](terminal.md) |
| Launchers | Personal | `agents` | [Agent CLIs and model providers](agent-clis-and-models.md) |
| Open with | Personal | `open_with` | [Repositories and open-with launchers](repositories-and-open-with.md) |
| Auto-commit | Personal | `autoSync` | [Auto-commit](auto-commit.md) |
| Workspace & paths | This conception | `workspace_path`, `worktrees_path`, `long_lived_branches` | [Repositories and open-with launchers](repositories-and-open-with.md) |
| Repositories | This conception | `repositories` | [Repositories and open-with launchers](repositories-and-open-with.md) |

App identity (`#handle`, `retired_apps`, `aliases`) is edited inline in the **Repositories** section — see **[Applications and handles](applications-and-handles.md)**.

## Finding a setting

A **Search settings…** box sits directly under the modal header, above the rail and the scrolling surface. Type into it and every field across **both** files is filtered live; a `×` on the right clears it. This is the fastest way into the modal — you rarely need to know which section owns a key, only roughly what it's called.

## One home per setting — no inheritance

Because the two files have disjoint schemas, there is no override and no inheritance: a setting reads from its one owning file, full stop. There are no inheritance badges, no **Reset to global** buttons, and no per-conception diff view — all of that went away with the scope-partition revamp. A setting written to the wrong file by an older condash is relocated to its owning file automatically the next time you open the conception (see [Config files → Scope-partition migration](../reference/config.md#scope-partition-migrator)).

A small **dirty pip** next to a section label means that section has unsaved edits. Stage as many edits as you like across both files, then **Save** to flush them to disk (each file through its own atomic CAS write) or **Discard** to drop them. The rail highlights whichever section is currently in view as you scroll.

Closing the modal with staged edits — `Esc`, the `×`, or a backdrop click — raises a **Save before closing?** confirmation offering *Keep editing*, *Discard and close*, and *Save and close*. Opening another window in its place (Search, New project, Help…), quitting with **File → Quit**, closing condash with the close button of its window, **View → Reload window** and switching to another conception ask the same question. An edit made while a save is being written stays staged for the next one.

A text counts as unsaved from the first key, before you leave its field. A number out of its limits, or a memory size that systemd refuses (`8` for `8G`, a zero for anything but swap, more than `100%`; `1.5G` and `4G 512M` are sizes too), is marked and never written: **Save** writes nothing until you correct it, and says which field is wrong. **Discard** gives the saved value back, and so does typing it again. A search that hides the field keeps its text.

While nothing is being edited, Settings follows its files: that of the conception as soon as it changes, `settings.json` when the condash window gets the focus. With an unsaved edit, or in the middle of typing, the page stays as it is, and **Save** adds your edits to what the file holds by then. In the lists of repositories and launchers, a row that another program added, changed or removed is kept that way, unless you edited the same row: then yours is saved. When a file that was read becomes broken or is deleted, its last settings stay on screen, a line at the top says so, and nothing can be saved in it until it is back. A deleted file that is back is seen when the window gets the focus.

If one of the two files cannot be read when Settings opens, or does not hold a JSON object, Settings says so at the top and shows its settings as empty. They cannot be changed until the file is read, because a change would replace its lists. Repair the file: Settings then reads it by itself, or press **Read again**. The settings of the other file work as usual. A conception that has no settings file yet can be edited like any other: the first **Save** creates it, or moves there what an old `condash.json` holds.

While `settings.json` is broken, condash leaves it as it is: it goes on with the last settings it read or wrote, and refuses to save a theme, a layout or anything else there, saying so, until you repair the file. If the file is still broken at the next start, or cannot be read, condash asks before it opens: **Start with the defaults** keeps the file next to the new one, under the name that the question gives (`settings.json.corrupt-<time>`), and **Quit** changes nothing, so that you can repair it. When the file can neither be read nor renamed, the choices are **Try again** and **Quit**.

## What it does *not* edit

Some keys are written by the app as you use it, or carried for round-trip only, and have no Settings section:

- **Layout and UI state** — `layout`, `selectedBranches`, `branchFilterStickyAll`, `treeExpansion`, `skillsActiveScope`.
- **Welcome-screen dismissal** — `welcome`.
- **Conception path tracking** — `lastConceptionPath` and `recentConceptionPaths` (the Recent conceptions section *shows* the list but the file is managed outside the modal).
- **`pdf_viewer`** — present in the schema and preserved across saves, but not surfaced and not currently consumed. See [Deliverables and PDFs](deliverables.md#opening-pdfs-in-your-os-viewer).
- **`retired_apps`** — a conception key written by `condash applications`.

For the exhaustive key list, see **[Config files → All config keys](../reference/config.md#all-config-keys)**.

→ Prefer editing the JSON directly? Every key, with defaults and which file owns it, is in **[Config files](../reference/config.md)**.
