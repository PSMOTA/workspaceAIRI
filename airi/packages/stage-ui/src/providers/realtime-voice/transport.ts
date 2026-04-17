import type { RealtimeVoiceChunk } from './types'

/**
 * WebSocket Transport Configuration
 */
export interface WebSocketTransportConfig {
  /** WebSocket server URL (e.g., ws://localhost:8080/audio) */
  url: string
  /** Reconnect on disconnect (default: true) */
  autoReconnect?: boolean
  /** Reconnect interval in ms (default: 1000) */
  reconnectInterval?: number
  /** Max reconnect attempts (default: Infinity) */
  maxReconnectAttempts?: number
  /** Connection timeout in ms (default: 5000) */
  connectionTimeout?: number
  /** Send ping every X ms to keep connection alive (default: 30000) */
  pingInterval?: number
}

/**
 * Transport State
 */
export interface TransportState {
  isConnected: boolean
  isConnecting: boolean
  chunksSent: number
  bytesSent: number
  lastError: string | null
  reconnectAttempts: number
}

/**
 * Events that can be emitted by the transport
 */
export type TransportEvent = 'connected' | 'disconnected' | 'error' | 'chunk-sent' | 'state-change'

export interface TransportEventHandler {
  (event: 'connected'): void
  (event: 'disconnected', wasClean: boolean, code?: number, reason?: string): void
  (event: 'error', error: Error): void
  (event: 'chunk-sent', chunkSize: number, totalSent: number): void
  (event: 'state-change', state: TransportState): void
}

/**
 * WebSocket Transport for streaming audio chunks to llama.cpp
 *
 * Handles:
 * - WebSocket connection management
 * - Automatic reconnection with exponential backoff
 * - Chunk serialization and transmission
 * - Connection state tracking
 * - Ping/pong keepalive
 */
export class WebSocketTransport {
  private config: Required<WebSocketTransportConfig>
  private ws: WebSocket | null = null
  private state: TransportState = {
    isConnected: false,
    isConnecting: false,
    chunksSent: 0,
    bytesSent: 0,
    lastError: null,
    reconnectAttempts: 0,
  }
  private eventHandlers: Map<TransportEvent, Set<TransportEventHandler>> = new Map()
  private pingIntervalId: ReturnType<typeof setInterval> | null = null
  private reconnectTimeoutId: ReturnType<typeof setTimeout> | null = null
  private shouldAutoReconnect = true

  constructor(config: WebSocketTransportConfig) {
    this.config = {
      url: config.url,
      autoReconnect: config.autoReconnect ?? true,
      reconnectInterval: config.reconnectInterval ?? 1000,
      maxReconnectAttempts: config.maxReconnectAttempts ?? Infinity,
      connectionTimeout: config.connectionTimeout ?? 5000,
      pingInterval: config.pingInterval ?? 30000,
    }
  }

  /**
   * Connect to WebSocket server
   */
  async connect(): Promise<void> {
    if (this.state.isConnecting || this.state.isConnected) {
      console.log('[RealtimeVoice] WebSocket already connecting or connected')
      return
    }

    console.log('[RealtimeVoice] Connecting to WebSocket:', this.config.url)
    this.shouldAutoReconnect = this.config.autoReconnect
    await this.createConnection()
  }

