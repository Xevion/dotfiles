/** What the overlay shows for a given state, kept free of the terminal and the store. */

import stringWidth from 'string-width';
import { FOOT_LINES } from './chart.ts';
import { CHART_IMAGE_ID, MIN_PLOT_ROWS, PLOT_ROWS, type ChartBlock } from './chartview.ts';
import { webRows } from './extras.ts';
import type { Frame } from './frames.ts';
import { deleteEscape } from './graphics.ts';
import type { Controls, Menu, Mode } from './keys.ts';
import { compose, moveTo, origin, panelLines } from './panel.ts';
import type { Outcome } from './plan.ts';
import type { PlanState } from './planstate.ts';
import { planLines } from './planview.ts';
import { heldLines, limitLines } from './summary.ts';
import { PALETTE } from './theme.ts';
import type { Trace } from './trace.ts';

const MAX_WIDTH = 92;
const MIN_CHART_WIDTH = 56;
// Two borders, the footer and the blank line above it.
const FRAME_ROWS = 4;

const HINTS: Record<Mode, string> = {
  view: 'q close',
  plans: '\u2191\u2193 choose   enter save   n add note   o open claude.ai   esc back',
  note: 'enter save plan with note   esc back',
};

export interface OverlayState {
  frame: Frame | null;
  /** Shown while there is no frame: that one is being fetched, or why none came. */
  message: string[];
  trace: Trace | null;
  plans: PlanState | null;
  controls: Controls;
  /** The last thing that went wrong, shown in place of the key hints. */
  problem: string;
  /** The spinner's current character while a refresh runs. */
  spinner: string;
}

export const INITIAL: OverlayState = {
  frame: null,
  message: [],
  trace: null,
  plans: null,
  controls: { mode: 'view', selected: 0, draft: '' },
  problem: '',
  spinner: '',
};

export interface Size {
  cols: number;
  rows: number;
}

export const contentWidth = ({ cols }: Size) => Math.min(MAX_WIDTH, cols - 4);

function savedIndex({ plans }: OverlayState): number {
  return plans?.outcomes.findIndex(o => o.strategy === plans.saved?.strategy) ?? -1;
}

export function highlighted({ plans, controls }: OverlayState): Outcome | undefined {
  return plans?.outcomes[controls.selected];
}

/** The plan the chart draws: the highlighted one in the menu, otherwise the saved one. */
export function chartedPlan(state: OverlayState): Outcome | undefined {
  return state.controls.mode === 'view' ? state.plans?.outcomes[savedIndex(state)] : highlighted(state);
}

export function menuOf(state: OverlayState): Menu {
  return { plans: state.plans?.outcomes.length ?? 0, saved: savedIndex(state), note: state.plans?.saved?.note ?? '' };
}

/** The limits above the chart, and below it what is held or the menu of plans. */
function sections(state: OverlayState, width: number, now: number): { head: string[]; tail: string[] } {
  const { frame, message, plans, controls } = state;
  if (!frame) return { head: message, tail: [] };
  const head = limitLines(frame.raw, frame.picture, width, now);
  if (controls.mode === 'view' || !plans) return { head, tail: heldLines(webRows(frame, now), plans, width) };
  const draft = controls.mode === 'note' ? controls.draft : null;
  return { head, tail: planLines(plans, { selected: highlighted(state)?.strategy, draft, width }) };
}

export function footer({ frame, plans, controls, problem, spinner }: OverlayState, width: number): string {
  const hints = [controls.mode === 'view' && plans ? 'p plans' : '', HINTS[controls.mode], controls.mode === 'plans' && plans?.saved ? 'x clear' : ''];
  const left = problem ? PALETTE.error(problem) : PALETTE.detail(hints.filter(Boolean).join('   '));
  const right = PALETTE.detail(spinner ? `${spinner} updating` : (frame?.status ?? ''));
  const gap = Math.max(3, width - stringWidth(left) - stringWidth(right));
  return Bun.sliceAnsi(left + ' '.repeat(gap) + right, 0, width);
}

/** Rows left for the plot, or 0 when the window has no room for one worth drawing. */
export function plotRows(state: OverlayState, size: Size, now: number): number {
  const width = contentWidth(size);
  if (width < MIN_CHART_WIDTH) return 0;
  const { head, tail } = sections(state, width, now);
  const free = size.rows - FRAME_ROWS - head.length - (tail.length > 0 ? tail.length + 1 : 0) - 1 - FOOT_LINES;
  return free < MIN_PLOT_ROWS ? 0 : Math.min(PLOT_ROWS, free);
}

interface Cell {
  row: number;
  col: number;
}

/** A panel placed in the window. */
export interface Layout {
  box: string[];
  /** Where the chart's first line starts, or null when the window cuts the panel short. */
  chart: Cell | null;
  /** Where the footer starts, or null when it is not on screen. */
  footer: Cell | null;
}

const EMPTY: Layout = { box: [], chart: null, footer: null };

export function layOut(state: OverlayState, chart: ChartBlock | null, size: Size, now: number): Layout {
  if (!state.frame && state.message.length === 0) return EMPTY;
  const width = contentWidth(size);
  const { head, tail } = sections(state, width, now);
  const content = [...head, ...(chart ? ['', ...chart.lines] : []), ...(tail.length > 0 ? ['', ...tail] : [])];
  const box = panelLines(content.map(line => Bun.sliceAnsi(line, 0, width)), 'Claude usage', footer(state, width));
  const at = origin(box, size.cols, size.rows);
  // A border row above the content; a border and a pad column left of it.
  const cell = (row: number): Cell => ({ row: at.top + 1 + row, col: at.left + 2 });
  const foot = cell(box.length - 3);
  return {
    box,
    chart: at.top + box.length <= size.rows ? cell(head.length + 1) : null,
    footer: foot.row < size.rows ? foot : null,
  };
}

/** The write that draws a layout over the captured screen. */
export function paint(background: string[], { box, chart: at }: Layout, chart: ChartBlock | null, { cols, rows }: Size): string {
  const image = at && chart?.image;
  const plot = image ? moveTo(at.row + image.row, at.col + image.col) + image.escape : deleteEscape(CHART_IMAGE_ID);
  return compose(background, box, cols, rows) + plot;
}
