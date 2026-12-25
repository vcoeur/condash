const OPENABLE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

// Native dialogs neither scroll nor reliably wrap a long word, so the address
// is broken into lines and its size bounded to what fits on a screen.
const ADDRESS_LINE_LENGTH = 60;
const MAX_SHOWN_LENGTH = 1800;
const SHOWN_START_LENGTH = 1080;
const SHOWN_END_LENGTH = 600;

/**
 * Normalise an address requested by an embedded document.
 *
 * @param rawAddress Address as the document gave it.
 * @returns The normalised address, or null when it may not be opened.
 */
export function parseOpenableAddress(rawAddress: string): string | null {
  if (!URL.canParse(rawAddress)) return null;
  const url = new URL(rawAddress);
  return OPENABLE_PROTOCOLS.has(url.protocol) ? url.href : null;
}

function breakIntoLines(text: string): string {
  const lines: string[] = [];
  for (let start = 0; start < text.length; start += ADDRESS_LINE_LENGTH) {
    lines.push(text.slice(start, start + ADDRESS_LINE_LENGTH));
  }
  return lines.join('\n');
}

/**
 * Lay out an address for a native dialog. An address too long to show whole
 * keeps its start and its end, with the number of missing characters between.
 *
 * @param address Address to show.
 * @returns The text to display.
 */
export function formatAddressForQuestion(address: string): string {
  if (address.length <= MAX_SHOWN_LENGTH) return breakIntoLines(address);
  const hiddenLength = address.length - SHOWN_START_LENGTH - SHOWN_END_LENGTH;
  return [
    breakIntoLines(address.slice(0, SHOWN_START_LENGTH)),
    `[… ${hiddenLength} characters not shown …]`,
    breakIntoLines(address.slice(-SHOWN_END_LENGTH)),
  ].join('\n');
}

/**
 * Build the only way out of an embedded document to the system browser: the
 * user must accept each address. Requests made while a question is open are
 * dropped, so a script cannot stack dialogs.
 *
 * @param actions `confirm` asks the user about an address; `open` opens it.
 * @returns A function that handles one requested address.
 */
export function createExternalAddressGate<Asker>(actions: {
  confirm: (address: string, asker: Asker) => Promise<boolean>;
  open: (address: string) => Promise<void>;
}): (rawAddress: string, asker: Asker) => Promise<void> {
  let questionOpen = false;
  return async (rawAddress, asker) => {
    const address = parseOpenableAddress(rawAddress);
    if (address === null || questionOpen) return;
    questionOpen = true;
    try {
      if (await actions.confirm(address, asker)) await actions.open(address);
    } finally {
      questionOpen = false;
    }
  };
}
