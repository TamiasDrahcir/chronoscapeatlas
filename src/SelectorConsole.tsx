import { useEffect, useState } from 'react'
import { ArrowLeft, Check, Copy, LogOut, Plus, QrCode, RotateCcw, Trash2 } from 'lucide-react'
import QRCode from 'qrcode'
import type { Challenge } from './game'
import './AdminPanel.css'

const API = (import.meta.env.VITE_ADMIN_API_URL ?? '').trim().replace(/\/+$/, '')

type Edition = {
  code: string
  name: string
  challengeIds: string[]
  leaderboardVersion?: string | null
}

function makeCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = new Uint8Array(6)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join('')
}

export default function SelectorConsole({ token, onExit, onSignedOut }: { token: string; onExit: () => void; onSignedOut: () => void }) {
  const [editions, setEditions] = useState<Edition[]>([])
  const [challenges, setChallenges] = useState<Challenge[]>([])
  const [editing, setEditing] = useState<Edition | null>(null)
  const [name, setName] = useState('')
  const [code, setCode] = useState(makeCode)
  const [challengeIds, setChallengeIds] = useState<string[]>([])
  const [qr, setQr] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const call = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(`${API}${path}`, {
      ...init,
      headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${token}`, ...init.headers },
    })
    const body = await response.json().catch(() => ({})) as { error?: string; editions?: Edition[]; edition?: Edition; deleted?: string }
    if (!response.ok) throw new Error(body.error || `Request failed (${response.status}).`)
    return body
  }

  const load = async () => {
    setBusy(true)
    setError('')
    try {
      const [editionResult, challengeResult] = await Promise.all([
        call('/api/admin/editions'),
        call('/api/admin/challenges'),
      ])
      setEditions(editionResult.editions ?? [])
      setChallenges((challengeResult as { challenges?: Challenge[] }).challenges?.filter((item) => item.active !== false) ?? [])
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not load edition data.')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => { void load() }, [])

  const hookUrl = (editionCode: string) => `${window.location.origin}${window.location.pathname}?edition=${editionCode}`

  const selectEdition = (edition: Edition) => {
    setEditing(edition)
    setName(edition.name)
    setCode(edition.code)
    setChallengeIds(edition.challengeIds)
    setNotice('')
    setError('')
    void QRCode.toDataURL(hookUrl(edition.code), { width: 320, margin: 2 }).then(setQr).catch(() => setQr(''))
  }

  const startNew = () => {
    setEditing(null)
    setName('')
    setCode(makeCode())
    setChallengeIds([])
    setQr('')
    setNotice('')
    setError('')
  }

  const toggleChallenge = (id: string) => {
    setChallengeIds((current) => current.includes(id) ? current.filter((item) => item !== id) : current.length < 5 ? [...current, id] : current)
  }

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!name.trim() || challengeIds.length !== 5) {
      setError('Enter an edition name and select exactly 5 events.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const body = editing
        ? await call(`/api/admin/editions/${editing.code}`, { method: 'PUT', body: JSON.stringify({ code, name, challengeIds }) })
        : await call('/api/admin/editions', { method: 'POST', body: JSON.stringify({ code, name, challengeIds }) })
      const edition = body.edition
      if (edition) {
        setEditing(edition)
        setNotice(`Edition ${edition.code} saved.`)
        setQr(await QRCode.toDataURL(hookUrl(edition.code), { width: 320, margin: 2 }))
      }
      await load()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save the edition.')
    } finally {
      setBusy(false)
    }
  }

  const removeEdition = async (edition: Edition) => {
    if (!window.confirm(`Delete edition “${edition.name}” (${edition.code})? This cannot be undone.`)) return
    setBusy(true)
    setError('')
    try {
      await call(`/api/admin/editions/${edition.code}`, { method: 'DELETE' })
      setNotice(`Edition ${edition.code} deleted.`)
      startNew()
      await load()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not delete the edition.')
    } finally {
      setBusy(false)
    }
  }

  const copyHook = async (editionCode: string) => {
    try {
      await navigator.clipboard.writeText(hookUrl(editionCode))
      setNotice(`Link copied for ${editionCode}.`)
    } catch {
      setError('Could not copy the link.')
    }
  }

  const resetGeneral = async () => {
    if (!window.confirm('Reset the general leaderboard for everyone? This cannot be undone.')) return
    setBusy(true)
    setError('')
    try {
      await call('/api/admin/leaderboard/reset', { method: 'POST' })
      setNotice('General leaderboard reset. Players will clear their saved scores when they next open the game.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not reset the general leaderboard.')
    } finally { setBusy(false) }
  }

  const resetEdition = async (edition: Edition) => {
    if (!window.confirm(`Reset the leaderboard for edition ${edition.code}? This cannot be undone.`)) return
    setBusy(true)
    setError('')
    try {
      await call(`/api/admin/editions/${edition.code}/reset`, { method: 'POST' })
      setNotice(`Leaderboard reset for ${edition.code}.`)
      await load()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not reset the edition leaderboard.')
    } finally { setBusy(false) }
  }

  return <section className="admin-page">
    <div className="admin-page-head"><div><div className="admin-kicker"><QrCode size={15} /> SELECTOR WORKSPACE</div><h1>Shape the<br /><em>next edition.</em></h1></div><div className="admin-head-actions"><button className="secondary-button" onClick={onExit}><ArrowLeft size={15} /> Return to game</button><button className="admin-quiet-button" onClick={onSignedOut}><LogOut size={15} /> Sign out</button></div></div>
    {error && <div className="admin-alert admin-alert-error" role="alert">{error}</div>}{notice && <div className="admin-alert admin-alert-notice" role="status">{notice}</div>}
    <div className="selector-toolbar"><div><strong>{String(editions.length).padStart(2, '0')}</strong><span>editions</span></div><button className="secondary-button" onClick={() => void resetGeneral()} disabled={busy}><RotateCcw size={15} /> Reset general leaderboard</button><button className="primary-button" onClick={startNew}><Plus size={15} /> New edition</button></div>
    <div className="selector-grid">
      <div className="selector-list"><div className="selector-list-head"><span>EDITIONS</span><span>HOOK</span></div>{editions.map((edition) => <article className={`selector-row ${editing?.code === edition.code ? 'is-selected' : ''}`} key={edition.code}><button className="selector-row-main" onClick={() => selectEdition(edition)}><strong>{edition.name}</strong><small>{edition.code} · {edition.challengeIds.length} events</small></button><button className="admin-icon-button" aria-label={`Copy link for ${edition.name}`} onClick={() => void copyHook(edition.code)}><Copy size={15} /></button><button className="admin-icon-button" aria-label={`Reset leaderboard for ${edition.name}`} onClick={() => void resetEdition(edition)}><RotateCcw size={15} /></button><button className="admin-icon-button admin-delete-button" aria-label={`Delete ${edition.name}`} onClick={() => void removeEdition(edition)}><Trash2 size={15} /></button></article>)}{!editions.length && !busy && <p className="admin-empty">No editions yet. Create the first fixed assortment.</p>}</div>
      <form className="selector-editor" onSubmit={save}><div className="selector-editor-head"><div><span>{editing ? 'EDIT EDITION' : 'NEW EDITION'}</span><h2>{name || 'Name this edition.'}</h2></div>{editing && <button type="button" className="admin-icon-button admin-delete-button" aria-label="Delete edition" onClick={() => void removeEdition(editing)}><Trash2 size={15} /></button>}</div>
        <div className="selector-fields"><label className="admin-field"><span>EDITION NAME</span><input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} required /></label><label className="admin-field"><span>6-CHARACTER CODE</span><input value={code} maxLength={6} pattern="[A-Za-z0-9]{6}" disabled={Boolean(editing)} onChange={(event) => setCode(event.target.value.toUpperCase())} required /></label></div>
        <div className="selector-challenge-head"><strong>Choose 5 events</strong><span>{challengeIds.length} / 5</span></div><div className="selector-challenges">{challenges.map((challenge) => { const selected = challengeIds.includes(challenge.id); return <button type="button" className={`selector-challenge ${selected ? 'selected' : ''}`} key={challenge.id} onClick={() => toggleChallenge(challenge.id)}><img src={challenge.image} alt="" /><span><strong>{challenge.title}</strong><small>{challenge.place}</small></span>{selected && <Check size={16} />}</button> })}</div>
        {editing && <div className="selector-hook"><div>{qr ? <img src={qr} alt={`QR code for edition ${editing.code}`} /> : <div className="selector-qr-placeholder"><QrCode size={28} /></div>}<div><span>PLAYER HOOK</span><code>{hookUrl(editing.code)}</code><button type="button" className="secondary-button" onClick={() => void copyHook(editing.code)}><Copy size={15} /> Copy link</button></div></div></div>}
        <div className="admin-editor-actions"><button type="button" className="secondary-button" onClick={startNew}>Cancel</button><button className="primary-button" type="submit" disabled={busy || challengeIds.length !== 5}>{busy ? 'Saving…' : 'Save edition'} <Check size={15} /></button></div>
      </form>
    </div>
  </section>
}
