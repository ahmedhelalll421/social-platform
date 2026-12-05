// Comments router — re-exported so the core app.js auto-loader
// (one router file per /api/<name> mount) serves the contract paths
// PATCH/DELETE /comments/:id and POST /comments/:id/like at /api/comments.
// The comment handlers live in routes/posts.js (which also keeps them
// mounted at the legacy /api/posts/comments/:id path).
'use strict';

module.exports = require('./posts').commentsRouter;
