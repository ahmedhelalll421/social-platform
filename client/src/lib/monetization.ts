import { request } from './api'
import type { User } from './types'

/**
 * Creator monetization API (coins, gifts, subscriptions, view earnings,
 * payouts). All money from the server is in piastres: 100 piastres = 1 EGP.
 * Shapes follow the backend contract; extra/legacy field names are typed
 * as optional so the UI stays resilient if the payload grows.
 */

export interface MonetizationSettings {
  platform_cut_percent: number
  coin_value_piastres: number
  view_rate_piastres_per_1000: number
  pool_monthly_piastres: number
  program_enabled: boolean
  min_followers: number
  min_views: number
  min_payout_piastres: number
  payment_instructions?: string
  [key: string]: unknown
}

export interface CoinPackage {
  id: number
  name: string
  coins: number
  price_piastres: number
  is_active?: boolean | number
  active?: boolean
  [key: string]: unknown
}

export interface GiftItem {
  id: number
  name: string
  emoji: string
  coins: number
  is_active?: boolean | number
  active?: boolean
  [key: string]: unknown
}

export interface SubscriptionTier {
  id: number
  creator_id?: number
  name: string
  price_piastres?: number
  price_egp?: number
  perks?: string | string[] | null
  subscriber_count?: number
  subscribers_count?: number
  is_active?: boolean | number
  active?: boolean
  created_at?: string
  [key: string]: unknown
}

export interface Topup {
  id: number
  package_id?: number
  package?: CoinPackage | null
  package_name?: string
  coins?: number
  price_piastres?: number
  amount_piastres?: number
  txn_ref?: string
  status: string
  created_at?: string
  user?: User | null
  [key: string]: unknown
}

export interface Payout {
  id: number
  amount_piastres: number
  method: string
  account_number?: string
  account_name?: string
  status: string
  created_at?: string
  user?: User | null
  [key: string]: unknown
}

export interface MySubscription {
  id: number
  tier_id?: number
  tier?: SubscriptionTier | null
  creator_id?: number
  creator?: User | null
  status: string
  price_piastres?: number
  txn_ref?: string
  expires_at?: string | null
  ends_at?: string | null
  current_period_end?: string | null
  created_at?: string
  user?: User | null
  [key: string]: unknown
}

export interface LedgerTransaction {
  id: number
  type?: string
  kind?: string
  label?: string
  description?: string
  amount_piastres?: number
  coins?: number
  coin_delta?: number
  status?: string
  created_at?: string
  [key: string]: unknown
}

export interface TopSupporter {
  user?: User | null
  user_id?: number
  username?: string
  display_name?: string | null
  avatar_url?: string | null
  total_piastres?: number
  amount_piastres?: number
  total_coins?: number
  coins?: number
  gifts_count?: number
  [key: string]: unknown
}

export interface CreatorProgram {
  enrolled: boolean
  status?: string | null
  qualified_views: number
  total_earned_piastres: number
  eligible: boolean
  followers: number
  total_views: number
  [key: string]: unknown
}

export interface MonetizationHome {
  settings: MonetizationSettings
  payment_instructions: string
  wallet: { coins: number; earnings_piastres: number; held_piastres: number }
  packages: CoinPackage[]
  gifts: GiftItem[]
  program: CreatorProgram
  my_tiers: SubscriptionTier[]
  my_subscriptions: MySubscription[]
  topups: Topup[]
  payouts: Payout[]
  stats: { gifts_piastres: number; views_piastres: number; subs_piastres: number; total_piastres: number }
  transactions: LedgerTransaction[]
  top_supporters: TopSupporter[]
}

export interface CreatorMonetization {
  tiers: SubscriptionTier[]
  is_subscribed: boolean
  subscription?: MySubscription | null
  top_supporters: TopSupporter[]
  creator?: User | null
  payment_instructions?: string
  [key: string]: unknown
}

export interface SubscriberRow {
  id: number
  user?: User | null
  tier?: SubscriptionTier | null
  tier_id?: number
  status: string
  expires_at?: string | null
  ends_at?: string | null
  created_at?: string
  [key: string]: unknown
}

