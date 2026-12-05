const { z } = require('zod');
const { badRequest } = require('./errorHandler');

/**
 * zod validation helpers. Throws ApiError(400, VALIDATION_ERROR) with the
 * first issue's message on failure.
 */
function formatIssues(error) {
  return error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
}

function validateBody(schema) {
  return (req, _res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      return next(badRequest(formatIssues(result.error), 'VALIDATION_ERROR'));
    }
    req.body = result.data;
    return next();
  };
}

function validateQuery(schema) {
  return (req, _res, next) => {
    const result = schema.safeParse(req.query);
    if (!result.success) {
      return next(badRequest(formatIssues(result.error), 'VALIDATION_ERROR'));
    }
    req.query = result.data;
    return next();
  };
}

function validateParams(schema) {
  return (req, _res, next) => {
    const result = schema.safeParse(req.params);
    if (!result.success) {
      return next(badRequest(formatIssues(result.error), 'VALIDATION_ERROR'));
    }
    req.params = result.data;
    return next();
  };
}

const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

module.exports = { z, validateBody, validateQuery, validateParams, paginationSchema };
