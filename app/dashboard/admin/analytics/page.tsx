'use client'

import { useEffect, useState } from 'react'
import api from '@/lib/api'
import { fmtScore } from '@/lib/format'
import { useToast } from '@/contexts/ToastContext'
import { StatsModal } from '@/app/dashboard/admin/exams/ExamToolbarModals'

interface AdminDashboard {
  total_users?: number
  total_students?: number
  total_professors?: number
  total_surveillants?: number
  total_autres?: number
  total_subjects?: number
  total_papers?: number
  total_corrected_papers?: number
  pending_reclamations?: number
}

interface ExamStat {
  title: string
  avg_score: number
  pass_rate: number
  corrected: number
}

interface RecentCorrection {
  student_name: string
  exam_title: string
  score: number | null
  corrected_at: string
}

interface ExamRow { id: number; title: string; status: string; is_makeup?: boolean; total: number; submitted: number; corrected: number; avg_score: number | null; pass_rate: number | null }
interface Ratios {
  students_per_proctor:    { participants: number; proctor_slots: number; exams_with_proctors: number; distinct_proctors: number; avg: number | null }
  students_per_exam:       { avg_eligible: number | null; avg_attempts: number | null; participation_rate: number | null; participants: number; total_eligible: number; exams_counted: number }
  students_per_grade:      { total_submitted: number; total_corrected: number; completion_rate: number | null }
  students_per_validation: { total_scored: number; total_validated: number; validation_rate: number | null }
}

interface ExamAnalytics {
  total_exams?: number
  exams_held?: number
  distinct_students?: number
  total_attempts?: number
  total_submitted?: number
  total_corrected?: number
  overall_avg?: number | null
  overall_pass_rate?: number | null
  status_counts?: Record<string, number>
  top_exams?: ExamStat[]
  bottom_exams?: ExamStat[]
  recent_corrections?: RecentCorrection[]
  exam_stats?: ExamRow[]
  students_by_formation?: { formation: string; count: number }[]
  ratios?: Ratios
}

const STATUS_LABELS: Record<string, { label: string; color: string }> = {
  active:    { label: 'Actif',      color: '#10b981' },
  scheduled: { label: 'Planifié',   color: '#3b82f6' },
  closed:    { label: 'Terminé',    color: '#64748b' },
  draft:     { label: 'Brouillon',  color: '#f59e0b' },
}

function scoreColor(v: number | null | undefined): string {
  if (v == null) return '#64748b'
  if (v >= 14)  return '#10b981'
  if (v >= 10)  return '#3b82f6'
  if (v >= 7)   return '#f59e0b'
  return '#ef4444'
}

