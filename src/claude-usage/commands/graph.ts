import { CHART_IMAGE_ID, chartBlock } from '../chartview.ts';
import { DEFAULT_RATES } from '../estimate.ts';
import { deleteEscape, detectTier, type Tier } from '../graphics.ts';
import { loadTrace, storedRates } from '../picture.ts';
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
    const trace = loadTrace(store, Date.now(), storedRates(store) ?? DEFAULT_RATES);
    if (!trace) {
      console.error('claude-usage: no reading of the limits yet, run claude-usage once first');
      process.exitCode = 1;
      return;
    }
    const tier = opts.render ?? detectTier(process.env, process.stdout.isTTY === true);
    const cols = Math.min(process.stdout.columns ?? 80, MAX_COLS);
    const block = await chartBlock(trace, cols, tier);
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
