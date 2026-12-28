# Keyboard shortcuts

The few you'll actually use.

## File / window

| Shortcut | Action |
|---|---|
| `Ctrl+O` | **Open…** — pick a different conception folder |
| `Ctrl+N` | **New project…** — open the create-item modal |
| `Ctrl+,` | **Settings** — open the configuration modal |
| `Ctrl+K` / `Ctrl+Shift+F` | **Search…** — full-text search across the tree |
| `?` | Show the full shortcut overlay |
| `Ctrl+Shift+C` | Show **Code** pane |
| — | **View → Working pane** — select Knowledge / Resources / Skills |
| — | Right bar **Logs / Diagnostics** — the panes with no menu entry |
| `F5` | **Refresh** — re-read repos, drop git-status cache |
| `Ctrl+Shift+R` | **Reload window** — full hard reload; asks first about unsaved text |
| `Ctrl+Shift+I` | Toggle DevTools |
| `Ctrl+0` / `Ctrl+ +` / `Ctrl+ -` | Zoom reset / in / out |
| `F11` | Toggle fullscreen |

## Terminal pane

| Shortcut | Action |
|---|---|
| `` Ctrl+` `` | Toggle the terminal pane |
| `Ctrl+Shift+V` | Paste path of the most recent screenshot |
| `Ctrl+Shift+Space` | Hold to dictate, release to insert (push-to-talk; needs Voice enabled) |
| `Ctrl+Left` / `Ctrl+Right` | Show the previous / next terminal tab of the same column (outside a focused terminal, an HTML preview or a PDF) |
| `Ctrl+F` (in xterm) | In-pane output search |
| `Ctrl+Up` / `Ctrl+Down` | Jump between OSC 133 prompts (needs shell integration) |

The terminal toggle, screenshot-paste, and move-tab shortcuts are
configurable in the **Terminal** section of **File → Settings**. The
push-to-talk chord is configurable in **Settings → Voice** (an empty field
disables it).

Push-to-talk release acts only on the recording acquired by its matched keydown;
ordinary Space typing never stops click dictation. Repeats or an old release cannot
stop a newer recording. A held gesture keeps its original base key through shortcut
changes; leaving the window cancels that held recording without inserting text.

## Menus

| Shortcut | Action |
|---|---|
| `Enter` / `Space` | Open the menu of the focused button, on its first entry; in the menu, choose the entry, or tick it with `Space` |
| `Up` / `Down` | Previous / next entry, going round at the ends |
| `Home` / `End` | First / last entry |
| `Esc` / `Tab` | Close the menu |

## Project cards

| Shortcut | Action |
|---|---|
| `Up` / `Down` | Previous / next card |
| `Enter` | Open the item; the focus stays on the card |
| `Shift+F10` / menu key | Open the menu of the card |
| `Ctrl+1` … `Ctrl+5` | Set the focused card's status (`now`, `review`, `later`, `backlog`, `done`) |

## Other controls of the panes

`Tab` reaches them, and `Enter` or `Space` acts.

| Control | Action |
|---|---|
| Header of a section | Fold or unfold it |
| Text of a step | Edit it; `Enter` saves, `Esc` cancels |
| Knowledge or Skills card | Open the document |
| **Run** / **Stop** | Start or stop the run; the focus stays there |

## Note modal

| Shortcut | Action |
|---|---|
| `Ctrl+F` | Open the find bar (view mode only) |
| `Ctrl+E` | Toggle between view and edit |
| `Ctrl+S` | Save (refuses if the file drifted on disk) |
| `Esc` | Close the find bar, then close the modal |

## More

The full reference (config keys, focus rules, scope per shortcut) lives
online at **https://condash.vcoeur.com/reference/shortcuts/**.
