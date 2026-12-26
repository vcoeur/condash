/**
 * Which condash installed the skills of a conception, compared with the one that
 * runs. Shared by `condash skills` and the app.
 */
import type { NewerSkills } from './types';

interface ParsedVersion {
  release: number[];
  prerelease: string[];
  /** Commits after the tag, in the `git describe` version of a source build. */
  commitsAfterTag: number;
}

const VERSION_RE =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+?))??(?:-(\d+)-g[0-9a-f]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** Null for a development build (`dev`, `0.0.0`) and for anything unreadable. */
function parseVersion(version: unknown): ParsedVersion | null {
  const match = typeof version === 'string' ? VERSION_RE.exec(version) : null;
  if (!match) return null;
  const release = match.slice(1, 4).map(Number);
  if (release.every((part) => part === 0)) return null;
  return {
    release,
    prerelease: match[4]?.split('.') ?? [],
    commitsAfterTag: Number(match[5] ?? 0),
  };
}

/** Semver precedence: a prerelease comes before its release, numbers before words. */
function comparePrerelease(left: string[], right: string[]): number {
  if (left.length === 0 || right.length === 0) return right.length - left.length;
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] === right[i]) continue;
    const leftIsNumber = /^\d+$/.test(left[i]);
    const rightIsNumber = /^\d+$/.test(right[i]);
    if (leftIsNumber && rightIsNumber) return Number(left[i]) - Number(right[i]);
    if (leftIsNumber !== rightIsNumber) return leftIsNumber ? -1 : 1;
    return left[i] < right[i] ? -1 : 1;
  }
  return left.length - right.length;
}

function compareVersions(left: ParsedVersion, right: ParsedVersion): number {
  for (let i = 0; i < left.release.length; i++) {
    if (left.release[i] !== right.release[i]) return left.release[i] - right.release[i];
  }
  return (
    comparePrerelease(left.prerelease, right.prerelease) ||
    left.commitsAfterTag - right.commitsAfterTag
  );
}

/**
 * Whether a recorded version is newer than the running condash.
 *
 * @param recorded A `shippedVersion` of the manifest. One that cannot be read is never newer.
 * @param running The running version. A development build counts as the newest.
 */
export function isNewerVersion(recorded: unknown, running: string): boolean {
  const left = parseVersion(recorded);
  const right = parseVersion(running);
  return left !== null && right !== null && compareVersions(left, right) > 0;
}

/**
 * Whether a version is a published one. A build made after a tag is not: other
 * people cannot install it, so nothing may ask them to.
 */
export function isReleaseVersion(version: string): boolean {
  return parseVersion(version)?.commitsAfterTag === 0;
}

/** The highest of the versions that can be read. Null when none can. */
export function highestVersion(versions: string[]): string | null {
  let highest: string | null = null;
  for (const version of versions) {
    if (!parseVersion(version)) continue;
    if (highest === null || isNewerVersion(version, highest)) highest = version;
  }
  return highest;
}

/**
 * The condash that installed the skills, when it is newer than the running one.
 *
 * @param manifest Content of `.condash-skills.json`. Anyone can edit it, so any shape is accepted.
 * @param running The running version.
 * @param agentsMd The version that `AGENTS.md` names, when the running condash has another text.
 * @returns Both versions, or null when the running condash may install its skills.
 */
export function findNewerSkills(
  manifest: unknown,
  running: string,
  agentsMd: string | null = null,
): NewerSkills | null {
  let installed: string | null = null;
  for (const version of [...recordedVersions(manifest), agentsMd]) {
    if (isNewerVersion(version, installed ?? running)) installed = version as string;
  }
  return installed === null ? null : { installed, running };
}

/** The sentence that the command, the status bar and the Skills pane show. */
export function describeNewerSkills({ installed, running }: NewerSkills): string {
  return `Skills are from condash ${installed}, this is ${running}: update condash`;
}

function recordedVersions(manifest: unknown): unknown[] {
  const { skills, files } = asRecord(manifest);
  const entries = [
    ...Object.values(asRecord(skills)).flatMap((skill) =>
      Object.values(asRecord(asRecord(skill).source)),
    ),
    ...Object.values(asRecord(files)),
  ];
  return entries.map((entry) => asRecord(entry).shippedVersion);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}
