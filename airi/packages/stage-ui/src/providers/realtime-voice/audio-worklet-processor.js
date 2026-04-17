/**
 * AudioWorklet processor for extracting PCM audio samples
 * 
 * This worklet runs in a separate audio thread to avoid blocking the main thread.
 * It receives audio input and posts raw Float32 samples to the main thread.
 */

class AudioProcessor extends AudioWorkletProcessor {
  process(inputs: Float32Array[][], _outputs: Float32Array[][], _parameters: Record<string, Float32Array>): boolean {
    const input = inputs[0]
    
    // Check if we have audio data
    if (input.length === 0) {
      return true
    }

    // Get the first channel (mono)
    const channelData = input[0]
    
    if (channelData && channelData.length > 0) {
      // Send the raw Float32 samples to main thread
      this.port.postMessage({
        type: 'audio',
        samples: channelData.slice(0), // Create a copy
        length: channelData.length,
      })
    }
    
    // Return true to keep the processor alive
    return true
  }
}

registerProcessor('audio-processor', AudioProcessor)
