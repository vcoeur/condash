import { type OutputContext } from '../output';
import { type ParsedArgs } from '../parser';
import { renderHelp, runNoun } from '../help';
import {
  listProjects,
  readProject,
  resolveCommand,
  searchProjects,
  validateCommand,
} from './projects-read';
import { activityCommand } from './projects-activity';
import {
  statusCommand,
  nextCommand,
  closeProject,
  reopenProject,
  checkKnowledgeCommand,
} from './projects-mutate';
import {
  indexCommand,
  createCommand,
  scanPromotionsCommand,
  rewriteHeadersCommand,
  backfillClosed,
  createProjectCore,
  isValidSlugTail,
} from './projects-maintenance';
import { renameCommand } from './projects-rename';
import type { CreateProjectInput, CreateProjectResult } from './projects-maintenance';

// Re-exports kept on the historical import path. `createProjectCore` and
// helpers live in src/main/create-project.ts; we surface them here so any
// external consumer that imported from this file keeps working.
export { createProjectCore, isValidSlugTail };
export type { CreateProjectInput, CreateProjectResult };

// Per-verb known flags. Used both to (a) reorder validation so unknown-flag
// errors come before missing-required, and (b) build NOUN_FLAGS — the
// suggestion pool used by `assertNoExtraFlags(args, NOUN_FLAGS)` so a typo
// of a sibling-verb flag still gets a `(did you mean --X?)` hint.
export const KNOWN_FLAGS_LIST = [
  'status',
  'kind',
  'apps',
  'branch',
  'parent',
  'next',
  'sort',
] as const;
export const KNOWN_FLAGS_READ = ['with-notes'] as const;
export const KNOWN_FLAGS_ACTIVITY = ['begin', 'end', 'format'] as const;
export const KNOWN_FLAGS_RESOLVE: readonly string[] = [];
export const KNOWN_FLAGS_SEARCH = ['limit', 'status', 'kind'] as const;
export const KNOWN_FLAGS_VALIDATE = ['all', 'path'] as const;
export const KNOWN_FLAGS_STATUS = ['summary'] as const;
export const KNOWN_FLAGS_NEXT = ['reason', 'by'] as const;
export const KNOWN_FLAGS_CLOSE = [
  'status',
  'summary',
  'no-touch-dirty',
  'knowledge-checked',
] as const;
export const KNOWN_FLAGS_CHECK_KNOWLEDGE = ['record'] as const;
export const KNOWN_FLAGS_REOPEN = ['status', 'summary'] as const;
export const KNOWN_FLAGS_BACKFILL_CLOSED = ['dry-run'] as const;
export const KNOWN_FLAGS_INDEX = ['dry-run', 'rewrite-aggregated'] as const;
export const KNOWN_FLAGS_CREATE = [
  'apps',
  'kind',
  'slug',
  'title',
  'branch',
  'base',
  'parent',
  'date',
  'status',
  'severity',
  'severity-impact',
  'environment',
] as const;
export const KNOWN_FLAGS_SCAN_PROMOTIONS: readonly string[] = [];
export const KNOWN_FLAGS_REWRITE_HEADERS = ['dry-run'] as const;
export const KNOWN_FLAGS_RENAME = ['dry-run'] as const;
export const KNOWN_FLAGS_EXPORT = ['output'] as const;

export const NOUN_FLAGS: readonly string[] = [
  ...new Set<string>([
    ...KNOWN_FLAGS_LIST,
    ...KNOWN_FLAGS_READ,
    ...KNOWN_FLAGS_ACTIVITY,
    ...KNOWN_FLAGS_RESOLVE,
    ...KNOWN_FLAGS_SEARCH,
    ...KNOWN_FLAGS_VALIDATE,
    ...KNOWN_FLAGS_STATUS,
    ...KNOWN_FLAGS_NEXT,
    ...KNOWN_FLAGS_CLOSE,
    ...KNOWN_FLAGS_REOPEN,
    ...KNOWN_FLAGS_BACKFILL_CLOSED,
    ...KNOWN_FLAGS_INDEX,
    ...KNOWN_FLAGS_CREATE,
    ...KNOWN_FLAGS_SCAN_PROMOTIONS,
    ...KNOWN_FLAGS_CHECK_KNOWLEDGE,
    ...KNOWN_FLAGS_REWRITE_HEADERS,
    ...KNOWN_FLAGS_RENAME,
    ...KNOWN_FLAGS_EXPORT,
  ]),
];

