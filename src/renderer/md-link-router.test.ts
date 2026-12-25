import { describe, expect, it, vi } from 'vitest';
import { resolvePath, routeMarkdownClick } from './md-link-router';

describe('resolvePath', () => {
  const doc = '/conception/knowledge/topics/note.md';

  it('resolves a sibling relative href against the document directory', () => {
    expect(resolvePath(doc, 'other.md')).toBe('/conception/knowledge/topics/other.md');
  });

  it('resolves ./ and nested relative segments', () => {
    expect(resolvePath(doc, './other.md')).toBe('/conception/knowledge/topics/other.md');
    expect(resolvePath(doc, 'sub/deep.md')).toBe('/conception/knowledge/topics/sub/deep.md');
  });

  it('resolves ../ traversal', () => {
    expect(resolvePath(doc, '../index.md')).toBe('/conception/knowledge/index.md');
    expect(resolvePath(doc, '../../projects/x.md')).toBe('/conception/projects/x.md');
  });

  it('clamps traversal past the filesystem root instead of underflowing', () => {
    expect(resolvePath('/a.md', '../../../etc/passwd')).toBe('/etc/passwd');
    expect(resolvePath(doc, '../../../../../../etc/passwd')).toBe('/etc/passwd');
  });

  it('keeps absolute hrefs absolute and normalises them', () => {
    expect(resolvePath(doc, '/x/./y/../z.md')).toBe('/x/z.md');
  });

  it('strips the hash and query portions', () => {
    expect(resolvePath(doc, 'other.md#section')).toBe('/conception/knowledge/topics/other.md');
    expect(resolvePath(doc, 'other.md?raw=1')).toBe('/conception/knowledge/topics/other.md');
    expect(resolvePath(doc, 'other.md?raw=1#x')).toBe('/conception/knowledge/topics/other.md');
  });

  it('decodes percent escapes, and leaves a malformed one as written', () => {
    expect(resolvePath(doc, 'my%20note.md')).toBe('/conception/knowledge/topics/my note.md');
    expect(resolvePath(doc, 'a%23b.md#c')).toBe('/conception/knowledge/topics/a#b.md');
    expect(resolvePath(doc, '100%.md')).toBe('/conception/knowledge/topics/100%.md');
  });

  it('collapses duplicate slashes and . segments', () => {
    expect(resolvePath(doc, 'a//b/./c.md')).toBe('/conception/knowledge/topics/a/b/c.md');
  });
});

describe('routeMarkdownClick', () => {
  /** A click on a link with these attributes; the unit tests have no DOM. */
  function clickOn(attributes: Record<string, string>): MouseEvent {
    const link = {
      classList: { contains: (name: string) => (attributes.class ?? '').split(' ').includes(name) },
      getAttribute: (name: string) => attributes[name] ?? null,
    };
    return {
      composedPath: () => [{ closest: () => link }],
      preventDefault: vi.fn(),
    } as unknown as MouseEvent;
  }
  const doc = { path: '/conception/notes/01-a.md' };

  it('sends an HTML note to its viewer and other HTML to the default handler', () => {
    const onHtmlNote = vi.fn();
    const onOtherFile = vi.fn();
    routeMarkdownClick(clickOn({ href: '02-b.note.html#part' }), doc, { onHtmlNote, onOtherFile });
    routeMarkdownClick(clickOn({ href: 'page.html' }), doc, { onHtmlNote, onOtherFile });
    expect(onHtmlNote.mock.calls).toEqual([['/conception/notes/02-b.note.html', 'part']]);
    expect(onOtherFile.mock.calls).toEqual([['/conception/notes/page.html']]);
  });

  it('follows the older link attribute of SVG', () => {
    const onMarkdown = vi.fn();
    routeMarkdownClick(clickOn({ 'xlink:href': '02-b.md' }), doc, { onMarkdown });
    expect(onMarkdown).toHaveBeenCalledWith('/conception/notes/02-b.md');
  });

  it('reads a wikilink as a plain link where there are no wikilinks', () => {
    const onMarkdown = vi.fn();
    const click = clickOn({ class: 'wikilink', 'data-slug': 'other', href: '02-b.md' });
    routeMarkdownClick(click, doc, { onMarkdown });
    expect(onMarkdown).toHaveBeenCalledWith('/conception/notes/02-b.md');
  });
});
