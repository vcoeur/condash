import { isSectionMarker, type RawRepo } from '@shared/config-types';
import type { Agent } from '@shared/types';

/** Whether a repository says something, but not where it is. A blank one is still to be filled. */
export function isUnlocated(repo: RawRepo): boolean {
  if (typeof repo === 'string' || isSectionMarker(repo)) return false;
  const { name, path, ...others } = repo;
  if (name?.trim() || path?.trim()) return false;
  return Object.values(others).some((value) => value?.length);
}

/** What the check of `config-schema.ts` would refuse in an entry of the repositories. */
export function problemOfRepo(entry: RawRepo): string | undefined {
  if (typeof entry === 'string') return undefined;
  if (isSectionMarker(entry)) return entry.section.trim() ? undefined : 'a heading needs a text';
  if (isUnlocated(entry)) return 'a name or path is required';
  const hasWrongPart = entry.submodules?.some(isUnlocated);
  return hasWrongPart ? 'a name or path is required inside it' : undefined;
}

/** A launcher without an id is never offered. A blank one is still to be filled. One written
 *  by hand may lack any of its texts. */
export function problemOfLauncher({ id, label, command }: Partial<Agent>): string | undefined {
  const isIdMissing = !id?.trim() && (label?.trim() || command?.trim());
  return isIdMissing ? 'an id is required' : undefined;
}

function nameOfRepo(entry: RawRepo): string | undefined {
  if (typeof entry === 'string' || isSectionMarker(entry)) return undefined;
  const { name, path, handle, label, run } = entry;
  return name || path || (handle && `#${handle}`) || label || run;
}

interface ItemRules<Item> {
  problemOf: (item: Item) => string | undefined;
  /** What names a wrong item, which may lack its own name. */
  nameOf: (item: Item) => string | undefined;
}

/** The lists whose items can be wrong, by the key of their setting. */
const ITEM_RULES: Record<string, ItemRules<never>> = {
  repositories: { problemOf: problemOfRepo, nameOf: nameOfRepo },
  agents: { problemOf: problemOfLauncher, nameOf: (agent: Agent) => agent.label || agent.command },
};

/** The first wrong item of a list, and what to tell about it, its name included. */
export function findWrongItem(
  key: string,
  value: unknown,
): { index: number; problem: string } | undefined {
  const rules = ITEM_RULES[key];
  if (!rules || !Array.isArray(value)) return undefined;
  const items = value as never[];
  const index = items.findIndex((item) => rules.problemOf(item) !== undefined);
  if (index < 0) return undefined;
  const name = rules.nameOf(items[index]);
  const problem = rules.problemOf(items[index]);
  return { index, problem: `${name ? `“${name}”` : `item ${index + 1}`} — ${problem}.` };
}
