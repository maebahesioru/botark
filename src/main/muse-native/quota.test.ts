import { describe, expect, it, vi } from 'vitest'
import {
  decodeNextFlightPayload,
  extractActionIdCandidatesFromSource,
  extractActionIdFromSource,
  extractSubscriptionFromHtml,
  fetchSubscription,
  normalizeSubscription,
  parseSubscriptionActionBody,
  sanitizeMuseQuotaErrorText
} from './quota'

const subscription = '1:{"success":true,"subscription":{"tier":{"tierId":"free"},"usage":{"state":"ACTIVE"}}}'

function deployment(id: string, body = subscription) {
  const postIds: string[] = []
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const action = new Headers(init.headers).get('Next-Action') ?? ''
      postIds.push(action)
      return action === id ? new Response(body) : new Response('', { status: 404 })
    }
    if (url.endsWith('/settings')) return new Response(`createServerReference('${id}', 'fetchSubscriptionAction')`)
    return new Response('', { status: 404 })
  })
  return { fetch, postIds }
}

it('remembers validated quota IDs independently for accounts and deployments', async () => {
  const first = deployment('a'.repeat(40))
  const second = deployment('b'.repeat(40))
  const redeploy = deployment('c'.repeat(40))
  await fetchSubscription(first.fetch, { accountId: 'quota-a' })
  await fetchSubscription(second.fetch, { accountId: 'quota-b' })
  await fetchSubscription(redeploy.fetch, { accountId: 'quota-a', deployment: 'new' })
  first.postIds.length = 0
  second.postIds.length = 0
  redeploy.postIds.length = 0
  await fetchSubscription(first.fetch, { accountId: 'quota-a' })
  await fetchSubscription(second.fetch, { accountId: 'quota-b' })
  await fetchSubscription(redeploy.fetch, { accountId: 'quota-a', deployment: 'new' })
  expect(first.postIds).toEqual(['a'.repeat(40)])
  expect(second.postIds).toEqual(['b'.repeat(40)])
  expect(redeploy.postIds).toEqual(['c'.repeat(40)])
})

it('does not cache a discovered action that returns an invalid subscription payload', async () => {
  const invalid = deployment('d'.repeat(40), 'invalid "subscription":')
  await expect(fetchSubscription(invalid.fetch, { accountId: 'invalid' })).rejects.toMatchObject({ code: 'parse' })
  invalid.postIds.length = 0
  await expect(fetchSubscription(invalid.fetch, { accountId: 'invalid' })).rejects.toMatchObject({ code: 'parse' })
  expect(invalid.postIds[0]).not.toBe('d'.repeat(40))
})

it('discovers minified Turbopack Server Actions in nested lazy chunks and survives 403 on stale IDs', async () => {
  const liveId = 'e'.repeat(42)
  expect(
    extractActionIdFromSource(
      `(0,s.createServerReference)("${liveId}",s.callServer,void 0,s.findSourceMapURL,"fetchSubscriptionAction")`
    )
  ).toBe(liveId)

  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const action = new Headers(init.headers).get('Next-Action') ?? ''
      if (url.endsWith('/settings')) return new Response('{"error":"Forbidden"}', { status: 403 })
      if (action === liveId) return new Response(subscription)
      return new Response('{"error":"Forbidden"}', { status: 403 })
    }
    if (url === 'https://muse.ai/settings') return new Response('{"error":"Authentication required"}', { status: 401 })
    if (url === 'https://muse.ai/') {
      return new Response('<script src="/_next/static/immutable/chunks/app.1234.js"></script>')
    }
    if (url === 'https://muse.ai/_next/static/immutable/chunks/app.1234.js') {
      return new Response('const lazy = "static/immutable/chunks/settings.usage.9999.js";')
    }
    if (url === 'https://muse.ai/_next/static/immutable/chunks/settings.usage.9999.js') {
      return new Response(
        `var x=(0,e.createServerReference)("${liveId}",e.callServer,void 0,e.findSourceMapURL,"fetchSubscriptionAction");`
      )
    }
    return new Response('', { status: 404 })
  })

  const snap = await fetchSubscription(fetch, { accountId: 'turbopack-nested' })
  expect(snap.success).toBe(true)
  expect(snap.subscription?.tier.tierId).toBe('free')
})

