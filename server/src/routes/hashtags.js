// Hashtags — re-exported so the core app.js auto-loader (one router file
// per /api/<name> mount) serves GET /hashtags/:tag at /api/hashtags/:tag.
// The handler lives in routes/search.js (which also serves it at
// /api/search/hashtags/:tag); this file provides the contract path.
'use strict';

const express = require('express');
const { asyncHandler, requireAuth } = require('../services/_shims');
const { hashtagHandler } = require('./search');

const router = express.Router();
router.use(requireAuth);
router.get('/:tag', asyncHandler(hashtagHandler));

module.exports = router;
module.exports.router = router;
