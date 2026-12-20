import { WebSocket } from 'ws'
import { describe, expect, it, vi } from 'vitest'
import {
  applyMobileSnapshotPatch,
  diffMobileSnapshots,
  MOBILE_SYNC_DECISIONS_CAPABILITY,
  parsePairingUri,
  stripDecisionsFromMobileSnapshot,
  stripOrcaFromMobileSnapshot,
  type MobileDecisionDecideCommand,
  type MobileDecisionDecideResult,
  type MobileSyncedDecision,
  type MobileWorkspaceSnapshot,
  type MobileWorkspaceSnapshotPatch
} from '@shared/mobileSync'
import { MobileSyncServer } from './mobileSyncServer'

function makeSnapshot(): MobileWorkspaceSnapshot {
  const decisions: MobileSyncedDecision[] = [
    {
      id: 'hermes:acc_h1:req_1',
      source: 'hermes',
      botId: 'bot_h1',
      accountId: 'acc_h1',
      platformId: 'hermes',
      approvalId: 'req_1',
      title: 'Allow command: git status',
      createdAt: 100,
      status: 'pending',
      options: [
        { id: 'allow_once', label: 'Allow once', style: 'primary', decision: 'allow_once' },
        { id: 'deny', label: 'Deny', style: 'danger', decision: 'deny' }
      ]
    },
    {
      id: 'muse-sentinel:acc_m1:appr_1',
      source: 'muse-sentinel',
      botId: 'bot_m1',
      accountId: 'acc_m1',
      platformId: 'meta-muse',
      approvalId: 'appr_1',
      title: 'Share with github.com?',
      createdAt: 110,
      expiresAt: Date.now() + 60_000,
      status: 'pending',
      options: [
        { id: 'allow_always:destination_domain', label: 'Always allow this site', style: 'primary', decision: 'allow_always', scope: 'destination_domain' },
        { id: 'deny', label: 'Deny', style: 'danger', decision: 'deny' }
      ]
    },
    {
      id: 'muse-sentinel:acc_m1:appr_expired',
      source: 'muse-sentinel',
      accountId: 'acc_m1',
      platformId: 'meta-muse',
      approvalId: 'appr_expired',
      title: 'Expired request',
      createdAt: 50,
      expiresAt: Date.now() - 1_000,
      status: 'pending',
      options: [{ id: 'allow_once', label: 'Allow once', style: 'primary' }]
    }
  ]
  return {
    version: 1,
    updatedAtMs: 1,
    hostName: 'Test',
    selectedBotId: null,
    groups: [],
    bots: [
      { id: 'bot_h1', platformId: 'hermes', name: 'Hermes', groupId: 'g', activeAccountId: 'acc_h1', lastActivityAt: 1 },
      { id: 'bot_m1', platformId: 'meta-muse', name: 'Muse', groupId: 'g', activeAccountId: 'acc_m1', lastActivityAt: 1 }
    ],
    accounts: {
      acc_h1: { id: 'acc_h1', platformId: 'hermes', displayName: 'Hermes', handle: 'h', status: 'attention' },
      acc_m1: { id: 'acc_m1', platformId: 'meta-muse', displayName: 'Muse', handle: 'm', status: 'attention' }
    },
    messages: {},
    approvals: {
      acc_h1: [
        {
          id: 'req_1',
          status: 'pending',
          title: 'Allow command: git status',
          decisionOptions: ['allow_once', 'deny'],
          createdAt: 100
        }
      ],
      acc_m1: [
        {
          id: 'appr_1',
          status: 'pending',
          title: 'Share with github.com?',
          decisionOptions: ['allow_always', 'deny'],
          hasExplicitTitle: true,
          decisionOptionDetails: [{ kind: 'allow_always', scope: 'destination_domain' }, { kind: 'deny' }]
        }
      ]
    },
    rooms: [],
    decisions
  }
}

