import { promises as fs } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { toPosix } from '../../shared/path';
import { findProjectReadmes } from '../../main/walk';
import { readProjectNotes } from '../../main/project-notes';
import { parseReadme, parseReadmeWithHeader } from '../../main/parse';
import { parseReadmesWithDiskCache } from '../../main/parse-cache-disk';
import { search as searchAll } from '../../main/search';
import { type SearchHit } from '../../shared/types';
import { compareByStatusThenSlug, isBlockLifted } from '../../shared/projects';
import { formatSearchHitsHuman } from '../format-hits';
import { resolveSlug } from '../slug-resolver';
import { CliError, ExitCodes, emit, type OutputContext } from '../output';
import { parseHeader, validateHeader, validateBody, type HeaderFields } from '../../shared/header';
import { readHeader } from '../../main/header-io';
import { assertNoExtraFlags, parseCsvFlag, takeIntFlag, type ParsedArgs } from '../parser';
import { NOUN_FLAGS } from './projects';

interface ProjectListRow {
  slug: string;
  path: string;
  absPath: string;
  title: string;
  kind: string;
  status: string;
  apps: string[];
  branch: string | null;
  base: string | null;
  parent: string | null;
  next: string | null;
  nextReason: string | null;
  nextBlockedBy: string[];
  /** True when every blocking project is done. */
  nextLifted: boolean;
  date: string | null;
  closedAt: string | null;
  stepCounts: { todo: number; doing: number; done: number; blocked: number; dropped: number };
  deliverableCount: number;
  headerWarnings: { field: string; message: string }[];
}

export async function listProjects(
  args: ParsedArgs,
  ctx: OutputContext,
  conceptionPath: string,
): Promise<void> {
  const statusFilter = parseCsvFlag(args.flags.status);
  const kindFilter = parseCsvFlag(args.flags.kind);
  const appsFilter = parseCsvFlag(args.flags.apps);
  const nextFilter = parseCsvFlag(args.flags.next);
  const branchFilter = typeof args.flags.branch === 'string' ? args.flags.branch : null;
  // Resolve --parent leniently: a short slug maps to its canonical dated form,
  // an unresolvable value is matched literally (so filtering by a bogus parent
  // yields no rows rather than erroring the whole list).
  let parentFilter: string | null = null;
  if (typeof args.flags.parent === 'string' && args.flags.parent.trim()) {
    const raw = args.flags.parent.trim();
    parentFilter = await resolveSlug(conceptionPath, raw)
      .then((c) => c.slug)
      .catch(() => raw);
  }
  const sort = (args.flags.sort as string | undefined) ?? 'status';
  for (const k of ['status', 'kind', 'apps', 'branch', 'parent', 'next', 'sort'])
    delete args.flags[k];
  assertNoExtraFlags(args, NOUN_FLAGS);

  const readmes = await findProjectReadmes(conceptionPath);
  // Parse every README concurrently, but serve unchanged files from the
  // persistent `.condash/cache/` mtime-keyed cache so a fresh CLI process skips
  // the readFile + ~6-pass parse per hit (review finding S2). Output order and
  // per-row logic are unchanged — the returned array is in `readmes` order and
  // each `{ project, header }` is identical to a direct parse.
  const parsed = await parseReadmesWithDiskCache(conceptionPath, readmes);
  const statusBySlug = new Map(parsed.map(({ project }) => [project.slug, project.status]));
  const rows: ProjectListRow[] = [];
  for (let i = 0; i < readmes.length; i++) {
    const readme = readmes[i];
    const { project, header: headerFields } = parsed[i];
    const headerWarnings = validateHeader(headerFields, readme).warnings;

    if (statusFilter && !statusFilter.includes(project.status)) continue;
    if (kindFilter && !kindFilter.includes(project.kind)) continue;
    if (appsFilter && !appsFilter.some((app) => project.apps.includes(app))) continue;
    if (branchFilter && project.branch !== branchFilter) continue;
    if (parentFilter && project.parent !== parentFilter) continue;
    if (nextFilter && !(project.next && nextFilter.includes(project.next))) continue;

    // Build the CLI row from the shared `Project` shape (the GUI uses the same
    // one), decorated with the three fields the parser exposes only via the
    // header — `absPath`/`date`/`headerWarnings` — which the JSON-envelope
    // contract has long carried.
    // `dirname` strips the README filename with the platform separator — a
    // literal `/README.md` regex leaves a trailing `\README.md` on a native
    // Windows path, corrupting `path`/`absPath` and the `relative()` below.
    const itemDir = dirname(readme);
    rows.push({
      slug: project.slug,
      path: toPosix(relative(conceptionPath, itemDir)),
      absPath: itemDir,
      title: project.title,
      kind: project.kind,
      status: project.status,
      apps: project.apps,
      branch: project.branch,
      base: project.base,
      parent: project.parent,
      next: project.next,
      nextReason: project.nextReason,
      nextBlockedBy: project.nextBlockedBy,
      nextLifted: isBlockLifted(project, (slug) => statusBySlug.get(slug)),
      date: headerFields.date,
      closedAt: project.closedAt,
      stepCounts: project.stepCounts,
      deliverableCount: project.deliverableCount,
      headerWarnings,
    });
  }

  rows.sort(makeSorter(sort));
  emit(ctx, rows, (list) => formatListHuman(list, nextFilter ? statusBySlug : null));
}

