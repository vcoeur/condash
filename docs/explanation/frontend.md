---
title: Frontend pitfalls · condash explanation
description: The renderer invariants that were learned the hard way — stacking contexts, Solid reactivity, sanitisation, screenshot capture, and the tree walks behind the panes. Aimed at contributors changing the renderer.
---

# Frontend pitfalls

> **Audience.** Contributors changing anything under `src/renderer/` (and the main-process walks that feed it). Each section is a rule that a real defect produced, with the failure kept in view so the next person recognises it.

## The window is one surface, and only cards are raised

The app, the panes, the right bar, the top bar and the terminal bar share one ground, painted once on `.app` (`--bg-card-ground`). A pane adds no fill, border, radius, gap or shadow of its own; an empty state is plain text on the ground. What separates two areas is one 1px `--border-strong` line.

- **The header lines line up.** `.right-side-line` is 40px high with its line inside. `.projects-toolbar` draws its line at the same height and not at its bottom, so the two still meet when a narrow list wraps the filters to a second row, under the line. The first row of controls of every pane shares one box in `app-shell.css` (`.pane-header`, `.skills-scope-row`, `.perf-header`) and has no line.
- **The splitter is 1px, its grab area 7px.** `SPLITTER_PX` (`use-layout.ts`) is the layout width; `::after` widens the target to the right only, because on the left it would cover the list's scrollbar. The handle between two terminal columns stays 4px wide: its width is part of the terminal layout, so changing it could change their number of columns.
- **On the ground, in the light theme, `--bg-subtle` is invisible and `--border` and `--text-faint` are too weak.** There, the frame of a control and the line above or below a group are `--border-strong`, and text is at least `--text-muted`. Only the quiet lines inside one group stay `--border`: between the rows of a table or of the activity list, and the guide that marks the depth of a tree. Both weak tokens stay right on a card.

Coverage: `tests/one-surface.spec.ts`.

## Pane cards compose shared primitives — and a pane grid class can die silently when the DOM moves to a shared component (v4.98.0)

