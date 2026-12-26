/**
 * The last pass over the markup of an exported note, whichever caller it comes
 * from: nothing active stays, no address of a local file, and no control whose
 * answer condash could not take back.
 */
import { classifyNoteUrl, isEmbeddedImage, type NoteUrlKind } from '../policy';
import { findQuestions, type NoteAnswer, type NoteQuestionOption } from '../questions';
import {
  attributeValue,
  classNamesOf,
  createHtmlElement,
  createText,
  isComment,
  isElement,
  isHtmlElement,
  isSvgElement,
  parseNoteSource,
  replaceNode,
  serializeContent,
  textContent,
  walkNodes,
  type NoteChild,
  type NoteDocument,
  type NoteElement,
} from '../source';
import { NOTE_RUN_CLASS } from '../vocabulary';
import { answerRows } from './answer-rows';
import { ExportTooHeavyError, MAX_EXPORT_CHARACTERS, type NoteImage } from './limits';

/** A question whose answer condash can take back, as the export shows it. */
export interface ExportedQuestion {
  name: string;
  legend: string;
  options: NoteQuestionOption[];
  answer: NoteAnswer;
}

/** Load the image at an address, unless its `data:` address would exceed `room` characters. */
export type LoadImage = (address: string, room: number) => Promise<NoteImage>;

interface CleanMarkup {
  markup: string;
  lang: string | null;
  questions: ExportedQuestion[];
  /** The tree of the markup, with a short address in place of each loaded image. */
  body: NoteElement;
  /** The `data:` addresses of these images. */
  images: string[];
}

interface CleanOptions {
  /** Most characters of the markup with its images. */
  maxCharacters?: number;
  /** Lock the questions too, for a page without a script to copy their answers. */
  locksQuestions?: boolean;
}

/** Neither the checker nor the app's cleaner lets one of these through. */
const ACTIVE_ELEMENTS = new Set([
  ...['script', 'noscript', 'template', 'meta', 'base', 'link', 'form', 'plaintext', 'xmp'],
  ...['iframe', 'frame', 'frameset', 'object', 'embed', 'audio', 'video'],
  ...['animate', 'animateMotion', 'animateTransform', 'set'],
]);
const LINK_KINDS: readonly NoteUrlKind[] = ['fragment', 'web', 'mail'];
const REFERENCE_KINDS: readonly NoteUrlKind[] = ['fragment', 'image-data'];
const ADDRESS_ATTRIBUTES = ['href', 'src', 'xlink:href'];
const MAX_ROUNDS = 5;

/**
 * Clean the markup of a note.
 *
 * @param markup the `.html-note` element, with everything in it
 * @throws when browsers could read the result in another way than it was
 *   checked, or when the images are too heavy
 */
export async function cleanMarkup(
  markup: string,
  loadImage: LoadImage,
  { maxCharacters = MAX_EXPORT_CHARACTERS, locksQuestions = false }: CleanOptions = {},
): Promise<CleanMarkup> {
  const {
    written: loaded,
    images,
    putImages,
  } = await embedImages(markup, loadImage, maxCharacters);
  let written = loaded;
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const document = parseBody(written);
    removeActiveContent(document);
    for (const element of elementsOf(document)) cleanAddresses(element);
    keepUndrawnDiagramsAsText(document);
    showWholeAnswers(document);
    const questions = lockOtherControls(document, locksQuestions);
    const body = bodyOf(document);
    const cleaned = serializeContent(body);
    // Some markup reads back as another tree, which then needs its own cleaning.
    if (cleaned === written) {
      const page = elementsOf(document).find((element) =>
        classNamesOf(element).includes('html-note'),
      );
      const lang = page ? attributeValue(page, 'lang') : null;
      return { markup: putImages(cleaned), lang, questions, body, images };
    }
    written = cleaned;
  }
  throw new Error('the markup of this note cannot be written in a stable way');
}

/** Read the markup of a page as the body of a document. */
export function parseBody(markup: string): NoteDocument {
  return parseNoteSource(`<!DOCTYPE html><html><head></head><body>${markup}</body></html>`);
}

