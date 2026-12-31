import { describe, expect, it, vi } from 'vitest';
import type { IBufferCell, IBufferLine, ILink, Terminal } from '@xterm/xterm';
import type { TerminalLink } from '@shared/types';
import { createTerminalPathLinkProvider } from './terminal-path-links';

interface FakeCellData {
  chars: string;
  width: number;
}

class FakeCell {
  constructor(private readonly data: FakeCellData) {}
  getChars(): string {
    return this.data.chars;
  }
  getWidth(): number {
    return this.data.width;
  }
}

class FakeLine implements IBufferLine {
  readonly isWrapped: boolean;
  constructor(
    private readonly cells: FakeCellData[],
    isWrapped: boolean = false,
  ) {
    this.isWrapped = isWrapped;
  }
  get length(): number {
    return this.cells.length;
  }
  getCell(x: number): IBufferCell | undefined {
    const data = this.cells[x];
    if (!data) return undefined;
    return new FakeCell(data) as unknown as IBufferCell;
  }
  translateToString(_trimRight?: boolean, _startColumn?: number, _endColumn?: number): string {
    return this.cells.map((cell) => cell.chars || ' ').join('');
  }
}

/** Real buffer cells: blanks are chars='' width=1, a wide char owns its cell
 *  plus a zero-width continuation cell. */
function rowOf(text: string): FakeCellData[] {
  const cells: FakeCellData[] = [];
  for (const character of text) {
    if (isWide(character)) cells.push({ chars: character, width: 2 }, { chars: '', width: 0 });
    else cells.push({ chars: character, width: 1 });
  }
  return cells;
}

function isWide(character: string): boolean {
  const code = character.codePointAt(0) ?? 0;
  return code >= 0x1100 && (code <= 0x115f || (code >= 0x2e80 && code <= 0xa4cf));
}

function makeTerm(rows: { cells: FakeCellData[]; isWrapped?: boolean }[]): Terminal {
  return {
    buffer: {
      active: {
        viewportY: 0,
        getLine: (index: number) =>
          rows[index] ? new FakeLine(rows[index].cells, rows[index].isWrapped) : null,
      },
    },
  } as unknown as Terminal;
}

/** Stands for main: finds these exact strings wherever the text holds them. */
function finding(...targets: Partial<Record<TerminalLink['kind'], string>>[]) {
  return vi.fn(
    async (text: string): Promise<TerminalLink[]> =>
      targets.flatMap((target) =>
        Object.entries(target).flatMap(([kind, printed]) => {
          const start = text.indexOf(printed);
          if (start < 0) return [];
          const link = { start, end: start + printed.length, target: printed };
          return [{ ...link, kind: kind as TerminalLink['kind'] }];
        }),
      ),
  );
}

/** Every promise already able to settle has. */
const settled = () => new Promise((resolve) => setTimeout(resolve));

function setup(rows: Parameters<typeof makeTerm>[0], find: ReturnType<typeof finding>) {
  const hooks = { hover: vi.fn(), leave: vi.fn(), open: vi.fn() };
  let context = '';
  const term = makeTerm(rows);
  const provider = createTerminalPathLinkProvider(term, hooks, find, () => context);
  /** What xterm holds once main has answered. */
  const provide = async (y: number): Promise<ILink[] | undefined> => {
    let links: ILink[] | undefined;
    provider.provideLinks(y, (answer) => (links = answer));
    await settled();
    return links;
  };
  /** What xterm holds at once, before main can answer. */
  const provideNow = (y: number): ILink[] | undefined => {
    const answer = vi.fn();
    provider.provideLinks(y, answer);
    expect(answer).toHaveBeenCalledTimes(1);
    return answer.mock.calls[0][0];
  };
  const print = (y: number, text: string) => (rows[y - 1].cells = rowOf(text));
  return {
    hooks,
    term,
    provider,
    provide,
    provideNow,
    print,
    link: (to: string) => (context = to),
  };
}

