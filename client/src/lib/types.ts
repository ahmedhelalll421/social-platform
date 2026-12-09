export interface User {
  id: number
  username: string
  email?: string
  email_verified?: boolean
  display_name?: string | null
  bio?: string | null
  avatar_url?: string | null
  cover_url?: string | null
  website?: string | null
  location?: string | null
  work?: string | null
  education?: string | null
  hometown?: string | null
  relationship?: string | null
  is_private?: boolean | number
  is_verified?: boolean | number
  is_active?: number | boolean
  is_banned?: number | boolean
  verified_permanent?: boolean
  verification_trial_ends_at?: string | null
  role?: string
  deleted_at?: string | null
  /** Platform identity actor on system notifications (Social). */
  is_system?: boolean
  /** Actor account was deleted/anonymised. */
  is_deleted?: boolean
  followers_count?: number
  following_count?: number
  posts_count?: number
  counts?: { followers: number; following: number; posts: number }
  is_following?: boolean
  /** They follow the viewer (drives "Follow back"). */
  follows_me?: boolean
  follow_requested?: boolean
  created_at?: string
  last_seen_at?: string | null
  online?: boolean
  active_story?: { has_active: boolean; has_unseen: boolean; count: number; latest_id: number | null }
}

export interface Sound {
  id: number
  title: string
  audio_url: string
  cover_url?: string | null
  duration?: number | null
  source_post_id?: number | null
  creator?: User | null
  usage_count: number
  category?: string
  mood?: string | null
  tags?: string[]
  source_type?: string
  license?: string | null
  attribution?: string | null
  is_generated?: boolean
  favorite_count?: number
  is_favorited?: boolean
  recent_uses_24h?: number
  recent_uses_7d?: number
  recent_views_7d?: number
  velocity_score?: number
  rising?: boolean
  rank?: number | null
  next_milestone?: number | null
  is_original?: boolean
  is_original_for_post?: boolean
  created_at?: string
}

export interface ReelOverlay {
  type: 'text' | 'sticker' | 'gif'
  text: string
  url?: string | null
  x: number
  y: number
  size: number
  color: string
  background?: string | null
  font?: string
  animation?: string
  start?: number
  end?: number | null
}

export interface ReelClipMeta {
  media_index: number
  trim_start: number
  trim_end: number | null
  speed: number
  transition: string
  filter: string
}

export interface ReelDrawingPath {
  color: string
  width: number
  points: { x: number; y: number }[]
}

export interface ReelEditMeta {
  version?: number
  trim_start: number
  trim_end: number | null
  speed: number
  speed_ramp?: { from: number; to: number } | null
  filter: string
  effect?: string
  beauty?: number
  zoom?: number
  overlays: ReelOverlay[]
  clips?: ReelClipMeta[]
  drawing?: ReelDrawingPath[]
  sound_volume: number
  original_volume: number
  voiceover_url?: string | null
  voiceover_volume?: number
  voice_effect?: string
  cover_time: number | null
  cover_text?: string
}

export interface MediaItem {
  id: number
  kind: 'image' | 'video' | 'audio' | 'file'
  url: string
  mime?: string
  size?: number
  width?: number
  height?: number
  duration?: number
  thumbnail_url?: string | null
  /** ffmpeg pipeline: 'ready' | 'processing' | 'failed' (videos only). */
  status?: string
  /** { original, '720p', thumb } URLs once transcoded. */
  renditions?: { original?: string; '720p'?: string; thumb?: string } | null
}

export interface CallHistoryItem {
  id: number
  conversationId: number | null
  initiatorId: number
  initiator?: { id: number; username: string; display_name?: string | null; avatar_url?: string | null } | null
  kind: 'voice' | 'video'
  status: 'ringing' | 'active' | 'ended' | 'rejected' | 'missed'
  direction?: 'incoming' | 'outgoing' | null
  missed?: boolean
  durationSec?: number | null
  startedAt: string
  answeredAt?: string | null
  endedAt?: string | null
  createdAt: string
  participants: { userId: number; username: string; displayName?: string | null; avatarUrl?: string | null; joinedAt?: string | null; leftAt?: string | null }[]
}

