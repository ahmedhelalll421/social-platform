import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { lazy, Suspense, type ReactNode } from 'react'
import { AuthProvider, useAuth } from './context/AuthContext'
import { CallProvider } from './context/CallContext'
import { ToastProvider } from './context/ToastContext'
import { ThemeProvider } from './context/ThemeContext'
import { SiteProvider, useSite } from './context/SiteContext'
// Eager, not lazy: after tapping Accept the call screen must appear
// instantly — a lazy chunk over a slow connection (or a stale chunk
// hash after a deploy) left a blank screen that looked like Accept
// did nothing.
import CallModal from './components/CallModal'
import IncomingCallBanner from './components/IncomingCallBanner'
import LoginApprovalModal from './components/LoginApprovalModal'
import OutgoingCallBanner from './components/OutgoingCallBanner'
import Navbar from './components/Navbar'
import { PhotoViewerProvider } from './components/PhotoViewer'
import { ReelViewerProvider } from './components/ReelViewer'
import TopProgressBar from './components/TopProgressBar'
import { GetAppBanner, InstallBanner } from './components/InstallApp'
import SwipeNav from './components/SwipeNav'
import ErrorBoundary from './components/ErrorBoundary'
import { Spinner } from './components/ui'
import Home from './pages/Home'
import Login from './pages/Login'
import Register from './pages/Register'
import ForgotPassword from './pages/ForgotPassword'
import VerifyEmail from './pages/VerifyEmail'
import { PrivacyPolicy, TermsOfService } from './pages/Legal'
// Route-level code splitting: the tunnel is ~3 KB/s, so the first load must
// stay small. Home + auth stay in the main bundle; every other page loads
// on demand instead of inflating the initial JS.
const Reels = lazy(() => import('./pages/Reels'))
const Explore = lazy(() => import('./pages/Explore'))
const Search = lazy(() => import('./pages/Search'))
const PostDetail = lazy(() => import('./pages/PostDetail'))
const Profile = lazy(() => import('./pages/Profile'))
const Groups = lazy(() => import('./pages/Groups'))
const GroupDetail = lazy(() => import('./pages/GroupDetail'))
const Messages = lazy(() => import('./pages/Messages'))
const Notifications = lazy(() => import('./pages/Notifications'))
const Settings = lazy(() => import('./pages/Settings'))
const Developers = lazy(() => import('./pages/Developers'))
const Create = lazy(() => import('./pages/Create'))
const Admin = lazy(() => import('./pages/Admin'))
const StoryPage = lazy(() => import('./pages/StoryPage'))
const ReelStudio = lazy(() => import('./pages/ReelStudio'))
const SoundPage = lazy(() => import('./pages/SoundPage'))
const ReelPage = lazy(() => import('./pages/ReelPage'))
const PeopleSuggestions = lazy(() => import('./pages/PeopleSuggestions'))
const Download = lazy(() => import('./pages/Download'))
const Earn = lazy(() => import('./pages/Earn'))
const Live = lazy(() => import('./pages/Live'))
const GoLive = lazy(() => import('./pages/Live').then((m) => ({ default: m.GoLive })))
const LiveRoom = lazy(() => import('./pages/LiveRoom'))
const Ads = lazy(() => import('./pages/Ads'))

function Protected({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) return <div className="pt-10"><Spinner label="Checking your session…" /></div>
  if (!user) return <Navigate to="/login" state={{ from: location.pathname }} replace />
  return <>{children}</>
}

