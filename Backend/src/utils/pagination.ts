import type { Request } from 'express';

export interface PaginationParams {
  page: number;
  pageSize: number;
  skip: number;
  take: number;
}

const MAX_PAGE_SIZE = 500;

export function parsePagination(req: Request): PaginationParams | undefined {
  if (req.query.page === undefined && req.query.pageSize === undefined) {
    return undefined;
  }

  const rawPage = parseInt(String(req.query.page ?? '1'), 10);
  const rawPageSize = parseInt(String(req.query.pageSize ?? '50'), 10);

  if (Number.isNaN(rawPage) || Number.isNaN(rawPageSize)) {
    return undefined;
  }

  const page = Math.max(1, rawPage);
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, rawPageSize));

  return {
    page,
    pageSize,
    skip: (page - 1) * pageSize,
    take: pageSize,
  };
}
