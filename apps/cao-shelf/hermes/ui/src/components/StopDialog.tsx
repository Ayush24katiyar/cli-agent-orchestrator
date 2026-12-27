import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@hermes/plugin-sdk'
import { useEffect, useId, useState } from 'react'
import { ageWords } from 'shelf-core-ui/format'
import { OUTCOME, type StopTarget } from 'shelf-core-ui/logic/stops'
import type { StopExecuteResponse, StopPlan } from 'shelf-core-ui/types'
import { toShelfError } from '../api'
import { useShelfCtx } from '../context'
import { ErrorNotice } from './kit'

export type { StopTarget } from 'shelf-core-ui/logic/stops'

type Result = StopExecuteResponse['results'][number]

/** One dialog, two entry points (a card's Stop... and Clean up stale). Nothing is ticked at first;
 *  only ticked, listed sessions are sent. Closing it stops nothing, so Escape and a click outside
 *  close it, except while a stop is in flight. */
export function StopDialog({ target, onClose }: { target: StopTarget; onClose: () => void }) {
  const { api, now, announce, refresh } = useShelfCtx()
  const id = useId()
  const doneId = `${id}-done`
  const stale = target.scope === 'stale'
  const [plan, setPlan] = useState<StopPlan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ticked, setTicked] = useState<Record<string, boolean>>({})
  const [ack, setAck] = useState(false)
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<Array<Result | { name: string; outcome: null; message?: string }> | null>(null)

  useEffect(() => {
    // by id: the host Button need not pass a ref through
    if (results) document.getElementById(doneId)?.focus()
  }, [results, doneId])

  useEffect(() => {
    let dead = false
    api
      .stopPlan(target.scope === 'stale' ? { scope: 'stale' } : { scope: 'named', sessions: [target.name] })
      .then(p => { if (!dead) setPlan(p) })
      .catch(e => { if (!dead) setError(toShelfError(e).message || 'The list could not be made.') })
    return () => { dead = true }
  }, [api, target])

  const sessions = (plan && plan.sessions) || []
  const picked = sessions.filter(s => ticked[s.name])
  const terminals = picked.reduce((n, s) => n + s.terminals.length, 0)
  const workingListed = sessions.filter(s => s.working)
  const workingPicked = picked.filter(s => s.working)
  const needAck = !stale && workingPicked.length > 0
  const stoppable = !!plan && picked.length > 0 && (!needAck || ack) && !results
  const canStop = stoppable && !busy

  const execute = async () => {
    if (!plan || !canStop) return
    setBusy(true)
    setError(null)
    try {
      const r = await api.stopExecute({
        plan_id: plan.plan_id,
        sessions: picked.map(s => (needAck && s.working ? { name: s.name, last_active: s.last_active, acknowledge_working: true } : { name: s.name, last_active: s.last_active })),
      })
      const got = r.results || []
      // a ticked session the answer leaves out is said as not confirmed, never as stopped
      const missing = picked.filter(s => !got.some(x => x.name === s.name)).map(s => ({ name: s.name, outcome: null }))
      setResults([...got, ...missing])
      const n = got.filter(x => x.outcome === 'stopped').length
      announce(`Stopped ${n} of ${picked.length} sessions`)
      refresh()
    } catch (e) {
      const se = toShelfError(e)
      setError(se.code === 'plan_expired' ? 'This list expired. Close the dialog and open it again.' : se.message || 'Stopping failed.')
    } finally {
      setBusy(false)
    }
  }

  const title = stale ? 'Clean up stale sessions' : `Stop session ${target.name}?`

  return (
    <Dialog
      open={true}
      onOpenChange={(open: boolean) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Nothing is stopped until you press the red button. A stopped session does not come back.</DialogDescription>
        </DialogHeader>
        <div className="cs-dlg cs-stack">
          {results ? (
            <ul className="cs-list" aria-label="Results">
              {results.map(r => (
                <li key={r.name}>
                  <b>{r.name}</b>: {r.outcome ? OUTCOME[r.outcome] || r.outcome : 'not confirmed'}
                  {r.message ? <small> ({r.message})</small> : null}
                </li>
              ))}
            </ul>
          ) : (
            <>
              <ErrorNotice message={error} />
              {!plan && !error ? <p role="status">Making the list...</p> : null}
              {plan && sessions.length === 0 ? <p>{stale ? 'Nothing is stale right now.' : 'This session is not in the list: it may be gone already.'}</p> : null}
              {plan && plan.truncated ? (
                <p className="cs-note">Only the first {sessions.length} stale sessions (oldest idle first) are listed. Run clean-up again for the rest.</p>
              ) : null}
              {sessions.length > 0 ? (
                <ul className="cs-list">
                  {sessions.map(s => (
                    <li key={s.name}>
                      <label className="cs-checkrow">
                        <input
                          type="checkbox"
                          className="cs-check"
                          checked={!!ticked[s.name]}
                          disabled={busy}
                          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setTicked(t => ({ ...t, [s.name]: e.target.checked }))}
                        />
                        <span>
                          <b>{s.name}</b>, {s.last_active ? 'idle ' : ''}
                          {ageWords(s.last_active, now)}
                          {s.working ? ' (working or waiting)' : ''}
                          <small className="cs-small">
                            stops {s.terminals.length} terminal{s.terminals.length === 1 ? '' : 's'}: {s.terminals.map(t => (t.role === 'conductor' ? 'conductor' : t.label)).join(', ')}
                          </small>
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              ) : null}
              {workingListed.length > 0 ? (
                <ErrorNotice
                  title="Heads up:"
                  message={`${workingListed.map(s => s.name).join(', ')} ${workingListed.length === 1 ? 'is' : 'are'} working or waiting for you right now. Stopping it throws that work away.`}
                />
              ) : null}
              {needAck ? (
                <label className="cs-checkrow">
                  <input type="checkbox" className="cs-check" data-testid="ack" checked={ack} disabled={busy} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setAck(e.target.checked)} />
                  <span>I understand this throws away work in progress.</span>
                </label>
              ) : null}
            </>
          )}
        </div>
        <DialogFooter>
          {results ? (
            <Button id={doneId} onClick={onClose}>
              Done
            </Button>
          ) : (
            <>
              {stale && sessions.length > 0 ? (
                <Button variant="ghost" onClick={() => setTicked(Object.fromEntries(sessions.map(s => [s.name, true])))}>
                  Select all
                </Button>
              ) : null}
              <Button variant="outline" onClick={onClose} disabled={busy} title={busy ? 'Stopping is in progress; the result shows here.' : undefined}>
                Cancel
              </Button>
              <Button variant="destructive" disabled={!canStop} onClick={execute}>
                Stop {picked.length} session{picked.length === 1 ? '' : 's'} ({terminals} terminal{terminals === 1 ? '' : 's'})
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
