import { openSync } from 'fs';
import { ReadStream } from 'tty';
import chalk from 'chalk';
import stringWidth from 'string-width';
import { FOOT_LINES, type Trace } from '../chart.ts';
import { CHART_IMAGE_ID, MIN_PLOT_ROWS, PLOT_ROWS, chartBlock, type ChartBlock } from '../chartview.ts';
import { DEFAULT_RATES } from '../estimate.ts';
import { deleteEscape, detectTier } from '../graphics.ts';
import { accepted, press, type Controls, type Effect, type Mode } from '../keys.ts';
import { compose, moveTo, origin, panelLines, screenRows } from '../panel.ts';
import { loadPicture, loadTrace, storedRates } from '../picture.ts';
import { choose, planState, savePlan, withPlan, type PlanState } from '../planstate.ts';
import { planLines } from '../planview.ts';
import { heldLines, limitLines } from '../summary.ts';
import { DETAIL_HEX, PALETTE } from '../theme.ts';
import { refreshApart } from '../update.ts';
import { webRows } from '../view.ts';
import { SPINNER, openDefaultStore, usageFrames, type Frame } from './show.ts';

const HIDE_CURSOR = '\x1B[?25l\x1B[?7l';
const SHOW_CURSOR = '\x1B[?7h\x1B[?25h';
const MAX_WIDTH = 92;
const MIN_CHART_WIDTH = 56;
// Two borders, the footer and the blank line above it.
const FRAME_ROWS = 4;
const SETTINGS_URL = 'https://claude.ai/settings/usage';

const HINTS: Record<Mode, string> = {
  view: 'q close',
  plans: '\u2191\u2193 choose   enter save   n add note   o open claude.ai   esc back',
  note: 'enter save plan with note   esc back',
};

/** The terminal itself, since stdin carries the captured screen. */
function openKeyboard(): ReadStream {
  const input = process.stdin.isTTY ? process.stdin : new ReadStream(openSync('/dev/tty', 'r'));
  input.setRawMode(true);
  input.setEncoding('utf8');
  return input;
}

/**
 * The limits, the week's chart and the resets held, as a panel over the screen it was
 * opened from. kitty pipes that screen in on stdin; it is repainted dimmed as the
 * backdrop so the window looks unchanged apart from the panel. The plans for the resets
 * are a menu behind `p`, so a stray key can at most close the panel.
 */
