/**
 * Finds what the checker needs in a piece of CSS: class selectors, addresses,
 * loading forms a note may not use, and fixed colours. It reads tokens rather
 * than matching text, because CSS escapes and comments can hide a `url(` or an
 * `@import` from a pattern.
 */

interface CssToken {
  type: 'ident' | 'function' | 'at' | 'hash' | 'string' | 'url' | 'number' | 'delimiter';
  value: string;
  offset: number;
}

interface CssFinding {
  text: string;
  /** Position in the scanned text. */
  offset: number;
}

export interface CssScan {
  classNames: Set<string>;
  urls: CssFinding[];
  /** `@import`, and functions that load a file from a plain string. */
  forbiddenLoads: CssFinding[];
  fixedColours: CssFinding[];
}

const NAME_CHARACTER = /[-\w\u0080-\uffff]/;
const NAME_START = /[a-z_\u0080-\uffff]/i;
const NUMBER = /[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?/iy;
const ESCAPE = /\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|([^\r\n\f]))/iy;
const LINE_CONTINUATION = /\\(?:\r\n|[\r\n\f])/y;

const STRING_LOADING_FUNCTIONS = new Set(['image-set', '-webkit-image-set', 'image', 'src']);

const COLOUR_FUNCTIONS = new Set(
  'rgb rgba hsl hsla hwb lab lch oklab oklch color device-cmyk'.split(' '),
);
const COLOUR_PROPERTY =
  /color|background|fill|stroke|border|outline|shadow|column-rule|text-decoration|^--/;