/** The `next` fields as text: the state with its reason, then what blocks. */
function formatNextLines(
  item: Pick<ProjectListRow, 'next' | 'nextReason' | 'nextBlockedBy' | 'nextLifted'>,
  statusBySlug: ReadonlyMap<string, string>,
): string[] {
  const lines: string[] = [];
  if (item.next) {
    const lifted = item.nextLifted ? ' (no longer: every blocking project is done)' : '';
    const reason = item.nextReason ? ` — ${item.nextReason}` : '';
    lines.push(`Next:   ${item.next}${lifted}${reason}`);
  }
  if (item.nextBlockedBy.length > 0) {
    const blockers = item.nextBlockedBy.map((slug) => {
      const status = statusBySlug.get(slug);
      if (status === undefined) return `${slug} (not found)`;
      return status === 'done' ? `${slug} (done)` : slug;
    });
    lines.push(`Blocked by: ${blockers.join(', ')}`);
  }
  return lines;
}

function makeSorter(sort: string): (a: ProjectListRow, b: ProjectListRow) => number {
  if (sort === 'slug') return (a, b) => a.slug.localeCompare(b.slug);
  if (sort === 'date') return (a, b) => (b.date ?? '').localeCompare(a.date ?? '');
  // Default ('status'): same comparator the GUI Projects-pane list uses.
  return compareByStatusThenSlug;
}

/** @param statusBySlug given when each project's `next` lines are wanted too */
function formatListHuman(
  rows: ProjectListRow[],
  statusBySlug: ReadonlyMap<string, string> | null,
): string {
  if (rows.length === 0) return '(no projects match)\n';
  const widths = {
    status: Math.max(6, ...rows.map((r) => r.status.length)),
    kind: Math.max(4, ...rows.map((r) => r.kind.length)),
    title: Math.min(60, Math.max(5, ...rows.map((r) => r.title.length))),
  };
  const lines: string[] = [];
  for (const r of rows) {
    const apps = r.apps.length ? `[${r.apps.join(',')}]` : '';
    const branch = r.branch ? `(${r.branch})` : '';
    const title =
      r.title.length > widths.title ? r.title.slice(0, widths.title - 1) + '…' : r.title;
    lines.push(
      `${r.status.padEnd(widths.status)}  ${r.kind.padEnd(widths.kind)}  ${title.padEnd(widths.title)}  ${r.path}  ${apps}  ${branch}`.trimEnd(),
    );
    if (statusBySlug) lines.push(...formatNextLines(r, statusBySlug).map((line) => `  ${line}`));
  }
  return lines.join('\n') + '\n';
}

export async function readProject(
  args: ParsedArgs,
  ctx: OutputContext,
  conceptionPath: string,
): Promise<void> {
  const withNotes = args.flags['with-notes'] === true;
  delete args.flags['with-notes'];
  assertNoExtraFlags(args, NOUN_FLAGS);
  const slug = args.positional[0];
  if (!slug) throw new CliError(ExitCodes.USAGE, 'Usage: condash projects read <slug>');
  const candidate = await resolveSlug(conceptionPath, slug);
  const { project, header } = await parseReadmeWithHeader(candidate.readmePath);
  const blockerStatuses = await statusesOf(conceptionPath, project.nextBlockedBy);
  const data: Record<string, unknown> = {
    slug: candidate.slug,
    path: candidate.relPath,
    absPath: candidate.itemDir,
    title: project.title,
    kind: project.kind,
    status: project.status,
    date: header.date,
    closedAt: project.closedAt,
    apps: header.apps,
    branch: header.branch,
    base: header.base,
    parent: header.parent,
    next: project.next,
    nextReason: project.nextReason,
    nextBlockedBy: project.nextBlockedBy,
    nextLifted: isBlockLifted(project, (blocker) => blockerStatuses.get(blocker)),
    summary: project.summary,
    stepCounts: project.stepCounts,
    steps: project.steps,
    deliverables: project.deliverables,
    deliverableCount: project.deliverableCount,
    extra: header.extra,
  };
  if (withNotes) {
    const notes = await readProjectNotes(candidate.itemDir);
    data.notes = notes.map(({ relPath, content }) => ({ relPath, content }));
  }
  emit(ctx, data, (item) => formatReadHuman(item, blockerStatuses));
}

