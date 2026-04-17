import type { RealtimeVoiceProviderConfig } from './types'

/**
 * Audio Capture Module
 * 
 * Handles microphone capture using Web Audio API and AudioWorklet.
 * Provides continuous stream of raw audio samples.
 */

export interface AudioCaptureCallbacks {
  onAudioChunk: (samples: Float32Array) => void
  onError?: (error: Error) => void
}

export class AudioCapture {
  private audioContext: AudioContext | null = null
  private mediaStream: MediaStream | null = null
  private workletNode: AudioWorkletNode | null = null
  private sourceNode: MediaStreamAudioSourceNode | null = null
  private isCapturing = false
  private callbacks: AudioCaptureCallbacks | null = null
  
  constructor(private config: RealtimeVoiceProviderConfig) {}
  
  /**
   * Initialize AudioWorklet by loading the processor script
   */
  private async loadWorklet(): Promise<void> {
    if (!this.audioContext) {
      throw new Error('AudioContext not initialized')
    }
    
    const workletUrl = new URL('./audio-worklet-processor.js', import.meta.url).href
    
    try {
      await this.audioContext.audioWorklet.addModule(workletUrl)
    } catch (error) {
      console.error('[RealtimeVoice] Failed to load AudioWorklet:', error)
      throw new Error(`Failed to load AudioWorklet: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  
  /**
   * Request microphone permission and start capture
   */
  async start(callbacks: AudioCaptureCallbacks): Promise<void> {
    if (this.isCapturing) {
      console.warn('[RealtimeVoice] Already capturing audio')
      return
    }
    
    this.callbacks = callbacks
    
    try {
      // Request microphone permission
      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: this.config.channelCount ?? 1,
          sampleRate: this.config.sampleRate ?? 16000,
          echoCancellation: this.config.echoCancellation ?? true,
          noiseSuppression: this.config.noiseSuppression ?? true,
          autoGainControl: this.config.autoGainControl ?? true,
        },
      })
      
      console.log('[RealtimeVoice] Microphone permission granted')
      callbacks.onAudioChunk // Just to use the callback reference
      
      // Create AudioContext with matching sample rate
      this.audioContext = new AudioContext({
        sampleRate: this.config.sampleRate ?? 16000,
      })
      
      // Load AudioWorklet
      await this.loadWorklet()
      
      // Create worklet node
      this.workletNode = new AudioWorkletNode(this.audioContext, 'audio-processor')
      
      // Handle messages from worklet
      this.workletNode.port.onmessage = (event) => {
        if (event.data.type === 'audio' && this.callbacks) {
          this.callbacks.onAudioChunk(event.data.samples)
        }
      }
      
      // Connect media stream to worklet
      this.sourceNode = this.audioContext.createMediaStreamSource(this.mediaStream)
      this.sourceNode.connect(this.workletNode)
      
      this.isCapturing = true
      console.log('[RealtimeVoice] Audio capture started')
    } catch (error) {
      console.error('[RealtimeVoice] Failed to start audio capture:', error)
      
      if (error instanceof DOMException && error.name === 'NotAllowedError') {
        callbacks.onError?.(new Error('Microphone permission denied'))
      } else if (error instanceof DOMException && error.name === 'NotFoundError') {
        callbacks.onError?.(new Error('No microphone found'))
      } else {
        callbacks.onError?.(error instanceof Error ? error : new Error(String(error)))
      }
      
      throw error
    }
  }
  
  /**
   * Stop audio capture and cleanup resources
   */
  async stop(): Promise<void> {
    if (!this.isCapturing) {
      return
    }
    
    console.log('[RealtimeVoice] Stopping audio capture')
    
    // Disconnect nodes
    if (this.workletNode) {
      this.workletNode.disconnect()
      this.workletNode.port.close()
      this.workletNode = null
    }
    
    if (this.sourceNode) {
      this.sourceNode.disconnect()
      this.sourceNode = null
    }
    
    // Stop media stream tracks
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach(track => track.stop())
      this.mediaStream = null
    }
    
    // Close audio context
    if (this.audioContext) {
      await this.audioContext.close()
      this.audioContext = null
    }
    
    this.isCapturing = false
    this.callbacks = null
    
    console.log('[RealtimeVoice] Audio capture stopped')
  }
  
  /**
   * Check if currently capturing
   */
  getIsCapturing(): boolean {
    return this.isCapturing
  }
  
  /**
   * Get current audio context state
   */
  getContextState(): AudioContextState {
    return this.audioContext?.state ?? 'closed'
  }
}
