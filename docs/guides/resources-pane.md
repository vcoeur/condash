---
title: The Resources pane · condash guide
description: Browse every file under `resources/` as an action card — view in-app, open in your IDE, copy the path, paste it into the terminal, or create files in place.
---

# The Resources pane

> **Prototype note.** Resources open from the right bar's **Resources** button and are the persisted right-slot choice.

The Resources pane sits alongside **Code**, **Knowledge**, and **Skills** in the right working-surface slot. Open it from the right bar's **Resources** button (or **View → Working pane → Show Resources**) — the selection is persisted. It browses the file hierarchy under `resources/` at the conception root and surfaces every file as a small action card.

![Resources pane — file cards grouped by directory with view/open/copy/→term actions](../assets/screenshots/resources-pane-light.png#only-light)
![Resources pane — file cards grouped by directory with view/open/copy/→term actions](../assets/screenshots/resources-pane-dark.png#only-dark)

## What it shows

The pane reads `<conception>/resources/`. The directory does not have to exist — when it's missing the pane shows an empty state:

> No resources directory yet.
> Drop any file under `resources/` at the conception root.

…plus an **Open in file manager** button that opens the conception directory so you can create it. There is no setting to point elsewhere (see [Configuration](#configuration)).

Every file in the tree is rendered, regardless of extension. Hidden dot-files are skipped. Directories at any depth become their own section, so a deeply-nested layout reads as a flat list of grouped sub-directories.

Each card carries a coloured glyph for its file type:

| Glyph | Categories                            |
|-------|---------------------------------------|
| `MD`  | `.md`, `.markdown`                    |
| `MDX` | `.mdx` — [older visual notes](plan-documents.md#older-notes-in-mdx) |
| `NOTE` | `.note.html` — [visual notes](plan-documents.md#html-visual-notes-notehtml) |
| `PDF` | `.pdf`                                |
| `WEB` | Any other `.html`, `.htm`             |
| `TXT` | Source code, JSON, YAML, plain text   |
| `IMG` | Images (raster + SVG)                 |
| `AUD` | Audio                                 |
| `VID` | Video                                 |
| `ZIP` | Archives                              |
| `BIN` | Compiled / opaque binaries            |
| `·`   | Anything else                         |

## Per-card actions

A button row at the bottom of each card exposes:

- **view** — opens the file in-app, picking the viewer by type:
    - Markdown → the editable note modal, opened to **Read**; press **Edit** to change it and **Save** to write it back.
    - Text / source code (JSON, YAML, CSS, JS, …) → the note modal, **read-only**, syntax-highlighted by extension.
    - PDF → the PDF viewer modal.
    - HTML → the HTML viewer modal, rendered. **Show source** in its menu (the three dots) shows the code instead.
    - `.mdx` → the **visual-note block viewer** — typed blocks (wireframes, diffs, data models, …) with the same **Show source**. See [Older notes in MDX](plan-documents.md#older-notes-in-mdx).
    - `.note.html` → the **HTML visual note viewer**, with the same **Show source**. See [HTML visual notes](plan-documents.md#html-visual-notes-notehtml).
    - Image (raster or SVG) → the image viewer modal, fit-to-window.
    - Audio, video, archives and binaries have no in-app viewer — the button is hidden and the card opens them in the OS default app instead.
- **open** — opens the file via your `open_with.main_ide` slot. That is a **personal, global-only** setting: it lives in the per-machine `settings.json`, never in a conception's `.condash/settings.json`. If nothing happens, the slot is probably unconfigured — see [Repositories and open-with launchers](repositories-and-open-with.md#the-three-open_with-slots).
- **reveal** — reveals the file in your OS file manager (selected in its parent folder).
- **copy** — copies the absolute path to the system clipboard.
- **→ term** — pastes the absolute path into the focused terminal session (no `↵`). With no session live it opens a shell first and pastes into that new tab, once the tab is actually there to receive it; if the tab fails to open, it says so rather than pasting somewhere else.

Clicking the card body itself runs the most-likely action for the file type — view for inline-viewable types, open-in-IDE otherwise.

The menu of each in-app viewer (PDF, HTML, image) has **Open in default app** and **Show in folder**, so a file that can't render in-app (e.g. an HTML page pulling root-absolute or remote assets, or an image outside the conception tree) is never far from the real application.

### Viewers follow their file

When a file changes while it is open, its viewer shows the new version:

- **HTML** — the page is loaded again and scrolls back to where it was; the scroll of a part inside it is lost. The page also follows the files that it has loaded, up to 500: a style sheet that it links to is replaced without a new load, and for a script or an image the page is loaded again. When many files change together, the page waits until they are quiet for 0.4 seconds, or for 3 seconds at most, and is updated once. If you typed or chose something in the page, or if the page does not answer, it is not loaded again: the header says **Changed on disk**, and **Reload** takes the new version and drops what you typed. Text typed in a frame inside the page is not noticed, and is lost when the page is loaded again. So is text typed in a page that a script writes anew with `document.open()` and never ends with `document.close()`. A file that becomes empty is most often being written: the page stays until the next change, or until you press **Reload**. A page that is emptied again less than about a second after each new version keeps the version on show until the writing pauses. Only when the file becomes empty in the few milliseconds before a load can the page be blank, until the text comes.
- **PDF** — loaded again when its content differs, at the same page, place and zoom, or at the last page when the new version is shorter. A rotation, the two-page view and the choice to fit the width or the page are not kept, and with the first two only the page and the zoom are. If you filled in a form of the PDF, or the caret is in one of its text fields, it is not loaded again: the header says **Changed on disk**, and **Reload** takes the new version and drops what you filled in. A PDF written again with the same content is not loaded again. When the file cannot be read, the header says **Changed on disk** and the PDF stays.
- **Image** — replaced once the new version is complete. Until then, the last one stays and the header says **Changed on disk**.

When the file is deleted, the header says **Deleted on disk** and the viewer keeps what it shows. The files of `resources/local/` and those in a `local/` folder of a project update in the same way.

Markdown and visual notes have [unsaved edits to protect](knowledge-tree.md#open-document-freshness).

## Creating and importing files

The pane is **not read-only**. Every directory header carries three buttons that write into that directory:

- **`+ md`** — create a new Markdown file, naming it in a prompt. It opens straight away.
- **`+ file`** — import an existing file from anywhere on disk through a file picker; it is copied in.
- **`+ dir`** — create a subdirectory.

This is the intended way to file a screenshot, a downloaded spec, or a scratch note into the tree without leaving the app.

## Configuration

The Resources pane reads `<conception>/resources/` unconditionally — the directory name is hard-coded and not configurable. To opt out, leave the directory absent; the pane renders its empty state.

## See also

- **[The knowledge tree](knowledge-tree.md)** — the same tree component, for durable reference material. (The Deliverables aggregation is retired in the navigation prototype.)
