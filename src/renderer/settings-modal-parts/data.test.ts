import { describe, expect, it } from 'vitest';
import {
  buildSavePayload,
  compactRepos,
  memorySizeProblem,
  mergeRawConfig,
  moveItem,
  usableActionTemplates,
  type RawConfig,
} from './data';
import type { RawRepo, RawSubmoduleRepo } from '@shared/config-types';
import type { ActionTemplate, Agent } from '@shared/types';
import {
  conceptionConfigSchema,
  globalSettingsSchema,
  validateAndCanonicaliseConceptionConfig,
  validateAndCanonicaliseGlobalSettings,
} from '../../main/config-schema';

describe('buildSavePayload — repositories', () => {
  it('keeps a freshly-added blank repo as { name: "" } so the schema accepts it', () => {
    const payload = buildSavePayload({
      repositories: [{ name: 'condash', label: 'Condash' }, { name: '' }],
    });
    expect(payload.repositories).toEqual([{ name: 'condash', label: 'Condash' }, { name: '' }]);
    const result = conceptionConfigSchema.safeParse(payload);
    expect(result.success).toBe(true);
  });

  it('still compacts a name-only entry to a bare string', () => {
    const payload = buildSavePayload({
      repositories: [{ name: 'PaintingManager' }],
    });
    expect(payload.repositories).toEqual(['PaintingManager']);
  });

  it('drops empty-string optional fields from object-shaped entries', () => {
    const payload = buildSavePayload({
      repositories: [{ name: 'foo', label: 'Foo', force_stop: '' }],
    });
    expect(payload.repositories).toEqual([{ name: 'foo', label: 'Foo' }]);
  });

  it('preserves blank-name placeholder entries inside submodules', () => {
    const payload = buildSavePayload({
      repositories: [{ name: 'parent', submodules: [{ name: '' }] }],
    });
    expect(payload.repositories).toEqual([{ name: 'parent', submodules: [{ name: '' }] }]);
  });

  it('still strips empty leaves outside the repositories array', () => {
    const payload = buildSavePayload({
      workspace_path: '/tmp',
      open_with: { main_ide: { label: '', command: '' } } as never,
    });
    expect(payload.open_with).toBeUndefined();
  });
});

describe('buildSavePayload — agents', () => {
  it('round-trips a fully-specified agent and is schema-valid', () => {
    const payload = buildSavePayload({
      agents: [{ id: 'claude-kimi', label: 'Claude · Kimi', command: 'claude-kimi' }],
    });
    expect(payload.agents).toEqual([
      { id: 'claude-kimi', label: 'Claude · Kimi', command: 'claude-kimi' },
    ]);
    expect(globalSettingsSchema.safeParse(payload).success).toBe(true);
  });

  it('keeps a freshly-added blank agent row so the schema still accepts it', () => {
    // pruneEmpty would collapse { id:'', label:'', command:'' } to {} and drop
    // the row; compactAgents preserves it so the user can fill it in post-reload.
    const payload = buildSavePayload({
      agents: [
        { id: 'claude', label: 'Claude', command: 'claude' },
        { id: '', label: '', command: '' },
      ],
    });
    expect(payload.agents).toEqual([
      { id: 'claude', label: 'Claude', command: 'claude' },
      { id: '', label: '', command: '' },
    ]);
    expect(globalSettingsSchema.safeParse(payload).success).toBe(true);
  });

  it('preserves favorite + promptFlags through Save (regression: the toggles were stripped)', () => {
    const payload = buildSavePayload({
      agents: [
        {
          id: 'claude',
          label: 'Claude',
          command: 'agedum claude',
          favorite: true,
          promptFlags: true,
        },
      ],
    });
    expect(payload.agents).toEqual([
      {
        id: 'claude',
        label: 'Claude',
        command: 'agedum claude',
        favorite: true,
        promptFlags: true,
      },
    ]);
    expect(globalSettingsSchema.safeParse(payload).success).toBe(true);
  });

  it('omits favorite + promptFlags when not set rather than writing false', () => {
    const payload = buildSavePayload({
      agents: [
        { id: 'kimi', label: 'Kimi', command: 'agedum kimi', favorite: false, promptFlags: false },
      ],
    });
    expect(payload.agents).toEqual([{ id: 'kimi', label: 'Kimi', command: 'agedum kimi' }]);
  });
});

