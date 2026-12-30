---
title: The Projects pane · condash guide
description: Your items grouped by status — the section stack, the ways to change status, the create-item modal, and how closing and reopening an item work.
---

# The Projects pane

> **Audience.** Daily user.

**When to read this.** You want the day-to-day operations of the primary pane — how items are grouped, how to change a status, how the create modal works — gathered in one place.

The Projects pane is the left-hand band that renders every item in your conception (`projects/**/*/README.md`), one card per item, grouped by status. The **Projects** button at the start of the top bar toggles only this band. The right working slot independently switches among Code, Knowledge, Resources, Skills, and Diagnostics, from the right bar, with an active click hiding it; the **Terminal** button at the start of the terminal strip independently toggles the bottom band. Visibility persists across restarts. The former aggregate Deliverables pane is retired; item-level deliverables remain on each project.

![The condash window: the Projects pane grouping items under NOW / REVIEW / LATER / BACKLOG / DONE, with the Code pane alongside](../assets/screenshots/dashboard-overview-light.png#only-light)
![The condash window: the Projects pane grouping items under NOW / REVIEW / LATER / BACKLOG / DONE, with the Code pane alongside](../assets/screenshots/dashboard-overview-dark.png#only-dark)

## The status stack

Items form **one scrolling stack of status sections, in the fixed order** `now`, `review`, `later`, `backlog`, `done` — plus a trailing `?` section for any item whose `status:` isn't one of those five (a typo like `wip` lands there, card sprouting a red `!? <value>` badge so it stands out until corrected).

Two sections start collapsed:

- **`backlog`** — the default for an item with no `status:` line at all.
- **`done`** — sorted by close date; the tooltip of a card gives the month it was closed.

The status values and their meanings are defined in [Status model](../reference/conception-convention.md#status-model).

## What a card carries

Each card is its own box, on a surface set apart from the pane behind it; it changes tint and its border strengthens under the pointer. It carries:

- **The title**, on one line, cut with an ellipsis when it is too long.
- **The kind**, a small grey icon that starts the second line: a diamond for a project, a triangle for an incident, a page for a document. Hover it for the word. A README whose `kind:` was not understood has none.
- **The apps**, after it: one coloured label per app, without the `#`. After them come a badge per open pull request on the item's branch, whose tooltip tells how long ago GitHub was asked, the red badge of an unknown status, and the count of steps done.
- **What the item waits for**, at the right end: [one icon](#next), only when the README says so.
- **The linked terminal tabs**, on a line of their own, only when there are some ([below](#card-tab-links)).

Three things show only when you ask for them:

- **Under the pointer, or with the focus in the card**: the **Link** button and the **star**. A starred card always shows its star, and a **Link (suggested)** button is always there. A `done` card has no star.
- **In the tooltip of the card**: its slug, the date of its last activity, all its apps, its branch, and the month it was closed. Commands take the slug without its date (`condash projects <verb> <slug>`), as does the `{shortSlug}` [action variable](../reference/config.md#terminalprojectactions).
- **In the right-click menu**: every action, see [The menu of a card](#card-menu).

The cards sit in **one column**, whatever the width of the pane, which is never narrower than 400px: when the window cannot hold that beside a right side of 200px, the pane gives way. Drag the line on its right to change its width, or go to it with `Tab` and press `Left` or `Right`. The status is shown by the section header (dot and label), not on the card.

Clicking a card opens the item on the **right side**, in front of the pane that was there, and leaves the terminal as it is. If the right side was hidden, it comes back.

- **The card.** The card of the item on screen is raised and joined to the right side. When you go back to a pane, the card of the last item keeps an accent outline. The list never scrolls or unfolds by itself to show it.
- **Tabs.** A terminal icon marks the tab of an item linked to a terminal tab. Each open item has a tab in the line at the top, four at most: a fifth takes the place of the one you looked at longest ago. Closing a tab goes back to the item you saw before it. Each tab keeps its scroll position. A step you were typing, or an edit that could not be saved, is still there when you open its item again, unless you closed the tab, changed conception, or the item was deleted or renamed. When the tabs do not all fit, the mouse wheel scrolls them. Tabs last until condash closes or you change conception.
- **Going back.** The button at the start of that line is named after the pane you came from and returns to it, as does any button of the right bar. `Esc` does not close an item.
- **Header.** The title, the status menu, and a **Terminal** button that goes to the terminal tab linked to this item most recently. With no linked tab the button reads **Work on** and starts work on the item. The arrow beside it lists the project actions; **More** holds *Open directory*, *README.md*, *[Export as HTML](#export)* and *Copy link*. The lower edge of the header is the progress bar of the steps.
- **What it waits for.** Beside the apps, the branch and the date, or under them when it is long: the state and the whole reason, with the items that block this one under them as links, those already done marked as such. Click the state to [change it](#set-next). An item that says nothing shows a **Waits for…** button there, a `done` item nothing at all.
- **Steps.** Click a step to edit it, or press `Enter` when it has the focus; `Enter` or a click elsewhere saves, `Esc` cancels. Both keys give the focus back to the step. If the README changes meanwhile, the field stays on its step. When that step was rewritten or removed, a message says so and your text is not saved until you choose **Replace with mine** or **Add as a new step**; **Cancel** drops it.
- **Sections.** The **Goal** comes first, then the steps, files, subprojects, activity, deliverables and the rest of the README. The links under the header name them in the same order with their counts and jump to their section; the one you are reading is in bold. The header and the links stay in place while the sections scroll; **Files** and **Activity** are always listed, the others only when they have content.

The item on screen follows its folder: its files, steps, activity, README sections and **Copy link** update when something changes there, and what you are reading or typing stays in place. What is in a `local/` folder is not watched: the list of files shows its changes when the condash window gets the focus, when the item is back on screen, and when you unfold that folder or one in it. An item behind another tab, a pane or a window catches up when it is back on screen.

A document opens in a window over the item; closing it returns you to the same place, with the focus on what opened it.

### The menu of a card { #card-menu }

Right-click a card, or press `Shift+F10` or the menu key when the focus is in it:

- **Work on**, then your [project actions](../reference/config.md#terminalprojectactions): start work on the item in the terminal.
- **Status**: the five values, the current one marked.
- **Waits for**: [who or what moves the item next](#set-next), the present value marked. A `done` item does not have this row.
- **Link to the focused tab**, and one **Unlink** entry per linked tab.
- **Copy slug** and **Copy path**, the path being that of the README.

The menu closes when the list scrolls under it.

### With the keyboard { #card-keyboard }

`Up` and `Down` go from card to card, `Enter` opens the item and leaves the focus on its card, and `Tab` also stops on the buttons. `Tab` reaches the header of each section that has cards too, where `Enter` or `Space` folds it. See [the shortcuts](../reference/shortcuts.md#project-cards).

### Who moves the project next { #next }

When an item's README says [who or what moves it next](../reference/readme-format.md#next), its card shows one icon at the right end. Hover it for the reason and the items that block this one, those already done marked as such.

| Icon | Meaning |
|---|---|
| Person on a filled badge | **Waiting for you** |
| Play sign in a circle | **Ready for an agent** |
| Dot in an open green ring | **Agent working** |
| Red stop sign with a bar | **Blocked** |
| Green open padlock | **No longer blocked**: every item that blocked it is done |
| Question mark | A value that this condash does not know |

There is no icon when the README does not say, nor on a `done` item.

#### Change it { #set-next }

Right-click the card and choose under **Waits for**, or open the item and click what it waits for, beside its apps. [`condash projects next`](../reference/cli.md#next) does the same from a terminal.

- **An agent**, **Agent working** and **Nothing** apply at once from the menu. When that would lose a reason or blocking items, a small window opens instead, with your choice made.
- **You** and **Blocked** always open the window: they need a reason, or for Blocked a blocking item.
- **In the window**, `Enter` saves from the reason. To add a blocking item, type a part of its name and pick it from the list, which leaves out `done` items. **Clear** removes the state, the reason and the blocking items.
- **When the README changed meanwhile**, nothing is written: the window shows what it says now, and writes only if you choose **Replace**.

### Parents and children { #families }

An item whose README names a [`parent:`](../reference/readme-format.md#parent-subprojects) stands **just under its parent**, a step to the right, with a thin line from the parent down to each child. This goes to any depth.

A family is often spread over several statuses:

- **The parent is in the section.** A line just under it counts its children by status, such as **3 in now**, **2 in review**, **1 in done**. Each count opens and closes its own children: those of the same section are cards, open at first; the others are short lines with their status, closed at first. A click on a line opens the item. Each parent remembers what you opened and closed. A closed count shows a person when one of the items it hides [waits for you](#next).
- **The parent is in another section.** Its children here stay together under a **Parent:** line with its title and status, which opens it, and the same line of counts. Children never move up to a grandparent.
- **No item has that slug.** The line shows the raw slug and opens nothing.

A family takes the place of its best-placed member in the section: starred items first, then the newest. The same rule orders the children of a parent.

An item hidden by a [filter](#filter) counts as if it were in another section; the line then says **1 hidden by the filter** for a child of the section's own status. When an item that matches is behind a closed count, the filter opens that count, and holds it open until you remove the filter. Dragging a card or changing its status moves that item only, and the section counts are counts of items.

### Linking a card to terminal tabs { #card-tab-links }

Cards can be **linked** to the embedded terminal's tabs (see [Use the embedded terminal](terminal.md)): click the **Link** button of the card, or the same entry of its [menu](#card-menu), to bind the card to the currently focused tab. Each click adds one relation — many-to-many, never a replace, so one card can link any number of tabs and one tab any number of cards. The button is **disabled until a tab is focused** — linking never spawns a tab you didn't ask for; open one first — and it **disappears once the focused tab is already linked** to this card: a second link of the same pair would change nothing. The menu of the card undoes a link.

A link can also be written **for you, by a project action**. The built-in **Work on** entry always links the tab it types into — starting work on a project is exactly the moment its tab belongs to it — and any entry in [`terminal.projectActions`](../reference/config.md#terminalprojectactions) does the same when its **Link tab** flag is set. Unlike the Link button, these can link a tab they spawned: Work-on opens a shell when the pane is empty, and an agent-bound action links the tab the agent runs in, not the one that held focus when you clicked. Linking stays additive, so firing the same action twice changes nothing.

The button can also **suggest** the link. condash scans each tab's recent output for project slugs, short slugs and branch names, and when the focused tab keeps naming one project the card's button reads **Link (suggested)**, filled with the accent colour — the strongest treatment on the card frame short of a real relation — so a tab that is plainly working on a project offers the link instead of waiting to be told. Only non-`done` projects are recognised, a window that names several projects at once (a listing, a tree-wide grep) is treated as evidence for nothing, and an ambiguous window suggests nothing rather than guessing. A suggestion is **not** a link: it decorates only the button, it drives neither the card highlight nor the Active-tab filter, and clicking writes exactly the ordinary relation the plain button writes. The scan keeps up with brand-new projects too — a tab that printed a project's slug before that project existed (the `condash projects create` case, where the tab goes quiet the moment the command returns) is re-scored the moment the needle set learns the slug. Nothing is scanned or stored beyond the app, and the matched text is never shown.

A linked card **lists its tabs** on a third line. Each is a button that brings that tab to the front; the one that has the focus in the terminal is marked. After three tabs, a count such as **+2** opens the others; whether it is open is not remembered. The count is marked when it hides the focused tab. While the focused tab is linked, the card also has an accent outline.

Links are **session-lifetime**: they are stored locally (a versioned `localStorage` key, never the tree or `settings.json`), they survive an app reload while their tabs are alive, and they **die with their tab** — closing a tab removes every relation of it, so it leaves the card at once (re-linking is one click). Restarting a tab re-points its links onto the new session. The label on the card is captured when the link is made and stays until the pair is unlinked and re-linked; the tab itself always shows its true name. On the tab side, the linked projects appear in the tab's hover popover and can be unlinked from its context menu — the tab itself is never decorated. See [Use the embedded terminal → Tab links](terminal.md#tab-links).

## Change an item's status

Four ways, all equivalent:

1. **Drag the card** to another section — while you drag, the section under the pointer is tinted and draws an accent rule under its header. The card lands where the section's sort order puts it, not at the pointer.
2. **`Ctrl`/`Cmd`+`1`…`5`** with the card focused — the shortcut row for `now`, `review`, `later`, `backlog`, `done`.
3. **Right-click the card** and pick a value under **Status**.
4. Click the **status** in the open item's header and pick a value.

All of them rewrite the README's `status:` line in place — `status:` for YAML-frontmatter READMEs, `**Status**:` for the legacy bold-prose form. That one-line edit is the whole mutation: the card lands in its new section because the parser re-reads the file, not because condash keeps a record elsewhere. Every write condash is capable of is enumerated in [Mutation model](../reference/mutations.md).

## Search and filter the pane { #filter }

The single row at the top of the pane holds, from left to right, the status switcher, the **Starred** / **Active tab** / **Apps** group, the match count with **Clear filters** while a filter is on, then the search field, **+ New ▾** and **Refresh** at the right edge. The filters narrow the cards in place — no result list, no modal — and **AND** together. The row stays one line and keeps the search field usable down to a 480px pane with every filter on, so it gives up a little more at each step down (every name and count stays in the tooltip):

| Pane width | What changes |
|---|---|
| 1300px and up | Every label. |
| 900px and up | Unselected statuses show only their dot and count; **Starred**, **Active tab** and **Clear filters** are icons. |
| 730px and up | The match count moves to the **Clear filters** tooltip. |
| Below 730px | Only the selected status shows its count, and it drops its name; the section headers below carry the others. **+ New** drops its label. |
| Below 480px | **Apps** is an icon. The row holds down to the pane's minimum of 400px with one status picked; more filters at once may take a second line. |

- **Search** — the field is small until you click or tab into it; it then opens leftwards into the free space of the row, up to 360px, without moving any other control, and closes when the cursor leaves. A query you leave in it stays applied: the closed field shows it, cut with an ellipsis, inside an accent border. Every term (same query grammar as the [search modal](search.md), served from the same in-memory index) must occur in the item's `README.md` — title, goal, steps, timeline — or in its dated slug; `notes/` are not consulted, and the rest of the path never counts, so `readme` or `md` match nothing by themselves while a month like `2026-07` matches that month's items. Two characters minimum. Cards whose README does not match drop out. `Esc` in the field clears the query.
- **The status switcher** — a segmented control at the start of the row: **All** plus one segment per status, each with its dot, its name and a live count of what that section holds (a narrower pane hides some of them, see above). Picking a status narrows the stack to that one section; **All** restores it. The counts stay the per-section totals even while one status is selected.
- **Starred** — a toggle: only [starred](#star) items.
- **Active tab** — a toggle: only items [linked to the currently focused terminal tab](#card-tab-links). Disabled while no tab is focused (the **Link** button never spawns a tab, so with none open there is nothing to filter by); with the toggle on and an unlinked tab focused, everything hides — **0 of N** is a true result, not a bug, and the usual **Clear filters** affordance resets it.
- **Apps** — a multiselect over every app handle the current items mention, **any-of**: an item tagged with any selected app passes. The trigger shows how many are picked; **Clear apps** inside the menu resets it.

While a filter is active the row shows **N of M** (from 900px up) and a **Clear filters** button (an **×** on a compact row). Every section stays in place — one that filtered down to nothing shows as its empty header, still a drop lane for a card you drag — and any section that has matches is forced open — including the collapsed-by-default `backlog` and `done` — so a match is never behind a fold, nor behind a closed count of [children](#families); its header stops being a toggle for the duration. Drop the filter and the folds you set come back exactly as they were. The filter is a lens on the current session: it is not persisted, and it never touches the tree.

Need notes and knowledge too, or a ranked result with snippets? That is the [search modal](search.md).

## Star the items that matter { #star }

Each **live** card carries a **star** at the right end of its title line. A starred card always shows it; an unstarred one reveals it on hover or keyboard focus. Click it to pin that item to the **top of its status section**; click again to unpin. The star is the section's first sort key, so a starred item leads regardless of its date, and the usual order (newest first) decides the rest. A starred child brings its [family](#families) to the top with it.

**A done item carries no star.** The pin marks what you are working on now, so it is dropped when the item closes — the card in the `done` band has no star button, and the `done` band sorts by close date alone. The removal is not tied to *how* the item closed: the pane reconciles the starred set against the items it has loaded, so a close through the pane, through `condash projects close` in a terminal while the app is open, or through a README you edited by hand all come back unstarred, as do stars stranded on items closed before this rule existed. Reopening an item does not bring its star back — the slug is gone from the config, not hidden.

Starring is **local and uncommitted**, and that is the point of it:

- The state lives in the conception-scoped `starredProjects` key in `.condash/settings.json` ([config reference](../reference/config.md#starredprojects)) — **not** in the item README. Nothing about your tree changes when you star something, so [auto-commit](auto-commit.md) has nothing to commit and your project history stays free of attention-management noise.
- The flip side: the starred set is per-machine. It does not travel with the tree, and a teammate opening the same conception sees their own stars.

Read the list from a shell with `condash config get starredProjects`. There is no CLI verb to set it — the card star is the way in.

## Create an item

Two entry points open the same **New project** modal:

- **+ New ▾** in the pane's top row, then **New project (modal)** — the menu's first row. Any [starter prompts](../reference/config.md#terminalnewprojectactions) you configured follow it.
- **File → New project…** (`Ctrl+N`).

The modal asks for four things, in this order:

| Field | What to enter |
|---|---|
| **Title** | Anything. |
| **Slug** | Auto-derived from the Title and shown as a preview — click **edit** to override. |
| **Kind** | `project`, `incident`, or `document`. |
| **Status** | `now`, `review`, `later`, or `backlog`. (`done` is deliberately not offered here — you close an item, you don't create it closed.) |

Picking **Kind = incident** reveals three more fields: **Environment**, **Severity**, and **Severity impact**. There is **no Apps field** — apps, branch, and base are things you add later, by editing the README.

condash writes `projects/<YYYY-MM>/<YYYY-MM-DD>-<slug>/README.md` from the canonical template and creates an empty `notes/` beside it. The CLI can do the same from a shell — `condash projects create --kind project --slug <slug> --title "<title>" --apps <app>` (the CLI is stricter: `--kind`, `--slug`, and `--title` are required (`--apps` optional, defaulting to empty), and `--status` rejects `done`). See [CLI → projects](../reference/cli.md#projects).

## Close and reopen

Closing is a **status flip, not a move** — a `done` item stays in its `YYYY-MM/` folder forever; nothing is archived or renamed. Two ways to close:

- pick `done` in the status menu of the open item or in the menu of its card, or
- from a shell: `condash projects close <slug>` — which appends a dated `Closed.` timeline entry (annotated with `--summary "<text>"` if you give one).

A closed item that needs work again moves back with `condash projects reopen <slug>` (or the status pill), which appends a `Reopened.` entry. `status set`, `close`, and `reopen` share the timeline-append behaviour — see [CLI → projects](../reference/cli.md#projects).

## Export a project as one HTML file { #export }

To send a project to someone without condash, open it and choose **More → Export as HTML**.
[`condash projects export`](../reference/cli.md#projects) does the same from a terminal.
The file holds the README, then the `.md`, `.mdx` and `.note.html` files directly in
`notes/`, with a list of them beside the text, or below it on a phone. It works offline, has no script, follows
the light or dark mode of the reader, and prints all the notes.

Before anything is saved, condash shows what the file holds. Read it, then choose
**Save** or **Cancel**. The list gives:

- the notes, and those that do not look as they do in the app, or whose front matter (the
  `---` block at the top) is left out;
- the images and links that come from, or lead, outside the project;
- the links to files or places that the export does not hold;
- the usual absolute paths in the text, such as `/home/you/…`, which readers will see.
  An unusual one can be missed, so read the text too when that matters;
- the images that were not found, and the other files, which are only named.

Good to know:

- **`local/` is never read**, not even for an image that a note shows.
- **Links** to a note or a heading in the file work. Links to the web and to mail stay.
  Any other link becomes plain text. A file name such as `run.py` is not made a link.
  The `run` link of an [interactive part](plan-documents.md#export-a-note-as-one-html-file)
  is left out: only its picture and caption stay.
- **Answers** to questions are those saved in the notes, and cannot be changed.
- **MDX notes** look as in their PDF export: in light colours, with the first tab only.
  What is too wide for the screen scrolls sideways, and wraps on paper. Paper cuts a drawing
  whose author gave it a fixed width larger than the page.
- **HTML notes** scroll sideways in a frame of their own, so `position: sticky` in one does
  not stick to the window. On paper, a table that is too wide is cut at the edge, and a
  closed `<details>` prints only its summary.
- **From a terminal**, MDX notes and Mermaid diagrams stay as text. Export from the app to
  draw them.
- **Images** count towards a limit of 30 MB for the file, as in the
  [export of one note](plan-documents.md#export-a-note-as-one-html-file).

## See also

- **[Status, steps, deliverables](../reference/conception-convention.md)** — what each status means, the step markers, the timeline.
- **[Mutation model](../reference/mutations.md)** — every write condash can perform on your tree, short page.
- **[Work in a branch-isolated worktree](../tutorials/worktrees.md)** — where an item's `branch:` field becomes a real checkout.
