# A review, from a diff

A `review` note explains a change that exists, above the level of single lines.
It helps a person to decide where to look. The facts come from the diff.

## Scope: the whole branch

The subject is the item's worktree branch, which can cover several repos: each
one at `<worktrees_path>/<branch>/<repo>/`. `condash worktrees check <branch>
--json` lists them. For each repo, read

```bash
git -C <worktrees_path>/<branch>/<repo> diff <base>...HEAD
```

The base is `main` unless the item says otherwise. Add uncommitted work when it
belongs to the item, and leave out changes that do not. Cover the whole branch,
with its tests, its docs and its later fixes, not only the last commit. When you
update a review after feedback, keep the whole scope.

With several repos, use one section for each, with its `#handle` in the heading.
Show a change that joins two of them (a field and its reader) in one place.

If the scope is not clear, say what you assumed in the first paragraph.

## Order of the page

1. **The result**: `lead` paragraph with what changed and why.
2. **What users see**, when the diff changes a screen: before and after
   ([`wireframe.md`](wireframe.md)).
3. **What other code depends on**: stored data, API, commands, formats. Say for
   each if it breaks something.
4. **How the parts work together now**, when that changed: one diagram
   ([`diagrams.md`](diagrams.md)).
5. **The files**: a list or a table with path, added / changed / removed, and a
   few words.
6. **Key changes**: the three to eight pieces of code that a reviewer must read.
7. **The feedback question**, beside the doubt it is about.

First list the surfaces that the diff touches (pages, dialogs, states, commands,
tables). Each one is in the note, or you left it out because it is tiny.

## How to show each change

| In the diff | In the note |
|---|---|
| Table or schema | a table: field, type, before, after. The SQL itself when its exact text matters |
| API route | method and path, changed parameters, one real request and answer in code blocks |
| Command line | a table: command, effect, exit code |
| Code that matters | the real lines in `<pre><code class="language-diff">`, with `-` and `+`, and a sentence above that says what to look at |
| New file | its important part in a code block, with a sentence |
| Move between components | a before row and an after row in one diagram |

- Fewer than 150 lines for each piece of code. Leave out the rest and say so.
- No filler: no "this review is an aid", no count of files that the list shows.
- Not too thin either: one sentence does not cover a change of 40 files.

## Only what the diff says

A reviewer who trusts a wrong summary skips the very line that is wrong. So:

- Copy paths, fields, routes and code from the diff. Never retype code from
  memory, and never round or guess.
- Leave out a fact that the diff does not hold, or mark it as a guess.
- **Never copy a secret.** A diff can hold keys, tokens, webhook addresses or
  `.env` values. Write `<redacted>` (in HTML `&lt;redacted&gt;`) in their place,
  everywhere, captions included.