/** Status by slug of the projects among `slugs` that exist. */
async function statusesOf(
  conceptionPath: string,
  slugs: readonly string[],
): Promise<Map<string, string>> {
  const statuses = new Map<string, string>();
  if (slugs.length === 0) return statuses;
  for (const readme of await findProjectReadmes(conceptionPath)) {
    const slug = basename(dirname(readme));
    if (slugs.includes(slug)) statuses.set(slug, (await parseReadme(readme)).status);
  }
  return statuses;
}

function formatReadHuman(
  data: Record<string, unknown>,
  blockerStatuses: ReadonlyMap<string, string>,
): string {
  const lines: string[] = [];
  lines.push(`# ${data.title}`);
  lines.push('');
  lines.push(`Status: ${data.status}    Kind: ${data.kind}    Date: ${data.date ?? '(none)'}`);
  if (data.apps && Array.isArray(data.apps) && data.apps.length > 0) {
    lines.push(`Apps:   ${(data.apps as string[]).join(', ')}`);
  }
  if (data.branch) lines.push(`Branch: ${data.branch}`);
  if (data.base) lines.push(`Base:   ${data.base}`);
  if (data.parent) lines.push(`Parent: ${data.parent}`);
  lines.push(...formatNextLines(data as unknown as ProjectListRow, blockerStatuses));
  lines.push(`Path:   ${data.path}`);
  const counts = data.stepCounts as {
    todo: number;
    doing: number;
    done: number;
    blocked: number;
    dropped: number;
  };
  lines.push(
    `Steps:  ${counts.todo} todo, ${counts.doing} in-progress, ${counts.done} done, ${counts.blocked} blocked, ${counts.dropped} dropped`,
  );
  if (data.summary) {
    lines.push('');
    lines.push(String(data.summary));
  }
  return lines.join('\n') + '\n';
}

export async function resolveCommand(
  args: ParsedArgs,
  ctx: OutputContext,
  conceptionPath: string,
): Promise<void> {
  assertNoExtraFlags(args, NOUN_FLAGS);
  const slug = args.positional[0];
  if (!slug) throw new CliError(ExitCodes.USAGE, 'Usage: condash projects resolve <slug>');
  const candidate = await resolveSlug(conceptionPath, slug);
  emit(
    ctx,
    {
      slug: candidate.slug,
      path: candidate.relPath,
      absPath: candidate.itemDir,
      readmePath: candidate.readmePath,
    },
    (data) => `${(data as { absPath: string }).absPath}\n`,
  );
}

export async function searchProjects(
  args: ParsedArgs,
  ctx: OutputContext,
  conceptionPath: string,
): Promise<void> {
  // takeIntFlag (not the old parseIntFlag) so `--limit abc` is a usage
  // error instead of silently falling back to 50.
  const limit = takeIntFlag(args, 'limit') ?? 50;
  const statusFilter = parseCsvFlag(args.flags.status);
  const kindFilter = parseCsvFlag(args.flags.kind);
  for (const k of ['status', 'kind']) delete args.flags[k];
  assertNoExtraFlags(args, NOUN_FLAGS);
  const query = args.positional.join(' ');
  if (!query) throw new CliError(ExitCodes.USAGE, 'Usage: condash projects search <query>');

  // Restrict the backend to the projects scope — passing no scopes is
  // treated as "everything" and pays the on-disk logs disk-scan on every
  // invocation (the `condash search` verb documents this trap at
  // commands/search.ts:42-45). The project-only filter below makes this
  // semantically identical, just without the scan.
  const results = await searchAll(conceptionPath, query, ['projects']);
  const projectHits = results.hits.filter((h) => h.source === 'project');

  // Annotate hits with the matched item's header so the skill can triage.
  const enriched: (SearchHit & {
    headerKind?: string;
    headerStatus?: string;
    headerApps?: string[];
  })[] = [];
  const headerCache = new Map<string, HeaderFields>();
  for (const hit of projectHits) {
    if (enriched.length >= limit) break;
    const projectPath = hit.projectPath;
    if (!projectPath) {
      enriched.push(hit);
      continue;
    }
    let header = headerCache.get(projectPath);
    if (!header) {
      // readHeader can return null on a parse failure / missing README;
      // `as never` would smuggle the null through the type but every
      // downstream guard below expects it to be possible. Cast to the
      // honest union so the falsy check on the next line carries type
      // information through.
      const fetched = await readHeader(join(projectPath, 'README.md')).catch(
        () => null as Awaited<ReturnType<typeof readHeader>> | null,
      );
      if (fetched) {
        header = fetched;
        headerCache.set(projectPath, fetched);
      }
    }
    if (!header) {
      enriched.push(hit);
      continue;
    }
    if (statusFilter && (!header.status || !statusFilter.includes(header.status))) continue;
    if (kindFilter && (!header.kind || !kindFilter.includes(header.kind))) continue;
    enriched.push({
      ...hit,
      headerKind: header.kind ?? undefined,
      headerStatus: header.status ?? undefined,
      headerApps: header.apps,
    });
  }

  emit(
    ctx,
    {
      query,
      hits: enriched,
      totalBeforeFilter: projectHits.length,
      truncated: results.truncated,
    },
    (data) => formatSearchHuman(data as { hits: typeof enriched; query: string }, conceptionPath),
    [],
    { streamField: 'hits' },
  );
}

