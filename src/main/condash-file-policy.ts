/**
 * Source expression that matches the folder of an address and what is below it.
 *
 * The path of a URL is already percent-encoded, except for the two characters
 * that would end a directive or a policy.
 */
function folderSource(address: string): string {
  const { host, pathname } = new URL(address);
  const folder = pathname.slice(0, pathname.lastIndexOf('/') + 1);
  return `condash-file://${host}${folder.replace(/[;,]/g, encodeURIComponent)}`;
}

/**
 * Content policy for one `condash-file://` answer.
 *
 * A previewed HTML or SVG file is untrusted. Its scripts run in an opaque
 * origin, without network, and load files only from the page's own folder and
 * below. They can read much of what they load there: Electron serves custom
 * schemes without marking an answer as cross-origin, so Chromium hides neither
 * script errors, nor style rules, nor canvas pixels.
 *
 * @param address Address the answer is for.
 * @returns The value of the `Content-Security-Policy` header.
 */
export function contentPolicyFor(address: string): string {
  const folder = folderSource(address);
  return [
    'sandbox allow-scripts',
    "default-src 'none'",
    `script-src ${folder} 'unsafe-inline'`,
    `style-src ${folder} data: blob: 'unsafe-inline'`,
    `img-src ${folder} data: blob:`,
    `font-src ${folder} data: blob:`,
    `media-src ${folder} data: blob:`,
    // Workers would otherwise inherit script-src, not default-src.
    "worker-src 'none'",
    // These two never inherit default-src.
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

/**
 * Copy a protocol answer with the headers that guard a previewed page added.
 *
 * @param response Answer to guard; its status and other headers are kept.
 * @param address Address the answer is for.
 * @returns The guarded answer.
 */
export function guardAnswer(response: Response, address: string): Response {
  const headers = new Headers(response.headers);
  headers.set('Content-Security-Policy', contentPolicyFor(address));
  // Otherwise any text file loads as a script, and shows a word in its error.
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