it('extracts subscription JSON directly from escaped Next.js RSC flight HTML when actions fail', async () => {
  const escaped = JSON.stringify({
    subscription: {
      tier: { tierId: 'hatch_free', name: 'Muse Free', tierCode: 'HATCH_FREE', isPaid: false, rank: 0 },
      usage: { state: 'METERED', percentUsed: 12, resetsAt: 1794231590, quotaStatus: 'SUFFICIENT' }
    }
  }).replace(/"/g, '\\"')
  const html = `<script>self.__next_f.push([1,"5:${escaped}"])</script>`
  const extracted = extractSubscriptionFromHtml(html)
  expect(extracted?.tier.name).toBe('Muse Free')
  expect(extracted?.usage.percentUsed).toBe(12)

  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return new Response('', { status: 404 })
    if (url === 'https://muse.ai/') return new Response(html)
    return new Response('', { status: 404 })
  })
  const snap = await fetchSubscription(fetch, { accountId: 'inline-rsc' })
  expect(snap.success).toBe(true)
  expect(snap.subscription?.usage.percentUsed).toBe(12)
})

describe('Muse quota Server Action regression coverage', () => {
  it('skips misleading loose hex hashes and validates every discovered candidate with deployment headers', async () => {
    const gitSha = 'f5259d7238fb17fb6f7ed85abb70152fe781e20c'
    const wrongAction = '1'.repeat(42)
    const liveId = '7f00aa11bb22cc33dd44ee55ff6600112233aabbcc'
    const chunk = [
      `const meta="${gitSha}"; /* "fetchSubscriptionAction" */`,
      `(0,e.createServerReference)("${wrongAction}",e.callServer,void 0,e.findSourceMapURL,"fetchUsageAction");`,
      `(0,e.createServerReference)("${liveId}",e.callServer,void 0,e.findSourceMapURL,"fetchSubscriptionAction");`
    ].join('\n')
    expect(extractActionIdCandidatesFromSource(chunk)).toEqual([wrongAction, liveId, gitSha])

    const postHeaders: Array<Record<string, string>> = []
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const h = new Headers(init.headers)
        const id = h.get('Next-Action') ?? ''
        postHeaders.push(Object.fromEntries(h.entries()))
        if (id === liveId) {
          expect(h.get('x-deployment-id')).toBe('dpl_Test123')
          return new Response(subscription, { headers: { 'content-type': 'text/x-component' } })
        }
        return new Response('', { status: 404, headers: { 'x-nextjs-action-not-found': '1' } })
      }
      if (url === 'https://muse.ai/settings') return new Response('', { status: 404 })
      if (url === 'https://muse.ai/') {
        return new Response(
          '<html data-dpl-id="dpl_Test123"><script src="/_next/static/immutable/chunks/settings.js"></script></html>',
          { headers: { 'content-type': 'text/html; charset=utf-8' } }
        )
      }
      if (url.startsWith('https://muse.ai/_next/static/immutable/chunks/settings.js')) {
        return new Response(chunk)
      }
      return new Response('', { status: 404 })
    })

    const snap = await fetchSubscription(fetch, { accountId: 'deploy-rotate' })
    expect(snap.success).toBe(true)
    expect(snap.subscription?.tier.tierId).toBe('free')
    expect(postHeaders.some((h) => h['next-action'] === wrongAction)).toBe(true)
    expect(postHeaders.some((h) => h['next-action'] === liveId && h['x-deployment-id'] === 'dpl_Test123')).toBe(true)
  })

  it('does not let a 404 on /settings mask a 401 auth rejection on /', async () => {
    const chunkFetches: string[] = []
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        if (url === 'https://muse.ai/') {
          return new Response('{"error":"Authentication required"}', {
            status: 401,
            headers: { 'content-type': 'application/json' }
          })
        }
        return new Response('Not Found', { status: 404 })
      }
      if (url.includes('/_next/')) chunkFetches.push(url)
      return new Response('{"error":"Authentication required"}', { status: 401, headers: { 'content-type': 'application/json' } })
    })

    await expect(fetchSubscription(fetch, { accountId: 'auth-vs-404' })).rejects.toMatchObject({
      code: 'signed_out',
      status: 401
    })
    expect(chunkFetches).toEqual([])
  })

  it('detects the logged-out landing page without crawling public marketing chunks', async () => {
    const scripts = Array.from({ length: 60 }, (_, i) => `<script src="/_next/static/immutable/chunks/landing-${i}.js"></script>`).join('')
    const landingHtml = `<!DOCTYPE html><html><body><div aria-label="Muse landing page"></div>${scripts}</body></html>`
    let chunkRequests = 0
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        if (url === 'https://muse.ai/') {
          return new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/html' } })
        }
        return new Response('', { status: 404 })
      }
      if (url.includes('/_next/')) {
        chunkRequests++
        return new Response('')
      }
      if (url === 'https://muse.ai/settings' || url === 'https://muse.ai/aymh') {
        return new Response('{"error":"Authentication required"}', { status: 401, headers: { 'content-type': 'application/json' } })
      }
      return new Response(landingHtml, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'x-matched-path': '/oidc/logged-out' }
      })
    })

    await expect(fetchSubscription(fetch, { accountId: 'logged-out-landing' })).rejects.toMatchObject({ code: 'signed_out' })
    expect(chunkRequests).toBe(0)
  })

  it('parses hexadecimal RSC row ids and multi-chunk escaped self.__next_f payloads', () => {
    const hexBody = '0:{"a":"$@a","q":"","i":false}\na:{"success":true,"subscription":{"tier":{"tierId":"hatch_pro","name":"Muse Pro"},"usage":{"state":"METERED","percentUsed":42}}}'
    expect(parseSubscriptionActionBody(hexBody).subscription?.usage.percentUsed).toBe(42)

    const halfA = JSON.stringify('0:{"a":"$@1"}\n1:{"subscription":{"tier":{"tierId":"hatch_free","name":"Muse ')
    const halfB = JSON.stringify('Free"},"usage":{"state":"METERED","percentUsed":17}}}')
    const html = `<script>self.__next_f.push([1,${halfA}])</script><script>self.__next_f.push([1,${halfB}])</script>`
    const sub = extractSubscriptionFromHtml(html)
    expect(sub?.tier.name).toBe('Muse Free')
    expect(sub?.usage.percentUsed).toBe(17)
  })

  it('discovers lazy Settings chunks observed from the account web session', async () => {
    const lazyId = '9'.repeat(42)
    const lazyUrl = 'https://muse.ai/_next/static/immutable/chunks/lazy-settings-usage.js'
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const id = new Headers(init.headers).get('Next-Action')
        return id === lazyId ? new Response(subscription) : new Response('', { status: 404 })
      }
      if (url === 'https://muse.ai/') {
        return new Response('<html><script src="/_next/static/immutable/chunks/chat.js"></script></html>', {
          headers: { 'content-type': 'text/html' }
        })
      }
      if (url === lazyUrl) {
        return new Response(`(0,s.createServerReference)("${lazyId}",s.callServer,void 0,s.findSourceMapURL,"fetchSubscriptionAction")`)
      }
      if (url.endsWith('/settings') || url.endsWith('/aymh') || url.endsWith('/chat')) return new Response('', { status: 404 })
      return new Response('const noop = 1')
    })

    const snap = await fetchSubscription(fetch, { accountId: 'lazy-observed', extraChunkUrls: [lazyUrl] })
    expect(snap.success).toBe(true)
    expect(fetch.mock.calls.some(([url]) => url === lazyUrl)).toBe(true)
  })

  it('evicts a cached action ID when a redeploy retires it and rediscovers the new one', async () => {
    const oldId = 'a'.repeat(42)
    const newId = 'b'.repeat(42)
    let currentId = oldId
    const attemptedIds: string[] = []
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const id = new Headers(init.headers).get('Next-Action') ?? ''
        attemptedIds.push(id)
        return id === currentId
          ? new Response(subscription)
          : new Response('', { status: 404, headers: { 'x-nextjs-action-not-found': '1' } })
      }
      if (url === 'https://muse.ai/') {
        return new Response(`(0,e.createServerReference)("${currentId}",e.callServer,void 0,e.findSourceMapURL,"fetchSubscriptionAction")`, {
          headers: { 'content-type': 'text/html' }
        })
      }
      return new Response('', { status: 404 })
    })

    await fetchSubscription(fetch, { accountId: 'redeploy-evict' })
    attemptedIds.length = 0
    await fetchSubscription(fetch, { accountId: 'redeploy-evict' })
    expect(attemptedIds).toEqual([oldId])

    attemptedIds.length = 0
    currentId = newId
    const snap = await fetchSubscription(fetch, { accountId: 'redeploy-evict' })
    expect(snap.success).toBe(true)
    expect(attemptedIds[0]).toBe(oldId)
    expect(attemptedIds).toContain(newId)

    attemptedIds.length = 0
    await fetchSubscription(fetch, { accountId: 'redeploy-evict' })
    expect(attemptedIds).toEqual([newId])
  })

  it('classifies edge 403 challenges separately from signed-out JSON responses and redacts secrets', async () => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return new Response('{"error":"Forbidden"}', { status: 403, headers: { 'content-type': 'application/json' } })
      }
      return new Response('<html>challenge</html>', { status: 403, headers: { 'content-type': 'text/html' } })
    })
    await expect(fetchSubscription(fetch, { accountId: 'edge-challenge', rediscover: false })).rejects.toMatchObject({
      code: 'challenge',
      status: 403
    })

    const dirty = 'hatch_sess=super-secret-cookie; Bearer abc.def.ghi eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'
    const clean = sanitizeMuseQuotaErrorText(dirty)
    expect(clean).not.toContain('super-secret-cookie')
    expect(clean).not.toContain('abc.def.ghi')
    expect(clean).not.toContain('eyJhbGciOiJIUzI1NiJ9')
  })
})

