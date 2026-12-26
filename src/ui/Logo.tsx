/** A stagehand's black hood with a recording light where the face would be. */
export const HOOD = 'M24 7c-7.4 0-12.4 5.3-12.4 12.6v7.6c0 2.3-.9 3.8-2.7 5.4C6.4 34.8 5 38 5 42.4v3.82A11 11 0 0 0 11 48h26a11 11 0 0 0 6-1.78V42.4c0-4.4-1.4-7.6-3.9-9.8-1.8-1.6-2.7-3.1-2.7-5.4v-7.6C36.4 12.3 31.4 7 24 7Z';

export function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg class="logo" width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <rect width="48" height="48" rx="11" fill="#f0642d" />
      <path d={HOOD} fill="#141414" />
      <circle cx="24" cy="21.5" r="5.6" fill="#f0642d" />
    </svg>
  );
}
