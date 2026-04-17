/**
 * Voice Session Controller
 * 
 * Orchestrates the realtime voice session lifecycle between:
 * - Global microphone state (Scroll Lock toggle)
 * - RealtimeVoiceProvider
 * - WebSocket transport to llama.cpp
 * 
 * This controller implements Push-to-Talk TOGGLE mode.
 * No VAD in this phase - user manually defines start/end of utterance via mic toggle.
 */

import type { RealtimeVoiceProvider } from '../../providers/realtime-voice'
import type { RealtimeVoiceEventMap } from '../../providers/realtime-voice/types'

export interface VoiceSessionState {
  /** Is the realtime session currently active and streaming? */
  isSessionActive: boolean
  /** Are we currently streaming audio chunks to the server? */
  isStreaming: boolean
  /** Are we waiting for a response from the model? */
  isAwaitingResponse: boolean
  /** Current error state if any */
  error: string | null
}

export interface VoiceSessionCallbacks {
  /** Called when the session state changes */
  onStateChange?: (state: VoiceSessionState) => void
  /** Called when a response is received from the server */
  onServerResponse?: (response: unknown) => void
  /** Called when an error occurs */
  onError?: (error: Error) => void
}

export class VoiceSessionController {
  private provider: RealtimeVoiceProvider | null = null
  private state: VoiceSessionState = {
    isSessionActive: false,
    isStreaming: false,
    isAwaitingResponse: false,
    error: null,
  }
  private callbacks: VoiceSessionCallbacks | null = null
  private eventUnsubscribeFns: Array<() => void> = []
  private initialized = false

  /**
   * Initialize the controller with a RealtimeVoiceProvider instance
   */
  async initialize(provider: RealtimeVoiceProvider): Promise<void> {
    if (this.initialized) {
      console.warn('[VoiceSession] Already initialized')
      return
    }

    console.log('[VoiceSession] Initializing controller...')
    this.provider = provider

    // Subscribe to provider events
    this.subscribeToProviderEvents()

    // Initialize the provider
    await this.provider.initialize()

    this.initialized = true
    this.updateState({})
    console.log('[VoiceSession] Controller initialized successfully')
  }

