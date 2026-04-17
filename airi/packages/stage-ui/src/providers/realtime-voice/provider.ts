import type {
  RealtimeVoiceProviderConfig,
  RealtimeVoiceProviderState,
  RealtimeVoiceChunk,
} from './types'
import { AudioCapture } from './audio-capture'
import { AudioChunker } from './chunking'
import { WebSocketTransport } from './transport'

/**
 * RealtimeVoiceProvider Event Types
 */
export type RealtimeVoiceEvent = 'chunk' | 'state-change' | 'error' | 'connected' | 'disconnected' | 'response'

export interface RealtimeVoiceEventHandler {
  (event: 'chunk', chunk: RealtimeVoiceChunk): void
  (event: 'state-change', state: RealtimeVoiceProviderState): void
  (event: 'error', error: Error): void
  (event: 'connected'): void
  (event: 'disconnected'): void
  (event: 'response', data: any): void
}

/**
 * Extended config with WebSocket transport options
 */
export interface RealtimeVoiceProviderConfigWithTransport extends RealtimeVoiceProviderConfig {
  /** WebSocket server URL for streaming (e.g., ws://localhost:8080/audio) */
  websocketUrl?: string
  /** Enable WebSocket transport (default: false) */
  enableTransport?: boolean
  /** Auto-connect on start (default: true) */
  autoConnect?: boolean
}

/**
 * RealtimeVoiceProvider
 *
 * Main provider class that orchestrates:
 * - Audio capture from microphone
 * - Chunking and PCM16 conversion
 * - WebSocket streaming to llama.cpp
 *
 * Usage:
 * ```typescript
 * const provider = new RealtimeVoiceProvider({
 *   sampleRate: 16000,
 *   chunkDurationMs: 300,
 *   websocketUrl: 'ws://localhost:8080/audio',
 *   enableTransport: true,
 * })
 *
 * await provider.initialize()
 * await provider.start()
 * // Audio chunks are now being streamed to llama.cpp
 * ```
 */
export class RealtimeVoiceProvider {
  private config: Required<Omit<RealtimeVoiceProviderConfigWithTransport, 'websocketUrl'>> & {
    websocketUrl: string | null
  }

  private audioCapture: AudioCapture | null = null
  private audioChunker: AudioChunker | null = null
  private transport: WebSocketTransport | null = null

  private state: RealtimeVoiceProviderState = {
    isCapturing: false,
    isProcessing: false,
    hasPermission: false,
    error: null,
    audioLevel: 0,
    chunksSent: 0,
    isConnected: false,
    bytesSent: 0,
  }

  private eventHandlers: Map<RealtimeVoiceEvent, Set<RealtimeVoiceEventHandler>> = new Map()
  private totalChunksSent = 0
  private totalBytesSent = 0

  constructor(config: RealtimeVoiceProviderConfigWithTransport = {}) {
    this.config = {
      sampleRate: config.sampleRate ?? 16000,
      channelCount: config.channelCount ?? 1,
      chunkDurationMs: config.chunkDurationMs ?? 300,
      echoCancellation: config.echoCancellation ?? true,
      noiseSuppression: config.noiseSuppression ?? true,
      autoGainControl: config.autoGainControl ?? true,
      websocketUrl: config.websocketUrl ?? null,
      enableTransport: config.enableTransport ?? false,
      autoConnect: config.autoConnect ?? true,
    }
  }

