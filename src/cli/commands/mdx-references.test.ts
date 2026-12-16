import { promises as fs } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderBlocksDoc } from '../../shared/plan-blocks/blocks-doc';

/**
 * Drift guard for the `/visual` skill's shipped block vocabulary:
 * `visual/blocks.md` is exactly `renderBlocksDoc()` output, so the registry
 * (parser + viewer + CLI) and the authored skill text can never disagree about
 * the vocabulary. Regenerate with
 * `condash mdx blocks > conception-template/.agents/skills/visual/blocks.md`.
 */
describe('visual skill shipped references', () => {
  // Repo-relative, same as skills.test.ts — locateShippedSkillsRoot() keys
  // off the built CLI's __dirname, which doesn't exist under vitest.
  const skillsRoot = resolve(__dirname, '..', '..', '..', 'conception-template', '.agents/skills');

  it('visual/blocks.md matches the registry-generated document', async () => {
    const generated = renderBlocksDoc();
    const shipped = await fs.readFile(join(skillsRoot, 'visual', 'blocks.md'), 'utf8');
    expect(shipped.trim(), 'visual/blocks.md drifted from the registry').toBe(generated.trim());
  });

  it('states one question-form policy in SKILL.md, with document-quality.md pointing at it', async () => {
    // Issue #548 allowed per-section forms as a paraphrase pair pinned across
    // SKILL.md and document-quality.md; the 2026-12-16 revision made
    // per-section placement the rule for independent-section notes and gave
    // the policy a single home: SKILL.md states it, document-quality.md
    // points at it and keeps only its own quality bar (the open-question
    // audit). The pins stop the pendulum from swinging back either way —
    // one-form-per-document exclusivity, only-place exclusivity, and the
    // paraphrase returning to document-quality.md.
    const read = async (name: string): Promise<string> => {
      const raw = await fs.readFile(join(skillsRoot, 'visual', name), 'utf8');
      return raw.replace(/\s+/g, ' ');
    };

    const skill = await read('SKILL.md');
    expect(skill, 'SKILL.md: lost the per-section rule').toContain(
      'put one `question-form` below each decision section',
    );
    expect(skill, 'SKILL.md: lost the bottom-form cross-cutting case').toContain(
      'one bottom form collecting every single or cross-cutting decision',
    );
    expect(skill, 'SKILL.md: back to one-form-per-document exclusivity').not.toContain(
      'ONE bottom',
    );
    expect(skill, 'SKILL.md: back to only-place exclusivity').not.toContain(
      'the only place that enumerates',
    );

    const quality = await read('document-quality.md');
    expect(quality, 'document-quality.md: lost the pointer to the policy home').toContain(
      'open-questions rule in `SKILL.md`',
    );
    expect(quality, 'document-quality.md: lost the open-question audit').toContain(
      'committed with rationale or in a form with a recommended default',
    );
    expect(quality, 'document-quality.md: paraphrasing the policy again').not.toContain(
      'one `question-form` below each decision section',
    );
    expect(quality, 'document-quality.md: back to one-form-per-document exclusivity').not.toContain(
      'ONE bottom',
    );
    expect(quality, 'document-quality.md: back to only-place exclusivity').not.toContain(
      'the only place that enumerates',
    );

    // The registry description is what makes per-section forms safe — one
    // Save writes every form in the document — and blocks.md is its
    // drift-pinned render.
    expect(await read('blocks.md')).toContain('every form in the document');
  });
});
