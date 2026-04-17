/**
 * RealtimeVoiceProvider - Local Microphone Streaming with WebSocket Transport
 *
 * Captures audio from microphone and streams PCM16 chunks via WebSocket to llama.cpp.
 *
 * @module @proj-airi/stage-ui/providers/realtime-voice
 */

export { RealtimeVoiceProvider } from './provider'
export type {
  RealtimeVoiceEvent,
  RealtimeVoiceEventHandler,
  RealtimeVoiceProviderConfigWithTransport,
} from './provider'
export { AudioCapture } from './audio-capture'
export type { AudioCaptureCallbacks } from './audio-capture'
export { AudioChunker } from './chunking'
export type { ChunkingCallbacks } from './chunking'
export { WebSocketTransport } from './transport'
export type {
  WebSocketTransportConfig,
  TransportState,
  TransportEvent,
  TransportEventHandler,
} from './transport'
export type {
  RealtimeVoiceProviderConfig,
  RealtimeVoiceProviderState,
  RealtimeVoiceChunk,
  RealtimeVoiceEventMap,
} from './types'
