/** One MDX block of each type but `tabs`, with content wider than a phone or a page. */

const LONG = 'a_very_long_identifier_without_any_break_'.repeat(4);
const PATH = '/api/v1/organisations/{organisationId}/members/{memberId}';

const DIAGRAMS = [
  'flowchart LR\n  %% HIDDEN-REMARK\n  A[A rather long label of a box] --> B{Decision} --> C[(Store)] --> D[End]',
  'sequenceDiagram\n  %% HIDDEN-REMARK\n  Alpha->>Beta: Hello there, how are you?\n  Note right of Beta: A note',
  'classDiagram\n  %% HIDDEN-REMARK\n  Animal <|-- Duck\n  Animal : +int age',
  'stateDiagram-v2\n  %% HIDDEN-REMARK\n  [*] --> Still\n  Still --> [*]',
  'gantt\n  %% HIDDEN-REMARK\n  title Plan\n  dateFormat YYYY-MM-DD\n  section One\n  First task :a1, 2026-01-01, 30d',
  'pie title Pets\n  %% HIDDEN-REMARK\n  "Dogs" : 386\n  "Cats" : 85',
];

const question = {
  id: 'q',
  title: `Which one of ${LONG}?`,
  mode: 'single',
  options: [{ id: 'a', label: LONG, recommended: true, detail: LONG }],
};

const BLOCKS: [string, unknown][] = [
  [
    'rich-text',
    {
      markdown: `Text with \`${LONG}\` and https://example.org/${LONG}\n\n| a | b | c | d |\n|---|---|---|---|\n| one two | ${LONG} | c | end |\n\n\`\`\`\n${LONG}\n\`\`\`\n\n\`\`\`mermaid\n${DIAGRAMS[0]}\n\`\`\`\n`,
    },
  ],
  ['callout', { tone: 'risk', body: `Callout with ${LONG}` }],
  ['table', { columns: ['One', 'Two', 'Three'], rows: [['a long cell of text', LONG, 'end']] }],
  ['checklist', { items: [{ id: 'a', label: `Item ${LONG}`, checked: true, note: LONG }] }],
  [
    'code',
    { code: `x = '${LONG}'\n`.repeat(6), language: 'ts', filename: `src/${LONG}.ts`, maxLines: 2 },
  ],
  [
    'annotated-code',
    {
      code: `line ${LONG}`,
      filename: 'a.ts',
      annotations: [{ lines: '1', label: 'L', note: LONG }],
    },
  ],
  ['diff', { before: `a ${LONG}\nb\n`, after: `a ${LONG}\nc\n`, filename: 'x.ts', mode: 'split' }],
  ['diff', { before: `a ${LONG}\n`, after: `b ${LONG}\n`, filename: LONG, mode: 'unified' }],
  [
    'file-tree',
    {
      title: LONG,
      entries: [
        { path: `src/a/very/deep/folder/${LONG}.ts`, change: 'added', note: `A note, ${LONG}` },
        { path: 'src/x.ts', snippet: `let a = '${LONG}'` },
      ],
    },
  ],
  [
    'data-model',
    {
      entities: [
        {
          id: 'u',
          name: `User${LONG}`,
          fields: [
            {
              name: 'organisation_identifier',
              type: 'character varying(255)',
              fk: 'organisation.id',
              nullable: true,
              change: 'modified',
              was: 'organisation_reference_of_the_user',
            },
          ],
        },
        { id: 'o', name: 'Organisation', fields: [{ name: 'id', type: 'uuid', pk: true }] },
      ],
      relations: [{ from: LONG, to: 'o', kind: 'many-to-one' }],
    },
  ],
  [
    'api-endpoint',
    {
      method: 'POST',
      path: PATH,
      summary: 'Adds a member to the organisation, and sends them an invitation by mail',
      description: `Text with ${LONG}`,
      auth: LONG,
      change: 'modified',
      params: [
        { name: LONG, in: 'path', type: 'string', description: 'Description of a parameter' },
      ],
      request: { contentType: 'application/json', example: `{"a":"${LONG}"}` },
      responses: [{ status: '200', description: LONG, example: '{"b":[1,2]}' }],
    },
  ],
  [
    'openapi-spec',
    {
      title: LONG,
      spec: {
        openapi: '3.0.0',
        info: {},
        paths: { [`${PATH}/${LONG}`]: { get: { summary: LONG } } },
      },
    },
  ],
  [
    'json-explorer',
    { title: LONG, json: `{"key":{"deep":{"deeper":"${LONG}"}}}`, collapsedDepth: 4 },
  ],
  ...DIAGRAMS.map((source): [string, unknown] => ['mermaid', { source, caption: LONG }]),
  [
    'diagram',
    {
      html: `<div class="row">${'<div class="diagram-node">Some node</div>'.repeat(4)}</div>`,
      css: '.row{display:flex;flex-wrap:wrap;gap:12px}',
      caption: LONG,
      frame: 'show',
    },
  ],
  [
    'svg',
    {
      svg: '<svg viewBox="0 0 900 200" width="1600" height="356"><rect width="900" height="200" fill="#eee"/></svg>',
      caption: LONG,
    },
  ],
  ...['desktop', 'browser', 'mobile', 'popover', 'panel'].map((surface): [string, unknown] => [
    'wireframe',
    {
      surface,
      html: '<div class="fixed-width" style="width:1400px">A wide screen</div>',
      caption: LONG,
    },
  ]),
  [
    'columns',
    {
      columns: [
        { label: LONG, blocks: [{ id: 'l', type: 'callout', data: { tone: 'info', body: LONG } }] },
        {
          label: 'Right',
          blocks: [
            { id: 'r1', type: 'code', data: { code: LONG } },
            {
              id: 'r2',
              type: 'data-model',
              data: { entities: [{ id: 'e', name: 'E', fields: [] }] },
            },
          ],
        },
      ],
    },
  ],
  ['code-tabs', { tabs: [LONG, 'Two'].map((label) => ({ id: label, label, code: LONG })) }],
  ['question-form', { questions: [question, { id: 'f', title: 'Free', mode: 'freeform' }] }],
  ['visual-questions', { questions: [question] }],
  ['custom-html', { html: `<p>${LONG}</p>` }],
];

export const WIDE_BLOCKS = BLOCKS.map(([type, data], index) => ({
  id: `wide-${index}`,
  type,
  data,
}));
