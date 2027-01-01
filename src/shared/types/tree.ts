// Tree panes: the root discriminator, FS-watch events, the Knowledge /
// Resources / Skills node shapes (plus the resource category + skill
// shipped-stamp helpers), and the conception-init probe result.

/** Discriminator for the three tree panes. Used by the `tree.*` IPC verbs
 * to pick the correct on-disk root (knowledge is hardcoded to `knowledge/`;
 * resources and skills come from `condash.json`). */
export type TreeRoot = 'knowledge' | 'resources' | 'skills';

export type TreeEvent =
  | { kind: 'project'; op: 'add' | 'change' | 'unlink'; path: string; changedPath?: string }
  | { kind: 'knowledge'; op: 'add' | 'change' | 'unlink'; path: string }
  | { kind: 'resources'; op: 'add' | 'change' | 'unlink'; path: string }
  | { kind: 'skills'; op: 'add' | 'change' | 'unlink'; path: string }
  | { kind: 'config'; path: string }
  /** Project-tree structure changed (a project dir added/removed, a bulk
   *  checkout): reload only the project list, not the whole dashboard (R1). */
  | { kind: 'projects-reload' }
  /** A file that no store reads, such as a generated `index.md` or one on screen from
   *  elsewhere in the conception: only a viewer that shows it reads it again. */
  | { kind: 'file'; path: string }
  | { kind: 'unknown' };

export interface KnowledgeNode {
  /** Path relative to <conception>/knowledge/. Empty string for the root. */
  relPath: string;
  /** Absolute path on disk. */
  path: string;
  /** Last segment of relPath, or 'knowledge' for the root. */
  name: string;
  /** Title from the .md (first h1) when this is a file; the directory name otherwise. */
  title: string;
  /** Directory or file. Files end with .md; everything else is skipped. */
  kind: 'directory' | 'file';
  /** Children (only for directories). Sorted: directories first, then files, both alphabetical. */
  children?: KnowledgeNode[];
  /** First non-heading paragraph, trimmed to ~240 chars. Files only. */
  summary?: string;
  /** ISO date (YYYY-MM-DD) extracted from a `**Verified:**` line, when present. Files only. */
  verifiedAt?: string;
  /** Line count with `wc -l` semantics — the number of `\n` characters in
   *  the file (a trailing newline counts; a one-line file without a
   *  trailing newline reports 0). Best-effort: undefined when the read
   *  fails. Files only. */
  lines?: number;
}

/**
 * Coarse file category used by the Resources pane to pick the right icon
 * and action set without re-reading the file. Computed from the extension
 * during the tree walk; binaries fall through to `binary`, anything not
 * matched by the table lands in `other`.
 */
export type ResourceCategory =
  | 'markdown'
  | 'mdx'
  | 'html-note'
  | 'pdf'
  | 'html'
  | 'text'
  | 'image'
  | 'audio'
  | 'video'
  | 'archive'
  | 'binary'
  | 'other';

/**
 * Tree node for the Resources pane. Same shape as `KnowledgeNode` but every
 * file is surfaced (not just `.md`), and each file carries its mime hint
 * plus the coarse `category` used by the renderer's icon picker.
 */
export interface ResourceNode {
  /** Path relative to <conception>/resources/. Empty string for the root. */
  relPath: string;
  /** Absolute path on disk. */
  path: string;
  /** Last segment of relPath, or 'resources' for the root. */
  name: string;
  /** Title from the .md (first h1) when this is a markdown file; the directory or basename otherwise. */
  title: string;
  /** Directory or file. */
  kind: 'directory' | 'file';
  /** Children (only for directories). Sorted: directories first, then files, both alphabetical. */
  children?: ResourceNode[];
  /** First non-heading paragraph, trimmed to ~240 chars. Markdown files only. */
  summary?: string;
  /** Coarse category (drives icon + action set). Files only. */
  category?: ResourceCategory;
  /** Best-effort mime type (e.g. "text/markdown", "image/png"). Files only. */
  mime?: string;
  /** Size in bytes. Files only. */
  size?: number;
}

/**
 * Tracked-shipping metadata for a skill file. Populated only when the file
 * appears in `<conception>/.agents/.condash-skills.json`. Used by the renderer to
 * surface a "shipped" chip and a "diverged from shipped" banner when local
 * edits would be flagged on the next `condash skills install`.
 */
export interface SkillShippedInfo {
  /** SHA-256 from the manifest (the hash of the version condash shipped). */
  manifestSha: string;
  /** SHA-256 of the file currently on disk. */
  diskSha: string;
  /** True when the two hashes differ. */
  diverged: boolean;
  /** Condash version that shipped this file, when recorded in the manifest. */
  shippedVersion?: string;
}

