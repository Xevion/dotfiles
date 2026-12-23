import { openSync } from 'fs';
import { ReadStream } from 'tty';
import { CHART_IMAGE_ID, chartBlock, type ChartBlock } from '../chartview.ts';
import { storedFrame, usageFrames, type Frame } from '../frames.ts';
import { deleteEscape, detectTier } from '../graphics.ts';
import { accepted, press, type Effect } from '../keys.ts';
import { chartedPlan, contentWidth, footer, highlighted, INITIAL, layOut, menuOf, paint, plotRows, type Layout, type OverlayState, type Size } from '../overlayview.ts';
import { moveTo, screenRows } from '../panel.ts';
import { loadPicture, type Picture } from '../picture.ts';
import { choose, planState, withPlan } from '../planstate.ts';
import { savePlan } from '../savedplan.ts';
import { SPINNER } from '../screen.ts';
import { tryOpenDefaultStore } from '../store.ts';
import { PALETTE } from '../theme.ts';
import { loadTrace } from '../trace.ts';
import { refreshApart } from '../update.ts';
import { errorLines } from '../view.ts';

const HIDE_CURSOR = '\x1B[?25l\x1B[?7l';
const SHOW_CURSOR = '\x1B[?7h\x1B[?25h';
const SETTINGS_URL = 'https://claude.ai/settings/usage';

const messageOf = (error: unknown) => (error instanceof Error ? error.message : 'unknown error');

/** The terminal itself, since stdin carries the captured screen. */
function openKeyboard(): ReadStream {
  const input = process.stdin.isTTY ? process.stdin : new ReadStream(openSync('/dev/tty', 'r'));
  input.setRawMode(true);
  input.setEncoding('utf8');
  return input;
}

class Overlay {
  private readonly store = tryOpenDefaultStore();
  private readonly tier = detectTier(process.env, process.stdout.isTTY === true);
  private state: OverlayState = INITIAL;
  private chart: ChartBlock | null = null;
  private drawn: Layout | null = null;
  private spinning: ReturnType<typeof setInterval> | undefined;
  /** Counts updates, so a chart overtaken by a newer change while it rendered is dropped. */
  private latest = 0;

  constructor(private readonly background: string[]) {}

  private set(change: Partial<OverlayState>): void {
    this.state = { ...this.state, ...change };
  }

  private size(): Size {
    return { cols: process.stdout.columns ?? 80, rows: process.stdout.rows ?? 24 };
  }

  draw(): void {
    const size = this.size();
    this.drawn = layOut(this.state, this.chart, size, Date.now());
    process.stdout.write(paint(this.background, this.drawn, this.chart, size));
  }

  /** Redraws with a chart that fits the state. */
  async update(): Promise<void> {
    const mine = ++this.latest;
    const { trace, plans } = this.state;
    const size = this.size();
    const rows = trace ? plotRows(this.state, size, Date.now()) : 0;
    const next =
      trace && rows > 0
        ? await chartBlock(withPlan(trace, plans, chartedPlan(this.state)?.strategy), contentWidth(size), this.tier, rows).catch(() => null)
        : null;
    if (mine !== this.latest) return;
    this.chart = next;
    this.draw();
  }

  /** Works the plans out again for a picture, keeping the highlight where the mode wants it. */
  private loadPlans(picture: Picture | null): void {
    if (!this.store) return;
    const { frame, controls } = this.state;
    const plans = planState(this.store, picture, Date.now());
    const mode = plans ? controls.mode : 'view';
    // Opening the menu starts on the saved plan, or the suggested one.
    const want = mode === 'view' ? (plans?.saved?.strategy ?? plans?.recommended) : highlighted(this.state)?.strategy;
    const selected = Math.max(0, plans?.outcomes.findIndex(o => o.strategy === want) ?? 0);
    this.set({ frame: frame && { ...frame, picture }, plans, controls: { ...controls, mode, selected } });
  }

  private run(effect: Exclude<Effect, 'close'>): void {
    if (effect === 'open') {
      Bun.spawn(['xdg-open', SETTINGS_URL], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }).unref();
      return;
    }
    const { plans, controls } = this.state;
    const strategy = highlighted(this.state)?.strategy;
    if (!this.store || !plans || !strategy) return;
    const now = Date.now();
    if (effect === 'save') choose(this.store, plans, strategy, controls.draft.trim(), now);
    else savePlan(this.store, null, now);
    // Saving or clearing a plan moves the pace the limits are drawn against.
    this.loadPlans(loadPicture(this.store, now));
  }

  /** Acts on what one read of the keyboard returned; true when that closes the overlay. */
  type(chunk: string): boolean {
    const before = this.state.controls;
    let acted = false;
    for (const key of accepted(chunk, before.mode)) {
      const { state: controls, effect } = press(this.state.controls, key, menuOf(this.state));
      this.set({ controls });
      if (effect === 'close') return true;
      if (!effect) continue;
      acted = true;
      this.set({ problem: '' });
      try {
        this.run(effect);
      } catch (error) {
        this.set({ problem: `not saved: ${messageOf(error)}` });
      }
    }
    const { controls, frame } = this.state;
    if (!acted && controls === before) return false;
    // Leaving without saving forgets where the highlight was.
    if (!acted && controls.mode === 'view') this.loadPlans(frame?.picture ?? null);
    void this.update();
    return false;
  }

  /** Rewrites only the footer, so the image is not sent again per tick. */
  private spin(): void {
    const at = this.drawn?.footer;
    if (at) process.stdout.write(moveTo(at.row, at.col) + footer(this.state, contentWidth(this.size())));
  }

  private settle(): void {
    clearInterval(this.spinning);
    this.set({ spinner: '' });
  }

  private async show(frame: Frame): Promise<void> {
    this.settle();
    this.set({ frame, trace: this.store && loadTrace(this.store, Date.now()) });
    this.loadPlans(frame.picture);
    if (!frame.final) {
      let tick = 0;
      this.set({ spinner: SPINNER.frames[0] });
      this.spinning = setInterval(() => {
        this.set({ spinner: SPINNER.frames[++tick % SPINNER.frames.length] });
        this.spin();
      }, SPINNER.interval);
    }
    await this.update();
  }

  async load(): Promise<void> {
    try {
      const stored = this.store && storedFrame(this.store, Date.now());
      if (!stored) {
        // The first answer is a request away, so the panel says so.
        this.set({ message: [PALETTE.detail('Fetching usage data...')] });
        this.draw();
      }
      for await (const frame of usageFrames(this.store, stored, refreshApart)) await this.show(frame);
    } catch (error) {
      this.settle();
      this.set(this.state.frame ? { problem: messageOf(error).split('\n')[0] } : { message: errorLines(messageOf(error)) });
      await this.update();
    }
  }

  close(): void {
    this.settle();
    this.latest++;
  }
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
  const overlay = new Overlay(process.stdin.isTTY ? [] : screenRows(await Bun.stdin.text()));

  const closed = new Promise<void>(resolve => {
    input.on('data', (chunk: string | Buffer) => {
      if (overlay.type(chunk.toString())) resolve();
    });
  });
  process.stdout.on('resize', () => void overlay.update());
  overlay.draw();
  void overlay.load();

  await closed;
  overlay.close();
  input.setRawMode(false);
  process.stdout.write(deleteEscape(CHART_IMAGE_ID) + SHOW_CURSOR);
  // The terminal handle and the refresh still running would keep the process alive.
  process.exit(0);
}
