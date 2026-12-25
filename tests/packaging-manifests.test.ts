import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const builderRequire = createRequire(join(root, 'node_modules/electron-builder/package.json'));
const { createUpdateInfoTasks, writeUpdateInfoFiles } = builderRequire(
  'app-builder-lib/out/publish/updateInfoBuilder.js',
);
const { Platform } = builderRequire('app-builder-lib/out/core.js');
const { Arch } = builderRequire('builder-util');
const { computeSafeArtifactNameIfNeeded, PlatformPackager } = builderRequire(
  'app-builder-lib/out/platformPackager.js',
);
const { default: AppImageTarget } = builderRequire('app-builder-lib/out/targets/AppImageTarget.js');
const { LinuxTargetHelper } = builderRequire('app-builder-lib/out/targets/LinuxTargetHelper.js');
const script = join(root, 'scripts/finalize-update-manifests.mjs');
const image = 'condash-1.2.3.AppImage';
const deb = 'condash_1.2.3_amd64.deb';
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'condash-packaging-'));
});

async function generate(platform: typeof Platform.LINUX, names: string[], arch = Arch.x64) {
  const packager = {
    platform,
    platformSpecificBuildOptions: {},
    config: {},
    appInfo: { version: '1.2.3' },
    info: { metadata: { dependencies: { 'electron-updater': '6.6.0' } } },
    getResource: async () => null,
    dispatchArtifactCreated: () => {},
  };
  const tasks = [];
  for (const name of names) {
    const file = join(directory, name);
    await writeFile(file, `fixture ${name}\n`);
    tasks.push(
      ...(await createUpdateInfoTasks(
        {
          file,
          packager,
          arch,
          target: { outDir: directory },
          updateInfo: {
            size: (await stat(file)).size,
            sha512: createHash('sha512')
              .update(await readFile(file))
              .digest('base64'),
          },
          safeArtifactName: computeSafeArtifactNameIfNeeded(name, () => 'unexpected-fallback.exe'),
        },
        [{ provider: 'github' }],
      )),
    );
  }
  await writeUpdateInfoFiles(tasks, packager);
}

function run(checkOnly = false) {
  return spawnSync(process.execPath, [script, directory, ...(checkOnly ? ['--check'] : [])], {
    encoding: 'utf8',
  });
}

async function metadata(name = 'latest-linux.yml') {
  return parse(await readFile(join(directory, name), 'utf8'));
}

async function mutate(
  change: (value: ReturnType<typeof parse>) => void,
  name = 'latest-linux.yml',
) {
  const value = await metadata(name);
  change(value);
  await writeFile(join(directory, name), stringify(value));
}

