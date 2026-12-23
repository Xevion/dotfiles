/** What `--verbose` prints about the requests made. */

import { PALETTE } from './theme.ts';

let verbose = false;

export function setVerbose(on: boolean): void {
  verbose = on;
}

export function isVerbose(): boolean {
  return verbose;
}

/** Prints a titled list of fields when verbose; `fields` runs only then. */
export function debug(title: string, fields: () => Record<string, unknown>): void {
  if (!verbose) return;
  console.log(PALETTE.detail(`=== Debug: ${title} ===`));
  for (const [name, value] of Object.entries(fields())) {
    console.log(PALETTE.header(`${name}:`), typeof value === 'object' ? JSON.stringify(value, null, 2) : value);
  }
  console.log();
}

/** Enough of a token to tell two apart. */
export function tokenPreview(token: string): string {
  return `${token.slice(0, 8)}...${token.slice(-4)}`;
}
