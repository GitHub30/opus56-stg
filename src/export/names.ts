/** Most systems allow 255. Some are needed for a number, for the ending, and for what browsers add while they write. */
const MOST_BYTES = 230;
/** Names of devices, from the days of DOS. Windows takes "con.gif" for one of them. */
const DEVICES = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?=\.|$)/i;

const encoder = new TextEncoder();

/**
 * Turns any text into the name of a file, without its ending, that every system and every browser accepts. Browsers
 * also refuse what cannot be seen, like the marks that turn the direction of writing. Empty if nothing is left.
 */
export function fileSafe(text: string): string {
  const clean = text.normalize('NFC')
    .replace(/[\p{Cf}\p{Cs}\p{Noncharacter_Code_Point}]/gu, '')
    .replace(/[\p{Cc}\s<>:"/\\|?*]+/gu, ' ')
    .replace(/~/g, '-');
  let name = '';
  let bytes = 0;
  for (const character of clean.trim()) {
    bytes += encoder.encode(character).length;
    if (bytes > MOST_BYTES) break;
    name += character;
  }
  return name.replace(/^[\s.]+|[\s.]+$/g, '').replace(DEVICES, '_$&');
}