describe('final installer manifest CLI', () => {
  it('keeps unchanged builder-generated Linux, Windows and multiarch mac manifests byte-identical', async () => {
    await generate(Platform.LINUX, [image, deb]);
    await generate(Platform.WINDOWS, ['condash.Setup.1.2.3.exe']);
    await generate(Platform.MAC, ['condash-1.2.3-x64.dmg', 'condash-1.2.3-arm64.dmg']);
    const names = ['latest-linux.yml', 'latest.yml', 'latest-mac.yml'];
    const before = await Promise.all(names.map((name) => readFile(join(directory, name), 'utf8')));
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Verified 3 manifests and 5 artifacts; refreshed 0');
    expect(await Promise.all(names.map((name) => readFile(join(directory, name), 'utf8')))).toEqual(
      before,
    );
  });

  it('refreshes only repacked AppImage entries and all repeated legacy fields, then is idempotent', async () => {
    await generate(Platform.LINUX, [image, deb]);
    await mutate((value) => {
      value.size = value.files[0].size;
      value.releaseNotes = 'preserve me';
    });
    const before = await metadata();
    const bytes = Buffer.from('repacked final image bytes\n');
    await writeFile(join(directory, image), bytes);
    expect(run(true).status).toBe(1);
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    const after = await metadata();
    const sha512 = createHash('sha512').update(bytes).digest('base64');
    expect(after.files[0]).toEqual({ ...before.files[0], size: bytes.length, sha512 });
    expect(after.files[1]).toEqual(before.files[1]);
    expect(after.path).toBe(image);
    expect(after.sha512).toBe(sha512);
    expect(after.size).toBe(bytes.length);
    expect(after.releaseNotes).toBe('preserve me');
    expect(after.releaseDate).toBe(before.releaseDate);
    const finalized = await readFile(join(directory, 'latest-linux.yml'), 'utf8');
    expect(run(true).status).toBe(0);
    expect(run().stdout).toContain('refreshed 0');
    expect(await readFile(join(directory, 'latest-linux.yml'), 'utf8')).toBe(finalized);
  });

  it('handles architecture-specific Linux manifests independently', async () => {
    await generate(Platform.LINUX, [image]);
    const armImage = 'condash-1.2.3-arm64.AppImage';
    await generate(Platform.LINUX, [armImage], Arch.arm64);
    await writeFile(join(directory, image), 'final x64');
    await writeFile(join(directory, armImage), 'different final arm64');
    expect(run().status).toBe(0);
    expect((await metadata()).path).toBe(image);
    expect((await metadata('latest-linux-arm64.yml')).path).toBe(armImage);
    expect(run(true).status).toBe(0);
  });

  it.each(['size', 'sha512'] as const)(
    'rejects a bad non-AppImage %s without writing pending Linux repairs',
    async (field) => {
      await generate(Platform.LINUX, [image, deb]);
      await writeFile(join(directory, image), 'final image');
      await mutate((value) => {
        value.files[1][field] = field === 'size' ? 0 : 'bad';
      });
      const before = await readFile(join(directory, 'latest-linux.yml'), 'utf8');
      const result = run();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(field === 'size' ? 'size mismatch' : 'SHA-512 mismatch');
      expect(await readFile(join(directory, 'latest-linux.yml'), 'utf8')).toBe(before);
    },
  );

  it.each(['size', 'sha512'] as const)(
    'rejects stale Linux %s in read-only mode',
    async (field) => {
      await generate(Platform.LINUX, [image]);
      await mutate((value) => {
        value.files[0][field] = field === 'size' ? -1 : 'bad';
      });
      expect(run(true).status).toBe(1);
    },
  );

  it.each(['latest.yml', 'latest-mac.yml'])(
    'rejects a later broken %s before writing any Linux repair',
    async (name) => {
      await generate(Platform.LINUX, [image]);
      await generate(name === 'latest.yml' ? Platform.WINDOWS : Platform.MAC, [
        name === 'latest.yml' ? 'condash.Setup.1.2.3.exe' : 'condash-1.2.3-arm64.dmg',
      ]);
      await writeFile(join(directory, image), 'repacked');
      await mutate((value) => {
        value.sha512 = 'wrong legacy hash';
      }, name);
      const before = await readFile(join(directory, 'latest-linux.yml'), 'utf8');
      expect(run().status).toBe(1);
      expect(await readFile(join(directory, 'latest-linux.yml'), 'utf8')).toBe(before);
    },
  );

  it.each(['missing.AppImage', 'Condash-1.2.3.AppImage', 'condash-Setup-1.2.3.exe'])(
    'fails closed on missing/wrong exact filename %s',
    async (name) => {
      await generate(Platform.LINUX, [image]);
      await mutate((value) => {
        value.files[0].url = value.path = name;
      });
      const result = run();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`Missing artifact: ${name}`);
    },
  );

  it.each([
    '../escape.AppImage',
    '/escape.AppImage',
    'C:\\escape.exe',
    'nested/file.dmg',
    'nested\\file.exe',
    'https://example.invalid/file.exe',
    '%2e%2e.AppImage',
    'file.exe?query',
    'file.exe#fragment',
    'file\n.exe',
    'not-uploaded.zip',
  ])('rejects unsafe/unuploaded reference %j', async (name) => {
    await generate(Platform.LINUX, [image]);
    await mutate((value) => {
      value.files[0].url = value.path = name;
    });
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Unsafe or unuploaded artifact name');
  });

  it('rejects a legacy path not represented in files even when that artifact exists', async () => {
    await generate(Platform.LINUX, [image, deb]);
    await writeFile(join(directory, 'other.AppImage'), 'other');
    await mutate((value) => {
      value.path = 'other.AppImage';
    });
    expect(run().stderr).toContain('path must reference a files entry');
  });

  it.each(['size', 'sha512'] as const)(
    'validates every macOS architecture entry %s without repairing it',
    async (field) => {
      await generate(Platform.MAC, ['condash-1.2.3-x64.dmg', 'condash-1.2.3-arm64.dmg']);
      await mutate((value) => {
        value.files[1][field] = field === 'size' ? 'wrong type' : 'bad';
      }, 'latest-mac.yml');
      const result = run();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('condash-1.2.3-arm64.dmg');
      expect(result.stderr).toContain(field === 'size' ? 'size mismatch' : 'SHA-512 mismatch');
    },
  );

  it('rejects artifact symlinks and directories', async () => {
    await generate(Platform.LINUX, [image]);
    await symlink(join(directory, image), join(directory, 'link.AppImage'));
    await mutate((value) => {
      value.files[0].url = value.path = 'link.AppImage';
    });
    expect(run().stderr).toContain('not a regular file');
    await mkdir(join(directory, 'folder.AppImage'));
    await mutate((value) => {
      value.files[0].url = value.path = 'folder.AppImage';
    });
    expect(run().stderr).toContain('not a regular file');
  });

  it('rejects symlink manifests rather than rewriting their targets', async () => {
    await generate(Platform.LINUX, [image]);
    await symlink(join(directory, 'latest-linux.yml'), join(directory, 'latest-linked.yml'));
    expect(run().stderr).toContain('Manifest is not a regular file');
  });

  it.each([
    'files: [',
    'files: []',
    'files: null',
    'files: [null]',
    'files: [{url: file.exe}]',
    'files: []\nfiles: []',
  ])('rejects malformed metadata %j', async (text) => {
    await writeFile(join(directory, 'latest.yml'), text);
    expect(run().status).toBe(1);
  });

  it('rejects an empty directory and invalid CLI arguments', () => {
    expect(run().stderr).toContain('No latest*.yml');
    const result = spawnSync(process.execPath, [script, directory, '--unknown'], {
      encoding: 'utf8',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Usage:');
  });
});

type Step = { name?: string; run?: string; uses?: string; with?: { packages?: string } };

async function workflow(name: string) {
  return parse(await readFile(join(root, '.github/workflows', name), 'utf8'));
}

/** The runner labels `_build.yml` builds when its caller passes no `os`. */
function defaultMatrix(jobs: ReturnType<typeof parse>): string[] {
  const expression = String(jobs.build.strategy.matrix.os);
  const fallback = expression.match(/^\$\{\{ fromJSON\(inputs\.os \|\| '(\[.*\])'\) \}\}$/);
  if (!fallback) throw new Error(`Unexpected matrix expression: ${expression}`);
  return JSON.parse(fallback[1]);
}

describe('packaging configuration wiring', () => {
  it('places exactly one unconditional validation after the launch check and immediately before upload', async () => {
    const workflow = parse(await readFile(join(root, '.github/workflows/_build.yml'), 'utf8'));
    const steps = workflow.jobs.build.steps;
    const matches = steps.filter((step: { run?: string }) =>
      step.run?.includes('finalize-update-manifests.mjs'),
    );
    expect(matches).toHaveLength(1);
    const index = steps.indexOf(matches[0]);
    expect(steps[index - 1].name).toBe('Check that the AppImage launches');
    expect(steps[index + 1].uses).toBe('actions/upload-artifact@v6');
    expect(matches[0].if).toBeUndefined();
    expect(matches[0].run).toBe('node scripts/finalize-update-manifests.mjs release');
  });

  it('launches the built AppImage on every Linux leg before upload', async () => {
    const { steps } = (await workflow('_build.yml')).jobs.build;
    const position = (match: (step: Step) => boolean | undefined) => steps.findIndex(match);
    const build = position((step) => step.run?.includes('npx electron-builder'));
    const tools = position((step) => step.with?.packages?.includes('xvfb'));
    const check = position((step) => step.run?.includes('check-appimage-launch.mjs'));
    const upload = position((step) => step.uses?.startsWith('actions/upload-artifact@'));
    expect(build).toBeGreaterThan(-1);
    expect(tools).toBeGreaterThan(build);
    expect(check).toBeGreaterThan(tools);
    expect(upload).toBeGreaterThan(check);
    for (const step of [steps[tools], steps[check]]) {
      expect(step.if).toBe("runner.os == 'Linux'");
      expect(step['continue-on-error']).toBeUndefined();
    }
    expect(steps[check].run).toBe(
      'node scripts/check-appimage-launch.mjs release/condash-*.AppImage',
    );
  });

  it('makes the AppImage menu entry open the window and leaves the deb entry alone', async () => {
    const config = parse(await readFile(join(root, 'electron-builder.yml'), 'utf8'));
    const packager = {
      appInfo: { productName: 'condash', sanitizedProductName: 'condash', buildVersion: '1.2.3' },
      executableName: 'condash',
      platformSpecificBuildOptions: config.linux,
      config,
      fileAssociations: [],
    };
    const helper = new LinuxTargetHelper(packager);
    helper.getDescription = () => 'condash';
    const appImage = new AppImageTarget('appImage', packager, helper, directory);
    expect(await appImage.desktopEntry.value).toMatch(/^Exec=AppRun gui %U$/m);
    const debEntry = await helper.computeDesktopEntry({ ...config.linux, ...config.deb });
    expect(debEntry).toMatch(/^Exec=\/opt\/condash\/condash %U$/m);
  });

  it('expands NSIS output through builder naming and emits that exact GitHub metadata target', async () => {
    const config = parse(await readFile(join(root, 'electron-builder.yml'), 'utf8'));
    expect(config.nsis.artifactName).toBe('${productName}.Setup.${version}.${ext}');
    const fakePackager = {
      appInfo: { sanitizedProductName: 'condash', name: 'condash', version: '1.2.3' },
      platform: Platform.WINDOWS,
      platformSpecificBuildOptions: {},
      config,
      artifactPatternConfig: PlatformPackager.prototype.artifactPatternConfig,
      computeArtifactName: PlatformPackager.prototype.computeArtifactName,
      expandMacro: PlatformPackager.prototype.expandMacro,
    };
    const name = PlatformPackager.prototype.expandArtifactNamePattern.call(
      fakePackager,
      config.nsis,
      'exe',
      Arch.x64,
    );
    expect(name).toBe('condash.Setup.1.2.3.exe');
    expect(computeSafeArtifactNameIfNeeded(name, () => 'fallback.exe')).toBeNull();
    await generate(Platform.WINDOWS, [name]);
    const manifest = await metadata('latest.yml');
    expect(manifest.path).toBe(name);
    expect(manifest.files[0].url).toBe(name);
    expect(run().status).toBe(0);
  });
});

describe('release workflow wiring', () => {
  it('builds Linux and Windows in release, macOS apart, and all three by default', async () => {
    const release = await workflow('release.yml');
    const macos = await workflow('release-macos.yml');
    const build = await workflow('_build.yml');
    const releaseLabels = JSON.parse(release.jobs.build.with.os);
    const macosLabels = JSON.parse(macos.jobs.build.with.os);
    expect(releaseLabels).toEqual(['ubuntu-24.04', 'windows-latest']);
    expect(macosLabels).toEqual(['macos-latest']);
    expect(defaultMatrix(build.jobs).sort()).toEqual([...releaseLabels, ...macosLabels].sort());
    expect(build.on).toHaveProperty('workflow_dispatch');
    for (const caller of [release, macos]) {
      expect(caller.jobs.build.uses).toBe('./.github/workflows/_build.yml');
    }
  });

  it('keeps the release stages in order with no macOS runner in the run', async () => {
    const { jobs } = await workflow('release.yml');
    expect(Object.keys(jobs)).toEqual(['validate-tag', 'fast', 'playwright', 'build', 'publish']);
    expect(jobs.fast.needs).toBe('validate-tag');
    expect(jobs.playwright.needs).toBe('fast');
    expect(jobs.build.needs).toBe('playwright');
    expect(jobs.publish.needs).toEqual(['validate-tag', 'build']);
    for (const file of ['release.yml', '_fast.yml', '_playwright.yml']) {
      for (const job of Object.values<{ 'runs-on'?: string }>((await workflow(file)).jobs)) {
        expect(job['runs-on'] ?? '', file).not.toContain('macos');
      }
    }
  });

  it('starts macOS only after a successful release run pushed for a v* tag', async () => {
    const release = await workflow('release.yml');
    const macos = await workflow('release-macos.yml');
    expect(macos.on).toEqual({ workflow_run: { workflows: [release.name], types: ['completed'] } });
    // docs.yml listens to the `release` name too; sharing it would double its runs.
    expect(macos.name).not.toBe(release.name);
    expect(macos.jobs.build.if.split(/\s*&&\s*/)).toEqual([
      "github.event.workflow_run.conclusion == 'success'",
      "github.event.workflow_run.event == 'push'",
      "startsWith(github.event.workflow_run.head_branch, 'v')",
    ]);
    expect(macos.jobs.publish.needs).toBe('build');
    expect(macos.jobs.publish.if).toBeUndefined();
  });

  it('builds macOS from the tagged commit and other callers from their own ref', async () => {
    const release = await workflow('release.yml');
    const macos = await workflow('release-macos.yml');
    const { steps } = (await workflow('_build.yml')).jobs.build;
    expect(macos.jobs.build.with).toMatchObject({
      ref: '${{ github.event.workflow_run.head_sha }}',
      tag: '${{ github.event.workflow_run.head_branch }}',
    });
    expect(Object.keys(release.jobs.build.with)).toEqual(['os']);
    expect(steps[0].uses).toBe('actions/checkout@v5');
    expect(steps[0].with.ref).toBe('${{ inputs.ref }}');
    const version = steps.find((step: Step) => step.name === 'Set version from tag');
    expect(version.env).toEqual({ VERSION_TAG: '${{ inputs.tag || github.ref_name }}' });
    expect(version.run).toBe('npm pkg set version="${VERSION_TAG#v}"');
  });

  it('only adds macOS assets to the existing Release, with least privilege', async () => {
    const { jobs, permissions } = await workflow('release-macos.yml');
    expect(permissions).toEqual({ contents: 'read' });
    expect(jobs.build.permissions).toBeUndefined();
    expect(jobs.publish.permissions).toEqual({ contents: 'write' });
    expect(jobs.publish['timeout-minutes']).toBeLessThanOrEqual(30);
    const [download, upload] = jobs.publish.steps;
    expect(jobs.publish.steps).toHaveLength(2);
    expect(download.with.name).toBe('installers-macos-latest');
    expect(upload.env.TAG).toBe('${{ github.event.workflow_run.head_branch }}');
    expect(upload.run).not.toContain('${{');
    expect(upload.run.match(/^\s*gh .*$/gm)).toEqual([
      'gh release upload "$TAG" --repo "$GH_REPO" --clobber \\',
    ]);
    for (const asset of ['*.dmg', '*.dmg.blockmap', 'latest-mac.yml']) {
      expect(upload.run.split(/\s+/)).toContain(`release-staging/${asset}`);
    }
  });
});
