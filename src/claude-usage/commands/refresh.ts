import { tryOpenDefaultStore } from '../store.ts';
import { refresh } from '../update.ts';

/** Brings the log up to date and prints what was found, for the overlay that started it. */
export async function runRefresh(): Promise<void> {
  const store = tryOpenDefaultStore();
  try {
    process.stdout.write(JSON.stringify(await refresh(store)));
  } finally {
    store?.close();
  }
}
