/**
 * A whole project as one HTML file: the README, its notes, and the list of them.
 * It has no script. Each note is in a shadow root of its own, so that two notes
 * may use the same names, and none can reach the list or another note.
 */
import { fontStyles, noteStyles, projectStyles, tokenStyles } from 'virtual:note-export-assets';
import { isHtmlNote } from '../../file-category';
import { shortSlug } from '../../projects';
import { classifyNoteUrl, localUrlPath } from '../policy';
import {
  attributeValue,
  classNamesOf,
  createHtmlElement,
  createText,
  isElement,
  serializeContent,
  setChildren,
  textContent,
  type NoteDocument,
  type NoteElement,
} from '../source';
import { absolutePathsIn, absolutePathsOf } from './absolute-paths';
import { bodyOf, cleanMarkup, elementsOf, parseBody, turnIntoText } from './clean-markup';
import { attribute, escapeHtml, styleElement } from './html';
import { ExportTooHeavyError, MAX_EXPORT_CHARACTERS, type NoteImage } from './limits';
import { addPlace, placeElement } from './note-places';
import type { LeftOutNote, ProjectImage, ProjectPage, ProjectSource } from './project-notes';

export interface ProjectExport {
  source: ProjectSource;
  /** The notes of the source, in the same order. */
  pages: readonly ProjectPage[];
  /** Load an image by its path from the conception, if it takes at most `room` characters. */
  loadImage: (path: string, room: number) => Promise<ProjectImage>;
  /** Called between two pieces of work: it may let a window answer, or throw to stop. */
  pause?: () => Promise<void>;
}

/** What to know about the file before it goes to somebody. */
export interface ProjectExportList {
  title: string;
  notes: ListedNote[];
  leftOut: LeftOutNote[];
  /** Files of the project that the export only names, by path from its folder. */
  attachedFiles: string[];
}

/** Paths that lead out of the project start at the conception. */
export interface ListedNote {
  file: string;
  title: string;
  outsideLinks: string[];
  lostLinks: LostLink[];
  outsideImages: string[];
  missingImages: MissingImage[];
  absolutePaths: string[];
  warnings: string[];
}

/** A link to something in the project that the file does not hold, now plain text. */
export interface LostLink {
  /** From the project folder, or `#name` for a place in the note. */
  path: string;
  /** `attached`: a file that the export only names, or a folder. */
  problem: 'missing' | 'local' | 'attached' | 'left-out';
}

export interface MissingImage {
  path: string;
  /** `address`: not the path of a file, such as an image on the web. */
  problem: 'missing' | 'local' | 'address';
}