describe('buildSavePayload — keys that the schemas do not know', () => {
  const row = { label: 'Fix', template: 'fix {slug}' };
  const note = 'mine';

  it.each<[string, RawConfig, string]>([
    [
      'a launcher',
      { agents: [{ id: 'one', label: 'One', command: 'one', note } as Agent] },
      'agents, item 1',
    ],
    [
      'a project action',
      { terminal: { projectActions: [row, { ...row, note } as ActionTemplate] } },
      'terminal.projectActions, item 2',
    ],
    [
      'a new-project action',
      { terminal: { newProjectActions: [{ ...row, note } as ActionTemplate] } },
      'terminal.newProjectActions, item 1',
    ],
    [
      'a heading',
      { repositories: [{ section: 'Sites', note } as RawRepo] },
      'repositories, item 1',
    ],
    ['a repository', { repositories: [{ name: 'app', note } as RawRepo] }, 'repositories, item 1'],
    [
      'a repository inside another',
      { repositories: [{ name: 'app', submodules: [{ path: 'web', note } as RawSubmoduleRepo] }] },
      'repositories, item 1, submodules, item 1',
    ],
  ])('keeps the one of %s, so that the save is refused and names it', (_place, config, place) => {
    const payload = buildSavePayload(config);
    expect(payload).toEqual(config);
    const save =
      'repositories' in config
        ? validateAndCanonicaliseConceptionConfig
        : validateAndCanonicaliseGlobalSettings;
    expect(() => save(JSON.stringify(payload))).toThrow(
      `settings.json: ${place} — Unrecognized key: "note"`,
    );
  });
});

describe('buildSavePayload — long_lived_branches', () => {
  it('strips empty-string entries and keeps non-empty ones', () => {
    const payload = buildSavePayload({ long_lived_branches: ['main', '', '  ', 'release/*'] });
    expect(payload.long_lived_branches).toEqual(['main', 'release/*']);
    expect(conceptionConfigSchema.safeParse(payload).success).toBe(true);
  });

  it('omits the key when every entry is blank', () => {
    const payload = buildSavePayload({ long_lived_branches: ['', '  '] });
    expect(payload.long_lived_branches).toBeUndefined();
  });

  it('omits the key when the list is undefined', () => {
    const payload = buildSavePayload({});
    expect(payload.long_lived_branches).toBeUndefined();
  });
});

