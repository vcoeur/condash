import type { MdxJsxFlowElement } from 'mdast-util-mdx-jsx';
import type { EstreeNode } from './literal-eval';
import type { FormPlace, QuestionPlace, SourcePlace } from './schemas';

type PlacedNode = EstreeNode & SourcePlace;

/**
 * Where the answers of a question form go in the text of the file.
 *
 * @param body The text that the element was read from.
 * @param bodyStart Where this text starts in the file.
 * @returns Undefined when the questions are not a plain list of objects.
 */
export function formPlaceOf(
  element: MdxJsxFlowElement,
  body: string,
  bodyStart: number,
): FormPlace | undefined {
  const start = element.position?.start.offset;
  const attributesOf = (name: string) =>
    element.attributes.filter((one) => one.type === 'mdxJsxAttribute' && one.name === name);
  // The last one counts, as when the form is read.
  const value = attributesOf('questions').pop()?.value;
  if (start === undefined || !value || typeof value === 'string') return undefined;
  const program = value.data?.estree as unknown as
    | { body: { expression?: PlacedNode }[]; comments?: PlacedNode[] }
    | undefined;
  const list = program?.body[0]?.expression;
  const questions = list?.type === 'ArrayExpression' ? (list.elements as PlacedNode[]) : [];
  if (!questions.length || questions.some((question) => question?.type !== 'ObjectExpression')) {
    return undefined;
  }
  return {
    idAt:
      attributesOf('id').length === 0 ? bodyStart + start + `<${element.name}`.length : undefined,
    questions: questions.map((question) =>
      questionPlaceOf(question, program?.comments ?? [], body, bodyStart),
    ),
  };
}

function questionPlaceOf(
  question: PlacedNode,
  comments: readonly PlacedNode[],
  body: string,
  bodyStart: number,
): QuestionPlace {
  const place = (start: number, end: number): SourcePlace => ({
    start: bodyStart + start,
    end: bodyStart + end,
  });
  const properties = question.properties as PlacedNode[];
  const addAt = bodyStart + properties[properties.length - 1].end;
  const index = properties.map(keyOf).lastIndexOf('answer');
  if (index < 0) return { addAt };

  const property = properties[index];
  const { start, end } = property.value as PlacedNode;
  const answer = { value: place(start, end) };
  // The comma that goes with it is the one before, or the one after when it comes first.
  const [previous, next] = [properties[index - 1], properties[index + 1]];
  const [from, to] = previous
    ? [previous.end, property.start]
    : [property.end, next?.start ?? property.end];
  const between = comments.filter((comment) => comment.start >= from && comment.end <= to);
  if (between.length === 0) {
    const whole = previous ? place(from, property.end) : place(property.start, to);
    return { addAt, answer: { ...answer, cuts: [whole] } };
  }
  let comma = from;
  while (comma < to && body[comma] !== ',') {
    comma = between.find((comment) => comment.start === comma)?.end ?? comma + 1;
  }
  return {
    addAt,
    answer: { ...answer, cuts: [place(comma, comma + 1), place(property.start, property.end)] },
  };
}

function keyOf(property: EstreeNode): unknown {
  const key = property.key as EstreeNode | undefined;
  return key?.type === 'Identifier' ? key.name : key?.value;
}
