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
export const IconUndo = line('M8.5 5 4.5 9l4 4M5 9h8.5a5.5 5.5 0 0 1 0 11H9');
export const IconRedo = line('m15.5 5 4 4-4 4M19 9h-8.5a5.5 5.5 0 0 0 0 11H15');
export const IconPlay = stroke(<path d="M7.5 5.2v13.6a.8.8 0 0 0 1.2.7l11-6.8a.8.8 0 0 0 0-1.4l-11-6.8a.8.8 0 0 0-1.2.7Z" fill="currentColor" stroke="none" />);
export const IconPause = stroke(<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" stroke="none" />);
export const IconStart = line('M6 5v14M18.5 5.5 9.5 12l9 6.5z');
export const IconEnd = line('M18 5v14M5.5 5.5l9 6.5-9 6.5z');
export const IconPrev = line('m14.5 6-6 6 6 6');
export const IconNext = line('m9.5 6 6 6-6 6');
export const IconSplit = line('M12 3.5v17M8 8 4 12l4 4M16 8l4 4-4 4');
export const IconCut = stroke(<><circle cx="6.5" cy="6.8" r="2.8" /><circle cx="6.5" cy="17.2" r="2.8" /><path d="M8.9 8.3 20 16.5M8.9 15.7 20 7.5" /></>);
export const IconTrash = line('M4.5 7h15M9.5 7V4.8a.8.8 0 0 1 .8-.8h3.4a.8.8 0 0 1 .8.8V7M6.5 7l.8 12a1.2 1.2 0 0 0 1.2 1h7a1.2 1.2 0 0 0 1.2-1l.8-12M10 11v5M14 11v5');
export const IconCrop = line('M7 2.5V17h14.5M2.5 7H17v14.5');
export const IconHide = stroke(<path d="M4 4h5.3v5.3H4zM14.7 4H20v5.3h-5.3zM9.3 9.3h5.4v5.4H9.3zM4 14.7h5.3V20H4zM14.7 14.7H20V20h-5.3z" fill="currentColor" stroke="none" />);
export const IconMark = line('M4 20 15 9M9.5 8.5 15.5 8.5 15.5 14.5M4 4h16v4');
export const IconText = line('M5 7V5h14v2M12 5v14M9 19h6');
export const IconSpeed = line('M4.5 17.5a8.5 8.5 0 1 1 15 0M12 14l4-5');
export const IconSparkle = line('M12 3.5 13.9 9a2 2 0 0 0 1.2 1.2l5.4 1.8-5.4 1.9a2 2 0 0 0-1.2 1.2L12 20.5l-1.9-5.4a2 2 0 0 0-1.2-1.2L3.5 12l5.4-1.8A2 2 0 0 0 10.1 9z');
export const IconDownload = line('M12 4v11M7.5 10.8 12 15.3l4.5-4.5M4.5 19.5h15');
export const IconShare = line('M12 15V4M8 7.5 12 3.5l4 4M7 11H5.5v9h13v-9H17');
export const IconCopy = line('M8.5 8.5h11v11h-11zM15.5 8.5v-4h-11v11h4');
export const IconFolder = line('M3.5 6.5A1.5 1.5 0 0 1 5 5h4l2 2.5h8A1.5 1.5 0 0 1 20.5 9v8.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z');
export const IconTurn = line('M19.5 5v5h-5M19 10a7.5 7.5 0 1 0 .3 4.5');
export const IconFlip = line('M12 3.5v17M8.5 7 4 17h4.5zM15.5 7 20 17h-4.5z');
export const IconRestore = line('M4.5 5v5h5M5 10a7.5 7.5 0 1 1-.3 4.5');
export const IconTarget = stroke(<><circle cx="12" cy="12" r="6.5" /><path d="M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4" /></>);
export const IconPlus = line('M12 5v14M5 12h14');
export const IconMinus = line('M5 12h14');
export const IconKey = stroke(<><circle cx="8" cy="15.5" r="4" /><path d="m11 12.5 8-8M16 7.5l3 3" /></>);
export const IconKeyboard = line('M3.5 7h17v10.5h-17zM7 10.5h.01M10.3 10.5h.01M13.7 10.5h.01M17 10.5h.01M8 14h8');
export const IconArrow = line('M5 19 18.5 5.5M9.5 5h9.5v9.5');
export const IconFrame = line('M4.5 6.5h15v11h-15z');
export const IconSpotlight = stroke(<><path d="M3.5 5h17v14h-17z" fill="currentColor" stroke="none" opacity="0.35" /><rect x="8" y="8.5" width="8" height="7" rx="1.5" fill="var(--surface)" /></>);
export const IconBlur = stroke(<><circle cx="12" cy="12" r="8" stroke-dasharray="1 3.2" /><circle cx="12" cy="12" r="3.6" stroke-dasharray="1 2.8" /></>);
export const IconFill = stroke(<rect x="4" y="6.5" width="16" height="11" rx="1.5" fill="currentColor" stroke="none" />);
export const IconRange = line('M7 5H4.5v14H7M17 5h2.5v14H17M9 12h6');
