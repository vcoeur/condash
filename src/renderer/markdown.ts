import type MarkdownIt from 'markdown-it';

// markdown-it + highlight.js are the single biggest non-terminal weight in the
// eager renderer bundle (~237 KB / 16 % of the boot chunk). They're only needed
// once the user opens a note / help / html modal, so the engine — the configured
// MarkdownIt instance plus highlight.js/lib/common — is built lazily on first
// render and cached. `renderMarkdown` / `highlightCode` are therefore async; the
// modals already read their content asynchronously, so they await the engine the
// same way. mermaid is loaded lazily too (see `getMermaid`).
type MarkdownEngine = {
  md: MarkdownIt;
  highlight: typeof import('highlight.js/lib/common').default;
};

/** Stands under the source of a Mermaid diagram that an outside document holds. */
export const DIAGRAM_NOT_DRAWN = 'Diagram not drawn: this document is outside the conception.';

let enginePromise: Promise<MarkdownEngine> | null = null;
let exportEnginePromise: Promise<MarkdownEngine> | null = null;

async function getEngine(linksAddressesOnly = false): Promise<MarkdownEngine> {
  if (linksAddressesOnly) return (exportEnginePromise ??= buildEngine(true));
  return (enginePromise ??= buildEngine(false));
}

async function buildEngine(linksAddressesOnly: boolean): Promise<MarkdownEngine> {
  const { createMarkdown, highlight, isMermaidFence, linkAddressesOnly } =
    await import('@shared/markdown-engine');
  const md = createMarkdown();
  if (linksAddressesOnly) linkAddressesOnly(md);

  // Rewrite relative `<img src>` to a `condash-file:///abs-path` URL so the
  // custom protocol handler in main/index.ts can serve it. Without this, the
  // renderer's CSP + Chromium's cross-origin file:// policy silently drops the
  // image and falls back to alt text — see issue #85.
  const defaultImage = md.renderer.rules.image!;
  md.renderer.rules.image = (tokens, idx, options, env, slf) => {
    const token = tokens[idx];
    const { baseDir, isOutside } = env as RenderMarkdownOptions;
    // The app is a `file:` page, so an absolute path would load without the scheme below.
    if (isOutside && !/^data:/i.test(token.attrGet('src') ?? '')) {
      return `<em>[image not shown: ${md.utils.escapeHtml(token.content)}]</em>`;
    }
    if (baseDir) {
      const srcIdx = token.attrIndex('src');
      if (srcIdx >= 0 && token.attrs) {
        const src = token.attrs[srcIdx][1];
        if (isRelativeAssetPath(src)) {
          token.attrs[srcIdx][1] = relativeToCondashFile(baseDir, src);
        }
      }
    }
    return defaultImage(tokens, idx, options, env, slf);
  };

  const defaultFence = md.renderer.rules.fence!;
  md.renderer.rules.fence = (tokens, idx, options, env, slf) => {
    const { isOutside } = env as RenderMarkdownOptions;
    if (!isOutside || !isMermaidFence(tokens[idx])) {
      return defaultFence(tokens, idx, options, env, slf);
    }
    const source = md.utils.escapeHtml(tokens[idx].content);
    return `<pre><code>${source}</code></pre>\n<p><em>${DIAGRAM_NOT_DRAWN}</em></p>\n`;
  };

  return { md, highlight };
}

function isRelativeAssetPath(src: string): boolean {
  if (!src) return false;
  // Skip URLs with a scheme, protocol-relative URLs, root-anchored paths,
  // and inline data:/blob: payloads. Everything else is a relative path
  // we should resolve against the note's directory.
  if (/^[a-z][a-z0-9+\-.]*:/i.test(src)) return false;
  if (src.startsWith('//')) return false;
  if (src.startsWith('/')) return false;
  if (src.startsWith('#')) return false;
  return true;
}

function relativeToCondashFile(baseDir: string, src: string): string {
  // baseDir is the absolute path to the note's directory. We posix-join the
  // relative src against it (paths crossing the IPC boundary are normalised
  // to forward-slash form already), URI-encode each segment, and emit a
  // `condash-file:///<abs>` URL. The triple-slash means "no host" so the
  // pathname carries the full absolute path.
  const segments = src.split('/').filter((s) => s !== '' && s !== '.');
  const baseSegments = baseDir.replace(/\\/g, '/').split('/').filter(Boolean);
  for (const seg of segments) {
    if (seg === '..') baseSegments.pop();
    else baseSegments.push(seg);
  }
  return pathToCondashFileUrl(baseSegments.join('/'));
}