/** The condash that installed the skills, and the older one that runs. */
export interface NewerSkills {
  installed: string;
  running: string;
}

/**
 * Aggregate sync state of the condash-shipped skills for one conception —
 * what the status-bar shipped-skills indicator renders. Computed by comparing
 * the running condash's bundled skill source against the files installed under
 * `<conception>/.agents/skills/` and the install manifest.
 */
export interface SkillsSyncStatus {
  /** Set when a newer condash installed the skills or wrote the head of
   *  `AGENTS.md`: this one must be updated. */
  newer: NewerSkills | null;
  /** A manifest exists, or at least one shipped file is present on disk —
   *  i.e. `condash skills install` has run here at least once. */
  installed: boolean;
  /** Total shipped skill files the running condash would lay down. */
  shippedTotal: number;
  /** Files that are missing on disk, or superseded by a newer shipped
   *  version (outdated). This is the count that drives the Install action.
   *  With `newer`, only the missing files that an install would write. */
  needsInstall: number;
  /** Locally edited shipped files (diverged from the installed version).
   *  Informational: `condash skills install` would overwrite them, so this
   *  alone does not mark the skills out of sync. */
  edited: number;
  /** True when installed, nothing needs installing (`needsInstall === 0`) and
   *  no newer condash installed the skills. */
  synced: boolean;
}

/**
 * Tree node for the Skills pane. Same shape as `KnowledgeNode` plus the
 * optional `shipped` stamp on `SKILL.md` and shipped body files.
 */
export interface SkillNode {
  /** Path relative to the scope's skills root (`<conception>/.agents/skills/`
   *  for conception scope, `~/.config/agents/skills/` for user scope). Empty string
   *  for the root. */
  relPath: string;
  /** Absolute path on disk. */
  path: string;
  /** Last segment of relPath, or 'skills' for the root. */
  name: string;
  /** Title from the .md (first h1) when this is a file; the directory name otherwise. */
  title: string;
  /** Directory or file. Files end with .md; everything else is skipped. */
  kind: 'directory' | 'file';
  /** Children (only for directories). */
  children?: SkillNode[];
  /** First non-heading paragraph, trimmed to ~240 chars. Files only. */
  summary?: string;
  /** Shipped-file tracking, when the manifest covers this file. Files only. */
  shipped?: SkillShippedInfo;
  /** Set on the synthetic AGENTS.md entry pinned at the top of the tree.
   *  Carries the short uppercase badge the renderer shows ('AGENTS'); its
   *  presence is also how the renderer tells the read-only callout apart
   *  from real skill files. Absent on every on-disk skill node. */
  badge?: string;
}

/** The conception in use after one was opened. */
export interface OpenedConception {
  /** The path it is opened under. */
  path: string;
  /** False when it is the conception that was already open. */
  isAnother: boolean;
}

/**
 * Result of probing a candidate conception path. The renderer uses this to
 * decide whether to surface the bundled-template init prompt after the user
 * picks a folder.
 */
export interface ConceptionInitState {
  pathExists: boolean;
  hasProjects: boolean;
  hasConfiguration: boolean;
  /** Both projects/ and condash.json (or legacy configuration.json) present. */
  looksInitialised: boolean;
}

/** Something short that differs when the content of a file differs. Null when there is no
 *  such file, undefined when it cannot be read now. */
export type ContentMark = string | null | undefined;

/** A file that the page of a webview has loaded. */
export interface PageFile {
  path: string;
  /** What it held at that moment. */
  mark: ContentMark;
}

/** What the page of a webview was loaded from, and all the files that it has asked for so far. */
export interface PageFiles {
  webContentsId: number;
  /** What its own file held as it was loaded. Null when that could not be read, undefined
   *  while it is not known yet. */
  pageMark: ContentMark;
  /** The page was to be loaded again, but its file was empty or missing: it stayed. */
  isKept: boolean;
  files: PageFile[];
}

/** A place in a PDF, as the address of a PDF gives it: `#page=2&zoom=150,0,40`. */
export interface PdfPlace {
  /** From 1. */
  page: number;
  /** In percent. */
  zoom: number;
  /** From the corner of the page, before the zoom. */
  left: number;
  top: number;
}

/** What the viewer of a PDF says of it. */
export interface ShownPdf {
  /** Null while the viewer has none to give, as for a file that is half written. */
  place: PdfPlace | null;
  /** The reader changed a form of the PDF, or is typing in one. Also true when the viewer
   *  does not tell. */
  hasEdits: boolean;
}
