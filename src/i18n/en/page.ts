export const page = {
  meta: {
    title: 'KurokoRec: screen recorder and GIF maker for GitHub',
    description:
      'Record your screen in the browser, trim, crop and blur it, then export a GIF or MP4 just under the upload limit. The recorder cuts itself out. Free, no upload needed.',
    imageAlt: 'KurokoRec, the screen recorder that stays out of the picture',
  },
  a11y: {
    skip: 'Skip to content',
    home: 'KurokoRec home',
    language: 'Language',
    theme: 'Switch between light and dark',
    fullscreen: 'Full screen',
    close: 'Close',
  },
  hero: {
    title: 'The screen recorder that stays out of the picture',
    lead:
      'Record your screen in the browser, tidy it up, and export a GIF or video that lands just under the upload limit. KurokoRec cuts itself out of the footage, and nothing leaves your device unless you ask the AI for help.',
  },
  start: {
    title: 'Start here',
    screen: 'Record screen',
    screenHint: 'A tab, a window or the whole screen',
    noScreen: 'Phones and tablets do not let web pages record the screen. Use the recorder built into your device, then open the file here.',
    open: 'Open a file',
    openHint: 'Video, GIF or images',
    camera: 'Camera',
    board: 'Whiteboard',
    drop: 'Or drop a file anywhere on this page, or paste one.',
    dropNow: 'Drop to open',
    systemAudio: 'System sound',
    microphone: 'Microphone',
    frameRate: 'Frame rate',
    resume: 'Continue where you left off',
    edited: (when: string) => `Edited ${when}`,
    /** The name of the button that deletes a project. */
    discard: (name: string) => `Delete ${name}`,
    discarded: (name: string) => `${name} was deleted.`,
    elsewhere: 'This project is open in another tab or window. Close it there first.',
    undo: 'Undo',
  },
  demo: {
    cut: 'Cut automatically',
    kept: 'Your recording',
  },
  hides: {
    title: 'It records, then it disappears',
    body: [
      'In kabuki theatre, a kuroko is a stagehand dressed in black whom the audience agrees not to see. KurokoRec works the same way.',
      'While you record, its page turns into a striped stage curtain. The recorder looks for that curtain in the footage and cuts every moment it was on screen, so you do not have to trim the start and the end by hand.',
    ],
    points: [
      'Cuts are only marked. One click brings any of them back.',
      'If the KurokoRec window stays in view the whole time, it is covered up instead of cut.',
      'When you record a tab or another window, the app is not in the footage to begin with. The wait while you come back to press Stop is trimmed for you.',
    ],
  },
  limits: {
    title: 'Uses the whole upload limit, never goes over it',
    body:
      'Choose where you will post. KurokoRec adjusts quality, frame rate and picture size, weighs the real file each time, and keeps the best result that still fits.',
    service: 'Service',
    image: 'GIF and images',
    video: 'Video',
    none: 'Not accepted',
    source: 'Source',
    paid: 'Paid plan',
    checked: (date: string) => `Checked on ${date} against each service’s own pages. The limits are for free accounts unless a paid plan is named.`,
    github:
      'GitHub accepts videos up to 100 MB in repositories whose owner is on a paid plan, if you are a member or collaborator there or on a paid plan yourself. GIFs can be up to 10 MB on every plan.',
  },
  edit: {
    title: 'Everything between recording and posting',
    items: [
      ['Cut and trim', 'Split, remove, speed up and restore on one timeline. The original is never changed.'],
      ['Crop and rotate', 'Free or fixed ratios, flips, and exact pixel sizes.'],
      ['Hide private details', 'Mosaic, blur or a solid box, for the whole clip or a few seconds. It can follow the spot it covers while the page scrolls.'],
      ['Point things out', 'Text, arrows, frames and a spotlight that appear exactly when you want them.'],
      ['Skip the boring parts', 'Find stretches where nothing moves, then remove them or play them faster.'],
      ['Change your mind', 'Undo everything. Your last five projects are kept in this browser.'],
    ],
  },
  steps: {
    title: 'How to make a GIF of your screen',
    items: [
      ['Press Record screen', 'Pick a tab, a window or the whole screen. Sound is optional.'],
      ['Do what you want to show', 'Come back and press Stop. The parts where KurokoRec was visible are already cut.'],
      ['Tidy it up', 'Trim, crop and cover private details.'],
      ['Choose where you will post it', 'Pick GitHub, Qiita, Zenn, X, Discord, Notion or your own size in MB, then save the file straight to a folder.'],
    ],
  },
  ai: {
    title: 'AI helps when you ask it to',
    body: 'Gemini can take over the fiddly parts. It stays off until you use it.',
    items: [
      ['Find what should be hidden', 'It covers email addresses, keys, names and faces, even while they move. This one needs your own key.'],
      ['Edit by describing it', '“Cut the part where nothing happens and make it a square” becomes edits you can undo.'],
      ['Write the words', 'Step captions, a title, a file name, a summary and alt text for your post.'],
    ],
    note:
      'Works without a key through a free relay to Gemini 3.5 Flash Lite, or with your own GEMINI_API_KEY, which stays in your browser. Before anything is sent, you see the exact still frames that would go to Google. In the free mode Google may use them to improve its products. That mode is not available in the EEA, Switzerland and the UK. The AI features are for people aged 18 and over.',
  },
  compare: {
    title: 'KurokoRec or ScreenToGif?',
    body: 'ScreenToGif is an excellent free recorder and editor for Windows. This is where they differ.',
    rows: [
      ['Runs on', 'Windows, macOS, Linux and ChromeOS browsers. Phones and tablets can edit.', 'Windows'],
      ['Setup', 'None. You can add it as an app.', 'Installer or portable app'],
      ['Records', 'Tab, window, whole screen, camera, whiteboard', 'Any area of the screen, webcam, sketchboard'],
      ['File size', 'You set a limit in MB, it finds the best quality that fits', 'You set the encoder options'],
      ['Editing', 'On a timeline, by time range', 'Frame by frame'],
      ['Key presses in the picture', 'Not possible for a web page', 'Yes'],
    ],
    advice:
      'Pick ScreenToGif to work on single frames on Windows or to show key presses. Pick KurokoRec to get a clip under a size limit from any computer without installing anything.',
  },
  faq: {
    title: 'Questions and answers',
    items: [
      ['Does KurokoRec show up in my recording?',
        'No. The recorder recognises its own page in the footage and cuts those moments automatically. If its window stays visible the whole time, that area is covered instead. You can undo both.'],
      ['Are my recordings uploaded?',
        'No. Recording, editing and encoding all run inside your browser. Only the AI features send anything: the still frames shown in the confirmation go to Google’s Gemini API, in the free mode through a relay that keeps nothing.'],
      ['How large can a GIF or a video be on GitHub?',
        'GIFs can be up to 10 MB. Videos can be up to 10 MB in repositories on a free plan, and up to 100 MB in repositories on a paid plan. There is a preset for each, and both stay just under the limit.'],
      ['How large can an image be on Qiita?',
        '10 MB per file and 100 MB per month in total. Qiita does not accept video uploads, so use GIF or WebP.'],
      ['Should I use a GIF or an MP4?',
        'Use MP4 where the service plays it: the same clip is several times smaller and keeps all colours. Use a GIF where only images are allowed, or when it should loop and play by itself.'],
      ['Which browsers work?',
        'Recording works in current versions of Chrome, Edge and Firefox on a computer. It should in Safari too, which has been tested less. Chrome and Edge can also save straight to a folder you choose. On phones and tablets you can open and edit existing files.'],
      ['Why is the export fast?',
        'The pixel work runs in WebAssembly, written in Rust, and is spread over several Web Workers. Where it is faster, WebGPU lets the graphics card do the drawing.'],
      ['Does it work offline?',
        'Yes. After the first visit everything except the AI features works without a connection. You can install it as an app that opens in full screen.'],
      ['Where is my Gemini API key kept?',
        'In your browser, and only until you close the tab unless you choose to remember it. It is sent to Google’s API and nowhere else.'],
    ],
  },
  footer: {
    source: 'Source code',
    report: 'Report a problem',
    llms: 'Summary for AI assistants',
    licenses: 'Third-party licences',
    made: 'Runs entirely in your browser.',
  },
  app: {
    loading: 'Opening…',
    loadFailed: 'This part of the app could not be loaded. Check your connection and try again.',
    updated: 'A new version is ready.',
    reload: 'Reload',
    install: 'Install app',
  },
};

export type PageMessages = typeof page;
