// Chaptarr is one optional app, not an Arr instance with an inherited route.
const providers = new Set(['decypharr', 'infinidysk', 'altmount'])
const bookFields = [
  { key: 'audiobook_category', label: 'Audiobook category' },
  { key: 'ebook_category', label: 'Ebook category' },
  { key: 'audiobook_root', label: 'Audiobook root (optional)' },
  { key: 'ebook_root', label: 'Ebook root (optional)' },
  { key: 'use_prowlarr', label: 'Set up Prowlarr', toggle: true },
  { key: 'use_audiobookshelf', label: 'Set up Audiobookshelf', toggle: true },
]

export const isBookOption = key => key === 'core_service' || bookFields.some(field => field.key === key)

export function bookCoreChoices(meta, capabilities) {
  const choices = meta?.service_option_choices?.core_service
  if (capabilities?.setup_arrangements !== true || !meta?.service_options
    || typeof meta.service_options !== 'object' || !('core_service' in meta.service_options)
    || !Array.isArray(choices)) return []
  const byValue = new Map()
  for (const choice of choices) {
    if (typeof choice?.label !== 'string' || !choice.label.trim() || !providers.has(choice.value)) continue
    byValue.set(choice.value, { value: choice.value, label: choice.label })
  }
  return [...byValue.values()]
}

export function existingBookTarget(saved) {
  return saved?.enabled === true && saved.use_prowlarr === true && providers.has(saved.core_service)
}

function connectionError(options) {
  const categories = [options.audiobook_category, options.ebook_category]
  if (categories.some(name => typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name))) {
    return 'Use 1–64 letters, numbers, hyphens or underscores per category. Start with a letter or number.'
  }
  if (categories[0].toLowerCase() === categories[1].toLowerCase()) {
    return 'Choose different download categories for audiobooks and ebooks.'
  }
  const roots = []
  for (const path of [options.audiobook_root, options.ebook_root]) {
    if (!path) continue
    const root = typeof path === 'string' ? path.replace(/\/+$/, '') : ''
    if (!root.startsWith('/') || root.trim() !== root || /[\\\u0000-\u001f]/.test(root)
      || [...path].length > 1024 || root.split('/').slice(1).some(part => ['', '.', '..'].includes(part))) {
      return 'Use an absolute folder path inside DUMB for each custom root, or leave it blank.'
    }
    if (roots.some(other => root.startsWith(other + '/') || other.startsWith(root + '/'))) {
      return 'Use the same root for a mixed library or separate folders that are not inside each other.'
    }
    roots.push(root)
  }
  return ''
}

export function bookSetup(state) {
  const meta = state._optionalMeta.find(item => item.key === 'chaptarr')
  const defaults = meta?.service_options && typeof meta.service_options === 'object' ? meta.service_options : {}
  const existing = state._Config?.chaptarr?.enabled === true ? state._Config.chaptarr : null
  const edits = state._userServiceOptions.chaptarr || {}
  const choices = bookCoreChoices(meta, state._capabilities).map(choice => ({
    ...choice,
    available: state.coreServices.some(core => core.name === choice.value)
      || state._Config?.[choice.value]?.enabled === true,
  }))
  // Neither a backend template default nor a running downloader is consent.
  const selected = choices.find(choice => choice.available && choice.value === edits.core_service)
  const fields = bookFields.filter(field => field.key in defaults)
  const options = existing ? {} : Object.fromEntries(Object.entries(edits).filter(([key]) => !isBookOption(key) && key in defaults))
  // If support disappears, there is no selector to answer. Omit this
  // existing service entirely rather than blocking unrelated setup.
  const reviewUnavailable = !!existing && !choices.length
  const needsChoice = !!existing && !reviewUnavailable && !selected && edits.core_service !== ''
  if (choices.length && !needsChoice) options.core_service = selected?.value || ''
  if (selected) {
    for (const { key, toggle } of fields) {
      const saved = existing?.[key]
      const sameCore = existing?.core_service === selected.value
      options[key] = toggle ? (edits[key] ?? (sameCore && saved === true)) === true : (edits[key] ?? saved ?? defaults[key])
    }
  }
  // Existing services keep their runtime, source and all unedited settings.
  // Send the reviewed route explicitly, even when it matches the saved route.
  const submission = existing
    ? Object.fromEntries(Object.entries(options).filter(([key, value]) =>
        key === 'core_service' || (value !== existing[key] && (key in edits || existing[key] === true))))
    : options
  const savedLabel = choices.find(choice => choice.value === existing?.core_service)?.label
    || (existing?.core_service ? 'Unavailable core service' : 'Manual configuration')
  return { choices, fields, selected, options, submission, needsChoice, reviewUnavailable, existing: !!existing, savedLabel, error: selected ? connectionError(options) : '' }
}

// Revoke hidden connection inputs without changing another app's credentials,
// or turning an explicit empty assignment into an implicit "connect all".
export function bookArrangementValues(values, options, previous = options) {
  const result = { ...values }
  const changedCore = options.core_service !== previous.core_service
  for (const key of Object.keys(result)) {
    if (key.startsWith('chaptarr::') && (!options.core_service || changedCore)) delete result[key]
    if ((!options.use_prowlarr || changedCore) && /^prowlarr(?:\..+)?::arr_instances$/.test(key)
      && Array.isArray(result[key]) && result[key].includes('chaptarr')) {
      result[key] = result[key].filter(target => target !== 'chaptarr')
    }
  }
  if (!options.use_audiobookshelf) delete result['chaptarr::audiobookshelf_api_key']
  const automaticRoot = !options.audiobook_root && !options.ebook_root
  const wasAutomatic = !previous.audiobook_root && !previous.ebook_root
  for (const format of ['audiobook', 'ebook']) {
    const root = format + '_root'
    if (automaticRoot !== wasAutomatic || (!automaticRoot && (!options[root] || options[root] !== previous[root]))) {
      delete result['chaptarr::' + format + '_quality_profile']
      delete result['chaptarr::' + format + '_metadata_profile']
    }
  }
  return result
}
