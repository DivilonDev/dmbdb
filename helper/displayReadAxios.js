// Opt in only at a display GET call site. Observe dispatches through the
// existing Axios adapter (including its normal interceptor replay), without
// changing the interceptor, refresh policy, headers, timeout or transport.
export function displayReadAxiosConfig(axios, observeAttempt, options = {}) {
  if (!observeAttempt || typeof axios.getAdapter !== 'function') return options
  const adapters = options.adapter ?? axios.defaults.adapter
  return {
    ...options,
    adapter: config => {
      observeAttempt(config)
      return axios.getAdapter(adapters, config)(config)
    },
  }
}
