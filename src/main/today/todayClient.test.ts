import { mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, vi, beforeEach } from 'vitest'

const vault = new Map<string, string>()

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => '/tmp/today-test-home' }
})
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/today-test-userdata', getLocale: () => 'en' },
  net: { fetch: vi.fn() },
  shell: { openExternal: vi.fn() }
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

import { net } from 'electron'
import { loadAccountProxyUrl } from '../muse/accountProxy'
import { proxyFetch } from '../proxyTransport'
import {
  validateTodayBaseUrl,
  todayImportCredentials,
  todayClearAuth,
  todayAuthStatus,
  todaySendMessage,
  todayListMessages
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
    vault.clear()
    vi.mocked(loadAccountProxyUrl).mockReset()
    vi.mocked(loadAccountProxyUrl).mockResolvedValue(undefined)
    vi.mocked(proxyFetch).mockReset()
    vi.mocked(net.fetch).mockReset()
    delete process.env.TODAY_CONFIG_DIR
    delete process.env.TODAY_CREDENTIALS_FILE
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

  // keep imports referenced for lint
  void existsSync
  void todayAuthStatus
})
