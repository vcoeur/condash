import { promises as fs } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { toPosix } from '../shared/path';
import { createWith, timeStamp } from './note';

const MOST_KEPT = 100;
const KEPT_NAME = /-(\d{4}-\d{2}-\d{2}-\d{6})(?:-(\d+))?(?:\.[^.]*)?$/;

/**
 * Keep the user's version of a note in which a program replaced typed text. It goes outside the
 * notes, where nothing commits it, and only the newest 100 stay.
 *
 * @param folder Where the kept versions are. Created when it is not there.
 * @param notePath The note, which gives its name to the file.
 * @returns The path of the new file.
 */
export async function keepReplacedText(
  folder: string,
  notePath: string,
  text: string,
  now = new Date(),
): Promise<string> {
  await fs.mkdir(folder, { recursive: true });
  const extension = extname(notePath);
  const stem = `${basename(notePath, extension)}-${timeStamp(now)}`;
  for (let count = 1; count <= MOST_KEPT; count += 1) {
    const name = `${stem}${count === 1 ? '' : `-${count}`}${extension}`;
    if (!(await createWith(join(folder, name), text))) continue;
    // The text is safe already: old files that stay are no failure.
    await removeOldest(folder, name).catch(() => undefined);
    return toPosix(join(folder, name));
  }
  throw new Error(`there are too many versions of ${basename(notePath)}`);
}

/** @param written Stays, even when the clock was set back and others look newer. */
async function removeOldest(folder: string, written: string): Promise<void> {
  const others = (await fs.readdir(folder)).flatMap((name) => {
    const match = name === written ? null : KEPT_NAME.exec(name);
    return match ? [{ name, stamp: match[1], count: Number(match[2] ?? 1) }] : [];
  });
  others.sort((one, other) =>
    one.stamp === other.stamp ? other.count - one.count : one.stamp < other.stamp ? 1 : -1,
  );
  await Promise.all(others.slice(MOST_KEPT - 1).map(({ name }) => fs.unlink(join(folder, name))));
}
