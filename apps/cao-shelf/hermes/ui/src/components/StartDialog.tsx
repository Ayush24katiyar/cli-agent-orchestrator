import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Textarea } from '@hermes/plugin-sdk'
import { useEffect, useId, useState } from 'react'
import { modelNotApplied, modelProblem, NAME_RE, newStartKey, startModel } from 'shelf-core-ui/logic/shelf'
import type { Profiles, StartRequest } from 'shelf-core-ui/types'
import { toShelfError } from '../api'
import { useShelfCtx } from '../context'
import { ErrorNotice } from './kit'

/** The Kiro Crew Start dialog without "and remote control it". */
export function StartDialog({ onClose }: { onClose: () => void }) {
  const { api, announce, refresh } = useShelfCtx()
  const id = useId()
  const [profiles, setProfiles] = useState<Profiles['profiles'] | null>(null)
  const [error, setError] = useState<string | null>(null)
  // set when the session started but CAO did not apply the chosen model: the dialog stays open to say so
  const [notApplied, setNotApplied] = useState<string | null>(null)
  const [profile, setProfile] = useState('')
  const [provider, setProvider] = useState('')
  const [cwd, setCwd] = useState('')
  const [message, setMessage] = useState('')
  const [name, setName] = useState('')
  const [model, setModel] = useState('')
  const [busy, setBusy] = useState(false)
  const [key] = useState(newStartKey)

  useEffect(() => {
    let dead = false
    api
      .profiles()
      .then(r => {
        if (dead) return
        const rows = r.profiles || []
        setProfiles(rows)
        if (rows[0]) setProfile(p => p || rows[0].name)
      })
      .catch(e => { if (!dead) setError(toShelfError(e).message || 'Profiles could not be read.') })
    return () => { dead = true }
  }, [api])

  const nameBad = name !== '' && !NAME_RE.test(name)
  const modelBad = modelProblem(model)
  const complete = profile !== '' && cwd.trim() !== '' && !nameBad && !modelBad
  const ready = complete && !busy
  // a part-filled form ignores Escape and a click outside; Cancel still closes it. While a Start is
  // pending nothing closes the dialog: closing does not stop the Start, and a dialog opened again
  // has a new idempotency key, so a second Start would make a second session
  const dirty = provider !== '' || cwd !== '' || message !== '' || name !== '' || model !== ''
  const chosen = profiles ? profiles.find(p => p.name === profile) : undefined

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (!ready) return
    setBusy(true)
    setError(null)
    const chosenModel = startModel(model)
    // keys that are not set are left out: an empty provider or model lets CAO use the profile's
    const body: StartRequest = {
      idempotency_key: key,
      agent_profile: profile,
      working_directory: cwd.trim(),
      ...(provider.trim() ? { provider: provider.trim() } : {}),
      ...(name ? { name } : {}),
      ...(message.trim() ? { message: message.trim() } : {}),
      ...(chosenModel !== undefined ? { model: chosenModel } : {}),
    }
    try {
      const r = await api.start(body)
      const warning = chosenModel && r.model_honored === false ? modelNotApplied(r.session, chosenModel) : null
      announce(warning ?? `Session ${r.session} started`)
      refresh()
      if (warning) {
        setNotApplied(warning)
        setBusy(false)
      } else onClose()
    } catch (err) {
      setError(toShelfError(err).message || 'The session was not started.')
      setBusy(false)
    }
  }

  if (notApplied) {
    // the session has started: nothing here can start it a second time
    return (
      <Dialog open={true} onOpenChange={(open: boolean) => { if (!open) onClose() }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Start a session</DialogTitle>
          </DialogHeader>
          {/* a caution, not an error: the session started; CAO did not apply the model */}
          <div className="cs-dlg">
            <div className="cs-notice" data-tone="warn" role="status">
              {notApplied}
            </div>
          </div>
          <DialogFooter>
            <Button onClick={onClose}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Dialog
      open={true}
      onOpenChange={(open: boolean) => {
        if (!open && !busy && !dirty) onClose()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Start a session</DialogTitle>
          <DialogDescription>Nothing is sent until you press Start.</DialogDescription>
        </DialogHeader>
        <form className="cs-dlg" id={`${id}-f`} onSubmit={submit}>
          <label className="cs-field" htmlFor={`${id}-p`}>
            Profile
          </label>
          <select
            id={`${id}-p`}
            className="cs-select"
            value={profile}
            disabled={!profiles || profiles.length === 0}
            onChange={(e: React.ChangeEvent<HTMLSelectElement>) => { if (e.target.value) setProfile(e.target.value) }}
          >
            {profiles === null ? <option value="">Loading profiles...</option> : null}
            {profiles && profiles.length === 0 ? <option value="">No profiles found</option> : null}
            {(profiles || []).map(p => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
          {chosen && chosen.description ? <small className="cs-help">{chosen.description}</small> : null}
          <label className="cs-field" htmlFor={`${id}-v`}>
            Provider (optional)
          </label>
          <Input
            id={`${id}-v`}
            className="cs-input"
            value={provider}
            placeholder={(chosen && chosen.provider) || 'profile default'}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setProvider(e.target.value)}
          />
          <label className="cs-field" htmlFor={`${id}-d`}>
            Working directory (required)
          </label>
          <Input id={`${id}-d`} className="cs-input" value={cwd} required onChange={(e: React.ChangeEvent<HTMLInputElement>) => setCwd(e.target.value)} />
          <label className="cs-field" htmlFor={`${id}-m`}>
            First message (optional)
          </label>
          <Textarea
            id={`${id}-m`}
            className="cs-textarea"
            rows={3}
            maxLength={8000}
            value={message}
            onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setMessage(e.target.value)}
          />
          <label className="cs-field" htmlFor={`${id}-n`}>
            Session name (optional)
          </label>
          <Input
            id={`${id}-n`}
            className="cs-input"
            value={name}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setName(e.target.value)}
            aria-invalid={nameBad}
            aria-describedby={nameBad ? `${id}-ne` : undefined}
          />
          {nameBad ? (
            <small id={`${id}-ne`} className="cs-bad" role="alert">
              Letters, digits, dash and underscore only, starting with a letter or digit, up to 59 characters.
            </small>
          ) : null}
          <label className="cs-field" htmlFor={`${id}-o`}>
            Model (optional)
          </label>
          <Input
            id={`${id}-o`}
            className="cs-input"
            value={model}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setModel(e.target.value)}
            aria-invalid={!!modelBad}
            aria-describedby={modelBad ? `${id}-oe` : undefined}
          />
          <small className="cs-help">Leave empty to use the profile&apos;s model, or the provider&apos;s default.</small>
          {modelBad ? (
            <small id={`${id}-oe`} className="cs-bad" role="alert">
              {modelBad}
            </small>
          ) : null}
          <ErrorNotice className="cs-gap" message={error} />
        </form>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!ready} onClick={() => submit()}>
            {busy ? 'Starting...' : 'Start'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
