/**
 * Whether a group-writable directory is still writable by one user only.
 *
 * Debian and Ubuntu give each user a private group and umask 002, so an
 * ordinary `.git` is 0775 without anyone else being able to write in it. The
 * mode alone cannot tell that apart from a shared group: the account database
 * and the directory's access list can.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
// A lookup that is too slow refuses. A sweep looks up before it leaves any evidence or recovery token.
const LOOKUP = { timeout: 10_000, maxBuffer: 16 * 1024 * 1024, env: { LC_ALL: 'C' } };

/** Rows of the account database, in `passwd(5)` and `group(5)` format. */
export interface AccountRows {
  users: string;
  groups: string;
}

async function readAccountRows(gid: bigint): Promise<AccountRows> {
  const [users, groups, group] = await Promise.all([
    execFileAsync('/usr/bin/getent', ['passwd'], LOOKUP),
    execFileAsync('/usr/bin/getent', ['group'], LOOKUP),
    // A lookup by id also returns members that several sources merge.
    execFileAsync('/usr/bin/getent', ['group', String(gid)], LOOKUP),
  ]);
  return { users: users.stdout, groups: `${groups.stdout}\n${group.stdout}` };
}

/**
 * Say why the long format of `ls` does not show that the mode is the whole access rule.
 *
 * @param listing the line of `ls -ld` for a directory
 * @returns the reason, or `null` when nothing is added to the mode
 */
export function accessMarkReason(listing: string): string | null {
  const mark = /^d[-rwxsStT]{9}(.)/.exec(listing)?.[1];
  if (mark === undefined) throw new Error('unknown ls output');
  // `.` is a security label alone, which grants nothing.
  if (mark === ' ' || mark === '.') return null;
  // GNU ls keeps `+` for access lists; uutils prints it for any extended attribute.
  return `it has an access control list or another extended attribute (ls marks it "${mark}")`;
}

/**
 * Say why the mode of a directory may not tell who can write in it.
 *
 * @param path the directory
 * @returns the reason, or `null`; rejects when the directory cannot be listed
 */
export async function accessListRefusal(path: string): Promise<string | null> {
  // `-n` keeps the directory service out of it.
  const { stdout } = await execFileAsync('/usr/bin/ls', ['-ldn', '--', path], LOOKUP);
  return accessMarkReason(stdout);
}

/**
 * Say why a group is not the private group of a user.
 *
 * @param uid the user
 * @param gid the group
 * @param rows every user and group of the account database
 * @returns the reason, or `null` when the user is the only one in the group
 */
export function sharedGroupReason(uid: bigint, gid: bigint, rows: AccountRows): string | null {
  const parse = (text: string) =>
    text
      .split('\n')
      .filter(Boolean)
      .map((row) => row.split(':'));
  const users = parse(rows.users);
  const user = users.find((row) => row[2] === String(uid))?.[0];
  if (!user) return `user ${uid} is not in the account database`;
  const groups = parse(rows.groups).filter((row) => row[2] === String(gid));
  if (!groups.length) return `group ${gid} is not in the account database`;
  for (const [name, , , members = ''] of groups) {
    if (name !== user) return `its group is "${name}", not the private group "${user}"`;
    const other = members.split(',').find((member) => member && member !== user);
    if (other) return `its group "${name}" also has the member "${other}"`;
  }
  const other = users.find((row) => row[3] === String(gid) && row[2] !== String(uid))?.[0];
  return other ? `its group "${user}" is also the main group of "${other}"` : null;
}

/**
 * Say why someone else could write in a group-writable directory of the current user.
 *
 * @param path the directory
 * @param gid its group
 * @returns the reason, or `null` when only the current user can; a failed lookup is a reason
 */
export async function groupWriteRefusal(path: string, gid: bigint): Promise<string | null> {
  try {
    return (
      (await accessListRefusal(path)) ??
      sharedGroupReason(BigInt(process.getuid!()), gid, await readAccountRows(gid))
    );
  } catch (error) {
    return `the members of group ${gid} could not be read (${(error as Error).message.split('\n')[0]})`;
  }
}
