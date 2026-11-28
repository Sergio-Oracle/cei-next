'use client'

import { useEffect, useState } from 'react'
import api from '@/lib/api'
import { fmtScore } from '@/lib/format'
import { useToast } from '@/contexts/ToastContext'
import { StatsModal } from '@/app/dashboard/admin/exams/ExamToolbarModals'

interface ExamStat { title: string; avg_score: number; pass_rate: number; corrected: number }
interface RecentCorrection { student_name: string; exam_title: string; score: number | null; corrected_at: string }
interface ExamRow { id: number; title: string; status: string; is_makeup?: boolean; total: number; submitted: number; corrected: number; avg_score: number | null; pass_rate: number | null }
interface Ratios {
  students_per_proctor:    { participants: number; proctor_slots: number; exams_with_proctors: number; distinct_proctors: number; avg: number | null }
  students_per_exam:       { avg_eligible: number | null; avg_attempts: number | null; participation_rate: number | null; participants: number; total_eligible: number; exams_counted: number }
  students_per_grade:      { total_submitted: number; total_corrected: number; completion_rate: number | null }
  students_per_validation: { total_scored: number; total_validated: number; validation_rate: number | null }
}
interface Analytics {
  total_exams?: number; exams_held?: number; distinct_students?: number; total_attempts?: number; total_submitted?: number; total_corrected?: number
  overall_avg?: number | null; overall_pass_rate?: number | null
  status_counts?: Record<string, number>
  top_exams?: ExamStat[]; bottom_exams?: ExamStat[]; recent_corrections?: RecentCorrection[]
  exam_stats?: ExamRow[]
  students_by_formation?: { formation: string; count: number }[]
  ratios?: Ratios
}

const STATUS_LABELS: Record<string, { label: string; color: string }> = {
  active: { label: 'Actif', color: '#10b981' }, scheduled: { label: 'Planifié', color: '#3b82f6' },
  closed: { label: 'Terminé', color: '#64748b' }, draft: { label: 'Brouillon', color: '#f59e0b' },
}

function sc(v: number | null | undefined) {
  if (v == null) return '#64748b'
  return v >= 14 ? '#10b981' : v >= 10 ? '#3b82f6' : v >= 7 ? '#f59e0b' : '#ef4444'
}

