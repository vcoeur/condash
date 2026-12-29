import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type CatalogSetting, SETTINGS_CATALOG, SETTINGS_LINES } from '@shared/settings-catalog';
import { globalSettingsSchema, conceptionConfigSchema } from '../../main/config-schema';
import { RAW_CONFIG_KEYS } from './data';

/**
 * Parity guard for what the renderer writes by hand about the two zod config schemas, which
 * it cannot import: the keys of `RawConfig` (`data.ts`), and the settings of the catalog
 * (`shared/settings-catalog.ts`) that the Settings window is drawn from. A key that is left
 * out on purpose has its reason in a list below.
 */

// Schema keys deliberately NOT surfaced through the Settings modal's RawConfig.
// A new schema key must either appear in RawConfig or be justified here.
const SCHEMA_KEYS_NOT_IN_RAWCONFIG = new Map<string, string>([
  ['retired_apps', 'edited via `condash applications`, not the Settings modal'],
  ['layout', 'UI-state condash manages itself (pane visibility + sizes)'],
  ['welcome', 'first-launch dismissed flag, set programmatically'],
  ['treeExpansion', 'UI-state (per-pane expanded directories)'],
  ['selectedBranches', 'UI-state (Code-pane branch filter selection)'],
  ['branchFilterStickyAll', 'UI-state (Code-pane branch filter mode)'],
  ['skillsActiveScope', 'UI-state (Skills pane active scope)'],
  ['starredProjects', 'UI-state (Projects-pane card stars), written by the card star'],
]);

describe('Settings RawConfig ↔ config-schema parity', () => {
  const schemaKeys = new Set<string>([
    ...Object.keys(globalSettingsSchema.shape),
    ...Object.keys(conceptionConfigSchema.shape),
  ]);
  const rawConfigKeys = new Set<string>(RAW_CONFIG_KEYS);

  it('every config-schema key appears in RawConfig (or is explicitly allowlisted)', () => {
    for (const key of schemaKeys) {
      if (rawConfigKeys.has(key) || SCHEMA_KEYS_NOT_IN_RAWCONFIG.has(key)) continue;
      throw new Error(
        `Config-schema key "${key}" is missing from RawConfig in settings-modal-parts/data.ts. ` +
          `Add it to RawConfig + RAW_CONFIG_KEYS so it round-trips through Settings, or ` +
          `allowlist it in SCHEMA_KEYS_NOT_IN_RAWCONFIG with a reason.`,
      );
    }
  });

  it('the allowlist carries no stale entry', () => {
    // A key that graduated into RawConfig must be dropped from its
    // allowlist, or the allowlist rots into a rubber stamp.
    for (const key of SCHEMA_KEYS_NOT_IN_RAWCONFIG.keys()) {
      expect(
        rawConfigKeys.has(key),
        `"${key}" is now in RawConfig — drop it from SCHEMA_KEYS_NOT_IN_RAWCONFIG`,
      ).toBe(false);
    }
  });
});

// Every setting of the schemas that the catalog leaves out on purpose, down to the last one.
const SETTINGS_NOT_IN_CATALOG = new Map<string, string>([
  ['$schema_doc', 'documentation pointer, not a setting'],
  ['starredProjects', 'UI-state (Projects-pane card stars), written by the card star'],
  ['pdf_viewer', 'no section shows it and no code reads it'],
  ['lastConceptionPath', 'path-tracking, written when a conception opens'],
  ['layout.projects', 'UI-state (pane visibility)'],
  ['layout.working', 'UI-state (pane of the right side)'],
  ['layout.terminal', 'UI-state (pane visibility)'],
  ['layout.projectsSplit', 'UI-state (place of the splitter)'],
  ['welcome.dismissed', 'first-launch flag, set programmatically'],
  ['welcome.initShown', 'first-launch flag, set programmatically'],
  ['treeExpansion.knowledge', 'UI-state (expanded directories)'],
  ['treeExpansion.resources', 'UI-state (expanded directories)'],
  ['treeExpansion.skills', 'UI-state (expanded directories)'],
  ['treeExpansion.skillsUser', 'UI-state (expanded directories)'],
  ['selectedBranches', 'UI-state (Code-pane branch filter selection)'],
  ['branchFilterStickyAll', 'UI-state (Code-pane branch filter mode)'],
  ['skillsActiveScope', 'UI-state (Skills pane active scope)'],
]);

type SchemaKind = abstract new (...args: never[]) => unknown;

/** Whether a schema, or each option of a union, is of one of the kinds. */
const isOneOf = (value: unknown, kinds: SchemaKind[]): boolean =>
  value instanceof z.ZodUnion
    ? value.options.every((option) => isOneOf(option, kinds))
    : kinds.some((kind) => value instanceof kind);

const SINGLE_VALUES = [z.ZodString, z.ZodNumber, z.ZodBoolean, z.ZodEnum, z.ZodArray];

/** The settings of a schema by their dotted path. A list is one setting. */
function settingsOf(schema: z.ZodObject, prefix = ''): [string, z.ZodType][] {
  return Object.entries(schema.shape).flatMap(([name, field]): [string, z.ZodType][] => {
    const key = prefix + name;
    let value = field as z.ZodType;
    while (value instanceof z.ZodOptional || value instanceof z.ZodNullable) {
      value = value.unwrap() as z.ZodType;
    }
    if (value instanceof z.ZodObject) return settingsOf(value, `${key}.`);
    // An object in a wrapper or a union would pass for one setting and hide those it holds.
    if (!isOneOf(value, SINGLE_VALUES)) {
      throw new Error(`"${key}" has a kind of schema that settingsOf() does not know yet.`);
    }
    return [[key, value]];
  });
}

