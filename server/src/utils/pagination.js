/**
 * Pagination helpers. Contract: ?page&limit (limit default 20, max 50)
 * → { items, page, limit, total, hasMore }
 */
function parsePagination(query) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(query.limit, 10) || 20));
  return { page, limit, offset: (page - 1) * limit };
}

function pageResponse(items, total, { page, limit }) {
  return { items, page, limit, total, hasMore: page * limit < total };
}

module.exports = { parsePagination, pageResponse };
