import { app, ipcMain } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { VOICE_CHANNELS, type VoiceTranscribeResult } from '@shared/voice'

const PY_CANDIDATES = [
  process.env.HERMES_PYTHON,
  process.env.PYTHON,
  'python3',
  '/home/maebahesioru/.hermes/installs/488025bd290fc8cb/environments/917f7d1191024697b55de322e1cc6ce0/venv/bin/python3'
].filter((value): value is string => Boolean(value))

const SCRIPT = `import sys, json
from faster_whisper import WhisperModel
model = WhisperModel("small", device="cpu", compute_type="int8")
segments, info = model.transcribe(sys.argv[1], language="ja", vad_filter=True, beam_size=1)
print(json.dumps({"text": "".join(s.text for s in segments).strip()}, ensure_ascii=False))
`

function runTranscribe(python: string, audioPath: string): Promise<VoiceTranscribeResult> {
  return new Promise((resolve) => {
    const child = spawn(python, ['-c', SCRIPT, audioPath], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
    }, 180_000)
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString('utf8') })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ ok: false, error: error.message })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) {
        resolve({ ok: false, error: (err || `transcribe exited ${code}`).slice(0, 300) })
        return
      }
      try {
        const lastLine = out.trim().split('\n').pop() ?? ''
        const parsed = JSON.parse(lastLine) as { text?: string }
        resolve({ ok: true, text: parsed.text ?? '' })
      } catch (error) {
        resolve({ ok: false, error: String(error) })
      }
    })
  })
}

export function registerVoiceIpc(): void {
  ipcMain.handle(VOICE_CHANNELS.transcribe, async (_event, payload: { audio?: Uint8Array; mimeType?: string }): Promise<VoiceTranscribeResult> => {
    const bytes = payload?.audio ? Buffer.from(payload.audio) : Buffer.alloc(0)
    if (bytes.length < 64 || bytes.length > 40 * 1024 * 1024) {
      return { ok: false, error: 'Invalid audio payload' }
    }
    const ext = (payload?.mimeType ?? '').includes('wav') ? 'wav' : 'webm'
    const audioPath = join(app.getPath('temp'), `botark-voice-${process.pid}-${Date.now()}.${ext}`)
    try {
      writeFileSync(audioPath, bytes)
      let last: VoiceTranscribeResult = { ok: false, error: 'No python runtime with faster_whisper' }
      for (const candidate of PY_CANDIDATES) {
        if (candidate.startsWith('/') && !existsSync(candidate)) continue
        last = await runTranscribe(candidate, audioPath)
        if (last.ok) return last
      }
      return last
    } finally {
      try { unlinkSync(audioPath) } catch { /* ignore */ }
    }
  })
}
