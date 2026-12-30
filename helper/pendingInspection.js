// Keep one generic flag per workflow, not accounts, actions, targets or results.
// A full reload can recover the warning when tab storage is available.
function marker(key) {
  let pending = false
  return {
    read() {
      try { return pending || sessionStorage.getItem(key) === '1' }
      catch { return pending }
    },
    write(value) {
      pending = value
      try {
        if (value) sessionStorage.setItem(key, '1')
        else sessionStorage.removeItem(key)
      } catch { /* Preserve the warning in memory if storage is disabled. */ }
    },
  }
}

export const agentInspection = marker('dumb.agent-inspection.v1')
export const connectionInspection = marker('dumb.connection-inspection.v1')