export function bodyOf(document: NoteDocument): NoteElement {
  return elementsOf(document).find(({ tagName }) => tagName === 'body')!;
}

export function elementsOf(root: NoteDocument | NoteElement): NoteElement[] {
  const elements: NoteElement[] = [];
  walkNodes(root, (node) => {
    if (isElement(node)) elements.push(node);
  });
  return elements;
}

function isImage(element: NoteElement): boolean {
  return isHtmlElement(element) ? element.tagName === 'img' : element.tagName === 'image';
}

/** Names as written: parse5 splits the `xlink:` of an SVG attribute off. */
function isAddress({ name }: { name: string }): boolean {
  return ADDRESS_ATTRIBUTES.includes(name);
}

interface EmbeddedImages {
  /** The markup, with a short address in place of each image. */
  written: string;
  images: string[];
  /** Put the images in place of their short addresses. */
  putImages: (markup: string) => string;
}

/** The parser reads each character in turn: it never gets those of the images. */
async function embedImages(
  markup: string,
  loadImage: LoadImage,
  maxCharacters: number,
): Promise<EmbeddedImages> {
  const document = parseBody(markup);
  /** Position in `images` by address, or null for one that is missing. */
  const loaded = new Map<string, number | null>();
  const images: string[] = [];
  // Random, so that no text of a note can pass for an image.
  const standIn = `data:image/png;base64,condash${Math.random().toString(36).slice(2)}/`;
  let room = maxCharacters - markup.length;
  for (const image of elementsOf(document).filter(isImage)) {
    useFirstOfSet(image);
    for (const attribute of image.attrs.filter(isAddress)) {
      const address = attribute.value;
      if (isEmbeddedImage(address)) continue;
      let position = loaded.get(address);
      if (position === undefined) {
        const image = await loadImage(address, room);
        if ('problem' in image && image.problem === 'too-large') throw new ExportTooHeavyError();
        position = 'data' in image ? images.push(image.data) - 1 : null;
        loaded.set(address, position);
      }
      if (position === null) {
        attribute.value = '';
        continue;
      }
      // Read once, but written at each place that shows it.
      room -= images[position].length;
      if (room < 0) throw new ExportTooHeavyError();
      attribute.value = `${standIn}${position}/`;
    }
  }
  return {
    written: serializeContent(bodyOf(document)),
    images,
    putImages: (cleaned) =>
      cleaned
        .split(standIn)
        .map((piece, index) => {
          if (index === 0) return piece;
          const slash = piece.indexOf('/');
          return images[Number(piece.slice(0, slash))] + piece.slice(slash + 1);
        })
        .join(''),
  };
}

/** A browser prefers `srcset` to `src`, and the file holds one image, not a set. */
function useFirstOfSet(image: NoteElement): void {
  const set = attributeValue(image, 'srcset')?.trim();
  if (!set) return;
  image.attrs = image.attrs.filter(({ name }) => name !== 'srcset');
  if (!image.attrs.some(isAddress)) {
    image.attrs.push({ name: 'src', value: set.split(/\s/)[0].replace(/,$/, '') });
  }
}

function removeActiveContent(document: NoteDocument): void {
  const removed: NoteChild[] = [];
  walkNodes(document, (node) => {
    if (isComment(node)) removed.push(node);
    if (!isElement(node)) return;
    const isPageTitle = node.tagName === 'title' && isHtmlElement(node);
    if (ACTIVE_ELEMENTS.has(node.tagName) || isPageTitle) removed.push(node);
    node.attrs = node.attrs.filter(({ name }) => !/^(?:on|srcdoc$|srcset$)/i.test(name));
  });
  for (const node of removed) replaceNode(node, null);
}

function cleanAddresses(element: NoteElement): void {
  if (isImage(element)) {
    element.attrs = element.attrs.filter(
      (attribute) => !isAddress(attribute) || isEmbeddedImage(attribute.value),
    );
    if (!element.attrs.some(isAddress)) replaceNode(element, missingImage(element));
    return;
  }
  const isLink = element.tagName === 'a';
  const kinds = isLink ? LINK_KINDS : REFERENCE_KINDS;
  const hadAddress = element.attrs.some(isAddress);
  element.attrs = element.attrs.filter(
    (attribute) => !isAddress(attribute) || kinds.includes(classifyNoteUrl(attribute.value)),
  );
  if (isLink && hadAddress && !element.attrs.some(isAddress)) dropLink(element);
}