export interface AdminChartPoint {
  date: string
  [key: string]: unknown
}

export interface MonetizationAdmin {
  summary: Record<string, number>
  pending: { topups: Topup[]; subscriptions: MySubscription[]; payouts: Payout[] }
  settings: MonetizationSettings
  payment_instructions?: string
  packages: CoinPackage[]
  gifts: GiftItem[]
  chart: AdminChartPoint[]
}

/** 12345 piastres -> "EGP 123.45" (whole pounds drop the decimals). */
export function formatEGP(piastres?: number | null): string {
  const v = (piastres ?? 0) / 100
  const text = Number.isInteger(v)
    ? v.toLocaleString('en-US')
    : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `EGP ${text}`
}

/** Tier price in piastres, whichever field the server sent. */
export function tierPricePiastres(tier: SubscriptionTier): number {
  if (typeof tier.price_piastres === 'number') return tier.price_piastres
  if (typeof tier.price_egp === 'number') return Math.round(tier.price_egp * 100)
  return 0
}

/** Perks may arrive as a newline list or an array — normalize to lines. */
export function perkLines(perks?: string | string[] | null): string[] {
  if (!perks) return []
  const lines = Array.isArray(perks) ? perks : perks.split(/\r?\n/)
  return lines.map((l) => l.trim()).filter(Boolean)
}

/** A supporter row as a renderable user-ish object. */
export function supporterUser(s: TopSupporter): User {
  if (s.user) return s.user
  return {
    id: s.user_id ?? 0,
    username: s.username ?? '',
    display_name: s.display_name ?? s.username ?? 'Supporter',
    avatar_url: s.avatar_url ?? null,
  }
}

export function supporterTotal(s: TopSupporter): string {
  const coins = s.total_coins ?? s.coins
  if (typeof coins === 'number' && coins > 0) return `${coins.toLocaleString()} coins`
  if (typeof s.total_piastres === 'number') return formatEGP(s.total_piastres)
  if (typeof s.amount_piastres === 'number') return formatEGP(s.amount_piastres)
  return ''
}

/* ------------------------------------------------------------------ */
/* The backend payloads use a few different field names than the UI    */
/* contract above (my_topups, creator_stats, eligibility, settings     */
/* keys like eligibility_followers). Normalize once here so pages      */
/* only ever see the contract shapes.                                  */
/* ------------------------------------------------------------------ */

type Raw = Record<string, any>

function normalizeSettings(raw: Raw = {}): MonetizationSettings {
  return {
    ...raw,
    platform_cut_percent: raw.platform_cut_percent ?? 0,
    coin_value_piastres: raw.coin_value_piastres ?? 0,
    view_rate_piastres_per_1000: raw.view_rate_piastres_per_1000 ?? 0,
    pool_monthly_piastres: raw.pool_monthly_piastres ?? raw.monthly_view_pool_cap_piastres ?? 0,
    program_enabled: raw.program_enabled ?? raw.enabled ?? true,
    min_followers: raw.min_followers ?? raw.eligibility_followers ?? 0,
    min_views: raw.min_views ?? raw.eligibility_total_views ?? 0,
    min_payout_piastres: raw.min_payout_piastres ?? 0,
  }
}

function normalizeSubscription(raw: Raw): MySubscription {
  return {
    ...raw,
    tier: raw.tier ?? (raw.tier_name
      ? { id: raw.tier_id ?? 0, name: raw.tier_name, price_piastres: raw.price_piastres }
      : null),
    user: raw.user ?? raw.subscriber ?? null,
  } as MySubscription
}

const LEDGER_LABELS: Record<string, string> = {
  topup: 'Coin top-up',
  gift_send: 'Gift sent',
  gift_receive: 'Gift received',
  view_reward: 'View reward',
  subscription: 'Subscription income',
  subscription_income: 'Subscription income',
  payout_hold: 'Withdrawal requested',
  payout_paid: 'Payout sent',
  payout_refund: 'Payout refunded',
  admin_adjustment: 'Admin adjustment',
}

