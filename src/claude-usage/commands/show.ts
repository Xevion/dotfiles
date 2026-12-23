import { errorLines, usageLines } from '../view.ts';
import { webRows } from '../extras.ts';
import { storedFrame, usageFrames, type Frame } from '../frames.ts';
import { planState } from '../planstate.ts';
import { savedLine } from '../planview.ts';
import { SPINNER, Screen } from '../screen.ts';
import { tryOpenDefaultStore, type Store } from '../store.ts';
import { PALETTE } from '../theme.ts';
import { refresh } from '../update.ts';

/** A frame ready to print, with only its status left to fill in. */
function tableOf(frame: Frame, store: Store | null): (status: string) => string[] {
  const now = Date.now();
  const { raw, picture } = frame;
  const extras = webRows(frame, now);
  const plans = store && planState(store, picture, now);
  const plan: string[] = [];
  if (plans?.saved) {
    const { note } = plans.saved;
    plan.push(`  ${PALETTE.label('Plan')}  ${savedLine(plans.saved, plans)}${note ? PALETTE.detail(`  (${note})`) : ''}`);
  }
  return status => [...usageLines(raw, { extras, picture, status, now }), ...plan];
}

/** Prints the limits as a table: the stored state first on a terminal, then the refreshed one. */
export async function runShow(): Promise<void> {
  const screen = new Screen();
  const store = tryOpenDefaultStore();
  let spinning: ReturnType<typeof setInterval> | undefined;
  try {
    screen.wait();
    const stored = store && storedFrame(store, Date.now());
    for await (const frame of usageFrames(store, stored, () => refresh(store))) {
      clearInterval(spinning);
      const table = tableOf(frame, store);
      if (frame.final) {
        screen.final(table(frame.status));
        continue;
      }
      let tick = 0;
      const spin = () => screen.preview(table(SPINNER.frames[tick++ % SPINNER.frames.length]));
      spin();
      spinning = setInterval(spin, SPINNER.interval);
    }
  } catch (error) {
    clearInterval(spinning);
    screen.fail(errorLines(error instanceof Error ? error.message : 'unknown error').join('\n'));
    process.exitCode = 1;
  } finally {
    clearInterval(spinning);
    store?.close();
  }
}