  /**
   * Initialize the provider (prepare audio pipeline)
   */
  async initialize(): Promise<void> {
    console.log('[RealtimeVoice] Initializing provider with config:', {
      sampleRate: this.config.sampleRate,
      chunkDurationMs: this.config.chunkDurationMs,
      websocketUrl: this.config.websocketUrl,
      enableTransport: this.config.enableTransport,
    })

    // Initialize audio chunker
    this.audioChunker = new AudioChunker(
      this.config.sampleRate,
      this.config.chunkDurationMs,
    )

    // Set up chunk callback
    this.audioChunker.setCallbacks({
      onChunk: (chunk) => {
        this.handleChunk(chunk)
      },
    })

    // Initialize WebSocket transport if enabled
    if (this.config.enableTransport && this.config.websocketUrl) {
      this.transport = new WebSocketTransport({
        url: this.config.websocketUrl,
        autoReconnect: true,
        reconnectInterval: 1000,
        maxReconnectAttempts: Infinity,
        connectionTimeout: 5000,
        pingInterval: 30000,
      })

      // Subscribe to transport events
      this.transport.on('connected', () => {
        this.updateState({ isConnected: true })
        this.emit('connected')
        console.log('[RealtimeVoice] Transport connected')
      })

      this.transport.on('disconnected', (wasClean) => {
        this.updateState({ isConnected: false })
        this.emit('disconnected')
        console.log('[RealtimeVoice] Transport disconnected, clean:', wasClean)
      })

      this.transport.on('error', (error) => {
        this.handleError(error)
      })

      this.transport.on('message-sent', (messageType, totalSent) => {
        this.totalChunksSent++
        this.totalBytesSent = totalSent * 2 // Approximate bytes
        this.updateState({
          chunksSent: this.totalChunksSent,
          bytesSent: totalSent * 2,
        })
      })

      this.transport.on('state-change', (transportState) => {
        console.log('[RealtimeVoice] Transport state:', transportState)
      })
    }

    this.updateState({ isProcessing: true })
    console.log('[RealtimeVoice] Provider initialized')
  }

