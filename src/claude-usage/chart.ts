/** The week as a chart: geometry shared by the image and the character renderings. */

import chalk from 'chalk';
import { octant } from './octants.ts';
import { expectedPercent, type Baseline } from './pace.ts';
import { DETAIL_HEX } from './theme.ts';

export const USED_HEX = '#A4D6D7';
export const PACE_HEX = '#8B93A1';
export const FORECAST_HEX = '#E8D4A2';
const GRID_HEX = '#4B5563';

export interface Trace {
  weekStart: number;
  resetAt: number;
  now: number;
  /** Estimated weekly percent over the week so far, oldest first, ending at `now`. */
  points: { t: number; percent: number }[];
  /** Set when a reset was spent this week: the plan restarts from it. */
  baseline: Baseline | null;
  /** Where the week ends at the pace so far, once there is enough of it to judge. */
  forecast: { landing: number; exhaustAt: number | null } | null;
  /** The rest of the week under a chosen plan, drawn in place of the forecast. */
  plan?: {
    label: string;
    path: { t: number; percent: number }[];
    /** When the plan has the limit used up and reset: the pace reaches 100 there and starts over. */
    resetAt: number | null;
  };
}

export type CellStyle = 'octant' | 'braille' | 'block';

const clamp = (v: number) => Math.min(100, Math.max(0, v));

/** The estimate at `t`, held between samples; null after `now`. */
export function usedAt(trace: Trace, t: number): number | null {
  if (t > trace.now || trace.points.length === 0) return null;
  let value = trace.points[0].percent;
  for (const p of trace.points) {
    if (p.t > t) break;
    value = p.percent;
  }
  return clamp(value);
}

export function paceAt(trace: Trace, t: number): number {
  const planned = trace.plan?.resetAt ?? null;
  const after = planned !== null && t >= planned;
  const until = planned !== null && !after ? planned : trace.resetAt;
  const baseline = after ? { ts: planned, percent: 0 } : trace.baseline;
  return clamp(expectedPercent(new Date(trace.weekStart), new Date(until), new Date(t), baseline));
}

/** The chosen plan, or the straight run from now to where the forecast ends; null before `now` or without either. */
export function forecastAt(trace: Trace, t: number): number | null {
  if (t < trace.now) return null;
  if (trace.plan) {
    const at = trace.plan.path.findLast(p => p.t <= t) ?? trace.plan.path[0];
    return at ? clamp(at.percent) : null;
  }
  if (!trace.forecast) return null;
  const current = usedAt(trace, trace.now) ?? 0;
  const end = trace.forecast.exhaustAt ?? trace.resetAt;
  if (t > end) return trace.forecast.exhaustAt === null ? null : 100;
  const share = end === trace.now ? 1 : (t - trace.now) / (end - trace.now);
  return clamp(current + (trace.forecast.landing - current) * share);
}

const BRAILLE_BITS = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
];

type Layer = 'used' | 'forecast' | 'pace';
const LAYER_HEX: Record<Layer, string> = { used: USED_HEX, forecast: FORECAST_HEX, pace: PACE_HEX };

/**
 * The plot as rows of characters, `cols` wide. Octants fill the area under the usage
 * line at two by four dots a cell, braille draws the lines alone at the same grain,
 * and blocks draw one bar a column in eighths of a row.
 */
