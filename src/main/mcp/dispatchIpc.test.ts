import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { DISPATCH_MCP_CHANNEL, type DispatchMcpRequest, type DispatchMcpStateView } from '@shared/dispatchMcp'

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  handle: vi.fn(),
  userDataDir: '',
  runGrokRpc: vi.fn(),
  startTunnel: vi.fn()
}))

vi.mock('./cloudflaredTunnel', () => ({
  startCloudflaredQuickTunnel: mocks.startTunnel
}))

vi.mock('electron', () => ({
  BrowserWindow: {},
  ipcMain: { handle: mocks.handle },
  dialog: { showMessageBox: mocks.confirm },
  app: { getPath: () => mocks.userDataDir, getLocale: () => 'en-US', isReady: () => false }
}))

vi.mock('../grok/grokRpc', () => ({ runGrokRpc: mocks.runGrokRpc }))
vi.mock('../grok/grokSandAuth', () => ({
  listGrokAccountIds: () => ['acc-1'],
  loadGrokCredential: async () => ({ tokens: { accessToken: 'tok', selectedTeamId: 'team-1' } }),
  extractAccountHandleFromJwt: () => 'alice@example.com'
}))

import {
  hashDispatchToken
} from './dispatchServer'
import {
  maybeStartDispatchConnectorFromEnv,
  readDispatchServerEnvConfig,
  registerDispatchMcpIpc,
  resetDispatchMcpForTests,
  setDispatchIdleTimeoutMs,
  setDispatchTunnelEnabled,
  stopDispatchConnector
} from './dispatchIpc'

const sender = { mainFrame: {} }
const win = { webContents: sender, isDestroyed: () => false }

let registeredHandler: ((event: unknown, request: DispatchMcpRequest) => Promise<unknown>) | undefined

function ipc(
  request: DispatchMcpRequest,
  eventOverride?: { sender: unknown; senderFrame: unknown }
): Promise<DispatchMcpStateView> {
  registeredHandler ??= mocks.handle.mock.calls.find((call) => call[0] === DISPATCH_MCP_CHANNEL)?.[1]
  if (!registeredHandler) throw new Error('IPC handler not registered')
  return registeredHandler(eventOverride ?? { sender, senderFrame: sender.mainFrame }, request) as Promise<DispatchMcpStateView>
}

