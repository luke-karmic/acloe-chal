import pg from 'pg';

export type Queryable = Pick<pg.Pool, 'query'>;

export function createPool(databaseUrl: string): pg.Pool {
  // Brindlepay gives us 5 seconds. A stuck database must turn into a fast 500
  // (which Brindlepay retries) rather than a silent timeout on their side.
  return new pg.Pool({
    connectionString: databaseUrl,
    max: 10,
    connectionTimeoutMillis: 3000,
    statement_timeout: 4000,
  });
}

/** One transaction on one connection; rolled back on any error. */
export async function withTransaction<T>(
  pool: pg.Pool,
  work: (tx: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}
