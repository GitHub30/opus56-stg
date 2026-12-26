import type { JSX } from 'preact';

// Small pictures of what each editing tool does. The accent colour marks what the tool adds or touches.
const FIGURES: JSX.Element[] = [
  // Cut and trim
  <><rect class="f-soft" x="4" y="16" width="26" height="16" rx="3" /><rect class="f-gone" x="33" y="16" width="16" height="16" rx="3" /><rect class="f-soft" x="52" y="16" width="24" height="16" rx="3" /><path class="f-mark" d="M31.5 10v28M50.5 10v28" /></>,
  // Crop
  <><rect class="f-soft" x="8" y="8" width="64" height="32" rx="3" /><path class="f-mark" d="M22 20v-6h6M52 14h6v6M58 28v6h-6M28 34h-6v-6" /></>,
  // Hide
  <><rect class="f-soft" x="8" y="8" width="64" height="32" rx="3" /><g class="f-fill"><path d="M22 18h7v6h-7zM36 18h7v6h-7zM50 18h7v6h-7zM29 24h7v6h-7zM43 24h7v6h-7z" /></g><path class="f-fill f-half" d="M29 18h7v6h-7zM43 18h7v6h-7zM22 24h7v6h-7zM36 24h7v6h-7zM50 24h7v6h-7z" /></>,
  // Point out
  <><rect class="f-soft" x="8" y="8" width="64" height="32" rx="3" /><path class="f-mark" d="M18 33 36 20M36 20l-8.5.8M36 20l-3 8M42 13.5h22v12H42z" /></>,
  // Speed
  <><path class="f-line" d="M6 30h16M58 30h16" /><path class="f-mark" d="m28 16 9 8-9 8M41 16l9 8-9 8" /><path class="f-line" d="M6 18h16M58 18h16" /></>,
  // Undo
  <><path class="f-mark" d="M30 14l-8 8 8 8" /><path class="f-mark" d="M23 22h22a9 9 0 0 1 0 18H33" /><path class="f-line" d="M60 14v26" /></>,
];

export const EditFigure = ({ index }: { index: number }) => (
  <svg class="figure" width="80" height="48" viewBox="0 0 80 48" aria-hidden="true" focusable="false">{FIGURES[index]}</svg>
);
