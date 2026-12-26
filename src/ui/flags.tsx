import type { JSX } from 'preact';
import type { Locale } from '../i18n/locales.ts';

// Drawn rather than typed: Windows shows flag emoji as two letters.

/** Five-pointed star, point up, as an SVG path. */
function star(cx: number, cy: number, r: number, turn = 0): string {
  const points = Array.from({ length: 10 }, (_, i) => {
    const radius = i % 2 ? r * 0.382 : r;
    const angle = ((i * 36 - 90 + turn) * Math.PI) / 180;
    return `${(cx + radius * Math.cos(angle)).toFixed(2)} ${(cy + radius * Math.sin(angle)).toFixed(2)}`;
  });
  return `M${points.join('L')}Z`;
}

const TRIGRAM_BARS = 'M-6-26H6M-6-23H6M-6-20H6M-6 18H6M-6 21H6M-6 24H6';

const FLAGS: Record<Locale, JSX.Element> = {
  ja: <><path fill="#fff" d="M0 0h30v20H0z" /><circle cx="15" cy="10" r="6" fill="#bc002d" /></>,
  en: (
    <>
      <path fill="#fff" d="M0 0h30v20H0z" />
      <path stroke="#b22234" stroke-width="1.54" d="M0 .77h30M0 3.85h30M0 6.92h30M0 10h30M0 13.08h30M0 16.15h30M0 19.23h30" />
      <path fill="#3c3b6e" d="M0 0h12.6v10.77H0z" />
      <path
        fill="none" stroke="#fff" stroke-width="1.1" stroke-linecap="round" stroke-dasharray="0 2.5"
        d="M1.4 1.5h10.2M2.6 3.4h8.2M1.4 5.3h10.2M2.6 7.2h8.2M1.4 9.2h10.2"
      />
    </>
  ),
  zh: (
    <>
      <path fill="#ee1c25" d="M0 0h30v20H0z" />
      <path fill="#ff0" d={star(5, 5, 3) + star(10, 2, 1, 21) + star(12, 4, 1, 45) + star(12, 7, 1, 70) + star(10, 9, 1, 20)} />
    </>
  ),
  ko: (
    <>
      <path fill="#fff" d="M0 0h30v20H0z" />
      <g transform="translate(15 10) scale(.4167)">
        <g transform="rotate(-56.31)">
          <path stroke="#000" stroke-width="2" d={TRIGRAM_BARS} />
          <path stroke="#fff" d="M0 17v10" />
          <circle r="12" fill="#cd2e3a" />
          <path fill="#0047a0" d="M0-12A6 6 0 0 0 0 0a6 6 0 0 1 0 12A12 12 0 0 1 0-12Z" />
        </g>
        <g transform="rotate(-123.69)">
          <path stroke="#000" stroke-width="2" d={TRIGRAM_BARS} />
          <path stroke="#fff" d="M0-23.5v3M0 17v3.5M0 23.5v3" />
        </g>
      </g>
    </>
  ),
  vi: <><path fill="#da251d" d="M0 0h30v20H0z" /><path fill="#ff0" d={star(15, 10.5, 6)} /></>,
};

export function Flag({ locale }: { locale: Locale }) {
  return (
    <svg class="flag" width="24" height="16" viewBox="0 0 30 20" aria-hidden="true" focusable="false">
      {FLAGS[locale]}
    </svg>
  );
}
