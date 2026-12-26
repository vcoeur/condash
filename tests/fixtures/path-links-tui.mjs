// Prints plain file paths (plus one labelled OSC 8 link and one bare URL to pin
// the pre-existing link routes) as static text, for the plain-path terminal-link
// spec. The lines come in as a JSON array in PATH_LINES. The program takes the
// mouse; what it receives is appended to PATH_INPUT_LOG when that is set. Typing
// `r` repaints the same screen, `s` gives the mouse back to the terminal, `q`
// fails, which keeps the ended tab on screen.
import { appendFileSync } from 'node:fs';

const lines = JSON.parse(process.env.PATH_LINES ?? '[]');
const inputLog = process.env.PATH_INPUT_LOG;
function paint() {
  const text = ['Synthetic plain paths', ...lines].join('\r\n');
  process.stdout.write(`\x1b[2J\x1b[H\x1b[?1000h\x1b[?1006h${text}`);
}
process.stdin.setRawMode(true);
process.stdin.on('data', (data) => {
  if (inputLog) appendFileSync(inputLog, data);
  // On a slow machine a key arrives in the same chunk as mouse reports.
  const keys = data.toString().replace(/\x1b\[<[\d;]*[Mm]/g, '');
  if (keys.includes('r')) paint();
  if (keys.includes('q')) process.exit(3);
  if (keys.includes('s')) process.stdout.write('\x1b[?1000l\x1b[?1006l');
});
process.stdout.on('resize', paint);
paint();
