import type { ComponentChildren, JSX } from 'preact';

type IconProps = { size?: number; class?: string };

const stroke = (children: ComponentChildren) =>
  function Icon({ size = 20, class: className }: IconProps): JSX.Element {
    return (
      <svg
        class={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
        stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"
      >
        {children}
      </svg>
    );
  };
const line = (d: string) => stroke(<path d={d} />);

export const IconRecord = stroke(<><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4" fill="currentColor" stroke="none" /></>);
export const IconOpen = line('M3.5 18V6.5A1.5 1.5 0 0 1 5 5h4l2 2.5h7A1.5 1.5 0 0 1 19.5 9v1M3.5 18l2.6-6.6a1.5 1.5 0 0 1 1.4-.9h12.1a1 1 0 0 1 .9 1.3l-2 6.2a1.5 1.5 0 0 1-1.4 1H5a1.5 1.5 0 0 1-1.5-1Z');
export const IconCamera = line('M3.5 8A1.5 1.5 0 0 1 5 6.5h8.5A1.5 1.5 0 0 1 15 8v8a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 16V8ZM15 10.8l4.2-2.6a.9.9 0 0 1 1.3.8v6a.9.9 0 0 1-1.3.8L15 13.2');
export const IconBoard = line('M4 20l1-4.2L15.6 5.2a1.9 1.9 0 0 1 2.7 0l.5.5a1.9 1.9 0 0 1 0 2.7L8.2 19 4 20ZM13.8 7l3.2 3.2M13 20h7');
export const IconGlobe = stroke(<><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.4 2.4 3.6 5.2 3.6 8.5s-1.2 6.1-3.6 8.5c-2.4-2.4-3.6-5.2-3.6-8.5S9.6 5.9 12 3.5Z" /></>);
export const IconSun = stroke(<><circle cx="12" cy="12" r="4" /><path d="M12 3v1.8M12 19.2V21M3 12h1.8M19.2 12H21M5.6 5.6l1.3 1.3M17.1 17.1l1.3 1.3M18.4 5.6l-1.3 1.3M6.9 17.1l-1.3 1.3" /></>);
export const IconMoon = line('M19.5 14.2A8 8 0 0 1 9.8 4.5a8 8 0 1 0 9.7 9.7Z');
export const IconExpand = line('M9 4.5H6A1.5 1.5 0 0 0 4.5 6v3M15 4.5h3A1.5 1.5 0 0 1 19.5 6v3M9 19.5H6A1.5 1.5 0 0 1 4.5 18v-3M15 19.5h3a1.5 1.5 0 0 0 1.5-1.5v-3');
export const IconShrink = line('M9 4.5V9H4.5M15 4.5V9h4.5M9 19.5V15H4.5M15 19.5V15h4.5');
export const IconDown = line('m6.5 9.5 5.5 5.5 5.5-5.5');
export const IconCheck = line('m5 12.5 4.5 4.5L19 7.5');
export const IconClose = line('M6.5 6.5l11 11M17.5 6.5l-11 11');
export const IconArrowRight = line('M5 12h14M13 6l6 6-6 6');
export const IconMic = line('M12 14.5a3 3 0 0 0 3-3v-5a3 3 0 1 0-6 0v5a3 3 0 0 0 3 3ZM6 11.5a6 6 0 0 0 12 0M12 17.5v3');
export const IconSound = line('M4 14.5v-5h3.2L12 5.5v13l-4.8-4H4ZM15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11');
export const IconMuted = line('M4 14.5v-5h3.2L12 5.5v13l-4.8-4H4ZM16 9.8l4.5 4.5M20.5 9.8 16 14.3');
export const IconGithub = ({ size = 20 }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
    <path d="M12 2.5a9.7 9.7 0 0 0-3 18.8c.5.1.7-.2.7-.5v-1.9c-2.7.6-3.3-1.1-3.3-1.1-.4-1.2-1.1-1.5-1.1-1.5-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.3 1.1 2.8.8.1-.6.3-1.1.6-1.3-2.1-.2-4.4-1.1-4.4-4.8 0-1.1.4-1.9 1-2.6-.1-.3-.4-1.3.1-2.6 0 0 .8-.3 2.7 1a9 9 0 0 1 4.8 0c1.9-1.3 2.7-1 2.7-1 .5 1.3.2 2.3.1 2.6.6.7 1 1.5 1 2.6 0 3.7-2.3 4.6-4.4 4.8.3.3.7.9.7 1.8v2.8c0 .3.2.6.7.5a9.7 9.7 0 0 0-3.3-18.8Z" />
  </svg>
);
