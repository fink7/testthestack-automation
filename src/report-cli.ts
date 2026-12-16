// npm run report              → writes today's report (or shows the stored one), prints the summary
// npm run report -- --force   → writes it again even if today's exists
// npm run report -- --no-save → does not save the Markdown in the website repository
// npm run report -- --tool affiliate_clicks '{"days":7}' → runs one tool and prints its JSON (no model call)
import { openDb } from './db.ts';
import { GitHub } from './github.ts';
import { runTool } from './report/tools.ts';
import { toolDeps, weeklyReport } from './report/weekly-report.ts';

const args = process.argv.slice(2);
const toolAt = args.indexOf('--tool');
if (toolAt >= 0) {
  const deps = await toolDeps();
  const r = await runTool(deps, args[toolAt + 1] ?? '', JSON.parse(args[toolAt + 2] ?? '{}'));
  console.log(JSON.stringify(r, null, 2));
  await deps.close();
} else {
  const db = await openDb();
  const saver = !args.includes('--no-save') && process.env.GITHUB_TOKEN ? GitHub.fromEnv() : null;
  const r = await weeklyReport(db, saver, { force: args.includes('--force') });
  console.log(JSON.stringify({ ...r, summary: undefined }, null, 2));
  console.log(`\n${r.summary}`);
  await db.end();
}
