import { desktopCopy, useDesktopLocale } from '@/lib/desktopCopy'
import { usePromptSlashMenu } from './PromptSlashMenu'
import { WorkspaceTools } from '@/rooms/WorkspaceTools'
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import type { AttachmentMeta } from '@adapters/types'
import { ArrowUp, CornerDownRight, FileText, Film, Loader2, LogIn, Mic, Music, Plus, PlugZap, Square, X } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { cn } from '@/lib/cn'
import { formatBytes } from '@/lib/format'
import { useBotStore } from '@/store/botStore'
import type { Bot, BotAccount } from '@/types'
import { t } from '@/lib/i18n'
import {
  attachmentLimitMb,
  createAttachmentDraft,
  formatUnsupportedAttachmentReason,
  type DraftAttachment,
  type UnsupportedAttachmentReason
} from './attachmentDraft'
import type { ComposerDraftStore } from './composerDraftStore'

interface ComposerProps {
  bot: Bot
  account: BotAccount | undefined
  typing?: boolean
  onSend: (text: string, attachments: AttachmentMeta[]) => void
  onCancel?: () => void
  onConnect: (accountId: string) => void
  onMuseLogin?: (accountId: string) => void
  onGrokLogin?: (accountId: string) => void
  onHarkLogin?: (accountId: string) => void
  onDotLogin?: (accountId: string) => void
  onAntigravityLogin?: (accountId: string) => void
  onCueLogin?: (accountId: string) => void
  /** The empty conversation already shows its own sign-in action. */
  hideNotice?: boolean
  draftKey?: string
  draftStore?: ComposerDraftStore
}

const MAX_HEIGHT_PX = 200

