import { Badge, Button, EmptyState, ROUTES_AREA, SIDEBAR_NAV_AREA } from '@hermes/plugin-sdk'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ShelfApi } from 'shelf-core-ui/api'
import { ageSince, fmtAge, hours } from 'shelf-core-ui/format'
import { type PollTimer, useShelfCore } from 'shelf-core-ui/hooks/useShelf'
import { caoProblem, groupByTier, loadTiers, TIER_KEY, type TierKey, type TierVisibility } from 'shelf-core-ui/logic/shelf'
import { Section } from 'shelf-core-ui/Section'
import { makeApi, toShelfError } from './api'
import { AllHistory } from './components/AllHistory'
import { ErrorNotice } from './components/kit'
import { SessionCard } from './components/SessionCard'
import { Settings } from './components/Settings'
import { StartDialog } from './components/StartDialog'
import { type StopTarget, StopDialog } from './components/StopDialog'
import { HonestLine, TierToggles } from './components/TierToggles'
import { ShelfContext } from './context'
import { type HermesPluginCtx, ctxSetInterval, getCtx, setCtx } from './ctx'
import { HERMES_CSS } from './styles'

/** The poll runs on the host's interval timer, as a one-shot: the Hermes desktop clears a
 *  plugin's intervals when it unloads the page. */
const hostTimer: PollTimer = {
  set(fn, ms) {
    let done = false
    const stop = ctxSetInterval(() => {
      if (done) return
      done = true
      stop()
      fn()
    }, ms)
    return () => {
      done = true
      stop()
    }
  },
}

const CLOCK_MS = 15000
const REASON_ID = 'cs-reason'

/** `Date.now()`, refreshed every `ms` on the host's interval timer (stopped when the page unloads). */
function useClock(ms: number): number {
  const [t, setT] = useState(() => Date.now())
  useEffect(() => ctxSetInterval(() => setT(Date.now()), ms), [ms])
  return t
}

