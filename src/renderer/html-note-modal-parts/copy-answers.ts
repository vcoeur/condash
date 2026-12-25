/** What the reader chose or typed is not in the markup, which is all that an export keeps. */
export function copyAnswers(from: HTMLElement, to: HTMLElement): void {
  const copies = to.querySelectorAll('input, textarea');
  from.querySelectorAll('input, textarea').forEach((control, index) => {
    if (control instanceof HTMLInputElement) {
      copies[index].toggleAttribute('checked', control.checked);
    } else {
      copies[index].textContent = (control as HTMLTextAreaElement).value;
    }
  });
}
