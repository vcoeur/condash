/** Pages made from Markdown and from plain text, in the look of the HTML notes. */
import type MarkdownIt from 'markdown-it';
import { parse as parseYaml } from 'yaml';
import { createMarkdown, linkAddressesOnly } from '../../markdown-engine';
import { escapeHtml } from './html';

const FRONT_MATTER = /^\ufeff?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

export const FRONT_MATTER_LEFT_OUT = 'front matter left out';

let markdown: MarkdownIt | null = null;

function getMarkdown(): MarkdownIt {
  if (!markdown) {
    markdown = createMarkdown();
    linkAddressesOnly(markdown);
    // The box in which a wide table scrolls, as pageFromSource adds it.
    markdown.renderer.rules.table_open = () => '<div class="table-box"><table>\n';
    markdown.renderer.rules.table_close = () => '</table></div>\n';
  }
  return markdown;
}

interface MarkdownPage {
  /** Text of the first main heading. */
  title: string | null;
  markup: string;
  hasDiagrams: boolean;
  /** What the reader of the page will miss. */
  warnings: string[];
}

/** Raw HTML in the source is written as text: the page needs no cleaning of its own. */
export function pageFromMarkdown(source: string): MarkdownPage {
  const engine = getMarkdown();
  const environment = {};
  const frontMatterLength = lengthOfFrontMatter(source);
  const tokens = engine.parse(source.slice(frontMatterLength), environment);
  const heading = tokens.findIndex(({ type, tag }) => type === 'heading_open' && tag === 'h1');
  const title = (tokens[heading + 1]?.children ?? [])
    .map(({ type, content }) => (type === 'softbreak' ? ' ' : type === 'image' ? '' : content))
    .join('')
    .trim();
  return {
    title: (heading >= 0 && title) || null,
    markup: `<div class="html-note">${engine.renderer.render(tokens, engine.options, environment)}</div>`,
    hasDiagrams: tokens.some(
      ({ type, info }) => type === 'fence' && info.trim().toLowerCase() === 'mermaid',
    ),
    warnings: frontMatterLength > 0 ? [FRONT_MATTER_LEFT_OUT] : [],
  };
}

/** The title in the front matter of an MDX note. */
export function frontMatterTitle(source: string): string | null {
  const title = readFrontMatter(source)?.fields.title;
  return typeof title === 'string' && title !== '' ? title : null;
}

/** Text can read as YAML, but front matter has no blank line and no line that starts with `#`. */
function lengthOfFrontMatter(source: string): number {
  const block = readFrontMatter(source);
  if (!block || block.text.split(/\r?\n/).some((line) => /^\s*(?:#|$)/.test(line))) return 0;
  return block.length;
}

/** Null when what is between the two lines is text: a note may start with a rule. */
function readFrontMatter(
  source: string,
): { fields: Record<string, unknown>; text: string; length: number } | null {
  const block = FRONT_MATTER.exec(source);
  if (!block) return null;
  const text = block[1] ?? '';
  try {
    const fields = parseYaml(text, { logLevel: 'error', uniqueKeys: false }) as unknown;
    if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) return null;
    return { fields: fields as Record<string, unknown>, text, length: block[0].length };
  } catch {
    return null;
  }
}

/** The source of a note that cannot be drawn. */
export function pageFromText(source: string): string {
  // HTML ignores the first line break in a <pre>.
  return `<div class="html-note"><pre>\n${escapeHtml(source)}</pre></div>`;
}
