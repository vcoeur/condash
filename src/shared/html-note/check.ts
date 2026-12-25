/**
 * The checker behind `condash notes check`. Errors are what the viewer removes
 * or cannot save; warnings are what will look wrong. It reads the source alone:
 * whether a local file exists is left to the caller, which has a disk.
 */
import { scanCss, type CssScan } from './css';
import {
  allowedUrlKinds,
  classifyNoteUrl,
  isAllowedAttribute,
  isAllowedElement,
  localUrlPath,
  NOTE_CSS_URL_KINDS,
  type NoteUrlKind,
} from './policy';
import { findQuestions, inputType } from './questions';
import {
  attributeValue,
  classNamesOf,
  isElement,
  isHtmlElement,
  isSvgElement,
  parseNoteSource,
  quote,
  textContent,
  walkNodes,
  type NoteDocument,
  type NoteElement,
} from './source';
import {
  NOTE_CLASSES,
  NOTE_CODE_LANGUAGE_PREFIX,
  NOTE_INPUT_TYPES,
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

/** Check the source of a `.note.html` file. */
export function checkNote(source: string): NoteCheck {
  const document = parseNoteSource(source);
  const checker = new NoteChecker(document);
  checker.run();
  return {
    title: checker.title,
    kind: checker.kind,
    issues: checker.issues.sort((a, b) => (a.line ?? 0) - (b.line ?? 0)),
    localReferences: checker.localReferences,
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

  constructor(private readonly document: NoteDocument) {}

  run(): void {
    // First, because a class can be used above the rule that defines it.
    walkNodes(this.document, (node) => {
      if (isElement(node) && isHtmlElement(node) && node.tagName === 'style') {
        this.checkStyleElement(node);
      }
    });
    walkNodes(this.document, (node) => (isElement(node) ? this.checkElement(node) : undefined), {
      includeTemplates: true,
    });
    for (const question of findQuestions(this.document)) {
      for (const { message, element } of question.problems) {
        this.report('error', message, lineOf(element));
      }
    }
    this.checkHead();
  }

  private report(severity: NoteIssue['severity'], message: string, line?: number): void {
    this.issues.push(line === undefined ? { severity, message } : { severity, message, line });
  }

  private checkHead(): void {
    if (this.title === null) this.report('warning', 'missing <title>');
    if (this.kind === null) {
      this.report('warning', `missing <meta name="${NOTE_META_NAME}" content="…"> with a kind`);
    }
    if (!this.hasCharset) this.report('warning', 'missing <meta charset="utf-8">');
  }

  /** @returns false when what is inside the element needs no check */
  private checkElement(element: NoteElement): boolean {
    const line = lineOf(element);
    const { tagName } = element;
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

  private checkHtmlElement(element: NoteElement, line: number): void {
    if (element.tagName === 'title') {
      this.title ??= textContent(element).trim() || null;
    } else if (element.tagName === 'meta') {
      this.checkMeta(element, line);
    } else if (element.tagName === 'input' && !NOTE_INPUT_TYPES.includes(inputType(element))) {
      this.report('error', `input type ${quote(inputType(element))} is not allowed`, line);
    }
    if (['input', 'textarea'].includes(element.tagName) && !isInQuestion(element)) {
      this.report(
        'warning',
        `<${element.tagName}> outside a <fieldset class="question">: its answer cannot be saved`,
        line,
      );
    }
  }

  private checkMeta(meta: NoteElement, line: number): void {
    const name = attributeValue(meta, 'name');
    if (attributeValue(meta, 'charset') !== null) {
      this.hasCharset = true;
    } else if (name === NOTE_META_NAME) {
      this.kind ??= attributeValue(meta, 'content')?.trim() || null;
    } else if (name !== null) {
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
    const lineAt = (offset: number): number =>
      firstLine + css.slice(0, offset).split('\n').length - 1;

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
        '"<" in a <style> needs a space after it, or the whole <style> is dropped',
        lineAt(tagLike),
      );
    }
  }

  private checkInlineCss(element: NoteElement, css: string, line: number): void {
    const scan = scanCss(css);
    this.checkCssLoads(scan, () => line);
    if (scan.fixedColours.length === 0) return;

    const { text } = scan.fixedColours[0];
    const svg = outermostSvg(element);
    if (svg === null) {
      this.report('warning', fixedColourMessage(text), line);
    } else if (!isInLightSvg(element) && !this.svgsWithFixedColours.has(svg)) {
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
      this.report('error', `${text} is not allowed in CSS`, lineAt(offset));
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

function isInQuestion(element: NoteElement): boolean {
  return ancestors(element).some(
    (ancestor) =>
      ancestor.tagName === 'fieldset' && classNamesOf(ancestor).includes(NOTE_QUESTION_CLASS),
  );
}

function isInLightSvg(element: NoteElement): boolean {
  return [element, ...ancestors(element)].some(
    (ancestor) => ancestor.tagName === 'svg' && classNamesOf(ancestor).includes('light'),
  );
}

function outermostSvg(element: NoteElement): NoteElement | null {
  return [element, ...ancestors(element)].filter(({ tagName }) => tagName === 'svg').at(-1) ?? null;
}

function ancestors(element: NoteElement): NoteElement[] {
  const found: NoteElement[] = [];
  for (let node = element.parentNode; node !== null && isElement(node); node = node.parentNode) {
    found.push(node);
  }
  return found;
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
  return `address ${quote(url)} is not allowed here`;
}

function fixedColourMessage(colour: string): string {
  return `fixed colour ${quote(colour)} does not follow the theme: use a var(--wf-…) colour`;
}
