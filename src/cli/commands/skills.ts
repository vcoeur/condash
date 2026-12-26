/**
 * `condash skills <list|install|status|validate>`
 *
 * Single CLI verb for everything condash drops into a conception:
 *
 *   - **Agent skills** under `<dest>/.agents/skills/<name>/` — `SKILL.md`
 *     (+ optional task `.md` files and an optional `SKILL.<harness>.md`
 *     overlay), placed verbatim. condash no longer compiles to per-harness
 *     dirs; the harness launcher renders them per agent at run time.
 *   - **The `AGENTS.md` marker region** — condash regenerates everything from
 *     line 1 through `<!-- end condash agents -->` on install and preserves the
 *     user-owned tail.
 *   - **The files in `SHIPPED_FILES`** — one whole file, the
 *     `.claude/hooks/knowledge-retrieve-reminder.sh` hook.
 *
 * Skill sources and shipped files flow through one manifest at
 * `<dest>/.agents/.condash-skills.json` (v3 schema: `skills.<name>.source` +
 * `files.<path>`). `AGENTS.md` is deterministic (the marker is the boundary)
 * and not manifest-tracked.
 *
 * Positionals accept a skill name (`pr`, `knowledge`, …), a shipped file path
 * or `AGENTS.md`. With no positionals, everything installs. Unknown
 * positionals error.
 *
 * Flags:
 *
 *   `--dest <path>`   retargets the install dir (default: conception root or cwd).
 *   `--force`         override refuse-on-edit.
 *   `--diff`          show a unified diff per refused item.
 *   `--prune`         drop manifest entries whose shipped source has been removed.
 *   `--dry-run`       report what would be written without touching disk.
 *
 * This file is a thin dispatcher. Implementation lives in:
 *
 *   skills-shipped.ts  — shipped-tree readers + dest resolution + constants
 *   skills-manifest.ts — skill-namespace manifest mutations (prune)
 *   skills-install.ts  — the install verb
 *   skills-status.ts   — list / status / validate verbs
 */

import { CliError, ExitCodes, type OutputContext } from '../output';
import { type ParsedArgs } from '../parser';
import { renderHelp } from '../help';
import { installRepo } from './skills-install';
import { listRepo, repoStatus, validateSkills } from './skills-status';

export async function runSkills(
  verb: string | null,
  args: ParsedArgs,
  ctx: OutputContext,
  universalHelp = false,
): Promise<void> {
  if (verb === 'help') {
    printHelp(args.positional[0] ?? null);
    return;
  }
  if (universalHelp) {
    printHelp(verb);
    return;
  }
  switch (verb) {
    case null:
    case 'list':
      return await listRepo(args, ctx);
    case 'install':
      return await installRepo(args, ctx);
    case 'status':
      return await repoStatus(args, ctx);
    case 'validate':
      return await validateSkills(args, ctx);
    default:
      throw new CliError(ExitCodes.USAGE, `Unknown skills verb: ${verb}`);
  }
}

function printHelp(verb: string | null): void {
  switch (verb) {
    case 'list':
      process.stdout.write(
        renderHelp([
          'condash skills list [--dest <path>]',
          '',
          'List shipped skills + top-level files (and their install status).',
          '',
          'Optional:',
          '  --dest <path> Override destination (default: resolved conception).',
          '',
          'Examples:',
          '  condash skills list',
        ]),
      );
      return;
    case 'install':
      process.stdout.write(
        renderHelp([
          'condash skills install [<skill-or-file>...] [--dest <path>]',
          '                       [--force] [--diff] [--dry-run] [--prune]',
          '',
          'Install (or refresh) shipped skills into the conception:',
          '  - skill sources under .agents/skills/<name>/ (SKILL.md + tasks + overlays),',
          '  - the AGENTS.md marker region (head regenerated, tail preserved),',
          '  - the hook script .claude/hooks/knowledge-retrieve-reminder.sh.',
          'Refuses to overwrite user-edited skill sources or the hook unless --force.',
          'Deletes a file that a skill no longer ships, unless you edited it or another',
          'file of the skill is refused. With no positionals, also deletes a skill that is no',
          'longer shipped. All its files stay while you have an edited one among them, or',
          'while the skill that replaces it is refused; the output says what to do.',
          '',
          'When a newer condash installed them, leaves the files that git shares and says',
          'to update condash. Files that git ignores are installed, with a warning.',
          '',
          'Positionals: a skill name, `AGENTS.md` or the hook path. None = everything.',
          '',
          'Optional:',
          '  --dest <path> Override destination.',
          '  --force       Overwrite edited files, and those of a newer condash.',
          '  --diff        Show a unified diff per refused item.',
          '  --dry-run     Report what would change; touch nothing.',
          '  --prune       Stop tracking files that are no longer shipped.',
          '                With a skill name, only for that skill.',
          '',
          'Examples:',
          '  condash skills install',
          '  condash skills install pr knowledge --diff',
          '  condash skills install AGENTS.md',
        ]),
      );
      return;
    case 'status':
      process.stdout.write(
        renderHelp([
          'condash skills status [--dest <path>]',
          '',
          'Per-skill / per-file install state (tracked, edited, missing on source, or',
          'from a newer condash).',
          '',
          'Examples:',
          '  condash skills status',
          '  condash skills status --json',
        ]),
      );
      return;
    case 'validate':
      process.stdout.write(
        renderHelp([
          'condash skills validate [--dest <path>]',
          '',
          'Lint shipped skills (each must have a SKILL.md with a description).',
          '',
          'Examples:',
          '  condash skills validate',
        ]),
      );
      return;
    default:
      printSubHelp();
  }
}

function printSubHelp(): void {
  process.stdout.write(
    renderHelp([
      'condash skills <verb> [args]',
      '',
      'Verbs:',
      '  list       List shipped skills + top-level files.',
      '  install    Install (or refresh) shipped artefacts.',
      '  status     Per-skill / per-file install state.',
      '  validate   Lint shipped skills.',
    ]),
  );
}