export async function runOverlay(): Promise<void> {
  const input = openKeyboard();
  process.stdout.write(HIDE_CURSOR);
  const background = process.stdin.isTTY ? [] : screenRows(await Bun.stdin.text());
  const tier = detectTier(process.env, process.stdout.isTTY === true);
  const store = openDefaultStore();

  let frame: Frame | null = null;
  let failure: string[] = [];
  let chart: ChartBlock | null = null;
  let trace: Trace | null = null;
  let plans: PlanState | null = null;
  let controls: Controls = { mode: 'view', selected: 0, draft: '' };
  let problem = '';
  let spinner = '';

  const cols = () => process.stdout.columns ?? 80;
  const rows = () => process.stdout.rows ?? 24;
  const width = () => Math.min(MAX_WIDTH, cols() - 4);
  const highlighted = () => plans?.outcomes[controls.selected];
  const savedIndex = () => plans?.outcomes.findIndex(o => o.strategy === plans?.saved?.strategy) ?? -1;

  const top = (): string[] => (frame ? limitLines(frame.raw, frame.picture, width()) : failure);

  /** What the panel ends with: what is held, or the menu of plans. */
  const bottom = (): string[] => {
    if (!frame) return [];
    if (controls.mode === 'view' || !plans) return heldLines(webRows(frame.web, frame.picture, frame.webStaleMs, frame.raw), plans, width());
    const draft = controls.mode === 'note' ? controls.draft : null;
    return planLines(plans, { selected: highlighted()?.strategy, draft, width: width() });
  };

  const footer = (): string => {
    const clear = controls.mode === 'plans' && plans?.saved ? '   x clear' : '';
    const left = problem ? PALETTE.error(problem) : PALETTE.detail((controls.mode === 'view' && plans ? 'p plans   ' : '') + HINTS[controls.mode] + clear);
    const right = PALETTE.detail(spinner ? `${spinner} updating` : (frame?.status ?? ''));
    const gap = Math.max(3, width() - stringWidth(left) - stringWidth(right));
    return left + ' '.repeat(gap) + right;
  };
  const clip = (line: string) => Bun.sliceAnsi(line, 0, width());

  const panel = (): { box: string[]; chartRow: number } => {
    const head = top();
    const tail = bottom();
    const content = [...head, ...(chart ? ['', ...chart.lines] : []), ...(tail.length > 0 ? ['', ...tail] : [])];
    return { box: panelLines(content.map(clip), 'Claude usage', clip(footer())), chartRow: head.length + 1 };
  };

  const draw = () => {
    if (!frame && failure.length === 0) {
      process.stdout.write(compose(background, [], cols(), rows()));
      return;
    }
    const { box, chartRow } = panel();
    let out = compose(background, box, cols(), rows());
    const at = origin(box, cols(), rows());
    if (chart?.image && at.top + box.length <= rows()) {
      // A border row above the content; a border and a pad column left of it.
      out += moveTo(at.top + 1 + chartRow + chart.image.row, at.left + 2 + chart.image.col) + chart.image.escape;
    } else out += deleteEscape(CHART_IMAGE_ID);
    process.stdout.write(out);
  };

  // A chart takes a moment to render, so one overtaken by a newer change is dropped.
  let latest = 0;
  const update = async () => {
    const mine = ++latest;
    const tail = bottom().length;
    const plotRows = Math.min(PLOT_ROWS, rows() - FRAME_ROWS - top().length - (tail > 0 ? tail + 1 : 0) - 1 - FOOT_LINES);
    let next: ChartBlock | null = null;
    if (trace && plotRows >= MIN_PLOT_ROWS && width() >= MIN_CHART_WIDTH) {
      const o = controls.mode === 'view' ? plans?.outcomes[savedIndex()] : highlighted();
      next = await chartBlock(withPlan(trace, plans, o?.strategy), width(), tier, plotRows).catch(() => null);
    }
    if (mine !== latest) return;
    chart = next;
    draw();
  };

  const loadPlans = (picture = store && loadPicture(store, Date.now(), storedRates(store) ?? DEFAULT_RATES)) => {
    if (!store) return;
    const before = highlighted()?.strategy;
    // Saving or clearing a plan moves the pace the limits are drawn against.
    if (frame) frame = { ...frame, picture };
    plans = planState(store, picture, Date.now());
    if (!plans) controls = { ...controls, mode: 'view' };
    // Opening the menu starts on the saved plan, or the suggested one.
    const want = controls.mode === 'view' ? (plans?.saved?.strategy ?? plans?.recommended) : before;
    controls = { ...controls, selected: Math.max(0, plans?.outcomes.findIndex(o => o.strategy === want) ?? 0) };
  };

  const run = (effect: Effect) => {
    if (effect === 'open') {
      Bun.spawn(['xdg-open', SETTINGS_URL], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }).unref();
      return;
    }
    const strategy = highlighted()?.strategy;
    if (!store || !plans || !strategy) return;
    if (effect === 'save') choose(store, plans, strategy, controls.draft.trim(), Date.now());
    if (effect === 'clear') savePlan(store, null, Date.now());
    loadPlans();
  };

  const closed = new Promise<void>(resolve => {
    input.on('data', (chunk: string | Buffer) => {
      const before = controls;
      let acted = false;
      for (const key of accepted(chunk.toString(), controls.mode)) {
        const menu = { plans: plans?.outcomes.length ?? 0, saved: savedIndex(), note: plans?.saved?.note ?? '' };
        const { state, effect } = press(controls, key, menu);
        controls = state;
        if (effect === 'close') return resolve();
        if (!effect) continue;
        acted = true;
        problem = '';
        try {
          run(effect);
        } catch (error) {
          problem = `not saved: ${error instanceof Error ? error.message : 'unknown error'}`;
        }
      }
      if (!acted && controls === before) return;
      // Leaving without saving forgets where the highlight was.
      if (!acted && controls.mode === 'view') loadPlans(frame?.picture ?? null);
      void update();
    });
  });

  // The spinner rewrites only the footer, so the image is not sent again per tick.
  const spin = () => {
    const { box } = panel();
    const at = origin(box, cols(), rows());
    process.stdout.write(moveTo(at.top + box.length - 2, at.left + 2) + clip(footer()));
  };

  process.stdout.on('resize', () => void update());
  draw();

  let spinning: ReturnType<typeof setInterval> | undefined;
  const settle = () => {
    clearInterval(spinning);
    spinner = '';
  };
  const load = async () => {
    try {
      for await (const next of usageFrames(store, refreshApart)) {
        settle();
        frame = next;
        if (store) trace = loadTrace(store, Date.now(), storedRates(store) ?? DEFAULT_RATES);
        loadPlans(next.picture);
        let tick = 0;
        if (!next.final) {
          spinner = SPINNER.frames[0];
          spinning = setInterval(() => {
            spinner = SPINNER.frames[++tick % SPINNER.frames.length];
            spin();
          }, SPINNER.interval);
        }
        await update();
      }
    } catch (error) {
      settle();
      failure = (error instanceof Error ? error.message : 'unknown error').split('\n');
      await update();
    }
  };
  // With nothing stored the first answer is a request away, so the panel says so.
  if (!store?.latestSnapshot('oauth')) {
    failure = [chalk.hex(DETAIL_HEX)('Fetching usage data...')];
    draw();
  }
  void load();

  await closed;
  settle();
  latest++;
  input.setRawMode(false);
  process.stdout.write(deleteEscape(CHART_IMAGE_ID) + SHOW_CURSOR);
  // The terminal handle and the refresh still running would keep the process alive.
  process.exit(0);
}
