# Diagrams

Draw a diagram as inline SVG. Use Mermaid for sequences and state diagrams. A
screen is neither: see [`wireframe.md`](wireframe.md).

## Is a diagram needed?

A diagram shows how things relate: order, direction, boundaries, before and
after. A list of facts is a list, and a comparison of options is a table. Say in
one sentence what the figure proves: it is often the caption. If you need "and",
draw two figures.

## Shape

```html
<figure>
  <svg viewBox="0 0 1000 110" role="img" aria-label="The form sends the order to the API, which stores it.">
    <defs>
      <marker id="arrow" markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="7" refX="10" refY="3.5" orient="auto">
        <path class="head" d="M0 0L10 3.5L0 7z"/>
      </marker>
    </defs>
    <rect class="box" x="10" y="20" width="240" height="70" rx="10"/>
    <text class="title" x="130" y="51" text-anchor="middle">Order form</text>
    <text class="sub" x="130" y="71" text-anchor="middle">checkout.ts</text>
    <path class="arrow" d="M250 55H378" marker-end="url(#arrow)"/>
    <text class="sub" x="314" y="40" text-anchor="middle">POST /orders</text>
    <rect class="box accent" x="380" y="20" width="240" height="70" rx="10"/>
    <text class="title" x="500" y="51" text-anchor="middle">Orders API</text>
    <text class="sub" x="500" y="71" text-anchor="middle">checks the stock first</text>
    <path class="arrow" d="M620 55H748" marker-end="url(#arrow)"/>
    <rect class="box" x="750" y="20" width="240" height="70" rx="10"/>
    <text class="title" x="870" y="51" text-anchor="middle">orders table</text>
    <text class="sub" x="870" y="71" text-anchor="middle">one row for each order</text>
  </svg>
  <figcaption>The stock check now comes before the order is stored.</figcaption>
</figure>
```

- **No colours in the drawing.** The classes give them, in light and dark: `box`,
  `box accent`, `box dashed`, `arrow`, `head`, `title`, `sub`. Write no `fill`,
  `stroke`, `font-family` or `font-size`. For one more colour, a `fill` or `stroke`
  attribute does nothing, because the class wins: add `style="stroke: var(--wf-warn)"` to the shape, or a rule in the
  note's `<style>`.
- **`viewBox`, no `width` or `height`.** The drawing fills the width of the page.
  Take a `viewBox` about 1000 wide: then one unit is about one pixel. A wider one
  makes the text smaller.
- **`role="img"` and `aria-label`** on each `<svg>`: one sentence with what the
  drawing shows.
- **Inside `<figure>`**: a click then opens it in full screen.
- **Define the marker once in the note.** Later drawings use the same
  `url(#arrow)`. Every `id` is unique in the whole note.

## Layout

- Work on a grid. Boxes of the same rank have the same size, the same `y` and the
  same gap (60 or more). Keep 10 units free at each edge.
- **Labels must fit.** The width of a text is about 0.55 × its size × its number
  of characters. A `title` is 14 high, so about 8 units for each character; a
  `sub` is 12 high, so about 7. Keep 15 free on each side: a box 200 wide takes
  a title of about 21 characters or a `sub` of about 24. Use fewer words before
  you use a bigger box. SVG text does not wrap.
- In a box with two lines, 70 high: `title` at the top + 31, `sub` at the top +
  51. With one line: the middle + 5.
- A label in a gap has the width of the gap less 10 on each side: a gap of 130
  takes a `sub` of about 15 characters. A gap of 60 has no room for one.
- **Arrows start and end on the edges of boxes**, not inside, and never cross a
  text. End the line 2 units before the box. Leave 20 or more for the line. Turn
  with right angles: `M370 90V120H600V148`.
- Put the label of an arrow beside it: 15 above a horizontal one, 15 to the right
  of a vertical one.
- **A request and its reply** are two parallel lines: in boxes 70 high, at the top
  + 20 and + 50. The label of the upper line is above it, that of the lower line
  below. With the boxes at `y="20"`: `M250 40H378`, label at `y="25"`, and
  `M380 70H252`, label at `y="93"`.
- `accent` marks what the figure is about: one box, two at most. In a `plan`, that
  is the new part. `dashed` marks what is absent, or not part of the work.
- Six to eight boxes are enough. Use the space in two directions: rows for time
  or for owners, columns for steps. Before and after are two rows with the same
  columns.

## Mermaid

Only `sequenceDiagram` and `stateDiagram-v2`.

```html
<figure>
  <pre class="mermaid">
sequenceDiagram
  Browser->>API: POST /orders
  API-->>Browser: 201 with the order id
  </pre>
  <figcaption>The browser waits for one answer only.</figcaption>
</figure>
```

```html
<figure>
  <pre class="mermaid">
stateDiagram-v2
  [*] --> Waiting
  Waiting --> Sent: accepted
  Waiting --> Failed: refused
  Failed --> Waiting: Send again
  Sent --> [*]
  </pre>
  <figcaption>Only a person sends a failed email again.</figcaption>
</figure>
```

Mermaid keeps its own colours: it does not take those of the note. The app draws
it, in the note and in its own export, so use it also when you do not know whether
the note will be sent. Only `condash notes export` leaves it as text.

## Images and imported drawings

- An image is a file next to the note: `<img src="NN-<slug>/screen.png" alt="…">`.
- Give an SVG that you paste from another tool, with its own fixed colours,
  `class="light"`: it stays on a white card in the dark theme.

## An interactive part

Rarely needed: only when moving something, such as a slider, explains better than
a picture. The note runs no script. It shows a picture, and a link opens the part
over it:

```html
<figcaption>Above 80 % load, the wait explodes. <a class="run" href="NN-<slug>/load.html">Run</a></figcaption>
```

- **The picture carries the message alone.** Exports and PDFs show only the
  picture and the caption, without the link.
- The part is one HTML file next to the note, with its CSS and scripts inside. It
  has no network, and loads nothing from other folders.
- It follows the light or dark mode of the system, not the theme of the app. Add
  `<meta name="color-scheme" content="light dark">`, and `html { background: Canvas }`
  or its text is white on white in dark mode. Your own colours need
  `prefers-color-scheme` rules.
