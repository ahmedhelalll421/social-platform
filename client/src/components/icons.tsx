import type { SVGProps } from 'react'

type P = SVGProps<SVGSVGElement> & { size?: number }

function base({ size = 22, ...props }: P) {
  return {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    ...props,
  }
}

export const IconHome = (p: P) => (
  <svg {...base(p)}><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /><path d="M9.5 21v-6h5v6" /></svg>
)
export const IconFilm = (p: P) => (
  <svg {...base(p)}><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M7.5 4v16M17 4v16M3 9h4.5M3 15h4.5M16.5 9H21M16.5 15H21" /></svg>
)
export const IconPenSquare = (p: P) => (
  <svg {...base(p)}><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
)
export const IconClapperboard = (p: P) => (
  <svg {...base(p)}><path d="m3.5 9.5 1-4.2A2 2 0 0 1 6.9 3.8l11.6 2.7a2 2 0 0 1 1.5 2.4l-1 4.1" /><path d="M3.5 9.5h17V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z" /><path d="m7.5 5 2.8 4.5M12.5 6.2l2.8 4.3M17.5 7.4l1.6 2.6" /><path d="m10.5 12.8 4.5 2.7-4.5 2.7Z" fill="currentColor" stroke="none" /></svg>
)
export const IconStory = (p: P) => (
  <svg {...base(p)}><circle cx="12" cy="12" r="8.5" strokeDasharray="3.2 2.4" /><path d="M12 8.5v7M8.5 12h7" /></svg>
)
export const IconCompass = (p: P) => (
  <svg {...base(p)}><circle cx="12" cy="12" r="9" /><path d="m15.5 8.5-2 5-5 2 2-5z" /></svg>
)
export const IconUsers = (p: P) => (
  <svg {...base(p)}><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5" /><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M17.5 15.4c2 .6 3.5 2.1 4 4.6" /></svg>
)
export const IconChat = (p: P) => (
  <svg {...base(p)}><path d="M21 12a8 8 0 0 1-8 8H4l2.3-2.9A8 8 0 1 1 21 12Z" /><path d="M8.5 11h.01M12 11h.01M15.5 11h.01" /></svg>
)
export const IconBell = (p: P) => (
  <svg {...base(p)}><path d="M18 9a6 6 0 1 0-12 0c0 6-2.5 7-2.5 7h17S18 15 18 9" /><path d="M10 20a2.2 2.2 0 0 0 4 0" /></svg>
)
export const IconSearch = (p: P) => (
  <svg {...base(p)}><circle cx="11" cy="11" r="7" /><path d="m20.5 20.5-4.6-4.6" /></svg>
)
export const IconPlus = (p: P) => (
  <svg {...base(p)}><path d="M12 5v14M5 12h14" /></svg>
)
export const IconSun = (p: P) => (
  <svg {...base(p)}><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5 5l1.4 1.4M17.6 17.6 19 19M19 5l-1.4 1.4M6.4 17.6 5 19" /></svg>
)
export const IconMoon = (p: P) => (
  <svg {...base(p)}><path d="M20 13.5A8.5 8.5 0 0 1 10.5 4 8.5 8.5 0 1 0 20 13.5Z" /></svg>
)
export const IconSettings = (p: P) => (
  <svg {...base(p)}><circle cx="12" cy="12" r="3.2" /><path d="M19 12a7 7 0 0 0-.15-1.4l2-1.5-2-3.4-2.3 1a7 7 0 0 0-2.4-1.4L13.8 2h-3.6l-.35 2.6a7 7 0 0 0-2.4 1.4l-2.3-1-2 3.4 2 1.5A7 7 0 0 0 5 12c0 .5.05.9.15 1.4l-2 1.5 2 3.4 2.3-1a7 7 0 0 0 2.4 1.4l.35 2.6h3.6l.35-2.6a7 7 0 0 0 2.4-1.4l2.3 1 2-3.4-2-1.5c.1-.5.15-.9.15-1.4Z" /></svg>
)
export const IconKey = (p: P) => (
  <svg {...base(p)}><circle cx="8" cy="15.5" r="4.5" /><path d="M11.2 12.3 20 3.5M16.5 7l3 3M13.8 9.7l2.2 2.2" /></svg>
)
export const IconX = (p: P) => (
  <svg {...base(p)}><path d="M6 6l12 12M18 6 6 18" /></svg>
)
export const IconHeart = (p: P) => (
  <svg {...base(p)}><path d="M12 20.5C7 16.5 3 13.3 3 9.3 3 6.4 5.2 4.5 7.7 4.5c1.7 0 3.3.9 4.3 2.4 1-1.5 2.6-2.4 4.3-2.4 2.5 0 4.7 1.9 4.7 4.8 0 4-4 7.2-9 11.2Z" /></svg>
)
export const IconHeartFilled = (p: P) => (
  <svg {...base(p)} fill="currentColor" stroke="none"><path d="M12 20.5C7 16.5 3 13.3 3 9.3 3 6.4 5.2 4.5 7.7 4.5c1.7 0 3.3.9 4.3 2.4 1-1.5 2.6-2.4 4.3-2.4 2.5 0 4.7 1.9 4.7 4.8 0 4-4 7.2-9 11.2Z" /></svg>
)
export const IconComment = (p: P) => (
  <svg {...base(p)}><path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5c-1.5 0-3-.4-4.2-1.1L3 20l1.1-5.3A8.5 8.5 0 1 1 21 11.5Z" /></svg>
)
export const IconShare = (p: P) => (
  <svg {...base(p)}><path d="M13 5.5 20 12l-7 6.5V15c-5 0-8.5 1.5-10.5 4.5C3 15 6 9.5 13 9z" /></svg>
)
export const IconRepeat = (p: P) => (
  <svg {...base(p)}><path d="m17 2 3.5 3.5L17 9" /><path d="M3.5 11V9.5a3.5 3.5 0 0 1 3.5-3.5h13.5" /><path d="m7 22-3.5-3.5L7 15" /><path d="M20.5 13v1.5a3.5 3.5 0 0 1-3.5 3.5H3.5" /></svg>
)
export const IconEye = (p: P) => (
  <svg {...base(p)}><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="3" /></svg>
)
export const IconBookmark = (p: P) => (
  <svg {...base(p)}><path d="M6.5 3.5h11V21L12 17.2 6.5 21z" /></svg>
)
export const IconBookmarkFilled = (p: P) => (
  <svg {...base(p)} fill="currentColor" stroke="none"><path d="M6.5 3.5h11V21L12 17.2 6.5 21z" /></svg>
)
export const IconDots = (p: P) => (
  <svg {...base(p)}><path d="M12 5h.01M12 12h.01M12 19h.01" strokeWidth={2.6} /></svg>
)
export const IconPhone = (p: P) => (
  <svg {...base(p)}><path d="M5 4h4l1.5 4.5L8 10a12 12 0 0 0 6 6l1.5-2.5L20 15v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2Z" /></svg>
)
export const IconVideo = (p: P) => (
  <svg {...base(p)}><rect x="2.5" y="6" width="13" height="12" rx="3" /><path d="m15.5 10.5 6-3.5v10l-6-3.5" /></svg>
)
export const IconSend = (p: P) => (
  <svg {...base(p)}><path d="M21 3 10 14M21 3l-7 18-4-7-7-4z" /></svg>
)
export const IconImage = (p: P) => (
  <svg {...base(p)}><rect x="3" y="4" width="18" height="16" rx="3" /><circle cx="9" cy="10" r="1.8" /><path d="m4.5 18 5-5 3 3 3.5-3.5L20.5 17" /></svg>
)
export const IconCheck = (p: P) => (
  <svg {...base(p)}><path d="m4.5 12.5 5 5 10-11" /></svg>
)
export const IconVerified = (p: P) => (
  <svg {...base(p)} fill="currentColor" stroke="none"><path d="M12 1.8 14.6 4l3.5-.4 1.3 3.2 3.1 1.7-1 3.4 1 3.4-3.1 1.7-1.3 3.2-3.5-.4L12 22.2 9.4 20l-3.5.4-1.3-3.2-3.1-1.7 1-3.4-1-3.4 3.1-1.7 1.3-3.2 3.5.4zm-1.2 12.3 5.2-5.2-1.2-1.2-4 4-1.9-1.9-1.2 1.2z" /></svg>
)
export const IconChevronLeft = (p: P) => (
  <svg {...base(p)}><path d="m14.5 5.5-7 6.5 7 6.5" /></svg>
)
export const IconChevronRight = (p: P) => (
  <svg {...base(p)}><path d="m9.5 5.5 7 6.5-7 6.5" /></svg>
)
export const IconDownload = (p: P) => (
  <svg {...base(p)}><path d="M12 3.5v11M7.5 10.5 12 15l4.5-4.5" /><path d="M4.5 16.5v2A2.5 2.5 0 0 0 7 21h10a2.5 2.5 0 0 0 2.5-2.5v-2" /></svg>
)
export const IconFlag = (p: P) => (
  <svg {...base(p)}><path d="M5 21V4" /><path d="M5 4.5c4-2.2 7 2 12 0v9c-5 2-8-2.2-12 0" /></svg>
)
export const IconTrash = (p: P) => (
  <svg {...base(p)}><path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13" /><path d="M10 11v6M14 11v6" /></svg>
)
export const IconEyeOff = (p: P) => (
  <svg {...base(p)}><path d="M3 3l18 18" /><path d="M10.6 5.1A9.8 9.8 0 0 1 12 5c7 0 10 7 10 7a17 17 0 0 1-2.9 3.9M6.6 6.6A16 16 0 0 0 2 12s3 7 10 7a9.6 9.6 0 0 0 5.4-1.6" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></svg>
)
export const IconLogout = (p: P) => (
  <svg {...base(p)}><path d="M14 4h-8v16h8" /><path d="M10 12h11M18 8.5 21.5 12 18 15.5" /></svg>
)
export const IconPlay = (p: P) => (
  <svg {...base(p)}><path d="M7 4.5v15l13-7.5z" fill="currentColor" stroke="none" /></svg>
)
export const IconMic = (p: P) => (
  <svg {...base(p)}><rect x="9" y="2.5" width="6" height="12" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></svg>
)
export const IconGlobe = (p: P) => (
  <svg {...base(p)}><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3Z" /></svg>
)
export const IconLock = (p: P) => (
  <svg {...base(p)}><rect x="4.5" y="10.5" width="15" height="10" rx="2.5" /><path d="M8 10.5V7a4 4 0 0 1 8 0v3.5" /></svg>
)
export const IconPin = (p: P) => (
  <svg {...base(p)}><path d="M12 21s-6.5-5.4-6.5-10.5a6.5 6.5 0 0 1 13 0C18.5 15.6 12 21 12 21Z" /><circle cx="12" cy="10.5" r="2.3" /></svg>
)
export const IconBriefcase = (p: P) => (
  <svg {...base(p)}><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /><path d="M3 12h18" /></svg>
)
export const IconGraduation = (p: P) => (
  <svg {...base(p)}><path d="m2 9 10-5 10 5-10 5L2 9Z" /><path d="M6 11.5V16c0 1.7 2.7 3 6 3s6-1.3 6-3v-4.5" /><path d="M22 9v5" /></svg>
)
export const IconLink = (p: P) => (
  <svg {...base(p)}><path d="M10 14a5 5 0 0 0 7.1 0l2.4-2.4a5 5 0 0 0-7.1-7.1L11 5.9" /><path d="M14 10a5 5 0 0 0-7.1 0l-2.4 2.4a5 5 0 0 0 7.1 7.1L13 18.1" /></svg>
)
export const IconTrending = (p: P) => (
  <svg {...base(p)}><path d="m3 17 6-6 4 4 8-8" /><path d="M15 7h6v6" /></svg>
)
export const IconHash = (p: P) => (
  <svg {...base(p)}><path d="M9 3.5 7 20.5M17 3.5l-2 17M4.5 8.5h16M3.5 15.5h16" /></svg>
)
export const IconUserPlus = (p: P) => (
  <svg {...base(p)}><circle cx="10" cy="8" r="3.5" /><path d="M3.5 20c.8-3.2 3.4-5 6.5-5 1.4 0 2.7.4 3.8 1" /><path d="M18.5 14v6M15.5 17h6" /></svg>
)
export const IconShield = (p: P) => (
  <svg {...base(p)}><path d="M12 2.5 4.5 5.5v6c0 4.6 3.2 8 7.5 9.5 4.3-1.5 7.5-4.9 7.5-9.5v-6z" /><path d="m8.8 12 2.2 2.2 4.2-4.4" /></svg>
)
export const IconSparkles = (p: P) => (
  <svg {...base(p)}><path d="M12 3.5 13.8 9l5.7 1.8-5.7 1.8L12 18.1l-1.8-5.5L4.5 10.8 10.2 9z" /><path d="M18.5 15.5l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z" /></svg>
)
export const IconFileText = (p: P) => (
  <svg {...base(p)}><path d="M13.5 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-9.5z" /><path d="M13.5 3.5v5h5" /><path d="M9 12.5h6M9 16h6" /></svg>
)
export const IconPaperclip = (p: P) => (
  <svg {...base(p)}><path d="m20 11.5-8.5 8.5a5 5 0 0 1-7-7L13 4.5a3.5 3.5 0 0 1 5 5L9.5 18a2 2 0 0 1-2.8-2.8L14.5 7.5" /></svg>
)
export const IconBellOff = (p: P) => (
  <svg {...base(p)}><path d="M3 3l18 18" /><path d="M10.7 5.1A6 6 0 0 1 18 9c0 3 .8 5 1.6 6.3M6.3 6.4C4.7 7.9 4 9.6 4 11.5" /><path d="M6 16.5h9.5M10 20a2.2 2.2 0 0 0 4 0" /></svg>
)
export const IconArchive = (p: P) => (
  <svg {...base(p)}><rect x="3" y="4" width="18" height="5" rx="1" /><path d="M5 9v10a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19V9" /><path d="M10 13h4" /></svg>
)
export const IconMicOff = (p: P) => (
  <svg {...base(p)}><path d="M3 3l18 18" /><path d="M9 5.5v6M12 2.5a3 3 0 0 1 3 3v5.5M15.5 11a6.5 6.5 0 0 1-1.6 4.2M12 17.5V21" /><path d="M9 11.5a3 3 0 0 0 5.2 2" /></svg>
)
export const IconVideoOff = (p: P) => (
  <svg {...base(p)}><path d="M3 3l18 18" /><path d="M10.7 6H14a3 3 0 0 1 3 3v2.5M6.5 6.5A3 3 0 0 0 5.5 9v6a3 3 0 0 0 3 3h3.4" /><path d="m15.5 10.5 6-3.5v10l-6-3.5" /></svg>
)
export const IconVolume = (p: P) => (
  <svg {...base(p)}><path d="M4 9.5v5h3.5L12 19V5L7.5 9.5z" /><path d="M15.5 9a4.5 4.5 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" /></svg>
)
export const IconVolumeOff = (p: P) => (
  <svg {...base(p)}><path d="M4 9.5v5h3.5L12 19V5L7.5 9.5z" /><path d="m16.5 9.5 5 5M21.5 9.5l-5 5" /></svg>
)

