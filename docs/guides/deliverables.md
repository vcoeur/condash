---
title: Deliverables and PDFs · condash guide
description: The `## Deliverables` section syntax, filename conventions, PDF generation, the in-app PDF viewer, and how to override it.
---

# Deliverables and PDFs

> **Audience.** Daily user.

**When to read this.** Your item produces a tangible output — a report, a design doc, an incident post-mortem — and you want it to show up on the open item with a download link and an embedded viewer.

Deliverables are a first-class concept: a `## Deliverables` section in a README lists one or more artifacts, and condash renders them on the open project, and opens each in a type-appropriate viewer. The former cross-project [Deliverables pane](deliverables-pane.md) is retired.

A deliverable item can be **any local file** (PDF, Markdown, HTML, image, …), an **http(s) URL** (e.g. a deployed page), or a **`[[wikilink]]`** to another conception item. PDF-only was the pre-3.20 behaviour.

## The `## Deliverables` section

Add to your README:

```markdown
## Deliverables

- [Plugin API proposal — current draft](deliverables/plugin-api-proposal.pdf) — Distributed to the team for review, 2026-04-15.
- [Appendix A: risks](deliverables/plugin-api-proposal-appendix-a.pdf)
- [Live demo](https://plugin-api.example.com) — staging deploy
- [[2026-04-10-plugin-api-proposal]] — superseding design
```

Per line, one of:

```markdown
- [<label>](<target>) — <optional comment>      # local file or http(s) URL
- [[<slug>]] — <optional comment>                # wikilink (or [[<slug>|<label>]])
```

- **Label** — text shown on the open item and in the viewer header. For a bare wikilink the slug is used; `[[slug|label]]` overrides it.
- **Target** — a local file relative to the item's directory (any extension), an absolute `http(s)://` URL kept verbatim, or a `[[slug]]` wikilink to another conception item. `mailto:` and in-page `#anchor` links are ignored.
- **Comment** (optional, after ` — `, `-`, or `:`) — a one-line note shown next to the label, for any item type.

Multiple deliverables per item are fine; each renders as its own row in the Deliverables section of the open item.

### How each item opens

The viewer is chosen by the item's type:

