import { CHART_IMAGE_ID, chartBlock } from '../chartview.ts';
import { DEFAULT_RATES } from '../estimate.ts';
import { deleteEscape, detectTier, type Tier } from '../graphics.ts';
import { loadPicture, loadTrace, storedRates } from '../picture.ts';
import { planState, withPlan } from '../planstate.ts';
import { importLocalReadings, ingestRecentTranscripts } from '../sources.ts';
import { openDefaultStore } from './show.ts';

const MAX_COLS = 100;

/** Prints the week's chart from what the log already holds; no request is made. */
export async function runGraph(opts: { render?: Tier }): Promise<void> {
  const store = openDefaultStore();
  if (!store) {
    console.error('claude-usage: the event log could not be opened');
    process.exitCode = 1;
    return;
  }
  try {
    ingestRecentTranscripts(store);
    importLocalReadings(store);
    const now = Date.now();
    const rates = storedRates(store) ?? DEFAULT_RATES;
    const trace = loadTrace(store, now, rates);
    if (!trace) {
      console.error('claude-usage: no reading of the limits yet, run claude-usage once first');
      process.exitCode = 1;
      return;
    }
    const tier = opts.render ?? detectTier(process.env, process.stdout.isTTY === true);
    const cols = Math.min(process.stdout.columns ?? 80, MAX_COLS);
    const plans = planState(store, loadPicture(store, now, rates), now);
    const block = await chartBlock(withPlan(trace, plans, plans?.saved?.strategy), cols, tier);
    let out = block.lines.join('\n') + '\n';
    if (block.image) {
      // Back up to the plot, draw the image under the blank cells, and return below.
      const up = block.lines.length - block.image.row;
      out += `\x1B[${up}A\x1B[${block.image.col}C${deleteEscape(CHART_IMAGE_ID)}${block.image.escape}\x1B[${up}B\r`;
    }
    process.stdout.write(out);
  } finally {
    store.close();
  }
}
