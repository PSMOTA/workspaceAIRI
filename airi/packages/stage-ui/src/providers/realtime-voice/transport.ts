import type { RealtimeVoiceChunk } from './types'

/**
 * WebSocket Transport Configuration for llama.cpp realtime protocol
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
 * llama.cpp realtime protocol message types
 */
export type LlamaCppMessageType =
  | 'input_audio_buffer.start'
  | 'input_audio_buffer.append'
  | 'input_audio_buffer.commit'
  | 'response.create'
  | 'ping'
  | 'pong'

/**
 * Base message structure for llama.cpp realtime protocol
 */
export interface LlamaCppMessage {
  type: LlamaCppMessageType
  [key: string]: any
}

/**
 * Audio buffer append message
 */
export interface AudioAppendMessage extends LlamaCppMessage {
  type: 'input_audio_buffer.append'
  audio: string // base64 encoded PCM16
}

/**
 * Transport State
 */
export interface TransportState {
  isConnected: boolean
  isConnecting: boolean
  isRecording: boolean
  messagesSent: number
  bytesSent: number
  lastError: string | null
  reconnectAttempts: number
}

/**
 * Events that can be emitted by the transport
 */
export type TransportEvent = 
  | 'connected' 
  | 'disconnected' 
  | 'error' 
  | 'message-sent' 
  | 'state-change'
  | 'server-response'

export interface TransportEventHandler {
  (event: 'connected'): void
  (event: 'disconnected', wasClean: boolean, code?: number, reason?: string): void
  (event: 'error', error: Error): void
  (event: 'message-sent', messageType: string, totalSent: number): void
  (event: 'state-change', state: TransportState): void
  (event: 'server-response', message: any): void
}

/**
 * Convert Int16Array (PCM16) to base64 string
 */
function pcm16ToBase64(pcmData: Int16Array): string {
  // Convert Int16Array to Uint8Array
  const uint8Data = new Uint8Array(pcmData.buffer)
  
  // Convert to binary string
  let binary = ''
  for (let i = 0; i < uint8Data.length; i++) {
    binary += String.fromCharCode(uint8Data[i])
  }
  
  // Encode to base64
  return btoa(binary)
}

/**
 * WebSocket Transport for llama.cpp realtime protocol
 *
 * Implements the llama.cpp realtime message protocol:
 * - Sends JSON messages over WebSocket (not binary)
 * - Audio chunks are base64-encoded PCM16
 * - Manages recording session lifecycle
 *
 * Message flow:
 * 1. Start recording: { "type": "input_audio_buffer.start" }
 * 2. Streaming audio: { "type": "input_audio_buffer.append", "audio": "<base64>" }
 * 3. End of speech: { "type": "input_audio_buffer.commit" }
 * 4. Request response: { "type": "response.create" }
 */
export class WebSocketTransport {
  private config: Required<WebSocketTransportConfig>
  private ws: WebSocket | null = null
  private state: TransportState = {
    isConnected: false,
    isConnecting: false,
    isRecording: false,
    messagesSent: 0,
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
   * Start a recording session
   * Sends: { "type": "input_audio_buffer.start" }
   */
  async startRecording(): Promise<boolean> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      console.warn('[RealtimeVoice] Cannot start recording: WebSocket not connected')
      return false
    }

    const message: LlamaCppMessage = {
      type: 'input_audio_buffer.start',
    }

    return this.sendJSON(message)
  }

  /**
   * Send an audio chunk as base64-encoded PCM16
   * Sends: { "type": "input_audio_buffer.append", "audio": "<base64>" }
   */
  sendAudioChunk(chunk: RealtimeVoiceChunk): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      console.warn('[RealtimeVoice] Cannot send audio chunk: WebSocket not connected')
      return false
    }

    try {
      // Convert PCM16 to base64
      const base64Audio = pcm16ToBase64(chunk)

      // Create the append message
      const message: AudioAppendMessage = {
        type: 'input_audio_buffer.append',
        audio: base64Audio,
      }

      const success = this.sendJSON(message)
      
      if (success) {
        this.state.messagesSent++
        this.state.bytesSent += chunk.length * 2 // Int16 = 2 bytes per sample
        this.emit('message-sent', 'input_audio_buffer.append', this.state.messagesSent)
      }

      return success
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error))
      console.error('[RealtimeVoice] Failed to send audio chunk:', err)
      return false
    }
  }

  /**
   * Commit the current audio buffer and request a response
   * Sends: 
   *   { "type": "input_audio_buffer.commit" }
   *   { "type": "response.create" }
   */
  async commitAndRequestResponse(): Promise<boolean> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      console.warn('[RealtimeVoice] Cannot commit: WebSocket not connected')
      return false
    }

    // First, commit the buffer
    const commitMessage: LlamaCppMessage = {
      type: 'input_audio_buffer.commit',
    }

    const commitSuccess = this.sendJSON(commitMessage)
    
    if (!commitSuccess) {
      return false
    }

    // Then, request a response
    const responseMessage: LlamaCppMessage = {
      type: 'response.create',
    }

    const responseSuccess = this.sendJSON(responseMessage)
    
    if (responseSuccess) {
      this.state.messagesSent += 2
      this.emit('message-sent', 'input_audio_buffer.commit+response.create', this.state.messagesSent)
    }

    return responseSuccess
  }

  /**
   * Send a generic JSON message
   */
  sendJSON(data: Record<string, any>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      console.warn('[RealtimeVoice] Cannot send JSON: WebSocket not connected')
      return false
    }

    try {
      const jsonString = JSON.stringify(data)
      this.ws.send(jsonString)
      return true
    } catch (error) {
      console.error('[RealtimeVoice] Failed to send JSON:', error)
      return false
    }
  }

  private handleMessage(event: MessageEvent): void {
    // Handle server responses (always JSON for llama.cpp realtime)
    if (typeof event.data === 'string') {
      try {
        const message = JSON.parse(event.data)
        console.log('[RealtimeVoice] Received server response:', message)
        this.emit('server-response', message)
      } catch (error) {
        console.log('[RealtimeVoice] Received text:', event.data)
      }
    } else if (event.data instanceof ArrayBuffer) {
      console.log('[RealtimeVoice] Received binary data:', event.data.byteLength, 'bytes')
      // llama.cpp might send audio response as binary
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

  isRecording(): boolean {
    return this.state.isRecording
  }

  setRecording(value: boolean): void {
    this.updateState({ isRecording: value })
  }
}