export interface MediaStatus {
  id: number
  postId?: number | null
  kind: string
  url: string
  status: string
  renditions?: { original?: string; '720p'?: string; thumb?: string } | null
  thumbnailUrl?: string | null
  duration?: number | null
  width?: number | null
  height?: number | null
  error?: string | null
}

export interface Post {
  id: number
  user_id: number
  author?: User
  caption?: string | null
  media_type: 'text' | 'image' | 'video' | 'mixed'
  visibility: string
  location?: string | null
  repost_of_id?: number | null
  /** The original post, when this post is a repost (one level deep). */
  reposted?: Post | null
  /** Whether the viewer has reposted this post. */
  my_repost?: boolean
  view_count?: number
  like_count?: number
  comment_count?: number
  share_count?: number
  save_count?: number
  is_following?: boolean
  /** Group posts are real posts: group_id set, plus pin/announcement flags. */
  group_id?: number | null
  /** Group the post belongs to (profile cards label it). */
  group?: { id: number; name: string } | null
  is_pinned?: boolean
  is_announcement?: boolean
  is_liked?: boolean
  is_saved?: boolean
  /** Server's legacy names for the same flags (serializePost returns these). */
  liked?: boolean
  saved?: boolean
  my_reaction?: string | null
  reactions?: Record<string, number>
  reaction_count?: number
  media?: MediaItem[]
  sound_id?: number | null
  sound?: Sound | null
  allow_comments?: boolean
  allow_duet?: boolean
  edit_meta?: ReelEditMeta | null
  score?: number
  recommendation_reasons?: { code: string; label: string }[]
  /** Home-feed ranking explanation (For You tab). */
  recommendation?: { score: number; reasons: { code: string; label: string }[] }
  created_at: string
  updated_at?: string
}

export interface Comment {
  id: number
  post_id: number
  user_id: number
  author?: User
  parent_id?: number | null
  body: string
  like_count?: number
  is_liked?: boolean
  /** Server's name for the same flag (serializeComment returns this). */
  liked?: boolean
  liked_by_me?: boolean
  replies?: Comment[]
  /** Set when the author edited the comment ("Edited"). */
  edited_at?: string | null
  edited?: boolean
  created_at: string
  updated_at?: string
}

export interface Page<T> {
  items: T[]
  page: number
  limit: number
  total: number
  hasMore: boolean
}

export interface Story {
  id: number
  user_id: number
  author?: User
  media_url: string
  media_kind: 'image' | 'video'
  caption?: string | null
  expires_at: string
  close_friends_only?: number
  is_highlight?: number
  viewed?: boolean
  /** Tray ring state: true while any of the author's active stories is unseen by me. */
  author_has_unseen?: boolean
  author_all_viewed?: boolean
  view_count?: number
  viewCount?: number
  created_at: string
}

export interface Group {
  id: number
  owner_id: number
  owner?: User
  name: string
  description?: string | null
  privacy: 'public' | 'private' | 'hidden'
  cover_url?: string | null
  member_count?: number
  post_count?: number
  membership?: { role: string; status: string } | null
  created_at: string
}

export interface GroupMember {
  id: number
  group_id: number
  user_id: number
  user?: User
  role: 'member' | 'moderator' | 'admin'
  status: 'active' | 'pending' | 'banned'
  created_at?: string
}

export interface GroupEvent {
  id: number
  group_id: number
  creator_id: number
  title: string
  description?: string | null
  starts_at: string
  location?: string | null
  created_at?: string
}

export interface GroupRule {
  id: number
  group_id: number
  title: string
  body?: string | null
}

/** Post/reel summary embedded in a post_share chat message. */
export interface SharedPost extends Partial<Post> {
  id: number
  unavailable?: boolean
  is_reel?: boolean
}

export interface Conversation {
  id: number
  type: 'direct' | 'group'
  title?: string | null
  created_by?: number
  members?: User[]
  other_user?: User
  last_message?: Message | null
  unread_count?: number
  muted?: number
  archived?: number
  pinned?: number
  created_at?: string
  updated_at?: string
}

