// Messages à l'équipe de la plateforme (suggestions, demandes, problèmes) : libellés partagés par la page d'envoi et la boîte de réception.
export type FeedbackCategory = 'suggestion' | 'demande' | 'probleme' | 'autre'
export type FeedbackStatus = 'new' | 'in_progress' | 'done' | 'declined'

export interface FeedbackAttachment {
  id: number
  name: string | null
  size: number
  content_type: string
  width?: number | null
  height?: number | null
}

export interface FeedbackItem {
  id: number
  created_at: string | null
  category: FeedbackCategory
  subject: string | null
  message: string
  status: FeedbackStatus
  response: string | null
  responded_at: string | null
  attachments?: FeedbackAttachment[]
  // champs réservés à l'administrateur
  name?: string
  email?: string | null
  role?: string | null
  page?: string | null
  read?: boolean
}

export const CATEGORIES: { value: FeedbackCategory; label: string; icon: string; hint: string; example: string; placeholder: string }[] = [
  { value: 'suggestion', label: 'Suggestion',  icon: 'fa-lightbulb',            hint: 'Une idée pour améliorer la plateforme',
    example: 'Ex. : « Ajouter un rappel avant chaque examen »',
    placeholder: 'Quelle idée avez-vous ? Dites-nous ce qui pourrait rendre la plateforme plus agréable ou plus utile…' },
  { value: 'demande',    label: 'Demande',     icon: 'fa-hand',                 hint: 'Une fonctionnalité ou un changement souhaité',
    example: 'Ex. : « Je souhaite une formation sur l’utilisation de CEI »',
    placeholder: 'Que souhaitez-vous obtenir ? Décrivez ce que vous voulez faire et pourquoi…' },
  { value: 'probleme',   label: 'Problème',    icon: 'fa-triangle-exclamation', hint: 'Quelque chose ne fonctionne pas comme prévu',
    example: 'Ex. : « Je n’arrive pas à ouvrir mon relevé de notes »',
    placeholder: 'Que s’est-il passé ? Indiquez la page concernée, ce que vous avez fait et ce que vous attendiez…' },
  { value: 'autre',      label: 'Autre',       icon: 'fa-comment',              hint: 'Une question ou un autre message',
    example: 'Ex. : « Qui contacter pour une question sur mon inscription ? »',
    placeholder: 'Écrivez votre message ici…' },
]

export const STATUSES: { value: FeedbackStatus; label: string; cls: string }[] = [
  { value: 'new',         label: 'Nouveau',          cls: 'warning' },
  { value: 'in_progress', label: 'En cours',         cls: 'info' },
  { value: 'done',        label: 'Pris en compte',   cls: 'success' },
  { value: 'declined',    label: 'Non retenu',       cls: 'secondary' },
]

export const ROLE_LABELS: Record<string, string> = {
  admin: 'Administrateur', responsable_examen: "Responsable d'examen", professor: 'Enseignant',
  student: 'Étudiant', visiteur: 'Visiteur (sans compte)', surveillant: 'Surveillant', superviseur: 'Superviseur',
}

export const categoryOf = (v: string) => CATEGORIES.find(c => c.value === v) ?? CATEGORIES[3]
export const statusOf = (v: string) => STATUSES.find(s => s.value === v) ?? STATUSES[0]
export const MESSAGE_MIN = 10
export const MESSAGE_MAX = 3000
export const MAX_IMAGES = 3
export const MAX_IMAGE_MB = 8