export async function runProjects(
  verb: string | null,
  args: ParsedArgs,
  ctx: OutputContext,
  conceptionPath: string,
  universalHelp = false,
): Promise<void> {
  await runNoun(
    'projects',
    verb,
    args,
    {
      list: () => listProjects(args, ctx, conceptionPath),
      read: () => readProject(args, ctx, conceptionPath),
      activity: () => activityCommand(args, ctx, conceptionPath),
      resolve: () => resolveCommand(args, ctx, conceptionPath),
      search: () => searchProjects(args, ctx, conceptionPath),
      validate: () => validateCommand(args, ctx, conceptionPath),
      status: () => statusCommand(args, ctx, conceptionPath),
      next: () => nextCommand(args, ctx, conceptionPath),
      close: () => closeProject(args, ctx, conceptionPath),
      'check-knowledge': () => checkKnowledgeCommand(args, ctx, conceptionPath),
      reopen: () => reopenProject(args, ctx, conceptionPath),
      'backfill-closed': () => backfillClosed(args, ctx, conceptionPath),
      index: () => indexCommand(args, ctx, conceptionPath),
      create: () => createCommand(args, ctx, conceptionPath),
      'scan-promotions': () => scanPromotionsCommand(args, ctx, conceptionPath),
      'rewrite-headers': () => rewriteHeadersCommand(args, ctx, conceptionPath),
      rename: () => renameCommand(args, ctx, conceptionPath),
      export: async () => {
        // The export code and its fonts load for this verb only.
        const { exportCommand } = await import('./projects-export');
        await exportCommand(args, ctx, conceptionPath);
      },
    },
    printHelp,
    universalHelp,
  );
}