function formatSearchHuman(
  data: { hits: SearchHit[]; query: string },
  _conceptionPath: string,
): string {
  return formatSearchHitsHuman(data.hits, `(no project matches for "${data.query}")\n`);
}

export async function validateCommand(
  args: ParsedArgs,
  ctx: OutputContext,
  conceptionPath: string,
): Promise<void> {
  const all = args.flags.all === true;
  const explicitPath = typeof args.flags.path === 'string' ? args.flags.path : null;
  const slug = args.positional[0];
  for (const k of ['all', 'path']) delete args.flags[k];
  assertNoExtraFlags(args, NOUN_FLAGS);

  let readmes: string[];
  if (all) {
    readmes = await findProjectReadmes(conceptionPath);
  } else if (explicitPath) {
    // Path-traversal guard: --path is the one validate input where the
    // skill/user passes an arbitrary filesystem path, so we resolve and
    // require it to live under <conception>/projects/. Without this, a
    // skill bug or shell typo could point validate at an arbitrary
    // README on disk and we'd dutifully open it.
    const resolved = resolve(conceptionPath, explicitPath);
    const projectsRoot = resolve(conceptionPath, 'projects') + sep;
    if (!resolved.startsWith(projectsRoot)) {
      throw new CliError(
        ExitCodes.USAGE,
        `--path must point inside <conception>/projects/ (got ${explicitPath})`,
      );
    }
    readmes = [resolved];
  } else if (slug) {
    const candidate = await resolveSlug(conceptionPath, slug);
    readmes = [candidate.readmePath];
  } else {
    throw new CliError(
      ExitCodes.USAGE,
      'Usage: condash projects validate <slug> | --all | --path <readme-path>',
    );
  }

  const reports: {
    path: string;
    relPath: string;
    errors: { field: string; message: string }[];
    warnings: { field: string; message: string }[];
  }[] = [];
  let totalErrors = 0;

  for (const readme of readmes) {
    const raw = await fs.readFile(readme, 'utf8');
    const fields = parseHeader(raw);
    const v = validateHeader(fields, readme);
    const b = validateBody(raw);
    totalErrors += v.errors.length + b.errors.length;
    reports.push({
      path: readme,
      relPath: toPosix(relative(conceptionPath, readme)),
      errors: [...v.errors, ...b.errors],
      warnings: [...v.warnings, ...b.warnings],
    });
  }

  // Single envelope discipline: on errors, throw CliError so the dispatcher
  // emits ONE failure envelope carrying the reports — without this branch,
  // the success-path emit() would write a success envelope first and
  // consumers would see two JSON objects on a failed run (the previous bug
  // the v2.10.17 review caught).
  if (totalErrors > 0) {
    throw new CliError(ExitCodes.VALIDATION, `${totalErrors} validation error(s)`, {
      reports: reports.filter((r) => r.errors.length > 0),
      totalChecked: reports.length,
    });
  }

  emit(
    ctx,
    { reports, totalErrors, totalChecked: reports.length },
    (data) => {
      const d = data as { reports: typeof reports };
      const lines: string[] = [];
      for (const r of d.reports) {
        if (r.errors.length === 0 && r.warnings.length === 0) continue;
        lines.push(r.relPath);
        for (const e of r.errors) lines.push(`  ERROR  ${e.field}: ${e.message}`);
        for (const w of r.warnings) lines.push(`  warn   ${w.field}: ${w.message}`);
      }
      if (lines.length === 0) {
        return `OK (${d.reports.length} README${d.reports.length === 1 ? '' : 's'} checked)\n`;
      }
      return lines.join('\n') + '\n';
    },
    [],
    { streamField: 'reports' },
  );
}
