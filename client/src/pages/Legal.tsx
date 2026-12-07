import { Link } from 'react-router-dom'

const CONTACT = 'antikespris@gmail.com'
const UPDATED = 'December 7, 2026'

function Layout({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-3xl px-4 py-10 animate-fade-in sm:py-14">
      <Link to="/" className="link text-sm">← Social</Link>
      <h1 className="mt-4 text-3xl font-extrabold tracking-tight">{title}</h1>
      <p className="mt-2 text-sm muted">Last updated: {UPDATED}</p>
      <div className="mt-8 space-y-7 text-[15px] leading-relaxed">{children}</div>
      <footer className="mt-12 border-t border-line pt-6 text-sm muted dark:border-zinc-800">
        <Link to="/privacy" className="link">Privacy Policy</Link>
        {' · '}
        <Link to="/terms" className="link">Terms of Service</Link>
        {' · '}
        <a href={`mailto:${CONTACT}`} className="link">Contact</a>
      </footer>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="text-lg font-bold tracking-tight">{title}</h2>
      <div className="mt-2 space-y-2 muted">{children}</div>
    </section>
  )
}

export function PrivacyPolicy() {
  return (
    <Layout title="Privacy Policy">
      <p className="muted">
        Social is a social networking service where you can share posts, reels, stories, join groups,
        and message other people. This policy explains what information we collect, why we collect it,
        and the controls you have. If you have any question, contact us at{' '}
        <a href={`mailto:${CONTACT}`} className="link">{CONTACT}</a>.
      </p>

      <Section title="Information we collect">
        <ul className="list-disc space-y-1.5 pl-5">
          <li><strong>Account information:</strong> your email address, username, display name, password (stored only as a secure hash), and optional profile details you add, such as a photo, cover image, bio, website, location, work, or education.</li>
          <li><strong>Content you create:</strong> posts, reels, stories, comments, reactions, photos, videos, group posts, and messages you send.</li>
          <li><strong>Usage and interest signals:</strong> how you use the service inside the app, such as watch time and completion on reels, likes, comments, shares, saves, follows, searches, hashtags, sounds, and groups you join. We use these signals to build an interest profile for recommendations.</li>
          <li><strong>Technical and security information:</strong> device and browser type, IP address, login times, active sessions, and login-approval history, used to secure your account and prevent abuse.</li>
        </ul>
      </Section>

      <Section title="How we use your information">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>To operate the service: your account, feed, reels, stories, groups, chat, calls, and notifications.</li>
          <li>To personalize recommendations, such as ranking your For You feed and reels based on your interests and the people you follow.</li>
          <li>To build internal, first-party audience reports that may be used for future advertising and targeting inside this service.</li>
          <li>To keep the service safe: login approvals for new devices, spam and abuse prevention, reports, and moderation.</li>
        </ul>
      </Section>

      <Section title="Emails we send">
        <p>
          We send transactional emails only, such as email verification codes when you create an
          account, password-reset codes, login-approval alerts for new devices, and account security
          notices. We do not send marketing email. These messages are sent through our email
          delivery provider on our behalf.
        </p>
      </Section>

      <Section title="We do not sell your data">
        <p>
          We do not sell your personal information, and we do not share it with third parties for
          their own marketing. We use service providers only to run the platform, such as hosting,
          database, media storage, and email delivery providers, and only for those purposes.
        </p>
      </Section>

      <Section title="Your controls">
        <ul className="list-disc space-y-1.5 pl-5">
          <li><strong>Personalization opt-out:</strong> in Settings you can turn off personalized recommendations and ads. This excludes you from audience segments and exports and makes your feed non-personalized. You can also reset your interests at any time.</li>
          <li><strong>Privacy settings:</strong> control who can message, comment, mention, or tag you, who can see your stories, and whether your online status is shown.</li>
          <li><strong>Download your data:</strong> Settings lets you download a copy of the data we store about you.</li>
          <li><strong>Delete your account:</strong> Settings lets you permanently delete your account and its data. Deactivation, which hides your profile until you sign in again, is also available.</li>
          <li><strong>Sessions and devices:</strong> review and revoke active sessions and trusted devices in Settings.</li>
        </ul>
      </Section>

      <Section title="Data retention">
        <p>
          We keep your information while your account is active. Stories expire automatically after
          24 hours. When you delete your account, your account and associated data are permanently
          deleted. Security and audit logs may be kept for a limited time to prevent abuse.
        </p>
      </Section>

      <Section title="Children">
        <p>Social is not intended for children under 13. If we learn that a child under 13 has created an account, we will delete it.</p>
      </Section>

      <Section title="Changes to this policy">
        <p>
          We may update this policy as the service evolves. The date at the top shows the latest
          version. Significant changes will be announced in the app.
        </p>
      </Section>

      <Section title="Contact">
        <p>
          Questions about privacy? Email us at{' '}
          <a href={`mailto:${CONTACT}`} className="link">{CONTACT}</a>.
        </p>
      </Section>
    </Layout>
  )
}

export function TermsOfService() {
  return (
    <Layout title="Terms of Service">
      <p className="muted">
        By creating an account or using Social, you agree to these terms. If you do not agree,
        please do not use the service. Questions: <a href={`mailto:${CONTACT}`} className="link">{CONTACT}</a>.
      </p>

      <Section title="Your account">
        <p>
          You must provide accurate information, keep your password secure, and verify your email
          address with the code we send you. You are responsible for activity on your account.
          Tell us right away if you suspect unauthorized access.
        </p>
      </Section>

      <Section title="Acceptable use">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Do not post content that is illegal, harassing, hateful, sexually explicit involving minors, or that infringes someone else's rights, including copyrighted music or media you do not have rights to use.</li>
          <li>Do not spam, scam, impersonate others, or attempt to access other accounts or our systems without authorization.</li>
          <li>Do not use automated tools to scrape the service or create fake engagement.</li>
        </ul>
      </Section>

      <Section title="Your content">
        <p>
          You own the content you post. By posting, you give us a license to store, display, and
          distribute it within the service so other users can see it according to your privacy
          settings. You can delete your content or your account at any time.
        </p>
      </Section>

      <Section title="Verification badges and payments">
        <p>
          Optional paid verification may be offered. Payment instructions are shown in the app;
          badges can be removed if an account violates these terms. A free trial week may be
          offered once per account.
        </p>
      </Section>

      <Section title="Moderation">
        <p>
          We may remove content or suspend or ban accounts that violate these terms. Users can
          report posts, comments, stories, groups, messages, and profiles from within the app.
        </p>
      </Section>

      <Section title="Service availability">
        <p>
          The service is provided "as is" without warranties. We may change or discontinue features
          at any time. We are not liable for indirect or consequential damages arising from use of
          the service.
        </p>
      </Section>

      <Section title="Privacy">
        <p>
          Our <Link to="/privacy" className="link">Privacy Policy</Link> explains how we handle
          your information and is part of these terms.
        </p>
      </Section>

      <Section title="Contact">
        <p>
          Questions about these terms? Email us at{' '}
          <a href={`mailto:${CONTACT}`} className="link">{CONTACT}</a>.
        </p>
      </Section>
    </Layout>
  )
}