export default function AdminAnalyticsPage() {
  const { error } = useToast()
  const [dash, setDash]   = useState<AdminDashboard>({})
  const [exams, setExams] = useState<ExamAnalytics>({})
  const [loading, setLoading] = useState(true)
  const [statsExam, setStatsExam] = useState<{ id: number; title: string } | null>(null)

  useEffect(() => { load() }, [])

  async function load() {
    setLoading(true)
    try {
      const [dashRes, examRes] = await Promise.allSettled([
        api.get<AdminDashboard>('/api/admin/dashboard'),
        api.get<ExamAnalytics>('/api/professor/analytics'),
      ])
      if (dashRes.status === 'fulfilled') setDash(dashRes.value)
      if (examRes.status === 'fulfilled') setExams(examRes.value)
    } catch { error('Erreur de chargement des analytiques') }
    finally { setLoading(false) }
  }

  const statusCounts = exams.status_counts ?? {}

  return (
    <div>
      {/* Header */}
      <div className="page-header" style={{ marginBottom: 24 }}>
        <div>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <i className="fas fa-chart-bar" style={{ color: 'var(--primary)' }} />Analytique
          </h2>
          <p style={{ color: 'var(--text-muted)', margin: '4px 0 0', fontSize:17 }}>
            Statistiques et analyses de la plateforme
          </p>
        </div>
        <button className="btn btn-secondary" onClick={load}>
          <i className="fas fa-rotate" /> Actualiser
        </button>
      </div>

      {loading ? (
        <div style={{ textAlign: 'center', padding: '80px 24px' }}>
          <i className="fas fa-spinner fa-spin" style={{ fontSize: 35, color: 'var(--primary)', display: 'block', marginBottom: 14 }} />
          <span style={{ color: 'var(--text-muted)', fontSize:17 }}>Chargement des analytiques…</span>
        </div>
      ) : (
        <>
          {/* Section utilisateurs */}
          <div style={{ marginBottom: 8 }}>
            <p style={{ fontSize:13, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '.08em', margin: '0 0 10px' }}>
              <i className="fas fa-users" style={{ marginRight: 6 }} />Utilisateurs de la plateforme
            </p>
            <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12, marginBottom: 20 }}>
              {[
                { icon: 'fa-users',              label: 'Total utilisateurs',  value: dash.total_users ?? 0,              note: (dash.total_autres ?? 0) > 0 ? `dont ${dash.total_autres} administrateur(s), responsable(s) d'examen et superviseur(s)` : undefined, color: '#2563eb', bg: '#eff6ff' },
                { icon: 'fa-user-graduate',       label: 'Étudiants',          value: dash.total_students ?? 0,           color: '#2563eb', bg: '#eff6ff' },
                { icon: 'fa-chalkboard-teacher',  label: 'Professeurs',        value: dash.total_professors ?? 0,         color: '#2563eb', bg: '#eff6ff' },
                { icon: 'fa-eye',                 label: 'Surveillants',       value: dash.total_surveillants ?? 0,       color: '#2563eb', bg: '#eff6ff' },
              ].map(({ icon, label, value, note, color, bg }: { icon: string; label: string; value: number; note?: string; color: string; bg: string }) => (
                <div key={label} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 18px', display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div style={{ width: 40, height: 40, borderRadius: 9, background: bg, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <i className={`fas ${icon}`} style={{ color, fontSize: 19 }} />
                  </div>
                  <div>
                    <p style={{ margin: 0, fontSize:24, fontWeight: 800, color: '#1e3a8a' }}>{value}</p>
                    <p style={{ margin: 0, fontSize:13, color: '#64748b' }}>{label}</p>
                    {note && <p style={{ margin: '2px 0 0', fontSize:12, color: '#94a3b8' }}>{note}</p>}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Section copies et examens */}
          <div style={{ marginBottom: 8 }}>
            <p style={{ fontSize:13, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '.08em', margin: '0 0 10px' }}>
              <i className="fas fa-file-alt" style={{ marginRight: 6 }} />Sujets & Réclamations
            </p>
            <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12, marginBottom: 20 }}>
              {[
                { icon: 'fa-file-alt',          label: 'Sujets créés',        value: dash.total_subjects ?? 0,            color: '#2563eb', bg: '#eff6ff' },
                ...((dash.total_papers ?? 0) > 0 ? [
                  { icon: 'fa-file',            label: 'Copies papier',       value: dash.total_papers ?? 0,              color: '#2563eb', bg: '#eff6ff' },
                  { icon: 'fa-clipboard-check', label: 'Copies papier corrigées', value: dash.total_corrected_papers ?? 0, color: '#2563eb', bg: '#eff6ff' },
                ] : []),
                { icon: 'fa-exclamation-triangle', label: 'Réclamations en attente', value: dash.pending_reclamations ?? 0, color: '#2563eb', bg: '#eff6ff' },
              ].map(({ icon, label, value, note, color, bg }: { icon: string; label: string; value: number; note?: string; color: string; bg: string }) => (
                <div key={label} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 18px', display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div style={{ width: 40, height: 40, borderRadius: 9, background: bg, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <i className={`fas ${icon}`} style={{ color, fontSize: 19 }} />
                  </div>
                  <div>
                    <p style={{ margin: 0, fontSize:24, fontWeight: 800, color: '#1e3a8a' }}>{value}</p>
                    <p style={{ margin: 0, fontSize:13, color: '#64748b' }}>{label}</p>
                    {note && <p style={{ margin: '2px 0 0', fontSize:12, color: '#94a3b8' }}>{note}</p>}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* KPI Examens en ligne */}
          {(exams.total_exams != null || exams.overall_avg != null) && (
            <div style={{ marginBottom: 8 }}>
              <p style={{ fontSize:13, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '.08em', margin: '0 0 10px' }}>
                <i className="fas fa-laptop-code" style={{ marginRight: 6 }} />Examens en Ligne
                {Object.keys(statusCounts).length > 0 && (
                  <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0, marginLeft: 12 }}>
                    {Object.entries(statusCounts).map(([s, n]) => {
                      const st = STATUS_LABELS[s] ?? { label: s, color: '#94a3b8' }
                      return (
                        <span key={s} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginRight: 12 }}>
                          <span style={{ width: 7, height: 7, borderRadius: '50%', background: st.color, display: 'inline-block' }} />
                          {st.label} <strong>{n}</strong>
                        </span>
                      )
                    })}
                  </span>
                )}
              </p>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 20 }}>
                {[
                  { icon: 'fa-laptop-code',    label: 'Examens tenus',     value: exams.exams_held ?? 0,         note: `sur ${exams.total_exams ?? 0} créé(s)`, color: '#2563eb', bg: '#eff6ff' },
                  { icon: 'fa-users',           label: 'Étudiants ayant composé', value: exams.distinct_students ?? exams.total_attempts ?? 0, note: `${exams.total_attempts ?? 0} copies au total (un étudiant qui passe 2 examens fait 2 copies)`, color: '#2563eb', bg: '#eff6ff' },
                  { icon: 'fa-clipboard-check', label: 'Copies corrigées',  value: exams.total_corrected ?? 0,   note: `sur ${exams.total_submitted ?? 0} copie(s) rendue(s)`, color: '#2563eb', bg: '#eff6ff' },
                  { icon: 'fa-star',            label: 'Moyenne',           value: exams.overall_avg != null ? `${fmtScore(exams.overall_avg)}/20` : '—', note: 'de toutes les copies corrigées', color: '#2563eb', bg: '#eff6ff' },
                  { icon: 'fa-trophy',          label: 'Taux de réussite',  value: exams.overall_pass_rate != null ? `${exams.overall_pass_rate}%` : '—', note: 'copies à 10/20 ou plus', color: '#2563eb', bg: '#eff6ff' },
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
            </div>
          )}

          {/* Étudiants ayant composé, par filière : le total est celui de la carte « Étudiants ayant composé » */}
          {(exams.students_by_formation ?? []).length > 1 && (
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 16px', marginBottom: 20 }}>
              <div style={{ fontSize:13, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 10 }}>Étudiants ayant composé, par filière</div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                {(exams.students_by_formation ?? []).map(f => (
                  <div key={f.formation} style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: '8px 14px' }}>
                    <span style={{ fontSize:18, fontWeight: 800, color: '#1e3a8a' }}>{f.count}</span> <span style={{ fontSize:13.5, color: '#64748b' }}>{f.formation}</span>
                  </div>
                ))}
                <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 10, padding: '8px 14px' }}>
                  <span style={{ fontSize:18, fontWeight: 800, color: '#1e3a8a' }}>{(exams.students_by_formation ?? []).reduce((t, f) => t + f.count, 0)}</span> <span style={{ fontSize:13.5, color: '#1d4ed8', fontWeight: 600 }}>au total</span>
                </div>
              </div>
            </div>
          )}

          {/* Ratios (Retour #21) */}
          {exams.ratios && (
            <div style={{ marginBottom: 24 }}>
              <p style={{ fontSize:13, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '.08em', margin: '0 0 10px' }}>
                <i className="fas fa-scale-balanced" style={{ marginRight: 6, color: '#0d9488' }} />Ratios
              </p>
              <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 14 }}>
                {[
                  {
                    icon: 'fa-user-shield', color: '#0d9488', bg: '#ccfbf1',
                    label: 'Étudiants par surveillant',
                    value: exams.ratios.students_per_proctor.avg != null ? exams.ratios.students_per_proctor.avg : '—',
                    caption: `${exams.ratios.students_per_proctor.participants} copies surveillées pour ${exams.ratios.students_per_proctor.proctor_slots} affectation(s) de surveillant (un surveillant par examen), sur ${exams.ratios.students_per_proctor.exams_with_proctors} examen(s)`,
                  },
                  {
                    icon: 'fa-laptop-code', color: '#2563eb', bg: '#dbeafe',
                    label: 'Participation des inscrits',
                    value: exams.ratios.students_per_exam.participation_rate != null ? `${exams.ratios.students_per_exam.participation_rate}%` : '—',
                    caption: `${exams.ratios.students_per_exam.participants} des ${exams.ratios.students_per_exam.total_eligible} étudiants inscrits aux UE de ces examens ont composé au moins un examen (${exams.ratios.students_per_exam.exams_counted} examen(s) tenu(s))`,
                  },
                  {
                    icon: 'fa-clipboard-check', color: '#10b981', bg: '#d1fae5',
                    label: 'Copies notées',
                    value: exams.ratios.students_per_grade.completion_rate != null ? `${exams.ratios.students_per_grade.completion_rate}%` : '—',
                    caption: `${exams.ratios.students_per_grade.total_corrected} corrigée(s) sur ${exams.ratios.students_per_grade.total_submitted} rendue(s)`,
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

          {/* Top & Bottom exams */}
          {((exams.top_exams ?? []).length > 0 || (exams.bottom_exams ?? []).length > 0) && (
            <div className="grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 20 }}>
              <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 16 }}>
                <h3 style={{ margin: '0 0 12px', fontSize:15.5, fontWeight: 700, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '.05em', display: 'flex', alignItems: 'center', gap: 7 }}>
                  <i className="fas fa-trophy" style={{ color: '#f59e0b' }} />Meilleurs examens
                </h3>
                {(exams.top_exams ?? []).length === 0 ? (
                  <p style={{ color: '#94a3b8', fontSize:14.5 }}>Pas encore assez de données (au moins 5 copies corrigées par examen)</p>
                ) : (
                  <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                    <tbody>
                      {(exams.top_exams ?? []).map((exam, i) => (
                        <tr key={i} style={{ borderBottom: i < (exams.top_exams!.length - 1) ? '1px solid #f1f5f9' : 'none' }}>
                          <td style={{ padding: '8px 10px', fontSize:15.5 }}>
                            <span style={{ marginRight: 6 }}>{i < 3 ? `${i + 1}.` : '•'}</span>
                            {exam.title}
                          </td>
                          <td style={{ padding: '8px 10px', fontWeight: 700, fontSize:15.5, color: scoreColor(exam.avg_score), whiteSpace: 'nowrap' }}>{fmtScore(exam.avg_score)}/20</td>
                          <td style={{ padding: '8px 10px', fontSize:14.5, color: '#64748b', whiteSpace: 'nowrap' }}>{exam.pass_rate}%</td>
                          <td style={{ padding: '8px 10px', fontSize:14.5, color: '#94a3b8', whiteSpace: 'nowrap' }}>{exam.corrected} copie(s)</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 16 }}>
                <h3 style={{ margin: '0 0 12px', fontSize:15.5, fontWeight: 700, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '.05em', display: 'flex', alignItems: 'center', gap: 7 }}>
                  <i className="fas fa-arrow-down" style={{ color: '#ef4444' }} />Moyennes les plus basses
                </h3>
                {(exams.bottom_exams ?? []).length === 0 ? (
                  <p style={{ color: '#94a3b8', fontSize:14.5 }}>Pas encore assez de données (au moins 5 copies corrigées par examen)</p>
                ) : (
                  <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                    <tbody>
                      {(exams.bottom_exams ?? []).map((exam, i) => (
                        <tr key={i} style={{ borderBottom: i < (exams.bottom_exams!.length - 1) ? '1px solid #f1f5f9' : 'none' }}>
                          <td style={{ padding: '8px 10px', fontSize:15.5 }}>
                            <i className="fas fa-arrow-down" style={{ color: '#ef4444', marginRight: 6, fontSize: 12 }} />
                            {exam.title}
                          </td>
                          <td style={{ padding: '8px 10px', fontWeight: 700, fontSize:15.5, color: scoreColor(exam.avg_score), whiteSpace: 'nowrap' }}>{fmtScore(exam.avg_score)}/20</td>
                          <td style={{ padding: '8px 10px', fontSize:14.5, color: '#64748b', whiteSpace: 'nowrap' }}>{exam.pass_rate}%</td>
                          <td style={{ padding: '8px 10px', fontSize:14.5, color: '#94a3b8', whiteSpace: 'nowrap' }}>{exam.corrected} copie(s)</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}

          {/* ── Résultats par examen : chaque ligne ouvre l'analyse détaillée ── */}
          {(exams.exam_stats ?? []).filter(e => e.total > 0).length > 0 && (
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
                    {(exams.exam_stats ?? []).filter(e => e.total > 0).sort((a, b) => b.id - a.id).map(e => (
                      <tr key={e.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '8px 10px', fontSize:15.5, fontWeight: 600 }}>{e.title}{e.is_makeup && <span style={{ marginLeft: 8, fontSize:12, fontWeight: 600, color: '#b45309', background: '#fef3c7', borderRadius: 6, padding: '2px 7px' }}>Rattrapage</span>}</td>
                        <td style={{ padding: '8px 10px', fontSize:14.5, color: '#64748b' }}>{STATUS_LABELS[e.status]?.label ?? e.status}</td>
                        <td style={{ padding: '8px 10px', fontSize:15.5 }}>{e.total}</td>
                        <td style={{ padding: '8px 10px', fontSize:15.5 }}>{e.corrected}<span style={{ color: '#94a3b8', fontSize:13 }}> / {e.submitted}</span></td>
                        <td style={{ padding: '8px 10px', fontSize:15.5, fontWeight: 700, color: e.avg_score != null ? scoreColor(e.avg_score) : '#94a3b8' }}>{e.avg_score != null ? `${fmtScore(e.avg_score)}/20` : '—'}</td>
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

          {/* Corrections récentes */}
          {(exams.recent_corrections ?? []).length > 0 && (
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 16 }}>
              <h3 style={{ margin: '0 0 12px', fontSize:15.5, fontWeight: 700, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '.05em', display: 'flex', alignItems: 'center', gap: 7 }}>
                <i className="fas fa-clock" style={{ color: '#2563eb' }} />Corrections récentes (10 dernières)
              </h3>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ background: '#f8fafc' }}>
                    {['Étudiant','Examen','Note','Date'].map(h => (
                      <th key={h} style={{ padding: '8px 10px', textAlign: 'left', fontSize:13, color: '#64748b', fontWeight: 700, textTransform: 'uppercase', borderBottom: '1px solid var(--border)' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(exams.recent_corrections ?? []).map((c, i) => (
                    <tr key={i} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '7px 10px', fontSize:15.5, fontWeight: 600 }}>{c.student_name}</td>
                      <td style={{ padding: '7px 10px', fontSize:15.5, color: '#64748b' }}>{c.exam_title}</td>
                      <td style={{ padding: '7px 10px', fontSize:15.5, fontWeight: 700, color: scoreColor(c.score) }}>
                        {c.score != null ? `${fmtScore(c.score)}/20` : <span style={{ color: '#94a3b8', fontWeight: 400 }}>—</span>}
                      </td>
                      <td style={{ padding: '7px 10px', fontSize:13, color: '#94a3b8', whiteSpace: 'nowrap' }}>
                        {c.corrected_at ? new Date(c.corrected_at).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* État vide */}
          {!exams.total_exams && !dash.total_users && (
            <div className="card" style={{ textAlign: 'center', padding: 60 }}>
              <i className="fas fa-chart-bar" style={{ fontSize: 44, color: 'var(--text-muted)', display: 'block', marginBottom: 14, opacity: .3 }} />
              <p style={{ color: 'var(--text-muted)', margin: 0 }}>Aucune donnée analytique disponible pour le moment</p>
            </div>
          )}
        </>
      )}
    </div>
  )
}
