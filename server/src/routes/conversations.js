// Conversations router — re-exported so the core app.js auto-loader
// (one router file per /api/<name> mount) serves it at /api/conversations.
// The conversation router itself lives in routes/messages.js, whose
// default export is the message-level router mounted at /api/messages.
'use strict';

module.exports = require('./messages').conversationsRouter;
