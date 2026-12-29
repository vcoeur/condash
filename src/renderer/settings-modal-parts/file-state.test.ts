import { describe, expect, it } from 'vitest';
import { readyFile } from './file-state';

describe('readyFile', () => {
  it('holds the object of the file, empty when there is no file', () => {
    expect(readyFile('{"theme":"dark"}').config).toEqual({ theme: 'dark' });
    expect(readyFile('').config).toEqual({});
  });

  it.each(['null', '5', '"text"', '[]', '{ oops'])('refuses %s', (text) => {
    expect(() => readyFile(text)).toThrow();
  });

  it('quotes no key in its error', () => {
    expect(() => readyFile('{"openrouterApiKey": sk-fake}')).toThrow(/^invalid JSON$/);
  });

  it.each<[object, object]>([
    [{ terminal: null, agents: null }, {}],
    [
      { repositories: null, long_lived_branches: null, workspace_path: '/src' },
      { workspace_path: '/src' },
    ],
    [
      { terminal: { xterm: null, projectActions: null, memory: { appScope: null, max: '8G' } } },
      { terminal: { memory: { max: '8G' } } },
    ],
    [
      { uiFonts: { code: null }, autoSync: null, open_with: { main_ide: null } },
      { uiFonts: {}, open_with: {} },
    ],
    [{ agents: [null, { id: 'one', label: null }] }, { agents: [{ id: 'one' }] }],
    [
      { repositories: [{ name: 'app', submodules: null, env: null }, { section: null }] },
      { repositories: [{ name: 'app' }, {}] },
    ],
  ])('counts a null as absent, and keeps the text: %j', (content, config) => {
    const text = JSON.stringify(content);
    expect(readyFile(text)).toEqual({ status: 'ready', text, config });
  });

  it.each<[object, string]>([
    [{ repositories: {} }, '“repositories” must be a list'],
    [{ long_lived_branches: 'main' }, '“long_lived_branches” must be a list'],
    [{ agents: 5 }, '“agents” must be a list'],
    [{ retired_apps: {} }, '“retired_apps” must be a list'],
    [{ terminal: 'x' }, '“terminal” must be an object'],
    [{ terminal: [] }, '“terminal” must be an object'],
    [{ terminal: { xterm: true } }, '“terminal.xterm” must be an object'],
    [{ terminal: { xterm: { colors: 'red' } } }, '“terminal.xterm.colors” must be an object'],
    [{ terminal: { xterm: { colors: { red: 5 } } } }, '“terminal.xterm.colors.red” must be a text'],
    [{ terminal: { projectActions: {} } }, '“terminal.projectActions” must be a list'],
    [{ terminal: { memory: { appScope: [] } } }, '“terminal.memory.appScope” must be an object'],
    [{ uiFonts: { code: 'mono' } }, '“uiFonts.code” must be an object'],
    [{ open_with: { main_ide: 'idea' } }, '“open_with.main_ide” must be an object'],
    [{ autoSync: true }, '“autoSync” must be an object'],
    [{ agents: ['one'] }, '“agents[0]” must be an object'],
    [{ agents: [null, { id: 5 }] }, '“agents[1].id” must be a text'],
    [{ long_lived_branches: [5] }, '“long_lived_branches[0]” must be a text'],
    [{ repositories: ['app', 5] }, '“repositories[1]” must be a text or an object'],
    [{ repositories: [{ name: 5 }] }, '“repositories[0].name” must be a text'],
    [{ repositories: [{ env: '.env' }] }, '“repositories[0].env” must be a list'],
    [{ repositories: [{ submodules: {} }] }, '“repositories[0].submodules” must be a list'],
    [
      { repositories: [{ submodules: [{ env: [{}] }] }] },
      '“repositories[0].submodules[0].env[0]” must be a text',
    ],
  ])('names what is wrong in %j', (content, message) => {
    expect(() => readyFile(JSON.stringify(content))).toThrow(new Error(message));
  });

  it('takes what the window does not show, and an item with parts missing, as they are', () => {
    const config = {
      layout: { working: 'code' },
      pdf_viewer: ['xdg-open'],
      nonsense: 5,
      agents: [{ command: 'x' }],
      terminal: { xterm: { font_weight: 500 } },
    };
    expect(readyFile(JSON.stringify(config)).config).toEqual(config);
  });
});
