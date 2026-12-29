'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import api from '@/lib/api'
import { errMsg } from '@/lib/errors'
import { useProgressive } from '@/lib/useProgressive'
import ShowMore from '@/components/ui/ShowMore'

/* Enregistrements vidéo d'un examen — administrateur, responsable d'examen et enseignant.
   Les droits sont appliqués par le serveur (/video_recordings) : l'enseignant ne reçoit que les vidéos
   des examens qu'il a créés ou dont il est affecté à l'EC. Lecture seule dans le navigateur. */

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

const TYPES: Record<string, { icon: string; label: string }> = {
  'individuel':     { icon: 'fa-user',        label: 'Individuel' },
  'groupe-caméra':  { icon: 'fa-video',       label: 'Caméra de groupe' },
  'groupe-écran':   { icon: 'fa-desktop',     label: 'Écran de groupe' },
  'grille-caméras': { icon: 'fa-table-cells', label: 'Grille caméras' },
  'grille-écrans':  { icon: 'fa-table-cells', label: 'Grille écrans' },
  'salle':          { icon: 'fa-door-open',   label: 'Salle' },
}
const STATUS: Record<string, string> = { in_progress: 'En cours', submitted: 'Soumis', banned: 'Exclu', auto_submitted: 'Auto-soumis' }

const fmt = (iso?: string | null) => iso ? new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'

