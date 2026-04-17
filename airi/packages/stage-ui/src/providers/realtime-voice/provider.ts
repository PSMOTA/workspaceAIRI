import type { RealtimeVoiceProviderConfig, RealtimeVoiceProviderState, RealtimeVoiceChunk } from './types'
import { AudioCapture } from './audio-capture'
import { AudioChunker } from './chunking'

/**
 * RealtimeVoiceProvider
 * 
 * Main provider class that orchestrates audio capture and chunking.
 * Currently logs chunks to console - future: stream to llama.cpp
 */

export type RealtimeVoiceEvent = 'chunk' | 'state-change' | 'error'

export interface RealtimeVoiceEventHandler {
  (event: 'chunk', chunk: RealtimeVoiceChunk): void
  (event: 'state-change', state: RealtimeVoiceProviderState): void
  (event: 'error', error: Error): void
}

export class RealtimeVoiceProvider {
  private config: Required<RealtimeVoiceProviderConfig>
  private audioCapture: AudioCapture | null = null
  private audioChunker: AudioChunker | null = null
  private state: RealtimeVoiceProviderState = {
    isCapturing: false,
    isProcessing: false,
    hasPermission: false,
    error: null,
    audioLevel: 0,
    chunksSent: 0,
  }
  private eventHandlers: Map<RealtimeVoiceEvent, Set<RealtimeVoiceEventHandler>> = new Map()
  
  constructor(config: RealtimeVoiceProviderConfig = {}) {
    // Apply defaults
    this.config = {
      sampleRate: config.sampleRate ?? 16000,
      channelCount: config.channelCount ?? 1,
      chunkDurationMs: config.chunkDurationMs ?? 300,
      echoCancellation: config.echoCancellation ?? true,
      noiseSuppression: config.noiseSuppression ?? true,
      autoGainControl: config.autoGainControl ?? true,
    }
  }
  
  /**
   * Initialize the provider
   */
  async initialize(): Promise<void> {
    console.log('[RealtimeVoice] Initializing provider with config:', this.config)
    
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
    
    this.updateState({ isProcessing: true })
    console.log('[RealtimeVoice] Provider initialized')
  }
  
  /**
   * Start audio capture
   */
  async start(): Promise<void> {
    if (this.audioCapture?.getIsCapturing()) {
      console.warn('[RealtimeVoice] Already capturing')
      return
    }
    
    console.log('[RealtimeVoice] Starting audio capture...')
    
    try {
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
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error))
      this.handleError(err)
      throw err
    }
  }
  
  /**
   * Stop audio capture
   */
  async stop(): Promise<void> {
    console.log('[RealtimeVoice] Stopping...')
    
    if (this.audioCapture) {
      await this.audioCapture.stop()
      this.audioCapture = null
    }
    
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
   * Destroy provider and cleanup all resources
   */
  async destroy(): Promise<void> {
    console.log('[RealtimeVoice] Destroying provider...')
    await this.stop()
    this.audioChunker = null
    this.eventHandlers.clear()
    console.log('[RealtimeVoice] Provider destroyed')
  }
  
  /**
   * Handle incoming audio samples from capture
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
    this.state.chunksSent++
    
    // Log chunk info (THIS IS THE MAIN OUTPUT FOR NOW)
    console.log('[RealtimeVoice] Audio chunk ready:', {
      length: chunk.length,
      samplesPerChunk: this.audioChunker?.getSamplesPerChunk(),
      totalChunks: this.state.chunksSent,
      audioLevel: this.state.audioLevel.toFixed(4),
    })
    
    // Emit chunk event
    this.emit('chunk', chunk)
    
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
   * Update internal state and emit change event
   */
  private updateState(partial: Partial<RealtimeVoiceProviderState>): void {
    this.state = { ...this.state, ...partial }
    this.emit('state-change', { ...this.state })
  }
  
  /**
   * Get current state
   */
  getState(): RealtimeVoiceProviderState {
    return { ...this.state }
  }
  
  /**
   * Subscribe to events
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
   * Emit event to all subscribers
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
   * Get configuration
   */
  getConfig(): Required<RealtimeVoiceProviderConfig> {
    return { ...this.config }
  }
}
