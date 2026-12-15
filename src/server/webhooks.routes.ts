import type { FastifyPluginAsync } from 'fastify';
import type pg from 'pg';

import { handleWebhook } from '@/application/payment-webhook';

export const webhookRoutes: FastifyPluginAsync<{
  pool: pg.Pool;
  secret: string;
}> = (app, { pool, secret }) => {
  // The signature is over the exact bytes Brindlepay sent. Whitespace and key
  // order must survive, so in this plugin every body is kept raw and nothing is
  // parsed until the signature has been checked.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => {
    done(null, body);
  });

  app.post('/webhooks/payments', async (request, reply) => {
    const rawBody = Buffer.isBuffer(request.body)
      ? request.body
      : Buffer.alloc(0);
    const header = request.headers['brindlepay-signature'];
    const result = await handleWebhook(pool, {
      secret,
      signatureHeader: typeof header === 'string' ? header : undefined,
      rawBody,
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    if (result.status === 200) {
      request.log.info({ outcome: result.outcome }, 'webhook handled');
      return reply
        .status(200)
        .send({ received: true, outcome: result.outcome });
    }
    request.log.warn({ problem: result.problem }, 'webhook refused');
    return reply.status(result.status).send({ error: result.problem });
  });

  return Promise.resolve();
};
