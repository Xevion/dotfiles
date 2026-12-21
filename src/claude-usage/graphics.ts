/** Pixel images through the kitty graphics protocol, and the choice of how to draw. */

import type { CellStyle } from './chart.ts';

export type Tier = 'pixels' | CellStyle;
export const TIERS: Tier[] = ['pixels', 'octant', 'braille', 'block'];

const CHUNK = 4096;

/**
 * Escapes that show a PNG at the cursor, scaled to a box of cells and drawn under the
 * text. The cursor stays put and the terminal sends no reply. Reusing an id replaces
 * the image it named.
 */
export function imageEscape(png: Uint8Array, box: { id: number; cols: number; rows: number }): string {
  const data = Buffer.from(png).toString('base64');
  const keys = `a=T,f=100,i=${box.id},c=${box.cols},r=${box.rows},z=-1,C=1,q=2`;
  let out = '';
  for (let at = 0; at < data.length || at === 0; at += CHUNK) {
    const more = at + CHUNK < data.length ? 1 : 0;
    out += `\x1B_G${at === 0 ? keys + ',' : ''}m=${more};${data.slice(at, at + CHUNK)}\x1B\\`;
  }
  return out;
}

export function deleteEscape(id: number): string {
  return `\x1B_Ga=d,d=I,i=${id},q=2\x1B\\`;
}

/**
 * How to draw for the terminal the environment describes. Images need a terminal that
 * speaks the graphics protocol with nothing in between; kitty draws octants itself, so
 * they are safe there whatever the font; braille is the widest reach elsewhere.
 */
export function detectTier(env: Record<string, string | undefined>, isTTY: boolean): Tier {
  const kitty = env.KITTY_WINDOW_ID !== undefined || env.TERM === 'xterm-kitty';
  const protocol = kitty || env.TERM === 'xterm-ghostty' || env.TERM_PROGRAM === 'ghostty' || env.TERM_PROGRAM === 'WezTerm';
  const utf8 = /utf-?8/i.test(env.LC_ALL || env.LC_CTYPE || env.LANG || '');
  if (!isTTY) return utf8 ? 'braille' : 'block';
  if (env.TERM === 'linux' || !utf8) return 'block';
  if (env.TMUX !== undefined) return kitty ? 'octant' : 'braille';
  if (protocol) return 'pixels';
  return 'braille';
}
