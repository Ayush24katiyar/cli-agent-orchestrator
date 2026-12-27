import { Button, Input } from '@hermes/plugin-sdk'
import { useEffect, useId, useRef, useState } from 'react'
import { deliveryText } from 'shelf-core-ui/logic/answers'
import type { Session } from 'shelf-core-ui/types'
import { toShelfError } from '../api'
import { useShelfCtx } from '../context'
import { ErrorNotice } from './kit'

/** The Ask form under a card, opened by its Ask button: focus goes to the field, Escape closes it. */
export function AskForm({ session, onClose }: { session: Session; onClose: () => void }) {
  const { api, disabledReason, announce, refresh } = useShelfCtx()
  const id = useId()
  const inputId = `${id}-q`
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [outcome, setOutcome] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [changed, setChanged] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    // by id: the host Input need not pass a ref through
    document.getElementById(inputId)?.focus()
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [inputId])

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    const message = text.trim()
    if (!message || busy || disabledReason) return
    setBusy(true)
    setError(null)
    setChanged(false)
    setOutcome(null)
    try {
      const r = await api.ask(session.name, { message, conductor_id: session.conductor.id })
      setText('')
      // say what CAO reported, not what was hoped for
      const said = deliveryText(r.delivery ?? '', session.name)
      setSent(r.delivery === 'delivered')
      setOutcome(said)
      announce(said)
      timer.current = setTimeout(() => setSent(false), 2000)
      refresh()
    } catch (err) {
      const se = toShelfError(err)
      if (se.code === 'conflict_changed') setChanged(true)
      else setError(se.message || 'The message was not sent.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <form
        className="cs-form"
        onSubmit={submit}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            onClose()
          }
        }}
      >
        <label className="cs-sr" htmlFor={inputId}>
          Message to the conductor of {session.name}
        </label>
        <Input
          id={inputId}
          className="cs-input"
          placeholder="Ask the conductor..."
          value={text}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setText(e.target.value)}
          maxLength={8000}
          disabled={!!disabledReason}
        />
        <Button type="submit" size="sm" disabled={busy || !!disabledReason || !text.trim()} title={disabledReason ?? undefined}>
          {sent ? 'Sent' : 'Send'}
        </Button>
      </form>
      {outcome ? (
        <p className="cs-note" role="status">
          {outcome}
        </p>
      ) : null}
      {changed ? (
        <ErrorNotice
          message="This session changed, reload. Nothing was sent."
          footer={
            <Button variant="outline" size="sm" onClick={refresh}>
              Reload
            </Button>
          }
        />
      ) : null}
      <ErrorNotice message={error} />
    </>
  )
}
