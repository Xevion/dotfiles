import { importArchives, importLocalReadings, ingestTranscripts } from '../sources.ts';
import { defaultStorePath, openStore } from '../store.ts';

/** Backfill: every transcript Claude Code still has on disk, then every archive of older ones. */
export async function runIngest(): Promise<void> {
  const store = openStore(defaultStorePath());
  try {
    const { files, messages } = ingestTranscripts(store, 0);
    console.log(`${messages} new messages from ${files} transcripts`);

    const archived = await importArchives(store, (path, stored) => console.log(`${stored} new messages from ${path}`));
    console.log(`${archived.stored} new messages from ${archived.archives} archives -> ${defaultStorePath()}`);
    importLocalReadings(store);
  } finally {
    store.close();
  }
}