/** Build a `condash-file:///<abs>` URL for an absolute path (posix or native).
 *  Each path segment is URI-encoded; the triple slash means "no host" so the
 *  pathname carries the full absolute path. The custom protocol handler in
 *  main/index.ts serves it from inside the conception tree. Shared by the
 *  relative-image rewriter above and the HTML preview modal. Pure — kept out of
 *  the lazy engine so the image/html modals can import it without pulling
 *  markdown-it. */
export function pathToCondashFileUrl(absPath: string): string {
  const encoded = absPath
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `condash-file:///${encoded}`;
}

export interface RenderMarkdownOptions {
  /** Absolute path of the directory the markdown lives in. When set, relative
   *  image srcs are rewritten to `condash-file://` so images outside the
   *  renderer's origin can load. Wikilinks/markdown links are unaffected. */
  baseDir?: string;
  /** The text is from outside the conception, and loads no image file: each image is
   *  named, unless the text holds it (`data:`), and each Mermaid diagram stays as its
   *  source, since Mermaid loads the images of a diagram while it draws. */
  isOutside?: boolean;
  /** Leave file names such as `README.md` as text, for a file that leaves the app. */
  linksAddressesOnly?: boolean;
}

/** Render markdown to HTML. Async: the markdown-it + highlight.js engine is
 *  lazy-loaded and cached on first call (kept out of the boot chunk). */
export async function renderMarkdown(
  input: string,
  options: RenderMarkdownOptions = {},
): Promise<string> {
  const { md } = await getEngine(options.linksAddressesOnly);
  const { baseDir, isOutside } = options;
  return md.render(input, { baseDir, isOutside });
}

// Above this size highlighting a single file is dropped to escaped plain text:
// hljs runs synchronously, and tokenising a multi-hundred-KB file blows the
// 16 ms interaction-to-paint budget. The text stays readable, just uncoloured.
const MAX_HIGHLIGHT_BYTES = 200_000;

/** Map a file path's extension to a highlight.js language id. Anything not
 *  listed (or not bundled in `highlight.js/lib/common`) falls back to escaped
 *  plain text in `highlightCode`. */
function hljsLangForPath(path: string): string | undefined {
  const lower = path.toLowerCase();
  const dot = lower.lastIndexOf('.');
  if (dot < 0) return undefined;
  return HLJS_LANG_BY_EXT[lower.slice(dot)];
}

/**
 * Render a non-markdown text/code file as a syntax-highlighted `<pre><code>`
 * block. Language is inferred from the extension; unknown or unbundled
 * languages (and over-large files) degrade to escaped plain text. The `.hljs`
 * classes are themed by `code-theme.css`, the same palette the markdown fenced
 * code blocks use. Used by the note modal's read-only view and the HTML modal's
 * "Source" tab. Async for the same lazy-engine reason as `renderMarkdown`.
 */
export async function highlightCode(text: string, path: string): Promise<string> {
  const { md, highlight } = await getEngine();
  if (text.length > MAX_HIGHLIGHT_BYTES) {
    return `<pre class="hljs"><code>${md.utils.escapeHtml(text)}</code></pre>`;
  }
  const lang = hljsLangForPath(path);
  if (lang && highlight.getLanguage(lang)) {
    try {
      const { value } = highlight.highlight(text, { language: lang, ignoreIllegals: true });
      return `<pre class="hljs"><code>${value}</code></pre>`;
    } catch {
      /* fall through to plain text */
    }
  }
  return `<pre class="hljs"><code>${md.utils.escapeHtml(text)}</code></pre>`;
}

/**
 * Highlight a snippet by explicit language id (plan blocks carry `language`
 * rather than a path). Unknown/unbundled languages degrade to escaped text.
 */
export async function highlightSnippet(text: string, language?: string): Promise<string> {
  const { md, highlight } = await getEngine();
  if (language && highlight.getLanguage(language) && text.length <= MAX_HIGHLIGHT_BYTES) {
    try {
      return highlight.highlight(text, { language, ignoreIllegals: true }).value;
    } catch {
      /* fall through to plain text */
    }
  }
  return md.utils.escapeHtml(text);
}

/**
 * Highlight code line by line, returning one HTML string per line. Used by
 * the plan viewer's diff / annotated-code blocks, whose line-anchored
 * annotations need each line addressable. Per-line tokenising loses state
 * that spans lines (an unterminated block comment re-tokenises per line) —
 * an accepted trade-off for anchorable lines.
 */
