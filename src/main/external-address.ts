const WEB_PROTOCOLS = new Set(['http:', 'https:']);
const MAIL_RECIPIENT_FIELDS = new Set(['to', 'cc', 'bcc']);

// Native dialogs neither scroll nor reliably wrap a long word, so a text is
// broken into lines and its size bounded to what fits on a screen.
const LINE_LENGTH = 60;
const DESTINATION_LIMIT = { start: 240, end: 240 };
const ADDRESS_LIMIT = { start: 720, end: 480 };

/**
 * Normalise an address requested by an embedded document. A web address with a
 * user name or password is refused: that part can pass for the host.
 *
 * @param rawAddress Address as the document gave it.
 * @returns The normalised address, or null when it may not be opened.
 */
export function parseOpenableAddress(rawAddress: string): string | null {
  if (!URL.canParse(rawAddress)) return null;
  const url = new URL(rawAddress);
  if (url.protocol === 'mailto:') return url.href;
  if (!WEB_PROTOCOLS.has(url.protocol) || url.username || url.password) return null;
  return url.href;
}

function breakIntoLines(text: string): string {
  const lines: string[] = [];
  for (let start = 0; start < text.length; start += LINE_LENGTH) {
    lines.push(text.slice(start, start + LINE_LENGTH));
  }
  return lines.join('\n');
}

/** Break a text into lines; one over the limit keeps only its start and end. */
function layOut(text: string, limit: { start: number; end: number }): string {
  const hiddenLength = text.length - limit.start - limit.end;
  if (hiddenLength <= 0) return breakIntoLines(text);
  return [
    breakIntoLines(text.slice(0, limit.start)),
    `[… ${hiddenLength} characters not shown …]`,
    breakIntoLines(text.slice(-limit.end)),
  ].join('\n');
}

function mailRecipients(url: URL): string {
  const fields = url.search.slice(1).split('&');
  const recipientFields = fields.filter((field) => {
    const [name] = new URLSearchParams(field).keys();
    return MAIL_RECIPIENT_FIELDS.has(name?.toLowerCase());
  });
  return [url.pathname, ...recipientFields].filter(Boolean).join(', ');
}

/**
 * Describe an address for a native dialog: where it goes, on its own lines,
 * then the address itself. The host shows in the ASCII form that `URL` gives,
 * so letters of another alphabet cannot imitate a known name.
 *
 * @param address Address accepted by `parseOpenableAddress`.
 * @returns The text to display.
 */
export function describeAddress(address: string): string {
  const url = new URL(address);
  const [label, destination] =
    url.protocol === 'mailto:' ? ['Recipients', mailRecipients(url)] : ['Site', url.host];
  return [
    `${label}:`,
    layOut(destination || '(none)', DESTINATION_LIMIT),
    '',
    'Full address:',
    layOut(address, ADDRESS_LIMIT),
  ].join('\n');
}

/**
 * Build the only way out of an embedded document to the system browser: the
 * user must accept each address. Requests made while a question is open are
 * dropped, so a script cannot stack dialogs.
 *
 * The user can also block an asker. That lasts as long as the asker object, so
 * a page cannot lift it by navigating or reloading itself.
 *
 * @param actions `confirm` asks the user about an address; `isGone` tells
 *   whether the asker was closed, which cancels its pending request; `open`
 *   opens the address.
 * @returns A function that handles one requested address.
 */
export function createExternalAddressGate<Asker extends object>(actions: {
  confirm: (address: string, asker: Asker) => Promise<{ accepted: boolean; block: boolean }>;
  isGone: (asker: Asker) => boolean;
  open: (address: string) => Promise<void>;
}): (rawAddress: string, asker: Asker) => Promise<void> {
  const blockedAskers = new WeakSet<Asker>();
  let questionOpen = false;
  return async (rawAddress, asker) => {
    const address = parseOpenableAddress(rawAddress);
    if (address === null || questionOpen || blockedAskers.has(asker)) return;
    questionOpen = true;
    try {
      const answer = await actions.confirm(address, asker);
      if (answer.block) blockedAskers.add(asker);
      if (answer.accepted && !actions.isGone(asker)) await actions.open(address);
    } finally {
      questionOpen = false;
    }
  };
}
