'use client'

import { useCallback, useEffect, useState } from 'react'
import api from '@/lib/api'
import { useToast } from '@/contexts/ToastContext'
import Modal from '@/components/ui/Modal'
import AttachmentGallery from '@/components/feedback/AttachmentGallery'
import { errMsg } from '@/lib/errors'
import {
  CATEGORIES, STATUSES, ROLE_LABELS, categoryOf, statusOf,
  type FeedbackItem, type FeedbackStatus,
} from '@/lib/feedback'

interface ListResponse {
  items: FeedbackItem[]; total: number; page: number; per_page: number
  counts: Record<FeedbackStatus, number>; unread: number
}

const PER_PAGE_OPTIONS = [10, 20, 50, 100]

function StatusBadge({ status }: { status: string }) {
  const { label, cls } = statusOf(status)
  return <span className={`status-badge ${cls}`}>{label}</span>
}

export default function AdminMessagesPage() {
  const { success, error } = useToast()
  const [data, setData] = useState<ListResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [status, setStatus] = useState('')
  const [category, setCategory] = useState('')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [perPage, setPerPage] = useState(20)
  const [selected, setSelected] = useState<FeedbackItem | null>(null)
  const [newStatus, setNewStatus] = useState<FeedbackStatus>('new')
  const [response, setResponse] = useState('')
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams({ page: String(page), per_page: String(perPage) })
      if (status) qs.set('status', status)
      if (category) qs.set('category', category)
      if (query) qs.set('q', query)
      setData(await api.get<ListResponse>(`/api/admin/feedback?${qs}`))
    } catch (e: unknown) { error(errMsg(e, 'Erreur de chargement')) }
    finally { setLoading(false) }
  }, [page, perPage, status, category, query, error])
  useEffect(() => { load() }, [load])

  // la recherche se lance à la frappe, avec un court délai
  useEffect(() => {
    const t = setTimeout(() => { setQuery(search.trim()); setPage(1) }, 350)
    return () => clearTimeout(t)
  }, [search])

  function open(m: FeedbackItem) {
    setSelected(m); setNewStatus(m.status === 'new' ? 'in_progress' : m.status); setResponse(m.response ?? '')
    // l'ouverture marque le message comme lu sans rien changer d'autre
    if (!m.read) api.put(`/api/admin/feedback/${m.id}`, {}).then(() => load()).catch(() => {})
  }

  async function save() {
    if (!selected) return
    setSaving(true)
    try {
      await api.put(`/api/admin/feedback/${selected.id}`, { status: newStatus, response })
      success('Message mis à jour — l’auteur en est informé.')
      setSelected(null); load()
    } catch (e: unknown) { error(errMsg(e, 'Enregistrement impossible')) }
    finally { setSaving(false) }
  }

  async function remove(m: FeedbackItem) {
    if (!window.confirm(`Supprimer définitivement le message de ${m.name} ?`)) return
    try { await api.delete(`/api/admin/feedback/${m.id}`); success('Message supprimé'); setSelected(null); load() }
    catch (e: unknown) { error(errMsg(e, 'Suppression impossible')) }
  }

  const total = data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / perPage))
  // après une suppression, ne pas rester sur une page devenue vide
  useEffect(() => { if (data && page > pages) setPage(pages) }, [data, page, pages])

  return (
    <div>
      <div className="page-header">
        <div>
          <h2><i className="fa-solid fa-inbox" style={{ marginRight: 10, color: 'var(--primary)' }} />Messages des utilisateurs</h2>
          <p>{data ? `${data.counts.new} nouveau${data.counts.new > 1 ? 'x' : ''} · ${data.counts.in_progress} en cours · ${data.unread} non lu${data.unread > 1 ? 's' : ''}` : 'Suggestions, demandes et problèmes signalés par les utilisateurs'}</p>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          <button className={`btn btn-sm ${status === '' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => { setStatus(''); setPage(1) }}>Tous</button>
          {STATUSES.map(s => (
            <button key={s.value} className={`btn btn-sm ${status === s.value ? 'btn-primary' : 'btn-secondary'}`} onClick={() => { setStatus(s.value); setPage(1) }}>
              {s.label}{data ? ` (${data.counts[s.value]})` : ''}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <select className="form-control" style={{ maxWidth: 220 }} value={category} onChange={e => { setCategory(e.target.value); setPage(1) }} aria-label="Type">
            <option value="">Tous les types</option>
            {CATEGORIES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
          <input className="form-control" style={{ flex: 1, minWidth: 220 }} value={search} onChange={e => setSearch(e.target.value)} placeholder="Rechercher un nom, un e-mail, un mot du message…" />
        </div>
      </div>

      <div className="card">
        <div className="table-responsive">
          <table>
            <thead>
              <tr><th>De</th><th>Type</th><th>Message</th><th>Statut</th><th>Date</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {loading && !data ? (
                <tr><td colSpan={6} style={{ textAlign: 'center', padding: 40 }}><i className="fa-solid fa-spinner spin" /> Chargement…</td></tr>
              ) : !data || data.items.length === 0 ? (
                <tr><td colSpan={6} className="empty-message">Aucun message</td></tr>
              ) : data.items.map(m => (
                <tr key={m.id} style={{ cursor: 'pointer' }} onClick={() => open(m)}>
                  <td>
                    <span style={{ fontWeight: m.read ? 400 : 700 }}>{!m.read && <i className="fa-solid fa-circle" style={{ fontSize: 8, color: 'var(--primary)', marginRight: 6 }} />}{m.name}</span>
                    <div style={{ fontSize: 13.5, color: 'var(--text-muted)' }}>{ROLE_LABELS[m.role ?? ''] ?? m.role}</div>
                  </td>
                  <td><i className={`fa-solid ${categoryOf(m.category).icon}`} /> {categoryOf(m.category).label}</td>
                  <td style={{ maxWidth: 420 }}>
                    <div style={{ fontWeight: m.read ? 400 : 700 }}>{m.subject || '—'}{m.attachments && m.attachments.length > 0 && <span style={{ marginLeft: 8, fontWeight: 400, fontSize: 13.5, color: 'var(--text-light)' }}><i className="fa-regular fa-image" /> {m.attachments.length}</span>}</div>
                    <div style={{ fontSize: 14.5, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.message}</div>
                    {m.response && (
                      <div style={{ fontSize: 13.5, marginTop: 4, color: 'var(--success, #16a34a)' }}>
                        <i className="fa-solid fa-circle-check" /> Répondu{m.responded_at ? ` le ${new Date(m.responded_at).toLocaleDateString('fr-FR')}` : ''}
                      </div>
                    )}
                  </td>
                  <td><StatusBadge status={m.status} /></td>
                  <td>{m.created_at ? new Date(m.created_at).toLocaleDateString('fr-FR') : ''}</td>
                  <td onClick={e => e.stopPropagation()}>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {m.response
                        ? <button className="btn btn-sm btn-secondary" onClick={() => open(m)} title="Voir la réponse envoyée"><i className="fa-solid fa-envelope-circle-check" /></button>
                        : <button className="btn btn-sm btn-primary" onClick={() => open(m)} title="Ouvrir / répondre"><i className="fa-solid fa-reply" /></button>}
                      <button className="btn btn-sm btn-danger" onClick={() => remove(m)} title="Supprimer"><i className="fa-solid fa-trash" /></button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {total > 0 && (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginTop: 14 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: 0 }}>
              Afficher
              <select className="form-control" style={{ width: 'auto' }} value={perPage} onChange={e => { setPerPage(Number(e.target.value)); setPage(1) }} aria-label="Messages par page">
                {PER_PAGE_OPTIONS.map(n => <option key={n} value={n}>{n}</option>)}
              </select>
              par page
            </label>
            <span style={{ color: 'var(--text-muted)' }}>
              {(page - 1) * perPage + 1}–{Math.min(page * perPage, total)} sur {total} message{total > 1 ? 's' : ''}
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button className="btn btn-sm btn-secondary" disabled={page <= 1} onClick={() => setPage(p => p - 1)}><i className="fa-solid fa-chevron-left" /> Précédent</button>
              <span>Page {page} / {pages}</span>
              <button className="btn btn-sm btn-secondary" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>Suivant <i className="fa-solid fa-chevron-right" /></button>
            </div>
          </div>
        )}
      </div>

      {selected && (
        <Modal title={selected.subject || categoryOf(selected.category).label} onClose={() => setSelected(null)} maxWidth={700}>
          <div style={{ marginBottom: 14, lineHeight: 1.7 }}>
            <strong>De :</strong> {selected.name} ({ROLE_LABELS[selected.role ?? ''] ?? selected.role})<br />
            {selected.email && <><strong>E-mail :</strong> <a href={`mailto:${selected.email}`}>{selected.email}</a><br /></>}
            <strong>Type :</strong> {categoryOf(selected.category).label} · <strong>Reçu le :</strong> {selected.created_at ? new Date(selected.created_at).toLocaleString('fr-FR') : ''}
          </div>
          <div className="form-group">
            <label>Message</label>
            <div style={{ padding: 12, background: 'var(--background)', borderRadius: 'var(--radius)', whiteSpace: 'pre-wrap' }}>{selected.message}</div>
            <AttachmentGallery items={selected.attachments} />
          </div>
          <div className="form-group">
            <label>Statut</label>
            <select className="form-control" value={newStatus} onChange={e => setNewStatus(e.target.value as FeedbackStatus)}>
              {STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </div>
          {selected.response && (
            <div style={{ marginBottom: 12, padding: '8px 12px', borderRadius: 'var(--radius)', background: 'var(--background)', color: 'var(--text-muted)', fontSize: 14.5 }}>
              <i className="fa-solid fa-circle-check" style={{ color: 'var(--success, #16a34a)' }} /> Réponse déjà envoyée{selected.responded_at ? ` le ${new Date(selected.responded_at).toLocaleString('fr-FR')}` : ''}.
              {' '}{selected.role === 'visiteur' ? 'Un nouvel e-mail ne part que si vous modifiez le texte.' : 'L’auteur n’est notifié de nouveau que si vous modifiez le texte.'}
            </div>
          )}
          <div className="form-group">
            <label>{selected.role === 'visiteur' ? 'Réponse (facultative — envoyée par e-mail au visiteur, qui n’a pas de compte)' : 'Réponse à l’auteur (facultative — il la verra dans « Écrire à l’équipe » et sera notifié)'}</label>
            <textarea className="form-control" rows={5} maxLength={3000} value={response} onChange={e => setResponse(e.target.value)} placeholder="Merci pour votre message…" />
          </div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <button className="btn btn-danger" onClick={() => remove(selected)}><i className="fa-solid fa-trash" /> Supprimer</button>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-secondary" onClick={() => setSelected(null)}>Fermer</button>
              <button className="btn btn-primary" onClick={save} disabled={saving}>
                {saving ? <><i className="fa-solid fa-spinner spin" /> Enregistrement…</> : <><i className="fa-solid fa-check" /> Enregistrer</>}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
