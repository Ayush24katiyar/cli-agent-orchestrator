import { Badge, Button } from '@hermes/plugin-sdk'
import { useId, useState } from 'react'
import { ageWords, helperName } from 'shelf-core-ui/format'
import { MAX_CHIPS, POLL_NOTE, statusText, tagText, TIER_WORD } from 'shelf-core-ui/logic/shelf'
import type { Session } from 'shelf-core-ui/types'
import { useShelfCtx } from '../context'
import { AnswerBox, ErrorNeed } from './AnswerBox'
import { AskForm } from './AskForm'
import { HistoryDrawer } from './HistoryDrawer'
import { badgeVariant, Chip, Dot } from './kit'

/** One CAO session, laid out as the Kiro Crew card, without Remote control. */
export function SessionCard({ s, onStop }: { s: Session; onStop: (name: string) => void }) {
  const { now, disabledReason, reasonId } = useShelfCtx()
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const [ask, setAsk] = useState(false)
  const [hist, setHist] = useState(false)
  const c = s.conductor
  // Without a conductor the first terminal is an orphaned helper: it gets a chip like the others.
  const chipped = s.conductor_missing ? [c, ...s.helpers] : s.helpers
  const shown = chipped.slice(0, MAX_CHIPS)
  const more = chipped.length - shown.length
  const all = [c, ...s.helpers]
  const orphans = all.filter(t => t.orphan)
  const askOff = s.conductor_missing
  const askReason = askOff ? 'This session has no conductor, so there is nobody to ask.' : disabledReason
  const hasError = s.tier === 'needs_you' && s.tier_reason === 'error'
  const stale = s.tier === 'stale'
  // a turned-off control points at the reason already on screen: the no-conductor note or the banner
  const offNote = `${id}-off`
  const askDescribed = askOff ? offNote : reasonId

  return (
    <article
      className={`cs-card cs-k-${s.tier}${hasError ? ' cs-err' : ''}`}
      aria-label={`session ${s.name}, ${TIER_WORD[s.tier]}`}
      data-session={s.name}
      data-stale={stale ? 'true' : undefined}
    >
      <div className="cs-head">
        <button type="button" className="cs-ttl" aria-expanded={expanded} aria-controls={`${id}-det`} onClick={() => setExpanded(e => !e)}>
          <span className="cs-nm">{s.name}</span>
        </button>
        <Badge variant={badgeVariant(s)} className="cs-tag" data-testid="tier-tag">
          {tagText(s, now)}
        </Badge>
      </div>
      {s.conductor_missing ? (
        <div className="cs-cond">
          <span className="cs-prof">no conductor</span>
          <small className="cs-muted">it was deleted; every terminal here is a helper of it</small>
        </div>
      ) : (
        <div className="cs-cond">
          <Dot status={c.status} />
          <span className="cs-prof">conductor{c.profile ? ` (${c.profile})` : ''}</span>
          <small className="cs-muted">{statusText(c, now)}</small>
        </div>
      )}
      {chipped.length > 0 ? (
        <ul className="cs-chips" aria-label={`helpers of ${s.name}`}>
          {shown.map(h => (
            <Chip key={h.id} t={h} />
          ))}
          {more > 0 ? (
            <li>
              <button type="button" className="cs-chip" onClick={() => setExpanded(true)} aria-label={`${more} more helpers, show details`}>
                +{more}
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
      {orphans.map(o => (
        <p key={o.id} className="cs-note cs-note-orphan">
          {helperName(o.label, o.id)}: caller no longer exists
        </p>
      ))}
      {s.conductor_missing ? (
        <p className="cs-note cs-note-orphan" id={offNote}>
          Ask is off: with no conductor there is nobody to ask. You can still answer a waiting helper or stop the session.
        </p>
      ) : null}
      {(s.asks || []).map(a => (a.status === 'waiting_user_answer' ? <AnswerBox key={a.terminal_id} ask={a} /> : <ErrorNeed key={a.terminal_id} ask={a} />))}
      {s.in_flight ? <div className="cs-hof">conductor working, waiting on helper {s.in_flight.label}</div> : null}
      {expanded ? (
        <div className="cs-det" id={`${id}-det`}>
          <table>
            <caption className="cs-sr">Terminals of {s.name}</caption>
            <thead>
              <tr>
                <th scope="col">terminal</th>
                <th scope="col">status</th>
                <th scope="col">last_active</th>
                <th scope="col">caller_id</th>
              </tr>
            </thead>
            <tbody>
              {all.map(t => (
                <tr key={t.id}>
                  <td>{t.id}</td>
                  <td>{t.status}</td>
                  <td title={t.last_active}>{t.last_active ? `${ageWords(t.last_active, now)} ago` : 'age unknown'}</td>
                  <td>{t.role === 'conductor' ? 'none' : t.role === 'peer' ? 'none (peer)' : t.orphan ? `${t.caller_id} (gone)` : t.caller_id}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            Status is read off the screen, so treat it as a hint. last_active is the better clock. Poll class: {s.poll_class}
            {POLL_NOTE[s.poll_class]}.
          </p>
        </div>
      ) : null}
      <div className="cs-acts">
        <Button
          variant="outline"
          size="sm"
          aria-expanded={ask}
          onClick={() => setAsk(a => !a)}
          disabled={!!askReason}
          title={askReason ?? undefined}
          aria-describedby={askReason ? askDescribed : undefined}
        >
          Ask
        </Button>
        {/* history is a read, so it stays on while CAO is down; the backend reads the inbox again
            when its cache is older than 15 s, and then the drawer shows that read error */}
        <Button variant="outline" size="sm" aria-expanded={hist} onClick={() => setHist(h => !h)}>
          {`History${s.history_count == null ? '' : ` (${s.history_count})`}`}
        </Button>
        <Button
          variant="destructiveOutline"
          size="sm"
          aria-haspopup="dialog"
          onClick={() => onStop(s.name)}
          disabled={!!disabledReason}
          title={disabledReason ?? undefined}
          aria-describedby={reasonId}
        >
          Stop...
        </Button>
      </div>
      {ask && !askOff ? <AskForm session={s} onClose={() => setAsk(false)} /> : null}
      {hist ? <HistoryDrawer session={s.name} /> : null}
    </article>
  )
}
