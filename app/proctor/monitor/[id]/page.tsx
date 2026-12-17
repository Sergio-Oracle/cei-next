'use client'

import { useEffect, useState, useRef, useCallback } from 'react'
import { useParams, useRouter } from 'next/navigation'
import api from '@/lib/api'
import { fmtScore } from '@/lib/format'
import { useToast } from '@/contexts/ToastContext'
import SupervisorCallModal from '@/components/exam/SupervisorCallModal'
import StaffChatPanel from '@/components/proctor/StaffChatPanel'
import { initProctoringVision, analyzeFace } from '@/lib/proctoring-vision'
import { eventLabel } from '@/lib/eventLabels'
import { errMsg } from '@/lib/errors'
import { retryDelayMs } from '@/lib/lkRetry'
import { monitorShouldSubscribe } from '@/lib/lkSubscriptions'
import { cameraView, shouldAskRepublish, REQUEST_MEDIA_KIND } from '@/lib/mediaHealth'
import { micHelp, mediaHelp } from '@/lib/mediaHelp'
import SoundToggle from '@/components/shared/SoundToggle'

/* ── Types ────────────────────────────────────────────────────────────────── */

interface Student {
  attempt_id:        number
  student_name:      string
  student_email:     string
  status:            string
  risk_score:        number
  entry_delay_s?:    number | null
  risk_breakdown?:   { categorie: string; libelle: string; points: number; plafond: number }[]
  warnings_count:    number
  tab_switches:      number
  no_face_count:     number
  started_at:        string | null
  submitted_at:      string | null
  last_seen_at:      string | null
  score:             number | null
  ban_reason:        string | null
  duration_minutes:  number | null
  extra_minutes:     number | null
  proctor_id:        number | null
  proctor_name:      string | null
  livekit_identity:  string
  current_egress_id?: string | null
}

interface Proctor {
  proctor_id: number
  proctor_name: string
  proctor_email?: string
  proctor_identity: string
  student_count?: number
  group_names?: string[]
}

interface ProctorData {
  exam_title:     string
  exam_status:    string
  allow_secondary_camera?: boolean
  my_role:        string
  my_identity:    string | null
  attempts:       Student[]
  proctors:       Proctor[]
  messages_count?: number
}

interface AgentStatus {
  alive:                boolean
  status_label:         string
  last_check_ago_sec:   number | null
  interval_seconds:     number
  risk_alert:           number
  risk_urgent:          number
  exams_monitored:      number
  total_alerts_session: number
  exam?: { students: number; alerts_sent: number; banned: number; students_alerted?: number }
}

/* ── Helpers ─────────────────────────────────────────────────────────────── */
declare global { interface Window { LivekitClient: any } }

function elapsed(iso: string | null) {
  if (!iso) return '—'
  const d = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (d < 60) return `${d}s`
  if (d < 3600) return `${Math.floor(d / 60)} min`
  return `${Math.floor(d / 3600)}h${String(Math.floor((d % 3600) / 60)).padStart(2, '0')}`
}

function fmtTime(iso: string | null) {
  if (!iso) return '—'
  return new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
}

// Seuils d'affichage volontairement distincts des seuils d'alerte email de
// l'agent IA (AGENT_RISK_ALERT=60, AGENT_RISK_URGENT=80,
// agent_proctor/config.py) : l'email part un peu avant que ce badge ne
// passe au rouge (70), pour donner une longueur d'avance au staff — pas une
// incohérence à corriger, juste une relation à garder en tête si l'un des
// deux est retouché un jour.
/** Infobulle « pourquoi ce score » : points par catégorie (chacune plafonnée, voir services/risk_score.py). */
function riskTitle(s: { risk_score: number; risk_breakdown?: { libelle: string; points: number; plafond: number }[] }): string {
  const bd = s.risk_breakdown || []
  if (!bd.length) return `Score de risque ${s.risk_score || 0}/100`
  return `Score ${s.risk_score || 0}/100 — ` + bd.map(b => `${b.libelle} ${b.points}/${b.plafond}`).join(' · ')
}

/** Alertes de l'agent regroupées PAR ÉTUDIANT (rapport du 17/11 : « regrouper les alertes par étudiant ») : une seule fiche par étudiant, la plus récente, avec le nombre
 *  d'alertes reçues ; les plus à risque d'abord. */
function groupAlerts(alerts: any[]): any[] {
  const by = new Map<number, any>()
  for (const a of alerts) {
    const cur = by.get(a.attempt_id)
    if (!cur) { by.set(a.attempt_id, { ...a, count: 1 }); continue }
    const newer = (a.timestamp || '') > (cur.timestamp || '')
    by.set(a.attempt_id, { ...(newer ? a : cur), count: cur.count + 1, risk_score: Math.max(cur.risk_score || 0, a.risk_score || 0) })
  }
  return [...by.values()].sort((x, y) => (y.risk_score || 0) - (x.risk_score || 0) || String(y.timestamp || '').localeCompare(String(x.timestamp || '')))
}

function riskCls(s: number) { return s >= 70 ? 'high' : s >= 40 ? 'medium' : 'low' }
const RC = { low: '#10b981', medium: '#f59e0b', high: '#ef4444' } as const
const RB = { low: 'rgba(16,185,129,.2)', medium: 'rgba(245,158,11,.2)', high: 'rgba(239,68,68,.2)' } as const

// Seuil au-delà duquel l'absence de heartbeat affiche un badge "hors ligne".
// Purement informatif pour le surveillant — n'affecte jamais le risk_score ni les violations.
const OFFLINE_THRESHOLD_SEC = 60
const VIDEO_PAGE_SIZE = 12

function offlineSince(iso: string | null): number | null {
  if (!iso) return null
  const d = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  return d >= OFFLINE_THRESHOLD_SEC ? d : null
}

// Priorité des alertes en direct sur la vignette d'un étudiant (un seul badge par étudiant, 7 s). Un signal de priorité
// inférieure n'écrase plus un signal plus important encore affiché, et reste moins longtemps : une absence de visage
// (la plus fréquente, souvent due à l'éclairage) ne masque plus « plusieurs visages » ou un objet suspect (05/11/2026).
const LIVE_ALERT_PRIORITY_LOW = new Set(['no_face_detected', 'no_face_low_light', 'mouse_left_window', 'window_blur', 'gaze_away'])
const LIVE_ALERT_PRIORITY_HIGH = new Set(['multiple_faces', 'face_hidden_object_detected', 'suspect_object_confirmed', 'suspect_object_detected',
  'identity_mismatch_sustained', 'devtools_attempt', 'face_covered', 'pattern_gaze_talk_mouth', 'pattern_object_gaze_away', 'pattern_multi_face_audio',
  'pattern_head_turned_talking', 'pattern_whisper_gaze', 'pattern_mouth_covered_audio'])
function liveAlertPriority(eventType: string): number {
  return LIVE_ALERT_PRIORITY_LOW.has(eventType) ? 1 : LIVE_ALERT_PRIORITY_HIGH.has(eventType) ? 3 : 2
}

// Traduction des event_type (stockés en anglais côté backend/agent de vision)
// — utilisée à la fois par le panneau de logs et la grille de snapshots, qui
// affichait auparavant la valeur brute ("face reference captured") faute de
// passer par cette table.
const EVENT_LABEL_MAP: Record<string, string> = {
  tab_switch:              "Changement d'onglet",
  copy_attempt:            'Tentative de copie',
  paste_attempt:           'Tentative de collage',
  right_click:             'Clic droit bloqué',
  devtools_attempt:        "Tentative d'ouverture DevTools",
  fullscreen_exit:         'Plein écran quitté',
  tab_closed:              'Onglet/navigateur fermé pendant la composition',
  periodic:                'Capture périodique',
  no_face_detected:        'Aucun visage détecté',
  no_face_low_light:       'Visage non détecté (éclairage insuffisant — non pénalisant)',
  face_hidden_object_detected: 'Visage masqué par un objet',
  no_face:                 'Aucun visage détecté',
  multiple_faces:          'Plusieurs visages détectés',
  camera_blocked:          'Caméra bloquée',
  face_covered:            'Visage couvert',
  face_mismatch:           'Visage non reconnu',
  // Correctif sécurité 27/08 — remplace l'ancienne recapture auto silencieuse
  identity_mismatch_sustained: 'Identité non confirmée — validation requise',
  identity_manual_review:  "Vérification d'identité tranchée",
  teacher_identity_cleared: 'Identité confirmée par le surveillant',
  face_reference_captured: 'Référence faciale capturée',
  window_blur:             'Fenêtre mise en arrière-plan',
  focus_blip:              'Interruption brève du focus (rétablie)',
  teacher_warning:         "Avertissement de l'enseignant",
  teacher_message:         "Message de l'enseignant",
  student_message:         "Message de l'étudiant",
  teacher_ban:             "Exclusion par l'enseignant",
  proctor_note:            'Note de surveillance',
  'proctor note':          'Note de surveillance',
  proctor_ban:             'Exclusion par le surveillant',
  session_end:             'Fin de session',
  extra_time:              'Temps supplémentaire accordé',
  private_call:            'Appel privé',
  teacher_private_call:    'Appel privé enseignant',
  'teacher private call':  'Appel privé enseignant',
  end_call:                "Fin d'appel",
  teacher_end_call:        "Fin d'appel enseignant",
  'teacher end call':      "Fin d'appel enseignant",
  unban:                   'Débannissement',
  warning_issued:          'Avertissement émis',
  audio_suspicious:        'Bruit suspect détecté',
  env_scan_completed:      'Scan environnement effectué',
  env_scan_person_detected:'Personne détectée dans la pièce',
  env_scan_unavailable:    'Scan environnement indisponible',
  vision_profile_lite:     "Surveillance allégée (connexion limitée de l'étudiant) — information, pas une anomalie",
  face_detection_unavailable: 'Détection faciale indisponible (problème réseau ou navigateur)',
  live_monitoring_unavailable: 'Canal de surveillance en direct indisponible (problème réseau)',
  live_media_republished: 'Diffusion en direct rétablie automatiquement',
  client_version: 'Version de l’application CEI Examen',
  client_old_version: 'Application CEI Examen ancienne (partage d’écran possiblement incomplet)',
  client_crash: 'L’application s’est fermée de manière inattendue (la page a été rechargée automatiquement)',
  client_error: 'L’application CEI Examen a rencontré un problème',
  client_unclean_exit: 'L’application s’était fermée de manière inattendue lors de la précédente utilisation',
  entry_timing: 'Temps passé dans chaque étape d’entrée',
  entry_stuck: 'Étape d’entrée bloquée plus de 2 minutes',
  permission_error: 'Autorisation caméra, micro ou écran refusée ou impossible',
  camera_unavailable: 'La caméra de l’étudiant ne transmet plus d’image',
  liveness_suspect_static: 'Visage suspecté statique (photo/écran ?) — signal expérimental, à vérifier manuellement',
  gaze_away:               "Regard détourné de l'écran",
  head_turned:             'Tête tournée',
  talking_detected:        'Parole détectée',
  suspect_object_detected: 'Objet suspect détecté',
  liveness_check_failed:   'Contrôle de vivacité échoué (aucun clignement détecté)',
  sustained_audio_detected:'Bruit prolongé détecté',
  multi_screen_detected:   'Plusieurs écrans détectés',
  env_scan_object_detected:'Objet repéré pendant le scan environnement',
  // Correctif (01/09, retour utilisateur — mots anglais bruts affichés) :
  // event_types réels envoyés par exam/[id]/page.tsx mais jusqu'ici absents
  // de cette table — le repli `et.replace(/_/g,' ')` affichait alors la clé
  // technique brute (ex. "mouse left window", "pattern head turned talking")
  // au lieu d'un libellé français.
  mouse_left_window:         'Curseur sorti de la fenêtre',
  low_bandwidth_mode:        'Mode basse bande passante activé',
  low_bandwidth_mode_ended:  'Connexion redevenue normale',
  low_camera_quality:        'Qualité caméra faible',
  network_disconnected:      'Connexion réseau perdue',
  network_reconnected:       'Connexion réseau rétablie',
  screen_share_stopped:      "Partage d'écran arrêté",
  whisper_detected:          'Chuchotement détecté',
  pause_started:             'Pause étudiant démarrée',
  suspect_object_confirmed:  'Objet suspect confirmé par 2 modèles',
  pattern_gaze_talk_mouth:     'Regard détourné + parole + bouche en mouvement',
  pattern_object_gaze_away:    'Objet suspect + regard détourné',
  pattern_multi_face_audio:    'Plusieurs visages + parole détectés',
  pattern_head_turned_talking: 'Tête tournée + prise de parole',
  pattern_whisper_gaze:        'Chuchotement + regard détourné',
  pattern_mouth_covered_audio: 'Bouche couverte + parole détectée',
}

// Icône + couleur par event_type — source unique partagée entre le panneau
// de logs (historique) et les badges d'alerte en direct sur les tuiles vidéo.
const EVENT_ICON_MAP: Record<string, { icon: string; color: string }> = {
  tab_switch:             { icon: 'exchange-alt',        color: '#f59e0b' },
  tab_closed:             { icon: 'door-open',           color: '#ef4444' },
  no_face_detected:       { icon: 'user-slash',          color: '#f59e0b' },   // orange (05/11/2026) : souvent l'éclairage ou le cadrage, rouge réservé aux signaux graves
  no_face_low_light:      { icon: 'lightbulb',           color: '#f59e0b' },
  face_hidden_object_detected: { icon: 'mobile-screen',  color: '#ef4444' },
  no_face:                { icon: 'user-slash',          color: '#f59e0b' },
  multiple_faces:         { icon: 'users',               color: '#ef4444' },
  teacher_warning:        { icon: 'exclamation-triangle', color: '#f59e0b' },
  teacher_message:        { icon: 'comment',             color: '#3b82f6' },
  student_message:        { icon: 'comment-dots',        color: '#0d9488' },
  proctor_note:           { icon: 'sticky-note',         color: '#db2777' },
  'proctor note':         { icon: 'sticky-note',         color: '#db2777' },
  teacher_ban:            { icon: 'ban',                 color: '#ef4444' },
  proctor_ban:            { icon: 'ban',                 color: '#ef4444' },
  identity_mismatch_sustained: { icon: 'user-shield',    color: '#ef4444' },
  identity_manual_review: { icon: 'user-check',          color: '#0d9488' },
  teacher_identity_cleared: { icon: 'user-check',        color: '#10b981' },
  extra_time:             { icon: 'clock',               color: '#f59e0b' },
  private_call:           { icon: 'phone',               color: '#10b981' },
  teacher_private_call:   { icon: 'phone',               color: '#10b981' },
  'teacher private call': { icon: 'phone',               color: '#10b981' },
  end_call:               { icon: 'phone-slash',         color: '#94a3b8' },
  teacher_end_call:       { icon: 'phone-slash',         color: '#94a3b8' },
  'teacher end call':     { icon: 'phone-slash',         color: '#94a3b8' },
  unban:                  { icon: 'unlock',              color: '#10b981' },
  warning_issued:         { icon: 'exclamation-circle',  color: '#f59e0b' },
  audio_suspicious:       { icon: 'volume-high',         color: '#f59e0b' },
  env_scan_completed:     { icon: 'street-view',         color: '#10b981' },
  env_scan_person_detected: { icon: 'user-group',        color: '#ef4444' },
  env_scan_unavailable:   { icon: 'street-view',         color: '#94a3b8' },
  vision_profile_lite:    { icon: 'gauge',               color: '#94a3b8' },
  face_detection_unavailable: { icon: 'triangle-exclamation', color: '#94a3b8' },
  live_monitoring_unavailable: { icon: 'video-slash', color: '#94a3b8' },
  live_media_republished: { icon: 'video', color: '#94a3b8' },
  client_version: { icon: 'desktop', color: '#94a3b8' },
  client_old_version: { icon: 'triangle-exclamation', color: '#f59e0b' },
  client_crash: { icon: 'triangle-exclamation', color: '#f59e0b' },
  client_error: { icon: 'triangle-exclamation', color: '#94a3b8' },
  client_unclean_exit: { icon: 'triangle-exclamation', color: '#f59e0b' },
  entry_timing: { icon: 'stopwatch', color: '#94a3b8' },
  entry_stuck: { icon: 'hourglass-half', color: '#f59e0b' },
  camera_unavailable: { icon: 'video-slash', color: '#f59e0b' },
  liveness_suspect_static: { icon: 'user-secret', color: '#f59e0b' },
  gaze_away:              { icon: 'eye',                 color: '#f59e0b' },
  head_turned:            { icon: 'rotate',              color: '#f59e0b' },
  talking_detected:       { icon: 'comment-dots',        color: '#f59e0b' },
  suspect_object_detected:{ icon: 'triangle-exclamation',color: '#ef4444' },
  env_scan_object_detected: { icon: 'triangle-exclamation', color: '#f59e0b' },
  liveness_check_failed:  { icon: 'eye',                 color: '#f59e0b' },
  sustained_audio_detected: { icon: 'microphone-lines',  color: '#f59e0b' },
  multi_screen_detected:  { icon: 'display',             color: '#ef4444' },
}

/* ── Page ────────────────────────────────────────────────────────────────── */

type Filter = 'all' | 'in_progress' | 'high_risk' | 'banned'

