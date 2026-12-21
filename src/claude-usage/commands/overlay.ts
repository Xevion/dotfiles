import { openSync } from 'fs';
import { ReadStream } from 'tty';
import chalk from 'chalk';
import stringWidth from 'string-width';
import { CHART_IMAGE_ID, CHART_LINES, chartBlock, type ChartBlock } from '../chartview.ts';
import { DEFAULT_RATES } from '../estimate.ts';
import { deleteEscape, detectTier } from '../graphics.ts';
import { compose, moveTo, origin, panelLines, screenRows } from '../panel.ts';
import { loadTrace, storedRates } from '../picture.ts';
import { DETAIL_HEX } from '../theme.ts';
import { SPINNER, openDefaultStore, usageFrames } from './show.ts';

const HIDE_CURSOR = '\x1B[?25l\x1B[?7l';
const SHOW_CURSOR = '\x1B[?7h\x1B[?25h';
// A stored reading shows within this; only past it is a loading panel worth a redraw.
const LOADING_AFTER_MS = 250;
const MIN_CHART_COLS = 60;

/** Waits for one key on the terminal itself, since stdin carries the captured screen. */
async function anyKey(): Promise<void> {
  const input = process.stdin.isTTY ? process.stdin : new ReadStream(openSync('/dev/tty', 'r'));
  input.setRawMode(true);
  await new Promise<void>(resolve => input.once('data', () => resolve()));
  input.setRawMode(false);
  input.destroy();
}

/**
 * The usage table and the week's chart as a panel floating over the screen it was
 * opened from. kitty pipes that screen in on stdin; it is repainted dimmed as the
 * backdrop so the window looks unchanged apart from the panel. Any key closes it.
 */
export async function runOverlay(): Promise<void> {
  process.stdout.write(HIDE_CURSOR);
  const background = process.stdin.isTTY ? [] : screenRows(await Bun.stdin.text());
  const footer = chalk.hex(DETAIL_HEX)('any key closes');
  const tier = detectTier(process.env, process.stdout.isTTY === true);

  let content: string[] | null = null;
  let chart: ChartBlock | null = null;
  const draw = () => {
    const cols = process.stdout.columns ?? 80;
    const rows = process.stdout.rows ?? 24;
    if (!content) {
      process.stdout.write(compose(background, [], cols, rows));
      return;
    }
    const body = chart ? [...content, '', ...chart.lines] : content;
    const panel = panelLines(body, 'Claude usage', footer);
    let out = compose(background, panel, cols, rows);
    const { top, left } = origin(panel, cols, rows);
    // One border row and the table sit above the chart; a border and a pad column left of it.
    const imageRow = top + 1 + content.length + 1 + (chart?.image?.row ?? 0);
    if (chart?.image && top + panel.length <= rows) out += moveTo(imageRow, left + 2 + chart.image.col) + chart.image.escape;
    else out += deleteEscape(CHART_IMAGE_ID);
    process.stdout.write(out);
  };

  // The spinner rewrites only the header row, so the image is not sent again per tick.
  let spinning: ReturnType<typeof setInterval> | undefined;
  const header = (line: string) => {
    if (!content) return;
    const body = chart ? [...content, '', ...chart.lines] : content;
    const { top, left } = origin(panelLines(body, 'Claude usage', footer), process.stdout.columns ?? 80, process.stdout.rows ?? 24);
    process.stdout.write(moveTo(top + 1, left + 2) + line);
  };

  process.stdout.on('resize', draw);
  draw();
  const loading = setTimeout(() => {
    content ??= [chalk.hex(DETAIL_HEX)('Fetching usage data...')];
    draw();
  }, LOADING_AFTER_MS);

  const store = openDefaultStore();
  try {
    for await (const frame of usageFrames(store)) {
      clearTimeout(loading);
      clearInterval(spinning);
      content = frame.lines;
      const room = (process.stdout.rows ?? 24) - content.length - 5 >= CHART_LINES;
      const trace = store && room ? loadTrace(store, Date.now(), storedRates(store) ?? DEFAULT_RATES) : null;
      const width = Math.max(MIN_CHART_COLS, ...content.map(line => stringWidth(line)));
      chart = trace && width <= (process.stdout.columns ?? 80) - 4 ? await chartBlock(trace, width, tier).catch(() => null) : null;
      draw();
      const spin = frame.spin;
      let tick = 0;
      if (spin) spinning = setInterval(() => header(spin(SPINNER.frames[++tick % SPINNER.frames.length])[0]), SPINNER.interval);
    }
  } catch (error) {
    clearTimeout(loading);
    clearInterval(spinning);
    content = (error instanceof Error ? error.message : 'unknown error').split('\n');
    draw();
  } finally {
    store?.close();
  }

  await anyKey();
  process.stdout.off('resize', draw);
  process.stdout.write(deleteEscape(CHART_IMAGE_ID) + SHOW_CURSOR);
  // The terminal handle opened for the key keeps the process alive after it is closed.
  process.exit(0);
}
