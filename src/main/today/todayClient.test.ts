import { mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, vi, beforeEach } from 'vitest'

const vault = new Map<string, string>()

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/today-test-userdata' } }))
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
vi.mock('../muse/accountProxy', () => ({ loadAccountProxyUrl: async () => undefined }))
vi.mock('../proxyTransport', () => ({ proxyFetch: vi.fn() }))

import { validateTodayBaseUrl, todayImportCredentials, todayClearAuth, todayAuthStatus } from './todayClient'

describe('Today client', () => {
  beforeEach(() => {
    vault.clear()
    const dir = mkdtempSync(join(tmpdir(), 'today-cred-'))
    const file = join(dir, 'credentials.test.json')
    writeFileSync(
      file,
      JSON.stringify({
        accessToken: 'token-1',
        apiBaseUrl: 'https://api.today.ai',
        authBaseUrl: 'https://auth.today.ai',
        user: { id: 'user-1', preferredName: 'Tester', email: 't@example.com' }
      })
    )
    process.env.TODAY_CREDENTIALS_FILE = file
  })

  it('validates base URLs', () => {
    expect(validateTodayBaseUrl('https://api.today.ai', 'https://fallback')).toBe('https://api.today.ai')
    expect(validateTodayBaseUrl('http://127.0.0.1:8080/', 'https://fallback')).toBe('http://127.0.0.1:8080')
    expect(validateTodayBaseUrl('http://example.com', 'https://fallback')).toBeNull()
    expect(validateTodayBaseUrl('https://user:pw@api.today.ai', 'https://fallback')).toBeNull()
    expect(validateTodayBaseUrl('https://api.today.ai/?x=1', 'https://fallback')).toBeNull()
    expect(validateTodayBaseUrl('', 'https://fallback')).toBe('https://fallback')
  })

  it('imports credentials into the vault and allows multiple accounts', async () => {
    const first = await todayImportCredentials('acc_today_1')
    expect(first.signedIn).toBe(true)
    expect(vault.has('internal.today.acc_today_1')).toBe(true)
    expect(await todayAuthStatus('acc_today_1')).toMatchObject({ signedIn: true, displayName: 'Tester' })

    const second = await todayImportCredentials('acc_today_2')
    expect(second.signedIn).toBe(true)
    expect(vault.has('internal.today.acc_today_2')).toBe(true)
    expect(await todayAuthStatus('acc_today_2')).toMatchObject({ signedIn: true, displayName: 'Tester' })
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
})

// keep imports referenced for lint
void existsSync
