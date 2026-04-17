/**
 * RealtimeVoiceProvider - Local Microphone Streaming
 * 
 * Captures audio from microphone and streams PCM16 chunks for realtime LLM processing.
 * 
 * @module @proj-airi/stage-ui/providers/realtime-voice
 */

export { RealtimeVoiceProvider } from './provider'
export type { RealtimeVoiceEvent, RealtimeVoiceEventHandler } from './provider'
export { AudioCapture } from './audio-capture'
export type { AudioCaptureCallbacks } from './audio-capture'
export { AudioChunker } from './chunking'
export type { ChunkingCallbacks } from './chunking'
export type {
  RealtimeVoiceProviderConfig,
  RealtimeVoiceProviderState,
  RealtimeVoiceChunk,
  RealtimeVoiceEventMap,
} from './types'