const CONTENT_POLICY = [
  "default-src 'none'",
  "script-src 'none'",
  'img-src data:',
  'font-src data:',
  "style-src 'unsafe-inline'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

/** A note while the file is being built. */
interface NoteDraft {
  page: ProjectPage;
  /** Its id in the file. */
  id: string;
  document: NoteDocument;
  /** The first element with each id. */
  elements: Map<string, NoteElement>;
  /** Names of the places that a link opens, by id in the note. */
  places: Map<string, string>;
  listed: ListedNote;
}

/**
 * Build the file, and the list that the reader sees before it is saved.
 *
 * @param maxCharacters most characters of the document
 * @throws when a note has no form that every browser reads alike, or when the
 *   document would be too large
 */
export async function buildProjectExport(
  { source, pages, loadImage, pause = async () => {} }: ProjectExport,
  maxCharacters = MAX_EXPORT_CHARACTERS,
): Promise<{ html: string; list: ProjectExportList }> {
  const folderName = source.folder.slice(source.folder.lastIndexOf('/') + 1);
  const title = pages[0].title || folderName;
  const drafts: NoteDraft[] = [];
  for (const page of pages) {
    await pause();
    drafts.push(draftNote(page, drafts.length, folderName));
  }
  source.notes.forEach(({ isUtf8 }, index) => {
    if (!isUtf8) drafts[index].listed.warnings.push('not valid UTF-8: some characters are lost');
  });
  for (const draft of drafts) resolveLinks(draft, drafts, source);
  for (const { elements, places } of drafts) {
    for (const [id, name] of places) addPlace(elements.get(id)!, name);
  }

  const embedded = new Set<string>();
  const sections: string[] = [];
  let room = maxCharacters;
  for (const draft of drafts) {
    await pause();
    const load: ProjectExport['loadImage'] = async (path, imageRoom) => {
      await pause();
      return loadImage(path, imageRoom);
    };
    const section = await sectionOf(draft, source.folder, embedded, load, room);
    room -= section.length;
    sections.push(section);
  }
  const attachedFiles = source.files.filter((file) => !embedded.has(`${source.folder}/${file}`));
  const html = [
    '<!DOCTYPE html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy"${attribute('content', CONTENT_POLICY)}>`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)}</title>`,
    styleElement({
      css: `${tokenStyles}\n${projectStyles}\n${currentNoteRule(drafts)}`,
      media: null,
    }),
    '</head>',
    '<body>',
    navigation(title, drafts, attachedFiles),
    '<main>',
    ...sections,
    '</main>',
    // Last, so that the page shows before all of the fonts are read.
    styleElement({ css: fontStyles, media: null }),
    '</body>',
    '</html>',
    '',
  ].join('\n');
  if (html.length > maxCharacters) throw new ExportTooHeavyError('project');
  const notes = drafts.map(({ listed }) => listed);
  return { html, list: { title, notes, leftOut: source.leftOut, attachedFiles } };
}

function draftNote(page: ProjectPage, index: number, folderName: string): NoteDraft {
  const document = parseBody(page.markup);
  const elements = new Map<string, NoteElement>();
  for (const element of elementsOf(document)) {
    const id = attributeValue(element, 'id');
    if (id && !elements.has(id)) elements.set(id, element);
  }
  const fileName = page.file.slice(page.file.lastIndexOf('/') + 1);
  const title = page.title || (index === 0 ? folderName : fileName);
  // The author of an HTML note lays it out: its title shows in the list only.
  if (!isHtmlNote(page.file) && !hasMainHeading(document)) addMainHeading(document, title);
  return {
    page,
    id: index === 0 ? 'readme' : `note-${index}`,
    document,
    elements,
    places: new Map(),
    listed: {
      file: page.file,
      title,
      outsideLinks: [],
      lostLinks: [],
      outsideImages: [],
      missingImages: [],
      absolutePaths: [],
      warnings: [...page.warnings],
    },
  };
}

/** A figure, such as the drawing of a screen, has headings of its own. */
function hasMainHeading(document: NoteDocument): boolean {
  return elementsOf(document).some((element) => {
    if (element.tagName !== 'h1' || textContent(element).trim() === '') return false;
    let parent = element.parentNode;
    while (parent && isElement(parent) && parent.tagName !== 'figure') parent = parent.parentNode;
    return !(parent && isElement(parent));
  });
}

function addMainHeading(document: NoteDocument, title: string): void {
  const page = bodyOf(document).childNodes.find(isElement)!;
  const heading = createHtmlElement('h1', { class: 'condash-note-title' }, [createText(title)]);
  setChildren(page, [heading, ...page.childNodes]);
}

/** Point each link at its note or place in the file, or turn it into text. */
function resolveLinks(draft: NoteDraft, drafts: readonly NoteDraft[], source: ProjectSource): void {
  const { folder } = source;
  const outside = new Set<string>();
  const lost = new Map<string, LostLink['problem']>();
  const byPath = new Map(drafts.map((note) => [samePath(`${folder}/${note.page.file}`), note]));

  const addressInFile = (link: NoteElement, address: string): string | null => {
    // The author of an HTML note may use that class for a plain link.
    const mayHaveWikilinks = !isHtmlNote(draft.page.file);
    const wikilink =
      mayHaveWikilinks &&
      classNamesOf(link).includes('wikilink') &&
      attributeValue(link, 'data-slug');
    if (wikilink) {
      const own = folder.slice(folder.lastIndexOf('/') + 1);
      if ([own, shortSlug(own)].includes(wikilink)) return `#${drafts[0].id}`;
      outside.add(textContent(link));
      return null;
    }
    const kind = classifyNoteUrl(address);
    const fragment = address.includes('#') ? address.slice(address.indexOf('#') + 1).trim() : '';
    if (kind === 'web' || kind === 'mail') return address;
    if (kind === 'fragment') {
      if (fragment === '') return `#${draft.id}`;
      const place = placeIn(draft, fragment);
      if (place === null) lost.set(shorten(`#${decodeFragment(fragment)}`), 'missing');
      return place;
    }
    if (kind !== 'local') {
      outside.add(shorten(address));
      return null;
    }
    const target = localUrlPath(address);
    const path =
      target === ''
        ? `${folder}/${draft.page.file}`
        : resolvePath(`${folder}/${draft.page.file}`, target);
    const note = byPath.get(samePath(path));
    if (note) return placeIn(note, fragment) ?? `#${note.id}`;
    if (path !== folder && !path.startsWith(`${folder}/`)) outside.add(path);
    else {
      const inside = path.slice(folder.length + 1);
      lost.set(inside === '' ? './' : inside, whyLost(inside, source));
    }
    return null;
  };

  for (const link of elementsOf(draft.document)) {
    // parse5 splits the `xlink:` of an SVG attribute off.
    const addresses = link.attrs.filter(({ name }) => name === 'href');
    if (link.tagName !== 'a' || addresses.length === 0) continue;
    for (const attribute of addresses) {
      const resolved = addressInFile(link, attribute.value);
      if (resolved === null) {
        link.attrs = link.attrs.filter((other) => !addresses.includes(other));
        turnIntoText(link);
        break;
      }
      // A link in the file must not open the file again in another tab.
      if (resolved.startsWith('#')) {
        link.attrs = link.attrs.filter(({ name }) => name !== 'target');
      }
      attribute.value = resolved;
    }
  }
  draft.listed.outsideLinks = [...outside];
  draft.listed.lostLinks = [...lost].map(([path, problem]) => ({ path, problem }));
}

/** Why the file does not hold what is at this path of the project. */
function whyLost(path: string, { files, leftOut }: ProjectSource): LostLink['problem'] {
  if (path.split('/').some((name) => name.toLowerCase() === 'local')) return 'local';
  const wanted = samePath(path);
  if (leftOut.some(({ file }) => samePath(file) === wanted)) return 'left-out';
  // A folder too: the project itself, `notes`, or one with files in it.
  const isAttached =
    ['', 'notes'].includes(wanted) ||
    files.some((file) => `${samePath(file)}/`.startsWith(`${wanted}/`));
  return isAttached ? 'attached' : 'missing';
}

/** The address of a place in a note, or null when the note has no such place. */
function placeIn({ id: noteId, elements, places }: NoteDraft, fragment: string): string | null {
  const decoded = decodeFragment(fragment);
  // The headings of a Markdown note have percent escapes in their ids.
  const id = [fragment, decoded, encodeURIComponent(decoded)].find((name) => elements.has(name));
  if (id === undefined) return null;
  const name = places.get(id) ?? `${noteId}-${places.size + 1}`;
  places.set(id, name);
  return `#${name}`;
}

function decodeFragment(fragment: string): string {
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}

/** Follow a path written in a note. The result starts at the conception. */
function resolvePath(notePath: string, path: string): string {
  const segments = notePath.split('/').slice(0, -1);
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment !== '..') segments.push(segment);
    else if (segments.length === 0 || segments.at(-1) === '..') segments.push('..');
    else segments.pop();
  }
  return segments.join('/');
}

