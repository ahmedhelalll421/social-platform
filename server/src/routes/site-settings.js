'use strict';
// GET /api/site-settings — public subset (site name, banner, maintenance,
// registration state) so the client can render before login.
const express = require('express');
const { asyncHandler } = require('../services/_shims');
const { getSiteSettings, publicSettings } = require('../services/siteSettings');

const router = express.Router();
router.get('/', asyncHandler(async (_req, res) => {
  return res.json(publicSettings(await getSiteSettings()));
}));
module.exports = router;
