/**
 * Content policy sent with every `condash-file://` answer.
 *
 * A previewed HTML or SVG file is untrusted: its scripts may run, but in an
 * opaque origin that can neither read conception files nor reach the network.
 */
export const CONDASH_FILE_CONTENT_POLICY = [
  'sandbox allow-scripts',
  "default-src 'none'",
  "script-src condash-file: 'unsafe-inline'",
  "style-src condash-file: data: blob: 'unsafe-inline'",
  'img-src condash-file: data: blob:',
  'font-src condash-file: data: blob:',
  'media-src condash-file: data: blob:',
  // Workers would otherwise inherit script-src, not default-src.
  "worker-src 'none'",
  // These two never inherit default-src.
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/**
 * Copy a protocol answer with the content policy added.
 *
 * @param response Answer to guard; its status and other headers are kept.
 * @returns The guarded answer.
 */
export function withContentPolicy(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('Content-Security-Policy', CONDASH_FILE_CONTENT_POLICY);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