export interface Message {
  id: number
  conversation_id: number
  sender_id: number
  sender?: User
  body?: string | null
  kind?: 'text' | 'call' | 'sticker' | 'gif' | 'post_share'
  shared_post_id?: number | null
  /** Reel/post card for post_share messages; unavailable = no access. */
  shared_post?: SharedPost | null
  call_id?: number | null
  call?: CallHistoryItem | null
  media_url?: string | null
  media_kind?: string | null
  reply_to_id?: number | null
  replyTo?: { id: number; body?: string | null; media_kind?: string | null; sender?: User } | null
  reactions?: { type: string; count?: number; c?: number; mine?: boolean }[]
  reactionUsers?: { user_id: number; type: string; user?: User }[]
  myReactions?: string[]
  readBy?: { user_id: number; read_at: string }[]
  edited_at?: string | null
  deleted_at?: string | null
  created_at: string
  /** Optimistic local echo, replaced when the server confirms. */
  pending?: boolean
  clientTempId?: string
}

export interface AppNotification {
  id: number
  user_id: number
  actor_id?: number | null
  actor?: User
  type: string
  entity_type?: string | null
  entity_id?: number | null
  body?: string | null
  is_read?: number
  created_at: string
}

export interface Report {
  id: number
  reporter_id: number
  reporter?: User
  target_type: string
  target_id: number
  target_owner_id?: number | null
  category?: string
  reason: string
  details?: string | null
  status: 'open' | 'reviewed' | 'actioned' | 'dismissed'
  resolution?: string | null
  auto_flagged?: boolean
  created_at: string
}

export interface ReportGroup {
  key: string
  target_type: string
  target_id: number
  report_count: number
  reporter_count: number
  categories: Record<string, number>
  auto_flagged: boolean
  status: string
  resolution?: string | null
  latest_at: string
  preview?: {
    kind: string
    id: number
    title: string
    text?: string | null
    image_url?: string | null
    link: string
    username?: string
    moderation_hidden?: boolean
    created_at?: string
  } | null
  owner?: User | null
  reports: Report[]
}

export interface AuditLog {
  id: number
  user_id?: number | null
  action: string
  details?: Record<string, unknown> | string | null
  ip?: string | null
  created_at: string
  actor?: User | null
  target?: User | null
}

export interface AdminOverview {
  kpis: {
    users_total: number; users_active: number
    new_users_today: number; new_users_week: number
    posts: number; videos: number; comments: number; likes: number; groups: number
    reports_open: number; verification_pending: number
    trials_active: number; sessions_active: number
  }
  series: { date: string; signups: number; posts: number; comments?: number; likes?: number }[]
  deltas?: Record<'users' | 'posts' | 'comments' | 'likes', { current: number; previous: number; pct: number }>
  reports_by_category?: { category: string; count: number }[]
  verification?: {
    pending: number; approved: number; rejected: number
    trials_active: number; trials_total: number; verified_total: number
    price: string; revenue_estimate: number | null
  }
  top_content?: {
    id: number; caption: string; media_type?: string | null; view_count: number
    likes: number; comments: number; created_at: string
    author?: User | null; image_url?: string | null
  }[]
  recent_activity: AuditLog[]
  algorithm?: {
    watch_events_7d: number
    avg_completion_rate: number
    skip_rate: number
    replays_7d: number
    watch_minutes_7d: number
    exploration_share: number
    top_signals: { key: string; label: string; weight: number }[]
  }
  health: { api: string; db: string; uptime_seconds: number; time: string }
}

export interface AdminStats {
  total_users?: number
  total_posts?: number
  total_groups?: number
  total_reports?: number
  active_users?: number
  [key: string]: unknown
}

export interface SessionInfo {
  id: number
  device_info?: string | null
  ip?: string | null
  expires_at: string
  created_at: string
  last_used_at?: string | null
  current?: boolean
  revoked?: boolean
}

export interface LoginAttempt {
  id: number
  email: string
  ip?: string | null
  success: number
  device_info?: string | null
  location?: string | null
  outcome?: string | null
  attempted_at: string
}

export interface LoginApproval {
  id: number
  status: string
  device_label?: string | null
  user_agent?: string | null
  ip?: string | null
  location?: string | null
  decided_via?: string | null
  decided_at?: string | null
  expires_at: string
  created_at: string
}

