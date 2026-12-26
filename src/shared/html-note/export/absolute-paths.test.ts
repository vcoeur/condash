import { describe, expect, it } from 'vitest';
import { absolutePathsIn } from './absolute-paths';

describe('absolutePathsIn', () => {
  it.each([
    ['scp user@host:/home/a/app .', ['/home/a/app']],
    ['cwd:/home/a/x', ['/home/a/x']],
    ['cc -I/home/a/include -I/opt/lib/x', ['/home/a/include', '/opt/lib/x']],
    ['vscode://file/home/a/x.ts', ['/home/a/x.ts']],
    ['docker run -v x:/home/a -v data:/data/pg', ['/home/a', '/data/pg']],
    ['--prefix=/opt/x PATH=/usr/bin:/srv/bin', ['/opt/x', '/usr/bin:/srv/bin']],
    [
      '/workspace/a /run/user/1000 /nix/store/x',
      ['/workspace/a', '/run/user/1000', '/nix/store/x'],
    ],
    ['/Library/Fonts/x.ttf /Users/a/x', ['/Library/Fonts/x.ttf', '/Users/a/x']],
    ['$HOME/x ${HOME}/y ~anna/z ~/w', ['$HOME/x', '${HOME}/y', '~anna/z', '~/w']],
    ['%USERPROFILE%\\x $env:USERPROFILE\\y', ['%USERPROFILE%\\x', '$env:USERPROFILE\\y']],
    ['\\\\server\\share\\plan.txt', ['\\\\server\\share\\plan.txt']],
    ['C:\\Users\\a\\x.txt, D:/work/y', ['C:\\Users\\a\\x.txt', 'D:/work/y']],
    ['file:///srv/y.', ['file:///srv/y']],
    ['https://x.org/?file=/home/a/x', ['/home/a/x']],
    ['"error in\\n/home/a/x"', ['/home/a/x']],
    ['Look (/home/a/x), then /tmp/y... or /etc/hosts?', ['/home/a/x', '/tmp/y', '/etc/hosts']],
  ])('finds the paths of %s', (text, paths) => {
    expect(absolutePathsIn(text)).toEqual(paths);
  });

  it.each([
    ['/home/a/My Documents/e.txt', ['/home/a/My Documents/e.txt']],
    ['open "/home/a/my notes/last plan.txt" now', ['/home/a/my notes/last plan.txt']],
    ['`/home/a/b c`', ['/home/a/b c']],
    ['C:\\Program Files (x86)\\App\\a.exe', ['C:\\Program Files (x86)\\App\\a.exe']],
    ['/tmp/x and/or something', ['/tmp/x']],
    ['/home/a/x.txt Then/there', ['/home/a/x.txt']],
  ])('knows where the path ends in %s', (text, paths) => {
    expect(absolutePathsIn(text)).toEqual(paths);
  });

  it.each([
    'and/or, 1/2, w/o, n/a, TCP/IP',
    'run /projects create, then /knowledge update',
    'GET /api/users and POST /data/users, `DELETE /media/3`',
    'https://x.org/home/me and http://x.org/tmp/a?b=c#/home',
    'src/data/x.ts, ./tmp/x, ../var/y, lib/etc/z',
    'about ~5/6 of it, 10:30/11:00, a:b/c',
    '/home, /tmp and /data',
    'addresses in `file://` or file:///',
    '<br/> // comment /* x */ s/a/b/',
  ])('leaves out %s', (text) => {
    expect(absolutePathsIn(text)).toEqual([]);
  });

  const size = 1_000_000;
  it.each([
    ['dots', `/tmp/${'.'.repeat(size)}x`],
    ['starts', '/tmp/'.repeat(size / 5)],
    ['homes', '/home/a '.repeat(size / 8)],
    ['words', `/tmp/x${' Ab'.repeat(size / 3)}`],
    ['words and slashes', `/tmp/x${' Ab/'.repeat(size / 4)}`],
    ['slashes', '/'.repeat(size)],
    ['backslashes', '\\'.repeat(size)],
    ['tildes', '~a'.repeat(size / 2)],
    ['hyphens', '-a'.repeat(size / 2)],
    ['quotes', '"/tmp/x '.repeat(size / 8)],
    ['web addresses', 'https://'.repeat(size / 8)],
    ['one word', 'a'.repeat(size)],
    ['spaces', `/tmp/x${' '.repeat(size)}`],
    ['schemes', 'a://b'.repeat(size / 5)],
  ])('reads 1 MB of %s in a time that follows its length', (_, text) => {
    const start = performance.now();
    absolutePathsIn(text);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
