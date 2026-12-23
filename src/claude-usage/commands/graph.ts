import { CHART_IMAGE_ID, chartBlock } from '../chartview.ts';
import { deleteEscape, detectTier, type Tier } from '../graphics.ts';
import { loadPicture } from '../picture.ts';
import { planState, withPlan } from '../planstate.ts';
import { syncLocal } from '../sources.ts';
import { openDefaultStore } from '../store.ts';
import { loadTrace } from '../trace.ts';

const MAX_COLS = 100;

/** Prints the week's chart from what the log already holds; no request is made. */
export async function runGraph(opts: { render?: Tier }): Promise<void> {
  const store = openDefaultStore();
  try {
    syncLocal(store);
    const now = Date.now();
    const trace = loadTrace(store, now);
    if (!trace) throw new Error('no reading of the limits yet, run claude-usage once first');

    const tier = opts.render ?? detectTier(process.env, process.stdout.isTTY === true);
    const cols = Math.min(process.stdout.columns ?? 80, MAX_COLS);
    const plans = planState(store, loadPicture(store, now), now);
    const { lines, image } = await chartBlock(withPlan(trace, plans, plans?.saved?.strategy), cols, tier);
    let out = lines.join('\n') + '\n';
    if (image) {
      // Back up to the plot, draw the image under the blank cells, and return below.
      const up = lines.length - image.row;
      out += `\x1B[${up}A\x1B[${image.col}C${deleteEscape(CHART_IMAGE_ID)}${image.escape}\x1B[${up}B\r`;
    }
    process.stdout.write(out);
  } finally {
    store.close();
  }
}
