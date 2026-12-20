import { thoughtTools } from '@adapters/gemini/adapter'
import { create } from 'zustand'
import { forwardSpontaneousMessage } from '@/rooms/spontaneousBridge'
import { persist } from 'zustand/middleware'
import { shallow } from 'zustand/shallow'
import { adapterRegistry } from '@adapters/registry'
import { AdapterError, type AttachmentMeta, type ConnectionStatus, type IncomingMessage, type PlatformId, type SendReceipt } from '@adapters/types'
import { createId } from '@shared/id'
import type { MobileSendCommand, MobileSendResult } from '@shared/mobileSync'
import { asObj, trimStr } from '@shared/parse'
import { createSeed } from '@/data/seed'
import { t } from '@/lib/i18n'
import type { AccountDraft, Bot, BotAccount, BotGroup, ChatMessage, ChatReplyTarget, NewBotInput } from '@/types'
import { getEventBot } from '@/services/sessionEvents'
import {
  disambiguateDsBotName, disambiguateGrokBotName, dsBotNamesForOtherAccounts, grokNamesForOtherAccounts,
  isCuePlaceholderAgentId, isGenericDsBotName, isGenericGrokName, materializeAccounts,
  nameOrPlatformDefault, newCueBotName, PROXY_POOL_PLATFORMS, proxyPoolArgsForAccounts, syncedCueBotName, uniqueGroupName
} from './botNaming'
import {
  ATTACHMENTS_LOST_TEXT, clearNoReplyFlag, createDeliveryAttempts, deliveryAfterError,
  formatDeliveryError, hasLostAttachments, isSupersededTurnError, sanitizePersisted, SEND_HARD_TIMEOUT_MS,
  SEND_STILL_PENDING_TEXT, SEND_TIMEOUT_TEXT, SendTimeoutError, withTimeout
} from './delivery'
import { createShardedWorkspaceStorage } from './workspaceStorage'
import {
  antigravityHistory, cueHistory, dotHistory, dsBotHistory, geminiWebHistory, grokHistory, harkHistory, hermesHistory, mergeHydratedMessages, orcaHistory,
  mergeIncomingReply, mergeReplyDelta, museHistory, reconcileOrcaHistory, sameChatMessage, type HydratedMergeOptions
} from './historyNormalizers'
import { historyRefreshCoordinator, historyScopeKey, type HistoryRefreshReason } from './historyRefresh'
import { cancelPlatformTurn } from './platformCancel'
import { markStalledReply, replyWatchdog } from './replyWatchdog'

export { poolAccountIds, PROXY_POOL_PLATFORMS, proxyPoolArgsForAccounts, uniqueBotName } from './botNaming'
export { cancelPlatformTurn } from './platformCancel'

let sourceAccounts: BotHubState['accounts'] | undefined
let persistedAccounts: BotHubState['accounts'] = {}

function partializeWorkspace(state: BotHubState) {
  if (sourceAccounts !== state.accounts) {
    sourceAccounts = state.accounts
    const accounts = Object.fromEntries(Object.entries(state.accounts).map(([id, account]) => {
      const { pending: _pending, ...saved } = account
      const previous = persistedAccounts[id]
      return [id, previous && shallow(previous, saved) ? previous : saved]
    }))
    if (!shallow(persistedAccounts, accounts)) persistedAccounts = accounts
  }
  return {
    groups: state.groups,
    bots: state.bots,
    accounts: persistedAccounts,
    messages: state.messages,
    selectedBotId: state.selectedBotId,
    collapsedGroups: state.collapsedGroups,
    dismissedGrokAgents: state.dismissedGrokAgents,
    dismissedDsBotAgents: state.dismissedDsBotAgents,
    webSessionByBot: state.webSessionByBot,
    infoPanelOpen: state.infoPanelOpen,
    sidebarCollapsed: state.sidebarCollapsed,
    sidebarWidth: state.sidebarWidth
  }
}

export const WORKSPACE_STORAGE_KEY = 'bothub-workspace-v1'

type WorkspaceSnapshot = ReturnType<typeof partializeWorkspace>
let warnedStorage = false
const workspacePersistence = createShardedWorkspaceStorage<WorkspaceSnapshot>({
  name: WORKSPACE_STORAGE_KEY,
  backing: () => {
    try {
      return typeof localStorage === 'undefined' ? undefined : localStorage
    } catch {
      return undefined
    }
  },
  onError: (error) => {
    if (warnedStorage) return
    warnedStorage = true
    console.warn('[bothub] could not save workspace:', error instanceof Error ? error.name : 'error')
  },
  debounceMs: 350
})

export const flushWorkspacePersistence = workspacePersistence.flush
export const clearWorkspacePersistence = workspacePersistence.clearAll

if (typeof window !== 'undefined') {
  window.addEventListener?.('beforeunload', flushWorkspacePersistence)
  window.addEventListener?.('pagehide', flushWorkspacePersistence)
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', flushWorkspacePersistence)

const NO_REPLY_TEXT = '已送达，但没有收到回复'

function electronBridge() {
  if (typeof window === 'undefined') return undefined
  return window.electron
}

export interface BotHubState {
  groups: BotGroup[]
  bots: Bot[]
  accounts: Record<string, BotAccount>
  /** Conversation per bot, keyed by bot id. */
  messages: Record<string, ChatMessage[]>
  /** Bot ids whose reply is currently being generated. */
  typing: Record<string, boolean>
  /** Per-account Muse agent.status phrase. */
  activity: Record<string, import('@/types').BotActivity>
  selectedBotId: string | null
  collapsedGroups: Record<string, boolean>
  infoPanelOpen: boolean
  /** Sidebar collapsed into compact icon rail (Grok Bot style). */
  sidebarCollapsed: boolean
  /** Sidebar width in px (dragged by its right edge). */
  sidebarWidth: number
  addBotOpen: boolean
  /** Optional platform pre-highlighted when opening AddBotDialog from Onboarding. */
  addBotInitialPlatform: PlatformId | null
  /** Bumped on every open so each add-bot flow starts fresh. */
  addBotKey: number
  /** Interactive product & security onboarding tour modal. */
  onboardingOpen: boolean
  /** Command palette (⌘K); `paletteQuery` seeds it when typing opens it. */
  paletteOpen: boolean
  paletteQuery: string
  paletteKey: number
  /** Show the embedded platform web session instead of the chat (Electron only). */
  webSessionOpen: boolean
  /** Per-bot remembered WebSession view choice so switching bots and switching back keeps the user's chosen view. */
  webSessionByBot: Record<string, boolean>
  /** Optional deep-link URL to open inside the embedded platform web session. */
  webSessionTargetUrl: string | null
  /** Open the unified Workspace Canvas (Needs you + Working now + Artifacts) in the main pane. */
  canvasOpen: boolean
  /** Open the dedicated Grok Bot-style Settings view in the main pane. */
  settingsOpen: boolean
  settingsTab:
    | 'overview'
    | 'general'
    | 'muse-accounts'
    | 'dot-accounts'
    | 'grok-accounts'
    | 'hark-accounts'
    | 'gemini-accounts'
    | 'gemini-web-accounts'
    | 'hermes-accounts'
    | 'antigravity-accounts'
    | 'cue-accounts'
    | 'ds-bot-accounts'
    | 'orca-accounts'
    | 'today-accounts'
    | 'mcp-hub'
    | 'dispatch-mcp'
    | 'mobile-sync'
    | 'proxy-pool'
  /** Active document/article opened in the right-side Split-Pane Document Canvas. */
  activeDocument: import('@/components/chat/NativeDocumentDialog').NativeDocumentTarget | null
  /** Per-bot pending quote-reply target shown in Composer. */
  replyingTo: Record<string, ChatReplyTarget | undefined>
  hermesSessionErrors: Record<string, string | undefined>
  chatActionErrors: Record<string, string | undefined>
  /** Per-account Grok agentIds explicitly removed from sidebar so auto-sync respects user deletion until manual sync. */
  dismissedGrokAgents: Record<string, string[]>
  /** Per-account DS Bot target ids (`bot:<id>` / `room:<id>`) explicitly removed from sidebar until manual sync. */
  dismissedDsBotAgents: Record<string, string[]>

  // Navigation & layout
  selectBot: (botId: string) => void
  setActiveDocument: (doc: import('@/components/chat/NativeDocumentDialog').NativeDocumentTarget | null) => void
  setReplyTarget: (botId: string, target: ChatReplyTarget | null) => void
  deleteMessages: (botId: string, messageIds: string[]) => void
  toggleGroup: (groupId: string) => void
  /** Create a local sidebar section (Grok-like; not a host API). */
  addGroup: (name?: string) => string
  renameGroup: (groupId: string, name: string) => void
  /** Local drag-reorder: place `groupId` before `beforeId` (or at the end when `null`). */
  reorderGroup: (groupId: string, beforeId: string | null) => void
  /** Drop a section; its bots move to another section. Keeps at least one. */
  removeGroup: (groupId: string) => void
  moveBotToGroup: (botId: string, groupId: string) => void
  togglePinBot: (botId: string) => void
  /** Local drag-reorder: place `botId` before `beforeId` (or at end) inside `groupId`. */
  reorderBot: (botId: string, groupId: string, beforeId: string | null) => void
  toggleInfoPanel: () => void
  toggleSidebarCollapsed: () => void
  setSidebarWidth: (width: number) => void
  setAddBotOpen: (open: boolean, initialPlatform?: PlatformId | null) => void
  setOnboardingOpen: (open: boolean) => void
  toggleWebSession: () => void
  openWebSessionAt: (url?: string | null) => void
  closeWebSession: () => void
  openCanvas: () => void
  closeCanvas: () => void
  setSettingsOpen: (
    open: boolean,
    tab?:
      | 'overview'
      | 'general'
      | 'muse-accounts'
      | 'dot-accounts'
      | 'grok-accounts'
      | 'hark-accounts'
      | 'gemini-accounts'
      | 'gemini-web-accounts'
      | 'hermes-accounts'
      | 'antigravity-accounts'
      | 'cue-accounts'
      | 'ds-bot-accounts'
      | 'orca-accounts'
      | 'today-accounts'
      | 'mcp-hub'
      | 'dispatch-mcp'
      | 'mobile-sync'
      | 'proxy-pool'
  ) => void
  openPalette: (query?: string) => void
  closePalette: () => void
  /** Select the bot `offset` rows away in sidebar order (wraps). */
  selectAdjacentBot: (offset: number) => void

  // Creation
  /** Create a bot (and any new accounts/group), select it, and connect its accounts. */
  addBot: (input: NewBotInput) => string
  addAccountsToBot: (botId: string, drafts: AccountDraft[]) => void
  renameBot: (botId: string, name: string, opts?: { lock?: boolean }) => void
  setBotAvatar: (botId: string, avatar: string | undefined) => void
  setBotCharacter: (botId: string, character: { shape?: string; color?: string }) => void
  /** Delete a bot; accounts no other bot uses are signed out and dropped. */
  removeBot: (botId: string) => Promise<void>

  // Conversation
  sendMessage: (botId: string, text: string, attachments?: AttachmentMeta[]) => Promise<void>
  queueMobileMessage: (command: MobileSendCommand) => MobileSendResult
  retryMessage: (botId: string, messageId: string) => Promise<void>
  receiveMessage: (message: IncomingMessage) => void
  /** Upsert a streaming assistant bubble (same id updated as deltas arrive). */
  applyMessageDelta: (messageId: string, conversationId: string, accountId: string, text: string, widgets?: import('@/types').ChatOptionWidget[], tools?: import('@/types').ChatToolCall[], media?: import('@/types').ChatMediaPart[], richWidgets?: import('@/types').ChatRichWidget[]) => void
  setTyping: (botId: string, isTyping: boolean) => void
  finishReply: (botId: string, stalled?: boolean) => void
  setActivity: (accountId: string, activity: import('@/types').BotActivity | null) => void
  setMessageWidgets: (botId: string, messageId: string, widgets: import('@/types').ChatOptionWidget[]) => void
  selectChatOption: (botId: string, messageId: string, widgetId: string, selectedText: string, optionIndex: number) => Promise<void>
  cancelGeneration: (botId: string) => Promise<void>
  switchMuseSession: (botId: string, sessionId: string) => Promise<void>
  startNewMuseSession: (botId: string) => Promise<void>
  startNewGrokSession: (botId: string) => Promise<void>
  applyHarkHistory: (botId: string, accountId: string, sessionId: string, messages: unknown[]) => void
  switchHarkSession: (botId: string, sessionId: string) => Promise<void>
  /** Resolves to the new Hark conversation id (undefined if the bot is gone). */
  startNewHarkSession: (botId: string, title: string) => Promise<string | undefined>
  switchGeminiSession: (botId: string, sessionId: string) => Promise<void>
  startNewGeminiSession: (botId: string) => Promise<void>
  deleteGeminiSession: (botId: string, sessionId: string) => Promise<void>
  switchHermesSession: (botId: string, sessionId: string) => Promise<void>
  startNewHermesSession: (botId: string) => Promise<boolean>
  switchAntigravitySession: (botId: string, sessionId: string) => Promise<void>
  startNewAntigravitySession: (botId: string) => void
  switchGeminiWebSession: (botId: string, sessionId: string) => Promise<void>
  startNewGeminiWebSession: (botId: string) => void
  deleteGeminiWebSession: (botId: string, sessionId: string) => Promise<void>

  // Bot details
  updateNotes: (botId: string, notes: string) => void
  addMemory: (botId: string, text: string) => void
  removeMemory: (botId: string, memoryId: string) => void

  // Accounts
  removeAccountFromBot: (botId: string, accountId: string) => void
  setActiveAccount: (botId: string, accountId: string) => void
  setSelectedAgent: (botId: string, agentId: string) => void
  renameAccount: (accountId: string, displayName: string) => void
  /** Sign out: clear persist partition + mark offline. */
  signOutAccount: (accountId: string) => Promise<void>
  /** Remove from bot and wipe the partition (full delete). */
  removeAndClearAccount: (botId: string, accountId: string) => Promise<void>
  /** Sign out and remove an account that no longer belongs to any bot. */
  removeOrphanedAccount: (accountId: string) => Promise<void>
  setAccountStatus: (accountId: string, status: ConnectionStatus, detail?: string) => void
  connectAccount: (accountId: string) => Promise<void>
  /** Muse: open same-partition login BrowserWindow. */
  openMuseLogin: (accountId: string) => Promise<void>
  /** Grok: open PKCE login (embedded window by default, or OS browser when `openInBrowser` is true). */
  openGrokLogin: (accountId: string, openInBrowser?: boolean) => Promise<void>
  /** Sync all Agents under a Grok account so each Agent appears as its own Bot in the left sidebar. */
  syncGrokAccountBots: (
    accountId: string,
    opts?: { includeDismissed?: boolean; selectFirst?: boolean; preferredGroupId?: string }
  ) => Promise<number>
  /** Hark: open Hark login window (Google / Apple / Email OTP). */
  openHarkLogin: (accountId: string) => Promise<void>
  /** Dot: open ChatGPT Dot login window (chatgpt.com/dots). */
  openDotLogin: (accountId: string) => Promise<void>
  /** Antigravity: open Google Antigravity login window (antigravity.google.com). */
  openAntigravityLogin: (accountId: string) => Promise<void>
  /** Gemini Web: open Google sign-in window for gemini.google.com. */
  openGeminiWebLogin: (accountId: string) => Promise<void>
  /** Cue: open Cue login window (or system browser when `openInBrowser` is true). */
  openCueLogin: (accountId: string, openInBrowser?: boolean) => Promise<void>
  /** Cue: import Cue/Manus credentials (Bearer JWT, API key, Cookie, or JSON) and sync bots. */
  importCueCredentials: (accountId: string, credential: string) => Promise<void>
  /** Sync all Agents under a Cue account so each account/agent gets a distinct sidebar Bot. */
  syncCueAccountBots: (
    accountId: string,
    opts?: { selectFirst?: boolean; preferredGroupId?: string }
  ) => Promise<number>
  syncDsBotAccountBots: (
    accountId: string,
    opts?: { selectFirst?: boolean; preferredGroupId?: string; includeDismissed?: boolean }
  ) => Promise<number>
  /** Hydrate full Cue session history (older turns + latest messages) for a Cue bot. */
  hydrateCueBotHistory: (botId: string) => Promise<number>
  /** Hydrate an Orca bot's Home-chat history so outside messages sync in. */
  hydrateOrcaBotHistory: (botId: string) => Promise<number>
  /** Pull the latest remote transcript for a bot without disturbing in-flight sends or session switches. */
  refreshBotHistory: (botId: string, opts?: { reason?: HistoryRefreshReason }) => Promise<void>
  /** Inject Grok accessToken (or mark main-captured PKCE session active) in adapter. */
  setGrokAccessToken: (
    accountId: string,
    accessToken?: string,
    accountSlot?: string,
    machineId?: string,
    refreshToken?: string
  ) => Promise<void>
  disconnectAccount: (accountId: string) => Promise<void>
  /** Wipe all stored credentials, tokens, cookies, and proxy pool across all platforms. */
  clearAllCredentials: () => Promise<void>
  /** Wipe all credentials and reset workspace (bots, accounts, messages, groups) to factory defaults. */
  resetWorkspace: () => Promise<void>
}

const seed = createSeed()

export const SIDEBAR_MIN = 240
export const SIDEBAR_MAX = 400
export const SIDEBAR_DEFAULT = 280

function errorMessage(error: unknown): string {
  return error instanceof Error ? formatDeliveryError(error, 'Something went wrong.') : 'Something went wrong.'
}

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record
  const { [key]: _removed, ...rest } = record
  return rest
}

/** Active turns stream at the tail of the transcript, so scan backwards. */
function findMessageIndex(list: ChatMessage[], messageId: string, accountId?: string): number {
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i]!
    if (m.id === messageId && (accountId === undefined || m.accountId === accountId)) return i
  }
  return -1
}

