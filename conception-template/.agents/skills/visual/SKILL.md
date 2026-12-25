---
name: visual
description: >-
  Write visual notes — HTML pages with diagrams, comparisons, screens and
  questions the reader can answer — that open in condash and validate with
  `condash notes check`. Use for a visual note, plan, design or review, or any
  note that a picture explains better than prose. Also for an old `.mdx` note.
---

# /visual — visual notes

A visual note is one HTML file, `NN-<slug>.note.html`, in the `notes/` folder of
a project item. You write ordinary HTML. condash gives it the fonts, the colours
(light and dark) and a small set of shared classes. The reader opens it in
condash, answers its questions there, and can export it as one file to send.
Write every new visual note in this format. The `.mdx` format of older notes is
frozen: see [`mdx.md`](mdx.md).

## A complete small note

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="condash-note" content="design">
<title>Where to keep the search index</title>

<h1>Keep the search index in the database</h1>
<p class="lead">Search takes four seconds because we read every file. An index
in the database we already have brings it under one second.</p>

<h2>The database is enough for our size</h2>
<table>
  <tr><th>Option</th><th>Gain</th><th>Cost</th></tr>
  <tr class="pick"><th>Database index</th><td>Under one second</td><td>One migration</td></tr>
  <tr><th>Search server</th><td>Faster still</td><td>A service to run</td></tr>
</table>

<fieldset class="question" name="index-place">
  <legend>Where should the index live?</legend>
  <label><input type="radio" name="index-place" value="database"> In the database (recommended)</label>
  <label><input type="radio" name="index-place" value="server"> In a search server</label>
</fieldset>
</html>
```

Keep the first five lines, in this order: only the language, the kind and the
title change. The rest is up to you: [`classes.md`](classes.md) lists the classes,
the elements and the rules. In text and in code, write `&lt;` for `<` and `&amp;`
for `&`.

## Four kinds

`<meta name="condash-note" content="…">` says what you ask of the reader.

| Kind | The question to the reader | When | Its questions ask for |
|---|---|---|---|
| `design` | Which direction? | the approach is still open | a choice |
| `plan` | Do you approve this? | before the code | approval |
| `review` | Does this change read right? | after the code, from the diff | feedback |
| `note` | none | to explain something that exists; nothing to decide | nothing |

Work out the kind from the request. Ask only when it is unclear.

## What makes a note good

- **Lead with the point.** The title and the `lead` paragraph give the answer.
  A reader who stops there knows what you propose and what it costs.
- **Headings are claims.** "A restart sends the same emails again" tells more
  than "Problem". The headings alone should read as a summary. Only a list of
  steps may be called "Steps".
- **Put the figure beside its claim**, in the same section, not in a gallery.
- **One idea in each figure.** A figure that repeats the text goes away.
- **Most of the page is plain text.** Headings, paragraphs, lists and tables
  carry it. Use at most one or two callouts, for what the reader must not miss.
  Use cards only for things of the same rank that are compared.
- **Be exact.** Name real files, fields, commands and numbers. A measured number
  names its conditions, and an expected one says that it is expected. Say
  "planned" above code that does not exist yet.
- **Stop early.** The reader should get through the note in about five minutes:
  500 to 1,400 words, as a rough target. Delete a section that nobody would miss.

[`exemplar.note.html`](exemplar.note.html) is a full plan that does all this.
Read its source before you write your first note.

### A `note` that explains

- Decide first what the reader can do afterwards: use the thing, change it, find
  a fault in it. Leave out what does not help with that.
- Go from the whole to the parts: one figure of the whole, then a section for
  each part, in the order in which things happen.
- Give only the code names that the reader will look for.
- Define the project's own words where they first appear.

## Where the note lives

1. A note belongs to a project item. If there is none, create it first
   (`/projects create`).
2. Write `notes/NN-<slug>.note.html` in the item. `NN` is the next free note
   number. Images and other files go in `notes/NN-<slug>/`.
3. In the README, add it to `## Notes`
   (`- [NN — <label>](notes/NN-<slug>.note.html)`), point to it from its step
   (`— see note NN`), and list it in `## Deliverables` when it is a result of
   the item. Add a `## Timeline` entry when it is ready for its reader.