function normalizeTransaction(raw: Raw): LedgerTransaction {
  const kind = raw.kind ?? raw.type ?? ''
  return {
    ...raw,
    kind,
    label: raw.label ?? raw.description ?? LEDGER_LABELS[kind] ?? String(kind).replace(/_/g, ' '),
    coin_delta: raw.coin_delta ?? raw.coins_delta ?? raw.coins,
    amount_piastres: raw.amount_piastres
      ?? (raw.earnings_delta_piastres || raw.held_delta_piastres || 0),
  } as LedgerTransaction
}

function normalizeSupporter(raw: Raw): TopSupporter {
  return {
    ...raw,
    gifts_count: raw.gifts_count ?? raw.gifts,
    total_coins: raw.total_coins ?? raw.coins,
    total_piastres: raw.total_piastres ?? raw.creator_earnings_piastres,
  } as TopSupporter
}

function normalizeHome(raw: Raw): MonetizationHome {
  const cs = raw.creator_stats ?? {}
  const prog = raw.program ?? null
  const elig = raw.eligibility ?? {}
  return {
    settings: normalizeSettings(raw.settings),
    payment_instructions: raw.payment_instructions ?? '',
    wallet: raw.wallet ?? { coins: 0, earnings_piastres: 0, held_piastres: 0 },
    packages: raw.packages ?? [],
    gifts: raw.gifts ?? [],
    program: {
      enrolled: prog ? (prog.enrolled ?? true) : false,
      status: prog?.status ?? null,
      qualified_views: prog?.qualified_views ?? cs.qualified_views ?? 0,
      total_earned_piastres: prog?.total_earned_piastres ?? 0,
      eligible: elig.eligible ?? prog?.eligible ?? false,
      followers: elig.followers ?? prog?.followers ?? 0,
      total_views: elig.total_views ?? prog?.total_views ?? 0,
    },
    // Tier delete is a soft delete (active=false) — hide retired tiers.
    my_tiers: (raw.my_tiers ?? []).filter((t: Raw) => t.active !== false),
    my_subscriptions: (raw.my_subscriptions ?? []).map(normalizeSubscription),
    topups: raw.topups ?? raw.my_topups ?? [],
    payouts: raw.payouts ?? raw.my_payouts ?? [],
    stats: raw.stats ?? {
      gifts_piastres: cs.gift_earnings_piastres ?? 0,
      views_piastres: cs.view_earnings_piastres ?? 0,
      subs_piastres: cs.subscription_earnings_piastres ?? 0,
      total_piastres: cs.total_earned_piastres ?? 0,
    },
    transactions: (raw.transactions ?? []).map(normalizeTransaction),
    top_supporters: (raw.top_supporters ?? []).map(normalizeSupporter),
  }
}

function normalizeAdmin(raw: Raw): MonetizationAdmin {
  const chartRows: Raw[] = raw.chart ?? raw.chart_14d ?? []
  return {
    summary: raw.summary ?? {},
    pending: {
      topups: raw.pending?.topups ?? [],
      subscriptions: (raw.pending?.subscriptions ?? []).map(normalizeSubscription),
      payouts: raw.pending?.payouts ?? [],
    },
    settings: normalizeSettings(raw.settings),
    payment_instructions: raw.payment_instructions,
    packages: raw.packages ?? [],
    gifts: raw.gifts ?? [],
    chart: chartRows.map((row) => ({
      ...row,
      date: row.date ?? row.day ?? '',
      total_piastres: row.total_piastres ?? Object.entries(row)
        .filter(([k, v]) => k.endsWith('_piastres') && typeof v === 'number')
        .reduce((sum, [, v]) => sum + (v as number), 0),
    })),
  }
}

/* ---- Leaderboard + creator/gifter levels (defensive shapes) ---- */

export interface LeaderboardEntry {
  user: User
  coins: number | null
  earningsPiastres: number | null
  giftsCount: number | null
  level: number | null
  levelName: string | null
}

