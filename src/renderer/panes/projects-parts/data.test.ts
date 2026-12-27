import { describe, expect, it } from 'vitest';
import type { Project, Step, StepMarker, TimelineEntry } from '../../../shared/types';
import {
  applyProjectFilter,
  blockingCandidates,
  cardTooltip,
  collectAppHandles,
  doneMonth,
  EMPTY_PROJECT_FILTER,
  groupByStatus,
  lastDate,
  nextIndicator,
  nextOpenStep,
  projectFilterActive,
  projectsTabGroups,
} from './data';

function step(marker: StepMarker, text: string, lineIndex = 0): Step {
  return { lineIndex, marker, text, section: 'Steps' };
}

function project(steps: Step[]): Project {
  return {
    slug: '2026-05-28-x',
    path: '/p',
    title: 'x',
    kind: 'project',
    status: 'now',
    apps: [],
    branch: null,
    base: null,
    parent: null,
    next: null,
    nextReason: null,
    nextBlockedBy: [],
    steps,
    stepCounts: { todo: 0, doing: 0, done: 0, blocked: 0, dropped: 0 },
    deliverables: [],
    deliverableCount: 0,
    closedAt: null,
    timeline: [],
  } as Project;
}

function projectAt(slug: string, status: string, path = `/p/${slug}`): Project {
  return {
    slug,
    path,
    title: slug,
    kind: 'project',
    status,
    apps: [],
    branch: null,
    base: null,
    parent: null,
    next: null,
    nextReason: null,
    nextBlockedBy: [],
    steps: [],
    stepCounts: { todo: 0, doing: 0, done: 0, blocked: 0, dropped: 0 },
    deliverables: [],
    deliverableCount: 0,
    closedAt: null,
    timeline: [],
  } as Project;
}

describe('blockingCandidates', () => {
  it('offers the projects that are not done, by title or slug, six at most', () => {
    const cart = { ...projectAt('2026-05-01-cart', 'now'), title: 'Shopping Basket' };
    const paid = projectAt('2026-05-02-cart-paid', 'done');
    const api = projectAt('2026-05-03-cart-api', 'later');
    const slugs = (query: string, excluded: string[] = []): string[] =>
      blockingCandidates([cart, paid, api], query, excluded).map((project) => project.slug);
    expect(slugs('CART')).toEqual([cart.slug, api.slug]);
    expect(slugs(' basket ')).toEqual([cart.slug]);
    expect(slugs('cart', [cart.slug])).toEqual([api.slug]);
    expect(slugs(' ')).toEqual([]);
    const many = Array.from({ length: 9 }, (_, index) => projectAt(`2026-05-01-p${index}`, 'now'));
    expect(blockingCandidates(many, 'p', [])).toHaveLength(6);
  });
});

describe('cardTooltip', () => {
  it('gives the slug and the last activity, and the branch when there is one', () => {
    const plain = { ...projectAt('2026-05-28-x', 'now'), lastActivity: '2026-06-02' };
    expect(cardTooltip(plain)).toBe('Slug: 2026-05-28-x\nLast activity: 2026-06-02');
    expect(cardTooltip({ ...plain, branch: 'fix-x' })).toBe(
      'Slug: 2026-05-28-x\nLast activity: 2026-06-02\nBranch: fix-x',
    );
  });

  it('names every app, whose labels can be cut on the card', () => {
    const apps = ['#Condash', '/home/me/agedum'];
    expect(cardTooltip({ ...projectAt('2026-05-28-x', 'now'), apps })).toContain(
      '\nApps: condash, agedum',
    );
  });

  it('gives the closing month of a done project', () => {
    const done = { ...projectAt('2026-05-28-x', 'done'), closedAt: '2026-07-03' };
    expect(cardTooltip(done)).toContain('\nClosed: 2026-07');
  });
});

