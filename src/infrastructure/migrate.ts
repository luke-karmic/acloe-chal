import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type pg from 'pg';

const dir = join(import.meta.dirname, '..', '..', 'migrations');

/**
 * Applies migrations/*.sql in name order, once each, each in its own
 * transaction. Returns the names it applied this time.
 */
export async function migrate(client: pg.Client): Promise<Array<string>> {
  await client.query(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
  );
  const done = new Set(
    (
      await client.query<{ name: string }>('SELECT name FROM schema_migrations')
    ).rows.map((r) => r.name),
  );
  const applied: Array<string> = [];
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    if (done.has(file)) continue;
    await client.query('BEGIN');
    try {
      await client.query(await readFile(join(dir, file), 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [
        file,
      ]);
      await client.query('COMMIT');
      applied.push(file);
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    }
  }
  return applied;
}
