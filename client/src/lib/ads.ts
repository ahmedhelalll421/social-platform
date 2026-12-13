import { request } from './api'

/**
 * Ads API (paid campaigns + boost-live). Built in parallel with the
 * backend — normalize camelCase/snake_case defensively, and only ever
 * show counts the server returned.
 */

export type AdPlacement = 'home' | 'reels'

export interface Ad {
  id: number
  campaignId: number
  type: string
  title: string
  body: string
  mediaUrl: string | null
  mediaKind: 'image' | 'video' | null
  ctaLabel: string
  ctaUrl: string | null
  liveId: number | null
  advertiserName: string | null
  advertiserAvatar: string | null
  why: string | null
  raw: Record<string, unknown>
}

export interface AdCampaign {
  id: number
  type: string
  title: string
  body: string
  mediaUrl: string | null
  ctaLabel: string | null
  ctaUrl: string | null
  placement: string
  status: string
  budgetEgp: number | null
  spentEgp: number | null
  coins: number | null
  liveId: number | null
  impressions: number | null
  clicks: number | null
  createdAt: string | null
  raw: Record<string, unknown>
}

export interface AdCampaignStats {
  impressions: number | null
  clicks: number | null
  ctr: number | null
  spentEgp: number | null
  budgetEgp: number | null
  remainingEgp: number | null
  status: string | null
  raw: Record<string, unknown>
}

type Raw = Record<string, any>

const num = (...vals: unknown[]): number | null => {
  for (const v of vals) {
    if (typeof v === 'number' && Number.isFinite(v)) return v
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v)
  }
  return null
}
const str = (...vals: unknown[]): string | null => {
  for (const v of vals) if (typeof v === 'string' && v.trim() !== '') return v
  return null
}
const egp = (r: Raw, egpKeys: string[], piastreKeys: string[]): number | null => {
  const direct = num(...egpKeys.map((k) => r[k]))
  if (direct !== null) return direct
  const p = num(...piastreKeys.map((k) => r[k]))
  return p === null ? null : p / 100
}

export function normalizeAd(raw: Raw | null | undefined): Ad | null {
  if (!raw || typeof raw !== 'object') return null
  const r = (raw.ad && typeof raw.ad === 'object' ? raw.ad : raw.campaign && typeof raw.campaign === 'object' ? raw.campaign : raw) as Raw
  const id = num(r.id, r.adId, r.ad_id, r.campaignId, r.campaign_id)
  if (!id) return null
  const mediaUrl = str(r.mediaUrl, r.media_url, r.imageUrl, r.image_url, r.videoUrl, r.video_url, r.coverUrl, r.cover_url)
  const kindRaw = str(r.mediaKind, r.media_kind, r.mediaType, r.media_type)
  const advertiser = (r.advertiser ?? r.creator ?? r.host ?? r.user ?? {}) as Raw
  return {
    id,
    campaignId: num(r.campaignId, r.campaign_id, r.id) ?? id,
    type: str(r.type) ?? 'paid',
    title: str(r.title, r.headline) ?? 'Sponsored',
    body: str(r.body, r.description, r.text) ?? '',
    mediaUrl,
    mediaKind: kindRaw === 'video' || (mediaUrl ? /\.(mp4|webm|mov)(\?|$)/i.test(mediaUrl) : false)
      ? 'video'
      : mediaUrl ? 'image' : null,
    ctaLabel: str(r.ctaLabel, r.cta_label, r.cta) ?? (num(r.liveId, r.live_id) ? 'Watch live' : 'Learn more'),
    ctaUrl: str(r.ctaUrl, r.cta_url, r.url, r.linkUrl, r.link_url),
    liveId: num(r.liveId, r.live_id),
    advertiserName: str(advertiser.displayName, advertiser.display_name, advertiser.name, advertiser.username, r.advertiserName, r.advertiser_name),
    advertiserAvatar: str(advertiser.avatarUrl, advertiser.avatar_url),
    why: str(r.why, r.whyThisAd, r.why_this_ad, r.reason, r.targetingReason),
    raw: r,
  }
}