describe('compactRepos — invariants', () => {
  it('round-trips a blank-name entry without dropping the row', () => {
    expect(compactRepos([{ name: '' }])).toEqual([{ name: '' }]);
  });

  it('compacts named-only entries to bare strings', () => {
    expect(compactRepos([{ name: 'foo' }])).toEqual(['foo']);
  });

  it('keeps the object form when extras are present', () => {
    expect(compactRepos([{ name: 'foo', label: 'Foo' }])).toEqual([{ name: 'foo', label: 'Foo' }]);
  });

  it('drops empty submodules arrays', () => {
    expect(compactRepos([{ name: 'foo', submodules: [] }])).toEqual(['foo']);
  });

  it('drops `path` when identical to `name`', () => {
    expect(compactRepos([{ name: 'foo', path: 'foo' }])).toEqual(['foo']);
  });

  it('drops an empty `path` field', () => {
    expect(compactRepos([{ name: 'foo', path: '' }])).toEqual(['foo']);
  });

  it('keeps `path` when it differs from `name`', () => {
    expect(compactRepos([{ name: 'display', path: '/mnt/elsewhere' }])).toEqual([
      { name: 'display', path: '/mnt/elsewhere' },
    ]);
  });

  it('adds no name to an entry that has only a path', () => {
    const repos: RawRepo[] = [
      { path: '/one' },
      { name: 'two', submodules: [{ path: 'packages/web' }] },
    ];
    expect(compactRepos(repos)).toEqual(repos);
  });

  it('preserves section markers verbatim, never adding a phantom name field', () => {
    expect(
      compactRepos([
        { section: 'Sites' },
        { name: 'alicepeintures.com' },
        { section: 'Tools' },
        { name: 'condash' },
      ]),
    ).toEqual([{ section: 'Sites' }, 'alicepeintures.com', { section: 'Tools' }, 'condash']);
  });

  it('keeps a compacted sectioned payload schema-valid', () => {
    const payload = buildSavePayload({
      repositories: [
        { section: 'Sites' },
        { name: 'alicepeintures.com', run: 'make dev' },
        { section: 'Tools' },
        { name: 'condash' },
      ],
    });
    const result = conceptionConfigSchema.safeParse(payload);
    expect(result.success).toBe(true);
  });
});

describe('buildSavePayload — actions', () => {
  it('produces a schema-valid payload through buildSavePayload + actionTemplateSchema', () => {
    const actions = [
      {
        label: 'Claude review',
        template: 'claude "review {slug}"',
        submit: true,
      },
    ];
    const payload = buildSavePayload({ terminal: { projectActions: actions } });
    const result = globalSettingsSchema.safeParse(payload);
    expect(result.success).toBe(true);
  });

  it('carries the link flag to disk and past the strict schema', () => {
    // `actionTemplateSchema` is `.strict()`, so a flag the compactor forwards
    // but the schema does not know fails the save outright.
    const actions = [
      {
        label: 'Claude review',
        template: 'claude "review {slug}"',
        link: true,
      },
    ];
    const payload = buildSavePayload({ terminal: { projectActions: actions } });
    expect(payload.terminal).toEqual({
      projectActions: [{ label: 'Claude review', template: 'claude "review {slug}"', link: true }],
    });
    expect(globalSettingsSchema.safeParse(payload).success).toBe(true);
  });

  it('drops an unset link flag rather than writing link: false', () => {
    const actions = [
      {
        label: 'Claude review',
        template: 'claude "review {slug}"',
        link: false,
      },
    ];
    const payload = buildSavePayload({ terminal: { projectActions: actions } });
    expect(payload.terminal).toEqual({
      projectActions: [{ label: 'Claude review', template: 'claude "review {slug}"' }],
    });
  });

  it('round-trips a blank-row action template through buildSavePayload + schema', () => {
    // Regression: "+ Add action" produced
    // `terminal.projectActions.0.label — expected string, received undefined`
    // because pruneEmpty collapsed `{ label: '', template: '' }` into `{}`.
    const payload = buildSavePayload({
      terminal: { projectActions: [{ label: '', template: '' }] },
    });
    expect(payload.terminal).toEqual({ projectActions: [{ label: '', template: '' }] });
    const result = globalSettingsSchema.safeParse(payload);
    expect(result.success).toBe(true);
  });
});

describe('moveItem', () => {
  it('swaps an item with the one before or after it', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moveItem(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
  });

  it('refuses to move past an end', () => {
    const list = ['a', 'b'];
    expect(moveItem(list, 0, -1)).toBe(list);
    expect(moveItem(list, 1, 1)).toBe(list);
  });
});

