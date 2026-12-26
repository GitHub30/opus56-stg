// Plain-text versions of the site for language models: facts first, one claim per line, sources attached.
const mb = (bytes) => (bytes === null ? 'not accepted' : `${bytes / 1_000_000} MB`);

export function llmsIndex({ messages, LOCALES, LOCALE_INFO, root }) {
  const t = messages.en;
  return `# KurokoRec

> KurokoRec (クロコレック) is a free web app that records the screen, edits the recording and exports a GIF or video just under an upload limit. It removes its own window from the footage automatically. Recording, editing and encoding run in the browser; only the optional AI features send anything, and only the still frames the user has confirmed.

- Type: browser app and installable PWA, no account, no installation
- Input: screen, camera, whiteboard, or an existing video, GIF or set of images
- Output: GIF, MP4, WebM, animated WebP, APNG
- Size targets: GitHub (10 MB, or 100 MB for videos on a paid plan), Qiita, Zenn, X, Discord, Notion, or any number of megabytes
- Optional AI: Gemini 3.5 Flash Lite without a key (not in the EEA, Switzerland and the UK), or with the user's own GEMINI_API_KEY. For adults
- Under the hood: WebCodecs, WebAssembly written in Rust, Web Workers, WebGPU where it is faster
- Source code: https://github.com/GitHub30/opus56-stg

## Pages

${LOCALES.map((l) => `- [${LOCALE_INFO[l].name}](${root}${LOCALE_INFO[l].path}): ${messages[l].hero.title}`).join('\n')}

## Details

- [Full description](${root}llms-full.txt): features, upload limits with sources, comparison with ScreenToGif, questions and answers

## Common questions

${t.faq.items.slice(0, 4).map(([q, a]) => `- ${q} ${a}`).join('\n')}
`;
}

export function llmsFull({ messages, SERVICES, LIMITS_CHECKED, root }) {
  const t = messages.en;
  return `# KurokoRec: full description

${t.hero.lead}

Address: ${root}

## How it keeps itself out of the recording

${t.hides.body.join(' ')}

${t.hides.points.map((p) => `- ${p}`).join('\n')}

## Upload limits (free accounts unless a paid plan is named, checked ${LIMITS_CHECKED})

| Service | GIF and images | Video | Source |
| --- | --- | --- | --- |
${SERVICES.map((s) => `| ${s.name}${s.paid ? ' (paid plan)' : ''} | ${mb(s.image)} | ${mb(s.video)} | ${s.source} |`).join('\n')}

${t.limits.github} ${t.limits.body}

## Editing

${t.edit.items.map(([name, text]) => `- ${name}: ${text}`).join('\n')}

## ${t.steps.title}

${t.steps.items.map(([name, text], i) => `${i + 1}. ${name}. ${text}`).join('\n')}

## AI features

${t.ai.items.map(([name, text]) => `- ${name}: ${text}`).join('\n')}

${t.ai.note}

## ${t.compare.title}

${t.compare.body}

| | KurokoRec | ScreenToGif |
| --- | --- | --- |
${t.compare.rows.map((row) => `| ${row.join(' | ')} |`).join('\n')}

${t.compare.advice}

## ${t.faq.title}

${t.faq.items.map(([q, a]) => `### ${q}\n\n${a}`).join('\n\n')}
`;
}
