import {
  NOTE_CLASSES,
  NOTE_CODE_LANGUAGE_PREFIX,
  NOTE_CSS_AT_RULES,
  NOTE_CSS_FUNCTIONS,
  NOTE_CSS_VARIABLES,
  NOTE_HTML_ELEMENTS,
  NOTE_META_NAME,
  NOTE_SVG_ELEMENTS,
  type NoteClass,
  type NoteNamespace,
} from './vocabulary';

/** At-rules for one margin of a printed page: too many to list for what they are worth. */
const PAGE_MARGIN = /^(?:top|bottom|left|right)-/;

/** The Markdown reference printed by `condash notes classes`. */
export function renderClassesDoc(): string {
  return `# HTML note reference

Generated from the condash note vocabulary (\`condash notes classes\`) — do not hand-edit.
\`condash notes check <path>\` reads the same lists.

## Head

\`\`\`html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="${NOTE_META_NAME}" content="design">
<title>Title of the note</title>
\`\`\`

Before the \`charset\` line, only \`<!doctype html>\`, \`<html>\` and \`<head>\` may come.

## Shared classes

${classTable('html')}

A code block names its language: \`<pre><code class="${NOTE_CODE_LANGUAGE_PREFIX}ts">\`.

## Diagram classes

For shapes and text inside an inline \`<svg>\`.

${classTable('svg')}

## Variables

For the note's own \`<style>\` and \`style\` attributes. They follow the light and dark theme.

${variableTable()}

## Questions

Radio buttons take one answer, checkboxes several, a \`<textarea>\` free text.
Radio buttons repeat the name of the question.

\`\`\`html
<fieldset class="question" name="where">
  <legend>Where should it go?</legend>
  <label><input type="radio" name="where" value="left"> Left</label>
  <label><input type="radio" name="where" value="right"> Right</label>
</fieldset>

<fieldset class="question" name="comments">
  <legend>Comments</legend>
  <textarea rows="4"></textarea>
</fieldset>
\`\`\`

## Rules

- No scripts, event handlers, frames or forms.
- Images are files next to the note, or embedded bitmaps. Nothing is loaded from the web; ordinary links to it are fine.
- A \`<style>\` may add rules for this note, with \`var(--wf-…)\` colours. It goes outside any SVG and loads no file.
- An SVG \`<use>\` points at an \`#id\` of the note that is not and does not hold another \`<use>\`.

## Allowed elements

HTML: ${NOTE_HTML_ELEMENTS.join(' ')}

SVG: ${NOTE_SVG_ELEMENTS.join(' ')}

## Allowed CSS

In a \`<style>\`, a \`style\` attribute and SVG attributes such as \`fill\`. Every property is
allowed; any function or at-rule outside these lists is an error.

Functions: ${NOTE_CSS_FUNCTIONS.join(' ')}

\`url()\` takes \`#id\` or an embedded bitmap. \`attr()\` takes one attribute name, without a type or a fallback.

At-rules: ${codeList(NOTE_CSS_AT_RULES.filter((name) => !PAGE_MARGIN.test(name)).map((name) => `@${name}`))}, and the margins of a printed page inside \`@page\`, such as \`@top-left\`.
`;
}

function classTable(namespace: NoteNamespace): string {
  const rows = NOTE_CLASSES.filter((entry) => entry.namespace === namespace).map(
    (entry) => `| \`${fullName(entry)}\` | ${appliesTo(entry)} | ${entry.description} |`,
  );
  return ['| Class | On | What it does |', '| --- | --- | --- |', ...rows].join('\n');
}

function variableTable(): string {
  const rows = Object.entries(NOTE_CSS_VARIABLES).map(
    ([name, description]) => `| \`${name}\` | ${description} |`,
  );
  return ['| Variable | For |', '| --- | --- |', ...rows].join('\n');
}

function fullName({ name, variantOf }: NoteClass): string {
  return variantOf ? `${variantOf} ${name}` : name;
}

function appliesTo({ elements, variantOf }: NoteClass): string {
  if (elements) return elementList(elements);
  return variantOf ? `\`${variantOf}\`` : 'any element';
}

function elementList(elements: readonly string[]): string {
  return codeList(elements.map((element) => `<${element}>`));
}

function codeList(items: readonly string[]): string {
  return items.map((item) => `\`${item}\``).join(', ');
}