function ShelfPage() {
  const [tiers, setTiers] = useState<TierVisibility>(loadTiers)
  const [notice, setNotice] = useState('')
  const [needsNotice, setNeedsNotice] = useState('')
  const [startOpen, setStartOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [stop, setStop] = useState<StopTarget | null>(null)
  const prevNeeds = useRef<Set<string> | null>(null)

  const toggle = (k: TierKey) =>
    setTiers(t => {
      const next = { ...t, [k]: !t[k] }
      try {
        localStorage.setItem(TIER_KEY, JSON.stringify(next))
      } catch {
        /* storage unavailable: the choice lasts for this page view */
      }
      return next
    })

  const api: ShelfApi = useMemo(() => makeApi(getCtx().rest), [])
  // the last revision seen goes with each read, so an unchanged shelf comes back as a short answer;
  // the shared poll stops while the page is hidden and reads at once when it shows again
  const apiFn = useCallback((since: number | null) => api.shelf(since), [api])
  const { data, receivedAt, error, loading, refresh } = useShelfCore({ apiFn, toError: toShelfError, enabled: true, timer: hostTimer })
  const announce = useCallback((m: string) => setNotice(m), [])

  const sessions = useMemo(() => (data && data.sessions) || [], [data])
  const needsYou = (data && data.counts && data.counts.by_tier.needs_you) || 0

  // A session that moves into "needs you" is said once in the live region. The sentence is its own
  // text, apart from the action notices, and is cleared on the next read without a new one, so a
  // session that leaves the tier and comes back changes the region again and is said again.
  useEffect(() => {
    if (!data) return
    const now = new Set(sessions.filter(s => s.tier === 'needs_you').map(s => s.name))
    const fresh = prevNeeds.current ? [...now].filter(n => !prevNeeds.current!.has(n)) : []
    setNeedsNotice(fresh.length > 0 ? `${fresh.join(', ')} needs you` : '')
    prevNeeds.current = now
  }, [data, sessions])

  // The page's clock, on the host's interval timer: the backend's time as of the last full answer,
  // moved on by this page's own elapsed time, so ages keep moving while the backend answers "unchanged".
  const tickMs = useClock(CLOCK_MS)
  const generatedAt = data ? data.generated_at : undefined
  const now = useMemo(() => {
    if (!generatedAt) return new Date(tickMs).toISOString()
    const base = Date.parse(generatedAt)
    if (Number.isNaN(base)) return new Date(tickMs).toISOString()
    return new Date(Math.max(base, tickMs - (receivedAt - base))).toISOString()
  }, [generatedAt, receivedAt, tickMs])

  const cao = (data && data.cao) || ({} as NonNullable<typeof data>['cao'])
  const problem = data ? caoProblem(data) : null
  // never read: CAO has not answered since the backend started, so there is no snapshot to show
  // (the poller can mark that empty shelf stale, so last_good_at is the test, not stale_snapshot)
  const noSnapshot = !!data && !cao.reachable && !data.last_good_at
  const backendDown = !!error
  // one banner says why actions are off; the controls it turns off point at it
  const disabledReason = backendDown ? 'The CAO Shelf backend is not reachable.' : problem ? 'CAO is not reachable.' : null
  const problemBanner = !!problem && !!data && !noSnapshot
  const backendBanner = backendDown && !!data
  const reasonId = disabledReason && (problemBanner || backendBanner) ? REASON_ID : undefined
  const snapshotAge = data ? fmtAge(ageSince(data.last_good_at ?? data.generated_at, now)) : ''

  const ctx = useMemo(
    () => ({ api, disabledReason, reasonId, announce, refresh, now }),
    [api, disabledReason, reasonId, announce, refresh, now],
  )
  const grouped = useMemo(() => groupByTier(sessions), [sessions])

  const subtitle =
    data && !noSnapshot
      ? `${data.counts.sessions} CAO session${data.counts.sessions === 1 ? '' : 's'} at a glance: what needs you, what is working, what is parked.`
      : 'Your CAO sessions at a glance: what needs you, what is working, what is parked.'
  const hidden = (data && data.counts && data.counts.hidden_sessions) || 0
  const hiddenNote =
    hidden > 0 ? (
      <p className="cs-note" role="status">
        {hidden} session{hidden === 1 ? '' : 's'} hidden (unsupported name). The shelf can only address names of letters, digits, - and _ (up to 59 characters), so it cannot show, answer or stop {hidden === 1 ? 'it' : 'them'}. Use CAO for {hidden === 1 ? 'it' : 'them'}.
      </p>
    ) : null

  // with zero sessions the empty state holds the one Start session
  const zeroSessions = !!data && !noSnapshot && sessions.length === 0
  const startButton = (
    <Button size="sm" onClick={() => setStartOpen(true)} disabled={!data || !!disabledReason} title={disabledReason ?? undefined} aria-describedby={reasonId}>
      Start session
    </Button>
  )
  const staleCount = (data && data.counts && data.counts.by_tier.stale) || 0

  let body
  if (!data && loading) {
    body = (
      <div className="cs-grid" aria-busy="true" aria-label="Loading sessions">
        {[0, 1, 2].map(i => (
          <div key={i} className="cs-skel" />
        ))}
      </div>
    )
  } else if (!data) {
    body = (
      <div className="cs-empty">
        <EmptyState
          title="Cannot reach the CAO Shelf backend."
          description={`${(error && error.message) || 'No answer yet.'} It runs in the Hermes dashboard; check that the plugin is enabled (hermes plugins enable cao-shelf).`}
        />
        <Button size="sm" onClick={refresh}>
          Try again
        </Button>
      </div>
    )
  } else if (noSnapshot) {
    body = (
      <div className="cs-empty">
        <EmptyState
          title={problem && problem.kind === 'auth' ? 'This CAO needs a sign-in.' : 'Cannot reach CAO.'}
          description={
            problem && problem.kind === 'unreachable'
              ? `Cannot reach CAO at ${cao.base_url}. Start it with cao-server, or change the address in Settings.`
              : problem
                ? problem.text
                : undefined
          }
        />
        <Button size="sm" onClick={() => setSettingsOpen(true)}>
          Open Settings
        </Button>
      </div>
    )
  } else if (sessions.length === 0) {
    body = (
      <>
        <div className="cs-empty">
          <EmptyState title="No CAO sessions yet." description="Start one and it shows up here as a card." />
          {startButton}
        </div>
        {hiddenNote}
      </>
    )
  } else {
    const dim = !!problem || backendDown
    const sections: Array<[TierKey, string, string | undefined]> = [
      ['needs_you', 'Needs you', 'Nothing needs you.'],
      ['live', 'Live now', 'Nothing is working.'],
      ['parked', `Parked, idle under ${hours(data.thresholds.stale_hours)} h`, undefined],
      ['stale', `Stale, over ${hours(data.thresholds.stale_hours)} h, dimmed`, undefined],
    ]
    const allHidden = sessions.every(s => !tiers[s.tier])
    body = (
      <div className={dim ? 'cs-dim' : undefined}>
        <TierToggles data={data} visible={tiers} onToggle={toggle} />
        <HonestLine data={data} />
        {hiddenNote}
        {allHidden ? <p className="cs-note">Every session is in a hidden tier. Press a tier above to show it.</p> : null}
        {sections.map(([k, title, empty]) =>
          tiers[k] ? (
            <Section key={k} title={title} count={grouped[k].length} empty={empty}>
              {grouped[k].map(s => (
                // keyed by the CAO address too: a session of the same name on another CAO is a new card,
                // so an open history drawer does not keep the old server's rows
                <SessionCard key={`${cao.base_url}/${s.name}`} s={s} onStop={name => setStop({ scope: 'named', name })} />
              ))}
            </Section>
          ) : null,
        )}
      </div>
    )
  }

  return (
    <ShelfContext.Provider value={ctx}>
      <style data-cao-shelf="">{HERMES_CSS}</style>
      <div className="cs-root flex h-full flex-col gap-3 overflow-auto p-4">
        <header className="cs-head-row">
          <div>
            <h1 className="cs-title">
              CAO Shelf
              {/* the Hermes sidebar has no badge for a plugin item, so the count is shown here */}
              {needsYou > 0 ? <Badge variant="warn" data-testid="needs-you-count">{`NEEDS YOU: ${needsYou}`}</Badge> : null}
            </h1>
            <p className="cs-sub">{subtitle}</p>
            {cao.reachable ? (
              <p className="cs-sub" data-testid="cao-line">
                {`${cao.base_url} · ${cao.version || 'CAO'}`}
              </p>
            ) : null}
          </div>
          {zeroSessions ? null : startButton}
        </header>
        {problemBanner && problem && data ? (
          // a problem banner implies an earlier read: without one the page shows the empty state instead
          <ErrorNotice
            id={backendBanner ? undefined : REASON_ID}
            title={problem.text}
            message={`Showing the last snapshot, ${snapshotAge} old. Actions are off until CAO answers.`}
          />
        ) : null}
        {backendBanner && data ? (
          <ErrorNotice
            id={REASON_ID}
            title="Lost contact with the CAO Shelf backend."
            message={`Showing the last snapshot, ${snapshotAge} old. Actions are off until it answers.`}
          />
        ) : null}
        <div className="cs-live-region" role="status" aria-live="polite" data-testid="live-region">
          {notice ? <div>{notice}</div> : null}
          {needsNotice ? <div data-testid="needs-notice">{needsNotice}</div> : null}
        </div>
        {body}
        {data ? (
          // history and settings are the backend's own data, so they stay on while CAO is down
          <div className="cs-foot">
            {!noSnapshot && sessions.length > 0 ? (
              <Button
                variant="destructiveOutline"
                size="sm"
                aria-haspopup="dialog"
                onClick={() => setStop({ scope: 'stale' })}
                disabled={!!disabledReason || staleCount === 0}
                title={disabledReason ?? undefined}
                aria-describedby={reasonId}
              >
                {`Clean up stale (${staleCount})...`}
              </Button>
            ) : null}
            <Button variant="outline" size="sm" aria-expanded={historyOpen} onClick={() => setHistoryOpen(v => !v)}>
              {`All history${data.history_total == null ? '' : ` (${data.history_total} closed helpers)`}`}
            </Button>
            <Button variant="outline" size="sm" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(v => !v)}>
              Settings
            </Button>
            {!noSnapshot && sessions.length > 0 ? <span>Cleanup always asks first and starts with nothing ticked.</span> : null}
          </div>
        ) : null}
        {/* keyed by the CAO address: after Settings changes it, the panel reads the new CAO's history */}
        {historyOpen && data ? <AllHistory key={cao.base_url} /> : null}
        {/* below its button, as All history is */}
        {settingsOpen ? <Settings onClose={() => setSettingsOpen(false)} /> : null}
        {startOpen ? <StartDialog onClose={() => setStartOpen(false)} /> : null}
        {stop ? <StopDialog target={stop} onClose={() => setStop(null)} /> : null}
      </div>
    </ShelfContext.Provider>
  )
}

export default {
  id: 'cao-shelf',
  name: 'CAO Shelf',
  register(ctx: HermesPluginCtx) {
    setCtx(ctx)
    ctx.register({
      id: 'page',
      area: ROUTES_AREA,
      data: { path: '/cao-shelf' },
      render: () => <ShelfPage />,
    })
    ctx.register({
      id: 'nav',
      area: SIDEBAR_NAV_AREA,
      data: { path: '/cao-shelf', label: 'CAO Shelf', codicon: 'layers' },
    })
  },
}
