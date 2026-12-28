import { errorMessage } from '../error-message';

/**
 * Report the background saves of one thing that fail. A broken settings file refuses each
 * of them, so the same failure is told once, until a save succeeds.
 *
 * @param what What could not be done, for the user: "Could not persist layout".
 * @returns What to give each save to.
 */
export function createSaveReport(
  flashToast: (msg: string, kind: 'error') => void,
  what: string,
): (save: Promise<unknown>) => void {
  let told: string | null = null;
  return (save) =>
    void save.then(
      () => (told = null),
      (err) => {
        const message = `${what}: ${errorMessage(err)}`;
        if (message !== told) flashToast(message, 'error');
        told = message;
      },
    );
}
