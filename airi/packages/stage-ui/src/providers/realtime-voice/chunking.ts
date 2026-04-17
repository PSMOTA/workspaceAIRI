import type { RealtimeVoiceChunk } from './types'

/**
 * Audio Chunking Module
 * 
 * Accumulates Float32 audio samples and emits fixed-size PCM16 chunks.
 * Converts Float32 (-1.0 to 1.0) to Int16 (-32768 to 32767).
 */

export interface ChunkingCallbacks {
  onChunk: (chunk: RealtimeVoiceChunk) => void
}

export class AudioChunker {
  private buffer: Float32Array
  private bufferPosition = 0
  private chunkDurationMs: number
  private sampleRate: number
  private samplesPerChunk: number
  private callbacks: ChunkingCallbacks | null = null
  
  constructor(
    sampleRate: number = 16000,
    chunkDurationMs: number = 300,
  ) {
    this.sampleRate = sampleRate
    this.chunkDurationMs = chunkDurationMs
    
    // Calculate samples needed per chunk
    // e.g., 16000 samples/sec * 0.3 sec = 4800 samples per 300ms chunk
    this.samplesPerChunk = Math.floor((sampleRate * chunkDurationMs) / 1000)
    
    // Initialize buffer with extra space for overflow
    this.buffer = new Float32Array(this.samplesPerChunk * 2)
  }
  
  /**
   * Add new audio samples to the buffer
   * Emits chunks when enough samples are accumulated
   */
  pushSamples(samples: Float32Array): void {
    let samplesProcessed = 0
    
    while (samplesProcessed < samples.length) {
      const remainingInBuffer = this.buffer.length - this.bufferPosition
      const remainingInInput = samples.length - samplesProcessed
      
      if (remainingInInput >= remainingInBuffer) {
        // Fill buffer completely
        this.buffer.set(
          samples.subarray(samplesProcessed, samplesProcessed + remainingInBuffer),
          this.bufferPosition,
        )
        this.bufferPosition += remainingInBuffer
        samplesProcessed += remainingInBuffer
        
        // Emit chunk if we have enough samples
        if (this.bufferPosition >= this.samplesPerChunk) {
          this.emitChunk()
        }
      } else {
        // Copy remaining samples to buffer
        this.buffer.set(
          samples.subarray(samplesProcessed),
          this.bufferPosition,
        )
        this.bufferPosition += remainingInInput
        samplesProcessed += remainingInInput
      }
    }
  }
  
  /**
   * Convert buffered Float32 samples to PCM16 and emit
   */
  private emitChunk(): void {
    if (!this.callbacks) {
      return
    }
    
    // Create Int16Array for PCM16 output
    const pcmChunk = new Int16Array(this.samplesPerChunk)
    
    // Convert Float32 (-1.0 to 1.0) to Int16 (-32768 to 32767)
    for (let i = 0; i < this.samplesPerChunk; i++) {
      const sample = this.buffer[i]
      // Clamp to [-1.0, 1.0] range
      const clamped = Math.max(-1.0, Math.min(1.0, sample))
      // Convert to Int16
      pcmChunk[i] = clamped < 0 ? clamped * 32768 : clamped * 32767
    }
    
    // Emit the chunk
    this.callbacks.onChunk(pcmChunk)
    
    // Shift remaining samples to beginning of buffer
    const remainingSamples = this.bufferPosition - this.samplesPerChunk
    if (remainingSamples > 0) {
      this.buffer.copyWithin(0, this.samplesPerChunk, this.bufferPosition)
    }
    this.bufferPosition = remainingSamples
  }
  
  /**
   * Set callback for when chunks are ready
   */
  setCallbacks(callbacks: ChunkingCallbacks): void {
    this.callbacks = callbacks
  }
  
  /**
   * Clear the buffer (e.g., when stopping)
   */
  clear(): void {
    this.buffer.fill(0)
    this.bufferPosition = 0
  }
  
  /**
   * Get current buffer level (number of samples waiting)
   */
  getBufferLevel(): number {
    return this.bufferPosition
  }
  
  /**
   * Get expected samples per chunk
   */
  getSamplesPerChunk(): number {
    return this.samplesPerChunk
  }
}