function printHelp(verb: string | null): void {
  switch (verb) {
    case 'list':
      writeBlock([
        'condash projects list [--status <s>] [--kind <k>] [--apps <a,b>] [--branch <br>] [--parent <slug>] [--next <n>] [--sort <s>]',
        '',
        'List projects, filtered + sorted.',
        '',
        'Optional:',
        '  --status   CSV of {now, review, later, backlog, done}.',
        '  --kind     CSV of {project, incident, document}.',
        '  --apps     CSV of app names; matches if any overlap.',
        '  --branch   Exact branch match.',
        '  --parent   Slug of a parent item; lists its spin-off subprojects.',
        '  --next     CSV of {user, agent, working, blocked}; also prints the reason and',
        '             the blocking projects under each project.',
        '  --sort     status (default) | slug | date',
        '',
        'Examples:',
        '  condash projects list',
        '  condash projects list --status now,review --sort date',
        '  condash projects list --next user',
        '  condash projects list --parent 2026-07-15-checkout-revamp',
      ]);
      return;
    case 'read':
      writeBlock([
        'condash projects read <slug> [--with-notes]',
        '',
        'Read a project README + parsed metadata.',
        '',
        'Optional:',
        '  --with-notes   Also include the contents of the notes: .md and .mdx as written,',
        '                 .note.html as its visible text.',
        '',
        'Examples:',
        '  condash projects read condash-cli-ux-fixes',
        '  condash projects read condash-cli-ux-fixes --with-notes --json',
      ]);
      return;
    case 'activity':
      writeBlock([
        'condash projects activity [--begin <YYYY-MM-DD>] [--end <YYYY-MM-DD>] [--format md]',
        '',
        'Generic project-tree activity over a date range: every `## Timeline` beat parsed',
        'into items + dated events + day/week/month/app indices. `--json` is the reusable',
        'data layer (digest tooling, dashboards); plain output is a summary.',
        '',
        'Optional:',
        '  --begin    Inclusive start date (default: 6 days before --end).',
        '  --end      Inclusive end date (default: today).',
        '  --format   md → a no-frills markdown digest instead of the summary line.',
        '',
        'Examples:',
        '  condash projects activity --begin 2026-06-01 --end 2026-06-07 --json',
        '  condash projects activity --format md',
      ]);
      return;
    case 'resolve':
      writeBlock([
        'condash projects resolve <slug>',
        '',
        'Resolve a slug to its absolute item path.',
        '',
        'Examples:',
        '  condash projects resolve condash-cli-ux-fixes',
      ]);
      return;
    case 'search':
      writeBlock([
        'condash projects search <query> [--status <s>] [--kind <k>] [--limit <n>]',
        '',
        'Full-text search restricted to project READMEs/notes.',
        '',
        'Optional:',
        '  --status   CSV of statuses to filter by.',
        '  --kind     CSV of kinds to filter by.',
        '  --limit    Maximum hits to return (default: 50).',
        '',
        'Examples:',
        '  condash projects search "dirty marker"',
        '  condash projects search retention --status now,review --limit 20',
      ]);
      return;
    case 'validate':
      writeBlock([
        'condash projects validate [<slug> | --all | --path <readme>]',
        '',
        'Validate one or many project READMEs against the canonical header schema.',
        '',
        'Optional:',
        '  --all          Validate every project README.',
        '  --path <p>     Validate one specific README (must resolve inside <conception>/projects/).',
        '',
        'Examples:',
        '  condash projects validate condash-cli-ux-fixes',
        '  condash projects validate --all --json',
      ]);
      return;
    case 'status':
      writeBlock([
        'condash projects status <get|set> <slug> [<value>] [--summary <text>]',
        '',
        'Get or set the **Status** field. On set, --summary appends a Timeline entry on done-edges.',
        '',
        'Optional:',
        '  --summary   Annotate the Timeline entry written on done-edges.',
        '',
        'Examples:',
        '  condash projects status get condash-cli-ux-fixes',
        '  condash projects status set condash-cli-ux-fixes review',
        '  condash projects status set condash-cli-ux-fixes done --summary "shipped via PR #42"',
      ]);
      return;
    case 'next':
      writeBlock([
        'condash projects next set <slug> <value> [--reason <text>] [--by <slug-a>,<slug-b>]',
        'condash projects next clear <slug>',
        '',
        'State who or what moves a project next. `set` replaces the value, the reason and',
        'the blocking projects together; `clear` removes all three.',
        '',
        'Values:',
        '  user      Only the user can move it: a decision, a test, an approval, a release.',
        '            Needs --reason.',
        '  agent     An agent could start or continue. It is not a permission to start.',
        '  working   An agent is on it now.',
        '  blocked   Something else must come first. Needs --reason, --by or both.',
        '',
        'Optional:',
        '  --reason   One line that says why, between quotes. Write --reason="--…" when it',
        '             starts with two dashes.',
        '  --by       CSV of the projects that must be done first; only with blocked.',
        '             Once all of them are done, condash shows the block as lifted.',
        '',
        'Not possible on a done project, nor on a README without a YAML header.',
        '',
        'Examples:',
        '  condash projects next set fix-login user --reason "Choose option A or B in note 02"',
        '  condash projects next set new-cart blocked --by new-api,new-schema',
        '  condash projects next clear fix-login',
      ]);
      return;
    case 'close':
      writeBlock([
        'condash projects close <slug> [--status <s>] [--summary <text>] [--knowledge-checked] [--no-touch-dirty]',
        '',
        'Flip status to done + append a closing Timeline entry; warn on leftover branch/worktree.',
        'Use --knowledge-checked only after the editorial knowledge-promotion review;',
        'it appends the acknowledgement marker after Closed. as the last Timeline entry.',
        '',
        'Optional:',
        '  --status           Override target status (default: done).',
        '  --summary          Annotate the Timeline entry.',
        '  --knowledge-checked  With a done target, acknowledge a completed review; append its marker last.',
        '  --no-touch-dirty   Skip touching the projects dirty marker.',
        '',
        'Examples:',
        '  condash projects close condash-cli-ux-fixes',
        '  condash projects close condash-cli-ux-fixes --summary "shipped"',
        '  condash projects close condash-cli-ux-fixes --knowledge-checked',
      ]);
      return;
    case 'reopen':
      writeBlock([
        'condash projects reopen <slug> [--status <s>] [--summary <text>]',
        '',
        'Flip status from done back to --status (default: now) + append a reopen Timeline entry.',
        '',
        'Optional:',
        '  --status    Target status (default: now). `done` is rejected.',
        '  --summary   Annotate the Timeline entry.',
        '',
        'Examples:',
        '  condash projects reopen condash-cli-ux-fixes',
        '  condash projects reopen condash-cli-ux-fixes --status review',
        '  condash projects reopen condash-cli-ux-fixes --summary "follow-up came due"',
      ]);
      return;
    case 'backfill-closed':
      writeBlock([
        'condash projects backfill-closed [--dry-run]',
        '',
        'One-shot: append `Closed.` Timeline entries to legacy done items missing one.',
        'Date is taken from `git log -1` on the README, falling back to mtime.',
        '',
        'Optional:',
        '  --dry-run   Preview without writing.',
        '',
        'Examples:',
        '  condash projects backfill-closed --dry-run',
        '  condash projects backfill-closed',
      ]);
      return;
    case 'index':
      writeBlock([
        'condash projects index [--dry-run] [--rewrite-aggregated]',
        '',
        'Regenerate projects/index.md + month indexes.',
        '',
        'Optional:',
        '  --dry-run                Preview without writing.',
        '  --rewrite-aggregated     One-shot: re-derive every aggregated bullet.',
        '',
        'Examples:',
        '  condash projects index',
        '  condash projects index --dry-run --json',
      ]);
      return;
    case 'create':
      writeBlock([
        'condash projects create --kind <kind> --slug <slug> --title <text> [--apps <a,b>] [flags]',
        '',
        'Create a new item under projects/YYYY-MM/<slug>/.',
        '',
        'Required:',
        '  --kind     project | incident | document',
        '  --slug     lowercase letters, digits, hyphens',
        '  --title    free text',
        '',
        'Optional:',
        '  --apps                comma-separated app list (e.g. condash,knoten)',
        '  --branch              git branch name',
        '  --base                base branch for PRs (default: main)',
        '  --parent              slug of the parent plan this spins off from',
        '  --status              now | review | later | backlog  (default: now)',
        '  --date                YYYY-MM-DD (default: today)',
        '  --severity            low | medium | high           (incidents only)',
        '  --severity-impact     free text                     (incidents only)',
        '  --environment         PROD | STAGING | DEV          (incidents only)',
        '',
        'Examples:',
        '  condash projects create --kind project --slug fix-x --title "Fix X" --apps condash',
        '  condash projects create --kind project --slug y --title "Y" --apps a,b --status later',
        '  condash projects create --kind document --slug z --title "Z"',
      ]);
      return;
    case 'check-knowledge':
      writeBlock([
        'condash projects check-knowledge <slug> [--record]',
        '',
        'Default (no flags): signal only. Reports whether a done project still needs a',
        'knowledge-promotion check (its last timeline entry must be the marker). Mutates',
        'nothing — the actual promotion is the /knowledge skill job.',
        '',
        '  --record    Append a dated "Checked knowledge promotion" entry (today) to',
        '              <slug>. The mechanical recorder the skill calls AFTER a real review,',
        '              so the marker is never hand-typed; `close --knowledge-checked`',
        '              records it only for a done target.',
        '              There is no mass/backfill writer — a done project gets the marker',
        '              only once it has actually been reviewed.',
        '',
        'Examples:',
        '  condash projects check-knowledge condash-cli-ux-fixes',
        '  condash projects check-knowledge condash-cli-ux-fixes --record',
      ]);
      return;
    case 'scan-promotions':
      writeBlock([
        'condash projects scan-promotions <slug>',
        '',
        "Surface durable-finding candidates inside an item's notes/ for /knowledge promotion.",
        '',
        'Examples:',
        '  condash projects scan-promotions condash-cli-ux-fixes',
      ]);
      return;
    case 'rewrite-headers':
      writeBlock([
        'condash projects rewrite-headers [--dry-run]',
        '',
        'One-shot migration: convert legacy bold-prose headers to YAML frontmatter.',
        '',
        'Optional:',
        '  --dry-run   Preview without writing.',
        '',
        'Examples:',
        '  condash projects rewrite-headers --dry-run',
      ]);
      return;
    case 'rename':
      writeBlock([
        'condash projects rename <old-slug> <new-slug> [--dry-run]',
        '',
        'Move an item dir and rewrite every inbound reference across the tree.',
        'The date prefix and month directory never change. The full dated slug',
        '(YYYY-MM-DD-<kebab>) is the match key everywhere — renaming `-foo` never',
        'touches `-foo-bar`. Short-form wikilinks ([[foo]]) are deliberately not',
        'rewritten: they match on substrings of the tail and would silently',
        'retarget unrelated items.',
        '',
        'Rewritten shapes:',
        '  [[YYYY-MM-DD-slug]] / [[…|label]] / [[…#anchor]] / [[…/path]] wikilinks,',
        '  parent: / **Parent**: and next_blocked_by: header fields, and',
        '  projects/<month>/<slug>/ path text (relative links, backticked citations,',
        '  Verified stamps) in .md/.mdx under projects/, knowledge/ and docs/, generated',
        '  index.md files excluded (those regenerate).',
        '',
        '<old-slug>  any resolver form (full / short / month-qualified).',
        '<new-slug>  the new kebab tail, same rule `create` validates.',
        '',
        'Optional:',
        '  --dry-run   Print every planned edit as `file:line old → new` plus the',
        '              move; change nothing.',
        '',
        'Examples:',
        '  condash projects rename 2026-10-12-old-slug new-slug --dry-run',
        '  condash projects rename old-slug new-slug --json',
      ]);
      return;
    case 'export':
      writeBlock([
        'condash projects export <slug> --output <file>',
        '',
        'Write a project as one HTML file that works offline and has no script: the README,',
        'then the .md, .mdx and .note.html files directly in notes/, with a list of them.',
        'Nothing is read from local/. Images are in the file; other files are only named.',
        '',
        'Read what the command prints before you send the file. It lists the notes, the',
        'images and links from outside the project, the links that became text, the images',
        'that are missing, the files that are only named, and the absolute paths in the',
        'text. It finds the usual paths, maybe not all. --json gives the same.',
        '',
        'Required:',
        '  --output   File to write, from the current directory. An existing file is',
        '             replaced. It cannot be a note (.md, .mdx or .note.html), an image',
        '             of the project that the file holds, or a symbolic link to one.',
        '',
        'An HTML visual note with errors stops the export, with exit code 3, and so does a',
        'file that would exceed 30 MB. MDX notes and Mermaid diagrams stay as text: export',
        'from the app to draw them.',
        '',
        'Examples:',
        '  condash projects export condash-cli-ux-fixes --output /tmp/fixes.html',
      ]);
      return;
    default:
      printSubHelp();
  }
}