  /**
   * Start audio capture and streaming
   */
  async start(): Promise<void> {
    if (this.audioCapture?.getIsCapturing()) {
      console.warn('[RealtimeVoice] Already capturing')
      return
    }

    console.log('[RealtimeVoice] Starting audio capture...')

    try {
      // Connect WebSocket first if transport is enabled and autoConnect is true
      if (this.transport && this.config.autoConnect) {
        console.log('[RealtimeVoice] Connecting WebSocket transport...')
        await this.transport.connect()
      }

      // Create audio capture instance
      this.audioCapture = new AudioCapture(this.config)

      // Start capture with callbacks
      await this.audioCapture.start({
        onAudioChunk: (samples) => {
          this.handleSamples(samples)
        },
        onError: (error) => {
          this.handleError(error)
        },
      })

      this.updateState({
        isCapturing: true,
        hasPermission: true,
        error: null,
      })

      console.log('[RealtimeVoice] Audio capture started successfully')

      // Send start recording message to begin session
      if (this.transport?.isConnected()) {
        console.log('[RealtimeVoice] Sending input_audio_buffer.start...')
        await this.transport.startRecording()
        this.transport.setRecording(true)
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error))
      this.handleError(err)
      throw err
    }
  }

  /**
   * Start recording - alias for start() but explicitly for recording sessions
   * Called by VoiceSessionController when mic is enabled
   */
  async startRecording(): Promise<void> {
    await this.start()
  }

  /**
   * Stop recording - alias for stop() but explicitly for recording sessions
   * Called by VoiceSessionController when mic is disabled
   */
  async stopRecording(): Promise<void> {
    await this.stop()
  }

  /**
   * Stop audio capture and streaming
   */
  async stop(): Promise<void> {
    console.log('[RealtimeVoice] Stopping...')

    // Stop audio capture
    if (this.audioCapture) {
      await this.audioCapture.stop()
      this.audioCapture = null
    }

    // Disconnect transport
    if (this.transport) {
      await this.transport.disconnect()
    }

    // Clear chunker buffer
    if (this.audioChunker) {
      this.audioChunker.clear()
    }

    this.updateState({
      isCapturing: false,
      isProcessing: false,
      audioLevel: 0,
    })

    console.log('[RealtimeVoice] Stopped')
  }

  /**
   * Destroy the provider and release all resources
   */
  async destroy(): Promise<void> {
    console.log('[RealtimeVoice] Destroying provider...')
    await this.stop()
    this.audioChunker = null
    this.transport = null
    this.eventHandlers.clear()
    console.log('[RealtimeVoice] Provider destroyed')
  }

  /**
   * Handle raw audio samples from capture
   */
  private handleSamples(samples: Float32Array): void {
    if (!this.audioChunker) {
      return
    }

    // Calculate rough audio level (RMS)
    let sum = 0
    for (let i = 0; i < samples.length; i++) {
      sum += samples[i] * samples[i]
    }
    const rms = Math.sqrt(sum / samples.length)

    // Update audio level in state (smoothed)
    this.state.audioLevel = this.state.audioLevel * 0.7 + rms * 0.3

    // Push samples to chunker
    this.audioChunker.pushSamples(samples)
  }

  /**
   * Handle completed PCM16 chunks
   */
  private handleChunk(chunk: RealtimeVoiceChunk): void {
    // Emit chunk event (for debugging/listeners)
    this.emit('chunk', chunk)

    // Send chunk via WebSocket if transport is available and connected
    if (this.transport && this.transport.isConnected()) {
      const sent = this.transport.sendAudioChunk(chunk)
      if (!sent) {
        console.warn('[RealtimeVoice] Failed to send audio chunk via WebSocket')
      }
    } else if (this.config.enableTransport && this.config.websocketUrl) {
      // Log warning if transport is enabled but not connected
      console.warn('[RealtimeVoice] Transport not connected, chunk not sent')
    }

    // Log chunk info (for debugging)
    console.log('[RealtimeVoice] Audio chunk ready:', {
      length: chunk.length,
      samplesPerChunk: this.audioChunker?.getSamplesPerChunk(),
      totalChunks: this.totalChunksSent + 1,
      audioLevel: this.state.audioLevel.toFixed(4),
      sent: this.transport?.isConnected() ?? false,
    })

    // Emit state update
    this.emit('state-change', { ...this.state })
  }

  /**
   * Handle errors
   */
  private handleError(error: Error): void {
    console.error('[RealtimeVoice] Error:', error)

    this.updateState({
      error: error.message,
      isCapturing: false,
    })

    this.emit('error', error)
  }

  /**
   * Update internal state
   */
  private updateState(partial: Partial<RealtimeVoiceProviderState>): void {
    this.state = { ...this.state, ...partial }
    this.emit('state-change', { ...this.state })
  }

  /**
   * Get current provider state
   */
  getState(): RealtimeVoiceProviderState {
    return { ...this.state }
  }

  /**
   * Subscribe to provider events
   */
  on(event: RealtimeVoiceEvent, handler: RealtimeVoiceEventHandler): () => void {
    if (!this.eventHandlers.has(event)) {
      this.eventHandlers.set(event, new Set())
    }

    const handlers = this.eventHandlers.get(event)!
    handlers.add(handler)

    // Return unsubscribe function
    return () => {
      handlers.delete(handler)
    }
  }

  /**
   * Emit events to subscribers
   */
  private emit(event: RealtimeVoiceEvent, ...args: any[]): void {
    const handlers = this.eventHandlers.get(event)
    if (handlers) {
      handlers.forEach(handler => handler(event, ...args))
    }
  }

  /**
   * Check if currently capturing audio
   */
  getIsCapturing(): boolean {
    return this.state.isCapturing
  }

  /**
   * Check if WebSocket is connected
   */
  getIsConnected(): boolean {
    return this.transport?.isConnected() ?? false
  }

  /**
   * Get provider configuration
   */
  getConfig(): typeof this.config {
    return { ...this.config }
  }

  /**
   * Manually connect WebSocket transport
   */
  async connectTransport(): Promise<void> {
    if (!this.transport) {
      throw new Error('Transport not initialized. Enable it in config.')
    }
    await this.transport.connect()
  }

  /**
   * Manually disconnect WebSocket transport
   */
  async disconnectTransport(): Promise<void> {
    if (!this.transport) {
      return
    }
    await this.transport.disconnect()
  }

  /**
   * Send a control message to the server
   */
  sendControlMessage(data: Record<string, any>): boolean {
    if (!this.transport) {
      console.warn('[RealtimeVoice] Transport not initialized')
      return false
    }
    return this.transport.sendJSON(data)
  }

  /**
   * Commit the current audio buffer and request a response from llama.cpp
   * Call this when the user stops speaking (VAD detection or manual trigger)
   * 
   * Sends:
   *   { "type": "input_audio_buffer.commit" }
   *   { "type": "response.create" }
   */
  async commitAndGetResponse(): Promise<boolean> {
    if (!this.transport || !this.transport.isConnected()) {
      console.warn('[RealtimeVoice] Cannot commit: transport not connected')
      return false
    }

    console.log('[RealtimeVoice] Committing audio buffer and requesting response...')
    this.transport.setRecording(false)

    const success = await this.transport.commitAndRequestResponse()
    
    if (success) {
      console.log('[RealtimeVoice] Response requested successfully')
    } else {
      console.error('[RealtimeVoice] Failed to request response')
    }

    return success
  }

  /**
   * Check if currently recording (sending audio to server)
   */
  getIsRecording(): boolean {
    return this.transport?.isRecording() ?? false
  }
}
