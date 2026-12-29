import { describe, expect, it } from 'vitest';
import { SETTINGS_CATALOG } from '../shared/settings-catalog';
import {
  AUTO_SYNC_DEFAULTS,
  MAX_INTERVAL_MINUTES,
  MAX_QUIET_SECONDS,
  MIN_INTERVAL_MINUTES,
  MIN_QUIET_SECONDS,
} from './sync/auto-config';
import { DEFAULT_APP_SCOPE_SWAP_MAX, scopeArgv } from './tab-scope';
import { DEFAULT_LONG_LIVED_BRANCHES } from './worktree/shared';

const settingOf = (key: string) => SETTINGS_CATALOG.find((setting) => setting.key === key);

/** The catalog cannot import these from the main process, which would load Node in the window. */
describe('the catalog gives the defaults and limits that the main process uses', () => {
  it.each(Object.entries(AUTO_SYNC_DEFAULTS))('autoSync.%s', (field, value) => {
    expect(settingOf(`autoSync.${field}`)?.default).toBe(value);
  });

  it('limits of autoSync', () => {
    expect(settingOf('autoSync.intervalMinutes')).toMatchObject({
      min: MIN_INTERVAL_MINUTES,
      max: MAX_INTERVAL_MINUTES,
    });
    expect(settingOf('autoSync.quietPeriodSeconds')).toMatchObject({
      min: MIN_QUIET_SECONDS,
      max: MAX_QUIET_SECONDS,
    });
  });

  it.each([
    ['high', 'MemoryHigh'],
    ['max', 'MemoryMax'],
    ['swapMax', 'MemorySwapMax'],
  ])('terminal.memory.%s', (field, property) => {
    const value = settingOf(`terminal.memory.${field}`)?.default;
    expect(scopeArgv('sh', [], undefined, 'tab.scope')).toContain(`${property}=${value}`);
  });

  it('terminal.memory.appScope.swapMax', () => {
    expect(settingOf('terminal.memory.appScope.swapMax')?.default).toBe(DEFAULT_APP_SCOPE_SWAP_MAX);
  });

  it('long_lived_branches', () => {
    expect(settingOf('long_lived_branches')?.default).toEqual(DEFAULT_LONG_LIVED_BRANCHES);
  });
});
