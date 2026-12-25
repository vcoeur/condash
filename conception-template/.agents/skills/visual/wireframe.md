# Screens

A screen in a note is a small HTML mockup, styled by the note's own `<style>`.
It shows what a user will see.

## Shape

Put one `<style>` after the `<title>`. Start every rule with one class of your
own, such as `.screen`, so that the rest of the note keeps its look.

```html
<style>
  .screen { max-width: 680px; border: 1px solid var(--wf-line); border-radius: 10px; overflow: hidden; }
  .screen .bar { display: flex; align-items: center; gap: 10px; padding: 10px 16px; border-bottom: 1px solid var(--wf-line); background: var(--wf-card); }
  .screen .push { margin-left: auto; }
  .screen .row { display: flex; align-items: center; gap: 12px; padding: 12px 16px; border-bottom: 1px solid var(--wf-line); }
  .screen .row:last-child { border-bottom: none; }
  .screen .quiet { color: var(--wf-muted); font-size: 13px; }
  .screen .field { flex: 1; min-width: 0; padding: 6px 10px; border: 1px solid var(--wf-line); border-radius: 6px; color: var(--wf-muted); }
  .screen .button { padding: 5px 12px; border: 1px solid var(--wf-line); border-radius: 6px; font-size: 13px; font-weight: 600; white-space: nowrap; }
  .screen .button.main { border-color: var(--wf-accent); background: var(--wf-accent); color: var(--wf-accent-fg); }
  .screen .icon { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2; }
</style>

<figure>
  <div class="screen">
    <div class="bar"><strong>Contacts</strong> <span class="pill">128</span> <span class="button main push">New contact</span></div>
    <div class="row"><span class="field">Search by name or city</span></div>
    <div class="row"><svg class="icon" aria-hidden="true"><defs><symbol id="icon-person" viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></symbol></defs><use href="#icon-person"/></svg> <strong>Jane Cooper</strong> <span class="quiet">Lyon</span> <span class="pill push">Customer</span></div>
    <div class="row"><svg class="icon" aria-hidden="true"><use href="#icon-person"/></svg> <strong>Marcus Lee</strong> <span class="quiet">Porto</span> <span class="pill push">Lead</span></div>
  </div>
  <figcaption>The search field moves above the list. Example contacts.</figcaption>
</figure>
```

- **Buttons and fields are `<span>`s that you style.** `<button>` and `<select>`
  are not allowed, and an `<input>` belongs in a question only.
- **Colours are the variables of [`classes.md`](classes.md) only**, so the screen
  is right in light and dark. A product with more colours keeps only the
  difference that matters: `--wf-accent` for one thing, `--wf-warn` for the other.
  Do not set a `font-family`.
- **Lengths are plain CSS**: `12px`, `1fr`.
- Lay out with flex or grid and `gap`. No absolute positions, no negative
  margins.
- An icon is a plain character, or a small inline `<svg>`. Draw a repeated one once,
  as a `<symbol>` **inside `<defs>`**, in the first `<svg>` that shows it, as above.
  Every other figure of the note can then use it, in full screen too.

## Content

- **Show the real product.** Read the component or the page first. Use its
  labels, its order, its density, and believable names, dates and counts. No
  "Lorem ipsum" and no grey bars, unless the loading state is the subject. When
  the data is invented, the caption says that it is an example.
- **Paths and code are in `<code>`**, in the screen as in the text.
- **Change, do not redesign.** For an existing screen, first draw it as it is,
  then change only what the work changes.
- **Show the steps that matter**: where the user starts, what opens, the result.
  Add the empty, error or no-access state when the work touches it. One figure
  for each state, with a sentence between them.
- **Draw only the part that changes.** A menu or a dialog is a small box of its
  real width, not a full page around it.
- **Nothing but the product in the screen.** File names, arrows and remarks go in
  the text or the caption.
- **Flat.** No shadows: borders and space do it.
- Bars take the full width, with the last action pushed to the end. Labels that
  stay on one line get `white-space: nowrap`.

## Before and after

Put narrow screens side by side in `<div class="cols">`, one `<figure>` each,
with "Before" and "After" in the captions. Stack wide ones. Keep the same size,
the same content and every unchanged control in both, so that the eye finds the
difference.
