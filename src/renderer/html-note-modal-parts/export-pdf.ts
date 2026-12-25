import { wrapPrintDocument } from '../note-modal-parts/export-pdf';
import appCss from '../styles.css?inline';
import { drawDiagramsForPrint } from './diagrams';
import tokensCss from './note-tokens.css?inline';
import type { OpenedNote } from './open-note';
import printCss from './print.css?inline';

/**
 * The document printed for a note, with the answers as they stand on screen.
 * It keeps the note in a shadow root, so its rules reach no more than in the app.
 */
export async function buildNotePrintDocument(note: OpenedNote, title: string): Promise<string> {
  const page = note.page.cloneNode(true) as HTMLElement;
  copyAnswers(note.page, page);
  await drawDiagramsForPrint(page);
  const content = [...note.styles, page].map((element) => element.outerHTML).join('');
  return wrapPrintDocument({
    title,
    styles: [lightAppTokens(), tokensCss, printCss].join('\n'),
    body: `<div class="html-note-tokens"><template shadowrootmode="open">${content}</template></div>`,
  });
}

/** What the reader chose or typed is not in the markup, which is all that prints. */
function copyAnswers(from: HTMLElement, to: HTMLElement): void {
  const copies = to.querySelectorAll('input, textarea');
  from.querySelectorAll('input, textarea').forEach((control, index) => {
    if (control instanceof HTMLInputElement) {
      copies[index].toggleAttribute('checked', control.checked);
    } else {
      copies[index].textContent = (control as HTMLTextAreaElement).value;
    }
  });
}

/** The first `:root` rule of the app's stylesheet, which holds the light theme. */
function lightAppTokens(): string {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(appCss);
  const root = [...sheet.cssRules].find(
    (rule) => rule instanceof CSSStyleRule && rule.selectorText === ':root',
  );
  if (!root) throw new Error('the colours of the app were not found');
  return root.cssText;
}