export default function ProfessorAnalyticsPage() {
  const { error } = useToast()
  const [data, setData] = useState<Analytics>({})
  const [loading, setLoading] = useState(true)
  const [statsExam, setStatsExam] = useState<{ id: number; title: string } | null>(null)

  useEffect(() => { load() }, [])

  async function load() {
    setLoading(true)
    try { setData(await api.get<Analytics>('/api/professor/analytics')) }
    catch { error('Erreur de chargement des analytiques') }
    finally { setLoading(false) }
  }

  const statusCounts = data.status_counts ?? {}
  const passRate = data.overall_pass_rate ?? 0
  const passDeg = Math.round(Math.min(passRate, 100) / 100 * 360)

  return (
    <div>
      <div className="page-header" style={{ marginBottom: 24 }}>
        <div>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <i className="fas fa-chart-bar" style={{ color: '#2563eb' }} />Analytique
          </h2>
          <p style={{ color: 'var(--text-muted)', margin: '4px 0 0', fontSize:17, display: 'flex', flexWrap: 'wrap', gap: '0 14px' }}>
            {Object.entries(statusCounts).map(([s, n]) => {
              const st = STATUS_LABELS[s] ?? { label: s, color: '#94a3b8' }
              return (
                <span key={s} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: st.color, display: 'inline-block' }} />
                  {st.label} <strong>{n}</strong>
                </span>
              )
            })}
          </p>
        </div>
        <button className="btn btn-secondary" onClick={load}><i className="fas fa-rotate" /> Actualiser</button>
      </div>

      {loading ? (
        <div style={{ textAlign: 'center', padding: '80px 24px' }}>
          <i className="fas fa-spinner fa-spin" style={{ fontSize: 35, color: 'var(--primary)', display: 'block', marginBottom: 14 }} />
          <span style={{ color: 'var(--text-muted)', fontSize:17 }}>Chargement…</span>
        </div>
      ) : (
        <>
          {/* ── KPI Cards ── */}
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 24 }}>
            {[
              { icon: 'fa-laptop-code',    label: 'Examens tenus',     value: data.exams_held ?? 0,         note: `sur ${data.total_exams ?? 0} créé(s)`, color: '#2563eb', bg: '#eff6ff' },
              { icon: 'fa-users',           label: 'Étudiants ayant composé', value: data.distinct_students ?? data.total_attempts ?? 0, note: `${data.total_attempts ?? 0} copies au total (un étudiant qui passe 2 examens fait 2 copies)`, color: '#2563eb', bg: '#eff6ff' },
              { icon: 'fa-clipboard-check', label: 'Copies corrigées',  value: data.total_corrected ?? 0,   note: `sur ${data.total_submitted ?? 0} copie(s) rendue(s)`, color: '#2563eb', bg: '#eff6ff' },
              { icon: 'fa-star',            label: 'Moyenne',           value: data.overall_avg != null ? `${fmtScore(data.overall_avg)}/20` : '—', note: 'de toutes les copies corrigées', color: '#2563eb', bg: '#eff6ff' },
              { icon: 'fa-trophy',          label: 'Taux de réussite',  value: data.overall_pass_rate != null ? `${data.overall_pass_rate}%` : '—', note: 'copies à 10/20 ou plus', color: '#2563eb', bg: '#eff6ff' },
            ].map(({ icon, label, value, note, color, bg }) => (
              <div key={label} style={{ flex: '1 1 130px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 18px' }}>
                <div style={{ width: 36, height: 36, borderRadius: 8, background: bg, display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 8 }}>
                  <i className={`fas ${icon}`} style={{ color, fontSize: 17 }} />
                </div>
                <div style={{ fontSize:24, fontWeight: 800, color: '#1e3a8a' }}>{value}</div>
                <div style={{ fontSize:13, color: '#64748b', textTransform: 'uppercase', letterSpacing: '.05em', marginTop: 2 }}>{label}</div>
                {note && <div style={{ fontSize:12, color: '#94a3b8', marginTop: 3 }}>{note}</div>}
              </div>
            ))}
          </div>

          {/* Étudiants ayant composé, par filière : le total est celui de la carte « Étudiants ayant composé » */}
          {(data.students_by_formation ?? []).length > 1 && (
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 16px', marginBottom: 20 }}>
              <div style={{ fontSize:13, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 10 }}>Étudiants ayant composé, par filière</div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                {(data.students_by_formation ?? []).map(f => (
                  <div key={f.formation} style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: '8px 14px' }}>
                    <span style={{ fontSize:18, fontWeight: 800, color: '#1e3a8a' }}>{f.count}</span> <span style={{ fontSize:13.5, color: '#64748b' }}>{f.formation}</span>
                  </div>
                ))}
                <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 10, padding: '8px 14px' }}>
                  <span style={{ fontSize:18, fontWeight: 800, color: '#1e3a8a' }}>{(data.students_by_formation ?? []).reduce((t, f) => t + f.count, 0)}</span> <span style={{ fontSize:13.5, color: '#1d4ed8', fontWeight: 600 }}>au total</span>
                </div>
              </div>
            </div>
          )}

          {/* ── Ratios (Retour #21) ── */}
          {data.ratios && (
            <div style={{ marginBottom: 24 }}>
              <h3 style={{ margin: '0 0 12px', fontSize:15.5, fontWeight: 700, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '.05em', display: 'flex', alignItems: 'center', gap: 7 }}>
                <i className="fas fa-scale-balanced" style={{ color: '#0d9488' }} />Ratios
              </h3>
              <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 14 }}>
                {[
                  {
                    icon: 'fa-user-shield', color: '#0d9488', bg: '#ccfbf1',
                    label: 'Étudiants par surveillant',
                    value: data.ratios.students_per_proctor.avg != null ? data.ratios.students_per_proctor.avg : '—',
                    caption: `${data.ratios.students_per_proctor.participants} copies surveillées pour ${data.ratios.students_per_proctor.proctor_slots} affectation(s) de surveillant (un surveillant par examen), sur ${data.ratios.students_per_proctor.exams_with_proctors} examen(s)`,
                  },
                  {
                    icon: 'fa-laptop-code', color: '#2563eb', bg: '#dbeafe',
                    label: 'Participation des inscrits',
                    value: data.ratios.students_per_exam.participation_rate != null ? `${data.ratios.students_per_exam.participation_rate}%` : '—',
                    caption: `${data.ratios.students_per_exam.participants} des ${data.ratios.students_per_exam.total_eligible} étudiants inscrits aux UE de ces examens ont composé au moins un examen (${data.ratios.students_per_exam.exams_counted} examen(s) tenu(s))`,
                  },
                  {
                    icon: 'fa-clipboard-check', color: '#10b981', bg: '#d1fae5',
                    label: 'Copies notées',
                    value: data.ratios.students_per_grade.completion_rate != null ? `${data.ratios.students_per_grade.completion_rate}%` : '—',
                    caption: `${data.ratios.students_per_grade.total_corrected} corrigée(s) sur ${data.ratios.students_per_grade.total_submitted} rendue(s)`,
                  },
                ].map(({ icon, color, bg, label, value, caption }) => (
                  <div key={label} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 16px' }}>
                    <div style={{ width: 32, height: 32, borderRadius: 8, background: bg, display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 8 }}>
                      <i className={`fas ${icon}`} style={{ color, fontSize: 16 }} />
                    </div>
                    <div style={{ fontSize:24, fontWeight: 800, color: '#1e3a8a' }}>{value}</div>
                    <div style={{ fontSize:13, color: 'var(--text)', fontWeight: 600, marginTop: 2 }}>{label}</div>
                    <div style={{ fontSize:12.5, color: '#94a3b8', marginTop: 3, lineHeight: 1.4 }}>{caption}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ── Graphiques CSS ── */}
          {(data.total_corrected ?? 0) > 0 && (
            <div className="grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 20 }}>
              {/* Réussite / Échec — donut CSS */}
              <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, padding: '18px 20px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
                <p style={{ margin: 0, fontSize:15.5, fontWeight: 700, color: 'var(--text)', alignSelf: 'flex-start', display: 'flex', alignItems: 'center', gap: 7 }}>
                  <i className="fas fa-chart-pie" style={{ color: '#10b981' }} />Réussite / Échec
                </p>
                <div style={{ position: 'relative', width: 140, height: 140, borderRadius: '50%',
                  background: `conic-gradient(#10b981 ${passDeg}deg, #ef4444 ${passDeg}deg)` }}>
                  <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%,-50%)',
                    width: 88, height: 88, borderRadius: '50%', background: 'var(--surface)',
                    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
                    <span style={{ fontSize:24, fontWeight: 800, color: passRate >= 50 ? '#10b981' : '#ef4444' }}>{passRate}%</span>
                    <span style={{ fontSize:11, color: '#94a3b8', textTransform: 'uppercase' }}>réussite</span>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 14 }}>
                  <span style={{ fontSize:14.5, color: '#475569', display: 'flex', alignItems: 'center', gap: 5 }}>
                    <span style={{ width: 10, height: 10, borderRadius: 2, background: '#10b981', display: 'inline-block' }} />Réussite (≥10)
                  </span>
                  <span style={{ fontSize:14.5, color: '#475569', display: 'flex', alignItems: 'center', gap: 5 }}>
                    <span style={{ width: 10, height: 10, borderRadius: 2, background: '#ef4444', display: 'inline-block' }} />Échec (&lt;10)
                  </span>
                </div>
              </div>

              {/* Examens — synthèse */}
              <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, padding: '18px 20px' }}>
                <p style={{ margin: '0 0 14px', fontSize:15.5, fontWeight: 700, color: 'var(--text)', display: 'flex', alignItems: 'center', gap: 7 }}>
                  <i className="fas fa-chart-bar" style={{ color: '#2563eb' }} />Synthèse des examens
                </p>
                {[
                  { label: 'Soumissions / Tentatives', ratio: data.total_attempts ? (data.total_submitted ?? 0) / data.total_attempts : 0, a: data.total_submitted ?? 0, b: data.total_attempts ?? 0, color: '#2563eb' },
                  { label: 'Copies corrigées / Soumissions', ratio: data.total_submitted ? (data.total_corrected ?? 0) / data.total_submitted : 0, a: data.total_corrected ?? 0, b: data.total_submitted ?? 0, color: '#10b981' },
                  { label: 'Taux de réussite global', ratio: passRate / 100, a: passRate, b: 100, color: passRate >= 50 ? '#10b981' : '#f59e0b' },
                ].map(({ label, ratio, a, b, color }) => (
                  <div key={label} style={{ marginBottom: 14 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize:14.5, marginBottom: 4 }}>
                      <span style={{ color: '#64748b' }}>{label}</span>
                      <span style={{ fontWeight: 700, color }}>{a}/{b}</span>
                    </div>
                    <div style={{ height: 8, background: '#f1f5f9', borderRadius: 99 }}>
                      <div style={{ width: `${Math.min(ratio * 100, 100)}%`, height: '100%', background: color, borderRadius: 99, transition: 'width .4s' }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ── Top / Bottom examens ── */}
          {((data.top_exams ?? []).length > 0 || (data.bottom_exams ?? []).length > 0) && (
            <div className="grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 16 }}>
              <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 16 }}>
                <h3 style={{ margin: '0 0 12px', fontSize:15.5, fontWeight: 700, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '.05em', display: 'flex', alignItems: 'center', gap: 7 }}>
                  <i className="fas fa-trophy" style={{ color: '#f59e0b' }} />Meilleurs examens
                </h3>
                {(data.top_exams ?? []).length === 0
                  ? <p style={{ color: '#94a3b8', fontSize:14.5 }}>Min. 2 copies corrigées requises</p>
                  : <table style={{ width: '100%', borderCollapse: 'collapse' }}><tbody>
                    {(data.top_exams ?? []).map((exam, i) => (
                      <tr key={i} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '8px 10px', fontSize:15.5 }}><span style={{ marginRight: 6 }}>{i < 3 ? `${i + 1}.` : '•'}</span>{exam.title}</td>
                        <td style={{ padding: '8px 10px', fontWeight: 700, fontSize:15.5, color: sc(exam.avg_score), whiteSpace: 'nowrap' }}>{fmtScore(exam.avg_score)}/20</td>
                        <td style={{ padding: '8px 10px', fontSize:14.5, color: '#64748b', whiteSpace: 'nowrap' }}>{exam.pass_rate}%</td>
                      </tr>
                    ))}
                  </tbody></table>}
              </div>
              <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 16 }}>
                <h3 style={{ margin: '0 0 12px', fontSize:15.5, fontWeight: 700, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '.05em', display: 'flex', alignItems: 'center', gap: 7 }}>
                  <i className="fas fa-arrow-down" style={{ color: '#ef4444' }} />Moyennes les plus basses
                </h3>
                {(data.bottom_exams ?? []).length === 0
                  ? <p style={{ color: '#94a3b8', fontSize:14.5 }}>Min. 2 copies corrigées requises</p>
                  : <table style={{ width: '100%', borderCollapse: 'collapse' }}><tbody>
                    {(data.bottom_exams ?? []).map((exam, i) => (
                      <tr key={i} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '8px 10px', fontSize:15.5 }}><i className="fas fa-arrow-down" style={{ color: '#ef4444', marginRight: 6, fontSize: 12 }} />{exam.title}</td>
                        <td style={{ padding: '8px 10px', fontWeight: 700, fontSize:15.5, color: sc(exam.avg_score), whiteSpace: 'nowrap' }}>{fmtScore(exam.avg_score)}/20</td>
                        <td style={{ padding: '8px 10px', fontSize:14.5, color: '#64748b', whiteSpace: 'nowrap' }}>{exam.pass_rate}%</td>
                      </tr>
                    ))}
                  </tbody></table>}
              </div>
            </div>
          )}

          {/* ── Résultats par examen : chaque ligne ouvre l'analyse détaillée ── */}
          {(data.exam_stats ?? []).filter(e => e.total > 0).length > 0 && (
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 16, marginBottom: 20 }}>
              <h3 style={{ margin: '0 0 12px', fontSize:15.5, fontWeight: 700, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '.05em', display: 'flex', alignItems: 'center', gap: 7 }}>
                <i className="fas fa-list-check" style={{ color: '#2563eb' }} />Résultats par examen
              </h3>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 640 }}>
                  <thead>
                    <tr style={{ background: '#f8fafc' }}>
                      {['Examen', 'Statut', 'Participants', 'Corrigées', 'Moyenne', 'Réussite', ''].map(h => (
                        <th key={h} style={{ padding: '8px 10px', textAlign: 'left', fontSize:13, color: '#64748b', fontWeight: 700, textTransform: 'uppercase', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {(data.exam_stats ?? []).filter(e => e.total > 0).sort((a, b) => b.id - a.id).map(e => (
                      <tr key={e.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '8px 10px', fontSize:15.5, fontWeight: 600 }}>{e.title}{e.is_makeup && <span style={{ marginLeft: 8, fontSize:12, fontWeight: 600, color: '#b45309', background: '#fef3c7', borderRadius: 6, padding: '2px 7px' }}>Rattrapage</span>}</td>
                        <td style={{ padding: '8px 10px', fontSize:14.5, color: '#64748b' }}>{STATUS_LABELS[e.status]?.label ?? e.status}</td>
                        <td style={{ padding: '8px 10px', fontSize:15.5 }}>{e.total}</td>
                        <td style={{ padding: '8px 10px', fontSize:15.5 }}>{e.corrected}<span style={{ color: '#94a3b8', fontSize:13 }}> / {e.submitted}</span></td>
                        <td style={{ padding: '8px 10px', fontSize:15.5, fontWeight: 700, color: e.avg_score != null ? sc(e.avg_score) : '#94a3b8' }}>{e.avg_score != null ? `${fmtScore(e.avg_score)}/20` : '—'}</td>
                        <td style={{ padding: '8px 10px', fontSize:15.5 }}>{e.pass_rate != null ? `${e.pass_rate}%` : '—'}</td>
                        <td style={{ padding: '8px 10px', textAlign: 'right' }}>
                          <button onClick={() => setStatsExam({ id: e.id, title: e.title })} style={{ background: '#eff6ff', border: '1px solid #bfdbfe', color: '#1d4ed8', borderRadius: 8, padding: '6px 12px', fontSize:14, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                            <i className="fas fa-chart-bar" style={{ marginRight: 6 }} />Voir l&apos;analyse
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {statsExam && <StatsModal examId={statsExam.id} examTitle={statsExam.title} onClose={() => setStatsExam(null)} />}

          {/* ── Corrections récentes ── */}
          {(data.recent_corrections ?? []).length > 0 && (
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 16 }}>
              <h3 style={{ margin: '0 0 12px', fontSize:15.5, fontWeight: 700, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '.05em', display: 'flex', alignItems: 'center', gap: 7 }}>
                <i className="fas fa-clock" style={{ color: '#2563eb' }} />Corrections récentes (10 dernières)
              </h3>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr style={{ background: '#f8fafc' }}>
                  {['Étudiant','Examen','Note','Date'].map(h => (
                    <th key={h} style={{ padding: '8px 10px', textAlign: 'left', fontSize:13, color: '#64748b', fontWeight: 700, textTransform: 'uppercase', borderBottom: '1px solid var(--border)' }}>{h}</th>
                  ))}
                </tr></thead>
                <tbody>
                  {(data.recent_corrections ?? []).map((c, i) => (
                    <tr key={i} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '7px 10px', fontSize:15.5, fontWeight: 600 }}>{c.student_name}</td>
                      <td style={{ padding: '7px 10px', fontSize:15.5, color: '#64748b' }}>{c.exam_title}</td>
                      <td style={{ padding: '7px 10px', fontSize:15.5, fontWeight: 700, color: sc(c.score) }}>
                        {c.score != null ? `${fmtScore(c.score)}/20` : <span style={{ color: '#94a3b8', fontWeight: 400 }}>—</span>}
                      </td>
                      <td style={{ padding: '7px 10px', fontSize:13, color: '#94a3b8', whiteSpace: 'nowrap' }}>
                        {c.corrected_at ? new Date(c.corrected_at).toLocaleString('fr-FR', { day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit' }) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {!data.total_exams && (
            <div className="card" style={{ textAlign: 'center', padding: 60 }}>
              <i className="fas fa-chart-bar" style={{ fontSize: 44, color: 'var(--text-muted)', display: 'block', marginBottom: 14, opacity: .3 }} />
              <p style={{ margin: '0 0 6px', fontWeight: 600 }}>Aucune donnée analytique disponible</p>
              <p style={{ color: 'var(--text-muted)', fontSize:15.5, margin: 0 }}>Créez des examens en ligne et corrigez des copies pour voir les statistiques.</p>
            </div>
          )}
        </>
      )}
    </div>
  )
}
