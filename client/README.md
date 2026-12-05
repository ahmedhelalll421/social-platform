# Social Platform — Client

Vite + React 19 + TypeScript + Tailwind CSS v4 + react-router-dom + socket.io-client.

## Run

```bash
npm install
npm run dev      # http://localhost:5173 (proxies /api, /uploads, /socket.io to http://localhost:4000)
npm run build    # tsc + vite build
npm run preview  # serve the production build
```

Copy `.env.example` to `.env` to override `VITE_API_URL` (default `http://localhost:4000`).

## Structure

- `src/lib/api.ts` — fetch wrapper (Bearer token, auto-refresh on 401 via POST /api/auth/refresh, contract error shape) + typed helpers for every endpoint group in `../API_CONTRACT.md`
- `src/lib/socket.ts` — socket.io-client wrapper (JWT handshake auth, reconnect, typed emit/listen)
- `src/lib/types.ts` — shared TypeScript types
- `src/context/` — AuthContext (login/register/logout, protected guard), ToastContext, ThemeContext (dark mode)
- `src/components/` — Navbar (unread badge via socket + polling), PostCard, CommentThread, StoryViewer, VideoPlayer, GroupCard, ChatWindow, NotificationItem, ui.tsx (Avatar, Modal, Spinner, Empty/Error states)
- `src/pages/` — Home (feed + infinite scroll + composer + story tray), Reels (For You/Following/Trending, IntersectionObserver autoplay, progress, mute, like burst, comments panel), Explore, Search, PostDetail, Profile (tabs Posts/Saved/Liked, edit, followers/following lists, highlights), Groups + GroupDetail (posts/announcements/events/members/rules, admin controls), Messages (list + chat, typing, read receipts, reactions, media, pin/archive/mute, new DM/group chat), Notifications, Settings (privacy, notification prefs, 2FA, sessions, login history, data export, deactivate/delete), Create (upload preview + XHR progress + local & server drafts, story mode), Admin (stats, users suspend/ban/restore/verify, reports queue, audit logs — admin roles only), Login/Register/ForgotPassword

## Notes / not verified live

- The backend (`http://localhost:4000`) was **not running** during this build, so no page was verified against the live API. `npm run build` passes and `npm run dev` serves HTTP 200. Verify each page once the server is up (seed accounts: admin@demo.local / Admin123!, alice@demo.local / Alice123!).
- The contract has no `GET /users/:id/posts` endpoint, so the Profile "Posts" tab currently falls back to a `GET /search?q=from:<username>&type=posts` query and filters client-side — it will show empty if the server doesn't support that query syntax. Recommend the server worker add a user-posts endpoint, or confirm search semantics.
- `GET /stories/feed`, `GET /notifications/unread-count`, `GET /search/trending` and group events/rules responses are normalized to accept either a bare array or the `{items, page, limit, total, hasMore}` page shape.
- Uploads in Create use XMLHttpRequest for real progress (fetch has no upload progress API); all other calls use the fetch wrapper.
