/**
 * The Markdown of condash, for the app and for the command line. It writes raw
 * HTML as text. Heavy: load it on demand.
 */
import highlight from 'highlight.js/lib/common';
import MarkdownIt from 'markdown-it';
import taskLists from 'markdown-it-task-lists';
import { headingIds } from './heading-ids';

export { highlight };

const SLUG_CHARACTER = /[A-Za-z0-9_-]/;

/** A renderer of its own for each caller, which may change its rules. */
export function createMarkdown(): MarkdownIt {
  const md = new MarkdownIt({
    html: false,
    linkify: true,
    breaks: false,
    highlight: (str, lang) => {
      if (lang && highlight.getLanguage(lang)) {
        try {
          return highlight.highlight(str, { language: lang, ignoreIllegals: true }).value;
        } catch {
          /* fall through */
        }
      }
      return '';
    },
  })
    .use(headingIds)
    .use(taskLists, { enabled: false })
    .use(wikilinks);

  const defaultFence = md.renderer.rules.fence!;
  md.renderer.rules.fence = (tokens, idx, options, env, slf) => {
    const token = tokens[idx];
    if (isMermaidFence(token)) {
      const content = md.utils.escapeHtml(token.content);
      return `<pre class="mermaid">${content}</pre>\n`;
    }
    return defaultFence(tokens, idx, options, env, slf);
  };

  return md;
}

/** Whether a fence holds a Mermaid diagram. */
export function isMermaidFence(fence: { info: string }): boolean {
  return fence.info.trim().toLowerCase() === 'mermaid';
}

/**
 * Make links of the addresses with a scheme and of e-mail addresses only: by
 * default, a file name such as `README.md` becomes a link to a web site.
 */
export function linkAddressesOnly(md: MarkdownIt): void {
  md.linkify.set({ fuzzyLink: false }).add('//', null);
}

/**
 * markdown-it inline rule. Matches [[slug]] (slug = letters / digits / _ / -)
 * and emits an `<a class="wikilink" data-slug="…">[[slug]]</a>` link.
 */
function wikilinks(md: MarkdownIt): void {
  md.inline.ruler.before('emphasis', 'wikilink', (state, silent) => {
    const start = state.pos;
    if (state.src.charCodeAt(start) !== 0x5b) return false; // '['
    if (state.src.charCodeAt(start + 1) !== 0x5b) return false;

    let pos = start + 2;
    while (pos < state.posMax) {
      const ch = state.src[pos];
      if (ch === ']' && state.src[pos + 1] === ']') break;
      if (!SLUG_CHARACTER.test(ch)) return false;
      pos++;
    }
    if (pos >= state.posMax) return false;

    const slug = state.src.slice(start + 2, pos);
    if (slug.length === 0) return false;

    if (!silent) {
      const open = state.push('link_open', 'a', 1);
      open.attrs = [
        ['class', 'wikilink'],
        ['data-slug', slug],
        ['href', '#'],
      ];
      const text = state.push('text', '', 0);
      text.content = `[[${slug}]]`;
      state.push('link_close', 'a', -1);
    }

    state.pos = pos + 2;
    return true;
  });
}
