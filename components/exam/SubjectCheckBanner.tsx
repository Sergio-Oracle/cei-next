'use client'

import { useEffect, useState } from 'react'
import api from '@/lib/api'
import { errMsg } from '@/lib/errors'

interface Issue { level: 'error' | 'warn' | 'info'; message: string }
interface AutofixResult { changes: string[]; report: Report }
interface Report { ok: boolean; questions: number; by_type: Record<string, number>; issues: Issue[] }

const TYPE_LABEL: Record<string, string> = { qcm: 'QCM', qcm_multi: 'QCM multiples', vf: 'Vrai/Faux', open: 'ouvertes', subopen: 'à sous-questions', appariement: 'appariement', code: 'code' }

/** « Les étudiants verront-ils bien toutes les questions ? » — rapport du contrôle du sujet, visible du personnel
 *  sur la page de l'examen (vert si tout est lu, rouge/orange sinon). */
export default function SubjectCheckBanner({ examId }: { examId: number | string }) {
  const [r, setR] = useState<Report | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string[] | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  useEffect(() => {
    api.get<Report>(`/api/online_exams/${examId}/subject_check`).then(setR).catch(() => setR(null))
  }, [examId])

  async function autofix() {
    setBusy(true); setFailure(null)
    try {
      const res = await api.post<AutofixResult>(`/api/online_exams/${examId}/subject_autofix`)
      setR(res.report); setDone(res.changes)
    } catch (e: unknown) { setFailure(errMsg(e, 'La correction automatique a échoué')) }
    finally { setBusy(false) }
  }
  if (!r) return null
  const err = r.issues.some(i => i.level === 'error')
  const warn = !err && r.issues.some(i => i.level === 'warn')
  const infos = r.issues.filter(i => i.level === 'info')          // information sobre (ex. barème sur 10 points ramené sur 20) : jamais un défaut
  const c = err ? { bg: '#fef2f2', bd: '#fecaca', fg: '#b91c1c', ic: 'fa-triangle-exclamation' }
    : warn ? { bg: '#fffbeb', bd: '#fde68a', fg: '#b45309', ic: 'fa-circle-exclamation' }
    : { bg: '#eff6ff', bd: '#dbe7f7', fg: '#1d4ed8', ic: 'fa-circle-check' }
  const types = Object.entries(r.by_type).map(([k, n]) => `${n} ${TYPE_LABEL[k] ?? k}`).join(' · ')
  return (
    <div style={{ background: c.bg, border: `1px solid ${c.bd}`, color: c.fg, borderRadius: 12, padding: '12px 16px', marginBottom: 16, fontSize: 15 }}>
      <div style={{ fontWeight: 700 }}>
        <i className={`fas ${c.ic}`} style={{ marginRight: 8 }} />
        {err ? 'Sujet à corriger avant l’examen' : warn ? 'Sujet : points à vérifier' : 'Sujet lu correctement'}
        {` — ${r.questions} question(s) reconnue(s)`}{types ? ` (${types})` : ''}
      </div>
      {r.issues.some(i => i.level !== 'info') && (
        <ul style={{ margin: '6px 0 0', paddingLeft: 20 }}>
          {r.issues.filter(i => i.level !== 'info').map((i, k) => <li key={k}>{i.message}</li>)}
        </ul>
      )}
      {(err || warn) && (
        <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <button type="button" onClick={autofix} disabled={busy}
            style={{ padding: '8px 16px', background: '#2563eb', color: '#fff', border: 'none', borderRadius: 8, fontWeight: 600, cursor: busy ? 'wait' : 'pointer', fontSize: 14.5, opacity: busy ? 0.7 : 1 }}>
            {busy ? <><i className="fas fa-spinner fa-spin" /> Correction…</> : <><i className="fas fa-wand-magic-sparkles" /> Corriger automatiquement</>}
          </button>
          <span style={{ fontSize: 13.5, color: '#475569' }}>Numérotation, points du barème et QCM à réponses multiples. Rien n’est supprimé.</span>
        </div>
      )}
      {failure && <div style={{ marginTop: 8, fontSize: 14, color: '#b91c1c' }}>{failure}</div>}
      {done && (
        <div style={{ marginTop: 8, fontSize: 14, color: '#166534', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, padding: '8px 12px' }}>
          {done.length === 0 ? 'Rien à corriger automatiquement : ces points demandent une modification du sujet.' : <>Sujet corrigé : <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{done.map((d, k) => <li key={k}>{d}</li>)}</ul></>}
        </div>
      )}
      {infos.length > 0 && (
        <div style={{ marginTop: 6, fontSize: 14, fontWeight: 400, color: '#475569' }}>{infos.map(i => i.message).join(' ')}</div>
      )}
    </div>
  )
}
