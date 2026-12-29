'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import api from '@/lib/api'
import { errMsg } from '@/lib/errors'
import { useProgressive } from '@/lib/useProgressive'
import ShowMore from '@/components/ui/ShowMore'

/* Enregistrements vidéo d'un examen — administrateur, responsable d'examen et enseignant.
   Les droits sont appliqués par le serveur (/video_recordings) : l'enseignant ne reçoit que les vidéos
   des examens qu'il a créés ou dont il est affecté à l'EC.
   Présentation : une carte avec une ligne par vidéo (« Regarder » / « Télécharger ») ; « Regarder » ouvre
   le lecteur en haut, avec « Télécharger » et « Fermer ». */

type Video = {
  key: string
  filename: string
  size_mb?: number
  last_modified?: string | null
  attempt_id?: number | null
  student_name: string
  student_status?: string
  started_at?: string | null
  submitted_at?: string | null
  url?: string | null
  rec_type: string
  grid_part?: string | null
}
type Data = { videos: Video[]; attempts_total?: number; recorded_count?: number; error?: string }

const TYPES: Record<string, string> = {
  'individuel': 'Caméra de l’étudiant',
  'groupe-caméra': 'Caméra de groupe',
  'groupe-écran': 'Écran de groupe',
  'grille-caméras': 'Grille des caméras',
  'grille-écrans': 'Grille des écrans',
  'salle': 'Salle',
}
const STATUS: Record<string, string> = { in_progress: 'En cours', submitted: 'Soumis', banned: 'Exclu', auto_submitted: 'Auto-soumis' }

const fmtDate = (iso?: string | null) => iso
  ? new Date(iso).toLocaleString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  : ''
const fmtDur = (sec: number) => {
  const m = Math.floor(sec / 60), s = Math.round(sec % 60)
  return m > 0 ? `${m} min ${s} s` : `${s} s`
}
const fmtSize = (mb?: number) => !mb ? '' : mb < 1 ? `${Math.round(mb * 1024)} Ko` : mb >= 1024 ? `${(mb / 1024).toFixed(1)} Go` : `${mb.toFixed(mb < 10 ? 1 : 0)} Mo`

const OUTLINE: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 14px', background: 'var(--surface)', border: '1px solid #cbd5e1',
  borderRadius: 8, fontSize: 14.5, fontWeight: 500, color: 'inherit', cursor: 'pointer', textDecoration: 'none', whiteSpace: 'nowrap',
}

