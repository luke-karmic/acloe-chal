import { getConfig } from '@/config/env.server';
import { createPool } from '@/infrastructure/db';
import { buildApp } from '@/server/app';

const config = getConfig();
const pool = createPool(config.databaseUrl);
const app = buildApp(config, pool);

const stop = (): void => {
  void app.close().then(() => pool.end());
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

await app.listen({ port: config.port, host: '0.0.0.0' });
