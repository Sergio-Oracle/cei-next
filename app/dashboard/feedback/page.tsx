'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import api from '@/lib/api'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { errMsg } from '@/lib/errors'
import './feedback.css'
import AttachmentGallery from '@/components/feedback/AttachmentGallery'
import {
  CATEGORIES, MESSAGE_MAX, MESSAGE_MIN, MAX_IMAGES, MAX_IMAGE_MB, categoryOf, statusOf, ROLE_LABELS,
  type FeedbackCategory, type FeedbackItem,
} from '@/lib/feedback'

function StatusBadge({ status }: { status: string }) {
  const { label, cls } = statusOf(status)
  return <span className={`status-badge ${cls}`}>{label}</span>
}

export default function FeedbackPage() {
  const { user } = useAuth()
  const { success, error } = useToast()
  const [category, setCategory] = useState<FeedbackCategory | null>(null)
  const [subject, setSubject] = useState('')
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
  const [mine, setMine] = useState<FeedbackItem[]>([])
  const [shots, setShots] = useState<{ file: File; url: string }[]>([])
  const [dragging, setDragging] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const [loading, setLoading] = useState(true)

  const [total, setTotal] = useState(0)
  const [hPage, setHPage] = useState(1)
  const [hPer, setHPer] = useState(5)
  const [deleting, setDeleting] = useState<number | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ items: FeedbackItem[]; total: number }>(`/api/feedback/mine?page=${hPage}&per_page=${hPer}`)
      setMine(res.items ?? []); setTotal(res.total ?? 0)
    } catch { /* la liste est un confort : l'envoi reste possible */ }
    finally { setLoading(false) }
  }, [hPage, hPer])
  useEffect(() => { load() }, [load])

  const tooShort = message.trim().length < MESSAGE_MIN

  const addFiles = useCallback((list: File[]) => {
    const images = list.filter(f => f.type.startsWith('image/'))
    if (list.length > images.length) error('Seules les images (PNG, JPEG, WebP) peuvent être jointes.')
    setShots(prev => {
      const next = [...prev]
      for (const f of images) {
        if (f.size > MAX_IMAGE_MB * 1024 * 1024) { error(`« ${f.name} » dépasse ${MAX_IMAGE_MB} Mo.`); continue }
        if (next.length >= MAX_IMAGES) { error(`${MAX_IMAGES} images au maximum par message.`); break }
        next.push({ file: f, url: URL.createObjectURL(f) })
      }
      return next
    })
  }, [error])
  function removeShot(i: number) {
    setShots(prev => { URL.revokeObjectURL(prev[i].url); return prev.filter((_, k) => k !== i) })
  }
  // coller une capture (Ctrl+V) n'importe où sur la page
  useEffect(() => {
    function onPaste(e: ClipboardEvent) {
      const files = Array.from(e.clipboardData?.files ?? []).filter(f => f.type.startsWith('image/'))
      if (files.length) { e.preventDefault(); addFiles(files) }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [addFiles])

  async function send(e: React.FormEvent) {
    e.preventDefault()
    if (!category) { error('Choisissez d’abord le type de votre message.'); return }
    if (tooShort) { error(`Écrivez un message d'au moins ${MESSAGE_MIN} caractères.`); return }
    setSending(true)
    try {
      const fd = new FormData()
      fd.append('category', category); fd.append('subject', subject.trim()); fd.append('message', message.trim())
      fd.append('page', window.location.pathname)
      shots.forEach(s => fd.append('files', s.file, s.file.name))
      await api.upload('/api/feedback', fd, 'POST', { timeoutMs: 60000 })
      success('Message envoyé. Merci, l’équipe le lira très prochainement.')
      shots.forEach(s => URL.revokeObjectURL(s.url))
      setShots([]); setSubject(''); setMessage(''); setCategory(null)
      if (hPage !== 1) setHPage(1); else load()
    } catch (err: unknown) { error(errMsg(err, "Le message n'a pas pu être envoyé")) }
    finally { setSending(false) }
  }

  async function removeMine(m: FeedbackItem) {
    if (!window.confirm('Supprimer ce message ? Il disparaîtra aussi de la boîte de l’équipe, avec ses images.')) return
    setDeleting(m.id)
    try {
      await api.delete(`/api/feedback/${m.id}`)
      success('Message supprimé')
      if (mine.length === 1 && hPage > 1) setHPage(hPage - 1); else load()
    } catch (err: unknown) { error(errMsg(err, 'Suppression impossible')) }
    finally { setDeleting(null) }
  }
  const hPages = Math.max(1, Math.ceil(total / hPer))
  // une page devenue vide (suppression ailleurs) : retour à la dernière page existante
  useEffect(() => { if (!loading && total > 0 && hPage > hPages) setHPage(hPages) }, [loading, total, hPage, hPages])

  const len = message.trim().length
  const pct = Math.min(100, Math.round((len / MESSAGE_MAX) * 100))
  const counterCls = len === 0 ? '' : tooShort ? 'is-low' : 'is-ok'
  const initials = (user?.full_name ?? '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]?.toUpperCase()).join('') || '?'

  return (
    <div>
      <div className="page-header">
        <div>
          <h2><i className="fa-solid fa-envelope-open-text" style={{ marginRight: 10, color: 'var(--primary)' }} />Écrire à l’équipe</h2>
          <p>Une idée, un souhait ou un problème ? Dites-le nous : vos messages sont lus par les administrateurs de la plateforme.</p>
        </div>
      </div>

      <div className="fb-layout">
        <form className="fb-card fb-compose" onSubmit={send}>
          <h3 className="fb-section-title">1 · De quoi s’agit-il ?</h3>
          <p className="fb-pick-help"><i className="fa-solid fa-hand-pointer" /> Cliquez sur la carte qui correspond le mieux à votre message.</p>
          <div className="fb-types" role="radiogroup" aria-label="Type de message">
            {CATEGORIES.map(c => (
              <button key={c.value} type="button" role="radio" aria-checked={category === c.value}
                className={`fb-type c-${c.value}${category === c.value ? ' is-active' : ''}`}
                onClick={() => setCategory(c.value)}>
                <span className="fb-type-icon"><i className={`fa-solid ${c.icon}`} /></span>
                <span className="fb-type-label">{c.label}</span>
                <span className="fb-type-hint">{c.hint}</span>
                <span className="fb-type-example">{c.example}</span>
                <span className="fb-type-cta">{category === c.value ? <><i className="fa-solid fa-check" /> Choisi</> : <>Choisir <i className="fa-solid fa-arrow-right" /></>}</span>
              </button>
            ))}
          </div>
          {!category && <p className="fb-pick-warn"><i className="fa-solid fa-circle-info" /> Choisissez un type pour pouvoir écrire et envoyer votre message.</p>}

          <h3 className="fb-section-title">2 · Votre message</h3>
          <div className="fb-sender">
            <span className="fb-avatar" aria-hidden="true">{initials}</span>
            <div style={{ minWidth: 0 }}>
              <div className="fb-sender-name">{user?.full_name}</div>
              <div className="fb-sender-meta">{user?.email}{user?.role ? ` · ${ROLE_LABELS[user.role] ?? user.role}` : ''}</div>
            </div>
            <span className="fb-sender-note"><i className="fa-solid fa-lock" /> Renseigné automatiquement</span>
          </div>

          <div className="fb-field">
            <label htmlFor="fb-subject">Sujet <span className="fb-hint">(facultatif)</span></label>
            <input id="fb-subject" className="fb-input" value={subject} maxLength={200}
              onChange={e => setSubject(e.target.value)} placeholder="Résumez votre message en quelques mots" />
          </div>

          <div className="fb-field">
            <label htmlFor="fb-message">Message <span className="req">*</span></label>
            <textarea id="fb-message" className="fb-textarea" disabled={!category} value={message} maxLength={MESSAGE_MAX}
              onChange={e => setMessage(e.target.value)}
              placeholder={category ? categoryOf(category).placeholder : 'Choisissez d’abord un type de message ci-dessus…'} />
            <div className={`fb-counter ${counterCls}`}>
              <span>{tooShort && len > 0 ? `Encore ${MESSAGE_MIN - len} caractère${MESSAGE_MIN - len > 1 ? 's' : ''} minimum` : `Minimum ${MESSAGE_MIN} caractères`}</span>
              <span className="fb-counter-bar"><span style={{ width: `${pct}%` }} /></span>
              <span>{len} / {MESSAGE_MAX}</span>
            </div>
          </div>

          <div className="fb-field">
            <label>Captures d’écran <span className="fb-hint">(facultatif · {MAX_IMAGES} images au maximum)</span></label>
            <div className={`fb-drop${dragging ? ' is-over' : ''}`}
              onDragOver={e => { e.preventDefault(); setDragging(true) }} onDragLeave={() => setDragging(false)}
              onDrop={e => { e.preventDefault(); setDragging(false); addFiles(Array.from(e.dataTransfer.files)) }}>
              <i className="fa-regular fa-image" />
              <div>
                <strong>Glissez vos captures ici</strong>, collez-les avec <kbd>Ctrl</kbd> + <kbd>V</kbd>
                <div className="fb-hint">ou <button type="button" className="fb-link" onClick={() => fileRef.current?.click()} disabled={shots.length >= MAX_IMAGES}>choisissez des images</button> (PNG, JPEG, WebP · {MAX_IMAGE_MB} Mo maximum chacune)</div>
              </div>
              <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden
                onChange={e => { addFiles(Array.from(e.target.files ?? [])); e.target.value = '' }} />
            </div>
            {shots.length > 0 && (
              <div className="fb-thumbs fb-thumbs-new">
                {shots.map((sh, i) => (
                  <div key={sh.url} className="fb-shot">
                    <img src={sh.url} alt={sh.file.name} />
                    <button type="button" className="fb-shot-x" onClick={() => removeShot(i)} aria-label={`Retirer ${sh.file.name}`}><i className="fa-solid fa-xmark" /></button>
                    <span className="fb-shot-name">{sh.file.name}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="fb-actions">
            <span className="fb-hint"><i className="fa-regular fa-clock" /> Nous répondons dès que possible, vous serez notifié ici.</span>
            <button className="fb-send" type="submit" disabled={sending || tooShort || !category}>
              {sending ? <><i className="fa-solid fa-spinner spin" /> Envoi…</> : <><i className="fa-solid fa-paper-plane" /> Envoyer le message</>}
            </button>
          </div>
        </form>

        <aside className="fb-aside">
          <div className="fb-card fb-help">
            <h3>Comment ça marche</h3>
            <ol className="fb-steps">
              <li><span className="fb-step-n">1</span><span><strong>Vous écrivez</strong>Choisissez le type et décrivez votre besoin.</span></li>
              <li><span className="fb-step-n">2</span><span><strong>L’équipe lit</strong>Les administrateurs sont prévenus aussitôt.</span></li>
              <li><span className="fb-step-n">3</span><span><strong>Vous êtes informé</strong>La réponse apparaît ci-dessous et vous recevez une notification.</span></li>
            </ol>
          </div>
          <div className="fb-card fb-help">
            <h3>Pour être bien compris</h3>
            <ul className="fb-tips">
              <li>Une seule idée ou un seul problème par message.</li>
              <li>Pour un problème : indiquez la page concernée et ce que vous attendiez.</li>
              <li>N’écrivez jamais votre mot de passe.</li>
            </ul>
          </div>
        </aside>
      </div>

      <div className="fb-card fb-history">
        <div className="fb-history-head">
          <h3><i className="fa-regular fa-comments" style={{ marginRight: 10, color: 'var(--primary)' }} />Mes messages</h3>
          {!loading && total > 0 && <span className="fb-count">{total} message{total > 1 ? 's' : ''}</span>}
        </div>
        {loading ? (
          <p><i className="fa-solid fa-spinner spin" /> Chargement…</p>
        ) : mine.length === 0 ? (
          <div className="fb-empty"><i className="fa-regular fa-paper-plane" />Vous n’avez pas encore écrit à l’équipe.<br />Votre premier message apparaîtra ici avec la réponse.</div>
        ) : (
          <div className="fb-list">
            {mine.map(m => (
              <article key={m.id} className={`fb-msg c-${categoryOf(m.category).value}`}>
                <div className="fb-msg-bar" />
                <div className="fb-msg-body">
                  <div className="fb-msg-top">
                    <span className="fb-msg-title">
                      <span className="ico"><i className={`fa-solid ${categoryOf(m.category).icon}`} /></span>
                      <span>{m.subject || categoryOf(m.category).label}</span>
                    </span>
                    <span className="fb-msg-meta">
                      <StatusBadge status={m.status} />
                      {m.created_at ? new Date(m.created_at).toLocaleDateString('fr-FR') : ''}
                      <button type="button" className="fb-del" onClick={() => removeMine(m)} disabled={deleting === m.id} title="Supprimer ce message" aria-label="Supprimer ce message">
                        {deleting === m.id ? <i className="fa-solid fa-spinner spin" /> : <i className="fa-regular fa-trash-can" />}
                      </button>
                    </span>
                  </div>
                  <p className="fb-msg-text">{m.message}</p>
                  <AttachmentGallery items={m.attachments} />
                  {m.response ? (
                    <div className="fb-reply">
                      <div className="fb-reply-head"><i className="fa-solid fa-circle-check" /> Réponse de l’équipe{m.responded_at ? ` · ${new Date(m.responded_at).toLocaleDateString('fr-FR')}` : ''}</div>
                      <div className="fb-reply-text">{m.response}</div>
                    </div>
                  ) : (
                    <div className="fb-waiting"><i className="fa-regular fa-hourglass-half" /> En attente de réponse</div>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
        {total > 0 && (total > 5 || hPage > 1) && (
          <div className="fb-pager">
            <label>
              Afficher
              <select className="fb-per" value={hPer} onChange={e => { setHPer(Number(e.target.value)); setHPage(1) }} aria-label="Messages par page">
                {[5, 10, 20, 50].map(n => <option key={n} value={n}>{n}</option>)}
              </select>
              par page
            </label>
            <span className="fb-hint">{(hPage - 1) * hPer + 1}–{Math.min(hPage * hPer, total)} sur {total}</span>
            <div className="fb-pager-nav">
              <button type="button" className="fb-pg" disabled={hPage <= 1} onClick={() => setHPage(hPage - 1)}><i className="fa-solid fa-chevron-left" /> Précédent</button>
              <span>Page {hPage} / {hPages}</span>
              <button type="button" className="fb-pg" disabled={hPage >= hPages} onClick={() => setHPage(hPage + 1)}>Suivant <i className="fa-solid fa-chevron-right" /></button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
