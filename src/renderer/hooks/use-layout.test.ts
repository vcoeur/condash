import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoot } from 'solid-js';
import type { LayoutState } from '@shared/types';
import {
  clampProjectsWidth,
  clampSplit,
  maskTerminal,
  splitColumns,
  useLayout,
} from './use-layout';

vi.mock('../bootstrap', () => ({ getBootstrap: () => new Promise(() => {}) }));

describe('rail and programmatic layout changes', () => {
  it('toggles every working pane without changing Projects and keeps selection idempotent', () => {
    const setLayout = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('window', { condash: { setLayout } });
    vi.stubGlobal('document', { activeElement: null });
    let dispose!: () => void;
    const controller = createRoot((cleanup) => {
      dispose = cleanup;
      return useLayout({ flashToast: vi.fn() });
    });
    controller.updateLayout({ projects: false });
    for (const working of ['code', 'knowledge', 'resources', 'skills'] as const) {
      controller.selectWorking(working);
      controller.selectWorking(working);
      expect(controller.layout().working).toBe(working);
      expect(controller.layout().projects).toBe(false);
      expect(controller.topBandStyle()['grid-template-columns']).toBe('1fr');
      controller.toggleWorking(working);
      expect(controller.layout().working).toBe('none');
      controller.toggleWorking(working);
      expect(controller.layout().working).toBe(working);
    }
    controller.toggleWorking('skills');
    controller.toggleTerminal();
    expect(setLayout).toHaveBeenLastCalledWith({
      ...base,
      projects: false,
      working: 'none',
      terminal: false,
    });
    dispose();
    vi.unstubAllGlobals();
  });
});

describe('a layout that is not saved', () => {
  it('stays on screen, and is reported once until a save succeeds', async () => {
    const setLayout = vi.fn().mockRejectedValue(new Error('broken file'));
    vi.stubGlobal('window', { condash: { setLayout } });
    const flashToast = vi.fn();
    const [controller, dispose] = createRoot((cleanup) => [useLayout({ flashToast }), cleanup]);
    const move = async (projectsSplit: number): Promise<void> => {
      controller.updateLayout({ projectsSplit });
      await Promise.resolve();
      await Promise.resolve();
      expect(controller.layout().projectsSplit).toBe(projectsSplit);
    };
    await move(0.4);
    await move(0.5);
    expect(flashToast).toHaveBeenCalledTimes(1);
    expect(flashToast).toHaveBeenCalledWith('Could not persist layout: broken file', 'error');
    setLayout.mockResolvedValueOnce(undefined);
    await move(0.6);
    await move(0.7);
    expect(flashToast).toHaveBeenCalledTimes(2);
    dispose();
    vi.unstubAllGlobals();
  });
});

const base: LayoutState = {
  projects: true,
  working: 'code',
  terminal: true,
  projectsSplit: 0.32,
};

describe('maskTerminal', () => {
  it('masks the terminal closed for display while auto-collapsed', () => {
    expect(maskTerminal(base, true).terminal).toBe(false);
  });

  it('passes the layout through by reference when not collapsed', () => {
    expect(maskTerminal(base, false)).toBe(base);
  });

  it('preserves every non-terminal field while masking', () => {
    const out = maskTerminal(base, true);
    expect(out.projects).toBe(true);
    expect(out.working).toBe('code');
    expect(out.projectsSplit).toBe(0.32);
  });

  it('never mutates the input, so the persisted preference is preserved', () => {
    // This is the crux of the no-persistence-leak property: the display mask
    // must not alter the base the persistence layer reads back.
    maskTerminal(base, true);
    expect(base.terminal).toBe(true);
  });

  it('leaves an already-collapsed preference collapsed under the mask', () => {
    const collapsed: LayoutState = { ...base, terminal: false };
    expect(maskTerminal(collapsed, true).terminal).toBe(false);
    expect(maskTerminal(collapsed, false).terminal).toBe(false);
  });
});

