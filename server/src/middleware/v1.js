'use strict';
/**
 * Public developer API — /api/v1/* (Facebook-Graph-style).
 *
 * Auth: `Authorization: Bearer sk_live_...` (API key) or an OAuth access
 * token from POST /api/v1/oauth/token. `X-Api-Key: sk_live_...` also works.
 * The key acts as its owner, limited by the app's scopes — checked here,
 * before dispatch, on every endpoint.
 *
 * Implementation: each v1 route maps to an existing internal route; after
 * auth + scope + rate-limit checks we rewrite req.url and let the normal
 * routers handle it (single source of truth for business logic), wrapping
 * the JSON response in a consistent envelope:
 *   { data: ... }  or  { data: [...], paging: { total, limit, cursors } }
 * Errors keep { error: { code, message } }.
 */
const prisma = require('../db/prisma');
const dev = require('../services/developerApi');
const { writeAudit } = require('./audit');

// [method, v1 pattern, scope, internal path template, description]
const ROUTES = [
  // profile & users
  ['GET', 'me', 'read_profile', '/api/users/me', 'Get the key owner profile'],
  ['PATCH', 'me', 'read_profile', '/api/users/me', 'Update the key owner profile'],
  ['GET', 'me/settings', 'read_profile', '/api/users/me/settings', 'Get account settings'],
  ['PATCH', 'me/settings', 'read_profile', '/api/users/me/settings', 'Update account settings'],
  ['GET', 'me/saved', 'reactions', '/api/users/me/saved', 'Saved posts'],
  ['GET', 'me/liked', 'reactions', '/api/users/me/liked', 'Liked posts'],
  ['GET', 'users/:id', 'read_profile', '/api/users/:username', 'Get a user profile by id or username'],
  ['GET', 'users/:id/posts', 'read_profile', '/api/users/:id/posts', 'List a user posts'],
  ['GET', 'users/:id/followers', 'read_profile', '/api/users/:id/followers', 'List followers'],
  ['GET', 'users/:id/following', 'read_profile', '/api/users/:id/following', 'List following'],
  ['POST', 'users/:id/follow', 'follows', '/api/users/:id/follow', 'Follow a user'],
  ['DELETE', 'users/:id/follow', 'follows', '/api/users/:id/follow', 'Unfollow a user'],
  ['GET', 'me/follow-requests', 'follows', '/api/users/me/follow-requests', 'Pending follow requests'],
  ['POST', 'me/follow-requests/:id/accept', 'follows', '/api/users/me/follow-requests/:id/accept', 'Accept a follow request'],
  ['POST', 'me/follow-requests/:id/reject', 'follows', '/api/users/me/follow-requests/:id/reject', 'Reject a follow request'],
  ['GET', 'users/search', 'read_profile', '/api/users/search', 'Search users'],
  // feed & posts
  ['GET', 'feed', 'read_feed', '/api/posts/feed', 'Home feed'],
  ['GET', 'explore', 'read_feed', '/api/search/explore', 'Explore content'],
  ['GET', 'search', 'read_feed', '/api/search', 'Search users, posts, groups, hashtags'],
  ['GET', 'search/trending', 'read_feed', '/api/search/trending', 'Trending searches/hashtags'],
  ['GET', 'hashtags/:tag', 'read_feed', '/api/search/hashtags/:tag', 'Posts by hashtag'],
  ['POST', 'posts', 'publish_posts', '/api/posts', 'Create a post (JSON or multipart with media files)'],
  ['GET', 'posts/:id', 'read_feed', '/api/posts/:id', 'Get a post'],
  ['PATCH', 'posts/:id', 'publish_posts', '/api/posts/:id', 'Edit own post'],
  ['DELETE', 'posts/:id', 'publish_posts', '/api/posts/:id', 'Delete own post'],
  ['POST', 'posts/:id/like', 'reactions', '/api/posts/:id/like', 'Like a post'],
  ['DELETE', 'posts/:id/like', 'reactions', '/api/posts/:id/like', 'Unlike a post'],
  ['POST', 'posts/:id/react', 'reactions', '/api/posts/:id/react', 'React to a post {type}'],
  ['DELETE', 'posts/:id/react', 'reactions', '/api/posts/:id/react', 'Remove reaction'],
  ['POST', 'posts/:id/share', 'reactions', '/api/posts/:id/share', 'Share/repost a post'],
  ['DELETE', 'posts/:id/repost', 'reactions', '/api/posts/:id/repost', 'Undo repost'],
  ['POST', 'posts/:id/save', 'reactions', '/api/posts/:id/save', 'Save a post'],
  ['DELETE', 'posts/:id/save', 'reactions', '/api/posts/:id/save', 'Unsave a post'],
  ['POST', 'posts/:id/hide', 'reactions', '/api/posts/:id/hide', 'Hide a post (not interested)'],
  // comments
  ['GET', 'posts/:id/comments', 'comments', '/api/posts/:id/comments', 'List comments'],
  ['POST', 'posts/:id/comments', 'comments', '/api/posts/:id/comments', 'Comment {body, parent_id?}'],
  ['PATCH', 'comments/:id', 'comments', '/api/comments/:id', 'Edit own comment'],
  ['DELETE', 'comments/:id', 'comments', '/api/comments/:id', 'Delete own comment'],
  ['POST', 'comments/:id/like', 'comments', '/api/comments/:id/like', 'Like a comment'],
  // reels & sounds
  ['GET', 'reels', 'read_feed', '/api/videos/foryou', 'For You reels (personalized)'],
  ['GET', 'reels/following', 'read_feed', '/api/videos/following', 'Reels from followed users'],
  ['GET', 'reels/trending', 'read_feed', '/api/videos/trending', 'Trending reels'],
  ['POST', 'reels', 'publish_reels', '/api/posts', 'Publish a reel (multipart media=video, sound_id, edit_meta)'],
  ['GET', 'reels/:id', 'read_feed', '/api/posts/:id', 'Get a reel'],
  ['POST', 'reels/watch-events', 'read_feed', '/api/videos/watch-events', 'Report watch events (algorithm signals)'],
  ['GET', 'sounds/trending', 'sounds', '/api/sounds/trending', 'Trending sounds'],
  ['GET', 'sounds/search', 'sounds', '/api/sounds/search', 'Search sounds'],
  ['GET', 'sounds/categories', 'sounds', '/api/sounds/categories', 'Sound categories'],
  ['GET', 'sounds/favorites', 'sounds', '/api/sounds/favorites', 'Favorite sounds'],
  ['GET', 'sounds/:id', 'sounds', '/api/sounds/:id', 'Sound page data + videos using it'],
  ['POST', 'sounds/:id/favorite', 'sounds', '/api/sounds/:id/favorite', 'Favorite a sound'],
  ['DELETE', 'sounds/:id/favorite', 'sounds', '/api/sounds/:id/favorite', 'Unfavorite a sound'],
  // stories
  ['GET', 'stories/feed', 'stories', '/api/stories/feed', 'Stories tray/feed'],
  ['POST', 'stories', 'stories', '/api/stories', 'Publish a story (multipart media)'],
  ['GET', 'stories/:id', 'stories', '/api/stories/:id', 'Get a story'],
  ['DELETE', 'stories/:id', 'stories', '/api/stories/:id', 'Delete own story'],
  ['POST', 'stories/:id/view', 'stories', '/api/stories/:id/view', 'Mark story viewed'],
  ['POST', 'stories/:id/react', 'stories', '/api/stories/:id/react', 'React to a story'],
  ['POST', 'stories/:id/reply', 'stories', '/api/stories/:id/reply', 'Reply to a story'],
  ['GET', 'stories/:id/viewers', 'stories', '/api/stories/:id/viewers', 'Story viewers (owner)'],
  // groups
  ['GET', 'groups', 'groups', '/api/groups', 'List/discover groups'],
  ['POST', 'groups', 'groups', '/api/groups', 'Create a group'],
  ['GET', 'groups/:id', 'groups', '/api/groups/:id', 'Get a group'],
  ['PATCH', 'groups/:id', 'groups', '/api/groups/:id', 'Update own group'],
  ['DELETE', 'groups/:id', 'groups', '/api/groups/:id', 'Delete own group'],
  ['POST', 'groups/:id/join', 'groups', '/api/groups/:id/join', 'Join a group'],
  ['POST', 'groups/:id/leave', 'groups', '/api/groups/:id/leave', 'Leave a group'],
  ['GET', 'groups/:id/members', 'groups', '/api/groups/:id/members', 'Group members'],
  ['GET', 'groups/:id/posts', 'groups', '/api/groups/:id/posts', 'Group posts'],
  ['POST', 'groups/:id/posts', 'groups', '/api/groups/:id/posts', 'Post in a group'],
  // notifications
  ['GET', 'notifications', 'notifications', '/api/notifications', 'List notifications'],
  ['GET', 'notifications/unread-count', 'notifications', '/api/notifications/unread-count', 'Unread count'],
  ['POST', 'notifications/:id/read', 'notifications', '/api/notifications/:id/read', 'Mark one read'],
  ['POST', 'notifications/read-all', 'notifications', '/api/notifications/read-all', 'Mark all read'],
  // messages (sensitive scope)
  ['GET', 'conversations', 'messages', '/api/conversations', 'List conversations'],
  ['POST', 'conversations', 'messages', '/api/conversations', 'Start/open a conversation'],
  ['GET', 'conversations/:id/messages', 'messages', '/api/conversations/:id/messages', 'Read messages'],
  ['POST', 'conversations/:id/messages', 'messages', '/api/conversations/:id/messages', 'Send a message'],
  ['POST', 'conversations/:id/read', 'messages', '/api/conversations/:id/read', 'Mark conversation read'],
  ['GET', 'calls/history', 'messages', '/api/calls/history', 'Call history'],
  // media & gifs
  ['GET', 'gifs/trending', 'read_feed', '/api/gifs/trending', 'Trending GIFs'],
  ['GET', 'gifs/search', 'read_feed', '/api/gifs/search', 'Search GIFs'],
  // reports & verification (user-level)
  ['GET', 'reports/categories', 'reports', '/api/reports/categories', 'Report categories'],
  ['POST', 'reports', 'reports', '/api/reports', 'Report content'],
  ['GET', 'reports/mine', 'reports', '/api/reports/mine', 'My reports'],
  ['GET', 'verification', 'verification', '/api/verification', 'My verification status'],
  ['POST', 'verification/request', 'verification', '/api/verification/request', 'Request verified badge'],
  ['POST', 'verification/trial', 'verification', '/api/verification/trial', 'Start free-week trial'],
  // admin
  ['GET', 'admin/overview', 'admin_insights', '/api/admin/overview', 'ADMIN dashboard overview'],
  ['GET', 'admin/stats', 'admin_insights', '/api/admin/stats', 'ADMIN platform stats'],
  ['GET', 'admin/audience', 'admin_insights', '/api/admin/audience', 'ADMIN audience segments'],
  ['GET', 'admin/users/:id/insights', 'admin_insights', '/api/admin/users/:id/insights', 'ADMIN per-user interest insights'],
  ['GET', 'admin/users', 'admin_moderation', '/api/admin/users', 'ADMIN list users'],
  ['POST', 'admin/users/:id/suspend', 'admin_moderation', '/api/admin/users/:id/suspend', 'ADMIN suspend user'],
  ['POST', 'admin/users/:id/unsuspend', 'admin_moderation', '/api/admin/users/:id/unsuspend', 'ADMIN unsuspend user'],
  ['POST', 'admin/users/:id/ban', 'admin_moderation', '/api/admin/users/:id/ban', 'ADMIN ban user'],
  ['POST', 'admin/users/:id/restore', 'admin_moderation', '/api/admin/users/:id/restore', 'ADMIN restore user'],
  ['POST', 'admin/users/:id/verify', 'admin_verification', '/api/admin/users/:id/verify', 'ADMIN toggle badge'],
  ['GET', 'admin/reports', 'admin_moderation', '/api/admin/reports', 'ADMIN reports queue'],
  ['GET', 'admin/reports/grouped', 'admin_moderation', '/api/admin/reports/grouped', 'ADMIN grouped reports'],
  ['POST', 'admin/reports/action', 'admin_moderation', '/api/admin/reports/action', 'ADMIN act on reports'],
  ['POST', 'admin/reports/:id/review', 'admin_moderation', '/api/admin/reports/:id/review', 'ADMIN review a report'],
  ['GET', 'admin/verification/requests', 'admin_verification', '/api/verification/admin/requests', 'ADMIN verification requests'],
  ['POST', 'admin/verification/requests/:id/approve', 'admin_verification', '/api/verification/admin/requests/:id/approve', 'ADMIN approve verification'],
  ['POST', 'admin/verification/requests/:id/reject', 'admin_verification', '/api/verification/admin/requests/:id/reject', 'ADMIN reject verification'],
  ['POST', 'admin/verification/users/:id/grant', 'admin_verification', '/api/verification/admin/users/:id/grant', 'ADMIN grant badge'],
  ['POST', 'admin/verification/users/:id/revoke', 'admin_verification', '/api/verification/admin/users/:id/revoke', 'ADMIN revoke badge'],
];