export function normalizeCampaign(raw: Raw): AdCampaign {
  const r = (raw?.campaign && typeof raw.campaign === 'object' ? raw.campaign : raw) ?? {}
  const stats = (r.stats ?? {}) as Raw
  return {
    id: num(r.id, r.campaignId, r.campaign_id) ?? 0,
    type: str(r.type) ?? 'paid',
    title: str(r.title) ?? 'Campaign',
    body: str(r.body, r.description) ?? '',
    mediaUrl: str(r.mediaUrl, r.media_url),
    ctaLabel: str(r.ctaLabel, r.cta_label),
    ctaUrl: str(r.ctaUrl, r.cta_url),
    placement: str(r.placement) ?? 'home',
    status: (str(r.status) ?? 'pending').toLowerCase(),
    budgetEgp: egp(r, ['budgetEgp', 'budget_egp', 'budget'], ['budgetPiastres', 'budget_piastres']),
    spentEgp: egp({ ...stats, ...r }, ['spentEgp', 'spent_egp', 'spent'], ['spentPiastres', 'spent_piastres']),
    coins: num(r.coins, r.coinBudget, r.coin_budget),
    liveId: num(r.liveId, r.live_id),
    impressions: num(r.impressions, stats.impressions, r.impressionCount, r.impression_count),
    clicks: num(r.clicks, stats.clicks, r.clickCount, r.click_count),
    createdAt: str(r.createdAt, r.created_at),
    raw: r,
  }
}

function normalizeStats(raw: Raw): AdCampaignStats {
  const r = (raw?.stats && typeof raw.stats === 'object' ? { ...raw, ...raw.stats } : raw) ?? {}
  const impressions = num(r.impressions, r.impressionCount, r.impression_count)
  const clicks = num(r.clicks, r.clickCount, r.click_count)
  return {
    impressions,
    clicks,
    // Server sends ctr as a fraction and ctr_percent as a percent.
    ctr: num(r.ctr_percent, r.ctrPercent)
      ?? (num(r.ctr) !== null ? (num(r.ctr) as number) * ((num(r.ctr) as number) <= 1 ? 100 : 1) : null)
      ?? (impressions && clicks !== null && impressions > 0 ? (clicks / impressions) * 100 : null),
    spentEgp: egp(r, ['spentEgp', 'spent_egp', 'spent'], ['spentPiastres', 'spent_piastres']),
    budgetEgp: egp(r, ['budgetEgp', 'budget_egp', 'budget'], ['budgetPiastres', 'budget_piastres']),
    remainingEgp: egp(r, ['remainingEgp', 'remaining_egp', 'remaining'], ['remainingPiastres', 'remaining_piastres']),
    status: str(r.status),
    raw: r,
  }
}

export interface CreateCampaignBody {
  type: 'paid' | 'boost_live'
  title: string
  body?: string
  mediaUrl?: string | null
  ctaLabel?: string
  ctaUrl?: string
  placement: AdPlacement | 'both'
  mediaType?: 'image' | 'video'
  budgetEgp?: number
  paymentTxn?: string
  liveId?: number
  coins?: number
}

export const adsApi = {
  next: (placement: AdPlacement, contextCreatorId?: number) => {
    const q = new URLSearchParams({ placement })
    if (contextCreatorId) q.set('contextCreatorId', String(contextCreatorId))
    return request<Raw>(`/api/ads/next?${q.toString()}`).then((d) => normalizeAd(d?.ad ?? d))
  },
  impression: (id: number, placement: AdPlacement, contextCreatorId?: number) =>
    request(`/api/ads/${id}/impression`, { method: 'POST', body: { placement, contextCreatorId } }).catch(() => {}),
  click: (id: number) => request(`/api/ads/${id}/click`, { method: 'POST', body: {} }).catch(() => {}),
  createCampaign: (body: CreateCampaignBody) =>
    request<Raw>('/api/ads/campaigns', { method: 'POST', body }).then(normalizeCampaign),
  myCampaigns: () =>
    request<Raw>('/api/ads/campaigns/mine').then((d) => {
      const rows: Raw[] = Array.isArray(d) ? d : d?.campaigns ?? d?.items ?? d?.data ?? []
      return rows.map(normalizeCampaign).filter((c) => c.id > 0)
    }),
  campaignStats: (id: number) => request<Raw>(`/api/ads/campaigns/${id}/stats`).then(normalizeStats),
  setCampaignStatus: (id: number, status: 'active' | 'paused') =>
    request<Raw>(`/api/ads/campaigns/${id}`, { method: 'PATCH', body: { status } }).then(normalizeCampaign),
}
