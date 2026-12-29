import { describe, it, expect, vi } from 'vitest'
import { makeApi, toShelfError, messageOf, startTimeoutMs, type RestOptions, START_TIMEOUT_MARGIN_SECONDS, START_WAIT_UNKNOWN_MESSAGE } from '../src/api'

describe('toShelfError', () => {
  it('extracts a shelf-core error envelope', () => {
    const raw = { error: { code: 'not_found', message: 'gone', retryable: false }, status: 404 }
    const e = toShelfError(raw)
    expect(e.code).toBe('not_found')
    expect(e.message).toBe('gone')
    expect(e.retryable).toBe(false)
    expect(e.status).toBe(404)
  })

  it('falls back to backend_unreachable for a plain Error', () => {
    const e = toShelfError(new Error('network'))
    expect(e.code).toBe('backend_unreachable')
    expect(e.message).toBe('network')
    expect(e.retryable).toBe(true)
  })

  it('handles null/undefined', () => {
    const e = toShelfError(null)
    expect(e.code).toBe('backend_unreachable')
    expect(e.retryable).toBe(true)
  })

  it('preserves detail from the error envelope', () => {
    const raw = { error: { code: 'not_waiting', message: 'idle', retryable: false, detail: { status: 'idle' } } }
    const e = toShelfError(raw)
    expect(e.detail).toEqual({ status: 'idle' })
  })
})

describe('messageOf', () => {
  it('extracts error.message from an envelope', () => {
    expect(messageOf({ error: { message: 'nope' } })).toBe('nope')
  })

  it('extracts .message from a plain error', () => {
    expect(messageOf(new Error('boom'))).toBe('boom')
  })

  it('stringifies other values', () => {
    expect(messageOf(42)).toBe('42')
  })
})