Since v4.98.0 every card pane (Code, Knowledge, Resources, Skills, Deliverables) composes the shared primitives in `src/renderer/primitives.css` — `.card` (silhouette: fill / border / radius / shadow / hover), `.card-grid` (auto-fill columns keyed on `--card-min` / `--card-gap`), `.status-pill`, `.file-glyph`, `.pane-empty` — with pane identity (stripes, tints, density, cursor) staying on the pane class. The Projects `.row` deliberately keeps its own denser chrome on its own surface tokens (`--bg-card*`, over the ground's `--bg-card-ground`), and its list is one column, not the grid. When adding or restyling a pane, compose these instead of hand-rolling chrome, and delete the duplicated declarations rather than overriding them back (each pane imports its own sheet, so `primitives.css` and `actions.css` bundle **after** pane CSS and win at equal specificity: a pane rule that must override one needs a second class in its selector).

**Gotcha — the wiring from a `cardMinWidth.*` setting to actual columns has three hops, and the middle one can silently die.** The setting lands as a `--card-min-<pane>` var (`src/renderer/hooks/use-card-min-width.ts`), a pane-root rule maps it to `--card-min`, and `.card-grid` consumes it. Before v4.98.0 the knowledge/resources/skills "grid" classes (`.knowledge-grid` etc.) declared full grid rules but **matched no DOM node at all** — those panes had long since moved their file cards into the shared `TreeView`'s `.tree-files` (a single-column flex) — so three `cardMinWidth.*` settings were settings-UI-visible yet inert, and knip can't flag dead *CSS*. The fix routes the vars through the pane roots (`.knowledge-pane` / `.resources-pane` / `.skills-pane`) down to `.tree-files.card-grid`. **Rule: when a pane's cards migrate into a shared component, grep the pane's CSS for classes that no longer match any TSX — and treat a "setting with no visible effect" report as a possible dead-selector, not a settings bug.**

Related: `.card` carries `contain: layout paint`, which clips in-card absolute descendants — safe today only because every in-card dropdown/popover Portals to `document.body` (see the stacking-context section below). A new in-card overlay must Portal too.

## In-app file viewers + reveal in file manager (v4.26.0)

condash previews more file types **inside** the app instead of shelling out, and every card representing an on-disk thing can reveal it in the OS file manager.

- **One classifier.** `src/shared/file-category.ts` (`categorise` / `mimeFor`, node-free) is the single extension→category map, shared by the main-process resources walk (`src/main/resources.ts` re-exports it) and the renderer's file-open router (`src/renderer/deliverable-open.ts`'s `openDeliverableTarget`). `ResourceCategory` gained an **`html`** bucket (split out of `text`). Before v4.26.0 the Resources pane (category-driven) and the deliverable/tree path (`endsWith`-driven) classified independently and could disagree.
- **Viewers**, all keyed off the classifier: `pdf`→PDF modal, `html`→HTML modal (rendered `condash-file://` webview **+ Show source in the menu**, source = highlighted markup), `image`→new image modal (raster + SVG, fit-to-window), `markdown`/`text`→note modal read-only — and text/code is now **syntax-highlighted** (`src/renderer/markdown.ts`'s `highlightCode`, language-by-extension, degrading to escaped plain text for unknown langs or files > 200 KB). Audio/video/archive/binary stay external (`shell.openPath`).
- **`condash-file://` is conception-bounded** (`src/main/index.ts`), so the HTML + image viewers only resolve files inside the active conception; one outside 404s and the viewer's open-in-OS button is the fallback. Same constraint the PDF (`pdfToFileUrl`) and markdown-image paths already had. Every answer also carries the content policy of `src/main/condash-file-policy.ts`, so a previewed page's scripts run without network and load files only from the page's own folder and below; see [internals invariant 15](internals.md#untrusted-previews).
- **Reveal in file manager** = new `showInFolder` IPC → `shell.showItemInFolder` (`src/main/ipc/system.ts`), surfaced on Resources cards, local-file Deliverables rows, and as **Show in folder** in the menu of every note and file window. The Code pane already exposed "Open in file manager" per worktree (`code-parts/branch-actions.tsx` → `onOpen` → `shell.openPath` on the dir).

**Gotcha — the `openExternal` IPC rejects local paths.** `openExternal` only allows `http(s)`/`mailto` (`src/main/ipc/system.ts`: `if (!/^(https?|mailto):/i.test(target)) throw`), so handing it a local file path **silently no-ops** (the rejected promise is `void`-ed). A local-file "open externally" must call **`openPath`** (→ `shell.openPath`, OS default app). The HTML modal carried this latent bug until v4.26.0 (its `onOpenExternally` was wired to `openExternal`); the PDF modal had it right via `onOpenInOs`→`openPath`.

## Mermaid diagrams must render off an untransformed ancestor (v4.34.4)

The markdown viewer renders `mermaid` blocks client-side. **`mermaid.run({ nodes })`
measures each node's htmlLabel via `getBoundingClientRect` inside the passed node
— and `getBoundingClientRect` returns *screen-space* (post-CSS-`transform`)
geometry.** So if any ancestor carries a CSS `transform` at measure time, every
node box is sized to the transformed text width, not the real one. condash mounts
mermaid from a `createEffect` that fires while the note/help modal's `modal-in`
`scale(0.97) → scale(1)` open animation is still live (`modal-base.css`), so boxes
came out too narrow and clipped their labels once the animation settled to
`scale(1)` (issue [#319](https://github.com/vcoeur/condash/issues/319)). It was
**not** a font-metrics problem — mermaid labels use mermaid's own
`"trebuchet ms", verdana, arial, sans-serif` themeCSS stack (its id-scoped
`<style>` outranks `.md-rendered .mermaid` on specificity), not the page's
Figtree, and boxes size correctly even with a cold web font — so
`document.fonts.ready` would not have helped.

**Fix:** render each block with `mermaid.render(id, source, drawingArea)` and
inject the returned SVG, instead of `mermaid.run`. The drawing area is a throwaway
child of `<body>`, as wide as the page, with no transform on it or above it, so
widths are correct regardless of any transform or animation around the block
(`src/renderer/markdown.ts`, `renderMermaidBlocks`). **Lesson: never let
mermaid measure inside a transformed/animating subtree — measurement that relies on
`getBoundingClientRect` inherits every ancestor `transform`.** Quantified repro: box
width tracks the ancestor scale under `run` (260 → 254 at `scale(0.97)` → 180 at
`scale(0.6)`) but holds at 260 under `render` at every scale.

## Cache-invalidating IPC must not tear down its own popup

A popup that reads from a cache-invalidating IPC must not be torn down by a background invalidation. Surfaced 2026-04-30 on the dirty-badge popover — every chokidar burst rebuilt the Code tab, which closed the popover under the user's cursor mid-inspection. The 2.0.13 revert (`0c36e2b`) rolled back the auto-refresh portion; manual click-to-inspect remains.

A future iteration of "live Code tab" needs either (a) freeze the popover against background invalidations while it's open, or (b) drive refresh from focus + explicit user actions only, not chokidar bursts. Same rule applies to the Settings modal, Notes modal, knowledge tree popovers, and any other in-renderer overlay that reads from `getDirtyDetails`, `listProjects`, `readKnowledgeTree`, or any other cache-invalidated verb.

## A `backdrop-filter` / `transform` chrome ancestor traps a fixed popover's z-index — Portal it (v4.84.0)

`backdrop-filter` (like `transform` and `filter`) on an ancestor creates a **new stacking context** *and* makes that ancestor the **containing block** for `position: fixed` descendants. A popover rendered inline under such an ancestor has its `z-index` scoped **inside** the ancestor's stacking context, so it can never paint above sibling content that outranks the ancestor — no matter how high the `z-index`.

Instance: `.status-bar` used to carry `backdrop-filter: blur(16px)` for a frosted look (`src/renderer/app-shell.css`). The Recent-commits popover (`.status-commits`, `src/renderer/status-bar-indicators.tsx`) rendered inline inside the bar, so its `z-index: 60` was trapped there and it painted **behind** the Code-pane repo cards in `.workspace` — even though the cards carry no positive z-index of their own. (Positioning looked right only because the bar sits at the viewport origin, masking that `top/left` had become bar-relative.)

Fix: wrap the popover in Solid's `<Portal>` (`import { Portal } from 'solid-js/web'`) so it renders under `document.body`, escaping the ancestor's stacking context and containing block; `z-index` then competes at the body level and `position: fixed` is viewport-relative again. **This is the third condash popover portalled for exactly this reason** — `action-dropdown-button.tsx` and `branch-actions.tsx` already do it, their docstrings naming it the "menu hides under neighbouring cards" fix (`src/renderer/panes/code-parts/branch-actions.tsx`: *"rendered as a `position: fixed` overlay anchored to the trigger to escape the parent's stacking context"*). **Rule: any popover/menu placed inside chrome that carries `backdrop-filter` / `transform` / `filter` (the status bar, an animating modal, a transformed card) must Portal to `document.body` — never rely on `z-index` alone.** Related overlay gotcha: [Cache-invalidating IPC must not tear down its own popup](#cache-invalidating-ipc-must-not-tear-down-its-own-popup).

A `tests/status-bar-indicators.spec.ts` assertion locks that the open popover has no `.status-bar` ancestor.

## SolidJS `<For>` over a memo derived from a coarse signal recreates rows (drops input focus)

A `<For each={listMemo()}>` keys rows by **array-item reference identity** and tears down a row's DOM when its item reference changes. If `listMemo` is derived from a *coarse* signal — one that also changes for reasons unrelated to the list — and its producer allocates fresh objects each run, every unrelated update gives `<For>` new item references and it recreates every row. When the rows contain `<input>`s, the focused input is destroyed and rebuilt, so **typing drops focus after one character**.

Surfaced 2026-05-31 in the run form of the Automations pane, since removed: `const markers = createMemo(() => extractMarkers(props.fill().def.prompt))` read the whole `props.fill()` signal, but each keystroke replaces the entire fill object, so the memo re-ran and `extractMarkers`, which allocates new objects each call, handed `<For>` a fresh array every keystroke.

Fix the *class*: derive list memos from the **narrowest** input, via an intermediate memo whose identity-stable (`===`) output gates downstream recomputation. `createMemo` only propagates when its return value changes by `===`, so `const prompt = createMemo(() => props.fill().def.prompt); const markers = createMemo(() => extractMarkers(prompt()))` stops re-running on unrelated edits of the fill object, keeping the array referentially stable and the input DOM in place. (`<Index>` also preserves nodes by position, but the defect is the over-coupled memo, not the choice of primitive.) Reproduce/guard by typing **character-by-character** — Playwright `pressSequentially`, not `fill()` (which sets the value atomically and masks the bug).

Fixed in PR [#289](https://github.com/vcoeur/condash/pull/289), v4.19.4.

**A list edited in place needs keys of its own.** In Settings, an edit replaces the edited item, and a save replaces them all, so a `<For>` over the items rebuilds the row while the browser is leaving its field: the next key and the click are lost. `<Index>` keeps the row, but not with its item when it moves. `EditableRows` (`src/renderer/settings-modal-parts/editable-rows.tsx`) keys each row and finds its item again after each edit: the same object, else the same content, else the same place. The text being typed in a row is kept under that key too (`bindText` in `settings-modal-parts/drafts.ts`), never under the position of the row: the browser sends no `change` for a text that ends as it began, so a draft can outlive the edit, and the row that took the position was saved with it. Every field in which the user types goes through `bindText`: one that stages its value only on `change` looks saved while it is being typed in, and its text is lost without a question. The field of a setting is one of `fields/bound.tsx`, by the type that the catalog gives. A line of a list is edited in a form that is mounted while it is open. A text with a problem is not staged: it stays in its field, unsaved, and holds back every Save. A draft is staged when its field is left, dropped when its text is again what is saved, even when that value is out of the limits, and dropped with its row. A setting that the search leaves out, or in a closed group, is hidden, never unmounted: a text with a problem stays in it and still holds back Save. The order of the lines follows the search, never the content of the files: a field that moves in the page loses its focus. Nothing above or beside a field may appear as it is left either, because the click that left it would land elsewhere. Covered by `tests/settings-rows-focus.spec.ts` and `tests/settings-window.spec.ts`.

## A bespoke Esc branch over the shared `Modal` shell needs `stopImmediatePropagation` (v4.100.0)

Every window answers Esc through `useModalEscHandler` (`src/renderer/modal-helpers.ts`): one capture-phase listener per window, all on `window`, ahead of every `document` listener. It acts only for the window on top (`ownsKey`) and calls `stopImmediatePropagation`. `stopPropagation` stops propagation to other *nodes*, never a sibling listener on the same node: once the window on top is closed, the listener of the window under it, if it registered later, would find itself on top and close too.

A window with more to close first — a question, a find bar — does it in the callback it gives to that hook, as the note and Settings do. The MDX and HTML viewers, built on the `Modal` shell, which installs the hook itself, layer a **second** listener: Esc in a text field of a note only leaves the field. It registers first and must also use `stopImmediatePropagation`. With `stopPropagation`, the shell's listener ran in the same event and closed the note.

**Rule: any Esc branch layered on the shared shell must `stopImmediatePropagation`, never `stopPropagation`.** The same trap applies to any other key the shell ever claims.

**A key is not always for the window that hears it.** A listener on `document` or `window` also hears the keys of a window *stacked* above, and those typed in the terminal shown beside the windows, and those of a menu open over them. A handler must first test `ownsKey(event, element)`, false in all three cases. An open menu therefore takes Escape before the window. In the terminal pane, only what takes typed text keeps its keys: the terminal itself, the name field of a tab and the Find field. Escape typed there closes no window, while on a button of the terminal strip it does. A Settings shortcut field that records keeps its keys the same way. A confirmation needs no handler: `ConfirmModal` takes the focus and lets Enter press the focused button.

**While a window is open, the focus is never on nothing.** A control that is disabled, hidden, moved or removed drops the focus on `body`, where the keys of the window no longer work. `keepFocusInWindows` (`src/renderer/modal-helpers.ts`) handles all of them in one place. Chromium fires `blur` without a `relatedTarget` when it happens to the control that has the focus, right away for a removed or moved control and at the next frame for a disabled or hidden one, so the page itself is not watched: the terminal and long notes change it all the time. It fires none when a control is removed while the focus is on its way to it, as when the `change` of the field being left rebuilds the form. The rule therefore also checks at the end of each press, and `Tab` pressed with the focus on nothing goes to the window (`useDialogFocus`). The one exception is an observer of the `disabled` attribute alone, because a button disabled for less than a frame would keep the focus or not, by chance. The control takes the focus back if it still can, else the window or question on top does. The rule waits for the end of a click and for an open menu to close. A menu that opens makes it forget what had the focus before, so a menu dismissed without a choice, with nothing to give the focus back to, gives it to the window, however fast it is closed. The menu of a tab has something to give it back to when a terminal had it beside that window before the press: the terminal takes it again (`rememberFocus`). The rule also leaves a closing window to place the focus. A focus that enters a webview is on `body` for a moment too, so a control that could still have it is left alone in a window that shows one.

**A webview takes the focus twice.** A window focuses its page as it opens, before the page has come. The page then arrives in another process, and Chromium often keeps the webview as the active element with no focused frame in it (`webContents.focusedFrame` is `null`): the browser sends the keys to the app behind. `GuestPage` (`src/renderer/guest-page.tsx`), the only component that writes a `<webview>`, gives the focus again at each `did-navigate`, unless the user has moved it. It takes the focus away first, because Chromium ignores a focus that it takes for already given. Chromium's PDF viewer keeps its pages in a frame of their own inside it and focuses only its toolbar, so in a PDF `Page Down` works after a click in the pages, or once `Tab` has gone through the toolbar to them.

**A second `Modal` shell stacked on the first (v4.113.0)**, such as the svg-block lightbox (`src/renderer/mdx-modal-parts/svg-lightbox.tsx`) over the MDX viewer, is portalled to `document.body`, after `#root`. All backdrops share one z-index, so the last visible dialog in document order is the one on top, and the one that owns Esc.

Stacked-shell e2e in `tests/mdx-svg-block.spec.ts` (Esc closes only the lightbox) for v4.113.0 (PR [#531](https://github.com/vcoeur/condash/pull/531)). `tests/window-focus.spec.ts` covers one Esc per layer and the keys typed in the terminal beside each window.

## Notes save themselves

`createNoteSaver` (`src/renderer/note-saver.ts`) saves the three note windows. It knows neither the page nor the disk: `createNoteSaving` (`note-saving.tsx`) gives it both, and each window gives its text, puts a saved or merged text in place and goes on in a copy.

- One write at a time. What is typed meanwhile is written next.
- A text counts as saved only once the file was read again with it. A write that did not prove its arrival is remembered (`sent`): found in the file later, it is no change by somebody else.
- `saveNote` answers `saved`, `changed` or `missing`, because an IPC error keeps only its message. Everything else is a failure, tried again after 5 s. Main compares the file once more just before the rename, so only a write in the instant between the two is lost.
- A write that has not answered after 5 s has failed for the user, so a hung disk never holds a note. One more is tried by itself, and never a third beside them; **Try again** and leaving start a new one. The late answer still counts.
- A write that was given up must not land later: **Discard** calls `giveUpNoteSave`, and a newer text takes the place of an older one still under way (`wanted-writes.ts`). After **Discard**, nothing is saved by itself before the next key. For that reason a window calls `resume` and `saveByItself`, and not `touch` and `save`, where neither a key nor the user asked.
- When the file changed, `merge` puts the answers of a visual note into the new text. It refuses when the same answer changed on both sides or its question is gone. A Markdown note with unsaved text never merges. Then `createConflictCopy` writes the user's text to a new file, and `goOnInCopy` (`use-modals.ts`) changes the path of the window without showing it again, so the caret, the scroll and the undo history stay.
- A program can write an older version over text that is already saved. For an answer, each window remembers what the question held (`answer-history.ts`): an earlier value keeps the reader's answer as unsaved, and a new value wins. In Markdown nothing tells an older version from a change on purpose, so the window does not guess: it shows the version of the program, and keeps the user's aside when a typed line is not in it.
    - `note-modal-parts/typed-lines.ts` counts the lines that the user typed, whole and without the spaces around them. A save adds the lines that appeared and takes out those that went. A program's version has lost one when it holds fewer of that line than the file did. The lines still there go on counting.
    - `keepReplacedText` writes the user's version to `replaced-notes/` in Electron's `userData` before the other text is shown, and keeps the newest 100. When that fails, the window holds the text and says so (`kept-versions.tsx`). If the note is being left at that moment, a toast tells about the file, or the text goes to a copy when it could not be written.
    - The same rule holds for a text that was saved and replaced before it was read again. Text that is not saved yet still goes to a copy.
- A copy that was made but cannot be read back is taken up again at the next try, and not made again.
- A file found empty or missing is read again after 300 ms first: a program may be writing it anew.
- A `.json` opened for editing keeps its Save button and its question: a half-typed settings file is never saved.

`src/renderer/note-saver.test.ts` covers the rules with fake timers, and `tests/note-autosave.spec.ts` the three windows.

## A window with unsaved text is asked before anything takes it away

`leaveWindowsThen` (`src/renderer/hooks/window-guards.ts`) is the one way to ask, for a switch of conception (next section), for leaving the page (closing the window, reloading it, quitting), and for a window that takes the place of another.

- Some windows share a place, where only one shows: `overlay` (Search, Settings, New project, About, Shortcuts, Help), `markdown`, `mdx`, `htmlNote` (with its Paste answers dialog) and `next` ("Waits for"). A guard names its `place`, and only the windows of the places given are asked.
- The setters of `useModals` do it themselves, so what they set may come later or never. Null closes at once: a window that closes itself has asked.
- An opener that does more than set a path, such as a step in the back-stack or closing the note with the link, puts all of it in `leavePlacesThen`. What runs there does not ask the same windows again. Search stays open until the file it opens may come.
- The file already open is not replaced: it comes to the top, and a note with unsaved text is left as it is. The setters keep that order (`documentOrder` in `use-modals.ts`), so an opener has nothing to do for it.
- Viewers of PDF, HTML and images, and the confirmations, open over the others and ask nothing. The quit question has a signal of its own for that reason: cancelled, it costs nothing. Confirmed, it asks every window.
- While the conception changes, nothing opens in the place of a hidden window with unsaved text, which may come back.

`tests/window-replacement.spec.ts` has one test for each pair.

**A note is saved, and asks only when that fails.** Its guard has a question like the others, but `ask` saves first and then goes on. If the save fails, the question is **Discard** in the red bar. The user can go on typing beside it, so it does not hold the app (`mayBeReplaced`): a newer way to leave takes its place, a save that works drops it and the note stays, and a window that opens shows the others again (`showOthers`).

**Undo all changes asks only where it cannot be undone**: in the visual notes, not in the Markdown editor, whose own undo brings the text back. The answer works on the note as it is then, not as it was when the question came: a save may have ended meanwhile, or the file changed. The question goes by itself when nothing is left to undo.

**Closing the window, reloading it and quitting from outside the page ask too.** They do not start in the page, so its `beforeunload` (`use-conception.ts`) refuses them while something is unsaved or a note or folder is being created, and lets everything else through at once. Main hears the refusal (`will-prevent-unload`, `src/main/leaving.ts`) and tells the page which of the three it was. The page then asks as for **File → Quit**, and does the same thing again once every window agrees.

- Main keeps no copy of what is unsaved, so it waits for the answer of the page, however long the page is busy. Chromium alone would not: after 500 ms it takes silence for a yes, and the refusal that comes later changes nothing. The switch `disable-hang-monitor` takes this limit away, for the whole app.
- A page that has not answered a close or a quit after 5 s may be frozen: main asks the user, in a system dialog, whether to wait or to close anyway. The dialog goes away if the page answers. Nothing closes by itself. A reload of a frozen page, or **File → Quit**, which only sends the page a message, does nothing until the page answers, and brings no dialog; the window can still be closed.
- While main waits, another close is not passed on, because Electron closes without the answer when a second request comes some time after the first (1 s is enough, 250 ms is not). One asked during a reload comes after it. That is why the menu reloads through `reloadPage` and not through the `reload` role.
- A page that has crashed refuses nothing, so it never holds the window, nor the reload after the crash.
- While a question is on screen, another close or reload changes nothing: the first request is the one that is answered.
- A switch of conception that waits for the same note goes first. The page then leaves at once if the switch is under way, and says that it does not leave if the switch is asking about a window.
- The terminals stop in `will-quit`, once the window has closed, and never in `before-quit`, which comes before the page can refuse.
- `SIGTERM`, `SIGINT` and `SIGHUP` do not ask, and unsaved text is lost: the session ends, and nobody may be there to answer. A busy page has 1 s to end, as Chromium gave it.
- The page of a preview has a `beforeunload` of its own, which main does not listen to. A reload that Vite starts after an edit asks nothing; one after its server restarts asks.

Covered by `tests/window-close.spec.ts`, and by `tests/window-close-busy.spec.ts` for a busy page: that one starts the app without Playwright (`tests/fixtures/app-without-debugger.ts`), because Chromium has no time limit for a page that a debugger watches. In Playwright, close an app that may hold unsaved text with `closeApp` (`tests/fixtures/electron-app.ts`): `app.close()` would wait for an answer.

**Settings never writes a file that it has not read.** Each file has one state (`FileState`, `settings-modal-parts/file-state.ts`): *reading*, *ready* with its content, or *unreadable* with its error (refused, not a JSON object, or not there yet for a conception). Only a ready file is edited, merged or written: a draft started without its content would take its own lists for the whole lists and drop what is in the file. Until then, `SettingsSection` makes the sections of that file `inert`, and dims them only after a moment, so a normal read shows nothing. The state of the conception file holds the path it was read from, which can be a legacy `condash.json`: a text is never compared for another path. **Read again** reads an unreadable file once more. Covered, with the fields, by `tests/settings-unsaved-fields.spec.ts`.

## A change of conception asks every window first, and closes them last

Every way to switch (File → Open…, Open Recent, the list in Settings, the button of the empty screen) goes through `useConception`, never straight to `openConception`: main would then serve one tree while the app shows another. Before main hears of it, `leaveWindowsThen` (`src/renderer/hooks/window-guards.ts`) asks each window with unsaved text, the top one first.

- A window whose text can be lost calls `guardWindow` with what tells that it has unsaved text. It can bring its own question, as the notes and Settings do; otherwise the host asks with the words of the note.
- "Discard" only lets the request go on. It clears nothing, because the next window may still answer no, and the folder picker may be cancelled.
- A question is asked in the update that sets it, and closes in the update that runs `leave`. `delayFocusRestores` must be called before the closing question gives the focus back.
- The window that asks carries `data-asking`, and `modal-base.css` hides those drawn over it. They come back with the next answer.
- A save that fails stops the switch. Settings calls `reportFailedSave`, which names it in a toast drawn over the windows: its own error may be under another window. A note says it in its red bar, since the window that asks is on show.
- Main keeps the conception of the session (`setOpenConception`, `src/main/open-conception.ts`). It is set at the start, from `CONDASH_CONCEPTION_PATH` or else `settings.json`, and in a switch, nowhere else. `readSettings` lays it over `lastConceptionPath`, so every handler, a page reloaded and a switch that failed are on the same conception. An edit of the file counts at the next start. When the variable is set, it follows a switch, for the terminals and other processes started later.
- A page can be reloaded while a switch is under way. `bootstrap` calls `startPage` before it reads the conception: a switch that the page before asked for and that has not started (folder picker open, folder being checked) is given up, so the text typed in the new page is safe; one that has started is waited for, and the new page starts on its conception. Switches run one after the other (`switchFrom`). A switch can also end before the first load of its own page does: the path that `bootstrap` then brings is ignored.
- Whether a path is the conception already open is asked of main (`isConceptionOpen`), which compares real folders: the path asked, the path in use, and the folder it led to when it was opened. That folder is remembered: after a link was changed, no path tells where it led before. If all are the same folder, the trees are only read again: no question, no window closed. A symbolic link that now leads to another folder is a switch, and that conception is then opened under its real path.
- `openConception` and `pickConceptionPath` answer whether it is another conception (`isAnother`). Only then do the windows, the project tabs and the step fields close. The renderer does not compare paths for it: a folder that took the place of a link is another conception under the same path. The watcher and the search index start again for the same reason.
- Menus are drawn outside `.workspace`, so `closeMenus` (`dropdown-menu.ts`) closes them when the change starts.
- While the change runs, folder picker included, all windows are hidden, and `.workspace` and the status bar are `inert`: nothing can be typed in them, nor in the open project or a pane. The terminal is outside of them and stays usable. `Tab` can only reach the buttons of its strip, so a focus found there at the end goes back to where it was. `closeWindows` removes them in the update that shows the new conception. A change that fails or is cancelled shows them again, text and focus included.
- A step text being edited in a project is saved first, as when its field is left. If that fails, the text is asked about, and Cancel gives the focus back to its field. A new step not added yet is asked about.
- Notes and folders being created are waited for (`trackCreation` in `main.tsx`): a new note opens in the conception it was asked in, and closes with it. After 1.5 s a message says what is waited for. A switch goes on waiting, because the note would open in the other conception. Leaving the page asks **Quit without waiting?** instead, or the same to close or reload (`askToLeaveAnyway`), and goes on by itself if the creation ends first.

`tests/conception-switch-unsaved.spec.ts` compares the files of both conceptions after each answer.

## Only a **markdown image token** gets a local `src` — a raw `<img>` in an author's HTML is dropped silently

An image in a note or `.mdx` block resolves against the note's directory **only when markdown-it parses it as an `image` token**. The rewrite lives in exactly one renderer rule, which resolves a relative `src` to `condash-file:///<abs>` (`src/renderer/markdown.ts:70-84`: `md.renderer.rules.image = …  if (isRelativeAssetPath(src)) token.attrs[srcIdx][1] = relativeToCondashFile(baseDir, src)`).

A raw `<img src="foo.jpg">` typed into an HTML-bearing block is an `html_block` / `html_inline` token, so it **never reaches that rule** and keeps its relative `src`. The renderer's CSP then kills it — `img-src 'self' data: condash-file:` (`src/renderer/index.html:14`) — and Chromium falls back to alt text with nothing logged. DOMPurify is not the culprit and will not warn: sanitization deliberately leaves external loads to the CSP (`src/renderer/mdx-modal-parts/sanitize.ts:6-8`: *"External resource loads are already dead at the CSP layer"*).

**Rule: use markdown image syntax for every asset in a note or a visual block; never a hand-written `<img>`.** Two corollaries, both cheap:

- **Keep asset filenames ASCII.** An accented name has to survive markdown-it's `src` parsing *and* the per-segment URI encoding in `relativeToCondashFile` intact; ASCII sidesteps the question rather than testing it.
- **Prefer one composed montage over many tiles** when a block shows a set of images — one markdown token instead of N, and it renders identically in the viewer and in a PDF export (whose export CSP is `img-src condash-file: data:`, `src/renderer/note-modal-parts/export-pdf.ts:38`).

The failure is silent by construction — a dropped image looks like an authoring typo, not a policy block — so it costs a rebuild-and-stare cycle every time it is rediscovered.

## A `?inline` stylesheet is minified in the production bundle — never match it by line shape (v4.113.0)

The visual-note PDF export (`src/renderer/mdx-modal-parts/export-pdf.ts`) inlines the app's light design tokens into the print document by lifting the first top-level `:root { … }` block out of `styles.css?inline`. The first cut matched `:root {` at a line start. Every unit test passed — they read the unminified source file — and the exported PDF came out with the `Diagram` panels unbordered and untinted: in the Vite production bundle the `?inline` string is **one minified line** (`@font-face{…}…:root{…}`), the match returned `''`, every `--wf-*` token resolved to nothing, and `printToPDF` printed it without complaint. Found only by running the built app and rendering the PDF. **Rules:** (1) anything that reads a `?inline` asset must work on the minified shape — the extractor is now a depth-tracking scanner, and the test carries a minified fixture next to the source-file one; (2) an export that falls back silently to "unstyled" is the worse failure — `exportStylesheet()` throws when no tokens are found, so the head shows an error instead of a PDF that looks like success.

`extractRootTokens` + `exportStylesheet` live in `src/renderer/mdx-modal-parts/export-pdf.ts`, with the minified fixture in `export-pdf.test.ts` (v4.113.0, PR [#531](https://github.com/vcoeur/condash/pull/531)).

## An svg block's external references: one rule over every attribute, not a list of attribute names (v4.113.0)

The `svg` block's sanitizer (`sanitizeSvg`, its own DOMPurify instance in `src/renderer/mdx-modal-parts/sanitize.ts`) must produce markup that is safe to **download as a standalone file**, not only to draw under the app's CSP. Three review rounds showed why an enumerated policy cannot hold: round 1 scrubbed the css fence; round 2 added `href` / `xlink:href` / `style`; round 3 found `fill="url(https://…)"`, `filter`, `mask`, `clip-path`, `marker-*` all admitted by DOMPurify's profile, a CSS ident escape (`u\72l(`) walking around the `url(` regex in `style`, and a quoted fragment `url('#g')` misclassified as external by a backtracking regex. The fix that held (the third-round design change, per the "three rounds on one component" rule) is **one predicate on every attribute value, whatever the attribute's name**: `attributeReachesOutside` — a `url(` whose argument (quotes and whitespace allowed) is not a `#fragment`, or any backslash at all (SVG attributes never need one) — drops the attribute; `href`/`xlink:href` must be `#…` or `data:image/…`. What it strips beyond that is the single `SVG_STRIPPED_ELEMENTS` list in `src/shared/plan-blocks/svg-markup.ts`, which `condash mdx check` warns from, and `svgRootTag` there is the one root-tag scanner for both sides (quote-aware; a DOCTYPE ends at the first `>` exactly as the HTML parser reads it, so an internal subset is a check **error**, not something the viewer breaks on silently). The standalone file additionally writes the css fence with `<`/`&` as CSS escapes and backslashes doubled, so `</style>` cannot close the element and an escape cannot spell `url(`.

Unit tests in `sanitize.test.ts` / `parse-mdx.test.ts`; e2e `tests/mdx-svg-block.spec.ts` carries a tracker image, an external paint server, a quoted fragment and an `xlink:href` (v4.113.0, PR [#531](https://github.com/vcoeur/condash/pull/531)).

## An HTML note is contained by a box outside its shadow root

A `.note.html` file is written by someone else and brings its own `<style>`. It is cleaned with DOMPurify from the lists in `src/shared/html-note/`, then shown in an open shadow root (`src/renderer/html-note-modal-parts/open-note.ts`), so its rules select nothing in the app. That alone does not stop a note from covering the app: a `position: fixed` element leaves its scroll box, and `:host { … !important }` in the note beats the app's own rule on the host. So `contain: layout paint` sits on `.html-note-frame`, the element **around** the host, which no selector in the note can reach.

Four things follow for code around a note:

- An event seen outside the shadow root has the host as its `target`. The app's shortcuts read `event.composedPath()[0]`, or typing `?` in an answer would open the shortcuts sheet. Link clicks are listened to inside the root.
- `data-*` attributes survive cleaning, so an attribute found on note content proves nothing. The app keeps its state about an element in a map or on elements it created. Mermaid is the exception: the shared engine keeps `data-processed` and `data-mermaid-source` on the note's own `<pre>`, so `forgetMermaidState` (`open-note.ts`) removes them before the first drawing.
- Every way to open or replace a note ends in `setHtmlNotePath` (`hooks/use-modals.ts`), which saves the open note first; when that fails, the change waits for Discard. An opener needs no check of its own, and must not count on the path having changed when the call returns. While the note saves or asks, the windows drawn over it are hidden.
- The full-screen drawing is a second `Modal`, portalled to `document.body`, with a copy of the note's styles in its own shadow root.

`tests/html-note-isolation.spec.ts` opens every file of the hostile folder in the app.

## A Mermaid diagram is cleaned twice

Mermaid turns labels into HTML and draws on the app's own page before it returns anything, so a form in a label was a working form in the app, in Markdown, MDX and HTML notes alike. `src/renderer/markdown.ts` is the one engine of all three, and `src/renderer/clean-diagram.ts` has both steps:

1. **Before drawing**, `DIAGRAM_LABEL_CONFIG` goes in as Mermaid's `dompurifyConfig`: a label keeps text, plain formatting, MathML and the shapes of Mermaid's own icons. The `secure` list stops a diagram's `%%{init}%%` or front matter from changing that. It does not keep a diagram's CSS out: some theme settings still carry rules of the author.
2. **After drawing**, `cleanDiagram` cleans the SVG whatever the first step did. Mermaid decodes `#lt;` after it filters labels, so the first step alone is not enough. No address of a file is left except in a plain link, so what CSS a diagram brings loads nothing.

That CSS must also stay inside the diagram, whatever it selects. In Markdown, MDX and the Help window, `addShadowRoot` (`markdown.ts`) gives each drawing a shadow root, and `contain: layout paint` sits on the `pre.mermaid` around it (`note-modal.css`), which nothing in the drawing can select. An HTML note is in such a box already. An export draws straight into the block, since a shadow root is not part of the printed markup.

Before that, Mermaid draws on the page, for a second or more when a diagram waits for a picture, and the CSS already applies there. `renderMermaidBlocks` therefore gives it `.mermaid-drawing-area` (`note-modal.css`) as the container: `contain: layout paint` on a box without a height paints nothing, while the diagram is still laid out, so that text can be measured. It must stay a child of `<body>` as wide as the page: Mermaid sizes a Gantt chart from the width of its parent. Mermaid puts the id of the drawing in front of every selector, so the diagram's CSS does not reach the box itself. The exception is `@keyframes`: their names belong to the whole document, so until the drawing ends a diagram can redefine an animation of the app that is running. Do not filter Mermaid's theme settings one by one instead: they are many and nested.

A few nested `<use>` elements can stand for millions of copies, and the browser makes them when it next draws. `removeCostlyCopies` therefore runs in the same task that changes the page. `tests/html-note-viewer.spec.ts` holds a diagram half drawn, `tests/mermaid-isolation.spec.ts` draws the hostile diagrams in Markdown and MDX, `tests/html-note-isolation.spec.ts` in an HTML note and its PDF.

## The document window opened last is on top

Every modal backdrop has the same `z-index`, so the last one in the DOM is on top. Markdown, MDX and HTML note windows open one another through links, so `modal-host.tsx` draws them in the order they were opened (`documentOrder`) and not in a fixed one. Every other window comes after them: Help, About, the shortcuts, prompts and the file viewers open over a document.

## The answers of an HTML note have one state

The answers to the questions of a note are lost easily: a reload, a save that ends late, a question that is gone. `html-note-modal-parts/answers.ts` holds all of that state and its transitions as pure functions, and the viewer only calls them. An answer leaves it in two ways: the reader dismisses it, or leaves the note after being asked. Add a transition there, with a unit test, and never a signal of its own in the viewer.

## Screenshot regeneration: isolate a UI change's pixel deltas with old-vs-new CSS runs — the capture env does not byte-reproduce committed shots (v4.116.0)

The committed PNGs under `docs/assets/screenshots/` come from a rendering environment that does **not** byte-reproduce locally: on this machine, 11 of the 17 slugs in the set at the time (it holds 19 today) differ from the committed versions even at unchanged CSS. A regeneration after a CSS change therefore produces PNGs that differ from committed for two superimposed reasons — the change itself and environment drift — and committing a whole regen sweep bundles unrelated visual churn into the PR. To isolate the CSS-caused delta, run `npm run test -- --reporter=list screenshots.spec.ts` **twice**: once with the new CSS and once with the old (`git stash` the CSS change, rebuild — the Playwright runner does **not** rebuild — capture, then unstash). Slugs that are byte-identical between the two runs did not render a changed element; commit only the slugs where the two runs differ. Slugs that differ from committed but are byte-identical old-vs-new CSS are pre-existing capture staleness and stay out of the commit (observed: `item-fuzzy-search`, `plan-document`, `projects-done`). The runner rebuilds nothing, so a stash-based comparison against a stale build silently compares the old CSS twice.

## A family is shown by position, not on the card

In the Projects pane, children stand under their parent, 20px to the right, with a thin line from the bottom edge of the counts under the parent to each of them. The card itself says nothing about its family. This replaced coloured card edges in a hue per family, and "Part of" / "Subprojects" rows on the cards.

- **The lines belong to the wrappers.** `.project-children > *::before` and `::after` draw them in the padding of `.project-children`. A card has `contain: layout paint`, so anything it drew outside its box would be clipped; the section has the same containment, and the lines stay inside it.
- **Keys, not objects, drive the loops.** `<For>` compares by reference. Iterating over tree nodes would remount a whole family when one member changes, so the loops iterate over string keys and each entry reads its node through a memo. `buildSectionTree` hands back the previous node when nothing in it changed, which stops the update there.
- **A count per status folds its own children.** The same status means cards, open by default; any other means short lines, closed by default. The state is kept per parent and per count, and a filter opens a count without writing it. A closed count carries the person icon when opening it would show a project that waits for the user, deeper children included.
- **Four variants were rejected**: a dashed box around the link to an absent parent, an arrow before "Parent:", a tree without lines, and hanging children from the grandparent when their own parent is absent.

## A project card shows what helps to choose

The card answers three questions at a glance: what kind of item, for which app, and does it wait for something. So the kind is a small grey icon at the start of the second line, the apps are coloured labels, and the state icon has a fixed place at the right. What only identifies an item (slug, date, branch) is in the tooltip, and what acts on it is in the right-click menu, except **Link** and the star, which stay one click away. A card is 51px high, 76px with its tabs.

- **The shape alone tells the kind.** It was first a coloured tile at the left of the card. The tile took 40px from every title, and its colours were easy to confuse with those of the apps, the state and the status.
- **One tooltip for the card** is the native `title`: it needs no code to place or close it. The parts with something of their own to say (kind, state icon, badges) have their own.
- **One menu for all cards.** `CardMenu` is mounted once by the pane, not in each card, and closes when its project goes away or when the list scrolls under it. It keeps the path of its card, not the element: a project that changes section gets a new one.
- **`Enter` and the arrows work only when the card itself has the focus.** A key pressed on a button inside it bubbles up, and would open the project as well.

## The linked tabs are a line of the card

A card's side edges stay neutral: a status-coloured left edge was tried and removed because it reads as a parent marker, and the link between a card and a terminal tab must not use an edge either. The tabs are on the third line of the card, each one a button that focuses it, three at most and then a count. `.linked-active` on the card and `.focused` on the tab say that the terminal's focused tab is linked. Unlinking is in the card's menu, so that a click aimed at a tab can never undo its link.

Three earlier presentations were rejected: a block that listed every tab (a card with many tabs grew too tall), a chip that opened a popover, and a "Linked tabs" fold, closed by default, that took a line to say only how many there were. The tab side stays undecorated: a tab's linked projects appear only in its hover popover and context menu.

## A spawned terminal tab is not addressable yet — name the tab, don't wait for it (v4.120.0)

`spawnUserShell` resolves as soon as **main** has the pty, but the renderer reaches the tab one reconcile pass later, and that pass is not atomic: it inserts the tab into `tabs()` **before** awaiting `mountForSession`'s dynamic xterm import, and calls `setActiveIn` only **after** it (`src/renderer/terminal-pane/controller.ts`). Two consequences bite every call site that spawns a tab and then acts on it. `typeIntoActive` resolves `activeIdIn(activeColumn())` and returns early when there is none, so text typed too soon is **silently dropped** — no toast, no console error, and the tab looks fine. And a link written for the new sid is deleted by any `pruneLinks` still in flight over a pre-spawn snapshot, because that pass prunes against a roster which by construction cannot contain the id.

Neither "sleep a bit" nor "poll until the tab is active" is the answer. A flat settle is a hope — a cold app's first dynamic import outlasts `AGENT_SPAWN_SETTLE_MS` (350 ms). Polling for *active* can never arrive, because activation is last-writer-wins within a pass and a tab inserted in the same tick takes it. Two rounds were also spent trying to make the controller **protect** the premature link, via `pendingSpawnIntent` — that map's entries are consumed in exactly one place and leak whenever the restart path inserts the replacement before writing the intent, so exempting it from `pruneLinks` made restarted tabs permanently prune-proof (phantom links surviving every reload).

The shipped answer is `focusSpawnedTab` (`src/renderer/terminal-bridge.ts`): poll the **monotone** condition — roster membership via `sessionLabel(sid) !== null` — then call `switchTo('my', sid)` to make the tab active outright, and **return whether that succeeded** so the caller declines to type when it did not. `switchTo` no-ops on an id the roster does not hold, which is what makes the membership-first ordering load-bearing. Stop observing a state the renderer will reach on its own; address the tab you mean, and report when you cannot. Two sibling call sites still carry the old shape — `runShellCommand` (**Install skills**) and `handlePasteToTerm` (Resources → **Paste path → Term**) — and remain open work.

## A tree walk that readdirs an unfiltered dirent rejects the whole read on a FIFO (v4.133.5)

The Resources pane painted its "No resources directory yet" empty state on a conception whose `resources/` directory was full: two FIFOs (agedum test leftovers) sat under `resources/local/`, and `readResourcesTree`'s walk accepted **every** non-hidden dirent ("every file is surfaced regardless of extension"), then did `stat` → `isFile()`? no → treat as directory → `readdir` — which throws `ENOTDIR` on a FIFO. Nothing caught it, the rejection crossed the IPC, and the renderer tree store keeps last-good (null on first fetch), so the pane showed the wrong empty state with no error anywhere.

The sibling readers were never exposed: `knowledge.ts` and `skills.ts` filter dirents to `isDirectory() || isFile()` (+ `.md`) before walking, so a FIFO dirent is dropped up front. Why resources specifically: `resources/local/` is the gitignored agent-scratch area where test runs leave arbitrary artifacts — **the one conception tree where non-file entries actually occur**. Since v4.133.5 (PR #597) the resources walk filters dirents to `isFile() || isDirectory() || isSymbolicLink()` (symlinks kept so link→file/dir keep resolving, unlike the `.md`-only siblings) **and** contains each child's walk in its own try/catch — one unreadable entry (broken symlink, raced delete, EACCES subtree) drops alone with a scoped `console.warn` instead of rejecting the tree. **Rule: any condash tree walk must classify dirents by type before stat/readdir, and per-child failure containment is the difference between a missing entry and a blank pane.** The pane still cannot distinguish "walk failed" from "directory missing" — a possible follow-up, not yet built.

Regressions in `src/main/resources.test.ts`.
