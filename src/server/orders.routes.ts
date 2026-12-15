import type { FastifyPluginAsync } from 'fastify';
import type pg from 'pg';

import { createOrder, getOrder } from '@/application/orders';

const MAX_KEY_LENGTH = 200;

export const orderRoutes: FastifyPluginAsync<{ pool: pg.Pool }> = (
  app,
  { pool },
) => {
  app.post('/orders', async (request, reply) => {
    const header = request.headers['idempotency-key'];
    const key = typeof header === 'string' ? header.trim() : undefined;
    if (key !== undefined && (key === '' || key.length > MAX_KEY_LENGTH)) {
      return reply
        .status(400)
        .send({ error: 'Idempotency-Key must be 1 to 200 characters' });
    }
    const result = await createOrder(pool, request.body, key);
    switch (result.kind) {
      case 'invalid':
        return reply
          .status(422)
          .send({ error: 'invalid order', problems: result.problems });
      case 'key_reused':
        return reply.status(422).send({
          error: 'That Idempotency-Key was already used for a different order',
        });
      case 'created':
        return reply.status(201).send(result.order);
    }
  });

  app.get<{ Params: { id: string } }>('/orders/:id', async (request, reply) => {
    const order = await getOrder(pool, request.params.id);
    if (!order) return reply.status(404).send({ error: 'order not found' });
    return order;
  });

  return Promise.resolve();
};
