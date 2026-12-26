---
name: notes
description: >-
  Write the notes of a condash project item (a project, incident or document
  under `projects/`), in Markdown or HTML. Use to write a note, plan, design,
  review or mockup about such an item, to revise one or read the answers in it,
  and to edit its old `.mdx` notes. Not for notes kept anywhere else: a
  Zettelkasten, a note app, release notes, meeting notes outside an item.
---

# /notes — the notes of a project item

A note is one file in the `notes/` folder of a project item. It is in Markdown
(`NN-<slug>.md`) or in HTML (`NN-<slug>.note.html`). Both open in condash.

## Choose the format

1. **The user names one:** use it.
2. **The note exists:** keep its format. Convert it only when the user agrees.
3. **Otherwise, write Markdown.** Markdown may hold one Mermaid figure. Choose
   HTML when the note needs several figures, a figure that Mermaid does not draw
   well, a mockup of a screen, options side by side, or questions that the reader
   answers in it.

A Markdown note needs no other page of this skill. For the rest:

| You write | Read next |
|---|---|
| an HTML note, or a change to one that has answers | [`html.md`](html.md) |
| a change to an old `.mdx` note | [`mdx.md`](mdx.md) |

## Where the note lives

A note belongs to a project item. If there is none, create it first
(`/projects create`). Then follow steps 3 and 4 of `update.md` in the `/projects`
skill: they give the number of the note, the place of its images, what to write in
the README under `## Notes`, on the step of the note and under `## Deliverables`,
and the timeline entry for when the note is ready for its reader.

## What makes a note good

- **Lead with the point.** The title and the first paragraph give the answer. A
  reader who stops there knows what you propose and what it costs.
- **Headings are claims.** "A restart sends the same emails again" tells more
  than "Problem". The headings alone should read as a summary. Only a list of
  steps may be called "Steps".
- **Be exact.** Name real files, fields, commands and numbers. A measured number
  names its conditions, and an expected one says that it is expected. Say
  "planned" above code that does not exist yet.
- **Use the plain form.** Paragraphs for reasons, a list for facts, a table for
  options that differ on the same points, a code block for code.
- **Stop early.** The reader should get through the note in about five minutes:
  500 to 1,400 words, as a rough target. A finding can be much shorter. Delete a
  section that nobody would miss.

A Markdown note starts like this:

```markdown
# Keep the search index in the database

Search takes four seconds because we read every file. An index in the database
we already have brings it under one second (expected). It costs one migration.

## The database is enough for our size
```

### A note that explains

- Decide first what the reader can do afterwards: use the thing, change it, find
  a fault in it. Leave out what does not help with that.
- Go from the whole to the parts, in the order in which things happen.
- Give only the code names that the reader will look for.
- Define the project's own words where they first appear.

### A plan, a design or a review

- A **plan** or a **design** says: the goal, how it works today, the approach and
  why, the steps with their files, what is not included, the risks, and one check
  of the real use. Say what each step reuses before what it adds.
- A **review** takes its facts from the diff of the whole branch of the item, in
  each repo: `git -C <worktree> diff <base>...HEAD`. Copy paths and code from it,
  and never copy a secret.
- **An open decision** has its options, the one you recommend, and why. A
  Markdown note has no fields for answers: ask the question in chat as well, and
  write the answer in the note.

## Steps

1. **Read the real files first.** Never write from memory.
2. **Settle first what is hard to undo:** stored data, public names and ids,
   formats between programs, who may do what. Then choose the smallest first
   version that proves the idea. Say what is in and what is not.
3. **Write.** While you write a plan, a design or a review, change no source file.
4. **Read it once as an opponent.** Fix a decision made without saying so, a step
   that names no file, options without a recommendation, and filler.
5. **For an HTML note, check it and look at it:** see [`html.md`](html.md).
6. **Hand off.** Update the README and tell the user where the note is. A plan is
   an approval gate: say which files the work touches, and wait.
7. **Revise the same file** when the scope moves. The note must read on its own:
   no "unlike the previous version", no reference to the conversation.

Adapted from Builder.io's visual-plan / visual-recap skills (MIT).