/** An accent has two spellings in Unicode, and a link may use the other one. */
function samePath(path: string): string {
  return path.normalize('NFC');
}

async function sectionOf(
  { page, id, document, places, listed }: NoteDraft,
  folder: string,
  embedded: Set<string>,
  loadImage: ProjectExport['loadImage'],
  room: number,
): Promise<string> {
  const outsideImages = new Set<string>();
  const load = async (address: string, imageRoom: number): Promise<NoteImage> => {
    const miss = (path: string, problem: MissingImage['problem']): NoteImage => {
      listed.missingImages.push({ path, problem });
      return { problem: 'missing' };
    };
    if (classifyNoteUrl(address) !== 'local') return miss(shorten(address), 'address');
    const path = resolvePath(`${folder}/${page.file}`, localUrlPath(address));
    const image = await loadImage(path, imageRoom);
    if ('data' in image) {
      if (image.isOutside) outsideImages.add(path);
      else embedded.add(path);
      return { data: image.data };
    }
    return image.problem === 'too-large' ? { problem: 'too-large' } : miss(path, image.problem);
  };
  const { markup, body, images } = await cleanMarkup(serializeContent(bodyOf(document)), load, {
    maxCharacters: room,
    locksQuestions: true,
  }).catch((error: unknown) => {
    if (error instanceof ExportTooHeavyError) throw new ExportTooHeavyError('project');
    throw new Error(`${page.file}: ${(error as Error).message}`);
  });
  listed.outsideImages = [...outsideImages];
  const paths = absolutePathsOf({
    body,
    styles: page.hasAllStyles ? [] : page.ownStyles.map(({ css }) => css),
    images,
    isLaidOut: page.hasAllStyles === true,
  });
  // The title of an HTML note is in no element of its page.
  listed.absolutePaths = [...new Set([...absolutePathsIn(listed.title), ...paths].map(shorten))];

  const styles = page.hasAllStyles
    ? page.ownStyles
    : [{ css: noteStyles, media: null }, ...page.ownStyles];
  return [
    `<section id="${id}"${attribute('aria-label', listed.title)}>`,
    `<p class="bar"><a href="#${id}-list">All notes</a></p>`,
    '<div class="frame"><div>',
    `<template shadowrootmode="open">${styles.map(styleElement).join('\n')}`,
    markup,
    '</template>',
    ...[...places.values()].map(placeElement),
    '</div></div>',
    // On a phone, the list is right below the note. This place is in the note, which so stays open.
    `<span id="${id}-list"></span>`,
    '</section>',
  ].join('\n');
}

