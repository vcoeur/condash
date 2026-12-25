import { answerRows } from '@shared/html-note/export/answer-rows';

/** Keep each answer field as high as its text, where CSS cannot do it. */
export function growAnswerFields(page: HTMLElement): void {
  if (CSS.supports('field-sizing', 'content')) return;
  const fields = [...page.querySelectorAll('textarea')].map((field) => {
    const exportedRows = field.rows;
    const authorMinHeight = field.style.minHeight;
    return () => {
      field.style.minHeight = authorMinHeight;
      field.rows = Math.max(exportedRows, answerRows(field.value));
      // Paper keeps the rows, and a narrow screen needs more than they give.
      if (field.scrollHeight <= field.clientHeight) return;
      const borders = field.offsetHeight - field.clientHeight;
      field.style.minHeight = `${field.scrollHeight + borders}px`;
    };
  });
  const growAll = (): void => fields.forEach((grow) => grow());
  page.addEventListener('input', growAll);
  window.addEventListener('resize', growAll);
  // A browser may fill in what the reader had typed before a reload.
  window.addEventListener('pageshow', growAll);
}
