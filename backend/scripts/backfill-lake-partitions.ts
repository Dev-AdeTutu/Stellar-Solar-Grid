/**
 * Backfill the lake_partitions registry from partitions already on disk.
 *
 * Usage: npx tsx scripts/backfill-lake-partitions.ts
 * Honours LAKE_ROOT and the usage-events DB configuration.
 */
import { dataLake } from "../src/lake/dataLake.js";
import { initUsageEventStore } from "../src/lib/usageEvents.js";

const db = initUsageEventStore();
const registered = dataLake.backfillPartitions(db);
const rows = registered.reduce((n, p) => n + p.row_count, 0);
console.log(`Registered ${registered.length} partitions (${rows} rows) from ${dataLake.root}`);
