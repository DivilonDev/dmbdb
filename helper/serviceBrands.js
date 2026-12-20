export const SERVICE_BRAND_ICONS = Object.freeze({
  plex: 'plex.svg', jellyfin: 'jellyfin.svg', emby: 'emby.svg', sonarr: 'sonarr.svg',
  radarr: 'radarr.svg', lidarr: 'lidarr.svg', readarr: 'readarr.svg', prowlarr: 'prowlarr.svg',
  bazarr: 'bazarr.png', overseerr: 'seerr.svg', jellyseerr: 'seerr.svg', seerr: 'seerr.svg',
  qbittorrent: 'qbittorrent.svg', sabnzbd: 'sabnzbd.svg',
  audiobookshelf: 'audiobookshelf.svg', traefik_proxy_admin: 'traefikproxy.svg',
  cli_debrid: 'clyde.svg', clyde: 'clyde.svg', kavita: 'kavita.svg',
})

const normalize = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '')

export const serviceBrandSlug = (service = {}) => {
  const key = String(service?.config_key || service?.key || '').toLowerCase()
  if (SERVICE_BRAND_ICONS[key]) return SERVICE_BRAND_ICONS[key]
  const normalizedKey = normalize(key)
  const keyMatch = Object.entries(SERVICE_BRAND_ICONS).find(([name]) => normalize(name) === normalizedKey)
  if (keyMatch) return keyMatch[1]
  const process = normalize(service?.process_name || service?.name)
  const match = Object.keys(SERVICE_BRAND_ICONS).sort((a, b) => normalize(b).length - normalize(a).length)
    .find(name => process.startsWith(normalize(name)))
  return match ? SERVICE_BRAND_ICONS[match] : ''
}

export const serviceBrandUrl = service => {
  const slug = serviceBrandSlug(service)
  return slug ? `/images/service-logos/${slug}` : ''
}