function ConnectionNotice({
  account,
  onConnect,
  onMuseLogin,
  onGrokLogin,
  onHarkLogin,
  onDotLogin,
  onAntigravityLogin,
  onCueLogin
}: {
  account: BotAccount
  onConnect: () => void
  onMuseLogin?: () => void
  onGrokLogin?: () => void
  onHarkLogin?: () => void
  onDotLogin?: () => void
  onAntigravityLogin?: () => void
  onCueLogin?: () => void
}) {
  useDesktopLocale()
  const isError = account.status === 'error'
  const isMuse = account.platformId === 'meta-muse'
  const isGrok = account.platformId === 'grok'
  const isHark = account.platformId === 'hark'
  const isDot = account.platformId === 'dot'
  const isHermes = account.platformId === 'hermes'
  const isAntigravity = account.platformId === 'antigravity'
  const isGeminiWeb = account.platformId === 'gemini-web'
  const isCue = account.platformId === 'cue'
  const isDsBot = account.platformId === 'ds-bot'
  return (
    <div
      className={cn(
        'mb-2 flex animate-step-in flex-wrap items-center gap-2 rounded-xl border py-1.5 pr-1.5 pl-3',
        isError ? 'border-status-error/20 bg-status-error/5 text-status-error' : 'border-line bg-surface text-ink'
      )}
      role="status"
    >
      {isMuse || isHark || isDot || isAntigravity || isGeminiWeb || isCue ? (
        <LogIn className="size-4 shrink-0 text-accent-600" aria-hidden />
      ) : (
        <PlugZap className="size-4 shrink-0 text-ink-muted" aria-hidden />
      )}
      <span className="min-w-0 flex-1 text-[13px]">
        {isError
          ? (account.statusDetail ?? desktopCopy("连接出错", "Connection failed"))
          : isMuse
            ? desktopCopy("登录 Muse 后即可发消息", "Sign in to Muse to send messages.")
            : isGrok
              ? desktopCopy("登录 Grok Bot 后即可发消息", "Sign in to Grok Bot to send messages.")
              : isHark
                ? desktopCopy("登录 Hark 后即可发消息", "Sign in to Hark to send messages.")
                : isDot
                  ? desktopCopy("登录 ChatGPT Dot 或在右侧导入 AT / RT 后即可发消息", "Sign in to ChatGPT Dot or import credentials to send messages.")
                  : account.platformId === 'gemini' ? t('Connect a Gemini API key to send messages')
                  : isGeminiWeb
                    ? desktopCopy("登录 Gemini 网页版（gemini.google.com）后即可发消息，支持 Gems 与已关联服务", "Sign in to Gemini Web (gemini.google.com) to send messages with Gems and linked services.")
                  : isHermes
                    ? desktopCopy("连接 Hermes API Server（hermes gateway）后即可发消息", "Connect a Hermes gateway to send messages.")
                    : isAntigravity
                      ? desktopCopy("登录 Google Antigravity（antigravity.google.com）后即可发消息", "Sign in to Google Antigravity to send a message.")
                      : isCue
                        ? desktopCopy("登录 Cue（cue.im）后即可发消息", "Sign in to Cue to send a message.")
                        : isDsBot
                          ? desktopCopy("连接 DS Bot（MCP Token / 加密配对链接 / DSH Web）后即可发消息", "Connect DS Bot to send messages.")
                          : desktopCopy("账号未连接", "Account not connected")}
      </span>
      {account.platformId === 'gemini' ? (
        <Button size="sm" onClick={() => useBotStore.getState().setSettingsOpen(true, 'gemini-accounts')}>
          {t('Configure Gemini connection')}
        </Button>
      ) : isGeminiWeb && !isError ? (
        <>
          <Button
            size="sm"
            variant="primary"
            onClick={() => void useBotStore.getState().openGeminiWebLogin(account.id)}
            disabled={account.pending}
          >
            {account.pending && <Loader2 className="animate-spin" aria-hidden />}
            {account.pending ? desktopCopy("登录中…", "Signing in…") : desktopCopy("登录 Gemini 网页版", "Sign in to Gemini Web")}
          </Button>
          <Button size="sm" variant="ghost" onClick={onConnect} disabled={account.pending}>{desktopCopy("刷新会话", "Refresh Session")}</Button>
        </>
      ) : isMuse && onMuseLogin && !isError ? (
        <>
          <Button size="sm" variant="primary" onClick={onMuseLogin} disabled={account.pending}>
            {account.pending && <Loader2 className="animate-spin" aria-hidden />}
            {account.pending ? desktopCopy("登录中…", "Signing in…") : desktopCopy("使用 Muse 登录", "Sign in to Muse")}
          </Button>
          <Button size="sm" variant="ghost" onClick={onConnect} disabled={account.pending}>{desktopCopy("已完成登录", "Signed in")}</Button>
        </>
      ) : isHark && onHarkLogin && !isError ? (
        <>
          <Button size="sm" variant="primary" onClick={onHarkLogin} disabled={account.pending}>
            {account.pending && <Loader2 className="animate-spin" aria-hidden />}
            {account.pending ? (account.statusDetail ?? desktopCopy("处理中…", "Processing…")) : desktopCopy("使用 Hark 登录", "Sign in to Hark")}
          </Button>
          <Button size="sm" variant="ghost" onClick={onConnect} disabled={account.pending}>{desktopCopy("刷新会话", "Refresh Session")}</Button>
        </>
      ) : isDot && onDotLogin && !isError ? (
        <>
          <Button size="sm" variant="primary" onClick={onDotLogin} disabled={account.pending}>
            {account.pending && <Loader2 className="animate-spin" aria-hidden />}
            {account.pending ? desktopCopy("登录中…", "Signing in…") : desktopCopy("使用 Dot 登录", "Sign in to Dot")}
          </Button>
          <Button size="sm" variant="ghost" onClick={onConnect} disabled={account.pending}>{desktopCopy("刷新连接", "Refresh Connection")}</Button>
        </>
      ) : isAntigravity && onAntigravityLogin && !isError ? (
        <>
          <Button size="sm" variant="primary" onClick={onAntigravityLogin} disabled={account.pending}>
            {account.pending && <Loader2 className="animate-spin" aria-hidden />}
            {account.pending ? desktopCopy("登录中…", "Signing in…") : desktopCopy("使用 Antigravity 登录", "Sign in to Antigravity")}
          </Button>
          <Button size="sm" variant="ghost" onClick={onConnect} disabled={account.pending}>{desktopCopy("刷新会话", "Refresh Session")}</Button>
        </>
      ) : isCue && onCueLogin && !isError ? (
        <>
          <Button size="sm" variant="primary" onClick={onCueLogin} disabled={account.pending}>
            {account.pending && <Loader2 className="animate-spin" aria-hidden />}
            {account.pending ? (account.statusDetail ?? desktopCopy("登录中…", "Signing in…")) : desktopCopy("使用 Cue 登录", "Sign in to Cue")}
          </Button>
          <Button size="sm" variant="ghost" onClick={onConnect} disabled={account.pending}>{desktopCopy("刷新会话", "Refresh Session")}</Button>
        </>
      ) : isGrok && onGrokLogin ? (
        <>
          <Button size="sm" variant="primary" onClick={onGrokLogin} disabled={account.pending}>
            {account.pending && <Loader2 className="animate-spin" aria-hidden />}
            {account.pending ? desktopCopy("登录中…", "Signing in…") : desktopCopy("使用 Grok Bot 登录", "Sign in to Grok Bot")}
          </Button>
          <Button size="sm" variant="ghost" onClick={onConnect} disabled={account.pending}>{desktopCopy("刷新连接", "Refresh Connection")}</Button>
        </>
      ) : (
        <Button size="sm" variant="secondary" onClick={onConnect} disabled={account.pending}>
          {account.pending && <Loader2 className="animate-spin" aria-hidden />}
          {account.pending ? desktopCopy("连接中", "Connecting") : isError ? desktopCopy("重试", "Try again") : desktopCopy("连接", "Connect")}
        </Button>
      )}
    </div>
  )
}

