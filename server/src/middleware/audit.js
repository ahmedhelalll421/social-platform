const prisma = require('../db/prisma');

/**
 * Appends a row to audit_logs. Never throws (audit must not break
 * requests). Fire-and-forget: callers do not await it, and the insert
 * completing a few ms after the response is acceptable for an audit trail.
 */
function writeAudit(userId, action, details, ip) {
  prisma.auditLog
    .create({
      data: {
        user_id: userId || null,
        action,
        details: typeof details === 'string' ? details : JSON.stringify(details || {}),
        ip: ip || null,
      },
    })
    .catch((err) => {
      console.error('[audit] failed:', err.message);
    });
}

/** Express middleware that audits a named action after the handler runs. */
function audit(action) {
  return (req, res, next) => {
    res.on('finish', () => {
      if (res.statusCode < 400) {
        writeAudit(req.userId || null, action, { method: req.method, path: req.path }, req.ip);
      }
    });
    next();
  };
}

module.exports = { writeAudit, audit };