export const useBotStore = create<BotHubState>()(
  persist((set, get) => {
  const updateMessage = (botId: string, messageId: string, patch: Partial<ChatMessage>) =>
    set((state) => {
      const list = state.messages[botId]
      if (!list) return state
      const idx = findMessageIndex(list, messageId)
      if (idx < 0) return state
      const next = list.slice()
      next[idx] = { ...next[idx]!, ...patch }
      return { messages: { ...state.messages, [botId]: next } }
    })

  const patchBot = (botId: string, patch: (bot: Bot) => Partial<Bot>) =>
    set((state) => ({ bots: state.bots.map((b) => (b.id === botId ? { ...b, ...patch(b) } : b)) }))

  // An account or session can be selected again while an earlier request for it is still pending.
  const sessionSelections = new Map<string, symbol>()
  const markSessionSelection = (botId: string) => {
    const selection = Symbol()
    sessionSelections.set(botId, selection)
    return selection
  }
  const isCurrentSession = (bot: Bot, selection: symbol | undefined): boolean => {
    if (sessionSelections.get(bot.id) !== selection) return false
    const current = get().bots.find((b) => b.id === bot.id)
    return Boolean(current && current.activeAccountId === bot.activeAccountId && current.selectedAgentId === bot.selectedAgentId &&
      current.activeSessionId === bot.activeSessionId &&
      current.hermesSessionKey === bot.hermesSessionKey)
  }
  // Keep the previous transcript visible during a manual history load. The
  // baseline identifies which messages are from that transcript at commit.
  const transcriptTransitions = new Map<string, { sessionId: string; previous: ChatMessage[] }>()
  const finalizedReplies = new WeakSet<ChatMessage>()
  const accountGenerations = new Map<string, symbol>()
  const cueRosterGenerations = new Map<string, symbol>()
  const accountConnections = new Map<string, { transport?: Promise<ConnectionStatus> }>()
  const cueCredentialImports = new Map<string, Promise<unknown>>()
  const accountCleanup = new Map<string, Promise<void>>()
  let workspaceGeneration = Symbol()
  let credentialCleanup: Promise<void> | undefined
  const invalidateAccount = (id: string) => accountGenerations.set(id, Symbol())
  const watchAccount = (id: string) => {
    const generation = accountGenerations.get(id)
    const workspace = workspaceGeneration
    return () => accountGenerations.get(id) === generation && workspaceGeneration === workspace
  }

  const invalidateCueRoster = (bot: Bot, accountIds: string[]) => {
    if (bot.platformId !== 'cue') return
    for (const accountId of accountIds) cueRosterGenerations.set(accountId, Symbol())
  }

  const applyAccountLive = (
    accountsMap: Record<string, BotAccount>,
    accountId: string,
    phase: 'online' | 'busy',
    onlyFrom?: ReadonlyArray<ConnectionStatus>
  ): Record<string, BotAccount> => {
    const acc = accountsMap[accountId]
    if (!acc) return accountsMap
    if (acc.status === 'attention') return accountsMap
    if (onlyFrom && !onlyFrom.includes(acc.status)) return accountsMap
    if (acc.status === phase && acc.statusDetail === undefined) return accountsMap
    return {
      ...accountsMap,
      [accountId]: { ...acc, status: phase, statusDetail: undefined }
    }
  }

  const applySettleAccountBusy = (
    accountsMap: Record<string, BotAccount>,
    activityMap: Record<string, import('@/types').BotActivity>,
    typingMap: Record<string, boolean>,
    botsList: ReadonlyArray<Bot>,
    accountId: string,
    botId?: string
  ): Record<string, BotAccount> => {
    const acc = accountsMap[accountId]
    if (!acc || acc.status !== 'busy') return accountsMap
    if (activityMap[accountId]?.busy) return accountsMap
    if (botId && typingMap[botId] === true) return accountsMap
    if (botsList.some((b) => b.activeAccountId === accountId && typingMap[b.id] === true)) {
      return accountsMap
    }
    return {
      ...accountsMap,
      [accountId]: { ...acc, status: 'online', statusDetail: undefined }
    }
  }

  const clearedTurn = (state: BotHubState, bot: Bot) => {
    replyWatchdog.forget(bot.id)
    const typing = omitKey(state.typing, bot.id)
    const accountId = bot.activeAccountId
    const otherTurn = state.bots.some((b) => b.id !== bot.id && b.activeAccountId === accountId && typing[b.id])
    const activity = otherTurn ? state.activity : omitKey(state.activity, accountId)
    const accounts = applySettleAccountBusy(state.accounts, activity, typing, state.bots, accountId)
    return { typing, activity, accounts }
  }

  const clearedSession = (state: BotHubState, bot: Bot) => ({
    ...clearedTurn(state, bot),
    replyingTo: omitKey(state.replyingTo, bot.id),
    chatActionErrors: omitKey(state.chatActionErrors, bot.id)
  })

  const withIncomingReply = (
    state: BotHubState, bot: Bot, list: ChatMessage[], isNew: boolean, accounts = state.accounts
  ) => {
    const selected = state.selectedBotId === bot.id
    const accountId = bot.activeAccountId
    const account = accounts[accountId]
    if (account && isNew) {
      const unread = selected ? 0 : (account.unread ?? 0) + 1
      if (unread !== (account.unread ?? 0)) accounts = { ...accounts, [accountId]: { ...account, unread } }
    }
    return {
      accounts,
      messages: { ...state.messages, [bot.id]: list },
      bots: isNew && !selected
        ? state.bots.map((b) => b.id === bot.id ? { ...b, unread: b.unread + 1 } : b)
        : state.bots
    }
  }

  const setFreshSession = (bot: Bot, activeSessionId: string | undefined, hermesSessionKey?: string) => {
    transcriptTransitions.delete(bot.id)
    set((state) => ({
      ...clearedSession(state, bot),
      bots: state.bots.map((b) => b.id === bot.id
        ? { ...b, activeSessionId, ...(hermesSessionKey ? { hermesSessionKey } : {}) }
        : b),
      messages: { ...state.messages, [bot.id]: [] }
    }))
  }

  const beginHistorySelection = (bot: Bot, sessionId: string) => {
    const selection = markSessionSelection(bot.id)
    const before = get().messages[bot.id] ?? []
    if (bot.activeSessionId !== sessionId) {
      transcriptTransitions.set(bot.id, { sessionId, previous: before })
      set((state) => ({
        ...clearedSession(state, bot),
        bots: state.bots.map((b) => b.id === bot.id ? { ...b, activeSessionId: sessionId } : b)
      }))
    } else {
      setChatActionError(bot.id)
    }
    return { selection, before, target: { ...bot, activeSessionId: sessionId } }
  }


/** Forward newly hydrated bot messages that read as proactive pushes (not replies to a user turn) into rooms. */
function forwardHydratedSpontaneousMessages(botId: string, before: ChatMessage[], hydrated: ChatMessage[]): void {
  const beforeIds = new Set(before.map((m) => m.id))
  const sorted = [...hydrated].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
  let prevRole: string | undefined
  for (const m of sorted) {
    if (m.role === 'user') {
      prevRole = m.role
      continue
    }
    const text = (m.text ?? '').trim()
    const delivery = (m as { delivery?: string }).delivery
    const partial = delivery === 'sending' || delivery === 'accepted' || delivery === 'streaming'
    if (m.role === 'bot' && !beforeIds.has(m.id) && prevRole !== 'user' && text && !partial && !/^\s*\[TOOL\]/i.test(text)) {
      // Keep attachment references (docs/files) alongside the message text so rooms do not see only a bare filename.
      const refs = (m.attachments ?? [])
        .map((a) => {
          const x = a as unknown as Record<string, unknown>
          const name = typeof x.name === 'string' ? x.name : typeof x.fileName === 'string' ? x.fileName : ''
          const url = typeof x.url === 'string' ? x.url : typeof x.path === 'string' ? x.path : ''
          return [name, url].filter(Boolean).join(' ')
        })
        .filter((v) => v && !text.includes(v))
      const body = refs.length ? `${text}\n${refs.map((r) => `[${r}]`).join(' ')}` : text
      forwardSpontaneousMessage(botId, body, m.id)
    }
    prevRole = m.role
  }
}

  const commitHistory = (
    bot: Bot,
    selection: symbol,
    before: ChatMessage[],
    history: ChatMessage[],
    mergeOptions?: HydratedMergeOptions
  ) => {
    if (!isCurrentSession(bot, selection)) return
    forwardHydratedSpontaneousMessages(bot.id, before, history)
    historyRefreshCoordinator.markHydrated(bot)
    set((state) => {
      if (!isCurrentSession(bot, selection)) return state
      const transition = transcriptTransitions.get(bot.id)
      const previous = transition && transition.sessionId === bot.activeSessionId
        ? new Set(transition.previous.map((m) => m.id)) : undefined
      transcriptTransitions.delete(bot.id)
      const local = (state.messages[bot.id] ?? []).filter((m) => !previous?.has(m.id))
      return {
        messages: { ...state.messages, [bot.id]: mergeHydratedMessages(local, history, before, mergeOptions) },
        accounts: applyAccountLive(state.accounts, bot.activeAccountId, 'online', ['offline', 'error'])
      }
    })
  }

  const ensureAccountLive = (
    accountId: string,
    phase: 'online' | 'busy',
    opts?: { onlyFrom?: ReadonlyArray<ConnectionStatus> }
  ) =>
    set((state) => {
      const nextAccounts = applyAccountLive(state.accounts, accountId, phase, opts?.onlyFrom)
      return nextAccounts === state.accounts ? state : { accounts: nextAccounts }
    })

  const settleAccountBusy = (accountId: string, botId?: string) =>
    set((state) => {
      const nextAccounts = applySettleAccountBusy(
        state.accounts,
        state.activity,
        state.typing,
        state.bots,
        accountId,
        botId
      )
      return nextAccounts === state.accounts ? state : { accounts: nextAccounts }
    })

  const pendingHarkSelections = new Map<string, symbol>()
  const loadHarkSession = async (bot: Bot, sessionId: string | undefined, selection: symbol | undefined) => {
    const accountId = bot.activeAccountId
    const accountIsCurrent = watchAccount(accountId)
    const isCurrent = () => accountIsCurrent() && isCurrentSession(bot, selection)
    const before = get().messages[bot.id] ?? []
    let result
    try {
      result = await electronBridge()?.hark?.rpc(sessionId
        ? { accountId, op: 'conversationSnapshot', conversationId: sessionId }
        : { accountId, op: 'mainConversation' })
    } catch (error) {
      if (isCurrent()) throw error
      return
    }
    if (!isCurrent()) return
    if (!result?.ok) throw new Error(result?.message ?? 'Hark unavailable')
    const id = (result.data as { conversationId?: string } | null)?.conversationId
    if (typeof id !== 'string' || !id.trim()) throw new Error('Hark returned no conversation ID')
    if (sessionId && sessionId !== id) throw new Error('Hark returned a different conversation')
    const history = harkHistory(result.data, bot.id, accountId)
    historyRefreshCoordinator.markHydrated({ ...bot, activeSessionId: id })
    set((state) => {
      if (!isCurrent()) return state
      const switched = Boolean(bot.activeSessionId && bot.activeSessionId !== id)
      const turn = switched ? clearedSession(state, bot) : undefined
      return {
        ...turn,
        ...(bot.activeSessionId !== id ? { bots: state.bots.map((b) => b.id === bot.id ? { ...b, activeSessionId: id } : b) } : {}),
        messages: { ...state.messages, [bot.id]: switched ? history : mergeHydratedMessages(state.messages[bot.id] ?? [], history, before) },
        accounts: applyAccountLive(turn?.accounts ?? state.accounts, accountId, 'online', ['offline', 'error'])
      }
    })
  }

  const setHermesSessionError = (botId: string, error?: string) =>
    set((state) => ({ hermesSessionErrors: { ...state.hermesSessionErrors, [botId]: error } }))

  const setChatActionError = (botId: string, error?: string) =>
    set((state) => {
      if (state.chatActionErrors[botId] === error) return state
      return {
        chatActionErrors: error ? { ...state.chatActionErrors, [botId]: error } : omitKey(state.chatActionErrors, botId)
      }
    })

  const reportHistoryError = (bot: Bot, selection: symbol, error: unknown) => {
    if (isCurrentSession(bot, selection)) setChatActionError(bot.id, errorMessage(error))
    return undefined
  }

  const patchAccount = (accountId: string, patch: Partial<BotAccount>) =>
    set((state) => {
      const account = state.accounts[accountId]
      if (!account) return state
      const next = { ...account, ...patch }
      return shallow(account, next) ? state : { accounts: { ...state.accounts, [accountId]: next } }
    })

  const cleanupAccount = (account: BotAccount): Promise<void> => {
    const { id: accountId, platformId } = account
    const pending = accountCleanup.get(accountId)
    if (pending) return pending
    const connection = accountConnections.get(accountId)
    const credentialImport = cueCredentialImports.get(accountId)
    const job = Promise.resolve().then(async () => {
      await Promise.allSettled([connection?.transport, credentialImport])
      const bridge = electronBridge()
      const adapter = adapterRegistry.get(platformId)
      await Promise.resolve().then(() => adapter?.disconnect(accountId)).catch(() => undefined)
      try {
        if (platformId === 'meta-muse' && bridge?.muse?.signOut) {
          await bridge.muse.signOut(accountId)
        } else {
          try {
            const platformBridge = platformId === 'grok' ? bridge?.grok
              : platformId === 'dot' ? bridge?.dot
              : platformId === 'hark' ? bridge?.hark
              : platformId === 'gemini' ? bridge?.gemini
              : platformId === 'hermes' ? bridge?.hermes
              : platformId === 'antigravity' ? bridge?.antigravity
              : platformId === 'gemini-web' ? bridge?.geminiWeb
              : platformId === 'cue' ? bridge?.cue
              : platformId === 'ds-bot' ? bridge?.dsBot
              : platformId === 'orca' ? bridge?.orca
              : platformId === 'today' ? bridge?.today : undefined
            await platformBridge?.clearAuth?.(accountId)
          } finally {
            if (platformId === 'grok') (adapter as { clearAuth?: (id: string) => void })?.clearAuth?.(accountId)
            if (platformId !== 'hermes' && platformId !== 'ds-bot' && platformId !== 'orca') {
              await bridge?.webViews?.clearPartition?.(accountId)
            }
          }
        }
        patchAccount(accountId, { status: 'offline', statusDetail: 'Signed out', unread: 0 })
      } catch (error) {
        patchAccount(accountId, { statusDetail: errorMessage(error) })
      } finally {
        await bridge?.muse?.setProxy?.(accountId, { mode: 'direct' }).catch(() => undefined)
      }
    }).finally(() => {
      accountCleanup.delete(accountId)
      patchAccount(accountId, { pending: false })
      flushWorkspacePersistence()
    })
    accountCleanup.set(accountId, job)
    patchAccount(accountId, { pending: true })
    return job
  }

  const cueHistoryRequests = new Map<string, symbol | undefined>()

  const hydrateCueHistoryForBot = async (accountId: string, bot: Bot): Promise<number> => {
    const bridge = electronBridge()
    if (!bridge?.cue?.rpc || accountId !== bot.activeAccountId) return 0
    const selection = sessionSelections.get(bot.id)
    const accountIsCurrent = watchAccount(accountId)
    if (!isCurrentSession(bot, selection)) return 0
    const key = JSON.stringify([bot.id, accountId, bot.selectedAgentId, bot.activeSessionId])
    if (cueHistoryRequests.has(key) && cueHistoryRequests.get(key) === selection) return 0
    cueHistoryRequests.set(key, selection)
    const before = get().messages[bot.id] ?? []
    try {
      const res = await bridge.cue
        .rpc({
          accountId,
          op: 'getHistory',
          sessionId: bot.activeSessionId,
          agentId: bot.selectedAgentId,
          limit: 300
        })
        .catch(() => null)
      if (!res?.ok || !res.data || typeof res.data !== 'object') return 0
      const data = res.data as { sessionId?: unknown; messages?: unknown }
      const resolvedSessionId = trimStr(data.sessionId) || undefined
      if ((bot.activeSessionId && resolvedSessionId && bot.activeSessionId !== resolvedSessionId) ||
          !accountIsCurrent() || !isCurrentSession(bot, selection)) return 0
      const hydrated = cueHistory(data.messages, bot.id, accountId, bot.selectedAgentId)
      if (hydrated.length > 0 || (resolvedSessionId && resolvedSessionId !== bot.activeSessionId)) {
        set((s) => ({
          ...(resolvedSessionId && resolvedSessionId !== bot.activeSessionId
            ? { bots: s.bots.map((b) => b.id === bot.id ? { ...b, activeSessionId: resolvedSessionId } : b) }
            : {}),
          messages: { ...s.messages, [bot.id]: mergeHydratedMessages(s.messages[bot.id] ?? [], hydrated, before) }
        }))
      }
      if (isCurrentSession(bot, selection)) historyRefreshCoordinator.markHydrated(bot)
      return hydrated.length
    } finally {
      if (cueHistoryRequests.get(key) === selection) cueHistoryRequests.delete(key)
    }
  }

  const orcaHistoryRequests = new Set<string>()

  /**
   * Pull an Orca bot's Home-chat transcript (`agent read` in main) and merge
   * it in, so messages sent from the Orca app sync without a BotArk send.
   * Guarded against overlap and against running while a send for this bot
   * is in flight (typing), which could race the reply read-back.
   */
  const hydrateOrcaHistoryForBot = async (accountId: string, bot: Bot): Promise<number> => {
    const bridge = electronBridge()
    if (!bridge?.orca?.rpc || accountId !== bot.activeAccountId || bot.platformId !== 'orca') return 0
    if (get().typing[bot.id]) return 0
    const key = JSON.stringify([bot.id, accountId])
    if (orcaHistoryRequests.has(key)) return 0
    orcaHistoryRequests.add(key)
    const selection = sessionSelections.get(bot.id)
    const accountIsCurrent = watchAccount(accountId)
    const before = get().messages[bot.id] ?? []
    try {
      const res = await bridge.orca.rpc({ accountId, op: 'getHistory' }).catch(() => null)
      if (!res?.ok || !res.data || typeof res.data !== 'object') return 0
      if (!accountIsCurrent() || !isCurrentSession(bot, selection)) return 0
      const data = res.data as { sessionId?: unknown; messages?: unknown }
      const resolvedSessionId = trimStr(data.sessionId) || undefined
      const hydrated = orcaHistory(data, bot.id, accountId)
      if (!hydrated) return 0
      if (hydrated.length > 0 || (resolvedSessionId && resolvedSessionId !== bot.activeSessionId)) {
        historyRefreshCoordinator.markHydrated(
          resolvedSessionId ? { ...bot, activeSessionId: resolvedSessionId } : bot
        )
        set((s) => {
          const existing = s.messages[bot.id] ?? []
          const reconciled = reconcileOrcaHistory(hydrated, existing, accountId, resolvedSessionId)
          const hydratedIds = new Set(reconciled.map((m) => m.id))
          const existingIds = new Set(existing.map((m) => m.id))
          // Local copies of turns now present in history (sent from BotArk
          // with random local ids) would duplicate: match them in order to
          // newly seen remote occurrences, adopting the real local send time
          // and clearing any premature no-reply flag, while keeping
          // in-flight/failed locals untouched.
          const remoteQueues = new Map<string, number[]>()
          reconciled.forEach((m, idx) => {
            if (existingIds.has(m.id)) return
            const k = `${m.role}:${m.text.trim()}`
            const queue = remoteQueues.get(k)
            if (queue) queue.push(idx)
            else remoteQueues.set(k, [idx])
          })
          const adoptedCreatedAt = new Map<number, number>()
          const dedupedExisting = existing.filter((m) => {
            if (m.accountId !== accountId || hydratedIds.has(m.id) || m.id.startsWith('orca_')) return true
            if (m.delivery === 'sending' || m.delivery === 'accepted' || m.delivery === 'failed') return true
            const k = `${m.role}:${m.text.trim()}`
            const remoteIdx = remoteQueues.get(k)?.shift()
            if (remoteIdx === undefined) return true
            adoptedCreatedAt.set(remoteIdx, m.createdAt)
            return false
          })
          const adjusted = reconciled.map((m, idx) => {
            const adopted = adoptedCreatedAt.get(idx)
            if (adopted === undefined) return m
            return m.role === 'user'
              ? { ...m, createdAt: adopted, delivery: 'sent' as const, error: undefined }
              : { ...m, createdAt: adopted }
          })
          return {
            ...(resolvedSessionId && resolvedSessionId !== bot.activeSessionId
              ? { bots: s.bots.map((b) => b.id === bot.id ? { ...b, activeSessionId: resolvedSessionId } : b) }
              : {}),
            accounts: applyAccountLive(s.accounts, accountId, 'online', ['offline', 'error']),
            messages: {
              ...s.messages,
              [bot.id]: mergeHydratedMessages(dedupedExisting, adjusted, before)
            }
          }
        })
      }
      return hydrated.length
    } finally {
      orcaHistoryRequests.delete(key)
    }
  }

  const loadBotHistory = async (bot: Bot): Promise<void> => {
    const bridge = electronBridge()
    const accountId = bot.activeAccountId
    if (!bridge || !accountId) return
    const selection = sessionSelections.get(bot.id)
    const accountIsCurrent = watchAccount(accountId)
    const isCurrent = () => accountIsCurrent() && isCurrentSession(bot, selection)
    await historyRefreshCoordinator.run(historyScopeKey(bot), selection, async () => {
      if (!isCurrent()) return
      const before = get().messages[bot.id] ?? []
      const applyHydrated = (hydrated: ChatMessage[] | undefined, mergeOptions?: HydratedMergeOptions) => {
        if (!hydrated || !isCurrent()) return
        forwardHydratedSpontaneousMessages(bot.id, before, hydrated)
        historyRefreshCoordinator.markHydrated(bot)
        set((s) => {
          if (!isCurrent()) return s
          return {
            messages: { ...s.messages, [bot.id]: mergeHydratedMessages(s.messages[bot.id] ?? [], hydrated, before, mergeOptions) },
            accounts: applyAccountLive(s.accounts, accountId, 'online', ['offline', 'error'])
          }
        })
      }
      const applyAgentHistory = (hydrated: ChatMessage[] | undefined, agentId: string) => {
        if (!hydrated || !isCurrent()) return
        historyRefreshCoordinator.markHydrated(bot)
        set((s) => ({
          accounts: applyAccountLive(s.accounts, accountId, 'online', ['offline', 'error']),
          messages: {
            ...s.messages,
            [bot.id]: hydrated.length === 0
              ? (s.messages[bot.id] ?? []).filter((m) => !m.agentId || m.agentId === agentId)
              : mergeHydratedMessages(s.messages[bot.id] ?? [], hydrated, before)
          }
        }))
      }
      try {
        switch (bot.platformId) {
          case 'grok': {
            const agentId = bot.selectedAgentId?.trim()
            if (!agentId || !bridge.grok?.rpc) return
            const res = await bridge.grok.rpc({
              accountId,
              op: 'listTranscriptEntries',
              agentId,
              sessionId: bot.activeSessionId ?? '',
              limit: 60
            })
            if (res?.ok) applyAgentHistory(grokHistory(res.data, bot.id, accountId, agentId), agentId)
            return
          }
          case 'ds-bot': {
            const agentId = bot.selectedAgentId?.trim()
            if (!agentId || !bridge.dsBot?.rpc) return
            const res = await bridge.dsBot.rpc({ accountId, op: 'getHistory', agentId })
            if (res?.ok) applyAgentHistory(dsBotHistory(res.data, bot.id, accountId, agentId), agentId)
            return
          }
          case 'cue':
            await hydrateCueHistoryForBot(accountId, bot)
            return
          case 'orca':
            if (!bridge.orca?.rpc) return
            await hydrateOrcaHistoryForBot(accountId, bot)
            return
          case 'dot': {
            if (!bridge.dot?.rpc) return
            const res = await bridge.dot.rpc({ accountId, op: 'listRoomMessages', limit: 32 })
            if (!isCurrent() || !res?.ok || !res.data || typeof res.data !== 'object') return
            const d = res.data as { roomId?: string; messages?: unknown }
            const hydrated = dotHistory(d.messages, bot.id, accountId)
            historyRefreshCoordinator.markHydrated(bot)
            if (d.roomId && d.roomId !== bot.activeSessionId) {
              patchBot(bot.id, () => ({ activeSessionId: d.roomId! }))
            }
            if (hydrated.length > 0) {
              set((s) => ({
                messages: { ...s.messages, [bot.id]: mergeHydratedMessages(s.messages[bot.id] ?? [], hydrated, before) }
              }))
            }
            return
          }
          case 'meta-muse': {
            if (!bot.activeSessionId || !bridge.muse?.loadSessionHistory) return
            const rows = await bridge.muse.loadSessionHistory(accountId, bot.activeSessionId)
            applyHydrated(museHistory(rows, bot.id, accountId), { turnMediaDedup: true })
            return
          }
          case 'hark': {
            if (!bridge.hark?.rpc || pendingHarkSelections.has(bot.id)) return
            await loadHarkSession(bot, bot.activeSessionId, selection)
            return
          }
          case 'gemini': {
            if (!bot.activeSessionId || !bridge.gemini?.getHistory) return
            const history = await bridge.gemini.getHistory(accountId, bot.activeSessionId)
            const hydrated = history.map(({ thought, ...message }) => ({
              ...message,
              botId: bot.id,
              accountId,
              delivery: message.role === 'user' ? 'sent' as const : undefined,
              tools: thoughtTools(message.id, thought)
            }))
            applyHydrated(hydrated)
            return
          }
          case 'hermes': {
            if (!bot.activeSessionId || !bridge.hermes?.rpc) return
            const res = await bridge.hermes.rpc({ accountId, op: 'getSessionMessages', sessionId: bot.activeSessionId })
            if (res?.ok) applyHydrated(hermesHistory(res.data, bot.id, accountId))
            return
          }
          case 'antigravity': {
            if (!bot.activeSessionId || !bridge.antigravity?.rpc) return
            const res = await bridge.antigravity.rpc({
              accountId,
              action: 'getConversation',
              conversationId: bot.activeSessionId
            })
            if (res?.ok) applyHydrated(antigravityHistory(res.data, bot.id, accountId))
            return
          }
          case 'gemini-web': {
            if (!bot.activeSessionId || !bridge.geminiWeb?.rpc) return
            const res = await bridge.geminiWeb.rpc({
              accountId,
              action: 'getConversation',
              conversationId: bot.activeSessionId
            })
            if (res?.ok) applyHydrated(geminiWebHistory(res.data, bot.id, accountId))
            return
          }
        }
      } catch {
        // Keep the cached transcript when an opportunistic refresh fails.
      }
    })
  }

  const attempts = createDeliveryAttempts()
  const orcaDeliveryAborts = new Map<string, Set<AbortController>>()

  /** Hand a stored user message to the bot's platform adapter. */
  const deliver = async (botId: string, messageId: string, retry = false) => {
    const state = get()
    const bot = state.bots.find((b) => b.id === botId)
    const message = state.messages[botId]?.find((m) => m.id === messageId)
    if (!bot || !message || bot.activeAccountId !== message.accountId ||
        (message.agentId && message.agentId !== bot.selectedAgentId)) return

    const adapter = adapterRegistry.get(bot.platformId)
    if (!adapter) {
      updateMessage(botId, messageId, { delivery: 'failed', error: 'This platform is not available yet.' })
      return
    }

    const key = JSON.stringify([botId, messageId])
    const attempt = attempts.begin(key)
    if (!attempt) return
    const abortController = bot.platformId === 'orca' ? new AbortController() : undefined
    if (abortController) {
      let controllers = orcaDeliveryAborts.get(botId)
      if (!controllers) {
        controllers = new Set()
        orcaDeliveryAborts.set(botId, controllers)
      }
      controllers.add(abortController)
    }
    const finish = () => {
      attempts.finish(key, attempt)
      if (abortController) {
        const controllers = orcaDeliveryAborts.get(botId)
        controllers?.delete(abortController)
        if (controllers?.size === 0) orcaDeliveryAborts.delete(botId)
      }
    }
    const accountIsCurrent = watchAccount(message.accountId)
    const isCurrent = () => attempts.isCurrent(key, attempt) && accountIsCurrent() &&
      get().messages[botId]?.some((m) => m.id === messageId && m.accountId === message.accountId)
    const selection = sessionSelections.get(botId)
    if (retry) updateMessage(botId, messageId, { delivery: 'sending', error: undefined })

    const applyReceipt = (receipt: SendReceipt) => {
      if (!isCurrent()) return
      const loading = transcriptTransitions.get(botId)
      if (receipt.sessionId && receipt.sessionId !== bot.activeSessionId && isCurrentSession(bot, selection) &&
          (!loading || loading.sessionId !== bot.activeSessionId)) {
        patchBot(botId, () => ({ activeSessionId: receipt.sessionId }))
      }
      const current = get().messages[botId]?.find((m) => m.id === messageId)
      if (current?.delivery !== 'sent') {
        updateMessage(botId, messageId, receipt.noReply
          ? { delivery: 'no-reply', error: NO_REPLY_TEXT }
          : { delivery: 'sent', error: undefined })
      }
      ensureAccountLive(message.accountId, 'online', { onlyFrom: ['offline', 'error'] })
      settleAccountBusy(message.accountId, botId)
    }

    let accepted = false
    let timedOut = false
    const onAccepted = () => {
      if (accepted || !isCurrent()) return
      accepted = true
      const current = get().messages[botId]?.find((m) => m.id === messageId)
      if (current?.delivery === 'sending') updateMessage(botId, messageId, { delivery: 'accepted', error: undefined })
      ensureAccountLive(message.accountId, 'online', { onlyFrom: ['offline', 'error'] })
    }
    const applyError = (error: unknown, late = false) => {
      if (!isCurrent()) return
      if (error instanceof SendTimeoutError && isCurrentSession(bot, selection)) get().finishReply(botId)
      const current = get().messages[botId]?.find((m) => m.id === messageId)
      if (!current || current.delivery === 'sent') return
      if (error instanceof SendTimeoutError) {
        updateMessage(botId, messageId, { delivery: 'no-reply', error: SEND_STILL_PENDING_TEXT })
      } else if (abortController?.signal.aborted && error instanceof DOMException && error.name === 'AbortError') {
        updateMessage(botId, messageId, deliveryAfterError(accepted, 'other', '已停止 Orca 运行'))
      } else if (error instanceof AdapterError && error.code === 'no-reply') {
        updateMessage(botId, messageId, deliveryAfterError(accepted, 'no-reply', error.message || NO_REPLY_TEXT))
      } else if (late && !accepted) {
        updateMessage(botId, messageId, { delivery: 'no-reply', error: SEND_TIMEOUT_TEXT })
      } else if (isSupersededTurnError(error)) {
        updateMessage(botId, messageId, { delivery: 'superseded', error: undefined })
      } else {
        updateMessage(botId, messageId, deliveryAfterError(accepted, 'other', errorMessage(error)))
      }
    }

    try {
      const outboundText =
        message.replyQuote && bot.platformId !== 'grok'
          ? `> ${message.replyQuote.replace(/\n/g, '\n> ')}\n\n${message.text}`
          : message.text
      const receipt = await withTimeout(
        adapter.sendMessage({
          userMessageId: messageId,
          conversationId: botId,
          accountId: message.accountId,
          agentId: bot.selectedAgentId,
          sessionId: bot.activeSessionId,
          ...(bot.hermesSessionKey ? { hermesSessionKey: bot.hermesSessionKey } : {}),
          text: outboundText,
          attachments: message.attachments,
          replyToId: message.replyToId,
          replyQuote: message.replyQuote,
          onAccepted,
          ...(abortController ? { signal: abortController.signal } : {})
        }),
        SEND_HARD_TIMEOUT_MS,
        (late) => {
          try {
            if (late.ok) applyReceipt(late.value)
            else applyError(late.error, true)
          } finally {
            finish()
          }
        }
      )
      applyReceipt(receipt)
    } catch (error) {
      timedOut = error instanceof SendTimeoutError
      applyError(error)
    } finally {
      if (!timedOut) finish()
    }
  }

  const enqueueUserMessage = (bot: Bot, text: string, attachments?: AttachmentMeta[], clientMessageId?: string) => {
    const botId = bot.id
    const replyTarget = clientMessageId ? undefined : get().replyingTo[botId]
    const message: ChatMessage = {
      id: clientMessageId ?? createId('msg'),
      botId,
      accountId: bot.activeAccountId,
      ...(bot.selectedAgentId ? { agentId: bot.selectedAgentId } : {}),
      role: 'user',
      text,
      createdAt: Date.now(),
      delivery: 'sending',
      ...(replyTarget ? { replyToId: replyTarget.entryId, replyQuote: replyTarget.quote } : {}),
      attachments: attachments?.length ? attachments : undefined
    }
    set((state) => {
      const { [botId]: _clearedReply, ...restReplies } = state.replyingTo
      return {
        replyingTo: clientMessageId ? state.replyingTo : restReplies,
        messages: { ...state.messages, [botId]: [...(state.messages[botId] ?? []), message] }
      }
    })
    return message.id
  }

  return {
    ...seed,
    typing: {},
    activity: {},
    selectedBotId: seed.bots[0]?.id ?? null,
    collapsedGroups: {},
    infoPanelOpen: true,
    sidebarCollapsed: false,
    sidebarWidth: SIDEBAR_DEFAULT,
    addBotOpen: false,
    addBotInitialPlatform: null,
    addBotKey: 0,
    onboardingOpen: false,
    paletteOpen: false,
    paletteQuery: '',
    paletteKey: 0,
    webSessionOpen: false,
    webSessionByBot: {},
    webSessionTargetUrl: null,
    canvasOpen: false,
    settingsOpen: false,
    settingsTab: 'overview',
    activeDocument: null,
    replyingTo: {},
    hermesSessionErrors: {},
    chatActionErrors: {},
    dismissedGrokAgents: {},
    dismissedDsBotAgents: {},

    setActiveDocument: (doc) => set({ activeDocument: doc }),

    setReplyTarget: (botId, target) =>
      set((state) => {
        if (!target) {
          if (!state.replyingTo[botId]) return state
          const { [botId]: _removed, ...rest } = state.replyingTo
          return { replyingTo: rest }
        }
        return { replyingTo: { ...state.replyingTo, [botId]: target } }
      }),

    deleteMessages: (botId, messageIds) =>
      set((state) => {
        const list = state.messages[botId]
        if (!list || messageIds.length === 0) return state
        const drop = new Set(messageIds)
        const nextList = list.filter((m) => !drop.has(m.id))
        if (nextList.length === list.length) return state
        return { messages: { ...state.messages, [botId]: nextList } }
      }),

    selectBot: (botId) => {
      const prevBotId = get().selectedBotId
      const prevWebOpen = get().webSessionOpen
      set((state) => {
        const targetBot = state.bots.find((b) => b.id === botId)
        let nextAccounts = state.accounts
        if (targetBot) {
          for (const accId of targetBot.accountIds) {
            const acc = nextAccounts[accId]
            if (acc && (acc.unread ?? 0) > 0) {
              nextAccounts = {
                ...nextAccounts,
                [accId]: { ...acc, unread: 0 }
              }
            }
          }
        }
        const rememberedMap =
          state.selectedBotId && state.selectedBotId !== botId
            ? { ...(state.webSessionByBot ?? {}), [state.selectedBotId]: state.webSessionOpen }
            : (state.webSessionByBot ?? {})
        const nextWebSessionOpen =
          state.selectedBotId === botId
            ? state.webSessionOpen
            : Boolean(botId && rememberedMap[botId])
        return {
          selectedBotId: botId,
          settingsOpen: false,
          canvasOpen: false,
          webSessionOpen: nextWebSessionOpen,
          webSessionByBot: rememberedMap,
          webSessionTargetUrl: state.selectedBotId === botId ? state.webSessionTargetUrl : null,
          activeDocument:
            state.activeDocument && targetBot?.accountIds.includes(state.activeDocument.accountId)
              ? state.activeDocument
              : null,
          accounts: nextAccounts,
          bots: state.bots.map((b) => (b.id === botId && b.unread > 0 ? { ...b, unread: 0 } : b))
        }
      })
      if (prevWebOpen && prevBotId && prevBotId !== botId) {
        const prevBot = get().bots.find((b) => b.id === prevBotId)
        const prevAcc = prevBot ? get().accounts[prevBot.activeAccountId] : undefined
        if (prevAcc && (prevAcc.status === 'offline' || prevAcc.status === 'error') && !prevAcc.pending) {
          void get().connectAccount(prevAcc.id)
        }
      }
      if (botId) {
        const nextBot = get().bots.find((b) => b.id === botId)
        const nextAcc = nextBot ? get().accounts[nextBot.activeAccountId] : undefined
        if (nextAcc && (nextAcc.status === 'offline' || nextAcc.status === 'error') && !nextAcc.pending) {
          void get().connectAccount(nextAcc.id)
        }
        if (nextBot && nextAcc && (nextAcc.status === 'online' || nextAcc.status === 'busy' || nextAcc.status === 'attention')) {
          void get().refreshBotHistory(nextBot.id, { reason: 'select' })
        }
        if (nextBot?.platformId === 'orca' && nextAcc && (nextAcc.status === 'online' || nextAcc.status === 'busy' || nextAcc.status === 'attention')) {
          void hydrateOrcaHistoryForBot(nextAcc.id, nextBot)
        }
      }
    },

    toggleGroup: (groupId) =>
      set((state) => ({
        collapsedGroups: { ...state.collapsedGroups, [groupId]: !state.collapsedGroups[groupId] }
      })),

    addGroup: (name) => {
      const id = createId('grp')
      set((state) => ({
        groups: [...state.groups, { id, name: uniqueGroupName(state.groups, name?.trim() || undefined) }],
        collapsedGroups: { ...state.collapsedGroups, [id]: false }
      }))
      return id
    },

    renameGroup: (groupId, name) => {
      const next = name.trim()
      if (!next) return
      set((state) => ({
        groups: state.groups.map((g) => (g.id === groupId ? { ...g, name: next } : g))
      }))
    },

    reorderGroup: (groupId, beforeId) =>
      set((state) => {
        if (groupId === beforeId) return state
        const from = state.groups.findIndex((g) => g.id === groupId)
        if (from < 0) return state
        const moved = state.groups[from]
        const rest = state.groups.filter((g) => g.id !== groupId)
        const at = beforeId ? rest.findIndex((g) => g.id === beforeId) : rest.length
        rest.splice(at < 0 ? rest.length : at, 0, moved)
        if (rest.every((g, i) => g.id === state.groups[i].id)) return state
        return { groups: rest }
      }),

    removeGroup: (groupId) =>
      set((state) => {
        if (state.groups.length <= 1) return state
        if (!state.groups.some((g) => g.id === groupId)) return state
        const fallback = state.groups.find((g) => g.id !== groupId)
        if (!fallback) return state
        const { [groupId]: _collapsed, ...collapsedGroups } = state.collapsedGroups
        return {
          groups: state.groups.filter((g) => g.id !== groupId),
          bots: state.bots.map((b) => (b.groupId === groupId ? { ...b, groupId: fallback.id } : b)),
          collapsedGroups
        }
      }),

    moveBotToGroup: (botId, groupId) =>
      set((state) => {
        if (!state.groups.some((g) => g.id === groupId)) return state
        return {
          bots: state.bots.map((b) => (b.id === botId ? { ...b, groupId } : b)),
          collapsedGroups: { ...state.collapsedGroups, [groupId]: false }
        }
      }),

    togglePinBot: (botId) =>
      set((state) => ({ bots: state.bots.map((b) => (b.id === botId ? { ...b, pinned: !b.pinned } : b)) })),

    reorderBot: (botId, groupId, beforeId) =>
      set((state) => {
        if (botId === beforeId) return state
        const bot = state.bots.find((b) => b.id === botId)
        if (!bot || !state.groups.some((g) => g.id === groupId)) return state
        const rest = state.bots.filter((b) => b.id !== botId)
        const moved = { ...bot, groupId }
        let at = beforeId ? rest.findIndex((b) => b.id === beforeId) : -1
        if (at < 0) {
          const lastInGroup = rest.map((b) => b.groupId).lastIndexOf(groupId)
          at = lastInGroup < 0 ? rest.length : lastInGroup + 1
        }
        rest.splice(at, 0, moved)
        return { bots: rest }
      }),

    toggleInfoPanel: () => set((state) => ({ infoPanelOpen: !state.infoPanelOpen })),

    toggleSidebarCollapsed: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),

    setSidebarWidth: (width) =>
      set({ sidebarWidth: Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, width))) }),

    setAddBotOpen: (open, initialPlatform = null) =>
      set((state) =>
        open
          ? {
              addBotOpen: true,
              addBotInitialPlatform: initialPlatform,
              addBotKey: state.addBotKey + 1,
              onboardingOpen: false
            }
          : { addBotOpen: false, addBotInitialPlatform: null }
      ),

    setOnboardingOpen: (open) => set({ onboardingOpen: open }),

    toggleWebSession: () => {
      const wasOpen = get().webSessionOpen
      const selectedBotId = get().selectedBotId
      set((state) => {
        const nextOpen = !state.webSessionOpen
        return {
          webSessionOpen: nextOpen,
          webSessionByBot: state.selectedBotId
            ? { ...(state.webSessionByBot ?? {}), [state.selectedBotId]: nextOpen }
            : (state.webSessionByBot ?? {}),
          webSessionTargetUrl: state.webSessionOpen ? null : state.webSessionTargetUrl
        }
      })
      if (wasOpen && selectedBotId) {
        const bot = get().bots.find((b) => b.id === selectedBotId)
        const acc = bot ? get().accounts[bot.activeAccountId] : undefined
        if (acc && (acc.status === 'offline' || acc.status === 'error')) {
          void get().connectAccount(acc.id)
        } else if (bot && acc) {
          void get().refreshBotHistory(bot.id, { reason: 'select' })
        }
      }
    },

    openWebSessionAt: (url) =>
      set((state) => ({
        webSessionOpen: true,
        webSessionByBot: state.selectedBotId
          ? { ...(state.webSessionByBot ?? {}), [state.selectedBotId]: true }
          : (state.webSessionByBot ?? {}),
        webSessionTargetUrl: url && /^https?:\/\//i.test(url) ? url : null
      })),

    closeWebSession: () => {
      const wasOpen = get().webSessionOpen
      const selectedBotId = get().selectedBotId
      set((state) => ({
        webSessionOpen: false,
        webSessionByBot: state.selectedBotId
          ? { ...(state.webSessionByBot ?? {}), [state.selectedBotId]: false }
          : (state.webSessionByBot ?? {}),
        webSessionTargetUrl: null
      }))
      if (wasOpen && selectedBotId) {
        const bot = get().bots.find((b) => b.id === selectedBotId)
        const acc = bot ? get().accounts[bot.activeAccountId] : undefined
        if (acc && (acc.status === 'offline' || acc.status === 'error')) {
          void get().connectAccount(acc.id)
        } else if (bot && acc) {
          void get().refreshBotHistory(bot.id, { reason: 'select' })
        }
      }
    },

    openCanvas: () => set({ canvasOpen: true, settingsOpen: false }),

    closeCanvas: () => set({ canvasOpen: false }),

    setSettingsOpen: (open, tab) =>
      set((state) => ({
        settingsOpen: open,
        canvasOpen: open ? false : state.canvasOpen,
        settingsTab: tab ?? state.settingsTab
      })),

    openPalette: (query = '') =>
      set((state) => ({ paletteOpen: true, paletteQuery: query, paletteKey: state.paletteKey + 1 })),

    closePalette: () => set({ paletteOpen: false }),

    selectAdjacentBot: (offset) => {
      const state = get()
      const ordered = state.groups.flatMap((g) => state.bots.filter((b) => b.groupId === g.id))
      if (ordered.length === 0) return
      const index = ordered.findIndex((b) => b.id === state.selectedBotId)
      const next = ordered[(index + offset + ordered.length) % ordered.length]
      if (next) get().selectBot(next.id)
    },

    addBot: (input) => {
      const state = get()
      const { ids, created } = materializeAccounts(input.platformId, input.accounts, state.accounts)
      if (ids.length === 0) throw new Error('A bot needs at least one account.')

      let groups = state.groups
      let groupId: string
      const choice = input.group
      if (choice?.kind === 'existing' && groups.some((g) => g.id === choice.groupId)) {
        groupId = choice.groupId
      } else if (choice?.kind === 'new' && choice.name.trim()) {
        const name = choice.name.trim()
        const match = groups.find((g) => g.name.toLowerCase() === name.toLowerCase())
        groupId = match?.id ?? createId('grp')
        if (!match) groups = [...groups, { id: groupId, name }]
      } else {
        const selectedGroup = state.bots.find((b) => b.id === state.selectedBotId)?.groupId
        groupId = selectedGroup ?? groups[0]?.id ?? createId('grp')
        if (!groups.some((g) => g.id === groupId)) groups = [...groups, { id: groupId, name: 'Workspace' }]
      }

      const bot: Bot = {
        id: input.id ?? createId('bot'),
        name: nameOrPlatformDefault(input.name, input.platformId),
        emoji: input.emoji ?? '🤖',
        avatar: input.avatar,
        ...(input.avatarShape ? { avatarShape: input.avatarShape } : {}),
        ...(input.avatarColor ? { avatarColor: input.avatarColor } : {}),
        ...(input.selectedAgentId ? { selectedAgentId: input.selectedAgentId } : {}),
        description: input.description?.trim() ?? '',
        platformId: input.platformId,
        groupId,
        accountIds: ids,
        activeAccountId: ids[0]!,
        memory: [],
        notes: input.notes?.trim() ?? '',
        createdAt: Date.now(),
        unread: 0
      }

      set((s) => {
        const nextSelectedId = input.background ? (s.selectedBotId ?? bot.id) : bot.id
        const switchedSelection = nextSelectedId !== s.selectedBotId
        const rememberedMap =
          switchedSelection && s.selectedBotId
            ? { ...(s.webSessionByBot ?? {}), [s.selectedBotId]: s.webSessionOpen }
            : (s.webSessionByBot ?? {})
        return {
          groups,
          bots: [...s.bots, bot],
          accounts: { ...s.accounts, ...created },
          messages: { ...s.messages, [bot.id]: [] },
          selectedBotId: nextSelectedId,
          webSessionOpen: switchedSelection ? Boolean(rememberedMap[nextSelectedId]) : s.webSessionOpen,
          webSessionByBot: rememberedMap,
          webSessionTargetUrl: switchedSelection ? null : s.webSessionTargetUrl,
          collapsedGroups: { ...s.collapsedGroups, [groupId]: false },
          addBotOpen: input.background ? s.addBotOpen : false
        }
      })

      const accounts = get().accounts
      const bridge = electronBridge()
      if (PROXY_POOL_PLATFORMS.has(input.platformId) && bridge?.muse?.assignProxyPool) {
        const { accountIds, keepIds } = proxyPoolArgsForAccounts(accounts, ids)
        void bridge.muse.assignProxyPool(accountIds, keepIds).catch(() => undefined)
      }
      for (const id of ids) if (accounts[id]?.status === 'offline') void get().connectAccount(id)
      return bot.id
    },

    addAccountsToBot: (botId, drafts) => {
      const state = get()
      const bot = state.bots.find((b) => b.id === botId)
      if (!bot) return
      const { ids, created } = materializeAccounts(bot.platformId, drafts, state.accounts)
      const newIds = ids.filter((id) => !bot.accountIds.includes(id))
      if (newIds.length === 0) return

      set((s) => ({
        accounts: { ...s.accounts, ...created },
        bots: s.bots.map((b) => (b.id === botId ? { ...b, accountIds: [...b.accountIds, ...newIds] } : b))
      }))

      const accounts = get().accounts
      const bridge = electronBridge()
      if (PROXY_POOL_PLATFORMS.has(bot.platformId) && bridge?.muse?.assignProxyPool) {
        const { accountIds, keepIds } = proxyPoolArgsForAccounts(accounts, newIds)
        void bridge.muse.assignProxyPool(accountIds, keepIds).catch(() => undefined)
      }
      for (const id of newIds) if (accounts[id]?.status === 'offline') void get().connectAccount(id)
    },

    renameBot: (botId, name, opts) => {
      void opts
      const trimmed = name.trim()
      if (!trimmed) return
      patchBot(botId, () => ({ name: trimmed, nameLocked: true }))
      void import('@/rooms/roomStore').then(({ useRooms }) => {
        useRooms.setState((state) => ({
          rooms: state.rooms.map((room) =>
            room.members.some((member) => member.botId === botId)
              ? { ...room, members: room.members.map((member) => (member.botId === botId ? { ...member, name: trimmed } : member)) }
              : room
          )
        }))
      })
    },

    setBotAvatar: (botId, avatar) => patchBot(botId, () => ({ avatar })),

    setBotCharacter: (botId, character) =>
      patchBot(botId, (b) => ({
        avatarShape: character.shape ?? b.avatarShape,
        avatarColor: character.color ?? b.avatarColor
      })),

    removeBot: async (botId) => {
      const state = get()
      const bot = state.bots.find((b) => b.id === botId)
      if (!bot) return
      markSessionSelection(botId)
      transcriptTransitions.delete(botId)
      pendingHarkSelections.delete(botId)
      invalidateCueRoster(bot, bot.accountIds)
      const orphaned = bot.accountIds.filter((id) => !state.bots.some((b) => b.id !== botId && b.accountIds.includes(id)))
      for (const accountId of orphaned) invalidateAccount(accountId)
      const cleanup = orphaned.flatMap((id) => state.accounts[id] ? [cleanupAccount(state.accounts[id]!)] : [])
      const ordered = state.groups.flatMap((g) => state.bots.filter((b) => b.groupId === g.id))
      const index = ordered.findIndex((b) => b.id === botId)
      const neighbour = ordered[index + 1] ?? ordered[index - 1]
      set((s) => {
        const { [botId]: _messages, ...messages } = s.messages
        const turn = clearedSession(s, bot)
        const { [botId]: _sessionError, ...hermesSessionErrors } = s.hermesSessionErrors
        let dismissedGrokAgents = s.dismissedGrokAgents
        let dismissedDsBotAgents = s.dismissedDsBotAgents
        if (
          bot.platformId === 'grok' &&
          bot.selectedAgentId &&
          bot.activeAccountId &&
          !orphaned.includes(bot.activeAccountId)
        ) {
          const prev = s.dismissedGrokAgents[bot.activeAccountId] ?? []
          if (!prev.includes(bot.selectedAgentId)) {
            dismissedGrokAgents = {
              ...s.dismissedGrokAgents,
              [bot.activeAccountId]: [...prev, bot.selectedAgentId]
            }
          }
        }
        if (
          bot.platformId === 'ds-bot' &&
          bot.selectedAgentId &&
          bot.activeAccountId &&
          !orphaned.includes(bot.activeAccountId)
        ) {
          const prev = s.dismissedDsBotAgents[bot.activeAccountId] ?? []
          if (!prev.includes(bot.selectedAgentId)) {
            dismissedDsBotAgents = {
              ...s.dismissedDsBotAgents,
              [bot.activeAccountId]: [...prev, bot.selectedAgentId]
            }
          }
        }
        return {
          ...turn,
          bots: s.bots.filter((b) => b.id !== botId),
          messages,
          accounts: orphaned.reduce(omitKey<BotAccount>, turn.accounts),
          activity: orphaned.reduce(omitKey, turn.activity),
          hermesSessionErrors,
          dismissedGrokAgents,
          dismissedDsBotAgents,
          selectedBotId: s.selectedBotId === botId ? (neighbour?.id ?? null) : s.selectedBotId
        }
      })
      flushWorkspacePersistence()
      historyRefreshCoordinator.forgetBot(botId)
      await Promise.all(cleanup)
      if (bot.platformId === 'gemini') {
        await Promise.all(orphaned.map((id) => electronBridge()?.gemini?.clearHistory(id)))
      }
    },

    sendMessage: async (botId, text, attachments) => {
      const bot = get().bots.find((b) => b.id === botId)
      const trimmed = text.trim()
      if (!bot || (!trimmed && !attachments?.length)) return
      await deliver(botId, enqueueUserMessage(bot, trimmed, attachments))
    },

    queueMobileMessage: ({ botId, text, clientMessageId, attachments }) => {
      const state = get()
      const bot = state.bots.find((b) => b.id === botId)
      if (!bot) return { ok: false, status: 404, message: 'Bot no longer exists on the desktop' }
      const trimmed = text.trim()
      const validAttachments: AttachmentMeta[] = (attachments ?? [])
        .filter((a) => a && typeof a.dataUrl === 'string' && a.dataUrl.startsWith('data:'))
        .map((a, idx) => {
          const comma = a.dataUrl.indexOf(',')
          const dataBase64 = comma >= 0 ? a.dataUrl.slice(comma + 1) : a.dataUrl
          return {
            id: `${clientMessageId}_att_${idx}`,
            name: a.name || `attachment_${idx + 1}`,
            size: a.size ?? Math.round((dataBase64.length * 3) / 4),
            mimeType: a.mimeType || 'application/octet-stream',
            dataBase64
          }
        })
      if (!trimmed && validAttachments.length === 0) {
        return { ok: false, status: 400, message: 'Message text is required' }
      }
      const existing = state.messages[botId]?.find((m) => m.id === clientMessageId)
      if (existing) {
        return existing.role === 'user' && existing.text === trimmed
          ? { ok: true, messageId: existing.id }
          : { ok: false, status: 409, message: 'Message ID is already in use' }
      }
      const account = state.accounts[bot.activeAccountId]
      if (!account || account.status === 'offline' || account.status === 'error') {
        return { ok: false, status: 409, message: 'Bot account is not connected on the desktop' }
      }
      if (!adapterRegistry.has(bot.platformId)) {
        return { ok: false, status: 503, message: 'Bot platform is unavailable on the desktop' }
      }
      const messageId = enqueueUserMessage(
        bot,
        trimmed,
        validAttachments.length > 0 ? validAttachments : undefined,
        clientMessageId
      )
      void deliver(botId, messageId)
      return { ok: true, messageId }
    },

    retryMessage: async (botId, messageId) => {
      const message = get().messages[botId]?.find((m) => m.id === messageId)
      if (!message || (message.delivery !== 'failed' && message.delivery !== 'no-reply')) return
      // Retrying would silently drop the files (or send an empty message).
      if (hasLostAttachments(message)) {
        // Keep "delivered" messages delivered: looking unsent invites a duplicate.
        updateMessage(botId, messageId, {
          delivery: message.delivery === 'no-reply' ? 'no-reply' : 'failed',
          error: ATTACHMENTS_LOST_TEXT
        })
        return
      }
      await deliver(botId, messageId, true)
    },

    receiveMessage: (incoming) =>
      set((state) => {
        const targetBot = getEventBot(state.bots, incoming.accountId, incoming.conversationId, incoming.sessionId)
        if (!targetBot) return state
        const botId = targetBot.id
        historyRefreshCoordinator.touchLive(botId)
        const list = state.messages[botId] ?? []
        const existingIdx = findMessageIndex(list, incoming.id, incoming.accountId)
        const prev = list[existingIdx]
        const authoritative = Boolean((incoming as { authoritative?: boolean }).authoritative)
        const message = mergeIncomingReply(prev, incoming, targetBot, authoritative)
        const liveAccounts = applyAccountLive(state.accounts, incoming.accountId, 'online', ['offline', 'error'])
        const accounts = applySettleAccountBusy(liveAccounts, state.activity, state.typing, state.bots, incoming.accountId, botId)
        if (prev && sameChatMessage(prev, message)) {
          finalizedReplies.add(prev)
          return accounts === state.accounts ? state : { accounts }
        }
        finalizedReplies.add(message)
        let nextList: ChatMessage[]
        if (existingIdx >= 0) {
          nextList = list.slice()
          nextList[existingIdx] = message
        } else {
          nextList = clearNoReplyFlag([...list, message], incoming.accountId)
        }
        return withIncomingReply(state, targetBot, nextList, existingIdx < 0, accounts)
      }),

    applyMessageDelta: (messageId, conversationId, accountId, text, widgets, tools, media, richWidgets) =>
      set((state) => {
        const targetBot = getEventBot(state.bots, accountId, conversationId)
        if (!targetBot) return state
        const botId = targetBot.id
        historyRefreshCoordinator.touchLive(botId)
        const list = state.messages[botId] ?? []
        const existingIdx = findMessageIndex(list, messageId, accountId)
        const liveAccounts = applyAccountLive(state.accounts, accountId, 'busy', ['offline', 'error'])
        if (existingIdx >= 0) {
          const prevMsg = list[existingIdx]!
          const finalized = finalizedReplies.has(prevMsg)
          const message = mergeReplyDelta(prevMsg, { text, widgets, tools, media, richWidgets }, finalized)
          if (message === prevMsg) {
            return liveAccounts === state.accounts ? state : { accounts: liveAccounts }
          }
          if (finalized) finalizedReplies.add(message)
          const updated = list.slice()
          updated[existingIdx] = message
          return { accounts: liveAccounts, messages: { ...state.messages, [botId]: updated } }
        }
        const message: ChatMessage = {
          id: messageId,
          botId,
          accountId,
          ...(targetBot.selectedAgentId ? { agentId: targetBot.selectedAgentId } : {}),
          role: 'bot',
          text,
          createdAt: Date.now(),
          widgets: widgets?.length ? widgets : undefined,
          tools: tools?.length ? tools : undefined,
          media: media?.length ? media : undefined,
          richWidgets: richWidgets?.length ? richWidgets : undefined
        }
        return withIncomingReply(state, targetBot, clearNoReplyFlag([...list, message], accountId), true, liveAccounts)
      }),

    setTyping: (botIdOrAccountId, isTyping) =>
      set((state) => {
        const matchedBot = state.bots.find((b) => b.id === botIdOrAccountId) ??
          getEventBot(state.bots, botIdOrAccountId)
        if (!matchedBot) return state
        const { id: botId, activeAccountId: accId } = matchedBot
        const typingUnchanged = (state.typing[botId] === true) === isTyping
        const typing = typingUnchanged ? state.typing : { ...state.typing }
        if (!typingUnchanged) {
          if (isTyping) typing[botId] = true
          else delete typing[botId]
        }
        const accounts = isTyping
          ? applyAccountLive(state.accounts, accId, 'busy', ['offline', 'error'])
          : applySettleAccountBusy(state.accounts, state.activity, typing, state.bots, accId, botId)
        if (typingUnchanged && accounts === state.accounts) return state
        return {
          ...(typingUnchanged ? {} : { typing }),
          ...(accounts === state.accounts ? {} : { accounts })
        }
      }),

    finishReply: (botId, stalled = false) =>
      set((state) => {
        const bot = state.bots.find((b) => b.id === botId)
        if (!bot) return state
        const turn = clearedTurn(state, bot)
        const list = state.messages[botId]
        const messages = stalled && list ? markStalledReply(list, bot.activeAccountId) : list
        if (messages === list && turn.typing === state.typing &&
            turn.activity === state.activity && turn.accounts === state.accounts) return state
        return {
          ...turn,
          ...(messages && messages !== list ? { messages: { ...state.messages, [botId]: messages } } : {})
        }
      }),

    setActivity: (accountId, activity) =>
      set((state) => {
        if (!activity || !activity.busy || activity.code === 'idle') {
          const hadActivity = accountId in state.activity
          let nextActivity = state.activity
          if (hadActivity) {
            const { [accountId]: _removed, ...rest } = state.activity
            nextActivity = rest
          }
          const nextAccounts = applySettleAccountBusy(
            state.accounts,
            nextActivity,
            state.typing,
            state.bots,
            accountId
          )
          if (!hadActivity && nextAccounts === state.accounts) return state
          return {
            ...(hadActivity ? { activity: nextActivity } : {}),
            ...(nextAccounts === state.accounts ? {} : { accounts: nextAccounts })
          }
        }
        const prev = state.activity[accountId]
        const activityUnchanged = Boolean(
          prev &&
            prev.code === activity.code &&
            prev.text === activity.text &&
            prev.emoji === activity.emoji &&
            prev.busy === activity.busy &&
            prev.subagents === activity.subagents &&
            prev.ctaLabel === activity.ctaLabel
        )
        const nextActivity = activityUnchanged
          ? state.activity
          : { ...state.activity, [accountId]: activity }
        const nextAccounts = applyAccountLive(state.accounts, accountId, 'busy', ['offline', 'error'])
        if (activityUnchanged && nextAccounts === state.accounts) return state
        return {
          ...(activityUnchanged ? {} : { activity: nextActivity }),
          ...(nextAccounts === state.accounts ? {} : { accounts: nextAccounts })
        }
      }),

    setMessageWidgets: (botId, messageId, widgets) =>
      set((state) => {
        const list = state.messages[botId] ?? []
        const idx = findMessageIndex(list, messageId)
        if (idx < 0) return state
        const next = list.slice()
        next[idx] = { ...next[idx]!, widgets }
        return { messages: { ...state.messages, [botId]: next } }
      }),

    selectChatOption: async (botId, messageId, widgetId, selectedText, optionIndex) => {
      const state = get()
      const bot = state.bots.find((b) => b.id === botId)
      if (!bot) return
      const list = state.messages[botId] ?? []
      const host = list.find((m) => m.id === messageId)
      const widget = host?.widgets?.find((w) => w.widgetId === widgetId)
      if (!host || !widget) return
      const adapter = adapterRegistry.get(bot.platformId) as {
        selectOptionWidget?: (a: {
          accountId: string
          conversationId: string
          hostMessageId: string
          widget: NonNullable<ChatMessage['widgets']>[number]
          selectedText: string
          optionIndex: number
        }) => Promise<void>
      }
      const markChosen = (selected: string | undefined) =>
        set((s) => ({
          messages: {
            ...s.messages,
            [botId]: (s.messages[botId] ?? []).map((m) =>
              m.id !== messageId || !m.widgets
                ? m
                : { ...m, widgets: m.widgets.map((w) => (w.widgetId === widgetId ? { ...w, selectedText: selected } : w)) }
            )
          }
        }))
      if (!adapter?.selectOptionWidget) {
        // Platforms without a native option call (Grok, Hark, Dot): the chip
        // is just a reply, so send it as a normal message. Before, the chip
        // showed a "sent" bubble while nothing was sent at all.
        markChosen(selectedText)
        await get().sendMessage(botId, selectedText)
        return
      }
      const optId = createId('opt')
      set((s) => {
        const msgs = s.messages[botId] ?? []
        const nextMsgs = msgs.map((m) => {
          if (m.id !== messageId || !m.widgets) return m
          return {
            ...m,
            widgets: m.widgets.map((w) =>
              w.widgetId === widgetId ? { ...w, selectedText } : w
            )
          }
        })
        const userMsg: ChatMessage = {
          id: optId,
          botId,
          accountId: bot.activeAccountId,
          role: 'user',
          text: selectedText,
          createdAt: Date.now(),
          delivery: 'sending'
        }
        return { messages: { ...s.messages, [botId]: [...nextMsgs, userMsg] } }
      })
      try {
        await adapter.selectOptionWidget({
          accountId: bot.activeAccountId,
          conversationId: botId,
          hostMessageId: messageId,
          widget,
          selectedText,
          optionIndex
        })
        updateMessage(botId, optId, { delivery: 'sent', error: undefined })
        ensureAccountLive(bot.activeAccountId, 'online', { onlyFrom: ['offline', 'error'] })
      } catch (error) {
        // Unlock the chips so the user can pick again; keep the reason visible.
        markChosen(undefined)
        updateMessage(botId, optId, isSupersededTurnError(error)
          ? { delivery: 'superseded', error: undefined }
          : { delivery: 'failed', error: errorMessage(error) })
      }
    },

    cancelGeneration: async (botId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot) return
      const selection = sessionSelections.get(botId)
      get().finishReply(botId)
      setChatActionError(botId)
      if (bot.platformId === 'orca') {
        const controllers = orcaDeliveryAborts.get(botId)
        if (controllers) {
          orcaDeliveryAborts.delete(botId)
          for (const controller of controllers) controller.abort()
        }
      }
      try {
        await cancelPlatformTurn(bot)
      } catch (error) {
        if (isCurrentSession(bot, selection)) setChatActionError(botId, errorMessage(error))
      }
    },

    switchMuseSession: async (botId, sessionId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'meta-muse') return
      const muse = electronBridge()?.muse
      const { selection, before, target } = beginHistorySelection(bot, sessionId)
      if (!muse?.loadSessionHistory) return
      const rows = await muse.loadSessionHistory(bot.activeAccountId, sessionId)
        .catch((error) => reportHistoryError(target, selection, error))
      if (!rows) return
      if (!isCurrentSession(target, selection)) return
      commitHistory(target, selection, before, museHistory(rows, botId, bot.activeAccountId), { turnMediaDedup: true })
    },

    startNewMuseSession: async (botId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'meta-muse') return
      const selection = markSessionSelection(botId)
      const bridge = electronBridge()
      setChatActionError(botId)
      try {
        if (!bridge?.muse?.startSession) throw new Error(t('Muse connection unavailable'))
        const res = await bridge.muse.startSession(bot.activeAccountId)
        const id = res?.sessionId
        if (typeof id !== 'string' || !id.trim()) throw new Error(t('Muse returned no session ID'))
        if (isCurrentSession(bot, selection)) setFreshSession(bot, id.trim())
      } catch (error) {
        if (isCurrentSession(bot, selection)) {
          setChatActionError(botId, t('Could not start a new conversation. {reason}', { reason: errorMessage(error) }))
        }
      }
    },

    startNewGrokSession: async (botId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (bot?.platformId !== 'grok' || !bot.selectedAgentId) return
      const grok = electronBridge()?.grok
      if (!grok?.rpc) throw new Error(t('Grok connection unavailable'))
      const selection = markSessionSelection(botId)
      let result
      try {
        result = await grok.rpc({
          accountId: bot.activeAccountId,
          op: 'call',
          method: 'StartFreshGrokBotConversation',
          params: { agent_id: bot.selectedAgentId }
        })
      } catch (error) {
        if (isCurrentSession(bot, selection)) throw error
        return
      }
      if (!isCurrentSession(bot, selection)) return
      if (!result.ok) throw new Error(result.message)
      setFreshSession(bot, undefined)
      get().setSelectedAgent(botId, bot.selectedAgentId)
    },

    applyHarkHistory: (botId, accountId, sessionId, messages) => set((s) => {
      const bot = s.bots.find((b) => b.id === botId)
      if (bot?.activeAccountId !== accountId || bot.activeSessionId !== sessionId) return s
      historyRefreshCoordinator.markHydrated(bot)
      const hydrated = harkHistory({ messages }, botId, accountId)
      return {
        accounts: applyAccountLive(s.accounts, accountId, 'online', ['offline', 'error']),
        messages: { ...s.messages, [botId]: mergeHydratedMessages(s.messages[botId] ?? [], hydrated) }
      }
    }),

    switchHarkSession: async (botId, sessionId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (bot?.platformId !== 'hark') return
      const selection = markSessionSelection(botId)
      pendingHarkSelections.set(botId, selection)
      try {
        await loadHarkSession(bot, sessionId, selection)
      } finally {
        if (pendingHarkSelections.get(botId) === selection) pendingHarkSelections.delete(botId)
      }
    },

    startNewHarkSession: async (botId, title) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (bot?.platformId !== 'hark') return undefined
      const selection = markSessionSelection(botId)
      pendingHarkSelections.set(botId, selection)
      try {
        const result = await electronBridge()?.hark?.rpc({ accountId: bot.activeAccountId, op: 'createConversation', title })
        if (!isCurrentSession(bot, selection)) return undefined
        if (!result?.ok) throw new Error(result?.message ?? 'Hark unavailable')
        const conversationId = (result.data as { conversationId?: string } | null)?.conversationId
        if (typeof conversationId !== 'string' || !conversationId.trim()) throw new Error('Hark returned no conversation ID')
        setFreshSession(bot, conversationId)
        return conversationId
      } finally {
        if (pendingHarkSelections.get(botId) === selection) pendingHarkSelections.delete(botId)
      }
    },

    switchGeminiSession: async (botId, sessionId) => {
      const bot = get().bots.find((b) => b.id === botId)
      const api = electronBridge()?.gemini
      if (!bot || bot.platformId !== 'gemini' || !api) return
      const selection = markSessionSelection(botId)
      const history = await api.getHistory(bot.activeAccountId, sessionId)
      if (!isCurrentSession(bot, selection)) return
      const transition = beginHistorySelection(bot, sessionId)
      const messages = history.map(({ thought, ...message }) => ({
        ...message, botId, accountId: bot.activeAccountId,
        delivery: message.role === 'user' ? 'sent' as const : undefined, tools: thoughtTools(message.id, thought)
      }))
      if (bot.activeSessionId === sessionId) {
        commitHistory(transition.target, transition.selection, transition.before, messages)
      } else {
        // Selection is atomic with hydration. No pending or failed rows from the old session carry over.
        transcriptTransitions.delete(botId)
        historyRefreshCoordinator.markHydrated({ ...bot, activeSessionId: sessionId })
        set((state) => ({ messages: { ...state.messages, [botId]: messages } }))
      }
    },

    startNewGeminiSession: async (botId) => {
      const bot = get().bots.find((b) => b.id === botId)
      const api = electronBridge()?.gemini
      if (!bot || bot.platformId !== 'gemini' || !api) return
      const selection = markSessionSelection(botId)
      const session = await api.createSession(bot.activeAccountId)
      if (isCurrentSession(bot, selection)) setFreshSession(bot, session.id)
      else await api.deleteSession(bot.activeAccountId, session.id)
    },

    deleteGeminiSession: async (botId, sessionId) => {
      const bot = get().bots.find((b) => b.id === botId)
      const api = electronBridge()?.gemini
      if (!bot || bot.platformId !== 'gemini' || !api) return
      await api.deleteSession(bot.activeAccountId, sessionId)
      const current = get().bots.find((b) => b.id === botId)
      if (current?.activeAccountId === bot.activeAccountId && current.activeSessionId === sessionId) {
        markSessionSelection(botId)
        setFreshSession(current, undefined)
      }
    },

    switchHermesSession: async (botId, sessionId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'hermes') return
      setHermesSessionError(botId)
      const hermes = electronBridge()?.hermes
      const { selection, before, target } = beginHistorySelection(bot, sessionId)
      if (!hermes?.rpc) return
      const res = await hermes.rpc({
        accountId: bot.activeAccountId,
        op: 'getSessionMessages',
        sessionId
      }).catch((error) => reportHistoryError(target, selection, error))
      if (!res) return
      if (!isCurrentSession(target, selection)) return
      if (!res.ok) return
      const hydrated = hermesHistory(res.data, botId, bot.activeAccountId)
      if (hydrated) commitHistory(target, selection, before, hydrated)
    },

    startNewHermesSession: async (botId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'hermes') return false
      const selection = markSessionSelection(botId)
      setHermesSessionError(botId)
      const bridge = electronBridge()
      try {
        if (!bridge?.hermes?.rpc) throw new Error(t('Hermes connection unavailable'))
        const res = await bridge.hermes.rpc({
          accountId: bot.activeAccountId,
          op: 'createSession',
          title: bot.name
        })
        if (!isCurrentSession(bot, selection)) return false
        if (!res.ok) {
          if (![404, 405, 501].includes(res.status)) throw new Error(res.message)
          // Legacy gateways identify a conversation by X-Hermes-Session-Key.
          setFreshSession(bot, undefined, createId('hermes'))
          return true
        }
        const id = (res.data as { id?: unknown } | null)?.id
        if (typeof id !== 'string' || !id.trim()) throw new Error(t('Hermes returned no session ID'))
        setFreshSession(bot, id.trim(), createId('hermes'))
        return true
      } catch (error) {
        if (isCurrentSession(bot, selection)) setHermesSessionError(botId, errorMessage(error))
        return false
      }
    },

    switchAntigravitySession: async (botId, sessionId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'antigravity') return
      const antigravity = electronBridge()?.antigravity
      const { selection, before, target } = beginHistorySelection(bot, sessionId)
      if (!antigravity?.rpc) return
      const res = await antigravity.rpc({
        accountId: bot.activeAccountId,
        action: 'getConversation',
        conversationId: sessionId
      }).catch((error) => reportHistoryError(target, selection, error))
      if (!res) return
      if (!isCurrentSession(target, selection)) return
      if (!res.ok) return
      const hydrated = antigravityHistory(res.data, botId, bot.activeAccountId)
      if (hydrated) commitHistory(target, selection, before, hydrated)
    },

    startNewAntigravitySession: (botId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'antigravity') return
      markSessionSelection(botId)
      setFreshSession(bot, undefined)
    },

    switchGeminiWebSession: async (botId, sessionId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'gemini-web') return
      const api = electronBridge()?.geminiWeb
      const { selection, before, target } = beginHistorySelection(bot, sessionId)
      if (!api?.rpc) return
      const res = await api.rpc({
        accountId: bot.activeAccountId,
        action: 'getConversation',
        conversationId: sessionId
      }).catch((error) => reportHistoryError(target, selection, error))
      if (!res || !isCurrentSession(target, selection)) return
      if (!res.ok) {
        reportHistoryError(target, selection, new Error(res.message))
        return
      }
      const hydrated = geminiWebHistory(res.data, botId, bot.activeAccountId)
      if (hydrated) commitHistory(target, selection, before, hydrated)
    },

    startNewGeminiWebSession: (botId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'gemini-web') return
      markSessionSelection(botId)
      setFreshSession(bot, undefined)
    },

    deleteGeminiWebSession: async (botId, sessionId) => {
      const bot = get().bots.find((b) => b.id === botId)
      const api = electronBridge()?.geminiWeb
      if (!bot || bot.platformId !== 'gemini-web' || !api?.rpc) return
      const res = await api.rpc({ accountId: bot.activeAccountId, action: 'deleteConversation', conversationId: sessionId })
      if (!res.ok) throw new Error(res.message)
      const current = get().bots.find((b) => b.id === botId)
      if (current?.activeAccountId === bot.activeAccountId && current.activeSessionId === sessionId) {
        markSessionSelection(botId)
        setFreshSession(current, undefined)
      }
    },

    updateNotes: (botId, notes) => patchBot(botId, () => ({ notes })),

    addMemory: (botId, text) => {
      const trimmed = text.trim()
      if (!trimmed) return
      patchBot(botId, (bot) => ({
        memory: [...bot.memory, { id: createId('mem'), text: trimmed, createdAt: Date.now() }]
      }))
    },

    removeMemory: (botId, memoryId) =>
      patchBot(botId, (bot) => ({ memory: bot.memory.filter((m) => m.id !== memoryId) })),

    removeAccountFromBot: (botId, accountId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.accountIds.length <= 1 || !bot.accountIds.includes(accountId)) return
      if (bot.activeAccountId === accountId) {
        const replacement = bot.accountIds.find((id) => id !== accountId)!
        get().setActiveAccount(botId, replacement)
      }
      invalidateCueRoster(bot, [accountId])
      patchBot(botId, (b) => ({ accountIds: b.accountIds.filter((id) => id !== accountId) }))
    },

    setActiveAccount: (botId, accountId) => {
      set((state) => {
        const bot = state.bots.find((b) => b.id === botId && b.accountIds.includes(accountId))
        if (!bot) return state
        const changed = bot.activeAccountId !== accountId
        if (changed) {
          markSessionSelection(botId)
          transcriptTransitions.delete(botId)
        }
        const turn = changed ? clearedSession(state, bot) : undefined
        const accounts = turn?.accounts ?? state.accounts
        const account = accounts[accountId]
        const resetSession = changed && (bot.platformId === 'gemini' || bot.platformId === 'gemini-web' || bot.platformId === 'hark' || bot.platformId === 'cue')
        return {
          ...turn,
          ...(resetSession ? { messages: { ...state.messages, [botId]: [] } } : {}),
          ...(changed ? { bots: state.bots.map((b) => b.id === botId
            ? { ...b, activeAccountId: accountId, ...(resetSession ? { activeSessionId: undefined } : {}) }
            : b) } : {}),
          accounts: account?.unread ? { ...accounts, [accountId]: { ...account, unread: 0 } } : accounts
        }
      })
      const acc = get().accounts[accountId]
      if (acc && (acc.status === 'offline' || acc.status === 'error')) {
        void get().connectAccount(accountId)
      } else if (acc) {
        const bot = get().bots.find((b) => b.id === botId && b.activeAccountId === accountId)
        if (bot) void get().refreshBotHistory(bot.id, { reason: 'select' })
      }
    },

    setSelectedAgent: (botId, agentId) => {
      const trimmed = agentId.trim()
      if (!trimmed) return
      const botBefore = get().bots.find((b) => b.id === botId)
      if (!botBefore) return
      markSessionSelection(botId)
      const adapterBefore = adapterRegistry.get(botBefore.platformId)
      const grokAdapter = adapterBefore as
        | {
            listCachedAgents?: (accId: string) => Array<{
              id: string
              name: string
              avatarShape?: string
              avatarColor?: string
            }>
            bindConversationAgent?: (c: string, a: string, accId?: string) => void
          }
        | undefined
      const matchedAgent = grokAdapter?.listCachedAgents?.(botBefore.activeAccountId)?.find((a) => a.id === trimmed)
      const prevAgentId = botBefore.selectedAgentId
      const changed = prevAgentId !== trimmed
      if (changed) transcriptTransitions.delete(botId)
      const nextBot = {
        ...botBefore,
        selectedAgentId: trimmed,
        ...(prevAgentId && changed ? { activeSessionId: undefined } : {}),
        ...(matchedAgent?.avatarShape ? { avatarShape: matchedAgent.avatarShape } : {}),
        ...(matchedAgent?.avatarColor ? { avatarColor: matchedAgent.avatarColor } : {}),
        ...(botBefore.name === 'Grok Bot' && matchedAgent?.name ? { name: matchedAgent.name } : {})
      }
      if (!shallow(botBefore, nextBot)) {
        set((s) => ({
          ...(changed ? clearedSession(s, botBefore) : {}),
          bots: s.bots.map((b) => b.id === botId ? nextBot : b),
          ...(prevAgentId && changed ? {
            messages: {
              ...s.messages,
              [botId]: (s.messages[botId] ?? []).filter((m) => m.accountId === botBefore.activeAccountId && m.agentId === trimmed)
            }
          } : {})
        }))
      }
      try {
        const bot = get().bots.find((b) => b.id === botId)
        if (!bot) return
        grokAdapter?.bindConversationAgent?.(botId, trimmed, bot.activeAccountId)
        if (bot.platformId === 'grok' || bot.platformId === 'cue' || bot.platformId === 'ds-bot') {
          void loadBotHistory(bot)
        }
      } catch {
        /* ignore */
      }
    },

    renameAccount: (accountId, displayName) => {
      const trimmed = displayName.trim()
      if (!trimmed) return
      patchAccount(accountId, { displayName: trimmed, label: trimmed })
    },

    signOutAccount: async (accountId) => {
      const account = get().accounts[accountId]
      if (!account) return
      invalidateAccount(accountId)
      await cleanupAccount(account)
    },

    removeAndClearAccount: async (botId, accountId) => {
      get().removeAccountFromBot(botId, accountId)
      if (get().bots.some((b) => b.accountIds.includes(accountId))) return
      await get().removeOrphanedAccount(accountId)
    },

    removeOrphanedAccount: async (accountId) => {
      const account = get().accounts[accountId]
      if (!account || get().bots.some((b) => b.accountIds.includes(accountId))) return
      invalidateAccount(accountId)
      const cleanup = cleanupAccount(account)
      set((state) => ({ accounts: omitKey(state.accounts, accountId), activity: omitKey(state.activity, accountId) }))
      flushWorkspacePersistence()
      await cleanup
      if (account.platformId === 'gemini') await electronBridge()?.gemini?.clearHistory(accountId)
    },

    setAccountStatus: (accountId, status, detail) => patchAccount(accountId, { status, statusDetail: detail }),

    connectAccount: async (accountId) => {
      const account = get().accounts[accountId]
      const adapter = account && adapterRegistry.get(account.platformId)
      if (!account || !adapter || account.pending || credentialCleanup ||
          accountCleanup.has(accountId) || accountConnections.has(accountId)) return
      const isCurrent = watchAccount(accountId)
      const connection: { transport?: Promise<ConnectionStatus> } = {}
      accountConnections.set(accountId, connection)
      patchAccount(accountId, { pending: true, statusDetail: account.platformId === 'hark' ? '正在验证 Hark 会话…' : account.statusDetail })
      try {
        if (!isCurrent()) return
        connection.transport = adapter.connect(accountId)
        const status = await connection.transport
        if (!isCurrent()) return
        const isLive = status === 'online' || status === 'busy' || status === 'attention'
        patchAccount(accountId, {
          status,
          statusDetail: isLive ? undefined : get().accounts[accountId]?.statusDetail
        })
        if (account.platformId === 'hark' && isLive) {
          const bridge = electronBridge()
          void bridge?.hark
            ?.authStatus?.(accountId)
            .then((st) => {
              if (isCurrent() && (st.handle || st.displayName)) {
                patchAccount(accountId, {
                  handle: st.handle || get().accounts[accountId]?.handle || account.handle,
                  displayName: st.displayName || get().accounts[accountId]?.displayName || account.displayName
                })
              }
            })
            .catch(() => undefined)
          const bot = get().bots.find((b) => b.activeAccountId === accountId)
          if (bot) void loadBotHistory(bot)
        } else if (account.platformId === 'gemini' && isLive) {
          const owners = get().bots.filter((bot) => bot.activeAccountId === accountId && bot.activeSessionId)
          await Promise.all(owners.map((bot) => get().switchGeminiSession(bot.id, bot.activeSessionId!)
            .catch((error) => { if (isCurrent()) setChatActionError(bot.id, errorMessage(error)) })))
        } else if (account.platformId === 'antigravity' && isLive) {
          const bridge = electronBridge()
          void bridge?.antigravity
            ?.authStatus?.(accountId)
            .then((st) => {
              if (isCurrent() && (st.handle || st.displayName)) {
                patchAccount(accountId, {
                  handle: st.handle || get().accounts[accountId]?.handle || account.handle,
                  displayName: st.displayName || get().accounts[accountId]?.displayName || account.displayName
                })
              }
            })
            .catch(() => undefined)
        } else if (account.platformId === 'gemini-web' && isLive) {
          const bridge = electronBridge()
          void bridge?.geminiWeb
            ?.authStatus?.(accountId)
            .then((st) => {
              if (isCurrent() && (st.handle || st.displayName)) {
                patchAccount(accountId, {
                  handle: st.handle || get().accounts[accountId]?.handle || account.handle,
                  displayName: st.displayName || get().accounts[accountId]?.displayName || account.displayName
                })
              }
            })
            .catch(() => undefined)
          const ownerBot = get().bots.find((b) => b.activeAccountId === accountId && b.activeSessionId)
          if (ownerBot) void loadBotHistory(ownerBot)
        } else if (account.platformId === 'dot' && status === 'online') {
          const bridge = electronBridge()
          const ownerBot =
            get().bots.find((b) => b.activeAccountId === accountId) ??
            get().bots.find((b) => b.accountIds.includes(accountId))
          if (ownerBot && bridge?.dot?.rpc) {
            void bridge.dot
              .authStatus(accountId)
              .then((st) => {
                if (isCurrent() && (st.handle || st.displayName)) {
                  patchAccount(accountId, {
                    handle: st.handle || account.handle,
                    displayName: st.displayName || account.displayName
                  })
                }
              })
              .catch(() => undefined)
            void loadBotHistory(ownerBot)
          }
        } else if (account.platformId === 'grok' && (status === 'online' || status === 'busy')) {
          const bridge = electronBridge()
          void bridge?.grok
            ?.authStatus(accountId)
            .then((st) => {
              if (isCurrent() && st.accountSlot) {
                const latestAcc = get().accounts[accountId]
                patchAccount(accountId, {
                  handle: st.accountSlot,
                  displayName: latestAcc?.label || st.accountSlot
                })
              }
            })
            .catch(() => undefined)
          await get().syncGrokAccountBots(accountId)
        } else if (account.platformId === 'cue' && (status === 'online' || status === 'busy')) {
          await get().syncCueAccountBots(accountId)
        } else if (account.platformId === 'ds-bot' && (status === 'online' || status === 'busy')) {
          await get().syncDsBotAccountBots(accountId)
        }
        if (isLive && isCurrent()) {
          const selected = get().bots.find((b) => b.id === get().selectedBotId && b.activeAccountId === accountId)
          if (selected) void loadBotHistory(selected)
        }
      } catch (error) {
        if (isCurrent()) patchAccount(accountId, { status: 'error', statusDetail: errorMessage(error) })
      } finally {
        if (accountConnections.get(accountId) === connection) {
          accountConnections.delete(accountId)
          if (!accountCleanup.has(accountId)) patchAccount(accountId, { pending: false })
        }
      }
    },

    openMuseLogin: async (accountId) => {
      const account = get().accounts[accountId]
      const adapter = account && adapterRegistry.get(account.platformId)
      if (!account || !adapter || account.pending) return
      if (account.platformId !== 'meta-muse' || !adapter.openLogin) {
        await get().connectAccount(accountId)
        return
      }
      const bot = get().bots.find((b) => b.accountIds.includes(accountId))
      patchAccount(accountId, { pending: true, statusDetail: '等待在登录窗口完成…' })
      try {
        const status = await adapter.openLogin(accountId, bot?.id)
        patchAccount(accountId, {
          status,
          statusDetail:
            status === 'offline'
              ? '在弹出的窗口里完成 Muse 登录'
              : status === 'error'
                ? get().accounts[accountId]?.statusDetail
                : undefined
        })
      } catch (error) {
        patchAccount(accountId, { status: 'error', statusDetail: errorMessage(error) })
      } finally {
        patchAccount(accountId, { pending: false })
      }
    },

    openGrokLogin: async (accountId, openInBrowser = false) => {
      const account = get().accounts[accountId]
      const adapter = account && adapterRegistry.get(account.platformId)
      if (!account || !adapter || account.pending) return
      if (account.platformId !== 'grok') {
        await get().connectAccount(accountId)
        return
      }
      const bot = get().bots.find((b) => b.accountIds.includes(accountId))
      patchAccount(accountId, {
        pending: true,
        statusDetail: openInBrowser ? '请在浏览器完成 Grok Bot 授权确认…' : '请在弹出的窗口完成 Grok Bot 登录…'
      })
      try {
        const bridge = electronBridge()
        if (bridge?.grok?.openLogin) {
          await bridge.grok.openLogin({ accountId, openInBrowser })
        } else if (adapter.openLogin) {
          await adapter.openLogin(accountId, bot?.id)
        }
        patchAccount(accountId, { pending: false })
        const latest = get().accounts[accountId]
        const authSt = await bridge?.grok?.authStatus?.(accountId).catch(() => null)
        if (authSt?.signedIn) {
          const nextStatus: ConnectionStatus =
            latest?.status === 'busy' || latest?.status === 'attention' ? latest.status : 'online'
          patchAccount(accountId, {
            pending: false,
            status: nextStatus,
            statusDetail: undefined,
            ...(authSt.accountSlot
              ? {
                  handle: authSt.accountSlot,
                  displayName: latest?.label || authSt.accountSlot
                }
              : {})
          })
          void get().connectAccount(accountId)
        } else if (
          latest?.status === 'online' ||
          latest?.status === 'busy' ||
          latest?.status === 'attention'
        ) {
          patchAccount(accountId, { pending: false })
        } else {
          patchAccount(accountId, {
            pending: false,
            status: 'offline',
            statusDetail: openInBrowser
              ? '已在默认浏览器打开授权页，点击确认后自动同步全部 Bot'
              : '在弹出的窗口完成登录，成功后自动同步账号下全部 Bot'
          })
        }
      } catch (error) {
        patchAccount(accountId, { status: 'error', statusDetail: errorMessage(error), pending: false })
      } finally {
        if (get().accounts[accountId]?.pending) {
          patchAccount(accountId, { pending: false })
        }
      }
    },

    syncGrokAccountBots: async (accountId, opts) => {
      if (accountCleanup.has(accountId) || credentialCleanup) return 0
      const isCurrent = watchAccount(accountId)
      const adapter = adapterRegistry.get('grok') as
        | {
            connect?: (id: string) => Promise<ConnectionStatus>
            refreshAgents?: (id: string) => Promise<
              Array<{
                id: string
                name: string
                description?: string
                avatarShape?: string
                avatarColor?: string
              }>
            >
            listCachedAgents?: (id: string) => Array<{
              id: string
              name: string
              description?: string
              avatarShape?: string
              avatarColor?: string
            }>
            bindConversationAgent?: (convId: string, agentId: string, accId?: string) => void
          }
        | undefined
      if (!adapter) return 0

      // Materialize account if syncing straight from AddBotDialog before `addBot` ran
      if (!get().accounts[accountId]) {
        const bridge = electronBridge()
        const authSt = await bridge?.grok?.authStatus?.(accountId).catch(() => null)
        if (!isCurrent()) return 0
        const slot = authSt?.accountSlot || ''
        set((s) => ({
          accounts: {
            ...s.accounts,
            [accountId]: {
              id: accountId,
              platformId: 'grok',
              displayName: slot || 'Grok Bot',
              handle: slot,
              status: authSt?.signedIn ? 'online' : 'offline'
            }
          }
        }))
        await adapter.connect?.(accountId).catch(() => undefined)
        if (!isCurrent()) return 0
      }

      if (opts?.includeDismissed) {
        set((s) => {
          if (!s.dismissedGrokAgents[accountId]) return s
          const { [accountId]: _cleared, ...rest } = s.dismissedGrokAgents
          return { dismissedGrokAgents: rest }
        })
      }

      let agents = adapter.listCachedAgents?.(accountId) ?? []
      if ((agents.length === 0 || opts?.includeDismissed) && adapter.refreshAgents) {
        agents = await adapter.refreshAgents(accountId).catch(() => agents)
      }

      const authSt =
        agents.length > 0
          ? null
          : await electronBridge()?.grok?.authStatus?.(accountId).catch(() => null)
      if (!isCurrent()) return 0
      const currentAcc = get().accounts[accountId]
      if (currentAcc && (agents.length > 0 || authSt?.signedIn)) {
        const patch: Partial<BotAccount> = {}
        if (currentAcc.status === 'offline' || currentAcc.status === 'error') {
          patch.status = 'online'
          patch.statusDetail = undefined
        }
        if (authSt?.accountSlot && !currentAcc.handle) {
          patch.handle = authSt.accountSlot
          patch.displayName = currentAcc.label || authSt.accountSlot
        }
        if (Object.keys(patch).length > 0) {
          patchAccount(accountId, patch)
        }
      }

      const state = get()
      const dismissed = new Set(
        opts?.includeDismissed ? [] : (state.dismissedGrokAgents[accountId] ?? [])
      )
      const visibleAgents = agents.filter((a) => !dismissed.has(a.id))
      const allAgentIds = new Set(agents.map((a) => a.id))

      let groups = state.groups
      const existingForAccount = state.bots.filter(
        (b) => b.platformId === 'grok' && b.accountIds.includes(accountId)
      )
      const selectedGroup = state.bots.find((b) => b.id === state.selectedBotId)?.groupId
      let targetGroupId =
        opts?.preferredGroupId ??
        existingForAccount[0]?.groupId ??
        selectedGroup ??
        groups[0]?.id ??
        createId('grp')
      if (!groups.some((g) => g.id === targetGroupId)) {
        groups = [...groups, { id: targetGroupId, name: 'Workspace' }]
      }

      // Brand-new Grok account with 0 server agents yet: ensure at least 1 placeholder Bot row
      if (visibleAgents.length === 0) {
        if (existingForAccount.length === 0 && agents.length === 0) {
          const placeholderId = createId('bot')
          const acc = get().accounts[accountId]
          const bot: Bot = {
            id: placeholderId,
            name: acc?.handle ? `Grok · ${acc.handle}` : 'Grok Bot',
            emoji: '🤖',
            description: '',
            platformId: 'grok',
            groupId: targetGroupId,
            accountIds: [accountId],
            activeAccountId: accountId,
            memory: [],
            notes: '',
            createdAt: Date.now(),
            unread: 0
          }
          set((s) => ({
            groups,
            bots: [...s.bots, bot],
            messages: { ...s.messages, [bot.id]: s.messages[bot.id] ?? [] },
            selectedBotId: opts?.selectFirst || !s.selectedBotId ? bot.id : s.selectedBotId,
            collapsedGroups: { ...s.collapsedGroups, [targetGroupId]: false }
          }))
          return 1
        }
        return existingForAccount.length
      }

      // Match or create one sidebar Bot per Grok Agent
      const claimedBotIds = new Set<string>()
      const botsToHydrate: Array<{ botId: string; agentId: string }> = []
      const nextBots = [...state.bots]
      const nextMessages = { ...state.messages }
      const otherGrokNames = grokNamesForOtherAccounts(nextBots, accountId)
      const accountSuffix = get().accounts[accountId]?.handle || accountId.slice(-4)

      // Pass 1: exact selectedAgentId matches
      const unmatchedAgents: typeof visibleAgents = []
      for (const agent of visibleAgents) {
        const exactIdx = nextBots.findIndex(
          (b) =>
            b.platformId === 'grok' &&
            b.accountIds.includes(accountId) &&
            b.selectedAgentId === agent.id &&
            !claimedBotIds.has(b.id)
        )
        if (exactIdx >= 0) {
          const prev = nextBots[exactIdx]!
          claimedBotIds.add(prev.id)
          nextBots[exactIdx] = {
            ...prev,
            name:
              !prev.nameLocked && isGenericGrokName(prev.name) && agent.name
                ? disambiguateGrokBotName(nextBots, agent.name, otherGrokNames, accountSuffix)
                : prev.name,
            description: agent.description ?? prev.description,
            ...(agent.avatarShape ? { avatarShape: agent.avatarShape } : {}),
            ...(agent.avatarColor ? { avatarColor: agent.avatarColor } : {})
          }
          adapter.bindConversationAgent?.(prev.id, agent.id, accountId)
        } else {
          unmatchedAgents.push(agent)
        }
      }

      // Pass 2: bind unbound/stale placeholder bots first, then create dedicated Bots for remaining agents
      for (const agent of unmatchedAgents) {
        const placeholderIdx = nextBots.findIndex(
          (b) =>
            b.platformId === 'grok' &&
            b.accountIds.includes(accountId) &&
            !claimedBotIds.has(b.id) &&
            (!b.selectedAgentId || !allAgentIds.has(b.selectedAgentId))
        )
        if (placeholderIdx >= 0) {
          const prev = nextBots[placeholderIdx]!
          claimedBotIds.add(prev.id)
          nextBots[placeholderIdx] = {
            ...prev,
            name: agent.name && !prev.nameLocked ? disambiguateGrokBotName(nextBots, agent.name, otherGrokNames, accountSuffix) : prev.name,
            selectedAgentId: agent.id,
            description: agent.description ?? prev.description,
            ...(agent.avatarShape ? { avatarShape: agent.avatarShape } : {}),
            ...(agent.avatarColor ? { avatarColor: agent.avatarColor } : {})
          }
          botsToHydrate.push({ botId: prev.id, agentId: agent.id })
        } else {
          const newBotId = createId('bot')
          claimedBotIds.add(newBotId)
          const newBot: Bot = {
            id: newBotId,
            name: disambiguateGrokBotName(nextBots, agent.name || 'Grok Bot', otherGrokNames, accountSuffix),
            emoji: '🤖',
            ...(agent.avatarShape ? { avatarShape: agent.avatarShape } : {}),
            ...(agent.avatarColor ? { avatarColor: agent.avatarColor } : {}),
            selectedAgentId: agent.id,
            description: agent.description ?? '',
            platformId: 'grok',
            groupId: targetGroupId,
            accountIds: [accountId],
            activeAccountId: accountId,
            memory: [],
            notes: '',
            createdAt: Date.now(),
            unread: 0
          }
          nextBots.push(newBot)
          nextMessages[newBotId] = nextMessages[newBotId] ?? []
          botsToHydrate.push({ botId: newBotId, agentId: agent.id })
        }
      }

      const accountBots = nextBots.filter(
        (b) => b.platformId === 'grok' && b.accountIds.includes(accountId)
      )
      const firstAccountBot = accountBots[0]
      const nextSelectedId =
        opts?.selectFirst && firstAccountBot
          ? firstAccountBot.id
          : state.selectedBotId ?? firstAccountBot?.id ?? null

      set((s) => ({
        groups,
        bots: nextBots,
        messages: nextMessages,
        selectedBotId: nextSelectedId,
        collapsedGroups: { ...s.collapsedGroups, [targetGroupId]: false }
      }))

      // Hydrate newly bound bots + the currently selected Grok bot
      const hydrateSet = new Map<string, string>()
      for (const item of botsToHydrate) hydrateSet.set(item.botId, item.agentId)
      const activeSelected = get().bots.find((b) => b.id === get().selectedBotId)
      if (
        activeSelected &&
        activeSelected.platformId === 'grok' &&
        activeSelected.accountIds.includes(accountId) &&
        activeSelected.selectedAgentId
      ) {
        hydrateSet.set(activeSelected.id, activeSelected.selectedAgentId)
      }
      for (const [bId, agId] of hydrateSet.entries()) {
        get().setSelectedAgent(bId, agId)
      }

      return accountBots.length
    },

    syncDsBotAccountBots: async (accountId, opts) => {
      if (accountCleanup.has(accountId) || credentialCleanup) return 0
      const isCurrent = watchAccount(accountId)
      const adapter = adapterRegistry.get('ds-bot') as
        | {
            connect?: (accId: string) => Promise<ConnectionStatus>
            listCachedAgents?: (accId: string) => Array<{
              id: string
              name: string
              description?: string
              avatarShape?: string
              avatarColor?: string
            }>
            refreshAgents?: (accId: string) => Promise<
              Array<{
                id: string
                name: string
                description?: string
                avatarShape?: string
                avatarColor?: string
              }>
            >
            bindConversationAgent?: (convId: string, agentId: string, accId?: string) => void
          }
        | undefined
      if (!adapter) return 0

      if (!get().accounts[accountId]) {
        const auth = await electronBridge()?.dsBot?.authStatus?.(accountId).catch(() => null)
        if (!isCurrent()) return 0
        set((s) => ({
          accounts: {
            ...s.accounts,
            [accountId]: {
              id: accountId,
              platformId: 'ds-bot',
              displayName: auth?.displayName || auth?.hostName || 'DS Bot',
              handle: auth?.handle || auth?.baseUrl || auth?.relayServer || '',
              status: auth?.signedIn ? 'online' : 'offline'
            }
          }
        }))
      }

      if (opts?.includeDismissed) {
        set((s) => {
          if (!s.dismissedDsBotAgents[accountId]) return s
          const { [accountId]: _cleared, ...rest } = s.dismissedDsBotAgents
          return { dismissedDsBotAgents: rest }
        })
      }

      let agents = await adapter.refreshAgents?.(accountId).catch(() => []) ?? []
      if (agents.length === 0) {
        agents = adapter.listCachedAgents?.(accountId) ?? []
      }
      if (!isCurrent()) return 0

      const state = get()
      if (!state.accounts[accountId] || state.accounts[accountId]?.platformId !== 'ds-bot') {
        return 0
      }

      const dismissed = new Set(
        opts?.includeDismissed ? [] : (state.dismissedDsBotAgents[accountId] ?? [])
      )
      const visibleAgents = agents.filter((a) => !dismissed.has(a.id))
      const allAgentIds = new Set(agents.map((a) => a.id))

      let groups = state.groups
      const existingForAccount = state.bots.filter(
        (b) => b.platformId === 'ds-bot' && b.accountIds.includes(accountId)
      )
      const selectedGroup = state.bots.find((b) => b.id === state.selectedBotId)?.groupId
      const targetGroupId =
        opts?.preferredGroupId ??
        existingForAccount[0]?.groupId ??
        selectedGroup ??
        groups[0]?.id ??
        createId('grp')
      if (!groups.some((g) => g.id === targetGroupId)) {
        groups = [...groups, { id: targetGroupId, name: 'Workspace' }]
      }

      if (visibleAgents.length === 0) {
        if (existingForAccount.length === 0 && agents.length === 0) {
          const placeholderId = createId('bot')
          const acc = get().accounts[accountId]
          const bot: Bot = {
            id: placeholderId,
            name: acc?.displayName || 'DS Bot',
            emoji: '🐋',
            description: '',
            platformId: 'ds-bot',
            groupId: targetGroupId,
            accountIds: [accountId],
            activeAccountId: accountId,
            memory: [],
            notes: '',
            createdAt: Date.now(),
            unread: 0
          }
          set((s) => ({
            groups,
            bots: [...s.bots, bot],
            messages: { ...s.messages, [bot.id]: s.messages[bot.id] ?? [] },
            selectedBotId: opts?.selectFirst || !s.selectedBotId ? bot.id : s.selectedBotId,
            collapsedGroups: { ...s.collapsedGroups, [targetGroupId]: false }
          }))
          return 1
        }
        return existingForAccount.length
      }

      const claimedBotIds = new Set<string>()
      const botsToHydrate: Array<{ botId: string; agentId: string }> = []
      const nextBots = [...state.bots]
      const nextMessages = { ...state.messages }
      const otherDsNames = dsBotNamesForOtherAccounts(nextBots, accountId)
      const accountSuffix = get().accounts[accountId]?.displayName || get().accounts[accountId]?.handle || accountId.slice(-4)

      const unmatchedAgents: typeof visibleAgents = []
      for (const agent of visibleAgents) {
        const exactIdx = nextBots.findIndex(
          (b) =>
            b.platformId === 'ds-bot' &&
            b.accountIds.includes(accountId) &&
            b.selectedAgentId === agent.id &&
            !claimedBotIds.has(b.id)
        )
        if (exactIdx >= 0) {
          const prev = nextBots[exactIdx]!
          claimedBotIds.add(prev.id)
          nextBots[exactIdx] = {
            ...prev,
            name:
              !prev.nameLocked && isGenericDsBotName(prev.name) && agent.name
                ? disambiguateDsBotName(nextBots, agent.name, otherDsNames, accountSuffix)
                : prev.name,
            description: agent.description ?? prev.description,
            ...(agent.avatarShape ? { avatarShape: agent.avatarShape } : {}),
            ...(agent.avatarColor ? { avatarColor: agent.avatarColor } : {})
          }
          adapter.bindConversationAgent?.(prev.id, agent.id, accountId)
        } else {
          unmatchedAgents.push(agent)
        }
      }

      for (const agent of unmatchedAgents) {
        const placeholderIdx = nextBots.findIndex(
          (b) =>
            b.platformId === 'ds-bot' &&
            b.accountIds.includes(accountId) &&
            !claimedBotIds.has(b.id) &&
            (!b.selectedAgentId || !allAgentIds.has(b.selectedAgentId))
        )
        if (placeholderIdx >= 0) {
          const prev = nextBots[placeholderIdx]!
          claimedBotIds.add(prev.id)
          nextBots[placeholderIdx] = {
            ...prev,
            name: agent.name && !prev.nameLocked
              ? disambiguateDsBotName(nextBots, agent.name, otherDsNames, accountSuffix)
              : prev.name,
            selectedAgentId: agent.id,
            description: agent.description ?? prev.description,
            ...(agent.avatarShape ? { avatarShape: agent.avatarShape } : {}),
            ...(agent.avatarColor ? { avatarColor: agent.avatarColor } : {})
          }
          botsToHydrate.push({ botId: prev.id, agentId: agent.id })
        } else {
          const newBotId = createId('bot')
          claimedBotIds.add(newBotId)
          const isGroup = agent.id.startsWith('room:')
          const newBot: Bot = {
            id: newBotId,
            name: disambiguateDsBotName(
              nextBots,
              agent.name || (isGroup ? 'DS Bot 群聊' : 'DS Bot'),
              otherDsNames,
              accountSuffix
            ),
            emoji: isGroup ? '👥' : '🐋',
            ...(agent.avatarShape ? { avatarShape: agent.avatarShape } : {}),
            ...(agent.avatarColor ? { avatarColor: agent.avatarColor } : {}),
            selectedAgentId: agent.id,
            description: agent.description ?? '',
            platformId: 'ds-bot',
            groupId: targetGroupId,
            accountIds: [accountId],
            activeAccountId: accountId,
            memory: [],
            notes: '',
            createdAt: Date.now(),
            unread: 0
          }
          nextBots.push(newBot)
          nextMessages[newBotId] = nextMessages[newBotId] ?? []
          botsToHydrate.push({ botId: newBotId, agentId: agent.id })
        }
      }

      const accountBots = nextBots.filter(
        (b) => b.platformId === 'ds-bot' && b.accountIds.includes(accountId)
      )
      const firstAccountBot = accountBots[0]
      const nextSelectedId =
        opts?.selectFirst && firstAccountBot
          ? firstAccountBot.id
          : state.selectedBotId ?? firstAccountBot?.id ?? null

      set((s) => ({
        groups,
        bots: nextBots,
        messages: nextMessages,
        selectedBotId: nextSelectedId,
        collapsedGroups: { ...s.collapsedGroups, [targetGroupId]: false }
      }))

      const hydrateSet = new Map<string, string>()
      for (const item of botsToHydrate) hydrateSet.set(item.botId, item.agentId)
      const activeSelected = get().bots.find((b) => b.id === get().selectedBotId)
      if (
        activeSelected &&
        activeSelected.platformId === 'ds-bot' &&
        activeSelected.accountIds.includes(accountId) &&
        activeSelected.selectedAgentId
      ) {
        hydrateSet.set(activeSelected.id, activeSelected.selectedAgentId)
      }
      for (const [bId, agId] of hydrateSet.entries()) {
        get().setSelectedAgent(bId, agId)
      }

      return accountBots.length
    },

    openHarkLogin: async (accountId) => {
      const account = get().accounts[accountId]
      const adapter = account && adapterRegistry.get(account.platformId)
      if (!account || !adapter || account.pending) return
      if (account.platformId !== 'hark' || !adapter.openLogin) {
        await get().connectAccount(accountId)
        return
      }
      const bot = get().bots.find((b) => b.accountIds.includes(accountId))
      patchAccount(accountId, { pending: true, statusDetail: '在弹出的窗口完成 Hark 登录…' })
      try {
        const status = await adapter.openLogin(accountId, bot?.id)
        patchAccount(accountId, {
          status,
          statusDetail:
            status === 'offline'
              ? '在弹出的窗口完成 Hark 登录'
              : status === 'error'
                ? get().accounts[accountId]?.statusDetail
                : undefined
        })
      } catch (error) {
        patchAccount(accountId, { status: 'error', statusDetail: errorMessage(error) })
      } finally {
        patchAccount(accountId, { pending: false })
      }
    },

    openDotLogin: async (accountId) => {
      const account = get().accounts[accountId]
      const adapter = account && adapterRegistry.get(account.platformId)
      if (!account || !adapter || account.pending) return
      if (account.platformId !== 'dot' || !adapter.openLogin) {
        await get().connectAccount(accountId)
        return
      }
      const bot = get().bots.find((b) => b.accountIds.includes(accountId))
      patchAccount(accountId, { pending: true, statusDetail: '在弹出的窗口完成 ChatGPT Dot 登录…' })
      try {
        const status = await adapter.openLogin(accountId, bot?.id)
        patchAccount(accountId, {
          status,
          statusDetail:
            status === 'offline'
              ? '在弹出的窗口完成 ChatGPT 登录或导入凭据'
              : status === 'error'
                ? get().accounts[accountId]?.statusDetail
                : undefined
        })
      } catch (error) {
        patchAccount(accountId, { status: 'error', statusDetail: errorMessage(error) })
      } finally {
        patchAccount(accountId, { pending: false })
      }
    },

    openAntigravityLogin: async (accountId) => {
      const account = get().accounts[accountId]
      const adapter = account && adapterRegistry.get(account.platformId)
      if (!account || !adapter || account.pending) return
      if (account.platformId !== 'antigravity' || !adapter.openLogin) {
        await get().connectAccount(accountId)
        return
      }
      const bot = get().bots.find((b) => b.accountIds.includes(accountId))
      patchAccount(accountId, { pending: true, statusDetail: '在弹出的窗口完成 Google Antigravity 登录…' })
      try {
        const status = await adapter.openLogin(accountId, bot?.id)
        patchAccount(accountId, {
          status,
          statusDetail:
            status === 'offline'
              ? '在弹出的窗口完成 Google Antigravity 登录'
              : status === 'error'
                ? get().accounts[accountId]?.statusDetail
                : undefined
        })
      } catch (error) {
        patchAccount(accountId, { status: 'error', statusDetail: errorMessage(error) })
      } finally {
        patchAccount(accountId, { pending: false })
      }
    },

    openGeminiWebLogin: async (accountId) => {
      const account = get().accounts[accountId]
      const adapter = account && adapterRegistry.get(account.platformId)
      if (!account || !adapter || account.pending) return
      if (account.platformId !== 'gemini-web' || !adapter.openLogin) {
        await get().connectAccount(accountId)
        return
      }
      const bot = get().bots.find((b) => b.accountIds.includes(accountId))
      patchAccount(accountId, { pending: true, statusDetail: '在弹出的窗口完成 Gemini 网页版 Google 登录…' })
      try {
        const status = await adapter.openLogin(accountId, bot?.id)
        patchAccount(accountId, {
          status,
          statusDetail:
            status === 'offline'
              ? '在弹出的窗口完成 Gemini 网页版 Google 登录'
              : status === 'error'
                ? get().accounts[accountId]?.statusDetail
                : undefined
        })
      } catch (error) {
        patchAccount(accountId, { status: 'error', statusDetail: errorMessage(error) })
      } finally {
        patchAccount(accountId, { pending: false })
      }
    },

    openCueLogin: async (accountId, openInBrowser = false) => {
      const account = get().accounts[accountId]
      const adapter = account && adapterRegistry.get(account.platformId)
      if (!account || !adapter || account.pending || credentialCleanup || accountCleanup.has(accountId)) return
      if (account.platformId !== 'cue') {
        await get().connectAccount(accountId)
        return
      }
      patchAccount(accountId, {
        pending: true,
        statusDetail: openInBrowser ? '请在浏览器完成 Cue 登录授权…' : '请在弹出的窗口完成 Cue 登录…'
      })
      const isCurrent = watchAccount(accountId)
      try {
        const bridge = electronBridge()
        if (bridge?.cue?.openLogin) {
          await bridge.cue.openLogin({ accountId, openInBrowser })
        } else if (adapter.openLogin) {
          await adapter.openLogin(accountId)
        }
        if (!isCurrent()) return
        patchAccount(accountId, { pending: false })
        const authSt = await bridge?.cue?.authStatus?.(accountId).catch(() => null)
        if (isCurrent() && authSt?.signedIn) {
          patchAccount(accountId, {
            pending: false,
            status: 'online',
            statusDetail: undefined,
            ...(authSt.handle ? { handle: authSt.handle, displayName: account.label || authSt.displayName || authSt.handle } : {})
          })
          await get().syncCueAccountBots(accountId)
        }
      } catch (error) {
        if (isCurrent()) patchAccount(accountId, { status: 'error', statusDetail: errorMessage(error), pending: false })
      } finally {
        if (isCurrent() && get().accounts[accountId]?.pending) {
          patchAccount(accountId, { pending: false })
        }
      }
    },

    importCueCredentials: async (accountId, credential) => {
      const bridge = electronBridge()
      if (!bridge?.cue?.importCredentials) {
        throw new Error('Cue IPC unavailable')
      }
      if (credentialCleanup || accountCleanup.has(accountId)) throw new Error('Cue credentials are being cleared')
      const isCurrent = watchAccount(accountId)
      const cue = bridge.cue
      const previous = cueCredentialImports.get(accountId)
      const importing = (previous ?? Promise.resolve()).catch(() => undefined).then(() => {
        if (!isCurrent()) throw new Error('Cue account changed while importing credentials')
        return cue.importCredentials({ accountId, credential, verifyApiKey: true })
      })
      cueCredentialImports.set(accountId, importing)
      const st = await importing.finally(() => {
        if (cueCredentialImports.get(accountId) === importing) cueCredentialImports.delete(accountId)
      })
      if (!isCurrent()) return
      const handle = st.handle || st.accountSlot || ''
      set((s) => ({
        accounts: {
          ...s.accounts,
          [accountId]: {
            ...s.accounts[accountId],
            id: accountId,
            platformId: 'cue',
            displayName: s.accounts[accountId]?.label || st.displayName || handle || 'Cue',
            handle,
            status: st.signedIn ? 'online' : 'offline',
            statusDetail: undefined
          }
        }
      }))
      if (st.signedIn) {
        await get().syncCueAccountBots(accountId, { selectFirst: true })
      }
    },

    syncCueAccountBots: async (accountId, opts) => {
      const owner = get().accounts[accountId]
      const hadOwner = Boolean(owner)
      if (
        (owner && owner.platformId !== 'cue') ||
        (!owner && accountGenerations.has(accountId)) ||
        credentialCleanup ||
        accountCleanup.has(accountId)
      ) {
        return 0
      }
      const isCurrent = watchAccount(accountId)
      const rosterGeneration = cueRosterGenerations.get(accountId)
      const isRosterCurrent = () => isCurrent() && cueRosterGenerations.get(accountId) === rosterGeneration
      const rosterSelections = new Map(get().bots.filter((b) => b.accountIds.includes(accountId)).map((b) => [
        b.id, { bot: b, selection: sessionSelections.get(b.id) }
      ]))
      const bridge = electronBridge()
      const authSt = await bridge?.cue?.authStatus?.(accountId).catch(() => null)
      const sessionSt = !authSt ? await bridge?.cue?.getSession?.(accountId).catch(() => null) : null
      const handle = (authSt?.handle || authSt?.accountSlot || sessionSt?.handle || sessionSt?.accountSlot || '').trim()
      const signedIn = Boolean(authSt?.signedIn ?? sessionSt?.signedIn ?? true)

      if (!isRosterCurrent()) return 0

      let agents: Array<{ id: string; name: string; description?: string; sessionId?: string }> = []
      if (bridge?.cue?.rpc) {
        const res = await bridge.cue.rpc({ accountId, op: 'listAgents' }).catch(() => null)
        if (res?.ok && res.data) {
          const nestedAgents = asObj(res.data)?.agents
          const rawList = Array.isArray(res.data)
            ? res.data
            : Array.isArray(nestedAgents)
              ? nestedAgents
              : []
          for (const item of rawList) {
            if (!item || typeof item !== 'object') continue
            const rec = item as Record<string, unknown>
            const id = String(rec['id'] ?? rec['agentId'] ?? '').trim()
            if (!id) continue
            const sessionRaw = rec['sessionId'] ?? rec['sessionUid'] ?? rec['session_uid']
            const sessionId = trimStr(sessionRaw) || undefined
            agents.push({
              id,
              name: String(rec['name'] ?? rec['title'] ?? 'Cue').trim() || 'Cue',
              description: typeof rec['description'] === 'string' ? rec['description'] : undefined,
              ...(sessionId ? { sessionId } : {})
            })
          }
        }
      }

      if (agents.length === 0) {
        agents = [{ id: `cue_default_${accountId}`, name: 'Cue' }]
      }

      const state = get()
      const currentAccount = state.accounts[accountId]
      if (
        !isRosterCurrent() ||
        (currentAccount && currentAccount.platformId !== 'cue') ||
        (hadOwner && !currentAccount) ||
        accountCleanup.has(accountId)
      ) {
        return 0
      }
      let groups = state.groups
      const existingForAccount = state.bots.filter(
        (b) => b.platformId === 'cue' && b.accountIds.includes(accountId)
      )
      const targetGroupId =
        opts?.preferredGroupId ??
        existingForAccount[0]?.groupId ??
        state.groups[0]?.id ??
        createId('grp')
      if (!groups.some((g) => g.id === targetGroupId)) {
        groups = [...groups, { id: targetGroupId, name: 'Workspace' }]
      }

      const nextBots = [...state.bots]
      const nextMessages = { ...state.messages }
      let nextState = state
      const claimedIds = new Set<string>()
      const incomingAgentIds = new Set(agents.map((a) => a.id))
      for (const agent of agents) {
        let existingIdx = nextBots.findIndex(
          (b) =>
            b.platformId === 'cue' &&
            b.accountIds.includes(accountId) &&
            !claimedIds.has(b.id) &&
            b.selectedAgentId === agent.id
        )
        if (existingIdx < 0) {
          existingIdx = nextBots.findIndex(
            (b) =>
              b.platformId === 'cue' &&
              b.accountIds.includes(accountId) &&
              !claimedIds.has(b.id) &&
              isCuePlaceholderAgentId(b.selectedAgentId) &&
              !incomingAgentIds.has(b.selectedAgentId ?? '')
          )
        }
        if (existingIdx >= 0) {
          const prev = nextBots[existingIdx]!
          claimedIds.add(prev.id)
          const others = nextBots.filter((_, i) => i !== existingIdx)
          const name = syncedCueBotName(others, prev, agent, handle)
          const rosterSelection = rosterSelections.get(prev.id)
          const ownsSelection = rosterSelection && isCurrentSession(rosterSelection.bot, rosterSelection.selection)
          const selectedAgentId = ownsSelection && prev.activeAccountId === accountId ? agent.id : prev.selectedAgentId
          const activeSessionId = ownsSelection && prev.activeAccountId === accountId
            ? agent.sessionId ?? prev.activeSessionId : prev.activeSessionId
          if (prev.selectedAgentId !== selectedAgentId || prev.activeSessionId !== activeSessionId) {
            markSessionSelection(prev.id)
            transcriptTransitions.delete(prev.id)
            nextState = { ...nextState, ...clearedSession(nextState, prev) }
            const changedSession = prev.activeSessionId && prev.activeSessionId !== activeSessionId
            nextMessages[prev.id] = changedSession ? [] : (nextMessages[prev.id] ?? []).filter(
              (m) => m.accountId === accountId && (!m.agentId || m.agentId === selectedAgentId)
            )
          }
          nextBots[existingIdx] = {
            ...prev,
            name,
            selectedAgentId,
            activeSessionId,
            description: agent.description ?? prev.description
          }
        } else {
          const newBotId = createId('bot')
          claimedIds.add(newBotId)
          const newBot: Bot = {
            id: newBotId,
            name: newCueBotName(nextBots, agent.name, handle),
            emoji: '✨',
            selectedAgentId: agent.id,
            ...(agent.sessionId ? { activeSessionId: agent.sessionId } : {}),
            description: agent.description ?? '',
            platformId: 'cue',
            groupId: targetGroupId,
            accountIds: [accountId],
            activeAccountId: accountId,
            memory: [],
            notes: '',
            createdAt: Date.now(),
            unread: 0
          }
          nextBots.push(newBot)
          nextMessages[newBotId] = nextMessages[newBotId] ?? []
        }
      }

      const accountBots = nextBots.filter(
        (b) => b.platformId === 'cue' && b.accountIds.includes(accountId)
      )
      set((s) => {
        const nextSelectedId =
          opts?.selectFirst && accountBots[0]
            ? accountBots[0].id
            : (s.selectedBotId ?? accountBots[0]?.id ?? null)
        const switchedSelection = nextSelectedId !== s.selectedBotId
        const rememberedMap =
          switchedSelection && s.selectedBotId
            ? { ...(s.webSessionByBot ?? {}), [s.selectedBotId]: s.webSessionOpen }
            : (s.webSessionByBot ?? {})
        return {
          groups,
          bots: nextBots,
          typing: nextState.typing,
          activity: nextState.activity,
          replyingTo: nextState.replyingTo,
          chatActionErrors: nextState.chatActionErrors,
          accounts: {
            ...nextState.accounts,
            [accountId]: {
              ...currentAccount,
              id: accountId,
              platformId: 'cue',
              displayName: currentAccount?.label || authSt?.displayName || handle || currentAccount?.displayName || 'Cue',
              handle: handle || currentAccount?.handle || '',
              status: signedIn ? 'online' : (currentAccount?.status ?? 'offline')
            }
          },
          messages: nextMessages,
          selectedBotId: nextSelectedId,
          webSessionOpen: switchedSelection ? Boolean(nextSelectedId && rememberedMap[nextSelectedId]) : s.webSessionOpen,
          webSessionByBot: rememberedMap,
          webSessionTargetUrl: switchedSelection ? null : s.webSessionTargetUrl,
          collapsedGroups: { ...s.collapsedGroups, [targetGroupId]: false }
        }
      })

      if (bridge?.cue?.rpc) {
        for (const bot of accountBots) {
          void hydrateCueHistoryForBot(accountId, bot)
        }
      }

      return accountBots.length
    },

    hydrateCueBotHistory: async (botId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'cue' || !bot.activeAccountId) return 0
      return await hydrateCueHistoryForBot(bot.activeAccountId, bot)
    },

    hydrateOrcaBotHistory: async (botId) => {
      const bot = get().bots.find((b) => b.id === botId)
      if (!bot || bot.platformId !== 'orca' || !bot.activeAccountId) return 0
      return await hydrateOrcaHistoryForBot(bot.activeAccountId, bot)
    },

    refreshBotHistory: async (botId, opts) => {
      const state = get()
      const bot = state.bots.find((b) => b.id === botId)
      if (!bot) return
      const account = state.accounts[bot.activeAccountId]
      if (!account) return
      const reason = opts?.reason ?? 'manual'
      if (account.status === 'offline' || account.status === 'error') {
        if (reason === 'select' && !account.pending) void get().connectAccount(account.id)
        return
      }
      if (reason !== 'manual' && account.pending && accountConnections.has(account.id)) return
      if (!historyRefreshCoordinator.shouldRefresh(bot, reason, state.typing[bot.id] === true)) return
      await loadBotHistory(bot)
    },

    setGrokAccessToken: async (accountId, accessToken, accountSlot, machineId, refreshToken) => {
      const existingAcc = get().accounts[accountId]
      if (existingAcc && existingAcc.platformId !== 'grok') return
      const adapter = adapterRegistry.get('grok')
      if (!adapter) return
      if (existingAcc) patchAccount(accountId, { pending: true })
      try {
        const bridge = electronBridge()
        let resolvedSlot = accountSlot
        if (accessToken?.trim() && bridge?.grok?.setAccessToken) {
          const st = await bridge.grok.setAccessToken({
            accountId,
            accessToken: accessToken.trim(),
            refreshToken,
            accountSlot,
            machineId
          })
          resolvedSlot = st.accountSlot ?? resolvedSlot
        }
        if (!get().accounts[accountId]) {
          // Only auto-materialize if explicitly importing a raw token (not during AddBotDialog waiting step)
          if (!accessToken?.trim()) return
          set((s) => ({
            accounts: {
              ...s.accounts,
              [accountId]: {
                id: accountId,
                platformId: 'grok',
                displayName: resolvedSlot || 'Grok Bot',
                handle: resolvedSlot || '',
                status: 'offline'
              }
            }
          }))
        } else if (resolvedSlot) {
          patchAccount(accountId, {
            handle: resolvedSlot,
            displayName: get().accounts[accountId]?.label || resolvedSlot
          })
        }
        const grok = adapter as {
          setAuth?: (s: {
            accountId: string
            signedIn?: boolean
            accountSlot?: string
            machineId?: string
          }) => void
        }
        grok.setAuth?.({ accountId, signedIn: true, accountSlot: resolvedSlot, machineId })
        patchAccount(accountId, { status: 'online', statusDetail: undefined, pending: false })
        await get().connectAccount(accountId)
        const postAcc = get().accounts[accountId]
        if (postAcc && (postAcc.status === 'offline' || postAcc.status === 'error')) {
          const authSt = await bridge?.grok?.authStatus?.(accountId).catch(() => null)
          if (authSt === null || authSt?.signedIn) {
            patchAccount(accountId, { status: 'online', statusDetail: undefined })
          }
        }
      } catch (error) {
        if (get().accounts[accountId]) {
          patchAccount(accountId, { status: 'error', statusDetail: errorMessage(error), pending: false })
        }
        throw error
      }
    },

    disconnectAccount: async (accountId) => {
      const account = get().accounts[accountId]
      const adapter = account && adapterRegistry.get(account.platformId)
      if (!account || !adapter || account.pending) return
      patchAccount(accountId, { pending: true })
      try {
        await adapter.disconnect(accountId)
        patchAccount(accountId, { status: 'offline', statusDetail: undefined })
      } catch (error) {
        patchAccount(accountId, { statusDetail: errorMessage(error) })
      } finally {
        patchAccount(accountId, { pending: false })
      }
    },

    clearAllCredentials: () => {
      if (credentialCleanup) return credentialCleanup
      const bridge = electronBridge()
      const allAccounts = Object.values(get().accounts)
      workspaceGeneration = Symbol()
      credentialCleanup = Promise.resolve().then(async () => {
        await Promise.all(allAccounts.map((acc) => get().signOutAccount(acc.id)))
        await Promise.allSettled(cueCredentialImports.values())
        await bridge?.dot?.clearAuth?.('*').catch(() => undefined)
        await bridge?.grok?.clearAuth?.('*').catch(() => undefined)
        await bridge?.cue?.clearAuth?.('*').catch(() => undefined)
        await bridge?.gemini?.clearAuth?.('*').catch(() => undefined)
        await bridge?.geminiWeb?.clearAuth?.('*').catch(() => undefined)
        await bridge?.hermes?.clearAuth?.('*').catch(() => undefined)
        await bridge?.dsBot?.clearAuth?.('*').catch(() => undefined)
        await bridge?.orca?.clearAuth?.('*').catch(() => undefined)
        await bridge?.today?.clearAuth?.('*').catch(() => undefined)
        await bridge?.muse?.clearProxyPool?.().catch(() => undefined)
        await bridge?.vault?.clearAll?.().catch(() => undefined)
        try {
          if (typeof window !== 'undefined') window.localStorage.removeItem('bothub.dot.memorySnapshot')
        } catch {
          /* ignore */
        }
      }).finally(() => {
        credentialCleanup = undefined
        flushWorkspacePersistence()
      })
      return credentialCleanup
    },

    resetWorkspace: async () => {
      await get().clearAllCredentials()
      await electronBridge()?.gemini?.clearHistory('*')
      const fresh = createSeed()
      sessionSelections.clear()
      pendingHarkSelections.clear()
      transcriptTransitions.clear()
      historyRefreshCoordinator.clear()
      accountGenerations.clear()
      cueRosterGenerations.clear()
      workspaceGeneration = Symbol()
      set({
        groups: fresh.groups,
        bots: fresh.bots,
        accounts: fresh.accounts,
        messages: fresh.messages,
        typing: {},
        activity: {},
        hermesSessionErrors: {},
        chatActionErrors: {},
        replyingTo: {},
        dismissedGrokAgents: {},
        dismissedDsBotAgents: {},
        webSessionByBot: {},
        webSessionOpen: false,
        webSessionTargetUrl: null,
        selectedBotId: null,
        collapsedGroups: {}
      })
      flushWorkspacePersistence()
    }
  }
  },
  {
    name: WORKSPACE_STORAGE_KEY,
    storage: workspacePersistence.storage,
    // Nothing is in flight after a restart; drop stale `sending`/`pending`.
    merge: (persisted, current) => {
      const restored = { ...current, ...sanitizePersisted((persisted ?? {}) as Partial<BotHubState>) }
      return {
        ...restored,
        webSessionOpen: restored.selectedBotId ? restored.webSessionByBot[restored.selectedBotId] === true : false
      }
    },
    partialize: partializeWorkspace
  }
)
)
