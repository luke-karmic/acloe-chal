import { createHash, timingSafeEqual } from 'node:crypto';

import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type pg from 'pg';

import { openReviewItems, resolveItem } from '@/application/review';
import type { ReviewRow } from '@/infrastructure/webhook.repo';

const REASONS: Record<string, string> = {
  amount_mismatch: 'Wrong amount paid',
  unknown_order: 'Payment for an order we do not have',
  second_payment: 'Possible double charge',
  refund: 'Refund (to handle by hand)',
};

function digest(text: string): Buffer {
  return createHash('sha256').update(text).digest();
}

/** Bearer token, or a browser's Basic prompt with the token as the password. */
function isAllowed(request: FastifyRequest, token: string): boolean {
  const header = request.headers.authorization ?? '';
  let supplied = '';
  if (header.startsWith('Bearer ')) supplied = header.slice(7);
  else if (header.startsWith('Basic ')) {
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    supplied = decoded.slice(decoded.indexOf(':') + 1);
  }
  return timingSafeEqual(digest(supplied), digest(token));
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function page(rows: Array<ReviewRow>): string {
  const body = rows.length
    ? rows
        .map(
          (r) => `<tr>
  <td>${escapeHtml(r.createdAt.toISOString().replace('T', ' ').slice(0, 16))}</td>
  <td><strong>${escapeHtml(REASONS[r.reason] ?? r.reason)}</strong></td>
  <td>${escapeHtml(r.detail)}</td>
  <td>${escapeHtml(r.customerName ?? '')}</td>
  <td><code>${escapeHtml(r.orderId ?? '')}</code></td>
  <td><form method="post" action="/review/${escapeHtml(r.id)}/resolve"><button>Done</button></form></td>
</tr>`,
        )
        .join('\n')
    : '<tr><td colspan="6">Nothing to check. All payments matched.</td></tr>';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kerbwise: payments to check</title>
<style>body{font:16px system-ui,sans-serif;margin:2rem;color:#222}table{border-collapse:collapse;width:100%}
th,td{text-align:left;padding:.5rem .75rem;border-bottom:1px solid #ddd;vertical-align:top}th{background:#f4f4f4}code{font-size:.8em}</style>
</head><body>
<h1>Payments to check</h1>
<p>${rows.length} to look at, newest first. Nothing here changes an order: you decide. Press Done once you have dealt with one, and it leaves the list.</p>
<table><thead><tr><th>When (UTC)</th><th>What</th><th>Details</th><th>Customer</th><th>Order</th><th>Checked?</th></tr></thead>
<tbody>
${body}
</tbody></table></body></html>`;
}

export const adminRoutes: FastifyPluginAsync<{
  pool: pg.Pool;
  adminToken: string;
}> = (app, { pool, adminToken }) => {
  app.get<{ Querystring: { format?: string } }>(
    '/review',
    async (request, reply) => {
      if (!isAllowed(request, adminToken)) {
        return reply
          .status(401)
          .header('www-authenticate', 'Basic realm="Kerbwise review"')
          .send({ error: 'sign in' });
      }
      const rows = await openReviewItems(pool);
      if (request.query.format === 'json') return rows;
      return reply.type('text/html; charset=utf-8').send(page(rows));
    },
  );

  app.post<{ Params: { id: string } }>(
    '/review/:id/resolve',
    async (request, reply) => {
      if (!isAllowed(request, adminToken)) {
        return reply
          .status(401)
          .header('www-authenticate', 'Basic realm="Kerbwise review"')
          .send({ error: 'sign in' });
      }
      // A browser sends saved sign-in details with any form on any site.
      // Refuse a form that came from somewhere else.
      const origin = request.headers.origin;
      if (
        origin !== undefined &&
        new URL(origin).host !== request.headers.host
      ) {
        return reply.status(403).send({ error: 'wrong origin' });
      }
      if (!/^\d{1,18}$/.test(request.params.id)) {
        return reply.status(404).send({ error: 'not found' });
      }
      if (!(await resolveItem(pool, request.params.id))) {
        return reply.status(404).send({ error: 'not found, or already done' });
      }
      return reply.redirect('/review', 303);
    },
  );
  return Promise.resolve();
};
