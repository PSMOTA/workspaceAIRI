/**
 * Voice Session Integration Module
 * 
 * Connects the VoiceSessionController to the AIRI app lifecycle.
 * Hooks into the existing microphone toggle (Scroll Lock) system.
 */

import { watch } from 'vue'
import { voiceSessionController } from './voice-session-controller'
import { RealtimeVoiceProvider } from '../../providers/realtime-voice'
import { useSettingsAudioDevice } from '../../stores/settings/audio-device'

let providerInstance: RealtimeVoiceProvider | null = null
let initialized = false

/**
 * Initialize the voice session integration
 * Called once at app startup
 */
export async function initializeVoiceSession(): Promise<void> {
  if (initialized) {
    console.warn('[VoiceSession] Already initialized')
    return
  }

  console.log('[VoiceSession] Initializing voice session integration...')

  try {
    // Create the realtime voice provider instance
    providerInstance = new RealtimeVoiceProvider({
      sampleRate: 16000,
      chunkDurationMs: 300,
      echoCancellation: true,
      noiseSuppression: true,
    })

    // Initialize the controller with the provider
    await voiceSessionController.initialize(providerInstance)

    // Set up callbacks
    voiceSessionController.setCallbacks({
      onStateChange: (state) => {
        console.log('[VoiceSession] State changed:', state)
        // Future: emit to event bus for UI components
      },
      onServerResponse: (response) => {
        console.log('[VoiceSession] Server response received:', response)
        // Future: forward response to chat/consciousness system
      },
      onError: (error) => {
        console.error('[VoiceSession] Error:', error)
        // Future: show toast notification
      },
    })

    // Hook into the existing microphone store
    hookIntoMicStore()

    initialized = true
    console.log('[VoiceSession] Voice session integration initialized successfully')
  } catch (error) {
    console.error('[VoiceSession] Failed to initialize:', error)
    throw error
  }
}

/**
 * Hook into the existing microphone settings store
 * Watches for changes to the enabled state and triggers voice session
 */
function hookIntoMicStore(): void {
  const audioDeviceStore = useSettingsAudioDevice()

  // Watch for microphone enabled/disabled changes
  watch(
    () => audioDeviceStore.enabled,
    async (isEnabled) => {
      console.log('[VoiceSession] Mic store state changed:', isEnabled)
      
      if (!initialized || !providerInstance) {
        console.warn('[VoiceSession] Not initialized, ignoring mic state change')
        return
      }

      // Forward the state change to the controller
      // The controller will handle starting/stopping the realtime session
      await voiceSessionController.handleMicStateChange(isEnabled)
    },
    { immediate: false }
  )

  console.log('[VoiceSession] Hooked into microphone store')
}

/**
 * Get the current voice session state
 */
export function getVoiceSessionState() {
  return voiceSessionController.getState()
}

/**
 * Cleanup and destroy the voice session integration
 */
export async function destroyVoiceSession(): Promise<void> {
  console.log('[VoiceSession] Destroying voice session integration...')
  
  await voiceSessionController.destroy()
  providerInstance = null
  initialized = false
  
  console.log('[VoiceSession] Voice session integration destroyed')
}
