import type pg from 'pg';

import { listOpenReviewItems } from '@/infrastructure/webhook.repo';
import type { ReviewRow } from '@/infrastructure/webhook.repo';

export async function openReviewItems(
  pool: pg.Pool,
): Promise<Array<ReviewRow>> {
  return listOpenReviewItems(pool, 200);
}
