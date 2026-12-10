'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import api from '@/lib/api'
import { useToast } from '@/contexts/ToastContext'
import { localInputToIso } from '@/lib/datetime'
import { errMsg } from '@/lib/errors'

interface Candidate {
  id: number; name: string; email: string; absent: boolean; below_average: boolean; composed: boolean; score: number | null
  makeup: string | null; where: string | null; pending: string | null; in_target: boolean
}
interface CandidatesResponse { candidates: Candidate[]; total: number; priority_total: number; absent_total: number; below_total: number; composed_total: number }
interface Makeup { id: number; title: string; start_time: string; end_time: string; status: string; students: number; participants: number }

const fmt = (iso: string) =>
  new Date(iso).toLocaleString('fr-FR', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

const note = (x: number | null) => String(x).replace('.', ',')

/** Situation affichée : le DERNIER résultat connu (dernier rattrapage terminé où l'étudiant était convoqué, sinon l'examen d'origine). */
function situation(c: Candidate, adding: boolean): string {
  if (adding && c.in_target) return 'Déjà convoqué'
  if (c.pending) return `Convoqué au ${c.pending}, pas encore terminé`
  const at = c.where ? ` au ${c.where}` : ''
  if (c.absent) return `Absent${at}`
  if (c.below_average) return `Sous la moyenne${at} (${note(c.score)}/20)`
  return `A composé${at}${c.score != null ? ` (${note(c.score)}/20)` : ''}`
}

/** Rattrapage : une SESSION À PART (autre date, mêmes questions) pour les étudiants qui n'ont pas pu composer — absents, sans moyens de
 *  connexion, empêchés. Distinct des vagues : il ne modifie ni l'examen, ni ses vagues, ni les copies déjà rendues.
 *  Autant de rattrapages que nécessaire : depuis l'examen d'origine OU depuis un rattrapage (« Organiser un nouveau rattrapage »),
 *  les absents d'un rattrapage terminé sont de nouveau proposés. */
export default function ExamMakeupPanel({ examId, durationMinutes, makeupOfId, basePath, ended }: {
  examId: number; durationMinutes: number; makeupOfId?: number | null; basePath: string; ended: boolean
}) {
  const { success, error } = useToast()
  const isMakeup = !!makeupOfId
  const [makeups, setMakeups] = useState<Makeup[]>([])
  const [selfEnded, setSelfEnded] = useState(false)      // ce rattrapage est terminé : on n'y ajoute plus personne
  const [mode, setMode] = useState<'add' | 'new' | null>(null)
  const open = mode !== null
  const adding = mode === 'add'
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [search, setSearch] = useState('')
  const [everyone, setEveryone] = useState(false)
  const [data, setData] = useState<CandidatesResponse>({ candidates: [], total: 0, priority_total: 0, absent_total: 0, below_total: 0, composed_total: 0 })
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')

  const loadMakeups = useCallback(async () => {
    try {
      const list = (await api.get<{ makeups: Makeup[] }>(`/api/online_exams/${examId}/makeups`)).makeups || []
      const self = list.find(m => m.id === examId)
      setSelfEnded(!!self && new Date(self.end_time).getTime() <= Date.now())
      setMakeups(list)
    } catch { setMakeups([]) }
  }, [examId])
  useEffect(() => { loadMakeups() }, [loadMakeups])

  async function load(q = search, all = everyone) {
    setLoading(true)
    try {
      const params = new URLSearchParams({ limit: '500' })
      if (q.trim()) params.set('search', q.trim())
      if (all) params.set('include_composed', '1')
      setData(await api.get<CandidatesResponse>(`/api/online_exams/${examId}/makeup/candidates?${params.toString()}`))
    } catch (e: unknown) { error(errMsg(e) || 'Chargement impossible') } finally { setLoading(false) }
  }
  useEffect(() => { if (open) load(search, everyone) }, [open, everyone]) // eslint-disable-line react-hooks/exhaustive-deps

  const locked = (c: Candidate) => adding && c.in_target
  const selectable = data.candidates.filter(c => !locked(c))
  function toggle(id: number) {
    setPicked(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n })
  }
  const allShown = selectable.length > 0 && selectable.every(c => picked.has(c.id))
  function toggleAll() {
    setPicked(prev => {
      const n = new Set(prev)
      if (allShown) selectable.forEach(c => n.delete(c.id)); else selectable.forEach(c => n.add(c.id))
      return n
    })
  }
  function onStart(v: string) {
    setStart(v)
    if (v && !end) {
      const d = new Date(v)
      if (!isNaN(d.getTime())) {
        d.setMinutes(d.getMinutes() + Math.max(durationMinutes || 0, 5))
        const p = (x: number) => String(x).padStart(2, '0')
        setEnd(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`)
      }
    }
  }

  async function submit() {
    if (picked.size === 0) { error('Choisissez au moins un étudiant'); return }
    if (!adding && (!start || !end)) { error('Indiquez le début et la fin du rattrapage'); return }
    if (!confirm(`${adding ? 'Ajouter' : 'Convoquer'} ${picked.size} étudiant(s) ${adding ? 'à ce' : 'à un nouveau'} rattrapage ? Ils seront prévenus par notification et par e-mail.`)) return
    setBusy(true)
    try {
      if (adding) {
        await api.post(`/api/online_exams/${examId}/makeup_students`, { student_ids: Array.from(picked) })
        success('Étudiants ajoutés au rattrapage')
      } else {
        await api.post(`/api/online_exams/${examId}/makeups`, {
          student_ids: Array.from(picked), start_time: localInputToIso(start), end_time: localInputToIso(end),
        })
        success('Rattrapage organisé')
      }
      await loadMakeups()
      setPicked(new Set()); setStart(''); setEnd(''); setMode(null)
    } catch (e: unknown) { error(errMsg(e) || 'Opération impossible') } finally { setBusy(false) }
  }

  // Lien direct depuis la liste des examens (#rattrapage) : amène le bloc à l'écran
  useEffect(() => {
    if (typeof window === 'undefined' || window.location.hash !== '#rattrapage') return
    const t = setTimeout(() => document.getElementById('rattrapage')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 600)
    return () => clearTimeout(t)
  }, [])

  return (
    <div id="rattrapage" className="card" style={{ marginBottom: 24, scrollMarginTop: 80 }}>
      <div className="card-header">
        <h3 style={{ margin: 0 }}><i className="fa-solid fa-rotate-right" style={{ marginRight: 8 }} />Rattrapage</h3>
      </div>
      <div style={{ padding: '20px 24px' }}>
        {isMakeup ? (
          <p style={{ marginTop: 0, color: 'var(--text-muted)', fontSize: 15 }}>
            Cette session est un <strong>rattrapage</strong> : mêmes questions que l’examen d’origine, réservée aux étudiants convoqués.{' '}
            <Link href={`${basePath}/${makeupOfId}`}>Voir l’examen d’origine</Link>
            <br />Pour les étudiants qui n’ont pas pu faire ce rattrapage, organisez un <strong>nouveau rattrapage</strong> : les absents
            d’un rattrapage terminé sont de nouveau proposés en premier.
          </p>
        ) : (
          <p style={{ marginTop: 0, color: 'var(--text-muted)', fontSize: 15 }}>
            Convoquez les <strong>absents</strong> (qui n’ont pas pu se connecter pour composer) et les étudiants <strong>sous la moyenne</strong> (moins de 10/20) :
            ils sont proposés en premier. Le rattrapage est une <strong>session distincte</strong> : mêmes questions, autre date, uniquement pour les étudiants
            que vous convoquez. Il ne modifie ni l’examen, ni ses vagues, ni les copies déjà rendues.
          </p>
        )}

        {makeups.length > 0 && (
          <div style={{ overflowX: 'auto', marginBottom: 14 }}>
            <table className="table" style={{ width: '100%' }}>
              <thead><tr><th>Rattrapage</th><th>Créneau (heure locale)</th><th>Convoqués</th><th>Présents</th></tr></thead>
              <tbody>
                {makeups.map(m => (
                  <tr key={m.id}>
                    <td>{m.id === examId ? <><strong>{m.title}</strong> (cette session)</> : <Link href={`${basePath}/${m.id}`}><strong>{m.title}</strong></Link>}</td>
                    <td>{fmt(m.start_time)} → {new Date(m.end_time).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</td>
                    <td>{m.students}</td><td>{m.participants}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {!isMakeup && !ended && (
          <p style={{ color: 'var(--text-muted)', fontSize: 14.5, marginBottom: 0 }}>Le rattrapage s’organise une fois l’examen terminé.</p>
        )}

        {(isMakeup || ended) && !open && (
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {isMakeup && !selfEnded && (
              <button className="btn btn-primary" onClick={() => { setPicked(new Set()); setMode('add') }}>
                <i className="fas fa-user-plus" /> Ajouter des étudiants à ce rattrapage
              </button>
            )}
            <button className={`btn ${isMakeup && !selfEnded ? 'btn-secondary' : 'btn-primary'}`} onClick={() => { setPicked(new Set()); setMode('new') }}>
              <i className="fas fa-rotate-right" /> {isMakeup || makeups.length > 0 ? 'Organiser un nouveau rattrapage' : 'Organiser un rattrapage'}
            </button>
          </div>
        )}

        {open && (
          <>
            <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', marginBottom: 12 }}>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
                <input type="radio" checked={!everyone} onChange={() => setEveryone(false)} />
                Absents et sous la moyenne (moins de 10/20)
              </label>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
                <input type="radio" checked={everyone} onChange={() => setEveryone(true)} />
                Tous les inscrits (les autres suivent ; leur copie reste conservée)
              </label>
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
              <input className="form-control" style={{ maxWidth: 320 }} placeholder="Rechercher un nom ou un e-mail…" value={search}
                onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') load() }} />
              <button className="btn btn-secondary" onClick={() => load()} disabled={loading}><i className="fas fa-search" /> Rechercher</button>
              <span style={{ color: 'var(--text-muted)', fontSize: 14.5 }}>
                {data.absent_total.toLocaleString('fr-FR')} absent(s) · {data.below_total.toLocaleString('fr-FR')} sous la moyenne · <strong>{picked.size}</strong> convoqué(s)
              </span>
            </div>
            {selectable.length > 0 && (
              <div style={{ marginBottom: 10 }}>
                <button className="btn btn-secondary" onClick={() => setPicked(prev => { const n = new Set(prev); data.candidates.filter(c => !locked(c) && !c.pending && (c.absent || c.below_average)).forEach(c => n.add(c.id)); return n })}>
                  <i className="fas fa-check-double" /> Sélectionner tous les absents et les étudiants sous la moyenne
                </button>
              </div>
            )}
            <div style={{ maxHeight: 360, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 10 }}>
              {loading ? <div style={{ padding: 16 }}>Chargement…</div> : data.candidates.length === 0 ? (
                <div style={{ padding: 16, color: 'var(--text-muted)' }}>Aucun étudiant à afficher.</div>
              ) : (
                <table className="table" style={{ width: '100%', margin: 0 }}>
                  <thead><tr>
                    <th style={{ width: 44 }}><input type="checkbox" checked={allShown} onChange={toggleAll} aria-label="Tout sélectionner" /></th>
                    <th>Étudiant</th><th>E-mail</th><th>Situation</th>
                  </tr></thead>
                  <tbody>
                    {data.candidates.map(c => (
                      <tr key={c.id} onClick={() => { if (!locked(c)) toggle(c.id) }} style={{ cursor: locked(c) ? 'default' : 'pointer', opacity: locked(c) ? 0.55 : 1 }}>
                        <td><input type="checkbox" disabled={locked(c)} checked={picked.has(c.id)} onChange={() => toggle(c.id)} onClick={e => e.stopPropagation()} /></td>
                        <td><strong>{c.name}</strong></td><td>{c.email}</td>
                        <td>{situation(c, adding)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            {data.total > data.candidates.length && (
              <small style={{ color: 'var(--text-muted)' }}>Seuls les {data.candidates.length} premiers sont affichés : utilisez la recherche pour affiner.</small>
            )}
            {!adding && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14, marginTop: 16 }}>
                <div><label style={{ fontWeight: 600, fontSize: 15 }}>Début du rattrapage</label>
                  <input type="datetime-local" className="form-control" value={start} onChange={e => onStart(e.target.value)} /></div>
                <div><label style={{ fontWeight: 600, fontSize: 15 }}>Fin du rattrapage</label>
                  <input type="datetime-local" className="form-control" value={end} min={start || undefined} onChange={e => setEnd(e.target.value)} />
                  <small style={{ color: 'var(--text-muted)' }}>Au moins la durée de l’examen ({durationMinutes} min)</small></div>
              </div>
            )}
            <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
              <button className="btn btn-success" disabled={busy || picked.size === 0} onClick={submit}>
                <i className={`fas ${busy ? 'fa-spinner fa-spin' : 'fa-check'}`} /> {adding ? 'Ajouter à ce rattrapage' : 'Organiser le rattrapage'}
              </button>
              <button className="btn btn-secondary" onClick={() => setMode(null)}>Annuler</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
