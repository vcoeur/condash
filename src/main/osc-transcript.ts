/**
 * Extractor for a **neutral "agent transcript over OSC"** protocol.
 *
 * Some full-screen TUIs (anything on the alternate screen) never leave their
 * conversation in the terminal grid — only the current frame is ever on
 * screen. To capture a clean transcript without parsing escape-sequence
 * redraws, a cooperating program may emit its transcript **in-band** as an OSC
 * escape the terminal ignores for display:
 *
 *   ESC ] 7373 ; agent-transcript ; <frameId> ; <i> ; <n> ; <base64piece> BEL
 *   (BEL = 0x07; the ST form `ESC \` is also accepted as the terminator)
 *
 * A frame's base64 payload may be split across `n` pieces (indices `0..n-1`)
 * to keep each OSC write small; this extractor reassembles them per
 * `frameId`, base64-decodes the concatenation, and parses a JSON frame:
 *
 *   { "v":1, "t":"msg", "sid":string, "mid":string,
 *     "role":"user"|"assistant", "text":string }
 *   { "v":1, "t":"end", "sid":string }
 *
 * This module is deliberately **harness-blind**: it knows only the generic OSC
 * protocol, never which program produced it. Any tool that speaks the protocol
 * gets a clean transcript captured; condash never special-cases a harness.
 *
 * Usage: feed every raw pty chunk through `feed()`, which returns the chunk
 * with our OSC sequences removed. If `hasTranscript()` is true, prefer
 * `renderTail()` over the raw output.
 */

/** Marker prefix every protocol packet starts with. */
const PREFIX = '\x1b]7373;agent-transcript;';
const BEL = '\x07';
const ST = '\x1b\\';

/** Cap on accumulated transcript lines — without it a long-lived agent
 * session grows `lines` for the life of the pty. Oldest lines are dropped;
 * generous enough that a real conversation never hits it. Exported for
 * tests. */
export const MAX_TRANSCRIPT_LINES = 20_000;

/** Cap on the accumulated transcript **bytes**, alongside the line cap. A single
 * message line can reach a few MB (a big assistant turn), so 20k lines alone
 * doesn't bound memory — a handful of huge lines can still hold tens of MB
 * resident (review G9).
 * Oldest lines are dropped once total content exceeds this, down to (but never
 * below) a single line. Generous enough that a real conversation never hits it.
 * Exported for tests. */
export const MAX_TRANSCRIPT_BYTES = 8 * 1024 * 1024;

/** Bail-out threshold for an unterminated OSC sequence. A cooperating writer
 * terminates each packet promptly; past this size we stop waiting, re-emit
 * the buffered bytes to the passthrough (so the output is not silenced
 * forever), and resume normal scanning. Exported for
 * tests. */
export const MAX_OSC_BUFFER_CHARS = 512 * 1024;

/** Cap on concurrently-pending (incomplete) frame reassemblies. Oldest is
 * evicted on overflow — a writer that never completes its frames must not
 * accumulate state without bound. Exported for tests. */
export const MAX_PENDING_FRAMES = 32;

/** Cap on the accumulated base64 payload of one pending frame; a frame past
 * it is discarded outright. */
const MAX_FRAME_B64_CHARS = 4 * 1024 * 1024;

/** One decoded transcript frame. */
export interface TranscriptFrame {
  v: number;
  t: string;
  sid?: string;
  mid?: string;
  role?: string;
  text?: string;
}

/**
 * Render one neutral message frame as a transcript line. Single-sourced so the
 * in-band OSC extractor and the file-based sidecar reader format messages
 * identically (`[role] text`), keeping the shape callers read stable
 * regardless of which transport delivered the frame.
 *
 * @param role - The frame's `role` (`user` / `reasoning` / anything else → `assistant`).
 * @param text - The message text.
 * @returns The `[role] text` line.
 */
export function transcriptLine(role: string | undefined, text: string): string {
  const who = role === 'user' ? 'user' : role === 'reasoning' ? 'reasoning' : 'assistant';
  return `[${who}] ${text}`;
}

export class OscTranscriptExtractor {
  /** Unconsumed tail — holds an incomplete sequence (or a partial PREFIX) that
   * spans feed boundaries. */
  private buf = '';
  /** Reassembly state per frameId: how many pieces and which we've seen, plus
   * the accumulated payload size for the per-frame cap. */
  private pieces = new Map<string, { n: number; got: Map<number, string>; chars: number }>();
  private lines: string[] = [];
  /** Byte length of `lines[i]`, parallel array, so the byte cap trims without
   * re-measuring the whole transcript on every append. */
  private lineBytes: number[] = [];
  /** Running sum of `lineBytes` — the value the byte cap is enforced against. */
  private totalBytes = 0;
  private captured = false;
  /** Feed a raw pty chunk. Returns the chunk with our OSC sequences stripped.
   * Incomplete sequences are buffered until the rest arrives. */
  feed(data: string): string {
    this.buf += data;
    let clean = '';
    for (;;) {
      const start = this.buf.indexOf(PREFIX);
      if (start === -1) {
        // No complete marker. Hold back only a possible partial PREFIX at the
        // tail so a marker split across feeds isn't emitted as visible text.
        const keep = partialPrefixLen(this.buf);
        clean += this.buf.slice(0, this.buf.length - keep);
        this.buf = this.buf.slice(this.buf.length - keep);
        break;
      }
      clean += this.buf.slice(0, start);
      this.buf = this.buf.slice(start);
      const afterPrefix = PREFIX.length;
      const bel = this.buf.indexOf(BEL, afterPrefix);
      const st = this.buf.indexOf(ST, afterPrefix);
      let end = -1;
      let termLen = 0;
      if (bel !== -1 && (st === -1 || bel < st)) {
        end = bel;
        termLen = BEL.length;
      } else if (st !== -1) {
        end = st;
        termLen = ST.length;
      }
      if (end === -1) {
        // Incomplete sequence; keep it (starts with PREFIX) for the next
        // feed — unless it has grown past any plausible packet size, in
        // which case the terminator is never coming: re-emit the buffered
        // bytes so the output isn't silenced for the rest of the session.
        if (this.buf.length > MAX_OSC_BUFFER_CHARS) {
          clean += this.buf;
          this.buf = '';
        }
        break;
      }
      this.ingest(this.buf.slice(afterPrefix, end));
      this.buf = this.buf.slice(end + termLen);
    }
    return clean;
  }