export function Composer({ bot, account, typing = false, onSend, onCancel, onConnect, onMuseLogin, onGrokLogin, onHarkLogin, onDotLogin, onAntigravityLogin, onCueLogin, hideNotice = false, draftKey, draftStore }: ComposerProps) {
  useDesktopLocale()
  const [text, setText] = useState(() => (draftKey ? draftStore?.get(draftKey)?.text : undefined) ?? '')

  const [recording, setRecording] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const toggleVoice = async (): Promise<void> => {
    if (recording) {
      recorderRef.current?.stop()
      return
    }
    if (transcribing) return
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const recorder = new MediaRecorder(stream)
      recorderRef.current = recorder
      chunksRef.current = []
      recorder.ondataavailable = (event) => { if (event.data.size > 0) chunksRef.current.push(event.data) }
      recorder.onstop = async () => {
        setRecording(false)
        stream.getTracks().forEach((track) => track.stop())
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' })
        chunksRef.current = []
        if (blob.size < 64) return
        setTranscribing(true)
        try {
          const buf = await blob.arrayBuffer()
          const res = await window.electron?.voice?.transcribe(new Uint8Array(buf), blob.type)
          const spoken = res?.ok ? (res.text ?? '').trim() : ''
          if (spoken) updateText((textRef.current ? textRef.current + ' ' : '') + spoken)
        } catch {
          /* ignore transcription failure */
        } finally {
          setTranscribing(false)
        }
      }
      recorder.start()
      setRecording(true)
    } catch {
      setRecording(false)
    }
  }
  const [attachments, setAttachments] = useState<DraftAttachment[]>(() =>
    (draftKey ? draftStore?.get(draftKey)?.attachments : undefined)?.filter((entry) => entry.status !== 'reading') ?? []
  )
  const textRef = useRef(text)
  const attachmentsRef = useRef(attachments)
  const draftKeyRef = useRef(draftKey)
  draftKeyRef.current = draftKey
  const mountedRef = useRef(true)
  const persistDraft = (nextText: string, nextAttachments: DraftAttachment[]) => {
    const key = draftKeyRef.current
    if (!mountedRef.current || !key || !draftStore) return
    draftStore.set(key, { botId: bot.id, accountId: bot.activeAccountId }, { text: nextText, attachments: nextAttachments })
  }
  const updateText = (next: string) => {
    if (!mountedRef.current) return
    textRef.current = next
    setText(next)
    persistDraft(next, attachmentsRef.current)
  }
  const platformIdRef = useRef(bot.platformId)
  platformIdRef.current = bot.platformId
  const [draft] = useState(() => createAttachmentDraft((next) => {
    if (!mountedRef.current) return
    attachmentsRef.current = next
    setAttachments(next)
    persistDraft(textRef.current, next)
  }, (): UnsupportedAttachmentReason | undefined => {
    const platformId = platformIdRef.current
    return platformId === 'orca' ? platformId : undefined
  }, attachmentsRef.current, () => platformIdRef.current))
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  useEffect(() => {
    void draft.revalidate()
  }, [bot.platformId, draft])
  const [dragging, setDragging] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const replyTarget = useBotStore((s) => s.replyingTo[bot.id])
  const setReplyTarget = useBotStore((s) => s.setReplyTarget)

  const connected = account?.status === 'online' || account?.status === 'busy' || account?.status === 'attention'
  const [multiline, setMultiline] = useState(false)
  const expanded = multiline || attachments.length > 0 || Boolean(replyTarget)
  const hasContent = text.trim().length > 0 || attachments.length > 0
  const canSend = connected && hasContent && attachments.every((entry) => entry.status === 'ready')

  // The palette asks for focus after jumping to a bot.
  useEffect(() => {
    const focus = () => textareaRef.current?.focus()
    window.addEventListener('bothub:focus-composer', focus)
    return () => window.removeEventListener('bothub:focus-composer', focus)
  }, [])

  const resize = () => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`
    setMultiline(el.scrollHeight > 40)
  }

  const prompts = usePromptSlashMenu(textareaRef, text, updateText, resize, bot.name)

  const submit = () => {
    const sendable = draft.forSend()
    if (!connected || !sendable || (!text.trim() && sendable.length === 0)) return
    onSend(text, sendable)
    updateText('')
    draft.clear()
    requestAnimationFrame(resize)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (prompts.handleKey(event)) return
    if (event.key === 'Escape' && replyTarget) {
      event.preventDefault()
      setReplyTarget(bot.id, null)
      return
    }
    // Respect IME composition (e.g. Chinese/Japanese input) before sending.
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submit()
    }
  }

  const addFiles = (files: FileList | File[] | null) => {
    if (files) void draft.add(files)
  }

  const onDrop = (event: DragEvent) => {
    event.preventDefault()
    setDragging(false)
    addFiles(event.dataTransfer.files)
  }

  return (
    <div className="shrink-0 px-6 pt-2 pb-5">
      <div className="mx-auto max-w-[860px] px-2">
        {account && !connected && !hideNotice && (
          <ConnectionNotice
            account={account}
            onConnect={() => onConnect(account.id)}
            onMuseLogin={onMuseLogin ? () => onMuseLogin(account.id) : undefined}
            onGrokLogin={onGrokLogin ? () => onGrokLogin(account.id) : undefined}
            onHarkLogin={onHarkLogin ? () => onHarkLogin(account.id) : undefined}
            onDotLogin={onDotLogin ? () => onDotLogin(account.id) : undefined}
            onAntigravityLogin={onAntigravityLogin ? () => onAntigravityLogin(account.id) : undefined}
            onCueLogin={onCueLogin ? () => onCueLogin(account.id) : undefined}
          />
        )}

        <div
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes('Files')) {
              event.preventDefault()
              setDragging(true)
            }
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={cn(
            'relative border border-line-strong bg-surface p-[7px] shadow-card transition-[border-color,box-shadow,border-radius] duration-200',
            expanded ? 'rounded-[18px]' : 'rounded-[22px]',
            'focus-within:border-ink/20',
            dragging && 'border-accent-600 ring-4 ring-accent-100'
          )}
        >
          {prompts.menu}
          {replyTarget && (
            <div className="mb-1.5 flex items-center justify-between gap-2 rounded-xl border border-line bg-sunken/50 px-2.5 py-1.5 text-[12px]">
              <div className="flex min-w-0 items-center gap-1.5">
                <CornerDownRight className="size-3.5 shrink-0 text-accent-600" aria-hidden />
                <span className="shrink-0 font-medium text-ink-secondary">
                  {replyTarget.role === 'user' ? desktopCopy("引用自己", "Quote yourself") : desktopCopy("引用 {0}", "Quote {0}", [(bot.name)])}：
                </span>
                <span className="truncate text-ink">{replyTarget.quote}</span>
              </div>
              <button
                type="button"
                aria-label={desktopCopy("取消引用", "Cancel quote")}
                onClick={() => setReplyTarget(bot.id, null)}
                className="press-icon grid size-5 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-active hover:text-ink"
              >
                <X className="size-3" />
              </button>
            </div>
          )}
          {attachments.length > 0 && (
            <ul className="flex flex-wrap gap-1.5 px-1 pt-0.5 pb-1.5" aria-label={t('Attachments')}>
              {attachments.map(({ file, status, reason }) => {
                const image = file.mimeType.startsWith('image/')
                const isImg = image && status === 'ready'
                const isVideo = file.mimeType.startsWith('video/')
                const isAudio = file.mimeType.startsWith('audio/')
                const invalid = status !== 'ready' && status !== 'reading'
                const detail = {
                  reading: t('Reading attachment…'),
                  ready: formatBytes(file.size),
                  'too-large': t('File exceeds {limit} MB', { limit: attachmentLimitMb(bot.platformId, file.mimeType) }),
                  empty: t('Empty file'),
                  'read-failed': t('Could not read file'),
                  unsupported: formatUnsupportedAttachmentReason(reason)
                }[status]
                return (
                  <li
                    key={file.id}
                    className={cn(
                      'flex animate-mark-pop items-center gap-2 rounded-xl border border-line/70 bg-hover/80 py-1 pr-1.5 pl-1.5 text-[12px]',
                      invalid && 'border-status-error/40 bg-status-error/5'
                    )}
                  >
                    {isImg ? (
                      <img
                        src={`data:${file.mimeType};base64,${file.dataBase64}`}
                        alt={file.name}
                        className="size-8 shrink-0 rounded-lg object-cover ring-1 ring-line/60"
                      />
                    ) : (
                      <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-surface text-accent-600">
                        {status === 'reading' ? (
                          <Loader2 className="size-3.5 animate-spin" aria-hidden />
                        ) : isVideo ? (
                          <Film className="size-3.5" aria-hidden />
                        ) : isAudio ? (
                          <Music className="size-3.5" aria-hidden />
                        ) : (
                          <FileText className="size-3.5 text-ink-secondary" aria-hidden />
                        )}
                      </span>
                    )}
                    <div className="min-w-0">
                      <span className="block max-w-40 truncate font-medium text-ink">{file.name}</span>
                      <span
                        className={cn('block text-[11px] tabular-nums', invalid ? 'text-status-error' : 'text-ink-muted')}
                        aria-live="polite"
                      >
                        {detail}
                      </span>
                    </div>
                    <button
                      type="button"
                      aria-label={t('Remove {name}', { name: file.name })}
                      onClick={() => draft.remove(file.id)}
                      className="press-icon grid size-5 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-active hover:text-ink"
                    >
                      <X className="size-3" />
                    </button>
                  </li>
                )
              })}
            </ul>
          )}

          <div className="flex items-end gap-1">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                addFiles(event.target.files)
                event.target.value = ''
              }}
            />
            <IconButton label={t('Attach files')} onClick={() => fileInputRef.current?.click()}>
              <Plus />
            </IconButton>
            {prompts.button}
            <WorkspaceTools
              key={bot.id + ':' + bot.activeAccountId}
              scope={bot.id + ':' + bot.activeAccountId}
              recipient={bot.name}
              variant="popover"
              hermesAccount={bot.platformId === 'hermes' ? bot.activeAccountId : undefined}
              append={({ label, text: result }) => {
                updateText([textRef.current, `[${label}]\n${result}`].filter(Boolean).join('\n\n'))
                requestAnimationFrame(() => {
                  resize()
                  textareaRef.current?.focus()
                })
              }}
            />
            <textarea
              {...prompts.textareaProps}
              ref={textareaRef}
              value={text}
              rows={1}
              onChange={(event) => {
                prompts.sync(event.currentTarget)
                updateText(event.currentTarget.value)
                resize()
              }}
              onKeyDown={onKeyDown}
              onPaste={(event) => {
                if (event.clipboardData.files.length > 0) {
                  event.preventDefault()
                  addFiles(event.clipboardData.files)
                }
              }}
              placeholder={t('Message {name}', { name: bot.name })}
              aria-label={`Message ${bot.name}`}
              className="block max-h-[200px] min-h-8 flex-1 resize-none bg-transparent px-1 py-[5px] text-[14px] leading-[22px] text-ink outline-none placeholder:text-ink-muted"
            />
            <button
              type="button"
              onClick={() => void toggleVoice()}
              disabled={transcribing}
              aria-label={recording ? desktopCopy('停止语音输入', 'Stop voice input') : desktopCopy('语音输入', 'Voice input')}
              title={recording ? desktopCopy('停止语音输入', 'Stop voice input') : desktopCopy('语音输入', 'Voice input')}
              className={cn(
                'press-icon grid size-8 shrink-0 place-items-center rounded-full',
                recording ? 'bg-red-500 text-white' : 'text-ink-muted hover:bg-hover disabled:opacity-50'
              )}
            >
              {transcribing ? <Loader2 className="size-4 animate-spin" /> : <Mic className="size-4" />}
            </button>
            {(!typing || !onCancel || hasContent) && (
              <button
                type="button"
                onClick={submit}
                disabled={!canSend}
                aria-label={t('Send message')}
                title={t('Send (Enter)')}
                className={cn(
                  'press-icon grid size-8 shrink-0 place-items-center rounded-full',
                  canSend ? 'bg-accent-600 text-white hover:bg-accent-700' : 'bg-hover text-ink-faint'
                )}
              >
                <ArrowUp className="size-4" strokeWidth={2.25} />
              </button>
            )}
            {typing && onCancel && (
              <button
                type="button"
                onClick={onCancel}
                aria-label={t('Stop generating')}
                title={t('Stop generating')}
                className="press-icon grid size-8 shrink-0 place-items-center rounded-full bg-ink text-canvas hover:bg-ink/85"
              >
                <Square className="size-3.5 fill-current" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