describe('Muse quota resilience regressions (Issue #221)', () => {
  it('resolves React Flight $-references across split subscription/tier/usage rows and $n bigints', async () => {
    const flightBody = [
      '0:{"a":"$@1","q":"","i":false}',
      '1:{"success":true,"subscription":"$2"}',
      '2:{"tier":"$3","usage":"$4","statusSubtitle":"Weekly limit resets on Dec 27","topupBalance":"$n160000000","topupTotal":160000000}',
      '3:{"tierId":"hatch_pro","name":"Muse Pro","tierCode":"HATCH_PRO","isPaid":true,"rank":1}',
      '4:{"state":"METERED","percentUsed":42,"resetsAt":1798233600,"quotaStatus":"SUFFICIENT"}'
    ].join('\n')

    const parsed = parseSubscriptionActionBody(flightBody)
    expect(parsed.success).toBe(true)
    expect(parsed.subscription?.tier.name).toBe('Muse Pro')
    expect(parsed.subscription?.usage.percentUsed).toBe(42)
    expect(parsed.subscription?.usage.resetsAt).toBe(1798233600)
    expect(parsed.subscription?.topupBalance).toBe(160000000)

    const liveId = 'a1'.repeat(21)
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const id = new Headers(init.headers).get('Next-Action')
        return id === liveId
          ? new Response(flightBody, { headers: { 'content-type': 'text/x-component' } })
          : new Response('', { status: 404 })
      }
      return new Response(`(0,e.createServerReference)("${liveId}",e.callServer,void 0,e.findSourceMapURL,"fetchSubscriptionAction")`, {
        headers: { 'content-type': 'text/html' }
      })
    })
    const snap = await fetchSubscription(fetch, { accountId: 'flight-refs' })
    expect(snap.success).toBe(true)
    expect(snap.subscription?.tier.name).toBe('Muse Pro')
    expect(snap.subscription?.usage.percentUsed).toBe(42)
  })

  it('decodes (self.__next_f=self.__next_f||[]).push bootstrap chunks and $-referenced inline subscriptions', () => {
    const flight = '1:{"success":true,"subscription":"$2"}\n2:{"tier":{"tierId":"hatch_free","name":"Muse Free"},"usage":{"state":"METERED","percentUsed":19}}'
    const html = `<script>(self.__next_f=self.__next_f||[]).push([0])</script><script>(self.__next_f=self.__next_f||[]).push([1,${JSON.stringify(flight)}])</script>`
    expect(decodeNextFlightPayload(html)).toContain('"subscription":"$2"')
    const sub = extractSubscriptionFromHtml(html)
    expect(sub?.tier.name).toBe('Muse Free')
    expect(sub?.usage.percentUsed).toBe(19)
  })

  it('normalizes renamed usage fields (usagePercent, remaining, unlimited, ISO/ms resetsAt, plan alias)', async () => {
    const plus = normalizeSubscription({
      plan: { id: 'hatch_plus', name: 'Muse Plus', code: 'HATCH_PLUS', paid: true },
      usage: { usagePercent: '37.4', resetAt: '2026-12-27T00:00:00.000Z' }
    })
    expect(plus?.tier.tierId).toBe('hatch_plus')
    expect(plus?.tier.tierCode).toBe('HATCH_PLUS')
    expect(plus?.tier.isPaid).toBe(true)
    expect(plus?.usage.state).toBe('METERED')
    expect(plus?.usage.percentUsed).toBe(37)
    expect(plus?.usage.resetsAt).toBe(Math.floor(Date.parse('2026-12-27T00:00:00.000Z') / 1000))

    const unlimited = normalizeSubscription({ tier: { name: 'Muse Pro' }, usage: { unlimited: true } })
    expect(unlimited?.usage.state).toBe('UNLIMITED')

    const remaining = normalizeSubscription({ tier: { name: 'Muse Free' }, usage: { remaining: 25, resetsAt: 1798233600000 } })
    expect(remaining?.usage.state).toBe('METERED')
    expect(remaining?.usage.percentUsed).toBe(75)
    expect(remaining?.usage.resetsAt).toBe(1798233600)

    const liveId = 'b2'.repeat(21)
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const id = new Headers(init.headers).get('Next-Action')
        return id === liveId
          ? new Response('1:{"success":true,"subscription":{"usage":{"usagePercent":37}}}', {
              headers: { 'content-type': 'text/x-component' }
            })
          : new Response('', { status: 404 })
      }
      return new Response(`(0,e.createServerReference)("${liveId}",e.callServer,void 0,e.findSourceMapURL,"fetchSubscriptionAction")`)
    })
    const snap = await fetchSubscription(fetch, { accountId: 'renamed-usage' })
    expect(snap.success).toBe(true)
    expect(snap.subscription?.usage.percentUsed).toBe(37)
  })

  it('discovers $ACTION_ID_ references, shorter non-40-hex action IDs, and broader quota action names', () => {
    const actionId = '7f00aa11bb22cc33dd44ee55ff6600112233aabbcc'
    expect(extractActionIdCandidatesFromSource(`["$F0","$ACTION_ID_${actionId}"]`)).toContain(actionId)

    const shortId = '7f00aa11bb22cc33dd44ee55ff66001122'
    expect(
      extractActionIdCandidatesFromSource(
        `(0,e.createServerReference)("${shortId}",e.callServer,void 0,e.findSourceMapURL,"getAccountUsageAction")`
      )
    ).toContain(shortId)

    const longHex = 'f'.repeat(72)
    expect(extractActionIdCandidatesFromSource(`/* "fetchSubscriptionAction" */ "${longHex}"`)).not.toContain('f'.repeat(64))
  })

  it('discovers quota actions when Muse moves Settings Usage to /settings/usage with renamed action', async () => {
    const liveId = 'c3'.repeat(21)
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const id = new Headers(init.headers).get('Next-Action')
        return id === liveId ? new Response(subscription) : new Response('', { status: 404 })
      }
      if (url === 'https://muse.ai/') {
        return new Response('<html data-dpl-id="dpl_Moved"><body>app shell</body></html>', { headers: { 'content-type': 'text/html' } })
      }
      if (url === 'https://muse.ai/settings/usage') {
        return new Response('<html><script src="/_next/static/immutable/chunks/usage-page.js"></script></html>', {
          headers: { 'content-type': 'text/html' }
        })
      }
      if (url.startsWith('https://muse.ai/_next/static/immutable/chunks/usage-page.js')) {
        return new Response(`(0,s.createServerReference)("${liveId}",s.callServer,void 0,s.findSourceMapURL,"getAccountUsageAction")`)
      }
      return new Response('', { status: 404 })
    })

    const snap = await fetchSubscription(fetch, { accountId: 'moved-settings-usage' })
    expect(snap.success).toBe(true)
    expect(snap.subscription?.tier.tierId).toBe('free')
  })

  it('expands Webpack dynamic chunk maps during discovery', async () => {
    const liveId = 'd4'.repeat(21)
    const fetchedUrls: string[] = []
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const id = new Headers(init.headers).get('Next-Action')
        return id === liveId ? new Response(subscription) : new Response('', { status: 404 })
      }
      fetchedUrls.push(url)
      if (url === 'https://muse.ai/') {
        return new Response('<html><script src="/_next/static/chunks/webpack.js"></script></html>', {
          headers: { 'content-type': 'text/html' }
        })
      }
      if (url.startsWith('https://muse.ai/_next/static/chunks/webpack.js')) {
        return new Response('e.u=e=>"static/chunks/"+e+"."+{901:"a1b2c3d4"}[e]+".js"; e.e(901);')
      }
      if (url.startsWith('https://muse.ai/_next/static/chunks/901.a1b2c3d4.js')) {
        return new Response(`(0,s.createServerReference)("${liveId}",s.callServer,void 0,s.findSourceMapURL,"fetchSubscriptionAction")`)
      }
      return new Response('', { status: 404 })
    })

    const snap = await fetchSubscription(fetch, { accountId: 'webpack-chunk-map' })
    expect(snap.success).toBe(true)
    expect(fetchedUrls.some((u) => u.startsWith('https://muse.ai/_next/static/chunks/901.a1b2c3d4.js'))).toBe(true)
  })

  it('classifies a 200 logged-out landing response on POST as signed_out rather than action_not_found', async () => {
    const fetch = vi.fn(async () =>
      new Response('<!DOCTYPE html><html><body><div aria-label="Muse landing page"></div></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', 'x-matched-path': '/oidc/logged-out' }
      })
    )
    await expect(fetchSubscription(fetch, { accountId: 'post-logged-out', rediscover: false })).rejects.toMatchObject({
      code: 'signed_out'
    })
  })

  it('forwards caller AbortSignal to Server Action POSTs and REST fallback requests', async () => {
    const controller = new AbortController()
    let postSawSignal = false
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        postSawSignal = Boolean(init?.signal)
        controller.abort()
        init?.signal?.throwIfAborted()
      }
      return new Response('', { status: 404 })
    })
    await expect(fetchSubscription(fetch, { accountId: 'abort-signal', signal: controller.signal })).rejects.toThrow()
    expect(postSawSignal).toBe(true)
  })
})

