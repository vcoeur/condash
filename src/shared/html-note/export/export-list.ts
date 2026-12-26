/** The list shown before a project is exported, in the words of the app and of the command line. */
import { FRONT_MATTER_LEFT_OUT } from './from-markdown';
import type { ListedNote, LostLink, MissingImage, ProjectExportList } from './project';

export interface ListSection {
  title: string;
  lines: string[];
}

const IMAGE_PROBLEMS: Record<MissingImage['problem'], string> = {
  missing: 'not found, or not an image that a browser shows',
  local: 'in local/, which an export never reads',
  address: 'not the path of a file',
};

const LINK_PROBLEMS: Record<LostLink['problem'], string> = {
  missing: 'not found',
  local: 'in local/, which an export never reads',
  attached: 'not in the file',
  'left-out': 'a note left out',
};

/** Put the list in words. A section that has nothing to say is left out. */
export function describeExportList(list: ProjectExportList): ListSection[] {
  const byNote = (linesOf: (note: ListedNote) => string[]): string[] =>
    list.notes.flatMap((note) => linesOf(note).map((line) => `${note.file}: ${line}`));
  const sections: ListSection[] = [
    { title: 'Notes in the file', lines: list.notes.map(({ file, title }) => `${file}: ${title}`) },
    {
      title: 'Notes left out',
      lines: list.leftOut.map(({ file, reason }) => `${file}: ${reason}`),
    },
    {
      title: 'Not shown, or not as in the app',
      lines: [
        ...byNote(({ warnings }) => warnings.filter((line) => line !== FRONT_MATTER_LEFT_OUT)),
        ...frontMatterLine(list.notes),
      ],
    },
    {
      title: 'Images from outside the project, included',
      lines: byNote(({ outsideImages }) => outsideImages),
    },
    {
      title: 'Links out of the project, not kept as links',
      lines: byNote(({ outsideLinks }) => outsideLinks),
    },
    {
      title: 'Links to what the file does not hold, not kept as links',
      lines: byNote(({ lostLinks }) =>
        lostLinks.map(({ path, problem }) => `${path} (${LINK_PROBLEMS[problem]})`),
      ),
    },
    {
      title: 'Usual paths of a computer, which readers will see (there may be others)',
      lines: byNote(({ absolutePaths }) => absolutePaths),
    },
    {
      title: 'Images not included',
      lines: byNote(({ missingImages }) =>
        missingImages.map(({ path, problem }) => `${path} (${IMAGE_PROBLEMS[problem]})`),
      ),
    },
    { title: 'Other files, only named', lines: list.attachedFiles },
  ];
  return sections.filter(({ lines }) => lines.length > 0);
}

/** One line for all of the notes: most have front matter, and other lines matter more. */
function frontMatterLine(notes: readonly ListedNote[]): string[] {
  const files = notes
    .filter(({ warnings }) => warnings.includes(FRONT_MATTER_LEFT_OUT))
    .map(({ file }) => file);
  if (files.length === 0) return [];
  return [
    `Front matter left out of ${files.length > 3 ? `${files.length} notes` : files.join(', ')}`,
  ];
}
