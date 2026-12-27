import type { Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

export const runRepoDir = (root: string): string => join(root, 'workspace', 'cedar');

/** `prepare` step: one repository, whose run executes `script` with bash. */
export async function seedCodeRun(root: string, script: string): Promise<void> {
  const repo = runRepoDir(root);
  await mkdir(repo, { recursive: true });
  await promisify(execFile)('git', ['init', '-b', 'main', repo]);
  await writeFile(join(repo, 'program.sh'), script);
  await writeFile(
    join(root, '.condash', 'settings.json'),
    JSON.stringify({
      workspace_path: join(root, 'workspace'),
      repositories: [{ name: 'cedar', run: '/bin/bash ./program.sh' }],
    }),
  );
}

/** Start that run from the Code pane, show its terminal and return its session id. */
export async function openCodeRun(window: Page): Promise<string> {
  await window
    .locator('.repo-row')
    .filter({ hasText: '#cedar' })
    .getByRole('button', { name: 'Run', exact: true })
    .click();
  await window.getByRole('tab', { name: /^Active runs / }).click();
  await window.locator('.code-run-head').click();
  return window.evaluate(
    async () => (await window.condash.termList()).find((session) => session.side === 'code')!.id,
  );
}