describe('nextOpenStep', () => {
  it('returns the first todo step when nothing has started', () => {
    const a = step(' ', 'a', 0);
    expect(nextOpenStep(project([a, step(' ', 'b', 1)]))?.text).toBe('a');
  });

  it('skips past done [x] steps', () => {
    expect(
      nextOpenStep(project([step('x', 'a', 0), step('~', 'b', 1), step(' ', 'c', 2)]))?.text,
    ).toBe('b');
  });

  it('skips past dropped [-] steps so the in-progress step surfaces instead', () => {
    // Repro from vcoeur/condash#247: in-progress [~] step C must surface,
    // not the earlier abandoned [-] step B.
    const steps = [
      step('x', 'A', 0),
      step('-', 'B', 1),
      step('~', 'C', 2),
      step('-', 'D', 3),
      step(' ', 'E', 4),
    ];
    expect(nextOpenStep(project(steps))?.text).toBe('C');
  });

  it('returns undefined when every step is either done or dropped', () => {
    expect(
      nextOpenStep(project([step('x', 'a', 0), step('-', 'b', 1), step('x', 'c', 2)])),
    ).toBeUndefined();
  });

  it('still surfaces a blocked [!] step', () => {
    expect(nextOpenStep(project([step('-', 'a', 0), step('!', 'b', 1)]))?.text).toBe('b');
  });
});

describe('lastDate (timeline projection)', () => {
  const withDates = (over: Partial<Project>): Project => ({ ...project([]), ...over });
  const entry = (date: string): TimelineEntry => ({ date, text: 'x' });

  it('prefers the precomputed lastActivity scalar (resident list row)', () => {
    // The row carries lastActivity but an emptied timeline — the card still
    // shows the right date without holding the full timeline[].
    expect(lastDate(withDates({ lastActivity: '2026-06-30', timeline: [] }))).toBe('2026-06-30');
  });

  it('falls back to scanning timeline for a full project without the scalar', () => {
    expect(lastDate(withDates({ timeline: [entry('2026-06-01'), entry('2026-06-10')] }))).toBe(
      '2026-06-10',
    );
  });

  it('falls back to the slug date when there is no timeline at all', () => {
    expect(lastDate(withDates({ slug: '2026-05-28-x', timeline: [] }))).toBe('2026-05-28');
  });
});

describe('projectsTabGroups — stable section order + identity (R2)', () => {
  it('emits groups in PROJECT_SECTION_ORDER, appending unknown only when non-empty', () => {
    const groups = projectsTabGroups(
      groupByStatus([projectAt('2026-05-01-a', 'now'), projectAt('2026-05-02-b', 'later')]),
    );
    expect(groups.map((g) => g.status)).toEqual(['now', 'review', 'later', 'backlog', 'done']);
  });

  it('reuses the prior Group object for a status whose membership is unchanged', () => {
    const now = projectAt('2026-05-01-a', 'now');
    const later = projectAt('2026-05-02-b', 'later');
    const first = projectsTabGroups(groupByStatus([now, later]));

    // A step toggle on the "now" project replaces only that object; "later" keeps
    // its reference, mirroring how the real mutate path rebuilds projects().
    const nowChanged = { ...now, steps: [step('x', 'done')] } as Project;
    const second = projectsTabGroups(groupByStatus([nowChanged, later]), first);

    const byStatus = (groups: ReturnType<typeof projectsTabGroups>, status: string) =>
      groups.find((g) => g.status === status)!;

    // Unchanged bucket → same object identity (no GroupBlock remount).
    expect(byStatus(second, 'later')).toBe(byStatus(first, 'later'));
    expect(byStatus(second, 'review')).toBe(byStatus(first, 'review'));
    // Changed bucket → a fresh object.
    expect(byStatus(second, 'now')).not.toBe(byStatus(first, 'now'));
  });

  it('rebuilds both source and destination groups when an item moves status', () => {
    const p = projectAt('2026-05-01-a', 'now');
    const other = projectAt('2026-05-02-b', 'later');
    const first = projectsTabGroups(groupByStatus([p, other]));
    const moved = { ...p, status: 'review' } as Project;
    const second = projectsTabGroups(groupByStatus([moved, other]), first);
    const byStatus = (groups: ReturnType<typeof projectsTabGroups>, status: string) =>
      groups.find((g) => g.status === status)!;
    expect(byStatus(second, 'now')).not.toBe(byStatus(first, 'now')); // lost the item
    expect(byStatus(second, 'review')).not.toBe(byStatus(first, 'review')); // gained it
    expect(byStatus(second, 'later')).toBe(byStatus(first, 'later')); // untouched
  });
});