export interface Leaderboard {
  creators: LeaderboardEntry[]
  supporters: LeaderboardEntry[]
}

export interface LevelInfo {
  level: number
  name: string
  points: number | null
  progressPercent: number | null
  nextLevelName: string | null
  pointsToNext: number | null
  nextThreshold: number | null
}

export interface MyLevels {
  creator: LevelInfo | null
  gifter: LevelInfo | null
  creatorTiers: { level: number; name: string; threshold: number | null }[]
  gifterTiers: { level: number; name: string; threshold: number | null }[]
}

const mNum = (...vals: unknown[]): number | null => {
  for (const v of vals) {
    if (typeof v === 'number' && Number.isFinite(v)) return v
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v)
  }
  return null
}

function normalizeLeaderboardEntry(raw: Raw): LeaderboardEntry {
  const u = (raw?.user ?? raw?.creator ?? raw?.supporter ?? raw ?? {}) as Raw
  const user: User = u.username || u.display_name || u.displayName
    ? {
        id: mNum(u.id, u.userId, u.user_id) ?? 0,
        username: u.username ?? '',
        display_name: u.display_name ?? u.displayName ?? u.name ?? u.username ?? null,
        avatar_url: u.avatar_url ?? u.avatarUrl ?? null,
        is_verified: u.is_verified ?? u.verified ?? false,
      }
    : supporterUser(normalizeSupporter(raw ?? {}))
  return {
    user,
    coins: mNum(raw?.coins, raw?.totalCoins, raw?.total_coins, raw?.giftCoins, raw?.gift_coins),
    earningsPiastres: mNum(raw?.earningsPiastres, raw?.earnings_piastres, raw?.totalPiastres, raw?.total_piastres, raw?.creatorEarningsPiastres),
    giftsCount: mNum(raw?.giftsCount, raw?.gifts_count, raw?.gifts),
    level: mNum(raw?.level, raw?.creatorLevel, raw?.gifterLevel, u.level),
    levelName: raw?.levelName ?? raw?.level_name ?? u.levelName ?? null,
  }
}

function normalizeLeaderboard(raw: Raw): Leaderboard {
  const creators: Raw[] = raw?.creators ?? raw?.topCreators ?? raw?.top_creators ?? raw?.creatorLeaderboard ?? []
  const supporters: Raw[] = raw?.supporters ?? raw?.gifters ?? raw?.topSupporters ?? raw?.top_supporters ?? raw?.topGifters ?? raw?.supporterLeaderboard ?? []
  return {
    creators: (Array.isArray(creators) ? creators : []).map(normalizeLeaderboardEntry).filter((e) => e.user.id > 0 || e.user.username),
    supporters: (Array.isArray(supporters) ? supporters : []).map(normalizeLeaderboardEntry).filter((e) => e.user.id > 0 || e.user.username),
  }
}

function normalizeLevelInfo(raw: Raw | null | undefined): LevelInfo | null {
  if (!raw || typeof raw !== 'object') return null
  const level = mNum(raw.level, raw.currentLevel, raw.current_level, raw.tier)
  if (level === null && !raw.name && !raw.levelName && !raw.level_name) return null
  const points = mNum(raw.points, raw.xp, raw.score, raw.totalCoins, raw.total_coins, raw.coins, raw.earningsPiastres, raw.earnings_piastres)
  const nextThreshold = mNum(raw.nextThreshold, raw.next_threshold, raw.nextLevelPoints, raw.next_level_points, raw.nextAt)
  const currentThreshold = mNum(raw.currentThreshold, raw.current_threshold, raw.threshold, raw.minPoints, raw.min_points) ?? 0
  let progress = mNum(raw.progressPercent, raw.progress_percent, raw.progress)
  if (progress !== null && progress <= 1) progress = progress * 100
  if (progress === null && points !== null && nextThreshold !== null && nextThreshold > currentThreshold) {
    progress = Math.min(100, Math.max(0, ((points - currentThreshold) / (nextThreshold - currentThreshold)) * 100))
  }
  return {
    level: level ?? 1,
    name: raw.name ?? raw.levelName ?? raw.level_name ?? raw.title ?? `Level ${level ?? 1}`,
    points,
    progressPercent: progress === null ? null : Math.round(progress),
    nextLevelName: raw.nextLevelName ?? raw.next_level_name ?? raw.next?.name ?? null,
    pointsToNext: mNum(raw.pointsToNext, raw.points_to_next, raw.remaining, raw.toNext)
      ?? (points !== null && nextThreshold !== null ? Math.max(0, nextThreshold - points) : null),
    nextThreshold,
  }
}