export interface TrustedDevice {
  id: number
  label?: string | null
  user_agent?: string | null
  ip?: string | null
  location?: string | null
  last_used_at?: string | null
  created_at: string
  current?: boolean
}

export interface UserSettings {
  allow_messages_from?: string
  comment_privacy?: string
  mention_privacy?: string
  tag_privacy?: string
  story_privacy?: string
  notify_follow?: number
  notify_like?: number
  notify_comment?: number
  notify_mention?: number
  notify_message?: number
  notify_group?: number
  show_online_status?: boolean | number
  personalized_ads?: boolean | number
  login_approval_enabled?: boolean | number
  interests_reset_at?: string | null
}

export interface ApiErrorShape {
  error?: { code?: string; message?: string }
}

export interface VerificationTrial {
  used: boolean
  active: boolean
  started_at?: string | null
  ends_at?: string | null
  days_left: number
  enabled?: boolean
  days?: number
  available?: boolean
}

export interface VerificationInfo {
  price: string
  instructions: string
  promo?: { enabled: boolean; headline: string }
  is_verified: boolean
  verified_permanent?: boolean
  trial?: VerificationTrial
  request: VerificationRequest | null
}

export interface VerificationRequest {
  id: number
  user_id: number
  status: 'pending' | 'approved' | 'rejected'
  note?: string | null
  reviewed_by?: number | null
  reviewed_at?: string | null
  created_at: string
  user?: User & { email?: string; verified_permanent?: boolean; trial?: VerificationTrial }
}

export interface GifItem {
  id: string
  title: string
  preview_url: string
  url: string
  width: number | null
  height: number | null
  preview_width: number | null
  preview_height: number | null
}

export interface GifPage {
  items: GifItem[]
  total: number
  offset: number
  count: number
}


export interface InterestScore {
  key: string
  label: string
  score: number
  raw_score: number
  recent_score: number
  prior_score: number
  trend: string
}

export interface UserInsights {
  user: User
  opted_out: boolean
  personalized_ads: boolean
  followers: number
  following: number
  posts: number
  joined_at: string
  interests: InterestScore[]
  matched_interest?: InterestScore
  activity_level: string
  activity_score?: number
  best_times: { hour: number; label: string; score: number }[]
  engagement: {
    watch_events?: number; watch_minutes?: number; avg_completion_rate?: number
    replay_count?: number; skip_rate?: number; likes?: number; comments?: number
    shares?: number; saves?: number; searches?: number; engagement_rate?: number
  }
  content_types: { reels: number; posts: number; stories: number }
  language: string
  language_mix: { arabic: number; english: number }
  top_hashtags: { tag: string; score: number }[]
  top_sounds: { id: number; title: string; category?: string; mood?: string | null; score: number }[]
  top_authors: (User & { score: number })[]
}

export interface AudienceReport {
  total_users_scanned: number
  eligible_users: number
  segments: {
    key: string; label: string; size: number; growth_pct: number
    avg_engagement_rate: number; avg_score: number
  }[]
  users: UserInsights[]
  taxonomy: { key: string; label: string }[]
}

/** Facebook-style "People you may know" suggestion (follow model). */
export interface PersonSuggestion extends User {
  mutual_count: number
  mutual_friends: User[]
  shared_groups: number
  follows_you: boolean
  reason: string
}

/** Suggested post from a public group the viewer has not joined. */
export interface SuggestedGroupPost {
  post: Post
  group: { id: number; name: string; description?: string | null; cover_url?: string | null; privacy: string; member_count: number }
  friends_in_group: number
  friend_members: User[]
  reason: string
}

export interface PublicSiteSettings {
  site_name: string
  site_tagline: string
  registration_open: boolean
  email_verification_required: boolean
  maintenance_mode: boolean
  maintenance_message: string
  announcement_enabled: boolean
  announcement_text: string
  max_upload_mb: number
}

export interface SiteSettings extends PublicSiteSettings {
  feed_algorithm_enabled: boolean
  reels_algorithm_enabled: boolean
  verification_price: string
  verification_instructions: string
  verification_promo_enabled: boolean
  verification_promo_headline: string
  verification_trial_enabled: boolean
  report_auto_hide_threshold: number
}