describe('usableActionTemplates', () => {
  it('keeps fully-filled rows in order', () => {
    const rows = [
      { label: 'Claude', template: 'claude {slug}' },
      { label: 'Kimi', template: 'kimi {slug}' },
    ];
    expect(usableActionTemplates(rows)).toEqual(rows);
  });

  it('drops blank-row placeholders so dropdowns never render empty items', () => {
    expect(
      usableActionTemplates([
        { label: '', template: '' },
        { label: 'Claude', template: 'claude {slug}' },
      ]),
    ).toEqual([{ label: 'Claude', template: 'claude {slug}' }]);
  });

  it('drops half-typed rows where either field is blank', () => {
    expect(
      usableActionTemplates([
        { label: 'Half', template: '' },
        { label: '', template: 'half' },
      ]),
    ).toEqual([]);
  });
});

describe('mergeRawConfig — rebasing a staged draft onto a file that moved', () => {
  it('takes the external value for a key the user never touched', () => {
    const base = { theme: 'dark' as const, workspace_path: '/src' };
    const ours = { theme: 'dark' as const, workspace_path: '/elsewhere' };
    const theirs = { theme: 'light' as const, workspace_path: '/src' };
    expect(mergeRawConfig(base, ours, theirs)).toEqual({
      theme: 'light',
      workspace_path: '/elsewhere',
    });
  });

  it('keeps the staged value when only the user moved a key', () => {
    const base = { theme: 'dark' as const };
    expect(mergeRawConfig(base, { theme: 'light' as const }, base)).toEqual({ theme: 'light' });
  });

  it('recurses so sibling sub-keys of one top-level block both survive', () => {
    // The reachable in-modal case: the Perf checkbox writes terminal.perf
    // straight to disk while a staged edit sits in terminal.memory. A
    // top-level-key merge would drop one of them.
    const base = { terminal: { memory: { enabled: false }, perf: { enabled: false } } };
    const ours = { terminal: { memory: { enabled: true }, perf: { enabled: false } } };
    const theirs = { terminal: { memory: { enabled: false }, perf: { enabled: true } } };
    expect(mergeRawConfig(base, ours, theirs)).toEqual({
      terminal: { memory: { enabled: true }, perf: { enabled: true } },
    });
  });

  it('prefers the staged value when both sides moved the same leaf', () => {
    expect(
      mergeRawConfig(
        { theme: 'dark' as const },
        { theme: 'light' as const },
        {
          theme: 'system' as const,
        },
      ),
    ).toEqual({ theme: 'light' });
  });

  it('treats an array as a leaf rather than merging it element-wise', () => {
    const base = { pdf_viewer: ['zathura'] };
    const ours = { pdf_viewer: ['evince'] };
    const theirs = { pdf_viewer: ['zathura', 'okular'] };
    expect(mergeRawConfig(base, ours, theirs)).toEqual({ pdf_viewer: ['evince'] });
  });

  it('keeps a key the user deleted deleted, even though disk still carries it', () => {
    const base = { theme: 'dark' as const, workspace_path: '/src' };
    const ours = { theme: 'dark' as const };
    const theirs = { theme: 'dark' as const, workspace_path: '/src' };
    expect(mergeRawConfig(base, ours, theirs)).toEqual({ theme: 'dark' });
  });

  it('adopts a key added on disk that the draft never knew about', () => {
    const base = { theme: 'dark' as const };
    const ours = { theme: 'light' as const };
    const theirs = { theme: 'dark' as const, worktrees_path: '/wt' };
    expect(mergeRawConfig(base, ours, theirs)).toEqual({ theme: 'light', worktrees_path: '/wt' });
  });
});

