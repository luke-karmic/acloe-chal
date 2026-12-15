import type pg from 'pg';

import {
  listOpenReviewItems,
  resolveReviewItem,
} from '@/infrastructure/webhook.repo';
import type { ReviewRow } from '@/infrastructure/webhook.repo';

export async function openReviewItems(
  pool: pg.Pool,
): Promise<Array<ReviewRow>> {
  return listOpenReviewItems(pool, 200);
}

export async function resolveItem(pool: pg.Pool, id: string): Promise<boolean> {
  return resolveReviewItem(pool, id);
}