const SCHEMA_KINDS: Record<CatalogSetting['type'], SchemaKind> = {
  switch: z.ZodBoolean,
  number: z.ZodNumber,
  choice: z.ZodEnum,
  list: z.ZodArray,
  text: z.ZodString,
  path: z.ZodString,
  shortcut: z.ZodString,
  'memory-size': z.ZodString,
  colour: z.ZodString,
};

const hasSchemaOf = (type: CatalogSetting['type'], value: unknown): boolean =>
  // A font weight is a name or a number.
  type === 'text' && value instanceof z.ZodUnion
    ? isOneOf(value, [z.ZodString, z.ZodNumber])
    : value instanceof SCHEMA_KINDS[type];

describe('settings catalog ↔ config-schema parity', () => {
  const schemaSettings = new Map([
    ...settingsOf(globalSettingsSchema),
    ...settingsOf(conceptionConfigSchema),
  ]);
  const catalogKeys = SETTINGS_CATALOG.map(({ key }) => key);

  it('every setting of the schemas is in the catalog, or left out with a reason', () => {
    const missing = [...schemaSettings.keys()].filter(
      (key) => !catalogKeys.includes(key) && !SETTINGS_NOT_IN_CATALOG.has(key),
    );
    expect(
      missing,
      `Missing from SETTINGS_CATALOG in src/shared/settings-catalog.ts: ${missing.join(', ')}. ` +
        `Add an entry, or a reason in SETTINGS_NOT_IN_CATALOG here.`,
    ).toEqual([]);
  });

  it('every entry of the catalog is a setting of the schemas', () => {
    const missing = catalogKeys.filter((key) => !schemaSettings.has(key));
    expect(
      missing,
      `Missing from the schemas in src/main/config-schema.ts: ${missing.join(', ')}. ` +
        `Add it there, or remove its entry from src/shared/settings-catalog.ts.`,
    ).toEqual([]);
  });

  it('has one entry per setting, and no reason for one it has or that is gone', () => {
    expect(catalogKeys).toEqual([...new Set(catalogKeys)]);
    const stale = [...SETTINGS_NOT_IN_CATALOG.keys()].filter(
      (key) => catalogKeys.includes(key) || !schemaSettings.has(key),
    );
    expect(stale, `Drop from SETTINGS_NOT_IN_CATALOG: ${stale.join(', ')}`).toEqual([]);
  });

  it('gives each setting a default that its schema accepts', () => {
    for (const setting of SETTINGS_CATALOG) {
      const isFixed =
        setting.default !== null && !Object.hasOwn(Object(setting.default), 'computed');
      if (isFixed) {
        const result = schemaSettings.get(setting.key)?.safeParse(setting.default);
        expect(result?.success, `The schema refuses the default of "${setting.key}"`).toBe(true);
      }
    }
  });

  it('gives each setting a type that its schema has', () => {
    for (const { key, type } of SETTINGS_CATALOG) {
      expect(hasSchemaOf(type, schemaSettings.get(key)), `"${key}" is no ${type}`).toBe(true);
    }
  });

  it('knows a whole number, and a union that is more than a text', () => {
    expect(hasSchemaOf('number', z.int())).toBe(true);
    expect(hasSchemaOf('text', z.union([z.string(), z.int()]))).toBe(true);
    expect(hasSchemaOf('text', z.union([z.string(), z.boolean()]))).toBe(false);
    expect(hasSchemaOf('text', z.number())).toBe(false);
  });

  it('offers every choice that the schema accepts, and no other', () => {
    for (const { key, type, choices } of SETTINGS_CATALOG) {
      const schema = schemaSettings.get(key);
      const accepted = type === 'choice' ? (schema as z.ZodEnum).options : undefined;
      const offered = choices?.map(({ value }) => value);
      expect(offered?.sort(), key).toEqual(accepted?.slice().sort());
    }
  });

  it('puts each setting on one line, with those that share it', () => {
    expect(SETTINGS_LINES.flatMap(({ settings }) => settings)).toEqual(SETTINGS_CATALOG);
    const lineKeys = SETTINGS_LINES.map(({ key }) => key);
    expect(lineKeys).toEqual([...new Set(lineKeys)]);
    const sizeOf = (key: string) =>
      SETTINGS_LINES.find((line) => line.key === key)?.settings.length;
    expect(sizeOf('uiFonts.body')).toBe(3);
    expect(sizeOf('terminal.xterm.colors')).toBe(21);
    expect(sizeOf('open_with.main_ide')).toBe(2);
    expect(sizeOf('theme')).toBe(1);
  });

  it('refuses a union that hides the settings of an object', () => {
    const union = z.union([z.string(), z.object({ hidden: z.string() })]);
    expect(() => settingsOf(z.object({ size: union.optional() }))).toThrow('"size"');
  });

  it('names a switch of the catalog in `needs`', () => {
    const switches = SETTINGS_CATALOG.filter(({ type }) => type === 'switch').map(({ key }) => key);
    for (const { key, needs } of SETTINGS_CATALOG) {
      if (needs !== undefined) expect(switches, `"${key}" needs "${needs}"`).toContain(needs);
    }
  });
});