const HEX_COLOUR = /^(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const COLOUR_NAMES = new Set(
  `aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet
  brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan
  darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen
  darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey
  darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite
  forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew
  hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue
  lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon
  lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime
  limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple
  mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue
  mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid
  palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum
  powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen
  seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal
  thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen`.split(/\s+/),
);

/** Scan a stylesheet, or the declarations of a `style` attribute. */
export function scanCss(css: string): CssScan {
  const scan: CssScan = {
    classNames: new Set(),
    urls: [],
    forbiddenLoads: [],
    fixedColours: [],
  };
  const tokens = tokenize(css);
  let statement: CssToken[] = [];
  tokens.forEach((token, index) => {
    collectLoads(token, tokens[index + 1], scan);
    if (token.type !== 'delimiter' || !'{};'.includes(token.value)) {
      statement.push(token);
      return;
    }
    // Text before a `{` is a selector; anything else is a declaration.
    if (token.value === '{') collectClassNames(statement, scan);
    else collectFixedColours(statement, scan);
    statement = [];
  });
  collectFixedColours(statement, scan);
  return scan;
}

function collectLoads(token: CssToken, next: CssToken | undefined, scan: CssScan): void {
  const name = token.value.toLowerCase();
  if (token.type === 'url') {
    scan.urls.push({ text: token.value, offset: token.offset });
  } else if (token.type === 'function' && name === 'url' && next?.type === 'string') {
    scan.urls.push({ text: next.value, offset: token.offset });
  } else if (token.type === 'function' && STRING_LOADING_FUNCTIONS.has(name)) {
    scan.forbiddenLoads.push({ text: `${name}()`, offset: token.offset });
  } else if (token.type === 'at' && name === 'import') {
    scan.forbiddenLoads.push({ text: '@import', offset: token.offset });
  }
}

function collectClassNames(selector: CssToken[], scan: CssScan): void {
  selector.forEach((token, index) => {
    const next = selector[index + 1];
    if (token.type === 'delimiter' && token.value === '.' && next?.type === 'ident') {
      scan.classNames.add(next.value);
    }
  });
}

function collectFixedColours(declaration: CssToken[], scan: CssScan): void {
  const [property, colon, ...value] = declaration;
  if (property?.type !== 'ident' || colon?.value !== ':') return;
  const takesColourNames = COLOUR_PROPERTY.test(property.value.toLowerCase());
  value.forEach((token, index) => {
    const name = token.value.toLowerCase();
    const isRelativeColour = value[index + 1]?.value.toLowerCase() === 'from';
    if (token.type === 'hash' && HEX_COLOUR.test(name)) {
      scan.fixedColours.push({ text: `#${token.value}`, offset: token.offset });
    } else if (token.type === 'function' && COLOUR_FUNCTIONS.has(name) && !isRelativeColour) {
      scan.fixedColours.push({ text: `${name}()`, offset: token.offset });
    } else if (token.type === 'ident' && takesColourNames && COLOUR_NAMES.has(name)) {
      scan.fixedColours.push({ text: name, offset: token.offset });
    }
  });
}

/** Split CSS into tokens, dropping comments and whitespace (CSS Syntax Level 3). */
function tokenize(css: string): CssToken[] {
  const tokens: CssToken[] = [];
  let position = 0;

  const isNameStart = (at: number): boolean => {
    if (css[at] === '\\') return isEscape(at);
    if (css[at] !== '-') return NAME_START.test(css[at] ?? '');
    return css[at + 1] === '-' || NAME_START.test(css[at + 1] ?? '') || isEscape(at + 1);
  };

  const isEscape = (at: number): boolean => {
    ESCAPE.lastIndex = at;
    return ESCAPE.test(css);
  };

  const readEscape = (): string => {
    ESCAPE.lastIndex = position;
    const match = ESCAPE.exec(css);
    if (!match) {
      position += 1;
      return '';
    }
    position = ESCAPE.lastIndex;
    if (match[1] === undefined) return match[2];
    const codePoint = parseInt(match[1], 16);
    return codePoint === 0 || codePoint > 0x10ffff ? '\ufffd' : String.fromCodePoint(codePoint);
  };

  const readName = (): string => {
    let name = '';
    while (position < css.length) {
      if (NAME_CHARACTER.test(css[position])) name += css[position++];
      else if (css[position] === '\\' && isEscape(position)) name += readEscape();
      else break;
    }
    return name;
  };

  const readUnquotedUrl = (): string => {
    let url = '';
    while (position < css.length && css[position] !== ')') {
      url += css[position] === '\\' ? readEscape() : css[position++];
    }
    position += 1;
    return url.trim();
  };

  // An unescaped line break ends a string, so what follows it is live CSS.
  const readString = (quote: string): string => {
    let text = '';
    position += 1;
    while (position < css.length && !/[\r\n\f]/.test(css[position])) {
      if (css[position] === quote) {
        position += 1;
        break;
      }
      LINE_CONTINUATION.lastIndex = position;
      if (LINE_CONTINUATION.test(css)) position = LINE_CONTINUATION.lastIndex;
      else text += css[position] === '\\' ? readEscape() : css[position++];
    }
    return text;
  };

  while (position < css.length) {
    const offset = position;
    const character = css[position];
    const add = (type: CssToken['type'], value: string): void => {
      tokens.push({ type, value, offset });
    };
    NUMBER.lastIndex = position;

    if (css.startsWith('/*', position)) {
      const end = css.indexOf('*/', position + 2);
      position = end < 0 ? css.length : end + 2;
    } else if (/\s/.test(character)) {
      position += 1;
    } else if (character === '"' || character === "'") {
      add('string', readString(character));
    } else if (NUMBER.test(css)) {
      position = NUMBER.lastIndex;
      if (isNameStart(position)) readName();
      add('number', css.slice(offset, position));
    } else if (character === '#') {
      position += 1;
      add('hash', readName());
    } else if (character === '@' && isNameStart(position + 1)) {
      position += 1;
      add('at', readName());
    } else if (isNameStart(position)) {
      const name = readName();
      if (css[position] !== '(') {
        add('ident', name);
        continue;
      }
      position += 1;
      const isUnquotedUrl = name.toLowerCase() === 'url' && !/^\s*["']/.test(css.slice(position));
      if (isUnquotedUrl) add('url', readUnquotedUrl());
      else add('function', name);
    } else {
      position += 1;
      add('delimiter', character);
    }
  }
  return tokens;
}
