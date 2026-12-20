export const VOICE_CHANNELS = { transcribe: 'bothub:voice:transcribe' } as const

export interface VoiceTranscribeResult {
  ok: boolean
  text?: string
  error?: string
}

export interface VoiceBridge {
  transcribe(audio: Uint8Array, mimeType: string): Promise<VoiceTranscribeResult>
}