describe('star flag ordering', () => {
  it('floats starred items to the top of their status section', () => {
    const items = [
      projectAt('2026-05-01-old', 'now'),
      projectAt('2026-05-03-newest', 'now'),
      projectAt('2026-05-02-mid', 'now'),
    ];
    const starred = new Set(['2026-05-01-old']);
    expect(
      groupByStatus(items, starred)
        .get('now')!
        .map((p) => p.slug),
    ).toEqual(['2026-05-01-old', '2026-05-03-newest', '2026-05-02-mid']);
  });

  it('keeps slug-descending order among the starred and among the rest', () => {
    const items = [
      projectAt('2026-05-01-a', 'now'),
      projectAt('2026-05-02-b', 'now'),
      projectAt('2026-05-03-c', 'now'),
      projectAt('2026-05-04-d', 'now'),
    ];
    const starred = new Set(['2026-05-01-a', '2026-05-03-c']);
    expect(
      groupByStatus(items, starred)
        .get('now')!
        .map((p) => p.slug),
    ).toEqual(['2026-05-03-c', '2026-05-01-a', '2026-05-04-d', '2026-05-02-b']);
  });

  it('leaves ordering untouched when nothing is starred', () => {
    const items = [projectAt('2026-05-01-a', 'now'), projectAt('2026-05-02-b', 'now')];
    const withEmptySet = groupByStatus(items, new Set<string>())
      .get('now')!
      .map((p) => p.slug);
    expect(
      groupByStatus(items)
        .get('now')!
        .map((p) => p.slug),
    ).toEqual(withEmptySet);
    expect(withEmptySet).toEqual(['2026-05-02-b', '2026-05-01-a']);
  });

  it('does not leak a star across status sections', () => {
    const items = [projectAt('2026-05-01-a', 'now'), projectAt('2026-05-02-b', 'later')];
    const buckets = groupByStatus(items, new Set(['2026-05-01-a']));
    expect(buckets.get('now')!.map((p) => p.slug)).toEqual(['2026-05-01-a']);
    expect(buckets.get('later')!.map((p) => p.slug)).toEqual(['2026-05-02-b']);
  });
});

describe('doneMonth — the closing month in the tooltip of a done card', () => {
  it('prefers the recorded close date', () => {
    const closed: Project = {
      ...projectAt('2026-05-01-a', 'done'),
      closedAt: '2026-04-20',
    } as Project;
    expect(doneMonth(closed)).toBe('2026-04');
  });

  it("falls back to the slug's month for a project closed before the Timeline convention", () => {
    const legacy: Project = { ...projectAt('2026-03-15-old', 'done'), closedAt: null } as Project;
    expect(doneMonth(legacy)).toBe('2026-03');
  });
});

