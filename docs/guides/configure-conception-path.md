---
title: Configure the conception path · condash guide
description: Point condash at the directory it should render — persistently or by hand-editing settings.json.
---

# Configure the conception path

> **Audience.** New user and Daily user.

**When to read this.** You want condash to render a tree other than the one it's using now, or you want to know all the ways that path can be set.

The conception path is the only piece of configuration condash needs before it can start. Everything else has a sensible default.

## Option 1 — first-launch folder picker

On first launch with no tree configured, condash opens a native folder picker. Pick the directory containing your `projects/` + (optional) `.condash/settings.json` and condash writes the choice to `${XDG_CONFIG_HOME:-~/.config}/condash/settings.json` (or the platform equivalent — see [Config files](../reference/config.md#at-a-glance)). Subsequent launches reuse the saved path automatically.

This is the right setup for your main tree — the path you work in every day.

## Option 2 — File → Open…

After the first launch, **File → Open…** (shortcut `Ctrl+O`) reopens the same native folder picker. Pick a different directory and condash reloads against it without restarting; the new path is written to `settings.json`. This is the friendly way to switch between two trees you both use regularly.

### File → Open Recent

Once you have opened more than one tree, **File → Open Recent** carries a live submenu of the trees you've used, each labelled `<basename> — <parent path>` so two trees with the same directory name stay distinguishable. The currently open one is check-marked. A **Clear menu** entry at the bottom empties the list.

The same list is surfaced inside the app as the **Recent conceptions** section of the Settings modal. It's backed by `recentConceptionPaths` in the per-machine `settings.json` — the app maintains it for you. Click a path there to switch to it, or take it off the list, which applies at once.

### What happens to open windows

Each way of switching works the same. If a window holds text you have not saved, condash asks about it first, one window at a time, with the question that window asks when you close it. A form that has no such question, such as **New project** or **Waits for**, asks **Close with unsaved changes?**.

- **Cancel**, **Keep editing** or `Esc`: nothing changes, and every text is still there, even in a window where you had already answered *Discard*.
- **Discard**: the text is dropped once the other conception is open.
- **Save** in the top bar of a note: the text is saved in the conception you are leaving, and the note stays open. Switch again to leave. If the save fails, the note says why.
- **Save and close** in Settings: the settings are saved, then condash switches. If the save fails, you stay: a message says so, and Settings says why.

Then every window closes, Help and Settings included. With **File → Open…**, the questions come before the folder picker; if you cancel the picker, the windows come back as they were. If you reload the window while the picker is open, a folder you then choose in it changes nothing: open the picker again. Until the change is over, only the terminal can be used. If a note or a folder is still being created, the switch waits for it, and a message says so.

Choosing the conception that is already open in **Open Recent** only reads it again: condash asks nothing and closes nothing, even if the path is another way to the same folder, such as a symbolic link. If a link now leads to another folder, it is a switch like any other.

## Option 3 — edit `settings.json` by hand

Change the saved path without re-launching the picker by editing `${XDG_CONFIG_HOME:-~/.config}/condash/settings.json` directly:

```json
{
  "lastConceptionPath": "/home/you/another-tree"
}
```

`condash config set lastConceptionPath <path>` does the same. The path is read when condash starts: if condash is running, it stays on the conception it has open, and uses the new path the next time you start it. Switching to another conception in the app before that replaces the path you wrote.

Delete the file to force the folder picker on the next launch.

## Option 4 — `CONDASH_CONCEPTION_PATH` for a one-off

A session-scoped override:

```bash
CONDASH_CONCEPTION_PATH=/tmp/scratch-tree condash
```

The env var wins over `settings.json` for that launch only. It is **not** persisted, so the next plain `condash` falls back to the saved path. If you switch to another conception in the app, the whole app follows, and that choice is saved as usual; the next launch with the variable starts on the variable's tree again. Terminals, runs and launchers started after the switch get the new path in `CONDASH_CONCEPTION_PATH`, so `condash` works on the same tree there. A terminal that was already open keeps the path it started with: open a new one, or set the variable in it. Useful for demos and scratch trees.

## Resolution order

On startup condash checks, in order:

1. `CONDASH_CONCEPTION_PATH` environment variable (one-shot override).
2. `lastConceptionPath` in `settings.json`.
3. First-launch folder picker. Writes the choice back to `settings.json`.
4. Hard error — condash refuses to start.

Those are the GUI's steps. The CLI resolves through a longer chain — a `--conception` flag, `CLAUDE_PROJECT_DIR`, and a cwd walk-up all take precedence over `lastConceptionPath` — see [CLI → Conception-path resolution](../reference/cli.md#conception-path-resolution) for the full picture.

For the CLI, `--conception` is a hard choice, followed by `CONDASH_CONCEPTION_PATH` (or the legacy `CONDASH_CONCEPTION` when the canonical variable is unset). An invalid selected override stops immediately with `NO_CONCEPTION` (exit 5), reporting the selected path and detection reason; it never falls back to another tree. A valid flag wins over either environment variable, and the canonical variable wins over the legacy one. Detection requires a `projects/` directory and one of `.condash/settings.json`, `condash.json`, or `configuration.json`. Without an explicit override, `CLAUDE_PROJECT_DIR`, the cwd walk, and the saved path remain advisory fallbacks. Help/version and `init` need no existing resolved tree. `config conception-path --help` bypasses resolution, but an ordinary `config conception-path` resolves normally and only prints the path/source, failing on an invalid explicit selection. Change the saved path with `config set lastConceptionPath <path>`; `config conception-path` is not a setter.

**File → Open…** doesn't fit this list because it runs after startup: it triggers the same picker as step 3 on demand, then stores its result the same way.

## When to use a scratch tree

A scratch tree is any directory with a minimal `projects/YYYY-MM/` layout that you point condash at temporarily. Common reasons:

- **Learning** — a fresh tree you create yourself, walked through in [Get started](../get-started/index.md#first-launch).
- **Onboarding a teammate** — fork a small sample tree, have them point condash at it, walk them through creating their first item, then point them at the team tree.
- **Snapshot of a bug** — reduce a broken tree to a minimal reproducer, commit it, and file the issue with the snapshot path in the repro steps.

The cheapest way to make one:

```bash
mkdir -p /tmp/scratch-tree/projects/2026-04
```

Then either edit `settings.json` to point at `/tmp/scratch-tree`, or delete `settings.json` and pick the new path on the next launch. The Projects pane will be empty but the dashboard will render. Add README files under `projects/2026-04/` and they show up immediately — chokidar pushes the change into the renderer.

## Multiple machines pointed at the same tree

`lastConceptionPath` lives in `settings.json` and is per-machine — absolute paths typically differ across hosts (different users, different mount points). The tree itself carries `.condash/settings.json` at its root.

The split between those two files is **total and disjoint**, not a fallback chain: every key has exactly one owning file, so nothing is inherited and nothing overrides anything. `workspace_path`, `worktrees_path`, `repositories`, `retired_apps`, and `long_lived_branches` belong to the tree; everything else — `terminal`, `theme`, `agents`, `open_with`, `autoSync`, `pdf_viewer`, layout state, and the path-tracking keys above — is personal and per-machine. A key written to the wrong file is **rejected by the schema** and relocated to its owner by the scope-partition migrator the next time you open the conception. See [The Settings modal](settings-modal.md) and [Config files → Scope-partition migration](../reference/config.md#scope-partition-migrator).