function navigation(
  title: string,
  drafts: readonly NoteDraft[],
  attachedFiles: readonly string[],
): string {
  const items = drafts.map(
    ({ id, listed }) =>
      `<li><a href="#${id}">${escapeHtml(listed.title)}` +
      `<small>${escapeHtml(listed.file.replace(/^notes\//, ''))}</small></a></li>`,
  );
  const files = attachedFiles.map((file) => `<li>${escapeHtml(file)}</li>`);
  return [
    '<nav aria-label="Notes">',
    `<p>${escapeHtml(title)}</p>`,
    '<ul>',
    ...items,
    '</ul>',
    ...(files.length > 0
      ? [
          '<details>',
          '<summary>Files not included</summary>',
          '<ul>',
          ...files,
          '</ul>',
          '</details>',
        ]
      : []),
    '</nav>',
  ].join('\n');
}

/** Mark the note that shows in the list of notes. */
function currentNoteRule(drafts: readonly NoteDraft[]): string {
  const selectors = drafts.map(
    ({ id }) => `:root:has(#${id}:target,#${id} :target) nav [href="#${id}"]`,
  );
  const first = `:root:not(:has(main :target)) nav [href="#${drafts[0].id}"]`;
  return (
    `${[first, ...selectors].join(',')}` +
    '{background:var(--wf-accent-soft);color:var(--wf-accent);font-weight:600}'
  );
}

/** An address can be a whole file, and what looks like a path a whole text. */
function shorten(address: string): string {
  return address.length > 200 ? `${address.slice(0, 200)}…` : address;
}
