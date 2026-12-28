import { existsSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { accessMarkReason, groupWriteRefusal, sharedGroupReason } from './private-group';

const users = 'root:x:0:0::/root:/bin/sh\nalice:x:1000:1000::/home/alice:/bin/sh\n';
const reason = (rows: { users?: string; groups: string }) =>
  sharedGroupReason(1000n, 1000n, { users, ...rows });

describe('sharedGroupReason', () => {
  it.each(['alice:x:1000:\n', 'alice:x:1000:alice\n', 'alice:x:1000:\n\nalice:x:1000:\n'])(
    'accepts the private group %j',
    (groups) => {
      expect(reason({ groups: `root:x:0:\nadm:x:4:syslog,alice\n${groups}` })).toBeNull();
    },
  );

  it.each([
    ['another group name', { groups: 'staff:x:1000:\n' }, 'its group is "staff"'],
    ['another member', { groups: 'alice:x:1000:alice,bob\n' }, 'member "bob"'],
    [
      'a member that only one source lists',
      { groups: 'alice:x:1000:\nalice:x:1000:bob\n' },
      'member "bob"',
    ],
    [
      'a second name for the same group',
      { groups: 'alice:x:1000:\nteam:x:1000:bob\n' },
      'its group is "team"',
    ],
    [
      'another user whose main group it is',
      { users: `${users}bob:x:1001:1000::/home/bob:/bin/sh\n`, groups: 'alice:x:1000:\n' },
      'main group of "bob"',
    ],
    ['an unknown user', { users: '', groups: 'alice:x:1000:\n' }, 'user 1000 is not in'],
    ['an unknown group', { groups: '' }, 'group 1000 is not in'],
  ])('refuses %s', (_label, rows, message) => {
    expect(reason(rows)).toContain(message);
  });
});

describe('accessMarkReason', () => {
  const listing = (mark: string) => `drwxrwxr-x${mark} 2 1000 1000 4096 Dec 28 20:50 /repo/.git\n`;

  it.each(['', '.'])('accepts the mark %j', (mark) => {
    expect(accessMarkReason(listing(mark))).toBeNull();
  });

  it.each(['+', '@', '?'])('refuses the mark %j', (mark) => {
    expect(accessMarkReason(listing(mark))).toContain(
      'an access control list or another extended attribute',
    );
  });

  it.each(['', 'total 0\n', '-rw-rw-r-- 1 1000 1000 0 Dec 28 20:50 file\n'])(
    'rejects the output %j',
    (text) => {
      expect(() => accessMarkReason(text)).toThrow('unknown ls output');
    },
  );
});

const missingTools = ['/usr/bin/getent', '/usr/bin/ls'].filter((tool) => !existsSync(tool));

describe('groupWriteRefusal', () => {
  it.skipIf(missingTools.length)(
    `gives a definite answer for a plain directory${missingTools.length ? ` (skipped: no ${missingTools.join(', ')})` : ''}`,
    async () => {
      const directory = await fs.mkdtemp(join(tmpdir(), 'condash-private-group-'));
      try {
        await fs.chmod(directory, 0o775);
        const { gid } = await fs.stat(directory, { bigint: true });
        const reason = await groupWriteRefusal(directory, gid);
        // Which answer depends on the account that runs the test; a failed lookup is never right.
        expect(reason ?? 'private').toMatch(
          /^(private$|its group |(user|group) \d+ is not in the account database$|it has an access control list)/,
        );
      } finally {
        await fs.rm(directory, { recursive: true, force: true });
      }
    },
  );

  it('refuses when the directory or its group cannot be read', async () => {
    expect(await groupWriteRefusal('/nonexistent/condash-fixture', 0n)).toContain(
      'could not be read',
    );
  });
});