export function plotCells(trace: Trace, cols: number, rows: number, style: CellStyle): string[] {
  const span = trace.resetAt - trace.weekStart;
  if (style === 'block') {
    const grid = Array.from({ length: rows }, () => Array<string>(cols).fill(' '));
    for (let c = 0; c < cols; c++) {
      const t = trace.weekStart + ((c + 0.5) / cols) * span;
      const used = usedAt(trace, t);
      const paceRow = rows - 1 - Math.min(rows - 1, Math.floor((paceAt(trace, t) / 100) * rows));
      grid[paceRow][c] = chalk.hex(PACE_HEX)('\u00B7');
      if (used === null) continue;
      const eighths = Math.max(1, Math.round((used / 100) * rows * 8));
      for (let r = 0; r < rows; r++) {
        const fill = Math.min(8, eighths - (rows - 1 - r) * 8);
        if (fill > 0) grid[r][c] = chalk.hex(USED_HEX)(String.fromCodePoint(0x2580 + fill));
      }
    }
    return grid.map(r => r.join(''));
  }

  const width = cols * 2;
  const height = rows * 4;
  const dots: (Layer | null)[][] = Array.from({ length: height }, () => Array<Layer | null>(width).fill(null));
  const yOf = (percent: number) => Math.round((1 - percent / 100) * (height - 1));
  const put = (x: number, y: number, layer: Layer) => {
    if (dots[y][x] !== 'used') dots[y][x] = layer;
  };

  let lastUsed: number | null = null;
  for (let x = 0; x < width; x++) {
    const t = trace.weekStart + ((x + 0.5) / width) * span;
    put(x, yOf(paceAt(trace, t)), 'pace');
    const ahead = forecastAt(trace, t);
    if (ahead !== null && x % 2 === 0) put(x, yOf(ahead), 'forecast');
    const used = usedAt(trace, t);
    if (used === null) continue;
    const y = yOf(used);
    // Octants fill down to the axis; braille joins this column to the last so a jump leaves no gap.
    const until = style === 'octant' ? height - 1 : Math.max(y, lastUsed ?? y);
    for (let fill = Math.min(y, lastUsed ?? y); fill <= until; fill++) if (fill >= y || style === 'braille') put(x, fill, 'used');
    lastUsed = y;
  }

  const lines: string[] = [];
  for (let r = 0; r < rows; r++) {
    let line = '';
    for (let c = 0; c < cols; c++) {
      let octants = 0;
      let braille = 0;
      let layer: Layer | null = null;
      for (let dy = 0; dy < 4; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const dot = dots[r * 4 + dy][c * 2 + dx];
          if (!dot) continue;
          octants |= 1 << (dy * 2 + dx);
          braille |= BRAILLE_BITS[dy][dx];
          if (dot === 'used' || layer === null || (dot === 'forecast' && layer === 'pace')) layer = dot;
        }
      }
      if (layer === null) line += ' ';
      else line += chalk.hex(LAYER_HEX[layer])(style === 'octant' ? octant(octants) : String.fromCodePoint(0x2800 + braille));
    }
    lines.push(line);
  }
  return lines;
}

