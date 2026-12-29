import { describe, expect, it, vi } from 'vitest';
import { WRITE_DRIFT_MARKER } from '@shared/ipc-channels';
import type { RawConfig } from './data';
import { draftAfterWrite, writeTreeDraft } from './save-draft';

const textOf = (config: unknown): string => JSON.stringify(config, null, 2) + '\n';

/** Save `draft`, made from `read`, in a file that holds `onDisk` by now. A write that
 *  expects another content is refused, as main does. */
async function save(read: RawConfig, draft: RawConfig, onDisk = textOf(read)) {
  const disk = { text: onDisk };
  const write = vi.fn(async (expected: string, next: string) => {
    if (expected !== disk.text) throw new Error(`${WRITE_DRIFT_MARKER}; reload before saving`);
    disk.text = next;
    return next;
  });
  const onWritten = vi.fn();
  const result = await writeTreeDraft(
    draft,
    read,
    textOf(read),
    async () => disk.text,
    write,
    onWritten,
  ).catch((error: Error) => error);
  return { result, disk, write, onWritten };
}

describe('writeTreeDraft', () => {
  it('writes the draft over the content it was made from', async () => {
    const { result, disk, onWritten } = await save({ theme: 'light' }, { theme: 'dark' });
    expect(result).toBe(true);
    expect(disk.text).toBe(textOf({ theme: 'dark' }));
    expect(onWritten).toHaveBeenCalledWith({
      status: 'ready',
      text: disk.text,
      config: { theme: 'dark' },
    });
  });

  it('writes nothing when the draft says what the file holds', async () => {
    const { result, write, onWritten } = await save({ theme: 'dark' }, { theme: 'dark' });
    expect(result).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(onWritten).toHaveBeenCalledOnce();
  });

  it('keeps an outside change next to the edit', async () => {
    const read: RawConfig = { theme: 'light', terminal: { shell: '/bin/sh' } };
    const { result, disk, write } = await save(
      read,
      { ...read, terminal: { shell: '/bin/zsh' } },
      textOf({ ...read, theme: 'dark', lastConceptionPath: '/tree' }),
    );
    expect(result).toBe(true);
    expect(write).toHaveBeenCalledTimes(2);
    expect(JSON.parse(disk.text)).toEqual({
      theme: 'dark',
      lastConceptionPath: '/tree',
      terminal: { shell: '/bin/zsh' },
    });
  });

  it('keeps a repository added outside while another one is edited', async () => {
    const { result, disk } = await save(
      { repositories: ['app'] },
      { repositories: [{ name: 'app', run: 'make' }] },
      textOf({ repositories: ['app', { handle: 'api', path: '/src/api' }] }),
    );
    expect(result).toBe(true);
    expect(JSON.parse(disk.text).repositories).toMatchObject([
      { name: 'app', run: 'make' },
      { handle: 'api', path: '/src/api' },
    ]);
  });

  it('writes nothing when the outside change is the same as the edit', async () => {
    const { result, write, onWritten } = await save(
      { theme: 'light' },
      { theme: 'dark' },
      textOf({ theme: 'dark' }),
    );
    expect(result).toBe(false);
    expect(write).toHaveBeenCalledOnce();
    expect(onWritten).toHaveBeenCalledOnce();
  });

  it.each(['', '{ oops', '[]'])('leaves a file that now holds %j as it is', async (onDisk) => {
    const { result, disk, write, onWritten } = await save(
      { theme: 'light', lastConceptionPath: '/tree' },
      { theme: 'dark', lastConceptionPath: '/tree' },
      onDisk,
    );
    expect(result).toBeInstanceOf(Error);
    expect((result as Error).message).toContain(WRITE_DRIFT_MARKER);
    expect(disk.text).toBe(onDisk);
    expect(write).toHaveBeenCalledOnce();
    expect(onWritten).not.toHaveBeenCalled();
  });

  it('tries once more only', async () => {
    const drift = new Error(WRITE_DRIFT_MARKER);
    const write = vi.fn().mockRejectedValue(drift);
    const reread = async (): Promise<string> => textOf({ theme: 'mist' });
    const saving = writeTreeDraft({ theme: 'dark' }, {}, '', reread, write, vi.fn());
    await expect(saving).rejects.toBe(drift);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('does not read the file again after another error', async () => {
    const reread = vi.fn();
    const write = vi.fn().mockRejectedValue(new Error('disk full'));
    const saving = writeTreeDraft({ theme: 'dark' }, {}, '', reread, write, vi.fn());
    await expect(saving).rejects.toThrow('disk full');
    expect(reread).not.toHaveBeenCalled();
  });
});

describe('draftAfterWrite', () => {
  it('leaves nothing when all of the draft was saved', () => {
    const saved: RawConfig = { theme: 'dark' };
    expect(draftAfterWrite({ theme: 'dark' }, saved, saved)).toBeNull();
    expect(draftAfterWrite(null, saved, saved)).toBeNull();
  });

  it('keeps what was staged during the write, on top of the file', () => {
    const submitted: RawConfig = { theme: 'dark' };
    const onDisk: RawConfig = { theme: 'dark', lastConceptionPath: '/tree' };
    const left = draftAfterWrite({ theme: 'dark', agents: [] }, submitted, onDisk);
    expect(left).toEqual({ theme: 'dark', lastConceptionPath: '/tree', agents: [] });
  });

  it('does not double or bring back a row that the write stored in a shorter form', () => {
    const nameless = { name: '', run: 'make', label: '' };
    const named = { ...nameless, name: 'app' };
    const stored = { repositories: [{ name: '', run: 'make' }] };
    expect(
      draftAfterWrite({ repositories: [named] }, { repositories: [nameless] }, stored),
    ).toEqual({ repositories: [named] });

    const submitted: RawConfig = { repositories: [{ name: 'app' }, { name: 'api', label: '' }] };
    expect(
      draftAfterWrite({ repositories: [{ name: 'app' }] }, submitted, {
        repositories: ['app', 'api', 'site'],
      }),
    ).toEqual({ repositories: ['app', 'site'] });
  });

  it('shares nothing with the content of the file', () => {
    const onDisk: RawConfig = { repositories: [{ name: 'a' }] };
    const left = draftAfterWrite({ ...onDisk, workspace_path: '/src' }, onDisk, onDisk);
    expect(left?.repositories).toEqual(onDisk.repositories);
    expect(left?.repositories).not.toBe(onDisk.repositories);
  });
});
