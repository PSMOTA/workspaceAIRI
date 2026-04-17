# RealtimeVoiceProvider

Real-time voice streaming provider for llama.cpp realtime protocol.

## Overview

This provider captures audio from the microphone, converts it to PCM16 chunks, and streams them to a local llama.cpp server using the **llama.cpp realtime WebSocket protocol**.

## Architecture

```
┌─────────────┐    ┌──────────────┐    ┌─────────────┐    ┌──────────────┐
│  Microphone │───▶│ AudioCapture │───▶│ AudioChunker │───▶│  Provider    │
│ getUserMedia│    │ Float32Array │    │  PCM16       │    │              │
└─────────────┘    └──────────────┘    └─────────────┘    └──────┬───────┘
                                                                 │
                                                                 │ base64 encode
                                                                 ▼
┌─────────────┐    ┌──────────────┐    ┌─────────────────────────┐
│  llama.cpp  │◀───│  WebSocket   │◀───│ JSON Message            │
│  Backend    │    │  Transport   │    │ {"type":"input_audio_...│
└─────────────┘    └──────────────┘    └─────────────────────────┘
```

## Protocol

The provider implements the llama.cpp realtime message protocol:

### Message Flow

1. **Start Recording** (when capture begins)
   ```json
   { "type": "input_audio_buffer.start" }
   ```

2. **Stream Audio** (every ~300ms while recording)
   ```json
   {
     "type": "input_audio_buffer.append",
     "audio": "<base64-encoded PCM16>"
   }
   ```

3. **End of Speech** (when user stops speaking)
   ```json
   { "type": "input_audio_buffer.commit" }
   { "type": "response.create" }
   ```

### Audio Format

- **Sample Rate**: 16000 Hz (16kHz)
- **Channels**: 1 (mono)
- **Format**: PCM16 (Int16Array)
- **Encoding**: base64 for transmission
- **Chunk Duration**: 300ms (configurable)

## Usage

### Basic Example

```typescript
import { RealtimeVoiceProvider } from './providers/realtime-voice'

// Create provider with WebSocket transport
const provider = new RealtimeVoiceProvider({
  sampleRate: 16000,
  chunkDurationMs: 300,
  websocketUrl: 'ws://localhost:8080/audio',
  enableTransport: true,
  autoConnect: true,
})

// Initialize
await provider.initialize()

// Subscribe to events
provider.on('connected', () => console.log('Connected to llama.cpp'))
provider.on('disconnected', () => console.log('Disconnected'))
provider.on('response', (data) => console.log('LLM response:', data))
provider.on('error', (error) => console.error('Error:', error))

// Start capturing and streaming
await provider.start()
// Audio is now being streamed to llama.cpp

// When user stops speaking (VAD or manual trigger)
await provider.commitAndGetResponse()

// Stop when done
await provider.stop()
```

### Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `sampleRate` | number | 16000 | Audio sample rate in Hz |
| `channelCount` | number | 1 | Number of audio channels (mono) |
| `chunkDurationMs` | number | 300 | Duration of each audio chunk |
| `echoCancellation` | boolean | true | Enable echo cancellation |
| `noiseSuppression` | boolean | true | Enable noise suppression |
| `autoGainControl` | boolean | true | Enable automatic gain control |
| `websocketUrl` | string | null | WebSocket URL for llama.cpp |
| `enableTransport` | boolean | false | Enable WebSocket streaming |
| `autoConnect` | boolean | true | Auto-connect on start |

### Events

| Event | Payload | Description |
|-------|---------|-------------|
| `chunk` | `Int16Array` | Raw PCM16 chunk ready |
| `state-change` | `RealtimeVoiceProviderState` | State updated |
| `error` | `Error` | Error occurred |
| `connected` | - | WebSocket connected |
| `disconnected` | - | WebSocket disconnected |
| `response` | `any` | Response from llama.cpp |

### State Properties

```typescript
interface RealtimeVoiceProviderState {
  isCapturing: boolean      // Microphone active
  isProcessing: boolean     // Processing audio
  hasPermission: boolean    // Microphone permission granted
  error: string | null      // Last error message
  audioLevel: number        // Current audio level (RMS)
  chunksSent: number        // Total chunks sent
  isConnected: boolean      // WebSocket connected
  bytesSent: number         // Total bytes sent
}
```

## Methods

### Lifecycle

- `initialize()`: Prepare audio pipeline
- `start()`: Start microphone capture and streaming
- `stop()`: Stop capture and disconnect
- `destroy()`: Release all resources

### Control

- `commitAndGetResponse()`: Commit buffer and request LLM response
- `sendControlMessage(data)`: Send custom JSON message
- `connectTransport()`: Manually connect WebSocket
- `disconnectTransport()`: Manually disconnect WebSocket

### State

- `getState()`: Get current state
- `getIsCapturing()`: Check if capturing
- `getIsRecording()`: Check if recording to server
- `getIsConnected()`: Check WebSocket connection
- `getConfig()`: Get current configuration

### Events

- `on(event, handler)`: Subscribe to events
- Returns unsubscribe function

## Integration with VAD

For optimal experience, integrate with Voice Activity Detection (VAD):

```typescript
let speechTimeout: ReturnType<typeof setTimeout>

provider.on('chunk', (chunk) => {
  // Calculate audio level
  const level = calculateRMS(chunk)
  
  if (level > SPEECH_THRESHOLD) {
    // Speech detected, reset timeout
    clearTimeout(speechTimeout)
  } else {
    // Silence detected, start timeout
    speechTimeout = setTimeout(async () => {
      // User stopped speaking
      await provider.commitAndGetResponse()
    }, SILENCE_DURATION_MS)
  }
})
```

## Error Handling

The provider handles common errors:

- **Microphone permission denied**: Throws error, user must grant permission
- **WebSocket connection failed**: Auto-reconnects with exponential backoff
- **Network disconnection**: Auto-reconnects, buffers are cleared
- **Server errors**: Emitted via `error` event

## Debugging

Enable verbose logging:

```typescript
// Browser console will show:
// [RealtimeVoice] Initializing provider...
// [RealtimeVoice] WebSocket connected
// [RealtimeVoice] Sending input_audio_buffer.start...
// [RealtimeVoice] Audio chunk ready: { length: 4800, ... }
// [RealtimeVoice] Received server response: {...}
```

## Requirements

- Browser with Web Audio API support
- Microphone access
- llama.cpp server with realtime WebSocket endpoint
- WebSocket support

## See Also

- [llama.cpp realtime protocol documentation](https://github.com/ggerganov/llama.cpp)
- `AudioCapture` class for low-level audio capture
- `AudioChunker` class for PCM16 conversion
- `WebSocketTransport` class for protocol implementation
