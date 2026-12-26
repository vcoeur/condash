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
  const lines = rows.map(({ cells, isWrapped }) => new FakeLine(cells, isWrapped ?? false));
  return {
    buffer: {
      active: {
        getLine: (index: number) => lines[index] ?? null,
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

function setup(rows: Parameters<typeof makeTerm>[0], find: ReturnType<typeof finding>) {
  const hooks = { hover: vi.fn(), leave: vi.fn(), open: vi.fn() };
  const provider = createTerminalPathLinkProvider(makeTerm(rows), hooks, find);
  const provide = (y: number) =>
    new Promise<ILink[] | undefined>((resolve) => provider.provideLinks(y, resolve));
  return { hooks, provider, provide };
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
    expect(hooks.hover).toHaveBeenCalledWith('/tmp/guide.md', link.range, true);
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
    for (const link of links) link.activate({} as MouseEvent, link.text);
    expect(hooks.open.mock.calls).toEqual([['local/shots/'], ['2026-01-02-example']]);
    expect(links[1].range).toEqual({ start: { x: 2, y: 1 }, end: { x: 19, y: 1 } });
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
    const { provide } = setup([{ cells: rowOf('see /tmp/a') }], find);
    find.mockResolvedValueOnce([]);
    expect(await provide(1)).toBeUndefined();
    find.mockRejectedValueOnce(new Error('gone'));
    expect(await provide(1)).toBeUndefined();
    expect(await provide(1)).toHaveLength(1);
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
    await vi.waitFor(() => expect(answers[2]).toHaveBeenCalledTimes(1));
    expect(find.mock.calls).toEqual([['/tmp/1'], ['/tmp/3']]);
    expect(answers[0]).not.toHaveBeenCalled();
    expect(answers[1]).not.toHaveBeenCalled();
  });
});
