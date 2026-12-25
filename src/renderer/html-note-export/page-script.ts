/**
 * The one script of an exported note. The page is complete without it: it adds
 * full-screen diagrams, answer fields that grow in every browser, and a button
 * that copies the answers. Built on its own by
 * `scripts/shared/note-export-assets.mjs`, so nothing of the app may come along.
 */
import type { ExportedNote } from '@shared/html-note/export/build';
import { growAnswerFields } from './answer-fields';
import { addAnswersBar } from './answers-bar';
import { openDiagramsFrom } from './diagram-dialog';
import { make } from './elements';
import { TOOLS_CSS } from './tools-css';

const page = document.querySelector<HTMLElement>('.html-note')!;
const note = JSON.parse(document.currentScript!.dataset.note!) as ExportedNote;

// An element of its own name: the rules that a note has for `div` pass it by.
const host = document.createElement('condash-note-tools');
const root = host.attachShadow({ mode: 'open' });
root.append(make('style', {}, TOOLS_CSS));
page.after(host);

openDiagramsFrom(page, root);
growAnswerFields(page);
if (note.questions.length > 0) addAnswersBar(page, note, root);
