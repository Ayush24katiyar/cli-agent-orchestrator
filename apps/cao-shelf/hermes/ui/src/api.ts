import type { ShelfApi, ShelfError } from 'shelf-core-ui/api'
import type {
  AnswerRequest,
  AnswerResponse,
  AllHistory,
  AskRequest,
  AskResponse,
  Config,
  ConfigPatch,
  HistoryResponse,
  HistoryRows,
  Profiles,
  PromptResponse,
  RelayCreateRequest,
  RelayEndRequest,
  RelayEndResponse,
  RelayList,
  RelaySummary,
  RelayTakeoverRequest,
  ShelfResponse,
  StartRequest,
  StartResponse,
  StopExecuteRequest,
  StopExecuteResponse,
  StopPlan,
  StopPlanRequest,
  Unchanged,
  ApiError,
} from 'shelf-core-ui/types'

export type { ShelfError } from 'shelf-core-ui/api'

/** `ctx.rest`. The Hermes host gives up on a request after its default 30 s unless `timeoutMs` says otherwise. */
export interface PluginRest {
  (path: string, options?: RestOptions): Promise<unknown>
}

export interface RestOptions {
  method?: string
  body?: unknown
  timeoutMs?: number
}

/** How much longer than the backend the page waits for a Start, so the backend's own answer arrives first. */
export const START_TIMEOUT_MARGIN_SECONDS = 15

/** What the Start dialog shows when the backend's answer to the wait lookup has no usable number. */
export const START_WAIT_UNKNOWN_MESSAGE = 'The CAO Shelf backend did not say how long a Start may take, so the Start was not sent. Try again.'

function isSeconds(seconds: unknown): seconds is number {
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0
}

/** The `timeoutMs` for a Start that the backend waits `seconds` for: always longer than the backend. */
export function startTimeoutMs(seconds: number): number {
  return Math.round((seconds + START_TIMEOUT_MARGIN_SECONDS) * 1000)
}

export function toShelfError(e: unknown): ShelfError {
  const err = e as { error?: ApiError; message?: string; status?: number }
  if (err?.error && typeof err.error.code === 'string') {
    return {
      status: err.status ?? null,
      code: err.error.code,
      message: String(err.error.message ?? ''),
      retryable: !!err.error.retryable,
      detail: err.error.detail,
    }
  }
  return {
    status: null,
    code: 'backend_unreachable',
    message: err?.message ? String(err.message) : 'Cannot reach the CAO Shelf backend.',
    retryable: true,
  }
}

function messageOf(err: unknown): string {
  const e = err as { error?: { message?: string }; message?: string }
  if (e?.error?.message) return e.error.message
  if (e?.message) return String(e.message)
  return String(err)
}

const enc = encodeURIComponent

async function call<T>(rest: PluginRest, path: string, options?: RestOptions): Promise<T> {
  const result = await rest(path, options)
  const r = result as { error?: ApiError }
  if (r?.error && typeof r.error.code === 'string') throw r
  return result as T
}

export function makeApi(rest: PluginRest): ShelfApi {
  return {
    shelf: (since: number | null) => call<ShelfResponse | Unchanged>(rest, since === null ? '/shelf' : `/shelf?since=${since}`),
    history: (name: string) => call<HistoryResponse>(rest, `/sessions/${enc(name)}/history`),
    historyRows: (name: string, terminalId: string) => call<HistoryRows>(rest, `/sessions/${enc(name)}/history/${enc(terminalId)}/rows`),
    allHistory: () => call<AllHistory>(rest, '/history'),
    prompt: (id: string) => call<PromptResponse>(rest, `/terminals/${enc(id)}/prompt`),
    ask: (name: string, body: AskRequest) => call<AskResponse>(rest, `/sessions/${enc(name)}/ask`, { method: 'POST', body }),
    answer: (id: string, body: AnswerRequest) => call<AnswerResponse>(rest, `/terminals/${enc(id)}/answer`, { method: 'POST', body }),
    profiles: () => call<Profiles>(rest, '/profiles'),
    // Only the Start waits past the host's default: CAO answers it after the CLI is ready. Its wait
    // is asked for right before each Start, with the dialog's idempotency key, and the backend's
    // Start with that key waits exactly that many seconds (Actions._start_wait), so the page, which
    // waits START_TIMEOUT_MARGIN_SECONDS longer, never gives up first. When the wait cannot be read,
    // the Start is not sent: the lookup's error shows in the Start dialog, where it can be retried.
    start: async (body: StartRequest) => {
      const path = `/profiles/${enc(body.agent_profile)}/start-timeout?idempotency_key=${enc(body.idempotency_key)}`
      const reply = await call<{ start_timeout_seconds?: unknown }>(rest, path)
      const seconds = reply?.start_timeout_seconds
      if (!isSeconds(seconds)) {
        throw { error: { code: 'internal', message: START_WAIT_UNKNOWN_MESSAGE, retryable: true } }
      }
      return call<StartResponse>(rest, '/sessions', { method: 'POST', body, timeoutMs: startTimeoutMs(seconds) })
    },
    stopPlan: (body: StopPlanRequest) => call<StopPlan>(rest, '/stop/plan', { method: 'POST', body }),
    stopExecute: (body: StopExecuteRequest) => call<StopExecuteResponse>(rest, '/stop/execute', { method: 'POST', body }),
    getConfig: () => call<Config>(rest, '/config'),
    putConfig: (body: ConfigPatch) => call<Config>(rest, '/config', { method: 'PUT', body }),
    relays: () => call<RelayList>(rest, '/relays'),
    relayCreate: (body: RelayCreateRequest) => call<RelaySummary>(rest, '/relays', { method: 'POST', body }),
    relayEnd: (id: string, body: RelayEndRequest) => call<RelayEndResponse>(rest, `/relays/${enc(id)}/end`, { method: 'POST', body }),
    relayTakeover: (id: string, body: RelayTakeoverRequest) => call<RelaySummary>(rest, `/relays/${enc(id)}/takeover`, { method: 'POST', body }),
  }
}

export { messageOf }
