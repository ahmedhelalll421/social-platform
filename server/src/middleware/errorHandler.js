/**
 * Error handling.
 * All API errors use: { "error": { "code": "string", "message": "string" } }
 */

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const badRequest = (message = 'Bad request', code = 'BAD_REQUEST') =>
  new ApiError(400, code, message);
const unauthorized = (message = 'Unauthorized', code = 'UNAUTHORIZED') =>
  new ApiError(401, code, message);
const forbidden = (message = 'Forbidden', code = 'FORBIDDEN') =>
  new ApiError(403, code, message);
const notFound = (message = 'Not found', code = 'NOT_FOUND') =>
  new ApiError(404, code, message);
const conflict = (message = 'Conflict', code = 'CONFLICT') =>
  new ApiError(409, code, message);
const unprocessable = (message = 'Unprocessable', code = 'UNPROCESSABLE') =>
  new ApiError(422, code, message);

/** Express error-handling middleware — must be registered last. */
function errorHandler(err, req, res, _next) {
  if (err instanceof ApiError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message } });
  }
  // Prisma errors → contract error shape.
  // P2002 unique-constraint violation (e.g. duplicate username/email/follow)
  // is a 409, matching the old SQLite UNIQUE handling.
  if (err && err.code === 'P2002') {
    // Name the conflicting field when Prisma tells us (register race:
    // two signups with the same email/username at the same moment).
    const target = err.meta && err.meta.target ? String(err.meta.target) : '';
    if (target.includes('email')) {
      return res.status(409).json({ error: { code: 'EMAIL_TAKEN', message: 'Email is already registered' } });
    }
    if (target.includes('username')) {
      return res.status(409).json({ error: { code: 'USERNAME_TAKEN', message: 'Username is already taken' } });
    }
    return res.status(409).json({ error: { code: 'CONFLICT', message: 'A record with these values already exists' } });
  }
  // P2025: the record a Prisma update/delete targeted does not exist.
  if (err && err.code === 'P2025') {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Record not found' } });
  }
  // P2003: foreign-key violation (e.g. referencing a deleted row).
  if (err && err.code === 'P2003') {
    return res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Referenced record does not exist' } });
  }
  // Multer upload errors
  if (err && (err.name === 'MulterError' || err.code === 'LIMIT_FILE_SIZE')) {
    return res.status(400).json({
      error: { code: 'UPLOAD_ERROR', message: err.message || 'File upload failed' },
    });
  }
  console.error('[error]', err);
  const status = err.status || 500;
  return res.status(status).json({
    error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
  });
}

/** 404 for unknown /api routes. */
function notFoundHandler(req, res) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
}

module.exports = {
  ApiError,
  badRequest,
  unauthorized,
  forbidden,
  notFound,
  conflict,
  unprocessable,
  errorHandler,
  notFoundHandler,
};
