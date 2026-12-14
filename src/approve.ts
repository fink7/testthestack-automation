// npm run approve -- kit
// Run only after comparing the latest reading with the live page: it becomes the baseline for future comparisons.
import { approveLatest } from './approve-latest.ts';
import { openDb } from './db.ts';
import { describe } from './diff.ts';

const tool = process.argv[2];
if (!tool) throw new Error('Usage: npm run approve -- kit');
const db = await openDb();
const approved = await approveLatest(db, tool);
if (!approved.length) throw new Error(`Nothing to approve for ${tool}. Run npm run check -- ${tool} first.`);
for (const reading of approved) console.log(`approved ${tool} ${reading.key}: ${describe(reading)}`);
await db.end();