describe('terminal plain-text link provider', () => {
  it('gives a found path its cells, and leaves a document click to the capture gate', async () => {
    const find = finding({ document: '/tmp/guide.md' });
    const { hooks, provide } = setup([{ cells: rowOf('Note: /tmp/guide.md') }], find);
    const [link] = (await provide(1))!;
    expect(find).toHaveBeenCalledWith('Note: /tmp/guide.md');
    expect(link.text).toBe('/tmp/guide.md');
    expect(link.range).toEqual({ start: { x: 7, y: 1 }, end: { x: 19, y: 1 } });
    link.hover!({} as MouseEvent, link.text);
    expect(hooks.hover).toHaveBeenCalledWith(
      '/tmp/guide.md',
      link.range,
      true,
      expect.any(Function),
    );
    link.activate({} as MouseEvent, link.text);
    expect(hooks.open).not.toHaveBeenCalled();
    link.leave!({} as MouseEvent, link.text);
    expect(hooks.leave).toHaveBeenCalledTimes(1);
  });

  it('opens any other target from the Linkifier', async () => {
    const find = finding({ path: 'local/shots/' }, { project: '2026-01-02-example' });
    const { hooks, provide } = setup(
      [{ cells: rowOf('(2026-01-02-example), in `local/shots/`') }],
      find,
    );
    const links = (await provide(1))!;
    const click = {} as MouseEvent;
    for (const link of links) link.activate(click, link.text);
    expect(hooks.open.mock.calls).toEqual([
      [click, '2026-01-02-example'],
      [click, 'local/shots/'],
    ]);
    expect(links[0].range).toEqual({ start: { x: 2, y: 1 }, end: { x: 19, y: 1 } });
  });

  it('asks nothing for a missing row or a text with neither a slash nor a date', async () => {
    const find = finding();
    const { provide } = setup([{ cells: rowOf('plain words, 2026-01 only') }], find);
    expect(await provide(1)).toBeUndefined();
    expect(await provide(4)).toBeUndefined();
    expect(find).not.toHaveBeenCalled();
  });

  it('provides nothing when main finds nothing or fails, and recovers', async () => {
    const find = finding({ path: '/tmp/a' });
    const { provide } = setup(
      [{ cells: rowOf('see /tmp/a') }, { cells: rowOf('see /tmp/a') }],
      find,
    );
    find.mockRejectedValueOnce(new Error('gone'));
    expect(await provide(1)).toBeUndefined();
    expect(await provide(1)).toHaveLength(1);
    find.mockResolvedValueOnce([]);
    expect(await provide(2)).toBeUndefined();
  });

  it('joins a wrapped path and yields the same full range from any covered row', async () => {
    const { provide } = setup(
      [{ cells: rowOf('/tmp/very/long/') }, { cells: rowOf('path/guide.md'), isWrapped: true }],
      finding({ document: '/tmp/very/long/path/guide.md' }),
    );
    const fromFirst = (await provide(1))!;
    const fromSecond = (await provide(2))!;
    expect(fromFirst[0].text).toBe('/tmp/very/long/path/guide.md');
    expect(fromFirst[0].range).toEqual({ start: { x: 1, y: 1 }, end: { x: 13, y: 2 } });
    expect(fromSecond[0].range).toEqual(fromFirst[0].range);
  });

  it('reads a path to its end below a long run of text', async () => {
    const above = Array.from({ length: 30 }, (_, index) => ({
      cells: rowOf('x'.repeat(100)),
      isWrapped: index > 0,
    }));
    const { provide } = setup(
      [
        ...above,
        { cells: rowOf('"/tmp/long/'), isWrapped: true },
        { cells: rowOf('a.ts"'), isWrapped: true },
      ],
      finding({ path: '/tmp/long/a.ts' }),
    );
    expect((await provide(31))![0].text).toBe('/tmp/long/a.ts');
  });

  it('maps wide characters so the range covers both cells', async () => {
    const { provide } = setup([{ cells: rowOf('/tmp/筆記') }], finding({ path: '/tmp/筆記' }));
    // '/tmp/' is 5 cells, 筆 occupies columns 6-7, 記 8-9.
    expect((await provide(1))![0].range).toEqual({ start: { x: 1, y: 1 }, end: { x: 9, y: 1 } });
  });

  it('keeps the range right after an emoji, which is two string units', async () => {
    const { provide } = setup(
      [{ cells: [{ chars: '😀', width: 2 }, { chars: '', width: 0 }, ...rowOf(' /tmp/a')] }],
      finding({ path: '/tmp/a' }),
    );
    expect((await provide(1))![0].range).toEqual({ start: { x: 4, y: 1 }, end: { x: 9, y: 1 } });
  });

  it('searches one row at a time and skips the rows the pointer has left', async () => {
    const find = finding({ path: '/tmp/3' });
    let release!: (links: TerminalLink[]) => void;
    find.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const { provider } = setup(
      ['/tmp/1', '/tmp/2', '/tmp/3'].map((text) => ({ cells: rowOf(text) })),
      find,
    );
    const answers = [vi.fn(), vi.fn(), vi.fn()];
    provider.provideLinks(1, answers[0]);
    await vi.waitFor(() => expect(find).toHaveBeenCalledTimes(1));
    provider.provideLinks(2, answers[1]);
    provider.provideLinks(3, answers[2]);
    release([{ start: 0, end: 6, kind: 'path', target: '/tmp/1' }]);
    await vi.waitFor(() => expect(answers[2]).toHaveBeenCalledTimes(2));
    expect(find.mock.calls).toEqual([['/tmp/1'], ['/tmp/3']]);
    // Each was answered on the spot; a late answer would land on another row.
    expect(answers[0].mock.calls).toEqual([[undefined]]);
    expect(answers[1].mock.calls).toEqual([[undefined]]);
  });

  describe('a row repainted before main answers', () => {
    /** Ask about `/tmp/old`, print `text` over it, then let main answer. */
    async function repaintedTo(text: string, find: ReturnType<typeof finding>) {
      let release!: () => void;
      find.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve([{ start: 0, end: 8, kind: 'path', target: '/tmp/old' }]);
          }),
      );
      const { provider, print } = setup([{ cells: rowOf('/tmp/old') }], find);
      const answer = vi.fn<(links: ILink[] | undefined) => void>();
      provider.provideLinks(1, answer);
      await vi.waitFor(() => expect(find).toHaveBeenCalledTimes(1));
      print(1, text);
      release();
      await settled();
      return answer.mock.lastCall![0]?.map(({ text, range }) => [text, range.start.x, range.end.x]);
    }

    it('gets no link when its new text holds no path', async () => {
      const find = finding();
      expect(await repaintedTo('all done', find)).toBeUndefined();
      expect(find).toHaveBeenCalledTimes(1);
    });

    it('gets the link of its new path', async () => {
      const find = finding({ path: '/tmp/new' });
      expect(await repaintedTo('see /tmp/new', find)).toEqual([['/tmp/new', 5, 12]]);
      expect(find.mock.calls).toEqual([['/tmp/old'], ['see /tmp/new']]);
    });

    it('gets its link where the same path has moved, without a new search', async () => {
      const find = finding();
      expect(await repaintedTo('-> /tmp/old', find)).toEqual([['/tmp/old', 4, 11]]);
      expect(find).toHaveBeenCalledTimes(1);
    });

    it('is given up when it changes during every search', async () => {
      const find = finding();
      const { provide, print } = setup([{ cells: rowOf('step/0') }], find);
      let step = 0;
      find.mockImplementation(async () => {
        // Bounds the test itself, should the search never end.
        if (step < 20) print(1, `step/${++step}`);
        return [];
      });
      expect(await provide(1)).toBeUndefined();
      expect(find).toHaveBeenCalledTimes(3);
    });
  });

  describe('a link xterm kept while its row was repainted', () => {
    const click = {} as MouseEvent;

    /** Whether each route would open it: the Linkifier's own, and the capture gate. */
    function opens(link: ILink, hooks: ReturnType<typeof setup>['hooks']) {
      hooks.open.mockClear();
      link.activate(click, link.text);
      link.hover!(click, link.text);
      return { linkifier: hooks.open.mock.calls.length > 0, gate: hooks.hover.mock.lastCall![3]() };
    }
    const both = { linkifier: true, gate: true };
    const neither = { linkifier: false, gate: false };

    it('opens only while its whole word is there', async () => {
      const { hooks, provide, print } = setup(
        [{ cells: rowOf('see /tmp/筆記 1s') }],
        finding({ path: '/tmp/筆記' }),
      );
      const [link] = (await provide(1))!;
      for (const text of [
        'see /tmp/new',
        '/tmp/筆記',
        'see',
        '',
        'see /tmp/筆記/app.ts',
        'see /tmp/筆記, 1s',
        'see../tmp/筆記 1s',
      ]) {
        print(1, text);
        expect(opens(link, hooks), text).toEqual(neither);
      }
      print(1, '--- /tmp/筆記 2s');
      expect(opens(link, hooks)).toEqual(both);
    });

    it('does not open once its word goes on in the next row', async () => {
      // More text above than one window holds, with spaces and without.
      for (const text of ['some words '.repeat(10), 'x'.repeat(100)]) {
        const above = Array.from({ length: 30 }, (_, index) => ({
          cells: rowOf(text),
          isWrapped: index > 0,
        }));
        const rows = [
          ...above,
          { cells: rowOf('see src/main'), isWrapped: true },
          { cells: rowOf(''), isWrapped: true },
        ];
        const { hooks, provide, print } = setup(rows, finding({ path: 'src/main' }));
        const [link] = (await provide(31))!;
        expect(opens(link, hooks)).toEqual(both);
        print(32, '/app.ts');
        expect(opens(link, hooks)).toEqual(neither);
      }
    });

    it('does not open a document whose second row alone was rewritten', async () => {
      const { hooks, provide, print } = setup(
        [{ cells: rowOf('see src/') }, { cells: rowOf('old.md'), isWrapped: true }],
        finding({ document: 'src/old.md' }),
      );
      const [link] = (await provide(2))!;
      expect(opens(link, hooks).gate).toBe(true);
      print(2, 'new.md');
      expect(opens(link, hooks).gate).toBe(false);
    });

    it('is compared over all the rows of a wrapped path', async () => {
      // More text above than one window holds: the link is read from its own row.
      const above = Array.from({ length: 30 }, (_, index) => ({
        cells: rowOf('x'.repeat(100)),
        isWrapped: index > 0,
      }));
      const { hooks, provide, print } = setup(
        [
          ...above,
          { cells: rowOf('see /tmp/long/'), isWrapped: true },
          { cells: rowOf('path/a.ts done'), isWrapped: true },
        ],
        finding({ path: '/tmp/long/path/a.ts' }),
      );
      const [link] = (await provide(32))!;
      link.activate(click, link.text);
      expect(hooks.open.mock.calls).toEqual([[click, '/tmp/long/path/a.ts']]);
      print(32, 'path/b.ts done');
      link.activate(click, link.text);
      expect(hooks.open).toHaveBeenCalledTimes(1);
    });
  });

  it('gives a repainted line its links on the spot, whatever changes beside them', async () => {
    const find = finding({ path: '/tmp/a' });
    const { term, provide, provideNow, print } = setup([{ cells: rowOf('- /tmp/a') }], find);
    expect(provideNow(1)).toBeUndefined();
    expect(await provide(1)).toHaveLength(1);
    find.mockClear();
    print(1, '|  /tmp/a 12s');
    expect(provideNow(1)![0].range).toEqual({ start: { x: 4, y: 1 }, end: { x: 9, y: 1 } });
    // New output moved the same line down the buffer, not on the screen.
    (term.buffer.active as { viewportY: number }).viewportY = -1;
    expect(provideNow(0)).toBeUndefined();
    await settled();
    expect(find).not.toHaveBeenCalled();
  });

  it('gives a row its links on the spot after a visit to the next one', async () => {
    const { provide, provideNow } = setup(
      [{ cells: rowOf('src/a') }, { cells: rowOf('src/b') }],
      finding({ path: 'src/a' }),
    );
    await provide(1);
    expect(provideNow(2)).toBeUndefined();
    expect(provideNow(1)).toHaveLength(1);
  });

  it('answers at once while a search is stuck', () => {
    const find = finding();
    find.mockImplementation(() => new Promise(() => {}));
    const { provideNow } = setup([{ cells: rowOf('/tmp/a https://example.com') }], find);
    expect(provideNow(1)).toBeUndefined();
    expect(provideNow(1)).toBeUndefined();
  });

  it('asks again for another row, other linked projects, and an old answer', async () => {
    const find = finding({ path: 'src/a' });
    const { provide, provideNow, link } = setup(
      [{ cells: rowOf('src/a') }, { cells: rowOf('src/a') }],
      find,
    );
    await provide(1);
    expect(provideNow(2)).toBeUndefined();
    await settled();
    link('2026-01-02-example');
    expect(provideNow(2)).toBeUndefined();
    await settled();
    expect(find).toHaveBeenCalledTimes(3);
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2000);
    try {
      find.mockResolvedValueOnce([]);
      expect(provideNow(2)).toHaveLength(1);
      await settled();
      expect(find).toHaveBeenCalledTimes(4);
      expect(provideNow(2)).toBeUndefined();
    } finally {
      now.mockRestore();
    }
  });
});
