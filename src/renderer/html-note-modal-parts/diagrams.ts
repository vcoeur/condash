import { renderMermaidForExportIn, resetMermaidBlocksIn, runMermaidIn } from '../markdown';
import { makeDiagramsFocusable } from './diagram-copy';

export { copyDiagram, diagramAt } from './diagram-copy';

/** Mermaid has one engine, and one theme at a time: drawings wait their turn. */
let lastDrawing: Promise<void> = Promise.resolve();

export function inTurn(draw: () => Promise<void>): Promise<void> {
  const drawing = lastDrawing.then(draw);
  lastDrawing = drawing.catch(() => undefined);
  return drawing;
}

/** Draw the Mermaid blocks of a page in the current theme, again if need be, and
 *  let the keyboard reach every diagram that opens in full screen. */
export function drawDiagrams(page: HTMLElement): Promise<void> {
  return inTurn(async () => {
    resetMermaidBlocksIn(page);
    await runMermaidIn(page, true);
    makeDiagramsFocusable(page);
  });
}

/** The same for the blocks not drawn yet: those that an update of the note brought. */
export function drawNewDiagrams(page: HTMLElement): Promise<void> {
  return inTurn(async () => {
    await runMermaidIn(page, true);
    makeDiagramsFocusable(page);
  });
}

/** Draw the Mermaid blocks of a page in light colours, for paper. */
export function drawDiagramsForPrint(page: HTMLElement): Promise<void> {
  return inTurn(() => renderMermaidForExportIn(page));
}
