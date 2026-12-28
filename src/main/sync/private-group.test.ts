import { describe, expect, it } from 'vitest';
import { groupWriteRefusal, sharedGroupReason } from './private-group';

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

describe('groupWriteRefusal', () => {
  it('refuses when the directory or its group cannot be read', async () => {
    expect(await groupWriteRefusal('/nonexistent/condash-fixture', 0n)).toContain(
      'could not be read',
    );
  });
});
