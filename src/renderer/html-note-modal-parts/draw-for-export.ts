import { removeCostlyCopies } from '../clean-diagram';
import { renderMermaidForExportIn } from '../markdown';
import { inTurn } from './diagrams';

/**
 * Draw each Mermaid block of a page twice, in light and in dark colours. The
 * style of the exported page shows the one for the reader's mode.
 */
export function drawDiagramsForExport(page: HTMLElement): Promise<void> {
  return inTurn(async () => {
    const darkPage = page.cloneNode(true) as HTMLElement;
    const blocks = [...page.querySelectorAll('pre.mermaid')];
    const darkBlocks = [...darkPage.querySelectorAll('pre.mermaid')];
    await renderMermaidForExportIn(page, 'default');
    await renderMermaidForExportIn(darkPage, 'dark');
    blocks.forEach((block, index) => {
      const light = block.querySelector('svg');
      const dark = darkBlocks[index].querySelector('svg');
      if (!light || !dark) return;
      light.classList.add('condash-light-drawing');
      dark.classList.add('condash-dark-drawing');
      for (const drawing of [light, dark]) makeIdsUnique(drawing);
      block.append(dark);
    });
    // A `<use>` of the note may point at something just drawn.
    removeCostlyCopies(page);
  });
}

/** @returns a warning when some diagrams of a drawn page stay as text */
export function warnOfUndrawnDiagrams(page: HTMLElement): string[] {
  const undrawn = [...page.querySelectorAll('pre.mermaid')].filter(
    (block) => !block.querySelector('svg'),
  );
  return undrawn.length > 0
    ? [`${undrawn.length} Mermaid diagram(s) could not be drawn, and are left as text`]
    : [];
}

/** Mermaid gives each drawing an id of its own, but not every part of it. */
function makeIdsUnique(drawing: SVGSVGElement): void {
  const newIds = new Map<string, string>();
  for (const { id } of drawing.querySelectorAll('[id]')) {
    if (!id.startsWith(drawing.id)) newIds.set(id, `${drawing.id}-${id}`);
  }
  if (newIds.size === 0) return;
  const rename = (id: string): string => newIds.get(id) ?? id;
  const renameIn = (text: string, reference: RegExp): string =>
    text.replace(reference, (_, id: string) => `#${rename(id)}`);

  for (const element of [drawing, ...drawing.querySelectorAll('*')]) {
    for (const attribute of element.attributes) {
      const { name, value } = attribute;
      if (name === 'id') attribute.value = rename(value);
      else if (/^aria-(?:labelledby|describedby)$/.test(name)) {
        attribute.value = value.split(' ').map(rename).join(' ');
      } else if (/href$/.test(name) ? value.startsWith('#') : value.includes('url(')) {
        attribute.value = renameIn(value, /#([^\s"')]+)/g);
      }
    }
    if (element.localName === 'style') {
      element.textContent = renameIn(element.textContent ?? '', /#([^\s"'()[\]{}.,:;>+~]+)/g);
    }
  }
}
