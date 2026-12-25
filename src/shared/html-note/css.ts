/**
 * Finds what the checker needs in a piece of CSS: class selectors, addresses,
 * functions and at-rules a note may not use, and fixed colours. It reads tokens
 * rather than matching text, because CSS escapes and comments can hide a `url(`
 * or an `@import` from a pattern.
 */
import {
  isTokenAtKeyword,
  isTokenBadURL,
  isTokenCloseCurly,
  isTokenCloseParen,
  isTokenColon,
  isTokenDelim,
  isTokenEOF,
  isTokenFunction,
  isTokenHash,
  isTokenIdent,
  isTokenOpenCurly,
  isTokenSemicolon,
  isTokenString,
  isTokenURL,
  isTokenWhiteSpaceOrComment,
  tokenize,
  type CSSToken,
} from '@csstools/css-tokenizer';
import { isAllowedCssAtRule, isAllowedCssFunction } from './policy';
import { NOTE_CSS_COLOUR_FUNCTIONS } from './vocabulary';

interface CssFinding {
  text: string;
  /** Position in the scanned text. */
  offset: number;
}

export interface CssScan {
  classNames: Set<string>;
  urls: CssFinding[];
  /** Functions and at-rules outside the allowed lists: they could load a file. */
  forbiddenLoads: CssFinding[];
  fixedColours: CssFinding[];
}

/**
 * Characters that browsers (Chromium, Firefox and WebKit alike) take into a
 * name, where the tokenizer follows the newer CSS specification and does not.
 * Read apart, `\u00d7url(` would be a `url(` here and an unknown function
 * there, and what follows could hide.
 */
const NAME_CHARACTERS_IN_BROWSERS =
  /[\u0080-\u00b6\u00b8-\u00bf\u00d7\u00f7\u037e\u2000-\u200b\u200e-\u203e\u2041-\u206f\u2190-\u2bff\u2ff0-\u3000\ue000-\uf8ff\ufdd0-\ufdef\ufffe\uffff]/g;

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
  const tokens = readTokens(css);
  let statement: CSSToken[] = [];
  tokens.forEach((token, index) => {
    collectLoads(tokens, index, scan);
    // Text before a `{` is a selector; anything else is a declaration.
    if (isTokenOpenCurly(token)) {
      collectClassNames(statement, scan);
    } else if (isTokenCloseCurly(token) || isTokenSemicolon(token) || isTokenEOF(token)) {
      collectFixedColours(statement, scan);
    } else {
      statement.push(token);
      return;
    }
    statement = [];
  });
  return scan;
}

/** One character replaces one character, so offsets still fit the original text. */
function readTokens(css: string): CSSToken[] {
  return tokenize({ css: css.replace(NAME_CHARACTERS_IN_BROWSERS, '\ufffd') }).filter(
    (token) => !isTokenWhiteSpaceOrComment(token),
  );
}

function collectLoads(tokens: CSSToken[], index: number, scan: CssScan): void {
  const token = tokens[index];
  const offset = token[2];
  const refuse = (text: string): void => {
    scan.forbiddenLoads.push({ text, offset });
  };

  if (isTokenURL(token)) {
    scan.urls.push({ text: token[4].value, offset });
  } else if (isTokenBadURL(token)) {
    refuse('malformed url()');
  } else if (isTokenAtKeyword(token)) {
    const name = token[4].value.toLowerCase();
    if (!isAllowedCssAtRule(name)) refuse(`@${name}`);
  } else if (isTokenFunction(token)) {
    const name = token[4].value.toLowerCase();
    const argument = tokens[index + 1];
    if (name === 'url') {
      if (isTokenString(argument)) scan.urls.push({ text: argument[4].value, offset });
      else refuse('malformed url()');
    } else if (name === 'attr') {
      // With a type, an attribute that nobody checked becomes live CSS.
      const isPlain = isTokenIdent(argument) && isTokenCloseParen(tokens[index + 2]);
      if (!isPlain) refuse('attr() with more than a name');
    } else if (!isAllowedCssFunction(name)) {
      refuse(`${name}()`);
    }
  }
}

function collectClassNames(selector: CSSToken[], scan: CssScan): void {
  selector.forEach((token, index) => {
    const next = selector[index + 1];
    if (isTokenDelim(token) && token[4].value === '.' && isTokenIdent(next)) {
      scan.classNames.add(next[4].value);
    }
  });
}

function collectFixedColours(declaration: CSSToken[], scan: CssScan): void {
  const [property, colon, ...value] = declaration;
  if (!isTokenIdent(property) || !isTokenColon(colon)) return;
  const takesColourNames = COLOUR_PROPERTY.test(property[4].value.toLowerCase());
  value.forEach((token, index) => {
    const offset = token[2];
    if (isTokenHash(token) && HEX_COLOUR.test(token[4].value)) {
      scan.fixedColours.push({ text: `#${token[4].value}`, offset });
    } else if (isTokenFunction(token)) {
      const name = token[4].value.toLowerCase();
      const next = value[index + 1];
      const isRelativeColour = isTokenIdent(next) && next[4].value.toLowerCase() === 'from';
      if (NOTE_CSS_COLOUR_FUNCTIONS.includes(name) && !isRelativeColour) {
        scan.fixedColours.push({ text: `${name}()`, offset });
      }
    } else if (isTokenIdent(token) && takesColourNames) {
      const name = token[4].value.toLowerCase();
      if (COLOUR_NAMES.has(name)) scan.fixedColours.push({ text: name, offset });
    }
  });
}
