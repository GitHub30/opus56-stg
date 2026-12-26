/** Web app manifest for one language. All of them share an id, so changing the language does not install a second app. */
export function manifestFor(locale, page, info, base) {
  const start = base + info.path;
  return {
    id: base,
    name: 'KurokoRec',
    short_name: 'KurokoRec',
    description: page.meta.description,
    lang: info.tag,
    dir: 'ltr',
    start_url: start,
    scope: base,
    display: 'fullscreen',
    display_override: ['fullscreen', 'standalone'],
    orientation: 'any',
    background_color: '#101312',
    theme_color: '#101312',
    categories: ['productivity', 'photo', 'utilities'],
    icons: [
      { src: `${base}icons/icon-192.png`, sizes: '192x192', type: 'image/png' },
      { src: `${base}icons/icon-512.png`, sizes: '512x512', type: 'image/png' },
      { src: `${base}icons/maskable-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: `${base}icons/icon.svg`, sizes: 'any', type: 'image/svg+xml' },
    ],
    screenshots: [
      { src: `${base}screens/desktop.png`, sizes: '1280x800', type: 'image/png', form_factor: 'wide', label: page.edit.title },
      { src: `${base}screens/mobile.png`, sizes: '780x1688', type: 'image/png', form_factor: 'narrow', label: page.hero.title },
    ],
    shortcuts: [
      { name: page.start.screen, url: `${start}?start=screen`, icons: [{ src: `${base}icons/icon-192.png`, sizes: '192x192' }] },
      { name: page.start.board, url: `${start}?start=board`, icons: [{ src: `${base}icons/icon-192.png`, sizes: '192x192' }] },
    ],
    file_handlers: [
      { action: start, accept: { 'video/mp4': ['.mp4', '.m4v'], 'video/webm': ['.webm'], 'video/quicktime': ['.mov'], 'video/x-matroska': ['.mkv'], 'image/gif': ['.gif'] } },
    ],
    share_target: {
      action: `${base}share`, method: 'POST', enctype: 'multipart/form-data',
      params: { files: [{ name: 'files', accept: ['video/*', 'image/*'] }] },
    },
    // A file or shortcut opened from the system goes to the window that is open already, which must not lose its recording.
    launch_handler: { client_mode: ['focus-existing', 'auto'] },
  };
}