export default function ExamRecordingsModal({ examId, examTitle, onClose }: { examId: number; examTitle: string; onClose: () => void }) {
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const [type, setType] = useState('')
  const [q, setQ] = useState('')
  const [playing, setPlaying] = useState<Video | null>(null)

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

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.55)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: 'var(--surface)', borderRadius: 14, width: 'min(980px, 100%)', maxHeight: '92vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', border: '1px solid var(--border)' }}>
        {/* En-tête */}
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 12 }}>
          <i className="fas fa-film" style={{ color: '#1e3a8a', fontSize: 20 }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 17 }}>Enregistrements vidéo</div>
            <div style={{ fontSize: 13.5, color: '#64748b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{examTitle}</div>
          </div>
          <button onClick={load} disabled={loading} title="Actualiser" style={{ padding: '7px 12px', background: 'var(--surface)', border: '1px solid #bfdbfe', borderRadius: 8, color: '#1e3a8a', fontWeight: 600, fontSize: 14, cursor: 'pointer' }}>
            <i className={`fas fa-sync-alt ${loading ? 'fa-spin' : ''}`} /> Actualiser
          </button>
          <button onClick={onClose} aria-label="Fermer" style={{ border: 'none', background: 'transparent', fontSize: 22, cursor: 'pointer', color: '#64748b' }}>
            <i className="fas fa-xmark" />
          </button>
        </div>

        <div style={{ overflowY: 'auto', padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Lecteur */}
          {playing && (
            <div style={{ background: '#0f172a', borderRadius: 12, overflow: 'hidden' }}>
              {playing.url ? (
                <video key={playing.key} src={playing.url} controls autoPlay controlsList="nodownload" disablePictureInPicture
                  onContextMenu={e => e.preventDefault()} style={{ width: '100%', maxHeight: '52vh', display: 'block', background: '#000' }} />
              ) : (
                <div style={{ color: '#cbd5e1', padding: 24, textAlign: 'center' }}>Lien expiré : cliquez sur « Actualiser ».</div>
              )}
              <div style={{ color: '#e2e8f0', fontSize: 14, padding: '8px 14px', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <span><strong>{playing.student_name}</strong> · {TYPES[playing.rec_type]?.label ?? playing.rec_type}</span>
                <button onClick={() => setPlaying(null)} style={{ background: 'transparent', border: 'none', color: '#93c5fd', cursor: 'pointer', fontWeight: 600 }}>Fermer le lecteur</button>
              </div>
            </div>
          )}

          {loading && !data ? (
            <div style={{ textAlign: 'center', padding: 30, color: '#64748b' }}><i className="fas fa-spinner fa-spin" /> Chargement…</div>
          ) : (
            <>
              {data?.error && (
                <div style={{ background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', borderRadius: 8, padding: '10px 14px', fontSize: 14 }}>
                  <i className="fas fa-triangle-exclamation" /> {data.error}
                </div>
              )}
              {videos.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '34px 16px', color: '#64748b' }}>
                  <i className="fas fa-video-slash" style={{ fontSize: 38, opacity: .5, marginBottom: 12, display: 'block' }} />
                  <div style={{ fontWeight: 600, fontSize: 16, color: '#334155' }}>Aucun enregistrement pour cet examen</div>
                  <div style={{ fontSize: 14, marginTop: 6 }}>Les vidéos sont créées pendant l&apos;examen, lorsque l&apos;enregistrement est lancé depuis la surveillance.</div>
                </div>
              ) : (
                <>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                    <input value={q} onChange={e => setQ(e.target.value)} placeholder="Rechercher un étudiant…"
                      style={{ flex: '1 1 220px', padding: '8px 12px', border: '1px solid var(--border)', borderRadius: 8, fontSize: 14.5, background: 'var(--surface)', color: 'inherit' }} />
                    <select value={type} onChange={e => setType(e.target.value)}
                      style={{ padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 8, fontSize: 14.5, background: 'var(--surface)', color: 'inherit' }}>
                      <option value="">Tous les types</option>
                      {types.map(t => <option key={t} value={t}>{TYPES[t]?.label ?? t}</option>)}
                    </select>
                    <span style={{ fontSize: 13.5, color: '#64748b' }}>
                      {filtered.length} vidéo(s){data?.attempts_total ? ` · ${data.attempts_total} étudiant(s) ayant composé` : ''}
                    </span>
                  </div>

                  {pg.shown.map(v => {
                    const t = TYPES[v.rec_type] ?? TYPES['individuel']
                    const active = playing?.key === v.key
                    return (
                      <div key={v.key} style={{ border: `1px solid ${active ? '#1e3a8a' : 'var(--border)'}`, borderRadius: 10, padding: '11px 14px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                        <div style={{ width: 40, height: 40, borderRadius: 9, background: '#eff6ff', color: '#1e3a8a', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                          <i className={`fas ${t.icon}`} />
                        </div>
                        <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                          <div style={{ fontWeight: 700, fontSize: 15.5 }}>
                            {v.student_name}
                            <span style={{ marginLeft: 8, fontSize: 12, fontWeight: 600, padding: '2px 8px', borderRadius: 99, background: '#eff6ff', color: '#1e3a8a' }}>{t.label}</span>
                            {v.student_status && STATUS[v.student_status] && <span style={{ marginLeft: 6, fontSize: 12, color: '#64748b' }}>{STATUS[v.student_status]}</span>}
                          </div>
                          <div style={{ fontSize: 13, color: '#64748b', marginTop: 2 }}>
                            {fmt(v.last_modified)}{v.size_mb ? ` · ${v.size_mb} Mo` : ''}
                            {v.started_at ? ` · début ${fmt(v.started_at)}` : ''}
                          </div>
                        </div>
                        <button onClick={() => setPlaying(v)} disabled={!v.url}
                          style={{ padding: '7px 14px', background: '#1e3a8a', color: '#fff', border: 'none', borderRadius: 8, fontWeight: 600, fontSize: 14.5, cursor: v.url ? 'pointer' : 'not-allowed', opacity: v.url ? 1 : .5 }}>
                          <i className="fas fa-play" /> Lire
                        </button>
                      </div>
                    )
                  })}
                  <ShowMore pg={pg} label="vidéos" />
                  <div style={{ fontSize: 12.5, color: '#94a3b8', textAlign: 'center' }}>
                    <i className="fas fa-circle-info" /> Les liens sont valables 4 h ; « Actualiser » les renouvelle. Votre consultation est enregistrée.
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
