'use client'

import { useEffect, useState } from 'react'
import api from '@/lib/api'
import Modal from '@/components/ui/Modal'
import type { FeedbackAttachment } from '@/lib/feedback'
import '@/app/dashboard/feedback/feedback.css'

// Les captures ne sont lisibles qu'avec la session : on les récupère par l'API (en-tête d'authentification) puis on les affiche depuis un lien local.
function useAuthImage(id: number) {
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let alive = true
    let created: string | null = null
    api.blob(`/api/feedback/attachments/${id}`)
      .then(b => { if (!alive) return; created = URL.createObjectURL(b); setUrl(created) })
      .catch(() => { if (alive) setFailed(true) })
    return () => { alive = false; if (created) URL.revokeObjectURL(created) }
  }, [id])
  return { url, failed }
}

function Thumb({ item, onOpen }: { item: FeedbackAttachment; onOpen: () => void }) {
  const { url, failed } = useAuthImage(item.id)
  return (
    <button type="button" className="fb-thumb" onClick={onOpen} disabled={!url} title={item.name ?? 'Capture'} aria-label={`Agrandir ${item.name ?? 'la capture'}`}>
      {url ? <img src={url} alt={item.name ?? 'Capture jointe'} /> : failed ? <i className="fa-solid fa-image-slash" /> : <i className="fa-solid fa-spinner spin" />}
    </button>
  )
}

function Big({ item }: { item: FeedbackAttachment }) {
  const { url, failed } = useAuthImage(item.id)
  if (failed) return <p>Image indisponible.</p>
  return url ? <img className="fb-lightbox-img" src={url} alt={item.name ?? 'Capture jointe'} /> : <p><i className="fa-solid fa-spinner spin" /> Chargement…</p>
}

export default function AttachmentGallery({ items }: { items?: FeedbackAttachment[] }) {
  const [open, setOpen] = useState<FeedbackAttachment | null>(null)
  if (!items || items.length === 0) return null
  return (
    <>
      <div className="fb-thumbs" aria-label="Captures jointes">
        {items.map(a => <Thumb key={a.id} item={a} onOpen={() => setOpen(a)} />)}
      </div>
      {open && (
        <Modal title={open.name || 'Capture jointe'} onClose={() => setOpen(null)} maxWidth={1000}>
          <div style={{ textAlign: 'center' }}><Big item={open} /></div>
        </Modal>
      )}
    </>
  )
}