  /**
   * Handle microphone state changes from the global store
   * Called when Scroll Lock is toggled
   */
  async handleMicStateChange(isMicEnabled: boolean): Promise<void> {
    console.log('[VoiceSession] Mic state changed:', isMicEnabled)

    if (!this.initialized || !this.provider) {
      console.error('[VoiceSession] Controller not initialized')
      this.updateState({ error: 'Controller not initialized' })
      return
    }

    try {
      if (isMicEnabled) {
        // Microphone turned ON → Start voice session
        await this.startVoiceSession()
      } else {
        // Microphone turned OFF → End voice session and request response
        await this.endVoiceSession()
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error))
      console.error('[VoiceSession] Error handling mic state change:', err)
      this.updateState({ error: err.message })
      this.callbacks?.onError?.(err)
    }
  }

  /**
   * Start a new realtime voice session
   * Called when user presses Scroll Lock (mic enabled)
   */
  private async startVoiceSession(): Promise<void> {
    if (!this.provider) {
      throw new Error('Provider not available')
    }

    // Guard against double-start
    if (this.state.isSessionActive) {
      console.warn('[VoiceSession] Session already active, ignoring start request')
      return
    }

    console.log('[VoiceSession] Starting voice session...')

    try {
      // Start recording - this will:
      // 1. Open AudioWorklet capture
      // 2. Send "input_audio_buffer.start" to server
      // 3. Begin streaming audio chunks
      await this.provider.startRecording()

      this.updateState({
        isSessionActive: true,
        isStreaming: true,
        isAwaitingResponse: false,
        error: null,
      })

      console.log('[VoiceSession] Voice session started successfully')
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error))
      console.error('[VoiceSession] Failed to start voice session:', err)
      this.updateState({ error: err.message, isSessionActive: false })
      throw err
    }
  }

  /**
   * End the current voice session and request a model response
   * Called when user releases Scroll Lock (mic disabled)
   */
  private async endVoiceSession(): Promise<void> {
    if (!this.provider) {
      throw new Error('Provider not available')
    }

    // If no active session, nothing to do
    if (!this.state.isSessionActive) {
      console.warn('[VoiceSession] No active session to end')
      return
    }

    console.log('[VoiceSession] Ending voice session and requesting response...')

    try {
      // Stop capturing audio first
      await this.provider.stopRecording()

      // Commit the audio buffer and request a response
      // This will:
      // 1. Send "input_audio_buffer.commit" to server
      // 2. Send "response.create" to server
      // 3. Wait for model response
      await this.provider.commitAndGetResponse()

      this.updateState({
        isStreaming: false,
        isAwaitingResponse: true,
      })

      console.log('[VoiceSession] Session ended, awaiting response...')
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error))
      console.error('[VoiceSession] Failed to end voice session:', err)
      this.updateState({ error: err.message, isAwaitingResponse: false })
      throw err
    }
  }

  /**
   * Subscribe to RealtimeVoiceProvider events
   */
  private subscribeToProviderEvents(): void {
    if (!this.provider) {
      return
    }

    // Unsubscribe from any previous events
    this.eventUnsubscribeFns.forEach(unsub => unsub())
    this.eventUnsubscribeFns = []

    // Listen for server responses
    const unsubscribeResponse = this.provider.on('server-response', (response) => {
      console.log('[VoiceSession] Received server response:', response)
      
      this.updateState({
        isAwaitingResponse: false,
      })

      this.callbacks?.onServerResponse?.(response)
    })
    this.eventUnsubscribeFns.push(unsubscribeResponse)

    // Listen for connection state changes
    const unsubscribeConnection = this.provider.on('connection-state', (connState) => {
      console.log('[VoiceSession] Connection state changed:', connState)
      
      // Update streaming state based on connection
      if (connState === 'disconnected') {
        this.updateState({
          isStreaming: false,
          isSessionActive: false,
        })
      }
    })
    this.eventUnsubscribeFns.push(unsubscribeConnection)

    // Listen for errors
    const unsubscribeError = this.provider.on('error', (error) => {
      console.error('[VoiceSession] Provider error:', error)
      
      this.updateState({ error: error.message })
      this.callbacks?.onError?.(error)
    })
    this.eventUnsubscribeFns.push(unsubscribeError)
  }

  /**
   * Set callbacks for session events
   */
  setCallbacks(callbacks: VoiceSessionCallbacks): void {
    this.callbacks = callbacks
  }

  /**
   * Get current session state
   */
  getState(): VoiceSessionState {
    return { ...this.state }
  }

  /**
   * Update internal state and notify listeners
   */
  private updateState(partial: Partial<VoiceSessionState>): void {
    this.state = { ...this.state, ...partial }
    this.callbacks?.onStateChange?.(this.state)
    console.log('[VoiceSession] State updated:', this.state)
  }

  /**
   * Cleanup and destroy the controller
   */
  async destroy(): Promise<void> {
    console.log('[VoiceSession] Destroying controller...')

    // Unsubscribe from all events
    this.eventUnsubscribeFns.forEach(unsub => unsub())
    this.eventUnsubscribeFns = []

    // Stop any active session
    if (this.state.isSessionActive && this.provider) {
      try {
        await this.provider.stopRecording()
      } catch (error) {
        console.error('[VoiceSession] Error stopping session during cleanup:', error)
      }
    }

    // Destroy provider
    if (this.provider) {
      await this.provider.destroy()
      this.provider = null
    }

    this.callbacks = null
    this.initialized = false
    this.updateState({
      isSessionActive: false,
      isStreaming: false,
      isAwaitingResponse: false,
      error: null,
    })

    console.log('[VoiceSession] Controller destroyed')
  }
}

// Export singleton instance
export const voiceSessionController = new VoiceSessionController()
