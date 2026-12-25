import type { JSX } from 'solid-js';

function Icon(props: { children: JSX.Element }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {props.children}
    </svg>
  );
}

export function IconPasteAnswers() {
  return (
    <Icon>
      <path d="M5.5 3h-2v11h9V3h-2" />
      <path d="M5.5 1.8h5v2.4h-5z" />
      <path d="M5.8 9.2l1.6 1.6 3-3.2" />
    </Icon>
  );
}

export function IconExportHtml() {
  return (
    <Icon>
      <path d="M3.5 1.5h6l3 3v10h-9z" />
      <path d="M9.5 1.5v3h3" />
      <path d="M6.8 7.5l-1.6 2 1.6 2" />
      <path d="M9.2 7.5l1.6 2-1.6 2" />
    </Icon>
  );
}
