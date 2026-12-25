/**
 * The checker behind `condash notes check`. Errors are what the viewer removes
 * or cannot save; warnings are what will look wrong. It reads the source alone:
 * whether a local file exists is left to the caller, which has a disk.
 */
import { scanCss, type CssScan } from './css';
import {
  allowedUrlKinds,
  classifyNoteUrl,
  findUseProblems,
  isAllowedAttribute,
  isAllowedCharset,
  isAllowedElement,
  isAllowedInputType,
  isAllowedMetaName,
  localUrlPath,
  MAX_COPIED_ELEMENTS,
  MAX_ELEMENTS,
  MAX_NESTING_DEPTH,
  NOTE_CSS_URL_KINDS,
  type NoteTreeEntry,
  type NoteUrlKind,
  type NoteUseProblem,
} from './policy';
import { findQuestions, inputType } from './questions';
import {
  attributeValue,
  classNamesOf,
  isComment,
  isElement,
  isHtmlElement,
  isSvgElement,
  parseNoteWithinLimits,
  quote,
  textContent,
  walkNodes,
  type NoteComment,
  type NoteDocument,
  type NoteElement,
  type NoteLimit,
} from './source';
import {
  NOTE_CLASSES,
  NOTE_CODE_LANGUAGE_PREFIX,
  NOTE_LIVE_CLASS,
  NOTE_META_NAME,
  NOTE_QUESTION_CLASS,
  NOTE_SVG_STYLE_ATTRIBUTES,
} from './vocabulary';

export interface NoteIssue {
  severity: 'error' | 'warning';
  message: string;
  /** Line in the source, counted from 1; absent when the whole file is meant. */
  line?: number;
}

/** A local file the note shows or links to. */
export interface NoteLocalReference {
  use: 'image' | 'link';
  /** As written in the note, percent escapes decoded: relative to the note's folder. */
  path: string;
  line: number;
}

export interface NoteCheck {
  title: string | null;
  /** Content of `<meta name="condash-note">`. */
  kind: string | null;
  issues: NoteIssue[];
  localReferences: NoteLocalReference[];
}

/** What an element is inside of, itself included. */
interface Surroundings {
  isInQuestion: boolean;
  /** In a mask, white and black say what to show: they are not colours to theme. */
  isInMask: boolean;
  isInLightSvg: boolean;
  outermostSvg: NoteElement | null;
}

const OUTSIDE: Surroundings = {
  isInQuestion: false,
  isInMask: false,
  isInLightSvg: false,
  outermostSvg: null,
};

const USE_PROBLEMS: Record<NoteUseProblem, string> = {
  address: '<use> needs a plain "#id" address, without spaces or percent escapes',
  nested:
    '<use> copies a part that is or holds another <use>: copies of copies can fill the memory',
  'too-many': `<use> makes too many copies: a note may copy ${MAX_COPIED_ELEMENTS} elements in all`,
};

/**
 * How a note must begin, spaces reduced to one. Browsers look for the encoding
 * before they parse, by simpler rules: a comment, a `<title>` or an odd tag in
 * front could show them another declaration than the one read here. For the
 * same reason the attributes of `<html>` may hold only plain ASCII characters,
 * without `<` or `>`. What follows the declaration is not looked at.
 */
