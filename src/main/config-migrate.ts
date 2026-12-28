/**
 * Zod-free settings migrator, split out of `config-schema.ts` so the CLI read
 * path can use it without paying the schema-construction cost.
 *
 * `migrateRawSettings` is the only thing the read path (`condash config get`,
 * `dirty list`, `projects list`, … — everything that resolves a conception via
 * `settings.ts` / `effective-config.ts`) needs from the config layer, and it
 * uses no zod (plain in-place object mutation). Keeping it here — with **no**
 * `import 'zod'` and no edge to `config-schema.ts` — lets those modules import
 * it directly and avoid constructing the ~15 top-level zod schemas in
 * `config-schema.ts` at module load. `config-schema.ts` imports it back for the
 * write/GUI canonicalisers (`validateAndCanonicalise*`) that legitimately use
 * zod, and re-exports it so unrelated importers keep resolving.
 */

// Type-only module of plain constants — no zod, so the read path stays cheap.
import {
  DEFAULT_PROJECTS_SPLIT,
  MAX_PROJECTS_SPLIT,
  MIN_PROJECTS_SPLIT,
  WORKING_SURFACES,
} from '../shared/types/layout';

/**
 * In-place migration of legacy settings shapes ahead of strict-mode zod
 * parsing. Runs on every parse so old `settings.json` / `condash.json`
 * bodies stay readable; the schema's `.strict()` would otherwise reject
 * the stale keys outright.
 *
 * Current rules:
 * - `resources_path` / `skills_path` (top-level) — dropped by the reframe in
 *   favour of the DEFAULT_RESOURCES_PATH / DEFAULT_SKILLS_PATH constants; and
 *   `skillsActiveTab` — a defunct UI-state key. Stripped so older files keep
 *   saving (otherwise every write fails with `Unrecognized key`).
 * - `projectCardTitleFont` (top-level) — the single-scalar font pref folded
 *   into the `uiFonts.cardTitle` category when the picker generalised to
 *   per-category fonts. Migrated into `uiFonts` (unless already present) then
 *   dropped, so an older global `settings.json` keeps saving.
 * - `dashboard` — dropped with the terminal-tab summaries it configured. Its API
 *   key goes with it: the value is deleted, never moved or reported.
 * - `voice` — dropped with dictation and read aloud, push-to-talk shortcut
 *   included. Its API key is deleted in the same way.
 * - `taskConfig` and `cardMinWidth.tasks` — dropped with the Automations pane.
 *   The task files under `<conception>/tasks/` are not touched.
 * - `cardMinWidth.projects` — dropped: the Projects pane is always one column.
 * - `terminal.launchers` / `terminal.launcher_command` — legacy tab-strip
 *   launcher keys. Removed silently so existing `settings.json` / `condash.json`
 *   files keep saving; the next write drops them from disk. (Their successor is
 *   the top-level `agents` list.)
 * - `terminal.{projectActions,newProjectActions}[].launcher` (named a launcher
 *   label) → `agent` (names an agent `id`). The old value is unlikely to match
 *   an agent id, so the action degrades to focused-tab behaviour until the user
 *   re-points it — strictly better than failing the strict-mode parse.
 * - `layout.projectsWidth` (CSS px) — dropped, and `layout.projectsSplit`
 *   (fraction of the band) defaulted in if absent or malformed. The pixel form
 *   pinned the Projects pane to an absolute width, so narrowing the window
 *   pushed the splitter off the right edge where it couldn't be dragged back.
 *   The old value is not converted: the band width it was measured against is
 *   unknowable at parse time, and guessing one mis-scales the pane badly on any
 *   other display. Backfilling the default is what keeps the whole settings
 *   file parseable — `projectsSplit` is required whenever `layout` exists.
 * - `layout.leftView` — dropped (the left band is fixed Projects now). Legacy
 *   specialist selections (`tasks` / `deliverables` / `perf` / `outputs`)
 *   carried no data beyond the pointer itself, so dropping the key is the
 *   whole migration; `projects` visibility never depended on it.
 * - `layout.projects: false` and `layout.working: none` remain valid hidden states.
 * - `layout.working`: an unknown surface (the removed `automations` among them)
 *   and the old `null` hide state fall back to Code, so a value written by a
 *   newer condash stays readable.
 * - `terminal.logging.maxFileMb` and `terminal.logging.ansiPolicy` —
 *   dropped in v2.23.0 when the rotation machinery and ANSI stripping
 *   were retired. Strip silently so existing `.condash/settings.json`
 *   files keep saving (otherwise every write fails with `Unrecognised
 *   key`, which also prevents the user from flipping `enabled: true`).
 */
