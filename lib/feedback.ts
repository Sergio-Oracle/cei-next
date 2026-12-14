// Messages à l'équipe de la plateforme (suggestions, demandes, problèmes) : libellés partagés par la page d'envoi et la boîte de réception.
export type FeedbackCategory = 'suggestion' | 'demande' | 'probleme' | 'autre'
export type FeedbackStatus = 'new' | 'in_progress' | 'done' | 'declined'

export interface FeedbackItem {
  id: number
  created_at: string | null
  category: FeedbackCategory
  subject: string | null
  message: string
  status: FeedbackStatus
  response: string | null
  responded_at: string | null
  // champs réservés à l'administrateur
  name?: string
  email?: string | null
  role?: string | null
  page?: string | null
  read?: boolean
}

export const CATEGORIES: { value: FeedbackCategory; label: string; icon: string; hint: string }[] = [
  { value: 'suggestion', label: 'Suggestion',  icon: 'fa-lightbulb',            hint: 'Une idée pour améliorer la plateforme' },
  { value: 'demande',    label: 'Demande',     icon: 'fa-hand',                 hint: 'Une fonctionnalité ou un changement souhaité' },
  { value: 'probleme',   label: 'Problème',    icon: 'fa-triangle-exclamation', hint: 'Quelque chose ne fonctionne pas comme prévu' },
  { value: 'autre',      label: 'Autre',       icon: 'fa-comment',              hint: 'Une question ou un autre message' },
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