describe('Muse quota PR #225 review regressions', () => {
  it('orders used/limit before remaining and disambiguates bare remaining ratios vs token counts', () => {
    const tokenCounts = normalizeSubscription({
      tier: { tierId: 'pro' },
      usage: { used: 120000000, limit: 160000000, remaining: 40000000 }
    })
    expect(tokenCounts?.usage.percentUsed).toBe(75)
    expect(tokenCounts?.usage.state).toBe('METERED')

    const fromLimitRemaining = normalizeSubscription({
      tier: { tierId: 'pro' },
      usage: { limit: 160000000, remaining: 40000000 }
    })
    expect(fromLimitRemaining?.usage.percentUsed).toBe(75)
    expect(fromLimitRemaining?.usage.state).toBe('METERED')

    const fractionalRemaining = normalizeSubscription({
      tier: { tierId: 'pro' },
      usage: { remaining: 0.25 }
    })
    expect(fractionalRemaining?.usage.percentUsed).toBe(75)
    expect(fractionalRemaining?.usage.state).toBe('METERED')

    const rawTokensOnly = normalizeSubscription({
      tier: { tierId: 'pro' },
      usage: { remaining: 5000000 }
    })
    expect(rawTokensOnly?.usage.state).toBe('UNKNOWN')
    expect(rawTokensOnly?.usage.percentUsed).toBe(0)

    expect(
      normalizeSubscription({ tier: { tierId: 'pro' }, usage: { percentUsed: 10, used: 120, limit: 160 } })?.usage.percentUsed
    ).toBe(10)
    expect(
      normalizeSubscription({ tier: { tierId: 'pro' }, usage: { remainingPercent: 20, remainingRatio: 0.5 } })?.usage.percentUsed
    ).toBe(80)
    expect(normalizeSubscription({ tier: { tierId: 'pro' }, usage: { remainingRatio: 0.25 } })?.usage.percentUsed).toBe(75)
  })

  it('does not stop page or chunk discovery early on non-canonical getSubscriptionStatusAction matches', async () => {
    const statusOnlyId = '5'.repeat(42)
    const liveId = 'e7'.repeat(21)
    const requested: string[] = []
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const id = new Headers(init.headers).get('Next-Action')
        return id === liveId ? new Response(subscription) : new Response('', { status: 404 })
      }
      requested.push(url)
      if (url === 'https://muse.ai/settings') {
        return new Response(
          `<html><script>(0,e.createServerReference)("${statusOnlyId}",e.callServer,void 0,e.findSourceMapURL,"getSubscriptionStatusAction")</script><script src="/_next/static/immutable/chunks/settings-shell.js"></script></html>`,
          { headers: { 'content-type': 'text/html' } }
        )
      }
      if (url === 'https://muse.ai/') {
        return new Response('<html><body>app shell</body></html>', { headers: { 'content-type': 'text/html' } })
      }
      if (url === 'https://muse.ai/settings/usage') {
        return new Response('<html><script src="/_next/static/immutable/chunks/settings-usage.js"></script></html>', {
          headers: { 'content-type': 'text/html' }
        })
      }
      if (url === 'https://muse.ai/_next/static/immutable/chunks/settings-shell.js') {
        return new Response(
          `const lazy = "static/immutable/chunks/settings-usage.js"; (0,e.createServerReference)("${statusOnlyId}",e.callServer,void 0,e.findSourceMapURL,"getSubscriptionStatusAction");`
        )
      }
      if (url === 'https://muse.ai/_next/static/immutable/chunks/settings-usage.js') {
        return new Response(
          `(0,s.createServerReference)("${liveId}",s.callServer,void 0,s.findSourceMapURL,"fetchSubscriptionAction")`
        )
      }
      return new Response('', { status: 404 })
    })

    const snap = await fetchSubscription(fetch, { accountId: 'noncanonical-early-stop' })
    expect(snap.success).toBe(true)
    expect(snap.subscription?.tier.tierId).toBe('free')
    expect(requested).toContain('https://muse.ai/_next/static/immutable/chunks/settings-usage.js')
  })

  it('probes exact createServerReference IDs from lazy chunks before loose HTML hex hashes within the probe cap', async () => {
    const liveId = 'f8'.repeat(21)
    const looseHashes = Array.from({ length: 18 }, (_, i) => (i + 1).toString(16).padStart(2, '0').repeat(20))
    const probed: string[] = []
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const id = new Headers(init.headers).get('Next-Action') ?? ''
        probed.push(id)
        return id === liveId ? new Response(subscription) : new Response('', { status: 404 })
      }
      if (url === 'https://muse.ai/') {
        const noise = looseHashes.map((hash) => `/* "fetchSubscriptionAction" -> "${hash}" */`).join('\n')
        return new Response(
          `<html>${noise}<script src="/_next/static/immutable/chunks/app.js"></script></html>`,
          { headers: { 'content-type': 'text/html' } }
        )
      }
      if (url === 'https://muse.ai/_next/static/immutable/chunks/app.js') {
        return new Response('/* settings_usage */ const lazy = "static/immutable/chunks/usage-lazy.js";')
      }
      if (url === 'https://muse.ai/_next/static/immutable/chunks/usage-lazy.js') {
        return new Response(
          `(0,s.createServerReference)("${liveId}",s.callServer,void 0,s.findSourceMapURL,"getAccountUsageAction")`
        )
      }
      return new Response('', { status: 404 })
    })

    const snap = await fetchSubscription(fetch, { accountId: 'exact-before-loose-cap' })
    expect(snap.success).toBe(true)
    const uniqueProbed = [...new Set(probed)]
    expect(uniqueProbed[1]).toBe(liveId)
    expect(uniqueProbed.length).toBeLessThanOrEqual(17)
  })

  it('normalizes non-canonical usage state/type to METERED when numeric usage is present and UNKNOWN otherwise', () => {
    expect(
      normalizeSubscription({ tier: { tierId: 'pro' }, usage: { state: 'ACTIVE', percentUsed: 42 } })?.usage.state
    ).toBe('METERED')
    expect(
      normalizeSubscription({ tier: { tierId: 'pro' }, usage: { type: 'credits', used: 30, limit: 100 } })?.usage.state
    ).toBe('METERED')
    expect(normalizeSubscription({ tier: { tierId: 'free' }, usage: { state: 'ACTIVE' } })?.usage.state).toBe('UNKNOWN')
    expect(normalizeSubscription({ tier: { tierId: 'pro' }, usage: { state: 'UNLIMITED' } })?.usage.state).toBe('UNLIMITED')
  })

  it('checks logged-out landing pages before subscription-looking payloads in postAction and RSC fallback', async () => {
    const loggedOutWithSubscriptionText = (body: string) =>
      new Response(
        `<!DOCTYPE html><html><body><div aria-label="Muse landing page"></div><script>\n${body}\n</script></body></html>`,
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'x-matched-path': '/oidc/logged-out' } }
      )
    const marketingRow = '1:{"success":true,"subscription":{"tier":{"tierId":"marketing","name":"Preview"},"usage":{"state":"METERED","percentUsed":3}}}'

    const postFetch = vi.fn(async () => loggedOutWithSubscriptionText(marketingRow))
    await expect(fetchSubscription(postFetch, { accountId: 'post-landing-precedence', rediscover: false })).rejects.toMatchObject({
      code: 'signed_out'
    })

    const rscFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return new Response('', { status: 404 })
      const headers = new Headers(init?.headers)
      if (headers.get('RSC') === '1') return loggedOutWithSubscriptionText(marketingRow)
      if (_url === 'https://muse.ai/') {
        return new Response('<html><body>app shell</body></html>', { headers: { 'content-type': 'text/html' } })
      }
      return new Response('', { status: 404 })
    })
    await expect(fetchSubscription(rscFetch, { accountId: 'rsc-landing-precedence' })).rejects.toMatchObject({
      code: 'action_not_found'
    })
  })
})
