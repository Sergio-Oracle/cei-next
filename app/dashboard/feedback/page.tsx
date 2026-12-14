'use client'

import { useCallback, useEffect, useState } from 'react'
import api from '@/lib/api'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { errMsg } from '@/lib/errors'
import {
  CATEGORIES, MESSAGE_MAX, MESSAGE_MIN, categoryOf, statusOf, ROLE_LABELS,
  type FeedbackCategory, type FeedbackItem,
} from '@/lib/feedback'

function StatusBadge({ status }: { status: string }) {
  const { label, cls } = statusOf(status)
  return <span className={`status-badge ${cls}`}>{label}</span>
}

export default function FeedbackPage() {
  const { user } = useAuth()
  const { success, error } = useToast()
  const [category, setCategory] = useState<FeedbackCategory>('suggestion')
  const [subject, setSubject] = useState('')
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
  const [mine, setMine] = useState<FeedbackItem[]>([])
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ items: FeedbackItem[] }>('/api/feedback/mine')
      setMine(res.items ?? [])
    } catch { /* la liste est un confort : l'envoi reste possible */ }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { load() }, [load])

  const tooShort = message.trim().length < MESSAGE_MIN

  async function send(e: React.FormEvent) {
    e.preventDefault()
    if (tooShort) { error(`Écrivez un message d'au moins ${MESSAGE_MIN} caractères.`); return }
    setSending(true)
    try {
      await api.post('/api/feedback', { category, subject: subject.trim(), message: message.trim() })
      success('Message envoyé. Merci, l’équipe le lira très prochainement.')
      setSubject(''); setMessage(''); setCategory('suggestion')
      load()
    } catch (err: unknown) { error(errMsg(err, "Le message n'a pas pu être envoyé")) }
    finally { setSending(false) }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h2><i className="fa-solid fa-envelope-open-text" style={{ marginRight: 10, color: 'var(--primary)' }} />Écrire à l’équipe</h2>
          <p>Une idée, un souhait ou un problème ? Dites-le nous : vos messages sont lus par les administrateurs de la plateforme.</p>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 20 }}>
        <form onSubmit={send}>
          <div className="form-group">
            <label>Type de message</label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {CATEGORIES.map(c => (
                <button key={c.value} type="button" title={c.hint}
                  className={`btn btn-sm ${category === c.value ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setCategory(c.value)} aria-pressed={category === c.value}>
                  <i className={`fa-solid ${c.icon}`} /> {c.label}
                </button>
              ))}
            </div>
            <div style={{ fontSize: 14.5, color: 'var(--text-muted)', marginTop: 6 }}>{categoryOf(category).hint}</div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
            <div className="form-group">
              <label>Nom complet</label>
              <input className="form-control" value={user?.full_name ?? ''} readOnly disabled />
            </div>
            <div className="form-group">
              <label>E-mail</label>
              <input className="form-control" value={user?.email ?? ''} readOnly disabled />
            </div>
          </div>

          <div className="form-group">
            <label htmlFor="fb-subject">Sujet</label>
            <input id="fb-subject" className="form-control" value={subject} maxLength={200}
              onChange={e => setSubject(e.target.value)} placeholder="En quelques mots (facultatif)" />
          </div>

          <div className="form-group">
            <label htmlFor="fb-message">Message *</label>
            <textarea id="fb-message" className="form-control" rows={7} value={message} maxLength={MESSAGE_MAX}
              onChange={e => setMessage(e.target.value)}
              placeholder="Décrivez votre demande ou votre souhait : ce que vous voulez faire, ce qui vous gêne, ce qui pourrait être mieux…" />
            <div style={{ fontSize: 14, color: 'var(--text-muted)', textAlign: 'right', marginTop: 4 }}>{message.length} / {MESSAGE_MAX}</div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <button className="btn btn-primary" type="submit" disabled={sending || tooShort}>
              {sending ? <><i className="fa-solid fa-spinner spin" /> Envoi…</> : <>Envoyer le message <i className="fa-solid fa-arrow-right" /></>}
            </button>
            <span style={{ fontSize: 14.5, color: 'var(--text-muted)' }}>
              Envoyé en tant que {user?.full_name}{user?.role ? ` (${ROLE_LABELS[user.role] ?? user.role})` : ''}.
            </span>
          </div>
        </form>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Mes messages</h3>
        {loading ? (
          <p><i className="fa-solid fa-spinner spin" /> Chargement…</p>
        ) : mine.length === 0 ? (
          <p className="empty-message">Vous n’avez pas encore écrit à l’équipe.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {mine.map(m => (
              <div key={m.id} style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius)', padding: 14 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <strong>
                    <i className={`fa-solid ${categoryOf(m.category).icon}`} style={{ marginRight: 8, color: 'var(--primary)' }} />
                    {m.subject || categoryOf(m.category).label}
                  </strong>
                  <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                    <StatusBadge status={m.status} />
                    <span style={{ fontSize: 14, color: 'var(--text-muted)' }}>{m.created_at ? new Date(m.created_at).toLocaleDateString('fr-FR') : ''}</span>
                  </span>
                </div>
                <p style={{ whiteSpace: 'pre-wrap', margin: '8px 0 0' }}>{m.message}</p>
                {m.response && (
                  <div style={{ marginTop: 10, padding: 12, background: 'var(--background)', borderLeft: '3px solid var(--success)', borderRadius: 'var(--radius)' }}>
                    <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>
                      <i className="fa-solid fa-reply" /> Réponse de l’équipe{m.responded_at ? ` · ${new Date(m.responded_at).toLocaleDateString('fr-FR')}` : ''}
                    </div>
                    <div style={{ whiteSpace: 'pre-wrap' }}>{m.response}</div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
