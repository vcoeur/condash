import {
  NOTE_CLASSES,
  NOTE_CODE_LANGUAGE_PREFIX,
  NOTE_HTML_ELEMENTS,
  NOTE_META_NAME,
  NOTE_SVG_ELEMENTS,
  type NoteClass,
  type NoteNamespace,
} from './vocabulary';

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

## Shared classes

${classTable('html')}

A code block names its language: \`<pre><code class="${NOTE_CODE_LANGUAGE_PREFIX}ts">\`.

## Diagram classes

For shapes and text inside an inline \`<svg>\`.

${classTable('svg')}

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
- A \`<style>\` may add rules for this note, with \`var(--wf-…)\` colours. It goes outside any SVG, loads no file and has no \`@import\`.

## Allowed elements

HTML: ${elementList(NOTE_HTML_ELEMENTS)}.

SVG: ${elementList(NOTE_SVG_ELEMENTS)}.
`;
}

function classTable(namespace: NoteNamespace): string {
  const rows = NOTE_CLASSES.filter((entry) => entry.namespace === namespace).map(
    (entry) => `| \`${fullName(entry)}\` | ${appliesTo(entry)} | ${entry.description} |`,
  );
  return ['| Class | On | What it does |', '| --- | --- | --- |', ...rows].join('\n');
}

function fullName({ name, variantOf }: NoteClass): string {
  return variantOf ? `${variantOf} ${name}` : name;
}

function appliesTo({ elements, variantOf }: NoteClass): string {
  if (elements) return elementList(elements);
  return variantOf ? `\`${variantOf}\`` : 'any element';
}

function elementList(elements: readonly string[]): string {
  return elements.map((element) => `\`<${element}>\``).join(', ');
}
