import chalk from 'chalk';

const LABEL_HEX = '#E5E7EB';
export const DETAIL_HEX = '#6B7280';
export const ACCENT_HEX = '#E8D4A2';
export const WARN_HEX = '#F4B8A4';
const ERROR_HEX = '#E89999';

/**
 * Deliberately few. `label` is bright because a label is primary information, `detail` is
 * the one dim tone for prose and secondary numbers. Nothing is bold.
 */
export const PALETTE = {
  header: chalk.hex('#9CA3AF'),
  label: chalk.hex(LABEL_HEX),
  detail: chalk.hex(DETAIL_HEX),
  accent: chalk.hex(ACCENT_HEX),
  warn: chalk.hex(WARN_HEX),
  error: chalk.hex(ERROR_HEX),
};

function interpolateColor(from: string, to: string, ratio: number): string {
  const channel = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  const mixed = [0, 1, 2].map(i => Math.round(channel(from, i) + (channel(to, i) - channel(from, i)) * ratio));
  return '#' + mixed.map(v => v.toString(16).padStart(2, '0')).join('');
}

/** Cyan through green and yellow to red, by where each color is reached. */
const USAGE_STOPS: readonly (readonly [at: number, hex: string])[] = [
  [0, '#A5D8DD'],
  [15, '#9DCCB4'],
  [30, '#B8D99A'],
  [45, '#E8D4A2'],
  [60, '#F4B8A4'],
  [75, '#F5A6A6'],
  [85, '#E89999'],
  [95, '#D88888'],
];

export function getColorForPercentage(percent: number): string {
  const next = USAGE_STOPS.findIndex(([at]) => at > percent);
  if (next === 0) return USAGE_STOPS[0][1];
  if (next < 0) return USAGE_STOPS[USAGE_STOPS.length - 1][1];
  const [from, low] = USAGE_STOPS[next - 1];
  const [to, high] = USAGE_STOPS[next];
  return interpolateColor(low, high, (percent - from) / (to - from));
}

/** Red for far ahead of the pace, through yellow for on it, to cyan for far below. */
export function getDiffColor(diff: number): string {
  if (diff > 15) return '#E89999';
  if (diff > 5) return '#F4B8A4';
  if (diff >= -5) return '#E8D4A2';
  if (diff >= -15) return '#B8D99A';
  return '#A5D8DD';
}

/** Redder the sooner a limit resets. */
export function getResetColor(hoursLeft: number): string {
  if (hoursLeft < 1) return '#E89999';
  if (hoursLeft < 3) return '#F4B8A4';
  if (hoursLeft < 12) return '#E8D4A2';
  if (hoursLeft < 48) return '#B8D99A';
  return '#9DCCB4';
}
