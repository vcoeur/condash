import type { KnowledgeNode, Project } from '@shared/types';
import { shortSlug } from '@shared/projects';

export interface WikiTarget {
  path: string;
  title: string;
}

/**
 * Flatten the projects + knowledge trees into a slug → target[] map. Multiple
 * matches are kept so the modal can disambiguate (or pick a default).
 */
export function buildSlugIndex(
  projects: readonly Project[],
  knowledgeRoot: KnowledgeNode | null,
): Map<string, WikiTarget[]> {
  const idx = new Map<string, WikiTarget[]>();

  const push = (slug: string, target: WikiTarget): void => {
    const existing = idx.get(slug);
    if (existing) existing.push(target);
    else idx.set(slug, [target]);
  };

  for (const p of projects) {
    push(p.slug, { path: p.path, title: p.title });
    const stripped = shortSlug(p.slug);
    if (stripped !== p.slug) push(stripped, { path: p.path, title: p.title });
  }

  if (knowledgeRoot) {
    walkKnowledge(knowledgeRoot, push);
  }

  return idx;
}

function walkKnowledge(
  node: KnowledgeNode,
  push: (slug: string, target: WikiTarget) => void,
): void {
  if (node.kind === 'file') {
    const base = node.name.replace(/\.md$/i, '');
    push(base, { path: node.path, title: node.title });
  } else if (node.children) {
    for (const child of node.children) walkKnowledge(child, push);
  }
}
