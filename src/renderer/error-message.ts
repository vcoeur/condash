/** Strip the Electron IPC wrapper ("Error invoking remote method '…': Error:
 * <msg>") down to the handler's own message. */
export function errorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const idx = raw.lastIndexOf('Error: ');
  return idx === -1 ? raw : raw.slice(idx + 'Error: '.length);
}
