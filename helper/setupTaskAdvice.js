// Use the catalog service key and action key, never the display label or an instance ID.
const pathsIfNeeded = 'Skip this optional check if the service uses an API and never reads media files directly.'
const playbackPaths = 'Choose a known playable file using the library path visible to the server and keep the sample read small.'
const importPaths = 'Compare the completed download path with the library path as seen by this instance before testing an import.'

const recipes = {
  sportarr: {
    account: 'Keep Sportarr administration separate from replay viewing and verify that a signed-out browser cannot reach its settings.',
    sports_library: 'Check the event date and league on one replay so similarly named fixtures land in the right season.',
    consumer_paths: 'Pick a replay from a dated event folder and check the path Sportarr sees before testing library imports.',
  },
  chaptarr: {
    account: 'Use a unique Chaptarr administrator password and keep automation credentials separate from the interactive login.',
    library: 'Check one title available in both formats to make sure the ebook and audiobook land in separate folders.',
    indexers: 'Assign a distinct download category to each book format and compare the completed paths reported by the client.',
    audiobookshelf: 'Match a single author and title folder on both sides, especially if Chaptarr and Audiobookshelf use different mount names.',
    consumer_paths: 'Use a sample chapter and a sample ebook to check each library root independently.',
  },
  sabnzbd: {
    server: 'Count connections used by other clients against the provider limit and keep certificate validation enabled.',
    storage: 'Allow room for both the downloaded archive and its unpacked contents during the same job.',
    clients: 'Give each destination a distinct category so one application cannot accidentally import another application’s completed jobs.',
    consumer_paths: 'Check a completed file inside its category folder before comparing the path with the importing app.',
  },
  plex: {
    account: 'Compare the server name and library list in Plex before claiming anything, especially after restoring a backup.',
    sharing: 'Check the library list from a viewer account before inviting more people or changing remote access.',
    consumer_paths: playbackPaths,
  },
  jellyfin: {
    account: 'Create a separate everyday viewer profile so routine playback does not require the Jellyfin administrator account.',
    protection: 'Give the protection integration a recognizable key name so it can be rotated independently of other Jellyfin clients.',
    devices: 'Compare direct play and a short transcode in the playback dashboard to see which workload actually uses the GPU.',
    consumer_paths: playbackPaths,
  },
  emby: {
    account: 'Check that you can sign in to the intended Emby server again before closing the original setup session.',
    protection: 'Compare the library names reported by the protection check with the Emby libraries that rely on remote storage.',
    consumer_paths: playbackPaths,
  },
  silo: {
    account: 'Verify a fresh sign-in to the intended Silo account before ending your current administrator session.',
    protection: 'Match each protected library to its actual mount and review the active protection status before relying on outage handling.',
    consumer_paths: 'Check a known file under each protected mount while it is healthy and authorize remote reads only when needed.',
  },
  audiobookshelf: {
    account: 'Keep the root account for administration and use individual listener accounts to keep playback progress separate.',
    consumer_paths: 'Pick a chapter in a nested author and book folder to check access beyond the library root.',
  },
  infinidysk: {
    indexers: 'Check that a search in the intended Arr instance returns the expected Usenet category before tracing download issues.',
    consumer_paths: 'Compare the path exposed by InfiniDysk with the path visible inside the app that imports the file.',
  },
  decypharr: {
    indexers: 'Trace a search from the requesting Arr instance back to its indexer before troubleshooting the Decypharr download queue.',
    consumer_paths: 'Check the resolved file behind a sample link from the importing app as well as from Decypharr.',
  },
  altmount: {
    account: 'Keep administrative access separate from WebDAV clients and review which clients actually need write access.',
    import: 'For a symlink, check that its destination resolves inside the player, and for STRM check that the player can reach the stream origin.',
    consumer_paths: 'Check one existing file beneath the mount from AltMount and separately from the service that plays it.',
  },
  cli_debrid: {
    native_setup: 'Start with one source in Clyde and compare a single result with the intended library before adding more scrapers.',
    consumer_paths: 'Check that a library link created by Clyde resolves to the same media file from the playback server.',
  },
  riven_backend: {
    content: 'Compare one familiar title against the ranking rules to spot language or quality filters that exclude every result.',
    consumer_paths: 'Check a resolved Riven library link from the backend and again from the media server that follows it.',
  },
  riven_frontend: {
    origin: 'Compare the scheme, hostname and port in the browser after redirects with the origin registered for Riven.',
    consumer_paths: pathsIfNeeded,
  },
  prowlarr: {
    indexers: 'Review category support and request limits for each indexer before sharing it across multiple applications.',
    arr_connection: 'Check which indexers match this instance’s tags and whether synchronization would overwrite settings you maintain in the Arr app.',
    consumer_paths: pathsIfNeeded,
  },
  profilarr: {
    profiles: 'Keep a copy of the current profile scores and compare the upgrade cutoff on one profile before a broader sync.',
    arr_connection: 'Check the destination instance and compare existing profile names so a sync cannot silently target the wrong library.',
    consumer_paths: pathsIfNeeded,
  },
  neutarr: {
    policy: 'Start with a small backlog window and check request usage before increasing the search rate.',
    arr_connection: 'Check this instance for overlapping scheduled searches from other tools before assigning a NeutArr job.',
    consumer_paths: pathsIfNeeded,
  },
  cleanuparr: {
    policy: 'Review how the rules handle paused jobs and slow downloads before allowing any automated queue changes.',
    arr_connection: 'Compare the selected instance’s queue categories with the intended cleanup scope and check exclusions for protected jobs.',
    consumer_paths: 'Use an existing sample in the intended queue folder and remember that a successful read says nothing about deletion rights.',
  },
  bazarr: {
    languages: 'Check whether one multilingual title needs forced subtitles, full subtitles or both before applying a language profile widely.',
    arr_connection: 'Compare the media path reported by the selected Arr instance with the path Bazarr sees for the same title.',
    consumer_paths: 'Check a video and an existing subtitle beside it before troubleshooting path mappings or subtitle providers.',
  },
  maintainerr: {
    rules: 'Check the preview for recently added titles and shared favorites that should stay outside the retention rule.',
    arr_connection: 'Verify that one previewed title belongs to the intended Arr instance and library before assigning a retention policy.',
    consumer_paths: pathsIfNeeded,
  },
  seerr: {
    account: 'Review request limits and approval requirements from a regular user’s perspective before inviting additional viewers.',
    arr_connection: 'Check that standard and 4K requests point to the intended quality profile and root folder for this instance.',
    consumer_paths: pathsIfNeeded,
  },
  pulsarr: {
    account: 'Confirm which Plex identity owns the watchlist before linking it to the Pulsarr administrator.',
    metadata: 'Check a known title and release year in Pulsarr to distinguish a metadata lookup issue from a watchlist issue.',
    watchlists: 'Compare a small watchlist with your existing library to catch duplicate requests before enabling scheduled processing.',
    arr_connection: 'Check where one movie and one series would be routed, including any rules that override the default instance.',
    consumer_paths: pathsIfNeeded,
  },
  navidrome: {
    music_setup: 'Compare album artist and disc number tags on a multi-disc release if Navidrome splits it into separate albums.',
    consumer_paths: 'Check one track nested beneath an artist and album folder using Navidrome’s view of the music library.',
  },
  kavita: {
    reader_setup: 'Check how Kavita groups two volumes of the same series before importing a large collection.',
    consumer_paths: 'Choose a volume inside a series folder to confirm Kavita can read beyond the top-level books directory.',
  },
  kometa: {
    metadata_setup: 'Match each YAML library name exactly to Plex and keep a copy of the previous configuration before the next run.',
    consumer_paths: 'If Kometa uses local artwork, check a single image under the configured asset directory.',
  },
  tautulli: {
    account: 'Verify the linked Plex server name and time zone so the first playback record appears under the expected server and date.',
    notifications: 'Preview a notification for private usernames or viewing details before choosing a shared destination.',
    consumer_paths: pathsIfNeeded,
  },
  mediastorm: {
    sources: 'Check one source against a known authorized title and verify that it returns a usable media stream.',
    metadata: 'Look up one title and compare the title, year and preferred language with the source record.',
    account: 'Save the replacement credential in a password manager and verify a new sign-in before ending the initial session.',
    providers: 'Check metadata lookup and source availability separately so a missing title can be traced to the right provider.',
    consumer_paths: playbackPaths,
  },
  aiostreams: {
    addons: 'Treat the personalized installation URL as private and verify the configured addon appears in the intended Stremio profile.',
    backend_presets: 'Review each preset for duplicate providers and confirm its endpoint is reachable from AIOStreams before combining presets.',
    consumer_paths: pathsIfNeeded,
  },
  authelia: {
    bootstrap: 'Check that the portal hostname falls within the configured cookie domain and that the notifier can reach the intended mailbox.',
    enrollment: 'Keep the current session open while confirming the new factor works in a separate browser session.',
    consumer_paths: pathsIfNeeded,
  },
  traefik_proxy_admin: {
    account: 'Keep the administration dashboard private and review the authentication policy for each proposed route before publishing it.',
    consumer_paths: pathsIfNeeded,
  },
  cloudflared: {
    public_route: 'Check that the published hostname reaches the intended application and presents the expected access policy before sharing the URL.',
    consumer_paths: pathsIfNeeded,
  },
  pgadmin: {
    login: 'Name each saved connection clearly and check the active database and role before using the query tool.',
    postgres_connection: 'Compare the registered host, port and maintenance database with the intended PostgreSQL instance before saving a duplicate connection.',
    consumer_paths: pathsIfNeeded,
  },
  zilean: {
    population: 'Compare the indexed item count over time and try one known title once ingestion has progressed.',
    consumer_paths: pathsIfNeeded,
  },
  zurg: {
    scan: 'Check one library update against the server’s scan history to catch duplicate notifications or repeated full scans.',
    consumer_paths: 'If Zurg serves files over WebDAV, verify the mounted path from the app that reads those files.',
  },
  rclone: {
    host_mount: 'Compare the mount path visible to the consuming app with the host mapping and check that the mount survives a normal service restart.',
    consumer_paths: 'Choose a small sample under the mount and allow a remote read only if contacting the storage provider is intended.',
  },
  postgres: {
    backups: 'Restore a backup into an isolated database and check a representative table before relying on the retention schedule.',
    consumer_paths: pathsIfNeeded,
  },
  radarr: {
    policy: 'Check movie language scores and upgrade limits on one title before applying the profile across the library.',
    workflow_test: 'Use one authorized movie and compare its final edition, quality and library folder with the requested profile.',
    consumer_paths: importPaths,
  },
  sonarr: {
    policy: 'Review the episode language and season monitoring defaults against a series you already follow.',
    workflow_test: 'Use one authorized episode and verify the series, season and episode number after import and library refresh.',
    consumer_paths: importPaths,
  },
  lidarr: {
    policy: 'Compare the album release types and quality cutoff to the editions you want to monitor.',
    workflow_test: 'Use one authorized album and compare its track count, disc numbers and artist folder with the selected release.',
    consumer_paths: importPaths,
  },
  whisparr: {
    policy: 'Keep the private root folder separate and verify which titles the monitoring policy includes.',
    workflow_test: 'Use one authorized title and verify that its import and playback remain confined to the intended private library.',
    consumer_paths: importPaths,
  },
  cli_battery: { consumer_paths: pathsIfNeeded },
  phalanx_db: { consumer_paths: pathsIfNeeded },
  traefik: { consumer_paths: pathsIfNeeded },
}

export function setupTaskAdvice(service, action) {
  if (typeof service !== 'string' || typeof action !== 'string') return ''
  const key = service === 'clyde' ? 'cli_debrid' : service
  if (!Object.hasOwn(recipes, key) || !Object.hasOwn(recipes[key], action)) return ''
  return recipes[key][action]
}
