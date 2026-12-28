import type { MessageBoxOptions } from 'electron';
import { constants, promises as fs } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { BrokenSettingsError, readSettingsStrictly, settingsPath } from './settings';

type Answer = 'defaults' | 'again' | 'quit';

/** What is wrong with settings.json, in plain words and never with what it holds; null when
 *  the app can start with it, or without it. */
async function findProblem(path: string): Promise<string | null> {
  try {
    await readSettingsStrictly(path);
    return null;
  } catch (err) {
    if (err instanceof BrokenSettingsError) return `The file is broken: ${err.detail}.`;
    const { code } = err as NodeJS.ErrnoException;
    if (code === 'EACCES' || code === 'EPERM')
      return 'The file cannot be read: you do not have permission to read it.';
    if (code === 'EISDIR') return 'The file cannot be read: it is a folder.';
    return `The file cannot be read (${code ?? 'unknown error'}).`;
  }
}

const canRename = (path: string): Promise<boolean> =>
  fs.access(dirname(path), constants.W_OK | constants.X_OK).then(
    () => true,
    () => false,
  );

/** @param keptAs The name the file is kept under; null when it cannot be renamed. */
function questionAbout(
  path: string,
  problem: string,
  keptAs: string | null,
): { options: MessageBoxOptions; answers: Answer[] } {
  const [offer, answers, buttons]: [string, Answer[], string[]] =
    keptAs === null
      ? [
          'It cannot be renamed either, so condash cannot start with the defaults. ' +
            'Repair the file or its permissions, then try again.',
          ['again', 'quit'],
          ['Try again', 'Quit'],
        ]
      : [
          `“Start with the defaults” keeps the file in the same folder, as ${keptAs}.\n` +
            '“Quit” changes nothing, so that you can repair the file.',
          ['defaults', 'quit'],
          ['Start with the defaults', 'Quit'],
        ];
  const quit = answers.indexOf('quit');
  return {
    options: {
      type: 'warning',
      title: 'condash',
      message: 'condash cannot use your settings file',
      detail: `${path}\n\n${problem}\n\n${offer}`,
      buttons,
      defaultId: quit,
      cancelId: quit,
      noLink: true,
    },
    answers,
  };
}

/**
 * Whether the app may start. While settings.json cannot be used, the user is asked, and
 * nothing is moved or written without an answer that says so. Called once, before anything
 * reads or writes settings.
 *
 * @param ask Shows a question and resolves to the index of the button pressed.
 */
export async function canStart(
  ask: (question: MessageBoxOptions) => Promise<number>,
): Promise<boolean> {
  const path = settingsPath();
  let isRenameRefused = false;
  for (;;) {
    const problem = await findProblem(path);
    if (problem === null) return true;
    const isMovable: boolean = !isRenameRefused && (await canRename(path));
    const keptAs: string | null = isMovable ? `${basename(path)}.corrupt-${Date.now()}` : null;
    const { options, answers } = questionAbout(path, problem, keptAs);
    const answer = answers[await ask(options)] ?? 'quit';
    if (answer === 'quit') return false;
    isRenameRefused = false;
    // The user, or another condash, may have repaired the file during the question.
    if (answer === 'defaults' && keptAs !== null && (await findProblem(path)) !== null) {
      isRenameRefused = await fs.rename(path, join(dirname(path), keptAs)).then(
        () => false,
        () => true,
      );
    }
  }
}
