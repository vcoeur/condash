---
title: Keyboard shortcuts · condash reference
description: Every keyboard shortcut the dashboard and embedded terminal recognise, and which are configurable.
---

# Keyboard shortcuts

> **Audience.** Daily user.

## At a glance

| Area | Bindings | Configurable? |
|---|---|---|
| Application menu (File / View) | 7 set by condash, plus 11 OS defaults | no |
| Dashboard global | 5 | no |
| Menus | 4 | no |
| Project cards | 6 | no |
| Other controls of the panes | 2 | no |
| Note modal | 5 | no |
| Terminal — pane | 4 | yes (`terminal.*`) |
| Terminal — tabs and dividers | 5 | no |
| Terminal — xterm | 5 xterm-level (+ 1 pane-level re-listed for context) | no |

"Set by condash" means an explicit `accelerator:` in [`src/main/menu.ts`](https://github.com/vcoeur/condash/blob/main/src/main/menu.ts). The 11 OS defaults come from Electron `role:` menu items — the whole Edit menu plus zoom / devtools / fullscreen — and carry whatever binding the platform assigns; they are listed below but counted separately because condash does not choose them.

## Application menu

The OS menu bar carries every system-level shortcut. Each item also dispatches an internal `MenuCommand` (see [`src/shared/api.ts`](https://github.com/vcoeur/condash/blob/main/src/shared/api.ts) `MenuCommand`) so the renderer can hook the same intent without going through the menu.

| Menu | Item | Shortcut | What it does |
|---|---|---|---|
| File | Open… | `Ctrl+O` / `Cmd+O` | Reopen the conception folder picker. |
| File | Open Recent ▸ | — | Submenu of the last five conception paths, plus **Clear menu**. Picking one switches conception. |
| File | Open conception directory | — | Reveal the current conception in the OS file manager. |
| File | Settings | `Ctrl+,` / `Cmd+,` | Open the Settings modal. |
| File | Search… | `Ctrl+Shift+F` / `Cmd+Shift+F` | Open the global search modal. |
| File | New project… | `Ctrl+N` / `Cmd+N` | Open the new-project modal. |
| File | Quit | (no accelerator) | Ask to confirm, save the open notes, then ask about each window with unsaved text. If a note, a folder or a step is still being written, ask whether to quit without waiting. |
| View ▸ Working pane | Show Code | `Ctrl+Shift+C` / `Cmd+Shift+C` | Show/select Code; selecting it again leaves it visible, unlike a click on its active right-bar button. |
| View ▸ Working pane | Show Knowledge / Resources / Skills | — | Show/select that working pane without changing Projects visibility. At most one is checked; none is checked when the working pane is hidden. The choice is persisted. |
| View | Show Terminal | (no accelerator) | Toggle the Terminal pane at the bottom. `` Ctrl+` `` does the same, as a [shortcut of the terminal pane](#embedded-terminal-pane-level). |
| View | Refresh | `F5` | Drop the git-status TTL cache and re-read every list. |
| View | Reload window | `Ctrl+Shift+R` / `Cmd+Shift+R` | Reload the renderer (browser-style hard reload). Saves the open notes and asks about each window with unsaved text, and so does the close button of the condash window. If the page does not respond within 5 s of a close, a dialog offers to wait or to close anyway. The terminals keep running. |
| Help | About / Welcome / Quick start / … | — | Open the matching `docs/` page in the in-app Help modal. |

The View items round-trip through `getLayout` / `setLayout` — see [Config files — LayoutState](config.md#layoutstate). The visible state is kept in sync with the menu's `checkbox` items. Selecting a working pane persists it; the Terminal toggle does not move the pane selection. Diagnostics has no native View entry: use its button in the right bar.

### OS-default menu items

Eleven further items are Electron `role:` entries. condash sets **no** accelerator on any of them, so each item's label and binding come from Electron's per-platform defaults rather than from condash — which is why they are not listed with the accelerators above and why this page does not spell them out.

| Menu | Roles |
|---|---|
| Edit | `undo`, `redo`, `cut`, `copy`, `paste`, `selectAll` |
| View | `toggleDevTools`, `resetZoom`, `zoomIn`, `zoomOut`, `togglefullscreen` |

The Edit-menu roles act on whatever the OS considers focused. They are **not** the terminal's copy/paste path — a focused xterm handles `Ctrl+C` / `Ctrl+V` itself (see [xterm-level](#embedded-terminal-xterm-level)), because Electron's paste role does not reliably deliver a paste event to xterm's hidden textarea.

### The navigation buttons

**Projects** is the first button of the top bar and **Terminal** the first of the terminal strip. The **Settings** icon sits in the top bar between Search and the theme button. The right bar holds the working panes: **Code**, **Knowledge**, **Resources**, **Skills**, and **Diagnostics**. Active clicks hide their pane; inactive working clicks select without changing Projects visibility. Visibility persists. `Ctrl+Shift+C` and native View working commands show/select rather than toggle. `Esc` closes a dialog opened from a pane, never the pane or an open project.

## Dashboard global

| Shortcut | Action | Configurable |
|---|---|---|
| `Ctrl+K` / `Cmd+K` | Open the global search modal (same effect as `Ctrl+Shift+F`). | no |
| `Escape` | Close the open menu, else the topmost modal, one layer per press. Typed in the terminal beside a modal, it goes to the shell | no |
| `Tab` / `Shift+Tab` | In a window: go round its controls, without leaving it | no |
| `Page Up` / `Page Down` / `Home` / `End` | Scroll the window being read, or the open project when its tab or one of its section links has the focus. In a PDF, only after a click in its pages, or once `Tab` has gone through the toolbar to them | no |
| `?` | Toggle the keyboard-shortcut cheat-sheet overlay. Not from inside an HTML preview or a PDF | no |

`Tab` goes through the controls of the panes, and there is no "switch pane" shortcut. A window takes the keyboard once it opens, and gives the focus back to what opened it when it closes. `Enter` or `Space` still held down at that moment does nothing more until it is released, and a button held down with either acts once. When the terminal is shown beside a window and has the focus, every key of the window, `Escape` included, goes to the shell: click the window first, or use its close button. The name field of a tab and the terminal's Find bar keep their keys too. From a tab or a button of the terminal strip, `Escape` and the shortcuts of the window work, but `Enter` presses the tab or the button and the arrows do not move the selection of Search. Closing the menu of a tab gives the focus back to the terminal that had it, or to the tab when the menu was opened with the keyboard, else to the window.

From inside an HTML preview or a PDF, the shortcuts with `Ctrl`, `Alt` or `Cmd` work too, and the page hears them as well:

- The keys that move the caret or edit text stay in the page, even with a modifier: the arrows, `Home`, `End`, `Page Up`, `Page Down`, `Backspace`, `Delete`, `Enter` and `Tab`. condash cannot know whether a text field of the page has the focus. So `Ctrl+Left` and `Ctrl+Right` do not change the terminal tab from there, nor does any shortcut that you set to one of these keys.
- A key without a modifier, such as `?`, stays in the page too, since it may be text.
- `Ctrl+Shift+V` pastes in the page and, when the terminal is shown, also pastes the path of the newest screenshot in the terminal.
- A shortcut that you set to a combination of the application menu, for example `Ctrl+N`, does both actions.

## Menus

Every dropdown menu, the **More** menu of a note or file window included, and the right-click menu of a terminal tab or of a project card, can be used without the mouse.

| Shortcut | Action |
|---|---|
| `Enter` / `Space` | On a button that has a menu: open it, with the focus on its first entry. In the menu: choose the entry, or tick it with `Space` in the **Apps** and **Branches** filters, which stay open. |
| `Up` / `Down` | Move to the previous / next entry, going round at the ends and skipping disabled ones. In a menu opened with the mouse, the first arrow starts at the last / first entry. |
| `Home` / `End` | Move to the first / last entry. |
| `Escape` / `Tab` | Close the menu. If it has a button, the focus goes back to it, and the next `Tab` moves on from there. |

**New shell** keeps the focus on its button and moves a highlight instead: `Up` / `Down` go round, `Enter` chooses, `Right` opens **More** and `Left` leaves it. `Home` and `End` do nothing there.

## Project cards

Each project card in the Projects pane is keyboard-focusable. Tab into a card (or click it once), then drive its status with the digit shortcuts. The focus ring shows which card the next keypress will affect.

| Shortcut | Action |
|---|---|
| `Up` / `Down` | Move to the previous / next card, across parents and sections. |
| `Enter` | Open the item. The focus stays on the card. |
| `Shift+F10` / menu key | Open the [menu of the card](../guides/projects-pane.md#card-menu). In its **Status** and **Waits for** rows, `Left` / `Right` also move from one value to the next. |
| `Tab` / `Shift+Tab` | Move focus between cards and everything else that takes it, the buttons inside a card included. |
| `Ctrl+1` / `Cmd+1` | Set the focused card's status to `now`. |
| `Ctrl+2` / `Cmd+2` | Set the focused card's status to `review`. |
| `Ctrl+3` / `Cmd+3` | Set the focused card's status to `later`. |
| `Ctrl+4` / `Cmd+4` | Set the focused card's status to `backlog`. |
| `Ctrl+5` / `Cmd+5` | Set the focused card's status to `done`. |

The arrows and `Enter` need the focus on the card itself: a button inside it keeps its own. After a status change, the focus follows the card to its new section, and the list scrolls to show it. When the card is not drawn there, because the section or its parent's group of children is closed, the focus stays in the section it left: on the next card, else the previous one, else the header of the section.

The digit-to-status mapping follows `KNOWN_STATUSES` in `src/shared/types/project.ts` — `1..N` maps to position `0..N-1`. Pressing a digit equal to the card's current status is a no-op, and a digit held down changes one card only.

The shortcut yields to text inputs, textareas, contenteditable surfaces, the embedded xterm, and the CodeMirror editor — typing `Ctrl+1` in the search modal or in a note's edit pane never steals it from the focused element.

Status changes via the keyboard go through the same `setStatus` mutation as the drag-drop path, so they fire the timeline `Closed.` / `Reopened.` entries on done-edges and surface the same out-of-tree branch warning when the project's worktree disagrees with the new status.

## Other controls of the panes { #panes }

`Tab` reaches each of these. A ring shows which one has the focus.

| Control | `Enter` / `Space` | The focus afterwards |
|---|---|---|
| Header of a section of Projects | Fold or unfold the section. An empty section is skipped, and one held open by the filter does not fold. | Stays on the header |
| Text of a step | Edit it. In the field, `Enter` saves and `Escape` cancels. | Back on the text |
| Marker of a step | Set the next state of the step. | Stays on the marker |
| Knowledge or Skills card | Open the document. | Back on the card once the document is closed |
| Arrow of a folder | Open or close the folder. | Stays on the arrow |
| **Run** / **Stop** on a branch | Start or stop the run. | Stays on the button, which becomes the other one |
| **Stop** in **Active runs** | Stop the run and close its row. | On the header of the next run, else the previous one, else the **Active runs** tab |

The line between Projects and the right side is a Tab stop too: `Left` / `Right` move it by 20 pixels a press, within the same limits as the mouse. The line gets thicker when it has the focus.

## Waits for window

The window that says [who or what moves an item next](../guides/projects-pane.md#set-next).

| Shortcut | Action |
|---|---|
| `Enter` | In the reason: save. In the list of items: add the highlighted one. |
| `Up` / `Down` | In the field of the blocking items: move through the list, going round at the ends. |
| `Escape` | Close the list if it is open, else the window without saving. |

## Note modal

Active while the note is the window on top and the focus is not in the terminal beside it, nor in a field of its strip. Handled at capture phase so CodeMirror can't swallow them. A note marked **read-only** ignores `Ctrl+E` and `Ctrl+S`.

| Shortcut | Action |
|---|---|
| `Ctrl+F` / `Cmd+F` | Open the in-note Find bar (in **Read** only — in **Edit**, the browser's native find opens) |
| `Ctrl+E` / `Cmd+E` | Switch between **Read** and **Edit**. The editor takes the focus, and the text takes it back |
| `Escape` | Close the Find bar if open, else leave the field or the editor, else close the note. `Ctrl+E` closes the Find bar too |
| `Enter` / `Shift+Enter` / `F3` | Step to next / previous match (while the Find bar is open). On a focused button or link, `Enter` presses it |

Inside the CodeMirror edit pane:

| Shortcut | Action |
|---|---|
| `Ctrl+S` / `Cmd+S` | Save now. A note also [saves itself](../guides/knowledge-tree.md#notes-save-themselves). |

In a visual note, `Ctrl+S` saves the answers and `Escape` in a text field only leaves the field. `Ctrl+S` never closes a window.

## Embedded terminal — pane-level

These live at the dashboard level and can fire from outside the terminal pane (e.g. toggle it open from anywhere). Configurable via the `terminal:` block, which is a **personal/per-machine key** — it lives in the global `settings.json` only, and a conception file that carries it is rejected by the strict schema. Shortcut strings follow the `KeyboardEvent.key` convention — modifiers are `Ctrl`, `Shift`, `Alt`, `Meta`.

| Default | Action | Config key |
|---|---|---|
| `` Ctrl+` `` | Toggle the terminal pane | `terminal.shortcut` |
| `Ctrl+Shift+V` | Paste the path of the newest screenshot (see below) | `terminal.screenshot_paste_shortcut` |
| `Ctrl+Left` | Show the previous tab of the active column, going round at the ends | `terminal.move_tab_left_shortcut` |
| `Ctrl+Right` | Show the next tab of the active column, going round at the ends | `terminal.move_tab_right_shortcut` |

Shortcut spec grammar:

```
shortcut      := modifier+ key
modifier      := "Ctrl" | "Shift" | "Alt" | "Meta"
key           := single char | KeyboardEvent.key name (e.g. "Enter", "`")
```

All parts are joined with `+`. Examples: `Ctrl+T`, `Ctrl+Shift+F`, `Alt+1`, `` Ctrl+` ``.

All four are handled by one document-level `keydown` listener registered in the **capture** phase, so they run before xterm's own textarea listener rather than being swallowed by a focused terminal. Two nuances:

- The **pane toggle** is the only shortcut that fires unconditionally — from inside an `<input>`, the CodeMirror editor, or the active xterm alike.
- **Screenshot-paste** also wins inside the xterm (that's the surface you want to paste into) and additionally calls `stopPropagation()`, which is what suppresses xterm's own built-in `Ctrl+Shift+V` clipboard paste from overwriting the path.

The `?` overlay, `Ctrl+K`, and the two move-tab shortcuts yield to any editable target instead. Move-tab additionally requires the terminal pane to be open.

### Tabs and dividers { #terminal-tabs }

`Tab` reaches the tabs of a column as one stop, on the selected tab. These keys work only there: a focused terminal keeps all of them for its shell, `Tab` included. From there, press `` Ctrl+` `` first: the terminal hides, and `Tab` then reaches the tabs of both columns. A ring shows which tab has the focus.

| Shortcut | Action | The focus afterwards |
|---|---|---|
| `Left` / `Right` | Go to the previous / next tab of the column, going round at the ends. The terminal on screen does not change. | On that tab |
| `Home` / `End` | Go to the first / last tab of the column. | On that tab |
| `Enter` / `Space` | Show the terminal of the tab. | In the terminal |
| `F2` | Rename the tab. `Enter` saves, `Escape` cancels. | Back on the tab |
| `Shift+F10` / menu key | Open the menu of the tab: rename, refresh, restart a session that failed, [move the tab](../guides/terminal.md#move-a-tab), unlink a project, close. | On the tab, also after a move. After **Refresh** or **Restart**, in the terminal, or on the tab when the terminal is hidden; after **Close**, on the next tab, else the previous one, else **New shell**. When the right column closes with its last tab, on the selected tab of the left one |

The dividers are Tab stops too: the top edge of the pane, and the line between the two columns. `Up` / `Down` change the height, `Left` / `Right` the width of the columns, by 20 pixels a press and within the same limits as the mouse. From a shell, `` Ctrl+` `` then `Tab` reaches the line between the columns, and `Ctrl+F` then `Tab` reaches the top edge, after the rest of the window.

Hiding the terminal while the focus is in it moves the focus to the **Terminal** button, or to the window beside it. It also closes the menu of a tab: the focus goes back to that tab when the menu was opened from it with the keyboard.

With the mouse, a press on a tab that leads nowhere gives the focus back to what had it: a tab dropped outside or on itself, a menu closed with `Escape`, or **Close** and **Unlink** in that menu. While the terminal is hidden, so do **Refresh**, **Restart** and every move of a tab, by the menu or by a drag. Dragging a tab closes the menu of a tab. When a program ends while its tab, the menu or the name field of that tab has the focus, the focus goes on as after **Close** in the table, never into a shell. When the last tab ends, a focus that was on it or in its terminal goes to **New shell**.

### Screenshot-paste flow

When `terminal.screenshot_paste_shortcut` fires:

1. **Main process:** the [`termLatestScreenshot(dir)`](ipc-api.md#pty-sessions) IPC verb scans the top level of `terminal.screenshot_dir` and returns the most recently modified **file** (any extension — it does not filter on image types). There is no HTTP route.
2. **Renderer:** the returned path is written to the active column's live tab, addressed by session id rather than by whatever holds focus — **no `Enter` appended**. You confirm. If the terminal pane is closed, it opens, so you can see the path.
3. If `terminal.screenshot_dir` is unset, or the directory is missing or empty, a transient toast surfaces the reason. So does a refusal: with no live tab in the active column — it is empty, or the tab there has exited — nothing is pasted and the toast says so. The shortcut never opens a shell for you; it is key-repeatable, and holding it would open one per repeat.

See [using the embedded terminal](../guides/terminal.md#screenshot-paste).

## Embedded terminal — xterm-level

These live inside xterm's `attachCustomKeyEventHandler` and only fire while a terminal tab has focus. Not configurable — they match GNOME Terminal / Ghostty conventions.

| Shortcut | Action |
|---|---|
| `Ctrl+C` | Copy the selection if there is one; otherwise send `SIGINT` to the foreground process. |
| `Ctrl+V` | Paste from the system clipboard. The clipboard is read in the main process (`clipboardReadText` IPC) and fed through `term.paste()`, which applies bracketed-paste wrapping when the program has that mode on. |
| `Ctrl+Shift+V` | Paste the path of the newest screenshot — intercepted by the screenshot-paste handler unless rebound. |
| `Ctrl+F` | Open the in-tab **search bar** (xterm search addon). `Esc` closes it, from its field and from its buttons. |
| `Ctrl+Up` / `Ctrl+Down` | Jump to the previous / next OSC 133 prompt boundary in the active tab. Requires the [shell integration snippet](../guides/terminal.md#shell-integration); without it, the keys fall through to the shell. |

Copy writes the system clipboard through the browser's native [`navigator.clipboard`](https://developer.mozilla.org/docs/Web/API/Clipboard_API) API. Paste reads it through the `clipboardReadText` IPC (main-process Electron `clipboard`), because condash gives no page, its own included, the permission to read the clipboard. There is no HTTP endpoint.

**There is no `Ctrl+Shift+C` "always copy".** The xterm handler requires `!shiftKey`, and the accelerator belongs to **View → Working pane → Show Code**, which wins globally. Use `Ctrl+C` with a selection — it copies and clears the selection, and only falls through to `SIGINT` when nothing is selected.

**`Ctrl+Left` / `Ctrl+Right` are not intercepted here either.** These previous / next tab shortcuts live in the pane-level (global) handler above, which yields to anything inside `.xterm-host` — so while a terminal tab has focus they fall through to the shell, where word-wise cursor motion keeps working, and they switch tabs only when focus is elsewhere in the app, and not in the page of an HTML preview or a PDF, which keeps them too. See [Input focus rules](#input-focus-rules) below and [using the embedded terminal](../guides/terminal.md#power-user-shortcuts).

## Input focus rules

"Editable" means the event target sits inside an `<input>`, a `<textarea>`, a `contenteditable` element, the CodeMirror editor (`.cm-editor`), or the embedded xterm (`.xterm-host`). Whether a shortcut yields to one is decided per cluster, not globally:

| Cluster | Inside an editable target |
|---|---|
| Terminal-pane toggle (`` Ctrl+` ``) | **Fires anyway** — always wins, deliberately. |
| Screenshot-paste (`Ctrl+Shift+V`) | **Fires anyway** when the terminal pane is open, and suppresses xterm's own paste. |
| `?` overlay, `Ctrl+K` search, move-tab | Yields. |
| Project-card digits (`Ctrl+1..5`) | Yields when the target is an `<input>` / `<textarea>` / `<select>` / contenteditable, and it additionally ignores any keypress carrying `Alt` or `Shift`. |
| Shortcuts of a window (note, Search, …) and `Escape` | Work in its own fields, and yield to the terminal beside it and to the fields of its pane, not to the buttons of its strip. |

The application-menu accelerators are owned by the OS menu bar and are unaffected by renderer focus entirely.

## Reloading shortcut changes

`terminal` shortcut changes saved from **File → Settings → Terminal** take effect **live** — the renderer re-reads the prefs and reparses the shortcut specs, no restart.

A **hand-edit of the global `settings.json` does not**. condash's chokidar watcher is rooted at the conception directory, so it never sees that file; the prefs reload is driven by a `config` event on `.condash/settings.json` (or by the modal's own save). Reopen the conception — or just save once from the Settings modal — to pick a hand-edit up. Separately, `workspace_path` / `worktrees_path` / the `repositories` list need an actual restart whichever way they are edited.