describe('clampSplit', () => {
  it('passes a normal fraction through', () => {
    expect(clampSplit(0.5)).toBe(0.5);
  });

  it('bounds a hand-edited extreme', () => {
    expect(clampSplit(0)).toBe(0.02);
    expect(clampSplit(1)).toBe(0.98);
    expect(clampSplit(-4)).toBe(0.02);
    expect(clampSplit(99)).toBe(0.98);
  });

  // The fraction bound must stay looser than the px clamp in `splitColumns`,
  // which is what actually decides where the splitter may sit. If the fraction
  // were the tighter of the two, dragging fully left on a wide band would pin
  // the pane at 400px during the drag and then snap it right on mouseup — the
  // user could never park it where they released.
  it('does not bind at the pixel floor on a wide band', () => {
    for (const bandWidth of [1600, 2560, 3440, 5120]) {
      const atPixelFloor = 400 / bandWidth;
      expect(clampSplit(atPixelFloor)).toBe(atPixelFloor);
      const atPixelCap = (bandWidth - 201) / bandWidth;
      expect(clampSplit(atPixelCap)).toBe(atPixelCap);
    }
  });

  it('falls back to the default for a non-finite value', () => {
    expect(clampSplit(Number.NaN)).toBe(0.32);
  });
});

describe('the arrows on the Projects divider', () => {
  /** A layout in a band of this width, and what it saved. */
  const setUp = (bandWidth: number, projectsSplit: number) => {
    const setLayout = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('window', { condash: { setLayout } });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private notify: (entries: unknown[]) => void) {}
        observe = () => this.notify([{ contentRect: { width: bandWidth } }]);
        disconnect = () => {};
      },
    );
    const layout = createRoot(() => useLayout({ flashToast: vi.fn() }));
    layout.updateLayout({ projectsSplit });
    layout.registerBand({
      getBoundingClientRect: () => ({ width: bandWidth }),
    } as HTMLElement);
    setLayout.mockClear();
    return { layout, setLayout };
  };
  afterEach(() => vi.unstubAllGlobals());

  it('change the width by that many pixels, and save it', () => {
    const { layout, setLayout } = setUp(1000, 0.5);
    layout.changeSplitBy(20);
    expect(layout.projectsWidth()).toEqual({ value: 520, min: 400, max: 799 });
    expect(setLayout.mock.lastCall![0].projectsSplit).toBeCloseTo(0.52);
  });

  it('stop at the limits, and keep a stored split that the window caps', () => {
    const { layout, setLayout } = setUp(1000, 0.95);
    layout.changeSplitBy(20);
    expect(setLayout).not.toHaveBeenCalled();
    layout.changeSplitBy(-20);
    expect(layout.projectsWidth().value).toBeCloseTo(779);
    for (let presses = 0; presses < 30; presses++) layout.changeSplitBy(-20);
    expect(layout.projectsWidth().value).toBeCloseTo(400);
  });

  it('change nothing in a band too narrow for both minimums', () => {
    const { layout, setLayout } = setUp(500, 0.5);
    layout.changeSplitBy(20);
    layout.changeSplitBy(-20);
    expect(setLayout).not.toHaveBeenCalled();
    expect(layout.projectsWidth()).toEqual({ value: 299, min: 299, max: 299 });
    expect(clampProjectsWidth(50, 100)).toBe(0);
  });
});

describe('splitColumns', () => {
  // The regression this whole change exists for: a stored *pixel* width kept
  // the Projects pane at its absolute size when the window narrowed, pushing
  // the splitter and the entire working surface off the right edge — where
  // they could not be dragged back. A percentage keeps the split proportional.
  it('sizes the Projects column as a percentage, not a fixed width', () => {
    expect(splitColumns(0.5)).toContain('50.0000%');
    expect(splitColumns(0.5)).not.toMatch(/\d+px\s+1px\s+1fr/);
  });

  it('caps the column so the splitter always stays on screen', () => {
    // 200px min right side + 1px splitter — the handle can never sit closer than
    // that to the right edge, so it is always grabbable.
    expect(splitColumns(0.9)).toContain('calc(100% - 201px)');
  });

  it('floors the column so Projects never collapses', () => {
    expect(splitColumns(0.1)).toContain('max(400px, 10.0000%)');
  });

  it('clamps an out-of-range fraction before rendering', () => {
    expect(splitColumns(5)).toContain('98.0000%');
  });
});