## Workflow

1. **Read the real files first.** Never write from memory. For a `review` the
   facts come from the diff: see [`review.md`](review.md). For a `plan` or a
   `design`, say what each step reuses before what it adds.
2. **Settle first what is hard to undo:** stored data, public names and ids,
   formats between programs, who may do what. Then choose the smallest first
   version that proves the idea. Say what is in and what is not.
3. **Write.** Read the page below that matches what you are about to draw.
4. **Check:** `condash notes check <note>`. A pass prints `OK <path>` and nothing
   under it: fix every `ERROR` and every `warn` line. The command needs a
   conception: run it inside one, or add `--conception <path>`. It does not see a
   label that leaves its box, or a mistake in Mermaid source.
5. **Look at it once in condash**, light and dark: each text inside its box, each
   arrow on an edge, nothing on top of something else. If you cannot open the app,
   export the note and take a screenshot of that file, when a browser is at hand;
   Mermaid is not drawn there. Say what you could not look at.
6. **Read it once as an opponent.** Fix a decision made without saying so, a step
   that names no file, options without a recommendation, and filler.
7. **Hand off.** Update the README and tell the user where the note is. A `plan`
   is an approval gate: say which files the work touches, and wait.
8. **Revise the same file** when the scope moves. The note must read on its own:
   no "unlike the previous version", no reference to the conversation.

While you write a `design`, a `plan` or a `review`, change no source file.

## Questions

Put one `question` right below each section whose decision is open, beside the
options it decides. Only a question that no single section owns goes at the end
of the note, under an "Open questions" heading. A `plan` ends with the approval
question and a box for comments. Mark the option you recommend, in its label, and
say why. Say so when a question depends on the answer to another one, and when
numbers or steps hold only for the recommended option. What you have already
decided is text, not a question. Leave every question without an answer.

The reader answers in condash and saves: the answers go into the note itself. On
your next turn, **read the note again and take the answers from it**: a chosen
option has the `checked` attribute, a free answer is the text inside
`<textarea>`. Do not ask again in chat. When you edit a note that has answers,
keep them, and keep the `name` and `value` of its questions.

## Send a note to someone without condash

```bash
condash notes export <note> --output <file>.html
```

The result is one HTML file that works offline. The limit is 30 MB: use smaller
images if it is refused. A note with errors is not exported. This command leaves
Mermaid diagrams as text: to have them drawn, ask the user to export from condash
("Export as HTML").

Before a file goes to someone outside, check what it says:

- **Text you typed**, code and `title` or `data-*` attributes included: local
  paths, names of people, internal addresses, secrets. The export does not remove
  them. Links to local files do become plain text.
- **Images** keep their metadata, such as the place of a photo, and a screenshot
  can show more than you meant.

The reader presses "Copy my answers" in the export and sends that text back. The
user opens the note in condash, chooses "Paste answers", checks the list and
saves. Until then, do not change the file name, the title or the questions, or
the answers no longer fit.

## Read before you draw or write

| File | Read it before |
|---|---|
| [`classes.md`](classes.md) | any note: classes, colours, questions, rules |
| [`diagrams.md`](diagrams.md) | a diagram: inline SVG, or Mermaid; an interactive part |
| [`wireframe.md`](wireframe.md) | a screen or a part of one |
| [`document-quality.md`](document-quality.md) | a `plan` or a `design` |
| [`review.md`](review.md) | a `review` |
| [`exemplar.md`](exemplar.md) | your first note: why the example works |
| [`mdx.md`](mdx.md) | a change to an old `.mdx` note |

Adapted from Builder.io's visual-plan / visual-recap skills (MIT).
