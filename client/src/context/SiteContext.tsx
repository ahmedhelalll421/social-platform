import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { api } from '../lib/api'
import type { PublicSiteSettings } from '../lib/types'

const DEFAULTS: PublicSiteSettings = {
  site_name: 'Social',
  site_tagline: 'Connect · Share · Belong',
  registration_open: true,
  email_verification_required: true,
  maintenance_mode: false,
  maintenance_message: '',
  announcement_enabled: false,
  announcement_text: '',
  max_upload_mb: 50,
}

const SiteContext = createContext<{ site: PublicSiteSettings; refreshSite: () => void }>({
  site: DEFAULTS,
  refreshSite: () => {},
})

export function SiteProvider({ children }: { children: ReactNode }) {
  const [site, setSite] = useState<PublicSiteSettings>(DEFAULTS)
  const refreshSite = () => {
    api.siteSettings().then((s) => {
      setSite(s)
      if (s.site_name) document.title = s.site_name
    }).catch(() => {})
  }
  useEffect(refreshSite, [])
  return <SiteContext.Provider value={{ site, refreshSite }}>{children}</SiteContext.Provider>
}

export const useSite = () => useContext(SiteContext)
