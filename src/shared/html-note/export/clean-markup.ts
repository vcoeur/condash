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
 * @param maxCharacters most characters of the markup with its images
 * @throws when browsers could read the result in another way than it was
 *   checked, or when the images are too heavy
 */
export async function cleanMarkup(
  markup: string,
  loadImage: LoadImage,
  maxCharacters = MAX_EXPORT_CHARACTERS,
): Promise<CleanMarkup> {
  let written = await embedImages(markup, loadImage, maxCharacters);
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const document = parseBody(written);
    removeActiveContent(document);
    for (const element of elementsOf(document)) cleanAddresses(element);
    keepUndrawnDiagramsAsText(document);
    showWholeAnswers(document);
    const questions = lockOtherControls(document);
    const cleaned = serializeContent(bodyOf(document));
    // Some markup reads back as another tree, which then needs its own cleaning.
    if (cleaned === written) {
      const page = elementsOf(document).find((element) =>
        classNamesOf(element).includes('html-note'),
      );
      return { markup: cleaned, lang: page ? attributeValue(page, 'lang') : null, questions };
    }
    written = cleaned;
  }
  throw new Error('the markup of this note cannot be written in a stable way');
}

function parseBody(markup: string): NoteDocument {
  return parseNoteSource(`<!DOCTYPE html><html><head></head><body>${markup}</body></html>`);
}

function bodyOf(document: NoteDocument): NoteElement {
  return elementsOf(document).find(({ tagName }) => tagName === 'body')!;
}

function elementsOf(root: NoteDocument | NoteElement): NoteElement[] {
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

async function embedImages(
  markup: string,
  loadImage: LoadImage,
  maxCharacters: number,
): Promise<string> {
  const document = parseBody(markup);
  const loaded = new Map<string, string>();
  let room = maxCharacters - markup.length;
  for (const image of elementsOf(document).filter(isImage)) {
    for (const attribute of image.attrs.filter(isAddress)) {
      const address = attribute.value;
      if (isEmbeddedImage(address)) continue;
      let data = loaded.get(address);
      if (data === undefined) {
        const image = await loadImage(address, room);
        if ('problem' in image && image.problem === 'too-large') throw new ExportTooHeavyError();
        data = 'data' in image ? image.data : '';
        loaded.set(address, data);
      }
      // Read once, but written at each place that shows it.
      room -= data.length;
      if (room < 0) throw new ExportTooHeavyError();
      attribute.value = data;
    }
  }
  return serializeContent(bodyOf(document));
}

function removeActiveContent(document: NoteDocument): void {
  const removed: NoteChild[] = [];
  walkNodes(document, (node) => {
    if (isComment(node)) removed.push(node);
    if (!isElement(node)) return;
    const isPageTitle = node.tagName === 'title' && isHtmlElement(node);
    if (ACTIVE_ELEMENTS.has(node.tagName) || isPageTitle) removed.push(node);
    node.attrs = node.attrs.filter(({ name }) => !/^(?:on|srcdoc$)/i.test(name));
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
  if (!isLink || !hadAddress || element.attrs.some(isAddress)) return;
  if (isRunButton(element)) replaceNode(element, null);
  else turnIntoText(element);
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

/** A link that would be broken for the reader: its content stays, in a plain element. */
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

/** Disable every control outside of a question that condash can save. */
function lockOtherControls(document: NoteDocument): ExportedQuestion[] {
  const isLocked = (control: NoteElement): boolean => attributeValue(control, 'disabled') !== null;
  const questions = findQuestions(document)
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
    if (!['input', 'textarea'].includes(element.tagName) || open.has(element)) continue;
    if (!isLocked(element)) element.attrs.push({ name: 'disabled', value: '' });
  }
  return questions.map(({ name, legend, options, answer }) => ({
    name,
    legend,
    options: options.map(({ value, label }) => ({ value, label })),
    answer,
  }));
}