export default function ProctorMonitorPage() {
  const { id } = useParams<{ id: string }>()
  const router  = useRouter()
  const { success, error: toastErr, warning } = useToast()

  const [data,       setData]       = useState<ProctorData | null>(null)
  const [agent,      setAgent]      = useState<AgentStatus | null>(null)
  const [loading,    setLoading]    = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [filter,     setFilter]     = useState<Filter>('in_progress')
  const [search,     setSearch]     = useState('')
  // Pagination de la grille vidéo — un professeur/admin ouvrant un examen à
  // 1000+ étudiants recevait auparavant TOUTES les tentatives d'un coup
  // (contrairement au surveillant, déjà borné à son groupe côté backend) et
  // la grille tentait d'ouvrir autant de connexions LiveKit simultanées,
  // au risque de geler l'onglet. Grille limitée à VIDEO_PAGE_SIZE tuiles.
  // Pagination de toutes les listes (grille vidéo, tableaux En cours / Terminés / Exclus, hors ligne) :
  // page + taille par liste ; « Afficher plus » en bas agrandit la page.
  const [pgState, setPgState] = useState<Record<string, { page: number; size: number }>>({})
  useEffect(() => { setPgState(p => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, { ...v, page: 0 }]))) }, [search, filter])
  // Compteur incrémenté à chaque piste vidéo reçue/perdue : sert de
  // déclencheur au ré-attachement des <video> des tuiles affichées (voir
  // l'effet « attache les vidéos des tuiles visibles » plus bas).
  const [trackTick, setTrackTick] = useState(0)
  const bumpTracks = useCallback(() => setTrackTick(t => t + 1), [])
  const [camOn,      setCamOn]      = useState(false)
  const [micOn,      setMicOn]      = useState(false)
  const [recording,  setRecording]  = useState(false)

  /* modal: message/avertissement */
  // identity optionnelle — absente quand l'action part du panneau d'alertes
  // de l'agent (données non typées venant de /api/agent/alerts, pas de la
  // liste live des étudiants) : broadcastToStudent se contente alors de ne
  // pas pousser via LiveKit, l'appel HTTP existant reste inchangé.
  const [msgModal, setMsgModal] = useState<{ attemptId: number; name: string; type: 'message' | 'warning'; identity?: string } | null>(null)
  const [msgText,  setMsgText]  = useState('')
  const [sending,  setSending]  = useState(false)

  /* modal: exclusion */
  const [banModal,  setBanModal]  = useState<{ attemptId: number; name: string; identity?: string } | null>(null)
  const [identityModal, setIdentityModal] = useState<{ attemptId: number; name: string; identity: string } | null>(null)
  const [identityVerifying, setIdentityVerifying] = useState(false)
  const [banReason, setBanReason] = useState('')
  const [banning,   setBanning]   = useState(false)

  /* modal: temps supplémentaire */
  const [extraModal,   setExtraModal]   = useState<{ attemptId: number; name: string; delayS?: number | null } | null>(null)
  // Code de sortie d'urgence de l'application CEI Examen : généré à la demande, valable 15 min, utilisable une seule fois
  const [exitCodeModal, setExitCodeModal] = useState<{ attemptId: number; name: string; code?: string; expiresAt?: number; busy?: boolean; error?: string } | null>(null)
  // Liste des étudiants (tableaux) : repliée par défaut — avec des centaines d'étudiants elle repoussait les cartes vidéo tout en bas.
  // Seul le choix d'affichage est mémorisé dans le navigateur de l'enseignant ; la page fonctionne sans.
  const [showStudentList, setShowStudentList] = useState(false)
  useEffect(() => { try { if (localStorage.getItem('cei_monitor_list_open') === '1') setShowStudentList(true) } catch { /* stockage indisponible */ } }, [])
  const toggleStudentList = () => setShowStudentList(v => { const n = !v; try { localStorage.setItem('cei_monitor_list_open', n ? '1' : '0') } catch { /* ignoré */ } return n })
  const [extraMins,    setExtraMins]    = useState('15')
  const [grantingTime, setGrantingTime] = useState(false)

  /* modal: note de surveillance */
  const [noteModal,  setNoteModal]  = useState<{ attemptId: number; name: string } | null>(null)
  const [noteText,   setNoteText]   = useState('')
  const [savingNote, setSavingNote] = useState(false)

  /* modal: écran partagé */
  const [screenModal, setScreenModal] = useState<{ attemptId: number; name: string; identity: string } | null>(null)
  const screenVideoRef = useRef<HTMLVideoElement | null>(null)

  /* modal: zoom caméra secondaire (smartphone) — pour voir clairement les angles morts */
  const [phoneZoomModal, setPhoneZoomModal] = useState<{ attemptId: number; name: string; identity: string } | null>(null)
  const phoneZoomVideoRef = useRef<HTMLVideoElement | null>(null)

  /* panel: logs */
  const [logsPanel, setLogsPanel] = useState<{ name: string; logs: any[] } | null>(null)
  const [loadingLogs, setLoadingLogs] = useState(false)

  /* enregistrements individuels */
  const [recSet, setRecSet] = useState<Set<number>>(new Set())
  const roomEgressRef = useRef<string | null>(null)

  /* boutons écran par étudiant (visible si screen share actif) */
  const [screenSet, setScreenSet] = useState<Set<string>>(new Set())
  // Caméra secondaire (smartphone) — identités LiveKit "student-{id}-phone",
  // suffixe strippé pour retrouver l'identité PRINCIPALE (livekit_identity)
  // à laquelle rattacher la miniature dans VideoCard.
  const [phoneLiveSet, setPhoneLiveSet] = useState<Set<string>>(new Set())
  // Alertes en direct (bruit/parole, changement de focus, plusieurs écrans…)
  // reçues via le canal de données LiveKit — badge flottant transitoire sur
  // la tuile vidéo concernée, en plus (pas à la place) de la trace complète
  // déjà enregistrée dans l'historique de surveillance (preuve, consultable
  // après coup via "Logs"). Clé = identité de base (student-{id}).
  const [liveAlerts, setLiveAlerts] = useState<Map<string, { eventType: string; message: string }>>(new Map())
  const liveAlertTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const livePrioRef = useRef<Map<string, number>>(new Map())   // priorité de l'alerte actuellement affichée par étudiant
  useEffect(() => () => { liveAlertTimersRef.current.forEach(t => clearTimeout(t)); liveAlertTimersRef.current.clear() }, [])

  /* identités LiveKit des étudiants actuellement connectés */
  const [liveSet, setLiveSet] = useState<Set<string>>(new Set())

  /* messages étudiants */
  const [studentMsgs, setStudentMsgs]       = useState<any[]>([])
  const [studentMsgsModal, setStudentMsgsModal] = useState(false)
  const lastMsgTsRef = useRef<string | null>(null)
  const seenStudentMsgIdsRef = useRef<Set<number>>(new Set())
  const [newMsgCount, setNewMsgCount]       = useState(0)

  /* modal enregistrements */
  const [recModal,    setRecModal]    = useState(false)
  const [recTab,      setRecTab]      = useState<'videos' | 'snapshots'>('videos')
  const [videoRecs,   setVideoRecs]   = useState<any>(null)
  const [snapRecs,    setSnapRecs]    = useState<any>(null)
  const [loadingRecs, setLoadingRecs] = useState(false)
  const [selectedSnapIdx, setSelectedSnapIdx] = useState(0)
  const [zoomedSnapshot, setZoomedSnapshot] = useState<{src: string; ts: string; et: string} | null>(null)

  /* alertes agent */
  const [agentAlerts, setAgentAlerts] = useState<any[]>([])
  // Préparation des étudiants (test technique, 18/11/2026) : prêts / à surveiller / non prêts / jamais testés, avec la cause pour chacun.
  const [readiness, setReadiness] = useState<{ total: number; counts: Record<string, number>; students: { student_id: number; name: string; status: string; problems: string[] }[]; truncated?: boolean } | null>(null)
  const [readyOpen, setReadyOpen] = useState(false)
  // Santé de l'examen (administrateur, responsable, enseignant) : mesurée par la plateforme chaque minute, jamais découverte après coup (voir services/exam_vitals.py)
  const [vitals, setVitals] = useState<{ niveau: 'ok' | 'attention' | 'critique'; verdict: string; problems: { code: string; niveau: string; message: string; conseil: string }[]; kpi: Record<string, number | null> } | null>(null)
  const [vitalsOpen, setVitalsOpen] = useState(false)
  useEffect(() => {
    let off = false
    const load = () => api.get<any>(`/api/online_exams/${id}/vitals`).then(r => { if (!off) setVitals(r) }).catch(() => {})    // 403 pour un surveillant : sans effet
    load(); const t = setInterval(load, 60_000)
    return () => { off = true; clearInterval(t) }
  }, [id])
  useEffect(() => {
    let off = false
    const load = () => api.get<any>(`/api/online_exams/${id}/readiness`).then(r => { if (!off) setReadiness(r) }).catch(() => {})
    load(); const t = setInterval(load, 60_000)
    return () => { off = true; clearInterval(t) }
  }, [id])
  const [agentPanel,  setAgentPanel]  = useState(false)
  const [alertBadge,  setAlertBadge]  = useState(0)
  const [lkConnected, setLkConnected] = useState(false)      // liaison vidéo du surveillant avec la salle d'examen (sert à dire la vérité quand la grille est vide)

  /* appel privé */
  const [privateCall,   setPrivateCall]   = useState<{ attemptId: number; name: string } | null>(null)
  // Références de l'appel privé : déclarées ICI, avec les autres hooks (jamais après un retour anticipé du composant : erreur React 310, page de surveillance blanche).
  const callStartingRef = useRef(false)          // un seul appel à la fois : un double clic ne lance pas deux appels (ni deux avertissements à l'étudiant)
  const callEidRef = useRef('')
  const callEndingRef = useRef(false)
  // Appel d'un surveillant par le responsable d'examen / l'enseignant / l'administrateur (même mécanisme que l'appel superviseur → surveillant)
  const [callProctor, setCallProctor] = useState<{ id: number; name: string } | null>(null)
  const [callStaff, setCallStaff] = useState<{ id: number; name: string; role: string; meId: number } | null>(null)      // le SURVEILLANT appelle le personnel
  const [privateStatus, setPrivateStatus] = useState('')
  const [privateCamOn,  setPrivateCamOn]  = useState(false)
  const [privateMicOn,  setPrivateMicOn]  = useState(false)
  const privateRoomRef  = useRef<any>(null)
  const privateCamRef   = useRef<any>(null)
  const privateMicRef   = useRef<any>(null)

  /* code de reprise à usage unique — généré pendant l'appel privé, après
     vérification d'identité, pour permettre à l'étudiant de rouvrir sa
     tentative depuis son dashboard */
  const [accessCode, setAccessCode] = useState<{ code: string; expires_at: string } | null>(null)
  const [generatingCode, setGeneratingCode] = useState(false)

  /* LiveKit */
  const roomRef         = useRef<any>(null)
  const reconnectLKRef  = useRef<() => void>(() => {})
  const videoTracksRef  = useRef<Map<string, any>>(new Map())
  const screenTracksRef = useRef<Map<string, any>>(new Map())
  const [proctorStatus, setProctorStatus] = useState<Map<string, {online:boolean;camOn:boolean;micOn:boolean}>>(new Map())
  const myLocalCamRef   = useRef<any>(null)
  const myLocalMicRef   = useRef<any>(null)

  const pollRef   = useRef<ReturnType<typeof setInterval> | null>(null)
  const agentPoll = useRef<ReturnType<typeof setInterval> | null>(null)
  // Alertes déjà notifiées (popup navigateur) — sans ce suivi, chaque
  // interrogation (15s) réémettait une notification pour TOUTE alerte URGENT
  // encore non lue, y compris celles déjà affichées à l'interrogation
  // précédente, donnant l'impression d'un flot de notifications répétitives.
  const notifiedAlertsRef = useRef<Set<string>>(new Set())
  const dataRef   = useRef<ProctorData | null>(null)

  /* ── Vigilance superviseur (A/B/C) — voir proctor_heartbeat côté backend ───
     Tier A : interaction réelle (souris/clavier) + onglet visible au premier plan
     Tier B : A + a consulté un élément lié à un étudiant précis récemment
     Tier C : B + présence caméra du surveillant vérifiée périodiquement */
  const [vigilanceLevel, setVigilanceLevel] = useState<'A' | 'B' | 'C'>('A')
  const vigilanceLevelRef = useRef<'A' | 'B' | 'C'>('A')
  const lastInteractionRef = useRef<number>(Date.now())
  const lastStudentViewRef = useRef<number>(0)
  const facePresentRef = useRef(false)
  const [cameraCheckActive, setCameraCheckActive] = useState(false)
  const visionCamStreamRef = useRef<MediaStream | null>(null)

  /* ── Chargement données ─────────────────────────────────────────────────── */

  const loadData = useCallback(async (bg = false) => {
    if (bg) setRefreshing(true)
    try {
      const res = await api.get<ProctorData>(`/api/online_exams/${id}/active_proctoring`)
      setData(res); dataRef.current = res
      /* ré-attacher les tracks déjà reçus */
      setTimeout(() => {
        res.attempts?.forEach(s => {
          const track = videoTracksRef.current.get(s.livekit_identity)
          if (track) attachVideo(s.livekit_identity, track)
        })
      }, 100)
    } catch (e: unknown) {
      if (!bg) toastErr(errMsg(e) || 'Erreur de chargement')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [id]) // eslint-disable-line

  const loadAgent = useCallback(async () => {
    try {
      const res = await api.get<AgentStatus>(`/api/agent/status?exam_id=${id}`)
      setAgent(res)
    } catch {}
  }, [id])

  const loadStudentMessages = useCallback(async () => {
    try {
      const since = lastMsgTsRef.current ? `?since=${encodeURIComponent(lastMsgTsRef.current)}` : ''
      const res = await api.get<any>(`/api/online_exams/${id}/student_messages${since}`)
      let newMsgs: any[] = res.messages || []
      // Filtrage frontend : ne garder que les messages des étudiants du groupe courant
      // (le backend filtre déjà pour les surveillants, mais on double-vérifie)
      const myAttemptIds = new Set((dataRef.current?.attempts || []).map((s: Student) => s.attempt_id))
      const myRole = dataRef.current?.my_role
      if (myRole === 'surveillant' && myAttemptIds.size > 0) {
        newMsgs = newMsgs.filter((m: any) => myAttemptIds.has(m.attempt_id))
      }
      // Un message déjà affiché (même identifiant serveur) ne l'est jamais deux fois : ni doublon dans la
      // liste, ni nouveau bip/toast de « demande d'appel » à chaque interrogation.
      newMsgs = newMsgs.filter((m: any) => m.type !== 'call_ended')   // « a terminé l'appel privé » n'est pas un message (30/11/2026) : jamais affiché ni compté
      if (newMsgs.length > 0) {
        if (!lastMsgTsRef.current || newMsgs[0].timestamp > lastMsgTsRef.current) lastMsgTsRef.current = newMsgs[0].timestamp
        newMsgs = newMsgs.filter((m: any) => {
          if (m.log_id == null) return true
          if (seenStudentMsgIdsRef.current.has(m.log_id)) return false
          seenStudentMsgIdsRef.current.add(m.log_id)
          return true
        })
      }
      if (newMsgs.length > 0) {
        setStudentMsgs(prev => [...newMsgs, ...prev].slice(0, 100))
        setNewMsgCount(prev => prev + newMsgs.length)
        // Une demande d'appel est plus urgente qu'un simple message — l'étudiant
        // attend activement, donc on le signale immédiatement plutôt que de
        // laisser découvrir la demande en ouvrant le panneau de messages.
        newMsgs.filter(m => m.type === 'call_request').forEach(m => {
          warning(m.reason === 'resume' ? `${m.student_name} demande un appel — reprise après déconnexion` : `${m.student_name} demande un appel vocal`)
        })
      }
    } catch {}
  }, [id]) // eslint-disable-line

  const fetchAgentAlerts = useCallback(async () => {
    try {
      const data = await api.get<any>(`/api/agent/alerts?exam_id=${id}`)
      const alerts: any[] = data.alerts || []
      const count: number = new Set(alerts.filter((a: any) => !a.read).map((a: any) => a.attempt_id)).size || 0      // étudiants distincts à regarder (plus le nombre d'alertes brutes)
      setAgentAlerts(alerts)
      setAlertBadge(count)
      // Notifications navigateur pour les alertes URGENT — une seule fois par
      // alerte (voir notifiedAlertsRef), pas à chaque interrogation.
      if (typeof window !== 'undefined' && Notification.permission === 'granted') {
        alerts.filter((a: any) => a.level === 'URGENT').forEach((a: any) => {
          const alertKey = `${a.attempt_id}-${a.timestamp || ''}`
          if (notifiedAlertsRef.current.has(alertKey)) return
          notifiedAlertsRef.current.add(alertKey)
          new Notification('URGENT — CEI Surveillance', {
            body: `${a.student_name} — Risque ${a.risk_score}/100`,
          })
        })
      }
    } catch {}
  }, []) // eslint-disable-line

  useEffect(() => {
    // Demander permission notifications navigateur (comme l'original)
    if (typeof window !== 'undefined' && Notification.permission === 'default') {
      Notification.requestPermission()
    }
    loadData()
    loadAgent()
    fetchAgentAlerts()
    loadStudentMessages()
    pollRef.current   = setInterval(() => loadData(true), 8_000)
    agentPoll.current = setInterval(loadAgent, 30_000)
    const msgPoll  = setInterval(loadStudentMessages, 20_000)
    const bellPoll = setInterval(fetchAgentAlerts,    15_000)
    return () => {
      if (pollRef.current)   clearInterval(pollRef.current)
      if (agentPoll.current) clearInterval(agentPoll.current)
      clearInterval(msgPoll)
      clearInterval(bellPoll)
      const lkRoom = roomRef.current
      roomRef.current = null // évite la reconnexion automatique après démontage
      lkRoom?.disconnect()
      privateRoomRef.current?.disconnect()
    }
  }, []) // eslint-disable-line

  /* Heartbeat périodique — tant qu'un surveillant garde cette page ouverte, le
     backend sait qu'il est toujours en ligne. Si les heartbeats cessent, ses
     étudiants sont automatiquement réaffectés aux autres surveillants (Notes
     point 11 — bascule dynamique en cas de déconnexion). */
  useEffect(() => {
    if (data?.my_role !== 'surveillant') return
    const send = async () => {
      const now = Date.now()
      const interacting = (now - lastInteractionRef.current < 45_000)
        && typeof document !== 'undefined' && document.visibilityState === 'visible' && document.hasFocus()
      // Fenêtre un peu sous VIEWED_TTL (300s) côté serveur pour ne jamais
      // paraître "engagé" sur la base d'un signal déjà expiré au moment où
      // le serveur le reçoit.
      const viewed_student = (now - lastStudentViewRef.current < 240_000)
      const face_present = facePresentRef.current
      try {
        const res = await api.post<{ vigilance_level?: 'A' | 'B' | 'C' }>(
          `/api/online_exams/${id}/proctor_heartbeat`,
          { interacting, viewed_student, face_present }
        )
        if (res?.vigilance_level && res.vigilance_level !== vigilanceLevelRef.current) {
          vigilanceLevelRef.current = res.vigilance_level
          setVigilanceLevel(res.vigilance_level)
        }
      } catch {}
    }
    send()
    const hb = setInterval(send, 30_000)
    return () => clearInterval(hb)
  }, [data?.my_role, id])

  /* Tier A — capte toute interaction réelle (souris/clavier/scroll/tactile),
     indépendamment du focus/visibilité qui sont vérifiés séparément ci-dessus. */
  useEffect(() => {
    if (data?.my_role !== 'surveillant') return
    const mark = () => { lastInteractionRef.current = Date.now() }
    const events: (keyof WindowEventMap)[] = ['mousemove', 'keydown', 'click', 'scroll', 'touchstart']
    events.forEach(ev => window.addEventListener(ev, mark, { passive: true }))
    return () => events.forEach(ev => window.removeEventListener(ev, mark))
  }, [data?.my_role])

  /* Tier B — "a réellement consulté un étudiant précis", pas juste bougé la
     souris sur la page : on considère qu'ouvrir n'importe laquelle de ces
     vues ciblées sur un étudiant compte comme un signal de suivi réel. */
  useEffect(() => {
    if (msgModal || banModal || extraModal || noteModal || screenModal || phoneZoomModal || logsPanel || zoomedSnapshot || identityModal) {
      lastStudentViewRef.current = Date.now()
    }
  }, [msgModal, banModal, extraModal, noteModal, screenModal, phoneZoomModal, logsPanel, zoomedSnapshot, identityModal])

  /* Tier C — vérification périodique de présence par la caméra du
     surveillant : uniquement un booléen "visage détecté", jamais d'image
     transmise ni stockée. Caméra dédiée à cette vérification, indépendante
     de celle utilisée pour un éventuel appel LiveKit (camOn/myLocalCamRef),
     pour que le signal reste valable même hors appel. Se déclenche seulement
     si le groupe du surveillant exige le niveau C — jamais par défaut. */
  useEffect(() => {
    if (data?.my_role !== 'surveillant' || vigilanceLevel !== 'C') return
    let cancelled = false
    let tickTimer: ReturnType<typeof setTimeout> | null = null
    let video: HTMLVideoElement | null = null

    async function setup() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 320 }, height: { ideal: 240 } }, audio: false,
        })
        if (cancelled) { stream.getTracks().forEach(t => t.stop()); return }
        visionCamStreamRef.current = stream
        video = document.createElement('video')
        video.srcObject = stream
        video.muted = true
        video.playsInline = true
        await video.play().catch(() => {})
        const ok = await initProctoringVision()
        if (cancelled) return
        setCameraCheckActive(ok)
        if (!ok) return
        const tick = () => {
          if (cancelled || !video) return
          try {
            const sig = analyzeFace(video, Date.now())
            facePresentRef.current = !!(sig && sig.faceCount >= 1)
          } catch { facePresentRef.current = false }
          tickTimer = setTimeout(tick, 20_000)
        }
        tick()
      } catch {
        // Permission caméra refusée ou indisponible : dégradation silencieuse
        // — ce signal manquera simplement, le surveillant plafonnera à "idle"
        // pour ce palier, il n'est jamais bloqué par cette vérification.
        setCameraCheckActive(false)
      }
    }
    setup()
    return () => {
      cancelled = true
      if (tickTimer) clearTimeout(tickTimer)
      visionCamStreamRef.current?.getTracks().forEach(t => t.stop())
      visionCamStreamRef.current = null
      facePresentRef.current = false
    }
  }, [data?.my_role, vigilanceLevel])

  /* ── LiveKit ────────────────────────────────────────────────────────────── */

  useEffect(() => {
    let scriptEl: HTMLScriptElement | null = null
    let cancelled = false
    // Le client LiveKit était chargé depuis un seul CDN : s'il était lent ou
    // bloqué sur le réseau du surveillant, aucune vidéo ne s'affichait,
    // jamais, sans message. Sources de secours essayées dans l'ordre.
    const SOURCES = [
      'https://cdn.jsdelivr.net/npm/livekit-client@2.5.7/dist/livekit-client.umd.min.js',
      'https://unpkg.com/livekit-client@2.5.7/dist/livekit-client.umd.min.js',
      'https://cdnjs.cloudflare.com/ajax/libs/livekit-client/2.5.7/livekit-client.umd.min.js',
    ]
    function loadScript(i: number) {
      if (cancelled) return
      if (i >= SOURCES.length) { console.warn('LiveKit client : aucune source disponible'); return }
      scriptEl?.remove()
      scriptEl = document.createElement('script')
      scriptEl.src = SOURCES[i]
      scriptEl.crossOrigin = 'anonymous'
      scriptEl.onload = () => connectLKWithRetry()
      scriptEl.onerror = () => loadScript(i + 1)
      document.head.appendChild(scriptEl)
    }
    // Une seule tentative de connexion jusqu'ici : un échec réseau
    // ponctuel laissait la grille noire pour toute la séance.
    // Ne renonce JAMAIS (avant : 6 essais puis grille vide pour toute la séance) : essais espacés et étalés, plafonnés à 60 s.
    async function connectLKWithRetry() {
      for (let attempt = 1; !cancelled; attempt++) {
        const ok = await connectLK()
        if (ok || cancelled) return
        await new Promise(r => setTimeout(r, retryDelayMs(attempt)))
      }
    }
    reconnectLKRef.current = () => { if (window.LivekitClient) connectLKWithRetry() }
    if (typeof window !== 'undefined') {
      if (window.LivekitClient) connectLKWithRetry(); else loadScript(0)
    }
    return () => { cancelled = true; if (scriptEl) scriptEl.remove() }
  }, [id]) // eslint-disable-line

  /* Abonnements : au personnel, et des étudiants SEULEMENT à la vidéo des tuiles affichées (jamais leur audio, jamais les pages non affichées).
     Avant : abonnement automatique à ~2 400 pistes par surveillant (lib/lkSubscriptions.ts). */
  function syncSubscriptions() {
    const room = roomRef.current
    if (!room) return
    const visible = [...visibleIdsRef.current, ...modalIdsRef.current]       // tuiles affichées + fenêtres ouvertes (écran, téléphone, identité)
    try {
      room.remoteParticipants.forEach((p: any) => {
        p.trackPublications.forEach((pub: any) => {
          const want = monitorShouldSubscribe(p.identity, pub.kind, visible)
          if (want && !pub.isSubscribed) { try { pub.setSubscribed(true) } catch {} }
          else if (!want && (pub.isSubscribed || pub.isDesired)) { try { pub.setSubscribed(false) } catch {} }
        })
      })
    } catch {}
  }

  async function connectLK(): Promise<boolean> {
    try {
      const tok = await api.get<{ ws_url: string; token: string }>(`/api/online_exams/${id}/proctor_token`)
      if (!tok.ws_url || !tok.token) return false
      const LK   = window.LivekitClient
      // Ferme une éventuelle ancienne salle (reconnexion complète) avant d'en
      // ouvrir une nouvelle, sinon deux salles se disputeraient les tuiles.
      const oldRoom = roomRef.current
      roomRef.current = null
      try { oldRoom?.disconnect() } catch {}
      const room = new LK.Room({ adaptiveStream: true, dynacast: true })
      roomRef.current = room
      room.on(LK.RoomEvent.TrackPublished, () => syncSubscriptions())
      room.on(LK.RoomEvent.ParticipantConnected, () => syncSubscriptions())
      // Perte définitive de la salle (le client LiveKit retente seul en
      // premier) : on se reconnecte au lieu de laisser la grille figée.
      room.on(LK.RoomEvent.Disconnected, () => {
        if (roomRef.current !== room) return
        setLkConnected(false)
        setTimeout(() => { if (roomRef.current === room) reconnectLKRef.current() }, 3000)
      })

      // Alertes en direct (bruit prolongé, changement d'onglet/focus,
      // plusieurs écrans) diffusées par la page d'examen de l'étudiant sur
      // ce même canal — voir broadcastLiveAlert côté exam/[id]/page.tsx.
      room.on(LK.RoomEvent.DataReceived, (payload: Uint8Array, participant: any) => {
        try {
          const msg = JSON.parse(new TextDecoder().decode(payload))
          if (msg?.kind !== 'proctor_live_alert') return
          const identity = participant?.identity
          if (!identity || !identity.startsWith('student-')) return
          const prio = liveAlertPriority(msg.event_type)
          const shown = livePrioRef.current.get(identity)
          if (shown !== undefined && shown > prio) return   // un signal plus important est déjà affiché sur cette vignette
          livePrioRef.current.set(identity, prio)
          setLiveAlerts(prev => {
            const next = new Map(prev)
            next.set(identity, { eventType: msg.event_type, message: msg.message })
            return next
          })
          const timers = liveAlertTimersRef.current
          if (timers.has(identity)) clearTimeout(timers.get(identity))
          timers.set(identity, setTimeout(() => {
            setLiveAlerts(prev => { const n = new Map(prev); n.delete(identity); return n })
            livePrioRef.current.delete(identity)
            timers.delete(identity)
          }, prio === 1 ? 4000 : 7000))
        } catch {}
      })

      room.on(LK.RoomEvent.TrackSubscribed, (track: any, pub: any, participant: any) => {
        const identity = participant.identity
        if (identity.startsWith('proctor-') || identity.startsWith('teacher-')) {
          setProctorStatus(prev => {
            const next = new Map(prev)
            const st = next.get(identity) || { online: true, camOn: false, micOn: false }
            if (track.kind === 'video') st.camOn = true
            if (track.kind === 'audio') st.micOn = true
            st.online = true
            next.set(identity, st)
            return next
          })
          return
        }
        if (!identity.startsWith('student-')) return
        // Caméra secondaire (smartphone) — identité student-{id}-phone,
        // distincte de la caméra principale student-{id} mais NON gérée par
        // le comptage livekit_identity===identity ci-dessous (aucune
        // correspondance exacte possible, le suffixe -phone n'existe pas
        // côté attempt). Rattachée à une miniature dédiée dans VideoCard.
        if (identity.endsWith('-phone')) {
          if (track.kind === 'video') {
            const baseIdentity = identity.slice(0, -'-phone'.length)
            videoTracksRef.current.set(identity, track)
            setPhoneLiveSet(prev => new Set(prev).add(baseIdentity))
            setTimeout(() => attachVideo(identity, track), 50)
            bumpTracks()
          }
          return
        }
        const isScreen = pub.source === LK.Track.Source.ScreenShare || pub.trackName === 'screen'
        if (track.kind === 'video') {
          if (isScreen) {
            screenTracksRef.current.set(identity, track)
            setScreenSet(prev => new Set(prev).add(identity))
          } else {
            videoTracksRef.current.set(identity, track)
            setData(prev => {
              if (!prev) return prev
              const s = prev.attempts.find(a => a.livekit_identity === identity)
              if (s) setTimeout(() => attachVideo(identity, track), 50)
              return prev
            })
            bumpTracks()
          }
        }
      })

      room.on(LK.RoomEvent.TrackUnsubscribed, (track: any, pub: any, participant: any) => {
        const identity = participant.identity
        if (identity.startsWith('proctor-') || identity.startsWith('teacher-')) {
          setProctorStatus(prev => {
            const next = new Map(prev)
            const st = next.get(identity) || { online: true, camOn: false, micOn: false }
            if (track.kind === 'video') st.camOn = false
            if (track.kind === 'audio') st.micOn = false
            next.set(identity, st)
            return next
          })
          return
        }
        if (identity.endsWith('-phone') && identity.startsWith('student-')) {
          if (track.kind === 'video') {
            const baseIdentity = identity.slice(0, -'-phone'.length)
            videoTracksRef.current.delete(identity)
            setPhoneLiveSet(prev => { const n = new Set(prev); n.delete(baseIdentity); return n })
          }
          return
        }
        const isScreen = pub.source === LK.Track.Source?.ScreenShare || pub.trackName === 'screen'
        if (track.kind === 'video') {
          if (isScreen) {
            screenTracksRef.current.delete(identity)
            setScreenSet(prev => { const n = new Set(prev); n.delete(identity); return n })
          } else {
            videoTracksRef.current.delete(identity)
            const el = document.getElementById(`video-${identity}`) as HTMLVideoElement | null
            const ph = document.getElementById(`ph-${identity}`)
            if (el) el.style.display = 'none'
            if (ph) ph.style.display = 'flex'
            bumpTracks()
          }
        }
      })

      room.on(LK.RoomEvent.ParticipantConnected, (participant: any) => {
        const ident = participant.identity
        if (ident.startsWith('proctor-') || ident.startsWith('teacher-')) {
          setProctorStatus(prev => {
            const next = new Map(prev)
            const st = next.get(ident) || { online: false, camOn: false, micOn: false }
            st.online = true
            next.set(ident, st)
            return next
          })
          // Toast connexion surveillant (comme l'original)
          setData(prev => {
            if (prev && ident.startsWith('proctor-')) {
              const p = prev.proctors.find((p: Proctor) => p.proctor_identity === ident)
              if (p) success(`Surveillant ${p.proctor_name} connecté`)
            }
            return prev
          })
          return
        }
        if (ident.startsWith('student-') && !ident.endsWith('-phone')) {
          setLiveSet(prev => new Set(prev).add(ident))
        }
      })

      room.on(LK.RoomEvent.ParticipantDisconnected, (participant: any) => {
        const ident = participant.identity
        if (ident.startsWith('proctor-') || ident.startsWith('teacher-')) {
          setProctorStatus(prev => {
            const next = new Map(prev)
            next.set(ident, { online: false, camOn: false, micOn: false })
            return next
          })
          // Toast déconnexion surveillant (comme l'original)
          setData(prev => {
            if (prev && ident.startsWith('proctor-')) {
              const p = prev.proctors.find((p: Proctor) => p.proctor_identity === ident)
              if (p) toastErr(`Surveillant ${p.proctor_name} déconnecté`)
            }
            return prev
          })
          return
        }
        if (ident.startsWith('student-') && ident.endsWith('-phone')) {
          const baseIdentity = ident.slice(0, -'-phone'.length)
          videoTracksRef.current.delete(ident)
          setPhoneLiveSet(prev => { const n = new Set(prev); n.delete(baseIdentity); return n })
          return
        }
        if (ident.startsWith('student-')) {
          setLiveSet(prev => { const n = new Set(prev); n.delete(ident); return n })
          videoTracksRef.current.delete(ident)
          const el = document.getElementById(`video-${ident}`) as HTMLVideoElement | null
          const ph = document.getElementById(`ph-${ident}`)
          if (el) el.style.display = 'none'
          if (ph) ph.style.display = 'flex'
        }
      })

      await room.connect(tok.ws_url, tok.token, { autoSubscribe: false })
      setLkConnected(true)
      syncSubscriptions()

      /* participants déjà présents au moment de la connexion */
      const alreadyLive: string[] = []
      const initProctorStatus = new Map<string, {online:boolean;camOn:boolean;micOn:boolean}>()
      room.remoteParticipants.forEach((p: any) => {
        const ident = p.identity
        if (ident.startsWith('proctor-') || ident.startsWith('teacher-')) {
          const st = { online: true, camOn: false, micOn: false }
          p.trackPublications.forEach((pub: any) => {
            if (!pub.track) return
            if (pub.track.kind === 'video') st.camOn = true
            if (pub.track.kind === 'audio') st.micOn = true
          })
          initProctorStatus.set(ident, st)
          return
        }
        if (!ident.startsWith('student-')) return
        if (ident.endsWith('-phone')) {
          const baseIdentity = ident.slice(0, -'-phone'.length)
          p.trackPublications.forEach((pub: any) => {
            if (!pub.track || pub.kind !== 'video') return
            videoTracksRef.current.set(ident, pub.track)
            setPhoneLiveSet(prev => new Set(prev).add(baseIdentity))
            setTimeout(() => attachVideo(ident, pub.track), 100)
          })
          return
        }
        alreadyLive.push(ident)
        p.trackPublications.forEach((pub: any) => {
          if (!pub.track || pub.kind !== 'video') return
          const isScreen = pub.source === LK.Track.Source.ScreenShare || pub.trackName === 'screen'
          if (isScreen) {
            screenTracksRef.current.set(ident, pub.track)
            setScreenSet(prev => new Set(prev).add(ident))
          } else {
            videoTracksRef.current.set(ident, pub.track)
            setData(prev => {
              if (!prev) return prev
              const s = prev.attempts.find(a => a.livekit_identity === ident)
              if (s) setTimeout(() => attachVideo(ident, pub.track), 100)
              return prev
            })
          }
        })
      })
      // Fusionner (pas remplacer) pour éviter la condition de course avec TrackSubscribed
      if (initProctorStatus.size > 0) {
        setProctorStatus(prev => {
          const next = new Map(prev)
          initProctorStatus.forEach((st, id) => next.set(id, st))
          return next
        })
      }
      if (alreadyLive.length > 0) {
        setLiveSet(new Set(alreadyLive))
      }
      bumpTracks()
      return true
    } catch (e) { console.warn('LiveKit proctor connection failed:', e); return false }
  }

  function attachVideo(identity: string, track: any) {
    const el = document.getElementById(`video-${identity}`) as HTMLVideoElement | null
    const ph = document.getElementById(`ph-${identity}`)
    if (!el) return
    try {
      track.attach(el)
      el.style.display = 'block'
      if (ph) ph.style.display = 'none'
      // track.attach() pose bien srcObject mais ne garantit pas que
      // l'élément démarre réellement le décodage — constaté en réel : la
      // miniature caméra secondaire restait bloquée à l'état HAVE_NOTHING
      // (readyState 0, videoWidth/Height 0) malgré un track "live", tant
      // qu'aucun <video> n'avait explicitement réussi son play() ; l'ouvrir
      // en grand (nouvel élément, nouveau play() réussi) "débloquait" alors
      // aussi la miniature d'origine — même track, même récepteur RTP.
      // Appel explicite ici pour ne plus dépendre de cette course.
      el.play?.().catch(() => {})
    } catch {}
  }

  /* ── Toggles caméra / micro ──────────────────────────────────────────────── */

  async function toggleCam() {
    const room = roomRef.current
    if (!room) { toastErr('Connexion de surveillance non établie — rechargez la page'); return }
    const LK = window.LivekitClient
    try {
      if (!camOn) {
        const track = await LK.createLocalVideoTrack({ facingMode: 'user' })
        await room.localParticipant.publishTrack(track)
        myLocalCamRef.current = track
        setCamOn(true)
        success('Caméra activée')
      } else {
        if (myLocalCamRef.current) {
          myLocalCamRef.current.stop()
          await room.localParticipant.unpublishTrack(myLocalCamRef.current)
        }
        myLocalCamRef.current = null
        setCamOn(false)
        success('Caméra coupée')
      }
    } catch (e: unknown) { toastErr(mediaHelp(e as { name?: string })) }
  }

  async function toggleMic() {
    let room = roomRef.current
    if (!room || room.state !== 'connected') {
      // Avant : « rechargez la page » (rapport du 17/11 : micro impossible à activer). La liaison se rétablit seule : on attend jusqu'à 15 s puis on active.
      toastErr('La liaison avec la salle se rétablit : le micro s\'activera dans quelques secondes.')
      for (let i = 0; i < 30 && (!roomRef.current || roomRef.current.state !== 'connected'); i++) await new Promise(r => setTimeout(r, 500))
      room = roomRef.current
      if (!room || room.state !== 'connected') { toastErr('La liaison avec la salle n\'est pas rétablie : cliquez sur « Se reconnecter » ou rechargez la page.'); return }
    }
    const LK = window.LivekitClient
    try {
      if (!micOn) {
        const track = await LK.createLocalAudioTrack()
        await room.localParticipant.publishTrack(track)
        myLocalMicRef.current = track
        setMicOn(true)
        success('Microphone activé')
      } else {
        if (myLocalMicRef.current) {
          myLocalMicRef.current.stop()
          await room.localParticipant.unpublishTrack(myLocalMicRef.current)
        }
        myLocalMicRef.current = null
        setMicOn(false)
        success('Microphone coupé')
      }
    } catch (e: unknown) { toastErr(micHelp(e as { name?: string })) }
  }

  /* Au chargement : retrouver un REC Groupe / REC Salle déjà en cours (page rechargée, autre onglet) */
  useEffect(() => {
    const role = data?.my_role
    if (!role) return
    const endpoint = role === 'surveillant' ? `/api/online_exams/${id}/group_recording` : `/api/online_exams/${id}/room_recording`
    let off = false
    api.post(endpoint, { action: 'status' }).then((res: any) => {
      if (off || !res?.known) return
      roomEgressRef.current = res.egress_id ?? null
      setRecording(!!res.recording)
    }).catch(() => {})
    return () => { off = true }
  }, [id, data?.my_role])

  async function toggleGroupRec() {
    const role = data?.my_role || 'professor'
    const isSurv = role === 'surveillant'
    const endpoint = isSurv
      ? `/api/online_exams/${id}/group_recording`
      : `/api/online_exams/${id}/room_recording`
    try {
      if (!recording) {
        const res: any = await api.post(endpoint, { action: 'start' })
        roomEgressRef.current = res?.egress_id ?? null
        setRecording(true)
        const g = Number(res?.grids || 0), n = Number(res?.students || 0)
        success(`${isSurv ? 'REC Groupe' : 'REC Salle'} démarré en grille — ${n} étudiant(s), ${g} vidéo(s)`)
        // Capacité partielle : on le dit tout de suite plutôt que de laisser croire que tout est filmé.
        if (res?.partial) warning(`${res?.errors || 0} grille(s) n'ont pas pu démarrer (capacité d'enregistrement atteinte). Les autres sont bien enregistrées.`)
      } else {
        await api.post(endpoint, { action: 'stop', egress_id: roomEgressRef.current })
        roomEgressRef.current = null
        setRecording(false); success('Enregistrement arrêté')
      }
    } catch (e: unknown) { toastErr(errMsg(e) || 'Erreur enregistrement') }
  }

  /* ── Enregistrement individuel ──────────────────────────────────────────── */

  async function toggleStudentRec(attemptId: number) {
    const starting = !recSet.has(attemptId)
    try {
      await api.post(`/api/exam_attempts/${attemptId}/recording`, { action: starting ? 'start' : 'stop' })
      if (starting) {
        setRecSet(prev => new Set(prev).add(attemptId))
        success('Enregistrement démarré')
      } else {
        setRecSet(prev => { const n = new Set(prev); n.delete(attemptId); return n })
        success('Enregistrement arrêté')
      }
    } catch (e: unknown) { toastErr(errMsg(e) || 'Erreur REC') }
  }

  /* ── Actions message / avertissement / exclusion ─────────────────────────── */

  // Correctif latence (Phase X, point E) — le canal LiveKit est déjà
  // connecté dans les deux sens pendant l'examen (voir RoomEvent.DataReceived
  // ci-dessus, déjà utilisé étudiant→surveillant pour proctor_live_alert).
  // On l'utilise ici symétriquement pour pousser avertissement/ban de façon
  // QUASI INSTANTANÉE, EN PLUS de l'appel HTTP existant (jamais à sa place) :
  // le HTTP + polling 8s (pollTeacherMessages côté exam/[id]/page.tsx) reste
  // le filet de sécurité si LiveKit est déconnecté à ce moment précis. Le
  // format du payload correspond exactement à ce qu'attend déjà
  // handleTeacherMessage côté étudiant (aucune modification requise là-bas).
  // Identifiant d'événement, commun au canal direct ET à l'enregistrement par le serveur (20/11/2026) : l'étudiant reconnaît ainsi le même message ou le même appel reçu par les deux voies,
  // et le serveur n'enregistre jamais deux fois le même (clic répété, nouvel essai réseau).
  const newEid = () => ((typeof crypto !== 'undefined' && (crypto as Crypto).randomUUID ? (crypto as Crypto).randomUUID().replace(/-/g, '') : Date.now().toString(36) + Math.random().toString(36).slice(2, 12)) + '000000000000').slice(0, 24)
  function broadcastToStudent(identity: string | undefined, payload: { type: string; message?: string; eid?: string }) {
    try {
      if (!identity) return // pas d'identity connue (panneau agent) — HTTP+poll reste la seule voie, inchangée
      const room = roomRef.current
      if (!room?.localParticipant) return
      room.localParticipant.publishData(
        new TextEncoder().encode(JSON.stringify(payload)),
        { reliable: true, destinationIdentities: [identity] }
      )
    } catch {}
  }

  async function sendMsg() {
    if (!msgModal || !msgText.trim()) return
    setSending(true)
    try {
      const eid = newEid()
      await api.post(
        `/api/exam_attempts/${msgModal.attemptId}/send_warning`,
        { message: msgText, type: msgModal.type === 'warning' ? 'warning' : 'message', eid }
      )
      broadcastToStudent(msgModal.identity, { type: msgModal.type, message: msgText, eid })
      success(msgModal.type === 'warning' ? 'Avertissement envoyé' : 'Message envoyé')
      setMsgModal(null); setMsgText('')
    } catch (e: unknown) { toastErr(errMsg(e) || 'Erreur') }
    finally { setSending(false) }
  }

  async function banStudent() {
    if (!banModal) return
    setBanning(true)
    try {
      await api.post(`/api/exam_attempts/${banModal.attemptId}/proctor_ban`, { reason: banReason || 'Comportement suspect' })
      broadcastToStudent(banModal.identity, { type: 'ban' })
      success(`${banModal.name} exclu`)
      setBanModal(null); setBanReason('')
      loadData(true)
    } catch (e: unknown) { toastErr(errMsg(e) || 'Erreur') }
    finally { setBanning(false) }
  }

  // Correctif sécurité 27/08 — verdict humain suite à identity_mismatch_sustained.
  // 'confirmed' débloque la reconnaissance faciale côté étudiant (recapture
  // explicite) ; 'rejected' exclut directement la tentative.
  async function verifyIdentity(verdict: 'confirmed' | 'rejected') {
    if (!identityModal) return
    setIdentityVerifying(true)
    try {
      await api.post(`/api/exam_attempts/${identityModal.attemptId}/identity_manual_verify`, { verdict })
      broadcastToStudent(identityModal.identity, verdict === 'confirmed' ? { type: 'identity_cleared', message: 'Identité confirmée par le surveillant' } : { type: 'ban' })
      success(verdict === 'confirmed' ? `Identité confirmée — ${identityModal.name} peut continuer` : `${identityModal.name} exclu`)
      setIdentityModal(null)
      loadData(true)
    } catch (e: unknown) { toastErr(errMsg(e) || 'Erreur') }
    finally { setIdentityVerifying(false) }
  }

  async function grantExtraTime() {
    if (!extraModal) return
    const mins = parseInt(extraMins) || 15
    setGrantingTime(true)
    try {
      const res = await api.put<any>(`/api/exam_attempts/${extraModal.attemptId}/extra-time`, { minutes: mins })
      success(`+${res.added ?? mins} min accordées à ${extraModal.name}${res.total_extra ? ` (total : ${res.total_extra} min)` : ''}`)
      setExtraModal(null); setExtraMins('15')
    } catch (e: unknown) { toastErr(errMsg(e) || 'Erreur temps supplémentaire') }
    finally { setGrantingTime(false) }
  }

  async function saveNote() {
    if (!noteModal || !noteText.trim()) return
    setSavingNote(true)
    try {
      await api.post(`/api/exam_attempts/${noteModal.attemptId}/proctor-note`, { note: noteText })
      success('Note enregistrée')
      setNoteModal(null); setNoteText('')
    } catch (e: unknown) { toastErr(errMsg(e) || 'Erreur note') }
    finally { setSavingNote(false) }
  }

  async function openLogs(s: Student) {
    setLoadingLogs(true)
    setLogsPanel({ name: s.student_name, logs: [] })
    try {
      const res = await api.get<any>(`/api/exam_attempts/${s.attempt_id}/review`)
      /* review retourne { incidents: [], proctor_notes: [], ... } — on fusionne */
      const incidents = (res.incidents ?? []).map((l: any) => ({
        event_type: l.event_type ?? l.type ?? 'event',
        description: l.description ?? l.message ?? '',
        created_at: l.created_at ?? l.timestamp ?? null,
      }))
      const notes = (res.proctor_notes ?? []).map((n: any) => ({
        event_type: 'proctor_note',
        description: `[Note] ${n.note}${n.author ? ` — ${n.author}` : ''}`,
        created_at: n.timestamp ?? null,
      }))
      const all = [...incidents, ...notes].sort((a, b) =>
        new Date(a.created_at ?? 0).getTime() - new Date(b.created_at ?? 0).getTime()
      )
      setLogsPanel({ name: s.student_name, logs: all })
    } catch {
      setLogsPanel({ name: s.student_name, logs: [] })
    } finally { setLoadingLogs(false) }
  }

  function openScreenView(s: Student) {
    setScreenModal({ attemptId: s.attempt_id, name: s.student_name, identity: s.livekit_identity })
  }

  /* attach screen track when modal opens */
  useEffect(() => {
    if (!screenModal || !screenVideoRef.current) return
    const track = screenTracksRef.current.get(screenModal.identity)
    if (track) {
      try { track.attach(screenVideoRef.current) } catch {}
    }
  }, [screenModal])

  function openPhoneZoom(s: Student) {
    setPhoneZoomModal({ attemptId: s.attempt_id, name: s.student_name, identity: s.livekit_identity })
  }

  /* attache le même track LiveKit (déjà utilisé pour la miniature) à la
     grande vidéo du modal — un track peut être attaché à plusieurs <video>
     simultanément, pas besoin de renégocier la connexion. */
  useEffect(() => {
    if (!phoneZoomModal || !phoneZoomVideoRef.current) return
    const track = videoTracksRef.current.get(`${phoneZoomModal.identity}-phone`)
    if (track) {
      try {
        track.attach(phoneZoomVideoRef.current)
        // Même précaution que attachVideo() ci-dessus : attach() seul ne
        // garantit pas le démarrage réel de la lecture.
        phoneZoomVideoRef.current.play?.().catch(() => {})
      } catch {}
    }
    return () => {
      if (track && phoneZoomVideoRef.current) {
        try { track.detach(phoneZoomVideoRef.current) } catch {}
      }
    }
  }, [phoneZoomModal])

  /* ── Vidéos des tuiles visibles ─────────────────────────────────────────── */

  // Identités des tuiles actuellement affichées (renseigné au rendu, plus bas).
  // Cause des écrans noirs « Flux vidéo » : la piste n'était rattachée au
  // <video> qu'une seule fois, 50 ms après sa réception. Une tuile affichée
  // plus tard (changement de page, liste d'étudiants chargée après la piste,
  // rendu ralenti avec 50 flux) restait noire jusqu'au rafraîchissement
  // suivant. On rattache donc à chaque changement de page / de piste / de
  // données, et un chien de garde relance les flux qui n'arrivent pas.
  const visibleIdsRef = useRef<string[]>([])
  const modalIdsRef   = useRef<string[]>([])         // étudiants dont une fenêtre (écran, téléphone, vérification d'identité) est ouverte : restent abonnés

  useEffect(() => {
    syncSubscriptions()                      // changement de page / de filtre : s'abonner aux nouvelles tuiles, se désabonner des anciennes
    function attachVisible() {
      visibleIdsRef.current.forEach(ident => {
        const track = videoTracksRef.current.get(ident)
        if (track) {
          const el = document.getElementById(`video-${ident}`) as HTMLVideoElement | null
          // Ne ré-attache que si nécessaire (évite de réinitialiser un flux qui joue).
          if (el && (el.srcObject == null || el.paused || el.readyState === 0)) attachVideo(ident, track)
        }
        const ptrack = videoTracksRef.current.get(`${ident}-phone`)
        if (ptrack) {
          const pel = document.getElementById(`video-${ident}-phone`) as HTMLVideoElement | null
          if (pel && (pel.srcObject == null || pel.paused || pel.readyState === 0)) attachVideo(`${ident}-phone`, ptrack)
        }
      })
    }
    // Après le rendu des tuiles (React a posé les <video> dans le DOM).
    const t1 = setTimeout(attachVisible, 0)
    const t2 = setTimeout(attachVisible, 600)
    return () => { clearTimeout(t1); clearTimeout(t2) }
  }, [trackTick, pgState.video, liveSet, phoneLiveSet, data, search, filter, loading])

  // Tuile noire alors que l'étudiant est connecté (17/11/2026, « Devoir-IA-Master IL ») : sa caméra n'avait jamais été publiée (ou était coupée) alors que
  // son écran partagé arrivait normalement. Le surveillant le DIT dans la tuile et demande à l'étudiant — lui seul — de republier sa caméra.
  const camMissTicksRef = useRef<Map<string, number>>(new Map())
  const camAskedAtRef   = useRef<Map<string, number>>(new Map())

  function watchCameras(room: any) {
    const notes: Record<string, string> = {
      absent: 'Caméra non diffusée par l’étudiant — relance automatique…',
      muted: 'Caméra coupée chez l’étudiant — relance automatique…',
      not_received: 'Image en cours de chargement…',
    }
    visibleIdsRef.current.forEach(ident => {
      const p = room.remoteParticipants?.get(ident)
      const txt = document.getElementById(`phtxt-${ident}`)
      if (!p) { camMissTicksRef.current.delete(ident); return }
      const view = cameraView(Array.from(p.trackPublications.values()))
      if (view === 'ok') { camMissTicksRef.current.delete(ident); if (txt) txt.textContent = notes.not_received; return }
      if (txt) txt.textContent = notes[view]
      if (view === 'not_received') return                               // publiée : l'abonnement / le watchdog ci-dessous s'en charge
      const ticks = (camMissTicksRef.current.get(ident) || 0) + 1
      camMissTicksRef.current.set(ident, ticks)
      if (ticks < 2) return                                              // ~8 s : laisse le temps à une publication en cours
      const now = Date.now()
      if (!shouldAskRepublish(camAskedAtRef.current.get(ident), now)) return
      camAskedAtRef.current.set(ident, now)
      try {
        room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify({ kind: REQUEST_MEDIA_KIND })), { reliable: true, destinationIdentities: [ident] })
      } catch {}
    })
  }

  useEffect(() => {
    const LK = () => (typeof window !== 'undefined' ? window.LivekitClient : null)
    const timer = setInterval(() => {
      const room = roomRef.current
      const lk = LK()
      if (!room || !lk) return
      syncSubscriptions()
      watchCameras(room)
      visibleIdsRef.current.forEach(ident => {
        const p = room.remoteParticipants?.get(ident)
        if (!p) return
        p.trackPublications.forEach((pub: any) => {
          if (pub.kind !== 'video') return
          if (pub.source === lk.Track.Source.ScreenShare || pub.trackName === 'screen') return
          if (pub.isMuted) return
          if (!pub.isSubscribed) {
            // Abonnement perdu ou jamais abouti : on le redemande.
            try { pub.setSubscribed(true) } catch {}
          } else if (pub.track && videoTracksRef.current.get(ident) !== pub.track) {
            // Piste reçue mais jamais enregistrée (événement manqué).
            videoTracksRef.current.set(ident, pub.track)
            setTrackTick(t => t + 1)
          }
        })
      })
    }, 4000)
    return () => clearInterval(timer)
  }, [])

  /* ── Données dérivées ───────────────────────────────────────────────────── */

  if (loading) return (
    <div style={{ position: 'fixed', inset: 0, background: '#0f172a', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: 'white' }}>
      <div style={{ width: 48, height: 48, border: '4px solid rgba(255,255,255,.1)', borderTopColor: '#3b82f6', borderRadius: '50%', animation: 'spin 1s linear infinite', marginBottom: 16 }} />
      <div style={{ fontSize:18, fontWeight: 600 }}>Chargement du tableau de bord…</div>
      <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
    </div>
  )

  const examTitle     = data?.exam_title  || 'Examen'
  const examStatus    = data?.exam_status || '?'
  const myRole        = data?.my_role     || 'professor'
  const isSurveillant = myRole === 'surveillant'
  const students      = data?.attempts  ?? []
  const proctors      = data?.proctors  ?? []
  const msgsCount     = data?.messages_count ?? 0

  const inProgress    = students.filter(s => s.status === 'in_progress')
  const completed  = students.filter(s => ['submitted', 'auto_submitted'].includes(s.status))
  const banned     = students.filter(s => s.status === 'banned')
  const highRisk   = students.filter(s => s.risk_score >= 60)
  const scored     = completed.filter(s => s.score != null)
  const avgScore   = scored.length ? (scored.reduce((a, s) => a + s.score!, 0) / scored.length) : null

  const agentLastCheck = agent?.last_check_ago_sec != null
    ? (agent.last_check_ago_sec < 60
        ? `il y a ${agent.last_check_ago_sec}s`
        : `il y a ${Math.floor(agent.last_check_ago_sec / 60)}min`)
    : '—'

  /* Grille "Vues en direct" : uniquement les étudiants connectés à LiveKit,
     triés par score de risque décroissant — les étudiants à surveiller en
     priorité apparaissent toujours en premier, sans avoir à filtrer. */
  const liveStudents = students.filter(s => {
    if (!liveSet.has(s.livekit_identity)) return false
    const q = search.toLowerCase()
    if (q && !s.student_name.toLowerCase().includes(q) && !(s.student_email || '').toLowerCase().includes(q)) return false
    /* filtres optionnels pour la vue surveillant */
    if (isSurveillant) {
      if (filter === 'in_progress') return s.status === 'in_progress'
      if (filter === 'high_risk')   return s.risk_score >= 60
      if (filter === 'banned')      return s.status === 'banned'
    }
    return true
  }).sort((a, b) => (b.risk_score ?? 0) - (a.risk_score ?? 0))

  function pgOf(key: string, total: number, defSize: number, maxSize = 1000): Pager {
    const st = pgState[key] || { page: 0, size: defSize }
    const pages = Math.max(1, Math.ceil(total / st.size))
    const page = Math.min(st.page, pages - 1)
    const upd = (patch: Partial<{ page: number; size: number }>) =>
      setPgState(p => ({ ...p, [key]: { page: st.page, size: st.size, ...patch } }))
    return {
      page, pages, size: st.size, total, from: page * st.size, to: Math.min(total, (page + 1) * st.size),
      go: n => upd({ page: Math.max(0, Math.min(pages - 1, n)) }),
      setSize: n => upd({ size: n, page: 0 }),
      more: step => upd({ size: Math.min(maxSize, st.size + step), page: 0 }),
      maxSize,
    }
  }
  const pgVideo = pgOf('video', liveStudents.length, VIDEO_PAGE_SIZE, 48)
  const pagedLiveStudents = liveStudents.slice(pgVideo.from, pgVideo.to)
  visibleIdsRef.current = pagedLiveStudents.map(s => s.livekit_identity)
  modalIdsRef.current = [screenModal?.identity, phoneZoomModal?.identity, identityModal?.identity].filter((x): x is string => !!x)

  /* Étudiants en cours d'examen dont le heartbeat n'a pas été reçu depuis le
     seuil défini — souvent absents de la grille "Vues en direct" (déconnectés
     de LiveKit) et donc auparavant invisibles sans cette liste explicite. */
  const offlineInProgress = inProgress
    .filter(s => offlineSince(s.last_seen_at) != null)
    .sort((a, b) => (offlineSince(b.last_seen_at) ?? 0) - (offlineSince(a.last_seen_at) ?? 0))
  const inProgressRows = inProgress
    .filter(s => {
      const q = search.toLowerCase()
      if (q && !s.student_name.toLowerCase().includes(q)) return false
      if (filter === 'high_risk') return s.risk_score >= 60
      return true
    })
    .sort((a, b) => (b.risk_score ?? 0) - (a.risk_score ?? 0))
  const pgIP = pgOf('inprogress', inProgressRows.length, 25)
  const pgDone = pgOf('completed', completed.length, 25)
  const pgBan = pgOf('banned', banned.length, 25)
  const pgOff = pgOf('offline', offlineInProgress.length, 12)
  const pgProc = pgOf('proctors', proctors.length, 12)

  /* ── Actions communes sur les cartes ──────────────────────────────────────── */
  function openMsg(s: Student, type: 'message' | 'warning') {
    setMsgModal({ attemptId: s.attempt_id, name: s.student_name, type, identity: s.livekit_identity }); setMsgText('')
  }
  function openBan(s: Student) {
    setBanModal({ attemptId: s.attempt_id, name: s.student_name, identity: s.livekit_identity }); setBanReason('')
  }
  async function generateExitCode(attemptId: number, name: string) {
    setExitCodeModal({ attemptId, name, busy: true })
    try {
      const r = await api.post<{ code: string; expires_in: number }>(`/api/exam_attempts/${attemptId}/client_exit_code`, {})
      setExitCodeModal({ attemptId, name, code: r.code, expiresAt: Date.now() + r.expires_in * 1000 })
    } catch (e: unknown) { setExitCodeModal({ attemptId, name, error: errMsg(e) || 'Impossible de générer le code' }) }
  }
  async function waivePhoneCam(s: Student) {
    if (!confirm(`Dispenser ${s.student_name} de la caméra secondaire ?\n\nÀ faire seulement après avoir constaté une vraie panne (téléphone éteint, batterie vide…). Sa copie s'ouvrira sans caméra secondaire ; l'action est enregistrée à votre nom.`)) return
    try {
      await api.post(`/api/exam_attempts/${s.attempt_id}/phone_camera/waive`, { reason: 'dispense par le personnel' })
      success(`${s.student_name} est dispensé de la caméra secondaire`)
    } catch (e: unknown) { toastErr(errMsg(e) || "Impossible de dispenser cet étudiant") }
  }
  function openExitCode(s: Student) {
    if (!confirm(`Générer un code de sortie d'urgence pour ${s.student_name} ?\n\nÀ donner seulement après avoir vérifié une vraie panne (appel ou message). Le code est à usage unique et vaut 15 minutes.`)) return
    generateExitCode(s.attempt_id, s.student_name)
  }
  function openExtra(s: Student) {
    setExtraModal({ attemptId: s.attempt_id, name: s.student_name, delayS: s.entry_delay_s ?? null }); setExtraMins('15')
  }
  function openNote(s: Student) {
    setNoteModal({ attemptId: s.attempt_id, name: s.student_name }); setNoteText('')
  }

  /* ── Alertes agent — marquer comme lue ──────────────────────────────────── */

  async function markAlertRead(attemptId: number) {
    try {
      await api.post('/api/agent/alerts/read', { attempt_ids: [attemptId] })
      fetchAgentAlerts()
    } catch {}
  }

  /* ── Appel privé ────────────────────────────────────────────────────────── */

  async function startPrivateCall(attemptId: number, name: string) {
    if (callStartingRef.current) return
    callStartingRef.current = true
    const eid = newEid(); callEidRef.current = eid
    setPrivateCall({ attemptId, name })
    setPrivateStatus('Connexion en cours…')
    setPrivateCamOn(false)
    setPrivateMicOn(false)
    try {
      const LK  = window.LivekitClient
      if (!LK) throw new Error('Module de surveillance non chargé')
      // Délai d'activation du micro (rapport du 17/11) : avant, tout se faisait l'un après l'autre (avertissement, jeton, connexion, PUIS ouverture du micro) et l'étudiant
      // n'apprenait l'appel que par une relève toutes les 30 s. Maintenant : le micro s'ouvre tout de suite, l'étudiant est averti à l'instant par le canal direct,
      // et l'enregistrement de l'appel + le jeton se font en parallèle.
      const micReady = LK.createLocalAudioTrack().catch(() => null)
      const callee = data?.attempts?.find(a => a.attempt_id === attemptId)?.livekit_identity
      broadcastToStudent(callee, { type: 'private_call', message: 'Appel privé initié par le surveillant', eid })
      const [, tok] = await Promise.all([
        api.post(`/api/exam_attempts/${attemptId}/send_warning`, { message: 'Appel privé initié par le surveillant', type: 'private_call', eid }),   // filet de sécurité si le canal direct est coupé
        api.get<{ ws_url: string; token: string }>(`/api/exam_attempts/${attemptId}/private_token`),
      ])
      const pr = new LK.Room({ adaptiveStream: true, dynacast: true })
      privateRoomRef.current = pr
      pr.on(LK.RoomEvent.TrackSubscribed, (track: any) => {
        if (track.kind === 'video') {
          const el = document.getElementById('private-student-video') as HTMLVideoElement | null
          if (el) {
            track.attach(el)
            const ph = document.getElementById('private-student-placeholder')
            if (ph) ph.style.display = 'none'
          }
        } else if (track.kind === 'audio') {
          const el = document.getElementById('private-student-audio') as HTMLAudioElement | null
          if (el) track.attach(el)
        }
      })
      pr.on(LK.RoomEvent.TrackUnsubscribed, (track: any) => {
        if (track.kind === 'video') {
          const el = document.getElementById('private-student-video') as HTMLVideoElement | null
          if (el) track.detach(el)
          const ph = document.getElementById('private-student-placeholder')
          if (ph) ph.style.display = 'flex'
        }
      })
      pr.on(LK.RoomEvent.ParticipantConnected, () => {
        setPrivateStatus(`${name} a rejoint l'appel`)
        success(`${name} a rejoint l'appel privé`)
      })
      pr.on(LK.RoomEvent.Disconnected, () => setPrivateStatus('Déconnecté'))
      await pr.connect(tok.ws_url, tok.token)
      setPrivateStatus(`En attente de ${name}…`)
      // Scan des participants déjà présents
      pr.remoteParticipants.forEach((p: any) => {
        p.trackPublications.forEach((pub: any) => {
          if (!pub.track) return
          if (pub.track.kind === 'video') {
            const el = document.getElementById('private-student-video') as HTMLVideoElement | null
            if (el) { pub.track.attach(el); const ph = document.getElementById('private-student-placeholder'); if (ph) ph.style.display = 'none' }
          } else if (pub.track.kind === 'audio') {
            const el = document.getElementById('private-student-audio') as HTMLAudioElement | null
            if (el) pub.track.attach(el)
          }
        })
      })
      // micro automatique (déjà ouvert pendant la connexion)
      const micTrack = (await micReady) || await LK.createLocalAudioTrack().catch((e: unknown) => { toastErr(micHelp(e as { name?: string })); return null })
      // Sans micro (refusé, absent), l'appel continue : le surveillant voit et entend l'étudiant, et peut écrire ; le message dit pourquoi son micro est coupé.
      if (micTrack) {
        await pr.localParticipant.publishTrack(micTrack)
        privateMicRef.current = micTrack
        setPrivateMicOn(true)
      }
    } catch (e: unknown) {
      toastErr(errMsg(e) || 'Erreur appel privé')
      setPrivateCall(null)
      callStartingRef.current = false
    }
  }

  async function generateAccessCode() {
    if (!privateCall) return
    setGeneratingCode(true)
    try {
      const res = await api.post<{ code: string; expires_at: string }>(`/api/exam_attempts/${privateCall.attemptId}/access_code`, {})
      setAccessCode({ code: res.code, expires_at: res.expires_at })
    } catch (e: unknown) { toastErr(errMsg(e) || 'Erreur génération du code') }
    finally { setGeneratingCode(false) }
  }

  async function endPrivateCall() {
    if (callEndingRef.current) return                 // la fin d'un appel n'est enregistrée qu'une fois (clic + déconnexion automatique pouvaient la déclencher deux fois)
    callEndingRef.current = true
    setAccessCode(null)
    if (privateCall) {
      try { await api.post(`/api/exam_attempts/${privateCall.attemptId}/send_warning`, { message: 'Appel privé terminé', type: 'end_call', eid: 'end-' + (callEidRef.current || newEid()) }) } catch {}
    }
    if (privateCamRef.current) {
      try { await privateRoomRef.current?.localParticipant.unpublishTrack(privateCamRef.current) } catch {}
      privateCamRef.current.stop(); privateCamRef.current = null
    }
    if (privateMicRef.current) {
      try { await privateRoomRef.current?.localParticipant.unpublishTrack(privateMicRef.current) } catch {}
      privateMicRef.current.stop(); privateMicRef.current = null
    }
    await privateRoomRef.current?.disconnect()
    privateRoomRef.current = null
    setPrivateCall(null); setPrivateCamOn(false); setPrivateMicOn(false)
    callStartingRef.current = false; callEndingRef.current = false
    const sv = document.getElementById('private-student-video') as HTMLVideoElement | null
    if (sv) sv.srcObject = null
    const mp = document.getElementById('private-my-preview') as HTMLVideoElement | null
    if (mp) mp.srcObject = null
  }

  async function togglePrivateCam() {
    const LK = window.LivekitClient
    if (!LK || !privateRoomRef.current) return
    if (!privateCamOn) {
      try {
        const t = await LK.createLocalVideoTrack({ resolution: LK.VideoPresets.h360.resolution })
        await privateRoomRef.current.localParticipant.publishTrack(t)
        privateCamRef.current = t
        const prev = document.getElementById('private-my-preview') as HTMLVideoElement | null
        if (prev) t.attach(prev)
        setPrivateCamOn(true)
      } catch (e: unknown) { toastErr(mediaHelp(e as { name?: string })) }
    } else {
      const prev = document.getElementById('private-my-preview') as HTMLVideoElement | null
      if (prev && privateCamRef.current) privateCamRef.current.detach(prev)
      if (privateCamRef.current) { await privateRoomRef.current?.localParticipant.unpublishTrack(privateCamRef.current); privateCamRef.current.stop(); privateCamRef.current = null }
      setPrivateCamOn(false)
    }
  }

  async function togglePrivateMic() {
    const LK = window.LivekitClient
    if (!LK || !privateRoomRef.current) { toastErr('L\'appel se connecte : réessayez dans quelques secondes.'); return }
    if (!privateMicOn) {
      try {
        const t = await LK.createLocalAudioTrack()
        await privateRoomRef.current.localParticipant.publishTrack(t)
        privateMicRef.current = t
        setPrivateMicOn(true)
      } catch (e: unknown) { toastErr(micHelp(e as { name?: string })) }
    } else {
      if (privateMicRef.current) { await privateRoomRef.current?.localParticipant.unpublishTrack(privateMicRef.current); privateMicRef.current.stop(); privateMicRef.current = null }
      setPrivateMicOn(false)
    }
  }

  /* ── Enregistrements ────────────────────────────────────────────────────── */

  async function openRecordings() {
    setRecModal(true); setRecTab('videos')
    await loadVideoRecs()
  }

  async function loadVideoRecs() {
    setLoadingRecs(true)
    try {
      const data = await api.get<any>(`/api/online_exams/${id}/video_recordings`)
      setVideoRecs(data)
    } catch (e: unknown) {
      setVideoRecs({ error: errMsg(e), videos: [] })
    } finally { setLoadingRecs(false) }
  }

  async function loadSnapRecs() {
    setLoadingRecs(true)
    try {
      const data = await api.get<any>(`/api/online_exams/${id}/recordings`)
      setSnapRecs(data)
    } catch (e: unknown) {
      setSnapRecs({ error: errMsg(e), students: [] })
    } finally { setLoadingRecs(false) }
  }

  return (
    <div style={{ background: '#0f172a', minHeight: '100vh', color: 'white', fontFamily: "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif" }}>
      <style>{`
        @keyframes spin    { to { transform:rotate(360deg) } }
        @keyframes pulse   { 0%,100%{opacity:1;transform:scale(1)} 50%{opacity:.6;transform:scale(.9)} }
        @keyframes ripple  { 0%{box-shadow:0 0 0 0 rgba(16,185,129,.7)} 50%{box-shadow:0 0 0 6px rgba(16,185,129,0)} 100%{box-shadow:0 0 0 0 rgba(16,185,129,0)} }
        @keyframes liveAlertIn { 0%{opacity:0;transform:translateY(6px)} 100%{opacity:1;transform:translateY(0)} }
        .mon-filter { padding:6px 14px;border:2px solid rgba(255,255,255,.15);background:transparent;color:rgba(255,255,255,.7);border-radius:20px;font-size:11px;font-weight:600;cursor:pointer;transition:all .2s; }
        .mon-filter:hover,.mon-filter.active { border-color:#3b82f6;background:#3b82f6;color:white; }
        .mon-tbl { width:100%;border-collapse:collapse; }
        .mon-tbl thead { background:transparent !important;position:static !important; }
        .mon-tbl th { font-size:11px;text-transform:uppercase;color:rgba(255,255,255,.35);padding:8px 14px;text-align:left;border-bottom:1px solid rgba(255,255,255,.06);font-weight:600;letter-spacing:.06em;background:transparent !important; }
        .mon-tbl td { padding:10px 14px;font-size:12px;color:rgba(255,255,255,.75);border-bottom:1px solid rgba(255,255,255,.04); }
        .mon-tbl tr:last-child td { border-bottom:none; }
        .mon-tbl tr:hover { background:none !important; }
        .mon-tbl tr:hover td { background:rgba(255,255,255,.03); }
        .mon-act { display:inline-flex;align-items:center;gap:3px;padding:3px 8px;border-radius:5px;font-size:10px;cursor:pointer;border:none;font-weight:600;transition:opacity .15s; }
        .mon-act:hover { opacity:.8; }
        .hdr-btn { padding:7px 14px;border:none;border-radius:7px;font-size:12px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:6px;transition:all .2s; }
        .hdr-btn:hover { filter:brightness(1.15); }
        .video-card { background:#1e293b;border-radius:12px;overflow:hidden;border:1px solid rgba(255,255,255,.08);transition:transform .2s,box-shadow .2s; }
        .video-card:hover { transform:translateY(-2px);box-shadow:0 8px 24px rgba(0,0,0,.3); }
        .tv-risk-badge { padding:2px 7px;border-radius:6px;font-size:10px;font-weight:700; }
        .tv-risk-badge.high { background:rgba(239,68,68,.2);color:#ef4444; }
        .tv-risk-badge.medium { background:rgba(245,158,11,.2);color:#f59e0b; }
        .tv-risk-badge.low { background:rgba(16,185,129,.2);color:#10b981; }
        .card-act-btn { display:inline-flex;align-items:center;justify-content:center;gap:3px;padding:4px 8px;border-radius:6px;font-size:10px;font-weight:700;cursor:pointer;border:1px solid transparent;transition:opacity .15s;flex:1; }
        .card-act-btn:hover { opacity:.8; }
      `}</style>

      {/* ══════════════════════════════════════════════════════ HEADER */}
      <div style={{ background: '#1e3a8a', padding: '12px 20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', position: 'sticky', top: 0, zIndex: 200, boxShadow: '0 2px 12px rgba(0,0,0,.4)', flexWrap: 'wrap', gap: 8 }}>

        {/* Gauche : icône + titre */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexShrink: 0 }}>
          <div style={{ width: 40, height: 40, background: 'rgba(255,255,255,.15)', borderRadius: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <i className={`fas ${isSurveillant ? 'fa-user-shield' : 'fa-chalkboard-teacher'}`} style={{ fontSize: 22 }} />
          </div>
          <div>
            <div style={{ fontSize:19, fontWeight: 700, lineHeight: 1.2 }}>{examTitle}</div>
            <div style={{ fontSize:13, opacity: .8, marginTop: 2 }}>
              {isSurveillant ? `Vue surveillance — Mon groupe · Statut: ${examStatus}` : `Vue pédagogique enseignant · Statut: ${examStatus}`}
            </div>
          </div>
        </div>

        {/* Centre : pills stats — identiques à l'original */}
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', flex: 1, justifyContent: 'center' }}>
          {/* LIVE */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 14px', background: 'rgba(255,255,255,.15)', borderRadius: 20, fontSize:14.5, fontWeight: 600 }}>
            <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#10b981', animation: 'pulse 2s infinite', display: 'inline-block', flexShrink: 0 }} />
            LIVE
          </div>
          {/* Rôle */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 14px', background: 'rgba(37,99,235,.4)', borderRadius: 20, fontSize:14.5, fontWeight: 600 }}>
            <i className="fas fa-user-shield" />
            {isSurveillant ? 'Surveillant' : 'Enseignant'}
          </div>
          {/* Actifs */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 14px', background: 'rgba(255,255,255,.15)', borderRadius: 20, fontSize:14.5, fontWeight: 600 }}>
            <i className="fas fa-users" />
            {inProgress.length} actifs
          </div>
          {/* Risque élevé — toujours visible */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 14px', background: 'rgba(239,68,68,.3)', borderRadius: 20, fontSize:14.5, fontWeight: 600 }}>
            <i className="fas fa-exclamation-triangle" />
            {highRisk.length} risque élevé
          </div>
          {/* Bannis — toujours visible */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 14px', background: 'rgba(239,68,68,.2)', borderRadius: 20, fontSize:14.5, fontWeight: 600 }}>
            <i className="fas fa-ban" />
            {banned.length} bannis
          </div>
          {/* Total étudiants */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 14px', background: 'rgba(255,255,255,.15)', borderRadius: 20, fontSize:14.5, fontWeight: 600 }}>
            <i className="fas fa-users" />
            {students.length} étud.
          </div>
          {/* Messages — toujours visible, cliquable */}
          <button onClick={() => { setStudentMsgsModal(true); setNewMsgCount(0) }}
            style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 14px', background: newMsgCount > 0 ? 'rgba(37,99,235,.6)' : 'rgba(37,99,235,.3)', borderRadius: 20, fontSize:14.5, fontWeight: 600, border: 'none', color: 'white', cursor: 'pointer' }}>
            <i className="fas fa-comment-dots" />
            {Math.max(msgsCount, studentMsgs.length)} message(s)
            {newMsgCount > 0 && <span style={{ background: '#ef4444', borderRadius: '50%', width: 16, height: 16, fontSize:11, fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>{newMsgCount}</span>}
          </button>
          {/* Niveau de vigilance superviseur (surveillant seulement) */}
          {isSurveillant && vigilanceLevel === 'C' && (
            <div title="Une vérification périodique de présence par votre caméra est active pour ce groupe — aucune image n'est transmise ni stockée, seule une détection de présence (oui/non) est envoyée."
              style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 14px', background: cameraCheckActive ? 'rgba(16,185,129,.25)' : 'rgba(245,158,11,.25)', borderRadius: 20, fontSize:14.5, fontWeight: 600, cursor: 'help' }}>
              <i className={`fas ${cameraCheckActive ? 'fa-video' : 'fa-video-slash'}`} />
              {cameraCheckActive ? 'Vérification présence active' : 'Caméra de vérification indisponible'}
            </div>
          )}
          {/* Terminés (enseignant seulement) — toujours visible */}
          {!isSurveillant && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 14px', background: 'rgba(16,185,129,.3)', borderRadius: 20, fontSize:14.5, fontWeight: 600 }}>
              <i className="fas fa-check-circle" />
              {completed.length} terminés
            </div>
          )}
          {/* Note moy. (enseignant seulement) — toujours visible */}
          {!isSurveillant && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 14px', background: 'rgba(59,130,246,.3)', borderRadius: 20, fontSize:14.5, fontWeight: 600 }}>
              <i className="fas fa-star" />
              Note moy. {avgScore != null ? `${avgScore.toFixed(1)}/20` : '—'}
            </div>
          )}
        </div>

        {/* Cloche alertes agent (entre pills et boutons) */}
        <div style={{ position: 'relative', marginRight: 4 }}>
          <SoundToggle className="hdr-btn" style={{ background: 'rgba(255,255,255,.2)', color: 'white', padding: '7px 12px' }} />
          <button className="hdr-btn" onClick={() => setAgentPanel(p => !p)}
            style={{ background: alertBadge > 0 ? 'rgba(239,68,68,.3)' : 'rgba(255,255,255,.2)', color: 'white', padding: '7px 14px', position: 'relative' }}>
            <i className="fas fa-bell" />
            {alertBadge > 0 && (
              <span style={{ position: 'absolute', top: -4, right: -4, background: '#ef4444', color: 'white', borderRadius: '50%', width: 18, height: 18, fontSize:12, fontWeight: 700, lineHeight: '18px', textAlign: 'center', display: 'block' }}>
                {alertBadge > 99 ? '99+' : alertBadge}
              </span>
            )}
          </button>
          {agentPanel && (
            <div style={{ position: 'absolute', top: 44, right: 0, width: 380, maxHeight: 480, overflowY: 'auto', background: '#1e293b', borderRadius: 12, border: '1px solid #334155', boxShadow: '0 8px 32px rgba(0,0,0,.5)', zIndex: 9999 }}
              onClick={e => e.stopPropagation()}>
              <div style={{ padding: '14px 16px', borderBottom: '1px solid #334155', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontWeight: 700, fontSize:17 }}>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#60a5fa" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ verticalAlign: 'middle', marginRight: 6 }}>
                    <rect x="4" y="7" width="16" height="11" rx="2"/><circle cx="9" cy="12" r="1.5" fill="#60a5fa" stroke="none"/><circle cx="15" cy="12" r="1.5" fill="#60a5fa" stroke="none"/>
                    <line x1="12" y1="7" x2="12" y2="4"/><circle cx="12" cy="3" r="1" fill="#38bdf8" stroke="none"/>
                  </svg>
                  Alertes Agent IA
                </span>
                <div style={{ display: 'flex', gap: 6 }}>
                  {agentAlerts.length > 0 && (
                    <button onClick={() => { agentAlerts.forEach(a => markAlertRead(a.attempt_id)) }}
                      style={{ background: 'none', border: '1px solid #475569', color: '#94a3b8', padding: '3px 10px', borderRadius: 6, fontSize:13, cursor: 'pointer' }}>
                      Tout marquer lu
                    </button>
                  )}
                  <button onClick={() => setAgentPanel(false)} style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,.4)', cursor: 'pointer', fontSize:19 }}>
                    <i className="fas fa-times" />
                  </button>
                </div>
              </div>
              {agentAlerts.length === 0 ? (
                <div style={{ padding: '20px', textAlign: 'center', color: '#64748b', fontSize:15.5 }}>
                  <i className="fas fa-shield-check" style={{ fontSize: 26, display: 'block', marginBottom: 8 }} />Aucune alerte active
                </div>
              ) : groupAlerts(agentAlerts).map((a: any, i: number) => {
                const col = a.level === 'URGENT' ? '#ef4444' : '#f59e0b'
                const ts  = a.timestamp ? new Date(a.timestamp).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : ''
                return (
                  <div key={`${a.attempt_id}-${a.timestamp || i}`} style={{ padding: '12px 16px', borderBottom: '1px solid #1e293b' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ background: col, color: '#fff', padding: '2px 8px', borderRadius: 10, fontSize:13, fontWeight: 700 }}>{a.level}</span>
                        <strong style={{ fontSize:15.5, color: '#f1f5f9' }}>{a.student_name}</strong>
                        {a.count > 1 && <span style={{ fontSize:12.5, color: '#94a3b8' }}>{a.count} alertes</span>}
                      </div>
                      <span style={{ fontSize:13, color: '#64748b' }}>{ts}</span>
                    </div>
                    <div style={{ fontSize:14.5, color: '#94a3b8', marginBottom: 6 }}>
                      Risque <strong style={{ color: col }}>{a.risk_score}/100</strong>
                      &nbsp;&middot;&nbsp; Sans visage {a.no_face || 0}&times;
                      &nbsp;&middot;&nbsp; Multi-visage {a.multi_face || 0}&times;
                      &nbsp;&middot;&nbsp; Tab switch {a.tab_switches || 0}&times;
                    </div>
                    {a.ai_note && (
                      <div style={{ fontSize:13, color: '#7dd3fc', background: '#0c1929', padding: '6px 10px', borderRadius: 6, marginBottom: 8, borderLeft: '3px solid #2563eb' }}>
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#7dd3fc" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ verticalAlign: 'middle', marginRight: 4 }}>
                          <rect x="4" y="7" width="16" height="11" rx="2"/><circle cx="9" cy="12" r="1.5" fill="#7dd3fc" stroke="none"/><circle cx="15" cy="12" r="1.5" fill="#7dd3fc" stroke="none"/>
                          <line x1="12" y1="7" x2="12" y2="4"/><circle cx="12" cy="3" r="1" fill="#38bdf8" stroke="none"/>
                        </svg>
                        {a.ai_note}
                      </div>
                    )}
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                      <button onClick={() => { setAgentPanel(false); setMsgModal({ attemptId: a.attempt_id, name: a.student_name, type: 'warning' }); setMsgText('') }}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 5, background: '#f59e0b', color: '#fff', border: 'none', padding: '5px 12px', borderRadius: 6, fontSize:13, cursor: 'pointer', fontWeight: 600 }}>
                        <i className="fas fa-exclamation-triangle" /> Avertir
                      </button>
                      <button onClick={() => { setAgentPanel(false); startPrivateCall(a.attempt_id, a.student_name) }}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 5, background: '#2563eb', color: '#fff', border: 'none', padding: '5px 12px', borderRadius: 6, fontSize:13, cursor: 'pointer', fontWeight: 600 }}>
                        <i className="fas fa-phone" /> Appel privé
                      </button>
                      <button onClick={() => { setAgentPanel(false); setBanModal({ attemptId: a.attempt_id, name: a.student_name }); setBanReason('') }}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 5, background: '#dc2626', color: '#fff', border: 'none', padding: '5px 12px', borderRadius: 6, fontSize:13, cursor: 'pointer', fontWeight: 600 }}>
                        <i className="fas fa-ban" /> Exclure
                      </button>
                      <button onClick={() => markAlertRead(a.attempt_id)}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: '#1e293b', color: '#94a3b8', border: '1px solid #334155', padding: '5px 10px', borderRadius: 6, fontSize:13, cursor: 'pointer' }}>
                        <i className="fas fa-check" /> Lu
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Droite : boutons action */}
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', flexShrink: 0 }}>
          <button className="hdr-btn" onClick={toggleCam}
            style={{ background: camOn ? '#10b981' : 'rgba(255,255,255,.2)', color: 'white' }}>
            <i className={`fas ${camOn ? 'fa-video' : 'fa-video-slash'}`} />
            {isSurveillant ? (camOn ? 'Arrêter caméra' : 'Diffuser caméra') : (camOn ? 'Couper caméra' : 'Caméra')}
          </button>
          <button className="hdr-btn" onClick={toggleMic}
            style={{ background: micOn ? '#3b82f6' : 'rgba(255,255,255,.2)', color: 'white' }}>
            <i className={`fas ${micOn ? 'fa-microphone' : 'fa-microphone-slash'}`} />
            {isSurveillant ? (micOn ? 'Arrêter micro' : 'Diffuser micro') : (micOn ? 'Couper micro' : 'Micro')}
          </button>
          <button className="hdr-btn" onClick={openRecordings}
            style={{ background: 'rgba(255,255,255,.2)', color: 'white' }}>
            <i className="fas fa-film" /> Enregistrements
          </button>
          {/* REC Groupe (surveillant) ou REC Salle (enseignant) */}
          <button className="hdr-btn" onClick={toggleGroupRec}
            style={{ background: recording ? '#ef4444' : 'rgba(239,68,68,.15)', color: recording ? 'white' : '#ef4444', border: recording ? 'none' : '1px solid rgba(239,68,68,.4)', fontSize:14.5 }}>
            <i className={`fas ${recording ? 'fa-stop-circle' : 'fa-circle'}`} style={{ fontSize: recording ? 12 : 9, color: recording ? 'white' : '#ef4444' }} />
            {recording ? 'Arrêter REC' : (isSurveillant ? 'REC Groupe' : 'REC Salle')}
          </button>
          <button className="hdr-btn" onClick={() => router.back()}
            style={{ background: 'rgba(255,255,255,.2)', color: 'white' }}>
            <i className="fas fa-arrow-left" /> Retour
          </button>
        </div>
      </div>

      {/* ══════════════════════════════════════════════════════ BODY */}
      <div style={{ padding: '20px 22px', maxWidth: 1700, margin: '0 auto' }}>

        {/* Banner Agent IA */}
        <AgentBanner agent={agent} lastCheck={agentLastCheck} studentsCount={students.length} />

        {/* ═══════════ SANTÉ DE L'EXAMEN ═══ */}
        {vitals && (vitals.kpi.in_progress as number) + (vitals.kpi.stuck_entry as number) > 0 && (() => {
          const col = vitals.niveau === 'critique' ? '#f87171' : vitals.niveau === 'attention' ? '#fbbf24' : '#34d399'
          const k = vitals.kpi
          return (
            <div style={{ marginTop: 0, marginBottom: 14, padding: '10px 16px', background: 'rgba(255,255,255,.04)', border: `1px solid ${col}55`, borderRadius: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ width: 11, height: 11, borderRadius: '50%', background: col, display: 'inline-block' }} />
                <span style={{ fontSize: 13, fontWeight: 700, color: col, textTransform: 'uppercase', letterSpacing: '.06em' }}>Santé de l’examen</span>
                <span style={{ fontSize: 14.5, color: 'rgba(255,255,255,.8)' }}>{vitals.verdict}</span>
                <span style={{ fontSize: 13, color: 'rgba(255,255,255,.45)' }}>
                  {k.in_progress} en cours{k.entry_p50_s != null ? ` · entrée en ${k.entry_p50_s} s (médiane)` : ''}{(k.stuck_entry as number) > 0 ? ` · ${k.stuck_entry} en attente d’affichage` : ''}{(k.offline as number) > 0 ? ` · ${k.offline} hors ligne` : ''}
                </span>
                {vitals.problems.length > 0 && <button onClick={() => setVitalsOpen(o => !o)} style={{ marginLeft: 'auto', background: 'rgba(255,255,255,.08)', border: 'none', color: 'white', borderRadius: 6, padding: '4px 10px', cursor: 'pointer', fontSize: 13 }}>{vitalsOpen ? 'Masquer' : `Voir (${vitals.problems.length})`}</button>}
              </div>
              {(vitalsOpen || vitals.niveau === 'critique') && vitals.problems.length > 0 && (
                <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {vitals.problems.map(pb => (
                    <div key={pb.code} style={{ fontSize: 14, lineHeight: 1.5 }}>
                      <strong style={{ color: pb.niveau === 'critique' ? '#f87171' : '#fbbf24' }}>{pb.niveau === 'critique' ? 'Urgent' : 'À surveiller'} : </strong>{pb.message}
                      <div style={{ color: 'rgba(255,255,255,.55)' }}>Que faire : {pb.conseil}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        })()}


        {/* Surveillants connectés (prof uniquement) */}
        {!isSurveillant && proctors.length > 0 && (
          <div style={{ padding: '12px 0', borderBottom: '1px solid rgba(255,255,255,.07)', marginBottom: 16 }}>
            <div style={{ fontSize:13, fontWeight: 700, color: 'rgba(255,255,255,.4)', letterSpacing: '.08em', textTransform: 'uppercase', marginBottom: 8, marginTop: 6 }}>
              <i className="fas fa-user-tie" style={{ marginRight: 5 }} />Surveillants humains connectés
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              {proctors.slice(pgProc.from, pgProc.to).map(p => {
                const st = proctorStatus.get(p.proctor_identity) || { online: false, camOn: false, micOn: false }
                const diffuse = st.camOn || st.micOn
                const groupStudents = (data?.attempts || []).filter(s => s.proctor_id === p.proctor_id)
                return (
                  <div key={p.proctor_id} style={{
                    background: 'rgba(255,255,255,.05)',
                    border: `1px solid ${st.online ? 'rgba(16,185,129,.3)' : 'rgba(255,255,255,.08)'}`,
                    borderRadius: 10,
                    padding: '10px 14px',
                    minWidth: 200,
                    maxWidth: 280,
                  }}>
                    {/* Ligne titre */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                      <span style={{ width: 8, height: 8, borderRadius: '50%', background: st.online ? '#10b981' : '#475569', display: 'inline-block', flexShrink: 0 }} />
                      <span style={{ fontSize:15.5, fontWeight: 700, color: 'rgba(255,255,255,.9)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {p.proctor_name}
                      </span>
                      <button onClick={() => setCallProctor({ id: p.proctor_id, name: p.proctor_name })} title={`Appeler ${p.proctor_name}`}
                        style={{ background: 'rgba(16,185,129,.15)', color: '#34d399', border: '1px solid rgba(16,185,129,.3)', borderRadius: 6, padding: '3px 8px', cursor: 'pointer', fontSize: 12.5, fontWeight: 700 }}>
                        <i className="fas fa-phone" /> Appeler
                      </button>
                      {diffuse && (
                        <span style={{ fontSize:11, fontWeight: 800, color: '#ef4444', background: 'rgba(239,68,68,.15)', border: '1px solid rgba(239,68,68,.4)', borderRadius: 4, padding: '1px 5px', letterSpacing: '.05em' }}>
                          DIFFUSE
                        </span>
                      )}
                    </div>
                    {/* Groupe(s) Surveillants d'origine */}
                    {!!p.group_names?.length && (
                      <div style={{ fontSize:12.5, color: 'rgba(255,255,255,.45)', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        <i className="fas fa-user-shield" style={{ fontSize: 11 }} />
                        {p.group_names.join(', ')}
                      </div>
                    )}
                    {/* Icônes cam/mic + count */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: groupStudents.length > 0 ? 8 : 0 }}>
                      <i className={`fas fa-video`} style={{ fontSize: 13, color: st.camOn ? '#10b981' : 'rgba(255,255,255,.25)' }} />
                      <i className={`fas fa-microphone`} style={{ fontSize: 13, color: st.micOn ? '#10b981' : 'rgba(255,255,255,.25)' }} />
                      <span style={{ fontSize:13, color: 'rgba(255,255,255,.35)', marginLeft: 'auto' }}>
                        {groupStudents.length} étud.
                      </span>
                    </div>
                    {/* Chips étudiants */}
                    {groupStudents.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {groupStudents.slice(0, 8).map(s => {
                          const parts = s.student_name.trim().split(' ')
                          const shortName = parts.length >= 2
                            ? `${parts[0]} ${parts[parts.length - 1][0]}.`
                            : s.student_name
                          return (
                            <span key={s.attempt_id} style={{
                              fontSize:12,
                              color: s.status === 'banned' ? '#f87171' : s.status === 'submitted' ? '#34d399' : 'rgba(255,255,255,.6)',
                              background: 'rgba(255,255,255,.06)',
                              borderRadius: 4,
                              padding: '2px 6px',
                            }}>
                              {shortName}
                            </span>
                          )
                        })}
                        {groupStudents.length > 8 && (
                          <span style={{ fontSize:12, color: 'rgba(255,255,255,.35)', padding: '2px 4px' }}>+{groupStudents.length - 8}</span>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            <PagerBar pg={pgProc} sizes={[6, 12, 24, 50]} step={12} />
          </div>
        )}

        {/* Mini-stats + filtres */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 18, alignItems: 'center' }}>
          {[
            { label: 'Total', val: students.length, color: '#e2e8f0' },
            { label: 'En cours', val: inProgress.length, color: '#34d399' },
            { label: 'Terminés', val: completed.length, color: '#6ee7b7' },
            { label: 'Exclus', val: banned.length, color: '#f87171' },
            ...(avgScore != null ? [{ label: 'Moy.', val: `${avgScore.toFixed(1)}/20`, color: '#93c5fd' }] : []),
          ].map(s => (
            <div key={s.label} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '8px 16px', background: 'rgba(255,255,255,.04)', borderRadius: 10, border: '1px solid rgba(255,255,255,.07)', minWidth: 80 }}>
              <div style={{ fontSize:24, fontWeight: 700, color: s.color, lineHeight: 1 }}>{s.val}</div>
              <div style={{ fontSize:12, textTransform: 'uppercase', letterSpacing: '.07em', color: 'rgba(255,255,255,.35)', marginTop: 3 }}>{s.label}</div>
            </div>
          ))}
          <div style={{ flex: 1 }} />
          {/* Filtres uniquement pour les tables du prof ou la grille du surveillant */}
          {(['all', 'in_progress', 'high_risk', 'banned'] as Filter[]).map(f => (
            <button key={f} className={`mon-filter${filter === f ? ' active' : ''}`} onClick={() => setFilter(f)}>
              {f === 'all' ? 'Tous' : f === 'in_progress' ? 'En cours' : f === 'high_risk' ? 'Risque élevé' : 'Bannis'}
            </button>
          ))}
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Rechercher…"
            style={{ padding: '7px 14px', border: '2px solid rgba(255,255,255,.12)', background: 'rgba(255,255,255,.05)', color: 'white', borderRadius: 20, fontSize:14.5, outline: 'none', width: 180 }} />
        </div>

        {/* ═══════════ TABLES PROFESSEUR uniquement ═══════════════════════ */}
        {!isSurveillant && (
          <>
            <button onClick={toggleStudentList} aria-expanded={showStudentList}
              style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, padding: '11px 16px', marginBottom: showStudentList ? 14 : 18, background: 'rgba(255,255,255,.05)', border: '1px solid rgba(255,255,255,.12)', borderRadius: 10, color: 'rgba(255,255,255,.85)', fontSize: 15, fontWeight: 600, cursor: 'pointer', textAlign: 'left' }}>
              <i className={`fas fa-chevron-${showStudentList ? 'down' : 'right'}`} style={{ width: 14, color: 'rgba(255,255,255,.5)' }} />
              <i className="fas fa-list" />
              {showStudentList ? 'Masquer la liste des étudiants' : 'Afficher la liste des étudiants'}
              <span style={{ marginLeft: 'auto', fontSize: 13, fontWeight: 500, color: 'rgba(255,255,255,.5)' }}>
                {inProgress.length} en cours · {completed.length} terminé{completed.length > 1 ? 's' : ''}{banned.length ? ` · ${banned.length} exclu${banned.length > 1 ? 's' : ''}` : ''}
              </span>
            </button>
            {showStudentList && (<>
            {/* Table EN COURS */}
            {(filter === 'all' || filter === 'in_progress' || filter === 'high_risk') && (
              <Section title="En cours" count={inProgress.filter(s => filter !== 'high_risk' || s.risk_score >= 60).length} dot="#10b981" badgeBg="rgba(16,185,129,.2)" badgeColor="#6ee7b7">
                <table className="mon-tbl">
                  <thead>
                    <tr>
                      <th>Étudiant</th><th>Démarré</th><th>Durée</th><th>Risque</th>
                      <th>Tabs / Alertes</th><th>Surveillant</th><th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {inProgressRows.slice(pgIP.from, pgIP.to).map(s => {
                        const rc = riskCls(s.risk_score)
                        const offSec = offlineSince(s.last_seen_at)
                        return (
                          <tr key={s.attempt_id}>
                            <td>
                              <strong style={{ color: 'rgba(255,255,255,.9)' }}>{s.student_name}</strong>
                              {offSec != null && (
                                <span title="Aucun signal du navigateur depuis ce délai — n'affecte pas le score de risque"
                                  style={{ marginLeft: 8, fontSize:11.5, fontWeight: 800, color: '#fcd34d', background: 'rgba(245,158,11,.15)', border: '1px solid rgba(245,158,11,.4)', borderRadius: 4, padding: '1px 6px', letterSpacing: '.03em' }}>
                                  <i className="fas fa-wifi" style={{ marginRight: 3 }} />HORS LIGNE {elapsed(s.last_seen_at)}
                                </span>
                              )}
                              <br /><span style={{ color: 'rgba(255,255,255,.35)', fontSize:12 }}>{s.student_email}</span>
                            </td>
                            <td>{fmtTime(s.started_at)}</td>
                            <td>{elapsed(s.started_at)}</td>
                            <td><span className={`tv-risk-badge ${rc}`} title={riskTitle(s)}>{s.risk_score || 0}%</span></td>
                            <td>
                              <span style={{ color: s.tab_switches > 2 ? '#fcd34d' : 'rgba(255,255,255,.45)' }}>Tabs: {s.tab_switches || 0}</span>
                              {' · '}
                              <span style={{ color: s.warnings_count > 0 ? '#fca5a5' : 'rgba(255,255,255,.45)' }}>Alertes: {s.warnings_count || 0}</span>
                            </td>
                            <td style={{ color: 'rgba(255,255,255,.55)' }}>{s.proctor_name || '—'}</td>
                            <td>
                              <button className="mon-act" style={{ background: 'rgba(37,99,235,.2)', color: '#93c5fd', marginRight: 4 }}
                                onClick={() => openMsg(s, 'message')}>
                                <i className="fas fa-comment" /> Message
                              </button>
                              <button className="mon-act" style={{ background: 'rgba(245,158,11,.2)', color: '#fcd34d', marginRight: 4 }}
                                onClick={() => openMsg(s, 'warning')}>
                                <i className="fas fa-exclamation-triangle" /> Avertir
                              </button>
                              <button className="mon-act" style={{ background: 'rgba(239,68,68,.2)', color: '#fca5a5' }}
                                onClick={() => openBan(s)}>
                                <i className="fas fa-ban" /> Exclure
                              </button>
                            </td>
                          </tr>
                        )
                      })}
                    {inProgress.length === 0 && (
                      <tr><td colSpan={7} style={{ textAlign: 'center', padding: 20, color: 'rgba(255,255,255,.3)' }}>Aucun étudiant en cours</td></tr>
                    )}
                  </tbody>
                </table>
                <PagerBar pg={pgIP} sizes={[10, 25, 50, 100]} step={25} />
              </Section>
            )}

            {/* Table TERMINÉS */}
            {(filter === 'all') && (
              <Section title="Terminés" count={completed.length} icon="fa-check-circle" iconColor="#10b981" badgeBg="rgba(16,185,129,.2)" badgeColor="#6ee7b7">
                <table className="mon-tbl">
                  <thead>
                    <tr>
                      <th>Étudiant</th><th>Statut</th><th>Soumis à</th><th>Durée</th>
                      <th>Note</th><th>Risque</th><th>Surveillant</th>
                    </tr>
                  </thead>
                  <tbody>
                    {completed.length === 0 ? (
                      <tr><td colSpan={7} style={{ textAlign: 'center', padding: 20, color: 'rgba(255,255,255,.3)' }}>Aucune copie soumise</td></tr>
                    ) : completed.slice(pgDone.from, pgDone.to).map(s => {
                      const rc    = riskCls(s.risk_score)
                      const isAuto = s.status === 'auto_submitted'
                      const dur   = s.duration_minutes != null ? `${s.duration_minutes} min` : '—'
                      return (
                        <tr key={s.attempt_id}>
                          <td>
                            <strong style={{ color: 'rgba(255,255,255,.9)' }}>{s.student_name}</strong>
                            <br /><span style={{ color: 'rgba(255,255,255,.35)', fontSize:12 }}>{s.student_email}</span>
                          </td>
                          <td>
                            <span style={{ background: isAuto ? 'rgba(37,99,235,.2)' : 'rgba(16,185,129,.2)', color: isAuto ? '#bfdbfe' : '#6ee7b7', borderRadius: 4, padding: '2px 7px', fontSize:12 }}>
                              {isAuto ? 'Auto-soumis' : 'Soumis'}
                            </span>
                          </td>
                          <td>{fmtTime(s.submitted_at)}</td>
                          <td>{dur}</td>
                          <td style={{ fontWeight: 700, color: s.score != null ? '#93c5fd' : 'rgba(255,255,255,.35)' }}>
                            {s.score != null ? `${fmtScore(s.score)}/20` : '—'}
                          </td>
                          <td><span className={`tv-risk-badge ${rc}`} title={riskTitle(s)}>{s.risk_score || 0}%</span></td>
                          <td style={{ color: 'rgba(255,255,255,.55)' }}>{s.proctor_name || '—'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
                <PagerBar pg={pgDone} sizes={[10, 25, 50, 100]} step={25} />
              </Section>
            )}

            {/* Table EXCLUS */}
            {(filter === 'all' || filter === 'banned') && (
              <Section title="Exclus" count={banned.length} icon="fa-ban" iconColor="#ef4444" badgeBg="rgba(239,68,68,.2)" badgeColor="#fca5a5">
                <table className="mon-tbl">
                  <thead>
                    <tr><th>Étudiant</th><th>Motif d&apos;exclusion</th><th>Risque</th><th>Surveillant</th></tr>
                  </thead>
                  <tbody>
                    {banned.length === 0 ? (
                      <tr><td colSpan={4} style={{ textAlign: 'center', padding: 20, color: 'rgba(255,255,255,.3)' }}>Aucun étudiant exclu</td></tr>
                    ) : banned.slice(pgBan.from, pgBan.to).map(s => {
                      const rc = riskCls(s.risk_score)
                      return (
                        <tr key={s.attempt_id}>
                          <td><strong style={{ color: 'rgba(255,255,255,.9)' }}>{s.student_name}</strong></td>
                          <td style={{ color: '#fca5a5' }}>{s.ban_reason || '—'}</td>
                          <td><span className={`tv-risk-badge ${rc}`} title={riskTitle(s)}>{s.risk_score || 0}%</span></td>
                          <td style={{ color: 'rgba(255,255,255,.55)' }}>{s.proctor_name || '—'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
                <PagerBar pg={pgBan} sizes={[10, 25, 50, 100]} step={25} />
              </Section>
            )}
            </>)}
          </>
        )}

        {/* ═══════════ PRÉPARATION DES ÉTUDIANTS — test technique ═══ */}
        {readiness && readiness.total > 0 && (() => {
          const c = readiness.counts, notOk = (c.not_ready || 0) + (c.warn || 0) + (c.stale || 0) + (c.never || 0)
          const LBL: Record<string, { t: string; col: string }> = { not_ready: { t: 'Non prêt', col: '#f87171' }, warn: { t: 'À surveiller', col: '#fbbf24' }, stale: { t: 'Test ancien', col: '#94a3b8' }, never: { t: 'Jamais testé', col: '#94a3b8' } }
          return (
            <div style={{ marginTop: !isSurveillant ? 24 : 0, marginBottom: 18, padding: '12px 16px', background: 'rgba(59,130,246,.07)', border: '1px solid rgba(59,130,246,.22)', borderRadius: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: '#93c5fd', textTransform: 'uppercase', letterSpacing: '.06em' }}><i className="fas fa-stethoscope" style={{ marginRight: 6 }} />Test technique des étudiants</span>
                <span style={{ fontSize: 14, color: '#6ee7b7', fontWeight: 700 }}>{c.ready || 0} prêt{(c.ready || 0) > 1 ? 's' : ''}</span>
                <span style={{ fontSize: 14, color: '#fbbf24' }}>{c.warn || 0} à surveiller</span>
                <span style={{ fontSize: 14, color: '#f87171' }}>{c.not_ready || 0} non prêt{(c.not_ready || 0) > 1 ? 's' : ''}</span>
                <span style={{ fontSize: 14, color: '#94a3b8' }}>{(c.never || 0) + (c.stale || 0)} jamais testé{((c.never || 0) + (c.stale || 0)) > 1 ? 's' : ''}</span>
                {notOk > 0 && <button onClick={() => setReadyOpen(o => !o)} style={{ marginLeft: 'auto', background: 'rgba(255,255,255,.08)', border: 'none', color: 'white', borderRadius: 6, padding: '4px 10px', cursor: 'pointer', fontSize: 13 }}>{readyOpen ? 'Masquer la liste' : `Voir les ${notOk} à contacter`}</button>}
              </div>
              {readyOpen && (
                <div style={{ marginTop: 10, maxHeight: 280, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {readiness.students.map(st => (
                    <div key={st.student_id} style={{ display: 'flex', gap: 10, fontSize: 13.5, alignItems: 'baseline' }}>
                      <span style={{ color: LBL[st.status]?.col, fontWeight: 700, minWidth: 92 }}>{LBL[st.status]?.t || st.status}</span>
                      <span style={{ fontWeight: 600 }}>{st.name}</span>
                      <span style={{ color: 'rgba(255,255,255,.45)' }}>{st.problems.join(' · ')}</span>
                    </div>
                  ))}
                  {readiness.truncated && <div style={{ fontSize: 12.5, color: 'rgba(255,255,255,.4)' }}>Liste tronquée : les 400 premiers sont affichés.</div>}
                </div>
              )}
            </div>
          )
        })()}

        {/* ═══════════ ÉTUDIANTS HORS LIGNE — signal heartbeat perdu ═══ */}
        {offlineInProgress.length > 0 && (
          <div style={{ marginTop: !isSurveillant ? 24 : 0, marginBottom: 18, padding: '12px 16px', background: 'rgba(245,158,11,.08)', border: '1px solid rgba(245,158,11,.25)', borderRadius: 10 }}>
            <div style={{ fontSize:13, fontWeight: 700, color: '#fcd34d', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
              <i className="fas fa-wifi-slash" />
              {offlineInProgress.length} étudiant{offlineInProgress.length > 1 ? 's' : ''} hors ligne (examen toujours en cours)
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {offlineInProgress.slice(pgOff.from, pgOff.to).map(s => (
                <div key={s.attempt_id} style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'rgba(255,255,255,.05)', borderRadius: 8, padding: '6px 12px' }}>
                  <span style={{ fontSize:15, fontWeight: 700, color: 'rgba(255,255,255,.85)' }}>{s.student_name}</span>
                  <span style={{ fontSize:12.5, color: '#fcd34d' }}>hors ligne depuis {elapsed(s.last_seen_at)}</span>
                  <button className="mon-act" style={{ background: 'rgba(37,99,235,.2)', color: '#93c5fd', fontSize:12.5 }}
                    onClick={() => startPrivateCall(s.attempt_id, s.student_name)}>
                    <i className="fas fa-phone" /> Appeler
                  </button>
                </div>
              ))}
            </div>
            <PagerBar pg={pgOff} sizes={[12, 24, 50, 100]} step={12} />
            <div style={{ fontSize:12, color: 'rgba(255,255,255,.35)', marginTop: 8 }}>
              Une déconnexion ne compte jamais comme une violation — l&apos;étudiant conserve son code de reprise et sera signalé à sa reconnexion.
            </div>
          </div>
        )}

        {/* ═══════════ GRILLE VIDÉO — uniquement les étudiants connectés (LiveKit) ═══ */}
        <div style={{ marginTop: !isSurveillant ? 24 : 0 }}>
          {liveStudents.length > 0 && (
            <div style={{ fontSize:12, fontWeight: 700, color: 'rgba(255,255,255,.35)', textTransform: 'uppercase', letterSpacing: '.08em', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#10b981', display: 'inline-block', animation: 'pulse 2s infinite' }} />
              <span>Vues en direct ({liveStudents.length})</span>
              {pgVideo.pages > 1 && (
                <span style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto', textTransform: 'none', letterSpacing: 'normal' }}>
                  <button onClick={() => pgVideo.go(pgVideo.page - 1)} disabled={pgVideo.page === 0}
                    style={{ ...btnSecondary, padding: '4px 10px', opacity: pgVideo.page === 0 ? 0.4 : 1 }}>
                    <i className="fas fa-chevron-left" />
                  </button>
                  <span style={{ color: 'rgba(255,255,255,.5)' }}>Page {pgVideo.page + 1} / {pgVideo.pages}</span>
                  <button onClick={() => pgVideo.go(pgVideo.page + 1)} disabled={pgVideo.page >= pgVideo.pages - 1}
                    style={{ ...btnSecondary, padding: '4px 10px', opacity: pgVideo.page >= pgVideo.pages - 1 ? 0.4 : 1 }}>
                    <i className="fas fa-chevron-right" />
                  </button>
                </span>
              )}
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(260px,1fr))', gap: 12 }}>
            {pagedLiveStudents.map(s => (
              <VideoCard key={s.attempt_id} s={s}
                recActive={recSet.has(s.attempt_id)}
                screenAvail={screenSet.has(s.livekit_identity)}
                phoneLive={phoneLiveSet.has(s.livekit_identity)}
                liveAlert={liveAlerts.get(s.livekit_identity) || null}
                onMsg={type => openMsg(s, type)}
                onBan={() => openBan(s)}
                onRec={() => toggleStudentRec(s.attempt_id)}
                onScreen={() => openScreenView(s)}
                onCall={() => startPrivateCall(s.attempt_id, s.student_name)}
                onExtraTime={() => openExtra(s)}
                onExitCode={() => openExitCode(s)}
                onWaivePhone={data?.allow_secondary_camera && !phoneLiveSet.has(s.livekit_identity) ? () => waivePhoneCam(s) : undefined}
                onNote={() => openNote(s)}
                onLogs={() => openLogs(s)}
                onZoomPhone={() => openPhoneZoom(s)}
                onIdentityVerify={() => setIdentityModal({ attemptId: s.attempt_id, name: s.student_name, identity: s.livekit_identity })}
              />
            ))}
          </div>
          <PagerBar pg={pgVideo} sizes={[6, 12, 24, 48]} step={12} />
          {liveSet.size === 0 ? (
            // Rapport du 17/11 : « En attente de connexion des étudiants » alors que 100 étudiants composaient. Cause : la liaison VIDÉO du surveillant était coupée, pas les étudiants.
            // On dit maintenant ce qui se passe, on rétablit la liaison tout seul et on offre un bouton ; les étudiants restent listés plus bas.
            students.some(s => s.status === 'in_progress') ? (
              <div style={{ textAlign: 'center', padding: '50px 24px', color: 'rgba(255,255,255,.55)' }}>
                <i className={`fas ${lkConnected ? 'fa-circle-notch fa-spin' : 'fa-plug-circle-exclamation'}`} style={{ fontSize: 44, display: 'block', marginBottom: 14, color: lkConnected ? undefined : '#fbbf24' }} />
                <div style={{ fontSize: 17, fontWeight: 600, color: 'rgba(255,255,255,.8)', marginBottom: 6 }}>
                  {lkConnected ? 'Les images des étudiants arrivent…' : 'Liaison vidéo interrompue : reconnexion en cours…'}
                </div>
                <div style={{ fontSize: 14.5, marginBottom: 14 }}>
                  {students.filter(s => s.status === 'in_progress').length} étudiant(s) composent actuellement ; ils restent suivis dans les listes ci-dessous.
                </div>
                {!lkConnected && (
                  <button onClick={() => reconnectLKRef.current()} style={{ ...btnSecondary, padding: '8px 18px', fontWeight: 700 }}>
                    <i className="fas fa-rotate-right" style={{ marginRight: 6 }} />Se reconnecter maintenant
                  </button>
                )}
              </div>
            ) : (
            <div style={{ textAlign: 'center', padding: '60px 24px', color: 'rgba(255,255,255,.25)' }}>
              <i className="fas fa-hourglass-half" style={{ fontSize: 53, display: 'block', marginBottom: 14 }} />
              En attente de connexion des étudiants
            </div>
            )
          ) : liveStudents.length === 0 && filter !== 'all' ? (
            <div style={{ textAlign: 'center', padding: '40px 24px', color: 'rgba(255,255,255,.25)' }}>
              <i className="fas fa-filter" style={{ fontSize: 35, display: 'block', marginBottom: 12 }} />
              Aucun étudiant connecté correspondant à ce filtre
            </div>
          ) : null}
        </div>
      </div>

      {/* ══════════════════════════════════════════════ MODALS */}

      {/* Message / Avertissement */}
      {msgModal && (
        <Modal onClose={() => setMsgModal(null)}>
          <h2 style={{ fontSize:21.5, fontWeight: 700, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
            <i className={`fas ${msgModal.type === 'warning' ? 'fa-exclamation-triangle' : 'fa-comment'}`}
              style={{ color: msgModal.type === 'warning' ? '#f59e0b' : '#3b82f6' }} />
            {msgModal.type === 'warning' ? 'Envoyer un avertissement' : 'Envoyer un message'}
          </h2>
          <p style={{ fontSize:15.5, color: 'rgba(255,255,255,.55)', marginBottom: 16 }}>À : <strong>{msgModal.name}</strong></p>
          <textarea value={msgText} onChange={e => setMsgText(e.target.value)} rows={4}
            placeholder={msgModal.type === 'warning' ? "Motif de l'avertissement…" : 'Votre message…'}
            style={{ width: '100%', padding: '10px 14px', background: 'rgba(255,255,255,.05)', border: '2px solid rgba(255,255,255,.12)', color: 'white', borderRadius: 8, fontSize:15.5, fontFamily: 'inherit', resize: 'none', marginBottom: 16, outline: 'none', boxSizing: 'border-box' }} />
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button onClick={() => setMsgModal(null)} style={btnSecondary}>Annuler</button>
            <button onClick={sendMsg} disabled={sending || !msgText.trim()}
              style={{ ...btnPrimary, background: msgModal.type === 'warning' ? '#f59e0b' : '#3b82f6', opacity: (sending || !msgText.trim()) ? .5 : 1 }}>
              {sending ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-paper-plane" />}
              {msgModal.type === 'warning' ? 'Avertir' : 'Envoyer'}
            </button>
          </div>
        </Modal>
      )}

      {/* Exclusion */}
      {banModal && (
        <Modal onClose={() => setBanModal(null)}>
          <h2 style={{ fontSize:21.5, fontWeight: 700, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8, color: '#fca5a5' }}>
            <i className="fas fa-ban" /> Exclure {banModal.name}
          </h2>
          <p style={{ fontSize:15.5, color: 'rgba(255,255,255,.55)', marginBottom: 16 }}>Cette action est définitive. L&apos;étudiant ne pourra plus continuer son examen.</p>
          <input value={banReason} onChange={e => setBanReason(e.target.value)} placeholder="Motif d'exclusion (optionnel)"
            style={{ width: '100%', padding: '10px 14px', background: 'rgba(255,255,255,.05)', border: '2px solid rgba(255,255,255,.12)', color: 'white', borderRadius: 8, fontSize:15.5, marginBottom: 16, outline: 'none', boxSizing: 'border-box' }} />
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button onClick={() => setBanModal(null)} style={btnSecondary}>Annuler</button>
            <button onClick={banStudent} disabled={banning}
              style={{ ...btnPrimary, background: '#ef4444', opacity: banning ? .5 : 1 }}>
              {banning ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-ban" />} Confirmer l&apos;exclusion
            </button>
          </div>
        </Modal>
      )}

      {/* Vérification manuelle d'identité — correctif sécurité 27/08, suite à
          identity_mismatch_sustained (5 échecs de reconnaissance faciale
          consécutifs, ~25s). Remplace l'ancienne recapture automatique
          silencieuse : une décision humaine est désormais obligatoire. */}
      {identityModal && (
        <Modal onClose={() => setIdentityModal(null)}>
          <h2 style={{ fontSize:21.5, fontWeight: 700, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8, color: '#fca5a5' }}>
            <i className="fas fa-user-shield" /> Identité non confirmée — {identityModal.name}
          </h2>
          <p style={{ fontSize:15.5, color: 'rgba(255,255,255,.55)', marginBottom: 16 }}>
            La caméra n&apos;a plus reconnu cet étudiant pendant environ 25 secondes (5 vérifications consécutives). Vérifiez la vidéo en direct — s&apos;il s&apos;agit bien de la même personne (éclairage, angle, lunettes...), confirmez. Sinon, excluez la tentative.
          </p>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button onClick={() => setIdentityModal(null)} style={btnSecondary}>Annuler</button>
            <button onClick={() => verifyIdentity('rejected')} disabled={identityVerifying}
              style={{ ...btnPrimary, background: '#ef4444', opacity: identityVerifying ? .5 : 1 }}>
              {identityVerifying ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-ban" />} Exclure
            </button>
            <button onClick={() => verifyIdentity('confirmed')} disabled={identityVerifying}
              style={{ ...btnPrimary, background: '#10b981', opacity: identityVerifying ? .5 : 1 }}>
              {identityVerifying ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-user-check" />} Confirmer l&apos;identité
            </button>
          </div>
        </Modal>
      )}

      {/* Code de sortie d'urgence */}
      {exitCodeModal && (
        <Modal onClose={() => setExitCodeModal(null)}>
          <h2 style={{ fontSize:21.5, fontWeight: 700, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8, color: '#e7e5e4' }}>
            <i className="fas fa-key" /> Code de sortie d&apos;urgence
          </h2>
          <p style={{ fontSize:15.5, color: 'rgba(255,255,255,.55)', marginBottom: 16 }}>Étudiant : <strong>{exitCodeModal.name}</strong></p>
          {exitCodeModal.busy && <p style={{ color: 'rgba(255,255,255,.7)' }}><i className="fas fa-spinner fa-spin" /> Génération…</p>}
          {exitCodeModal.error && <p style={{ color: '#fca5a5' }}><i className="fas fa-circle-exclamation" /> {exitCodeModal.error}</p>}
          {exitCodeModal.code && (<>
            <div style={{ fontSize: 44, fontWeight: 800, letterSpacing: 6, textAlign: 'center', padding: '16px 0', background: 'rgba(255,255,255,.06)', border: '2px solid rgba(255,255,255,.15)', borderRadius: 12, color: 'white', fontFamily: 'ui-monospace, monospace' }}>
              {exitCodeModal.code}
            </div>
            <p style={{ fontSize:14.5, color: 'rgba(255,255,255,.6)', margin: '12px 0 0', lineHeight: 1.5 }}>
              <b>Le code s&apos;affiche de lui-même sur l&apos;écran de l&apos;étudiant</b> (dans les 20 secondes) avec la marche à suivre : vous n&apos;avez rien à lui transmettre.
              Il est <b>valable 15 minutes</b>, <b>utilisable une seule fois</b>, et ne marche que pour cet étudiant. Le serveur vérifie le code ; sa génération, son affichage et son usage sont enregistrés.
              Si l&apos;écran de l&apos;étudiant est bloqué et qu&apos;il ne le voit pas, donnez-le lui oralement ou par appel privé, jamais en public.
            </p>
          </>)}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 16 }}>
            {exitCodeModal.code && <button onClick={() => generateExitCode(exitCodeModal.attemptId, exitCodeModal.name)} style={btnSecondary}>Nouveau code</button>}
            <button onClick={() => setExitCodeModal(null)} style={btnPrimary}>Fermer</button>
          </div>
        </Modal>
      )}

      {/* Temps supplémentaire */}
      {extraModal && (
        <Modal onClose={() => setExtraModal(null)}>
          <h2 style={{ fontSize:21.5, fontWeight: 700, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8, color: '#fcd34d' }}>
            <i className="fas fa-clock" /> Temps supplémentaire
          </h2>
          <p style={{ fontSize:15.5, color: 'rgba(255,255,255,.55)', marginBottom: 16 }}>Étudiant : <strong>{extraModal.name}</strong></p>
          {(extraModal.delayS ?? 0) >= 300 && (() => {
            const lost = Math.round((extraModal.delayS as number) / 60), sugg = Math.min(30, lost)
            return (
              <div style={{ marginBottom: 14, padding: '10px 12px', background: 'rgba(245,158,11,.1)', border: '1px solid rgba(245,158,11,.3)', borderRadius: 8, fontSize: 14.5, color: '#fcd34d', lineHeight: 1.5 }}>
                Cet étudiant a attendu <strong>{lost} min</strong> entre « Démarrer » et l’affichage de sa copie.
                <button onClick={() => setExtraMins(String(sugg))} style={{ display: 'block', marginTop: 8, padding: '6px 12px', border: '1px solid #f59e0b', background: 'rgba(245,158,11,.2)', color: '#fcd34d', borderRadius: 6, cursor: 'pointer', fontWeight: 700, fontSize: 14 }}>
                  Compenser l’attente : +{sugg} min{lost > 30 ? ' (plafond 30 min)' : ''}
                </button>
              </div>
            )
          })()}
          <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
            {['5', '10', '15', '20', '30'].map(m => (
              <button key={m} onClick={() => setExtraMins(m)}
                style={{ padding: '8px 16px', border: `2px solid ${extraMins === m ? '#f59e0b' : 'rgba(255,255,255,.12)'}`, background: extraMins === m ? 'rgba(245,158,11,.2)' : 'transparent', color: extraMins === m ? '#f59e0b' : 'rgba(255,255,255,.7)', borderRadius: 8, cursor: 'pointer', fontSize:15.5, fontWeight: 700 }}>
                +{m} min
              </button>
            ))}
          </div>
          <input type="number" min={1} max={120} value={extraMins} onChange={e => setExtraMins(e.target.value)}
            style={{ width: '100%', padding: '10px 14px', background: 'rgba(255,255,255,.05)', border: '2px solid rgba(255,255,255,.12)', color: 'white', borderRadius: 8, fontSize:15.5, marginBottom: 16, outline: 'none', boxSizing: 'border-box' }} />
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button onClick={() => setExtraModal(null)} style={btnSecondary}>Annuler</button>
            <button onClick={grantExtraTime} disabled={grantingTime}
              style={{ ...btnPrimary, background: '#d97706', opacity: grantingTime ? .5 : 1 }}>
              {grantingTime ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-clock" />} Accorder +{extraMins} min
            </button>
          </div>
        </Modal>
      )}

      {/* Note de surveillance */}
      {noteModal && (
        <Modal onClose={() => setNoteModal(null)}>
          <h2 style={{ fontSize:21.5, fontWeight: 700, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8, color: '#2dd4bf' }}>
            <i className="fas fa-sticky-note" /> Note de surveillance
          </h2>
          <p style={{ fontSize:15.5, color: 'rgba(255,255,255,.55)', marginBottom: 16 }}>Étudiant : <strong>{noteModal.name}</strong></p>
          <textarea value={noteText} onChange={e => setNoteText(e.target.value)} rows={5}
            placeholder="Votre observation de surveillance…"
            style={{ width: '100%', padding: '10px 14px', background: 'rgba(255,255,255,.05)', border: '2px solid rgba(255,255,255,.12)', color: 'white', borderRadius: 8, fontSize:15.5, fontFamily: 'inherit', resize: 'none', marginBottom: 16, outline: 'none', boxSizing: 'border-box' }} />
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button onClick={() => setNoteModal(null)} style={btnSecondary}>Annuler</button>
            <button onClick={saveNote} disabled={savingNote || !noteText.trim()}
              style={{ ...btnPrimary, background: '#0d9488', opacity: (savingNote || !noteText.trim()) ? .5 : 1 }}>
              {savingNote ? <i className="fas fa-spinner fa-spin" /> : <i className="fas fa-save" />} Enregistrer
            </button>
          </div>
        </Modal>
      )}

      {/* Vue écran partagé */}
      {screenModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.85)', backdropFilter: 'blur(8px)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: 24 }}>
          <div style={{ background: '#0f172a', borderRadius: 14, overflow: 'hidden', maxWidth: 1000, width: '100%', boxShadow: '0 24px 60px rgba(0,0,0,.6)' }}>
            <div style={{ padding: '14px 20px', borderBottom: '1px solid rgba(255,255,255,.08)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize:18, fontWeight: 700 }}>
                <i className="fas fa-desktop" style={{ color: '#0d9488' }} />
                Écran de {screenModal.name}
              </div>
              <button onClick={() => setScreenModal(null)} style={{ background: 'rgba(255,255,255,.1)', border: 'none', color: 'white', borderRadius: 6, padding: '6px 12px', cursor: 'pointer', fontSize:14.5, fontWeight: 600 }}>
                <i className="fas fa-times" /> Fermer
              </button>
            </div>
            <div style={{ background: '#000', aspectRatio: '16/9', position: 'relative' }}>
              <video ref={screenVideoRef} autoPlay playsInline
                style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
              {!screenTracksRef.current.has(screenModal.identity) && (
                <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: 'rgba(255,255,255,.4)', gap: 10 }}>
                  <i className="fas fa-desktop" style={{ fontSize: 53 }} />
                  <span style={{ fontSize:15.5 }}>Partage d&apos;écran non disponible</span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Zoom caméra secondaire (smartphone) — vue agrandie pour voir clairement les angles morts */}
      {phoneZoomModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.85)', backdropFilter: 'blur(8px)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: 24 }}
          onClick={() => setPhoneZoomModal(null)}>
          <div style={{ background: '#0f172a', borderRadius: 14, overflow: 'hidden', maxWidth: 900, width: '100%', boxShadow: '0 24px 60px rgba(0,0,0,.6)' }}
            onClick={e => e.stopPropagation()}>
            <div style={{ padding: '14px 20px', borderBottom: '1px solid rgba(255,255,255,.08)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize:18, fontWeight: 700 }}>
                <i className="fas fa-mobile-screen" style={{ color: '#2563eb' }} />
                Caméra secondaire de {phoneZoomModal.name}
              </div>
              <button onClick={() => setPhoneZoomModal(null)} style={{ background: 'rgba(255,255,255,.1)', border: 'none', color: 'white', borderRadius: 6, padding: '6px 12px', cursor: 'pointer', fontSize:14.5, fontWeight: 600 }}>
                <i className="fas fa-times" /> Fermer
              </button>
            </div>
            <div style={{ background: '#000', aspectRatio: '16/9', position: 'relative' }}>
              <video ref={phoneZoomVideoRef} autoPlay playsInline
                style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
              {!videoTracksRef.current.has(`${phoneZoomModal.identity}-phone`) && (
                <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: 'rgba(255,255,255,.4)', gap: 10 }}>
                  <i className="fas fa-mobile-screen" style={{ fontSize: 53 }} />
                  <span style={{ fontSize:15.5 }}>Caméra secondaire non disponible</span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Overlay pour fermer le panel agent au clic extérieur — zIndex
          délibérément SOUS celui de la barre d'en-tête (200), pas au-dessus
          comme les modales plein écran (9999). Le panel est un enfant de
          cette barre : son propre zIndex:9999 n'est comparé qu'aux AUTRES
          enfants de la barre (nouveau contexte d'empilement créé par la
          barre elle-même), jamais directement à cet overlay. Avec
          zIndex:9998 ici, l'overlay passait donc au-dessus de TOUTE la
          barre (200 < 9998) — invisible (aucun fond) mais interceptant
          quand même tous les clics, y compris sur les boutons Avertir/Appel
          privé/Exclure et sur l'ascenseur du panel (retour utilisateur du
          25/08 : "les boutons ne marchent pas"). Toujours suffisant pour
          fermer le panel au clic sur le reste de la page, qui n'a pas de
          zIndex explicite. */}
      {agentPanel && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 199 }} onClick={() => setAgentPanel(false)} />
      )}

      {/* ══════════════ Modal Messages Étudiants */}
      {studentMsgsModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.75)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999 }}
          onClick={e => { if (e.target === e.currentTarget) setStudentMsgsModal(false) }}>
          <div style={{ background: '#1e293b', color: 'white', borderRadius: 16, maxWidth: 560, width: '95%', maxHeight: '80vh', display: 'flex', flexDirection: 'column', boxShadow: '0 24px 60px rgba(0,0,0,.6)' }}>
            <div style={{ padding: '16px 20px', borderBottom: '1px solid rgba(255,255,255,.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontSize:18, fontWeight: 700 }}><i className="fas fa-comments" style={{ marginRight: 8, color: '#60a5fa' }} />Messages des étudiants</div>
              <button onClick={() => setStudentMsgsModal(false)} style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,.5)', cursor: 'pointer', fontSize:21.5 }}><i className="fas fa-times" /></button>
            </div>
            <div style={{ overflowY: 'auto', flex: 1, padding: 18 }}>
              {studentMsgs.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '40px 20px', color: 'rgba(255,255,255,.4)' }}>
                  <i className="fas fa-comments" style={{ fontSize: 35, display: 'block', marginBottom: 10 }} />Aucun message reçu
                </div>
              ) : studentMsgs.map((m: any, i: number) => {
                const isCallRequest = m.type === 'call_request'
                const isCallEnded = m.type === 'call_ended'
                return (
                <div key={i} style={{ background: isCallRequest ? 'rgba(217,119,6,.15)' : 'rgba(37,99,235,.12)', borderLeft: `3px solid ${isCallRequest ? '#f59e0b' : '#3b82f6'}`, borderRadius: 4, padding: '10px 12px', marginBottom: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                    <strong style={{ color: isCallRequest ? '#fcd34d' : '#93c5fd', fontSize:15.5 }}>
                      {isCallRequest && <i className="fas fa-phone-volume" style={{ marginRight: 5, animation: 'pulse 1.5s infinite' }} />}
                      <i className="fas fa-user-graduate" style={{ marginRight: 5 }} />{m.student_name}
                    </strong>
                    <span style={{ fontSize:13, color: 'rgba(255,255,255,.5)' }}>{m.timestamp ? new Date(m.timestamp).toLocaleTimeString('fr-FR') : ''}</span>
                  </div>
                  <div style={{ fontSize:15.5, color: 'white', marginBottom: 6 }}>{m.message}</div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {!isCallRequest && !isCallEnded && (
                      <button onClick={() => { setStudentMsgsModal(false); setMsgModal({ attemptId: m.attempt_id, name: m.student_name, type: 'message' }); setMsgText('') }}
                        style={{ fontSize:13, background: 'rgba(37,99,235,.3)', color: 'white', border: 'none', padding: '4px 10px', borderRadius: 5, cursor: 'pointer', fontWeight: 600 }}>
                        <i className="fas fa-reply" /> Répondre
                      </button>
                    )}
                    {isCallRequest && (
                      <button onClick={() => { setStudentMsgsModal(false); startPrivateCall(m.attempt_id, m.student_name) }}
                        style={{ fontSize:13, background: 'rgba(16,185,129,.4)', color: '#a7f3d0', border: 'none', padding: '4px 10px', borderRadius: 5, cursor: 'pointer', fontWeight: 600 }}>
                        <i className="fas fa-phone" /> Rejoindre l&apos;appel
                      </button>
                    )}
                  </div>
                </div>
              )})}
            </div>
          </div>
        </div>
      )}

      {/* ══════════════ Modal Enregistrements */}
      {recModal && (() => {
        const REC_TYPE: Record<string, { icon: string; color: string; label: string }> = {
          'individuel':    { icon: 'fa-video',    color: '#60a5fa', label: 'REC individuel' },
          'grille-caméras': { icon: 'fa-table-cells', color: '#60a5fa', label: 'Grille caméras' },
          'grille-écrans':  { icon: 'fa-table-cells-large', color: '#60a5fa', label: 'Grille écrans' },
          'groupe-caméra': { icon: 'fa-users',    color: '#f59e0b', label: 'REC groupe — caméra' },
          'groupe-écran':  { icon: 'fa-desktop',  color: '#06b6d4', label: 'REC groupe — écran' },
          'salle':         { icon: 'fa-building', color: '#10b981', label: 'Enreg. salle' },
        }
        const STATUS_COLOR: Record<string, string> = { in_progress: '#10b981', submitted: '#3b82f6', banned: '#ef4444', auto_submitted: '#f59e0b' }
        const STATUS_LABEL: Record<string, string> = { in_progress: 'En cours', submitted: 'Soumis', banned: 'Exclu', auto_submitted: 'Auto-soumis' }
        const snapStudents: any[] = snapRecs?.students || []
        const curSnap = snapStudents[selectedSnapIdx] || null

        return (
          <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.8)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999 }}
            onClick={e => { if (e.target === e.currentTarget) setRecModal(false) }}>
            <div style={{ background: '#1e293b', color: 'white', borderRadius: 16, maxWidth: 860, width: '96%', maxHeight: '88vh', display: 'flex', flexDirection: 'column', boxShadow: '0 24px 60px rgba(0,0,0,.7)' }}>

              {/* Header */}
              <div style={{ padding: '16px 20px', borderBottom: '1px solid rgba(255,255,255,.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ fontSize:18, fontWeight: 700 }}><i className="fas fa-film" style={{ marginRight: 8, color: '#60a5fa' }} />Enregistrements</div>
                <button onClick={() => setRecModal(false)} style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,.5)', cursor: 'pointer', fontSize:24 }}><i className="fas fa-times" /></button>
              </div>

              {/* Onglets */}
              <div style={{ display: 'flex', borderBottom: '1px solid rgba(255,255,255,.08)' }}>
                {(['videos', 'snapshots'] as const).map(t => (
                  <button key={t} onClick={async () => {
                    setRecTab(t)
                    if (t === 'snapshots' && !snapRecs) { await loadSnapRecs(); setSelectedSnapIdx(0) }
                    if (t === 'videos'    && !videoRecs) await loadVideoRecs()
                  }}
                    style={{ flex: 1, padding: '13px 0', border: 'none', background: recTab === t ? 'rgba(59,130,246,.15)' : 'transparent', color: recTab === t ? 'white' : 'rgba(255,255,255,.45)', fontWeight: 700, fontSize:15.5, cursor: 'pointer', borderBottom: `2px solid ${recTab === t ? '#3b82f6' : 'transparent'}` }}>
                    <i className={`fas ${t === 'videos' ? 'fa-video' : 'fa-camera'}`} style={{ marginRight: 7 }} />
                    {t === 'videos' ? 'Vidéos enregistrées' : 'Snapshots caméra'}
                  </button>
                ))}
              </div>

              {/* Corps */}
              <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                {loadingRecs ? (
                  <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'rgba(255,255,255,.4)' }}>
                    <i className="fas fa-spinner fa-spin" style={{ fontSize: 35 }} />
                  </div>

                ) : recTab === 'videos' ? (
                  /* ── ONGLET VIDÉOS ─────────────────────────────────── */
                  <div style={{ overflowY: 'auto', flex: 1, padding: 18 }}>
                    {!videoRecs || (videoRecs.videos || []).length === 0 ? (
                      <div style={{ textAlign: 'center', padding: '30px 20px', color: 'rgba(255,255,255,.5)' }}>
                        <i className="fas fa-video-slash" style={{ fontSize: 40, display: 'block', marginBottom: 14, opacity: .4 }} />
                        <div style={{ fontSize:18, fontWeight: 600, marginBottom: 8, color: 'rgba(255,255,255,.7)' }}>
                          {videoRecs?.error || 'Aucun enregistrement vidéo pour cet examen'}
                        </div>
                        <div style={{ fontSize:14.5, lineHeight: 1.8, maxWidth: 420, margin: '0 auto', color: 'rgba(255,255,255,.45)' }}>
                          L&apos;enregistrement ne fonctionne que <strong style={{ color: 'rgba(255,255,255,.7)' }}>pendant que l&apos;examen est en cours</strong> et que les étudiants sont connectés à la salle de surveillance.
                        </div>
                        <div style={{ marginTop: 20, background: 'rgba(245,158,11,.08)', border: '1px solid rgba(245,158,11,.25)', borderRadius: 10, padding: '14px 16px', textAlign: 'left', maxWidth: 420, margin: '20px auto 0' }}>
                          <div style={{ fontSize:13, fontWeight: 700, color: '#f59e0b', marginBottom: 10, letterSpacing: '.5px' }}>
                            <i className="fas fa-info-circle" /> COMMENT ENREGISTRER
                          </div>
                          <div style={{ fontSize:14.5, color: 'rgba(255,255,255,.6)', lineHeight: 1.8 }}>
                            1. Ouvrez ce tableau de bord <strong style={{ color: 'rgba(255,255,255,.8)' }}>pendant l&apos;examen</strong><br />
                            2. Cliquez sur <span style={{ background: 'rgba(239,68,68,.3)', color: '#fca5a5', padding: '1px 7px', borderRadius: 4, fontWeight: 700 }}>REC Salle</span> (en-tête) pour enregistrer toute la salle<br />
                            3. Cliquez sur <span style={{ background: 'rgba(239,68,68,.5)', color: '#fca5a5', padding: '1px 7px', borderRadius: 4, fontWeight: 700 }}>STOP Salle</span> avant la fin de l&apos;examen<br />
                            4. Revenez ici — la vidéo apparaîtra automatiquement
                          </div>
                        </div>
                        <button onClick={() => { setRecModal(false); toggleGroupRec() }}
                          style={{ marginTop: 20, background: 'rgba(239,68,68,.2)', color: '#ef4444', border: '1px solid rgba(239,68,68,.4)', padding: '10px 20px', fontSize:15.5, borderRadius: 8, cursor: 'pointer' }}>
                          <i className="fas fa-circle" style={{ marginRight: 7 }} />Démarrer l&apos;enregistrement maintenant
                        </button>
                        {(videoRecs?.attempts_total || 0) > 0 && (
                          <div style={{ marginTop: 14, fontSize:13, color: 'rgba(255,255,255,.25)' }}>
                            {videoRecs.attempts_total} étudiant(s) ont participé à cet examen.
                          </div>
                        )}
                      </div>
                    ) : (
                      <>
                        {/* Résumé */}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
                          <div style={{ fontSize:15.5, color: 'rgba(255,255,255,.5)' }}>
                            <i className="fas fa-film" style={{ marginRight: 5, color: '#60a5fa' }} />
                            <strong style={{ color: 'rgba(255,255,255,.8)' }}>{videoRecs.recorded_count || (videoRecs.videos || []).length}</strong> enregistrement(s) sur{' '}
                            <strong style={{ color: 'rgba(255,255,255,.8)' }}>{videoRecs.attempts_total || (videoRecs.videos || []).length}</strong> étudiant(s)
                          </div>
                          <button onClick={loadVideoRecs} style={{ padding: '6px 12px', background: 'rgba(255,255,255,.07)', border: '1px solid rgba(255,255,255,.12)', color: 'rgba(255,255,255,.7)', borderRadius: 7, cursor: 'pointer', fontSize:14.5, fontWeight: 600 }}>
                            <i className="fas fa-sync-alt" style={{ marginRight: 5 }} />Actualiser
                          </button>
                        </div>
                        {videoRecs.error && (
                          <div style={{ color: '#f59e0b', background: 'rgba(245,158,11,.1)', borderRadius: 8, padding: '10px 14px', marginBottom: 12, fontSize:14.5 }}>
                            <i className="fas fa-exclamation-triangle" style={{ marginRight: 6 }} />{videoRecs.error}
                          </div>
                        )}

                        {(videoRecs.videos || []).map((v: any, i: number) => {
                          const rt   = REC_TYPE[v.rec_type] || REC_TYPE['individuel']
                          const sc   = STATUS_COLOR[v.student_status] || '#64748b'
                          const sl   = STATUS_LABEL[v.student_status] || v.student_status || ''
                          const ts   = v.last_modified ? new Date(v.last_modified).toLocaleString('fr-FR') : '—'
                          const started   = v.started_at   ? new Date(v.started_at).toLocaleString('fr-FR') : null
                          const submitted = v.submitted_at ? new Date(v.submitted_at).toLocaleString('fr-FR') : null
                          return (
                            <div key={i} style={{ background: 'rgba(255,255,255,.04)', border: '1px solid rgba(255,255,255,.09)', borderRadius: 10, padding: '14px 16px', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
                              {/* Icône type */}
                              <div style={{ width: 44, height: 44, background: `${rt.color}22`, borderRadius: 9, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                <i className={`fas ${rt.icon}`} style={{ color: rt.color, fontSize: 22 }} />
                              </div>
                              {/* Infos */}
                              <div style={{ flex: 1, minWidth: 180 }}>
                                <div style={{ fontSize:17, fontWeight: 700, color: 'white', marginBottom: 4, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                  <i className="fas fa-user-graduate" style={{ color: '#60a5fa', fontSize: 14 }} />
                                  {v.student_name}
                                  <span style={{ fontSize:12, padding: '2px 8px', borderRadius: 99, background: `${rt.color}22`, color: rt.color, fontWeight: 700 }}>{rt.label}</span>
                                </div>
                                <div style={{ fontSize:13, color: 'rgba(255,255,255,.4)', lineHeight: 1.8 }}>
                                  <i className="fas fa-file-video" style={{ marginRight: 3 }} />{v.filename}
                                  {v.size_mb && <>&nbsp;·&nbsp;<i className="fas fa-weight-hanging" style={{ marginRight: 3 }} />{v.size_mb} Mo</>}
                                  &nbsp;·&nbsp;<i className="fas fa-save" style={{ marginRight: 3 }} />{ts}
                                  {started && <><br /><i className="fas fa-play-circle" style={{ marginRight: 3, color: '#10b981' }} />Début examen : {started}</>}
                                  {submitted && <>&nbsp;·&nbsp;<i className="fas fa-flag-checkered" style={{ marginRight: 3, color: '#3b82f6' }} />Soumis : {submitted}</>}
                                </div>
                              </div>
                              {/* Droite */}
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                {sl && <span style={{ fontSize:13, padding: '3px 10px', borderRadius: 99, background: `${sc}22`, color: sc, fontWeight: 600 }}>{sl}</span>}
                                {v.url ? (
                                  <>
                                    <a href={v.url} target="_blank" rel="noreferrer"
                                      style={{ padding: '7px 14px', background: 'rgba(59,130,246,.15)', color: '#60a5fa', border: '1px solid rgba(59,130,246,.3)', borderRadius: 7, textDecoration: 'none', fontSize:14.5, fontWeight: 600, display: 'inline-flex', gap: 5, alignItems: 'center' }}>
                                      <i className="fas fa-play" /> Lire
                                    </a>
                                    <a href={v.url} download={v.filename} target="_blank" rel="noreferrer"
                                      style={{ padding: '7px 14px', background: 'rgba(16,185,129,.15)', color: '#10b981', border: '1px solid rgba(16,185,129,.3)', borderRadius: 7, textDecoration: 'none', fontSize:14.5, fontWeight: 600, display: 'inline-flex', gap: 5, alignItems: 'center' }}>
                                      <i className="fas fa-download" /> Télécharger
                                    </a>
                                  </>
                                ) : <span style={{ fontSize:13, color: 'rgba(255,255,255,.3)' }}><i className="fas fa-clock" /> Lien expiré — Actualisez</span>}
                              </div>
                            </div>
                          )
                        })}
                        <div style={{ fontSize:13, color: 'rgba(255,255,255,.3)', marginTop: 10, textAlign: 'center' }}>
                          <i className="fas fa-info-circle" /> Les liens sont valables 4h. Cliquez sur Actualiser pour les renouveler.
                        </div>
                      </>
                    )}
                  </div>

                ) : (
                  /* ── ONGLET SNAPSHOTS ──────────────────────────────── */
                  !snapRecs || snapStudents.length === 0 ? (
                    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 12, color: 'rgba(255,255,255,.4)' }}>
                      <i className="fas fa-camera-slash" style={{ fontSize: 44 }} />
                      {snapRecs?.error || 'Aucun snapshot disponible'}
                    </div>
                  ) : (
                    <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
                      {/* Sidebar étudiants */}
                      <div style={{ width: 220, flexShrink: 0, borderRight: '1px solid rgba(255,255,255,.08)', overflowY: 'auto', padding: '12px 10px' }}>
                        <div style={{ fontSize:12, fontWeight: 700, color: 'rgba(255,255,255,.35)', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 10, paddingLeft: 4 }}>
                          {snapStudents.length} étudiant(s)
                        </div>
                        {snapStudents.map((stu: any, i: number) => {
                          const sc = STATUS_COLOR[stu.status] || '#64748b'
                          const sl = STATUS_LABEL[stu.status] || stu.status || ''
                          const active = i === selectedSnapIdx
                          return (
                            <div key={i} onClick={() => setSelectedSnapIdx(i)}
                              style={{ padding: '9px 10px', borderRadius: 8, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 9, marginBottom: 3, background: active ? 'rgba(59,130,246,.2)' : 'transparent', border: `1px solid ${active ? 'rgba(59,130,246,.4)' : 'transparent'}` }}>
                              <div style={{ width: 32, height: 32, borderRadius: '50%', background: 'rgba(255,255,255,.1)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                <i className="fas fa-user" style={{ fontSize: 16 }} />
                              </div>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontSize:14.5, fontWeight: 600, color: 'white', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{stu.student_name}</div>
                                <div style={{ fontSize:12, color: 'rgba(255,255,255,.4)' }}>{stu.snapshots_count} snapshot(s)</div>
                              </div>
                              {sl && <span style={{ fontSize:11, padding: '2px 6px', borderRadius: 99, background: `${sc}22`, color: sc, fontWeight: 700, flexShrink: 0 }}>{sl}</span>}
                            </div>
                          )
                        })}
                      </div>

                      {/* Contenu snapshots de l'étudiant sélectionné */}
                      <div style={{ flex: 1, overflowY: 'auto', padding: 16 }}>
                        {curSnap ? (
                          <>
                            {/* En-tête étudiant */}
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
                              <div>
                                <div style={{ fontSize:18, fontWeight: 700, color: 'white' }}>{curSnap.student_name}</div>
                                <div style={{ fontSize:13, color: 'rgba(255,255,255,.4)' }}>{curSnap.student_email}</div>
                              </div>
                              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                                {STATUS_LABEL[curSnap.status] && (
                                  <span style={{ fontSize:13, padding: '3px 10px', borderRadius: 99, background: `${STATUS_COLOR[curSnap.status] || '#64748b'}22`, color: STATUS_COLOR[curSnap.status] || '#94a3b8' }}>
                                    {STATUS_LABEL[curSnap.status]}
                                  </span>
                                )}
                                <span style={{ fontSize:13, color: 'rgba(255,255,255,.4)' }}>
                                  <i className="fas fa-camera" style={{ marginRight: 4 }} />{curSnap.snapshots_count} snapshot(s)
                                </span>
                                <button onClick={loadSnapRecs} style={{ padding: '5px 10px', background: 'rgba(255,255,255,.07)', border: '1px solid rgba(255,255,255,.1)', color: 'rgba(255,255,255,.6)', borderRadius: 6, cursor: 'pointer', fontSize:13 }}>
                                  <i className="fas fa-sync-alt" />
                                </button>
                              </div>
                            </div>

                            {/* Grille snapshots */}
                            {(curSnap.snapshots || []).filter((s: any) => s.image_data || s.image_url).length === 0 ? (
                              <div style={{ textAlign: 'center', padding: '40px 0', color: 'rgba(255,255,255,.4)' }}>
                                <i className="fas fa-camera-slash" style={{ fontSize: 31, display: 'block', marginBottom: 8 }} />
                                Aucun snapshot disponible
                              </div>
                            ) : (
                              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(150px,1fr))', gap: 10 }}>
                                {(curSnap.snapshots || []).filter((s: any) => s.image_data || s.image_url).map((snap: any, j: number) => {
                                  const src = snap.image_url || (snap.image_data.startsWith('data:') ? snap.image_data : `data:image/jpeg;base64,${snap.image_data}`)
                                  const ts  = snap.timestamp ? new Date(snap.timestamp).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : ''
                                  const et  = snap.event_type ? (eventLabel(snap.event_type, EVENT_LABEL_MAP)) : ''
                                  let brightness: number | null = null
                                  try { brightness = snap.frame_analysis ? JSON.parse(snap.frame_analysis).brightness ?? null : null } catch {}
                                  const poorLight = brightness !== null && (brightness < 40 || brightness > 235)
                                  return (
                                    <div key={j} style={{ background: 'rgba(0,0,0,.35)', borderRadius: 8, overflow: 'hidden', border: '1px solid rgba(255,255,255,.09)' }}>
                                      <img src={src} alt="snapshot" style={{ width: '100%', aspectRatio: '4/3', objectFit: 'cover', display: 'block', cursor: 'zoom-in' }}
                                        onClick={() => setZoomedSnapshot({ src, ts, et })}
                                        onError={e => { (e.target as HTMLImageElement).parentElement!.style.display = 'none' }} />
                                      <div style={{ padding: '5px 8px' }}>
                                        <div style={{ fontSize:12, color: 'rgba(255,255,255,.55)' }}>{ts}</div>
                                        {et && <div style={{ fontSize:12, color: '#f59e0b', marginTop: 1 }}>{et}</div>}
                                        {brightness !== null && (
                                          <div style={{ fontSize:11.5, color: poorLight ? '#f59e0b' : 'rgba(255,255,255,.35)', marginTop: 1 }}>
                                            <i className="fas fa-lightbulb" style={{ marginRight: 3 }} />{brightness}/255{poorLight ? ' — faible' : ''}
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  )
                                })}
                              </div>
                            )}
                          </>
                        ) : null}
                      </div>
                    </div>
                  )
                )}
              </div>
            </div>

            {/* Lightbox zoom snapshot */}
            {zoomedSnapshot && (
              <div onClick={() => setZoomedSnapshot(null)}
                style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.88)', zIndex: 99999, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 24, cursor: 'zoom-out' }}>
                <img src={zoomedSnapshot.src} alt="snapshot agrandi"
                  style={{ maxWidth: '90vw', maxHeight: '80vh', objectFit: 'contain', borderRadius: 8, boxShadow: '0 12px 40px rgba(0,0,0,.5)' }} />
                <div style={{ marginTop: 14, color: 'rgba(255,255,255,.85)', fontSize:15.5, display: 'flex', gap: 12, alignItems: 'center' }}>
                  <span>{zoomedSnapshot.ts}</span>
                  {zoomedSnapshot.et && <span style={{ color: '#f59e0b' }}>{zoomedSnapshot.et}</span>}
                  <button onClick={() => setZoomedSnapshot(null)} style={{ padding: '6px 14px', background: 'rgba(255,255,255,.12)', border: '1px solid rgba(255,255,255,.2)', color: '#fff', borderRadius: 6, cursor: 'pointer', fontSize:14.5 }}>
                    <i className="fas fa-times" /> Fermer
                  </button>
                </div>
              </div>
            )}
          </div>
        )
      })()}

      {callProctor && (
        <SupervisorCallModal proctorId={callProctor.id} proctorName={callProctor.name} onClose={() => setCallProctor(null)} />
      )}
      {callStaff && (
        <SupervisorCallModal proctorId={callStaff.meId} calleeId={callStaff.id} proctorName={callStaff.name}
          roleLabel={({ professor: 'Enseignant', admin: 'Administrateur', responsable_examen: "Responsable d'examen", superviseur: 'Superviseur' } as Record<string, string>)[callStaff.role] || 'Personnel'}
          onClose={() => setCallStaff(null)} />
      )}
      {/* Messagerie du personnel de cet examen + appel dans les deux sens */}
      <StaffChatPanel examId={Number(id)} onCall={(p, me) => { if (me.role === 'surveillant') setCallStaff({ id: p.id, name: p.name, role: p.role, meId: me.id }); else setCallProctor({ id: p.id, name: p.name }) }} />

      {/* ══════════════ Modal Appel Privé — toujours dans le DOM pour que le ref video existe */}
      <div style={{ display: privateCall ? 'flex' : 'none', position: 'fixed', inset: 0, background: 'rgba(0,0,0,.75)', zIndex: 9600, alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ background: '#1e293b', borderRadius: 16, overflow: 'hidden', width: 520, maxWidth: '95vw', boxShadow: '0 24px 60px rgba(0,0,0,.5)', border: '1px solid #334155' }}>
          {/* Header bleu */}
          <div style={{ background: '#3b82f6', padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 10 }}>
            <i className="fas fa-phone" style={{ color: 'white' }} />
            <span style={{ color: 'white', fontWeight: 700, fontSize:18 }}>
              Appel privé — {privateCall?.name}
            </span>
            <button onClick={endPrivateCall}
              style={{ marginLeft: 'auto', background: 'rgba(239,68,68,.85)', color: 'white', border: 'none', borderRadius: 8, padding: '6px 14px', cursor: 'pointer', fontWeight: 700, fontSize:15.5 }}>
              <i className="fas fa-phone-slash" /> Terminer
            </button>
          </div>
          {/* Corps : vidéo étudiant | contrôles prof */}
          <div style={{ display: 'flex', height: 260 }}>
            {/* Vidéo étudiant — toujours présent pour que track.attach() fonctionne */}
            <div style={{ flex: 1, background: '#0f172a', position: 'relative', overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <video id="private-student-video" autoPlay playsInline
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
              <audio id="private-student-audio" autoPlay style={{ display: 'none' }} />
              <div id="private-student-placeholder" style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6, color: 'rgba(255,255,255,.25)', pointerEvents: 'none' }}>
                <i className="fas fa-user" style={{ fontSize: 44 }} />
                <span style={{ fontSize:12, letterSpacing: '.06em', textTransform: 'uppercase' }}>Étudiant</span>
              </div>
            </div>
            {/* Contrôles professeur */}
            <div style={{ width: 170, background: '#0f172a', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, borderLeft: '1px solid #334155', padding: 12 }}>
              <div style={{ fontSize:12, color: '#64748b', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 4 }}>Ma prévisualisation</div>
              <div style={{ width: 140, height: 90, borderRadius: 8, background: '#1e293b', overflow: 'hidden', border: '1px solid #334155', position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <video id="private-my-preview" autoPlay playsInline muted
                  style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                {!privateCamOn && <i className="fas fa-video-slash" style={{ position: 'absolute', color: 'rgba(255,255,255,.25)', fontSize: 24 }} />}
              </div>
              <button onClick={togglePrivateCam}
                style={{ width: 140, background: privateCamOn ? 'rgba(37,99,235,.5)' : 'rgba(37,99,235,.2)', color: privateCamOn ? '#bfdbfe' : '#93c5fd', border: `1px solid ${privateCamOn ? 'rgba(37,99,235,.6)' : 'rgba(37,99,235,.3)'}`, borderRadius: 8, padding: 7, cursor: 'pointer', fontSize:13, fontWeight: 600 }}>
                <i className={`fas ${privateCamOn ? 'fa-video' : 'fa-video-slash'}`} /> {privateCamOn ? 'Caméra on' : 'Caméra'}
              </button>
              <button onClick={togglePrivateMic}
                style={{ width: 140, background: privateMicOn ? 'rgba(16,185,129,.5)' : 'rgba(16,185,129,.2)', color: privateMicOn ? '#a7f3d0' : '#6ee7b7', border: `1px solid ${privateMicOn ? 'rgba(16,185,129,.6)' : 'rgba(16,185,129,.3)'}`, borderRadius: 8, padding: 7, cursor: 'pointer', fontSize:13, fontWeight: 600 }}>
                <i className={`fas ${privateMicOn ? 'fa-microphone' : 'fa-microphone-slash'}`} /> {privateMicOn ? 'Micro on' : 'Micro'}
              </button>
              <div style={{ fontSize:12, color: '#64748b', textAlign: 'center', marginTop: 4 }}>{privateStatus}</div>
            </div>
          </div>
          {/* Code de reprise — à générer après vérification d'identité de
              l'étudiant pendant l'appel, puis à lui communiquer oralement.
              Réservé au surveillant assigné quand il y en a un (repli
              professeur seulement en son absence) — évite qu'un surveillant
              ET le professeur génèrent chacun un code en croyant être seul
              à le faire (le second invaliderait silencieusement le premier). */}
          {(() => {
            const studentRow = data?.attempts?.find(s => s.attempt_id === privateCall?.attemptId)
            const hasOtherProctor = !isSurveillant && !!studentRow?.proctor_id
            if (hasOtherProctor) return (
              <div style={{ padding: '12px 16px', borderTop: '1px solid #334155', background: '#0b1220', fontSize:14.5, color: '#94a3b8' }}>
                <i className="fas fa-circle-info" style={{ marginRight: 6 }} />
                Un surveillant ({studentRow?.proctor_name}) est assigné à cet étudiant — seul lui peut générer le code de reprise.
              </div>
            )
            return (
          <div style={{ padding: '12px 16px', borderTop: '1px solid #334155', background: '#0b1220' }}>
            {accessCode ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontSize:12, color: '#64748b', textTransform: 'uppercase', letterSpacing: '.05em' }}>Code de reprise — à communiquer à l&apos;étudiant</div>
                  <div style={{ fontSize:28.5, fontWeight: 800, color: '#fbbf24', letterSpacing: 6 }}>{accessCode.code}</div>
                  <div style={{ fontSize:13, color: '#94a3b8' }}>Expire à {new Date(accessCode.expires_at).toLocaleTimeString('fr-FR')} — usage unique</div>
                </div>
                <button onClick={generateAccessCode} disabled={generatingCode}
                  style={{ fontSize:13, background: 'rgba(255,255,255,.1)', color: 'white', border: 'none', padding: '7px 12px', borderRadius: 6, cursor: 'pointer', fontWeight: 600 }}>
                  <i className={`fas ${generatingCode ? 'fa-spinner fa-spin' : 'fa-rotate'}`} /> Régénérer
                </button>
              </div>
            ) : (
              <button onClick={generateAccessCode} disabled={generatingCode}
                style={{ width: '100%', background: 'rgba(217,119,6,.25)', color: '#fcd34d', border: '1px solid rgba(217,119,6,.4)', borderRadius: 8, padding: '9px', cursor: 'pointer', fontWeight: 700, fontSize:14.5 }}>
                <i className={`fas ${generatingCode ? 'fa-spinner fa-spin' : 'fa-key'}`} /> Générer un code de reprise (après vérification d&apos;identité)
              </button>
            )}
          </div>
            )
          })()}
        </div>
      </div>

      {/* Logs panel */}
      {logsPanel && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.7)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'flex-end', justifyContent: 'flex-end', zIndex: 9999, padding: 20 }}>
          <div style={{ background: '#1e293b', borderRadius: 14, width: 420, maxHeight: '80vh', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 50px rgba(0,0,0,.5)' }}>
            <div style={{ padding: '14px 18px', borderBottom: '1px solid rgba(255,255,255,.08)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ fontSize:17, fontWeight: 700 }}>
                <i className="fas fa-list-alt" style={{ marginRight: 8, color: '#94a3b8' }} />
                Logs — {logsPanel.name}
              </div>
              <button onClick={() => setLogsPanel(null)} style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,.5)', cursor: 'pointer', fontSize:19 }}>
                <i className="fas fa-times" />
              </button>
            </div>
            <div style={{ overflowY: 'auto', flex: 1, padding: '12px 18px' }}>
              {loadingLogs ? (
                <div style={{ textAlign: 'center', padding: 32, color: 'rgba(255,255,255,.4)' }}>
                  <i className="fas fa-spinner fa-spin" style={{ fontSize: 26 }} />
                </div>
              ) : logsPanel.logs.length === 0 ? (
                <p style={{ color: 'rgba(255,255,255,.35)', fontSize:15.5, textAlign: 'center', padding: 24 }}>Aucun log disponible</p>
              ) : logsPanel.logs.map((log: any, i: number) => {
                const et = log.event_type || log.type || 'event'
                const label = eventLabel(et, EVENT_LABEL_MAP)
                const meta  = EVENT_ICON_MAP[et]  || { icon: 'circle', color: 'rgba(255,255,255,.4)' }
                return (
                  <div key={i} style={{ padding: '8px 0', borderBottom: '1px solid rgba(255,255,255,.05)', fontSize:14.5, display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                    <i className={`fas fa-${meta.icon}`} style={{ color: meta.color, marginTop: 2, flexShrink: 0 }} />
                    <div style={{ flex: 1 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2 }}>
                        <span style={{ fontWeight: 600, color: '#e2e8f0' }}>{label}</span>
                        <span style={{ color: 'rgba(255,255,255,.3)' }}>{fmtTime(log.created_at || log.timestamp)}</span>
                      </div>
                      {log.description && <div style={{ color: 'rgba(255,255,255,.5)', fontSize:13 }}>{log.description}</div>}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/* ── Helpers styles ────────────────────────────────────────────────────────── */
const btnSecondary: React.CSSProperties = {
  padding: '8px 16px', background: 'rgba(255,255,255,.1)', color: 'white',
  border: 'none', borderRadius: 8, cursor: 'pointer', fontSize:15.5, fontWeight: 600,
}
const btnPrimary: React.CSSProperties = {
  padding: '8px 16px', color: 'white', border: 'none', borderRadius: 8,
  cursor: 'pointer', fontSize:15.5, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6,
}

/* ── Sub-components ──────────────────────────────────────────────────────── */

function Modal({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.7)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999 }}
      onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div style={{ background: '#1e293b', color: 'white', padding: 28, borderRadius: 16, maxWidth: 460, width: '92%', boxShadow: '0 20px 40px rgba(0,0,0,.5)' }}>
        {children}
      </div>
    </div>
  )
}

function Pill({ label, icon, dot, color }: { label: string; icon?: string; dot?: string; color?: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '5px 12px', background: color || 'rgba(255,255,255,.12)', borderRadius: 20, fontSize:13, fontWeight: 600 }}>
      {dot && <span style={{ width: 7, height: 7, borderRadius: '50%', background: dot, animation: 'pulse 2s infinite', display: 'inline-block' }} />}
      {icon && <i className={`fas ${icon}`} />}
      {label}
    </div>
  )
}

type Pager = {
  page: number; pages: number; size: number; total: number; from: number; to: number; maxSize: number
  go: (n: number) => void; setSize: (n: number) => void; more: (step: number) => void
}

/** Barre de pagination en bas d'une liste : plage affichée, pages, taille de page, « Afficher plus ». */
function PagerBar({ pg, sizes, step }: { pg: Pager; sizes: number[]; step: number }) {
  if (pg.total <= sizes[0]) return null
  const dis = (off: boolean): React.CSSProperties => ({ ...btnSecondary, padding: '5px 12px', opacity: off ? 0.4 : 1 })
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', justifyContent: 'center', padding: '12px 4px 4px', fontSize: 13.5, color: 'rgba(255,255,255,.55)' }}>
      <span>{pg.from + 1}–{pg.to} sur {pg.total}</span>
      <button onClick={() => pg.go(pg.page - 1)} disabled={pg.page === 0} style={dis(pg.page === 0)} aria-label="Page précédente">
        <i className="fas fa-chevron-left" />
      </button>
      <span>Page {pg.page + 1} / {pg.pages}</span>
      <button onClick={() => pg.go(pg.page + 1)} disabled={pg.page >= pg.pages - 1} style={dis(pg.page >= pg.pages - 1)} aria-label="Page suivante">
        <i className="fas fa-chevron-right" />
      </button>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        Par page
        <select value={pg.size} onChange={e => pg.setSize(Number(e.target.value))}
          style={{ background: 'rgba(255,255,255,.07)', color: 'white', border: '1px solid rgba(255,255,255,.2)', borderRadius: 6, padding: '4px 6px' }}>
          {Array.from(new Set([...sizes, pg.size])).sort((a, b) => a - b).map(n => <option key={n} value={n} style={{ color: '#0f172a' }}>{n}</option>)}
        </select>
      </label>
      {pg.to < pg.total && pg.size < pg.maxSize && (
        <button onClick={() => pg.more(step)} style={{ ...btnSecondary, padding: '5px 14px' }}>
          <i className="fas fa-chevron-down" /> Afficher plus
        </button>
      )}
    </div>
  )
}

function Section({ title, count, dot, icon, iconColor, badgeBg, badgeColor, children }: {
  title: string; count: number; dot?: string; icon?: string; iconColor?: string
  badgeBg: string; badgeColor: string; children: React.ReactNode
}) {
  return (
    <div style={{ marginBottom: 22 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 0 8px' }}>
        {dot
          ? <span style={{ width: 8, height: 8, borderRadius: '50%', background: dot, display: 'inline-block' }} />
          : <i className={`fas ${icon}`} style={{ color: iconColor, fontSize: 16 }} />}
        <h3 style={{ margin: 0, fontSize:13, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.08em', color: 'rgba(255,255,255,.4)' }}>{title}</h3>
        <span style={{ background: badgeBg, color: badgeColor, borderRadius: 99, padding: '2px 9px', fontSize:13, fontWeight: 700 }}>{count}</span>
      </div>
      <div style={{ overflowX: 'auto', background: 'rgba(255,255,255,.02)', borderRadius: 10, border: '1px solid rgba(255,255,255,.06)' }}>
        {children}
      </div>
    </div>
  )
}

function AgentBanner({ agent, lastCheck, studentsCount }: { agent: AgentStatus | null; lastCheck: string; studentsCount: number }) {
  const alive     = agent?.alive ?? false
  const bgColor   = alive ? 'rgba(16,185,129,.07)'  : 'rgba(239,68,68,.07)'
  const border    = alive ? 'rgba(16,185,129,.2)'    : 'rgba(239,68,68,.2)'
  const dotColor  = alive ? '#10b981' : '#ef4444'
  const badgeBg   = alive ? 'rgba(16,185,129,.2)'   : 'rgba(239,68,68,.2)'
  const badgeClr  = alive ? '#6ee7b7' : '#fca5a5'
  const badgeLbl  = alive ? 'EN SERVICE' : (agent === null ? 'Vérification…' : 'HORS LIGNE')
  return (
    <div style={{ background: bgColor, border: `1px solid ${border}`, borderRadius: 10, padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 14, marginBottom: 18, flexWrap: 'wrap' }}>
      <div style={{ width: 36, height: 36, background: alive ? 'rgba(16,185,129,.15)' : 'rgba(239,68,68,.1)', borderRadius: 9, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
        <i className="fas fa-robot" style={{ color: alive ? '#6ee7b7' : '#fca5a5', fontSize: 19 }} />
      </div>
      <div style={{ flex: 1 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 3 }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: dotColor, display: 'inline-block', animation: alive ? 'ripple 2s infinite' : 'none' }} />
          <span style={{ fontSize:15.5, fontWeight: 700 }}>Agent IA Autonome</span>
          <span style={{ background: badgeBg, color: badgeClr, fontSize:12, fontWeight: 700, padding: '2px 8px', borderRadius: 10 }}>{badgeLbl}</span>
          <span style={{ fontSize:13, color: 'rgba(255,255,255,.35)' }}>Dernier cycle : {lastCheck}</span>
        </div>
        <div style={{ fontSize:13, color: 'rgba(255,255,255,.4)' }}>
          {alive
            ? `Seuil alerte ≥ ${agent?.risk_alert ?? 60} · ${agent?.exam?.students_alerted ?? 0} étudiant(s) alerté(s) · ${agent?.exam?.alerts_sent ?? 0} alerte(s) envoyée(s) (rappels compris)`
            : 'Service agent inactif — redémarrez cei-agent.service'}
        </div>
      </div>
      <div style={{ display: 'flex', gap: 18, fontSize:13, color: 'rgba(255,255,255,.4)', flexShrink: 0 }}>
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontSize:19, fontWeight: 700, color: '#6ee7b7' }}>{studentsCount}</div>
          <div>étudiant(s)</div>
        </div>
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontSize:19, fontWeight: 700, color: '#fbbf24' }}>{agent?.exam?.students_alerted ?? 0}</div>
          <div>alerté(s)</div>
        </div>
      </div>
    </div>
  )
}

function VideoCard({ s, recActive, screenAvail, phoneLive, liveAlert, onMsg, onBan, onRec, onScreen, onCall, onExtraTime, onExitCode, onWaivePhone, onNote, onLogs, onZoomPhone, onIdentityVerify }: {
  s: Student
  recActive:    boolean
  screenAvail:  boolean
  phoneLive:    boolean
  liveAlert:    { eventType: string; message: string } | null
  onMsg:        (t: 'message' | 'warning') => void
  onBan:        () => void
  onRec:        () => void
  onScreen:     () => void
  onCall:       () => void
  onExtraTime:  () => void
  onExitCode:   () => void
  onWaivePhone?: () => void
  onNote:       () => void
  onLogs:       () => void
  onZoomPhone:  () => void
  onIdentityVerify: () => void
}) {
  const rc          = riskCls(s.risk_score)
  const isActive    = s.status === 'in_progress'
  const isSubmitted = ['submitted', 'auto_submitted'].includes(s.status)
  const isBanned    = s.status === 'banned'

  let statusBg = 'rgba(16,185,129,.15)', statusColor = '#10b981', statusLabel = 'En cours'
  if (isSubmitted) { statusBg = 'rgba(37,99,235,.15)'; statusColor = '#60a5fa'; statusLabel = s.status === 'auto_submitted' ? 'Auto-soumis' : 'Soumis' }
  if (isBanned)    { statusBg = 'rgba(239,68,68,.15)';  statusColor = '#ef4444'; statusLabel = 'Exclu' }

  return (
    <div className="video-card" style={{ border: `1px solid ${isBanned ? 'rgba(239,68,68,.35)' : s.risk_score >= 60 ? 'rgba(245,158,11,.25)' : 'rgba(255,255,255,.07)'}` }}>

      {/* Zone vidéo — caméra principale seule, ou côte à côte avec la caméra
          secondaire (smartphone) quand elle est connectée (retour utilisateur
          du 03/09 : "je ne veux pas que l'écran soit incrusté comme ça [en
          PiP], je veux que ce soit exactement côte à côte", avec le clic pour
          zoomer conservé sur le second volet). Les deux volets partagent la
          même case aspect-ratio 16/9 (chacun ~8:9) plutôt que d'agrandir la
          carte — garde une grille de hauteur homogène entre étudiants avec et
          sans caméra secondaire. */}
      <div style={{ aspectRatio: '16/9', background: '#000', position: 'relative', overflow: 'hidden', display: phoneLive ? 'flex' : 'block' }}>
        <div style={{ position: phoneLive ? 'relative' : 'absolute', inset: phoneLive ? undefined : 0, flex: phoneLive ? 1 : undefined, minWidth: 0, height: '100%' }}>
          <div id={`ph-${s.livekit_identity}`}
            style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
            <i className="fas fa-video-slash" style={{ fontSize: 29, color: 'rgba(255,255,255,.18)' }} />
            <span id={`phtxt-${s.livekit_identity}`} style={{ fontSize:12, color: 'rgba(255,255,255,.3)', textAlign: 'center', padding: '0 10px' }}>Image en cours de chargement…</span>
          </div>
          <video id={`video-${s.livekit_identity}`} autoPlay playsInline
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', display: 'none' }} />
        </div>

        {/* Caméra secondaire (smartphone) — volet à part entière, pas une
            miniature incrustée. <button> plutôt que <div onClick> :
            sémantique clic/tactile native, plus fiable que la gestion
            manuelle d'événements sur certains navigateurs mobiles (le
            surveillant peut consulter depuis une tablette). */}
        {phoneLive && (
          <button type="button" title="Cliquer pour agrandir la caméra secondaire" onClick={e => { e.stopPropagation(); onZoomPhone() }}
            style={{ position: 'relative', flex: 1, minWidth: 0, height: '100%', borderRadius: 0, overflow: 'hidden', border: 'none', borderLeft: '1.5px solid rgba(255,255,255,.15)', zIndex: 5, background: '#000', cursor: 'pointer', padding: 0, margin: 0, display: 'block' }}>
            <video id={`video-${s.livekit_identity}-phone`} autoPlay playsInline muted
              style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none' }} />
            <i className="fas fa-mobile-screen" style={{ position: 'absolute', top: 6, left: 6, fontSize: 12, color: 'rgba(255,255,255,.7)', pointerEvents: 'none' }} />
            <i className="fas fa-magnifying-glass-plus" style={{ position: 'absolute', bottom: 6, right: 6, fontSize: 13, color: 'rgba(255,255,255,.9)', pointerEvents: 'none' }} />
          </button>
        )}

        {/* Alerte en direct (bruit/parole, changement de focus, plusieurs
            écrans…) — badge transitoire (~7s) reçu en temps réel via le
            canal de données LiveKit, distinct du badge de risque permanent
            en haut de la tuile. Reste aussi consultable après coup, en
            détail, dans "Logs" (preuve enregistrée côté serveur). Positionné
            sur la case entière (les deux volets), pas seulement la caméra
            principale — position:absolute l'ignore superbement du display:flex
            ci-dessus, se place bien par rapport à ce conteneur. */}
        {liveAlert && (() => {
          const meta = EVENT_ICON_MAP[liveAlert.eventType] || { icon: 'circle-exclamation', color: '#f59e0b' }
          return (
            <div title={liveAlert.message}
              style={{ position: 'absolute', bottom: 6, left: 6, right: 6, zIndex: 4, display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px', borderRadius: 8, background: 'rgba(15,23,42,.9)', border: `1px solid ${meta.color}`, boxShadow: '0 2px 10px rgba(0,0,0,.5)', animation: 'liveAlertIn .2s ease-out' }}>
              <i className={`fas fa-${meta.icon}`} style={{ color: meta.color, fontSize: 12, flexShrink: 0 }} />
              <span style={{ fontSize: 11.5, fontWeight: 600, color: 'white', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: 1 }}>
                {EVENT_LABEL_MAP[liveAlert.eventType] || liveAlert.message}
              </span>
              {liveAlert.eventType === 'identity_mismatch_sustained' && (
                <button onClick={onIdentityVerify} title="Vérifier l'identité"
                  style={{ flexShrink: 0, background: '#ef4444', color: 'white', border: 'none', borderRadius: 5, padding: '3px 8px', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>
                  <i className="fas fa-user-shield" /> Vérifier
                </button>
              )}
            </div>
          )
        })()}

        {/* Overlay exclu */}
        {isBanned && (
          <div style={{ position: 'absolute', inset: 0, background: 'rgba(239,68,68,.55)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6, color: 'white', fontWeight: 700, zIndex: 2 }}>
            <i className="fas fa-ban" style={{ fontSize: 24 }} />EXCLU
            {s.ban_reason && <span style={{ fontSize:12, fontWeight: 400, textAlign: 'center', maxWidth: 140 }}>{s.ban_reason}</span>}
          </div>
        )}

        {/* Overlay soumis */}
        {isSubmitted && (
          <div style={{ position: 'absolute', inset: 0, background: 'rgba(15,23,42,.82)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6, zIndex: 2 }}>
            <i className="fas fa-check-circle" style={{ fontSize: 33, color: '#10b981' }} />
            <span style={{ fontSize:13, fontWeight: 700, color: '#10b981', letterSpacing: '.05em', textTransform: 'uppercase' }}>{statusLabel}</span>
            {s.submitted_at && <span style={{ fontSize:12, color: 'rgba(255,255,255,.4)' }}>{fmtTime(s.submitted_at)}</span>}
          </div>
        )}

        {/* Barre top : nom + risque */}
        <div style={{ position: 'absolute', top: 0, left: 0, right: 0, padding: '6px 8px', background: 'linear-gradient(to bottom,rgba(0,0,0,.7) 0%,transparent 100%)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', zIndex: 3 }}>
          <span style={{ fontSize:12, fontWeight: 700, color: 'white', background: 'rgba(0,0,0,.45)', padding: '2px 6px', borderRadius: 4 }}>
            {s.student_name.split(' ')[0]}
          </span>
          <span title={riskTitle(s)} style={{ fontSize:12, fontWeight: 700, background: RB[rc], color: RC[rc], padding: '2px 6px', borderRadius: 4 }}>
            {s.risk_score || 0}%
          </span>
        </div>

        {/* Badge REC */}
        {recActive && (
          <div style={{ position: 'absolute', bottom: 6, left: 6, background: 'rgba(239,68,68,.85)', color: 'white', fontSize:11, fontWeight: 700, padding: '2px 6px', borderRadius: 4, zIndex: 3, display: 'flex', alignItems: 'center', gap: 3 }}>
            <span style={{ width: 5, height: 5, borderRadius: '50%', background: 'white', display: 'inline-block', animation: 'pulse 1s infinite' }} /> REC
          </div>
        )}
      </div>

      {/* Info panneau */}
      <div style={{ padding: '10px 12px' }}>
        <div style={{ fontSize:15.5, fontWeight: 700, color: 'white', marginBottom: 1 }}>{s.student_name}</div>
        <div style={{ fontSize:12, color: 'rgba(255,255,255,.35)', marginBottom: 8 }}>{s.student_email}</div>

        {/* Statut */}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize:12, fontWeight: 600, padding: '3px 8px', borderRadius: 10, background: statusBg, color: statusColor, marginBottom: 8 }}>
          <span style={{ width: 5, height: 5, borderRadius: '50%', background: statusColor, display: 'inline-block' }} />{statusLabel}
        </div>

        {/* Metrics */}
        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 8 }}>
          {s.tab_switches > 0 && (
            <span style={{ display: 'flex', alignItems: 'center', gap: 3, padding: '2px 6px', background: s.tab_switches > 2 ? 'rgba(245,158,11,.15)' : 'rgba(255,255,255,.06)', color: s.tab_switches > 2 ? '#f59e0b' : 'rgba(255,255,255,.5)', borderRadius: 5, fontSize:12 }}>
              <i className="fas fa-exchange-alt" style={{ fontSize: 11 }} />{s.tab_switches} onglets
            </span>
          )}
          {s.warnings_count > 0 && (
            <span style={{ display: 'flex', alignItems: 'center', gap: 3, padding: '2px 6px', background: 'rgba(239,68,68,.12)', color: '#ef4444', borderRadius: 5, fontSize:12 }}>
              <i className="fas fa-exclamation-triangle" style={{ fontSize: 11 }} />{s.warnings_count} alertes
            </span>
          )}
          {s.no_face_count > 0 && (
            <span style={{ display: 'flex', alignItems: 'center', gap: 3, padding: '2px 6px', background: 'rgba(245,158,11,.12)', color: '#f59e0b', borderRadius: 5, fontSize:12 }}>
              <i className="fas fa-user-slash" style={{ fontSize: 11 }} />{s.no_face_count} hors champ
            </span>
          )}
        </div>

        {/* Barre de risque */}
        <div style={{ height: 4, background: 'rgba(255,255,255,.07)', borderRadius: 3, overflow: 'hidden', marginBottom: 10 }}>
          <div style={{ height: '100%', width: `${Math.min(s.risk_score, 100)}%`, background: RC[rc], borderRadius: 3, transition: 'width .5s' }} />
        </div>

        {/* Boutons d'action */}
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {!isBanned ? (
            <>
              <button className="card-act-btn" style={{ background: 'rgba(245,158,11,.15)', color: '#f59e0b', borderColor: 'rgba(245,158,11,.25)' }}
                onClick={() => onMsg('warning')} title="Avertir">
                <i className="fas fa-exclamation-triangle" />
              </button>
              <button className="card-act-btn" style={{ background: 'rgba(37,99,235,.15)', color: '#60a5fa', borderColor: 'rgba(37,99,235,.25)' }}
                onClick={() => onMsg('message')} title="Message">
                <i className="fas fa-comment" />
              </button>
              {isActive && (
                <button className="card-act-btn" style={{ background: 'rgba(239,68,68,.15)', color: '#f87171', borderColor: 'rgba(239,68,68,.25)' }}
                  onClick={onBan} title="Exclure">
                  <i className="fas fa-ban" />
                </button>
              )}
              <button className="card-act-btn" style={{ background: recActive ? 'rgba(239,68,68,.4)' : 'rgba(239,68,68,.12)', color: '#ef4444', borderColor: recActive ? '#ef4444' : 'rgba(239,68,68,.25)' }}
                onClick={onRec} title={recActive ? "Arrêter l'enregistrement" : 'Démarrer enregistrement'}>
                {recActive ? <><i className="fas fa-stop-circle" /> STOP</> : <><i className="fas fa-circle" /> REC</>}
              </button>
              {screenAvail && (
                <button className="card-act-btn" style={{ background: 'rgba(13,148,136,.15)', color: '#2dd4bf', borderColor: 'rgba(13,148,136,.25)' }}
                  onClick={onScreen} title="Voir l'écran partagé">
                  <i className="fas fa-desktop" />
                </button>
              )}
              <button className="card-act-btn" style={{ background: 'rgba(16,185,129,.12)', color: '#34d399', borderColor: 'rgba(16,185,129,.2)' }}
                onClick={onCall} title="Appel privé">
                <i className="fas fa-phone" />
              </button>
              <button className="card-act-btn" style={{ background: 'rgba(245,158,11,.12)', color: '#d97706', borderColor: 'rgba(245,158,11,.2)' }}
                onClick={onExtraTime} title="Temps supplémentaire">
                <i className="fas fa-clock" />
              </button>
              <button className="card-act-btn" style={{ background: 'rgba(168,162,158,.14)', color: '#d6d3d1', borderColor: 'rgba(168,162,158,.25)' }}
                onClick={onExitCode} title="Code de sortie d'urgence (application CEI Examen)">
                <i className="fas fa-key" />
              </button>
              {onWaivePhone && (
                <button className="card-act-btn" style={{ background: 'rgba(245,158,11,.14)', color: '#fbbf24', borderColor: 'rgba(245,158,11,.3)' }}
                  onClick={onWaivePhone} title="Caméra secondaire absente : dispenser cet étudiant (téléphone en panne)">
                  <i className="fas fa-mobile-screen" /><i className="fas fa-slash" style={{ marginLeft: -9, fontSize: 11 }} />
                </button>
              )}
              <button className="card-act-btn" style={{ background: 'rgba(13,148,136,.12)', color: '#2dd4bf', borderColor: 'rgba(13,148,136,.2)' }}
                onClick={onNote} title="Note de surveillance">
                <i className="fas fa-sticky-note" />
              </button>
            </>
          ) : (
            <span style={{ fontSize:12, color: '#fca5a5' }}>
              <i className="fas fa-ban" style={{ marginRight: 4 }} />{s.ban_reason || 'Exclu'}
            </span>
          )}
          <button className="card-act-btn" style={{ background: 'rgba(255,255,255,.07)', color: 'rgba(255,255,255,.55)', borderColor: 'rgba(255,255,255,.1)', marginLeft: 'auto' }}
            onClick={onLogs} title="Voir les logs">
            <i className="fas fa-list" />
          </button>
        </div>
      </div>
    </div>
  )
}
