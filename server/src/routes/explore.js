// Explore — re-exported so the core app.js auto-loader (one router file
// per /api/<name> mount) serves GET /explore at /api/explore.
// The handler lives in routes/search.js (which also serves it at
// /api/search/explore); this file provides the contract path.
'use strict';

const express = require('express');
const { asyncHandler, requireAuth } = require('../services/_shims');
const { exploreHandler } = require('./search');

const router = express.Router();
router.use(requireAuth);
router.get('/', asyncHandler(exploreHandler));

module.exports = router;
module.exports.router = router;