function normalizeTiers(raw: unknown): MyLevels['creatorTiers'] {
  if (!Array.isArray(raw)) return []
  return raw.map((t: Raw, i: number) => ({
    level: mNum(t?.level, t?.tier) ?? i + 1,
    name: t?.name ?? t?.title ?? `Level ${mNum(t?.level) ?? i + 1}`,
    threshold: mNum(t?.threshold, t?.minPoints, t?.min_points, t?.points, t?.coins, t?.minCoins),
  }))
}

function normalizeLevels(raw: Raw): MyLevels {
  const r = (raw?.levels && typeof raw.levels === 'object' && !Array.isArray(raw.levels) ? { ...raw, ...raw.levels } : raw) ?? {}
  return {
    creator: normalizeLevelInfo(r.creator ?? r.creatorLevel ?? r.creator_level ?? r.me?.creator),
    gifter: normalizeLevelInfo(r.gifter ?? r.gifterLevel ?? r.gifter_level ?? r.supporter ?? r.me?.gifter),
    creatorTiers: normalizeTiers(r.creatorTiers ?? r.creator_tiers ?? r.creatorLevels ?? r.tiers?.creator),
    gifterTiers: normalizeTiers(r.gifterTiers ?? r.gifter_tiers ?? r.gifterLevels ?? r.tiers?.gifter),
  }
}

