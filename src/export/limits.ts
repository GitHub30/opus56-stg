/** Upload limits of the places people post recordings to, as stated on their own help pages. */

/**
 * Services rarely say whether they mean 1,000,000 or 1,048,576 bytes. Counting in the smaller unit is safe either way.
 */
export const MB = 1_000_000;

export type ServiceId = 'github' | 'github-paid' | 'qiita' | 'zenn' | 'x' | 'discord' | 'notion';
export type FormatId = 'gif' | 'mp4' | 'webm' | 'webp' | 'apng';

export interface Service {
  id: ServiceId;
  name: string;
  /** Set when these are the limits of a paid plan. All others are those of free accounts. */
  paid?: true;
  /** Bytes for an animated image, or null when it takes none. */
  image: number | null;
  /** Bytes for a video, or null when it takes none. */
  video: number | null;
  /** Formats that are offered for it, best choice first. All of them play when posted there. */
  formats: readonly FormatId[];
  /** The page that states the limit. */
  source: string;
  /** Widest the content is shown at, in CSS pixels, if that is known. */
  shownWidth?: number;
  /** Extra rules for GIFs. */
  gif?: { frames: number; pixels: number };
}

export const LIMITS_CHECKED = '2026-12-26';

export const SERVICES: readonly Service[] = [
  {
    id: 'github',
    name: 'GitHub',
    image: 10 * MB,
    video: 10 * MB,
    formats: ['gif', 'mp4', 'webm', 'apng'],
    source: 'https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/attaching-files',
  },
  {
    // The plan of the repository's owner counts. It allows larger videos, but no larger images. Those are left to the
    // preset above, or whoever picks 100 MB while a GIF is chosen would get one of 10 MB.
    id: 'github-paid',
    name: 'GitHub',
    paid: true,
    image: 10 * MB,
    video: 100 * MB,
    formats: ['mp4', 'webm'],
    source: 'https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/attaching-files',
  },
  {
    id: 'qiita',
    name: 'Qiita',
    image: 10 * MB,
    video: null,
    formats: ['gif', 'webp'],
    source: 'https://help.qiita.com/ja/articles/qiita-image-upload',
    shownWidth: 800,
  },
  {
    id: 'zenn',
    name: 'Zenn',
    image: 3 * MB,
    video: null,
    formats: ['gif', 'webp'],
    source: 'https://zenn.dev/zenn/articles/deploy-github-images',
  },
  {
    id: 'x',
    name: 'X',
    image: 15 * MB,
    video: 512 * MB,
    formats: ['mp4', 'gif'],
    source: 'https://docs.x.com/x-api/media/quickstart/best-practices',
    gif: { frames: 350, pixels: 300_000_000 },
  },
  {
    id: 'discord',
    name: 'Discord',
    image: 20 * MB,
    video: 20 * MB,
    formats: ['mp4', 'gif', 'webm', 'webp'],
    source: 'https://support.discord.com/hc/en-us/articles/25444343291031-File-Attachments-FAQ',
  },
  {
    id: 'notion',
    name: 'Notion',
    image: 5 * MB,
    video: 5 * MB,
    formats: ['gif', 'mp4', 'webp', 'webm'],
    source: 'https://www.notion.com/help/images-files-and-media',
  },
];

export const service = (id: ServiceId): Service => SERVICES.find((s) => s.id === id)!;
export const isVideo = (format: FormatId): boolean => format === 'mp4' || format === 'webm';

/** The most a file of this format may weigh there, or null when it is not accepted. */
export const limitFor = (target: Service, format: FormatId): number | null =>
  target.formats.includes(format) ? (isVideo(format) ? target.video : target.image) : null;
