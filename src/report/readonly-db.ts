// The report tools and the MCP server read the monitor's database through this pool only.
// Every transaction is read-only and short, so even a mistake in a query cannot change or lock anything.
import pg from 'pg';

export function openReadOnlyDb(url = process.env.DATABASE_URL): pg.Pool {
  if (!url) throw new Error('DATABASE_URL is not set.');
  return new pg.Pool({
    connectionString: url,
    max: 2,
    options: '-c default_transaction_read_only=on -c statement_timeout=10000',
  });
}
