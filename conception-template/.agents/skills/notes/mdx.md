# Old MDX notes

Before HTML notes, visual notes were `.mdx` files. They still open, save, export
as PDF and take answers, but the format gets no new features. Never write a new
one.

- **Small change to an old note: edit the `.mdx`.** Do not convert it for that.
- **Large rewrite: propose a new `.note.html`**, and convert only when the user
  agrees: answers in the old note do not move by themselves. Link to the new note
  from the old one and the README.

## Edit one

```bash
condash mdx blocks          # every block, with its fields and an example
condash mdx check <note>    # must be green after your change
```

The file is Markdown with typed blocks between the paragraphs:

```mdx
---
title: Add session refresh
kind: plan
---

## Goal

Refresh tokens without a new login.

<Callout id="scope" tone="decision">
Only the web client, for now.
</Callout>
```

- `kind` is `design`, `plan`, `review` or `note`, as in an HTML note.
- A field holds fixed JSON values only: no imports, no expressions, no `${…}`.
- Long HTML, CSS or SVG goes between the tags of its block, in a code fence
  (` ```html `, ` ```css `, ` ```svg `). Colours are `var(--wf-…)`.
- Take the names of blocks and fields from `condash mdx blocks`, not from memory.
- Fix the warnings too: a block can be valid and still be empty.

Answers are in the file, on each question of a `<QuestionForm>`, as an `answer`
field: an option id, a list of ids, or text. Read them there, and keep them when
you edit.