function writeBlock(lines: string[]): void {
  process.stdout.write(renderHelp(lines));
}

function printSubHelp(): void {
  process.stdout.write(
    renderHelp([
      'condash projects <verb> [args]',
      '',
      'Verbs:',
      '  list             List projects (filters: --status --kind --apps --branch --next).',
      '  read             Read a project README + metadata.',
      '  activity         Range activity (timeline events + rollups); --json data layer.',
      '  resolve          Resolve a slug to its absolute path.',
      '  search           Search project READMEs and notes.',
      '  validate         Validate header(s) against canonical enums.',
      '  status           get|set the **Status** field.',
      '  next             set|clear who or what moves a project next.',
      '  close            Flip status to done + append closing Timeline entry.',
      '  check-knowledge  Signal whether a done project needs a check; --record after one.',
      '  reopen           Flip status from done back to --status (default: now).',
      '  backfill-closed  One-shot: append `Closed.` to legacy done items.',
      '  index            Regenerate projects/index.md + month indexes.',
      '  create           Create a new item.',
      '  rename           Move an item dir + rewrite every inbound reference.',
      '  export           Write the README and the notes as one HTML file.',
      '  scan-promotions  Surface durable-finding candidates inside notes/.',
      '  rewrite-headers  One-shot: convert legacy bold-prose headers to YAML.',
    ]),
  );
}