async function pairDevice(server: MobileSyncServer, caps?: string) {
  if (!server.getState().running) await server.start()
  const { port, pairUri } = server.getState()
  const base = `http://127.0.0.1:${port}`
  const token = parsePairingUri(pairUri!)!.token
  const response = await fetch(`${base}/api/mobile/v1/pair${caps ? `?caps=${caps}` : ''}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pairToken: token, deviceName: 'Phone', deviceModel: 'iPhone' })
  })
  expect(response.status).toBe(200)
  const body = await response.json() as {
    deviceId: string
    deviceToken: string
    snapshot: MobileWorkspaceSnapshot
    capabilities?: string[]
  }
  return { base, ...body }
}

describe('decisions-v1 capability gating & snapshot stripping', () => {
  it('serves decisions and option metadata only to decisions-v1 clients while keeping legacy payloads byte-identical', async () => {
    const server = new MobileSyncServer({ defaultPort: 0 })
    const sockets: WebSocket[] = []
    try {
      await server.start()
      server.updateSnapshot(makeSnapshot(), true, { epoch: 'ep1', revision: 1 })

      const legacy = await pairDevice(server, 'orca-platform-v1,room-create-v1')
      expect(legacy.capabilities).toEqual(['room-create-v1'])
      expect('decisions' in legacy.snapshot).toBe(false)
      expect(legacy.snapshot.approvals['acc_m1']?.[0]).toEqual({
        id: 'appr_1',
        status: 'pending',
        title: 'Share with github.com?',
        decisionOptions: ['allow_always', 'deny']
      })
      expect(JSON.stringify(Object.keys(legacy.snapshot.approvals['acc_m1']![0]))).toBe(
        JSON.stringify(['id', 'status', 'title', 'decisionOptions'])
      )

      const capable = await pairDevice(server, 'orca-platform-v1,room-create-v1,decisions-v1')
      expect(capable.capabilities).toEqual(['room-create-v1', 'decisions-v1'])
      expect(capable.snapshot.decisions).toHaveLength(3)
      expect(capable.snapshot.approvals['acc_m1']?.[0]?.decisionOptionDetails).toEqual([
        { kind: 'allow_always', scope: 'destination_domain' },
        { kind: 'deny' }
      ])

      // Live approvals events strip enriched metadata for legacy sockets only.
      const frames: Record<'legacy' | 'capable', Array<Record<string, unknown>>> = { legacy: [], capable: [] }
      const openWs = (token: string, caps: string, bucket: 'legacy' | 'capable') =>
        new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(`ws://127.0.0.1:${server.getState().port}/api/mobile/v1/ws?token=${token}&caps=${caps}`)
          sockets.push(ws)
          ws.once('error', reject)
          ws.on('message', (raw) => {
            const env = JSON.parse(String(raw)) as Record<string, unknown>
            frames[bucket].push(env)
            if (env['type'] === 'snapshot') resolve()
          })
        })
      await Promise.all([
        openWs(legacy.deviceToken, 'orca-platform-v1,room-create-v1', 'legacy'),
        openWs(capable.deviceToken, 'orca-platform-v1,room-create-v1,decisions-v1', 'capable')
      ])

      server.broadcastLiveEvent({
        type: 'approvals',
        accountId: 'acc_m1',
        pending: makeSnapshot().approvals['acc_m1']!
      })
      server.broadcastLiveEvent({ type: 'decisions', decisions: makeSnapshot().decisions! })
      await vi.waitFor(() => {
        expect(frames.capable.some((f) => f['type'] === 'decisions')).toBe(true)
        expect(frames.legacy.some((f) => f['type'] === 'approvals')).toBe(true)
      })
      expect(frames.legacy.some((f) => f['type'] === 'decisions')).toBe(false)
      const legacyApprovalFrame = frames.legacy.find((f) => f['type'] === 'approvals') as { pending: Array<Record<string, unknown>> }
      expect('decisionOptionDetails' in legacyApprovalFrame.pending[0]!).toBe(false)
      const capableApprovalFrame = frames.capable.find((f) => f['type'] === 'approvals') as { pending: Array<Record<string, unknown>> }
      expect(capableApprovalFrame.pending[0]?.['decisionOptionDetails']).toBeTruthy()

      // Patches strip decisions for legacy patch clients while preserving revision continuity.
      const base = makeSnapshot()
      const next = { ...base, decisions: base.decisions!.slice(0, 1), updatedAtMs: 2 }
      const patch = diffMobileSnapshots(base, next, 'ep1', 1, 2)!
      expect(patch.decisions).toHaveLength(1)
      expect(stripDecisionsFromMobileSnapshot(base).decisions).toBeUndefined()
      expect(stripOrcaFromMobileSnapshot(base).decisions).toHaveLength(3)
      const applied = applyMobileSnapshotPatch(base, patch)
      expect(applied.decisions).toHaveLength(1)
      expect(MOBILE_SYNC_DECISIONS_CAPABILITY).toBe('decisions-v1')
    } finally {
      for (const ws of sockets) ws.terminate()
      await server.stop()
    }
  })

  it('strips Orca decisions alongside Orca approvals for legacy platform clients', () => {
    const snap = makeSnapshot()
    snap.accounts['acc_o1'] = { id: 'acc_o1', platformId: 'orca', displayName: 'Orca', handle: 'o', status: 'attention' }
    snap.decisions = [
      ...snap.decisions!,
      {
        id: 'orca:acc_o1:req_o',
        source: 'muse-sentinel',
        accountId: 'acc_o1',
        platformId: 'orca',
        title: 'Orca confirm',
        createdAt: 1,
        status: 'pending',
        options: []
      }
    ]
    const stripped = stripOrcaFromMobileSnapshot(snap)
    expect(stripped.decisions?.map((d) => d.id)).not.toContain('orca:acc_o1:req_o')
    expect(stripped.decisions).toHaveLength(3)
  })
})

