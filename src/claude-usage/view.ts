/** A usage response, or the failure to get one, as lines to print. */

import { weeklyNotes } from './advice.ts';
import type { OAuthUsageResponse } from './api.ts';
import { limitView } from './limitview.ts';
import type { Picture } from './picture.ts';
import { tableRow, usageTableLines, type TableExtras } from './table.ts';
import { PALETTE } from './theme.ts';
import { buildDisplayWindows } from './windows.ts';

export interface UsageLinesOptions extends Pick<TableExtras, 'extras' | 'status'> {
  picture?: Picture | null;
  now?: number;
}

export function usageLines(raw: OAuthUsageResponse, { extras, status, picture = null, now = Date.now() }: UsageLinesOptions = {}): string[] {
  const windows = buildDisplayWindows(raw);
  if (windows.length === 0) {
    return [
      PALETTE.header('Usage:'),
      `  ${PALETTE.error('No recognizable usage windows in response')}`,
      `  ${PALETTE.detail('run with -v to inspect the raw payload')}`,
    ];
  }
  const rows = windows.map(w => tableRow(limitView(w, picture, now), now));
  return usageTableLines(rows, { extras, status, notes: weeklyNotes(windows, picture, now) });
}

/** An error message with its first line standing out from the details under it. */
export function errorLines(message: string): string[] {
  const [head, ...details] = message.split('\n');
  return [PALETTE.error(head), ...details.map(line => PALETTE.detail(line))];
}
