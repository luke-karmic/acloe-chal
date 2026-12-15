import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';

import type { Config } from '@/config/env.server';
import { adminRoutes } from '@/server/admin.routes';
import { orderRoutes } from '@/server/orders.routes';
import { webhookRoutes } from '@/server/webhooks.routes';

export function buildApp(config: Config, pool: pg.Pool): FastifyInstance {
  const app = Fastify({
    logger: { level: config.logLevel },
    // Orders are tiny. A megabyte is generous and stops a flood of nonsense.
    bodyLimit: 1_048_576,
  });

  app.setErrorHandler((error, request, reply) => {
    const status =
      typeof (error as { statusCode?: unknown }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    if (status >= 500) {
      request.log.error({ err: error }, 'request failed');
      return reply.status(500).send({ error: 'internal error' });
    }
    // A client mistake (bad JSON, too large): say so, without internals.
    return reply.status(status).send({ error: 'bad request' });
  });
  app.setNotFoundHandler((_request, reply) =>
    reply.status(404).send({ error: 'not found' }),
  );

  app.get('/health', async (_request, reply) => {
    try {
      await pool.query('SELECT 1');
      return { ok: true };
    } catch {
      return reply.status(503).send({ ok: false });
    }
  });
  void app.register(orderRoutes, { pool });
  void app.register(webhookRoutes, { pool, secret: config.webhookSecret });
  void app.register(adminRoutes, { pool, adminToken: config.adminToken });
  return app;
}
