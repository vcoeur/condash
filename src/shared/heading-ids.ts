import type MarkdownIt from 'markdown-it';

/**
 * Give each heading the id that links to it use: its text as an address, then
 * `-1`, `-2` and so on when an earlier heading has that id. Existing links depend
 * on these ids: they are those of `markdown-it-anchor`, made in linear time.
 */
export function headingIds(md: MarkdownIt): void {
  md.core.ruler.push('heading_ids', ({ tokens }) => {
    const makeUnique = uniqueIds();
    tokens.forEach((token, position) => {
      if (token.type !== 'heading_open') return;
      const text = (tokens[position + 1].children ?? [])
        .filter(({ type }) => type === 'text' || type === 'code_inline')
        .map(({ content }) => content)
        .join('');
      token.attrSet('id', makeUnique(idFromText(text)));
      token.attrSet('tabindex', '-1');
    });
  });
}

function idFromText(text: string): string {
  return encodeURIComponent(text.trim().toLowerCase().replace(/\s+/g, '-'));
}

function uniqueIds(): (wanted: string) => string {
  // An object and not a Set, as in the plugin: it cannot hold `__proto__`, so that id repeats.
  const taken: Record<string, true> = {};
  /** The first number not tried yet: those before it stay taken. */
  const nextNumbers = new Map<string, number>();
  return (wanted) => {
    let id = wanted;
    let number = nextNumbers.get(wanted) ?? 1;
    while (Object.hasOwn(taken, id)) {
      id = `${wanted}-${number}`;
      number += 1;
    }
    if (id !== wanted) nextNumbers.set(wanted, number);
    taken[id] = true;
    return id;
  };
}
