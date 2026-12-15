import pg from 'pg';

import { getConfig } from '@/config/env.server';
import { migrate } from '@/infrastructure/migrate';

const client = new pg.Client({ connectionString: getConfig().databaseUrl });
await client.connect();
try {
  for (const file of await migrate(client)) console.log(`applied ${file}`);
  console.log('migrations up to date');
} finally {
  await client.end();
}