function PublicOnly({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth()
  if (loading) return <div className="pt-10"><Spinner /></div>
  if (user) return <Navigate to="/" replace />
  return <>{children}</>
}

function Shell() {
  const { user, loading } = useAuth()
  const { site } = useSite()
  const location = useLocation()
  const isAdmin = !!user && ['admin', 'super_admin'].includes(user.role ?? '')
  const maintenanceBlocked = site.maintenance_mode && !isAdmin
    && !['/login', '/privacy', '/terms', '/download'].includes(location.pathname)
  if (maintenanceBlocked && !loading) {
    return (
      <div className="flex min-h-dvh items-center justify-center px-4">
        <div className="card max-w-md p-8 text-center animate-fade-in">
          <p className="text-4xl" aria-hidden>🛠️</p>
          <h1 className="mt-3 text-2xl font-extrabold tracking-tight">{site.site_name} is under maintenance</h1>
          <p className="mt-2 text-sm leading-relaxed muted">{site.maintenance_message || 'We will be back soon.'}</p>
          <a href="/login" className="btn-secondary mt-5">Admin sign in</a>
        </div>
      </div>
    )
  }
  return (
    <div className="min-h-dvh">
      {site.announcement_enabled && site.announcement_text && (
        <div className="bg-gradient-to-r from-brand-600 to-brand-500 px-4 py-2 text-center text-sm font-semibold text-white">
          {site.announcement_text}
        </div>
      )}
      {user && <Navbar />}
      {user && <SwipeNav />}
      <main id="app-main" className={user ? 'pb-28 lg:pb-0 lg:pl-[272px]' : ''}>
        <Suspense fallback={<div className="pt-10"><Spinner label="Loading…" /></div>}>
        <Routes>
          <Route path="/login" element={<PublicOnly><Login /></PublicOnly>} />
          <Route path="/register" element={<PublicOnly><Register /></PublicOnly>} />
          <Route path="/forgot-password" element={<PublicOnly><ForgotPassword /></PublicOnly>} />
          <Route path="/reset-password" element={<Navigate to="/forgot-password" replace />} />
          <Route path="/verify-email" element={<VerifyEmail />} />
          <Route path="/privacy" element={<PrivacyPolicy />} />
          <Route path="/terms" element={<TermsOfService />} />
          <Route path="/download" element={<Download />} />
          <Route path="/" element={<Protected><Home /></Protected>} />
          <Route path="/reels" element={<Protected><Reels /></Protected>} />
          <Route path="/reel/:id" element={<Protected><ReelPage /></Protected>} />
          <Route path="/explore" element={<Protected><Explore /></Protected>} />
          <Route path="/people-you-may-know" element={<Protected><PeopleSuggestions /></Protected>} />
          <Route path="/search" element={<Protected><Search /></Protected>} />
          <Route path="/post/:id" element={<Protected><PostDetail /></Protected>} />
          <Route path="/profile/:username" element={<Protected><Profile /></Protected>} />
          <Route path="/groups" element={<Protected><Groups /></Protected>} />
          <Route path="/groups/:id" element={<Protected><GroupDetail /></Protected>} />
          <Route path="/messages" element={<Protected><Messages /></Protected>} />
          <Route path="/notifications" element={<Protected><Notifications /></Protected>} />
          <Route path="/story/:id" element={<Protected><StoryPage /></Protected>} />
          <Route path="/settings" element={<Protected><Settings /></Protected>} />
          <Route path="/developers" element={<Protected><Developers /></Protected>} />
          <Route path="/create" element={<Protected><Create /></Protected>} />
          <Route path="/studio" element={<Protected><ReelStudio /></Protected>} />
          <Route path="/sound/:id" element={<Protected><SoundPage /></Protected>} />
          <Route path="/admin" element={<Protected><Admin /></Protected>} />
          <Route path="/earn" element={<Protected><Earn /></Protected>} />
          <Route path="/live" element={<Protected><Live /></Protected>} />
          <Route path="/live/start" element={<Protected><GoLive /></Protected>} />
          <Route path="/live/:id" element={<Protected><LiveRoom /></Protected>} />
          <Route path="/ads" element={<Protected><Ads /></Protected>} />
          <Route path="*" element={<div className="mx-auto max-w-2xl px-4 py-20 text-center animate-fade-in">
            <p className="text-gradient text-6xl font-extrabold tracking-tight">404</p>
            <h1 className="mt-3 text-2xl font-bold tracking-tight">Page not found</h1>
            <p className="mt-2 text-sm muted">The page you’re looking for doesn’t exist.</p>
            <a href="/" className="btn-primary mt-6 px-6 !py-2.5">Go home</a>
          </div>} />
        </Routes>
        </Suspense>
      </main>
      {!user && !loading && (
        <footer className="py-8 text-center text-xs muted">
          {site.site_name} — {site.site_tagline}
          <span className="mt-2 block">
            <a href="/download" className="link">Get the app</a>
            {' · '}
            <a href="/privacy" className="link">Privacy Policy</a>
            {' · '}
            <a href="/terms" className="link">Terms of Service</a>
          </span>
        </footer>
      )}
    </div>
  )
}

export default function App() {
  return (
    <ErrorBoundary>
    <ThemeProvider>
      <SiteProvider>
      <ToastProvider>
        <AuthProvider>
          <CallProvider>
            <TopProgressBar />
            <BrowserRouter>
              <PhotoViewerProvider>
                <ReelViewerProvider>
                  <Shell />
                  <LoginApprovalModal />
              <GetAppBanner />
                </ReelViewerProvider>
              </PhotoViewerProvider>
            </BrowserRouter>
            <InstallBanner />
            <IncomingCallBanner />
            <OutgoingCallBanner />
            <CallModal />
          </CallProvider>
        </AuthProvider>
      </ToastProvider>
      </SiteProvider>
    </ThemeProvider>
    </ErrorBoundary>
  )
}
