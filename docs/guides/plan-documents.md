---
title: Visual notes (plans, reviews, designs) · condash guide
description: Visual notes as HTML files — the /notes skill, the four kinds, the in-app viewer, the check, the export to one file, and the frozen MDX format of older notes.
---

# Visual notes (plans, reviews, designs)

**When to read this.** You want a document that a picture explains better than a
wall of prose — diagrams, comparisons, screens, questions to answer —
reviewable inside condash, living as a plain file in the project item.

A **visual note** is an HTML file in a project item's notes
(`notes/NN-<slug>.note.html`). condash shows it in its own viewer, saves the
answers of the reader in the file, checks it with `condash notes check` and
exports it as one file to send. Everything is local files; there is no hosted
service.

!!! warning "MDX notes are frozen"
    Visual notes used to be `.mdx` files, and new ones are
    `.note.html` files only. Your `.mdx` notes keep opening, saving and exporting.
    They get fixes for security and breakage, and no new features. There is
    nothing to convert. See [Older notes in MDX](#older-notes-in-mdx).

The condash-shipped **`/notes`** skill writes them, and Markdown notes too. The kind says what the note
asks of its reader:

- **`design`** — the approach is still open; its questions ask for a *choice*.
- **`plan`** — the approval gate before code; its questions ask for *approval*.
- **`review`** — written from a worktree's diff, so that a reviewer sees the shape
  of a change before the raw diff; its questions ask for *feedback*.
- **`note`** — the default: a page with pictures, and nothing to decide.

## HTML visual notes (`.note.html`)

The name of the file ends in `.note.html`. It holds ordinary elements, a few
shared classes, and inline SVG for drawings. Any other `.html` file keeps its
[HTML preview](deliverables.md).

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="condash-note" content="design">
<title>Where a note renders</title>

<h1>Where a note renders</h1>
<p class="lead">One file on disk, two places to read it.</p>
<div class="cols">
  <div class="card"><h3>Kept</h3><p>Plain elements.</p></div>
  <div class="card"><h3>Dropped</h3><p>Scripts.</p></div>
</div>
<fieldset class="question" name="where">
  <legend>Where should it render?</legend>
  <label><input type="radio" name="where" value="app"> In the app</label>
  <label><input type="radio" name="where" value="view"> In its own view</label>
</fieldset>
</html>
```

`condash notes classes` prints the shared classes and the allowed elements, and
[`condash notes check`](../reference/cli.md#notes) checks a file. The viewer
shows in a banner what that check finds in the content; an image or a linked file
that is missing, and a file that is not valid UTF-8, are reported by the command
only.

- **Style.** The note follows the app's theme. Its own `<style>` rules win over
  the shared stylesheet, use the `--wf-*` colours to suit both themes, and never
  reach the rest of the app. A wide table, code block or drawing scrolls in its own
  box.
- **Safety.** What the format does not allow is removed before the note is shown:
  scripts, event handlers, frames, forms and anything loaded from the web. A Mermaid
  diagram is cleaned as well: its labels hold text and plain formatting, its CSS stays
  inside the diagram, and it loads nothing. A note with more than 256 elements nested in one another,
  or more than 50,000 in all, is not shown.
  These limits stop accidents and simple traps, not every one: a note built on purpose
  can still freeze condash when you open it, or use a lot of memory. Open notes only
  from people you trust.
- **Drawings.** Click an inline SVG or a Mermaid diagram (`<pre class="mermaid">`),
  or press **Enter** on it, to see it in full screen: the wheel zooms at the
  pointer, dragging moves it, **Fit** shows all of it and **Esc** goes back to the
  note. A drawing with fixed colours takes `class="light"`, which keeps it on a
  white card in the dark theme.
- **Images.** A relative `src` is read from the note's folder. It must stay inside
  the conception.
- **Answers.** Save all of them at once with **Save** or **Ctrl+S**. The button shows only
  while an answer is not saved, and the note stays open. Only the answers change in the
  file; the rest stays as it was written. The menu of the window (the three dots) has two
  more entries for them. **Copy answers** copies every answered question, saved or not, as
  text that [**Paste answers…**](#answering-an-exported-note) reads back. **Undo all
  changes** puts back the answers as they were when you opened the note, after asking, since
  nothing brings yours back; save again if you had saved in between. An answer that somebody
  else has changed in the file since goes back to theirs.
- **Closing.** Closing the viewer, following a link out of the note, or opening another
  HTML note over it (from search, for example) asks first when an answer is not saved or
  has no question any more. **Discard** drops it and goes on, **Keep editing** goes back
  to the note. To keep the answers, press **Save**, then close the note again.
  **File → Quit** asks too, once you have confirmed it, and so do the close button of the
  condash window and **View → Reload window**.
- **A save that is refused.** If the file has changed on disk in the meantime, nothing is
  written: **Reload and keep my answers** shows the new text with your answers in it, and
  lists those whose question is gone until you dismiss them. If a later version of the
  file asks the question again, the listed answer goes back into it, unless you have
  answered it anew. Save again to write them.
- **Changes on disk.** The note follows its file, at the place you are reading. It waits
  while a drawing is in full screen, answers are being pasted or an export runs. An
  unsaved answer counts as an edit: the top bar says **Changed on disk**, nothing is
  overwritten, and **Reload** shows the new text with your answers in it. If you undo the
  answer instead, the note updates. When the file is deleted, the top bar says
  **Deleted on disk** and the note stays, with your unsaved answers and a message that they
  cannot be saved. A file that becomes empty is most often being
  written: the note stays until the next change, or until you press **Reload**.
- **Links.** A link to another note, a PDF, an image or an `.html` file opens in its
  viewer, a web link in the browser, and `#id` scrolls to that place. Any other file opens in its
  default program. A file outside the conception is not opened, and a message says so.
  There are no `[[wikilinks]]` in HTML notes: write an ordinary link.
- **Interactive parts.** A note runs no script. It can show a picture with a link to
  a part, such as a slider that redraws the picture: a separate `.html` file next to
  the note. `<a class="run" href="…">Run</a>` looks like a button and opens the file
  over the note, in the HTML preview, which gives it no network and no file from other
  folders. Close the preview to go back to the same place, with your answers kept.
  **Esc** closes it too, even after a click inside the part.
- **PDF.** **Export as PDF…** in the menu prints the note in the light theme with the answers as
  they stand on screen.
- **Search.** The visible text is [searched](search.md) like that of a Markdown note.

### Export a note as one HTML file

To send a note to someone without condash, open it and choose **Export as HTML…** in its menu.
[`condash notes export`](../reference/cli.md#notes) does the same from a terminal.
A [whole project](projects-pane.md#export) can be exported too.
The file holds its images and fonts, works offline, and follows the light or dark
mode of the reader. It is complete with scripts off, prints on paper in light
colours, and reads well on a phone.

- **Answers.** The app exports the answers as they stand on screen, saved or not; the
  command exports those in the file. A reader can answer in the exported file and
  [send the answers back](#answering-an-exported-note).
- **Drawings.** Click, tap or press **Enter** on one to see it in full screen. The
  wheel, two fingers, **+** and **-** zoom, dragging and the arrow keys move, **0**
  or **Fit** shows all of it, and **Esc** closes. The command line cannot draw
  Mermaid diagrams: it leaves their source as text and warns about it.
- **Links.** Links to the web, to mail and inside the note stay. A link to a file
  of yours becomes plain text, and its path is not in the file. The `run` link of an
  interactive part is left out, here and in a PDF: only its picture and caption stay.
- **Images.** Each one is copied as it is, with what the camera or a program wrote
  in it, such as a place. An image that is missing or outside the conception is
  reported and left out. A file that would be larger than 30 MB is not written: a
  message says that the images are too heavy. An image counts at each place that
  shows it, a third larger than its own file.
- **Print.** A closed `<details>` prints only its summary: open it first. A table
  wider than the paper is cut at the edge.
- **Errors.** The command refuses a note that `condash notes check` finds an error in.
  The app exports it as it shows it, without the parts that are not allowed.

The text of the note is exported as you wrote it, attributes such as `title` and
`data-*` included: a path that you typed there stays.

### Answering an exported note

A reader of an exported note does not need condash. They tick options, type in the text
fields and press **Copy my answers**, then paste the result into an email or a chat. The
text starts with the questions and answers in plain words and ends with a few coded
lines. Only those lines are read back, so they must stay; text around them, `>` quoting
and wrapped lines do no harm. Only the answers that the reader changed travel back: an
old export does not undo a newer answer to another question. Where the browser does not
let a page copy, the text shows in a box to copy by hand.

```text
Answers to "Where a note renders" (01-rendering.note.html)

Where should it render?
  - In the app

For condash, please keep these lines:
condash-answers.1.0056be42.WyIwMS1yZW5kZXJpbmcubm90ZS5odG1sIiwiV
2hlcmUgYSBub3RlIHJlbmRlcnMiLFtbIndoZXJlIixbImFwcCJdXV1d.end
```

The coded lines are neither encrypted nor signed: they show damage, not who wrote them.

To bring the answers back:

1. Open the note in condash and choose **Paste answers…** in its menu.
2. Paste the whole message and press **Check answers**. Nothing is saved yet: each
   question is listed with the answer in the note and the pasted one. The list also says
   when a pasted answer replaces one that you have not saved.
3. Press **Save to the note**.

Your unsaved answers to other questions stay on screen, still unsaved. The check compares
the text with the file as it is on disk. It refuses everything when the file name, the
title, a question or an option differs, or when the coded lines are damaged, and says
what does not match. A renamed note, or one with a new title, therefore no longer takes
answers from an older export. When a message holds several different sets of answers,
paste one at a time.

## Where documents live

| Piece | Convention |
|---|---|
| File | `projects/…/<item>/notes/NN-<slug>.note.html`; older ones end in `.mdx` (supporting files in `notes/NN-<slug>/`) |
| README | indexed in `## Notes`; step lines say `— see note NN` |
| Card | add a `## Deliverables` entry when the document is a designated output |
| Kind | `design` / `plan` / `review` / `note` in `<meta name="condash-note">`, or in the frontmatter of an `.mdx` file (default `note`) |

The review unit is the project item's **worktree branch** — potentially
several app repos under `<worktrees_path>/<branch>/` — diffed against each
repo's base; a review of several repos has one section for each `#handle`.

## Older notes in MDX

This format is frozen: write new notes as [HTML](#html-visual-notes-notehtml). What
follows is for the notes that you already have.

An MDX note is an `.mdx` file (`notes/NN-<slug>.mdx`) used as *data*, never as
code: Markdown prose between typed blocks — capitalized tags whose props are
static JSON literals.

### The MDX format

```mdx
---
title: Add session refresh
kind: plan
---

## Goal

Refresh tokens without re-login.

<DataModel id="sessions" entities={[{ id: "sessions", name: "sessions", fields: [
  { name: "id", type: "uuid", pk: true },
  { name: "refresh_at", type: "timestamptz", change: "added" },
] }]} />

<Diff id="d1" filename="src/auth.ts" language="ts" mode="split"
  before={"const ttl = 3600;\n"} after={"const ttl = 900;\n"} />
```

- Frontmatter carries `title` and an optional `kind`
  (`design` / `plan` / `review` / `note`, default `note`).
- Prose between blocks is normal Markdown (wikilinks, mermaid fences, and
  relative images all work exactly as in `.md` notes).
- Block props are **static literals only** — no imports, no expressions, no
  `${…}` interpolation. That is what lets condash render agent-authored
  files with no code execution.
- `condash mdx blocks` prints the full vocabulary (~20 block types), from the
  registry that the parser and the viewer share.

### Viewing an MDX note

Any `.mdx` file opens in the viewer — from an item's `## Deliverables`
entry, the Resources pane, or an `.mdx` link inside a note. The viewer renders each
block natively (split diffs, collapsible endpoints, JSON explorers, themed
wireframes), shows parse/validation issues in a banner, and renders an invalid
block as a labeled placeholder instead of blanking the document. **Show source** in
its menu shows the MDX. Every top-level block fills the document the
way a classic `.md` note does — no centred reading measure. Wireframe and
diagram HTML is sanitized and themed through `--wf-*` tokens, so screens read
correctly in light and dark.

The document follows its file in the same way as an HTML note, except that **Reload**
asks whether to discard the unsaved answers.

**Export as PDF…** in the menu prints the document you see —
form answers as ticked, mermaid re-rendered light, inline SVG kept as vector
— through the same hidden-window `printToPDF` path as the markdown note
viewer, to a path you pick (default `<note>.pdf` beside the note).

**`svg` blocks** — hand-authored inline SVG diagrams — draw on a light card
in both themes and open in a lightbox on click: Fit / 1:1, **Copy SVG**, and
**Download .svg**, which saves a standalone file (xmlns, the block's CSS
embedded, `--wf-*` tokens resolved) wherever you pick (default
`<note>-<block-id>.svg` beside the note). The markup is sanitized with an
SVG-only allow-list; `<style>`, `<script>`, `<foreignObject>`, `<use>` and
the animation family are dropped, and `condash mdx check` warns on each
before you open the viewer.

Question-forms are answered in place, and the **document** saves as a whole:
answer as many forms as you like, then save once with **Save** in the top bar or
**Ctrl+S** — every pending answer is written back into the `.mdx` in a single
pass. **Save** shows only while an answer is not saved, and closing the viewer
then asks **Discard** or **Keep editing** rather than dropping the answers. **Undo all
changes** in the menu puts back the answers of the opening, after asking. A save
changes only the `answer` of the questions you changed, and gives an `id` to a form that has none: comments, layout and text inside the form stay as
they are. If that cannot be done safely, nothing is written and the viewer says so.

![MDX viewer — a plan document with its PLAN pill, a table, a split diff with line annotations, a decision callout, and the approval question-form](../assets/screenshots/plan-document-light.png#only-light)
![MDX viewer — a plan document with its PLAN pill, a table, a split diff with line annotations, a decision callout, and the approval question-form](../assets/screenshots/plan-document-dark.png#only-dark)

Canvas boards and prototypes (`canvas.mdx` / `prototype.mdx`) are not
supported — flows are expressed as ordered wireframe blocks in the document.

### Checking an MDX note

```bash
condash mdx check <item>/notes/03-auth-plan     # folder holding plan.mdx
condash mdx check path/to/file.mdx              # or a file directly
```

The check runs the **same parser and schemas the viewer renders**, so a green
check means the document parses and matches the viewer — there is no separate
lint to drift. It does not prove every block has visible content: `check`
warns when a block would render blank (an unfolded diagram, an empty `code` or
`diff`, a wireframe with no html), so read the warnings and open the document
in the viewer once before hand-off. Errors exit 3 with line numbers; `kind` is
optional and never warns.
