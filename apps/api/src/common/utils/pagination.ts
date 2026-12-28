export interface Pagination {
  page: number;
  pageSize: number;
  offset: number;
}

/** Keeps the offset well inside what Postgres accepts for OFFSET. */
const MAX_PAGE = 1_000_000;

/** Normalises untrusted page / pageSize query values into safe, bounded integers. */
export function paginate(page: unknown, pageSize: unknown, defaultSize = 20, maxSize = 100): Pagination {
  const p = Math.min(MAX_PAGE, Math.max(1, Math.floor(Number(page)) || 1));
  const size = Math.min(maxSize, Math.max(1, Math.floor(Number(pageSize)) || defaultSize));
  return { page: p, pageSize: size, offset: (p - 1) * size };
}