export default function ExamRecordingsModal({ examId, examTitle, onClose }: { examId: number; examTitle: string; onClose: () => void }) {
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const [type, setType] = useState('')
  const [q, setQ] = useState('')
  const [playing, setPlaying] = useState<Video | null>(null)
  const [duration, setDuration] = useState<number | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setData(await api.get<Data>(`/api/online_exams/${examId}/video_recordings`))
    } catch (e: unknown) {
      setData({ videos: [], error: errMsg(e) })
    } finally { setLoading(false) }
  }, [examId])
  useEffect(() => { load() }, [load])

  const videos = data?.videos ?? []
  const types = useMemo(() => Array.from(new Set(videos.map(v => v.rec_type))), [videos])
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase()
    return videos.filter(v => (!type || v.rec_type === type) && (!s || v.student_name.toLowerCase().includes(s) || v.filename.toLowerCase().includes(s)))
  }, [videos, type, q])
  const pg = useProgressive(filtered)

  // Le lien se renouvelle à l'actualisation : le lecteur garde la vidéo ouverte avec son nouveau lien.
  const current = playing ? (videos.find(v => v.key === playing.key) ?? playing) : null
  const label = (v: Video) => v.rec_type === 'individuel' ? v.student_name : v.student_name || (TYPES[v.rec_type] ?? v.rec_type)

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.5)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div onClick={e => e.stopPropagation()}
        style={{ background: 'var(--bg, #fff)', borderRadius: 16, width: 'min(1100px, 100%)', maxHeight: '94vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', border: '1px solid var(--border)' }}>

        {/* Titre de page */}
        <div style={{ padding: '22px 28px 8px', display: 'flex', alignItems: 'flex-start', gap: 14 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2 style={{ margin: 0, fontSize: 26, fontWeight: 700 }}>Enregistrements</h2>
            <p style={{ margin: '6px 0 0', color: '#64748b', fontSize: 15 }}>
              Les vidéos de l&apos;examen « {examTitle} ». Votre consultation est enregistrée.
            </p>
          </div>
          <button onClick={load} disabled={loading} style={OUTLINE}>
            <i className={`fas fa-sync-alt ${loading ? 'fa-spin' : ''}`} /> Actualiser
          </button>
          <button onClick={onClose} aria-label="Fermer" style={{ ...OUTLINE, padding: '7px 11px' }}>
            <i className="fas fa-xmark" />
          </button>
        </div>

        <div style={{ overflowY: 'auto', padding: '14px 28px 26px', display: 'flex', flexDirection: 'column', gap: 18 }}>

          {/* Lecteur (carte) */}
          {current && (
            <div style={{ border: '1px solid var(--border)', borderRadius: 14, padding: 18, background: 'var(--surface)' }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
                <div style={{ flex: '1 1 260px', minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: 17 }}>{label(current)}</div>
                  <div style={{ fontSize: 14, color: '#64748b', marginTop: 2 }}>
                    {[TYPES[current.rec_type] ?? current.rec_type, fmtDate(current.last_modified), STATUS[current.student_status ?? ''], duration ? fmtDur(duration) : ''].filter(Boolean).join(' · ')}
                  </div>
                </div>
                {current.url && (
                  <a href={current.url} download={current.filename} style={OUTLINE}><i className="fas fa-download" /> Télécharger</a>
                )}
                <button onClick={() => { setPlaying(null); setDuration(null) }} style={{ ...OUTLINE, border: '1px solid transparent', background: 'transparent' }}>
                  <i className="fas fa-xmark" /> Fermer
                </button>
              </div>
              {current.url ? (
                <video key={current.key} src={current.url} controls autoPlay playsInline
                  onLoadedMetadata={e => setDuration(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : null)}
                  style={{ width: '100%', maxHeight: '60vh', display: 'block', background: '#0f172a', borderRadius: 10 }} />
              ) : (
                <div style={{ background: '#0f172a', color: '#cbd5e1', borderRadius: 10, padding: 30, textAlign: 'center' }}>
                  Lien expiré : cliquez sur « Actualiser ».
                </div>
              )}
            </div>
          )}

          {loading && !data ? (
            <div style={{ textAlign: 'center', padding: 30, color: '#64748b' }}><i className="fas fa-spinner fa-spin" /> Chargement…</div>
          ) : (
            <>
              {data?.error && (
                <div style={{ background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', borderRadius: 10, padding: '10px 14px', fontSize: 14.5 }}>
                  <i className="fas fa-triangle-exclamation" /> {data.error}
                </div>
              )}

              {videos.length === 0 ? (
                <div style={{ border: '1px solid var(--border)', borderRadius: 14, padding: '36px 18px', textAlign: 'center', color: '#64748b', background: 'var(--surface)' }}>
                  <i className="fas fa-video-slash" style={{ fontSize: 36, opacity: .5, marginBottom: 12, display: 'block' }} />
                  <div style={{ fontWeight: 600, fontSize: 16.5, color: '#334155' }}>Aucun enregistrement pour cet examen</div>
                  <div style={{ fontSize: 14.5, marginTop: 6 }}>Les vidéos sont créées pendant l&apos;examen, lorsque l&apos;enregistrement est lancé depuis la surveillance.</div>
                </div>
              ) : (
                <>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                    <input value={q} onChange={e => setQ(e.target.value)} placeholder="Rechercher un étudiant…"
                      style={{ flex: '1 1 240px', padding: '9px 13px', border: '1px solid #cbd5e1', borderRadius: 8, fontSize: 14.5, background: 'var(--surface)', color: 'inherit' }} />
                    <select value={type} onChange={e => setType(e.target.value)}
                      style={{ padding: '9px 11px', border: '1px solid #cbd5e1', borderRadius: 8, fontSize: 14.5, background: 'var(--surface)', color: 'inherit' }}>
                      <option value="">Tous les types</option>
                      {types.map(t => <option key={t} value={t}>{TYPES[t] ?? t}</option>)}
                    </select>
                    <span style={{ fontSize: 14, color: '#64748b' }}>
                      {filtered.length} vidéo{filtered.length > 1 ? 's' : ''}{data?.attempts_total ? ` · ${data.attempts_total} étudiant${data.attempts_total > 1 ? 's' : ''}` : ''}
                    </span>
                  </div>

                  {/* Carte-liste : une ligne par vidéo */}
                  <div style={{ border: '1px solid var(--border)', borderRadius: 14, background: 'var(--surface)', padding: '0 20px' }}>
                    {pg.shown.map((v, i) => {
                      const active = current?.key === v.key
                      const meta = [fmtSize(v.size_mb), v.started_at ? `début ${fmtDate(v.started_at)}` : '', v.submitted_at ? `remis ${fmtDate(v.submitted_at)}` : ''].filter(Boolean).join(' · ')
                      return (
                        <div key={v.key} style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '16px 0', borderTop: i === 0 ? 'none' : '1px solid var(--border)' }}>
                          <div style={{ flex: '1 1 300px', minWidth: 0 }}>
                            <div style={{ fontSize: 16, lineHeight: 1.4 }}>
                              <strong style={{ fontWeight: 600 }}>{label(v)}</strong>
                              <span style={{ color: '#64748b' }}> · {TYPES[v.rec_type] ?? v.rec_type}{v.last_modified ? ` · ${fmtDate(v.last_modified)}` : ''}{STATUS[v.student_status ?? ''] ? ` · ${STATUS[v.student_status ?? '']}` : ''}</span>
                            </div>
                            {meta && <div style={{ fontSize: 14, color: '#64748b', marginTop: 3 }}>{meta}</div>}
                          </div>
                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <button onClick={() => { setPlaying(v); setDuration(null) }} disabled={!v.url}
                              style={{ ...OUTLINE, ...(active ? { borderColor: '#1e3a8a', color: '#1e3a8a' } : {}), opacity: v.url ? 1 : .5, cursor: v.url ? 'pointer' : 'not-allowed' }}>
                              <i className="far fa-circle-play" /> Regarder
                            </button>
                            {v.url && <a href={v.url} download={v.filename} style={OUTLINE}><i className="fas fa-download" /> Télécharger</a>}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                  <ShowMore pg={pg} label="vidéos" />
                  <div style={{ fontSize: 13, color: '#94a3b8', textAlign: 'center' }}>
                    Les liens sont valables 4 h ; « Actualiser » les renouvelle.
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
