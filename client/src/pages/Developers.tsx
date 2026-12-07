import { Link } from 'react-router-dom'

const BASE = typeof window !== 'undefined' ? window.location.origin : ''

function Code({ children }: { children: string }) {
  return (
    <pre dir="ltr" className="mt-2 overflow-x-auto rounded-xl bg-zinc-900 p-4 text-left text-xs leading-relaxed text-emerald-200">
      {children}
    </pre>
  )
}

export default function Developers() {
  return (
    <div className="mx-auto max-w-3xl space-y-4 px-3 py-4 animate-fade-in sm:px-4 sm:py-6">
      <h1 className="page-title">Developer API · وثائق المطورين</h1>
      <p className="text-sm faint">
        API على غرار Facebook Graph API لربط AI agents وتطبيقات خارجية بحسابك.
        اعمل مفتاحك من{' '}
        <Link to="/settings#developers" className="font-semibold text-brand-600 hover:underline dark:text-brand-400">
          Settings → Developers
        </Link>{' '}
        — المفتاح بيظهر مرة واحدة بس، وبيتصرف باسمك في حدود الصلاحيات (scopes) اللي تختارها.
      </p>

      <section className="card p-5">
        <h2 className="section-title">1) المصادقة · Authentication</h2>
        <Code>{`# API key (simplest)
curl ${BASE}/api/v1/me \\
  -H "Authorization: Bearer sk_live_xxxxxxxx.yyyyyyyyyyyyyyyyyyyyyyyy"

# Or exchange the key for a 1-hour OAuth token
curl -X POST ${BASE}/api/v1/oauth/token \\
  -H "Content-Type: application/json" \\
  -d '{"grant_type":"client_credentials",
       "client_id":"sk_live_xxxxxxxx",
       "client_secret":"sk_live_xxxxxxxx.yyyyyyyyyyyyyyyyyyyyyyyy"}'
# → { "access_token": "...", "token_type": "Bearer", "expires_in": 3600 }`}</Code>
        <p className="mt-2 text-sm faint">
          الردود كلها بصيغة <code dir="ltr">{'{ "data": ..., "paging": {...} }'}</code> والأخطاء{' '}
          <code dir="ltr">{'{ "error": { "code": "...", "message": "..." } }'}</code>.
          حد المعدل لكل مفتاح وبيظهر في هيدرز <code dir="ltr">X-RateLimit-*</code>.
        </p>
      </section>

      <section className="card p-5">
        <h2 className="section-title">2) أمثلة · Examples</h2>
        <Code>{`# Read feed (scope: read_feed)
curl "${BASE}/api/v1/feed?limit=10&fields=id,caption,like_count" \\
  -H "Authorization: Bearer $SOCIAL_API_KEY"

# Publish a post (scope: publish_posts)
curl -X POST ${BASE}/api/v1/posts \\
  -H "Authorization: Bearer $SOCIAL_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"caption":"Hello from my AI agent 🤖 #ai"}'

# Publish a reel with a trending sound (scope: publish_reels)
curl -X POST ${BASE}/api/v1/reels \\
  -H "Authorization: Bearer $SOCIAL_API_KEY" \\
  -F media=@clip.mp4 -F caption="My reel" -F sound_id=3

# Comment (scope: comments)
curl -X POST ${BASE}/api/v1/posts/42/comments \\
  -H "Authorization: Bearer $SOCIAL_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"body":"Great post!"}'`}</Code>
        <Code>{`# Python — connect an AI agent
import os, requests
API = "${BASE}/api/v1"
H = {"Authorization": f"Bearer {os.environ['SOCIAL_API_KEY']}"}

me = requests.get(f"{API}/me", headers=H).json()["data"]
feed = requests.get(f"{API}/feed", headers=H, params={"limit": 20}).json()["data"]
requests.post(f"{API}/posts", headers=H,
              json={"caption": "Posted by my agent"})`}</Code>
        <Code>{`// JavaScript
const API = '${BASE}/api/v1'
const headers = { Authorization: \`Bearer \${process.env.SOCIAL_API_KEY}\` }
const me = await (await fetch(\`\${API}/me\`, { headers })).json()
const reels = await (await fetch(\`\${API}/reels/trending\`, { headers })).json()`}</Code>
      </section>

      <section className="card p-5">
        <h2 className="section-title">3) كل النقاط · All endpoints</h2>
        <p className="text-sm faint">
          القائمة الكاملة بوصف كل نقطة والصلاحية المطلوبة موجودة في مواصفة OpenAPI (مناسبة لتوليد أدوات MCP للـ agents):
        </p>
        <Code>{`GET ${BASE}/api/v1/openapi.json
GET ${BASE}/api/v1          # index: scopes, webhook events, endpoints`}</Code>
        <ul className="mt-3 list-disc space-y-1 ps-5 text-sm">
          <li dir="ltr" className="text-left">Profile: GET/PATCH /me · GET /users/:id · /users/:id/posts|followers|following</li>
          <li dir="ltr" className="text-left">Feed & posts: GET /feed · POST /posts · like/react/share/save · comments</li>
          <li dir="ltr" className="text-left">Reels & sounds: GET /reels · /reels/trending · POST /reels · GET /sounds/trending · /sounds/:id</li>
          <li dir="ltr" className="text-left">Stories, groups, search, hashtags, notifications, follows</li>
          <li dir="ltr" className="text-left">Messages (sensitive scope): /conversations · /conversations/:id/messages</li>
          <li dir="ltr" className="text-left">Media: POST /media/upload (multipart) → URL</li>
          <li dir="ltr" className="text-left">Insights: GET /insights/me · Admin: /admin/overview · /admin/audience · /admin/reports · /admin/verification/*</li>
        </ul>
        <p className="mt-2 text-sm faint">
          التصفح: <code dir="ltr">?limit=20&cursor=...</code> باستخدام <code dir="ltr">paging.cursors.after</code>،
          واختيار الحقول: <code dir="ltr">?fields=id,caption,like_count</code>.
        </p>
      </section>

      <section className="card p-5">
        <h2 className="section-title">4) Webhooks</h2>
        <p className="text-sm faint">
          سجّل رابط https من Settings → Developers واختار الأحداث:
          <code dir="ltr"> post.created, comment.created, follow.created, message.received,
          report.created, verification.requested, story.created, reaction.created</code>.
          كل طلب موقّع، وبيتعاد إرساله 3 مرات لو فشل.
        </p>
        <Code>{`// Verify the signature (Node.js)
const crypto = require('crypto')
function verify(secret, rawBody, header) {
  const expected = 'sha256=' + crypto.createHmac('sha256', secret)
    .update(rawBody).digest('hex')
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(header))
}
// Headers: X-Social-Event, X-Social-Signature, X-Social-Delivery
// Body: { "event": "post.created", "created_at": "...", "data": {...} }`}</Code>
      </section>

      <section className="card p-5">
        <h2 className="section-title">5) الأمان · Security</h2>
        <ul className="list-disc space-y-1 ps-5 text-sm">
          <li>المفاتيح بتتخزن مشفّرة (hash) وبتظهر مرة واحدة — لو ضاعت اعمل Rotate.</li>
          <li>المفتاح عمره ما يتجاوز صلاحيات صاحب الحساب؛ صلاحيات الأدمن بتشتغل بس لو صاحب التطبيق أدمن فعلًا.</li>
          <li>ادي كل agent أقل صلاحيات محتاجها (مثلًا قراءة فقط من غير messages).</li>
          <li>متحطش المفتاح في كود الواجهة أو GitHub — خليه في متغيرات بيئة على السيرفر بتاعك.</li>
        </ul>
      </section>
    </div>
  )
}