export const IconEdit = (p: P) => (
  <svg {...base(p)}><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
)
export const IconMoreHorizontal = (p: P) => (
  <svg {...base(p)}><circle cx="5" cy="12" r="1.15" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.15" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.15" fill="currentColor" stroke="none" /></svg>
)
export const IconGrid = (p: P) => (
  <svg {...base(p)}><rect x="3.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="3.5" y="13.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="13.5" width="7" height="7" rx="1.5" /></svg>
)
export const IconPlayCircle = (p: P) => (
  <svg {...base(p)}><circle cx="12" cy="12" r="9" /><path d="m10 8.5 5 3.5-5 3.5z" fill="currentColor" stroke="none" /></svg>
)
export const IconUser = (p: P) => (
  <svg {...base(p)}><circle cx="12" cy="8" r="4" /><path d="M4.5 20.5c1-3.8 4-5.7 7.5-5.7s6.5 1.9 7.5 5.7" /></svg>
)
export const IconBan = (p: P) => (
  <svg {...base(p)}><circle cx="12" cy="12" r="9" /><path d="m5.8 5.8 12.4 12.4" /></svg>
)
export const IconPauseCircle = (p: P) => (
  <svg {...base(p)}><circle cx="12" cy="12" r="9" /><path d="M9.5 8.5v7M14.5 8.5v7" /></svg>
)
export const IconGift = (p: P) => (
  <svg {...base(p)}><rect x="3.5" y="8" width="17" height="4" rx="1" /><path d="M5.5 12v8h13v-8M12 8v12" /><path d="M12 8c-4.5 0-5.5-4.5-3-4.5C11 3.5 12 8 12 8Zm0 0c4.5 0 5.5-4.5 3-4.5C13 3.5 12 8 12 8Z" /></svg>
)
export const IconTarget = (p: P) => (
  <svg {...base(p)}><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" /></svg>
)
export const IconWallet = (p: P) => (
  <svg {...base(p)}><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h12A2.5 2.5 0 0 1 20 7.5v9A2.5 2.5 0 0 1 17.5 19h-12A2.5 2.5 0 0 1 3 16.5v-9Z" /><path d="M3 7.5 16.5 5.6" /><path d="M16.5 12.5h.01" strokeWidth={2.6} /></svg>
)
export const IconCoin = (p: P) => (
  <svg {...base(p)}><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4.5" /></svg>
)
export const IconCrown = (p: P) => (
  <svg {...base(p)}><path d="m3.5 18 1.6-9.5L10 13l2-6.5L14 13l4.9-4.5L20.5 18h-17Z" /><path d="M4.5 21h15" /></svg>
)


