# HTML note reference

Generated from the condash note vocabulary (`condash notes classes`) — do not hand-edit.
`condash notes check <path>` reads the same lists.

## Head

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="condash-note" content="design">
<title>Title of the note</title>
```

Before the `charset` line, only `<!doctype html>`, `<html>` and `<head>` may come.

## Shared classes

| Class | On | What it does |
| --- | --- | --- |
| `lead` | any element | Opening paragraph, larger and muted. |
| `callout` | any element | Highlighted remark. |
| `callout risk` | `callout` | Warning colour. |
| `callout ok` | `callout` | Success colour. |
| `cols` | any element | Children side by side, stacked when the page is narrow. |
| `card` | any element | Bordered box for a group of content. |
| `pill` | any element | Small label inside a line of text. |
| `pill accent` | `pill` | Accent colour. |
| `pick` | `<tr>` | Chosen row of a table. |
| `question` | `<fieldset>` | Question whose answer is saved in the note. |
| `mermaid` | `<pre>` | Mermaid source, drawn as a diagram. |
| `run` | `<a>` | Link that opens an interactive part, drawn as a button. Exports leave it out. |

A code block names its language: `<pre><code class="language-ts">`.

## Diagram classes

For shapes and text inside an inline `<svg>`.

| Class | On | What it does |
| --- | --- | --- |
| `box` | any element | Shape with the card fill and a thin outline. |
| `box accent` | `box` | Accent colour. |
| `box dashed` | `box` | Dashed outline without fill. |
| `arrow` | any element | Connecting line. |
| `head` | any element | Arrow head, on the shape inside a `<marker>`. |
| `title` | any element | Main label of a shape. |
| `sub` | any element | Second label, smaller and muted. |
| `light` | `<svg>` | Imported drawing with fixed colours, kept on a white card. |

## Variables

For the note's own `<style>` and `style` attributes. They follow the light and dark theme.

| Variable | For |
| --- | --- |
| `--wf-ink` | Text. |
| `--wf-muted` | Secondary text, and arrows. |
| `--wf-line` | Borders. |
| `--wf-paper` | Page. |
| `--wf-card` | Surface on the page: a card, a bar, a box. |
| `--wf-accent` | What matters most. |
| `--wf-accent-fg` | Text on `--wf-accent`. |
| `--wf-accent-soft` | Light accent, behind normal text. |
| `--wf-warn` | Problem or danger. |
| `--wf-ok` | Success. |
| `--wf-radius` | Radius of corners. |
| `--wf-font-text` | Font of the text. |
| `--wf-font-title` | Font of the large headings. |
| `--wf-font-code` | Font of code. |

## Questions

Radio buttons take one answer, checkboxes several, a `<textarea>` free text.
Radio buttons repeat the name of the question.

```html
<fieldset class="question" name="where">
  <legend>Where should it go?</legend>
  <label><input type="radio" name="where" value="left"> Left</label>
  <label><input type="radio" name="where" value="right"> Right</label>
</fieldset>

<fieldset class="question" name="comments">
  <legend>Comments</legend>
  <textarea rows="4"></textarea>
</fieldset>
```

## Rules

- No scripts, event handlers, frames or forms.
- Images are files next to the note, or embedded bitmaps. Nothing is loaded from the web; ordinary links to it are fine.
- A `<style>` may add rules for this note, with `var(--wf-…)` colours. It goes outside any SVG and loads no file.
- An SVG `<use>` points at an `#id` of the note that is not and does not hold another `<use>`.

## Allowed elements

HTML: html head body meta title style h1 h2 h3 h4 h5 h6 p br wbr hr blockquote div span section article aside main nav header footer address figure figcaption img a ul ol li dl dt dd table caption colgroup col thead tbody tfoot tr th td pre code kbd samp var strong b em i s u del ins mark small sub sup abbr cite q time details summary fieldset legend label input textarea

SVG: svg g defs symbol use marker title desc a path rect circle ellipse line polyline polygon text tspan textPath image linearGradient radialGradient stop pattern clipPath mask

## Allowed CSS

In a `<style>`, a `style` attribute and SVG attributes such as `fill`. Every property is
allowed; any function or at-rule outside these lists is an error.

Functions: url attr var calc min max clamp round mod rem abs sign sin cos tan asin acos atan atan2 pow sqrt hypot log exp rgb rgba hsl hsla hwb lab lch oklab oklch color device-cmyk color-mix light-dark linear-gradient radial-gradient conic-gradient repeating-linear-gradient repeating-radial-gradient repeating-conic-gradient matrix matrix3d perspective skew skewX skewY translate translateX translateY translateZ translate3d scale scaleX scaleY scaleZ scale3d rotate rotateX rotateY rotateZ rotate3d blur brightness contrast drop-shadow grayscale hue-rotate invert opacity saturate sepia cubic-bezier steps linear repeat minmax fit-content counter counters env scroll view circle ellipse inset rect xywh polygon path shape is where not has lang dir nth-child nth-last-child nth-of-type nth-last-of-type selector style

`url()` takes `#id` or an embedded bitmap. `attr()` takes one attribute name, without a type or a fallback.

At-rules: `@media`, `@supports`, `@container`, `@layer`, `@scope`, `@starting-style`, `@keyframes`, `@counter-style`, `@property`, `@page`, and the margins of a printed page inside `@page`, such as `@top-left`.
