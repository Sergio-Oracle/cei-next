'use client'

import { useRef, useState } from 'react'
import api from '@/lib/api'
import { errMsg } from '@/lib/errors'
import { CATEGORIES, MESSAGE_MAX, MESSAGE_MIN } from '@/lib/feedback'

// Formulaire public de la page d'accueil : un visiteur sans compte écrit à l'équipe (POST /api/feedback/public).
// Anti-spam : champ piège « website » (invisible, un robot le remplit), durée de remplissage envoyée au serveur.
export default function ContactForm() {
  const startedAt = useRef(Date.now())
  const [form, setForm] = useState({ name: '', email: '', category: 'demande', subject: '', message: '', website: '' })
  const [sending, setSending] = useState(false)
  const [done, setDone] = useState('')
  const [err, setErr] = useState('')
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setForm(f => ({ ...f, [k]: e.target.value }))

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setErr('')
    if (form.message.trim().length < MESSAGE_MIN) { setErr(`Écrivez un message d'au moins ${MESSAGE_MIN} caractères.`); return }
    setSending(true)
    try {
      const res = await api.post<{ message: string }>('/api/feedback/public', { ...form, elapsed_ms: Date.now() - startedAt.current })
      setDone(res?.message || 'Message envoyé. Merci !')
      setForm({ name: '', email: '', category: 'demande', subject: '', message: '', website: '' })
    } catch (ex: unknown) {
      setErr(errMsg(ex, "Le message n'a pas pu être envoyé. Réessayez dans un instant."))
    } finally { setSending(false) }
  }

  if (done) {
    return (
      <div className="contact-done" role="status">
        <i className="fas fa-circle-check" />
        <p>{done}</p>
        <button type="button" className="contact-btn" onClick={() => { setDone(''); startedAt.current = Date.now() }}>Écrire un autre message</button>
      </div>
    )
  }

  return (
    <form className="contact-form" onSubmit={submit} noValidate>
      <div className="contact-row">
        <input className="contact-input" name="name" autoComplete="name" placeholder="Nom complet *" aria-label="Nom complet" required maxLength={150} value={form.name} onChange={set('name')} />
        <input className="contact-input" name="email" type="email" autoComplete="email" placeholder="Email *" aria-label="Email" required maxLength={200} value={form.email} onChange={set('email')} />
      </div>
      <div className="contact-row contact-row-type">
        <select className="contact-input" name="category" aria-label="Type de message" value={form.category} onChange={set('category')}>
          {CATEGORIES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
        <input className="contact-input" name="subject" placeholder="Sujet" aria-label="Sujet" maxLength={200} value={form.subject} onChange={set('subject')} />
      </div>
      <textarea className="contact-input" name="message" rows={5} placeholder="Message *" aria-label="Message" required maxLength={MESSAGE_MAX} value={form.message} onChange={set('message')} />
      {/* champ piège : hors écran, ignoré par le clavier et les lecteurs d'écran ; seul un robot le remplit */}
      <input className="contact-trap" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" value={form.website} onChange={set('website')} />
      {err && <div className="contact-error" role="alert">{err}</div>}
      <div>
        <button className="contact-btn" type="submit" disabled={sending}>
          {sending ? <>Envoi… <i className="fas fa-spinner fa-spin" /></> : <>Envoyer le message <i className="fas fa-arrow-right" /></>}
        </button>
      </div>
    </form>
  )
}
