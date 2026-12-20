import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const vault = new Map<string, string>()
const electronState = vi.hoisted(() => {
  const listeners = new Map<string, Set<(...args: never[]) => void>>()
  return {
    homeDir: '/tmp/today-test-home',
    listeners,
    on: (event: string, fn: (...args: never[]) => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event)!.add(fn)
    },
    removeListener: (event: string, fn: (...args: never[]) => void) => {
      listeners.get(event)?.delete(fn)
    },
    emit: (event: string, ...args: unknown[]) => {
      for (const fn of [...(listeners.get(event) ?? [])]) (fn as (...a: unknown[]) => void)(...args)
    },
    isDefaultProtocolClient: vi.fn(() => false),
    setAsDefaultProtocolClient: vi.fn(() => true),
    removeAsDefaultProtocolClient: vi.fn(() => true),
    openExternal: vi.fn(async (_url: string) => undefined)
  }
})

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => electronState.homeDir }
})
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, execFileSync: vi.fn(() => 'today-desktop.desktop\n') }
})
vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => (name === 'home' ? electronState.homeDir : '/tmp/today-test-userdata'),
    getLocale: () => 'en-US',
    on: electronState.on,
    removeListener: electronState.removeListener,
    isDefaultProtocolClient: electronState.isDefaultProtocolClient,
    setAsDefaultProtocolClient: electronState.setAsDefaultProtocolClient,
    removeAsDefaultProtocolClient: electronState.removeAsDefaultProtocolClient
  },
  net: { fetch: vi.fn() },
  shell: { openExternal: electronState.openExternal }
}))
vi.mock('../securityVault', () => ({
  getVaultSecret: async (key: string) => vault.get(key) ?? null,
  setVaultSecret: async (key: string, value: string) => {
    vault.set(key, value)
  },
  deleteVaultSecret: async (key: string) => {
    vault.delete(key)
  },
  listVaultKeys: (prefix: string) => [...vault.keys()].filter((key) => key.startsWith(prefix))
}))
vi.mock('../muse/accountProxy', () => ({ loadAccountProxyUrl: vi.fn() }))
vi.mock('../proxyTransport', () => ({ proxyFetch: vi.fn() }))

import { net, shell } from 'electron'
import { loadAccountProxyUrl } from '../muse/accountProxy'
import { proxyFetch } from '../proxyTransport'
import { setNativeDisplayLocale } from '../nativeDisplayCopy'
import type { DisplayLocale } from '@shared/displayLocale'
import {
  validateTodayBaseUrl,
  todayImportCredentials,
  todayClearAuth,
  todayAuthStatus,
  todaySendMessage,
  todayListMessages,
  todayOpenLogin,
  todayCancelLogin
} from './todayClient'

function writeCredential(dir: string, name: string, creds: Record<string, unknown>): string {
  const file = join(dir, name)
  writeFileSync(file, JSON.stringify(creds))
  return file
}

function okJson(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  })
}