const HEAD_START = new RegExp(
  [
    /^\ufeff? ?(?:<!doctype html> ?)?/,
    /(?:<html(?: [a-z][a-z0-9-]*=(?:"[ !#-;=?-~]*"|'[ -&(-;=?-~]*'|[a-z0-9_.:-]+))* ?> ?)?/,
    /(?:<head> ?)?<meta charset=(["']?)utf-8\1 ?\/?>/,
  ]
    .map(({ source }) => source)
    .join(''),
  'i',
);
/** Browsers look for the encoding in this many bytes. */
const HEAD_START_LENGTH = 1024;

const LIMIT_PASSED: Record<NoteLimit, string> = {
  depth: `more than ${MAX_NESTING_DEPTH} elements are nested in one another`,
  elements: `the note makes more than ${MAX_ELEMENTS} elements; a formatting tag left open, such as <b>, makes one more in each paragraph after it`,
};

const LFS_POINTER_START = 'version https://git-lfs.github.com/spec/';

/** Check the source of a `.note.html` file. */
export function checkNote(source: string): NoteCheck {
  if (source.startsWith(LFS_POINTER_START)) {
    return unreadable(
      'this is a Git LFS pointer, not the note: fetch the file with "git lfs pull"',
    );
  }
  const document = parseNoteWithinLimits(source, MAX_NESTING_DEPTH);
  if (typeof document === 'string') return unreadable(LIMIT_PASSED[document]);
  const checker = new NoteChecker(source, document);
  checker.run();
  return {
    title: checker.title,
    kind: checker.kind,
    issues: checker.issues.sort((a, b) => (a.line ?? 0) - (b.line ?? 0)),
    localReferences: checker.localReferences,
  };
}

function unreadable(message: string): NoteCheck {
  return {
    title: null,
    kind: null,
    issues: [{ severity: 'error', message }],
    localReferences: [],
  };
}

class NoteChecker {
  title: string | null = null;
  kind: string | null = null;
  readonly issues: NoteIssue[] = [];
  readonly localReferences: NoteLocalReference[] = [];

  private hasCharset = false;
  /** Classes that the note styles itself. */
  private readonly ownClasses = new Set<string>();
  private readonly svgsWithFixedColours = new Set<NoteElement>();

  /** Filled from parent to child, since climbing up from each element takes quadratic time. */
  private readonly surroundings = new Map<NoteElement, Surroundings>();

  constructor(
    private readonly source: string,
    private readonly document: NoteDocument,
  ) {}

  run(): void {
    // First, because a class can be used above the rule that defines it.
    walkNodes(this.document, (node) => {
      if (isElement(node) && isHtmlElement(node) && node.tagName === 'style') {
        this.checkStyleElement(node);
      }
    });
    walkNodes(
      this.document,
      (node) => {
        if (isComment(node)) this.checkComment(node);
        return isElement(node) ? this.checkElement(node) : undefined;
      },
      { includeTemplates: true },
    );
    for (const question of findQuestions(this.document)) {
      for (const { message, element } of question.problems) {
        this.report('error', message, lineOf(element));
      }
    }
    this.checkUses();
    this.checkHead();
    this.checkEncoding();
  }

  private report(severity: NoteIssue['severity'], message: string, line?: number): void {
    this.issues.push(line === undefined ? { severity, message } : { severity, message, line });
  }

  private checkHead(): void {
    if (this.title === null) this.report('warning', 'missing <title>');
    if (this.kind === null) {
      this.report('warning', `missing <meta name="${NOTE_META_NAME}" content="…"> with a kind`);
    }
  }

  /** In an encoding other than UTF-8, a browser would read another text than this one. */
  private checkEncoding(): void {
    if (!this.hasCharset) {
      this.report('error', 'missing <meta charset="utf-8">');
    } else if (
      !HEAD_START.test(this.source.slice(0, HEAD_START_LENGTH).replace(/[ \t\r\n\f]+/g, ' '))
    ) {
      this.report(
        'error',
        'the note must begin with <meta charset="utf-8">: only <!doctype html>, <html> and <head> may come before it',
      );
    }
    // Browsers take a file that begins with `<`, NUL, `?`, NUL for UTF-16.
    if (this.source.includes('\0')) this.report('error', 'the file holds a NUL character');
  }

  private checkUses(): void {
    const elements: NoteElement[] = [];
    const entries: NoteTreeEntry[] = [];
    const positions = new Map<unknown, number>();
    walkNodes(this.document, (node) => {
      if (!isElement(node)) return;
      positions.set(node, elements.length);
      elements.push(node);
      entries.push({
        parent: positions.get(node.parentNode) ?? -1,
        id: attributeValue(node, 'id'),
        useAddresses: isSvgElement(node) && node.tagName === 'use' ? fragmentsOf(node) : null,
      });
    });
    for (const [position, problem] of findUseProblems(entries)) {
      this.report('error', USE_PROBLEMS[problem], lineOf(elements[position]));
    }
  }

  private checkComment({ sourceCodeLocation: location }: NoteComment): void {
    if (!location) return;
    const markup = this.source.slice(location.startOffset, location.endOffset);
    const isClosed = markup.startsWith('<!--') ? /--!?>$/.test(markup) : markup.endsWith('>');
    if (isClosed) return;
    this.report(
      'warning',
      'comment is not closed: everything after it is hidden',
      location.startLine,
    );
  }

  /** @returns false when what is inside the element needs no check */
  private checkElement(element: NoteElement): boolean {
    const line = lineOf(element);
    const { tagName } = element;
    this.surroundings.set(element, this.readSurroundings(element));
    if (tagName === 'template' && classNamesOf(element).includes(NOTE_LIVE_CLASS)) {
      this.report('error', 'live parts are not supported yet', line);
      return false;
    }
    const isKnownNamespace = isHtmlElement(element) || isSvgElement(element);
    if (!isKnownNamespace || !isAllowedElement(namespaceOf(element), tagName)) {
      const isMisplacedStyle = tagName === 'style';
      this.report(
        'error',
        isMisplacedStyle
          ? '<style> inside an SVG is not allowed: move its rules to a <style> outside'
          : `element ${quote(tagName)} is not allowed`,
        line,
      );
      return true;
    }

    if (isHtmlElement(element)) this.checkHtmlElement(element, line);
    this.checkAttributes(element);
    this.checkClasses(element, line);
    return true;
  }

  private readSurroundings(element: NoteElement): Surroundings {
    const { parentNode, tagName } = element;
    const outer = (isElement(parentNode) && this.surroundings.get(parentNode)) || OUTSIDE;
    const hasClass = (name: string): boolean => classNamesOf(element).includes(name);
    switch (tagName) {
      case 'fieldset':
        return { ...outer, isInQuestion: outer.isInQuestion || hasClass(NOTE_QUESTION_CLASS) };
      case 'mask':
        return { ...outer, isInMask: true };
      case 'svg':
        return {
          ...outer,
          isInLightSvg: outer.isInLightSvg || hasClass('light'),
          outermostSvg: outer.outermostSvg ?? element,
        };
      default:
        return outer;
    }
  }

  private checkHtmlElement(element: NoteElement, line: number): void {
    if (element.tagName === 'title') {
      this.title ??= textContent(element).trim() || null;
      if (!element.sourceCodeLocation?.endTag) {
        this.report('warning', '<title> is not closed: everything after it is hidden', line);
      }
    } else if (element.tagName === 'meta') {
      this.checkMeta(element, line);
    } else if (
      element.tagName === 'input' &&
      !isAllowedInputType(attributeValue(element, 'type') ?? '')
    ) {
      this.report('error', `input type ${quote(inputType(element))} is not allowed`, line);
    }
    const isAnswerField = ['input', 'textarea'].includes(element.tagName);
    if (isAnswerField && !this.surroundings.get(element)!.isInQuestion) {
      this.report(
        'warning',
        `<${element.tagName}> outside a <fieldset class="question">: its answer cannot be saved`,
        line,
      );
    }
  }

  private checkMeta(meta: NoteElement, line: number): void {
    const name = attributeValue(meta, 'name');
    const charset = attributeValue(meta, 'charset');
    if (charset !== null) {
      this.hasCharset = true;
      if (!isAllowedCharset(charset)) {
        this.report('error', `encoding ${quote(charset)} is not allowed: use utf-8`, line);
      }
    }
    if (name === NOTE_META_NAME) {
      this.kind ??= attributeValue(meta, 'content')?.trim() || null;
    } else if (name !== null && !isAllowedMetaName(name)) {
      this.report('error', `<meta name=${quote(name)}> is not allowed`, line);
    }
  }

  private checkAttributes(element: NoteElement): void {
    const namespace = namespaceOf(element);
    for (const { name: localName, prefix, value } of element.attrs) {
      const name = prefix ? `${prefix}:${localName}` : localName;
      const line = attributeLine(element, name);
      if (/^on/i.test(name)) {
        this.report('error', `event handler ${quote(name)} is not allowed`, line);
        continue;
      }
      if (!isAllowedAttribute(namespace, element.tagName, name)) {
        this.report(
          'error',
          `attribute ${quote(name)} is not allowed on <${element.tagName}>`,
          line,
        );
        continue;
      }

      const urlKinds = allowedUrlKinds(namespace, element.tagName, name);
      if (urlKinds) this.checkAddress(element, value, urlKinds, line);
      if (name === 'style') {
        this.checkInlineCss(element, value, line);
      } else if (namespace === 'svg' && NOTE_SVG_STYLE_ATTRIBUTES.includes(name)) {
        this.checkInlineCss(element, `${name}: ${value}`, line);
      }
    }
  }

  private checkAddress(
    element: NoteElement,
    url: string,
    allowedKinds: readonly NoteUrlKind[],
    line: number,
  ): void {
    const kind = classifyNoteUrl(url);
    if (!allowedKinds.includes(kind)) {
      this.report('error', addressMessage(url, kind, element.tagName), line);
    } else if (kind === 'local') {
      const path = localUrlPath(url);
      if (path !== '') {
        this.localReferences.push({ use: element.tagName === 'a' ? 'link' : 'image', path, line });
      }
    }
  }

  private checkStyleElement(style: NoteElement): void {
    const css = textContent(style);
    const firstLine = style.childNodes[0]?.sourceCodeLocation?.startLine ?? lineOf(style);
    const lineBreaks = [...css.matchAll(/\n/g)].map(({ index }) => index);
    const lineAt = (offset: number): number => firstLine + countBelow(lineBreaks, offset);

    const scan = scanCss(css);
    scan.classNames.forEach((name) => this.ownClasses.add(name));
    this.checkCssLoads(scan, lineAt);
    for (const { text, offset } of scan.fixedColours) {
      this.report('warning', fixedColourMessage(text), lineAt(offset));
    }
    // The cleaner drops a whole <style> that looks like it holds a tag.
    const tagLike = css.search(/<[/\w!]/);
    if (tagLike >= 0) {
      this.report(
        'error',
        '"<" in a <style> drops the whole <style>: put a space after it, or write \\3c in a string, as in syntax: "\\3c angle>"',
        lineAt(tagLike),
      );
    }
  }

  private checkInlineCss(element: NoteElement, css: string, line: number): void {
    const scan = scanCss(css);
    this.checkCssLoads(scan, () => line);
    const { isInMask, isInLightSvg, outermostSvg: svg } = this.surroundings.get(element)!;
    if (scan.fixedColours.length === 0 || isInMask) return;

    const { text } = scan.fixedColours[0];
    if (svg === null) {
      this.report('warning', fixedColourMessage(text), line);
    } else if (!isInLightSvg && !this.svgsWithFixedColours.has(svg)) {
      this.svgsWithFixedColours.add(svg);
      this.report(
        'warning',
        `fixed colour ${quote(text)} in an SVG: use the shared classes, or class="light" on an imported drawing`,
        line,
      );
    }
  }

  private checkCssLoads(scan: CssScan, lineAt: (offset: number) => number): void {
    for (const { text, offset } of scan.forbiddenLoads) {
      this.report('error', `${quote(text)} is not allowed in CSS`, lineAt(offset));
    }
    for (const { text, offset } of scan.urls) {
      const kind = classifyNoteUrl(text);
      if (!NOTE_CSS_URL_KINDS.includes(kind)) {
        this.report('error', addressMessage(text, kind, 'css'), lineAt(offset));
      }
    }
  }

  private checkClasses(element: NoteElement, line: number): void {
    for (const className of classNamesOf(element)) {
      if (this.ownClasses.has(className) || isCodeLanguage(element, className)) continue;
      const shared = NOTE_CLASSES.filter(({ name }) => name === className);
      const works = shared.some(
        ({ namespace, elements }) =>
          namespace === namespaceOf(element) && (elements?.includes(element.tagName) ?? true),
      );
      if (works) continue;
      this.report(
        'warning',
        shared.length > 0
          ? `class ${quote(className)} has no effect on <${element.tagName}>`
          : `unknown class ${quote(className)}: not a shared class, and no rule in the note's <style>`,
        line,
      );
    }
  }
}

/** The addresses of a `<use>` inside the note; the other ones are refused as attributes. */
function fragmentsOf(use: NoteElement): string[] {
  return use.attrs
    .filter(({ name, value }) => name === 'href' && classifyNoteUrl(value) === 'fragment')
    .map(({ value }) => value);
}

function namespaceOf(element: NoteElement): 'html' | 'svg' {
  return isSvgElement(element) ? 'svg' : 'html';
}

function lineOf(element: NoteElement): number {
  return element.sourceCodeLocation?.startLine ?? 1;
}

function attributeLine(element: NoteElement, name: string): number {
  // parse5 files positions under the name as written, which it lower-cases.
  return element.sourceCodeLocation?.attrs?.[name.toLowerCase()]?.startLine ?? lineOf(element);
}

/** How many of the ascending `numbers` are below `limit`. */
function countBelow(numbers: readonly number[], limit: number): number {
  let low = 0;
  let high = numbers.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (numbers[middle] < limit) low = middle + 1;
    else high = middle;
  }
  return low;
}

function isCodeLanguage(element: NoteElement, className: string): boolean {
  return (
    ['pre', 'code'].includes(element.tagName) && className.startsWith(NOTE_CODE_LANGUAGE_PREFIX)
  );
}

function addressMessage(url: string, kind: NoteUrlKind, usedBy: string): string {
  if (kind === 'web' && usedBy !== 'a') {
    return `remote file ${quote(url)} is not allowed: keep a copy next to the note`;
  }
  if (kind === 'local') {
    return usedBy === 'css'
      ? `file ${quote(url)} is not allowed in CSS: show it with <img>`
      : `<${usedBy}> can only refer to a part of the same note, not to ${quote(url)}`;
  }
  if (/^(?:file:|\/(?![\\/]))/i.test(url.trim())) {
    return `absolute path ${quote(url)} is not allowed: write it relative to the note`;
  }
  return `address ${quote(url)} is not allowed here`;
}

function fixedColourMessage(colour: string): string {
  return `fixed colour ${quote(colour)} does not follow the theme: use a var(--wf-…) colour`;
}