export const IconLive = (p: P) => (
  <svg {...base(p)}><circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" /><path d="M7.5 7.5a6.4 6.4 0 0 0 0 9M16.5 7.5a6.4 6.4 0 0 1 0 9M4.8 4.8a10.2 10.2 0 0 0 0 14.4M19.2 4.8a10.2 10.2 0 0 1 0 14.4" /></svg>
)
export const IconFlipCamera = (p: P) => (
  <svg {...base(p)}><path d="M20.5 12a8.5 8.5 0 1 1-2.5-6" /><path d="M21 3.5v4h-4" /><path d="m9.5 9.5 5 5M14.5 9.5l-5 5" /></svg>
)
export const IconTrophy = (p: P) => (
  <svg {...base(p)}><path d="M7 4h10v5a5 5 0 0 1-10 0z" /><path d="M7 5.5H4a3 3 0 0 0 3.2 4M17 5.5h3a3 3 0 0 1-3.2 4" /><path d="M12 14v3M8.5 20.5h7M10 17h4l.7 3.5H9.3z" /></svg>
)
export const IconMegaphone = (p: P) => (
  <svg {...base(p)}><path d="m3.5 10.5 14-5v13l-14-5z" /><path d="M7 14.5V19a1.8 1.8 0 0 0 3.6 0v-3.2M20.5 9.5a4 4 0 0 1 0 5" /></svg>
)
export const IconChart = (p: P) => (
  <svg {...base(p)}><path d="M4 20.5h16.5" /><path d="M7.5 20v-6M12 20V7M16.5 20v-9.5" /></svg>
)
export const IconClock = (p: P) => (
  <svg {...base(p)}><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></svg>
)

export function Logo({ size = 40 }: { size?: number }) {
  return (
    <span
      className="inline-flex items-center justify-center rounded-[28%] bg-gradient-to-br from-brand-500 via-brand-600 to-accent-500 text-white shadow-brand shadow-inset-top ring-1 ring-black/5"
      style={{ width: size, height: size }}
    >
      <svg width={size * 0.6} height={size * 0.6} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
        <path d="M12 2.5 14.2 9.2l6.7 1.3-6.7 1.3L12 18.5l-2.2-6.7-6.7-1.3 6.7-1.3z" />
        <path d="M18.5 15.5l.8 2.3 2.3.8-2.3.8-.8 2.3-.8-2.3-2.3-.8 2.3-.8z" opacity=".85" />
      </svg>
    </span>
  )
}
