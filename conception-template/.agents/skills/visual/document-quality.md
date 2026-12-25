# The text of a plan or a design

What a `plan` or a `design` needs beyond "What makes a note good" in
[`SKILL.md`](SKILL.md).

## What it must contain

1. **The goal**, and how we will know that it is reached.
2. **How it works today**, only as far as the change needs it, with real files.
3. **The approach**: the decisions and why. Say what is reused, then what is new.
4. **The steps, in order.** Each names its files, fields and commands. "Make it
   work" is not a step.
5. **What is not included.**
6. **The risks**, and what happens when one comes true.
7. **The proof**: at least one check of the real use, from start to end, with the
   command or the clicks. "The tests pass" is not enough when a screen, a file or
   several programs change.

These are contents, not headings. A small plan covers them in one page.

## Which form for which content

| Content | Form |
|---|---|
| Reasons, context, decisions | paragraphs under a heading that states the claim |
| Options that differ on the same points | a table, `class="pick"` on the row you recommend |
| Order, direction, boundaries | a diagram: [`diagrams.md`](diagrams.md) |
| What the user sees | a screen: [`wireframe.md`](wireframe.md) |
| Fields of a table or a message | a table, or the real `CREATE TABLE` or type in a code block |
| A request and its answer | a code block for each, with one real example |
| Files that change | a list: path, then what changes there |
| Code | `<pre><code class="language-ts">`, copied from the file, only the lines that matter |
| Long detail that few readers need | `<details>` with a clear `<summary>`; a PDF shows it closed |

## Writing

- Serious technical writing, not marketing: no slogans, no large banners, no
  list of benefits.
- Short sentences and common words.
- Start an abstract idea with one concrete example, then give the general rule.
- Keep the example apart from the design. One case that started the work is not
  the whole scope.
- Say what is, not what is absent: "The job writes the row first" is better than
  "We no longer send before we write".

Every decision that matters is either in the text with its reason, or a question.
The rule for where questions go is in [`SKILL.md`](SKILL.md).
