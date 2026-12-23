import { createLogUpdate } from 'log-update';
import ora, { spinners } from 'ora';
import { isVerbose } from './debug.ts';

export const SPINNER = spinners.dots;

/**
 * Shows the stored state at once and replaces it in place when the refresh lands. Only
 * a terminal gets the intermediate frame and the spinner; piped output is the final
 * table alone, with no control codes.
 */
export class Screen {
  private readonly live = Boolean(process.stdout.isTTY) && !isVerbose();
  private readonly log = createLogUpdate(process.stdout);
  private readonly spinner = ora({ text: 'Fetching usage data...', isSilent: !process.stderr.isTTY || isVerbose(), discardStdin: false });
  private pending = false;

  /** A frame that a later one will replace; shown only on a terminal. */
  preview(lines: string[]): void {
    if (!this.live) return;
    this.spinner.stop();
    this.log(lines.join('\n'));
    this.pending = true;
  }

  /** Spins until the first frame arrives. */
  wait(): void {
    this.spinner.start();
  }

  final(lines: string[]): void {
    this.spinner.stop();
    if (this.pending) {
      this.log(lines.join('\n'));
      this.log.done();
    } else {
      console.log(lines.join('\n'));
    }
    this.pending = false;
  }

  fail(message: string): void {
    this.spinner.stop();
    if (this.pending) this.log.done();
    this.pending = false;
    console.error(message);
  }
}