/** For a link that would be broken for the reader: its content stays, except in a `run` button. */
export function dropLink(link: NoteElement): void {
  if (isRunButton(link)) replaceNode(link, null);
  else turnIntoText(link);
}

/** Its text alone would promise something that the export does not have. */
function isRunButton(link: NoteElement): boolean {
  const holdsPicture = elementsOf(link).some((inner) => isImage(inner) || isSvgElement(inner));
  return isHtmlElement(link) && classNamesOf(link).includes(NOTE_RUN_CLASS) && !holdsPicture;
}

/** What the image showed, without its address. An SVG has no text to put there. */
function missingImage(image: NoteElement): NoteElement | null {
  if (!isHtmlElement(image)) return null;
  const alt = attributeValue(image, 'alt')?.trim();
  return createHtmlElement('span', { class: 'condash-missing-image' }, [
    createText(`Image not available${alt ? `: ${alt}` : ''}`),
  ]);
}

/** The content of the link stays, in a plain element. */
function turnIntoText(link: NoteElement): void {
  const name = isHtmlElement(link) ? 'span' : isInSvgText(link) ? 'tspan' : 'g';
  link.tagName = name;
  link.nodeName = name;
  link.attrs = link.attrs.filter((attribute) => !['target', 'rel'].includes(attribute.name));
}

function isInSvgText(element: NoteElement): boolean {
  for (let parent = element.parentNode; parent && isElement(parent); parent = parent.parentNode) {
    if (!isSvgElement(parent)) return false;
    if (parent.tagName === 'text') return true;
  }
  return false;
}

/** Without a drawing, the block looks like any other code. */
function keepUndrawnDiagramsAsText(document: NoteDocument): void {
  for (const block of elementsOf(document)) {
    const names = classNamesOf(block);
    if (block.tagName !== 'pre' || !names.includes('mermaid')) continue;
    if (elementsOf(block).some(isSvgElement)) continue;
    const classAttribute = block.attrs.find(({ name }) => name === 'class')!;
    classAttribute.value = names
      .map((name) => (name === 'mermaid' ? 'language-mermaid' : name))
      .join(' ');
  }
}

/** Browsers with `field-sizing` ignore the rows. */
function showWholeAnswers(document: NoteDocument): void {
  for (const field of elementsOf(document)) {
    if (field.tagName !== 'textarea') continue;
    const rows = answerRows(textContent(field));
    const written = field.attrs.find(({ name }) => name === 'rows');
    // Without the attribute, HTML gives a field two rows.
    if (rows <= (Number(written?.value) || 2)) continue;
    if (written) written.value = String(rows);
    else field.attrs.push({ name: 'rows', value: String(rows) });
  }
}

const CONTROLS = ['input', 'textarea', 'select', 'button'];

/** Disable every control outside of a question that condash can save. */
function lockOtherControls(document: NoteDocument, locksQuestions: boolean): ExportedQuestion[] {
  const isLocked = (control: NoteElement): boolean => attributeValue(control, 'disabled') !== null;
  const questions = (locksQuestions ? [] : findQuestions(document))
    .map((question) => ({
      ...question,
      controls: question.textarea
        ? [question.textarea]
        : question.options.map(({ input }) => input),
    }))
    // The app has locked what the checker found wrong in the source itself.
    .filter(({ problems, controls }) => problems.length === 0 && !controls.some(isLocked));
  const open = new Set(questions.flatMap(({ controls }) => controls));
  for (const element of elementsOf(document)) {
    if (!CONTROLS.includes(element.tagName) || open.has(element)) continue;
    if (!isLocked(element)) element.attrs.push({ name: 'disabled', value: '' });
  }
  return questions.map(({ name, legend, options, answer }) => ({
    name,
    legend,
    options: options.map(({ value, label }) => ({ value, label })),
    answer,
  }));
}