  /** Parse one packet body: `<frameId>;<i>;<n>;<base64piece>`. A frame
   * is applied once it is complete. */
  private ingest(body: string): void {
    const sep1 = body.indexOf(';');
    const sep2 = body.indexOf(';', sep1 + 1);
    const sep3 = body.indexOf(';', sep2 + 1);
    if (sep1 === -1 || sep2 === -1 || sep3 === -1) return;
    const id = body.slice(0, sep1);
    const i = Number(body.slice(sep1 + 1, sep2));
    const n = Number(body.slice(sep2 + 1, sep3));
    const piece = body.slice(sep3 + 1);
    if (!Number.isInteger(i) || !Number.isInteger(n) || n <= 0 || i < 0 || i >= n) return;
    let entry = this.pieces.get(id);
    if (!entry) {
      // Cap pending reassemblies; Map iteration order = insertion order, so
      // the first key is the oldest never-completed frame.
      if (this.pieces.size >= MAX_PENDING_FRAMES) {
        const oldest = this.pieces.keys().next().value;
        if (oldest !== undefined) this.pieces.delete(oldest);
      }
      entry = { n, got: new Map(), chars: 0 };
      this.pieces.set(id, entry);
    }
    entry.chars += piece.length;
    if (entry.chars > MAX_FRAME_B64_CHARS) {
      this.pieces.delete(id);
      return;
    }
    entry.got.set(i, piece);
    if (entry.got.size !== entry.n) return;
    this.pieces.delete(id);
    let b64 = '';
    for (let k = 0; k < entry.n; k++) b64 += entry.got.get(k) ?? '';
    try {
      const frame = JSON.parse(Buffer.from(b64, 'base64').toString('utf8')) as TranscriptFrame;
      this.applyFrame(frame);
    } catch {
      /* malformed frame — ignore, never break capture */
    }
  }

  private applyFrame(frame: TranscriptFrame): void {
    if (frame.t === 'msg' && typeof frame.text === 'string') {
      this.captured = true;
      this.appendLine(transcriptLine(frame.role, frame.text));
    } else if (frame.t === 'end') {
      this.captured = true;
    }
  }

  /** Append a transcript line and trim the oldest entries back under both the
   * line cap and the byte cap. */
  private appendLine(line: string): void {
    this.lines.push(line);
    const bytes = Buffer.byteLength(line, 'utf8');
    this.lineBytes.push(bytes);
    this.totalBytes += bytes;
    // Drop oldest until under both caps, but never below one line — a single
    // over-budget message is kept whole rather than rendering an empty body.
    while (
      this.lines.length > MAX_TRANSCRIPT_LINES ||
      (this.totalBytes > MAX_TRANSCRIPT_BYTES && this.lines.length > 1)
    ) {
      this.lines.shift();
      this.totalBytes -= this.lineBytes.shift() ?? 0;
    }
  }

  /** The last `maxChars` characters of {@link render}, built by walking lines
   * backwards and joining only the needed suffix — so a multi-MB transcript is
   * never fully re-joined just to read its tail. For `maxChars > 0` this is
   * byte-for-byte `render().slice(-maxChars)`: both are a whole-line-or-shorter
   * suffix of the same `\n\n`-joined body. Returns '' for `maxChars <= 0`. */
  renderTail(maxChars: number): string {
    if (maxChars <= 0) return '';
    const parts: string[] = [];
    let total = 0;
    for (let i = this.lines.length - 1; i >= 0; i--) {
      if (parts.length > 0) total += 2; // the '\n\n' separator to the next line
      total += this.lines[i].length;
      parts.push(this.lines[i]);
      if (total >= maxChars) break;
    }
    parts.reverse();
    const joined = parts.join('\n\n');
    return joined.length > maxChars ? joined.slice(-maxChars) : joined;
  }

  /** True once any protocol frame has been decoded — the caller should then
   * prefer the transcript over the raw output. */
  hasTranscript(): boolean {
    return this.captured;
  }

  /** The accumulated transcript as plain text. */
  render(): string {
    return this.lines.join('\n\n');
  }
}

/** Length of the longest suffix of `buf` that is a proper prefix of the marker
 * PREFIX — i.e. a marker possibly split across the feed boundary. */
function partialPrefixLen(buf: string): number {
  const max = Math.min(buf.length, PREFIX.length - 1);
  for (let k = max; k > 0; k--) {
    if (PREFIX.startsWith(buf.slice(buf.length - k))) return k;
  }
  return 0;
}
