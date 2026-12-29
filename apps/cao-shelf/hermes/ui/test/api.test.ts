import { describe, it, expect, vi } from 'vitest'
import { makeApi, toShelfError, messageOf, startTimeoutMs, type RestOptions, START_TIMEOUT_FALLBACK_SECONDS, START_TIMEOUT_MARGIN_SECONDS } from '../src/api'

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

  it("start asks the profile's Start wait, then sends POST /sessions", async () => {
    const { rest, calls } = mockRest()
    const api = makeApi(rest)
    await api.start({ idempotency_key: 'k', agent_profile: 'my dev', working_directory: '/tmp' })
    expect(calls.map(c => `${c.method} ${c.path}`)).toEqual(['GET /profiles/my%20dev/start-timeout', 'POST /sessions'])
  })

  it('start waits the backend Start time plus the margin, the fallback before /profiles says it', async () => {
    const seen: Array<{ path: string; o?: RestOptions }> = []
    let profilesReply: unknown = { profiles: [], start_timeout_seconds: 505 }
    const rest = vi.fn((path: string, o?: RestOptions) => {
      seen.push({ path, o })
      return Promise.resolve(path === '/profiles' ? profilesReply : {})
    })
    const startWait = () => seen.filter(c => c.path === '/sessions').pop()?.o?.timeoutMs
    const api = makeApi(rest)
    await api.start({ idempotency_key: 'k', agent_profile: 'dev', working_directory: '/tmp' })
    expect(startWait()).toBe((START_TIMEOUT_FALLBACK_SECONDS + START_TIMEOUT_MARGIN_SECONDS) * 1000)
    await api.profiles()
    await api.start({ idempotency_key: 'k', agent_profile: 'dev', working_directory: '/tmp' })
    expect(startWait()).toBe((505 + START_TIMEOUT_MARGIN_SECONDS) * 1000)
    // an older backend's reply without the field keeps the last value; a bad one falls back
    profilesReply = { profiles: [] }
    await api.profiles()
    await api.start({ idempotency_key: 'k', agent_profile: 'dev', working_directory: '/tmp' })
    expect(startWait()).toBe((505 + START_TIMEOUT_MARGIN_SECONDS) * 1000)
    profilesReply = { profiles: [], start_timeout_seconds: 'soon' }
    await api.profiles()
    await api.start({ idempotency_key: 'k', agent_profile: 'dev', working_directory: '/tmp' })
    expect(startWait()).toBe((START_TIMEOUT_FALLBACK_SECONDS + START_TIMEOUT_MARGIN_SECONDS) * 1000)
    // no other call sets its own timeout
    await api.ask('s', { message: 'm', conductor_id: 'c' })
    expect(seen.filter(c => c.path !== '/sessions').map(c => c.o?.timeoutMs).filter(t => t !== undefined)).toEqual([])
  })

  it("start waits a profile's own longer Start wait, never a shorter one, and goes on when it cannot be read", async () => {
    const seen: Array<{ path: string; o?: RestOptions }> = []
    let own: () => Promise<unknown> = () => Promise.resolve({ start_timeout_seconds: 975 })
    const rest = vi.fn((path: string, o?: RestOptions) => {
      seen.push({ path, o })
      if (path === '/profiles') return Promise.resolve({ profiles: [], start_timeout_seconds: 505 })
      if (path.endsWith('/start-timeout')) return own()
      return Promise.resolve({})
    })
    const startWait = () => seen.filter(c => c.path === '/sessions').pop()?.o?.timeoutMs
    const api = makeApi(rest)
    await api.profiles()
    await api.start({ idempotency_key: 'k', agent_profile: 'slow', working_directory: '/tmp' })
    expect(startWait()).toBe((975 + START_TIMEOUT_MARGIN_SECONDS) * 1000)
    own = () => Promise.resolve({ start_timeout_seconds: 100 })
    await api.start({ idempotency_key: 'k', agent_profile: 'dev', working_directory: '/tmp' })
    expect(startWait()).toBe((505 + START_TIMEOUT_MARGIN_SECONDS) * 1000)
    own = () => Promise.reject({ error: { code: 'not_found', message: 'gone' } })
    await api.start({ idempotency_key: 'k', agent_profile: 'dev', working_directory: '/tmp' })
    expect(startWait()).toBe((505 + START_TIMEOUT_MARGIN_SECONDS) * 1000)
    own = () => Promise.resolve({ start_timeout_seconds: 'later' })
    await api.start({ idempotency_key: 'k', agent_profile: 'dev', working_directory: '/tmp' })
    expect(startWait()).toBe((505 + START_TIMEOUT_MARGIN_SECONDS) * 1000)
    expect(seen.filter(c => c.path === '/sessions').length).toBe(4)
  })

  it('startTimeoutMs refuses a value that is not a positive number', () => {
    const fallback = (START_TIMEOUT_FALLBACK_SECONDS + START_TIMEOUT_MARGIN_SECONDS) * 1000
    expect(startTimeoutMs(0)).toBe(fallback)
    expect(startTimeoutMs(-5)).toBe(fallback)
    expect(startTimeoutMs(Number.NaN)).toBe(fallback)
    expect(startTimeoutMs(null)).toBe(fallback)
    expect(startTimeoutMs(100)).toBe((100 + START_TIMEOUT_MARGIN_SECONDS) * 1000)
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
