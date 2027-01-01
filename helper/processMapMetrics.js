// Snapshot timestamps from /api/metrics are Unix seconds.
export const METRICS_SHARED_CONTEXT = Symbol('metrics-shared-context')

const validMetric = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
const unique = (rows, predicate) => {
  const matches = Array.isArray(rows) ? rows.filter(predicate) : []
  return matches.length === 1 ? matches[0] : null
}

export const selectedProcessMetrics = ({ inventory, processName, snapshot, now, minimal }) => {
  if (minimal || typeof processName !== 'string' || !processName || !validMetric(now)) return null
  const service = unique(inventory, row => row?.process_name === processName)
  const enabled = service?.enabled ?? service?.config?.enabled
  if (!service || !(enabled === true || (typeof enabled === 'string' && enabled.toLowerCase() === 'true'))) return null
  if (!validMetric(snapshot?.timestamp)) return null
  const age = now - snapshot.timestamp * 1000
  if (!Number.isFinite(age) || age < 0 || age > 30000) return null
  const row = unique(snapshot.dumb_managed, item => item?.name === processName)
  if (!row) return null
  const cpu = validMetric(row.cpu_percent) ? row.cpu_percent : null
  const rss = validMetric(row.rss) ? row.rss : null
  return cpu === null && rss === null ? null : { cpu, rss }
}

export const formatResidentMemory = bytes => {
  if (!validMetric(bytes)) return null
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${Number(value.toFixed(1))} ${units[unit]}`
}