export async function highlightLines(
  lines: readonly string[],
  language?: string,
): Promise<string[]> {
  const { md, highlight } = await getEngine();
  const canHighlight = Boolean(language && highlight.getLanguage(language));
  return lines.map((line) => {
    if (canHighlight) {
      try {
        return highlight.highlight(line, { language: language!, ignoreIllegals: true }).value;
      } catch {
        /* fall through per line */
      }
    }
    return md.utils.escapeHtml(line);
  });
}

const HLJS_LANG_BY_EXT: Record<string, string> = {
  '.js': 'javascript',
  '.cjs': 'javascript',
  '.mjs': 'javascript',
  '.jsx': 'javascript',
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.json': 'json',
  '.css': 'css',
  '.scss': 'scss',
  '.sass': 'scss',
  '.less': 'less',
  '.html': 'xml',
  '.htm': 'xml',
  '.xml': 'xml',
  '.svg': 'xml',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.toml': 'ini',
  '.ini': 'ini',
  '.env': 'ini',
  '.py': 'python',
  '.rb': 'ruby',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.hpp': 'cpp',
  '.cc': 'cpp',
  '.hh': 'cpp',
  '.sh': 'bash',
  '.bash': 'bash',
  '.zsh': 'bash',
  '.sql': 'sql',
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.mdx': 'markdown',
};

type Mermaid = typeof import('mermaid').default;

let mermaidPromise: Promise<Mermaid> | null = null;

// Monotonic, DOM-safe id for each mermaid.render target (see runMermaidIn).
let mermaidRenderSeq = 0;

/** Reads the resolved dark/light kind rather than the preset id, so every dark
 *  theme gets the dark mermaid palette. `use-theme.ts` stamps `data-theme-kind`
 *  on `<html>` once the renderer hydrates; the OS-preference fallback covers the
 *  pre-hydration window only.
 *
 *  It does **not** cover the note-PDF export: that document renders no mermaid
 *  of its own (the hidden print window runs no scripts), so the diagrams reach
 *  it as SVG already rendered here in the live renderer. What keeps those light
 *  is the explicit `theme: 'default'` override in `renderMarkdownForExport`
 *  below — not this function. Do not drop that override as redundant. */
function activeMermaidTheme(): 'default' | 'dark' {
  const kind = document.documentElement.dataset.themeKind;
  if (kind === 'dark') return 'dark';
  if (kind === 'light') return 'default';
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'default';
}

/** Settings that a diagram may not change for itself: Mermaid's own list, then
 *  its label filter and the settings that hold free CSS. */
const DIAGRAM_SECURE_KEYS = [
  ...['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering'],
  ...['maxEdges', 'dompurifyConfig', 'themeCSS', 'fontFamily', 'altFontFamily'],
];

async function configureMermaid(mermaid: Mermaid, theme: 'default' | 'dark'): Promise<void> {
  const { DIAGRAM_LABEL_CONFIG } = await import('./clean-diagram');
  mermaid.initialize({
    startOnLoad: false,
    theme,
    securityLevel: 'strict',
    dompurifyConfig: DIAGRAM_LABEL_CONFIG,
    secure: DIAGRAM_SECURE_KEYS,
  });
}

async function getMermaid(): Promise<Mermaid> {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid').then(async ({ default: mermaid }) => {
      await configureMermaid(mermaid, activeMermaidTheme());
      return mermaid;
    });
  }
  return mermaidPromise;
}

/**
 * Drop the cached Mermaid instance so the next runMermaidIn re-initialises with
 * the current theme. Newly rendered diagrams pick up the theme; existing rendered
 * SVGs keep their colours until the next render. Pure (no markdown-it / hljs
 * dependency) so `use-theme` can import it without pulling the markdown engine.
 */
export function resetMermaidTheme(): void {
  mermaidPromise = null;
}

/**
 * Draw every `pre.mermaid` under `container` that is not drawn yet.
 *
 * @param isContained The container is in a shadow root of its own, inside a box
 *   with `contain`: a diagram there cannot reach the app.
 */
export async function runMermaidIn(container: HTMLElement, isContained = false): Promise<void> {
  const blocks = container.querySelectorAll<HTMLElement>('pre.mermaid');
  if (blocks.length === 0) return;

  const mermaid = await getMermaid();
  await renderMermaidBlocks(container, mermaid, isContained);
}

/**
 * Render markdown into a print-ready HTML body for PDF export. A fresh render
 * (so view-mode DOM state like find-bar highlights never leaks in) with
 * mermaid diagrams forced to the light theme — a dark-themed SVG would be
 * unreadable on a white page. The shared mermaid singleton is re-initialised
 * back to the live app theme afterwards.
 */
export async function renderMarkdownForExport(
  input: string,
  options: RenderMarkdownOptions = {},
): Promise<string> {
  const html = await renderMarkdown(input, options);
  const container = document.createElement('div');
  container.innerHTML = html;
  await renderMermaidForExportIn(container);
  return container.innerHTML;
}