describe('Today client', () => {
  beforeEach(() => {
    todayCancelLogin()
    vault.clear()
    electronState.listeners.clear()
    electronState.homeDir = mkdtempSync(join(tmpdir(), 'today-home-'))
    electronState.isDefaultProtocolClient.mockReset()
    electronState.isDefaultProtocolClient.mockReturnValue(false)
    electronState.setAsDefaultProtocolClient.mockReset()
    electronState.setAsDefaultProtocolClient.mockReturnValue(true)
    electronState.removeAsDefaultProtocolClient.mockReset()
    electronState.removeAsDefaultProtocolClient.mockReturnValue(true)
    vi.mocked(shell.openExternal).mockReset()
    vi.mocked(shell.openExternal).mockResolvedValue(undefined)
    vi.mocked(execFileSync).mockReset()
    vi.mocked(execFileSync).mockReturnValue('today-desktop.desktop\n')
    setNativeDisplayLocale('en')
    vi.mocked(loadAccountProxyUrl).mockReset()
    vi.mocked(loadAccountProxyUrl).mockResolvedValue(undefined)
    vi.mocked(proxyFetch).mockReset()
    vi.mocked(net.fetch).mockReset()
    delete process.env.TODAY_CONFIG_DIR
    delete process.env.TODAY_CREDENTIALS_FILE
  })

  afterEach(() => {
    todayCancelLogin()
  })

  it('validates base URLs', () => {
    expect(validateTodayBaseUrl('https://api.today.ai', 'https://fallback')).toBe('https://api.today.ai')
    expect(validateTodayBaseUrl('http://127.0.0.1:8080/', 'https://fallback')).toBe('http://127.0.0.1:8080')
    expect(validateTodayBaseUrl('http://example.com', 'https://fallback')).toBeNull()
    expect(validateTodayBaseUrl('https://user:pw@api.today.ai', 'https://fallback')).toBeNull()
    expect(validateTodayBaseUrl('https://api.today.ai/?x=1', 'https://fallback')).toBeNull()
    expect(validateTodayBaseUrl('', 'https://fallback')).toBe('https://fallback')
  })

  it('imports each credentials.*.json file into a distinct account and rejects duplicates', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'today-cred-'))
    writeCredential(dir, 'credentials.a.json', {
      accessToken: 'token-a',
      apiBaseUrl: 'https://api.today.ai',
      authBaseUrl: 'https://auth.today.ai',
      user: { id: 'user-a', preferredName: 'Tester A', email: 'a@example.com' }
    })
    writeCredential(dir, 'credentials.b.json', {
      accessToken: 'token-b',
      apiBaseUrl: 'https://api.today.ai',
      authBaseUrl: 'https://auth.today.ai',
      user: { id: 'user-b', preferredName: 'Tester B', email: 'b@example.com' }
    })
    process.env.TODAY_CONFIG_DIR = dir

    const first = await todayImportCredentials('acc_today_1')
    expect(first).toMatchObject({ signedIn: true, displayName: 'Tester A' })
    expect(vault.has('internal.today.acc_today_1')).toBe(true)

    const second = await todayImportCredentials('acc_today_2')
    expect(second).toMatchObject({ signedIn: true, displayName: 'Tester B' })
    expect(vault.has('internal.today.acc_today_2')).toBe(true)

    const duplicate = await todayImportCredentials('acc_today_3')
    expect(duplicate).toMatchObject({
      signedIn: false,
      detail: 'This Today account is already imported into another BotArk account'
    })
    expect(vault.has('internal.today.acc_today_3')).toBe(false)

    // Re-importing the same credential into its original account stays allowed and keeps threadId.
    const stored = JSON.parse(vault.get('internal.today.acc_today_1')!) as Record<string, unknown>
    stored.threadId = 'thread-1'
    vault.set('internal.today.acc_today_1', JSON.stringify(stored))
    const again = await todayImportCredentials('acc_today_1')
    expect(again).toMatchObject({ signedIn: true, threadId: 'thread-1' })
  })

  it('rejects invalid base URLs from credential files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'today-cred-'))
    writeCredential(dir, 'credentials.bad.json', {
      accessToken: 'token-bad',
      apiBaseUrl: 'http://evil.example.com',
      user: { id: 'user-bad' }
    })
    process.env.TODAY_CONFIG_DIR = dir
    const res = await todayImportCredentials('acc_bad')
    expect(res).toMatchObject({ signedIn: false, detail: 'Invalid Today API base URL' })
    expect(vault.has('internal.today.acc_bad')).toBe(false)
  })

  it('clears one account and clears all with *', async () => {
    vault.set('internal.today.acc_a', '{}')
    vault.set('internal.today.acc_b', '{}')
    await todayClearAuth('acc_a')
    expect(vault.has('internal.today.acc_a')).toBe(false)
    expect(vault.has('internal.today.acc_b')).toBe(true)
    await todayClearAuth('*')
    expect([...vault.keys()].some((key) => key.startsWith('internal.today.'))).toBe(false)
  })

  it('routes API requests through the per-account proxy when configured', async () => {
    vault.set(
      'internal.today.acc_proxy',
      JSON.stringify({
        accountId: 'acc_proxy',
        accessToken: 'token-proxy',
        apiBaseUrl: 'https://api.today.ai',
        authBaseUrl: 'https://auth.today.ai',
        displayName: 'Proxy',
        updatedAt: 0
      })
    )
    vi.mocked(loadAccountProxyUrl).mockResolvedValue('http://127.0.0.1:7890')
    vi.mocked(proxyFetch).mockResolvedValue(
      okJson({ threadId: 'thread-p', messageId: 'msg-p', clientMessageId: 'x' })
    )

    const res = await todaySendMessage('acc_proxy', 'hello')
    expect(res).toMatchObject({ ok: true, threadId: 'thread-p' })
    expect(proxyFetch).toHaveBeenCalledTimes(1)
    expect(net.fetch).not.toHaveBeenCalled()
  })

  it('fails closed when the configured proxy is unreadable instead of falling back to direct fetch', async () => {
    vault.set(
      'internal.today.acc_broken_proxy',
      JSON.stringify({
        accountId: 'acc_broken_proxy',
        accessToken: 'token-proxy',
        apiBaseUrl: 'https://api.today.ai',
        authBaseUrl: 'https://auth.today.ai',
        displayName: 'Proxy',
        updatedAt: 0
      })
    )
    vi.mocked(loadAccountProxyUrl).mockRejectedValue(new Error('proxy config unreadable'))

    const res = await todaySendMessage('acc_broken_proxy', 'hello')
    expect(res).toMatchObject({ ok: false, status: 0 })
    expect(net.fetch).not.toHaveBeenCalled()
    expect(proxyFetch).not.toHaveBeenCalled()
  })

  it('uses Electron net.fetch (system proxy aware) when no account proxy is configured', async () => {
    vault.set(
      'internal.today.acc_direct',
      JSON.stringify({
        accountId: 'acc_direct',
        accessToken: 'token-direct',
        apiBaseUrl: 'https://api.today.ai',
        authBaseUrl: 'https://auth.today.ai',
        displayName: 'Direct',
        updatedAt: 0
      })
    )
    vi.mocked(net.fetch).mockResolvedValue(
      okJson({ data: [{ id: 'm1', role: 'assistant', content: 'hi', isFinal: true }] })
    )

    const res = await todayListMessages('acc_direct', 'thread-d')
    expect(res.ok).toBe(true)
    expect(net.fetch).toHaveBeenCalledTimes(1)
    expect(proxyFetch).not.toHaveBeenCalled()
  })

  it('surfaces 401 responses to callers', async () => {
    vault.set(
      'internal.today.acc_expired',
      JSON.stringify({
        accountId: 'acc_expired',
        accessToken: 'expired',
        apiBaseUrl: 'https://api.today.ai',
        authBaseUrl: 'https://auth.today.ai',
        displayName: 'Expired',
        updatedAt: 0
      })
    )
    vi.mocked(net.fetch).mockResolvedValue(new Response('unauthorized', { status: 401 }))

    const res = await todayListMessages('acc_expired', 'thread-e')
    expect(res).toMatchObject({ ok: false, status: 401 })
  })

  it.each<[DisplayLocale, string]>([
    ['en', 'Today OAuth token exchange failed (400)'],
    ['zh', 'Today OAuth 令牌交换失败（400）'],
    ['ja', 'Today の OAuth トークン交換に失敗しました（400）'],
    ['es', 'Error en el intercambio de tokens OAuth de Today (400)'],
    ['ko', 'Today OAuth 토큰 교환에 실패했어요(400)'],
    ['ca', "Ha fallat l'intercanvi de testimonis OAuth de Today (400)"]
  ])('localizes OAuth token exchange HTTP status in %s after template lookup', async (locale, expected) => {
    setNativeDisplayLocale(locale)
    vi.mocked(net.fetch).mockResolvedValue(new Response('{"error":"invalid_grant"}', { status: 400 }))

    const login = todayOpenLogin('acc_oauth_locale')
    await vi.waitFor(() => expect(shell.openExternal).toHaveBeenCalledTimes(1))
    const authorizeUrl = vi.mocked(shell.openExternal).mock.calls[0]![0] as string
    const state = new URL(authorizeUrl).searchParams.get('state')
    expect(state).toBeTruthy()
    const callback = `today-connector://auth/callback?code=oauth-code&state=${state}`

    if (process.platform === 'linux') {
      const desktop = readFileSync(
        join(electronState.homeDir, '.local/share/applications/botark-today-oauth.desktop'),
        'utf8'
      )
      const port = /http:\/\/127\.0\.0\.1:(\d+)\/cb/.exec(desktop)?.[1]
      expect(port).toBeTruthy()
      const page = await fetch(`http://127.0.0.1:${port}/cb?u=${encodeURIComponent(callback)}`)
      expect(page.status).toBe(200)
    } else {
      electronState.emit('open-url', { preventDefault() {} }, callback)
    }

    const res = await login
    expect(res).toEqual({ accountId: 'acc_oauth_locale', signedIn: false, detail: expected })
    expect(res.detail).not.toContain('{0}')
    expect(vault.has('internal.today.acc_oauth_locale')).toBe(false)
  })

  it.each<[DisplayLocale, string]>([
    ['en', 'Today API error (502)'],
    ['zh', 'Today API 错误（502）'],
    ['ja', 'Today API エラー（502）'],
    ['es', 'Error de la API de Today (502)'],
    ['ko', 'Today API 오류(502)'],
    ['ca', "Error de l'API de Today (502)"]
  ])('localizes empty-body Today API errors in %s after template lookup', async (locale, expected) => {
    setNativeDisplayLocale(locale)
    vault.set(
      'internal.today.acc_api_err',
      JSON.stringify({
        accountId: 'acc_api_err',
        accessToken: 'token-api',
        apiBaseUrl: 'https://api.today.ai',
        authBaseUrl: 'https://auth.today.ai',
        displayName: 'Api',
        updatedAt: 0
      })
    )
    vi.mocked(net.fetch).mockResolvedValue(new Response('   ', { status: 502 }))

    const res = await todaySendMessage('acc_api_err', 'hello')
    expect(res).toEqual({ ok: false, status: 502, message: expected })
  })

  it('keeps an existing BotArk protocol handler and removes only temporary registrations on cancel', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    try {
      electronState.isDefaultProtocolClient.mockReturnValue(true)
      const existingLogin = todayOpenLogin('acc_already_default')
      await vi.waitFor(() => expect(shell.openExternal).toHaveBeenCalledTimes(1))
      todayCancelLogin('acc_already_default')
      expect(await existingLogin).toMatchObject({ signedIn: false, detail: 'Today login cancelled' })
      expect(electronState.removeAsDefaultProtocolClient).not.toHaveBeenCalled()

      electronState.isDefaultProtocolClient.mockReturnValue(false)
      vi.mocked(shell.openExternal).mockClear()
      const tempLogin = todayOpenLogin('acc_temp_handler')
      await vi.waitFor(() => expect(shell.openExternal).toHaveBeenCalledTimes(1))
      expect(electronState.setAsDefaultProtocolClient).toHaveBeenCalledWith('today-connector')
      expect(electronState.listeners.get('open-url')?.size).toBe(1)
      expect(electronState.listeners.get('second-instance')?.size).toBe(1)

      todayCancelLogin('acc_other')
      expect(electronState.listeners.get('open-url')?.size).toBe(1)

      todayCancelLogin('acc_temp_handler')
      expect(await tempLogin).toMatchObject({ signedIn: false, detail: 'Today login cancelled' })
      expect(electronState.removeAsDefaultProtocolClient).toHaveBeenCalledTimes(1)
      expect(electronState.removeAsDefaultProtocolClient).toHaveBeenCalledWith('today-connector')
      expect(electronState.listeners.get('open-url')?.size ?? 0).toBe(0)
      expect(electronState.listeners.get('second-instance')?.size ?? 0).toBe(0)
    } finally {
      Object.defineProperty(process, 'platform', descriptor)
    }
  })

  // keep imports referenced for lint
  void existsSync
  void todayAuthStatus
})