export const monetizationApi = {
  home: () => request<Raw>('/api/monetization').then(normalizeHome),
  createTopup: (packageId: number, txnRef: string) =>
    request<Topup>('/api/monetization/topups', { method: 'POST', body: { package_id: packageId, txn_ref: txnRef } }),
  sendGift: (body: { gift_id: number; creator_id: number; post_id?: number; liveId?: number; idempotency_key: string }) =>
    request<{ ok?: boolean; coins?: number; wallet?: { coins: number } }>('/api/monetization/gifts/send', { method: 'POST', body }),
  leaderboard: () => request<Raw>('/api/monetization/leaderboard').then(normalizeLeaderboard),
  earningsChart: (days = 14) =>
    request<Raw>(`/api/monetization/earnings/chart?days=${days}`).then((raw) => {
      const rows: Raw[] = Array.isArray(raw) ? raw : raw?.chart ?? raw?.items ?? []
      return rows.map((r) => ({
        day: String(r.day ?? r.date ?? ''),
        totalPiastres: mNum(r.total_piastres, r.totalPiastres) ?? 0,
      })).filter((r) => r.day)
    }),
  levels: () => request<Raw>('/api/monetization/levels').then(normalizeLevels),
  creator: (creatorId: number) =>
    request<Raw>(`/api/monetization/creators/${creatorId}`).then((raw) => ({
      ...raw,
      tiers: raw.tiers ?? [],
      is_subscribed: !!raw.is_subscribed,
      subscription: raw.subscription ?? (raw.my_subscription ? normalizeSubscription(raw.my_subscription) : null),
      top_supporters: (raw.top_supporters ?? []).map(normalizeSupporter),
    }) as CreatorMonetization),
  enrollProgram: () =>
    request<{ ok?: boolean; program?: CreatorProgram }>('/api/monetization/program/enroll', { method: 'POST', body: {} }),
  createTier: (body: { name: string; price_egp: number; perks: string }) =>
    request<SubscriptionTier>('/api/monetization/tiers', { method: 'POST', body }),
  updateTier: (id: number, body: { name: string; price_egp: number; perks: string }) =>
    request<SubscriptionTier>(`/api/monetization/tiers/${id}`, { method: 'PUT', body }),
  deleteTier: (id: number) =>
    request(`/api/monetization/tiers/${id}`, { method: 'DELETE' }),
  subscribe: (tierId: number, txnRef: string) =>
    request<MySubscription>('/api/monetization/subscribe', { method: 'POST', body: { tier_id: tierId, txn_ref: txnRef } }),
  cancelSubscription: (id: number) =>
    request(`/api/monetization/subscriptions/${id}/cancel`, { method: 'POST', body: {} }),
  subscribers: () =>
    request<Raw>('/api/monetization/subscribers').then((raw) => {
      const rows: Raw[] = Array.isArray(raw) ? raw : raw.items ?? raw.subscribers ?? []
      return rows.map((r) => ({
        ...r,
        user: r.user ?? r.subscriber ?? null,
        tier: r.tier ?? (r.tier_name ? { id: r.tier_id ?? 0, name: r.tier_name } : null),
      })) as SubscriberRow[]
    }),
  createPayout: (body: { amount_egp: number; method: string; account_number: string; account_name: string }) =>
    request<Payout>('/api/monetization/payouts', { method: 'POST', body }),

  // ---- Admin finance ----
  admin: () => request<Raw>('/api/monetization/admin').then(normalizeAdmin),
  adminUpdateSettings: (body: Record<string, unknown>) => {
    // Translate UI-contract names to the backend's setting keys.
    const { program_enabled, pool_monthly_piastres, min_followers, min_views, payment_instructions, ...rest } = body
    return request<MonetizationSettings>('/api/monetization/admin/settings', {
      method: 'PUT',
      body: {
        ...rest,
        ...(program_enabled !== undefined ? { enabled: program_enabled } : {}),
        ...(pool_monthly_piastres !== undefined ? { monthly_view_pool_cap_piastres: pool_monthly_piastres } : {}),
        ...(min_followers !== undefined ? { eligibility_followers: min_followers } : {}),
        ...(min_views !== undefined ? { eligibility_total_views: min_views } : {}),
      },
    })
  },
  adminCreatePackage: (body: { name: string; coins: number; price_piastres: number }) =>
    request<CoinPackage>('/api/monetization/admin/packages', {
      method: 'POST',
      body: { name: body.name, coins: body.coins, price_egp: body.price_piastres / 100 },
    }),
  adminUpdatePackage: (id: number, body: { name: string; coins: number; price_piastres: number }) =>
    request<CoinPackage>(`/api/monetization/admin/packages/${id}`, {
      method: 'PUT',
      body: { name: body.name, coins: body.coins, price_egp: body.price_piastres / 100 },
    }),
  adminDeletePackage: (id: number) =>
    request(`/api/monetization/admin/packages/${id}`, { method: 'DELETE' }),
  adminCreateGift: (body: { name: string; emoji: string; coins: number }) =>
    request<GiftItem>('/api/monetization/admin/gifts', { method: 'POST', body }),
  adminUpdateGift: (id: number, body: { name: string; emoji: string; coins: number }) =>
    request<GiftItem>(`/api/monetization/admin/gifts/${id}`, { method: 'PUT', body }),
  adminDeleteGift: (id: number) =>
    request(`/api/monetization/admin/gifts/${id}`, { method: 'DELETE' }),
  adminTopupAction: (id: number, action: 'approve' | 'reject') =>
    request(`/api/monetization/admin/topups/${id}/${action}`, { method: 'POST', body: {} }),
  adminSubscriptionAction: (id: number, action: 'approve' | 'reject') =>
    request(`/api/monetization/admin/subscriptions/${id}/${action}`, { method: 'POST', body: {} }),
  adminPayoutAction: (id: number, action: 'approve' | 'paid' | 'reject') =>
    request(`/api/monetization/admin/payouts/${id}/${action}`, { method: 'POST', body: {} }),
  /** Full payout account number — super_admin only, audited server-side. */
  adminRevealPayout: (id: number) =>
    request<Payout>(`/api/monetization/admin/payouts/${id}/reveal`),
}