describe('dispatch MCP IPC controller', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'botark-dispatch-ipc-'))
    mocks.userDataDir = tempDir
    mocks.handle.mockReset()
    mocks.confirm.mockReset()
    mocks.confirm.mockResolvedValue({ response: 1 })
    mocks.runGrokRpc.mockReset()
    mocks.startTunnel.mockReset()
    resetDispatchMcpForTests()
    setDispatchTunnelEnabled(false)
    setDispatchIdleTimeoutMs(15 * 60 * 1000)
    registerDispatchMcpIpc(() => win as unknown as BrowserWindow)
  })

  afterEach(async () => {
    setDispatchIdleTimeoutMs(15 * 60 * 1000)
    await stopDispatchConnector()
    resetDispatchMcpForTests()
    await rm(tempDir, { recursive: true, force: true })
  })

  it('rejects IPC calls from non-main frames or foreign senders', async () => {
    await expect(ipc({ op: 'getState' }, { sender: {}, senderFrame: sender.mainFrame })).rejects.toThrow(
      'Desktop window required'
    )
    await expect(ipc({ op: 'getState' }, { sender, senderFrame: {} })).rejects.toThrow('Desktop window required')
  })

  it('requires an allowlist and user consent before starting, and auto-closes when idle', async () => {
    const empty = await ipc({ op: 'start' })
    expect(empty.runtime.running).toBe(false)
    expect(empty.runtime.error).toBeTruthy()
    expect(mocks.confirm).not.toHaveBeenCalled()

    await ipc({ op: 'setAllowlist', targets: [{ accountId: 'acc-1', agentId: 'agent-1' }] })
    setDispatchTunnelEnabled(true)
    mocks.confirm.mockResolvedValueOnce({ response: 0 })
    const canceled = await ipc({ op: 'start' })
    expect(canceled.runtime.running).toBe(false)
    expect(mocks.confirm).toHaveBeenCalledTimes(1)

    setDispatchTunnelEnabled(false)
    setDispatchIdleTimeoutMs(80)
    const started = await ipc({ op: 'start' })
    expect(started.runtime.running).toBe(true)
    expect(started.runtime.mcpUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
    expect(started.token).toMatch(/^[A-Za-z0-9_-]{43}$/)

    await new Promise((resolve) => setTimeout(resolve, 150))
    const after = await ipc({ op: 'getState' })
    expect(after.runtime.running).toBe(false)
  })

  it('rotates tokens and invalidates the previous token immediately', async () => {
    await ipc({ op: 'setAllowlist', targets: [{ accountId: 'acc-1', agentId: 'agent-1' }] })
    const started = await ipc({ op: 'start' })
    const firstToken = started.token!

    const beforeRotate = await fetch(started.runtime.mcpUrl!, {
      method: 'POST',
      headers: { Authorization: `Bearer ${firstToken}` },
      body: '{}'
    })
    expect(beforeRotate.status).not.toBe(401)

    const rotated = await ipc({ op: 'rotateToken' })
    expect(rotated.token).toBeTruthy()
    expect(rotated.token).not.toBe(firstToken)

    const oldTokenRes = await fetch(started.runtime.mcpUrl!, {
      method: 'POST',
      headers: { Authorization: `Bearer ${firstToken}` },
      body: '{}'
    })
    expect(oldTokenRes.status).toBe(401)

    const revealed = await ipc({ op: 'revealToken' })
    expect(revealed.token).toBe(rotated.token)
  })

  it('does not leave the connector running when stopped while tunnel startup is pending', async () => {
    await ipc({ op: 'setAllowlist', targets: [{ accountId: 'acc-1', agentId: 'agent-1' }] })
    setDispatchTunnelEnabled(true)
    let resolveConfirm!: (value: { response: number }) => void
    mocks.confirm.mockImplementationOnce(() => new Promise((resolve) => { resolveConfirm = resolve }))

    const startingDuringConfirm = ipc({ op: 'start' })
    await vi.waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1))
    await ipc({ op: 'stop' })
    resolveConfirm({ response: 1 })
    expect((await startingDuringConfirm).runtime.running).toBe(false)
    expect(mocks.startTunnel).not.toHaveBeenCalled()

    const kill = vi.fn()
    let resolveTunnel!: (handle: unknown) => void
    mocks.startTunnel.mockImplementationOnce(() => new Promise((resolve) => { resolveTunnel = resolve }))
    const startingDuringTunnel = ipc({ op: 'start' })
    await vi.waitFor(() => expect(mocks.startTunnel).toHaveBeenCalledTimes(1))
    const stopped = await ipc({ op: 'stop' })
    expect(stopped.runtime.running).toBe(false)

    resolveTunnel({
      publicUrl: 'https://fixture.trycloudflare.com',
      proc: { kill, once: vi.fn(), exitCode: null }
    })
    const late = await startingDuringTunnel
    expect(late.runtime.running).toBe(false)
    expect(kill).toHaveBeenCalledTimes(1)
    expect((await ipc({ op: 'getState' })).runtime.running).toBe(false)
  })

  it('parses server-mode env config safely and rejects invalid ports, idle timeouts, or short tokens', () => {
    const defaults = readDispatchServerEnvConfig({})
    expect(defaults).toEqual({
      autostart: false,
      persistent: false,
      tunnel: false,
      host: '127.0.0.1',
      port: 0,
      warnings: []
    })

    const rawToken = 'super-secret-server-token-123456'
    const custom = readDispatchServerEnvConfig({
      BOTARK_DISPATCH_AUTOSTART: 'true',
      BOTARK_DISPATCH_PERSISTENT: '1',
      BOTARK_DISPATCH_HOST: '127.0.0.1',
      BOTARK_DISPATCH_PORT: '18765',
      BOTARK_DISPATCH_TOKEN: rawToken
    })
    expect(custom.autostart).toBe(true)
    expect(custom.persistent).toBe(true)
    expect(custom.tunnel).toBe(false)
    expect(custom.port).toBe(18765)
    expect(custom.tokenSha256).toBe(hashDispatchToken(rawToken))
    expect(custom.warnings).toEqual([])

    const customIdle = readDispatchServerEnvConfig({
      BOTARK_DISPATCH_IDLE_TIMEOUT_MS: '5000'
    })
    expect(customIdle.persistent).toBe(false)
    expect(customIdle.idleTimeoutMs).toBe(5000)
    expect(customIdle.warnings).toEqual([])

    const idleZero = readDispatchServerEnvConfig({
      BOTARK_DISPATCH_IDLE_TIMEOUT_MS: '0',
      BOTARK_DISPATCH_PORT: '99999',
      BOTARK_DISPATCH_TOKEN: 'short'
    })
    expect(idleZero.persistent).toBe(true)
    expect(idleZero.idleTimeoutMs).toBe(0)
    expect(idleZero.port).toBe(0)
    expect(idleZero.tokenSha256).toBeUndefined()
    expect(idleZero.tokenWarning).toBeTruthy()
    expect(idleZero.warnings.length).toBeGreaterThanOrEqual(2)

    const badIdle = readDispatchServerEnvConfig({
      BOTARK_DISPATCH_IDLE_TIMEOUT_MS: '-10'
    })
    expect(badIdle.idleTimeoutMs).toBeUndefined()
    expect(badIdle.warnings.length).toBe(1)
  })

  it('keeps manual UI starts isolated from env token and persistent overrides', async () => {
    const prevToken = process.env['BOTARK_DISPATCH_TOKEN']
    const prevPersistent = process.env['BOTARK_DISPATCH_PERSISTENT']
    process.env['BOTARK_DISPATCH_TOKEN'] = 'env-override-token-must-not-apply-to-ui'
    process.env['BOTARK_DISPATCH_PERSISTENT'] = '1'
    try {
      await ipc({ op: 'setAllowlist', targets: [{ accountId: 'acc-1', agentId: 'agent-1' }] })
      const rotated = await ipc({ op: 'rotateToken' })
      expect(rotated.token).toBeTruthy()

      const started = await ipc({ op: 'start' })
      expect(started.runtime.running).toBe(true)
      expect(started.runtime.expiresAt).toBeDefined()
      expect(started.token).toBe(rotated.token)

      const authWithRotated = await fetch(started.runtime.mcpUrl!, {
        method: 'POST',
        headers: { Authorization: `Bearer ${rotated.token}` },
        body: '{}'
      })
      expect(authWithRotated.status).not.toBe(401)

      const authWithEnv = await fetch(started.runtime.mcpUrl!, {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env['BOTARK_DISPATCH_TOKEN']}` },
        body: '{}'
      })
      expect(authWithEnv.status).toBe(401)
    } finally {
      if (prevToken === undefined) delete process.env['BOTARK_DISPATCH_TOKEN']
      else process.env['BOTARK_DISPATCH_TOKEN'] = prevToken
      if (prevPersistent === undefined) delete process.env['BOTARK_DISPATCH_PERSISTENT']
      else process.env['BOTARK_DISPATCH_PERSISTENT'] = prevPersistent
    }
  })

  it('surfaces autostart failures in getState without leaking envTokenHash, and honors custom idle timeout', async () => {
    await ipc({ op: 'setAllowlist', targets: [{ accountId: 'acc-1', agentId: 'agent-1' }] })

    // Use a real occupied loopback port instead of an unresolvable hostname (which stalls macOS DNS).
    const blocker = createServer()
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve))
    const addr = blocker.address()
    if (!addr || typeof addr === 'string') throw new Error('blocker listener unavailable')
    let badBind: DispatchMcpStateView | null
    try {
      badBind = await maybeStartDispatchConnectorFromEnv({
        BOTARK_DISPATCH_AUTOSTART: '1',
        BOTARK_DISPATCH_HOST: '127.0.0.1',
        BOTARK_DISPATCH_PORT: String(addr.port),
        BOTARK_DISPATCH_TOKEN_SHA256: hashDispatchToken('uncommitted-token-value-123456')
      })
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()))
    }
    expect(badBind?.runtime.running).toBe(false)
    expect(badBind?.runtime.error).toContain('EADDRINUSE')
    expect(badBind?.config.hasToken).toBe(false)

    const afterFail = await ipc({ op: 'getState' })
    expect(afterFail.runtime.error).toBe(badBind?.runtime.error)
    expect(afterFail.config.hasToken).toBe(false)

    await ipc({ op: 'stop' })
    expect((await ipc({ op: 'getState' })).runtime.error).toBeUndefined()

    const customIdleStart = await maybeStartDispatchConnectorFromEnv({
      BOTARK_DISPATCH_AUTOSTART: '1',
      BOTARK_DISPATCH_IDLE_TIMEOUT_MS: '80',
      BOTARK_DISPATCH_TOKEN_SHA256: hashDispatchToken('custom-idle-token-1234567890')
    })
    expect(customIdleStart?.runtime.running).toBe(true)
    expect(customIdleStart?.runtime.expiresAt).toBeDefined()
    await vi.waitFor(async () => {
      expect((await ipc({ op: 'getState' })).runtime.running).toBe(false)
    }, { timeout: 2000 })
  })

  it('autostarts persistently from env without closing on idle and refuses to start without a token', async () => {
    expect(await maybeStartDispatchConnectorFromEnv({})).toBeNull()

    await ipc({ op: 'setAllowlist', targets: [{ accountId: 'acc-1', agentId: 'agent-1' }] })
    const missingToken = await maybeStartDispatchConnectorFromEnv({
      BOTARK_DISPATCH_AUTOSTART: '1',
      BOTARK_DISPATCH_PERSISTENT: '1'
    })
    expect(missingToken?.runtime.running).toBe(false)
    expect(missingToken?.runtime.error).toContain('BOTARK_DISPATCH_TOKEN_SHA256')
    expect((await ipc({ op: 'getState' })).runtime.error).toContain('BOTARK_DISPATCH_TOKEN_SHA256')

    setDispatchIdleTimeoutMs(50)
    const serverToken = 'server-mode-bearer-token-abcdef123456'
    const started = await maybeStartDispatchConnectorFromEnv({
      BOTARK_DISPATCH_AUTOSTART: '1',
      BOTARK_DISPATCH_PERSISTENT: '1',
      BOTARK_DISPATCH_TOKEN_SHA256: hashDispatchToken(serverToken)
    })
    expect(started?.runtime.running).toBe(true)
    expect(started?.runtime.expiresAt).toBeUndefined()
    expect(started?.runtime.error).toBeUndefined()
    expect(started?.token).toBeUndefined()

    await new Promise((resolve) => setTimeout(resolve, 120))
    const stillRunning = await ipc({ op: 'getState' })
    expect(stillRunning.runtime.running).toBe(true)
    expect(stillRunning.runtime.expiresAt).toBeUndefined()

    const healthUrl = started!.runtime.mcpUrl!.replace(/\/mcp$/, '/healthz')
    expect((await fetch(healthUrl)).status).toBe(200)

    const authCheck = await fetch(started!.runtime.mcpUrl!, {
      method: 'POST',
      headers: { Authorization: `Bearer ${serverToken}` },
      body: '{}'
    })
    expect(authCheck.status).not.toBe(401)
  })

  it('supersedes a running headless env token on explicit UI rotation without restarting the connector', async () => {
    await ipc({ op: 'setAllowlist', targets: [{ accountId: 'acc-1', agentId: 'agent-1' }] })
    const envToken = 'headless-env-token-abcdef123456'
    const kill = vi.fn()
    mocks.startTunnel.mockResolvedValueOnce({
      publicUrl: 'https://headless-fixture.trycloudflare.com',
      proc: { kill, once: vi.fn(), exitCode: null }
    })

    const started = await maybeStartDispatchConnectorFromEnv({
      BOTARK_DISPATCH_AUTOSTART: '1',
      BOTARK_DISPATCH_PERSISTENT: '1',
      BOTARK_DISPATCH_TOKEN: envToken
    })
    expect(started?.runtime.running).toBe(true)
    expect(started?.token).toBeUndefined()
    expect(started?.config.hasToken).toBe(true)
    expect((await ipc({ op: 'revealToken' })).token).toBeUndefined()
    const mcpUrl = started!.runtime.mcpUrl!

    const envAuthBefore = await fetch(mcpUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${envToken}` },
      body: '{}'
    })
    expect(envAuthBefore.status).not.toBe(401)

    const rotated = await ipc({ op: 'rotateToken' })
    expect(rotated.runtime.running).toBe(true)
    expect(rotated.runtime.mcpUrl).toBe(mcpUrl)
    expect(rotated.runtime.expiresAt).toBeUndefined()
    expect(rotated.runtime.error).toBeUndefined()
    expect(rotated.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(rotated.token).not.toBe(envToken)

    const newTokenRes = await fetch(mcpUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${rotated.token}` },
      body: '{}'
    })
    expect(newTokenRes.status).not.toBe(401)

    const oldEnvTokenRes = await fetch(mcpUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${envToken}` },
      body: '{}'
    })
    expect(oldEnvTokenRes.status).toBe(401)

    expect((await ipc({ op: 'revealToken' })).token).toBe(rotated.token)
    const state = await ipc({ op: 'getState' })
    expect(state.runtime.running).toBe(true)
    expect(state.config.hasToken).toBe(true)
    expect((await ipc({ op: 'start' })).token).toBe(rotated.token)
    expect(mocks.startTunnel).not.toHaveBeenCalled()

    await ipc({ op: 'stop' })
    const restarted = await maybeStartDispatchConnectorFromEnv({
      BOTARK_DISPATCH_AUTOSTART: '1',
      BOTARK_DISPATCH_TUNNEL: '1',
      BOTARK_DISPATCH_TOKEN_SHA256: hashDispatchToken(envToken)
    })
    expect(restarted?.runtime.mcpUrl).toBe('https://headless-fixture.trycloudflare.com/mcp')
    expect(mocks.startTunnel).toHaveBeenCalledTimes(1)

    const tunnelRotated = await ipc({ op: 'rotateToken' })
    expect(tunnelRotated.runtime.mcpUrl).toBe('https://headless-fixture.trycloudflare.com/mcp')
    expect(tunnelRotated.token).toBeTruthy()
    expect(mocks.startTunnel).toHaveBeenCalledTimes(1)
    expect(kill).not.toHaveBeenCalled()
  })

  it('awaits pending autostart cleanup when stopDispatchConnector is called with awaitPending', async () => {
    await ipc({ op: 'setAllowlist', targets: [{ accountId: 'acc-1', agentId: 'agent-1' }] })
    const kill = vi.fn()
    let resolveTunnel!: (handle: unknown) => void
    mocks.startTunnel.mockImplementationOnce(() => new Promise((resolve) => { resolveTunnel = resolve }))

    const pending = maybeStartDispatchConnectorFromEnv({
      BOTARK_DISPATCH_AUTOSTART: '1',
      BOTARK_DISPATCH_TUNNEL: '1',
      BOTARK_DISPATCH_TOKEN_SHA256: hashDispatchToken('await-pending-token-1234567890')
    })
    await vi.waitFor(() => expect(mocks.startTunnel).toHaveBeenCalledTimes(1))

    let stopSettled = false
    const stopping = stopDispatchConnector({ awaitPending: true }).then(() => { stopSettled = true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(stopSettled).toBe(false)

    resolveTunnel({
      publicUrl: 'https://late-fixture.trycloudflare.com',
      proc: { kill, once: vi.fn(), exitCode: null }
    })
    await stopping
    await pending
    expect(stopSettled).toBe(true)
    expect(kill).toHaveBeenCalledTimes(1)
    expect((await ipc({ op: 'getState' })).runtime.running).toBe(false)
  })
})