describe('makeApi', () => {
  function mockRest() {
    const calls: Array<{ path: string; method: string; body: unknown }> = []
    const rest = vi.fn((path: string, opts?: { method?: string; body?: unknown }) => {
      calls.push({ path, method: opts?.method || 'GET', body: opts?.body })
      return Promise.resolve({})
    })
    return { rest, calls }
  }

  it('shelf calls GET /shelf', async () => {
    const { rest, calls } = mockRest()
    const api = makeApi(rest)
    await api.shelf(null)
    expect(calls[0]).toEqual({ path: '/shelf', method: 'GET', body: undefined })
  })

  it('shelf with since appends a query parameter', async () => {
    const { rest, calls } = mockRest()
    const api = makeApi(rest)
    await api.shelf(5)
    expect(calls[0].path).toBe('/shelf?since=5')
  })

  it('ask sends POST with body', async () => {
    const { rest, calls } = mockRest()
    const api = makeApi(rest)
    await api.ask('test-session', { message: 'hello', conductor_id: 'c1' })
    expect(calls[0]).toEqual({
      path: '/sessions/test-session/ask',
      method: 'POST',
      body: { message: 'hello', conductor_id: 'c1' },
    })
  })

  it('answer sends POST with body', async () => {
    const { rest, calls } = mockRest()
    const api = makeApi(rest)
    await api.answer('t1', { answer: 'y', expect_status: 'waiting_user_answer', prompt_token: 'tok' })
    expect(calls[0]).toEqual({
      path: '/terminals/t1/answer',
      method: 'POST',
      body: { answer: 'y', expect_status: 'waiting_user_answer', prompt_token: 'tok' },
    })
  })

  /** A rest whose start-timeout lookup answers `lookup()`; every other call answers {}. */
  function startRest(lookup: () => Promise<unknown>) {
    const seen: Array<{ path: string; o?: RestOptions }> = []
    const rest = vi.fn((path: string, o?: RestOptions) => {
      seen.push({ path, o })
      if (path.includes('/start-timeout')) return lookup()
      return Promise.resolve({})
    })
    return { rest, seen, starts: () => seen.filter(c => c.path === '/sessions') }
  }

  it("start asks the profile's Start wait with the dialog's key, then sends POST /sessions", async () => {
    const { rest, seen } = startRest(() => Promise.resolve({ start_timeout_seconds: 445 }))
    const api = makeApi(rest)
    await api.start({ idempotency_key: 'k e/y', agent_profile: 'my dev', working_directory: '/tmp' })
    expect(seen.map(c => `${c.o?.method || 'GET'} ${c.path}`)).toEqual([
      'GET /profiles/my%20dev/start-timeout?idempotency_key=k%20e%2Fy',
      'POST /sessions',
    ])
  })

  it('start waits longer than the backend: the reported wait plus the margin, and only the Start sets a timeout', async () => {
    // Copilot on #2048: the backend's Start with this key waits exactly the reported seconds
    // (Actions._start_wait), so page wait = backend wait + 15 s > backend wait.
    for (const backendWait of [445, 1275, 3615]) {
      const { rest, seen, starts } = startRest(() => Promise.resolve({ start_timeout_seconds: backendWait }))
      const api = makeApi(rest)
      await api.start({ idempotency_key: 'k', agent_profile: 'dev', working_directory: '/tmp' })
      const pageWaitMs = starts()[0].o?.timeoutMs ?? 0
      expect(pageWaitMs).toBe((backendWait + START_TIMEOUT_MARGIN_SECONDS) * 1000)
      expect(pageWaitMs).toBeGreaterThan(backendWait * 1000)
      expect(seen.filter(c => c.path !== '/sessions').map(c => c.o?.timeoutMs).filter(t => t !== undefined)).toEqual([])
    }
    // /profiles no longer sizes a Start: its server-wide number is ignored
    const { rest, starts } = startRest(() => Promise.resolve({ start_timeout_seconds: 1275 }))
    const api = makeApi(rest)
    await api.profiles()
    await api.start({ idempotency_key: 'k', agent_profile: 'slow', working_directory: '/tmp' })
    expect(starts()[0].o?.timeoutMs).toBe((1275 + START_TIMEOUT_MARGIN_SECONDS) * 1000)
  })

  it('a failed wait lookup is the Start error, and no Start is sent', async () => {
    // Copilot on #2048: never a shorter server-only wait when the profile's own could not be read
    const failed = { status: 504, error: { code: 'cao_timeout', message: 'CAO did not answer in time', retryable: true } }
    const cases: Array<[() => Promise<unknown>, string, boolean]> = [
      [() => Promise.reject(failed), 'CAO did not answer in time', true],
      [() => Promise.resolve({ error: { code: 'cao_error', message: 'CAO refused the request', retryable: false } }), 'CAO refused the request', false],
      [() => Promise.reject(new Error('network')), 'network', true],
      [() => Promise.resolve({ start_timeout_seconds: 'later' }), START_WAIT_UNKNOWN_MESSAGE, true],
      [() => Promise.resolve({}), START_WAIT_UNKNOWN_MESSAGE, true],
      [() => Promise.resolve({ start_timeout_seconds: 0 }), START_WAIT_UNKNOWN_MESSAGE, true],
      [() => Promise.resolve(null), START_WAIT_UNKNOWN_MESSAGE, true],
    ]
    for (const [lookup, message, retryable] of cases) {
      const { rest, starts } = startRest(lookup)
      const api = makeApi(rest)
      const err = await api.start({ idempotency_key: 'k', agent_profile: 'dev', working_directory: '/tmp' }).then(
        () => null,
        e => toShelfError(e),
      )
      expect(err?.message).toBe(message)
      expect(err?.retryable).toBe(retryable)
      expect(starts()).toEqual([])
    }
  })

  it('startTimeoutMs adds the margin', () => {
    expect(startTimeoutMs(100)).toBe((100 + START_TIMEOUT_MARGIN_SECONDS) * 1000)
    expect(startTimeoutMs(0.5)).toBe(15500)
  })

  it('stopPlan sends POST /stop/plan', async () => {
    const { rest, calls } = mockRest()
    const api = makeApi(rest)
    await api.stopPlan({ scope: 'named', sessions: ['s'] })
    expect(calls[0].path).toBe('/stop/plan')
  })

  it('stopExecute sends POST /stop/execute', async () => {
    const { rest, calls } = mockRest()
    const api = makeApi(rest)
    await api.stopExecute({ plan_id: 'p', sessions: [{ name: 's', last_active: 't' }] })
    expect(calls[0].path).toBe('/stop/execute')
  })

  it('profiles sends GET /profiles', async () => {
    const { rest, calls } = mockRest()
    const api = makeApi(rest)
    await api.profiles()
    expect(calls[0].path).toBe('/profiles')
  })

  it('prompt sends GET with encoded terminal id', async () => {
    const { rest, calls } = mockRest()
    const api = makeApi(rest)
    await api.prompt('a/b')
    expect(calls[0].path).toBe('/terminals/a%2Fb/prompt')
  })

  it('rejects when the response has an error envelope', async () => {
    const rest = vi.fn(() => Promise.resolve({ error: { code: 'not_found', message: 'gone' } }))
    const api = makeApi(rest)
    await expect(api.shelf(null)).rejects.toEqual({ error: { code: 'not_found', message: 'gone' } })
  })

  it('getConfig sends GET /config', async () => {
    const { rest, calls } = mockRest()
    const api = makeApi(rest)
    await api.getConfig()
    expect(calls[0].path).toBe('/config')
  })

  it('putConfig sends PUT /config', async () => {
    const { rest, calls } = mockRest()
    const api = makeApi(rest)
    await api.putConfig({ cao_url: 'http://127.0.0.1:9889' })
    expect(calls[0]).toEqual({
      path: '/config',
      method: 'PUT',
      body: { cao_url: 'http://127.0.0.1:9889' },
    })
  })

  it('history encodes session name', async () => {
    const { rest, calls } = mockRest()
    const api = makeApi(rest)
    await api.history('a b')
    expect(calls[0].path).toBe('/sessions/a%20b/history')
  })
})
