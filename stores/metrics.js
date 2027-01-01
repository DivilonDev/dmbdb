import { openFeed } from '~/helper/sharedFeed.js'
import { defineStore } from 'pinia'
import { refreshTokenForWebSocket } from '@/services/auth'

let socket = null
let reconnectTimer = null
let reconnectAttempts = 0
let isConnecting = false
let shouldReconnect = true
let authFailurePause = false
let feedRequested = false
let boundaryPending = false
let boundaryFeedRequested = false

const buildUrl = () => {
  const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws'
  const params = new URLSearchParams()
  params.set('interval', '2')
  params.set('history', 'false')
  // History is requested once over REST with the page's selected range.
  params.set('bootstrap', 'false')

  // Include access token when auth is enabled.
  const token = localStorage.getItem('dumb_access_token') || sessionStorage.getItem('dumb_access_token')
  if (token) {
    params.set('token', token)
  }

  const url = `${protocol}://${window.location.host}/ws/metrics?${params.toString()}`
  return url
}

const scheduleReconnect = (connectFn) => {
  reconnectAttempts += 1
  const delay = Math.min(1000 * (2 ** Math.min(reconnectAttempts - 1, 5)), 30000)
  if (reconnectTimer) clearTimeout(reconnectTimer)
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    connectFn()
  }, delay)
}

const isAuthCloseEvent = (event) => {
  if (!event) return false
  if (event.code === 1008) return true
  const reason = `${event.reason || ''}`.toLowerCase()
  return reason.includes('auth') || reason.includes('token') || reason.includes('expired')
}

export const useMetricsStore = defineStore('metrics', {
  state: () => ({
    latestSnapshot: null,
    snapshotEpoch: 0,
    status: 'disconnected',
    error: null,
  }),
  actions: {
    invalidateSnapshot({ resume = false, defer = false } = {}) {
      this.snapshotEpoch++
      this.latestSnapshot = null
      // A feed's URL/session belongs to its original context. Replace only a
      // previously requested feed, never start one from another page.
      const requested = feedRequested || boundaryFeedRequested
      if (requested) this.disconnect()
      if (defer) {
        boundaryPending = true
        boundaryFeedRequested = requested
      } else if (resume && requested) this.resume()
    },
    finishSnapshotBoundary({ resume = false } = {}) {
      const requested = boundaryFeedRequested
      boundaryPending = false
      boundaryFeedRequested = false
      if (resume && requested) this.resume()
    },
    connect() {
      if (!process.client || boundaryPending) return
      if (!shouldReconnect) return
      feedRequested = true
      if (authFailurePause) return
      if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
        return
      }
      if (isConnecting) return

      isConnecting = true
      this.status = 'connecting'
      this.error = null
      authFailurePause = false

      const epoch = this.snapshotEpoch
      const ws = openFeed(buildUrl())
      socket = ws

      ws.addEventListener('open', () => {
        if (socket !== ws) {
          ws.close()
          return
        }
        isConnecting = false
        this.status = 'connected'
      })

      ws.addEventListener('message', (event) => {
        if (socket !== ws || this.snapshotEpoch !== epoch) return
        try {
          const payload = JSON.parse(event.data)
          // An open/close loop without data must still back off.
          reconnectAttempts = 0
          if (payload?.type === 'bootstrap' && payload.snapshot) {
            this.latestSnapshot = payload.snapshot
            return
          }
          if (payload?.type === 'snapshot') {
            this.latestSnapshot = payload.data
            return
          }
          if (!payload?.type && payload?.timestamp) {
            this.latestSnapshot = payload
          }
        } catch (error) {
          this.error = 'Unable to parse metrics payload.'
        }
      })

      ws.addEventListener('error', () => {
        if (socket !== ws) return
        this.error = 'WebSocket error. Reconnecting...'
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close()
        }
      })

      ws.addEventListener('close', async (event) => {
        if (socket !== ws) return
        isConnecting = false
        socket = null
        this.status = 'disconnected'
        if (shouldReconnect) {
          if (isAuthCloseEvent(event)) {
            const refreshed = await refreshTokenForWebSocket()
            if (this.snapshotEpoch !== epoch || !shouldReconnect) return
            if (refreshed) {
              reconnectAttempts = 0
              this.connect()
              return
            }
            authFailurePause = true
            shouldReconnect = false
            this.error = 'Metrics websocket authentication failed. Sign in again, then reconnect.'
            return
          }
          scheduleReconnect(() => this.connect())
        }
      })
    },
    disconnect() {
      feedRequested = false
      boundaryFeedRequested = false
      shouldReconnect = false
      authFailurePause = false
      if (reconnectTimer) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
      if (socket) {
        socket.close()
        socket = null
      }
      isConnecting = false
      reconnectAttempts = 0
      this.status = 'disconnected'
    },
    resume() {
      if (boundaryPending) {
        boundaryFeedRequested = true
        return
      }
      shouldReconnect = true
      authFailurePause = false
      reconnectAttempts = 0
      this.connect()
    },
  },
})
