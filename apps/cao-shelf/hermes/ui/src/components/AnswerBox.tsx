import { Button, Input } from '@hermes/plugin-sdk'
import { useEffect, useId, useRef, useState } from 'react'
import { ageWords } from 'shelf-core-ui/format'
import type { Session } from 'shelf-core-ui/types'
import { toShelfError } from '../api'
import { useShelfCtx } from '../context'
import { ctxSetInterval } from '../ctx'
import { Dot, ErrorNotice } from './kit'

/** Hermes reads a waiting prompt again this often, so a new question shows without a click. */
const PROMPT_REFRESH_MS = 10000

type Ask = Session['asks'][number]

interface PromptData {
  tail: string[]
  suggested: Array<{ label: string; send: string }>
  prompt_token: string | null
}

const about = (since: string, now: string) => {
  const age = ageWords(since, now)
  return age === 'age unknown' ? age : `about ${age}`
}

/** The question lives in the terminal tail, never in the shelf; the tail is shown as text only.
 *  As in Kiro Crew, except that the typed answer stays next to the suggested answers. */
export function AnswerBox({ ask }: { ask: Ask }) {
  const { api, disabledReason, announce, refresh, now } = useShelfCtx()
  const id = useId()
  const [prompt, setPrompt] = useState<PromptData | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [show, setShow] = useState(false)
  const [changed, setChanged] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [gone, setGone] = useState(false)
  // bumped to read the prompt again: after an answer, after prompt_changed, or from "Read again"
  const [reads, setReads] = useState(0)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // the token of the prompt the user last saw, and what they have typed, as seen by the read
  const shown = useRef('')
  // the token answered with when the terminal said not_waiting: a read with another token is a new question
  const goneAt = useRef<string | null>(null)
  const typed = useRef('')
  typed.current = text

  useEffect(() => {
    let dead = false
    // the reset is the point (the answer guard): nothing from an earlier read stays answerable while this one runs
    // eslint-disable-next-line @eslint-react/set-state-in-effect
    setPrompt(null)
    const read = () => {
      api
        .prompt(ask.terminal_id)
        .then(data => {
          if (dead) return
          const d = data as PromptData & { error?: unknown }
          if (d.error) throw data
          const seen = typeof d.prompt_token === 'string' ? d.prompt_token : ''
          // A draft was typed for the prompt the user saw. When the terminal now shows another prompt,
          // drop the draft so it cannot go out with the new prompt's token.
          if (seen && shown.current && seen !== shown.current && typed.current.trim()) {
            setText('')
            setChanged(true)
          }
          if (seen) shown.current = seen
          // the box stays mounted while the terminal asks again (it is keyed by terminal id), so a new
          // answerable prompt brings the controls back
          if (seen && goneAt.current !== null && seen !== goneAt.current) {
            goneAt.current = null
            setGone(false)
          }
          setPrompt(d)
          setLoadError(null)
        })
        .catch(err => {
          if (dead) return
          setPrompt(null) // an answer goes only with the token of a prompt the user could read
          setLoadError(toShelfError(err).message || 'The prompt could not be read.')
        })
    }
    read()
    const stop = ctxSetInterval(read, PROMPT_REFRESH_MS)
    return () => {
      dead = true
      stop()
    }
  }, [api, ask.terminal_id, ask.since, reads])

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    [],
  )

  const token = (prompt && typeof prompt.prompt_token === 'string' && prompt.prompt_token) || ''

  const send = async (answer: string) => {
    const value = answer.trim()
    if (!value || busy || disabledReason || !token) return
    setBusy(true)
    setError(null)
    try {
      await api.answer(ask.terminal_id, { answer: value, expect_status: 'waiting_user_answer', prompt_token: token })
      setSent(true)
      setText('')
      setChanged(false) // the notice was about the draft that was cleared; this send is done
      announce(`Answer sent to ${ask.label}`)
      timer.current = setTimeout(() => setSent(false), 2000)
      setReads(n => n + 1) // the answered prompt is not offered again until it is read again
      refresh()
    } catch (e) {
      const se = toShelfError(e)
      if (se.code === 'not_waiting') {
        goneAt.current = token
        setGone(true)
        refresh()
      } else if (se.code === 'already_answered') {
        setText('')
        setError(`${ask.label} was answered moments ago. Nothing was sent.`)
        setReads(n => n + 1)
        refresh()
      } else if (se.code === 'prompt_changed') {
        // the terminal asks something else now: show that question, and make the user answer it
        setText('')
        setChanged(true)
        setError(`${ask.label} asks something new. Nothing was sent. Read the prompt and answer again.`)
        setReads(n => n + 1)
        refresh()
      } else setError(se.message || 'The answer was not sent.')
    } finally {
      setBusy(false)
    }
  }

  const tail = (prompt && prompt.tail) || []
  const question = [...tail].reverse().find(l => l.trim() !== '')
  const suggested = ((prompt && prompt.suggested) || []).filter(
    (s): s is { label: string; send: string } => s != null && typeof s.label === 'string' && typeof s.send === 'string',
  )
  const off = busy || !!disabledReason || !token
  const readAgain = (
    <Button variant="ghost" size="xs" onClick={() => setReads(n => n + 1)}>
      Read again
    </Button>
  )

  return (
    <div className="cs-need" data-ask={ask.terminal_id}>
      <div>
        <b>{ask.label}</b> asks{question ? ': ' : ' '}
        {question ? <span className="cs-q">&ldquo;{question.length > 140 ? `${question.slice(0, 140)}...` : question}&rdquo;</span> : null}{' '}
        <em>{about(ask.since, now)}</em>
      </div>
      {gone ? (
        <ErrorNotice message={`${ask.label} is no longer waiting. Nothing was sent.`} />
      ) : (
        <>
          {tail.length > 0 ? (
            <>
              <Button variant="ghost" size="xs" aria-expanded={show} aria-controls={`${id}-tail`} onClick={() => setShow(s => !s)}>
                {show ? 'Hide prompt' : 'Show prompt'}
              </Button>
              {show ? (
                <pre id={`${id}-tail`} className="cs-pre" tabIndex={0} aria-label={`Last lines from ${ask.label}`}>
                  {tail.join('\n')}
                </pre>
              ) : null}
            </>
          ) : null}
          {loadError ? (
            <p className="cs-note">
              The prompt could not be loaded ({loadError}). An answer is sent only to a prompt you can see. {readAgain}
            </p>
          ) : null}
          {prompt && !token && !loadError ? (
            <p className="cs-note">
              {ask.label} is waiting, but its prompt has no readable text yet. An answer is sent only to a prompt you can see. {readAgain}
            </p>
          ) : null}
          {changed ? <p className="cs-note">The question changed. Your typed answer was cleared. Read the new question first.</p> : null}
          {suggested.length > 0 ? (
            <div className="cs-row">
              <span>Sends at once:</span>
              {suggested.map((s, i) => (
                // every suggested answer is secondary: the page cannot tell a safe answer from a risky one.
                // Two suggestions can send the same text, so the index keeps their keys apart.
                // eslint-disable-next-line @eslint-react/no-array-index-key
                <Button key={`${s.send}-${i}`} variant="chip" size="xs" disabled={off} title={disabledReason || `Sends "${s.send}" now`} onClick={() => send(s.send)}>
                  {s.label}
                </Button>
              ))}
            </div>
          ) : null}
          <form
            className="cs-form"
            onSubmit={e => {
              e.preventDefault()
              send(text)
            }}
          >
            <label className="cs-sr" htmlFor={`${id}-a`}>
              Answer for {ask.label}
            </label>
            <Input
              id={`${id}-a`}
              className="cs-input"
              value={text}
              maxLength={2000}
              placeholder="Type an answer..."
              disabled={!!disabledReason}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                setText(e.target.value)
                setChanged(false)
              }}
            />
            <Button type="submit" size="sm" disabled={off || !text.trim()} title={disabledReason ?? undefined}>
              {sent ? 'Sent' : 'Send answer'}
            </Button>
          </form>
          {/* the prompt is read again after an answer, so the note does not hang on the suggestions */}
          {sent ? (
            <p className="cs-note" role="status">
              Answer sent.
            </p>
          ) : null}
          <ErrorNotice message={error} />
        </>
      )}
    </div>
  )
}

/** A terminal in error: the shelf cannot answer it, so the card says where to look. */
export function ErrorNeed({ ask }: { ask: Ask }) {
  const { now } = useShelfCtx()
  return (
    <div className="cs-need cs-need-error" data-ask={ask.terminal_id}>
      <div>
        <Dot status="error" /> <b>{ask.label}</b> reported an error <em>{about(ask.since, now)}</em>
      </div>
      <p className="cs-note">The shelf cannot answer an error. Look at that terminal in CAO.</p>
    </div>
  )
}