describe('filter bar — collectAppHandles + applyProjectFilter', () => {
  const withApps = (slug: string, status: string, apps: string[]): Project =>
    ({ ...projectAt(slug, status), apps }) as Project;
  const buckets = new Map<string, Project[]>([
    [
      'now',
      [
        withApps('2026-05-03-a', 'now', ['condash', '#conception']),
        withApps('2026-05-02-b', 'now', ['Painting-Manager']),
        withApps('2026-05-01-c', 'now', []),
      ],
    ],
    ['done', [withApps('2026-04-01-d', 'done', ['painting-manager'])]],
  ]);
  const slugsOf = (result: Map<string, Project[]>): Record<string, string[]> =>
    Object.fromEntries([...result].map(([status, items]) => [status, items.map((p) => p.slug)]));

  it('lists every handle once, canonicalised and sorted', () => {
    // `#conception` loses its sigil, `Painting-Manager` and `painting-manager`
    // collapse into one option — the same handle the card pills render.
    expect(collectAppHandles(buckets)).toEqual(['conception', 'condash', 'painting-manager']);
  });

  it('is the identity when no filter is set', () => {
    expect(projectFilterActive(EMPTY_PROJECT_FILTER)).toBe(false);
    expect(applyProjectFilter(buckets, EMPTY_PROJECT_FILTER, new Set(), null, new Set())).toBe(
      buckets,
    );
  });

  it('keeps only the selected status when the segmented switcher picks one', () => {
    const filter = { ...EMPTY_PROJECT_FILTER, status: 'done' };
    expect(projectFilterActive(filter)).toBe(true);
    expect(slugsOf(applyProjectFilter(buckets, filter, new Set(), null, new Set()))).toEqual({
      now: [],
      done: ['2026-04-01-d'],
    });
  });

  it('picks the unknown bucket for items whose raw status is not a known one', () => {
    const grouped = groupByStatus([
      withApps('2026-05-04-e', 'wip', []),
      withApps('2026-05-01-c', 'now', []),
    ]);
    const filter = { ...EMPTY_PROJECT_FILTER, status: '?' };
    const result = slugsOf(applyProjectFilter(grouped, filter, new Set(), null, new Set()));
    expect(result['?']).toEqual(['2026-05-04-e']);
    expect(result.now).toEqual([]);
  });

  it('combines the status pick with the other predicates', () => {
    const filter = { ...EMPTY_PROJECT_FILTER, status: 'now', apps: ['painting-manager'] };
    expect(slugsOf(applyProjectFilter(buckets, filter, new Set(), null, new Set()))).toEqual({
      now: ['2026-05-02-b'],
      done: [],
    });
  });

  it('keeps only starred items when starredOnly is set, in every bucket', () => {
    const filter = { ...EMPTY_PROJECT_FILTER, starredOnly: true };
    const starred = new Set(['2026-05-02-b', '2026-04-01-d']);
    expect(slugsOf(applyProjectFilter(buckets, filter, starred, null, new Set()))).toEqual({
      now: ['2026-05-02-b'],
      done: ['2026-04-01-d'],
    });
  });

  it('matches apps any-of, through the canonical handle', () => {
    const filter = { ...EMPTY_PROJECT_FILTER, apps: ['painting-manager', 'conception'] };
    expect(slugsOf(applyProjectFilter(buckets, filter, new Set(), null, new Set()))).toEqual({
      now: ['2026-05-03-a', '2026-05-02-b'],
      done: ['2026-04-01-d'],
    });
  });

  it('keeps every bucket (possibly empty) so the section order is unchanged', () => {
    const filter = { ...EMPTY_PROJECT_FILTER, apps: ['nothing-has-this'] };
    expect(slugsOf(applyProjectFilter(buckets, filter, new Set(), null, new Set()))).toEqual({
      now: [],
      done: [],
    });
  });

  it('applies the README search by path, and only once an answer has arrived', () => {
    const filter = { ...EMPTY_PROJECT_FILTER, query: 'anything' };
    expect(projectFilterActive(filter)).toBe(true);
    // In flight (null): the query alone filters nothing yet.
    expect(slugsOf(applyProjectFilter(buckets, filter, new Set(), null, new Set()))).toEqual({
      now: ['2026-05-03-a', '2026-05-02-b', '2026-05-01-c'],
      done: ['2026-04-01-d'],
    });
    // Answered: only the matched paths survive.
    const matched = new Set(['/p/2026-05-01-c', '/p/2026-04-01-d']);
    expect(slugsOf(applyProjectFilter(buckets, filter, new Set(), matched, new Set()))).toEqual({
      now: ['2026-05-01-c'],
      done: ['2026-04-01-d'],
    });
  });

  it('ANDs the three predicates', () => {
    const filter = {
      ...EMPTY_PROJECT_FILTER,
      starredOnly: true,
      apps: ['painting-manager'],
      query: 'x',
    };
    const starred = new Set(['2026-05-02-b', '2026-04-01-d']);
    const matched = new Set(['/p/2026-04-01-d']);
    expect(slugsOf(applyProjectFilter(buckets, filter, starred, matched, new Set()))).toEqual({
      now: [],
      done: ['2026-04-01-d'],
    });
  });

  it('treats a whitespace-only query as no filter', () => {
    const filter = { ...EMPTY_PROJECT_FILTER, query: '   ' };
    expect(projectFilterActive(filter)).toBe(false);
    expect(applyProjectFilter(buckets, filter, new Set(), null, new Set())).toBe(buckets);
  });

  it('keeps only active-tab-linked slugs when linkedOnly is set, in every bucket', () => {
    const filter = { ...EMPTY_PROJECT_FILTER, linkedOnly: true };
    const linkedToActive = new Set(['2026-05-02-b', '2026-04-01-d']);
    expect(slugsOf(applyProjectFilter(buckets, filter, new Set(), null, linkedToActive))).toEqual({
      now: ['2026-05-02-b'],
      done: ['2026-04-01-d'],
    });
  });

  it('linkedOnly with nothing linked to the active tab hides everything', () => {
    const filter = { ...EMPTY_PROJECT_FILTER, linkedOnly: true };
    expect(slugsOf(applyProjectFilter(buckets, filter, new Set(), null, new Set()))).toEqual({
      now: [],
      done: [],
    });
  });

  it('ANDs linkedOnly with star, apps, and the README search', () => {
    const filter = { ...EMPTY_PROJECT_FILTER, linkedOnly: true, apps: ['painting-manager'] };
    const linkedToActive = new Set(['2026-05-02-b', '2026-04-01-d']);
    expect(slugsOf(applyProjectFilter(buckets, filter, new Set(), null, linkedToActive))).toEqual({
      now: ['2026-05-02-b'],
      done: ['2026-04-01-d'],
    });
    const starred = new Set(['2026-04-01-d']);
    const matched = new Set(['/p/2026-04-01-d']);
    const all = { ...EMPTY_PROJECT_FILTER, linkedOnly: true, apps: [], query: 'x' };
    expect(slugsOf(applyProjectFilter(buckets, all, starred, matched, linkedToActive))).toEqual({
      now: [],
      done: ['2026-04-01-d'],
    });
  });

  it('projectFilterActive counts linkedOnly', () => {
    expect(projectFilterActive({ ...EMPTY_PROJECT_FILTER, linkedOnly: true })).toBe(true);
  });
});