/**
 * Render every unprocessed `pre.mermaid` under `container` with the light
 * theme, for a document that is about to be printed. Shared by the markdown
 * note export (fresh render) and the visual-note export (a clone of the live
 * document whose mermaid blocks were reset to their source). An exported HTML
 * note asks for a dark drawing too. The shared singleton is re-initialised back
 * to the live app theme afterwards.
 */
export async function renderMermaidForExportIn(
  container: HTMLElement,
  theme: 'default' | 'dark' = 'default',
): Promise<void> {
  resetMermaidBlocksIn(container);
  if (!container.querySelector('pre.mermaid')) return;
  const mermaid = await getMermaid();
  await configureMermaid(mermaid, theme);
  try {
    // Straight into the block: a shadow root would not be in the printed markup.
    await renderMermaidBlocks(container, mermaid, true);
  } finally {
    await configureMermaid(mermaid, activeMermaidTheme());
  }
}

/** Put every already-rendered mermaid block under `container` back to its
 *  source so the next render pass (with a different theme) re-draws it. No-op
 *  for blocks never rendered, or rendered before the source was stashed. */
export function resetMermaidBlocksIn(container: HTMLElement): void {
  for (const block of container.querySelectorAll<HTMLElement>('pre.mermaid[data-processed]')) {
    const source = block.dataset.mermaidSource;
    if (source === undefined) continue;
    block.textContent = source;
    delete block.dataset.processed;
  }
}

/** The rules of the app that a drawing needs in its shadow root: `*` from
 *  `styles.css`, and code in a label as `.md-rendered pre code` shows it. */
const DRAWING_CSS = `
  * { box-sizing: border-box }
  :host-context(.md-rendered) code { font-family: var(--font-mono); font-size: 0.92em }
`;

/**
 * Give a block a shadow root to draw in. A diagram brings CSS that can select
 * what is around it, the app included: from in there it reaches no further than
 * the block, whose `contain` (`note-modal.css`) then keeps the drawing inside.
 */
function addShadowRoot(block: HTMLElement): HTMLElement {
  // Inline, so that the block lays the drawing out as if it were its own.
  const host = document.createElement('span');
  const drawing = document.createElement('span');
  const style = document.createElement('style');
  style.textContent = DRAWING_CSS;
  host.attachShadow({ mode: 'open' }).append(style, drawing);
  block.replaceChildren(host);
  return drawing;
}

async function renderMermaidBlocks(
  container: HTMLElement,
  mermaid: Mermaid,
  isContained: boolean,
): Promise<void> {
  const { cleanDiagram, removeCostlyCopies } = await import('./clean-diagram');
  const blocks = container.querySelectorAll<HTMLElement>('pre.mermaid');
  for (const block of blocks) {
    // This effect re-runs on every html()/theme change; once a block has been
    // turned into an SVG, skip it so we don't re-parse rendered output as source.
    if (block.dataset.processed) continue;
    const source = block.textContent ?? '';
    if (!source.trim()) continue;
    const id = `condash-mermaid-${(mermaidRenderSeq += 1)}`;
    // Mermaid draws on the page first, where the diagram's CSS already applies.
    const drawingArea = document.createElement('div');
    drawingArea.className = 'mermaid-drawing-area';
    document.body.append(drawingArea);
    try {
      // Render via mermaid.render, not mermaid.run. run() measures each node
      // label inside `block` with getBoundingClientRect (screen space); the note
      // and help modals mount mermaid while their `modal-in` scale() animation is
      // live, so every node box is sized to the transformed (shrunken) text and
      // then clips once the animation settles to scale(1). render() measures in the
      // drawing area on the untransformed <body>, so box widths are correct
      // regardless of any ancestor transform. See issue #319.
      const { svg, bindFunctions } = await mermaid.render(id, source, drawingArea);
      // The source is gone from the DOM once the SVG replaces it; keep it on
      // the element so an export can reset the block and re-render it light
      // (`resetMermaidBlocksIn`).
      block.dataset.mermaidSource = source;
      const drawing = isContained ? block : addShadowRoot(block);
      drawing.replaceChildren(cleanDiagram(svg));
      // A `<use>` of the note around it may point at something just drawn, but
      // not into a shadow root.
      removeCostlyCopies(isContained ? container : drawing);
      block.dataset.processed = 'true';
      bindFunctions?.(drawing);
    } catch (err) {
      console.error('[mermaid]', err);
    } finally {
      drawingArea.remove();
    }
  }
}
