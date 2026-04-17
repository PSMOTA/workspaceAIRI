/**
 * RealtimeVoiceProvider Types
 */

export interface RealtimeVoiceProviderConfig {
  /** Sample rate for audio capture (default: 16000) */
  sampleRate?: number
  /** Number of audio channels (default: 1 for mono) */
  channelCount?: number
  /** Chunk duration in milliseconds (default: 300ms) */
  chunkDurationMs?: number
  /** Enable echo cancellation */
  echoCancellation?: boolean
  /** Enable noise suppression */
  noiseSuppression?: boolean
  /** Enable auto gain control */
  autoGainControl?: boolean
}

export interface RealtimeVoiceProviderState {
  isCapturing: boolean
  isProcessing: boolean
  hasPermission: boolean
  error: string | null
  audioLevel: number
  chunksSent: number
  isConnected: boolean
  bytesSent: number
}

export type RealtimeVoiceChunk = Int16Array

export interface RealtimeVoiceEventMap {
  'chunk': RealtimeVoiceChunk
  'state-change': RealtimeVoiceProviderState
  'error': Error
  'permission-granted': void
  'permission-denied': Error
}

export interface RealtimeVoiceEventListener<T extends keyof RealtimeVoiceEventMap> {
  (event: RealtimeVoiceEventMap[T]): void
}