describe('nextIndicator', () => {
  const others = new Map(
    [
      { ...projectAt('2026-01-01-api', 'done'), title: 'The API' },
      { ...projectAt('2026-01-02-schema', 'now'), title: 'The schema' },
    ].map((other) => [other.slug, other]),
  );
  const indicate = (fields: Partial<Project>) =>
    nextIndicator({ ...projectAt('2026-02-01-cart', 'now'), ...fields }, others);

  it('is null when nothing is stated', () => {
    expect(indicate({})).toBeNull();
  });

  it('names each state, and gives the reason in the tooltip', () => {
    expect(indicate({ next: 'user', nextReason: 'Pick A or B' })).toEqual({
      state: 'user',
      label: 'Waiting for you',
      tooltip: 'Waiting for you\nPick A or B',
    });
    expect(indicate({ next: 'agent' })?.tooltip).toBe('Ready for an agent');
    expect(indicate({ next: 'working' })?.tooltip).toBe('Agent working');
    expect(indicate({ next: 'blocked', nextReason: 'Parts' })?.tooltip).toBe('Blocked\nParts');
  });

  it('is null on a project just moved to done, whose fields are not reloaded yet', () => {
    expect(indicate({ status: 'done', next: 'user', nextReason: 'Pick A or B' })).toBeNull();
  });

  it('shows an unknown value as written', () => {
    expect(indicate({ next: 'reviewer' })).toEqual({
      state: 'unknown',
      label: 'Unknown state: reviewer',
      tooltip: 'Unknown state: reviewer',
    });
  });

  it('lists the blocking projects by title, done, open or missing', () => {
    const nextBlockedBy = ['2026-01-01-api', '2026-01-02-schema', '2026-01-03-gone'];
    expect(indicate({ next: 'blocked', nextBlockedBy })).toEqual({
      state: 'blocked',
      label: 'Blocked',
      tooltip: 'Blocked by:\n• The API (done)\n• The schema\n• 2026-01-03-gone (not found)',
    });
  });

  it('is lifted once every blocking project is done', () => {
    expect(indicate({ next: 'blocked', nextBlockedBy: ['2026-01-01-api'] })).toMatchObject({
      state: 'lifted',
      label: 'No longer blocked',
      tooltip: 'No longer blocked\nWas blocked by:\n• The API (done)',
    });
  });
});