| Item | Opens in |
|------|----------|
| `[[slug]]` wikilink | the linked conception item, navigated to within condash |
| `http(s)://…` | your external browser (`shell.openExternal`) |
| `.pdf` | the in-app PDF viewer modal |
| `.html` / `.htm` (but not `.note.html`) | the in-app HTML preview (sandboxed `condash-file://` webview), with **Show source** in its menu |
| `.md` / `.markdown` | the in-app note modal, read-only |
| `.mdx` | the in-app visual-note viewer — typed blocks (wireframes, diffs, data models, …) with **Show source** in its menu; an [older format](plan-documents.md#older-notes-in-mdx) of visual notes |
| `.note.html` | the in-app viewer of HTML visual notes, with **Show source** in its menu, saved answers and full-screen drawings; see the [visual notes guide](plan-documents.md#html-visual-notes-notehtml) |
| images (`.png` / `.jpg` / `.svg` / …) | the in-app image viewer, fit-to-window |
| text / source code (`.txt` / `.json` / `.css` / `.js` / …) | the in-app note modal, read-only, syntax-highlighted |
| anything else (audio, video, archives, binaries) | your OS default application (`shell.openPath`) |

Every in-app viewer has the same top bar: the title, whose tooltip is the full path, what there is to know about the file, one menu (the three dots) and **Close**. The menu holds everything else that the viewer can do with the file, always in the same order. It ends with **Open in default app** (**Open in editor** for a note), **Show in folder** and **Copy path**.

The HTML preview loads the file over the `condash-file://` scheme, so **relative** references inside it (`<img src="sibling.png">`, relative CSS/JS) resolve against the deliverable's own directory. Only files in the page's own folder and below load. Files of other folders (`../images/logo.png`), root-absolute paths (`/assets/…`) and remote assets do not — use **Open in default app** for those.

A previewed page is treated as untrusted. Its inline and local scripts run, but they cannot contact any server, open frames, send forms, read the clipboard, show notifications or go full screen. They cannot read files outside the page's folder, unless that folder contains a symbolic link to another place in the conception. Inside that folder and below, they can use images, stylesheets and `.js` files, and read what a script defines, so keep a page you do not trust in a folder of its own. They cannot read the pixels of an image or the rules of a stylesheet: a page that redraws or exports its own images fails there. Font files and scripts of `type="module"` do not load: embed the font as a `data:` address and use a classic script. Images, scripts and stylesheets with a `crossorigin` attribute, and stylesheets imported from a script, do not load either. An element with a local file as its `mask-image` disappears. A local audio file plays in an `<audio>` element only when it is very small, and gives silence when a script processes it (WebAudio): embed the sound as a `data:` address. Storage (`localStorage`, cookies) is not available: a page that uses it without handling the error can lose the feature that depends on it. After you click in a page, it can replace the clipboard's content, as in a browser.

When a link in a page or in a PDF leads to a web or mail address, or a script changes the page's address to one, condash shows the site or the recipients, then the full address, and opens it only if you accept. The address can contain text a script took from the page, so refuse one you do not recognise. A text too long for the dialog shows its start, its end and the number of characters left out. An address with a user name or password (`https://name@site/`) never opens, because that part can pass for the site. If a page keeps asking, tick **Block further requests from this page**: it can ask nothing more until you open the preview again or choose **Show source**, then **Hide source**. A link meant for a new tab or window (`target="_blank"`) does nothing in the preview.

**Esc** closes the HTML preview and the PDF viewer, even after a click in the page, so a page never receives that key.

A page that asks too much of condash, such as thousands of console lines each second, can freeze the whole app. condash stops such a page in most cases, and says so in its place. **Show source** in the menu still shows its code, and **Hide source** then starts it again.

**Open in default app** opens the file in your browser, where none of these limits apply.

## Filename convention

Place PDFs under `<item>/deliverables/`. The directory exists for exactly this: to separate generated outputs from editable notes. condash scans the filesystem lazily, so the directory only needs to exist when at least one deliverable is linked.

Slug the filename to match the item: `<item-slug>.pdf` for the primary deliverable, `<item-slug>-<suffix>.pdf` for secondary ones. This keeps them discoverable in bare `ls` listings without peeking inside each item.

## What the modal looks like

![An open item with a Deliverables section and a PDF entry](../assets/screenshots/item-document-with-pdf-light.png#only-light)
![An open item with a Deliverables section and a PDF entry](../assets/screenshots/item-document-with-pdf-dark.png#only-dark)

- Open the item (click its card). Below the body, the **Deliverables** section lists every entry with its label, description, and resolved path.
- Click a row to open the PDF in an embedded viewer modal.
- The menu of the viewer has **Open in default app** (`shell.openPath`, so whichever app your OS associates with `.pdf`).

**Two viewers, two schemes.** PDFs render in an Electron `<webview>` pointed at a `file://` URL, so Chrome's built-in PDF engine does the work — no bundled pdf.js, no external dependency, works offline. HTML deliverables use a *different* path: a sandboxed webview on the `condash-file://` scheme, so relative assets resolve against the deliverable's own directory (see below).

## Generating the PDF

**The quick path is built in.** Open any Markdown note — or visual note (`.mdx`, `.note.html`) — in the viewer and choose **Export as PDF…** in its menu. condash prints the rendered note — code highlighting, task lists, Mermaid diagrams, embedded images — through a save dialog that defaults to `<note-name>.pdf` next to the source. No external tools, and the export always uses a light, print-oriented style regardless of the app theme. For most deliverables this is the whole story.

Reach for a toolchain only when you need finer typographic control — LaTeX-grade output, section numbering, a house template. condash has no opinion about which one; the shape is:

- Write the body as Markdown under `<item>/notes/<name>.md`.
- Convert it into `<item>/deliverables/` with whatever you already use. A pandoc baseline:

```bash
cd <conception_path>/projects/2026-04/2026-04-08-plugin-api-proposal
pandoc notes/draft.md \
  --pdf-engine=xelatex \
  --toc --number-sections \
  -o deliverables/plugin-api-proposal.pdf
```

Add `--filter mermaid-filter` if your notes carry Mermaid diagrams, and `-V mainfont=...` for a font that covers your accents.

Refresh the dashboard; the deliverable row picks up the file. No extra registration step.

## Opening PDFs in your OS viewer

Choose **Open in default app** in the menu of the embedded viewer. condash hands the file to `shell.openPath()`, which uses whatever app your OS has registered for `.pdf` (Evince / Okular on Linux, Preview on macOS, the bundled Reader / Acrobat on Windows). On Linux you can change that default through `xdg-mime default`; condash itself does no path resolution.

> **Note.** The schema accepts a `pdf_viewer: string[]` key (a fallback chain like `["xdg-open {path}", "evince {path}"]`) in the **per-machine** `settings.json` — it is a personal, global-only key, so a conception's `.condash/settings.json` carrying it is rejected. It is currently **parsed and ignored**: nothing reads it, the value is preserved across saves for a lossless round-trip, and the OS default wins regardless. If you want the chain honoured, file an issue or open a PR; the schema slot is already there.

## Deliverable lifecycle

Items that ship a deliverable go through a pattern:

1. **Early** — `## Deliverables` section exists but is empty or links to a stub PDF that says "draft pending".
2. **Review** — regenerate the PDF from the latest Markdown; status moves to `review`; share the PDF with reviewers.
3. **Final** — one last regeneration after review comments land; status moves to `done`.

If the deliverable is a living document (a standards doc, a runbook), skip the `done` status — leave the item in `review` and keep regenerating when needed. The status model is yours to interpret.

Do **not** check multiple versioned PDFs into the deliverables directory (`…-v1.pdf`, `…-v2.pdf`). Keep one canonical filename and rely on git for history. The open item lists every entry **listed in the section** — of any type, not just PDFs — never every file on disk.

## Next

- [Search](search.md) — a `.pdf` is not an indexed extension, so neither its text nor its path is searchable. Keep the source Markdown in `notes/` if you want the content findable.
- [Retired Deliverables pane](deliverables-pane.md) — historical description; per-item entries remain available on each project.