/** The plot as an SVG of the given pixel size, on a transparent ground. */
export function plotSvg(trace: Trace, width: number, height: number): string {
  const span = trace.resetAt - trace.weekStart;
  const inset = 4;
  const x = (t: number) => (((t - trace.weekStart) / span) * width).toFixed(1);
  const y = (percent: number) => (height - inset - (percent / 100) * (height - 2 * inset)).toFixed(1);
  const steps = 240;
  const times = Array.from({ length: steps + 1 }, (_, i) => trace.weekStart + (i / steps) * span);

  const pace = times.map(t => `${x(t)},${y(paceAt(trace, t))}`).join(' ');
  const used = [...trace.points.filter(p => p.t >= trace.weekStart && p.t <= trace.now)];
  const usedLine = used.map(p => `${x(p.t)},${y(clamp(p.percent))}`).join(' ');
  const current = usedAt(trace, trace.now) ?? 0;
  const ahead = times.filter(t => t > trace.now).map(t => [t, forecastAt(trace, t)] as const).filter(([, v]) => v !== null);
  const aheadLine = [`${x(trace.now)},${y(current)}`, ...ahead.map(([t, v]) => `${x(t)},${y(v as number)}`)].join(' ');

  const grid = [0, 25, 50, 75, 100]
    .map(p => `<line x1="0" x2="${width}" y1="${y(p)}" y2="${y(p)}" stroke="${GRID_HEX}" stroke-width="${p % 100 === 0 ? 2 : 1}" stroke-opacity="${p % 100 === 0 ? 0.9 : 0.45}"/>`)
    .join('');
  const days = Array.from({ length: 6 }, (_, i) => trace.weekStart + ((i + 1) / 7) * span)
    .map(t => `<line x1="${x(t)}" x2="${x(t)}" y1="${y(100)}" y2="${y(0)}" stroke="${GRID_HEX}" stroke-width="1" stroke-opacity="0.45"/>`)
    .join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<defs><linearGradient id="fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${USED_HEX}" stop-opacity="0.55"/><stop offset="1" stop-color="${USED_HEX}" stop-opacity="0.08"/></linearGradient></defs>`,
    grid,
    days,
    `<polyline points="${pace}" fill="none" stroke="${PACE_HEX}" stroke-width="2.5" stroke-dasharray="10 7" stroke-linejoin="round"/>`,
    used.length > 0 ? `<polygon points="${x(used[0].t)},${y(0)} ${usedLine} ${x(trace.now)},${y(current)} ${x(trace.now)},${y(0)}" fill="url(#fill)"/>` : '',
    used.length > 0 ? `<polyline points="${usedLine} ${x(trace.now)},${y(current)}" fill="none" stroke="${USED_HEX}" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>` : '',
    ahead.length > 0 ? `<polyline points="${aheadLine}" fill="none" stroke="${FORECAST_HEX}" stroke-width="2.5" stroke-dasharray="3 8" stroke-linecap="round"/>` : '',
    `<circle cx="${x(trace.now)}" cy="${y(current)}" r="6" fill="${USED_HEX}"/>`,
    '</svg>',
  ].join('');
}

export const GUTTER = 4;
/** Lines under the plot: the day axis and the legend. */
export const FOOT_LINES = 2;

const dim = chalk.hex(DETAIL_HEX);

/** Plot rows with the percent scale on their left, then the day axis and the legend. */
export function framed(trace: Trace, plot: string[], cols: number): string[] {
  const rows = plot.length;
  const scale = new Map([[0, '100'], [Math.floor((rows - 1) / 2), ' 50'], [rows - 1, '  0']]);
  const lines = plot.map((line, r) => dim((scale.get(r) ?? '   ') + ' ') + line);

  const axis = Array<string>(cols).fill(' ');
  for (let d = 0; d < 7; d++) {
    const at = trace.weekStart + (d / 7) * (trace.resetAt - trace.weekStart);
    const name = new Date(at).toLocaleDateString('en-US', { weekday: 'short' });
    const start = Math.round((d / 7) * cols);
    [...name].forEach((ch, i) => {
      if (start + i < cols) axis[start + i] = ch;
    });
  }
  lines.push(' '.repeat(GUTTER) + dim(axis.join('')));

  const current = usedAt(trace, trace.now) ?? 0;
  const legend = [
    chalk.hex(USED_HEX)(`used ~${current.toFixed(1)}%`),
    chalk.hex(PACE_HEX)(`pace ${paceAt(trace, trace.now).toFixed(1)}%`),
  ];
  if (trace.plan) {
    const end = trace.plan.path.at(-1)?.percent ?? current;
    legend.push(chalk.hex(FORECAST_HEX)(`${trace.plan.label}: ends the week at ${end.toFixed(0)}%`));
  } else if (trace.forecast) {
    const out = trace.forecast.exhaustAt;
    const when = out === null ? `ends the week at ${trace.forecast.landing.toFixed(0)}%` : `out ${new Date(out).toLocaleDateString('en-US', { weekday: 'short' })} ${new Date(out).toLocaleTimeString('en-US', { hour: 'numeric' })}`;
    legend.push(chalk.hex(FORECAST_HEX)(`at this rate ${when}`));
  }
  lines.push(' '.repeat(GUTTER) + legend.join(dim('  \u00B7  ')));
  return lines;
}