export function migrateRawSettings(parsed: unknown): unknown {
  if (!parsed || typeof parsed !== 'object') return parsed;
  const root = parsed as Record<string, unknown>;
  // The reframe dropped `resources_path` / `skills_path` in favour of the
  // DEFAULT_RESOURCES_PATH / DEFAULT_SKILLS_PATH constants; `skillsActiveTab` is
  // a defunct UI-state key with no remaining reader; `dashboard` configured the
  // removed terminal-tab summaries, `voice` the removed dictation and read aloud,
  // `taskConfig` the removed Automations. Strip them all at the top level (before
  // the terminal early-return below) so the strict schema accepts older files —
  // otherwise every Settings save throws `Unrecognized key` and the user can't
  // persist any change. The next write drops them from disk.
  for (const defunctKey of [
    'resources_path',
    'skills_path',
    'skillsActiveTab',
    'dashboard',
    'voice',
    'taskConfig',
  ]) {
    if (defunctKey in root) delete root[defunctKey];
  }
  // v4.86.0 → v4.87.0: the single `projectCardTitleFont` scalar became the
  // per-category `uiFonts` record. Fold a saved value into
  // `uiFonts.cardTitle.family` (the category that subsumes project-card titles)
  // unless `uiFonts` already exists, then drop the legacy key so the strict
  // schema accepts the file — otherwise every Settings save throws
  // `Unrecognized key`. The next write removes the stale key from disk.
  if ('projectCardTitleFont' in root) {
    const legacy = root.projectCardTitleFont;
    if (!('uiFonts' in root) && typeof legacy === 'string') {
      root.uiFonts = { cardTitle: { family: legacy } };
    }
    delete root.projectCardTitleFont;
  }
  if (root.cardMinWidth && typeof root.cardMinWidth === 'object') {
    const cardMinWidth = root.cardMinWidth as Record<string, unknown>;
    delete cardMinWidth.projects;
    delete cardMinWidth.tasks;
  }
  if (root.layout && typeof root.layout === 'object') {
    const layout = root.layout as Record<string, unknown>;
    // The left band is fixed Projects: the prototype retired every specialist
    // left-band selection and the rail re-map dropped the hide affordance, so
    // the field itself has no reader left. Drop it rather than keep a key the
    // strict schema no longer lists.
    delete layout.leftView;
    if (![...WORKING_SURFACES, 'none'].some((surface) => surface === layout.working)) {
      layout.working = 'code';
    }
    // The splitter position went from CSS pixels to a fraction of the band, so
    // it survives a window resize. The pixel value is deliberately NOT
    // converted: the band width it was measured against is unknowable here, and
    // dividing by a nominal window turns a 900px pane on a 3440px ultrawide
    // into 70% of the band — a far worse first launch than simply starting from
    // the default. One drag restores the preference permanently.
    delete layout.projectsWidth;
    // `projectsSplit` is required by the strict layout schema, so it must exist
    // whenever `layout` does — otherwise dropping the legacy key would reject
    // the entire settings file (losing repos, terminal prefs, fonts, all of it)
    // rather than just the pane width. Covers a missing, malformed, or
    // out-of-range value alike.
    const split = layout.projectsSplit;
    if (typeof split !== 'number' || !Number.isFinite(split)) {
      layout.projectsSplit = DEFAULT_PROJECTS_SPLIT;
    } else {
      layout.projectsSplit = Math.min(MAX_PROJECTS_SPLIT, Math.max(MIN_PROJECTS_SPLIT, split));
    }
  }
  const terminal = root.terminal;
  if (!terminal || typeof terminal !== 'object') return parsed;
  const term = terminal as Record<string, unknown>;
  // Launchers were replaced by Agents — drop the legacy keys so the strict
  // schema accepts the file and the next write removes them from disk.
  delete term.launchers;
  delete term.launcher_command;
  // Rename the legacy action binding `launcher` → `agent` on both action lists.
  for (const listKey of ['projectActions', 'newProjectActions']) {
    const list = term[listKey];
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      const action = entry as Record<string, unknown>;
      if ('launcher' in action) {
        if (!('agent' in action) && typeof action.launcher === 'string') {
          action.agent = action.launcher;
        }
        delete action.launcher;
      }
    }
  }
  const logging = term.logging;
  if (logging && typeof logging === 'object') {
    const log = logging as Record<string, unknown>;
    for (const droppedKey of ['maxFileMb', 'ansiPolicy']) {
      if (droppedKey in log) delete log[droppedKey];
    }
  }
  return parsed;
}

/**
 * Hard-coded directory name browsed by the Resources pane. The reframe
 * dropped the `resources_path` config in favour of this constant — a
 * conception either lays out its resources at `<root>/resources/` or
 * sees an empty pane. Lives in this zod-free module so read-path importers
 * (`conception-paths.ts`, …) can use it without constructing the schemas in
 * `config-schema.ts`.
 */
export const DEFAULT_RESOURCES_PATH = 'resources';

/**
 * Hard-coded directory name browsed by the Skills pane (conception scope).
 * The reframe dropped the `skills_path` config in favour of this constant —
 * the Skills pane reads agedum sources at `<conception>/.agents/skills/`
 * and never the per-harness compiled outputs.
 */
export const DEFAULT_SKILLS_PATH = '.agents/skills';