function compile(pattern) {
  const names = [];
  const re = new RegExp('^' + pattern.split('/').map((seg) => {
    if (seg.startsWith(':')) { names.push(seg.slice(1)); return '([^/]+)'; }
    return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('/') + '$');
  return { re, names };
}
const COMPILED = ROUTES.map(([method, pattern, scope, internal, description]) => ({
  method, pattern, scope, internal, description, ...compile(pattern),
}));

function matchRoute(method, path) {
  for (const r of COMPILED) {
    if (r.method !== method) continue;
    const m = r.re.exec(path);
    if (m) {
      const params = {};
      r.names.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]); });
      return { route: r, params };
    }
  }
  return null;
}

function pickFields(obj, fields) {
  if (!fields || !obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const out = {};
  for (const f of fields) if (f in obj) out[f] = obj[f];
  return out;
}

function wrapEnvelope(req, res) {
  const origJson = res.json.bind(res);
  res.json = (body) => {
    if (body && typeof body === 'object' && !body.error) {
      const fields = req._v1Fields;
      if (Array.isArray(body.items) && typeof body.total === 'number') {
        const limit = body.limit || body.items.length || 20;
        const page = body.page || 1;
        const hasMore = body.hasMore ?? (page * limit < body.total);
        body = {
          data: fields ? body.items.map((i) => pickFields(i, fields)) : body.items,
          paging: {
            total: body.total, limit, page,
            cursors: hasMore
              ? { after: Buffer.from(JSON.stringify({ page: page + 1 })).toString('base64url') }
              : {},
          },
        };
      } else if (Array.isArray(body)) {
        body = { data: fields ? body.map((i) => pickFields(i, fields)) : body };
      } else if (!('data' in body)) {
        body = { data: pickFields(body, fields) };
      }
    }
    return origJson(body);
  };
}

function sendError(res, status, code, message, extra = {}) {
  return res.status(status).json({ error: { code, message, ...extra } });
}

async function ownInsights(req, res) {
  const userId = req.userId;
  const [posts, followers, following, likesReceived, commentsMade] = await Promise.all([
    prisma.post.count({ where: { user_id: userId, deleted_at: null } }),
    prisma.follow.count({ where: { following_id: userId } }),
    prisma.follow.count({ where: { follower_id: userId } }),
    prisma.like.count({ where: { post: { user_id: userId } } }),
    prisma.comment.count({ where: { user_id: userId } }),
  ]);
  const watch = await prisma.reelWatchEvent.aggregate({
    where: { post: { user_id: userId } },
    _sum: { watch_seconds: true, replay_count: true },
    _count: { _all: true },
    _avg: { completion_rate: true },
  }).catch(() => null);
  res.json({
    data: {
      user_id: userId, posts, followers, following,
      likes_received: likesReceived, comments_made: commentsMade,
      reel_views: watch ? watch._count._all : 0,
      watch_minutes: watch && watch._sum.watch_seconds ? Math.round(watch._sum.watch_seconds / 60) : 0,
      replays: watch && watch._sum.replay_count ? watch._sum.replay_count : 0,
      avg_completion_rate: watch && watch._avg.completion_rate ? Number(watch._avg.completion_rate.toFixed(3)) : 0,
    },
  });
}

function openApiSpec(baseUrl) {
  const paths = {};
  for (const r of COMPILED) {
    const p = '/api/v1/' + r.pattern.replace(/:([a-zA-Z]+)/g, '{$1}');
    paths[p] = paths[p] || {};
    paths[p][r.method.toLowerCase()] = {
      summary: r.description,
      description: `${r.description}. Requires scope: ${r.scope}. Acts as the API key owner.`,
      security: [{ ApiKeyAuth: [] }, { OAuthToken: [] }],
      parameters: [
        ...r.names.map((n) => ({ name: n, in: 'path', required: true, schema: { type: 'string' } })),
        { name: 'fields', in: 'query', required: false, schema: { type: 'string' }, description: 'Comma-separated field selection' },
        { name: 'limit', in: 'query', required: false, schema: { type: 'integer', maximum: 50 } },
        { name: 'cursor', in: 'query', required: false, schema: { type: 'string' }, description: 'paging.cursors.after from previous response' },
      ],
      responses: {
        200: { description: 'OK — { data, paging? }' },
        401: { description: 'Missing/invalid/revoked API key' },
        403: { description: `Missing scope: ${r.scope}` },
        429: { description: 'Rate limit exceeded (see X-RateLimit-* headers)' },
      },
    };
  }
  paths['/api/v1/oauth/token'] = {
    post: {
      summary: 'Exchange API key for a 1-hour OAuth access token (client_credentials)',
      requestBody: { content: { 'application/json': { schema: { type: 'object', properties: {
        grant_type: { type: 'string', enum: ['client_credentials'] },
        client_id: { type: 'string', description: 'Key prefix, e.g. sk_live_ab12cd34' },
        client_secret: { type: 'string', description: 'Full API key' },
      }, required: ['grant_type', 'client_id', 'client_secret'] } } } },
      responses: { 200: { description: '{ access_token, token_type, expires_in, scope }' } },
    },
  };
  paths['/api/v1/media/upload'] = {
    post: {
      summary: 'Upload a media file (multipart field "media"), returns its URL',
      description: 'Requires scope: media_upload.',
      security: [{ ApiKeyAuth: [] }],
      responses: { 201: { description: '{ data: { url, kind, mime, size } }' } },
    },
  };
  paths['/api/v1/insights/me'] = {
    get: {
      summary: 'Own account insights',
      description: 'Requires scope: insights.',
      security: [{ ApiKeyAuth: [] }],
      responses: { 200: { description: '{ data: { posts, followers, watch_minutes, ... } }' } },
    },
  };
  return {
    openapi: '3.0.3',
    info: {
      title: 'Social Platform Developer API',
      version: '1.0.0',
      description: [
        'Facebook-Graph-style API for AI agents and integrations.',
        'Auth: Authorization: Bearer sk_live_... (create keys in Settings → Developers),',
        'or POST /api/v1/oauth/token for a 1-hour token. Keys act as their owner,',
        'limited by scopes. Responses: { data, paging? }; errors: { error: { code, message } }.',
        'Webhooks: register in Settings → Developers; payloads are signed with',
        'X-Social-Signature: sha256=HMAC_SHA256(secret, raw_body).',
        'MCP-style tools: each path below maps 1:1 to a tool named',
        'social_<method>_<path> with the listed scope as its permission.',
      ].join(' '),
    },
    servers: [{ url: baseUrl }],
    components: {
      securitySchemes: {
        ApiKeyAuth: { type: 'http', scheme: 'bearer', description: 'API key sk_live_...' },
        OAuthToken: { type: 'http', scheme: 'bearer', description: 'OAuth access token from /api/v1/oauth/token' },
      },
    },
    paths,
  };
}

/**
 * Global (unmounted-path) middleware: intercepts /api/v1/* only.
 * Mounted without a path so req.url can be rewritten for internal routers.
 */
async function v1Middleware(req, res, next) {
  if (!req.path.startsWith('/api/v1')) return next();
  const sub = req.path.slice('/api/v1'.length).replace(/^\//, '');
  try {
    // Public: OpenAPI spec.
    if (req.method === 'GET' && sub === 'openapi.json') {
      const base = `${req.protocol}://${req.get('host')}`;
      return res.json(openApiSpec(base));
    }
    if (req.method === 'GET' && (sub === '' || sub === 'docs')) {
      return res.json({
        data: {
          name: 'Social Platform Developer API', version: 'v1',
          openapi: '/api/v1/openapi.json', docs: '/developers',
          auth: 'Authorization: Bearer sk_live_... (Settings → Developers)',
          scopes: dev.SCOPES, webhook_events: dev.WEBHOOK_EVENTS,
          endpoints: COMPILED.map((r) => `${r.method} /api/v1/${r.pattern} [${r.scope}]`),
        },
      });
    }

    // OAuth token exchange.
    if (req.method === 'POST' && sub === 'oauth/token') {
      const { grant_type, client_id, client_secret } = req.body || {};
      if (grant_type !== 'client_credentials' || !client_secret) {
        return sendError(res, 400, 'INVALID_GRANT', 'grant_type=client_credentials and client_secret (full API key) are required');
      }
      if (client_id && !String(client_secret).startsWith(String(client_id))) {
        return sendError(res, 401, 'INVALID_CLIENT', 'client_id does not match the API key');
      }
      const auth = await dev.authenticateApiCredential(client_secret);
      if (!auth) return sendError(res, 401, 'INVALID_CLIENT', 'Invalid or revoked API key');
      return res.json(dev.issueOAuthToken(auth.key, auth.app, auth.owner));
    }

    // Authenticate key/token.
    const header = req.headers.authorization || '';
    const credential = header.startsWith('Bearer ')
      ? header.slice(7)
      : (req.headers['x-api-key'] || null);
    if (!credential) {
      return sendError(res, 401, 'MISSING_API_KEY', 'Provide Authorization: Bearer sk_live_... (create a key in Settings → Developers)');
    }
    const auth = await dev.authenticateApiCredential(credential);
    if (!auth) return sendError(res, 401, 'INVALID_API_KEY', 'API key is invalid, revoked, or expired');

    // Rate limit per key.
    const rl = dev.checkRateLimit(auth.key.id, auth.app.rate_limit_per_min || 120);
    res.setHeader('X-RateLimit-Limit', String(rl.limit));
    res.setHeader('X-RateLimit-Remaining', String(rl.remaining));
    res.setHeader('X-RateLimit-Reset', String(rl.reset));
    if (!rl.allowed) {
      return sendError(res, 429, 'RATE_LIMITED', 'Rate limit exceeded for this API key', { retry_after: Math.max(1, rl.reset - Math.floor(Date.now() / 1000)) });
    }

    // Usage counters + audit (fire-and-forget).
    prisma.apiKey.update({
      where: { id: auth.key.id },
      data: { usage_count: { increment: 1 }, last_used_at: new Date(), last_used_ip: req.ip || null },
    }).catch(() => {});
    if (req.method !== 'GET') {
      writeAudit(auth.owner.id, 'api.v1.request', { appId: auth.app.id, keyId: auth.key.id, method: req.method, path: `/api/v1/${sub}` }, req.ip);
    }

    req.user = auth.owner;
    req.userId = auth.owner.id;
    req.apiKeyAuth = true;
    req.apiApp = auth.app;
    req.apiScopes = auth.scopes;

    const requireScope = (scope) => {
      if (auth.scopes.includes(scope)) return true;
      sendError(res, 403, 'INSUFFICIENT_SCOPE', `This endpoint requires the "${scope}" scope. Add it to your app in Settings → Developers.`, { required_scope: scope, granted_scopes: auth.scopes });
      return false;
    };

    // Special endpoints handled here.
    if (req.method === 'GET' && sub === 'insights/me') {
      if (!requireScope('insights')) return undefined;
      return ownInsights(req, res);
    }
    if (req.method === 'POST' && sub === 'media/upload') {
      if (!requireScope('media_upload')) return undefined;
      const { upload, checkImageMagic, enforceKindLimits, persistUploads, publicUrlFor, kindOf } = require('./upload');
      return upload.single('media')(req, res, (err1) => {
        if (err1) return next(err1);
        if (!req.file) return sendError(res, 400, 'NO_FILE', 'Multipart field "media" is required');
        req.files = { media: [req.file] };
        return enforceKindLimits(req, res, (err2) => {
          if (err2) return next(err2);
          return checkImageMagic(req, res, (err3) => {
            if (err3) return next(err3);
            return persistUploads(req, res, (err4) => {
              if (err4) return next(err4);
              const f = req.file;
              return res.status(201).json({
                data: {
                  url: publicUrlFor(f),
                  kind: kindOf(f.mimetype), mime: f.mimetype, size: f.size,
                  filename: f.originalname,
                },
              });
            });
          });
        });
      });
    }

    const matched = matchRoute(req.method, sub);
    if (!matched) {
      return sendError(res, 404, 'NOT_FOUND', `No such endpoint: ${req.method} /api/v1/${sub}. See /api/v1/openapi.json`);
    }
    const { route, params } = matched;
    if (!requireScope(route.scope)) return undefined;

    // users/:id profile accepts numeric id or username.
    if (route.pattern === 'users/:id' && /^\d+$/.test(params.id)) {
      const u = await prisma.user.findUnique({ where: { id: Number(params.id) }, select: { username: true } });
      if (!u) return sendError(res, 404, 'NOT_FOUND', 'User not found');
      params.username = u.username;
    } else if (route.pattern === 'users/:id') {
      params.username = params.id;
    }

    // Query translation: fields/cursor are v1-only; internal uses page/limit.
    const query = { ...req.query };
    if (query.fields) {
      req._v1Fields = String(query.fields).split(',').map((s) => s.trim()).filter(Boolean);
      delete query.fields;
    }
    if (query.cursor) {
      try {
        const decoded = JSON.parse(Buffer.from(String(query.cursor), 'base64url').toString('utf8'));
        if (decoded.page) query.page = String(decoded.page);
      } catch { return sendError(res, 400, 'INVALID_CURSOR', 'Cursor is not valid'); }
      delete query.cursor;
    }
    const qs = new URLSearchParams(query).toString();
    let internal = route.internal;
    for (const [k, v] of Object.entries(params)) {
      internal = internal.replace(`:${k}`, encodeURIComponent(v));
    }
    req.url = internal + (qs ? `?${qs}` : '');
    req.query = query;
    wrapEnvelope(req, res);
    return next();
  } catch (err) {
    return next(err);
  }
}

module.exports = { v1Middleware, ROUTES, openApiSpec };
