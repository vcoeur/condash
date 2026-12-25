import { describe, expect, it } from 'vitest';
import { attributeValue, isElement, parseNoteSource, walkNodes } from '@shared/html-note/source';
import { isSafeCss, removeCostlyCopies } from './clean-diagram';

/** The part of the DOM that the guard uses, on a tree that no browser draws. */
class FakeElement {
  removed = false;
  constructor(
    readonly localName: string,
    readonly parentElement: FakeElement | null,
    readonly getAttribute: (name: string) => string | null,
    private readonly all: FakeElement[],
  ) {}
  querySelectorAll(): FakeElement[] {
    return this.all;
  }
  querySelector(name: string): FakeElement | null {
    return this.all.find(({ localName }) => localName === name) ?? null;
  }
  remove(): void {
    this.removed = true;
  }
}

/** Addresses of the `<use>` that are left, and how many there were. */
function guard(markup: string): { left: (string | null)[]; count: number } {
  const all: FakeElement[] = [];
  const fakes = new Map<object, FakeElement>();
  const root = new FakeElement('div', null, () => null, all);
  walkNodes(parseNoteSource(markup), (node) => {
    if (!isElement(node)) return;
    const read = (name: string) => attributeValue(node, name.replace(/^xlink:/, ''));
    const parent = fakes.get(node.parentNode ?? node) ?? root;
    const fake = new FakeElement(node.tagName, parent, read, all);
    fakes.set(node, fake);
    all.push(fake);
  });
  removeCostlyCopies(root as unknown as Element);
  const uses = all.filter(({ localName }) => localName === 'use');
  const left = uses.filter(({ removed }) => !removed).map((use) => use.getAttribute('href'));
  return { left, count: uses.length };
}

describe('removeCostlyCopies', () => {
  it('leaves only the copies of plain shapes in a note of nested copies', () => {
    const levels = Array.from(
      { length: 14 },
      (_, level) => `<g id="a${level + 1}">${`<use href="#a${level}"/>`.repeat(4)}</g>`,
    );
    const { left, count } = guard(
      `<svg><defs><g id="a0"><rect/></g>${levels.join('')}</defs><use href="#a14"/></svg>`,
    );
    expect(count).toBe(57);
    expect(left).toEqual(['#a0', '#a0', '#a0', '#a0']);
  });

  it('removes a copy of a part around itself, and one that a repeated id could nest', () => {
    expect(guard('<svg><g id="loop"><use href="#loop"/></g></svg>').left).toEqual([]);
    const repeated =
      '<svg><g id="x"><rect/></g><g id="x"><use href="#y"/></g><use href="#x"/></svg>';
    expect(guard(repeated).left).toEqual(['#y']);
  });

  it('keeps an ordinary note as it is', () => {
    const { left } = guard(
      '<svg><symbol id="i"><path/></symbol><use href="#i"/><use href="#i"/></svg>',
    );
    expect(left).toEqual(['#i', '#i']);
  });
});

describe('isSafeCss', () => {
  it('takes what stays in the document and refuses any other load', () => {
    expect(isSafeCss('fill: url(#grid); filter: drop-shadow(0 0 1px rgba(0, 0, 0, 0.5))')).toBe(
      true,
    );
    expect(isSafeCss('fill: url(http://attacker.invalid/x)')).toBe(false);
    expect(isSafeCss('fill: u\\72l(http://attacker.invalid/x)')).toBe(false);
    expect(isSafeCss('background: image-set("http://attacker.invalid/x" 1x)')).toBe(false);
  });
});
