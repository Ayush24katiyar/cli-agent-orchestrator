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

/** The backend's wait for a Start at CAO's default provider_init_timeout (actions.start_timeout_seconds),
 *  used until a /profiles reply says the real one. */
export const START_TIMEOUT_FALLBACK_SECONDS = 445
/** How much longer than the backend the page waits for a Start, so the backend's own answer arrives first. */
export const START_TIMEOUT_MARGIN_SECONDS = 15

/** GET /profiles with `start_timeout_seconds`, which the schema declares outside the generated types
 *  (actions.schema.json, Profiles `$comment`). */
type ProfilesWithStart = Profiles & { start_timeout_seconds?: unknown }

/** The `timeoutMs` for a Start that the backend waits `seconds` for. */
function isSeconds(seconds: unknown): seconds is number {
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0
}

export function startTimeoutMs(seconds: unknown): number {
  const s = isSeconds(seconds) ? seconds : START_TIMEOUT_FALLBACK_SECONDS
  return Math.round((s + START_TIMEOUT_MARGIN_SECONDS) * 1000)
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
  // the backend's Start wait, from the last /profiles reply (the Start dialog reads it before Start is on)
  let startSeconds: unknown = undefined
  return {
    shelf: (since: number | null) => call<ShelfResponse | Unchanged>(rest, since === null ? '/shelf' : `/shelf?since=${since}`),
    history: (name: string) => call<HistoryResponse>(rest, `/sessions/${enc(name)}/history`),
    historyRows: (name: string, terminalId: string) => call<HistoryRows>(rest, `/sessions/${enc(name)}/history/${enc(terminalId)}/rows`),
    allHistory: () => call<AllHistory>(rest, '/history'),
    prompt: (id: string) => call<PromptResponse>(rest, `/terminals/${enc(id)}/prompt`),
    ask: (name: string, body: AskRequest) => call<AskResponse>(rest, `/sessions/${enc(name)}/ask`, { method: 'POST', body }),
    answer: (id: string, body: AnswerRequest) => call<AnswerResponse>(rest, `/terminals/${enc(id)}/answer`, { method: 'POST', body }),
    profiles: () =>
      call<ProfilesWithStart>(rest, '/profiles').then(r => {
        if (r && r.start_timeout_seconds !== undefined) startSeconds = r.start_timeout_seconds
        return r
      }),
    // only the Start waits past the host's default: CAO answers it after the CLI is ready. A profile
    // can set its own provider_init_timeout above CAO's, so its wait is asked for first; when that
    // read fails, the /profiles wait stands.
    start: async (body: StartRequest) => {
      const own = await call<{ start_timeout_seconds?: unknown }>(rest, `/profiles/${enc(body.agent_profile)}/start-timeout`).then(
        r => r?.start_timeout_seconds,
        () => undefined,
      )
      const timeoutMs = isSeconds(own) ? Math.max(startTimeoutMs(startSeconds), startTimeoutMs(own)) : startTimeoutMs(startSeconds)
      return call<StartResponse>(rest, '/sessions', { method: 'POST', body, timeoutMs })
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