describe('mergeRawConfig — a list changed here and outside', () => {
  const [app, api, site] = [{ name: 'app' }, { name: 'api' }, { name: 'site' }];
  const edited = { ...app, run: 'ours' };
  const [one, two] = [{ section: 'One' }, { section: 'Two' }];
  const agent = (id: string, command = id) => ({ id, label: id, command });
  const mergeRepos = (base: RawRepo[], ours: RawRepo[], theirs: RawRepo[]) =>
    mergeRawConfig({ repositories: base }, { repositories: ours }, { repositories: theirs })
      .repositories;

  it('keeps a row added outside, after the closest earlier one that is still there', () => {
    expect(mergeRepos([app, api], [edited, api], [app, site, api])).toEqual([edited, site, api]);
    expect(mergeRepos([app, api], [edited, api], [site, app, api])).toEqual([site, edited, api]);
    expect(mergeRepos([app, api], [api, app], [app, api, site])).toEqual([api, site, app]);
    expect(mergeRepos([app, api], [edited], [app, api, site])).toEqual([edited, site]);
  });

  it('keeps the rows added on each side', () => {
    expect(mergeRepos([app], [app, api], [app, site])).toEqual([app, site, api]);
    expect(mergeRawConfig({}, { repositories: [app] }, { repositories: [api] })).toEqual({
      repositories: [api, app],
    });
  });

  it('takes a row changed outside only, and keeps the one changed on both sides', () => {
    const [changedApp, changedApi] = [
      { ...app, run: 'theirs' },
      { ...api, run: 'theirs' },
    ];
    expect(mergeRepos([app, api], [edited, api], [changedApp, changedApi])).toEqual([
      edited,
      changedApi,
    ]);
    expect(mergeRepos(['app', 'api'], [edited, 'api'], ['app', site, 'api'])).toEqual([
      edited,
      site,
      'api',
    ]);
  });

  it('leaves out a row deleted here, even when it changed outside', () => {
    expect(mergeRepos([app, api], [api], [{ ...app, run: 'theirs' }, api, site])).toEqual([
      api,
      site,
    ]);
  });

  it('keeps an added row under its heading when the row it follows moved to another', () => {
    expect(
      mergeRepos([one, app, two, api], [one, two, app, api], [one, app, site, two, api]),
    ).toEqual([one, site, two, app, api]);
  });

  it('merges the launchers by their id', () => {
    const merged = mergeRawConfig(
      { agents: [agent('claude'), agent('codex')] },
      { agents: [agent('claude', 'claude --fast'), agent('codex')] },
      { agents: [agent('claude'), agent('codex', 'codex --new'), agent('kimi')] },
    );
    expect(merged.agents).toEqual([
      agent('claude', 'claude --fast'),
      agent('codex', 'codex --new'),
      agent('kimi'),
    ]);
  });

  const registered = { handle: 'app', path: '/one' };
  const blank = { name: '' };
  it.each<[string, RawRepo[], RawRepo[], RawRepo[]]>([
    ['a row removed', [app, api], [edited, api], [app, site]],
    ['a row renamed', [app, api], [edited, api], [{ name: 'shop' }, api]],
    ['a row renamed on both sides', [app, api], [site, api], [{ name: 'shop' }, api]],
    [
      'a row moved to another path',
      [registered, api],
      [api],
      [{ handle: 'app', path: '/two' }, api],
    ],
    ['a row given a name', [registered, api], [api], [{ ...registered, name: 'one' }, api]],
    ['a row given a handle', [app], [edited], [{ ...app, handle: 'shop' }]],
    ['rows in another order', [app, api], [edited, api], [api, site, app]],
    ['a heading renamed', [one, app], [one, edited], [two, app]],
    ['a heading renamed on both sides', [one, app], [two, app], [{ section: 'Three' }, app]],
    ['a heading added', [app, api], [edited, api], [app, one, { ...api, run: 'theirs' }]],
    ['rows grouped under new headings', [app, api], [edited, api], [one, api, two, app]],
    ['a row added that is also added here', [app], [app, api], [app, { ...api, run: 'x' }]],
    [
      'a row added with the name of one here',
      [app],
      [app, { ...api, path: '/one', handle: 'one' }],
      [app, { ...api, path: '/two', handle: 'two' }],
    ],
    [
      'a row added with the path of one here',
      [app],
      [app, { name: 'web', path: 'api' }],
      [app, api],
    ],
    [
      'a row added with the handle of one here',
      [app],
      [app, api],
      [app, { handle: 'API', path: '/x' }],
    ],
    ['a row added with the path of another there', [app], [], [app, { name: 'web', path: 'app' }]],
    ['a blank row', [app], [edited], [app, site, blank]],
  ])('keeps this side whole, given outside %s', (_change, base, ours, theirs) => {
    expect(mergeRepos(base, ours, theirs)).toEqual(ours);
  });

  it.each<[string, RawRepo[], RawRepo[], RawRepo[]]>([
    [
      'renamed a heading',
      [one, app, two, api],
      [one, app, { section: 'Deux' }, api],
      [one, app, two, site, api],
    ],
    ['moved a heading', [one, app, two, api], [two, api, one, app], [one, app, site, two, api]],
    ['added a heading', [app, api], [app, one, api], [app, api, site]],
    ['added a blank row', [app], [app, blank], [app, site]],
    ['added a row twice', [app], [app, api, api], [app, site]],
  ])('keeps this side whole when it %s', (_change, base, ours, theirs) => {
    expect(mergeRepos(base, ours, theirs)).toEqual(ours);
  });

  it('keeps the launchers of this side whole when an id changed outside or is missing', () => {
    const mine = [agent('claude', 'claude --fast')];
    for (const theirs of [[agent('claude2', 'claude')], [agent('claude'), agent('')]]) {
      const merged = mergeRawConfig(
        { agents: [agent('claude')] },
        { agents: mine },
        { agents: theirs },
      );
      expect(merged.agents).toEqual(mine);
    }
  });

  it('never doubles, revives, loses or misplaces a row, for any two small changes', () => {
    type Named = { name: string; run?: string };
    type Entry = Named | { section: string };
    const labelOf = (row: Entry): string => ('section' in row ? `# ${row.section}` : row.name);
    const isHeading = (row: Entry): boolean => 'section' in row;
    const headingsOf = (rows: Entry[]): string[] => rows.filter(isHeading).map(labelOf);
    const placesOf = (rows: Entry[]): string[] => {
      let heading = '';
      return rows.map((row) => {
        if (isHeading(row)) heading = labelOf(row);
        return `${heading} > ${labelOf(row)}`;
      });
    };
    const same = (left: unknown, right: unknown): boolean =>
      JSON.stringify(left) === JSON.stringify(right);

    const splice = (rows: Entry[], at: number, removed: number, ...added: Entry[]): Entry[] => [
      ...rows.slice(0, at),
      ...added,
      ...rows.slice(at + removed),
    ];

    /** Every list that is one change away from `rows`, `rows` included. */
    const changesOf = (rows: Entry[], side: string): Entry[][] => {
      const additions = [{ name: side }, { name: 'both' }, { section: side }];
      const lists = [rows];
      for (let index = 0; index <= rows.length; index++) {
        for (const row of additions) lists.push(splice(rows, index, 0, row));
        if (index === rows.length) continue;
        const row = rows[index];
        const without = splice(rows, index, 1);
        lists.push(without);
        for (let to = 0; to <= without.length; to++) {
          if (to !== index) lists.push(splice(without, to, 0, row));
        }
        const changed = isHeading(row)
          ? [{ section: `${side} renamed` }]
          : [{ ...row, run: side }, { name: `${side} renamed` }, { name: 'renamed' }];
        for (const other of changed) lists.push(splice(rows, index, 1, other));
      }
      return lists;
    };
    const twoChangesOf = (rows: Entry[], side: string): Entry[][] => {
      const lists = changesOf(rows, side).flatMap((list) => changesOf(list, side));
      return [...new Map(lists.map((list) => [JSON.stringify(list), list])).values()];
    };

    const problems: string[] = [];
    const seen = { merged: 0, whole: 0 };
    const check = (base: Entry[], ours: Entry[], theirs: Entry[]): void => {
      const got = mergeRepos(base, ours, theirs) as Entry[];
      const fail = (problem: string): void => {
        problems.push(JSON.stringify({ problem, base, ours, theirs, got }));
      };
      if (same(ours, base) || same(theirs, base)) {
        if (!same(got, same(ours, base) ? theirs : ours)) fail('one side only');
        return;
      }
      const [baseLabels, ourLabels, theirLabels, labels] = [base, ours, theirs, got].map((rows) =>
        rows.map(labelOf),
      );
      const added = theirs.filter((row) => !baseLabels.includes(labelOf(row)));
      const isClear =
        same(
          theirLabels.filter((label) => baseLabels.includes(label)),
          baseLabels,
        ) &&
        same(headingsOf(ours), headingsOf(base)) &&
        !added.some(isHeading) &&
        !added.some((row) => ourLabels.includes(labelOf(row))) &&
        [ourLabels, theirLabels].every((side) => new Set(side).size === side.length);
      if (!isClear) {
        seen.whole++;
        if (!same(got, ours)) fail('not ours, and the outside change is not clear');
        return;
      }
      seen.merged++;
      if (new Set(labels).size < labels.length) fail('a row is doubled');
      if (baseLabels.some((label) => labels.includes(label) && !ourLabels.includes(label))) {
        fail('a deleted row is back');
      }
      if (
        !same(
          labels.filter((label) => ourLabels.includes(label)),
          ourLabels,
        )
      ) {
        fail('a row of this side is lost or moved');
      }
      if (added.some((row) => !labels.includes(labelOf(row)))) fail('an added row is lost');
      const places = [...placesOf(ours), ...placesOf(theirs)];
      if (placesOf(got).some((place) => !places.includes(place))) fail('under a wrong heading');
      for (const row of got) {
        const find = (rows: Entry[]) => rows.find((other) => labelOf(other) === labelOf(row));
        const mine = find(ours);
        const want = mine && !same(mine, find(base)) ? mine : find(theirs);
        if (!same(row, want)) fail('the wrong version of a row');
      }
    };

    const [a, b, c] = [{ name: 'a' }, { name: 'b' }, { name: 'c' }];
    for (const base of [
      [a, b, c],
      [a, one, b],
    ]) {
      for (const ours of twoChangesOf(base, 'ours')) {
        for (const theirs of changesOf(base, 'theirs')) check(base, ours, theirs);
      }
      for (const ours of changesOf(base, 'ours')) {
        for (const theirs of twoChangesOf(base, 'theirs')) check(base, ours, theirs);
      }
    }
    expect(problems.slice(0, 3)).toEqual([]);
    expect(seen.merged).toBeGreaterThan(1000);
    expect(seen.whole).toBeGreaterThan(1000);
  });
});

describe('memorySizeProblem', () => {
  it('accepts what systemd does, and an empty field', () => {
    const sizes = [
      '',
      '8G',
      ' 512M ',
      '1.5 G',
      '4G 512M',
      '4G512M',
      '4 G 1.5 M',
      '50%',
      'infinity',
    ];
    for (const size of [...sizes, '100%', '0.5G', '8589934592']) {
      expect(memorySizeProblem(size), size).toBeUndefined();
    }
  });

  it('refuses a size that is half typed or that systemd cannot read', () => {
    for (const size of ['8', '8.', '512', '8g', '8GB', '512M 4G', '4G 4G', '50 %', 'lots', '-1G']) {
      expect(memorySizeProblem(size), size).toContain('unit');
    }
  });

  it('refuses zero, except for swap, and more than everything', () => {
    for (const size of ['0', '0G', '0%', '0.0M', '0G 0M']) {
      expect(memorySizeProblem(size), size).toContain('above zero');
      expect(memorySizeProblem(size, true), size).toBeUndefined();
    }
    for (const size of ['101%', '100.5%']) {
      expect(memorySizeProblem(size), size).toContain('100%');
      expect(memorySizeProblem(size, true), size).toContain('100%');
    }
  });
});
