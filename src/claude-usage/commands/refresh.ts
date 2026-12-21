import { refresh } from '../update.ts';
import { openDefaultStore } from './show.ts';

/** Brings the log up to date and prints what was found, for the overlay that started it. */
export async function runRefresh(): Promise<void> {
  const store = openDefaultStore();
  try {
    process.stdout.write(JSON.stringify(await refresh(store)));
  } finally {
    store?.close();
  }
}
