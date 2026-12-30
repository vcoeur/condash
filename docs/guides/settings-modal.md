---
title: The Settings modal · condash guide
description: Where condash keeps its configuration — one window, two files with disjoint schemas, which setting lives where, and how to find, change and undo one.
---

# The Settings modal

> **Audience.** Daily user.

**When to read this.** You want to change something — your theme, your shell, the repos on the Code pane, an agent launcher — and you'd rather click than hand-edit JSON. Or you set a value and it didn't take, and you need to understand which file won.

Open it from the **Settings** icon in the top bar, **File → Settings**, or `Ctrl+,`. It's a full-viewport modal, not a popover. Everything it edits is plain JSON on disk — the modal is a convenience over the same two files documented in **[Config files](../reference/config.md)**; nothing here is exclusive to the UI.

![Settings modal — the list of sections on the left, by file, and the settings on the right](../assets/screenshots/settings-modal-light.png#only-light)
![Settings modal — the list of sections on the left, by file, and the settings on the right](../assets/screenshots/settings-modal-dark.png#only-dark)

## One window, two files

Settings is one page, with the list of its sections on the left. **Every setting has exactly one home**: the two files have disjoint schemas, so a setting is never in both, and there is nothing to override or inherit.

| Mark | Writes to | Holds |
|-----|-----------|-------|
| **● This machine** | `settings.json` in the OS user-data directory (per-machine) | What is yours on this machine, for every conception: appearance, terminal, launchers, open-with, auto-commit, and the recent conceptions. |
| **◆ This conception** | `<conception>/.condash/settings.json` (per-tree, per-host) | Only what describes *this* tree: its folders, its protected branches, its repositories. |

Each setting carries the mark of its file. Click it to see the full path of the file and the key of the setting, to open the file or to copy the key.

The list on the left ends with **Open machine file** and **Open conception file**, which hand the raw file to your **OS default editor** for that file type (not `$EDITOR`; this is `shell.openPath`, so it's whatever your desktop opens a `.json` with). In a narrow window the list is not shown: use the search and the filters.

## Which sections live where

| Section | File | Config key(s) | Guide |
|---------|------|---------------|-------|
| Appearance | machine | `theme`, `uiFonts`, `cardMinWidth` | — |
| Terminal | machine | `terminal` | [Embedded terminal](terminal.md) |
| Launchers | machine | `agents` | [Agent CLIs and model providers](agent-clis-and-models.md) |
| Open with | machine | `open_with` | [Repositories and open-with launchers](repositories-and-open-with.md) |
| Auto-commit | machine | `autoSync` | [Auto-commit](auto-commit.md) |
| Recent conceptions | machine | `recentConceptionPaths` | [Configure the conception path](configure-conception-path.md) |
| Folders and branches | conception | `workspace_path`, `worktrees_path`, `long_lived_branches` | [Repositories and open-with launchers](repositories-and-open-with.md) |
| Repositories | conception | `repositories` | [Repositories and open-with launchers](repositories-and-open-with.md) |
| Retired apps | conception | `retired_apps`, shown only | [Applications and handles](applications-and-handles.md) |

The `#handle` of an app is a field of its repository; `condash applications rename` records its old names as `aliases` — see **[Applications and handles](applications-and-handles.md)**.

## Finding a setting

The search is at the top, and `Ctrl+F` goes to it. It looks in every section at once, in the names, the descriptions, the keys and the values, whatever the capitals and the accents. What it finds is highlighted, and the list on the left counts it by section. `↓` goes from the search to the first setting found.

Beside it, **This machine** and **This conception** keep the settings of one file, and **Changed from default** those that have another value than their default. `Esc` clears the search and the filters first, then closes Settings.

## Changing a setting

Each setting is one line: its name, its control, and its default when it has another value. **Use default** removes the key from the file, so a later change of the default applies to you too. So does choosing the default value again. A list of items (repositories, launchers, actions of a menu) has no **Use default**: remove its items instead.

A setting that needs another one is greyed while that one is off, and offers to turn it on. A field that holds a wrong text stays open until you correct it. A repository, a launcher or an action of a menu is one line too: click it to edit it.

## Saving

Nothing is written until you press **Save**, which writes the edits of both files, each through its own atomic CAS write. **Discard** drops them. The top of the window counts the unsaved changes: click the count to see each one, by file, with its old and its new value, to go to it, or to **Undo** it alone. A dot in the list on the left marks the sections that hold one.

Two things apply at once, without Save, and say so: **Record performance figures**, and what you remove from **Recent conceptions**.

Closing the modal with unsaved edits — `Esc`, **Back**, or a backdrop click — raises a **Save before closing?** confirmation offering *Keep editing*, *Discard and close*, and *Save and close*. Opening another window in its place (Search, New project, Help…), quitting with **File → Quit**, closing condash with the close button of its window, **View → Reload window** and switching to another conception ask the same question. An edit made while a save is being written stays staged for the next one.

A text counts as unsaved from the first key, before you leave its field. A number out of its limits, or a memory size that systemd refuses (`8` for `8G`, a zero for anything but swap, more than `100%`; `1.5G` and `4G 512M` are sizes too), is explained beside its field and never written: **Save** writes nothing until you correct it, and says which field is wrong. The same goes for a list you edited that holds a launcher without an id, a heading without a text, or a repository or sub repo with neither a name nor a path while another of its fields is filled. **Discard** gives the saved value back, and so does typing it again. A search that hides the field keeps its text.

While nothing is being edited, Settings follows its files: that of the conception as soon as it changes, `settings.json` when the condash window gets the focus. With an unsaved edit, or in the middle of typing, the page stays as it is, and **Save** adds your edits to what the file holds by then. What another program wrote stays, also in a group of settings that was not in the file before, or that you have just emptied. The same goes for the list of repositories and that of launchers; the actions of a menu and the protected branches, once edited, are saved whole, as you see them. When it deleted a whole group, such as `terminal`, only the settings you edited there come back, except that a program of **Open with** whose name you edited keeps its command too. When you edited the list of repositories or of launchers, a row that another program added to it is kept only if that program did nothing else than add rows or change other fields of the existing ones, such as a command; a row that you both changed is saved as yours. Otherwise your list is saved as you see it, without the changes of that program: when it removed, moved or renamed a row, changed the path or handle of a repository or the id of a launcher, or touched a heading; when you added, removed, renamed or moved a heading; when a row is blank or a launcher has no id; and when two rows share a name, a path, a handle or an id. When a file that was read becomes broken or is deleted, its last settings stay on screen, a line at the top says so, and nothing can be saved in it until it is back. The file of the conception is seen as soon as it is back, `settings.json` when the window gets the focus.

If one of the two files cannot be read when Settings opens, does not hold a JSON object, or has another kind of value where a list, an object or a text of an item is expected (`"repositories": {}`), Settings says so at the top, with the key, and shows its settings as empty. They cannot be changed until the file is read, because a change would replace its lists. Repair the file: Settings then reads it by itself, or press **Read again**. The settings of the other file work as usual. A `null` is no mistake: it counts as a setting that is not there, and goes away at the next **Save** of its file. A conception that has no settings file yet can be edited like any other: the first **Save** creates it, or moves there what an old `condash.json` holds.

A key that condash does not know and that holds a value is never dropped, at the top of a file or inside a launcher, an action, a repository or a heading: **Save** writes nothing and names the key and its place, such as `settings.json: agents, item 1 — Unrecognized key: "note"`. Remove the key from the file, then save again: what you edited is still there.

While `settings.json` is broken, condash leaves it as it is: it goes on with the last settings it read or wrote, and refuses to save a theme, a layout or anything else there, saying so, until you repair the file. If the file is still broken at the next start, or cannot be read, condash asks before it opens: **Start with the defaults** keeps the file next to the new one, under the name that the question gives (`settings.json.corrupt-<time>`), and **Quit** changes nothing, so that you can repair it. When the file can neither be read nor renamed, the choices are **Try again** and **Quit**.

## What it does *not* edit

Some keys are written by the app as you use it, or carried for round-trip only, and have no Settings section:

- **Layout and UI state** — `layout`, `selectedBranches`, `branchFilterStickyAll`, `treeExpansion`, `skillsActiveScope`.
- **Welcome-screen dismissal** — `welcome`.
- **Conception path tracking** — `lastConceptionPath`. Recent conceptions can only be opened or removed.
- **`pdf_viewer`** — present in the schema and preserved across saves, but not surfaced and not currently consumed. See [Deliverables and PDFs](deliverables.md#opening-pdfs-in-your-os-viewer).
- **`retired_apps`** — shown, but written by `condash applications`.

For the exhaustive key list, see **[Config files → All config keys](../reference/config.md#all-config-keys)**.

→ Prefer editing the JSON directly? Every key, with defaults and which file owns it, is in **[Config files](../reference/config.md)**.