describe('decisions-v1 authenticated idempotent decide endpoint', () => {
  it('validates options, resolves idempotently per device, broadcasts resolution, and returns structured errors', async () => {
    const commands: MobileDecisionDecideCommand[] = []
    const server = new MobileSyncServer({
      defaultPort: 0,
      onDecideDecision: async (command) => {
        commands.push(command)
        return { ok: true, decisionId: command.decisionId, optionId: command.optionId, status: 'resolved' }
      }
    })
    const sockets: WebSocket[] = []
    try {
      await server.start()
      server.updateSnapshot(makeSnapshot(), true, { epoch: 'ep2', revision: 1 })
      const ios = await pairDevice(server, 'orca-platform-v1,decisions-v1')
      const android = await pairDevice(server, 'orca-platform-v1,decisions-v1')

      const post = (token: string | undefined, decisionId: string, body: unknown) =>
        fetch(`${ios.base}/api/mobile/v1/decisions/${encodeURIComponent(decisionId)}/decide`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {})
          },
          body: JSON.stringify(body)
        })

      // Unauthenticated is rejected.
      expect((await post(undefined, 'hermes:acc_h1:req_1', { optionId: 'allow_once' })).status).toBe(401)

      // Unknown decision -> 404 unknown_decision.
      const missing = await post(ios.deviceToken, 'hermes:acc_h1:missing', { optionId: 'allow_once' })
      expect(missing.status).toBe(404)
      expect(await missing.json()).toMatchObject({ ok: false, code: 'unknown_decision' })

      // Invalid option -> 400 invalid_option.
      const badOption = await post(ios.deviceToken, 'hermes:acc_h1:req_1', { optionId: 'allow_always' })
      expect(badOption.status).toBe(400)
      expect(await badOption.json()).toMatchObject({ ok: false, code: 'invalid_option' })

      // Expired decision -> 410 decision_expired.
      const expired = await post(ios.deviceToken, 'muse-sentinel:acc_m1:appr_expired', { optionId: 'allow_once' })
      expect(expired.status).toBe(410)
      expect(await expired.json()).toMatchObject({ ok: false, code: 'decision_expired' })

      // Observe resolution broadcast on the second device.
      const decisionFrames: MobileSyncedDecision[][] = []
      const ws = new WebSocket(`ws://127.0.0.1:${server.getState().port}/api/mobile/v1/ws?token=${android.deviceToken}&caps=orca-platform-v1,decisions-v1`)
      sockets.push(ws)
      await new Promise<void>((resolve, reject) => {
        ws.once('error', reject)
        ws.on('message', (raw) => {
          const env = JSON.parse(String(raw)) as { type: string; decisions?: MobileSyncedDecision[] }
          if (env.type === 'snapshot') resolve()
          if (env.type === 'decisions' && env.decisions) decisionFrames.push(env.decisions)
        })
      })

      // Valid scoped Sentinel decision with idempotency key.
      const decideBody = { optionId: 'allow_always:destination_domain', clientRequestId: 'ios_decide_1' }
      const first = await post(ios.deviceToken, 'muse-sentinel:acc_m1:appr_1', decideBody)
      expect(first.status).toBe(200)
      expect(await first.json()).toEqual({
        ok: true,
        decisionId: 'muse-sentinel:acc_m1:appr_1',
        optionId: 'allow_always:destination_domain',
        status: 'resolved'
      })
      expect(commands).toHaveLength(1)
      expect(commands[0]).toMatchObject({
        deviceId: ios.deviceId,
        decisionId: 'muse-sentinel:acc_m1:appr_1',
        accountId: 'acc_m1',
        approvalId: 'appr_1',
        platformId: 'meta-muse',
        optionId: 'allow_always:destination_domain',
        clientRequestId: 'ios_decide_1'
      })

      await vi.waitFor(() => expect(decisionFrames.length).toBeGreaterThan(0))
      expect(decisionFrames.at(-1)?.find((d) => d.id === 'muse-sentinel:acc_m1:appr_1')).toMatchObject({
        status: 'resolved',
        resolvedOptionId: 'allow_always:destination_domain'
      })

      // Same device + same request ID replays cached success without dispatching twice.
      const retry = await post(ios.deviceToken, 'muse-sentinel:acc_m1:appr_1', decideBody)
      expect(retry.status).toBe(200)
      expect(commands).toHaveLength(1)

      // Same device + request ID with different option -> 409 duplicate_request.
      const conflict = await post(ios.deviceToken, 'muse-sentinel:acc_m1:appr_1', {
        optionId: 'deny',
        clientRequestId: 'ios_decide_1'
      })
      expect(conflict.status).toBe(409)
      expect(await conflict.json()).toMatchObject({ ok: false, code: 'duplicate_request' })

      // Second device trying a different option on the now-resolved decision -> 409 already_resolved.
      const secondDevice = await post(android.deviceToken, 'muse-sentinel:acc_m1:appr_1', {
        optionId: 'deny',
        clientRequestId: 'and_decide_1'
      })
      expect(secondDevice.status).toBe(409)
      expect(await secondDevice.json()).toMatchObject({ ok: false, code: 'already_resolved' })

      // Second device retrying the same option gets idempotent success without re-dispatch.
      const sameOption = await post(android.deviceToken, 'muse-sentinel:acc_m1:appr_1', {
        optionId: 'allow_always:destination_domain',
        clientRequestId: 'and_decide_2'
      })
      expect(sameOption.status).toBe(200)
      expect(await sameOption.json()).toMatchObject({ ok: true, alreadyResolved: true })
      expect(commands).toHaveLength(1)

      // Once the next snapshot removes the resolved approval, a late retry still reports already_resolved.
      const cleared = makeSnapshot()
      cleared.approvals = {}
      cleared.decisions = []
      server.updateSnapshot(cleared, true, { epoch: 'ep2', revision: 2 })
      const afterClear = await post(ios.deviceToken, 'hermes:acc_h1:req_1', {
        optionId: 'allow_once',
        clientRequestId: 'ios_decide_late'
      })
      expect(afterClear.status).toBe(409)
      expect(await afterClear.json()).toMatchObject({ ok: false, code: 'already_resolved' })
    } finally {
      for (const ws of sockets) ws.terminate()
      await server.stop()
    }
  })

  it('accepts optionId on the legacy approvals route and coalesces concurrent retries', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const calls: MobileDecisionDecideCommand[] = []
    const server = new MobileSyncServer({
      defaultPort: 0,
      onDecideDecision: async (cmd): Promise<MobileDecisionDecideResult> => {
        calls.push(cmd)
        await gate
        return { ok: true, decisionId: cmd.decisionId, optionId: cmd.optionId, status: 'resolved' }
      }
    })
    try {
      await server.start()
      server.updateSnapshot(makeSnapshot(), true, { epoch: 'ep3', revision: 1 })
      const device = await pairDevice(server, 'orca-platform-v1,decisions-v1')
      const url = `${device.base}/api/mobile/v1/approvals/acc_h1/req_1`
      const send = () =>
        fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${device.deviceToken}` },
          body: JSON.stringify({ optionId: 'allow_once', clientRequestId: 'concurrent_1' })
        })
      const pendingPair = Promise.all([send(), send()])
      await vi.waitFor(() => expect(calls).toHaveLength(1))
      release()
      const [a, b] = await pendingPair
      expect(a.status).toBe(200)
      expect(b.status).toBe(200)
      expect(calls).toHaveLength(1)
      expect(calls[0]).toMatchObject({ accountId: 'acc_h1', approvalId: 'req_1', optionId: 'allow_once' })

      // Legacy body without optionId still uses fire-and-forget onCommand.
      let legacyCommand: unknown
      const legacyOnly = new MobileSyncServer({ defaultPort: 0, onCommand: (cmd) => { legacyCommand = cmd } })
      try {
        const legacyDevice = await pairDevice(legacyOnly)
        const res = await fetch(`${legacyDevice.base}/api/mobile/v1/approvals/acc_h1/req_1`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${legacyDevice.deviceToken}` },
          body: JSON.stringify({ platformId: 'hermes', decision: 'allow_once' })
        })
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ ok: true })
        expect(legacyCommand).toEqual({
          kind: 'decideApproval',
          accountId: 'acc_h1',
          platformId: 'hermes',
          approvalId: 'req_1',
          decision: 'allow_once'
        })
      } finally {
        await legacyOnly.stop()
      }
    } finally {
      await server.stop()
    }
  })

  it('coalesces concurrent two-device submissions per decision and rejects conflicting options immediately with 409', async () => {
    const gates: Array<() => void> = []
    const calls: MobileDecisionDecideCommand[] = []
    const server = new MobileSyncServer({
      defaultPort: 0,
      onDecideDecision: (cmd) =>
        new Promise<MobileDecisionDecideResult>((resolve) => {
          calls.push(cmd)
          gates.push(() => resolve({ ok: true, decisionId: cmd.decisionId, optionId: cmd.optionId, status: 'resolved' }))
        })
    })
    try {
      await server.start()
      server.updateSnapshot(makeSnapshot(), true, { epoch: 'ep-inflight', revision: 1 })
      const ios = await pairDevice(server, 'orca-platform-v1,decisions-v1')
      const android = await pairDevice(server, 'orca-platform-v1,decisions-v1')

      let expectedCalls = 0
      for (const [decisionId, optionId] of [
        ['hermes:acc_h1:req_1', 'allow_once'],
        ['muse-sentinel:acc_m1:appr_1', 'allow_always:destination_domain']
      ] as const) {
        const post = (token: string, option: string, reqId: string) =>
          fetch(`${ios.base}/api/mobile/v1/decisions/${encodeURIComponent(decisionId)}/decide`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ optionId: option, clientRequestId: reqId })
          })

        const slug = decisionId.replace(/[^A-Za-z0-9_-]/g, '_')
        const first = post(ios.deviceToken, optionId, `ios_${slug}_1`)
        await vi.waitFor(() => expect(calls.length).toBe(expectedCalls + 1))
        expectedCalls = calls.length

        // Conflicting option from another device while in flight must fail fast with 409.
        const conflicting = await post(android.deviceToken, 'deny', `and_${slug}_conflict`)
        expect(conflicting.status).toBe(409)

        // Same option from another device with a different requestId coalesces onto the in-flight dispatch.
        const secondSame = post(android.deviceToken, optionId, `and_${slug}_same`)
        const settled = await Promise.race([
          secondSame.then(() => 'settled'),
          new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 40))
        ])
        expect(settled).toBe('pending')
        expect(calls).toHaveLength(expectedCalls)

        while (gates.length > 0) gates.shift()!()
        const [resA, resB] = await Promise.all([first, secondSame])
        expect(resA.status).toBe(200)
        expect(resB.status).toBe(200)
        expect(calls).toHaveLength(expectedCalls)
      }
    } finally {
      await server.stop()
    }
  })

  it('delivers empty decisions clearing frames to decisions-v1 clients without orca-platform-v1', async () => {
    const server = new MobileSyncServer({ defaultPort: 0 })
    const sockets: WebSocket[] = []
    try {
      await server.start()
      server.updateSnapshot(makeSnapshot(), true, { epoch: 'ep-empty', revision: 1 })
      const device = await pairDevice(server, 'decisions-v1')
      const ws = new WebSocket(
        `ws://127.0.0.1:${server.getState().port}/api/mobile/v1/ws?token=${device.deviceToken}&caps=decisions-v1`
      )
      sockets.push(ws)
      const frames: Array<{ type: string; decisions?: MobileSyncedDecision[] }> = []
      ws.on('message', (raw) => frames.push(JSON.parse(String(raw))))
      await vi.waitFor(() => expect(frames.some((f) => f.type === 'snapshot')).toBe(true))

      server.broadcastLiveEvent({ type: 'decisions', decisions: [] })
      await vi.waitFor(() => expect(frames.some((f) => f.type === 'decisions')).toBe(true))
      expect(frames.find((f) => f.type === 'decisions')?.decisions).toEqual([])
    } finally {
      for (const ws of sockets) ws.terminate()
      await server.stop()
    }
  })

  it('upgrades a connected socket to decisions-v1 via hello and strips decisions from legacy patches', async () => {
    const server = new MobileSyncServer({ defaultPort: 0 })
    const sockets: WebSocket[] = []
    try {
      await server.start()
      server.updateSnapshot(makeSnapshot(), true, { epoch: 'ep4', revision: 1 })
      const device = await pairDevice(server, 'orca-platform-v1,snapshot-patch-v1')
      const ws = new WebSocket(
        `ws://127.0.0.1:${server.getState().port}/api/mobile/v1/ws?token=${device.deviceToken}&caps=orca-platform-v1,snapshot-patch-v1`
      )
      sockets.push(ws)
      const frames: Array<{ type: string; snapshot?: MobileWorkspaceSnapshot; patch?: MobileWorkspaceSnapshotPatch; capabilities?: string[] }> = []
      ws.on('message', (raw) => frames.push(JSON.parse(String(raw))))
      await vi.waitFor(() => expect(frames).toHaveLength(1))
      expect(frames[0]?.snapshot?.decisions).toBeUndefined()

      ws.send(JSON.stringify({ type: 'hello', capabilities: ['decisions-v1'] }))
      await vi.waitFor(() => expect(frames).toHaveLength(2))
      expect(frames[1]?.snapshot?.decisions).toHaveLength(3)
      expect(frames[1]?.capabilities).toEqual(['decisions-v1'])
    } finally {
      for (const ws of sockets) ws.terminate()
      await server.stop()
    }
  })
})