  private createConnection(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.updateState({ isConnecting: true, lastError: null })

      try {
        this.ws = new WebSocket(this.config.url)

        // Connection timeout
        const timeoutId = setTimeout(() => {
          if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
            this.ws.close()
            const error = new Error('WebSocket connection timeout')
            this.handleError(error)
            reject(error)
          }
        }, this.config.connectionTimeout)

        this.ws.onopen = () => {
          clearTimeout(timeoutId)
          console.log('[RealtimeVoice] WebSocket connected')
          this.updateState({
            isConnected: true,
            isConnecting: false,
            reconnectAttempts: 0,
          })
          this.startPingInterval()
          this.emit('connected')
          resolve()
        }

        this.ws.onclose = (event) => {
          clearTimeout(timeoutId)
          console.log('[RealtimeVoice] WebSocket closed:', {
            code: event.code,
            reason: event.reason,
            wasClean: event.wasClean,
          })

          this.updateState({ isConnected: false, isConnecting: false })
          this.stopPingInterval()
          this.emit('disconnected', event.wasClean, event.code, event.reason)

          // Auto-reconnect if enabled and not manually stopped
          if (this.shouldAutoReconnect && this.state.reconnectAttempts < this.config.maxReconnectAttempts) {
            this.scheduleReconnect()
          }
        }

        this.ws.onerror = (event) => {
          clearTimeout(timeoutId)
          const error = new Error('WebSocket error')
          this.handleError(error)
          reject(error)
        }

        this.ws.onmessage = (event) => {
          this.handleMessage(event)
        }
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error))
        this.handleError(err)
        reject(err)
      }
    })
  }

  /**
   * Disconnect from WebSocket server
   */
  async disconnect(): Promise<void> {
    console.log('[RealtimeVoice] Disconnecting WebSocket...')
    this.shouldAutoReconnect = false
    this.stopPingInterval()
    this.clearReconnectTimeout()

    if (this.ws) {
      this.ws.close(1000, 'Client disconnect')
      this.ws = null
    }

    this.updateState({
      isConnected: false,
      isConnecting: false,
    })
  }

  /**
   * Send an audio chunk to the server
   */
  sendChunk(chunk: RealtimeVoiceChunk): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      console.warn('[RealtimeVoice] Cannot send chunk: WebSocket not connected')
      return false
    }

    try {
      // Send as binary data (ArrayBuffer)
      this.ws.send(chunk.buffer)

      this.state.chunksSent++
      this.state.bytesSent += chunk.length * 2 // Int16 = 2 bytes per sample

      this.emit('chunk-sent', chunk.length, this.state.bytesSent)

      return true
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error))
      console.error('[RealtimeVoice] Failed to send chunk:', err)
      return false
    }
  }

  /**
   * Send a text message (for control commands)
   */
  sendText(message: string): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      console.warn('[RealtimeVoice] Cannot send text: WebSocket not connected')
      return false
    }

    try {
      this.ws.send(message)
      return true
    } catch (error) {
      console.error('[RealtimeVoice] Failed to send text:', error)
      return false
    }
  }

  /**
   * Send a JSON message
   */
  sendJSON(data: Record<string, any>): boolean {
    return this.sendText(JSON.stringify(data))
  }

  private handleMessage(event: MessageEvent): void {
    // Handle server responses (text or binary)
    if (typeof event.data === 'string') {
      try {
        const message = JSON.parse(event.data)
        console.log('[RealtimeVoice] Received message:', message)
        // Could emit specific events based on message type
      } catch (error) {
        console.log('[RealtimeVoice] Received text:', event.data)
      }
    } else if (event.data instanceof ArrayBuffer) {
      console.log('[RealtimeVoice] Received binary data:', event.data.byteLength, 'bytes')
      // Could emit audio response event here
    }
  }

  private handleError(error: Error): void {
    console.error('[RealtimeVoice] Transport error:', error)
    this.updateState({ lastError: error.message })
    this.emit('error', error)
  }

  private scheduleReconnect(): void {
    const delay = Math.min(
      this.config.reconnectInterval * Math.pow(2, this.state.reconnectAttempts),
      30000, // Cap at 30 seconds
    )

    console.log(`[RealtimeVoice] Scheduling reconnect in ${delay}ms (attempt ${this.state.reconnectAttempts + 1})`)

    this.reconnectTimeoutId = setTimeout(async () => {
      this.updateState({ reconnectAttempts: this.state.reconnectAttempts + 1 })
      try {
        await this.createConnection()
      } catch (error) {
        // Error already handled in createConnection
      }
    }, delay)
  }

  private clearReconnectTimeout(): void {
    if (this.reconnectTimeoutId) {
      clearTimeout(this.reconnectTimeoutId)
      this.reconnectTimeoutId = null
    }
  }

  private startPingInterval(): void {
    if (this.config.pingInterval <= 0) {
      return
    }

    this.pingIntervalId = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        // Send ping as JSON control message
        this.sendJSON({ type: 'ping', timestamp: Date.now() })
      }
    }, this.config.pingInterval)
  }

  private stopPingInterval(): void {
    if (this.pingIntervalId) {
      clearInterval(this.pingIntervalId)
      this.pingIntervalId = null
    }
  }

  private updateState(partial: Partial<TransportState>): void {
    this.state = { ...this.state, ...partial }
    this.emit('state-change', { ...this.state })
  }

  getState(): TransportState {
    return { ...this.state }
  }

  on(event: TransportEvent, handler: TransportEventHandler): () => void {
    if (!this.eventHandlers.has(event)) {
      this.eventHandlers.set(event, new Set())
    }

    const handlers = this.eventHandlers.get(event)!
    handlers.add(handler)

    return () => {
      handlers.delete(handler)
    }
  }

  private emit(event: TransportEvent, ...args: any[]): void {
    const handlers = this.eventHandlers.get(event)
    if (handlers) {
      handlers.forEach(handler => handler(event, ...args))
    }
  }

  isConnected(): boolean {
    return this.state.isConnected
  }

  getReadyState(): number {
    return this.ws?.readyState ?? WebSocket.CLOSED
  }
}
