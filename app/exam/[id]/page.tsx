'use client'

import { useEffect, useState, useRef, useCallback, useMemo } from 'react'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import api, { serverNow } from '@/lib/api'
import { getCeiClient, isCeiClient, proveCeiClient, onCeiClientEvent, versionLt, CLIENT_SCREEN_SHARE_MIN } from '@/lib/ceiClient'
import { totalAnswered, totalUnits } from '@/lib/answerUnits'
import { JOIN_JITTER_MS, retryDelayMs } from '@/lib/lkRetry'
import { MathText } from '@/components/shared/MathText'
import CodeAnswer from '@/components/exam/CodeAnswer'
import RichAnswer, { plainToHtml } from '@/components/exam/RichAnswer'
import { richKey, RichView } from '@/lib/richHtml'
import { bulletize, splitNumberUnit } from '@/lib/mathSegments'
import { studentShouldSubscribe, staffIdentities } from '@/lib/lkSubscriptions'
import { missingMedia, REQUEST_MEDIA_KIND } from '@/lib/mediaHealth'
import { ASSIST_PRESETS } from '@/components/shared/ClientAssistSettings'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { initProctoringVision, isProctoringVisionReady, analyzeFace, analyzeObjects, countPeople } from '@/lib/proctoring-vision'
import { initYoloDetector, isYoloReady, detectSuspectObjects, type YoloMatch } from '@/lib/yolo-detector'
import { visionPlan, type VisionPlan } from '@/lib/visionTier'
import Calculator from '@/components/exam/Calculator'
import Scratchpad, { clearScratchpad } from '@/components/exam/Scratchpad'
import SubjectEditor from '@/components/exam/SubjectEditor'
import BiometricCallModal from '@/components/exam/BiometricCallModal'
import { loadFaceApi, captureSingleDescriptor, warmupFaceApi } from '@/lib/faceCapture'
import { errMsg } from '@/lib/errors'
import { mediaHelp, screenHelp } from '@/lib/mediaHelp'
import { isStaleEndCall } from '@/lib/callEnd'
// Correctif montée en charge (29/08, audit) : import statique retiré —
// 'qrcode' n'est utilisé que dans openPhoneCameraModal() ci-dessous
// (fonctionnalité optionnelle, caméra secondaire par smartphone), pourtant
// téléchargée par CHAQUE étudiant composant un examen, même ceux qui
// n'ouvrent jamais cette fonctionnalité. Import dynamique au point d'usage.

/* ── Types ────────────────────────────────────────────────────────────────── */
interface ExamData {
  id: number; title: string; instructions?: string; duration_minutes: number
  start_time: string; end_time: string; subject_title?: string
  max_tab_switches?: number; enable_copy_paste?: boolean; enable_right_click?: boolean; enable_file_download?: boolean
  camera_required?: boolean; ban_on_devtools?: boolean; auto_correct?: boolean; enable_calculator?: boolean; enable_scratchpad?: boolean; enable_rich_answers?: boolean
  allow_secondary_camera?: boolean; run_environment_scan?: boolean; require_client?: boolean
  client_allowed_sites?: string[]; client_allowed_apps?: string[]; client_block_vm?: boolean
  questions_per_page?: number; randomize_questions?: boolean; time_per_question_seconds?: number | null
  status: string; questions?: Question[]
  subject_content?: { id: number; title: string; content: string } | string | null
  /** Aperçu enseignant : ce qu'il peut faire du sujet (modifier / valider l'affichage). */
  structure?: { groups: { label: string; title: string; statement_chars: number; questions: string[] }[]; issues: { level: string; message: string }[] } | null
  subject_edit?: { subject_id: number | null; can_edit: boolean; reason: string | null; validated_at: string | null; validated_by: string | null }
}
// Dates du serveur = UTC. Sans « Z » le navigateur les lirait comme l'heure LOCALE de
// l'appareil : décalage de plusieurs heures sur un appareil réglé sur un autre fuseau.
function parseUtc(d: string): number {
  return new Date(/Z$|[+-]\d{2}:?\d{2}$/.test(d) ? d : d + 'Z').getTime()
}

interface Question {
  id: number; content: string; question_type: string; choices?: string[]; points?: number
}
interface Attempt {
  id: number; status: string; started_at: string; extra_minutes?: number; pause_used?: boolean
  /** Temps écoulé depuis le début, calculé par le serveur (indépendant de l'heure de l'appareil). */
  elapsed_seconds?: number; server_now?: string
  /** Vrai quand la copie a déjà été affichée à l'étudiant (l'horloge de l'examen court alors depuis cet instant). */
  exam_seen?: boolean
  answers?: Record<string, string> | string
}
interface ParsedBlock {
  type: 'text' | 'section' | 'description' | 'qcm' | 'qcm_multi' | 'vf' | 'open' | 'subopen' | 'appariement' | 'code'
       | 'association' | 'tri' | 'ordre' | 'trous' | 'cloze' | 'zones' | 'court' | 'numerique' | 'calculee'
  content?: string; title?: string; num?: string; text?: string
  /** Types « grille » (association, tri, ordre, trous) : éléments à placer et propositions possibles. */
  items?: { text: string; letter?: string; gap?: number; kind?: string; options?: string[]; zone?: number }[]
  options?: { letter: string; text: string }[]
  vars_line?: string
  /** Réponse rédigée avec fichier joint (« Fichier : oui|obligatoire ») ; appariement aléatoire (« Tirage : N », appliqué par le serveur). */
  upload?: 'allowed' | 'required'
  draw?: number
  /** Mots croisés (type « cloze » à grille) : position de chaque mot, un mot = un champ. */
  grid?: { k: number; num: number; dir: 'H' | 'V'; row: number; col: number; len: number }[]
  extraLines?: string[]; choices?: { letter: string; text: string }[]
  pairs?: { left: string; right: string }[]
  media?: { type: 'image' | 'audio' | 'video'; filename: string }[]
  /** Titre et énoncé de la partie à laquelle appartient la question (« Partie A — … », « On utilise les variables… »). */
  context?: { title: string; text: string }
}
type Phase = 'loading' | 'instructions' | 'permissions' | 'env_scan' | 'exam' | 'submitted' | 'unsupported' | 'client_required'
interface PreviewResult {
  score: number; det_score: number; det_max: number; total_max: number; remaining_max: number
  breakdown: string[]; ai_feedback: string | null; ai_done: boolean; ai_error?: string
}

interface ServerPaginated {
  questions_per_page: number
  p1_blocks: ParsedBlock[]; p2_items: ParsedBlock[]
  p1_pages: ParsedBlock[][]; p2_pages: ParsedBlock[][]
}

/* Le partage d'écran complet (obligatoire pour composer) n'est pas disponible sur
   mobile : Android Chrome n'implémente pas getDisplayMedia, et iOS Safari ne peut
   pas fournir une capture "écran entier". Détection par capacité réelle plutôt que
   par user-agent — si un futur navigateur mobile ajoute le support, il sera
   automatiquement accepté. */
function isDeviceSupported(): boolean {
  if (typeof navigator === 'undefined') return true
  return !!(navigator.mediaDevices && typeof (navigator.mediaDevices as any).getDisplayMedia === 'function')
}

/* Correctif montée en charge (31/08, retour utilisateur sur l'ajout de
   YOLO) : YOLO26n (~17 Mo, modèle+moteur WASM) est un RENFORT, pas
   essentiel — EfficientDet-Lite2 (déjà chargé, bien plus léger) continue
   seul de couvrir la détection d'objets si YOLO ne charge jamais (voir
   isYoloReady() dans lib/yolo-detector.ts). Sur une connexion déjà
   identifiée comme faible, ne pas tenter le téléchargement du tout : même
   principe déjà appliqué ailleurs dans ce fichier (voir le useEffect de
   dégradation réseau continue plus bas) — la capacité de l'étudiant à
   charger l'examen et sauvegarder ses réponses prime toujours sur la
   fidélité de la surveillance. Mêmes seuils que le reste du fichier. */
function isConnectionPoor(): boolean {
  const conn = (typeof navigator !== 'undefined' ? (navigator as any).connection : null)
  if (!conn) return false // API absente (Firefox/Safari) — pas de signal, on tente quand même
  return conn.downlink < 0.5 || ['slow-2g','2g'].includes(conn.effectiveType) || !!conn.saveData
}

/* Étale dans le temps le démarrage du téléchargement de YOLO plutôt que de
   le déclencher au même instant pour tous — un examen programmé à heure
   fixe fait typiquement démarrer de nombreux étudiants dans la même
   poignée de secondes, et sans cet étalement chacun réclamerait ~17,5 Mo
   au serveur au même moment (voir aussi le cache 7 jours ajouté dans
   next.config.ts, qui élimine ce coût pour les visites suivantes mais pas
   la toute première). Fenêtre courte (0-4s) : le modèle n'est de toute
   façon nécessaire qu'au mieux quelques dizaines de secondes plus tard
   (fin du scan environnement / première alerte EfficientDet en cours
   d'examen), un tel délai est totalement imperceptible pour l'étudiant. */
function yoloLoadJitterMs(): number {
  return Math.floor(Math.random() * 4000)
}
type PermStatus = 'pending' | 'loading' | 'ok' | 'error'

const pCol = (s:PermStatus)=>s==='ok'?'#10b981':s==='error'?'#ef4444':'#94a3b8'
const pBorder = (s:PermStatus)=>s==='ok'?'#10b981':s==='error'?'#ef4444':'#334155'

function PermItem({icon,label,desc,status}:{icon:string;label:string;desc:string;status:PermStatus}){
  return(
    <div style={{display:'flex',alignItems:'center',gap:14,background:'#0f172a',border:`1px solid ${pBorder(status)}`,borderRadius:12,padding:'14px 16px'}}>
      <div style={{width:40,height:40,minWidth:40,borderRadius:10,background:status==='ok'?'rgba(16,185,129,.15)':status==='error'?'rgba(239,68,68,.15)':'#1e293b',display:'flex',alignItems:'center',justifyContent:'center'}}>
        <i className={`fas ${icon}`} style={{color:pCol(status),fontSize:22}}/>
      </div>
      <div style={{flex:1}}><div style={{fontSize:17,fontWeight:700,color:'white',marginBottom:3}}>{label}</div><div style={{fontSize:14.5,color:status==='loading'?'#94a3b8':pCol(status)}}>{status==='loading'?'Demande en cours…':desc}</div></div>
      <div style={{width:24,height:24,minWidth:24,borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',fontSize:13,background:status==='ok'?'#10b981':status==='error'?'#ef4444':'#334155',color:'white'}}>
        {status==='ok'&&<i className="fas fa-check"/>}{status==='error'&&<i className="fas fa-times"/>}
        {status==='loading'&&<i className="fas fa-spinner fa-spin" style={{fontSize:11}}/>}{status==='pending'&&<i className="fas fa-clock" style={{fontSize:11}}/>}
      </div>
    </div>
  )
}

declare global { interface Window { LivekitClient: any } }

/* Seuils de luminosité (0-255) en deçà/au-delà desquels la détection faciale
   n'est plus fiable — mêmes bornes utilisées pour l'avertissement étudiant et
   pour disculper une absence de visage détectée par l'IA (voir faceDetectionTick). */
// Retour de la responsable de formation (05/11/2026, après le devoir du 03/11) : les alertes de détection affichées
// directement à l'étudiant perturbent la composition. Elles restent journalisées et transmises en direct au surveillant /
// superviseur (logActivity / logProctoring / alerte LiveKit) ; seuls l'affichage côté étudiant est coupé. Remettre à true
// pour les réafficher. Ne concerne NI les messages/avertissements envoyés par un enseignant ou un surveillant, NI les avis
// techniques utiles à l'étudiant (temps restant, connexion, sauvegarde, caméra/partage d'écran perdus).
const SHOW_DETECTION_ALERTS_TO_STUDENT = false
// Panneau « Structure du sujet » de l'aperçu (parties, énoncés, questions + alertes) : prêt mais NON affiché aux enseignants tant que le
// lecteur de sujets n'est pas consolidé (décision du 13/11/2026). Passer à true pour l'activer ; les données arrivent déjà de l'API.
const SHOW_SUBJECT_STRUCTURE_PANEL = false
// Seuil de « faible luminosité » relevé 40 → 55 : une absence de visage dans une image sombre est classée « éclairage
// faible » (poids de risque 0, non pénalisant) plutôt que « visage non détecté ».
const BRIGHTNESS_LOW = 55, BRIGHTNESS_HIGH = 235
// En dessous de cette luminosité, une absence de visage est revérifiée sur une image éclaircie avant d'être comptée.
const LIGHT_RETRY_BELOW = 90

/* Luminosité moyenne (0-255) d'une frame vidéo, échantillonnée 1 pixel sur 10
   (suffisant pour une moyenne stable à faible coût sur une capture 320x240). */
function sampleBrightness(vid: HTMLVideoElement): number | null {
  try {
    const c = document.createElement('canvas'); c.width = 320; c.height = 240
    const ctx = c.getContext('2d'); if (!ctx) return null
    ctx.drawImage(vid, 0, 0, 320, 240)
    const { data } = ctx.getImageData(0, 0, 320, 240)
    let sum = 0, count = 0
    for (let i = 0; i < data.length; i += 40) { sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]; count++ }
    return count ? Math.round(sum / count) : null
  } catch { return null }
}

/* Couleur neutre unique pour toute réponse sélectionnée (QCM/QCU/VF) — évite toute
   association implicite type "vert=bonne réponse / rouge=mauvaise" pendant que
   l'étudiant compose, qui n'a rien à voir avec la justesse réelle de son choix. */
const SELECTED_COLOR = '#2563eb'

/* ── Fisher-Yates shuffle ─────────────────────────────────────────────────── */
function fisherYates<T>(arr: T[]): T[] {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

/* ── Pagination façon Moodle : groupe N questions par page, en gardant les
   en-têtes de section attachés à la page de la question qui les suit ──────── */
function paginateBlocks(blocks: ParsedBlock[], perPage: number): ParsedBlock[][] {
  if (blocks.length === 0) return []
  if (!isFinite(perPage) || perPage <= 0) return [blocks]
  const pages: ParsedBlock[][] = []
  let current: ParsedBlock[] = []
  let qCount = 0
  for (const b of blocks) {
    const isQuestion = b.type !== 'section' && b.type !== 'text' && b.type !== 'description'
    // Saut de page forcé à chaque section, façon Moodle (quiz_repaginate_questions
    // force un saut à chaque firstslot de section même si le quota n'est pas atteint)
    if (b.type === 'section' && current.length) { pages.push(current); current = []; qCount = 0 }
    else if (isQuestion && qCount === perPage) { pages.push(current); current = []; qCount = 0 }
    current.push(b)
    if (isQuestion) qCount++
  }
  if (current.length) pages.push(current)
  return pages
}

/* Groupes de types : p1 = notés automatiquement (Partie 1), p2 = rédaction (Partie 2). Les types ajoutés pour
   couvrir ceux de Moodle (association, tri, ordre, trous, réponse courte, numérique) sont notés automatiquement. */
const GRID_TYPES = ['association', 'tri', 'ordre', 'trous', 'cloze', 'zones']
const P1_TYPES = ['qcm', 'qcm_multi', 'vf', 'appariement', ...GRID_TYPES, 'court', 'numerique', 'calculee']
const P2_TYPES = ['section', 'description', 'open', 'subopen', 'code']
const isGridType = (t: string) => GRID_TYPES.includes(t)
/** Réponse complète (tous les éléments renseignés) / au moins une réponse, pour n'importe quel type. */
function answeredAll(b: ParsedBlock, a: Record<string, string>): boolean {
  if (b.type === 'appariement') return b.pairs?.every((_, i) => (a[`pq_${b.num}_${i}`] ?? '').trim() !== '') ?? false
  if (isGridType(b.type)) return (b.items?.length ?? 0) > 0 && b.items!.every((_, i) => (a[`pq_${b.num}_${i}`] ?? '').trim() !== '')
  return (a[`pq_${b.num}`] ?? '').trim() !== ''
}
function answeredAny(b: ParsedBlock, a: Record<string, string>): boolean {
  if (b.type === 'appariement') return b.pairs?.some((_, i) => (a[`pq_${b.num}_${i}`] ?? '').trim() !== '') ?? false
  if (isGridType(b.type)) return b.items?.some((_, i) => (a[`pq_${b.num}_${i}`] ?? '').trim() !== '') ?? false
  return (a[`pq_${b.num}`] ?? '').trim() !== ''
}

/* ── Parser contenu brut (porté de l'ancienne plateforme) ─────────────────── */
/* Énoncé extrait d'un PDF : les retours à la ligne « durs » coupent les phrases en plein milieu.
   On recolle une ligne à la précédente tant que celle-ci ne se termine pas par une ponctuation
   de fin de phrase, et on garde un retour à la ligne avant une puce ou un tiret de liste. */
function joinWrappedLines(lines: string[]): string[] {
  const out: string[] = []
  for (const raw of lines) {
    const l = raw.trim(); if (!l) continue
    const prev = out[out.length - 1]
    const startsList = /^([-–—•*]|\d+[.)]\s|[a-z][.)]\s)/i.test(l)
    if (prev !== undefined && !startsList && !/[.:;?!»)]$/.test(prev)) out[out.length - 1] = prev + ' ' + l
    else out.push(l)
  }
  return out
}

/** Grille de mots croisés : chaque mot est un champ du texte à trous (réponse « pq_<n>_<champ> ») ; une case commune à deux mots
 *  met à jour les deux. L'étudiant tape dans la grille, la réponse est la même que s'il avait rempli chaque mot à part. */
function CrosswordGrid({ grid, items, answers, setAnswers, keyPrefix }: {
  grid: NonNullable<ParsedBlock['grid']>; items: NonNullable<ParsedBlock['items']>
  answers: Record<string, string>; setAnswers: React.Dispatch<React.SetStateAction<Record<string, string>>>; keyPrefix: string
}) {
  const [active, setActive] = useState<{ r: number; c: number; dir: 'H' | 'V' } | null>(null)
  const refs = useRef<Record<string, HTMLInputElement | null>>({})
  const rows = Math.max(...grid.map(w => w.row + (w.dir === 'V' ? w.len : 1)))
  const cols = Math.max(...grid.map(w => w.col + (w.dir === 'H' ? w.len : 1)))
  const cover: Record<string, { w: typeof grid[number]; pos: number; ak: string }[]> = {}
  const starts: Record<string, number> = {}
  grid.forEach(w => {
    const gi = items.findIndex(it => it.gap === w.k); if (gi < 0) return
    const ak = `${keyPrefix}_${gi}`
    starts[`${w.row},${w.col}`] = w.num
    for (let t = 0; t < w.len; t++) {
      const r = w.row + (w.dir === 'V' ? t : 0), c = w.col + (w.dir === 'H' ? t : 0)
      ;(cover[`${r},${c}`] ||= []).push({ w, pos: t, ak })
    }
  })
  const letterAt = (r: number, c: number) => {
    for (const x of cover[`${r},${c}`] || []) { const ch = (answers[x.ak] ?? '')[x.pos]; if (ch && ch !== ' ') return ch }
    return ''
  }
  const setLetter = (r: number, c: number, ch: string) => setAnswers(prev => {
    const next = { ...prev }
    for (const x of cover[`${r},${c}`] || []) {
      const arr = (next[x.ak] ?? '').padEnd(x.w.len, ' ').split('')
      arr[x.pos] = ch || ' '
      next[x.ak] = arr.join('').replace(/\s+$/, '')
    }
    return next
  })
  const focus = (r: number, c: number) => refs.current[`${r},${c}`]?.focus()
  const step = (r: number, c: number, dir: 'H' | 'V', d: number) => {
    const nr = r + (dir === 'V' ? d : 0), nc = c + (dir === 'H' ? d : 0)
    if (cover[`${nr},${nc}`]) { setActive({ r: nr, c: nc, dir }); focus(nr, nc) }
  }
  const dirsAt = (r: number, c: number) => Array.from(new Set((cover[`${r},${c}`] || []).map(x => x.w.dir)))
  const activeWord = active ? (cover[`${active.r},${active.c}`] || []).find(x => x.w.dir === active.dir)?.w : undefined
  const CELL = 38
  return (
    <div style={{ overflowX: 'auto', padding: '3px 3px 6px' }}>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, ${CELL}px)`, gridAutoRows: `${CELL}px`, gap: 0, width: cols * CELL, margin: '8px 0' }}>
        {Array.from({ length: rows * cols }, (_, idx) => {
          const r = Math.floor(idx / cols), c = idx % cols, k = `${r},${c}`
          if (!cover[k]) return <div key={k} />
          const inWord = !!activeWord && (cover[k] || []).some(x => x.w === activeWord)
          const isActive = active?.r === r && active?.c === c
          return (
            <div key={k} style={{ position: 'relative', width: CELL, height: CELL, boxSizing: 'border-box', border: '1.5px solid #64748b', marginLeft: -1.5, marginTop: -1.5, background: isActive ? '#bfdbfe' : inWord ? '#e0f2fe' : '#fff' }}>
              {starts[k] != null && <span style={{ position: 'absolute', top: 1, left: 3, fontSize: 11, color: '#1e40af', fontWeight: 700, pointerEvents: 'none' }}>{starts[k]}</span>}
              <input ref={el => { refs.current[k] = el }} value={letterAt(r, c)} maxLength={2} autoComplete="off" spellCheck={false} aria-label={`Case ${r + 1}-${c + 1}`}
                onFocus={() => { const ds = dirsAt(r, c); setActive(a => ({ r, c, dir: a && ds.includes(a.dir) ? a.dir : (ds[0] as 'H' | 'V') })) }}
                onClick={() => { const ds = dirsAt(r, c); if (ds.length > 1 && active?.r === r && active?.c === c) setActive({ r, c, dir: active.dir === 'H' ? 'V' : 'H' }) }}
                onChange={e => {
                  const ch = (e.target.value.match(/[A-Za-zÀ-ÿ]/g) || []).pop()?.toUpperCase() || ''
                  setLetter(r, c, ch)
                  if (ch) step(r, c, active?.dir ?? (dirsAt(r, c)[0] as 'H' | 'V'), 1)
                }}
                onKeyDown={e => {
                  const dir = active?.dir ?? (dirsAt(r, c)[0] as 'H' | 'V')
                  if (e.key === 'Backspace' && !letterAt(r, c)) { e.preventDefault(); step(r, c, dir, -1) }
                  else if (e.key === 'ArrowRight') { e.preventDefault(); step(r, c, 'H', 1) }
                  else if (e.key === 'ArrowLeft') { e.preventDefault(); step(r, c, 'H', -1) }
                  else if (e.key === 'ArrowDown') { e.preventDefault(); step(r, c, 'V', 1) }
                  else if (e.key === 'ArrowUp') { e.preventDefault(); step(r, c, 'V', -1) }
                }}
                style={{ width: '100%', height: '100%', border: 'none', background: 'transparent', textAlign: 'center', fontSize: 20, fontWeight: 700, textTransform: 'uppercase', color: '#0f172a', outline: 'none', padding: 0 }} />
            </div>
          )
        })}
      </div>
    </div>
  )
}

/* En-tête de DOCUMENT (université, master, session, durée, enseignant…) placé avant la question 1 : à montrer UNE fois (sur la première
   question), pas en haut de chaque page comme un énoncé de partie. Mêmes motifs que le lecteur du serveur (routes/exams.py,
   _looks_like_doc_header) : test_enonces.py vérifie qu'ils donnent le même résultat. */
const DOC_HEADER_CUES = [
  /universit|facult[ée]|institut|[ée]cole/i, /\b(?:master|licence|doctorat|l[1-3]|m[1-2])\b/i, /\bsession\b/i, /dur[ée]e/i,
  /\b(?:enseignant|professeur|pr|dr)\b\.?\s/i, /[ée]preuve|\bexamen\b|\bdevoir\b|contr[ôo]le|[ée]valuation|\bsujet\b/i,
  /semestre|ann[ée]e universitaire/i, /questions?\s+[àa]\s+choix/i, /\b(?:nom|pr[ée]nom|matricule)\s*:/i,
]
const STATEMENT_CUES = /(?:^|[^a-zà-ÿ])(?:on note|rappel|soit|soient|consid[ée]r|hypoth[èe]se|pr[ée]dicats?|d[ée]finitions?|[ée]nonc[ée])/i
// Énoncé limité à ses questions : « ÉNONCÉ : … (questions 5 à 7) » ne concerne que les questions 5 à 7 (miroir de _ctx_until, routes/exams.py).
const CTX_RANGE_RE = /\(\s*(?:[Qq]uestions?|Q)\s*\.?\s*(\d{1,3})\s*(?:à|a|au|jusqu'à|-|–|—|et)\s*(?:[Qq]uestions?|Q)?\s*\.?\s*(\d{1,3})\s*\)/
function ctxRangeEnd(lines: string[]): number | null {
  const m = CTX_RANGE_RE.exec(lines[0] || '')
  if (!m) return null
  const a = parseInt(m[1], 10), b = parseInt(m[2], 10)
  return b >= a ? b : null
}

// Logiciels interdits : l'application CEI Examen les arrête TOUTE SEULE (arrêt normal, puis aide installée sur le poste par un administrateur,
// « Préparation du poste » : aucune fenêtre d'autorisation, étudiant sans droits d'administrateur compris). Ce qui résiste malgré tout ne doit
// JAMAIS enfermer l'étudiant hors de son examen (incident IdeaShareService, 14/11/2026) : l'étudiant continue, le surveillant est alerté.
// Mettre à true pour refuser le démarrage / masquer la copie tant qu'un logiciel interdit reste ouvert.
const FORBIDDEN_BLOCKS_START = false
const FORBIDDEN_BLOCKS_EXAM = false

// Noms lisibles des logiciels interdits (le client donne le nom du processus : « teamviewer_service »).
const FORBIDDEN_LABELS: Record<string, string> = { teamviewer: 'TeamViewer', teamviewer_service: 'TeamViewer (service)', tv_w32: 'TeamViewer', tv_x64: 'TeamViewer', anydesk: 'AnyDesk', 'anydesk-service': 'AnyDesk (service)',
  rustdesk: 'RustDesk', ultraviewer: 'UltraViewer', snippingtool: 'Outil Capture d\'écran', screenclippinghost: 'Outil Capture d\'écran', screensketch: 'Capture d\'écran et croquis', snipandsketch: 'Capture d\'écran et croquis',
  obs: 'OBS', obs64: 'OBS', 'ms-teams': 'Microsoft Teams', teams: 'Microsoft Teams', zoom: 'Zoom', discord: 'Discord', skype: 'Skype', slack: 'Slack', whatsapp: 'WhatsApp', telegram: 'Telegram', signal: 'Signal', webex: 'Webex',
  virtualbox: 'VirtualBox', virtualboxvm: 'VirtualBox', vmware: 'VMware', sharex: 'ShareX', bandicam: 'Bandicam', camtasia: 'Camtasia' }
function prettyForbidden(n: string): string { return FORBIDDEN_LABELS[String(n).toLowerCase()] || String(n) }

function looksLikeDocHeader(lines: string[]): boolean {
  const t = lines.join('\n')
  return !STATEMENT_CUES.test(t) && DOC_HEADER_CUES.filter(c => c.test(t)).length >= 2
}

function parseExamBlocks(raw: string): ParsedBlock[] {
  const VF_RE = /\bvrai\s*[\/|ou]\s*faux\b|\bV\s*[\/|]\s*F\b/i
  const strip = (s: string) => s.trim().replace(/^[*_]{1,2}\s*/,'').replace(/\s*[*_]{1,2}$/,'').trim()
  const Q_RE  = /^(?:(?:Question|Q)\.?\s+)?(\d{1,2})(?!\s*\.\s*\d)(?:\s*[.:)–—-]|\.\s+|\s{2,}|\s+(?=\[(?:QCM_MULTI|QCM|VF|OUVERT|SUBOPEN|APPARIEMENT|CODE|ASSOCIATION|TRI|ORDRE|TROUS|CLOZE|ZONES|COURT|NUMERIQUE|CALCULEE)\]))\s*(.+)/i  // « Question 1 [QCM] » accepté
  const TYPE_MARKER = /\[(QCM_MULTI|QCM|VF|OUVERT|SUBOPEN|APPARIEMENT|CODE|ASSOCIATION|TRI|ORDRE|TROUS|CLOZE|ZONES|COURT|NUMERIQUE|CALCULEE|OUVERT[ES]*)\]/i
  // Marqueur de niveau de difficulté par question (ex: [Facile]/[Moyen]/[Difficile]) —
  // visible pour l'enseignant dans l'aperçu brut avant publication, mais jamais
  // affiché à l'étudiant pendant l'examen, au même titre que TYPE_MARKER.
  const DIFF_MARKER = /\[(Facile|Moyen|Difficile)\]/i
  const isQ  = (l: string) => Q_RE.test(strip(l))
  const getQ = (l: string) => {
    const m = strip(l).match(Q_RE); if (!m) return null
    const marker = strip(l).match(TYPE_MARKER)
    return { num: m[1], text: strip(m[2]).replace(TYPE_MARKER,'').replace(DIFF_MARKER,'').replace(/\s*\.{10,}\s*/g,' ').replace(/\s{2,}/g,' ').trim(), markerType: marker ? marker[1].toUpperCase() : null }
  }
  const C_RE = /^(?:\(?([A-Fa-f])\)?)\s*[.):\s-]\s+(.+)/
  const isC  = (l: string) => C_RE.test(strip(l)) && strip(l).length > 3
  const getC = (l: string) => { const m = strip(l).match(C_RE); return m ? { letter: m[1].toUpperCase(), text: strip(m[2]) } : null }
  const C_WIDE = /^(?:\(?([A-La-l])\)?)\s*[.):\s-]\s+(.+)/
  const ITEM_RE = /^\s*[-•*▪]\s+(.+)$/
  const CATS_RE = /^\s*Cat[ée]gories?\s*:\s*(.+)$/i
  const GAP_RE = /\{(\d{1,2})\}/g
  const DESC_RE = /^\s*\[DESCRIPTION\]\s*(.*)$/i
  const GRID = ['ASSOCIATION', 'TRI', 'ORDRE', 'TROUS', 'CLOZE', 'ZONES']
  const LABELS_RE = /^\s*[ÉE]tiquettes?\s*:\s*(.+)$/i
  const VARS_RE = /^\s*Variables?\s*:\s*(.+)$/i
  const CLOZE_ITEM_RE = /^\s*(\d{1,2})\s+(COURT|NUM|CHOIX)\b(?:\s*:\s*(.+))?$/i
  const PAIR_RE = /^(?:\(?([A-Fa-f])\)?)\s*[.):\s-]\s+(.+?)\s*(?:→|->)\s*(.+)/
  const getPair = (l: string) => { const m = strip(l).match(PAIR_RE); return m ? { left: strip(m[2]), right: strip(m[3]) } : null }
  const isSep  = (l: string) => !l.trim() || /^[-=*─═▬]{3,}$/.test(l.trim())
  // Accepte "Partie 3", "Partie III" ET "Partie — Appariement (5 pts)" /
  // "Partie : QCM" — un en-tête de section n'est pas toujours suivi d'un
  // numéro, parfois d'un simple séparateur puis d'un libellé. Sans ce cas,
  // la ligne se collait aux lignes annexes de la question précédente
  // (garbled overlap constaté : "Vrai / Faux" + "Partie — Appariement…"
  // affichés l'un sur l'autre dans le même bloc de question).
  // « Partie A », « Partie B — … » : lettre MAJUSCULE seule (jamais « Partie de … »)
  const isSect = (l: string) => (/^(?:Partie|Section|Exercice|Part)\s+(?:[IVX]+\b|\d+\b|[-–—:])/i.test(strip(l)) || /^(?:Partie|Section|Exercice|Part)\s+[A-Z]\b(?![’'a-zà-ÿ])/.test(strip(l))) && !isQ(l)
  // Lignes qui ne sont jamais un énoncé : en-tête de fichier, médias, marqueurs seuls
  const isNoise = (l: string) => { const t = l.trim(); return !t || /^[-=*─═▬]{3,}$/.test(t) || /^\[(IMAGE|AUDIO|VIDEO):.+\]$/i.test(t) || /^---.*---$/.test(t) || /^\[[A-Za-zÉé_ ]+\]$/.test(t) }
  const INSTR_RE = /^(?:Défini[rz]|Expliqu[eé][rz]?|Décri[vz]|Analys[eé][rz]?|Calcul[eé][rz]?|Rédig[eé][rz]?|Démontr[eé][rz]?|Comment[eé][rz]?|Identifi[eé][rz]?|Justifi[eé][rz]?|Compar[eé][rz]?|Présent[eé][rz]?|Discut[eé][rz]?|Montr[eé][rz]?|Propos[eé][rz]?|Cit[eé][rz]?|Donner?)/i

  const lines = raw.split('\n')
  const blocks: ParsedBlock[] = []
  let i = 0
  const preamble: string[] = []
  while (i < lines.length && !isQ(lines[i])) { preamble.push(lines[i]); i++ }
  if (preamble.join('').trim()) blocks.push({ type: 'text', content: preamble.join('\n') })
  // Énoncé d'une partie : rattaché à chaque question de la partie (champ `context`), comme le lecteur du serveur.
  let ctxTitle = '', ctxText: string[] = [], pending: string[] = []
  let ctxUntil: number | null = null          // dernier numéro de question auquel l'énoncé courant s'applique (« (questions 5 à 7) »), comme le serveur
  let headerOnce = false                      // le paragraphe avant la question 1 est un en-tête de document : une seule question le reçoit
  const lastSectIdx = (() => { let k = -1; preamble.forEach((l, j) => { if (isSect(l)) k = j }); return k })()
  if (lastSectIdx >= 0) {
    ctxTitle = strip(preamble[lastSectIdx])
    pending = preamble.slice(lastSectIdx + 1).filter(l => !isNoise(l)).map(l => l.replace(/\s+$/, ''))
  } else {
    let para: string[] = [], lastPara: string[] = []
    for (const l of preamble) { if (l.trim()) para.push(l.replace(/\s+$/, '')); else if (para.length) { lastPara = para; para = [] } }
    para = (para.length ? para : lastPara).filter(l => !isNoise(l))
    if (para.join(' ').length >= 40) { pending = para; headerOnce = looksLikeDocHeader(para) }
  }

  while (i < lines.length) {
    const dm = lines[i].match(DESC_RE)
    if (dm) {
      const body: string[] = []; i++
      while (i < lines.length && !isQ(lines[i]) && !isSect(lines[i]) && !DESC_RE.test(lines[i])) { body.push(lines[i].replace(/\s+$/,'')); i++ }
      blocks.push({ type: 'description', title: dm[1].trim(), text: body.join('\n').trim() })
      continue
    }
    if (isSect(lines[i])) { blocks.push({ type: 'section', title: strip(lines[i]) }); ctxTitle = strip(lines[i]); ctxText = []; pending = []; headerOnce = false; i++; continue }
    if (isSep(lines[i]) && !isQ(lines[i])) { i++; continue }
    if (!isQ(lines[i])) { if (!isNoise(lines[i])) { pending.push(lines[i].replace(/\s+$/, '')); headerOnce = false } i++; continue }
    const q = getQ(lines[i]); if (!q) { i++; continue }
    const isPairMode = q.markerType === 'APPARIEMENT'
    const isGrid = !!q.markerType && GRID.includes(q.markerType)
    const isTextQ = q.markerType === 'COURT' || q.markerType === 'NUMERIQUE' || q.markerType === 'CALCULEE'
    let varsLine = ''
    i++
    const extraLines: string[] = []; const choices: { letter: string; text: string }[] = []
    const pairs: { left: string; right: string }[] = []
    const gItems: string[] = []; let gCats: string[] = []; let gGrid: ParsedBlock['grid']
    let uploadMode: ParsedBlock['upload']; let drawN: number | undefined
    while (i < lines.length) {
      // Une ligne vide ne termine la question qu'APRÈS au moins 2 propositions/paires — comme le lecteur du serveur. Les éléments d'une association
      // (« - Entonnoir ») sont souvent suivis d'une ligne vide PUIS des définitions « A. … » : les compter ici faisait de ces définitions un faux
      // « énoncé » affiché au-dessus des questions suivantes (sujet 142, divergence trouvée sur le corpus réel le 13/11/2026).
      if (isSep(lines[i])) { i++; if (choices.length >= 2 || pairs.length >= 2) break; continue }
      if (isSect(lines[i]) && !isQ(lines[i])) break
      { const um = strip(lines[i]).match(/^\s*(?:Fichier|Pi[èe]ce\s+jointe|D[ée]p[ôo]t)\s*:\s*(oui|obligatoire|facultatif|autoris[ée])\s*$/i); if (um) { uploadMode = um[1].toLowerCase() === 'obligatoire' ? 'required' : 'allowed'; i++; continue } }
      { const tm = q.markerType === 'APPARIEMENT' ? strip(lines[i]).match(/^\s*Tirage\s*:\s*(\d{1,2})\b/i) : null; if (tm) { drawN = parseInt(tm[1], 10); i++; continue } }
      if (isQ(lines[i]) && !isC(lines[i])) break
      if (DESC_RE.test(lines[i])) break
      if (isTextQ) {
        const vm = q.markerType === 'CALCULEE' ? strip(lines[i]).match(VARS_RE) : null
        if (vm) varsLine = vm[1].trim(); else extraLines.push(lines[i])
        i++; continue
      }
      if (isGrid) {
        const gm = q.markerType === 'CLOZE' ? strip(lines[i]).match(/^\s*Grille\s*:\s*(.+)$/i) : null
        if (gm) { gGrid = gm[1].split(/\s*;\s*/).map(p => p.trim().match(/^(\d{1,2}):(\d{1,2}):([HV]):(\d{1,2}):(\d{1,2}):(\d{1,2})$/i)).filter((m): m is RegExpMatchArray => !!m).map(m => ({ k: +m[1], num: +m[2], dir: m[3].toUpperCase() as 'H' | 'V', row: +m[4], col: +m[5], len: +m[6] })); i++; continue }
        const cm = strip(lines[i]).match(CATS_RE)
        if (cm) { gCats = cm[1].split('|').map(c => c.trim()).filter(Boolean); i++; continue }
        const lm = q.markerType === 'ZONES' ? strip(lines[i]).match(LABELS_RE) : null
        if (lm) { lm[1].split('|').map(t => t.trim()).filter(Boolean).forEach(t => gItems.push(t)); i++; continue }
        const im = strip(lines[i]).match(ITEM_RE)
        if (im && q.markerType !== 'ORDRE') { gItems.push(im[1].trim()); i++; continue }
        if (q.markerType === 'CLOZE' && !gItems.length && !gGrid && !choices.length && !C_RE.test(strip(lines[i]))) {
          // Titre complet (« Titre court (2 pts) ») : le texte à trous qui suit est le corps de la question, pas la suite du titre
          if (/\(\s*\d+(?:[.,]\d+)?\s*pts?\s*\)\s*$/i.test(q.text)) { extraLines.push(lines[i]); i++; continue }
          // Suite du texte à trous coupée par un retour à la ligne : elle n'est pas une proposition
          q.text = (q.text + ' ' + strip(lines[i])).trim(); i++; continue
        }
        const wm = strip(lines[i]).match(C_WIDE)
        if (wm) { choices.push({ letter: wm[1].toUpperCase(), text: strip(wm[2]) }); i++; continue }
        if (choices.length) choices[choices.length - 1].text = (choices[choices.length - 1].text + ' ' + lines[i].trim()).trim()
        else extraLines.push(lines[i])
        i++; continue
      }
      if (isPairMode) {
        const p = getPair(lines[i])
        if (p) { pairs.push(p); i++ }
        else if (pairs.length === 0) { extraLines.push(lines[i]); i++ }
        else break
        continue
      }
      let c = getC(lines[i])
      if (!c && choices.length) {
        // Plus de six propositions : « G. … » après « F. … » est la proposition suivante, pas la suite du texte de F
        const wm2 = strip(lines[i]).match(C_WIDE)
        if (wm2 && wm2[1].toUpperCase() === String.fromCharCode(choices[choices.length - 1].letter.charCodeAt(0) + 1)) c = { letter: wm2[1].toUpperCase(), text: strip(wm2[2]) }
      }
      if (c) { choices.push(c); i++ }
      else if (choices.length === 0) { extraLines.push(lines[i]); i++ }
      else { choices[choices.length - 1].text = (choices[choices.length - 1].text + ' ' + lines[i].trim()).trim(); i++ }  // suite d'une proposition coupée (PDF)
    }
    let type: ParsedBlock['type']
    if (q.markerType) {
      if (q.markerType === 'QCM') type = 'qcm'
      else if (q.markerType === 'QCM_MULTI') type = 'qcm_multi'
      else if (q.markerType === 'VF') type = 'vf'
      else if (q.markerType === 'SUBOPEN') type = 'subopen'
      else if (q.markerType === 'APPARIEMENT') type = 'appariement'
      else if (q.markerType === 'CODE') type = 'code'
      else if (q.markerType === 'ASSOCIATION') type = 'association'
      else if (q.markerType === 'TRI') type = 'tri'
      else if (q.markerType === 'ORDRE') type = 'ordre'
      else if (q.markerType === 'TROUS') type = 'trous'
      else if (q.markerType === 'CLOZE') type = 'cloze'
      else if (q.markerType === 'ZONES') type = 'zones'
      else if (q.markerType === 'CALCULEE') type = 'calculee'
      else if (q.markerType === 'COURT') type = 'court'
      else if (q.markerType === 'NUMERIQUE') type = 'numerique'
      else type = 'open'
    } else {
      const hasPtsChoices = choices.some(c => /\(\s*\d+\s*pts?\s*\)/i.test(c.text))
      const hasInstrVerbs = choices.some(c => INSTR_RE.test(c.text))
      if ((hasPtsChoices || hasInstrVerbs) && choices.length >= 1) type = 'subopen'
      else if (choices.length >= 2) type = 'qcm'
      else if (VF_RE.test(q.text) || VF_RE.test(extraLines.join(' '))) type = 'vf'
      else type = 'open'
    }
    // Extraire les marqueurs [IMAGE:fichier]/[AUDIO:fichier]/[VIDEO:fichier] des
    // lignes annexes (Notes points 2/15, vidéo Retour #7) — ne pas les afficher
    // comme texte brut
    const MEDIA_RE = /^\[(IMAGE|AUDIO|VIDEO):(.+)\]$/i
    const media: { type: 'image' | 'audio' | 'video'; filename: string }[] = []
    const cleanExtraLines = extraLines.filter(l => {
      const m = strip(l).match(MEDIA_RE)
      if (m) { media.push({ type: m[1].toLowerCase() as 'image' | 'audio' | 'video', filename: m[2].trim() }); return false }
      return true
    })
    const blk: ParsedBlock = { type, num: q.num, text: q.text, extraLines: cleanExtraLines, choices, pairs: pairs.length ? pairs : undefined, media: media.length ? media : undefined }
    if (uploadMode && (type === 'open' || type === 'subopen' || type === 'code')) blk.upload = uploadMode
    if (drawN) blk.draw = drawN
    if (varsLine) blk.vars_line = varsLine
    if (isGrid) {
      if (q.markerType === 'ORDRE') {
        blk.items = choices.map(c => ({ text: c.text, letter: c.letter }))
        blk.options = choices.map((_, k) => ({ letter: String(k + 1), text: String(k + 1) }))
      } else if (q.markerType === 'TROUS') {
        const gaps = Array.from(new Set(Array.from([q.text, ...cleanExtraLines].join(' ').matchAll(GAP_RE)).map(m => parseInt(m[1], 10)))).sort((a, b) => a - b)
        blk.items = gaps.map(g => ({ text: 'Trou ' + g, gap: g }))
        blk.options = choices.map(c => ({ letter: c.letter, text: c.text }))
      } else if (q.markerType === 'CLOZE') {
        blk.items = gItems.map(t => { const m = t.match(CLOZE_ITEM_RE); if (!m) return null
          const kind = m[2].toLowerCase(); return { text: 'Champ ' + m[1], gap: parseInt(m[1], 10), kind, options: kind === 'choix' ? (m[3] || '').split('|').map(o => o.trim()).filter(Boolean) : [] } })
          .filter((x): x is NonNullable<typeof x> => !!x)
        blk.options = []
        if (gGrid && gGrid.length) blk.grid = gGrid
      } else if (q.markerType === 'ZONES') {
        blk.items = gItems.map((t, k) => ({ text: t, zone: k + 1 }))
        blk.options = []
      } else if (q.markerType === 'TRI') {
        blk.items = gItems.map(t => ({ text: t }))
        blk.options = gCats.map((t, k) => ({ letter: String.fromCharCode(65 + k), text: t }))
      } else {
        blk.items = gItems.map(t => ({ text: t }))
        blk.options = choices.map(c => ({ letter: c.letter, text: c.text }))
      }
      blk.choices = []
    }
    let once = false
    if (pending.length) { ctxText = pending; pending = []; once = headerOnce; headerOnce = false; ctxUntil = ctxRangeEnd(ctxText) }
    else if (ctxUntil !== null && /^\d{1,3}$/.test(String(blk.num)) && parseInt(String(blk.num), 10) > ctxUntil) { ctxText = []; ctxUntil = null }   // dernière question concernée passée
    if (ctxTitle || ctxText.length) blk.context = { title: ctxTitle, text: ctxText.join('\n').trim() }
    if (once) ctxText = []                      // en-tête de document : montré sur cette question seulement
    blocks.push(blk)
  }
  return blocks
}

/* ══════════════════════════════════════════════════════════════════════════ */
export default function ExamPage() {
  const { id }   = useParams<{ id: string }>()
  const router   = useRouter()
  const { user } = useAuth()
  // Fenêtre d'assistance technique de l'application CEI Examen ouverte : le focus quitte la page sans que ce soit une sortie de l'examen
  const assistOpenRef  = useRef(false)
  const assistGraceRef = useRef(0)
  const assistBusy = () => assistOpenRef.current || Date.now() < assistGraceRef.current
  const { success, error: toastErr, warning } = useToast()
  // Alertes de détection : affichées à l'étudiant seulement si SHOW_DETECTION_ALERTS_TO_STUDENT (voir plus haut).
  const warnDetect = (m: string) => { if (SHOW_DETECTION_ALERTS_TO_STUDENT) warning(m) }
  const setAlertsDetect = (fn: (a: {type:string;msg:string;at:string}[]) => {type:string;msg:string;at:string}[]) => { if (SHOW_DETECTION_ALERTS_TO_STUDENT) setAlerts(fn) }

  const [exam,         setExam]         = useState<ExamData | null>(null)
  const [attempt,      setAttempt]      = useState<Attempt | null>(null)
  const [answers,      setAnswers]      = useState<Record<string, string>>({})
  // enterExam() n'est appelé qu'une seule fois et y crée les setInterval du
  // minuteur/autosave — leur callback reste figé sur les valeurs de "answers"
  // telles qu'elles étaient À CE MOMENT (donc vides), même si l'étudiant
  // répond ensuite. Une ref toujours à jour évite ce piège de closure figée :
  // doAutoSave/handleSubmit lisent answersRef.current, jamais answers direct.
  const answersRef = useRef(answers)
  useEffect(() => { answersRef.current = answers }, [answers])
  const [parsedBlocks,   setParsedBlocks]   = useState<ParsedBlock[]>([])
  const [mediaMap,       setMediaMap]       = useState<Record<string, string>>({})
  const [shuffledBlocks, setShuffledBlocks] = useState<ParsedBlock[]>([])
  const [shuffledQs,     setShuffledQs]     = useState<Question[]>([])
  // Pagination façon Moodle calculée côté serveur (page + ordre stables pour
  // une même tentative, cf. quiz_slots.page) — repli sur le calcul client
  // (parsedBlocks/shuffledBlocks + paginateBlocks) si l'appel échoue.
  const [serverPages,    setServerPages]    = useState<ServerPaginated | null>(null)
  const [qcmIdx,         setQcmIdx]         = useState(0)   // page courante — Partie 1 (QCM/VF)
  const [p2PageIdx,      setP2PageIdx]      = useState(0)   // page courante — Partie 2 (ouvertes)
  const [showPart2,      setShowPart2]      = useState(false)
  // Minuteur par page pour la Partie 1 (QCM/Vrai-Faux/Appariement) — jamais
  // les questions ouvertes. Distinct du minuteur global de l'examen : se
  // réinitialise à chaque changement de page, avance automatiquement à la
  // page suivante (ou verrouille la Partie 1 sur la dernière page) à
  // expiration, sans exiger que toutes les questions soient répondues.
  const [pageTimeLeft,   setPageTimeLeft]   = useState<number|null>(null)
  const pageTimerRef     = useRef<ReturnType<typeof setInterval>|null>(null)
  const [phase,        setPhase]        = useState<Phase>('loading')
  const [timeLeft,     setTimeLeft]     = useState(0)
  // Prévisualisation enseignant (?preview=1, comme « Prévisualiser » dans
  // Moodle) : même page et même affichage que l'étudiant, mais sans
  // tentative, sans surveillance et sans rien enregistrer ; la soumission
  // renvoie seulement la correction (services : /api/online_exams/<id>/preview).
  // useSearchParams (et non window.location) : juste aussi quand on arrive par
  // un lien interne, où l'adresse n'est pas encore à jour au premier rendu.
  const isPreview = useSearchParams().get('preview') === '1'
  const previewTimerRef = useRef<ReturnType<typeof setInterval>|null>(null)
  // Aperçu : modifier le sujet depuis les questions affichées, puis valider l'affichage
  const [subjectEditor, setSubjectEditor] = useState<{num: string|null; ctx: boolean}|null>(null)
  const [validating, setValidating] = useState(false)
  const [showStructure, setShowStructure] = useState(false)
  async function toggleSubjectValidation() {
    if (validating || !exam?.subject_edit) return
    setValidating(true)
    try {
      const r = await api.post<any>(`/api/online_exams/${id}/subject_validation`, { validated: !exam.subject_edit.validated_at })
      setExam(prev => prev ? { ...prev, subject_edit: { ...prev.subject_edit!, validated_at: r.validated_at, validated_by: r.validated_by } } : prev)
    } catch (e: unknown) { toastErr(errMsg(e) || 'La validation a échoué') }
    finally { setValidating(false) }
  }
  const previewSeedRef = useRef<number|null>(null)
  const [previewResult, setPreviewResult] = useState<PreviewResult | null>(null)
  const [previewAiLoading, setPreviewAiLoading] = useState(false)
  // Rappels de fin d'examen (5 min puis 1 min) — un seul déclenchement
  // chacun, indépendamment des changements d'extra_minutes (pause, temps
  // supplémentaire accordé) qui font varier le seuil en cours de route.
  const reminder5MinShownRef = useRef(false)
  const reminder1MinShownRef = useRef(false)
  const [tabCount,     setTabCount]     = useState(0)
  const [riskScore,    setRiskScore]    = useState(0)
  const [focusLost,    setFocusLost]    = useState(false)
  const [softFsPrompt, setSoftFsPrompt]  = useState(false)      // invitation discrète à reprendre le plein écran après une interruption brève (pas une violation)
  const [networkOffline, setNetworkOffline] = useState(false)
  /* Adaptation à une connexion faible : la surveillance (vidéo continue,
     captures, analyses IA) ne doit jamais faire perdre à l'étudiant la
     bande passante dont il a besoin pour simplement composer/enregistrer
     ses réponses. Surveillé en continu (pas juste une fois au moment des
     permissions) via l'API Network Information, avec repli si absente
     (Firefox/Safari) sur le comportement normal. */
  const [networkQuality, setNetworkQuality] = useState<'good'|'poor'>('good')
  const networkQualityRef = useRef<'good'|'poor'>('good')
  // Niveau de surveillance par vision selon le débit réel (lib/visionTier.ts) : null tant que la mesure n'est pas faite.
  const visionPlanRef = useRef<VisionPlan|null>(null)
  const [envScanLite, setEnvScanLite] = useState(false)
  const visionLiteLoggedRef = useRef(false)
  // Information (poids 0, jamais une pénalité) : ce poste est en surveillance allégée à cause du débit. Une seule fois par session.
  function logVisionLite(aId:number|null|undefined, detail:string) {
    if (!aId || visionLiteLoggedRef.current) return
    visionLiteLoggedRef.current = true
    logActivity(aId,'vision_profile_lite',detail).catch(()=>{})
  }
  const saveBackoffRef = useRef(0)
  const saveRetryTimerRef = useRef<ReturnType<typeof setTimeout>|null>(null)
  const submitRetryTimerRef = useRef<ReturnType<typeof setTimeout>|null>(null)
  const mainCamTrackRef = useRef<any>(null)
  // Plafonds d'encodage d'origine de la caméra publiée, par couche simulcast
  // (rid) — permet de les réduire/rétablir à chaud sans republier la piste.
  const camEncBaseRef = useRef<Map<string,{maxBitrate?:number;maxFramerate?:number}>>(new Map())
  const mainScreenTrackRef = useRef<any>(null)

  /* ── Surveillance renforcée par vision par ordinateur (MediaPipe) ────────
     Phase 1 : scan environnement 360° avant l'examen. */
  const [envScanStatus, setEnvScanStatus] = useState<'idle'|'loading_ai'|'scanning'|'blocked'|'ok'|'degraded'>('idle')
  const [envScanProgress, setEnvScanProgress] = useState(0)
  const [envScanMaxPeople, setEnvScanMaxPeople] = useState(0)
  // Objets suspects vus pendant le scan d'environnement — jusqu'ici le scan
  // ne comptait QUE les personnes (countPeople), jamais les objets
  // (analyzeObjects), alors que c'est le moment idéal (caméra balayée sur
  // toute la pièce) pour les repérer. Informatif seulement (pas de blocage,
  // comme pour la détection en cours d'examen) : un livre sur une étagère
  // lointaine, par exemple, n'est pas en soi une preuve de fraude.
  const [envScanObjects, setEnvScanObjects] = useState<string[]>([])
  const scanVideoRef = useRef<HTMLVideoElement|null>(null)
  /* Phase 7 : contrôle de vivacité à la capture de référence faciale. */
  const [livenessStatus, setLivenessStatus] = useState<'idle'|'waiting_blink'|'ok'>('idle')
  const [alerts,       setAlerts]       = useState<{type:string;msg:string;at:string}[]>([])
  const [lastSaved,    setLastSaved]    = useState<Date|null>(null)
  const [submitting,   setSubmitting]   = useState(false)
  const [submitState,  setSubmitState]  = useState<'idle'|'sending'|'retrying'>('idle')   // écran d'envoi : les exercices disparaissent dès que l'étudiant remet sa copie
  const [submitTries,  setSubmitTries]  = useState(0)
  const [submittedAt,  setSubmittedAt]  = useState<Date|null>(null)
  const submitRetryNowRef = useRef<(()=>void)|null>(null)
  /* Relecture des réponses — obligatoire avant de pouvoir soumettre : le
     bouton "Soumettre" ouvre d'abord cet écran de relecture. */
  const [showReview, setShowReview] = useState(false)
  const [showCalculator, setShowCalculator] = useState(false)
  const [showScratchpad, setShowScratchpad] = useState(false)
  // Deuxième caméra via smartphone (angle latéral, opt-in par examen) —
  // couplage par QR code, voir openPhoneCameraModal ci-dessous.
  const [showPhoneCamModal, setShowPhoneCamModal] = useState(false)
  const [phoneCamCode, setPhoneCamCode] = useState<string|null>(null)
  const [phoneCamUrl, setPhoneCamUrl] = useState<string|null>(null)
  const [phoneCamQr, setPhoneCamQr] = useState<string|null>(null)
  const [phoneCamLinked, setPhoneCamLinked] = useState(false)
  // Distinct de phoneCamLinked (persiste tant qu'un téléphone a été confirmé
  // connecté à un moment — pilote le badge de statut, jamais réinitialisé à
  // l'ouverture/annulation de la modale) — celui-ci ne vaut true QUE si LE
  // CODE ACTUELLEMENT AFFICHÉ dans la modale vient d'être confirmé, pour
  // savoir s'il faut montrer le QR ou la confirmation à l'intérieur de la
  // modale à chaque réouverture (retour utilisateur du 24/08 : rouvrir devait
  // remontrer un QR, pas rester bloqué sur "connectée" sans jamais pouvoir
  // reconnecter un appareil).
  const [phoneCamModalConnected, setPhoneCamModalConnected] = useState(false)
  const [phoneCamBusy, setPhoneCamBusy] = useState(false)
  const phoneCamPollRef = useRef<ReturnType<typeof setInterval>|null>(null)
  // Caméra secondaire EXIGÉE (14/11/2026) : une seule règle, partout. « Dispensé » = le personnel a levé l'exigence pour cet étudiant
  // (téléphone en panne). « Manquante » = exigée, absente avec certitude depuis ~1 min, ou refusée par le serveur à l'ouverture de la copie :
  // un écran de reconnexion recouvre la copie jusqu'au retour du téléphone.
  const [phoneCamWaived, setPhoneCamWaived] = useState(false)
  const [phoneCamMissing, setPhoneCamMissing] = useState(false)
  const phoneCamMissingRef = useRef(false)
  const phoneCamMissRef = useRef(0)
  const phoneCamOkRef = useRef(false)
  // Code de sortie d'urgence émis pour CET étudiant : affiché sur son écran (le surveillant n'a pas toujours de moyen de le lui transmettre)
  const [exitCode, setExitCode] = useState<string|null>(null)
  const [exitCodeOpen, setExitCodeOpen] = useState(false)
  const exitCodeRef = useRef<string|null>(null)
  const [exitCanQuit, setExitCanQuit] = useState(false)           // client 1.11.0+ : bouton « Quitter l'application » (plus de raccourci clavier ni de saisie)
  const [exitQuitBusy, setExitQuitBusy] = useState(false)
  const [exitQuitMsg, setExitQuitMsg] = useState('')
  const [exitPrefilled, setExitPrefilled] = useState(false)   // l'application a reçu le code : la fenêtre « Code de sortie » s'ouvre déjà remplie (client 1.10.0+)
  const [msgText,      setMsgText]      = useState('')
  const [msgSent,      setMsgSent]      = useState<{id:string;text:string;time:string;failed?:boolean;raw?:string}[]>([])
  const [camOn,        setCamOn]        = useState(false)
  const [micOn,        setMicOn]        = useState(false)
  const [screenOn,     setScreenOn]     = useState(false)
  const [faceStatus,   setFaceStatus]   = useState<'init'|'ok'|'warn'|'bad'|'unavailable'>('init')
  const [faceIssue,    setFaceIssue]    = useState<'none'|'no_face'|'multiple'|'mismatch'>('none')
  // Côté étudiant (alertes de détection coupées, voir SHOW_DETECTION_ALERTS_TO_STUDENT) : plus AUCUN message de visage — ni « Visage absent »,
  // ni rouge, ni « plusieurs visages », ni l'aide orange « Repositionnez votre visage » (retirée le 13/11/2026 à la demande du propriétaire :
  // les étudiants la recevaient encore). Un simple « Caméra active » neutre ; le surveillant garde tout le détail.
  const faceBadge = (!SHOW_DETECTION_ALERTS_TO_STUDENT && (faceStatus==='warn'||faceStatus==='bad')) ? 'neutral' : faceStatus
  const [warnText,     setWarnText]     = useState('')
  const [showWarnModal,setShowWarnModal]= useState(false)
  const [msgModalText, setMsgModalText] = useState('')
  const [showMsgModal, setShowMsgModal] = useState(false)
  const [showBanModal,         setShowBanModal]         = useState(false)
  const [showPrivateCallModal, setShowPrivateCallModal] = useState(false)
  const [privateCallActive,    setPrivateCallActive]    = useState(false)
  const [privateMicOn,         setPrivateMicOn]         = useState(false)
  const [proctorActive,setProctorActive]= useState(false)
  const [teacherActive,setTeacherActive]= useState(false)
  // showConsent supprimé — attestation affichée directement en phase 'instructions'
  const [starting,     setStarting]     = useState(false)
  /* Code de reprise — exigé quand une tentative IN_PROGRESS existe déjà et
     que l'étudiant revient sur la page (déconnexion réelle, pas un simple
     blip réseau qui laisse l'onglet ouvert). Généré automatiquement côté
     backend et renvoyé directement dans la réponse 403 (voir doStartExam) —
     self-service, plus besoin d'appeler le surveillant au préalable. */
  const [codeRequired,   setCodeRequired]   = useState(false)
  const [accessCode,     setAccessCode]     = useState('')
  const [pastedCode,     setPastedCode]     = useState('')
  const [submittingCode, setSubmittingCode] = useState(false)
  /* Vérification biométrique — exigée à chaque accès à l'examen (nouvelle
     tentative ET reprise), obligatoire pour tous les examens. La preuve est
     un flag Redis à usage unique posé par /api/biometric/verify/* et
     consommé par start_exam_attempt (voir doStartExam). Après quelques
     échecs de reconnaissance faciale, repli sur BiometricCallModal. */
  const [biometricRequired, setBiometricRequired] = useState(false)
  const [bioBusy,           setBioBusy]           = useState(false)
  const [bioFailCount,      setBioFailCount]      = useState(0)
  const [bioStatusMsg,      setBioStatusMsg]      = useState('')
  const [showBiometricCall, setShowBiometricCall] = useState(false)
  const bioVideoRef = useRef<HTMLVideoElement|null>(null)
  const bioStreamRef = useRef<MediaStream|null>(null)
  const [permCam,      setPermCam]      = useState<PermStatus>('pending')
  const [permMic,      setPermMic]      = useState<PermStatus>('pending')
  const [permScreen,   setPermScreen]   = useState<PermStatus>('pending')
  const [permError,    setPermError]    = useState('')
  const [permBusy,     setPermBusy]     = useState(false)

  const timerRef        = useRef<ReturnType<typeof setInterval>|null>(null)
  const saveRef         = useRef<ReturnType<typeof setInterval>|null>(null)
  const saveFailedRef   = useRef(false)
  const msgPollRef      = useRef<ReturnType<typeof setInterval>|null>(null)
  const extraPollRef    = useRef<ReturnType<typeof setInterval>|null>(null)
  const multiScreenIntervalRef = useRef<ReturnType<typeof setInterval>|null>(null)
  const heartbeatRef    = useRef<ReturnType<typeof setInterval>|null>(null)
  const attemptRef      = useRef<number|null>(null)
  const examRef         = useRef<ExamData|null>(null)
  const videoRef        = useRef<HTMLVideoElement|null>(null)
  const camStream       = useRef<MediaStream|null>(null)
  const screenStream    = useRef<MediaStream|null>(null)
  const lkRoomRef           = useRef<any>(null)
  const camFramesRef = useRef<{ total: number; at: number }>({ total: -1, at: 0 })   // images reçues de la caméra à la dernière vérification (détecte une caméra figée)
  const lastCamUnavailRef = useRef(0)
  const phaseClockRef = useRef<{ phase: string; at: number }>({ phase: '', at: 0 })   // télémétrie d'entrée : temps passé dans chaque étape (voir logEntryTiming)
  const entrySecsRef = useRef<Record<string, number>>({})
  const entryStartRef = useRef(0)
  const [techTest, setTechTest] = useState<string | null>(null)         // dernier test technique : ready | warn | not_ready | stale | never
  const clientEvtQueueRef   = useRef<{ type: string; data?: Record<string, unknown> }[]>([])   // signalements du client reçus avant que la tentative soit connue
  const mediaBusyRef        = useRef(false)          // une vérification/republication des pistes à la fois
  const lastPermLogRef      = useRef(0)              // un seul enregistrement « autorisation refusée » par 30 s (un étudiant qui clique en boucle ne doit pas inonder le serveur)
  const lastMediaAskRef     = useRef(0)              // dernière demande de republication d'un surveillant traitée (au plus une toutes les 20 s)
  const mediaWatchRef       = useRef<any>(null)      // minuterie du contrôle périodique des pistes publiées
  const proctorVideoRef     = useRef<HTMLVideoElement|null>(null)
  const proctorAudioRef     = useRef<HTMLAudioElement|null>(null)
  const teacherVideoRef     = useRef<HTMLVideoElement|null>(null)
  const teacherAudioRef     = useRef<HTMLAudioElement|null>(null)
  const privateRoomRef      = useRef<any>(null)
  const privateMicTrackRef  = useRef<any>(null)
  const privateCamTrackRef  = useRef<any>(null)
  const privateCallEidRef   = useRef<string|null>(null)   // identifiant de l'appel en cours ou en sonnerie : une « fin d'appel » qui en concerne un AUTRE (30/11/2026) ne doit jamais couper celui-ci
  const leavingCallRef      = useRef(false)                // quitter l'appel ne s'exécute qu'une fois (la déconnexion déclenchée par le départ le relançait : « fin d'appel » enregistrée en double)
  const privateTeacherVidRef= useRef<HTMLVideoElement|null>(null)
  const privateTeacherAudRef= useRef<HTMLAudioElement|null>(null)
  const lastMsgTsRef    = useRef<string|null>(null)
  // Messages de l'enseignant déjà traités (par identifiant serveur) : un appel, un avertissement ou une
  // fin d'appel n'est JAMAIS rejoué, quoi que renvoie le serveur (filet côté client).
  const seenTeacherMsgIdsRef = useRef<Set<number>>(new Set())
  // Correctif latence (Phase X, point E) — un même message enseignant peut
  // désormais arriver par DEUX canaux (push LiveKit quasi instantané +
  // polling HTTP 8s en filet de sécurité) : dédup légère pour ne pas
  // rouvrir deux fois la même modale d'avertissement ou relancer deux fois
  // captureReference() sur 'identity_cleared'.
  const recentTeacherMsgRef = useRef<Map<string, number>>(new Map())
  const seenTeacherEidsRef = useRef<Set<string>>(new Set())      // identifiants d'événements du surveillant déjà traités (canal direct ET relève du serveur)
  const sessionEndedRef = useRef(false)
  // Période de grâce anti-fraude au tout début de l'examen : requestFullscreen()
  // est asynchrone (enterExam) mais le montage des écouteurs blur/visibilitychange
  // /fullscreenchange est immédiat — la transition plein écran elle-même
  // déclenche parfois un évènement de perte de focus transitoire côté
  // navigateur, faussement compté comme une vraie sortie d'examen (retour
  // utilisateur du 22/08 : "on ne fait rien mais on voit perte de focus").
  const examEnterTimeRef = useRef(0)
  const IGNORE_FOCUS_EVENTS_MS = 3000
  // Filet de sécurité PWA/standalone : les événements fullscreenchange/blur
  // ne sont pas garantis de se déclencher de façon fiable dans une fenêtre
  // d'app installée (pas d'onglet à quitter, comportement plein écran /
  // focus différent selon plateforme) — ces refs empêchent la détection
  // périodique ci-dessous de re-signaler en boucle tant que l'étudiant n'a
  // pas cliqué "Revenir à l'examen", sans dépendre uniquement des events.
  const fsPollGuardRef    = useRef(false)
  const focusPollGuardRef = useRef(false)
  // Interruption BRÈVE du focus (23/11/2026). Cliquer sur « Masquer » / « Arrêter le partage » dans la barre native que le navigateur affiche pendant le partage d'écran donne
  // le focus à une fenêtre du navigateur : la page recevait « blur » (et parfois une sortie de plein écran) et affichait « Vous avez quitté l'examen », avec une pénalité,
  // alors que l'étudiant n'a rien quitté. Une perte de focus n'est désormais DÉCLARÉE que si elle dure plus de BRIEF_FOCUS_LOSS_MS (ou si l'onglet est réellement masqué) ;
  // plus courte, elle est seulement tracée (« focus_blip », sans note de risque) et la sortie de plein écran qui l'accompagne n'est qu'une invitation à le reprendre.
  const BRIEF_FOCUS_LOSS_MS = 3000
  const SOFT_FS_RETURN_MS   = 20000
  const blurTimerRef   = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastBlurAtRef  = useRef(0)
  const softFsUntilRef = useRef(0)
  const extraMinRef     = useRef(0)
  /* Pause self-service de 3 min — breakActiveRef gate toute la surveillance
     pendant la pause (patron sessionEndedRef, mais réversible). resumeAt
     pilote le compte à rebours de l'overlay ; pauseUsedRef empêche une
     deuxième pause côté client (le serveur refuse aussi, filet de sécurité). */
  const breakActiveRef  = useRef(false)
  const [onBreak,       setOnBreak]       = useState(false)
  const [breakResumeAt, setBreakResumeAt] = useState<number|null>(null)
  // Temps écoulé de la tentative : valeur du serveur + horloge MONOTONE du navigateur
  // (performance.now). Ni l'heure, ni le fuseau horaire, ni un réglage manuel de
  // l'appareil ne peuvent plus faire expirer le minuteur ou soumettre trop tôt.
  const attemptClockRef = useRef<{elapsed:number; at:number}|null>(null)
  // L'horloge de l'examen démarre quand la copie S'AFFICHE à l'étudiant (confirmé par le serveur), pas au clic « Démarrer » :
  // le temps passé à l'étape caméra / micro / réseau n'est pas retiré de sa composition.
  const clockSeenRef    = useRef(false)                 // le serveur a confirmé que la copie est affichée
  const clockEnterAtRef = useRef<number|null>(null)     // instant (performance.now) où la copie est apparue à l'écran
  const CLOCK_GRACE_S   = 15                            // sans confirmation du serveur au-delà, l'horloge démarre quand même
  function noteAttemptClock(att: Attempt) {
    attemptClockRef.current = typeof att.elapsed_seconds === 'number' ? { elapsed: att.elapsed_seconds, at: performance.now() } : null
    clockSeenRef.current = !!att.exam_seen                // reprise d'une copie déjà vue : le temps court déjà
  }
  // Heure (performance.now) à laquelle le SERVEUR clôt cette copie (fin de l'examen ou de la vague + temps accordé ; la pause de 3 min n'y compte pas) :
  // le minuteur ne promet jamais plus de temps que cela (17/11/2026 : des étudiants composaient encore plusieurs minutes après la clôture).
  const closeAtRef = useRef<number|null>(null)
  function noteCloseIn(sec?: number|null) {
    if (typeof sec === 'number' && isFinite(sec)) closeAtRef.current = performance.now() + sec * 1000
  }
  function capByClose(personalSec: number): number {
    const c = closeAtRef.current
    return c == null ? personalSec : Math.min(personalSec, (c - performance.now()) / 1000)
  }
  function noteSeenClock(elapsed?: number) {
    attemptClockRef.current = { elapsed: typeof elapsed === 'number' ? elapsed : 0, at: performance.now() }
    clockSeenRef.current = true
  }
  function elapsedSeconds(att: Attempt|null): number {
    if (!clockSeenRef.current) {
      // copie pas encore confirmée affichée : le temps ne court pas (le serveur confirme en moins d'une seconde)
      const e = clockEnterAtRef.current
      return e == null ? 0 : Math.max(0, (performance.now() - e) / 1000 - CLOCK_GRACE_S)
    }
    const c = attemptClockRef.current
    if (c) return c.elapsed + (performance.now() - c.at) / 1000
    return att ? Math.max(0, (serverNow() - parseUtc(att.started_at)) / 1000) : 0
  }
  const pauseUsedRef    = useRef(false)
  const [breakSecondsLeft, setBreakSecondsLeft] = useState(0)

  // Compte à rebours de la pause self-service — reprend automatiquement
  // l'examen à l'échéance (calculée côté serveur, resume_at), ou plus tôt si
  // l'étudiant clique "Reprendre maintenant" (endBreak, gère aussi ce cas).
  /* ── Application CEI Examen : applications ouvertes à fermer avant de commencer ── */
  const [otherApps, setOtherApps] = useState<string[]>([])
  const [closingApps, setClosingApps] = useState(false)
  // Une application qui résiste à la fermeture (service du système, logiciel protégé : ex. « IdeaShareService », 14/11/2026, examen 181) ne doit JAMAIS
  // enfermer l'étudiant hors de son examen : après une tentative de fermeture ratée il peut continuer, le surveillant en est informé (journal).
  // Logiciels INTERDITS (TeamViewer, AnyDesk, outil de capture, enregistreurs…) : jamais tolérés, l'examen ne démarre pas tant qu'il en reste (client 1.6.0+)
  const [forbiddenApps, setForbiddenApps] = useState<string[]>([])
  const [stoppingForbidden, setStoppingForbidden] = useState(false)
  const [forbiddenTried, setForbiddenTried] = useState(false)
  const [forbiddenHelper, setForbiddenHelper] = useState<boolean|undefined>(undefined)   // la préparation du poste (aide administrateur) est-elle installée ?
  const autoStopRef = useRef({ tries: 0, busy: false, canAuto: undefined as boolean | undefined })   // canAuto : le client sait arrêter SANS fenêtre d'autorisation (1.7.0+)
  const forbiddenLeftRef = useRef<string[]>([])
  const [stuckForbidden, setStuckForbidden] = useState<string[]>([])      // en cours d'examen : logiciels interdits que le client n'arrive pas à arrêter
  const [closeTries, setCloseTries] = useState(0)
  const [forceApps, setForceApps] = useState(false)
  const unclosedAppsRef = useRef<string[]>([])
  // 20/11/2026 : RIEN n'est fermé ni arrêté avant que l'étudiant veuille composer. Avant, dès l'écran d'instructions (sans aucun clic), la page arrêtait toute seule les logiciels interdits
  // (messageries comme WhatsApp comprises) et bloquait le bouton « Démarrer » tant que d'autres applications restaient ouvertes. Maintenant le travail se fait AU CLIC sur « Démarrer »
  // (voir closeAppsAtStart) ; la surveillance en continu de cet écran ne s'active qu'APRÈS un clic qui a laissé des applications ouvertes, pour afficher ce qui reste.
  const [appsArmed, setAppsArmed] = useState(false)
  useEffect(() => {
    const c = getCeiClient()
    if (!c?.listApps || phase !== 'instructions' || isPreview || !appsArmed) return
    let alive = true
    const poll = () => {
      c.listApps!().then(r => { if (alive && r) setOtherApps(r.apps.map(a => a.name)) }).catch(() => {})
      c.forbidden?.().then(r => {
        if (!alive || !r) return
        setForbiddenApps(r.names)
        // Arrêt AUTOMATIQUE (sans clic, sans fenêtre d'autorisation) : jusqu'à 6 essais espacés de 3 s, puis on laisse l'étudiant décider
        const st = autoStopRef.current
        if (st.canAuto === undefined && c.info) {       // les clients 1.6.x demandent TOUJOURS l'autorisation Windows : on ne les déclenche pas en boucle
          st.canAuto = false
          c.info().then(i => { const m = String(i?.version || '').split('.').map(Number); st.canAuto = (m[0] > 1) || (m[0] === 1 && (m[1] ?? 0) >= 7) }).catch(() => {})
        }
        if (r.names.length && st.canAuto && !st.busy && st.tries < 6 && c.stopForbidden) {
          st.busy = true; st.tries++
          c.stopForbidden({}).then(x => { if (alive && x) { setForbiddenApps(x.remaining); setForbiddenHelper(x.helper) } }).catch(() => {}).finally(() => { st.busy = false })
        }
      }).catch(() => {})
    }
    poll(); const t = setInterval(poll, 3000)
    return () => { alive = false; clearInterval(t) }
  }, [phase, appsArmed]) // eslint-disable-line
  async function stopForbiddenApps() {
    const c = getCeiClient(); if (!c?.stopForbidden) return
    setStoppingForbidden(true)
    try { const r = await c.stopForbidden({ elevate: true }); setForbiddenApps(r?.remaining ?? []); setForbiddenHelper(r?.helper); setForbiddenTried(true) } catch { setForbiddenTried(true) }
    finally { setStoppingForbidden(false) }
  }
  /** Au clic sur « Démarrer » (et seulement là) : arrête les logiciels interdits puis ferme les autres applications. Renvoie false si des applications restent ouvertes et que l'étudiant doit décider
   *  (le panneau habituel s'affiche alors). Une panne de cette étape ne doit JAMAIS empêcher de composer : en cas d'erreur on continue. */
  async function closeAppsAtStart(): Promise<boolean> {
    const c = getCeiClient(); if (!c) return true
    try {
      if (c.forbidden && c.stopForbidden) {
        const f = await c.forbidden().catch(() => null)
        if (f?.names?.length) {
          let canAuto = false
          try { const i = await c.info?.(); const m = String(i?.version || '').split('.').map(Number); canAuto = (m[0] > 1) || (m[0] === 1 && (m[1] ?? 0) >= 7) } catch { /* version inconnue */ }
          if (canAuto) {                      // les clients 1.6.x demandent TOUJOURS une autorisation Windows : on ne les déclenche pas sans clic dédié
            for (let t = 0; t < 3; t++) {
              const x = await c.stopForbidden({}).catch(() => null)
              if (x) { setForbiddenApps(x.remaining); setForbiddenHelper(x.helper) }
              if (!x || !x.remaining?.length) break
              await new Promise(r => setTimeout(r, 1200))
            }
          }
        }
      }
      if (c.listApps && c.closeApps) {
        const a = await c.listApps().catch(() => null)
        if (a?.apps?.length) {
          const r = await c.closeApps().catch(() => null)
          const left = (r?.remaining ?? []).map(x => x.name)
          setOtherApps(left); setCloseTries(n => n + 1)
          if (left.length && !forceApps) { setAppsArmed(true); return false }
        }
      }
    } catch { /* ne jamais bloquer la composition à cause de cette étape */ }
    return true
  }
  async function closeOtherApps() {
    const c = getCeiClient(); if (!c?.closeApps) return
    setClosingApps(true)
    try { const r = await c.closeApps(); setOtherApps((r?.remaining ?? []).map(a => a.name)); setCloseTries(n => n + 1) } catch { /* l'étudiant peut réessayer */ }
    finally { setClosingApps(false) }
  }

  useEffect(() => { if (!isPreview) api.get<{ status: string }>('/api/tech_test/me').then(r => setTechTest(r.status)).catch(() => {}) }, []) // eslint-disable-line
  /* Télémétrie des étapes d'entrée (18/11/2026) : des étudiants ont attendu 26 à 78 minutes entre « Démarrer » et l'affichage de la copie sans qu'aucune trace ne dise
     où. On mesure le temps passé dans chaque étape ; au-delà de 150 s dans la même étape, une trace « bloqué » dit laquelle et dans quel état. Purement informatif. */
  useEffect(() => {
    const now = Date.now(), prev = phaseClockRef.current
    if (prev.phase && prev.at) entrySecsRef.current[prev.phase] = (entrySecsRef.current[prev.phase] || 0) + Math.round((now - prev.at) / 1000)
    phaseClockRef.current = { phase, at: now }
    if (isPreview || !['permissions', 'env_scan', 'exam'].includes(phase)) return
    const t = setTimeout(() => {
      const aId = attemptRef.current
      if (!aId || phaseClockRef.current.phase !== phase || (phase === 'exam' && seenSentRef.current) || sessionEndedRef.current) return
      logActivity(aId, 'entry_stuck', JSON.stringify({ phase, seconds: 150, cam: permCam, mic: permMic, screen: permScreen, phone_missing: !!phoneCamMissing, questions_ready: parsedBlocks.length > 0 || shuffledBlocks.length > 0, client: isCeiClient() }))
    }, 150_000)
    return () => clearTimeout(t)
  }, [phase]) // eslint-disable-line
  const logEntryTiming = (aId: number) => {
    const cur = phaseClockRef.current, secs = { ...entrySecsRef.current }
    if (cur.phase) secs[cur.phase] = (secs[cur.phase] || 0) + Math.round((Date.now() - cur.at) / 1000)
    logActivity(aId, 'entry_timing', JSON.stringify({ phases_s: secs, since_start_s: entryStartRef.current ? Math.round((Date.now() - entryStartRef.current) / 1000) : null, client: isCeiClient() }))
  }
  useEffect(() => {                                                      // tentative retrouvée : on journalise les signalements mis en attente
    const aId = attempt?.id
    if (!aId || isPreview || !clientEvtQueueRef.current.length) return
    clientEvtQueueRef.current.splice(0).forEach(e => logActivity(aId, e.type, JSON.stringify(e.data ?? {})))
  }, [attempt?.id]) // eslint-disable-line
  /* ── Application CEI Examen : alertes du client relayées au serveur, poste libéré à la fin ── */
  useEffect(() => {
    const off = onCeiClientEvent(evt => {
      const aId = attemptRef.current
      // Déjà arrêté par le client (Teams, Zoom… laissés en tâche de fond) : rien à demander à l'étudiant, qui n'a plus rien à fermer.
      // Sinon (ancien client, ou logiciel qui résiste) : message précis, car le logiciel peut tourner SANS fenêtre (icône près de l'horloge).
      if (evt.type === 'client_forbidden_app' && !evt.data?.killed) warning(`Quittez complètement le logiciel « ${evt.data?.name} » (même s'il n'a plus de fenêtre : icône près de l'horloge, « Quitter ») : il est interdit pendant l'examen.`)
      if (evt.type === 'client_forbidden_persist') setStuckForbidden(Array.isArray(evt.data?.names) ? evt.data.names : [])
      if (evt.type === 'client_forbidden_cleared') setStuckForbidden([])
      if (evt.type === 'client_second_display') warning('Un second écran est branché : il est masqué. Débranchez-le.')
      if (evt.type === 'client_usb_storage') warning("Une clé ou un disque USB est branché : il est éjecté. Débranchez-le, les périphériques de stockage sont interdits pendant l'examen.")
      if (evt.type === 'client_external_display') warning('Un écran externe ou un câble de projection (HDMI, VGA…) est branché : débranchez-le tout de suite.')
      if (evt.type === 'client_assist_opened') assistOpenRef.current = true
      if (evt.type === 'client_assist_closed') { assistOpenRef.current = false; assistGraceRef.current = Date.now() + 3000 }
      if (evt.type === 'client_remote_session') warning('Un bureau à distance est détecté sur ce poste : fermez-le immédiatement.')
      if (aId && !isPreview) logActivity(aId, evt.type, JSON.stringify(evt.data ?? {}))
      else if (!isPreview && /^client_(crash|error|unclean_exit)$/.test(evt.type)) clientEvtQueueRef.current.push(evt)   // page rechargée après un plantage : on attend de retrouver la tentative
    })
    return () => { off(); getCeiClient()?.leaveExamMode().catch(() => {}) }
  }, []) // eslint-disable-line
  useEffect(() => {
    if (phase === 'submitted' || phase === 'client_required' || phase === 'unsupported') getCeiClient()?.leaveExamMode().catch(() => {})
  }, [phase])
  // L'application connaît l'examen dès son chargement (applications tolérées prises en compte dès la vérification du poste, avant le mode examen)
  useEffect(() => {
    if (!exam || !user?.id || !isCeiClient()) return
    getCeiClient()?.configure?.({ examId: Number(id), userId: user.id, allowedSites: exam.client_allowed_sites ?? [], allowedApps: exam.client_allowed_apps ?? [] })?.catch?.(() => {})
  }, [exam?.id, user?.id]) // eslint-disable-line
  useEffect(() => { if (showBanModal) getCeiClient()?.leaveExamMode().catch(() => {}) }, [showBanModal])

  useEffect(() => {
    if (!onBreak || !breakResumeAt) return
    const tick = () => {
      const left = Math.max(0, Math.round((breakResumeAt - serverNow()) / 1000))
      setBreakSecondsLeft(left)
      if (left <= 0) endBreak()
    }
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [onBreak, breakResumeAt]) // eslint-disable-line
  const lastSnapRef     = useRef(0)
  const lastLightWarnRef = useRef(0)
  /* Compteurs de vérifications consécutives — même logique que le reste de
     l'anti-fraude (CONSEC_ALERT) : n'alerter que sur une déviation soutenue,
     pas un mouvement bref et normal. */
  const consGazeAwayRef  = useRef(0)
  const consHeadTurnRef  = useRef(0)
  const consMouthRef     = useRef(0)
  const lastVisionAlertRef = useRef<Record<string, number>>({})
  /* Corrélation de motifs comportementaux — inspiré de @timadey/proctor :
     chaque signal brut (regard, tête, bouche visuelle, audio, objet, visages
     multiples) horodate sa dernière détection ici ; un motif se déclenche
     quand plusieurs signaux se recoupent dans la même fenêtre glissante
     (PATTERN_WINDOW_MS), signal bien plus fiable qu'un seul signal isolé. */
  const recentSignalsRef  = useRef<Record<string, number>>({})
  const lastPatternAlertRef = useRef<Record<string, number>>({})
  /* Compteur dédié "bouche couverte" — même logique CONSEC_ALERT que le
     reste (pas d'alerte sur un seul instant, cf. commentaire plus bas). */
  const consMouthCoveredRef = useRef(0)
  // Anti-usurpation (01/09, retour utilisateur — dépôts de référence
  // partagés, ex. github.com/ee09115/spoofing_detection) : un visage réel
  // présente une micro-variation continue des coefficients d'expression
  // MediaPipe (jawOpen, sourcils, joues...) d'une image à l'autre — même
  // en essayant de rester parfaitement immobile (respiration, tension
  // musculaire involontaire). Une photo imprimée ou un écran de
  // remplacement statique tenu devant la caméra ne produit, lui, qu'un
  // bruit de mesure quasi nul (l'image ne change pas, seul le bruit
  // numérique/la compression varie légèrement). PAS de nouveau modèle
  // téléchargé (aucun risque de licence, contrairement aux modèles
  // pré-entraînés des dépôts de référence, dont certains sont entraînés
  // sur des jeux de données académiques non-commerciaux) — réutilise
  // uniquement des coefficients déjà calculés par MediaPipe pour d'autres
  // besoins (jawOpen, eyeBlink*, voir FaceSignal.blendshapes).
  const prevBlendshapesRef = useRef<Record<string, number> | null>(null)
  const livenessMotionWindowRef = useRef<number[]>([])
  const livenessBlinkWindowRef = useRef<number[]>([])
  /* Étalonnage individuel du regard/de l'orientation de la tête, mesuré
     pendant la capture de la photo de référence (l'étudiant regarde déjà la
     caméra à ce moment). MediaPipe ne peut pas détecter "porte des lunettes"
     directement (pas de classe dédiée) — mais les reflets/déformations des
     verres provoquent un bruit de mesure mesurable sur la position de
     l'iris, propre à chaque étudiant. Comparer à SON écart-type plutôt qu'à
     un seuil fixe absorbe ce bruit (lunettes, strabisme léger, etc.) sans
     perdre en sensibilité sur un vrai détournement du regard, qui reste une
     déviation large et soutenue même après cette marge personnalisée. */
  const gazeBaselineRef = useRef<{ x: number; y: number; spreadX: number; spreadY: number; yaw: number; spreadYaw: number } | null>(null)
  // Exige le MÊME type d'objet sur 2 vérifications consécutives (~5-10s,
  // à chaque tick) avant d'alerter — un objet réellement présent (téléphone,
  // livre, écran) reste visible sur la durée ; une image isolée mal
  // classifiée (reflet, objet du décor confondu un instant) ne se répète pas.
  const consObjectRef = useRef<{ what: string | null; count: number }>({ what: null, count: 0 })
  // Correctif (31/08, retour utilisateur — un téléphone tenu très près/à un
  // angle inhabituel devant la caméra n'a déclenché aucune alerte) : la
  // corroboration YOLO ci-dessus (visionEnrichedTick) ne s'exécute QUE si
  // EfficientDet a déjà lui-même atteint son propre seuil — si EfficientDet
  // ne détecte jamais l'objet (angle/distance/lumière difficiles pour ce
  // modèle plus léger), YOLO n'a alors JAMAIS l'occasion de le voir, malgré
  // ses propres capacités de détection réelles (vérifiées séparément).
  // yoloIndependentTick (cadence propre, plus lente, voir loadAndStart)
  // fait tourner YOLO en véritable second détecteur, indépendamment de ce
  // qu'EfficientDet a vu ou non — comble ce point aveugle structurel sans
  // faire tourner YOLO à la cadence de 5s d'EfficientDet (coût CPU).
  const consYoloIndependentRef = useRef<{ what: string | null; count: number }>({ what: null, count: 0 })
  const yoloObjectIntervalRef = useRef<ReturnType<typeof setInterval>|null>(null)
  /* Phase 6 — détection audio légère (énergie RMS du signal, pas de
     transcription : plus respectueux de la vie privée et bien moins coûteux
     qu'une reconnaissance vocale continue). */
  const audioAnalyserRef = useRef<AnalyserNode|null>(null)
  const audioCtxRef = useRef<AudioContext|null>(null)
  const faceIntervalRef = useRef<ReturnType<typeof setInterval>|null>(null)
  const lastFaceAlertRef= useRef<{no_face:number;multiple:number;mismatch:number}>({no_face:0,multiple:0,mismatch:0})
  const consNoFaceRef   = useRef(0)
  const consMultiRef    = useRef(0)
  const consMismatchRef = useRef(0)
  const refDescRef      = useRef<Float32Array|null>(null)
  // Correctif sécurité (27/08) — gèle la reconnaissance faciale (plus de
  // recapture auto NI de mise à jour EMA du descripteur) dès qu'un mismatch
  // soutenu est signalé, jusqu'à validation humaine explicite du
  // surveillant. Voir identity_mismatch_sustained / identity_manual_verify.
  const identityFrozenRef = useRef(false)
  const [identityUnderReview, setIdentityUnderReview] = useState(false)
  // captureReference() est une closure locale à initFaceDetection() — ce ref
  // l'expose pour que handleTeacherMessage (portée du composant, pas de
  // l'effet) puisse déclencher une ré-capture EXPLICITE après validation
  // humaine (voir 'identity_cleared'), sans jamais le faire seul.
  const captureReferenceFnRef = useRef<(() => void) | null>(null)

  /* ── Chargement ───────────────────────────────────────────────────────── */
  useEffect(() => {
    let cancelled = false
    async function load(attempt = 0) {
      try {
        if (isPreview) {
          const res = await api.get<ExamData & { preview: { seed: number; pages: ServerPaginated } }>(`/api/online_exams/${id}/preview`)
          if (cancelled) return
          setExam(res); examRef.current = res
          setServerPages(res.preview.pages); previewSeedRef.current = res.preview.seed
          startPreview(res)   // directement dans la composition, comme Moodle
          return
        }
        const res = await api.get<ExamData>(`/api/online_exams/${id}/details`)
        if (cancelled) return
        setExam(res); examRef.current = res
        // Examen exigeant l'application CEI Examen (mode kiosque) : on le dit tout de suite, avant toute saisie.
        if (res.require_client && !isCeiClient()) setPhase('client_required')
        else setPhase(isDeviceSupported() || isCeiClient() ? 'instructions' : 'unsupported')
        // Préchargement anticipé du moteur MediaPipe (retour utilisateur du
        // 03/09 : "je veux que ce soit ultra rapide" — la phase env_scan
        // affichait "Chargement du moteur de vérification…" à l'instant même
        // où l'étudiant y arrivait). initProctoringVision() est idempotente
        // (mémorise sa promesse en cours, cf lib/proctoring-vision.ts) : la
        // déclencher ici, dès que l'examen est chargé — pendant que
        // l'étudiant lit les instructions puis accorde caméra/micro/écran,
        // plusieurs secondes avant d'atteindre l'étape env_scan — fait que
        // le modèle est déjà prêt (ou très avancé) à ce moment-là, sans
        // rien changer au comportement si le chargement échoue (repli local
        // puis CDN déjà géré à l'intérieur, jamais bloquant ici).
        // Niveau de surveillance selon le débit RÉEL et le cache (lib/visionTier.ts) : MediaPipe (≈ 23 Mo) n'est préchargé que si
        // la connexion le permet ou si les fichiers sont déjà en cache (coût nul). Sur connexion faible : surveillance allégée,
        // l'examen ne les attend jamais.
        visionPlan().then(plan => {
          visionPlanRef.current = plan
          if (plan.tier >= 3) initProctoringVision().catch(()=>{})
        }).catch(()=>{})
      } catch (e: any) {
        if (cancelled) return
        // Retour #13 — ne pas rebondir systématiquement vers "Mes Notes" sur
        // une erreur transitoire (ex: course avec le rafraîchissement du
        // token juste après une actualisation) ; ne rediriger que sur un
        // refus d'accès confirmé par le serveur, ou après un second essai.
        const accessDenied = e.status === 403 || e.status === 404
        if (!accessDenied && attempt === 0) {
          setTimeout(() => { if (!cancelled) load(1) }, 1200)
          return
        }
        toastErr(e.message || 'Erreur chargement')
        router.push(isPreview ? '/dashboard' : '/dashboard/student')
      }
    }
    load()
    return () => { cancelled = true }
  }, [id, isPreview]) // eslint-disable-line

  /* ── Médias insérés dans le sujet (images/audio) — Notes points 2/15 ───── */
  useEffect(() => {
    const subjectId = exam?.subject_content && typeof exam.subject_content === 'object' ? exam.subject_content.id : null
    if (!subjectId) return
    api.get<{ filename: string; url: string }[]>(`/api/subjects/${subjectId}/media`)
      .then(rows => setMediaMap(Object.fromEntries(rows.filter(r => r.url).map(r => [r.filename, r.url]))))
      .catch(() => {})
  }, [exam])

  /* ── Parser le contenu si pas de questions structurées ───────────────── */
  useEffect(() => {
    if (!exam) return
    if (exam.questions && exam.questions.length > 0) return
    const raw = exam.subject_content
      ? (typeof exam.subject_content === 'object' ? exam.subject_content.content : exam.subject_content as string)
      : null
    if (!raw) return
    setParsedBlocks(parseExamBlocks(raw))
  }, [exam])

  /* ── Mélange aléatoire des questions au démarrage de l'examen ───────── */
  useEffect(() => {
    if (phase !== 'exam') return
    if (!exam?.randomize_questions) return // respecter le réglage professeur (désactivé par défaut)
    // Parsed blocks — mélanger les QCM (ordre + choix), garder les questions ouvertes en place
    if (parsedBlocks.length > 0) {
      const isP1 = (b: ParsedBlock) => P1_TYPES.includes(b.type)
      const qcmBlocks  = fisherYates(parsedBlocks.filter(isP1))
        .map(b => (b.type === 'qcm' || b.type === 'qcm_multi') && b.choices ? { ...b, choices: fisherYates(b.choices) } : b)
      const openBlocks = parsedBlocks.filter(b => !isP1(b))
      setShuffledBlocks([...qcmBlocks, ...openBlocks])
    }
    // Questions structurées — mélanger QCM séparément des ouvertes, mélanger les choix QCM
    const qs = exam?.questions ?? []
    if (qs.length > 0) {
      const qcm  = fisherYates(qs.filter(q => q.question_type === 'qcm' || q.question_type === 'vf'))
        .map(q => ({ ...q, choices: q.choices ? fisherYates(q.choices) : q.choices }))
      const open = fisherYates(qs.filter(q => q.question_type !== 'qcm' && q.question_type !== 'vf'))
      setShuffledQs([...qcm, ...open])
    }
  }, [phase]) // eslint-disable-line

  /* ── « Copie affichée » : l'étudiant n'est compté comme participant que lorsqu'il a RÉELLEMENT sa copie sous les yeux.
     La tentative existe dès le clic sur « Démarrer » ; un étudiant bloqué ensuite (caméra, micro, réseau…) n'a jamais vu l'examen.
     Envoyé une seule fois, avec reprises (le réseau peut flancher justement à ce moment) ; le serveur a deux secours
     (heartbeat de la page d'examen, première sauvegarde de réponses). ─────────────────────────────────────────────── */
  const seenSentRef = useRef(false)
  useEffect(() => {
    if (phase !== 'exam' || isPreview || seenSentRef.current || phoneCamMissing) return
    if (parsedBlocks.length === 0 && shuffledBlocks.length === 0) return            // les questions ne sont pas encore à l'écran
    const attId = attemptRef.current ?? attempt?.id
    if (!attId) return
    // petit délai : on attend que la copie soit réellement peinte (annulé si le rendu se relance avant)
    const t = setTimeout(() => {
      if (seenSentRef.current) return
      seenSentRef.current = true
      let tries = 0
      const post = () => {
        api.post<{elapsed_seconds?: number; closes_in_seconds?: number|null}>(`/api/exam_attempts/${attId}/seen`, {}).then(r => { noteSeenClock(r?.elapsed_seconds); noteCloseIn(r?.closes_in_seconds); logEntryTiming(attId) }).catch((e: unknown) => {
          if ((e as {status?:number})?.status === 409 && (e as {data?:{secondary_camera_required?:boolean}})?.data?.secondary_camera_required) {
            // Le serveur constate l'absence du téléphone : la copie reste masquée (écran de reconnexion) ; elle sera re-déclarée dès son retour
            seenSentRef.current = false; setPhoneCamLinked(false); phoneCamMissRef.current = 3
            flagPhoneCamMissing(attId, true, 'Copie refusée par le serveur : caméra secondaire absente')
            return
          }
          if (++tries < 6 && !sessionEndedRef.current) setTimeout(post, 3000 * tries)
          else seenSentRef.current = false                                           // abandon : le prochain rendu réessaiera
        })
      }
      post()
    }, 400)
    return () => clearTimeout(t)
  }, [phase, parsedBlocks.length, shuffledBlocks.length, attempt?.id, phoneCamMissing]) // eslint-disable-line

  /* ── Pagination façon Moodle calculée côté serveur ───────────────────── */
  useEffect(() => {
    if (phase !== 'exam' || isPreview) return
    const attId = attemptRef.current
    if (!attId) return
    api.get<ServerPaginated>(`/api/exam_attempts/${attId}/paginated`)
      .then(setServerPages)
      .catch(() => {}) // repli silencieux sur le calcul client (parsedBlocks + paginateBlocks)
  }, [phase])

  /* ── Reprise après déconnexion : atterrir sur la première page non
     terminée plutôt que de tout recommencer depuis la page 1 — les réponses
     déjà données (answers) étaient déjà restaurées, mais l'index de page
     revenait toujours à 0, forçant l'étudiant à recliquer sur tout ce qu'il
     avait déjà fait (perte de temps, et paradoxalement une occasion de plus
     de revoir/modifier une partie déjà verrouillée en repassant par "Suiv."). */
  const jumpedToUnansweredRef = useRef(false)
  useEffect(() => {
    if (phase !== 'exam' || jumpedToUnansweredRef.current) return
    // Laisser un court délai pour que la pagination serveur arrive (sinon
    // repli sur le calcul client, déjà disponible synchroniquement).
    const t = setTimeout(() => {
      if (jumpedToUnansweredRef.current) return
      jumpedToUnansweredRef.current = true
      if (!exam) return
      const displayBlocks = shuffledBlocks.length > 0 ? shuffledBlocks : parsedBlocks
      const structuredQs  = shuffledQs.length > 0 ? shuffledQs : (exam.questions ?? [])
      if (structuredQs.length > 0 || displayBlocks.length === 0) return // pas de pagination dans ce cas

      const p1Blocks = serverPages?.p1_blocks ?? displayBlocks.filter(b => P1_TYPES.includes(b.type))
      const p2Items  = serverPages?.p2_items  ?? displayBlocks.filter(b => P2_TYPES.includes(b.type))
      const perPage  = exam.questions_per_page && exam.questions_per_page > 0 ? exam.questions_per_page : Infinity
      const p1Pages  = serverPages?.p1_pages ?? paginateBlocks(p1Blocks, perPage)
      const p2Pages  = serverPages?.p2_pages ?? paginateBlocks(p2Items, perPage)

      function isAnswered(b: ParsedBlock) {
        if (b.type === 'subopen') return b.choices?.some(c => (answers[`pq_${b.num}_${c.letter}`] ?? '').trim() !== '') ?? false
        return answeredAll(b, answers)
      }

      if (!showPart2) {
        const idx = p1Pages.findIndex(page => page.some(b => !isAnswered(b)))
        if (idx > 0) setQcmIdx(idx)
      } else {
        const idx = p2Pages.findIndex(page => page.some(b => b.type !== 'section' && !isAnswered(b)))
        if (idx > 0) setP2PageIdx(idx)
      }
    }, 900)
    return () => clearTimeout(t)
  }, [phase]) // eslint-disable-line

  /* ── Attacher la caméra quand la vidéo est montée ────────────────────── */
  useEffect(() => {
    if (phase !== 'exam') return
    const attach = () => {
      if (videoRef.current && camStream.current && videoRef.current.srcObject !== camStream.current)
        videoRef.current.srcObject = camStream.current
    }
    attach(); const t = setTimeout(attach, 300); return () => clearTimeout(t)
  }, [phase])

  /* ── Nettoyage ────────────────────────────────────────────────────────── */
  useEffect(() => () => {
    ;[timerRef,saveRef,msgPollRef,extraPollRef,faceIntervalRef,heartbeatRef,multiScreenIntervalRef,yoloObjectIntervalRef,previewTimerRef].forEach(r => { if (r.current) clearInterval(r.current) })
    ;[saveRetryTimerRef,submitRetryTimerRef].forEach(r => { if (r.current) clearTimeout(r.current) })
    if (mediaWatchRef.current) { clearTimeout(mediaWatchRef.current); mediaWatchRef.current = null }
    camStream.current?.getTracks().forEach(t => t.stop())
    screenStream.current?.getTracks().forEach(t => t.stop())
    if (lkRoomRef.current) { try { lkRoomRef.current.disconnect() } catch {} }
  }, [])

  /* ── Anti-fraude ──────────────────────────────────────────────────────── */
  useEffect(() => {
    if (phase !== 'exam' || isPreview) return
    const onVis = async () => {
      if (breakActiveRef.current || assistBusy()) return
      if (Date.now()-examEnterTimeRef.current<IGNORE_FOCUS_EVENTS_MS) return
      if (!document.hidden) return
      if (blurTimerRef.current) { clearTimeout(blurTimerRef.current); blurTimerRef.current = null; void declareBlur() }      // onglet réellement masqué : aucune tolérance (comme avant)
      const next = tabCount + 1; setTabCount(next)
      setRiskScore(r => Math.min(r + 10, 100))
      setAlertsDetect(a => [{type:'tab',msg:`Changement d'onglet (${next})`,at:new Date().toLocaleTimeString('fr-FR')},...a])
      warnDetect(`Attention : changement d'onglet détecté (${next}/${examRef.current?.max_tab_switches??3})`)
      setFocusLost(true)
      const aId = attemptRef.current
      if (aId) {
        // Le serveur décide seul de bannir ou non (selon auto_ban_enabled) —
        // on ne force plus jamais la soumission côté client sur un simple
        // compteur local : ça bannissait même quand le prof n'avait rien activé.
        try { await logActivity(aId,'tab_switch',`Changement onglet ${next}`) } catch {}
        try { await logProctoring(aId,'tab_switch',`Changement onglet ${next}`) } catch {}
      }
    }
    // Perte de focus confirmée (au-delà de la tolérance) : compte, alerte, journal — comme avant.
    const declareBlur = async () => {
      if (sessionEndedRef.current || breakActiveRef.current || assistBusy()) return
      if (document.hasFocus() && !document.hidden) { traceBlip(); return }      // le focus est revenu entre-temps : simple interruption
      const next = tabCount + 1; setTabCount(next)
      setRiskScore(r => Math.min(r + 10, 100))
      setAlertsDetect(a => [{type:'blur',msg:`Perte de focus détectée (${next})`,at:new Date().toLocaleTimeString('fr-FR')},...a])
      warnDetect(`Attention : perte de focus détectée (${next}/${examRef.current?.max_tab_switches??3})`)
      setFocusLost(true)
      const aId = attemptRef.current
      if (aId) {
        try { await logActivity(aId,'window_blur','Perte de focus fenêtre') } catch {}
        try { await logProctoring(aId,'window_blur','Perte de focus fenêtre') } catch {}
      }
    }
    const traceBlip = () => {
      const aId = attemptRef.current
      const sec = Math.round((Date.now()-lastBlurAtRef.current)/100)/10
      if (aId) logActivity(aId,'focus_blip',`Interruption brève du focus (${sec} s), rétablie`).catch(()=>{})
    }
    const onBlur = () => {
      // Filet de sécurité pour un basculement trop rapide (bascule OS, fenêtre partiellement recouverte) : visibilitychange ne se déclenche pas toujours alors que le
      // focus de la fenêtre est perdu immédiatement. La perte n'est déclarée qu'après BRIEF_FOCUS_LOSS_MS (barre de partage d'écran du navigateur, notification système…).
      if (sessionEndedRef.current || breakActiveRef.current || assistBusy()) return
      if (Date.now()-examEnterTimeRef.current<IGNORE_FOCUS_EVENTS_MS) return
      lastBlurAtRef.current = Date.now()
      if (blurTimerRef.current) return
      blurTimerRef.current = setTimeout(() => { blurTimerRef.current = null; void declareBlur() }, BRIEF_FOCUS_LOSS_MS)
    }
    const onFocus = () => {
      if (!blurTimerRef.current) return
      clearTimeout(blurTimerRef.current); blurTimerRef.current = null
      traceBlip()
    }
    const noCtx  = (e:MouseEvent)     => { if (!examRef.current?.enable_right_click) e.preventDefault() }
    // Copier/coller/couper étaient bloqués (si desactivé côté examen) sans
    // jamais être journalisés comme preuve — même une tentative BLOQUÉE
    // (ou autorisée si enable_copy_paste) mérite de rester dans le journal
    // de surveillance, au même titre que les autres actions navigateur.
    const clipEvent = (kind:'copy'|'paste'|'cut') => (e:ClipboardEvent) => {
      if (breakActiveRef.current) return
      const blocked = !examRef.current?.enable_copy_paste
      if (blocked) { e.preventDefault(); warning('Copier/coller désactivé') }
      const aId = attemptRef.current
      if (aId) {
        const evt = `${kind}_attempt`
        logActivity(aId,evt,`${kind} ${blocked?'bloqué':'autorisé'}`).catch(()=>{})
        logProctoring(aId,evt,`${kind} ${blocked?'bloqué':'autorisé'}`).catch(()=>{})
      }
    }
    const noCopy = clipEvent('copy')
    const noPaste = clipEvent('paste')
    const noCut  = clipEvent('cut')
    // Signal faible (souris quittant la fenêtre) — pas d'alerte visible ni
    // de blocage, juste une trace pour le journal, cohérent avec la
    // sévérité "faible" de ce signal dans les systèmes de surveillance de
    // référence.
    const onMouseLeave = () => {
      if (sessionEndedRef.current || breakActiveRef.current) return
      const aId = attemptRef.current
      if (aId) { logActivity(aId,'mouse_left_window','Curseur sorti de la fenêtre').catch(()=>{}); logProctoring(aId,'mouse_left_window','Curseur sorti de la fenêtre').catch(()=>{}) }
    }
    const noKey  = (e:KeyboardEvent)  => {
      if (breakActiveRef.current) return
      if (e.key==='F12'||(e.ctrlKey&&e.shiftKey&&['I','J','C'].includes(e.key))||(e.ctrlKey&&e.key==='u')) {
        e.preventDefault()
        const aId = attemptRef.current
        if (aId) { logActivity(aId,'devtools_attempt','Tentative outils dev').catch(()=>{}); logProctoring(aId,'devtools_attempt','Tentative outils dev').catch(()=>{}) }
        setAlertsDetect(a => [{type:'devtools',msg:'Accès outils développeur bloqué',at:new Date().toLocaleTimeString('fr-FR')},...a])
      }
    }
    const onFs = () => {
      if (breakActiveRef.current) return
      // Application CEI Examen : le plein écran est tenu par le client lui-même (mode kiosque, Échap bloqué), pas par l'API plein écran de la page —
      // sinon une touche Échap faisait apparaître « Revenir à l'examen » alors que le poste est déjà verrouillé.
      if (isCeiClient()) return
      if (Date.now()-examEnterTimeRef.current<IGNORE_FOCUS_EVENTS_MS) return
      if (!document.fullscreenElement && !sessionEndedRef.current) {
        if (fsPollGuardRef.current) return // déjà signalé, en attente du clic "Revenir à l'examen"
        // Sortie du plein écran qui accompagne une interruption brève du focus (barre de partage d'écran du navigateur) : pas une violation, seulement une invitation à reprendre
        // le plein écran. Sans interruption (touche Échap, bouton du navigateur) ou au-delà de SOFT_FS_RETURN_MS : violation, comme avant.
        const interrupted = blurTimerRef.current !== null || Date.now()-lastBlurAtRef.current < BRIEF_FOCUS_LOSS_MS
        if (interrupted && Date.now() >= softFsUntilRef.current) softFsUntilRef.current = Date.now() + SOFT_FS_RETURN_MS
        if (Date.now() < softFsUntilRef.current) { setSoftFsPrompt(true); return }
        setSoftFsPrompt(false)
        fsPollGuardRef.current = true
        setRiskScore(r => Math.min(r + 10, 100))
        setFocusLost(true)
        const aId = attemptRef.current
        if (aId) {
          logActivity(aId,'fullscreen_exit','Plein écran quitté').catch(()=>{})
          // Manquait auparavant : seul tab_switch alimentait le score de
          // risque, une sortie de plein écran ne comptait pas dessus.
          logProctoring(aId,'fullscreen_exit','Plein écran quitté').catch(()=>{})
        }
        setAlertsDetect(a => [{type:'fs',msg:'Plein écran quitté',at:new Date().toLocaleTimeString('fr-FR')},...a])
      } else if (document.fullscreenElement) {
        fsPollGuardRef.current = false
        softFsUntilRef.current = 0; setSoftFsPrompt(false)
      }
    }
    // Filet de sécurité — une PWA installée (fenêtre autonome, sans onglet)
    // ne déclenche pas toujours fullscreenchange/blur de façon fiable selon
    // le navigateur/OS (constaté : élèves en PWA échappant à la détection
    // alors que le même examen dans un onglet de navigateur normal est bien
    // surveillé). Contrairement aux events ci-dessus qui ne réagissent qu'à
    // un CHANGEMENT d'état, ce sondage vérifie l'état RÉEL toutes les 4s —
    // il détecte donc aussi le cas où le plein écran n'a jamais été atteint
    // du tout (échec silencieux de requestFullscreen), pas seulement une
    // sortie après coup.
    const pollState = () => {
      if (sessionEndedRef.current || breakActiveRef.current || assistBusy()) return
      if (Date.now()-examEnterTimeRef.current<IGNORE_FOCUS_EVENTS_MS) return
      onFs()
      if (!document.hasFocus()) {
        if (blurTimerRef.current) return           // interruption en cours : la tolérance décide
        if (focusPollGuardRef.current) return
        focusPollGuardRef.current = true
        const next = tabCount + 1; setTabCount(next)
        setRiskScore(r => Math.min(r + 10, 100))
        setAlertsDetect(a => [{type:'blur',msg:`Perte de focus détectée (${next})`,at:new Date().toLocaleTimeString('fr-FR')},...a])
        warnDetect(`Attention : perte de focus détectée (${next}/${examRef.current?.max_tab_switches??3})`)
        setFocusLost(true)
        const aId = attemptRef.current
        if (aId) {
          logActivity(aId,'window_blur','Perte de focus fenêtre (détection périodique)').catch(()=>{})
          logProctoring(aId,'window_blur','Perte de focus fenêtre (détection périodique)').catch(()=>{})
        }
      } else {
        focusPollGuardRef.current = false
      }
    }
    const pollTimer = setInterval(pollState, 4000)
    // Dissuasion à la fermeture d'onglet/navigation — c'est la limite dure du
    // navigateur : AUCUN site web ne peut techniquement empêcher un onglet de
    // se fermer (restriction de sécurité volontaire, valable pour Chrome,
    // Firefox, Safari, Edge — sinon un site malveillant pourrait piéger un
    // visiteur). Le seul mécanisme que le web autorise est cette boîte de
    // dialogue native, non stylable et non contournable par le site, que le
    // navigateur affiche lui-même et que l'étudiant peut toujours choisir de
    // confirmer pour partir quand même. La dissuasion réelle contre une sortie
    // volontaire reste donc procédurale : détection (tab_switch/window_blur/
    // fullscreen_exit ci-dessus) + comptage des violations + bannissement
    // selon le seuil fixé par l'enseignant — pas un verrou technique.
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (sessionEndedRef.current) return
      e.preventDefault()
      e.returnValue = ''
    }
    // Retour DFIP #10 — "mouvement brusque" : si l'étudiant confirme la
    // fermeture malgré l'avertissement ci-dessus (ou ferme trop vite pour
    // qu'un fetch() normal aboutisse — Alt+F4, fermeture de la fenêtre),
    // pagehide est le signal le plus fiable qu'une page est réellement en
    // train de se décharger. L'appel passe par postBeacon (fetch keepalive)
    // plutôt que logActivity/logProctoring habituels : une requête fetch()
    // normale est annulée par le navigateur au déchargement de page, donc le
    // signal serait silencieusement perdu sans ce canal dédié.
    const onPageHide = () => {
      if (sessionEndedRef.current) return
      const aId = attemptRef.current
      if (!aId) return
      api.postBeacon(`/api/exam_attempts/${aId}/log_activity`,{event_type:'tab_closed',event_data:'Page fermée/quittée pendant la composition'})
      api.postBeacon(`/api/exam_attempts/${aId}/proctoring_event`,{event_type:'tab_closed',event_data:'Page fermée/quittée pendant la composition'})
    }
    document.addEventListener('visibilitychange',onVis); document.addEventListener('contextmenu',noCtx)
    document.addEventListener('copy',noCopy); document.addEventListener('paste',noPaste); document.addEventListener('cut',noCut)
    document.addEventListener('keydown',noKey); document.addEventListener('fullscreenchange',onFs)
    window.addEventListener('blur',onBlur); window.addEventListener('focus',onFocus); window.addEventListener('beforeunload',onBeforeUnload)
    window.addEventListener('pagehide',onPageHide)
    document.documentElement.addEventListener('mouseleave',onMouseLeave)
    return () => {
      document.removeEventListener('visibilitychange',onVis); document.removeEventListener('contextmenu',noCtx)
      document.removeEventListener('copy',noCopy); document.removeEventListener('paste',noPaste); document.removeEventListener('cut',noCut)
      document.removeEventListener('keydown',noKey); document.removeEventListener('fullscreenchange',onFs)
      window.removeEventListener('blur',onBlur); window.removeEventListener('focus',onFocus); window.removeEventListener('beforeunload',onBeforeUnload)
      if (blurTimerRef.current) { clearTimeout(blurTimerRef.current); blurTimerRef.current = null }
      window.removeEventListener('pagehide',onPageHide)
      document.documentElement.removeEventListener('mouseleave',onMouseLeave)
      clearInterval(pollTimer)
    }
  }, [phase,tabCount]) // eslint-disable-line

  /* ── Connectivité réseau ──────────────────────────────────────────────────
     Signalement informatif (jamais compté comme suspect — une coupure
     réseau n'est pas une tentative de fraude) : bannière rassurante côté
     étudiant, log pour que le professeur voie qu'une éventuelle alerte
     concomitante peut avoir une cause réseau plutôt qu'une triche, et
     relance immédiate de la sauvegarde dès le retour de connexion plutôt
     que d'attendre le prochain cycle de 30s. */
  useEffect(() => {
    if (phase !== 'exam') return
    const onOffline = () => {
      setNetworkOffline(true)
      const aId = attemptRef.current
      if (aId) logActivity(aId,'network_disconnected','Connexion réseau perdue').catch(()=>{})
    }
    const onOnline = () => {
      setNetworkOffline(false)
      const aId = attemptRef.current
      if (aId) {
        logActivity(aId,'network_reconnected','Connexion réseau rétablie').catch(()=>{})
        doAutoSave(aId)
      }
    }
    if (!navigator.onLine) onOffline()
    window.addEventListener('offline',onOffline)
    window.addEventListener('online',onOnline)
    return () => {
      window.removeEventListener('offline',onOffline)
      window.removeEventListener('online',onOnline)
    }
  }, [phase]) // eslint-disable-line

  /* Sauvegarde locale (localStorage) en complément de l'auto-save serveur —
     si la connexion tombe assez longtemps pour qu'aucune sauvegarde serveur
     n'aboutisse ET que l'onglet se ferme/plante dans cet intervalle, ce
     brouillon local reste le seul filet de récupération. Restauré et fusionné
     au retour dans doStartExam/submitAccessCode (voir restoreAnswersWithLocalDraft). */
  useEffect(() => {
    const aId = attemptRef.current
    if (!aId || phase !== 'exam') return
    const t = setTimeout(() => {
      try { localStorage.setItem(`cei_exam_draft_${aId}`, JSON.stringify({ answers: answersRef.current, ts: Date.now() })) } catch {}
    }, 1000)
    return () => clearTimeout(t)
  }, [answers, phase])

  /* Surveillance CONTINUE (pas juste au moment des permissions) de la
     qualité réseau — dès qu'elle se dégrade, on réduit la charge que la
     plateforme fait elle-même peser sur la bande passante de l'étudiant
     (vidéo de surveillance, captures) pour ne jamais entraver sa capacité
     à simplement enregistrer/soumettre ses réponses, qui reste toujours
     prioritaire sur la fidélité de la surveillance. */
  useEffect(() => {
    if (phase !== 'exam') return
    const conn = (navigator as any).connection
    if (!conn) return // API absente (Firefox/Safari) — comportement normal, pas de dégradation possible à détecter
    let lastSwitch = 0
    function evaluate() {
      // Hystérésis : l'estimation de débit du navigateur oscille souvent
      // autour du seuil sur les réseaux mobiles ; sans cela le mode basculait
      // en permanence. Retour au mode normal seulement au-dessus de 0,8 Mb/s
      // et au plus un changement toutes les 20 s.
      const flagsPoor = ['slow-2g','2g'].includes(conn.effectiveType) || !!conn.saveData
      const wasPoor = networkQualityRef.current === 'poor'
      const poor = flagsPoor || (wasPoor ? conn.downlink < 0.8 : conn.downlink < 0.5)
      const next: 'good'|'poor' = poor ? 'poor' : 'good'
      if (next === networkQualityRef.current) return
      if (Date.now() - lastSwitch < 20_000 && lastSwitch !== 0) return
      lastSwitch = Date.now()
      networkQualityRef.current = next
      setNetworkQuality(next)
      const aId = attemptRef.current
      if (next === 'poor') {
        warning('Connexion lente détectée — qualité vidéo réduite pour préserver votre bande passante')
        if (aId) logActivity(aId,'low_bandwidth_mode','Mode basse bande passante activé').catch(()=>{})
      } else if (aId) {
        logActivity(aId,'low_bandwidth_mode_ended','Connexion redevenue correcte — qualité normale rétablie').catch(()=>{})
      }
      applyBandwidthMode()
    }
    evaluate()
    conn.addEventListener?.('change', evaluate)
    // Réévaluation périodique : un changement ignoré par le délai de 20 s
    // ci-dessus serait sinon pris en compte seulement au prochain événement.
    const iv = setInterval(evaluate, 10_000)
    return () => { conn.removeEventListener?.('change', evaluate); clearInterval(iv) }
  }, [phase]) // eslint-disable-line

  /* ── Démarrer ─────────────────────────────────────────────────────────── */
  /* Restaure les réponses serveur puis fusionne un éventuel brouillon local
     plus récent (localStorage) — protège contre le cas où la dernière
     sauvegarde serveur a échoué (coupure réseau) et où l'onglet a ensuite
     été fermé/a planté avant de pouvoir réessayer : sans ce filet, ces
     réponses seraient silencieusement perdues à la reprise. Le brouillon
     local est toujours prioritaire (il reflète la frappe la plus récente),
     et une sauvegarde est immédiatement retentée pour que le serveur
     rattrape l'écart dès que possible. */
  function restoreAnswersWithLocalDraft(attemptId:number, rawAnswers:any) {
    let serverAnswers:Record<string,string> = {}
    try { const p = typeof rawAnswers==='string'?JSON.parse(rawAnswers):rawAnswers; serverAnswers = p||{} } catch {}
    let merged = serverAnswers
    try {
      const draft = localStorage.getItem(`cei_exam_draft_${attemptId}`)
      if (draft) {
        const { answers: localAnswers } = JSON.parse(draft)
        if (localAnswers && typeof localAnswers==='object') {
          merged = { ...serverAnswers, ...localAnswers }
          if (JSON.stringify(merged)!==JSON.stringify(serverAnswers)) {
            setTimeout(()=>doAutoSave(attemptId), 500)
          }
        }
      }
    } catch {}
    setAnswers(merged)
    if (merged.__qcm_locked==='1') setShowPart2(true)
  }

  async function doStartExam() {
    setStarting(true)
    try {
      if (isCeiClient() && !isPreview && !(await closeAppsAtStart())) { setStarting(false); return }
      // Application CEI Examen : poignée de main signée AVANT le démarrage (exigée par le serveur si l'examen l'impose)
      let clientVm = false
      if (isCeiClient()) {
        const proof = await proveCeiClient(Number(id))
        if (!proof.ok && proof.outdated && getCeiClient()?.updateNow) {
          // Version de l'application trop ancienne : elle se met à jour toute seule (puis redémarre) — l'étudiant rouvre ensuite l'examen
          toastErr("Votre application CEI Examen est trop ancienne : mise à jour automatique en cours, elle va redémarrer.")
          getCeiClient()?.updateNow?.().catch(() => {}); setStarting(false); return
        }
        if (!proof.ok && (examRef.current?.require_client || proof.refused)) { toastErr(proof.error || "Vérification de l'application impossible"); setStarting(false); return }
        clientVm = !!proof.vm
      }
      const res = await api.post<{attempt:Attempt}>(`/api/online_exams/${id}/start`,{})
      const att=res.attempt; setAttempt(att); noteAttemptClock(att); attemptRef.current=att.id; if(!entryStartRef.current) entryStartRef.current=Date.now()
      if (isCeiClient()) {
        // Le client prend le contrôle du poste dès maintenant (permissions, scan, composition) jusqu'à la fin de l'examen
        getCeiClient()?.enterExamMode({
          maxMinutes: (examRef.current?.duration_minutes ?? 120) + (att.extra_minutes ?? 0),
          examId: Number(id), userId: user?.id,
          allowedSites: examRef.current?.client_allowed_sites ?? [], allowedApps: examRef.current?.client_allowed_apps ?? [],
        }).catch(() => {})
        if (clientVm) logActivity(att.id, 'client_vm_detected', 'machine virtuelle détectée par le client')
        // Version de l'application consignée (informatif, aucun effet sur le score) : permet de savoir, après coup, si un partage d'écran incomplet vient d'une version ancienne.
        getCeiClient()?.info?.().then(i => {
          if (!i?.version) return
          const old = versionLt(i.version, CLIENT_SCREEN_SHARE_MIN)
          logActivity(att.id, old ? 'client_old_version' : 'client_version',
            old ? `Application CEI Examen ${i.version} (${i.platform}) : version ancienne, le partage d'écran peut ne pas montrer la copie d'examen (mise à jour ${CLIENT_SCREEN_SHARE_MIN} requise)`
                : `Application CEI Examen ${i.version} (${i.platform})`).catch(() => {})
        }).catch(() => {})
      }
      extraMinRef.current=att.extra_minutes??0
      if (att.answers) restoreAnswersWithLocalDraft(att.id, att.answers)
      setPhase('permissions')
    } catch (e:any) {
      if (e?.data?.biometric_required) {
        if (e.data.enrolled === false) { router.push(`/biometric-enroll?redirect=/exam/${id}`); return }
        setBiometricRequired(true)
        initBiometricCheck()
      } else if (e?.data?.client_required) {
        setPhase('client_required')
      } else if (e?.data?.code_required) {
        setCodeRequired(true)
        if (e.data.code) { setAccessCode(e.data.code); setPastedCode(e.data.code) }      // déjà saisi : l'étudiant n'a plus qu'à cliquer sur « Reprendre »
      } else toastErr(e.message||"Impossible de démarrer l'examen")
    }
    finally { setStarting(false) }
  }

  /* ── Vérification biométrique ───────────────────────────────────────── */
  async function initBiometricCheck() {
    try {
      setBioStatusMsg('Ouverture de la caméra…')
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 } } })
      bioStreamRef.current = stream
      if (bioVideoRef.current) { bioVideoRef.current.srcObject = stream; await bioVideoRef.current.play().catch(()=>{}) }
      setBioStatusMsg('Chargement du modèle de reconnaissance…')
      await loadFaceApi()
      // Absorbe ici le coût de compilation shader du tout premier passage
      // (voir warmupFaceApi) — pendant le chargement, pas au clic sur
      // "Vérifier mon identité", qui doit rester rapide.
      if (bioVideoRef.current) await warmupFaceApi(bioVideoRef.current)
      setBioStatusMsg('Regardez la caméra pour être identifié')
    } catch (e:any) {
      toastErr(e.message || 'Impossible de préparer la vérification')
    }
  }

  function stopBiometricCamera() {
    bioStreamRef.current?.getTracks().forEach(t=>t.stop())
    bioStreamRef.current = null
  }

  async function onBiometricFailure() {
    const next = bioFailCount + 1
    setBioFailCount(next)
    if (next >= 3) {
      stopBiometricCamera()
      setShowBiometricCall(true)
    } else {
      toastErr(`Non reconnu — vérifiez votre éclairage (évitez le contre-jour) et réessayez (${next}/3)`)
    }
  }

  async function verifyFaceAndResume() {
    if (!bioVideoRef.current) return
    setBioBusy(true)
    try {
      setBioStatusMsg('Vérification…')
      const result = await captureSingleDescriptor(bioVideoRef.current)
      if (!result) { toastErr('Aucun visage détecté — repositionnez-vous face à la caméra et évitez le contre-jour'); setBioBusy(false); return }
      const res = await api.post<{match:boolean}>('/api/biometric/verify/face', { descriptor: result.descriptor })
      if (res.match) {
        stopBiometricCamera()
        setBiometricRequired(false)
        setBioFailCount(0)
        await doStartExam()
      } else {
        await onBiometricFailure()
      }
    } catch (e:any) {
      toastErr(e.message || 'Échec de la vérification')
    } finally {
      setBioBusy(false)
    }
  }

  // Le surveillant/superviseur/professeur valide manuellement l'identité pendant
  // l'appel (BiometricCallModal) → le flag Redis est posé côté serveur ; on
  // retente périodiquement doStartExam() pour détecter cette validation.
  useEffect(() => {
    if (!showBiometricCall) return
    const interval = setInterval(() => { doStartExam() }, 5000)
    return () => clearInterval(interval)
  }, [showBiometricCall]) // eslint-disable-line

  useEffect(() => {
    if (attempt) { setShowBiometricCall(false); setBiometricRequired(false) }
  }, [attempt])

  // Synchronise le badge "caméra secondaire" avec l'état réel côté serveur —
  // au chargement (téléphone resté connecté d'une session précédente,
  // examen repris) ET en continu pendant la composition (toutes les 20s),
  // pour détecter une déconnexion du téléphone en cours d'examen (WiFi
  // coupé, appareil éteint…) sans attendre que l'étudiant rouvre la modale.
  // Une déconnexion ne compte jamais comme une fraude (même politique que
  // pour la caméra principale) — seulement une notification non bloquante,
  // et le badge devient cliquable pour permettre une reconnexion sans
  // quitter l'examen (retour utilisateur du 25/08).
  useEffect(() => { phoneCamOkRef.current = phoneCamLinked || phoneCamWaived }, [phoneCamLinked, phoneCamWaived])
  // Avant l'entrée dans l'examen (caméra qui bloque, scan qui n'aboutit pas…) le heartbeat ne tourne pas : sondage dédié, dans l'application seulement.
  useEffect(() => {
    if (!attempt?.id || phase === 'exam' || phase === 'submitted' || isPreview || !isCeiClient()) return
    const aId = attempt.id
    let stop = false
    const poll = () => api.get<{code?:string|null}>(`/api/exam_attempts/${aId}/client_exit_code/mine`).then(r => { if (!stop) applyExitCode(aId, r?.code ?? null) }).catch(()=>{})
    const iv = setInterval(poll, 15000)
    return () => { stop = true; clearInterval(iv) }
  }, [attempt?.id, phase]) // eslint-disable-line
  const flagPhoneCamMissing = (aId:number, missing:boolean, why:string) => {
    if (phoneCamMissingRef.current === missing) return
    phoneCamMissingRef.current = missing
    setPhoneCamMissing(missing)
    logActivity(aId, missing ? 'secondary_camera_missing' : 'secondary_camera_restored', why).catch(()=>{})
  }
  useEffect(() => {
    if (!attempt?.id || !exam?.allow_secondary_camera) return
    let cancelled = false
    const aId = attempt.id
    const check = () => {
      api.get<{linked:boolean; unknown?:boolean; waived?:boolean}>(`/api/exam_attempts/${aId}/phone_camera/status`)
        .then(st => {
          if (cancelled) return
          if (st.unknown) return                 // LiveKit injoignable côté serveur : on ne sait pas — jamais bloquer pour un incident du serveur
          setPhoneCamWaived(!!st.waived)
          setPhoneCamLinked(prev => {
            if (prev && !st.linked && !st.waived && phase === 'exam') {
              warning('Caméra secondaire déconnectée — reconnectez-la, la copie sera masquée si elle reste absente')
            }
            return st.linked
          })
          if (phase !== 'exam') return
          if (st.linked || st.waived) {
            phoneCamMissRef.current = 0
            flagPhoneCamMissing(aId, false, 'Caméra secondaire reconnectée')
          } else if (++phoneCamMissRef.current >= 3) {          // 3 constats d'absence de suite (≈ 1 min) : une coupure de quelques secondes ne bloque pas
            flagPhoneCamMissing(aId, true, 'Caméra secondaire absente depuis plus d\'une minute — copie masquée jusqu\'à la reconnexion')
          }
        })
        .catch(() => {})
    }
    check()
    if (phase !== 'exam' && phase !== 'env_scan') return
    // 5 s avant l'examen et pendant l'écran de reconnexion (une dispense du surveillant ou le retour du téléphone se voit aussitôt), 20 s sinon
    const iv = setInterval(check, phase === 'env_scan' || phoneCamMissing ? 5000 : 20000)
    return () => { cancelled = true; clearInterval(iv) }
  }, [attempt?.id, exam?.allow_secondary_camera, phase, phoneCamMissing]) // eslint-disable-line

  async function submitAccessCode() {
    if (!pastedCode.trim()) { toastErr('Collez le code affiché ci-dessus.'); return }
    setSubmittingCode(true)
    try {
      const res = await api.post<{attempt:Attempt}>(`/api/online_exams/${id}/start`, { access_code: pastedCode.trim() })
      const att=res.attempt; setAttempt(att); noteAttemptClock(att); attemptRef.current=att.id; if(!entryStartRef.current) entryStartRef.current=Date.now()
      extraMinRef.current=att.extra_minutes??0
      if (att.answers) restoreAnswersWithLocalDraft(att.id, att.answers)
      setCodeRequired(false)
      setPhase('permissions')
    } catch (e:any) {
      // Filet de sécurité : la preuve biométrique (valable 180s) a pu expirer
      // entre l'affichage de cet écran et le clic sur "Reprendre" — redirige
      // vers la vérification plutôt que d'afficher un message confus alors
      // que l'écran de code reste affiché sans action possible.
      if (e?.data?.biometric_required) {
        setCodeRequired(false)
        setBiometricRequired(true)
        initBiometricCheck()
        return
      }
      if (e?.data?.code) setAccessCode(e.data.code)
      setPastedCode('')
      toastErr(e.message||'Code invalide')
    }
    finally { setSubmittingCode(false) }
  }

  /* ── Permissions ──────────────────────────────────────────────────────── */
  async function requestAllPermissions() {
    setPermError(''); setPermBusy(true)
    setPermCam('loading'); setPermMic('loading')
    try {
      // Contrainte "ideal" (souple) plutôt que "min" (stricte) : une exigence
      // stricte ferait échouer getUserMedia avec OverconstrainedError sur
      // les webcams bas de gamme incapables de l'atteindre, alors que le
      // besoin réel est de signaler une qualité insuffisante, pas de
      // bloquer l'accès à l'examen pour une contrainte matérielle.
      const stream = await navigator.mediaDevices.getUserMedia({video:{width:{ideal:640},height:{ideal:480}},audio:true})
      camStream.current=stream; setCamOn(true); setMicOn(true); setPermCam('ok'); setPermMic('ok')
      const track = stream.getVideoTracks()[0]
      const settings = track?.getSettings?.()
      if(settings?.width && settings?.height && (settings.width<480||settings.height<360)) {
        setAlerts(a=>[{type:'camera_quality',msg:`Résolution caméra faible (${settings.width}×${settings.height})`,at:new Date().toLocaleTimeString('fr-FR')},...a])
        const aId = attemptRef.current
        if(aId) {
          logActivity(aId,'low_camera_quality',`Résolution caméra faible: ${settings.width}x${settings.height}`).catch(()=>{})
          logProctoring(aId,'low_camera_quality',`Résolution caméra faible: ${settings.width}x${settings.height}`).catch(()=>{})
        }
      }
      // Bande passante minimale : l'API Network Information (non
      // universelle — absente sur Firefox/Safari, d'où la vérification
      // optionnelle) donne une estimation grossière mais suffisante pour
      // avertir avant le début de l'examen plutôt que de découvrir le
      // problème pendant l'épreuve.
      const conn = (navigator as any).connection
      if (conn && (conn.downlink < 0.5 || ['slow-2g','2g'].includes(conn.effectiveType))) {
        setAlerts(a=>[{type:'network_quality',msg:`Connexion lente détectée (${conn.effectiveType}, ${conn.downlink} Mbps)`,at:new Date().toLocaleTimeString('fr-FR')},...a])
        warning('Connexion Internet lente détectée — cela peut ralentir la sauvegarde de vos réponses.')
      }
    } catch (e:any) {
      setPermCam('error'); setPermMic('error')
      setPermError(mediaHelp(e))                       // cause précise et geste à faire (voir lib/mediaHelp.ts), plus le message générique
      const aId=attemptRef.current; if(aId&&Date.now()-lastPermLogRef.current>30_000){ lastPermLogRef.current=Date.now(); logActivity(aId,'permission_error',JSON.stringify({step:'camera_micro',error:e?.name||'inconnue'})).catch(()=>{}) }
      setPermBusy(false); return
    }
    setPermScreen('loading')
    try {
      const ss = await (navigator.mediaDevices as any).getDisplayMedia({video:{cursor:'always',displaySurface:'monitor'},preferCurrentTab:false,audio:false})
      const track=ss.getVideoTracks()[0]; const surface=track?.getSettings?.()?.displaySurface
      // Dans l'application CEI Examen c'est le CLIENT qui choisit ce qui est partagé (écran, ou la page d'examen elle-même en mode « page ») : aucun choix de l'étudiant à contrôler.
      if (!isCeiClient()&&surface!==undefined&&surface!=='monitor') {
        track.stop(); setPermScreen('error')
        setPermError("Vous avez partagé une fenêtre ou un onglet. Cliquez sur « Réessayer », choisissez « Écran entier » (et non une fenêtre) puis cliquez sur « Partager ».")
        setPermBusy(false); return
      }
      screenStream.current=ss; setPermScreen('ok'); setScreenOn(true)
      track.addEventListener('ended',()=>{
        setScreenOn(false)
        setAlerts(a=>[{type:'screen',msg:"Partage d'écran interrompu",at:new Date().toLocaleTimeString('fr-FR')},...a])
        const aId=attemptRef.current; if(aId){logActivity(aId,'screen_share_stopped',"Partage d'écran interrompu").catch(()=>{})}
      })
    } catch (e:any) {
      setPermScreen('error')
      setPermError(screenHelp(e))
      const aId=attemptRef.current; if(aId&&Date.now()-lastPermLogRef.current>30_000){ lastPermLogRef.current=Date.now(); logActivity(aId,'permission_error',JSON.stringify({step:'screen',error:e?.name||'inconnue'})).catch(()=>{}) }
      setPermBusy(false); return
    }
    setPermBusy(false)
    // Le scan de l'environnement est désormais optionnel, choisi par le
    // professeur à la création de l'examen (opt-in, décoché par défaut pour
    // tout nouvel examen — voir OnlineExam.run_environment_scan côté
    // backend). Mais la phase 'env_scan' reste aussi le seul endroit où le
    // couplage obligatoire de la caméra secondaire est proposé/bloqué
    // (needsPhoneCam plus bas) — la sauter entièrement quand le scan est
    // désactivé laissait passer les examens à caméra secondaire sans jamais
    // demander le couplage (régression repérée le 03/09). On y entre donc
    // aussi quand allow_secondary_camera est vrai, même sans scan — le rendu
    // de la phase adapte alors son contenu (voir plus bas, envScanEnabled).
    if (examRef.current?.run_environment_scan || examRef.current?.allow_secondary_camera) setPhase('env_scan')
    else enterExam()
  }

  /* ── Phase 1 : scan environnement 360° ────────────────────────────────────
     Avant d'entrer dans l'examen, demande à l'étudiant de balayer lentement
     la pièce à la caméra pour vérifier l'absence d'une autre personne —
     pratique standard chez les plateformes commerciales de surveillance
     (confirmé chez Evaluo : "le candidat est invité à réaliser une courte
     vidéo de son environnement"). */
  const SCAN_DURATION_MS = 8000
  async function runEnvironmentScan() {
    setEnvScanStatus('loading_ai'); setEnvScanProgress(0); setEnvScanMaxPeople(0)
    // YOLO26n (31/08, retour utilisateur : "je veux que Yolo participe aussi
    // au scan de l'environnement") — lancé en parallèle dès le début du
    // scan pour maximiser ses chances d'être prêt avant la fin des 8s
    // (chargement mesuré ~11s la première fois, voir lib/yolo-detector.ts).
    // Non bloquant : s'il n'est pas prêt à temps, le scan continue avec
    // EfficientDet seul comme avant (isYoloReady() garde chaque usage aval).
    // Correctif montée en charge (31/08) : ni tenté sur une connexion déjà
    // faible (isConnectionPoor — EfficientDet seul suffit), ni déclenché à
    // l'instant précis où tous les étudiants d'un même examen programmé
    // démarrent leur scan (yoloLoadJitterMs — étale la demande sur le
    // serveur au lieu d'un pic synchronisé, voir en-tête de ces fonctions).
    // Niveau de surveillance selon le débit réel (lib/visionTier.ts) : sur connexion faible, le scan de la pièce (MediaPipe,
    // ≈ 23 Mo) n'est PAS tenté — l'étudiant n'attend jamais un téléchargement pour entrer dans l'examen ; la présence du
    // visage reste surveillée (niveau 1, ≈ 1,5 Mo). Le surveillant en est informé.
    setEnvScanLite(false)
    const plan = visionPlanRef.current ?? await visionPlan().catch(()=>null)
    if (plan) visionPlanRef.current = plan
    if (plan && plan.tier < 3) {
      logVisionLite(attemptRef.current, `Connexion limitée (${plan.mbps ?? 'débit inconnu'} Mbit/s) : surveillance allégée, scan de la pièce non réalisé`)
      setEnvScanLite(true); setEnvScanStatus('degraded')
      return
    }
    if ((plan?.tier ?? 3) >= 4) {
      setTimeout(() => { initYoloDetector().catch(()=>{}) }, yoloLoadJitterMs())
    }
    // Plafond d'attente : 30 s. Au-delà, on continue SANS bloquer l'étudiant (le chargement se poursuit en arrière-plan et les
    // contrôles passent d'eux-mêmes en surveillance complète dès que le moteur est prêt).
    const ready = await Promise.race([initProctoringVision(), new Promise<boolean>(r => setTimeout(() => r(false), 30_000))])
    if (!ready) {
      // Dégradé : impossible de vérifier par IA, mais on ne bloque pas un
      // étudiant pour une limitation technique hors de son contrôle — on
      // journalise l'indisponibilité pour que le surveillant en soit informé.
      const aId = attemptRef.current
      if (aId) logActivity(aId,'env_scan_unavailable',"Scan environnement impossible — moteur IA indisponible ou encore en chargement (connexion lente)").catch(()=>{})
      setEnvScanLite(true)
      setEnvScanStatus('degraded')
      return
    }
    // Bug trouvé le 03/09 (capture à l'appui, malgré le correctif précédent)
    // : ce test ne laissait AUCUNE trace côté serveur (aucun logActivity ici,
    // contrairement à la branche !ready juste au-dessus) — en creusant,
    // c'est une vraie course de temporisation, et le préchargement précoce
    // ajouté ce jour-là l'a rendue nettement plus probable : initProctoringVision()
    // répond désormais quasi instantanément (modèle déjà chargé pendant les
    // instructions), donc ce test tombe parfois avant même que l'élément
    // <video> du scan (attaché seulement au rendu de cette phase) ait eu le
    // temps de recevoir sa première frame décodée (readyState passe de 0 à 2
    // en quelques dizaines/centaines de ms, pas instantané). Avant le
    // préchargement précoce, le chargement lent du modèle masquait
    // accidentellement cette course en laissant largement le temps à la
    // vidéo de démarrer. Corrigé en patientant activement jusqu'à ~1,5s
    // plutôt qu'un seul essai sec, et en journalisant si ça échoue quand même
    // (pour ne plus jamais retomber sur un cas silencieux et invisible).
    let vid = scanVideoRef.current
    const videoWaitStart = Date.now()
    while ((!vid || vid.readyState < 2) && Date.now() - videoWaitStart < 1500) {
      await new Promise(r => setTimeout(r, 100))
      vid = scanVideoRef.current
    }
    if (!vid || vid.readyState < 2) {
      const aId = attemptRef.current
      if (aId) logActivity(aId,'env_scan_unavailable',"Scan environnement impossible — caméra pas encore prête").catch(()=>{})
      setEnvScanStatus('degraded')
      return
    }

    setEnvScanStatus('scanning')
    const start = Date.now()
    let maxPeople = 0
    let yoloUsed = false
    const objectSeenCount: Record<string, number> = {}
    const objectBestScore: Record<string, number> = {}
    while (Date.now() - start < SCAN_DURATION_MS) {
      const now = Date.now()
      const n = countPeople(vid, now)
      if (n !== null && n > maxPeople) { maxPeople = n; setEnvScanMaxPeople(n) }
      // Seuil abaissé (0.35 au lieu des 0.5 utilisés en cours d'examen) —
      // ce scan est un passage unique, purement informatif (jamais compté
      // comme fraude), donc un signalement en trop y coûte bien moins qu'un
      // vrai second écran manqué (retour utilisateur du 22/08).
      const obj = analyzeObjects(vid, now, 0.35)
      const what = obj?.phoneDetected?'téléphone':obj?.bookDetected?'livre/document':obj?.otherScreenDetected?'écran supplémentaire':null
      if (what) {
        objectSeenCount[what] = (objectSeenCount[what]||0) + 1
        const bestHere = Math.max(...obj!.matches.map(m=>m.score))
        objectBestScore[what] = Math.max(objectBestScore[what]||0, bestHere)
      }
      // YOLO26n (31/08) — tourne à CHAQUE échantillon en parallèle
      // d'EfficientDet pendant ce scan court et unique, contrairement au
      // mode "corroboration à la demande" utilisé en cours d'examen (voir
      // en-tête lib/yolo-detector.ts) : la contrainte de coût CPU continu
      // qui justifie ce mode-là ne s'applique pas ici (8s, une seule fois).
      // Personnes : le MAXIMUM des deux modèles est retenu. Objets : union
      // des deux (soit l'un soit l'autre suffit à signaler) — un faux
      // positif ici coûte juste un nouveau balayage (bouton "Relancer"), un
      // faux négatif laisserait passer une vraie personne/un vrai objet non
      // détecté dans la pièce.
      if (isYoloReady()) {
        yoloUsed = true
        try {
          const y = await detectSuspectObjects(vid, 0.35)
          if (y) {
            if (y.personCount > maxPeople) { maxPeople = y.personCount; setEnvScanMaxPeople(maxPeople) }
            const yWhat = y.phoneDetected?'téléphone':y.bookDetected?'livre/document':y.otherScreenDetected?'écran supplémentaire':null
            if (yWhat) {
              objectSeenCount[yWhat] = (objectSeenCount[yWhat]||0) + 1
              const bestHere = Math.max(...y.matches.map(m=>m.score))
              objectBestScore[yWhat] = Math.max(objectBestScore[yWhat]||0, bestHere)
            }
          }
        } catch {}
      }
      setEnvScanProgress(Math.min(100, Math.round(((Date.now()-start)/SCAN_DURATION_MS)*100)))
      // Cadence resserrée (700ms→400ms, 22/08) : vérifié avec de vraies
      // photos de production passées dans le vrai modèle — le flou de
      // mouvement pendant le balayage de la caméra (demandé explicitement
      // par la consigne "tournez lentement") suffit à faire chuter les
      // scores de détection sous le seuil (un écran détecté à 0.5-0.6 sur
      // une image nette ne ressort plus du tout une fois flouté). Plus
      // d'échantillons pendant les 8s du scan augmente la chance de tomber
      // sur un instant où la caméra est momentanément stable.
      await new Promise(r => setTimeout(r, 400))
    }
    setEnvScanProgress(100)
    // Exige seulement 1 détection ici (contre 2 en cours d'examen) — le flou
    // de mouvement pendant le balayage réduit déjà fortement les occasions
    // de détection nette (voir ci-dessus) ; exiger 2 coups au lieu d'1 ferait
    // rater des objets pourtant réellement présents pour un gain de fiabilité
    // marginal, alors que ce signal reste purement informatif (jamais compté
    // comme fraude).
    const objectsDetected = Object.entries(objectSeenCount).filter(([,c])=>c>=1).map(([w])=>w)
    setEnvScanObjects(objectsDetected)

    const aId = attemptRef.current
    // Mention explicite si YOLO a effectivement pu participer (il peut ne
    // pas être prêt à temps sur un appareil/réseau lent, voir plus haut) —
    // visible par le surveillant/professeur dans l'historique de la
    // tentative, sans complexifier ce log en JSON structuré (ce scan reste
    // purement informatif, contrairement à la détection en cours d'examen).
    const modelsNote = yoloUsed ? ' (vérification renforcée par 2 modèles indépendants)' : ''
    if (objectsDetected.length && aId) {
      const detail = objectsDetected.map(w=>`${w} (confiance ${(objectBestScore[w]*100).toFixed(0)}%)`).join(', ')
      logActivity(aId,'env_scan_object_detected',`Objets détectés pendant le scan : ${detail}${modelsNote}`).catch(()=>{})
      logProctoring(aId,'env_scan_object_detected',`Objets détectés pendant le scan : ${detail}${modelsNote}`).catch(()=>{})
    }
    if (maxPeople > 1) {
      setEnvScanStatus('blocked')
      if (aId) {
        logActivity(aId,'env_scan_person_detected',`${maxPeople} personnes détectées pendant le scan${modelsNote}`).catch(()=>{})
        logProctoring(aId,'env_scan_person_detected',`${maxPeople} personnes détectées${modelsNote}`).catch(()=>{})
      }
    } else if (maxPeople === 0) {
      // Correctif (01/09, retour utilisateur — capture d'écran à l'appui,
      // pièce très sombre/à contre-jour) : "0 personne détectée" était
      // jusqu'ici traité EXACTEMENT comme "1 personne, tout va bien" (même
      // branche 'ok', "Vérifié" affiché en vert) — alors que 0 signifie que
      // le système n'a même pas réussi à voir l'ÉTUDIANT LUI-MÊME pendant
      // les 8s du scan, ce qui n'arrive normalement jamais avec une caméra
      // correctement pointée en conditions normales. C'est le même type de
      // faux "tout va bien" que la détection faciale et le canal de
      // surveillance en direct plus tôt aujourd'hui — corrigé de la même
      // façon : statut honnête plutôt qu'un succès non mérité, sans
      // bloquer l'étudiant pour une limitation technique (éclairage,
      // caméra) hors de son contrôle.
      setEnvScanStatus('degraded')
      if (aId) {
        logActivity(aId,'env_scan_unavailable',`Scan environnement peu fiable — aucune personne détectée pendant les 8s (éclairage/caméra probable)${modelsNote}`).catch(()=>{})
        logProctoring(aId,'env_scan_unavailable',`Scan environnement peu fiable — aucune personne détectée pendant les 8s${modelsNote}`).catch(()=>{})
      }
    } else {
      setEnvScanStatus('ok')
      if (aId) logActivity(aId,'env_scan_completed',`Scan environnement validé — aucune personne supplémentaire détectée${modelsNote}`).catch(()=>{})
      // Pas d'enchaînement automatique vers enterExam() ici : requestFullscreen()
      // exige un geste utilisateur DIRECT (clic) pour aboutir dans la plupart des
      // navigateurs — un appel différé (même via setTimeout) rompt cette chaîne et
      // le plein écran échoue silencieusement. Constaté en conditions réelles :
      // l'étudiant se retrouvait immédiatement signalé "plein écran quitté" /
      // "perte de focus" en boucle dès le début de l'examen, sans rien avoir fait
      // — le plein écran n'avait en réalité jamais pu s'activer. Un bouton "Continuer"
      // (comme déjà pour les statuts 'blocked'/'degraded' ci-dessous) règle ça.
    }
  }
  useEffect(() => {
    if (phase !== 'env_scan') return
    // Cette phase est aussi atteinte uniquement pour le couplage obligatoire
    // de la caméra secondaire (allow_secondary_camera) quand le scan lui-même
    // est désactivé pour cet examen — dans ce cas on saute directement le
    // scan (envScanStatus 'ok' immédiat) pour n'afficher que la section
    // caméra secondaire + le bouton "Continuer", sans jamais démarrer la
    // caméra/l'IA de vérification 360°.
    if (examRef.current?.run_environment_scan) runEnvironmentScan()
    else setEnvScanStatus('ok')
  }, [phase]) // eslint-disable-line

  // Keyboard Lock API (Chrome/Edge uniquement, ignorée ailleurs) : tant
  // qu'active, un simple appui sur Echap ne quitte plus le plein écran —
  // le navigateur affiche à la place "Maintenez Echap pour quitter" et
  // n'obéit qu'après ~1-2s d'appui maintenu. Cette bannière, contrairement à
  // la bannière standard (transitoire, quelques secondes puis disparaît),
  // reste épinglée en haut de l'écran tant que le verrouillage est actif —
  // c'est une condition imposée par le navigateur lui-même pour autoriser ce
  // verrouillage, indissociable de lui (vérifié le 24/08 : aucun moyen de
  // garder l'appui maintenu sans elle). Retiré le 24/08 à cause de cette
  // bannière, puis remis le même jour à la demande explicite de
  // l'utilisateur, en toute connaissance de ce compromis : la friction
  // supplémentaire à la sortie prime sur la visibilité de la bannière.
  function lockEscapeKey() {
    try { (navigator as any).keyboard?.lock?.(['Escape']).catch(()=>{}) } catch {}
  }

  // Filet de sécurité — jusqu'ici un échec de requestFullscreen() était
  // avalé en silence (.catch(()=>{})) : l'examen continuait sans qu'aucune
  // trace ne signale que le plein écran n'a en réalité jamais été activé.
  // Constaté notamment en PWA installée (fenêtre autonome sans onglet, où
  // requestFullscreen() peut échouer ou ne rien faire selon navigateur/OS)
  // — l'étudiant n'était alors surveillé par aucun des mécanismes liés au
  // plein écran, sans que ce soit visible côté surveillant/professeur. On
  // journalise maintenant explicitement cet échec au lieu de le taire.
  function reportFullscreenUnavailable() {
    const aId = attemptRef.current
    if (aId) {
      logActivity(aId,'fullscreen_exit','Plein écran indisponible ou refusé (navigateur/OS)').catch(()=>{})
      logProctoring(aId,'fullscreen_exit','Plein écran indisponible ou refusé (navigateur/OS)').catch(()=>{})
    }
  }

  /* ── Entrer dans l'examen ─────────────────────────────────────────────── */
  // Extrait d'enterExam() pour être réutilisable à la fin d'une pause (le
  // minuteur est complètement arrêté pendant la pause, pas juste masqué —
  // évite tout risque d'auto-submit local pendant que l'étudiant est absent).
  function startTimerInterval() {
    if (!attempt) return
    timerRef.current = setInterval(()=>{
      setTimeLeft(()=>{
        const totalNow=(examRef.current?.duration_minutes??0)*60+extraMinRef.current*60
        const nl=Math.max(0,Math.floor(capByClose(totalNow-elapsedSeconds(attempt))))   // temps écoulé donné par le serveur, plafonné à la clôture du serveur
        if(nl<=300 && !reminder5MinShownRef.current){
          reminder5MinShownRef.current=true
          warning('Il vous reste 5 minutes — pensez à finaliser vos réponses')
        }
        if(nl<=60 && !reminder1MinShownRef.current){
          reminder1MinShownRef.current=true
          warning('Il vous reste 1 minute — l\'examen sera soumis automatiquement à la fin du temps')
        }
        if(nl<=0){clearInterval(timerRef.current!);handleSubmit(true)}
        return nl
      })
    },1000)
  }

  function enterExam() {
    if (!exam||!attempt) return
    if (exam.allow_secondary_camera && !phoneCamOkRef.current) { toastErr('Connectez la caméra secondaire avant de continuer.'); return }   // filet : aucune voie ne contourne l'exigence
    if (forbiddenApps.length) {                           // logiciels interdits restés ouverts malgré l'arrêt automatique : le surveillant le voit
      logActivity(attempt.id, 'client_forbidden_not_stopped', `Logiciels interdits non arrêtés au démarrage : ${forbiddenApps.join(', ')}`).catch(()=>{})
    }
    if (unclosedAppsRef.current.length) {                // applications restées ouvertes malgré la fermeture : le surveillant le voit
      logActivity(attempt.id, 'client_app_not_closed', `Applications non fermées au démarrage : ${unclosedAppsRef.current.join(', ')}`).catch(()=>{})
      unclosedAppsRef.current = []
    }
    examEnterTimeRef.current = Date.now()
    clockEnterAtRef.current = performance.now()
    document.documentElement.requestFullscreen?.().then(lockEscapeKey).catch(() => reportFullscreenUnavailable())
    pauseUsedRef.current = attempt.pause_used || false
    const totalSec   = exam.duration_minutes*60+extraMinRef.current*60
    const elapsedSec = Math.floor(elapsedSeconds(attempt))   // temps écoulé donné par le serveur
    setTimeLeft(Math.max(capByClose(totalSec-elapsedSec),0))
    startTimerInterval()
    saveRef.current     = setInterval(()=>{const aId=attemptRef.current;if(aId)doAutoSave(aId)},30000)
    msgPollRef.current  = setInterval(()=>pollTeacherMessages(attempt.id),30000)
    extraPollRef.current= setInterval(()=>pollExtraTime(attempt.id),30000)
    pollExtraTime(attempt.id)                              // 1re lecture tout de suite : l'heure de clôture réelle est connue avant la première demi-minute
    // Heartbeat léger — alimente ExamAttempt.last_seen_at côté serveur pour
    // le badge "hors ligne" du surveillant. Volontairement silencieux en cas
    // d'échec (navigator.onLine false ou requête qui échoue) : ne doit jamais
    // impacter le déroulement de l'examen ni compter comme une violation.
    const sendHeartbeat = () => {
      // Correctif fuite (29/08, audit de montée en charge) : contrairement à
      // multiScreenIntervalRef (qui s'auto-nettoie déjà via ce même check),
      // ce heartbeat ne vérifiait jamais sessionEndedRef ni ne figurait dans
      // aucun des tableaux de nettoyage (démontage/ban/soumission) — il
      // continuait à tourner toutes les 20s indéfiniment après la fin de
      // l'examen tant que l'onglet restait ouvert. Sur des milliers
      // d'étudiants qui terminent à des heures étalées, ce trafic ne
      // redescendait jamais vraiment.
      if(sessionEndedRef.current){if(heartbeatRef.current)clearInterval(heartbeatRef.current);return}
      const aId = attemptRef.current
      if (aId && navigator.onLine) api.post<{exit_code?:string}>(`/api/exam_attempts/${aId}/heartbeat`, {}).then(r => applyExitCode(aId, r?.exit_code ?? null)).catch(()=>{})
    }
    sendHeartbeat()
    heartbeatRef.current = setInterval(sendHeartbeat, 20000)
    initLiveKit(attempt.id)
    setPhase('exam')
    setTimeout(()=>initFaceDetection(attempt.id),500)
    initAudioMonitoring()
    checkMultiScreen(attempt.id)
    multiScreenIntervalRef.current = setInterval(()=>{
      if(sessionEndedRef.current){if(multiScreenIntervalRef.current)clearInterval(multiScreenIntervalRef.current);return}
      if(breakActiveRef.current) return
      const aId=attemptRef.current; if(aId) checkMultiScreen(aId)
    },60_000)
  }

  /* ── Pause self-service (3 min) ───────────────────────────────────────── */
  async function startBreak() {
    const aId = attemptRef.current
    if (!aId || pauseUsedRef.current || breakActiveRef.current) return
    if (timerRef.current) clearInterval(timerRef.current)
    breakActiveRef.current = true
    pauseUsedRef.current = true
    try {
      const res = await api.post<{resume_at:string; total_extra:number}>(`/api/exam_attempts/${aId}/pause/start`, {})
      extraMinRef.current = res.total_extra
      const resumeAt = parseUtc(res.resume_at)
      setBreakResumeAt(resumeAt)
      setOnBreak(true)
      logProctoring(aId,'pause_started','Pause self-service démarrée (3 min)').catch(()=>{})
    } catch (e:any) {
      breakActiveRef.current = false
      pauseUsedRef.current = false
      toastErr(errMsg(e) || 'Impossible de démarrer la pause')
    }
  }

  function endBreak() {
    breakActiveRef.current = false
    setOnBreak(false)
    setBreakResumeAt(null)
    startTimerInterval()
    // Même filet de sécurité qu'à l'entrée dans l'examen : si l'étudiant a
    // quitté le plein écran pendant la pause (normal), la re-demande ci-dessous
    // et la période de grâce évitent qu'un faux positif de perte de focus ne
    // se déclenche immédiatement au retour.
    examEnterTimeRef.current = Date.now()
    document.documentElement.requestFullscreen?.().then(lockEscapeKey).catch(() => {})
    success('Examen repris')
  }

  // ── Deuxième caméra via smartphone (angle latéral, opt-in par examen) ──
  // Le couplage se fait entièrement hors CEI côté téléphone (pas de session
  // PASETO là-bas) : code à usage unique affiché en QR + texte, échangé par
  // /phone-camera contre un token LiveKit publish-only rejoignant la même
  // salle que la caméra principale (exam-{exam_id}).
  async function openPhoneCameraModal() {
    const aId = attempt?.id
    if (!aId) return
    setShowPhoneCamModal(true)
    // Ne touche PAS phoneCamLinked ici — un téléphone déjà connecté avant
    // cette réouverture doit rester considéré comme connecté (badge
    // extérieur) tant qu'un nouveau couplage n'a pas réellement abouti.
    setPhoneCamModalConnected(false)
    setPhoneCamBusy(true)
    try {
      const res = await api.post<{code:string; url:string}>(`/api/exam_attempts/${aId}/phone_camera/pair`)
      setPhoneCamCode(res.code)
      setPhoneCamUrl(res.url)
      const { default: QRCode } = await import('qrcode')
      const qr = await QRCode.toDataURL(res.url, { width: 220, margin: 1 })
      setPhoneCamQr(qr)
      if (phoneCamPollRef.current) clearInterval(phoneCamPollRef.current)
      phoneCamPollRef.current = setInterval(async () => {
        try {
          const st = await api.get<{linked:boolean}>(`/api/exam_attempts/${aId}/phone_camera/status`)
          if (st.linked) {
            setPhoneCamModalConnected(true)
            setPhoneCamLinked(true)
            success('Caméra secondaire connectée')
            if (phoneCamPollRef.current) clearInterval(phoneCamPollRef.current)
          }
        } catch {}
      }, 3000)
    } catch (e: unknown) {
      toastErr(errMsg(e) || 'Échec de la génération du code')
      setShowPhoneCamModal(false)
    } finally {
      setPhoneCamBusy(false)
    }
  }

  function closePhoneCameraModal() {
    if (phoneCamPollRef.current) { clearInterval(phoneCamPollRef.current); phoneCamPollRef.current = null }
    setShowPhoneCamModal(false)
    setPhoneCamModalConnected(false)
    setPhoneCamCode(null); setPhoneCamUrl(null); setPhoneCamQr(null)
  }

  useEffect(() => () => { if (phoneCamPollRef.current) clearInterval(phoneCamPollRef.current) }, [])

  // ── Minuteur par page (Partie 1 uniquement) ─────────────────────────────
  // Recalcul léger du nombre de pages QCM/VF et de la présence de questions
  // ouvertes — miroir de la logique de pagination du bloc de rendu 'exam',
  // nécessaire ici car les hooks ne peuvent pas être appelés à l'intérieur
  // d'un rendu conditionnel par phase.
  const p1PageCount = useMemo(() => {
    if (!exam) return 0
    const displayBlocks = shuffledBlocks.length > 0 ? shuffledBlocks : parsedBlocks
    const p1Blocks = serverPages?.p1_blocks ?? displayBlocks.filter(b=>P1_TYPES.includes(b.type))
    const perPage = exam.questions_per_page && exam.questions_per_page>0 ? exam.questions_per_page : Infinity
    const p1Pages = serverPages?.p1_pages ?? paginateBlocks(p1Blocks, perPage)
    return p1Pages.length
  }, [exam, shuffledBlocks, parsedBlocks, serverPages])

  const p2HasBlocks = useMemo(() => {
    if (!exam) return false
    const displayBlocks = shuffledBlocks.length > 0 ? shuffledBlocks : parsedBlocks
    const p2Items = serverPages?.p2_items ?? displayBlocks.filter(b=>P2_TYPES.includes(b.type))
    return p2Items.some(b=>b.type!=='section'&&b.type!=='description')
  }, [exam, shuffledBlocks, parsedBlocks, serverPages])

  useEffect(() => {
    if (pageTimerRef.current) { clearInterval(pageTimerRef.current); pageTimerRef.current = null }
    const perQ = exam?.time_per_question_seconds
    if (phase !== 'exam' || !perQ || showPart2 || p1PageCount === 0) { setPageTimeLeft(null); return }
    setPageTimeLeft(perQ)
    pageTimerRef.current = setInterval(() => {
      setPageTimeLeft(t => {
        if (t === null) return null
        if (t <= 1) {
          if (qcmIdx < p1PageCount - 1) {
            setQcmIdx(i => i + 1)
            if (attemptRef.current) doAutoSave(attemptRef.current)
          } else if (p2HasBlocks) {
            setShowPart2(true)
            setAnswers(p => ({ ...p, __qcm_locked: '1' }))
            if (attemptRef.current) doAutoSave(attemptRef.current)
          }
          return perQ
        }
        return t - 1
      })
    }, 1000)
    return () => { if (pageTimerRef.current) clearInterval(pageTimerRef.current) }
  }, [qcmIdx, phase, exam?.time_per_question_seconds, showPart2, p1PageCount, p2HasBlocks])

  /* ── Phase 8 : détection multi-écran (best-effort) ────────────────────────
     Window Management API — uniquement disponible sur Chrome/Edge et
     seulement après octroi d'une permission dédiée par l'étudiant.
     Dégradation silencieuse ailleurs (Firefox/Safari) : ce n'est qu'un
     signal supplémentaire, pas une garantie universelle. */
  async function checkMultiScreen(aId:number) {
    try {
      const getScreenDetails = (window as any).getScreenDetails
      if (typeof getScreenDetails !== 'function') return
      const details = await getScreenDetails()
      const count = details?.screens?.length ?? 1
      if (count > 1) {
        const now = Date.now()
        if (now-(lastVisionAlertRef.current.multiscreen||0) > 60_000) {
          lastVisionAlertRef.current.multiscreen = now
          warnDetect(`${count} écrans détectés — un seul écran est autorisé pendant l'examen`)
          logActivity(aId,'multi_screen_detected',`${count} écrans détectés`).catch(()=>{})
          logProctoring(aId,'multi_screen_detected',`${count} écrans détectés`).catch(()=>{})
        }
      }
    } catch {}
  }

  /* ── Phase 6 : détection audio légère (énergie RMS, pas de transcription) ── */
  function initAudioMonitoring() {
    try {
      const stream = camStream.current; if (!stream) return
      if (!stream.getAudioTracks().length) return
      const AudioContextCls = window.AudioContext || (window as any).webkitAudioContext
      if (!AudioContextCls) return
      const ctx = new AudioContextCls()
      const source = ctx.createMediaStreamSource(stream)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 2048
      source.connect(analyser)
      audioCtxRef.current = ctx
      audioAnalyserRef.current = analyser
      const data = new Uint8Array(analyser.fftSize)
      // Retour utilisateur (01/09) : détection pas assez sensible ni assez
      // instantanée. Deux causes réelles corrigées ensemble :
      //  1. Un tick toutes les 2s avec un compteur "tout ou rien" remis à
      //     zéro au moindre échantillon calme — la parole naturelle contient
      //     des pauses entre les mots qu'un tick aussi espacé prenait pour
      //     du silence, redémarrant le décompte indéfiniment et retardant
      //     (voire empêchant) l'alerte. Remplacé par un tick à 400ms +
      //     une fenêtre glissante : on déclenche dès qu'une MAJORITÉ des
      //     derniers échantillons dépasse le seuil, pas la totalité — ce
      //     qui tolère les pauses de la parole réelle tout en filtrant un
      //     bruit isolé (clic, raclement de chaise). Premier signalement
      //     possible en ~2s de parole soutenue au lieu de 6s.
      //  2. Seuils multiplicateurs légèrement resserrés (2.5x/1.5x →
      //     2.0x/1.3x le bruit ambiant) pour capter une conversation à
      //     volume modéré, tout en gardant les planchers absolus (0.05/
      //     0.025) qui évitent un déclenchement dans une pièce bruyante
      //     mais parfaitement légitime (ventilateur, rue).
      const AUDIO_TICK_MS = 400
      const AUDIO_WINDOW_SIZE = 8   // ~3.2s de fenêtre glissante
      const AUDIO_WINDOW_NEED = 5   // majorité (62%) suffit à déclencher
      // Un seuil absolu unique ne convient à aucune pièce en particulier —
      // une chambre avec ventilateur/rue bruyante déclenche en continu,
      // tandis qu'une pièce très calme laisserait passer des niveaux qu'un
      // seuil fixe plus haut aurait dû capter. On calibre à la place sur le
      // bruit ambiant RÉEL de cet étudiant pendant les 5 premières secondes
      // (aucune alerte pendant cette fenêtre), puis on ne signale qu'un
      // dépassement net de SA propre référence — plancher à 0.05 pour éviter
      // un seuil absurdement bas dans une pièce quasi silencieuse. Référence
      // = MÉDIANE des échantillons de calibration (pas la moyenne) — une
      // seule salve de bruit pendant ces 5s (toux, porte) ne fausse plus
      // toute la référence pour le reste de l'examen.
      const CALIBRATION_MS = 5_000
      const calibrationStart = Date.now()
      const calibSamples: number[] = []
      let ambientBaseline: number | null = null
      const talkWindow: boolean[] = []
      const whisperWindow: boolean[] = []
      const tick = () => {
        if (sessionEndedRef.current) return
        const an = audioAnalyserRef.current
        if (an) {
          an.getByteTimeDomainData(data)
          let sum = 0
          for (let i=0;i<data.length;i++) { const v=(data[i]-128)/128; sum += v*v }
          const rms = Math.sqrt(sum/data.length)
          if (ambientBaseline===null) {
            calibSamples.push(rms)
            if (Date.now()-calibrationStart >= CALIBRATION_MS) {
              const sorted = [...calibSamples].sort((a,b)=>a-b)
              ambientBaseline = sorted[Math.floor(sorted.length/2)]
            }
            setTimeout(tick, AUDIO_TICK_MS)
            return
          }
          const threshold = Math.max(0.05, ambientBaseline*2.0)
          // Seuil bas dédié au chuchotement : un son au-dessus du bruit
          // ambiant mais sous le seuil "parole" — un vrai chuchotement reste
          // audible (RMS notable) sans atteindre le volume d'une parole
          // normale ; les deux seuils ne se recouvrent jamais (whisperThreshold
          // < threshold), donc chaque échantillon tombe dans une seule case.
          const whisperThreshold = Math.max(0.025, ambientBaseline*1.3)
          const talking = rms > threshold
          const whispering = !talking && rms > whisperThreshold
          talkWindow.push(talking); if (talkWindow.length>AUDIO_WINDOW_SIZE) talkWindow.shift()
          whisperWindow.push(whispering); if (whisperWindow.length>AUDIO_WINDOW_SIZE) whisperWindow.shift()
          const now = Date.now()
          if (talking) markSignal('audioTalking')
          if (whispering) markSignal('audioWhisper')
          const talkCount = talkWindow.reduce((n,v)=>n+(v?1:0),0)
          const whisperCount = whisperWindow.reduce((n,v)=>n+(v?1:0),0)
          if (talkCount >= AUDIO_WINDOW_NEED) {
            if (now-(lastVisionAlertRef.current.audio||0) > 30_000) {
              lastVisionAlertRef.current.audio = now
              const aId = attemptRef.current
              if (aId) {
                logActivity(aId,'sustained_audio_detected',`Activité audio soutenue (niveau=${rms.toFixed(3)})`).catch(()=>{})
                logProctoring(aId,'sustained_audio_detected','Activité audio soutenue détectée').catch(()=>{})
              }
            }
          }
          if (whisperCount >= AUDIO_WINDOW_NEED) {
            if (now-(lastVisionAlertRef.current.whisper||0) > 30_000) {
              lastVisionAlertRef.current.whisper = now
              const aId = attemptRef.current
              if (aId) {
                logActivity(aId,'whisper_detected',`Chuchotement soutenu (niveau=${rms.toFixed(3)})`).catch(()=>{})
                logProctoring(aId,'whisper_detected','Chuchotement soutenu détecté').catch(()=>{})
              }
            }
          }
          const aIdForPattern = attemptRef.current
          if (aIdForPattern) checkBehaviorPatterns(aIdForPattern, now)
        }
        setTimeout(tick, AUDIO_TICK_MS)
      }
      tick()
    } catch {}
  }

  /* ── LiveKit ──────────────────────────────────────────────────────────── */
  function initLiveKit(aId:number) {
    if(typeof window==='undefined') return
    if(window.LivekitClient){connectLiveKit(aId);return}
    // Un seul CDN auparavant : s'il était lent ou bloqué sur le réseau de
    // l'étudiant, il n'y avait aucune surveillance vidéo, sans aucun message.
    const SOURCES=[
      'https://cdn.jsdelivr.net/npm/livekit-client@2.5.7/dist/livekit-client.umd.min.js',
      'https://unpkg.com/livekit-client@2.5.7/dist/livekit-client.umd.min.js',
      'https://cdnjs.cloudflare.com/ajax/libs/livekit-client/2.5.7/livekit-client.umd.min.js',
    ]
    const load=(i:number)=>{
      if(i>=SOURCES.length){console.warn('[LiveKit] client indisponible (3 sources)');return}
      const s=document.createElement('script')
      s.src=SOURCES[i]; s.crossOrigin='anonymous'
      s.onload=()=>connectLiveKit(aId)
      s.onerror=()=>{s.remove();load(i+1)}
      document.head.appendChild(s)
    }
    load(0)
  }

  /* Options de publication de la caméra. Toujours en simulcast (3 couches,
     dont une très légère 160x120) : le serveur choisit pour chaque
     surveillant la couche que SA connexion supporte, et l'étudiant
     n'envoie que les couches réellement regardées (dynacast). Avant, le mode
     « connexion lente » coupait le simulcast et envoyait un seul flux 640x480
     bridé à 100 kb/s : image floue ET aucune couche de repli. */
  function camPublishOptions(LK:any){
    const opts:any={source:LK.Track.Source.Camera,simulcast:true,videoEncoding:{maxBitrate:300_000,maxFramerate:15}}
    if(LK.VideoPreset){
      opts.videoSimulcastLayers=[new LK.VideoPreset(160,120,60_000,10),new LK.VideoPreset(320,240,150_000,12)]
    }
    return opts
  }

  /* Réduit / rétablit à chaud les plafonds de débit et d'images/s de toutes
     les couches de la caméra, sans dépublier la piste. L'ancienne méthode
     (dépublier puis republier) faisait disparaître le flux pendant quelques
     secondes chez le surveillant à chaque oscillation du réseau — écran noir
     « Flux vidéo ». Renvoie false si l'ajustement à chaud n'est pas possible. */
  async function tuneCamEncoding(low:boolean):Promise<boolean>{
    const vt:any=mainCamTrackRef.current
    const sender:RTCRtpSender|undefined=vt?.sender
    if(!sender) return false
    try{
      const params=sender.getParameters()
      if(!params.encodings?.length) return false
      params.encodings.forEach((enc:any,i:number)=>{
        const key=enc.rid||String(i)
        if(!camEncBaseRef.current.has(key)) camEncBaseRef.current.set(key,{maxBitrate:enc.maxBitrate,maxFramerate:enc.maxFramerate})
        const base=camEncBaseRef.current.get(key)!
        if(low){
          if(base.maxBitrate) enc.maxBitrate=Math.max(25_000,Math.round(base.maxBitrate*0.4))
          enc.maxFramerate=Math.min(base.maxFramerate||15,6)
        } else {
          if(base.maxBitrate) enc.maxBitrate=base.maxBitrate; else delete enc.maxBitrate
          if(base.maxFramerate) enc.maxFramerate=base.maxFramerate; else delete enc.maxFramerate
        }
      })
      await sender.setParameters(params)
      return true
    }catch(e){console.warn('[LiveKit] ajustement à chaud du débit impossible:',e); return false}
  }

  /* Publie (ou republie) caméra/micro/écran sur la salle. Doit être
     rappelée après CHAQUE (re)connexion : si la connexion initiale échoue
     avant que la publication n'ait eu le temps d'aboutir (ex. timeout ICE
     sur le transport publisher, cas réel observé où l'étudiant restait
     connecté à la salle sans jamais transmettre d'image), la seule
     reconnexion de room.connect() ne republie rien — l'étudiant paraît
     alors "en ligne" côté surveillance mais l'écran reste noir en
     permanence, sans qu'aucune erreur ne remonte à personne. */
  async function publishCam(room:any,LK:any){
    const low = networkQualityRef.current==='poor'
    const camTracks=camStream.current?.getVideoTracks()
    if(!camTracks?.length) return
    try{
      const vt=new LK.LocalVideoTrack(camTracks[0].clone(),undefined,false)
      await room.localParticipant.publishTrack(vt,camPublishOptions(LK))
      mainCamTrackRef.current=vt
      camEncBaseRef.current=new Map()
      if(low) tuneCamEncoding(true)
    }
    catch(e){console.warn('[LiveKit] échec publication caméra:',e)}
  }
  async function publishMic(room:any,LK:any){
    const micTracks=camStream.current?.getAudioTracks()
    if(!micTracks?.length) return
    try{const at=new LK.LocalAudioTrack(micTracks[0].clone(),undefined,false);await room.localParticipant.publishTrack(at,{source:LK.Track.Source.Microphone})}
    catch(e){console.warn('[LiveKit] échec publication micro:',e)}
  }
  async function publishScreen(room:any,LK:any){
    const low = networkQualityRef.current==='poor'
    const screenTracks=screenStream.current?.getVideoTracks()
    if(!screenTracks?.length||screenTracks[0].readyState==='ended') return
    try{
      const st=new LK.LocalVideoTrack(screenTracks[0],undefined,false)
      await room.localParticipant.publishTrack(st,{source:LK.Track.Source.ScreenShare,name:'screen',screenShareEncoding:low?{maxBitrate:150_000,maxFramerate:2}:{maxBitrate:500_000,maxFramerate:5}})
      mainScreenTrackRef.current=st
    }
    catch(e){console.warn('[LiveKit] échec publication écran:',e)}
  }
  async function publishLocalTracks(room:any,LK:any) {
    mediaBusyRef.current=true          // le contrôle périodique n'intervient pas pendant la publication initiale / après reconnexion
    try{
      await publishCam(room,LK)
      await publishMic(room,LK)
      await publishScreen(room,LK)
    } finally { mediaBusyRef.current=false }
  }

  /* Contrôle de santé de la diffusion (17/11/2026). Cas réel : étudiant « Visage OK » chez lui, écran partagé reçu, mais tuile caméra noire chez le surveillant
     — une publication ayant échoué une seule fois n'était jamais retentée. Ici : on compare ce que l'étudiant POSSÈDE (flux source vivant) à ce qui est
     réellement PUBLIÉ dans la salle, et on republie ce qui manque. forceCam : à la demande d'un surveillant, la caméra est dépubliée puis republiée. */
  async function ensureMediaPublished(room:any,LK:any,forceCam=false):Promise<boolean>{
    if(!room||!LK||mediaBusyRef.current||sessionEndedRef.current) return true
    if(lkRoomRef.current!==room||room.state!=='connected') return true
    mediaBusyRef.current=true
    let healthy=true
    try{
      // Caméra source terminée (pilote, autre application) : en rouvrir une seule fois, sans toucher au micro ni à l'écran.
      let camTrack=camStream.current?.getVideoTracks()[0]
      if(camStream.current&&(!camTrack||camTrack.readyState==='ended')){
        try{
          const ns=await navigator.mediaDevices.getUserMedia({video:{width:{ideal:640},height:{ideal:480}}})
          const nv=ns.getVideoTracks()[0]
          if(nv){
            camStream.current.getVideoTracks().forEach(t=>camStream.current!.removeTrack(t))
            camStream.current.addTrack(nv)
            camTrack=nv
            if(videoRef.current) videoRef.current.srcObject=camStream.current
          }
        }catch(e){console.warn('[LiveKit] caméra source indisponible, nouvel essai au prochain contrôle:',e)}
      }
      const pubs:any[]=Array.from(room.localParticipant.trackPublications?.values?.()||[])
      const have={
        cam:!!camTrack&&camTrack.readyState!=='ended',
        mic:!!camStream.current?.getAudioTracks().some(t=>t.readyState!=='ended'),
        screen:!!screenStream.current?.getVideoTracks().some(t=>t.readyState!=='ended'),
      }
      const miss=missingMedia(pubs,have)
      healthy=!(miss.cam||miss.mic||miss.screen)
      if(forceCam&&have.cam&&!miss.cam){
        try{ if(mainCamTrackRef.current){ await room.localParticipant.unpublishTrack(mainCamTrackRef.current); mainCamTrackRef.current.stop() } }catch{}
        mainCamTrackRef.current=null
        miss.cam=true
      } else if(miss.cam){
        // Publication morte ou absente : la retirer proprement avant d'en créer une neuve.
        const stale=pubs.find(p=>p.kind==='video'&&p.source!==LK.Track.Source.ScreenShare)
        if(stale?.track){ try{ await room.localParticipant.unpublishTrack(stale.track) }catch{} }
      }
      if(miss.cam)    await publishCam(room,LK)
      if(miss.mic)    await publishMic(room,LK)
      if(miss.screen) await publishScreen(room,LK)
      if(miss.cam||miss.mic||miss.screen){
        // Journal seulement si la republication a RÉUSSI (sinon on retente au prochain contrôle sans polluer le journal de l'étudiant).
        const after=missingMedia(Array.from(room.localParticipant.trackPublications?.values?.()||[]),have)
        const fixed=[miss.cam&&!after.cam&&'caméra',miss.mic&&!after.mic&&'micro',miss.screen&&!after.screen&&'écran'].filter(Boolean).join(', ')
        healthy=!(after.cam||after.mic||after.screen)
        if(fixed){
          console.warn('[LiveKit] pistes absentes de la salle, republiées :',fixed)
          const curAId=attemptRef.current
          if(curAId) logActivity(curAId,'live_media_republished',`Diffusion en direct rétablie (${fixed})`).catch(()=>{})
        }
      }
    }catch(e){console.warn('[LiveKit] contrôle des pistes impossible:',e)}
    finally{ mediaBusyRef.current=false }
    return healthy
  }
  function startMediaWatch(room:any,LK:any){
    // Contrôle des pistes : toutes les 6 s tant que tout va bien ; en cas d'échec répété l'intervalle DOUBLE (jusqu'à 60 s) avec une dispersion aléatoire. Sans cela, quand le serveur
    // vidéo est saturé, des milliers d'étudiants retentaient en même temps toutes les 6 s et aggravaient eux-mêmes la panne (re-publications en rafale).
    if(mediaWatchRef.current) clearTimeout(mediaWatchRef.current)
    let fails=0
    const tick=async()=>{
      if(sessionEndedRef.current||lkRoomRef.current!==room){ mediaWatchRef.current=null; return }
      const ok=await ensureMediaPublished(room,LK)
      fails=ok?0:Math.min(fails+1,4)
      const base=6000*Math.pow(2,fails)                       // 6 s, 12 s, 24 s, 48 s, puis 60 s
      mediaWatchRef.current=setTimeout(tick,Math.min(60_000,base)*(0.8+Math.random()*0.4))
    }
    mediaWatchRef.current=setTimeout(tick,6000)
  }

  /* Rebascule le débit vidéo caméra à chaud (sans déconnecter la room) dès
     que la qualité réseau change en cours d'examen — republie juste la
     piste caméra avec un encodage adapté. Ne touche jamais à l'écran
     partagé une fois publié (le republier interromprait le partage en
     cours, plus perturbant que le gain de bande passante). */
  async function applyBandwidthMode() {
    const room=lkRoomRef.current; const LK=(window as any).LivekitClient
    if(!room||!LK||!mainCamTrackRef.current) return
    const low=networkQualityRef.current==='poor'
    // Voie normale : ajustement à chaud, le flux ne s'interrompt jamais.
    if(await tuneCamEncoding(low)) return
    // Repli (navigateur sans accès à l'expéditeur RTP) : republication.
    try{ await room.localParticipant.unpublishTrack(mainCamTrackRef.current); mainCamTrackRef.current.stop() }catch{}
    mainCamTrackRef.current=null
    const camTracks=camStream.current?.getVideoTracks()
    if(!camTracks?.length) return
    try{
      const vt=new LK.LocalVideoTrack(camTracks[0].clone(),undefined,false)
      await room.localParticipant.publishTrack(vt,camPublishOptions(LK))
      mainCamTrackRef.current=vt
      camEncBaseRef.current=new Map()
      if(low) tuneCamEncoding(true)
    }catch(e){console.warn('[LiveKit] échec republication adaptative caméra:',e)}
  }

  async function connectLiveKit(aId:number, attempt=1) {
    try {
      // Étalement de la ruée du début d'examen (voir lib/lkRetry.ts) : première connexion décalée de 0 à 15 s au hasard.
      if(attempt===1) await new Promise(r=>setTimeout(r,Math.random()*JOIN_JITTER_MS))
      if(sessionEndedRef.current) return
      const tok=await api.get<{ws_url:string;token:string}>(`/api/exam_attempts/${aId}/livekit_token`)
      if(!tok.ws_url||!tok.token) return
      const LK=window.LivekitClient
      const room=new LK.Room({adaptiveStream:true,dynacast:true}); lkRoomRef.current=room
      let reconnects=0
      let unavailableLogged=false
      let reconnectPending=false           // un seul nouvel essai programmé à la fois (une connexion qui échoue peut aussi émettre « Disconnected »)
      // Abonnement MANUEL, au personnel seulement : par défaut LiveKit abonne chaque participant à TOUTES les pistes de TOUS les autres, soit 800 étudiants × 2 400
      // pistes (caméra, micro, écran de chacun) — cause du plafond de ~230 participants du serveur vidéo à l'examen du 17/11/2026 (voir lib/lkSubscriptions.ts).
      const subscribeStaff=(p:any)=>{
        if(!studentShouldSubscribe(p.identity)) return
        try{ p.trackPublications.forEach((pub:any)=>{ if(!pub.isSubscribed) pub.setSubscribed(true) }) }catch{}
      }
      const afterConnect=()=>{ try{ room.remoteParticipants.forEach(subscribeStaff) }catch{} }
      room.on(LK.RoomEvent.TrackPublished,(pub:any,p:any)=>{ if(studentShouldSubscribe(p.identity)){ try{ pub.setSubscribed(true) }catch{} } })
      room.on(LK.RoomEvent.ParticipantConnected,(p:any)=>subscribeStaff(p))
      const scheduleReconnect=()=>{
        // Seule la salle COURANTE se reconnecte : une salle remplacée par un nouvel essai (ou expulsée pour identité en double) ne doit pas se relancer,
        // sinon deux connexions de même identité s'expulseraient l'une l'autre sans fin.
        if(sessionEndedRef.current||reconnectPending||lkRoomRef.current!==room) return
        reconnectPending=true
        if(reconnects>=5 && !unavailableLogged){
          // Trace consignée UNE seule fois (diagnostic seulement, jamais de pénalité étudiant) — mais on NE s'arrête plus : on continue d'essayer
          // (17/11/2026 : abandon définitif après 5 essais = des centaines d'étudiants jamais revenus à l'écran du surveillant).
          unavailableLogged=true
          console.warn('[live-monitoring] canal indisponible, nouvelles tentatives en arrière-plan')
          const curAId = attemptRef.current || aId
          logActivity(curAId,'live_monitoring_unavailable','Canal de surveillance en direct indisponible : nouvelles tentatives en arrière-plan').catch(()=>{})
          logProctoring(curAId,'live_monitoring_unavailable','Canal de surveillance en direct indisponible : nouvelles tentatives en arrière-plan').catch(()=>{})
        }
        const delay=retryDelayMs(reconnects+1); reconnects++
        setTimeout(async()=>{
          reconnectPending=false
          if(sessionEndedRef.current||lkRoomRef.current!==room) return
          try{
            const t=await api.get<any>(`/api/exam_attempts/${aId}/livekit_token`)
            await room.connect(t.ws_url,t.token,{autoSubscribe:false})
            afterConnect()
            reconnects=0; unavailableLogged=false
            /* Aucune piste ne survit à une reconnexion complète (nouvelle
               session RTC côté serveur) — il faut toujours republier. */
            await publishLocalTracks(room,LK)
          }catch{ scheduleReconnect() }
        },delay)
      }
      room.on(LK.RoomEvent.Disconnected,scheduleReconnect)
      room.on(LK.RoomEvent.DataReceived,(payload:Uint8Array,participant:any)=>{
        try{
          const msg=JSON.parse(new TextDecoder().decode(payload))
          // Demande d'un surveillant (sa tuile ne reçoit pas notre caméra) : republier la caméra, uniquement si elle vient du personnel.
          if(msg?.kind===REQUEST_MEDIA_KIND){
            const nowMs=Date.now()
            if(participant?.identity&&studentShouldSubscribe(participant.identity)&&nowMs-lastMediaAskRef.current>20_000){ lastMediaAskRef.current=nowMs; ensureMediaPublished(room,LK,true) }
            return
          }
          // Les commandes (avertissement, message, appel, EXCLUSION, identité confirmée) ne sont acceptées que si l'expéditeur est un membre du personnel (21/11/2026).
          // Tous les étudiants d'un examen partagent la même salle et leur jeton leur permet de diffuser des données : sans ce contrôle, n'importe lequel pouvait envoyer
          // {"type":"ban"} à tous les autres et mettre fin à leur examen. L'identité de l'expéditeur est fixée par notre serveur à la création du jeton : elle ne se falsifie pas.
          if(!participant?.identity||!studentShouldSubscribe(participant.identity)) return
          handleTeacherMessage(msg)
        }catch{}
      })
      room.on(LK.RoomEvent.TrackSubscribed,(track:any,_pub:any,p:any)=>{
        const pid=p.identity
        if(pid.startsWith('proctor-')||pid.startsWith('surveillant-')){
          if(track.kind==='video'&&proctorVideoRef.current){track.attach(proctorVideoRef.current);setProctorActive(true)}
          else if(track.kind==='audio'&&proctorAudioRef.current){track.attach(proctorAudioRef.current);setProctorActive(true)}
        } else if(pid.startsWith('teacher-')){
          if(track.kind==='video'&&teacherVideoRef.current){track.attach(teacherVideoRef.current);setTeacherActive(true)}
          else if(track.kind==='audio'&&teacherAudioRef.current){track.attach(teacherAudioRef.current)}
        }
      })
      room.on(LK.RoomEvent.TrackUnsubscribed,(t:any,_p:any,p:any)=>{
        const pid=p.identity
        if(pid.startsWith('teacher-')){
          if(t.kind==='video'){
            try{if(teacherVideoRef.current)t.detach(teacherVideoRef.current)}catch{}
            setTeacherActive(false)
          } else if(t.kind==='audio'){
            try{if(teacherAudioRef.current)t.detach(teacherAudioRef.current)}catch{}
          }
        }
        if(pid.startsWith('proctor-')||pid.startsWith('surveillant-')){
          if(t.kind==='video'){
            try{if(proctorVideoRef.current)t.detach(proctorVideoRef.current)}catch{}
            // Masquer overlay si plus aucun srcObject
            setTimeout(()=>{if(!proctorVideoRef.current?.srcObject)setProctorActive(false)},300)
          } else if(t.kind==='audio'){
            try{if(proctorAudioRef.current)t.detach(proctorAudioRef.current)}catch{}
          }
        }
      })
      await room.connect(tok.ws_url,tok.token,{autoSubscribe:false})
      afterConnect()
      /* Ré-attacher les tracks déjà publiés par le prof/surveillant (cas où ils étaient déjà connectés) */
      room.remoteParticipants.forEach((participant:any)=>{
        const pid=participant.identity
        participant.trackPublications.forEach((pub:any)=>{
          if(!pub.track) return
          if(pid.startsWith('proctor-')||pid.startsWith('surveillant-')){
            if(pub.kind==='video'&&proctorVideoRef.current){pub.track.attach(proctorVideoRef.current);setProctorActive(true)}
            else if(pub.kind==='audio'&&proctorAudioRef.current){pub.track.attach(proctorAudioRef.current);setProctorActive(true)}
          } else if(pid.startsWith('teacher-')){
            if(pub.kind==='video'&&teacherVideoRef.current){pub.track.attach(teacherVideoRef.current);setTeacherActive(true)}
            else if(pub.kind==='audio'&&teacherAudioRef.current){pub.track.attach(teacherAudioRef.current)}
          }
        })
      })
      /* Re-attacher la caméra locale après connect seulement si nécessaire */
      if(videoRef.current&&camStream.current&&videoRef.current.srcObject!==camStream.current)
        videoRef.current.srcObject=camStream.current
      await publishLocalTracks(room,LK)
      startMediaWatch(room,LK)
    } catch (err) {
      // Correctif (01/09, audit complet) — un échec de la CONNEXION
      // INITIALE (avant tout `room.connect()` réussi) restait jusqu'ici
      // totalement silencieux : aucune vidéo/canal d'alerte en direct pour
      // tout le reste de l'examen, sans trace nulle part, sans retry — à la
      // différence d'une coupure APRÈS coup, déjà gérée par le repli
      // 'Disconnected' ci-dessus. Retry avec backoff comme ce repli, puis
      // trace consignée (jamais de pénalité, purement diagnostic) si les
      // tentatives échouent toutes — le reste de l'examen (réponses,
      // détection locale) continue sans dépendre de ce canal.
      if (sessionEndedRef.current) return
      // N'abandonne JAMAIS : le serveur surchargé à 10 h puis rétabli à 10 h 20 n'a jamais revu les étudiants qui avaient renoncé après 4 essais.
      // La trace de diagnostic n'est consignée qu'UNE fois (au 4e échec), jamais de pénalité étudiant.
      if (attempt === 4) {
        console.warn('[live-monitoring] canal indisponible, nouvelles tentatives en arrière-plan', err)
        const curAId = attemptRef.current || aId
        logActivity(curAId,'live_monitoring_unavailable','Connexion au canal de surveillance en direct impossible : nouvelles tentatives en arrière-plan').catch(()=>{})
        logProctoring(curAId,'live_monitoring_unavailable','Connexion au canal de surveillance en direct impossible : nouvelles tentatives en arrière-plan').catch(()=>{})
      }
      setTimeout(() => connectLiveKit(aId, attempt+1), retryDelayMs(attempt))
    }
  }

  /* ── Helpers API ──────────────────────────────────────────────────────── */
  // Sous-ensemble des event_type diffusés en direct au surveillant (canal de
  // données LiveKit, déjà utilisé dans l'autre sens pour les messages
  // enseignant→étudiant) — le journal complet (preuve) reste, lui, exhaustif
  // et non filtré, voir logActivity/logProctoring ci-dessous.
  // Retour utilisateur (01/09) : élargi à tous les signaux de vision/audio
  // qui indiquent un comportement potentiellement problématique, y compris
  // les patterns composites. Chacun des event_types ajoutés est protégé par
  // son propre cooldown côté source (30s, voir ALERT_COOLDOWN/COOLDOWN/
  // PATTERN_COOLDOWN_MS plus bas dans ce fichier) — donc pas de risque de
  // spam même en cas de comportement persistant.
  // Volontairement toujours EXCLUS (l'affichage est un badge unique par
  // étudiant, un nouveau message écrase l'ancien avant qu'il ait pu être lu
  // — inclure un signal trop fréquent ferait disparaître les alertes
  // importantes derrière du bruit) :
  //  - no_face_low_light, env_scan_*, face_reference_captured, pause_started,
  //    network_*, low_bandwidth_mode(_ended), screen_share_stopped :
  //    événements informatifs/de confort, jamais comptés comme fraude.
  // mouse_left_window a été ajouté (01/09, retour utilisateur) malgré
  // l'absence de cooldown à la source — voir BROADCAST_MIN_INTERVAL_MS
  // ci-dessous, qui limite spécifiquement sa fréquence de DIFFUSION en
  // direct sans jamais toucher au journal (logActivity/logProctoring
  // restent, eux, appelés à chaque occurrence réelle — preuve exhaustive).
  const LIVE_ALERT_EVENTS = new Set([
    'sustained_audio_detected','tab_switch','window_blur','fullscreen_exit',
    'multi_screen_detected','identity_mismatch_sustained',
    // 18/11/2026 — retirés de l'alerte EN DIRECT : « un simple mouvement de tête déclenche une alerte » (rapport des surveillants). Ces signaux faibles restent journalisés
    // et comptent dans les signaux combinés (patterns), mais ne font plus clignoter la vignette du surveillant : 'gaze_away', 'head_turned', 'mouse_left_window'.
    'talking_detected','whisper_detected',
    'no_face_detected','multiple_faces','face_covered','face_hidden_object_detected',
    'suspect_object_detected','suspect_object_confirmed',
    'devtools_attempt',
    'pattern_gaze_talk_mouth','pattern_object_gaze_away','pattern_multi_face_audio',
    'pattern_head_turned_talking','pattern_whisper_gaze','pattern_mouth_covered_audio',
    // Audit complet (01/09) — signal rare (un seul par session, au pire) et
    // important : la détection faciale (absence/multi-visages/identité) est
    // hors service pour tout le reste de l'examen. Le surveillant doit le
    // savoir immédiatement, pas seulement le découvrir a posteriori dans le
    // journal.
    'face_detection_unavailable',
  ])
  // Filet de sécurité générique (pas seulement pour mouse_left_window) : le
  // badge de surveillance est un slot UNIQUE par étudiant, donc un signal
  // répété inonderait l'écran même si chaque occurrence individuelle est
  // légitime. Les event_types déjà cadencés par leur propre cooldown source
  // (30s, voir ALERT_COOLDOWN/COOLDOWN/PATTERN_COOLDOWN_MS) ne sont jamais
  // freinés par ceci en pratique ; seuls les signaux sans cooldown source
  // (mouse_left_window) sont réellement concernés.
  const BROADCAST_MIN_INTERVAL_MS = 20_000
  const lastBroadcastRef = useRef<Record<string, number>>({})
  function broadcastLiveAlert(eventType:string, message:string) {
    try {
      const room = lkRoomRef.current
      if (!room || !room.localParticipant) return
      const now = Date.now()
      if (now - (lastBroadcastRef.current[eventType] || 0) < BROADCAST_MIN_INTERVAL_MS) return
      lastBroadcastRef.current[eventType] = now
      const payload = JSON.stringify({ kind:'proctor_live_alert', event_type:eventType, message, ts:now })
      // Au personnel présent SEULEMENT : sans destinataire, le message partait vers les 800 autres étudiants (800 × 800 messages, traités un à un par leur page).
      const dest = staffIdentities(Array.from(room.remoteParticipants.values()).map((p:any)=>p.identity))
      if (!dest.length) return
      room.localParticipant.publishData(new TextEncoder().encode(payload), { reliable:true, destinationIdentities: dest })
    } catch {}
  }
  async function logProctoring(aId:number,eventType:string,eventData:string) {
    if(sessionEndedRef.current) return
    if (LIVE_ALERT_EVENTS.has(eventType)) broadcastLiveAlert(eventType, eventData)
    try {
      const res=await api.post<{risk_score?:number;banned?:boolean}>(`/api/exam_attempts/${aId}/proctoring_event`,{event_type:eventType,event_data:eventData})
      if(res.risk_score!=null) setRiskScore(res.risk_score)
      if(res.banned) triggerBan()
    } catch {}
  }
  /** Code de sortie d'urgence émis pour CET étudiant (reçu par le heartbeat ou par la route dédiée avant l'examen). */
  function applyExitCode(aId:number, code:string|null) {
    if (code) {
      if (exitCodeRef.current === code) return
      exitCodeRef.current = code; setExitCode(code); setExitCodeOpen(true)
      // Client 1.10.0+ : le code est confié à l'application, la fenêtre « Code de sortie » le contient déjà (l'étudiant n'a plus qu'à cliquer sur « Quitter »). Anciens clients : saisie à la main, comme avant.
      const cb = getCeiClient()
      if (cb?.setExitCode) cb.setExitCode(code).then(r => { setExitPrefilled(!!r?.ok); setExitCanQuit(!!r?.ok && !!cb.quitWithCode) }).catch(() => { setExitPrefilled(false); setExitCanQuit(false) }); else { setExitPrefilled(false); setExitCanQuit(false) }
      setExitQuitMsg('')
      logActivity(aId,'client_exit_code_shown',"Code de sortie d'urgence affiché à l'étudiant").catch(()=>{})
    } else if (exitCodeRef.current) {
      exitCodeRef.current = null; setExitCode(null); setExitCodeOpen(false)          // utilisé, expiré ou remplacé : il disparaît de l'écran
      try { getCeiClient()?.setExitCode?.(null)?.catch(() => {}) } catch { /* application sans cette fonction */ }
      setExitPrefilled(false); setExitCanQuit(false); setExitQuitMsg('')
    }
  }
  /** Bouton « Quitter l'application » : le serveur vérifie le code puis l'application se ferme ; en cas de refus (code expiré ou déjà utilisé) le motif est affiché. */
  async function quitApplication() {
    const cb = getCeiClient(); if (!cb?.quitWithCode || exitQuitBusy) return
    setExitQuitBusy(true); setExitQuitMsg('')
    try { const r = await cb.quitWithCode(exitCodeRef.current || undefined); if (r && !r.ok) setExitQuitMsg(r.message || 'Le code a été refusé : demandez-en un nouveau au surveillant.') }
    catch { setExitQuitMsg("Impossible de quitter l'application pour le moment : réessayez ou demandez l'aide du surveillant.") }
    finally { setExitQuitBusy(false) }
  }
  async function logActivity(aId:number,eventType:string,eventData:string) {
    if(sessionEndedRef.current) return
    try {
      const res=await api.post<{banned?:boolean;alert_sent?:boolean;ban_reason?:string}>(`/api/exam_attempts/${aId}/log_activity`,{event_type:eventType,event_data:eventData})
      if(res.banned) triggerBan()
      else if(res.alert_sent) warnDetect("Comportement à risque détecté — l'enseignant a été alerté.")
    } catch {}
  }

  /* ── Corrélation de motifs comportementaux (inspiré de @timadey/proctor) ──
     Chaque signal brut (regard/tête/bouche/audio/objet/visages) est
     horodaté dans recentSignalsRef par les ticks qui le détectent déjà
     (visionEnrichedTick, initAudioMonitoring, faceDetectionTick). Un motif
     composite ne se déclenche QUE si plusieurs signaux indépendants tombent
     dans la même fenêtre glissante — bien plus fiable qu'un seul signal
     isolé (ex. un simple "regard détourné" peut être un coup d'œil normal ;
     "regard détourné" + "parole" + "bouche qui bouge" en même temps est un
     signal fort de communication avec un tiers hors champ). Les événements
     bruts individuels continuent d'être journalisés normalement (voir les
     ticks eux-mêmes) — un motif s'AJOUTE, il ne remplace rien. */
  const PATTERN_WINDOW_MS = 10_000
  const PATTERN_COOLDOWN_MS = 45_000
  function markSignal(name: string) { recentSignalsRef.current[name] = Date.now() }
  function within(name: string, now: number) {
    const t = recentSignalsRef.current[name]
    return t != null && now - t <= PATTERN_WINDOW_MS
  }
  const BEHAVIOR_PATTERNS: { name: string; needs: string[]; message: string }[] = [
    { name: 'pattern_gaze_talk_mouth',   needs: ['gazeAway','audioTalking','mouthTalking'], message: 'Regard détourné + parole + bouche en mouvement simultanément — communication probable avec une tierce personne' },
    { name: 'pattern_object_gaze_away',  needs: ['objectDetected','gazeAway'],               message: "Objet suspect détecté au moment même d'un regard détourné" },
    { name: 'pattern_multi_face_audio',  needs: ['multipleFaces','audioTalking'],            message: 'Plusieurs visages et de la parole détectés en même temps — plusieurs personnes présentes' },
    { name: 'pattern_head_turned_talking', needs: ['headTurned','audioTalking'],             message: 'Tête tournée hors de l\'écran pendant une prise de parole' },
    { name: 'pattern_whisper_gaze',      needs: ['audioWhisper','gazeAway'],                 message: 'Chuchotement détecté avec regard détourné de l\'écran' },
    { name: 'pattern_mouth_covered_audio', needs: ['mouthCovered','audioTalking'],           message: 'Bouche probablement couverte pendant une détection audio — tentative de dissimulation de la parole' },
  ]
  function checkBehaviorPatterns(curAId: number, now: number) {
    for (const p of BEHAVIOR_PATTERNS) {
      if (!p.needs.every(sig => within(sig, now))) continue
      if (now - (lastPatternAlertRef.current[p.name] || 0) < PATTERN_COOLDOWN_MS) continue
      lastPatternAlertRef.current[p.name] = now
      warnDetect(p.message)
      setAlertsDetect(a => [{ type: 'pattern', msg: p.message, at: new Date().toLocaleTimeString('fr-FR') }, ...a])
      logActivity(curAId, p.name, p.message).catch(() => {})
      logProctoring(curAId, p.name, p.message).catch(() => {})
      captureSnapshot(p.name, curAId, true, 1, null, 5_000)
    }
  }

  function triggerBan() {
    sessionEndedRef.current=true; setShowBanModal(true)
    ;[timerRef,saveRef,msgPollRef,extraPollRef,faceIntervalRef,heartbeatRef,multiScreenIntervalRef,yoloObjectIntervalRef].forEach(r=>{if(r.current)clearInterval(r.current)})
    if(lkRoomRef.current){try{lkRoomRef.current.disconnect()}catch{}}
  }

  async function pollTeacherMessages(aId:number) {
    if(sessionEndedRef.current) return
    try {
      const since=lastMsgTsRef.current?`?since=${encodeURIComponent(lastMsgTsRef.current)}`:''
      const res=await api.get<{banned?:boolean;risk_score?:number;messages?:{id?:number;eid?:string|null;type:string;message?:string;timestamp:string}[]}>(`/api/exam_attempts/${aId}/pending_messages${since}`)
      if(res.banned){triggerBan();return}
      if(res.risk_score!=null) setRiskScore(res.risk_score)
      for(const msg of res.messages??[]){
        // le repère n'avance que vers l'avant
        if(msg.timestamp&&(!lastMsgTsRef.current||msg.timestamp>lastMsgTsRef.current)) lastMsgTsRef.current=msg.timestamp
        if(msg.id!=null){
          if(seenTeacherMsgIdsRef.current.has(msg.id)) continue
          seenTeacherMsgIdsRef.current.add(msg.id)
        }
        handleTeacherMessage(msg)
      }
    } catch {}
  }

  function handleTeacherMessage(msg:{type:string;message?:string;eid?:string|null}) {
    // 20/11/2026 : le MÊME message ou appel du surveillant arrive par deux voies voulues (canal direct, puis relève du serveur 30 s plus tard). La reconnaissance par contenu ne tenait que 10 s :
    // au-delà, l'étudiant voyait le message ou la fenêtre d'appel une seconde fois. Désormais chaque événement porte un identifiant commun aux deux voies : traité une seule fois.
    if(msg.eid){
      if(seenTeacherEidsRef.current.has(msg.eid)) return
      seenTeacherEidsRef.current.add(msg.eid)
    } else {
      const dedupKey = `${msg.type}|${msg.message||''}`          // événements sans identifiant (anciennes versions, autres routes) : reconnaissance par contenu, comme avant
      const seenAt = recentTeacherMsgRef.current.get(dedupKey)
      const nowMs = Date.now()
      if(seenAt && nowMs-seenAt<10_000 && msg.type!=='ban') return // 'ban' reste géré par triggerBan(), déjà idempotent
      recentTeacherMsgRef.current.set(dedupKey, nowMs)
    }
    if(msg.type==='warning'){
      setWarnText(msg.message||"Avertissement de l'enseignant"); setShowWarnModal(true)
      setAlerts(a=>[{type:'teacher_warn',msg:msg.message||'Avertissement',at:new Date().toLocaleTimeString('fr-FR')},...a])
    } else if(msg.type==='message'){
      setMsgModalText(msg.message||''); setShowMsgModal(true)
      setAlerts(a=>[{type:'teacher_msg',msg:msg.message||'Message',at:new Date().toLocaleTimeString('fr-FR')},...a])
    } else if(msg.type==='ban') {
      triggerBan()
    } else if(msg.type==='private_call') {
      privateCallEidRef.current = msg.eid || null
      setShowPrivateCallModal(true)
    } else if(msg.type==='end_call') {
      // 30/11/2026 (test CEI Examen sous Windows) : la fin d'un appel n'arrive à l'étudiant que par la relève du serveur (jusqu'à 30 s plus tard). Si le surveillant avait
      // déjà rappelé entre-temps, cette ancienne « fin d'appel » coupait le NOUVEL appel (coupure 10 à 20 s après chaque rappel). Son identifiant est « end-<identifiant de l'appel> » :
      // elle n'agit que sur l'appel qu'elle termine.
      if(isStaleEndCall(msg.eid, privateCallEidRef.current)) return
      if(privateRoomRef.current) leavePrivateCall()
      setShowPrivateCallModal(false)
    } else if(msg.type==='identity_cleared') {
      // Correctif sécurité (27/08) — déblocage EXPLICITE décidé par le
      // serveur suite à validation humaine (identity_manual_verify côté
      // surveillant), jamais silencieux côté client. Relance une capture de
      // référence fraîche.
      identityFrozenRef.current = false
      setIdentityUnderReview(false)
      setAlerts(a=>[{type:'teacher_msg',msg:msg.message||'Identité confirmée par le surveillant',at:new Date().toLocaleTimeString('fr-FR')},...a])
      captureReferenceFnRef.current?.()
    }
  }

  async function acceptPrivateCall() {
    setShowPrivateCallModal(false)
    const aId = attemptRef.current; if(!aId) return
    if(privateRoomRef.current) await leavePrivateCall({silent:true})   // encore dans l'appel précédent (le surveillant a rappelé aussitôt) : on le quitte sans bruit avant de rejoindre le nouveau
    try {
      const tok = await api.get<{ws_url:string;token:string}>(`/api/exam_attempts/${aId}/private_token`)
      const LK = (window as any).LivekitClient
      if(!LK) { toastErr('Module d\'appel non disponible'); return }
      const pr = new LK.Room({ adaptiveStream:true, dynacast:true })
      privateRoomRef.current = pr

      /* Afficher le panel immédiatement pour que les refs soient dans le DOM */
      setPrivateCallActive(true)

      function attachTrack(track:any) {
        if(track.kind === 'video') {
          /* Tenter d'abord direct, sinon avec timeout pour laisser React rendre */
          if(privateTeacherVidRef.current) { try { track.attach(privateTeacherVidRef.current) } catch {} }
          else setTimeout(() => { if(privateTeacherVidRef.current) try { track.attach(privateTeacherVidRef.current) } catch {} }, 200)
        } else if(track.kind === 'audio') {
          if(privateTeacherAudRef.current) { try { track.attach(privateTeacherAudRef.current) } catch {} }
          else setTimeout(() => { if(privateTeacherAudRef.current) try { track.attach(privateTeacherAudRef.current) } catch {} }, 200)
        }
      }

      pr.on(LK.RoomEvent.TrackSubscribed, (track:any) => { attachTrack(track) })
      pr.on(LK.RoomEvent.Disconnected, () => { if(privateRoomRef.current === pr) leavePrivateCall() })   // seulement pour LA salle en cours (l'ancienne, quittée, ne coupe pas la nouvelle)

      await pr.connect(tok.ws_url, tok.token)

      /* Attacher les tracks déjà présents (si le professeur avait publié avant la connexion) */
      pr.remoteParticipants.forEach((p:any) => {
        p.trackPublications.forEach((pub:any) => {
          if(pub.track) attachTrack(pub.track)
        })
      })

      try {
        // Le micro de l'examen est déjà ouvert : on en publie une copie tout de suite au lieu de rouvrir le micro (plusieurs secondes d'attente, rapport du 17/11).
        const live = camStream.current?.getAudioTracks().find(t => t.readyState === 'live')
        const micTrack = live ? new LK.LocalAudioTrack(live.clone(), undefined, false) : await LK.createLocalAudioTrack()
        await pr.localParticipant.publishTrack(micTrack)
        privateMicTrackRef.current = micTrack
        setPrivateMicOn(true)
      } catch {}
      /* Publier la caméra (clonée depuis le flux de surveillance déjà actif, comme pour la room générale) */
      try {
        const camTracks = camStream.current?.getVideoTracks()
        if(camTracks?.length) {
          const vt = new LK.LocalVideoTrack(camTracks[0].clone(), undefined, false)
          await pr.localParticipant.publishTrack(vt, { simulcast:true, videoEncoding:{ maxBitrate:300_000, maxFramerate:15 } })
          privateCamTrackRef.current = vt
        }
      } catch {}
      setAlerts(a=>[{type:'private_call',msg:"Appel privé avec le surveillant en cours",at:new Date().toLocaleTimeString('fr-FR')},...a])
    } catch(e:any) {
      setPrivateCallActive(false)
      toastErr(errMsg(e) || "Impossible de rejoindre l'appel privé")
    }
  }

  async function leavePrivateCall(opts?:{silent?:boolean}) {
    if(leavingCallRef.current) return
    leavingCallRef.current = true
    try {
    if(privateMicTrackRef.current) {
      try { await privateRoomRef.current?.localParticipant.unpublishTrack(privateMicTrackRef.current) } catch {}
      privateMicTrackRef.current.stop(); privateMicTrackRef.current = null
    }
    if(privateCamTrackRef.current) {
      try { await privateRoomRef.current?.localParticipant.unpublishTrack(privateCamTrackRef.current) } catch {}
      privateCamTrackRef.current.stop(); privateCamTrackRef.current = null
    }
    if(privateRoomRef.current) {
      try { await privateRoomRef.current.disconnect() } catch {}
      privateRoomRef.current = null
    }
    const aId = attemptRef.current
    if(aId && !opts?.silent) postStudentMessage('[FIN_APPEL] Appel privé terminé.')
    setPrivateCallActive(false); setPrivateMicOn(false)
    if(privateTeacherVidRef.current) { try { (privateTeacherVidRef.current as any).srcObject = null } catch {} }
    } finally { leavingCallRef.current = false }
  }

  async function togglePrivateMic() {
    const LK = (window as any).LivekitClient
    if(!privateRoomRef.current || !LK) return
    if(privateMicOn) {
      if(privateMicTrackRef.current) {
        try { await privateRoomRef.current.localParticipant.unpublishTrack(privateMicTrackRef.current) } catch {}
        privateMicTrackRef.current.stop(); privateMicTrackRef.current = null
      }
      setPrivateMicOn(false)
    } else {
      try {
        const t = await LK.createLocalAudioTrack()
        await privateRoomRef.current.localParticipant.publishTrack(t)
        privateMicTrackRef.current = t; setPrivateMicOn(true)
      } catch(e:any) { toastErr(errMsg(e) || 'Micro indisponible') }
    }
  }

  async function captureSnapshot(eventType:string,aId:number,faceDetected=true,facesCount=1,confidenceScore:number|null=null,minCooldown=30_000) {
    if(sessionEndedRef.current) return
    // Connexion faible : espacer davantage les captures (elles concurrencent
    // la bande passante nécessaire à l'enregistrement des réponses).
    if(networkQualityRef.current==='poor') minCooldown*=2
    const now=Date.now(); if(now-lastSnapRef.current<minCooldown) return
    const vid=videoRef.current; if(!vid||vid.readyState<2||vid.videoWidth===0) return
    try {
      lastSnapRef.current=now
      const c=document.createElement('canvas'); c.width=320; c.height=240
      const ctx=c.getContext('2d')!
      ctx.drawImage(vid,0,0,320,240)
      // Luminosité moyenne (0-255), échantillonnée sur l'image capturée —
      // signale à l'IA/au surveillant une caméra/éclairage insuffisant
      // (colonne frame_analysis déjà présente en base mais jamais alimentée
      // jusqu'ici).
      const brightness = sampleBrightness(vid)
      if(brightness!==null && (brightness<BRIGHTNESS_LOW||brightness>BRIGHTNESS_HIGH) && now-lastLightWarnRef.current>60_000) {
        lastLightWarnRef.current=now
        warnDetect(brightness<BRIGHTNESS_LOW ? "Éclairage insuffisant détecté — rapprochez-vous d'une source de lumière." : 'Éclairage trop fort détecté — évitez un contre-jour direct.')
      }
      const frameAnalysis = brightness!==null ? JSON.stringify({brightness,width:vid.videoWidth,height:vid.videoHeight}) : null
      await api.post(`/api/exam_attempts/${aId}/camera_snapshot`,{event_type:eventType,image_data:c.toDataURL('image/jpeg',0.55),face_detected:faceDetected,faces_count:facesCount,confidence_score:confidenceScore,frame_analysis:frameAnalysis})
    } catch {}
  }

  /* La caméra transmet-elle vraiment des images ? Une piste terminée, coupée ou figée (pilote, autre application) n'est PAS une absence de l'étudiant : sans ce contrôle,
     « visage absent » était compté (et alertait le surveillant) pendant toute la panne de caméra — constat du rapport du 17/11. */
  function cameraFeedState(vid:HTMLVideoElement): 'ok'|'ended'|'muted'|'frozen' {
    const t=camStream.current?.getVideoTracks()[0]
    if(!t||t.readyState==='ended') return 'ended'
    if(t.muted||!t.enabled) return 'muted'
    try{
      const q=(vid as any).getVideoPlaybackQuality?.()
      if(q){
        const prev=camFramesRef.current, now=Date.now()
        camFramesRef.current={total:q.totalVideoFrames,at:now}
        if(prev.total>=0&&q.totalVideoFrames===prev.total&&now-prev.at>=4000&&!vid.paused) return 'frozen'
      }
    }catch{}
    return 'ok'
  }

  /* Phase 7 — contrôle de vivacité : une photo/vidéo tenue devant la caméra
     ne peut pas cligner des yeux sur commande. Signal fort (journalisé,
     alimente le score de risque) plutôt que blocage strict de l'examen —
     un faux négatif (clignement manqué pour une vraie personne : éclairage,
     vitesse) ne doit pas empêcher un étudiant légitime de composer. */
  async function runLivenessCheck(aId:number): Promise<boolean> {
    if (!isProctoringVisionReady()) return true
    const vid = videoRef.current; if (!vid) return true
    setLivenessStatus('waiting_blink')
    // La concentration sur un écran réduit documentairement le rythme de
    // clignement (parfois 1 toutes les 8-10s) — une fenêtre unique de 6s
    // pénalisait des étudiants légitimes qui n'avaient simplement pas encore
    // cligné. Fenêtre élargie à 8s + une seconde tentative avant de conclure
    // à un échec, plutôt qu'un seul essai sec.
    async function attempt(windowMs:number): Promise<boolean> {
      const deadline = Date.now() + windowMs
      let sawOpenEyes = false
      while (Date.now() < deadline) {
        const sig = analyzeFace(vid!, Date.now())
        if (sig && sig.faceCount === 1) {
          const blink = Math.max(sig.blinkLeft ?? 0, sig.blinkRight ?? 0)
          if (blink < 0.3) sawOpenEyes = true
          if (sawOpenEyes && blink > 0.6) return true
        }
        await new Promise(r => setTimeout(r, 300))
      }
      return false
    }
    let sawBlink = await attempt(8000)
    if (!sawBlink) {
      await new Promise(r => setTimeout(r, 1000))
      sawBlink = await attempt(8000)
    }
    setLivenessStatus('ok')
    if (!sawBlink) {
      logActivity(aId,'liveness_check_failed','Aucun clignement détecté lors de la capture de référence (2 tentatives)').catch(()=>{})
      logProctoring(aId,'liveness_check_failed','Aucun clignement détecté').catch(()=>{})
    }
    return sawBlink
  }

  function initFaceDetection(aId:number) {
    const FACEAPI_MODEL_URL='/models/faceapi'
    // Repli CDN (retour utilisateur 01/09, audit complet suite à un
    // signalement de détection multi-visages non fiable) — même principe
    // que initProctoringVision (MediaPipe) : local d'abord, CDN en secours
    // si le réseau/l'hébergement local échoue, jamais un échec total et
    // silencieux. Package correspondant à /vendor/face-api.js (voir plus
    // bas), vérifié joignable (poids réellement servis sous /model, pas
    // /models — chemin propre à ce miroir jsDelivr).
    const FACEAPI_MODEL_URL_CDN='https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.12/model'
    const ALERT_COOLDOWN=30_000
    // Abaissé 3 → 2 (05/11/2026, demande du propriétaire) : contrôle toutes les 5 s, donc une absence doit durer ~10 s (au lieu de
    // ~15 s) avant d'être signalée. La tolérance vient d'ailleurs : seconde détection sur image éclaircie avant de compter une
    // absence, absence classée « éclairage faible » (non pénalisante) en image sombre, rappel espacé de 90 s, poids de risque réduit.
    const CONSEC_ALERT=2
    // Une absence continue n'est re-signalée que toutes les 90 s (30 s avant) : le surveillant voit déjà l'état en direct.
    const NO_FACE_COOLDOWN=90_000
    // Détection de personne(s) supplémentaire(s) : seuil plus court que le
    // reste (10s au lieu de 15s) — signal plus fiable/moins ambigu qu'une
    // absence de visage ou un léger mismatch, donc pas besoin d'attendre
    // autant de confirmations consécutives avant de réagir.
    const CONSEC_ALERT_MULTI=2
    const RECAPTURE_AFTER=5
    const RECOG_THRESHOLD=0.55
    let refCapturing=false
    let consGood=0

    async function captureReference() {
      captureReferenceFnRef.current = captureReference
      const fa=(window as any).faceapi; if(!fa||refCapturing) return
      const vid=videoRef.current; if(!vid||vid.readyState<2) return
      refCapturing=true; refDescRef.current=null; const captured:Float32Array[]=[]
      setFaceStatus('warn')
      const opts=new fa.TinyFaceDetectorOptions({inputSize:320,scoreThreshold:0.55})
      // Échantillons regard/tête pendant que l'étudiant regarde déjà la
      // caméra pour la photo — sert d'étalonnage individuel (voir gazeBaselineRef).
      const gazeSamples:{x:number|null;y:number|null;yaw:number|null}[]=[]
      for(let i=0;i<3;i++){
        if(i>0) await new Promise(r=>setTimeout(r,1500))
        try{
          const det=await fa.detectSingleFace(vid,opts).withFaceLandmarks().withFaceDescriptor()
          if(det){captured.push(det.descriptor)}
          else{refCapturing=false;setTimeout(captureReference,4000);return}
          if(isProctoringVisionReady()){
            const sig=analyzeFace(vid,Date.now())
            if(sig&&sig.faceCount===1) gazeSamples.push({x:sig.gazeX,y:sig.gazeY,yaw:sig.headYaw})
          }
        }catch{refCapturing=false;setTimeout(captureReference,4000);return}
      }
      runLivenessCheck(attemptRef.current||aId).catch(()=>{})
      {
        const xs=gazeSamples.map(s=>s.x).filter((v):v is number=>v!==null)
        const ys=gazeSamples.map(s=>s.y).filter((v):v is number=>v!==null)
        const yaws=gazeSamples.map(s=>s.yaw).filter((v):v is number=>v!==null)
        const mean=(a:number[])=>a.reduce((s,v)=>s+v,0)/a.length
        const spread=(a:number[],m:number)=>Math.sqrt(a.reduce((s,v)=>s+(v-m)**2,0)/a.length)
        if(xs.length>=2&&ys.length>=2&&yaws.length>=2){
          const mx=mean(xs), my=mean(ys), myaw=mean(yaws)
          gazeBaselineRef.current={x:mx,y:my,spreadX:spread(xs,mx),spreadY:spread(ys,my),yaw:myaw,spreadYaw:spread(yaws,myaw)}
        }
      }
      if(captured.length===3){
        const size=captured[0].length; const avg=new Float32Array(size)
        for(const d of captured) for(let j=0;j<size;j++) avg[j]+=d[j]/3
        refDescRef.current=avg
        consNoFaceRef.current=0; consMismatchRef.current=0; consGood=0
        identityFrozenRef.current=false; setIdentityUnderReview(false)
        const c=document.createElement('canvas'); c.width=320; c.height=240
        const v=videoRef.current; if(v){c.getContext('2d')!.drawImage(v,0,0,320,240)}
        const imgB64=c.toDataURL('image/jpeg',0.7).split(',')[1]
        const curAId=attemptRef.current||aId
        try{await api.post(`/api/exam_attempts/${curAId}/camera_snapshot`,{event_type:'face_reference_captured',image_data:'data:image/jpeg;base64,'+imgB64,face_detected:true,faces_count:1,confidence_score:null})}catch{}
        try{await logProctoring(curAId,'face_reference_captured','Référence faciale capturée (3 frames)')}catch{}
        setFaceStatus('ok')
      }
      refCapturing=false
    }

    async function faceDetectionTick() {
      const fa=(window as any).faceapi; if(!fa||refCapturing) return
      const vid=videoRef.current; if(!vid||vid.readyState<2||vid.videoWidth===0) return
      if(sessionEndedRef.current){if(faceIntervalRef.current)clearInterval(faceIntervalRef.current);return}
      if(breakActiveRef.current) return
      const curAId=attemptRef.current||aId; const now=Date.now()
      // Seuil abaissé 0.45→0.2 (retour utilisateur 01/09 : un ami présent
      // dans le cadre n'était pas détecté). Vérifié sur une vraie photo à 2
      // visages (l'un net et de face, l'autre tourné/flou, cas réaliste
      // d'une deuxième personne qui se penche brièvement dans le cadre) :
      // au seuil 0.45, TinyFaceDetector ne détectait QUE le premier visage
      // (score 0.76) et ratait complètement le second (score 0.22, sous le
      // seuil) — testé précisément, 0.25 était ENCORE trop haut (0.22<0.25),
      // seul 0.2 récupère les deux, sans changer le coût de calcul
      // (inputSize inchangé). Le filtre à 2 vérifications consécutives
      // (CONSEC_ALERT_MULTI, 10s) reste la protection contre un faux
      // positif isolé (reflet, affiche en arrière-plan).
      const opts=new fa.TinyFaceDetectorOptions({inputSize:320,scoreThreshold:0.2})
      try{
        // Retour utilisateur (01/09) : plusieurs visages présents mais jamais
        // signalés. Cause trouvée — dès qu'une référence existait, CE tick
        // calculait aussi les descripteurs de reconnaissance (128 valeurs,
        // coûteux) pour CHAQUE visage détecté, y compris quand il y en avait
        // plusieurs — alors que seule la comparaison d'identité (cas à UN
        // seul visage) en a besoin. Un échec de ce calcul plus lourd sur un
        // second visage tombait dans le catch{} global ci-dessous et
        // effaçait silencieusement le comptage lui-même, qui n'en avait
        // pourtant pas besoin. Le comptage (présence/absence/plusieurs
        // visages — signal prioritaire) utilise désormais TOUJOURS le
        // pipeline léger ; les descripteurs ne sont calculés qu'ensuite,
        // séparément, et seulement dans le cas à un seul visage (voir plus
        // bas) — leur échec éventuel n'efface plus jamais ce comptage déjà
        // acquis.
        let dets = await fa.detectAllFaces(vid,opts)
        // Seconde chance avant de compter une absence : image sombre ou en contre-jour → on la corrige (luminosité/contraste)
        // et on relance la détection. Évite les fausses absences en faible luminosité sans abaisser le niveau d'exigence
        // (une vraie absence reste absente après correction). Sans effet sur un navigateur qui ne gère pas ctx.filter.
        if (dets.length === 0) {
          try {
            const b = sampleBrightness(vid)
            if (b !== null && (b < LIGHT_RETRY_BELOW || b > BRIGHTNESS_HIGH)) {
              const cv = document.createElement('canvas'); cv.width = vid.videoWidth || 640; cv.height = vid.videoHeight || 480
              const cx: any = cv.getContext('2d')
              if (cx && 'filter' in cx) {
                const f = Math.min(3, Math.max(0.6, 110 / Math.max(b, 8)))
                cx.filter = `brightness(${f.toFixed(2)}) contrast(1.2)`
                cx.drawImage(vid, 0, 0, cv.width, cv.height)
                dets = await fa.detectAllFaces(cv, opts)
              }
            }
          } catch {}
        }
        const count=dets.length
        const feedBad = count===0 ? cameraFeedState(vid)!=='ok' : (camFramesRef.current={total:-1,at:0}, false)
        if(count===0&&feedBad){
          // Caméra défaillante : aucune pénalité, aucun « visage absent » ; l'étudiant est prévenu et la diffusion est rétablie par le contrôle des pistes.
          consNoFaceRef.current=0; setFaceStatus('warn'); setFaceIssue('no_face')
          if(now-lastCamUnavailRef.current>NO_FACE_COOLDOWN){
            lastCamUnavailRef.current=now
            warnDetect("Votre caméra ne transmet plus d'image : vérifiez qu'elle est branchée et qu'aucune autre application ne l'utilise")
            logActivity(curAId,'camera_unavailable','Caméra sans image (piste terminée, coupée ou figée)').catch(()=>{})
            logProctoring(curAId,'camera_unavailable','Caméra sans image').catch(()=>{})
            const room=lkRoomRef.current, LK=(window as any).LivekitClient
            if(room&&LK) ensureMediaPublished(room,LK)
          }
        } else if(count===0){
          consNoFaceRef.current++; consMismatchRef.current=0; consMultiRef.current=0; consGood=0
          if(consNoFaceRef.current>=CONSEC_ALERT){
            setFaceStatus('bad'); setFaceIssue('no_face')
            if(now-lastFaceAlertRef.current.no_face>NO_FACE_COOLDOWN){
              lastFaceAlertRef.current.no_face=now
              // Retour DFIP — une luminosité insuffisante/excessive rend la
              // détection faciale peu fiable ; dans ce cas on ne pénalise pas
              // l'étudiant comme une vraie absence (event à risque nul,
              // purement informatif), on l'invite plutôt à corriger l'éclairage.
              // Un visage absent est souvent un visage MASQUÉ par un objet
              // tenu devant la caméra (téléphone, feuille...) — retour
              // utilisateur du 22/08 : le surveillant ne voyait que "Visage
              // non détecté" sur des captures montrant pourtant clairement
              // un téléphone, car la détection d'objet tourne indépendamment
              // (son propre compteur/délai, voir visionEnrichedTick) et
              // n'avait pas forcément atteint son propre seuil au même
              // instant. On vérifie donc explicitement l'objet SUR CE MÊME
              // CADRE dès qu'un visage manque, plutôt que d'attendre que les
              // deux détections s'alignent par hasard.
              // Seuil abaissé (0.4, pas 0.5) — vérifié avec de vraies photos
              // de production montrant ce cas exact : le téléphone masquant
              // le visage n'atteignait que 0.46 de confiance sur l'une
              // d'elles. Acceptable ici car le contexte (visage déjà confirmé
              // absent 3 fois de suite) est un signal fort en soi ; on ne
              // fait qu'enrichir l'explication d'un événement déjà journalisé,
              // pas créer une nouvelle accusation isolée.
              const objHere = analyzeObjects(vid, now, 0.4)
              const objLabel = objHere?.phoneDetected?'téléphone':objHere?.bookDetected?'livre/document':objHere?.otherScreenDetected?'écran supplémentaire':null
              if (objLabel) {
                const detail = objHere!.matches.map(m=>`${m.label} (confiance ${(m.score*100).toFixed(0)}%)`).join(', ')
                warnDetect(`Visage masqué — ${objLabel} détecté devant la caméra`)
                setAlertsDetect(a => [{type:'object',msg:`Visage masqué — ${objLabel} détecté devant la caméra`,at:new Date().toLocaleTimeString('fr-FR')},...a])
                logActivity(curAId,'face_hidden_object_detected',`Visage non détecté, objet identifié dans le cadre : ${detail}`).catch(()=>{})
                logProctoring(curAId,'face_hidden_object_detected',`Visage non détecté, objet identifié dans le cadre : ${detail}`).catch(()=>{})
                captureSnapshot('face_hidden_object_detected',curAId,false,0,null,5_000)
              } else {
                const brightness = sampleBrightness(vid)
                const poorLight = brightness!==null && (brightness<BRIGHTNESS_LOW||brightness>BRIGHTNESS_HIGH)
                if(poorLight){
                  warnDetect("Éclairage insuffisant — l'IA ne peut pas vérifier votre présence de façon fiable, améliorez la luminosité")
                  logActivity(curAId,'no_face_low_light',`Absent ${consNoFaceRef.current} vérifications consécutives (luminosité=${brightness})`).catch(()=>{})
                  logProctoring(curAId,'no_face_low_light',`Absent ${consNoFaceRef.current} vérifications consécutives (luminosité=${brightness})`).catch(()=>{})
                } else {
                  warnDetect('Aucun visage détecté — repositionnez-vous face à la caméra')
                  logActivity(curAId,'no_face_detected',`Absent ${consNoFaceRef.current} vérifications consécutives`).catch(()=>{})
                  logProctoring(curAId,'no_face_detected',`Absent ${consNoFaceRef.current} vérifications consécutives`).catch(()=>{})
                }
                captureSnapshot(poorLight?'no_face_low_light':'no_face_detected',curAId,false,0,null,5_000)
              }
            }
          } else { setFaceStatus('warn'); setFaceIssue('no_face') }
        } else if(count>1){
          markSignal('multipleFaces')
          consMultiRef.current++; consNoFaceRef.current=0; consMismatchRef.current=0; consGood=0
          if(consMultiRef.current>=CONSEC_ALERT_MULTI){
            setFaceStatus('bad'); setFaceIssue('multiple')
            if(now-lastFaceAlertRef.current.multiple>ALERT_COOLDOWN){
              lastFaceAlertRef.current.multiple=now
              warnDetect(`${count} visages détectés — éloignez toute autre personne`)
              logProctoring(curAId,'multiple_faces',`${count} visages`).catch(()=>{})
              captureSnapshot('multiple_faces',curAId,true,count,null,5_000)
            }
          } else { setFaceStatus('warn'); setFaceIssue('multiple') }
        } else {
          consNoFaceRef.current=0; consMultiRef.current=0
          if(identityFrozenRef.current){
            // Correctif sécurité (27/08) — signalement déjà émis, en attente
            // de validation humaine (voir handleTeacherMessage
            // 'identity_cleared'). On ne ré-analyse plus rien tant que le
            // surveillant n'a pas tranché : plus de recapture silencieuse,
            // plus de spam de logs, plus de dérive EMA de la référence.
            setFaceStatus('bad'); setFaceIssue('mismatch')
          } else if(refDescRef.current){
            // Calcul du descripteur ISOLÉ dans son propre try/catch — un
            // échec ici (frame de mauvaise qualité, timing WebGL...) ne doit
            // plus jamais remonter jusqu'au catch{} global qui, avant ce
            // correctif, effaçait aussi le comptage de visages déjà établi
            // ci-dessus. Au pire, ce cycle-ci ne vérifie pas l'identité —
            // sans conséquence, le prochain tick (5s) réessaiera.
            let dist: number | null = null
            let singleDescriptor: Float32Array | null = null
            try {
              const single = await fa.detectSingleFace(vid,opts).withFaceLandmarks().withFaceDescriptor()
              if (single) { singleDescriptor = single.descriptor; dist = fa.euclideanDistance(single.descriptor, refDescRef.current) }
            } catch {}
            if(dist===null){
              // Descripteur indisponible ce cycle — ne pas pénaliser.
            } else if(dist<=RECOG_THRESHOLD){
              consMismatchRef.current=0; consGood++
              setFaceStatus('ok'); setFaceIssue('none')
              if(consGood%10===0&&dist<0.4&&singleDescriptor){
                const alpha=0.1; const upd=new Float32Array(refDescRef.current.length)
                for(let i=0;i<upd.length;i++) upd[i]=(1-alpha)*refDescRef.current[i]+alpha*singleDescriptor[i]
                refDescRef.current=upd
              }
            } else {
              consMismatchRef.current++; consGood=0
              if(consMismatchRef.current>=CONSEC_ALERT){
                if(consMismatchRef.current===RECAPTURE_AFTER){
                  // Correctif sécurité (27/08) — remplace l'ancienne
                  // recapture automatique silencieuse (risque de
                  // substitution de personne acceptée sans validation
                  // humaine). On gèle désormais la référence et on exige un
                  // verdict explicite du surveillant (identity_manual_verify)
                  // avant toute reprise de la reconnaissance faciale.
                  identityFrozenRef.current = true
                  setFaceStatus('bad'); setFaceIssue('mismatch')
                  setIdentityUnderReview(true)
                  const detail = `distance=${dist.toFixed(3)}, ${consMismatchRef.current} vérifications consécutives`
                  logActivity(curAId,'identity_mismatch_sustained',detail).catch(()=>{})
                  logProctoring(curAId,'identity_mismatch_sustained',detail).catch(()=>{})
                  captureSnapshot('identity_mismatch_sustained',curAId,true,1,1-dist,5_000)
                } else { setFaceStatus('warn'); setFaceIssue('mismatch') }
              } else { setFaceStatus('warn'); setFaceIssue('mismatch') }
            }
          } else { setFaceStatus('ok'); setFaceIssue('none'); consGood++ }
        }
      }catch{}
      visionEnrichedTick(curAId, now)
    }

    // Phases 3+4+5 — regard, orientation de la tête, parole, objets suspects
    // (MediaPipe, en complément de face-api.js ci-dessus qui reste
    // responsable du comptage/de la reconnaissance faciale). Seuils fixés à
    // des valeurs raisonnables mais non calibrées en conditions réelles —
    // aucune caméra/visage disponible pour un test visuel en dehors du
    // navigateur de l'étudiant ; à ajuster après un premier retour d'usage.
    async function visionEnrichedTick(curAId:number, now:number) {
      if (!isProctoringVisionReady()) return
      const vid=videoRef.current; if(!vid||vid.readyState<2) return
      const COOLDOWN=30_000
      // Seuil élargi sur le regard/la tête + davantage de vérifications
      // consécutives exigées (vs CONSEC_ALERT=3 pour le reste) : les
      // reflets sur des verres de lunettes provoquent des sauts brefs de la
      // position mesurée de l'iris, qu'un seuil serré confondrait avec un
      // détournement du regard. Un vrai détournement reste large et soutenu,
      // donc cette marge ne réduit pas la détection réelle.
      const CONSEC_ALERT_GAZE = 8        // 4 → 8 (18/11/2026) : un mouvement de tête ou de regard doit durer pour compter

      const sig = analyzeFace(vid, now)
      if (sig && sig.faceCount === 1) {
        const baseline = gazeBaselineRef.current
        // Correctif (01/09, retour utilisateur — regard/tête plus détectés
        // du tout après le 27/08) : la compensation par pose 3D (Phase X,
        // point C) et le calcul de headYaw dont elle dépendait (matrice de
        // transformation MediaPipe, jamais vérifiés sur une vraie webcam —
        // le commentaire d'origine le disait déjà explicitement) sont
        // retirés ici. Restaure le calcul exact du 26/08 (dernière version
        // confirmée fonctionner en usage réel) : gazeX/gazeY directs, sans
        // compensation par le lacet de la tête.
        const gazeAway = baseline
          ? (sig.gazeX!==null && Math.abs(sig.gazeX-baseline.x)>Math.max(0.28, baseline.spreadX*3))
            || (sig.gazeY!==null && Math.abs(sig.gazeY-baseline.y)>Math.max(0.24, baseline.spreadY*3))
          : (sig.gazeX!==null && (sig.gazeX<0.20||sig.gazeX>0.80)) || (sig.gazeY!==null && (sig.gazeY<0.15||sig.gazeY>0.85))
        if (gazeAway) markSignal('gazeAway')
        consGazeAwayRef.current = gazeAway ? consGazeAwayRef.current+1 : 0
        if (consGazeAwayRef.current>=CONSEC_ALERT_GAZE && now-(lastVisionAlertRef.current.gaze||0)>COOLDOWN) {
          lastVisionAlertRef.current.gaze=now
          warnDetect('Regard détourné de l\'écran de façon prolongée')
          setAlertsDetect(a => [{type:'gaze',msg:'Regard détourné de l\'écran de façon prolongée',at:new Date().toLocaleTimeString('fr-FR')},...a])
          logActivity(curAId,'gaze_away',`Regard détourné (${consGazeAwayRef.current} vérifications consécutives)`).catch(()=>{})
          logProctoring(curAId,'gaze_away','Regard détourné de façon prolongée').catch(()=>{})
        }

        const headTurned = baseline
          ? sig.headYaw!==null && Math.abs(sig.headYaw-baseline.yaw)>Math.max(0.35, baseline.spreadYaw*3)
          : sig.headYaw!==null && Math.abs(sig.headYaw)>0.6
        if (headTurned) markSignal('headTurned')
        consHeadTurnRef.current = headTurned ? consHeadTurnRef.current+1 : 0
        if (consHeadTurnRef.current>=CONSEC_ALERT_GAZE && now-(lastVisionAlertRef.current.head||0)>COOLDOWN) {
          lastVisionAlertRef.current.head=now
          warnDetect('Tête tournée hors de l\'écran de façon prolongée')
          setAlertsDetect(a => [{type:'head',msg:'Tête tournée hors de l\'écran de façon prolongée',at:new Date().toLocaleTimeString('fr-FR')},...a])
          logActivity(curAId,'head_turned',`Tête tournée (yaw=${sig.headYaw?.toFixed(2)})`).catch(()=>{})
          logProctoring(curAId,'head_turned','Tête tournée de façon prolongée').catch(()=>{})
        }

        const talking = sig.mouthOpen!==null && sig.mouthOpen>0.4
        if (talking) markSignal('mouthTalking')
        consMouthRef.current = talking ? consMouthRef.current+1 : 0
        if (consMouthRef.current>=CONSEC_ALERT && now-(lastVisionAlertRef.current.mouth||0)>COOLDOWN) {
          lastVisionAlertRef.current.mouth=now
          warnDetect('Parole probable détectée')
          setAlertsDetect(a => [{type:'talking',msg:'Parole probable détectée',at:new Date().toLocaleTimeString('fr-FR')},...a])
          logActivity(curAId,'talking_detected','Bouche ouverte de façon prolongée — parole probable').catch(()=>{})
          logProctoring(curAId,'talking_detected','Parole probable détectée').catch(()=>{})
        }

        // Proxy "bouche couverte" — heuristique, pas une vraie détection de
        // main : quand un visage est détecté (faceCount===1, donc le cadrage
        // général est bon) mais que jawOpen ne se calcule pas du tout
        // (mouthOpen reste null), c'est le signe que la région basse du
        // visage n'est pas exploitable pour MediaPipe — main, feuille ou
        // objet devant la bouche en est une cause plausible parmi d'autres
        // (angle extrême, flou). Exige plusieurs vérifications consécutives
        // comme le reste de l'anti-fraude pour ne pas réagir à un seul
        // instant de flou.
        const mouthCovered = sig.mouthOpen === null
        if (mouthCovered) markSignal('mouthCovered')
        consMouthCoveredRef.current = mouthCovered ? consMouthCoveredRef.current+1 : 0
        if (consMouthCoveredRef.current>=CONSEC_ALERT_GAZE && now-(lastVisionAlertRef.current.mouthCovered||0)>COOLDOWN) {
          lastVisionAlertRef.current.mouthCovered=now
          logActivity(curAId,'face_covered','Bas du visage non exploitable par la détection (possible occultation)').catch(()=>{})
          logProctoring(curAId,'face_covered','Bas du visage non exploitable par la détection').catch(()=>{})
        }

        // Anti-usurpation — voir prevBlendshapesRef ci-dessus pour le
        // principe. Fenêtre resserrée à 8 échantillons (~40s à raison d'un
        // tick/5s) — retour utilisateur (01/09) : 2-3min jugé trop lent.
        // Marge conservée (4x) au-dessus du rythme de clignement le plus
        // lent documenté (1/8-10s en pleine concentration, voir
        // runLivenessCheck plus haut) — vérifié par simulation avant ce
        // changement : ce cas limite précis ne déclenche toujours pas.
        // Double corroboration exigée (mouvement ET clignement absents sur
        // TOUTE la fenêtre) pour limiter le risque de faux positif d'un
        // signal jamais calibré sur une vraie webcam.
        if (sig.blendshapes) {
          const blink = Math.max(sig.blinkLeft ?? 0, sig.blinkRight ?? 0)
          const prev = prevBlendshapesRef.current
          if (prev) {
            let energy = 0
            for (const key in sig.blendshapes) energy += Math.abs(sig.blendshapes[key] - (prev[key] ?? 0))
            // Fenêtres alignées EXACTEMENT sur les mêmes échantillons (pas de
            // vérification temporelle séparée pour le clignement, qui peut se
            // désynchroniser en bord de fenêtre — corrigé après simulation :
            // une version antérieure basée sur "clignement vu il y a moins de
            // Xms" produisait un faux positif sur un étudiant réel très
            // concentré si le prochain clignement tombait juste après la
            // limite de la fenêtre de mouvement).
            const LIVENESS_WINDOW = 8
            const winE = livenessMotionWindowRef.current
            const winB = livenessBlinkWindowRef.current
            winE.push(energy); if (winE.length > LIVENESS_WINDOW) winE.shift()
            winB.push(blink > 0.6 ? 1 : 0); if (winB.length > LIVENESS_WINDOW) winB.shift()
            if (winE.length === LIVENESS_WINDOW) {
              const avgEnergy = winE.reduce((s,v)=>s+v,0) / winE.length
              const blinksInWindow = winB.reduce((s,v)=>s+v,0)
              const LIVENESS_MOTION_FLOOR = 0.03
              if (avgEnergy < LIVENESS_MOTION_FLOOR && blinksInWindow === 0) {
                if (now-(lastVisionAlertRef.current.liveness||0) > 120_000) {
                  lastVisionAlertRef.current.liveness = now
                  const detail = `Énergie de micro-mouvement moyenne=${avgEnergy.toFixed(4)} sur ${winE.length} échantillons, aucun clignement détecté sur la même fenêtre`
                  logActivity(curAId,'liveness_suspect_static',detail).catch(()=>{})
                  logProctoring(curAId,'liveness_suspect_static',detail).catch(()=>{})
                  captureSnapshot('liveness_suspect_static',curAId,true,1,null,5_000)
                }
              }
            }
          }
          prevBlendshapesRef.current = sig.blendshapes
        }

      } else {
        prevBlendshapesRef.current = null
        livenessMotionWindowRef.current = []
        livenessBlinkWindowRef.current = []
        consGazeAwayRef.current=0; consHeadTurnRef.current=0; consMouthRef.current=0; consMouthCoveredRef.current=0
      }
      // Hors du bloc "un seul visage" ci-dessus : le motif multi-visages+audio
      // a justement besoin du cas où sig.faceCount!==1 (faceDetectionTick,
      // qui tourne séparément, est la source du signal multipleFaces).
      checkBehaviorPatterns(curAId, now)

      // Détection d'objets : à chaque tick (~5s). Réduit de "un tick sur deux"
      // (22/08, retour utilisateur) puis de "2 vérifications consécutives" à
      // 1 seule (01/09, même retour répété : un téléphone tenu brièvement le
      // temps d'une photo, souvent bas dans le cadre, ne restait jamais
      // visible ~10s d'affilée). Le garde-fou anti-bruit devient le seuil de
      // confiance du modèle lui-même (minScore=0.5, déjà strict) + le
      // cooldown de 30s ci-dessous, plutôt qu'une exigence de durée qui
      // ratait systématiquement les gestes brefs.
      const obj = analyzeObjects(vid, now)
      const whatCategory: 'phone'|'book'|'screen'|null = obj?.phoneDetected?'phone':obj?.bookDetected?'book':obj?.otherScreenDetected?'screen':null
      const what = whatCategory==='phone'?'téléphone':whatCategory==='book'?'livre/document':whatCategory==='screen'?'écran supplémentaire':null
      if (what) markSignal('objectDetected')
      if (what && what===consObjectRef.current.what) {
        consObjectRef.current.count++
      } else {
        consObjectRef.current = { what, count: what ? 1 : 0 }
      }
      if (what && consObjectRef.current.count>=1 && now-(lastVisionAlertRef.current.object||0)>COOLDOWN) {
        lastVisionAlertRef.current.object=now
        // Corroboration YOLO26n (31/08, retour utilisateur : "renforcer les
        // modèles déjà présents") — voir lib/yolo-detector.ts. Un seul
        // appel, sur l'image courante, exactement au moment où EfficientDet
        // a déjà atteint son propre seuil de 2 vérifications consécutives —
        // pas un second modèle tournant en continu, coût CPU inchangé en
        // régime normal. N'annule JAMAIS l'alerte, change seulement son
        // type/poids : deux modèles indépendants d'accord est une preuve
        // nettement plus fiable qu'un seul (voir suspect_object_confirmed
        // dans proctoring_risk_map côté backend).
        let yoloStatus: 'agreed'|'disagreed'|'unavailable'|'no_equivalent_class' = 'unavailable'
        let yoloMatches: YoloMatch[] = []
        if (isYoloReady()) {
          try {
            const y = await detectSuspectObjects(vid)
            yoloMatches = y?.matches ?? []
            const yCategory: 'phone'|'book'|'screen'|null = y?.phoneDetected?'phone':y?.bookDetected?'book':y?.otherScreenDetected?'screen':null
            // COCO (le jeu de classes connu de YOLO) n'a pas de classe
            // "tablet" — si la seule contribution EfficientDet à la
            // catégorie "écran" est une tablette, YOLO ne peut
            // structurellement pas corroborer : ce n'est pas un désaccord
            // réel, à ne pas confondre avec un cas où YOLO a bien regardé
            // mais n'est pas d'accord (voir en-tête yolo-detector.ts).
            const tabletOnly = whatCategory==='screen' && !obj!.matches.some(m=>m.label==='laptop'||m.label==='tv')
            yoloStatus = tabletOnly ? 'no_equivalent_class' : (yCategory===whatCategory ? 'agreed' : 'disagreed')
          } catch { yoloStatus = 'unavailable' }
        }
        const eventType = yoloStatus==='agreed' ? 'suspect_object_confirmed' : 'suspect_object_detected'
        const label = yoloStatus==='agreed' ? `Objet suspect confirmé par 2 modèles : ${what}` : `Objet suspect détecté : ${what}`
        warnDetect(label)
        setAlertsDetect(a => [{type:'object',msg:label,at:new Date().toLocaleTimeString('fr-FR')},...a])
        // event_data envoyé en JSON exploitable (corrige un bug préexistant
        // : une simple phrase française y était envoyée avant, perdue
        // silencieusement côté backend au parsing — voir get_attempt_review,
        // routes/exams.py) — logActivity/logProctoring acceptent déjà une
        // chaîne, aucun changement de signature nécessaire.
        const payload = { category: whatCategory, efficientdet: obj!.matches, yolo: { status: yoloStatus, matches: yoloMatches } }
        logActivity(curAId,eventType,JSON.stringify(payload)).catch(()=>{})
        logProctoring(curAId,eventType,JSON.stringify(payload)).catch(()=>{})
        const topScore = Math.max(0, ...obj!.matches.map(m=>m.score), ...yoloMatches.map(m=>m.score))
        captureSnapshot(eventType,curAId,true,1,topScore,5_000)
      }
    }

    // Correctif (31/08, retour utilisateur : un téléphone tenu près/à un
    // angle inhabituel de la caméra n'a déclenché aucune alerte pendant
    // l'examen) — voir le commentaire sur consYoloIndependentRef plus haut
    // pour le diagnostic complet. YOLO tourne ici en véritable second
    // détecteur, sur sa propre cadence PLUS LENTE (15s, contre 5s pour
    // EfficientDet) et INDÉPENDAMMENT de ce qu'EfficientDet a vu ou non —
    // ne remplace pas la corroboration existante dans visionEnrichedTick
    // (qui reste la voie normale, plus rapide, quand les deux modèles sont
    // d'accord), la complète pour les cas où EfficientDet rate l'objet.
    // Même garde-fou anti-bruit que partout ailleurs dans ce fichier (2
    // vérifications consécutives) ; même clé de cooldown que la
    // corroboration existante (lastVisionAlertRef.current.object) pour ne
    // jamais doubler une alerte déjà envoyée par l'autre voie pour le même
    // épisode.
    async function yoloIndependentTick(curAId: number) {
      if (sessionEndedRef.current || breakActiveRef.current || !isYoloReady()) return
      const vid = videoRef.current
      if (!vid || vid.readyState < 2) return
      const now = Date.now()
      const COOLDOWN = 30_000
      let y
      try { y = await detectSuspectObjects(vid) } catch { return }
      if (!y) return
      const yWhatCategory: 'phone'|'book'|'screen'|null = y.phoneDetected?'phone':y.bookDetected?'book':y.otherScreenDetected?'screen':null
      const yWhat = yWhatCategory==='phone'?'téléphone':yWhatCategory==='book'?'livre/document':yWhatCategory==='screen'?'écran supplémentaire':null
      // Alimente aussi le moteur de corrélation de patterns comportementaux
      // (checkBehaviorPatterns, ex. pattern_object_gaze_away) — même signal
      // que celui déjà posé par EfficientDet dans visionEnrichedTick, sur
      // chaque détection brute, pas seulement au déclenchement de l'alerte.
      if (yWhat) markSignal('objectDetected')
      if (yWhat && yWhat===consYoloIndependentRef.current.what) {
        consYoloIndependentRef.current.count++
      } else {
        consYoloIndependentRef.current = { what: yWhat, count: yWhat ? 1 : 0 }
      }
      // Seuil abaissé à 1 (01/09), même raison que côté EfficientDet
      // ci-dessus — cette voie tourne déjà plus lentement (15s, pas 5s),
      // exiger 2 consécutifs revenait à demander ~30s de visibilité
      // continue pour un objet tenu brièvement.
      if (yWhat && consYoloIndependentRef.current.count>=1 && now-(lastVisionAlertRef.current.object||0)>COOLDOWN) {
        lastVisionAlertRef.current.object = now
        const label = `Objet suspect détecté : ${yWhat}`
        warnDetect(label)
        setAlertsDetect(a => [{type:'object',msg:label,at:new Date().toLocaleTimeString('fr-FR')},...a])
        // yolo.status='independent' — nouveau cas distinct de 'agreed'/
        // 'disagreed'/'unavailable'/'no_equivalent_class' (voir en-tête
        // visionEnrichedTick) : signifie qu'EfficientDet n'a PAS vu cet
        // objet du tout à ce moment (pas de candidat à corroborer), pas
        // qu'il a regardé et n'était pas d'accord — distinction affichée
        // au personnel par _format_incident_description (routes/exams.py).
        const payload = { category: yWhatCategory, efficientdet: [], yolo: { status: 'independent', matches: y.matches } }
        logActivity(curAId,'suspect_object_detected',JSON.stringify(payload)).catch(()=>{})
        logProctoring(curAId,'suspect_object_detected',JSON.stringify(payload)).catch(()=>{})
        const topScore = Math.max(0, ...y.matches.map(m=>m.score))
        captureSnapshot('suspect_object_detected',curAId,true,1,topScore,5_000)
      }
    }

    function loadAndStart() {
      // Généralement déjà chargé pendant le scan environnement (Phase 1) —
      // appel idempotent ici en filet de sécurité si ce n'est pas le cas.
      // Niveau de surveillance selon le débit réel (lib/visionTier.ts) : MediaPipe seulement à partir du niveau 3.
      const visionTierNow = visionPlanRef.current?.tier ?? 3
      if (visionTierNow >= 3) initProctoringVision().catch(()=>{})
      else logVisionLite(attemptRef.current||aId, `Connexion limitée (${visionPlanRef.current?.mbps ?? 'débit inconnu'} Mbit/s) : surveillance allégée (présence du visage)`)
      // YOLO26n (31/08) — chargement anticipé en parallèle, non bloquant.
      // Seul le CHARGEMENT est anticipé ici ; l'INFÉRENCE elle-même ne
      // s'exécute jamais en continu (voir visionEnrichedTick) — si le
      // modèle ne charge jamais (réseau, navigateur non supporté), le
      // proctoring continue avec EfficientDet seul, isYoloReady() garde
      // chaque usage aval. En pratique déjà chargé (ou en cours) depuis le
      // scan environnement — cet appel-ci est idempotent (initYoloDetector
      // se contente de retourner la même promesse déjà en cours), donc sans
      // effet la plupart du temps ; les mêmes garde-fous montée en charge
      // (isConnectionPoor/yoloLoadJitterMs) sont appliqués par cohérence,
      // au cas où l'examen serait entré directement sans passer par le scan.
      if (visionTierNow >= 4) {
        setTimeout(() => { initYoloDetector().catch(()=>{}) }, yoloLoadJitterMs())
      }
      // Correctif (31/08) — YOLO en second détecteur indépendant (voir
      // yoloIndependentTick plus haut), cadence propre (15s, 3x moins
      // fréquent qu'EfficientDet) et détachée du chargement de face-api.js
      // ci-dessous : la détection d'objets suspects ne doit pas dépendre du
      // succès du chargement de la reconnaissance faciale, ce sont deux
      // fonctionnalités indépendantes.
      if (yoloObjectIntervalRef.current) clearInterval(yoloObjectIntervalRef.current)
      yoloObjectIntervalRef.current = setInterval(() => {
        if (sessionEndedRef.current) { if(yoloObjectIntervalRef.current) clearInterval(yoloObjectIntervalRef.current); return }
        yoloIndependentTick(attemptRef.current||aId).catch(()=>{})
      }, 15000)
      const fa=(window as any).faceapi
      if(!fa){setTimeout(loadAndStart,500);return}
      // Chargement PROGRESSIF (lib/visionTier.ts) : le détecteur léger (≈ 0,2 Mo) suffit à surveiller présence / absence /
      // plusieurs visages — la boucle démarre dès qu'il est chargé. Les modèles d'identité (repères + reconnaissance, ≈ 6,4 Mo)
      // arrivent ensuite, et seulement si la connexion le permet (niveau ≥ 2) ; sans eux, pas de capture de référence ni de
      // comparaison d'identité (la boucle ne calcule de descripteurs qu'une fois la référence capturée).
      let faceLoopStarted=false
      const startFaceLoop=()=>{
        if(faceLoopStarted) return
        faceLoopStarted=true
        setFaceStatus('warn')
        if(faceIntervalRef.current) clearInterval(faceIntervalRef.current)
        faceIntervalRef.current=setInterval(faceDetectionTick,5000)
      }
      async function loadModels(baseUrl:string):Promise<'full'|'lite'> {
        await fa.nets.tinyFaceDetector.loadFromUri(baseUrl)
        startFaceLoop()
        if((visionPlanRef.current?.tier ?? 2) < 2) return 'lite'
        await fa.nets.faceLandmark68Net.loadFromUri(baseUrl)
        await fa.nets.faceRecognitionNet.loadFromUri(baseUrl)
        return 'full'
      }
      const onFaceModelsReady=(mode:'full'|'lite')=>{
        if(mode==='full') setTimeout(captureReference,3000)
      }
      // Correctif (01/09, audit complet suite à un signalement de détection
      // multi-visages non fiable) — jusqu'ici, un échec RÉSEAU du
      // chargement des POIDS des modèles (pas du script face-api.js
      // lui-même, qui avait déjà un repli CDN) tombait dans un catch{}
      // affichant quand même 'ok' (vert, "Visage OK") : silencieux,
      // trompeur, et surtout désactivait pour TOUTE la durée de l'examen
      // absence/multi-visages/identité — sans qu'aucune trace n'en
      // subsiste nulle part, pas même dans la console. Repli CDN ajouté
      // (même principe que MediaPipe, voir initProctoringVision), échec
      // désormais consigné (console + événement informatif horodaté côté
      // serveur) et affiché honnêtement à l'étudiant plutôt que masqué.
      loadModels(FACEAPI_MODEL_URL)
        .then(onFaceModelsReady)
        .catch((localErr:any)=>{
          console.warn('[face-detection] échec chargement local des modèles, repli CDN', localErr)
          loadModels(FACEAPI_MODEL_URL_CDN)
            .then(onFaceModelsReady)
            .catch((cdnErr:any)=>{
              if(faceLoopStarted){
                // Le détecteur léger tourne déjà (présence / plusieurs visages) : seule l'IDENTITÉ est indisponible — ce n'est
                // pas « détection faciale indisponible ».
                console.warn('[face-detection] modèles d\'identité indisponibles (local + CDN) — présence/plusieurs visages restent surveillés', cdnErr)
                logVisionLite(attemptRef.current||aId, 'Modèles d\'identité indisponibles : présence et plusieurs visages restent surveillés')
                return
              }
              console.warn('[face-detection] échec chargement CDN également — détection faciale indisponible pour cette session', cdnErr)
              setFaceStatus('unavailable')
              const curAId=attemptRef.current||aId
              logActivity(curAId,'face_detection_unavailable','Échec du chargement des modèles (local + CDN)').catch(()=>{})
              logProctoring(curAId,'face_detection_unavailable','Échec du chargement des modèles (local + CDN)').catch(()=>{})
            })
        })
    }

    // Charger face-api.js si pas encore chargé — hébergé localement en
    // priorité (l'examen ne doit pas dépendre d'un CDN externe), CDN en
    // secours automatique si le fichier local est absent/inaccessible.
    if((window as any).faceapi){
      loadAndStart()
    } else {
      const s=document.createElement('script')
      s.src='/vendor/face-api.js'
      s.onload=loadAndStart
      s.onerror=()=>{
        const cdn=document.createElement('script')
        cdn.src='https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.12/dist/face-api.js'
        cdn.crossOrigin='anonymous'; cdn.onload=loadAndStart
        cdn.onerror=(e:any)=>{
          console.warn('[face-detection] échec chargement du script (local + CDN) — détection faciale indisponible', e)
          setFaceStatus('unavailable')
          const curAId=attemptRef.current||aId
          logActivity(curAId,'face_detection_unavailable','Échec du chargement du script face-api (local + CDN)').catch(()=>{})
          logProctoring(curAId,'face_detection_unavailable','Échec du chargement du script face-api (local + CDN)').catch(()=>{})
        }
        document.head.appendChild(cdn)
      }
      document.head.appendChild(s)
    }
  }

  async function pollExtraTime(aId:number) {
    if(sessionEndedRef.current) return
    try {
      const res=await api.get<{extra_minutes?:number; duration_minutes?:number; closes_in_seconds?:number|null}>(`/api/exam_attempts/${aId}/subject`)
      noteCloseIn(res.closes_in_seconds)
      const ne=res.extra_minutes??0
      if(ne>extraMinRef.current){const added=ne-extraMinRef.current;extraMinRef.current=ne;success(`+${added} minute${added>1?'s':''} accordée${added>1?'s':''} par le surveillant`)}
      // Durée de l'examen prolongée par l'enseignant en cours d'épreuve : prise en compte sans recharger la page.
      const nd=res.duration_minutes??0
      const cur=examRef.current
      if(cur && nd>cur.duration_minutes){
        const added=nd-cur.duration_minutes
        examRef.current={...cur,duration_minutes:nd}
        setExam(examRef.current)
        success(`L'examen est prolongé de ${added} minute${added>1?'s':''}`)
      }
    } catch (e:any) {
      // Le serveur a clos cette copie (heure de fin atteinte) : on termine ici, sans attendre le minuteur local.
      if(e?.data?.already_submitted||e?.data?.banned) handleSubmit(true)
    }
  }

  async function doAutoSave(aId:number) {
    try{
      await api.post(`/api/exam_attempts/${aId}/save`,{answers:JSON.stringify(answersRef.current)})
      setLastSaved(new Date())
      saveFailedRef.current=false
      saveBackoffRef.current=0
      if(saveRetryTimerRef.current){clearTimeout(saveRetryTimerRef.current);saveRetryTimerRef.current=null}
    }catch(e:any){
      // Le serveur a déjà clos cette copie (heure de fin atteinte, soumission automatique, exclusion) : on termine ICI, tout de suite,
      // au lieu d'afficher « sauvegarde impossible » et de laisser l'étudiant continuer d'écrire jusqu'au prochain contrôle (17/11/2026 : jusqu'à 30 s).
      if(e?.data?.already_submitted||e?.data?.banned){ handleSubmit(true); return }
      // n'alerter qu'une fois par série d'échecs (auto-save toutes les 30s) —
      // éviter de spammer l'étudiant si la coupure réseau dure plusieurs minutes.
      // Les réponses restent sécurisées localement (voir localStorage
      // cei_exam_draft_*) pendant que ces tentatives échouent.
      if(!saveFailedRef.current){saveFailedRef.current=true;warning('Sauvegarde automatique impossible — vos réponses restent enregistrées sur cet appareil, nouvelle tentative en cours…')}
      // Réessaye plus vite qu'attendre le prochain cycle de 30s (5s, 10s, 20s, plafonné) —
      // une coupure brève doit se rattraper vite, pas après un cycle complet.
      if(saveRetryTimerRef.current) clearTimeout(saveRetryTimerRef.current)
      const delay=Math.min(5000*Math.pow(2,saveBackoffRef.current),20000)
      saveBackoffRef.current++
      saveRetryTimerRef.current=setTimeout(()=>{if(!sessionEndedRef.current)doAutoSave(aId)},delay)
    }
  }

  const handleSubmit = useCallback(async(auto=false)=>{
    if(isPreview){ submitPreview(); return }
    const aId=attemptRef.current; if(!aId||submitting||sessionEndedRef.current) return
    sessionEndedRef.current=true; setSubmitting(true); setSubmitState('sending')
    ;[timerRef,saveRef,msgPollRef,extraPollRef,heartbeatRef,multiScreenIntervalRef,yoloObjectIntervalRef].forEach(r=>{if(r.current)clearInterval(r.current)})
    if(saveRetryTimerRef.current){clearTimeout(saveRetryTimerRef.current);saveRetryTimerRef.current=null}
    try { (navigator as any).keyboard?.unlock?.() } catch {}
    document.exitFullscreen?.().catch(()=>{})
    camStream.current?.getTracks().forEach(t=>t.stop())
    screenStream.current?.getTracks().forEach(t=>t.stop())
    if(lkRoomRef.current){try{lkRoomRef.current.disconnect()}catch{}}

    // 'ok' = copie enregistrée ; 'final' = le serveur a déjà clos cette tentative (soumission automatique
    // à l'heure de fin, ou exclusion) : inutile de réessayer, sa copie est celle de la dernière
    // sauvegarde ; 'retry' = problème de connexion, on réessaie.
    async function trySubmit(): Promise<'ok'|'final'|'banned'|'retry'> {
      const verdict = (e: any): 'final'|'banned'|null =>
        e?.data?.banned ? 'banned' : (e?.data?.already_submitted ? 'final' : null)
      try {
        await api.post(`/api/exam_attempts/${aId}/submit`,{answers:JSON.stringify(answersRef.current)})
        return 'ok'
      } catch (e: unknown) {
        const v = verdict(e); if (v) return v
        try{ await api.post(`/api/exam_attempts/${aId}/save`,{answers:JSON.stringify(answersRef.current)}); return 'ok' }
        catch (e2: any) { return verdict(e2) ?? 'retry' }
      }
    }

    const first = await trySubmit()
    if (first === 'banned') { setSubmitState('idle'); triggerBan(); return }
    if (first === 'ok' || first === 'final') {
      try{ localStorage.removeItem(`cei_exam_draft_${aId}`) }catch{}; clearScratchpad(aId)
      if(!auto) success(first === 'ok' ? 'Copie soumise avec succès !' : 'Votre copie était déjà enregistrée.')
      setSubmittedAt(new Date()); setSubmitState('idle'); setPhase('submitted')
    } else {
      // Ni soumission ni sauvegarde n'ont abouti — connexion probablement
      // coupée. Les réponses restent en sécurité localement ; on continue de
      // réessayer automatiquement en arrière-plan plutôt que de laisser
      // l'étudiant bloqué avec juste un message d'erreur.
      // Les exercices ne restent PLUS affichés pendant ce temps (rapport du 17/11) : un écran explique la situation, compte les tentatives et propose « Réessayer maintenant ».
      setSubmitState('retrying')
      const retry = async () => {
        if (submitRetryTimerRef.current) { clearTimeout(submitRetryTimerRef.current); submitRetryTimerRef.current = null }
        setSubmitTries(n => n + 1)
        const r = await trySubmit()
        if (r === 'banned') { setSubmitState('idle'); triggerBan(); return }
        if (r === 'ok' || r === 'final') {
          try{ localStorage.removeItem(`cei_exam_draft_${aId}`) }catch{}; clearScratchpad(aId)
          setSubmittedAt(new Date()); setSubmitState('idle'); setPhase('submitted')
          return
        }
        submitRetryTimerRef.current = setTimeout(retry, 8000)
      }
      submitRetryNowRef.current = retry
      submitRetryTimerRef.current = setTimeout(retry, 8000)
    }
  },[submitting]) // eslint-disable-line

  /* ── Prévisualisation enseignant ─────────────────────────────────────── */
  function startPreview(ex: ExamData | null = exam) {
    if (!ex) return
    examEnterTimeRef.current = Date.now()
    const end = Date.now() + ex.duration_minutes * 60_000
    setTimeLeft(ex.duration_minutes * 60)
    previewTimerRef.current = setInterval(() => {
      const left = Math.max(0, Math.round((end - Date.now()) / 1000))
      setTimeLeft(left)
      if (left <= 0) { if (previewTimerRef.current) clearInterval(previewTimerRef.current); submitPreview() }
    }, 1000)
    setPhase('exam')
  }

  // Nouvel essai sans recharger la page : nouvel ordre de questions, réponses vides.
  async function restartPreview() {
    try {
      const res = await api.get<ExamData & { preview: { seed: number; pages: ServerPaginated } }>(`/api/online_exams/${id}/preview`)
      setExam(res); examRef.current = res
      setServerPages(res.preview.pages); previewSeedRef.current = res.preview.seed
      setAnswers({}); answersRef.current = {}
      setPreviewResult(null); setShowPart2(false); setQcmIdx(0); setP2PageIdx(0); setShowReview(false)
      startPreview(res)
    } catch (e: unknown) { toastErr(errMsg(e) || 'Erreur chargement') }
  }

  async function submitPreview(withAi = false) {
    if (previewTimerRef.current) { clearInterval(previewTimerRef.current); previewTimerRef.current = null }
    if (withAi) setPreviewAiLoading(true); else setSubmitting(true)
    try {
      const res = await api.aiPost<PreviewResult>(`/api/online_exams/${id}/preview/grade`, { answers: answersRef.current, with_ai: withAi, seed: previewSeedRef.current })
      setPreviewResult(res)
      setPhase('submitted')
    } catch (e: unknown) { toastErr(errMsg(e) || 'Erreur de correction') }
    finally { setSubmitting(false); setPreviewAiLoading(false) }
  }

  function closePreview() {
    if (previewTimerRef.current) clearInterval(previewTimerRef.current)
    // Ouverte depuis la liste ou la fiche de l'examen (même onglet) : on y revient.
    if (window.history.length > 1) router.back()
    else router.push('/dashboard')
  }

  // Envoi d'un message au surveillant : renvoyé seul en cas de coupure (un identifiant d'événement évite tout doublon côté serveur).
  // Sans cela, le message pouvait se perdre en silence alors que l'écran affichait « Envoyé ».
  async function postStudentMessage(text:string, eid?:string):Promise<boolean> {
    const id = eid || ((typeof crypto!=='undefined' && (crypto as Crypto).randomUUID ? (crypto as Crypto).randomUUID().replace(/-/g,'') : Date.now().toString(36)+Math.random().toString(36).slice(2,12))+'000000000000').slice(0,24)
    for(const wait of [0,1500,4000,10000,20000]) {
      if(wait) await new Promise(r=>setTimeout(r,wait))
      const aId = attemptRef.current
      if(!aId) continue
      try { await api.post(`/api/exam_attempts/${aId}/student_message`,{message:text,eid:id}); return true }
      catch(e:any) { const st=e?.status; if(st===400||st===403||st===404) return false }   // refus définitif (copie close…) : inutile de réessayer
    }
    return false
  }

  function sendMsg() {
    if(!msgText.trim()) return
    const txt=msgText.trim(); const id=Date.now().toString(36)+Math.random().toString(36).slice(2,8)
    setMsgSent(p=>[...p,{id,text:txt,time:new Date().toLocaleTimeString('fr-FR')}])
    postStudentMessage(txt,id).then(ok=>{ if(!ok) setMsgSent(p=>p.map(m=>m.id===id?{...m,failed:true}:m)) })
    setMsgText('')
  }

  function resendMsg(id:string) {
    const m = msgSent.find(x=>x.id===id); if(!m) return
    setMsgSent(p=>p.map(x=>x.id===id?{...x,failed:false}:x))
    postStudentMessage(m.raw||m.text,id).then(ok=>{ if(!ok) setMsgSent(p=>p.map(x=>x.id===id?{...x,failed:true}:x)) })
  }

  function fmtTimer(s:number) {
    const h=Math.floor(s/3600),m=Math.floor((s%3600)/60),sc=s%60
    if(h>0) return `${h}:${String(m).padStart(2,'0')}:${String(sc).padStart(2,'0')}`
    return `${String(m).padStart(2,'0')}:${String(sc).padStart(2,'0')}`
  }
  const timerColor=timeLeft<300?'#ef4444':timeLeft<600?'#f59e0b':'#2563eb'

  /* ══════════════════════════════════════════════════════════════════════ */
  /* RENDER                                                                 */
  /* ══════════════════════════════════════════════════════════════════════ */
  if(phase==='loading') return(
    <div style={{minHeight:'100vh',display:'flex',alignItems:'center',justifyContent:'center',background:'#f8fafc'}}>
      <div style={{textAlign:'center'}}><i className="fas fa-spinner fa-spin" style={{fontSize:53,color:'#2563eb',marginBottom:16,display:'block'}}/><p style={{color:'#64748b'}}>Chargement de l&apos;examen…</p></div>
    </div>
  )

  if(phase==='submitted'&&isPreview) return(
    <div style={{minHeight:'100vh',background:'#f1f5f9',padding:'32px 16px',display:'flex',justifyContent:'center'}}>
      <div style={{background:'white',borderRadius:16,maxWidth:760,width:'100%',padding:'28px 32px',boxShadow:'0 8px 32px rgba(0,0,0,.08)',border:'1px solid #e2e8f0',alignSelf:'flex-start'}}>
        <div style={{display:'inline-flex',alignItems:'center',gap:8,padding:'4px 12px',borderRadius:20,background:'#ccfbf1',color:'#0f766e',fontSize:14,fontWeight:700,marginBottom:14}}>
          <i className="fas fa-eye"/> Prévisualisation — rien n&apos;a été enregistré
        </div>
        <h2 style={{margin:'0 0 6px',color:'#0f172a'}}>Résultat de votre essai</h2>
        <p style={{margin:'0 0 20px',color:'#64748b',fontSize:15.5}}>{exam?.title}</p>
        {previewResult && (<>
          <div style={{display:'flex',gap:12,flexWrap:'wrap',marginBottom:20}}>
            <div style={{flex:'1 1 180px',background:'#eff6ff',border:'1px solid #bfdbfe',borderRadius:12,padding:'14px 18px'}}>
              <div style={{fontSize:13,color:'#1e40af',fontWeight:600,textTransform:'uppercase'}}>Note {previewResult.ai_done || previewResult.remaining_max<=0.01 ? 'finale' : 'provisoire'}</div>
              <div style={{fontSize:32,fontWeight:800,color:'#1e3a8a',fontVariantNumeric:'tabular-nums'}}>{previewResult.score.toFixed(2)} / 20</div>
            </div>
            <div style={{flex:'1 1 180px',background:'#f8fafc',border:'1px solid #e2e8f0',borderRadius:12,padding:'14px 18px'}}>
              <div style={{fontSize:13,color:'#475569',fontWeight:600,textTransform:'uppercase'}}>Questions à choix (automatique)</div>
              <div style={{fontSize:24,fontWeight:700,color:'#0f172a',fontVariantNumeric:'tabular-nums'}}>{previewResult.det_score} / {previewResult.det_max} pts</div>
            </div>
          </div>
          {previewResult.remaining_max>0.01 && !previewResult.ai_done && (
            <div style={{background:'#fffbeb',border:'1px solid #fde68a',borderRadius:10,padding:'12px 16px',marginBottom:18,color:'#92400e',fontSize:15}}>
              Les questions ouvertes ({previewResult.remaining_max} pts sur {previewResult.total_max}) ne sont pas encore notées : la note ci-dessus ne compte que les questions à choix.
              <div style={{marginTop:10}}>
                <button onClick={()=>submitPreview(true)} disabled={previewAiLoading}
                  style={{padding:'9px 16px',background:'#0d9488',color:'white',border:'none',borderRadius:8,fontWeight:600,fontSize:15.5,cursor:previewAiLoading?'wait':'pointer'}}>
                  {previewAiLoading?<><i className="fas fa-spinner fa-spin" style={{marginRight:6}}/>Correction par l&apos;IA en cours (jusqu&apos;à une minute)…</>:<><i className="fas fa-robot" style={{marginRight:6}}/>Corriger aussi les questions ouvertes par l&apos;IA</>}
                </button>
              </div>
            </div>
          )}
          {previewResult.ai_error && <p style={{color:'#b91c1c',fontSize:15}}>Correction IA indisponible : {previewResult.ai_error}</p>}
          {previewResult.breakdown.length>0 && (
            <div style={{marginBottom:18}}>
              <h3 style={{fontSize:17,margin:'0 0 8px'}}>Questions à choix</h3>
              <div style={{display:'grid',gap:4,fontSize:15,color:'#334155'}}>
                {previewResult.breakdown.map((l,i)=><div key={i} style={{padding:'6px 10px',background:'#f8fafc',borderRadius:6}}>{l}</div>)}
              </div>
            </div>
          )}
          {previewResult.ai_feedback && (
            <div style={{marginBottom:18}}>
              <h3 style={{fontSize:17,margin:'0 0 8px'}}>Questions ouvertes (correction IA)</h3>
              <div style={{whiteSpace:'pre-wrap',fontSize:15,color:'#334155',background:'#f8fafc',borderRadius:8,padding:'12px 14px',lineHeight:1.6}}>{previewResult.ai_feedback}</div>
            </div>
          )}
        </>)}
        <div style={{display:'flex',gap:10,flexWrap:'wrap'}}>
          <button onClick={()=>restartPreview()} style={{flex:'1 1 200px',padding:'12px',background:'#2563eb',color:'white',border:'none',borderRadius:10,fontWeight:700,fontSize:16,cursor:'pointer'}}>
            <i className="fas fa-rotate-right" style={{marginRight:8}}/>Recommencer (nouvel ordre)
          </button>
          <button onClick={closePreview} style={{flex:'1 1 200px',padding:'12px',background:'#f1f5f9',color:'#334155',border:'none',borderRadius:10,fontWeight:700,fontSize:16,cursor:'pointer'}}>
            <i className="fas fa-xmark" style={{marginRight:8}}/>Fermer la prévisualisation
          </button>
        </div>
      </div>
    </div>
  )

  if(phase==='exam'&&submitState!=='idle') return(
    <div style={{minHeight:'100vh',display:'flex',alignItems:'center',justifyContent:'center',background:'#f8fafc',padding:20}}>
      <div style={{background:'white',borderRadius:20,padding:'40px 36px',maxWidth:480,width:'100%',textAlign:'center',boxShadow:'0 8px 32px rgba(0,0,0,.1)',border:'1px solid #e2e8f0'}}>
        <div style={{width:72,height:72,borderRadius:'50%',margin:'0 auto 20px',display:'flex',alignItems:'center',justifyContent:'center',fontSize:32,background:submitState==='retrying'?'rgba(245,158,11,.12)':'rgba(37,99,235,.1)',color:submitState==='retrying'?'#d97706':'#2563eb'}}>
          <i className={`fas ${submitState==='retrying'?'fa-wifi':'fa-paper-plane'}`}/>
        </div>
        <h2 style={{color:'#0f172a',margin:'0 0 10px',fontSize:22}}>{submitState==='retrying'?'Connexion instable':'Envoi de votre copie…'}</h2>
        <p style={{color:'#475569',lineHeight:1.6,margin:'0 0 18px',fontSize:16}}>
          {submitState==='retrying'
            ? <>Vos réponses sont <b>enregistrées sur votre appareil</b>. Nous réessayons d&apos;envoyer votre copie automatiquement{submitTries>0?` (tentative ${submitTries})`:''}. <b>Ne fermez pas cette page.</b></>
            : <>Merci de patienter quelques secondes. <b>Ne fermez pas cette page</b> avant d&apos;avoir vu la confirmation.</>}
        </p>
        {submitState==='retrying'
          ? <button onClick={()=>submitRetryNowRef.current?.()} style={{padding:'11px 22px',background:'#2563eb',color:'white',border:'none',borderRadius:10,fontWeight:700,fontSize:16,cursor:'pointer'}}><i className="fas fa-rotate-right" style={{marginRight:8}}/>Réessayer maintenant</button>
          : <i className="fas fa-spinner fa-spin" style={{fontSize:26,color:'#2563eb'}}/>}
      </div>
    </div>
  )

  if(phase==='submitted') return(
    <div style={{minHeight:'100vh',display:'flex',alignItems:'center',justifyContent:'center',background:'#f8fafc'}}>
      <div style={{background:'white',borderRadius:20,padding:48,maxWidth:480,width:'90%',textAlign:'center',boxShadow:'0 8px 32px rgba(0,0,0,.1)',border:'1px solid #e2e8f0'}}>
        <div style={{width:80,height:80,background:'rgba(16,185,129,.1)',borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',margin:'0 auto 24px',fontSize:39.5,color:'#10b981'}}><i className="fas fa-check-circle"/></div>
        <h2 style={{color:'#0f172a',marginBottom:12}}>Copie soumise !</h2>
        <p style={{color:'#64748b',marginBottom:28,lineHeight:1.6}}>Votre copie a bien été transmise{submittedAt?<> le <b>{submittedAt.toLocaleDateString('fr-FR')}</b> à <b>{submittedAt.toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'})}</b></>:null}. Vous pouvez fermer cette page.</p>
        <button onClick={()=>router.push('/dashboard/student')} style={{width:'100%',padding:'13px',background:'#2563eb',color:'white',border:'none',borderRadius:10,fontWeight:700,fontSize:18,cursor:'pointer'}}>
          <i className="fas fa-home" style={{marginRight:8}}/>Retour au tableau de bord
        </button>
      </div>
    </div>
  )

  if(phase==='client_required') return(
    <div style={{minHeight:'100vh',display:'flex',alignItems:'center',justifyContent:'center',background:'#0f172a',padding:20}}>
      <div style={{background:'#1e293b',border:'1px solid #334155',borderRadius:20,padding:'40px 32px',maxWidth:500,width:'100%',textAlign:'center',color:'white'}}>
        <div style={{width:64,height:64,background:'rgba(37,99,235,.18)',borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',margin:'0 auto 20px',fontSize:28,color:'#60a5fa'}}>
          <i className="fas fa-lock"/>
        </div>
        <h2 style={{fontSize:23,fontWeight:800,margin:'0 0 10px'}}>Application CEI Examen requise</h2>
        <p style={{fontSize:15.5,color:'#94a3b8',lineHeight:1.7,marginBottom:22}}>
          Cet examen se passe dans l&apos;application <strong style={{color:'#e2e8f0'}}>CEI Examen</strong>, qui verrouille votre poste pendant la composition (comme Safe Exam Browser).
          Installez-la une fois, ouvrez-la, connectez-vous puis rouvrez cet examen.
        </p>
        <a href="/telecharger-client" style={{display:'block',width:'100%',padding:13,background:'#2563eb',color:'white',borderRadius:10,fontWeight:700,fontSize:16.5,textDecoration:'none',boxSizing:'border-box'}}>
          <i className="fas fa-download" style={{marginRight:8}}/>Télécharger l&apos;application
        </a>
        <a href={`ceiexamen://exam/${id}`} style={{display:'block',width:'100%',padding:13,marginTop:10,background:'transparent',color:'#e2e8f0',border:'1px solid #475569',borderRadius:10,fontWeight:600,fontSize:15.5,textDecoration:'none',boxSizing:'border-box'}}>
          <i className="fas fa-up-right-from-square" style={{marginRight:8}}/>Déjà installée : ouvrir dans l&apos;application
        </a>
        <button onClick={()=>router.push('/dashboard/student')} style={{width:'100%',padding:13,marginTop:10,background:'transparent',color:'#94a3b8',border:'1px solid #334155',borderRadius:10,fontWeight:600,fontSize:15.5,cursor:'pointer'}}>
          Retour au tableau de bord
        </button>
      </div>
    </div>
  )

  if(phase==='unsupported') return(
    <div style={{minHeight:'100vh',display:'flex',alignItems:'center',justifyContent:'center',background:'#0f172a',padding:20}}>
      <div style={{background:'#1e293b',border:'1px solid #334155',borderRadius:20,padding:'40px 32px',maxWidth:460,width:'100%',textAlign:'center',color:'white'}}>
        <div style={{width:64,height:64,background:'rgba(245,158,11,.15)',borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',margin:'0 auto 20px',fontSize:31,color:'#f59e0b'}}>
          <i className="fas fa-desktop"/>
        </div>
        <h2 style={{fontSize:23,fontWeight:800,margin:'0 0 10px'}}>Ordinateur requis</h2>
        <p style={{fontSize:15.5,color:'#94a3b8',lineHeight:1.7,marginBottom:24}}>
          Cet examen exige le partage de l&apos;écran complet pendant toute la durée de la composition, une fonctionnalité que les téléphones et tablettes ne permettent pas.
          Merci de vous connecter depuis un <strong style={{color:'#e2e8f0'}}>ordinateur (Windows, Mac ou Linux)</strong> avec un navigateur récent (Chrome, Edge ou Firefox).
        </p>
        <button onClick={()=>router.push('/dashboard/student')} style={{width:'100%',padding:13,background:'#2563eb',color:'white',border:'none',borderRadius:10,fontWeight:700,fontSize:17,cursor:'pointer'}}>
          <i className="fas fa-home" style={{marginRight:8}}/>Retour au tableau de bord
        </button>
      </div>
    </div>
  )

  /* ── INSTRUCTIONS + ATTESTATION (thème clair, identique à l'originale) ── */
  if(phase==='instructions'&&exam&&biometricRequired) return(
    <div style={{minHeight:'100vh',background:'#f1f5f9',display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>
      <div style={{background:'white',borderRadius:16,boxShadow:'0 8px 32px rgba(0,0,0,.12)',maxWidth:440,width:'100%',padding:'28px 32px'}}>
        <div style={{display:'flex',alignItems:'center',gap:14,marginBottom:18}}>
          <div style={{width:52,height:52,background:'rgba(37,99,235,.1)',borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',fontSize:24,color:'#2563eb',flexShrink:0}}>
            <i className="fas fa-camera"/>
          </div>
          <div>
            <h2 style={{margin:'0 0 3px',fontSize:21.5,fontWeight:700,color:'#1e293b'}}>Vérification d&apos;identité</h2>
            <p style={{margin:0,color:'#64748b',fontSize:15.5}}>Requise avant chaque accès à l&apos;examen</p>
          </div>
        </div>

        <div style={{position:'relative',width:'100%',aspectRatio:'4/3',background:'#0f172a',borderRadius:12,overflow:'hidden',marginBottom:16}}>
          <video ref={bioVideoRef} autoPlay playsInline muted style={{width:'100%',height:'100%',objectFit:'cover',transform:'scaleX(-1)'}}/>
        </div>
        <p style={{color:'#64748b',marginBottom:18,fontSize:14.5,textAlign:'center'}}>{bioStatusMsg}</p>
        <button onClick={verifyFaceAndResume} disabled={bioBusy}
          style={{width:'100%',padding:'11px',background:'#2563eb',color:'white',border:'none',borderRadius:8,fontWeight:600,cursor:bioBusy?'not-allowed':'pointer',opacity:bioBusy?.6:1,fontSize:17}}>
          {bioBusy ? <><i className="fas fa-spinner fa-spin" style={{marginRight:6}}/>Vérification…</> : <><i className="fas fa-camera" style={{marginRight:6}}/>Vérifier mon identité</>}
        </button>

        <div style={{display:'flex',gap:10,marginTop:14}}>
          <button onClick={()=>{ stopBiometricCamera(); router.push('/dashboard/student') }} style={{flex:1,padding:'11px',background:'#f1f5f9',color:'#475569',border:'none',borderRadius:8,fontWeight:600,cursor:'pointer',fontSize:17}}>
            <i className="fas fa-arrow-left" style={{marginRight:6}}/>Retour
          </button>
          <button onClick={()=>{ stopBiometricCamera(); setShowBiometricCall(true) }} style={{flex:1,padding:'11px',background:'#fff8ed',color:'#d97706',border:'1px solid #f59e0b',borderRadius:8,fontWeight:600,cursor:'pointer',fontSize:15}}>
            <i className="fas fa-phone" style={{marginRight:6}}/>Besoin d&apos;aide ?
          </button>
        </div>
      </div>

      {showBiometricCall && user && (
        <BiometricCallModal examId={Number(id)} studentId={user.id} examTitle={exam.title} onClose={()=>setShowBiometricCall(false)} />
      )}
    </div>
  )

  if(phase==='instructions'&&exam&&codeRequired) return(
    <div style={{minHeight:'100vh',background:'#f1f5f9',display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>
      <div style={{background:'white',borderRadius:16,boxShadow:'0 8px 32px rgba(0,0,0,.12)',maxWidth:440,width:'100%',padding:'28px 32px'}}>
        <div style={{display:'flex',alignItems:'center',gap:14,marginBottom:18}}>
          <div style={{width:52,height:52,background:'rgba(245,158,11,.12)',borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',fontSize:24,color:'#d97706',flexShrink:0}}>
            <i className="fas fa-key"/>
          </div>
          <div>
            <h2 style={{margin:'0 0 3px',fontSize:21.5,fontWeight:700,color:'#1e293b'}}>Reprise de l&apos;examen</h2>
            <p style={{margin:0,color:'#64748b',fontSize:15.5}}>Vous avez quitté l&apos;examen — voici votre code personnel pour continuer</p>
          </div>
        </div>
        <div style={{background:'#fff8ed',border:'1px solid #f59e0b',borderRadius:10,padding:'14px 16px',marginBottom:14,fontSize:15.5,color:'#78350f',lineHeight:1.6}}>
          Votre code personnel est déjà saisi : cliquez simplement sur « Reprendre ». Votre surveillant sera automatiquement informé de votre retour.
        </div>
        <label style={{fontSize:14.5,fontWeight:700,color:'#334155',display:'block',marginBottom:8}}>Votre code</label>
        <div style={{display:'flex',gap:8,marginBottom:18}}>
          <div style={{flex:1,padding:'12px 14px',fontSize:24,letterSpacing:6,textAlign:'center',border:'2px dashed #cbd5e1',borderRadius:8,fontWeight:700,color:'#1e293b',background:'#f8fafc'}}>
            {accessCode || '——————'}
          </div>
          <button type="button" onClick={()=>{ if(accessCode){ navigator.clipboard?.writeText(accessCode); success('Code copié') } }} title="Copier"
            style={{width:44,border:'2px solid #e2e8f0',borderRadius:8,background:'white',color:'#475569',cursor:'pointer'}}>
            <i className="fas fa-copy"/>
          </button>
        </div>
        <label style={{fontSize:14.5,fontWeight:700,color:'#334155',display:'block',marginBottom:8}}>Code saisi</label>
        <input value={pastedCode} onChange={e=>setPastedCode(e.target.value.replace(/\D/g,'').slice(0,6))}
          placeholder="Collez votre code" maxLength={6} inputMode="numeric" autoFocus
          style={{width:'100%',boxSizing:'border-box',padding:'12px 14px',fontSize:24,letterSpacing:6,textAlign:'center',border:'2px solid #2563eb',borderRadius:8,fontWeight:700,color:'#1e293b',background:'white',marginBottom:18}}
          onKeyDown={e=>{ if(e.key==='Enter') submitAccessCode() }} />
        <div style={{display:'flex',gap:10}}>
          <button onClick={()=>router.push('/dashboard/student')} style={{flex:1,padding:'11px',background:'#f1f5f9',color:'#475569',border:'none',borderRadius:8,fontWeight:600,cursor:'pointer',fontSize:17}}>
            <i className="fas fa-arrow-left" style={{marginRight:6}}/>Retour au tableau de bord
          </button>
          <button onClick={submitAccessCode} disabled={submittingCode || pastedCode.length!==6}
            style={{flex:1,padding:'11px',background:'#2563eb',color:'white',border:'none',borderRadius:8,fontWeight:600,cursor:(submittingCode||pastedCode.length!==6)?'not-allowed':'pointer',opacity:(submittingCode||pastedCode.length!==6)?.6:1,fontSize:17}}>
            {submittingCode ? <><i className="fas fa-spinner fa-spin" style={{marginRight:6}}/>Vérification…</> : 'Reprendre'}
          </button>
        </div>
      </div>
    </div>
  )

  if(phase==='instructions'&&exam) return(
    <div style={{minHeight:'100vh',background:'#f1f5f9',display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>
      <div style={{background:'white',borderRadius:16,boxShadow:'0 8px 32px rgba(0,0,0,.12)',maxWidth:580,width:'100%',padding:'28px 32px'}}>

        {/* En-tête */}
        <div style={{display:'flex',alignItems:'center',gap:14,marginBottom:22}}>
          <div style={{width:52,height:52,background:'rgba(37,99,235,.1)',borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',fontSize:24,color:'#2563eb',flexShrink:0}}>
            <i className="fas fa-shield-alt"/>
          </div>
          <div>
            <h2 style={{margin:'0 0 3px',fontSize:21.5,fontWeight:700,color:'#1e293b'}}>Examen Surveillé — Attestation d&apos;honneur</h2>
            <p style={{margin:0,color:'#64748b',fontSize:15.5}}>Lisez les conditions avant de démarrer</p>
          </div>
        </div>
        {isPreview && (
          <div style={{background:'#f0fdfa',border:'1px solid #99f6e4',borderRadius:10,padding:'12px 14px',marginBottom:18,color:'#115e59',fontSize:15,lineHeight:1.5}}>
            <strong><i className="fas fa-eye" style={{marginRight:6}}/>Prévisualisation enseignant.</strong> Vous voyez l&apos;examen exactement comme un étudiant.
            Les vérifications (caméra, identité, plein écran) et la surveillance ne sont pas lancées, et rien n&apos;est enregistré : à la fin, vous voyez seulement la note que vos réponses auraient obtenue.
          </div>
        )}

        {/* Test technique : jamais fait, ancien ou échoué → rappel avant de démarrer (non bloquant : l'étudiant reste libre, le surveillant voit l'état) */}
        {!isPreview && techTest && techTest !== 'ready' && techTest !== 'warn' && (
          <div style={{background:'#fffbeb',border:'1px solid #fde68a',borderRadius:10,padding:'12px 14px',marginBottom:18,color:'#78350f',fontSize:15,lineHeight:1.55}}>
            <strong><i className="fas fa-stethoscope" style={{marginRight:6}}/>{techTest==='not_ready'?'Votre dernier test technique a échoué.':'Vous n\'avez pas fait le test technique récemment.'}</strong>{' '}
            Il vérifie en 2 minutes votre caméra, votre éclairage, votre micro, le partage d&apos;écran et l&apos;envoi réel vers le surveillant. Faites-le <b>maintenant</b> plutôt que de découvrir un problème pendant l&apos;examen :{' '}
            <a href="/test-poste" target="_blank" rel="noopener noreferrer" style={{color:'#1d4ed8',fontWeight:700}}>lancer le test technique</a>
          </div>
        )}

        {/* Consignes saisies par le professeur pour cet examen (s'il y en a) */}
        {exam.instructions && exam.instructions.trim() && (
          <div style={{background:'#eff6ff',border:'1px solid #bfdbfe',borderRadius:10,padding:'14px 16px',marginBottom:18}}>
            <div style={{fontWeight:700,color:'#1e3a8a',fontSize:15.5,marginBottom:6}}><i className="fas fa-chalkboard-teacher" style={{marginRight:8}}/>Consignes de l&apos;enseignant</div>
            <div style={{whiteSpace:'pre-wrap',fontSize:15.5,lineHeight:1.55,color:'#0f172a'}}>{exam.instructions.trim()}</div>
          </div>
        )}

        {/* Conditions de surveillance */}
        <div style={{background:'#f8fafc',border:'1px solid #e2e8f0',borderRadius:10,padding:'14px 16px',marginBottom:18}}>
          <div style={{display:'flex',flexDirection:'column',gap:9}}>
            {[
              {icon:'fa-camera',color:'#2563eb',txt:"Vérification d'identité par reconnaissance faciale requise avant l'accès"},
              {icon:'fa-video',color:'#2563eb',txt:'Caméra et microphone activés pendant toute la durée'},
              {icon:'fa-user-check',color:'#10b981',txt:'Visage visible en permanence (détection faciale IA)'},
              {icon:'fa-expand',color:'#f59e0b',txt:"Plein écran obligatoire — tout changement d'onglet est enregistré"},
              {icon:'fa-ban',color:'#ef4444',txt:'Toute fraude entraîne un bannissement immédiat et définitif'},
            ].map(c=>(
              <div key={c.txt} style={{display:'flex',alignItems:'center',gap:10,fontSize:15.5,color:'#334155'}}>
                <i className={`fas ${c.icon}`} style={{color:c.color,width:16,textAlign:'center',flexShrink:0}}/>
                <span>{c.txt}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Attestation d'honneur */}
        <div style={{background:'#fff8ed',border:'1px solid #f59e0b',borderRadius:10,padding:'14px 16px',marginBottom:18}}>
          <p style={{margin:'0 0 4px',fontSize:15.5,fontWeight:700,color:'#92400e'}}>
            <i className="fas fa-file-signature" style={{marginRight:6}}/>Attestation sur l&apos;honneur
          </p>
          <p style={{margin:0,fontSize:14.5,color:'#78350f',lineHeight:1.65}}>
            Je soussigné(e) <strong>{user?.full_name}</strong>, certifie que je composerai cet examen seul(e),
            sans aide extérieure, sans document non autorisé, et sans aucun outil d&apos;intelligence artificielle.
            Je reconnais que tout manquement à ces règles constitue une fraude académique passible de sanctions.
          </p>
        </div>

        {/* Application CEI Examen : logiciels INTERDITS — arrêtés automatiquement par l'application */}
        {forbiddenApps.length>0&&(
          <div role="alert" style={{background:FORBIDDEN_BLOCKS_START?'#fef2f2':'#fffbeb',border:`1px solid ${FORBIDDEN_BLOCKS_START?'#fecaca':'#fde68a'}`,borderRadius:10,padding:'14px 16px',marginBottom:14}}>
            <div style={{fontWeight:700,fontSize:15.5,color:'#92400e',marginBottom:6}}><i className="fas fa-ban" style={{marginRight:8}}/>Logiciels interdits détectés : l&apos;application les arrête</div>
            <div style={{fontSize:14.5,color:'#78350f',lineHeight:1.6,marginBottom:8}}>
              Contrôle à distance, enregistrement ou capture d&apos;écran, visioconférence… ne sont pas autorisés pendant l&apos;examen, même en tâche de fond.
              {autoStopRef.current.tries<6&&!forbiddenTried?' Arrêt automatique en cours…':''}
            </div>
            <div style={{display:'flex',flexWrap:'wrap',gap:6,marginBottom:10}}>
              {forbiddenApps.map(n=><span key={n} style={{background:'#fff',border:'1px solid #fde68a',borderRadius:99,padding:'3px 11px',fontSize:14,color:'#92400e'}}>{prettyForbidden(n)}</span>)}
            </div>
            {(autoStopRef.current.tries>=2||forbiddenTried)&&(
              <div style={{paddingTop:10,borderTop:'1px solid #fde68a',fontSize:14,color:'#78350f',lineHeight:1.6}}>
                <b>L&apos;arrêt automatique n&apos;a pas suffi.</b>{forbiddenHelper===false?' CEI Examen n\'a pas encore reçu l\'autorisation de l\'administrateur de cet ordinateur : fermez puis relancez l\'application et acceptez, ou menu Démarrer → CEI Examen → « Autoriser l\'arrêt automatique des logiciels interdits ».':''}
                {' '}Fermez-les depuis l&apos;icône près de l&apos;horloge ou le Gestionnaire des tâches (onglet « Services » : clic droit → Arrêter), ou essayez l&apos;arrêt avec autorisation Windows (répondre « Oui »).
                {!FORBIDDEN_BLOCKS_START&&<> Si cela ne fonctionne pas, <b>vous pouvez commencer</b> : le surveillant en sera informé.</>}
                <div style={{marginTop:8}}>
                  <button type="button" onClick={stopForbiddenApps} disabled={stoppingForbidden} style={{padding:'8px 14px',border:'1px solid #b45309',borderRadius:8,background:'#fff',color:'#92400e',fontWeight:700,fontSize:14.5,cursor:stoppingForbidden?'wait':'pointer'}}>
                    {stoppingForbidden?<><i className="fas fa-spinner fa-spin" style={{marginRight:6}}/>Arrêt en cours…</>:<><i className="fas fa-power-off" style={{marginRight:6}}/>Arrêter avec l&apos;autorisation de Windows</>}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Application CEI Examen : les autres applications (bloc-notes, chatbots, navigateurs…) doivent être fermées */}
        {otherApps.length>0&&(
          <div style={{background:'#eff6ff',border:'1px solid #bfdbfe',borderRadius:10,padding:'14px 16px',marginBottom:14}}>
            <div style={{fontWeight:700,fontSize:15.5,color:'#1e3a8a',marginBottom:6}}><i className="fas fa-window-restore" style={{marginRight:8}}/>Fermez vos autres applications pour commencer</div>
            <div style={{fontSize:14.5,color:'#334155',lineHeight:1.6,marginBottom:8}}>
              Pendant l&apos;examen, seule l&apos;application CEI Examen peut rester ouverte (y compris les navigateurs et les assistants d&apos;intelligence artificielle).
              <b> Enregistrez votre travail</b>, puis fermez-les vous-même ou cliquez sur le bouton.
            </div>
            <div style={{display:'flex',flexWrap:'wrap',gap:6,marginBottom:10}}>
              {otherApps.map(n=><span key={n} style={{background:'#fff',border:'1px solid #bfdbfe',borderRadius:99,padding:'3px 11px',fontSize:14,color:'#1e3a8a'}}>{n}</span>)}
            </div>
            <button type="button" onClick={closeOtherApps} disabled={closingApps} style={{padding:'9px 16px',border:'none',borderRadius:8,background:'#1d4ed8',color:'#fff',fontWeight:700,fontSize:15,cursor:closingApps?'wait':'pointer'}}>
              {closingApps?<><i className="fas fa-spinner fa-spin" style={{marginRight:6}}/>Fermeture en cours…</>:<><i className="fas fa-xmark" style={{marginRight:6}}/>Fermer ces applications</>}
            </button>
            {closeTries>=1&&!closingApps&&(
              <div style={{marginTop:12,paddingTop:12,borderTop:'1px solid #bfdbfe',fontSize:14,color:'#334155',lineHeight:1.6}}>
                <b>Cette application ne se ferme pas automatiquement</b> (service du système ou logiciel protégé). Essayez de la fermer depuis l&apos;icône près de l&apos;horloge ou le Gestionnaire des tâches.
                Si elle reste ouverte, vous pouvez continuer : <b>le surveillant en sera informé</b>.
                <div style={{marginTop:8}}>
                  <button type="button" onClick={()=>{ unclosedAppsRef.current = otherApps; setForceApps(true) }} disabled={forceApps}
                    style={{padding:'8px 14px',border:'1px solid #1d4ed8',borderRadius:8,background:forceApps?'#dbeafe':'#fff',color:'#1d4ed8',fontWeight:700,fontSize:14.5,cursor:forceApps?'default':'pointer'}}>
                    {forceApps?<><i className="fas fa-check" style={{marginRight:6}}/>Vous pouvez démarrer l&apos;examen</>:<>Continuer quand même</>}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Boutons */}
        <div style={{display:'flex',gap:10}}>
          <button onClick={()=>router.back()} style={{flex:1,padding:'11px',background:'#f1f5f9',color:'#475569',border:'none',borderRadius:8,fontWeight:600,cursor:'pointer',fontSize:17}}>
            <i className="fas fa-times" style={{marginRight:6}}/>Annuler
          </button>
          <button onClick={isPreview ? () => startPreview() : doStartExam} disabled={starting||(!isPreview&&((otherApps.length>0&&!forceApps)||(FORBIDDEN_BLOCKS_START&&forbiddenApps.length>0)))}
            style={{flex:2,padding:'11px',background:'#2563eb',color:'white',border:'none',borderRadius:8,fontWeight:600,cursor:(starting||(otherApps.length>0&&!forceApps)||(FORBIDDEN_BLOCKS_START&&forbiddenApps.length>0))?'not-allowed':'pointer',opacity:(starting||(otherApps.length>0&&!forceApps)||(FORBIDDEN_BLOCKS_START&&forbiddenApps.length>0))?.7:1,display:'flex',alignItems:'center',justifyContent:'center',gap:8,fontSize:17}}>
            {starting
              ?<><i className="fas fa-spinner fa-spin"/>Démarrage en cours…</>
              :<><i className="fas fa-check"/>J&apos;accepte et je démarre l&apos;examen</>}
          </button>
        </div>
      </div>
    </div>
  )

  /* ── PERMISSIONS ──────────────────────────────────────────────────────── */
  if(phase==='permissions') {
    const isHttp=typeof window!=='undefined'&&window.location.protocol==='http:'&&window.location.hostname!=='localhost'
    return(
      <div style={{minHeight:'100vh',background:'#0f172a',display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>
        <div style={{background:'#1e293b',border:'1px solid #334155',borderRadius:20,padding:'40px 36px',maxWidth:500,width:'100%',color:'white'}}>
          <h2 style={{fontSize:24,fontWeight:800,margin:'0 0 8px'}}>Accès requis</h2>
          <p style={{fontSize:15.5,color:'#94a3b8',lineHeight:1.6,marginBottom:28}}>Autorisez les 3 accès ci-dessous pour démarrer l&apos;examen.</p>
          <div style={{display:'flex',flexDirection:'column',gap:12,marginBottom:32}}>
            <PermItem icon="fa-video"      label="Caméra"               desc={permCam==='ok'?'Accès accordé':permCam==='error'?'Accès refusé':'Obligatoire — surveillance vidéo'}        status={permCam}/>
            <PermItem icon="fa-microphone" label="Microphone"           desc={permMic==='ok'?'Accès accordé':permMic==='error'?'Accès refusé':'Obligatoire — surveillance audio'}         status={permMic}/>
            <PermItem icon="fa-desktop"    label="Partage d'écran entier" desc={permScreen==='ok'?'Accès accordé':permScreen==='error'?'Refusé ou fenêtre sélectionnée':'Sélectionnez « Écran entier »'} status={permScreen}/>
          </div>
          <button onClick={requestAllPermissions} disabled={permBusy||isHttp}
            style={{width:'100%',padding:15,background:permBusy||isHttp?'#334155':'#2563eb',color:permBusy||isHttp?'#64748b':'white',border:'none',borderRadius:12,fontSize:18,fontWeight:700,cursor:permBusy||isHttp?'not-allowed':'pointer',display:'flex',alignItems:'center',justifyContent:'center',gap:10}}>
            {permBusy?<><i className="fas fa-spinner fa-spin"/>Vérification…</>:<><i className={`fas ${permError?'fa-rotate-right':'fa-shield-alt'}`}/>{permError?'Réessayer':'Autoriser et commencer'}</>}
          </button>
          {permError&&<div style={{marginTop:16,background:'rgba(239,68,68,.12)',border:'1px solid rgba(239,68,68,.3)',borderRadius:10,padding:'12px 14px',fontSize:15.5,color:'#fca5a5',lineHeight:1.6}}>
            <i className="fas fa-exclamation-triangle" style={{marginRight:6}}/>{permError}
          </div>}
        </div>
        <ExitCodePanel prefilled={exitPrefilled} canQuit={exitCanQuit} onQuit={quitApplication} quitMsg={exitQuitMsg} quitBusy={exitQuitBusy} code={exitCode} open={exitCodeOpen} onOpen={()=>setExitCodeOpen(true)} onClose={()=>setExitCodeOpen(false)}/>
      </div>
    )
  }

  /* ── Phase 1 : scan environnement 360° ────────────────────────────────── */
  if(phase==='env_scan') {
    // Étapes animées guidant physiquement l'étudiant pendant les 8s du scan
    // (SCAN_DURATION_MS) — imite les indications directionnelles des
    // plateformes de surveillance standard (tourner la caméra à gauche/droite
    // puis montrer le bureau) plutôt qu'un texte statique unique qui ne
    // renseignait pas QUAND ni COMMENT bouger la caméra.
    const ENV_SCAN_STAGES = [
      { icon:'fa-user',        dir:null,    label:'Restez face à la caméra, bien centré et éclairé' },
      { icon:'fa-arrow-left',  dir:'left',  label:'Tournez lentement la caméra vers la GAUCHE' },
      { icon:'fa-arrow-right', dir:'right', label:'Tournez lentement la caméra vers la DROITE' },
      { icon:'fa-arrow-down',  dir:'down',  label:"Montrez votre bureau et l'espace autour de vous" },
    ] as const
    const scanStageIdx = envScanProgress < 20 ? 0 : envScanProgress < 45 ? 1 : envScanProgress < 70 ? 2 : 3
    const scanStage = ENV_SCAN_STAGES[scanStageIdx]
    // Quand l'examen exige une caméra secondaire, elle devient une étape
    // obligatoire de l'accès (retour utilisateur du 24/08 : "le comportement
    // que je veux est que le bouton [Continuer] s'affiche après que l'ajout
    // d'une autre caméra soit fait [...] si ce n'est pas le cas procède
    // comme ce qui existait") — "Continuer vers l'examen" reste bloqué tant
    // qu'elle n'est pas connectée, uniquement si l'option est activée pour
    // cet examen ; sinon comportement inchangé.
    const phoneCamButtonEl = exam?.allow_secondary_camera ? (
      phoneCamWaived && !phoneCamLinked ? (
        <div style={{width:'100%',padding:11,background:'#fef3c7',color:'#92400e',borderRadius:10,fontSize:15,fontWeight:600,display:'flex',alignItems:'center',justifyContent:'center',gap:8,marginBottom:8}}>
          <i className="fas fa-user-check"/> Dispensé de la caméra secondaire par le surveillant
        </div>
      ) : (
        <button onClick={openPhoneCameraModal}
          style={{width:'100%',padding:11,background:phoneCamLinked?'#dcfce7':'#f1f5f9',color:phoneCamLinked?'#15803d':'#334155',border:'none',borderRadius:10,fontSize:15,fontWeight:600,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',gap:8,marginBottom:8}}>
          <i className={`fas ${phoneCamLinked?'fa-circle-check':'fa-mobile-screen'}`}/>
          {phoneCamLinked ? 'Caméra secondaire connectée — revoir / reconnecter' : 'Ajouter la caméra secondaire (requise pour cet examen)'}
        </button>
      )
    ) : null
    const needsPhoneCam = !!exam?.allow_secondary_camera && !phoneCamLinked && !phoneCamWaived   // quel que soit le résultat du scan (ok / dégradé) : voir services/phonecam.py
    const scanStageAnim = scanStage.dir==='left' ? 'scanArrowLeft 1.1s ease-in-out infinite'
      : scanStage.dir==='right' ? 'scanArrowRight 1.1s ease-in-out infinite'
      : scanStage.dir==='down' ? 'scanArrowDown 1.1s ease-in-out infinite'
      : 'scanPulseBlue 1.8s ease-in-out infinite'
    // Cette phase sert désormais à deux choses indépendantes : le scan 360°
    // de la pièce (si activé pour cet examen) ET/OU le couplage obligatoire
    // de la caméra secondaire (si activé) — un examen peut n'avoir que l'un
    // des deux. Quand le scan est désactivé, on masque tout son contenu
    // (vidéo, étapes animées, textes) et n'affiche que la section caméra
    // secondaire + le bouton "Continuer" (déjà débloqué immédiatement,
    // envScanStatus passé à 'ok' sans jamais démarrer le scan — voir l'effet
    // de déclenchement plus haut).
    const envScanEnabled = !!exam?.run_environment_scan

    return(
      <div style={{minHeight:'100vh',background:'#0f172a',display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>
        <style>{`@keyframes scanArrowLeft{0%,100%{transform:translateX(0)}50%{transform:translateX(-10px)}}@keyframes scanArrowRight{0%,100%{transform:translateX(0)}50%{transform:translateX(10px)}}@keyframes scanArrowDown{0%,100%{transform:translateY(0)}50%{transform:translateY(10px)}}@keyframes scanPulseBlue{0%,100%{box-shadow:0 0 0 0 rgba(59,130,246,.6)}50%{box-shadow:0 0 0 10px rgba(59,130,246,0)}}`}</style>
        <div style={{background:'#1e293b',border:'1px solid #334155',borderRadius:20,padding:'32px 32px',maxWidth:520,width:'100%',color:'white'}}>
          {envScanEnabled ? (
            <>
              <h2 style={{fontSize:24,fontWeight:800,margin:'0 0 8px',display:'flex',alignItems:'center',gap:10}}>
                <i className="fas fa-house-signal" style={{color:'#3b82f6'}}/> Vérification de votre environnement
              </h2>
              <p style={{fontSize:15.5,color:'#94a3b8',lineHeight:1.6,marginBottom:20}}>
                Tournez lentement votre caméra (ou votre ordinateur) pour montrer l&apos;ensemble de la pièce autour de vous,
                afin de confirmer qu&apos;aucune autre personne n&apos;est présente.
              </p>
              <div style={{borderRadius:14,overflow:'hidden',background:'#000',position:'relative',aspectRatio:'4/3',marginBottom:18}}>
                <video ref={el=>{scanVideoRef.current=el;if(el&&camStream.current&&el.srcObject!==camStream.current)el.srcObject=camStream.current}}
                  autoPlay playsInline muted style={{width:'100%',height:'100%',objectFit:'cover',transform:'scaleX(-1)'}}/>
                {envScanStatus==='scanning' && (
                  <div style={{position:'absolute',inset:0,display:'flex',alignItems:'center',justifyContent:'center',pointerEvents:'none'}}>
                    <div style={{width:64,height:64,borderRadius:'50%',background:'rgba(15,23,42,.55)',backdropFilter:'blur(2px)',display:'flex',alignItems:'center',justifyContent:'center',animation:scanStageAnim}}>
                      <i className={`fas ${scanStage.icon}`} style={{fontSize:26,color:'#fff'}}/>
                    </div>
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <h2 style={{fontSize:24,fontWeight:800,margin:'0 0 8px',display:'flex',alignItems:'center',gap:10}}>
                <i className="fas fa-mobile-screen" style={{color:'#3b82f6'}}/> Caméra secondaire requise
              </h2>
              <p style={{fontSize:15.5,color:'#94a3b8',lineHeight:1.6,marginBottom:20}}>
                Cet examen exige un deuxième angle de vue (via votre téléphone) avant de commencer — connectez-le ci-dessous.
              </p>
            </>
          )}

          {envScanStatus==='loading_ai' && (
            <div style={{display:'flex',alignItems:'center',gap:10,color:'#94a3b8',fontSize:15.5,marginBottom:8}}>
              <i className="fas fa-spinner fa-spin"/> Chargement du moteur de vérification…
            </div>
          )}

          {envScanStatus==='scanning' && (
            <>
              <div style={{display:'flex',gap:6,justifyContent:'center',marginBottom:10}}>
                {ENV_SCAN_STAGES.map((_,i)=>(
                  <span key={i} style={{width:7,height:7,borderRadius:'50%',background:i<=scanStageIdx?'#3b82f6':'#334155',transition:'background .3s'}}/>
                ))}
              </div>
              <div style={{height:8,borderRadius:4,background:'#334155',overflow:'hidden',marginBottom:10}}>
                <div style={{height:'100%',width:`${envScanProgress}%`,background:'#3b82f6',transition:'width .3s'}}/>
              </div>
              <div style={{display:'flex',alignItems:'center',gap:8,fontSize:15.5,color:'#e2e8f0',fontWeight:600}}>
                <i className={`fas ${scanStage.icon}`} style={{color:'#3b82f6'}}/>
                {scanStage.label}
              </div>
            </>
          )}

          {envScanStatus==='blocked' && (
            <div style={{background:'rgba(239,68,68,.12)',border:'1px solid rgba(239,68,68,.3)',borderRadius:10,padding:'14px 16px',marginBottom:16}}>
              <div style={{fontSize:17,fontWeight:700,color:'#fca5a5',marginBottom:6}}>
                <i className="fas fa-triangle-exclamation" style={{marginRight:6}}/>
                {envScanMaxPeople} personnes détectées dans la pièce
              </div>
              <p style={{fontSize:15.5,color:'#fca5a5',margin:0,lineHeight:1.5}}>
                Assurez-vous d&apos;être seul(e) dans la pièce avant de commencer l&apos;examen, puis relancez la vérification.
              </p>
            </div>
          )}

          {envScanStatus==='degraded' && (
            <div style={{background:'rgba(245,158,11,.12)',border:'1px solid rgba(245,158,11,.3)',borderRadius:10,padding:'14px 16px',marginBottom:16}}>
              <p style={{fontSize:15.5,color:'#fcd34d',margin:0,lineHeight:1.5}}>
                <i className="fas fa-info-circle" style={{marginRight:6}}/>
                {envScanLite
                  ? "Connexion limitée : la vérification de la pièce est allégée pour ne pas ralentir votre examen. Votre visage reste surveillé — vous pouvez continuer, le surveillant en a été informé."
                  : "Vérification automatique incomplète (éclairage, caméra ou navigateur) — vous pouvez continuer, le surveillant en a été informé."}
                {exam?.allow_secondary_camera && !phoneCamLinked && !phoneCamWaived && " La caméra secondaire reste obligatoire : connectez-la ci-dessous."}
              </p>
            </div>
          )}

          {envScanStatus==='ok' && (
            <>
              {envScanEnabled && (
                <div style={{display:'flex',alignItems:'center',gap:10,color:'#10b981',fontSize:17,fontWeight:700,marginBottom:8}}>
                  <i className="fas fa-check-circle"/> Vérifié — cliquez pour démarrer l&apos;examen en plein écran
                </div>
              )}
              {envScanObjects.length>0 && (
                <div style={{background:'rgba(245,158,11,.12)',border:'1px solid rgba(245,158,11,.3)',borderRadius:10,padding:'10px 14px',marginBottom:8,fontSize:14.5,color:'#fcd34d'}}>
                  <i className="fas fa-triangle-exclamation" style={{marginRight:6}}/>
                  Objet(s) repéré(s) dans la pièce : {envScanObjects.join(', ')} — signalé à votre surveillant, veillez à ne pas l&apos;utiliser pendant l&apos;examen.
                </div>
              )}
              {/* Caméra secondaire — proposée ICI, avant l'accès à l'examen
                  (retour utilisateur du 24/08 : pas pendant la composition,
                  où le bouton était jusque-là placé dans la barre d'outils). */}
              {/* Toujours cliquable, même déjà connectée — sinon aucun moyen
                  de reconnecter/vérifier un téléphone une fois le statut
                  "connectée" atteint (retour utilisateur du 24/08 : le bouton
                  n'affichait plus jamais le QR une fois lié, sans possibilité
                  de le rouvrir). */}
              {phoneCamButtonEl}
            </>
          )}
          {envScanStatus==='degraded' && phoneCamButtonEl}

          {(envScanStatus==='ok' || envScanStatus==='blocked' || envScanStatus==='degraded') && (
            <>
              <button onClick={envScanStatus==='blocked' ? runEnvironmentScan : enterExam} disabled={needsPhoneCam && envScanStatus!=='blocked'}
                style={{width:'100%',padding:14,background:'#2563eb',color:'white',border:'none',borderRadius:12,fontSize:17,fontWeight:700,cursor:(needsPhoneCam && envScanStatus!=='blocked')?'not-allowed':'pointer',opacity:(needsPhoneCam && envScanStatus!=='blocked')?.5:1,display:'flex',alignItems:'center',justifyContent:'center',gap:10}}>
                <i className={`fas ${envScanStatus==='blocked'?'fa-rotate':'fa-arrow-right'}`}/>
                {envScanStatus==='blocked' ? 'Relancer la vérification' : "Continuer vers l'examen"}
              </button>
              {needsPhoneCam && envScanStatus!=='blocked' && (
                <p style={{fontSize:13,color:'#94a3b8',textAlign:'center',margin:'8px 0 0'}}>
                  Connectez la caméra secondaire ci-dessus pour continuer.
                </p>
              )}
            </>
          )}
        </div>
        <PhoneCameraModal show={showPhoneCamModal} busy={phoneCamBusy} connected={phoneCamModalConnected}
          code={phoneCamCode} url={phoneCamUrl} qr={phoneCamQr} onClose={closePhoneCameraModal}/>
        <ExitCodePanel prefilled={exitPrefilled} canQuit={exitCanQuit} onQuit={quitApplication} quitMsg={exitQuitMsg} quitBusy={exitQuitBusy} code={exitCode} open={exitCodeOpen} onOpen={()=>setExitCodeOpen(true)} onClose={()=>setExitCodeOpen(false)}/>
      </div>
    )
  }

  /* ── PAUSE (self-service, 3 min) ─────────────────────────────────────────
     Rendu par-dessus l'examen SANS changer `phase` (qui contrôle le montage
     des effets caméra/anti-fraude — un changement de phase démonterait la
     vidéo). La surveillance est déjà suspendue via breakActiveRef, cet
     overlay masque juste visuellement le contenu de l'examen pendant ce
     temps. */
  if(phase==='exam'&&exam&&onBreak) return(
    <div style={{position:'fixed',inset:0,background:'#0f172a',zIndex:9000,display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>
      <div style={{textAlign:'center',maxWidth:440}}>
        <i className="fas fa-mug-hot" style={{fontSize:53,color:'#38bdf8',marginBottom:20,display:'block'}}/>
        <h2 style={{color:'white',fontSize:24,fontWeight:700,marginBottom:10}}>En pause</h2>
        <p style={{color:'rgba(255,255,255,.65)',fontSize:15.5,lineHeight:1.6,marginBottom:24}}>
          La surveillance est suspendue et votre temps d&apos;examen est reporté d&apos;autant. Reprenez quand vous êtes prêt·e.
        </p>
        <div style={{fontSize:44,fontWeight:700,color:'#38bdf8',fontVariantNumeric:'tabular-nums',marginBottom:28}}>
          {fmtTimer(breakSecondsLeft)}
        </div>
        <button onClick={endBreak} style={{padding:'12px 28px',background:'#2563eb',color:'white',border:'none',borderRadius:10,fontWeight:700,fontSize:17,cursor:'pointer'}}>
          <i className="fas fa-play" style={{marginRight:8}}/>Reprendre maintenant
        </button>
      </div>
    </div>
  )

  /* ── EXAM ─────────────────────────────────────────────────────────────── */
  if(phase==='exam'&&exam) {
    const displayBlocks = shuffledBlocks.length > 0 ? shuffledBlocks : parsedBlocks
    const structuredQs  = shuffledQs.length > 0 ? shuffledQs : (exam.questions??[])
    // Source de vérité : pagination calculée côté serveur façon Moodle (page/ordre
    // stables pour la tentative) — repli sur le calcul client si l'appel a échoué.
    const p1Blocks      = serverPages?.p1_blocks ?? displayBlocks.filter(b=>P1_TYPES.includes(b.type))
    const p2Items       = serverPages?.p2_items  ?? displayBlocks.filter(b=>P2_TYPES.includes(b.type))
    const p2Blocks      = p2Items.filter(b=>b.type!=='section'&&b.type!=='description')
    const allQBlocks    = [...p1Blocks, ...p2Blocks]
    const hasParsed    = allQBlocks.length>0
    const perPage      = exam.questions_per_page && exam.questions_per_page>0 ? exam.questions_per_page : Infinity
    const p1Pages       = serverPages?.p1_pages ?? paginateBlocks(p1Blocks, perPage)
    const p2Pages       = serverPages?.p2_pages ?? paginateBlocks(p2Items, perPage)

    const structAnswered = structuredQs.filter(q=>(answers[q.id.toString()]??'').trim()!=='').length
    // Réponses (et non blocs) : une association de 8 paires = 8 réponses, comme l'annonce le sujet (« 51 réponses attendues »)
    const parsedAnswered = totalAnswered(allQBlocks, answers)
    const parsedTotal    = totalUnits(allQBlocks)

    // Avance automatiquement à la page suivante quand la dernière question à
    // choix unique (QCU/V-F) de la page vient d'être répondue — comme demandé :
    // l'étudiant ne devrait pas avoir à cliquer sur "Suiv." après avoir choisi
    // sa réponse. Exclu volontairement pour le QCM à choix multiples (l'étudiant
    // doit pouvoir cocher plusieurs cases avant d'avancer) — il garde le bouton.
    // Verrouille définitivement la partie QCM une fois terminée : marqueur
    // persisté dans les réponses sauvegardées (survit à une actualisation de
    // page) — empêche un étudiant de revenir voir/modifier ses réponses QCM
    // une fois passé aux questions ouvertes, et donc de les partager avec
    // d'autres étudiants encore en train de composer.
    function lockQcmAndAdvance() {
      setShowPart2(true)
      setAnswers(p=>({...p,__qcm_locked:'1'}))
      if(attemptRef.current) doAutoSave(attemptRef.current)
    }

    // Version confirmée, pour le clic manuel sur "Terminer QCM" (contrairement
    // à l'avance automatique, ici toutes les questions ne sont pas forcément
    // répondues — on avertit avant un verrouillage irréversible).
    function confirmAndLockQcm() {
      const unanswered=p1Blocks.filter(b=>!answeredAll(b, answers)).length
      const msg=unanswered>0
        ? `${unanswered} question${unanswered>1?'s':''} QCM sans réponse. Une fois la partie 2 commencée, retour impossible. Continuer ?`
        : "Une fois la partie 2 commencée, vous ne pourrez plus revenir au QCM. Continuer ?"
      if(!window.confirm(msg)) return
      lockQcmAndAdvance()
    }

    function checkAutoAdvance(justKey:string, blockType:string) {
      if(blockType==='qcm_multi'||blockType==='appariement'||isGridType(blockType)||blockType==='court'||blockType==='numerique'||blockType==='calculee') return
      const currentBlocks=p1Pages[qcmIdx]??p1Blocks
      const allDone=currentBlocks.every(b=>{
        const k=`pq_${b.num}`
        if(k===justKey) return true
        return answeredAll(b, answers)
      })
      if(!allDone) return
      if(qcmIdx<p1Pages.length-1) { setQcmIdx(i=>i+1); if(attemptRef.current) doAutoSave(attemptRef.current) }
      else if(p2Blocks.length>0) lockQcmAndAdvance()
    }

    return(
      <div className="exam-shell" style={{display:'flex',height:'100vh',width:'100%',overflow:'hidden',fontFamily:"-apple-system,'Segoe UI',Roboto,sans-serif"}}>
        <style>{`@keyframes pulse{0%,100%{opacity:1}50%{opacity:.5}}@keyframes agP{0%{box-shadow:0 0 0 0 rgba(16,185,129,.7)}50%{box-shadow:0 0 0 5px rgba(16,185,129,0)}100%{box-shadow:0 0 0 0 rgba(16,185,129,0)}}@keyframes faceRingBad{0%,100%{box-shadow:0 0 0 0 rgba(239,68,68,.7)}50%{box-shadow:0 0 0 6px rgba(239,68,68,0)}}@keyframes faceRingWarn{0%,100%{box-shadow:0 0 0 0 rgba(245,158,11,.6)}50%{box-shadow:0 0 0 6px rgba(245,158,11,0)}}`}</style>

        {/* Blocage actif (et non plus seulement un log passif) tant que
            l'étudiant n'a pas explicitement confirmé son retour — le clic
            sert aussi de geste utilisateur valide pour redemander le plein
            écran (requestFullscreen échoue silencieusement hors interaction
            directe). */}
        {focusLost && (
          <div style={{position:'fixed',inset:0,zIndex:10000,background:'#0f172a',display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:16,color:'#fff',textAlign:'center',padding:24}}>
            <i className="fas fa-triangle-exclamation" style={{fontSize:48,color:'#f59e0b'}} />
            <h2 style={{fontSize:24,fontWeight:700,margin:0}}>Vous avez quitté l&apos;examen</h2>
            <p style={{maxWidth:420,color:'#cbd5e1',margin:0,fontSize:17,lineHeight:1.5}}>
              Un changement d&apos;onglet, une perte de focus ou une sortie du plein écran a été détectée et enregistrée.
              Revenez à l&apos;examen pour continuer à composer.
            </p>
            <button onClick={() => {
              setFocusLost(false); setSoftFsPrompt(false); softFsUntilRef.current = 0
              fsPollGuardRef.current = false; focusPollGuardRef.current = false
              try { window.focus() } catch {}
              document.documentElement.requestFullscreen?.().then(lockEscapeKey).catch(() => reportFullscreenUnavailable())
            }}
              style={{padding:'12px 30px',borderRadius:8,border:'none',background:'#3b82f6',color:'#fff',fontWeight:600,cursor:'pointer',fontSize:18}}>
              Revenir à l&apos;examen
            </button>
          </div>
        )}

        {softFsPrompt && !focusLost && (
          <div style={{position:'fixed',top:12,left:'50%',transform:'translateX(-50%)',zIndex:10001,background:'#fffbeb',border:'1px solid #fde68a',color:'#92400e',borderRadius:10,padding:'8px 14px',display:'flex',alignItems:'center',gap:12,boxShadow:'0 6px 20px rgba(0,0,0,.18)',fontSize:15}}>
            <span>Le plein écran a été interrompu.</span>
            <button onClick={() => { setSoftFsPrompt(false); softFsUntilRef.current = 0; try { window.focus() } catch {}; document.documentElement.requestFullscreen?.().then(lockEscapeKey).catch(() => reportFullscreenUnavailable()) }}
              style={{padding:'6px 14px',borderRadius:7,border:'none',background:'#d97706',color:'#fff',fontWeight:600,cursor:'pointer',fontSize:15}}>
              Reprendre le plein écran
            </button>
          </div>
        )}

        {isPreview && subjectEditor && exam?.subject_edit?.subject_id && (
          <SubjectEditor subjectId={exam.subject_edit.subject_id} canEdit={exam.subject_edit.can_edit} reason={exam.subject_edit.reason}
            focusNum={subjectEditor.num} focusContext={subjectEditor.ctx}
            onClose={()=>setSubjectEditor(null)} onSaved={()=>window.location.reload()}/>
        )}
        {SHOW_SUBJECT_STRUCTURE_PANEL && isPreview && showStructure && exam?.structure && (
          <div style={{position:'fixed',left:'50%',bottom:64,transform:'translateX(-50%)',zIndex:9997,width:'min(640px,94vw)',maxHeight:'55vh',overflowY:'auto',background:'#fff',color:'#1e293b',border:'1.5px solid #cbd5e1',borderRadius:14,padding:'16px 20px',boxShadow:'0 10px 30px rgba(0,0,0,.25)'}}>
            <div style={{fontWeight:800,fontSize:17,marginBottom:10}}><i className="fas fa-sitemap" style={{marginRight:8,color:'#0f766e'}}/>Structure du sujet — ce que verront les étudiants</div>
            {exam.structure.groups.map((g,i)=>(
              <div key={i} style={{display:'flex',gap:10,alignItems:'baseline',padding:'6px 0',borderTop:i?'1px solid #e2e8f0':'none',fontSize:15.5}}>
                <strong style={{minWidth:0,flex:1}}>{g.label}</strong>
                <span style={{color:'#64748b',fontSize:14,whiteSpace:'nowrap'}}>{g.questions.length} question{g.questions.length>1?'s':''}{g.statement_chars?` · énoncé de ${g.statement_chars} caractères`:''}</span>
              </div>
            ))}
            {exam.structure.issues.map((it,i)=>(
              <div key={i} style={{marginTop:10,padding:'8px 12px',borderRadius:10,background:it.level==='error'?'#fee2e2':'#fef3c7',color:it.level==='error'?'#991b1b':'#92400e',fontSize:14.5,lineHeight:1.5}}>
                <i className={`fas ${it.level==='error'?'fa-circle-xmark':'fa-triangle-exclamation'}`} style={{marginRight:6}}/>{it.message}
              </div>
            ))}
            <p style={{margin:'12px 0 0',fontSize:13.5,color:'#64748b'}}>Une partie sans titre reprend l&apos;énoncé de la précédente. Pour séparer deux parties, ajoutez un titre (« Exercice 3 ») avant la première question concernée, avec « Modifier le sujet ».</p>
          </div>
        )}
        {isPreview && (
          <div style={{position:'fixed',left:'50%',bottom:14,transform:'translateX(-50%)',zIndex:9997,background:'#0f766e',color:'white',padding:'8px 14px 8px 16px',borderRadius:24,boxShadow:'0 6px 20px rgba(0,0,0,.2)',display:'flex',flexWrap:'wrap',justifyContent:'center',alignItems:'center',gap:12,fontSize:14.5,fontWeight:600,maxWidth:'calc(100% - 32px)'}}>
            <span><i className="fas fa-eye" style={{marginRight:6}}/>Prévisualisation — affichage étudiant, sans surveillance, rien n&apos;est enregistré</span>
            {exam?.subject_edit?.subject_id && (<>
              <button onClick={()=>setSubjectEditor({num:null,ctx:false})} title={exam.subject_edit.can_edit?'Corriger le texte du sujet':'Consulter le sujet (modification impossible)'}
                style={{background:'white',color:'#0f766e',border:'none',borderRadius:16,padding:'4px 12px',fontWeight:700,cursor:'pointer',fontSize:14}}>
                <i className={`fas ${exam.subject_edit.can_edit?'fa-pen-to-square':'fa-lock'}`} style={{marginRight:6}}/>{exam.subject_edit.can_edit?'Modifier le sujet':'Voir le sujet'}
              </button>
              <button onClick={toggleSubjectValidation} disabled={validating}
                title={exam.subject_edit.validated_at?`Affichage validé${exam.subject_edit.validated_by?' par '+exam.subject_edit.validated_by:''} le ${new Date(exam.subject_edit.validated_at.endsWith('Z')?exam.subject_edit.validated_at:exam.subject_edit.validated_at+'Z').toLocaleString('fr-FR')} — cliquer pour retirer`:'Confirmer que ce que voient les étudiants correspond à votre sujet'}
                style={{background:exam.subject_edit.validated_at?'#bbf7d0':'rgba(255,255,255,.18)',color:exam.subject_edit.validated_at?'#065f46':'white',border:'none',borderRadius:16,padding:'4px 12px',fontWeight:700,cursor:'pointer',fontSize:14}}>
                <i className={`fas ${exam.subject_edit.validated_at?'fa-circle-check':'fa-clipboard-check'}`} style={{marginRight:6}}/>{exam.subject_edit.validated_at?'Affichage validé':"Valider l'affichage"}
              </button>
            </>)}
            {SHOW_SUBJECT_STRUCTURE_PANEL && exam?.structure && exam.structure.groups.length>0 && (
              <button onClick={()=>setShowStructure(v=>!v)} title="Ce que les étudiants verront : parties, énoncés et questions"
                style={{background:exam.structure.issues.length?'#fde68a':'rgba(255,255,255,.18)',color:exam.structure.issues.length?'#92400e':'white',border:'none',borderRadius:16,padding:'4px 12px',fontWeight:700,cursor:'pointer',fontSize:14}}>
                <i className={`fas ${exam.structure.issues.length?'fa-triangle-exclamation':'fa-sitemap'}`} style={{marginRight:6}}/>Structure du sujet{exam.structure.issues.length?` (${exam.structure.issues.length} à vérifier)`:''}
              </button>
            )}
            <button onClick={closePreview} style={{background:'rgba(255,255,255,.18)',color:'white',border:'none',borderRadius:16,padding:'4px 12px',fontWeight:600,cursor:'pointer',fontSize:14}}>Quitter</button>
          </div>
        )}
        {/* Bannière non bloquante — une coupure réseau n'est pas suspecte,
            l'étudiant continue de composer (réponses en mémoire locale) et
            la sauvegarde reprend automatiquement au retour de connexion. */}
        {networkOffline && (
          <div style={{position:'fixed',top:0,left:0,right:0,zIndex:9998,background:'#f59e0b',color:'#fff',padding:'8px 16px',textAlign:'center',fontSize:15.5,fontWeight:600,display:'flex',alignItems:'center',justifyContent:'center',gap:8}}>
            <i className="fas fa-wifi" style={{opacity:.85}} />
            Connexion Internet perdue — vos réponses restent conservées, la sauvegarde reprendra automatiquement dès le retour de la connexion.
          </div>
        )}
        {/* Connexion faible (mais pas coupée) : informe sans inquiéter — la
            qualité vidéo de surveillance est réduite automatiquement pour
            préserver la bande passante nécessaire à l'enregistrement des
            réponses, qui reste toujours prioritaire. */}
        {!networkOffline && networkQuality==='poor' && (
          <div style={{position:'fixed',top:0,left:0,right:0,zIndex:9998,background:'#fef3c7',color:'#92400e',padding:'6px 16px',textAlign:'center',fontSize:14.5,fontWeight:600,display:'flex',alignItems:'center',justifyContent:'center',gap:8}}>
            <i className="fas fa-signal" style={{opacity:.85}} />
            Connexion lente détectée — qualité vidéo réduite automatiquement pour préserver l&apos;enregistrement de vos réponses.
          </div>
        )}

        {/* ═══ PANNEAU SURVEILLANCE ═══ */}
        <div className="exam-proctor-panel" style={{width:280,minWidth:280,background:'white',display:'flex',flexDirection:'column',borderRight:'1px solid #e2e8f0',boxShadow:'2px 0 8px rgba(0,0,0,.08)',overflowY:'auto',zIndex:100}}>
          <div style={{padding:'12px 16px',background:'#2563eb',color:'white',flexShrink:0}}>
            <div style={{display:'flex',alignItems:'center',gap:8,fontSize:17,fontWeight:700,marginBottom:6}}><i className="fas fa-shield-alt"/> Surveillance</div>
            <span style={{display:'inline-flex',alignItems:'center',gap:6,padding:'3px 10px',background:'rgba(255,255,255,.2)',borderRadius:20,fontSize:12,fontWeight:600}}>
              <span style={{width:6,height:6,borderRadius:'50%',background:'#10b981',animation:'pulse 2s infinite',display:'inline-block'}}/>En cours
            </span>
          </div>
          {/* Agent IA */}
          <div style={{margin:'8px 10px',padding:'9px 11px',background:'rgba(16,185,129,.08)',border:'1px solid rgba(16,185,129,.22)',borderRadius:8,display:'flex',alignItems:'center',gap:9}}>
            <div style={{width:28,height:28,background:'rgba(16,185,129,.15)',borderRadius:7,display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}><i className="fas fa-robot" style={{color:'#6ee7b7',fontSize:16}}/></div>
            <div style={{display:'flex',alignItems:'center',gap:7,flex:1}}>
              <span style={{width:7,height:7,background:'#10b981',borderRadius:'50%',flexShrink:0,display:'inline-block',animation:'agP 1.8s ease-in-out infinite'}}/>
              <span style={{fontSize:12,color:'#6ee7b7',fontWeight:600,lineHeight:1.4}}>Agent IA de surveillance actif<br/><span style={{fontWeight:400,color:'rgba(110,231,183,.65)'}}>Surveillance automatique en temps réel</span></span>
            </div>
          </div>
          {/* Caméra locale — ref callback pour attach immédiat */}
          {isPreview && (
            <div style={{margin:'0 12px 8px',borderRadius:8,background:'#1e293b',aspectRatio:'4/3',display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:6,color:'#94a3b8',fontSize:12.5,textAlign:'center',padding:10}}>
              <i className="fas fa-video-slash" style={{fontSize:22}}/>Caméra de l&apos;étudiant ici<br/>(désactivée en prévisualisation)
            </div>
          )}
          <div style={{margin:'0 12px 8px',borderRadius:8,overflow:'hidden',background:'#000',boxShadow:'0 2px 8px rgba(0,0,0,.12)',position:'relative',aspectRatio:'4/3',display:isPreview?'none':undefined}}>
            <video ref={el=>{videoRef.current=el;if(el&&camStream.current&&el.srcObject!==camStream.current)el.srcObject=camStream.current}}
              autoPlay muted playsInline style={{width:'100%',height:'100%',objectFit:'cover',display:'block',transform:'scaleX(-1)'}}/>
            {/* Guide de repositionnement animé — un badge seul en coin est
                facile à manquer pendant qu'on compose ; ce contour ovale sur
                le flux vidéo lui-même (même principe que les plateformes de
                surveillance standard) montre concrètement OÙ replacer son
                visage, pas seulement QU'il manque. */}
            {(SHOW_DETECTION_ALERTS_TO_STUDENT && (faceStatus==='warn'||faceStatus==='bad')) && (
              <div style={{position:'absolute',inset:0,display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',pointerEvents:'none',padding:8,gap:6}}>
                <div style={{width:'52%',aspectRatio:'3/4',borderRadius:'50%',border:`2px dashed ${faceStatus==='bad'?'#ef4444':'#f59e0b'}`,animation:faceStatus==='bad'?'faceRingBad 1.4s ease-in-out infinite':'faceRingWarn 1.6s ease-in-out infinite'}}/>
                <div style={{background:'rgba(15,23,42,.78)',color:'#fff',fontSize:11,fontWeight:700,padding:'3px 8px',borderRadius:6,textAlign:'center',lineHeight:1.3}}>
                  <i className={`fas ${identityUnderReview?'fa-user-shield':faceIssue==='multiple'?'fa-user-group':faceStatus==='bad'?'fa-user-slash':'fa-eye-slash'}`} style={{marginRight:4}}/>
                  {identityUnderReview ? 'Vérification en cours — continuez de composer' : faceIssue==='multiple' ? 'Éloignez toute autre personne' : faceStatus==='bad' ? 'Recentrez votre visage ici' : 'Repositionnez-vous dans le cadre'}
                </div>
              </div>
            )}
            <div style={{position:'absolute',top:6,right:6,padding:'3px 7px',background:identityUnderReview?'rgba(217,119,6,.92)':faceBadge==='ok'?'rgba(16,185,129,.9)':faceBadge==='warn'?'rgba(245,158,11,.9)':faceBadge==='bad'?'rgba(239,68,68,.9)':'rgba(0,0,0,.7)',backdropFilter:'blur(4px)',borderRadius:4,color:'white',fontSize:11,fontWeight:600,display:'flex',alignItems:'center',gap:4,animation:faceBadge==='bad'?'faceRingBad 1.4s ease-in-out infinite':faceBadge==='warn'?'faceRingWarn 1.6s ease-in-out infinite':'none'}}>
              {identityUnderReview&&<><i className="fas fa-user-shield"/>Identité en vérification</>}
              {!identityUnderReview&&faceBadge==='init'&&<><i className="fas fa-sync fa-spin"/>Init…</>}
              {!identityUnderReview&&faceBadge==='ok'&&<><i className="fas fa-user-check"/>Visage OK</>}
              {!identityUnderReview&&faceBadge==='warn'&&faceIssue==='multiple'&&<><i className="fas fa-user-group"/>Plusieurs visages…</>}
              {!identityUnderReview&&faceBadge==='warn'&&faceIssue!=='multiple'&&<><i className="fas fa-eye-slash"/>Repositionnez…</>}
              {!identityUnderReview&&faceBadge==='bad'&&faceIssue==='multiple'&&<><i className="fas fa-user-group"/>Plusieurs visages</>}
              {!identityUnderReview&&faceBadge==='bad'&&faceIssue!=='multiple'&&<><i className="fas fa-times"/>Visage absent</>}
              {!identityUnderReview&&faceBadge==='neutral'&&<><i className="fas fa-video"/>Caméra active</>}
              {!identityUnderReview&&faceStatus==='unavailable'&&<><i className="fas fa-triangle-exclamation"/>Vérification indisponible</>}
            </div>
          </div>
          {identityUnderReview && (
            <div style={{margin:'0 12px 8px',padding:'8px 10px',borderRadius:8,background:'#fef3c7',border:'1px solid #fde68a',color:'#92400e',fontSize:12.5,lineHeight:1.4,display:'flex',gap:8,alignItems:'flex-start'}}>
              <i className="fas fa-user-shield" style={{marginTop:1}}/>
              <span>Votre identité est en cours de vérification par un surveillant. Continuez de composer normalement — cela n&apos;interrompt pas votre examen.</span>
            </div>
          )}
          {/* Vidéo enseignant — toujours dans le DOM pour que le ref soit disponible */}
          <div style={{display:teacherActive?'block':'none',margin:'0 12px 8px',borderRadius:8,overflow:'hidden',background:'#000',border:'2px solid #f59e0b',position:'relative'}}>
            <div style={{position:'absolute',top:4,left:6,zIndex:10,fontSize:11,fontWeight:700,color:'#f59e0b',background:'rgba(0,0,0,.7)',padding:'2px 6px',borderRadius:4}}><i className="fas fa-chalkboard-teacher"/> Enseignant</div>
            <video ref={teacherVideoRef} autoPlay playsInline style={{width:'100%',display:'block',aspectRatio:'4/3',objectFit:'cover'}}/>
          </div>
          <audio ref={teacherAudioRef} autoPlay style={{display:'none'}}/>
          {/* Périphériques */}
          <div style={{padding:'8px 12px',borderBottom:'1px solid #e2e8f0'}}>
            {[{icon:'fa-video',label:'Caméra',on:camOn},{icon:'fa-microphone',label:'Micro',on:micOn},{icon:'fa-desktop',label:'Écran',on:screenOn}].map(d=>(
              <div key={d.label} style={{display:'flex',alignItems:'center',justifyContent:'space-between',padding:6,marginBottom:4,background:'#f8fafc',borderRadius:6}}>
                <div style={{display:'flex',alignItems:'center',gap:6}}>
                  <div style={{width:24,height:24,display:'flex',alignItems:'center',justifyContent:'center',background:d.on?'rgba(16,185,129,.1)':'white',border:`2px solid ${d.on?'#10b981':'#e2e8f0'}`,borderRadius:4,fontSize:13,color:d.on?'#10b981':'#94a3b8'}}><i className={`fas ${d.icon}`}/></div>
                  <span style={{fontSize:13,fontWeight:600,color:'#0f172a'}}>{d.label}</span>
                </div>
                <span style={{fontSize:11,padding:'2px 6px',borderRadius:10,fontWeight:600,background:d.on?'rgba(16,185,129,.1)':'rgba(100,116,139,.1)',color:d.on?'#10b981':'#64748b'}}>{d.on?'On':'Off'}</span>
              </div>
            ))}
          </div>
          {/* Le score de risque n'est volontairement pas affiché à l'étudiant (il se sentait pénalisé de le voir augmenter) ; il reste calculé et visible côté surveillant/enseignant. */}
          {/* Alertes */}
          <div style={{flex:1,overflowY:'auto',padding:'8px 12px'}}>
            <div style={{display:'flex',alignItems:'center',gap:6,marginBottom:8,fontSize:12,fontWeight:600,textTransform:'uppercase',letterSpacing:'.5px',color:'#64748b'}}><i className="fas fa-exclamation-triangle"/> Alertes système</div>
            {alerts.length===0?(
              <div style={{textAlign:'center',padding:'20px 12px',color:'#94a3b8'}}><i className="fas fa-shield-alt" style={{fontSize:26,opacity:.3,display:'block',marginBottom:6}}/><p style={{fontSize:12,margin:0}}>Aucune alerte</p></div>
            ):alerts.slice(0,10).map((a,i)=>(
              <div key={i} style={{background:a.type.startsWith('teacher')?'rgba(245,158,11,.07)':'rgba(239,68,68,.05)',borderLeft:`3px solid ${a.type.startsWith('teacher')?'#f59e0b':'#ef4444'}`,padding:'6px 8px',marginBottom:6,borderRadius:4,fontSize:12}}>
                <div style={{marginBottom:3,color:'#0f172a',fontWeight:500}}>{a.msg}</div>
                <div style={{color:'#64748b',fontSize:11}}>{a.at}</div>
              </div>
            ))}
          </div>
          {/* Assistance technique (application CEI Examen) : seuls les sites choisis par l'enseignant pour CET examen, dans une fenêtre de l'application */}
          {isCeiClient() && (exam?.client_allowed_sites?.length ?? 0) > 0 && (
            <div style={{padding:'8px 12px',borderTop:'1px solid #e2e8f0'}}>
              <div style={{display:'flex',alignItems:'center',gap:6,fontSize:12,fontWeight:600,textTransform:'uppercase',letterSpacing:'.5px',color:'#64748b',marginBottom:6}}>
                <i className="fas fa-life-ring"/> Assistance technique
              </div>
              <div style={{display:'flex',flexDirection:'column',gap:4}}>
                {(exam?.client_allowed_sites ?? []).map(url => {
                  const label = ASSIST_PRESETS.find(p => p.url.replace(/\/+$/,'') === url.replace(/\/+$/,''))?.label ?? (()=>{ try { return new URL(url).hostname } catch { return url } })()
                  return (
                    <button key={url} onClick={async()=>{ const r = await getCeiClient()?.openAssist?.(url); if (r && !r.ok) toastErr(r.message || "Impossible d'ouvrir l'assistance") }}
                      title="Ouvre le site d'assistance dans une fenêtre de l'application. L'ouverture est enregistrée."
                      style={{background:'rgba(37,99,235,.08)',color:'#1d4ed8',border:'1px solid rgba(37,99,235,.25)',borderRadius:6,padding:'6px 8px',cursor:'pointer',fontSize:13,fontWeight:600,display:'flex',alignItems:'center',gap:6,textAlign:'left'}}>
                      <i className="fas fa-headset"/> {label}
                    </button>
                  )
                })}
              </div>
            </div>
          )}
          {/* Contacter enseignant */}
          <div style={{padding:'8px 12px',borderTop:'1px solid #e2e8f0'}}>
            <div style={{display:'flex',alignItems:'center',gap:6,fontSize:12,fontWeight:600,textTransform:'uppercase',letterSpacing:'.5px',color:'#64748b',marginBottom:6}}>
              <i className="fas fa-comment-dots"/> Contacter l&apos;enseignant
            </div>
            <textarea value={msgText} onChange={e=>setMsgText(e.target.value)} placeholder="Question ou réclamation…"
              rows={2}
              style={{width:'100%',background:'white',border:'1px solid #e2e8f0',borderRadius:6,padding:'6px 8px',fontSize:13,color:'#0f172a',resize:'none',marginBottom:6,boxSizing:'border-box'}}/>
            <div style={{display:'flex',gap:4}}>
              <button onClick={()=>{
                if(!attemptRef.current) return
                const id=Date.now().toString(36)+Math.random().toString(36).slice(2,8)
                const raw='[DEMANDE_APPEL] Je souhaite poser une question verbalement au surveillant.'
                setMsgSent(p=>[...p,{id,text:'Demande d\'appel vocal envoyée',time:new Date().toLocaleTimeString('fr-FR'),raw}])
                postStudentMessage(raw,id).then(ok=>{ if(!ok) setMsgSent(p=>p.map(m=>m.id===id?{...m,failed:true}:m)) })
              }} title="Demander un appel vocal"
                style={{flex:1,background:'rgba(16,185,129,.15)',color:'#10b981',border:'1px solid rgba(16,185,129,.3)',borderRadius:6,padding:'6px',cursor:'pointer',fontSize:13,display:'flex',alignItems:'center',justifyContent:'center',gap:4,fontWeight:600}}>
                <i className="fas fa-phone"/> Appel
              </button>
              <button onClick={sendMsg} title="Envoyer un message texte"
                style={{flex:2,background:'#2563eb',color:'white',border:'none',borderRadius:6,padding:'6px 10px',cursor:'pointer',fontSize:13,display:'flex',alignItems:'center',justifyContent:'center',gap:4,fontWeight:600}}>
                <i className="fas fa-paper-plane"/> Envoyer
              </button>
            </div>
            {msgSent.length>0&&<div style={{maxHeight:72,overflowY:'auto',marginTop:6}}>
              {[...msgSent].reverse().slice(0,4).map((m)=>(
                <div key={m.id} style={{background:m.failed?'rgba(217,119,6,.08)':'rgba(37,99,235,.06)',border:`1px solid ${m.failed?'rgba(217,119,6,.35)':'rgba(37,99,235,.1)'}`,borderRadius:4,padding:'4px 7px',marginBottom:3,fontSize:12,color:m.failed?'#92400e':'#1e3a8a'}}>
                  <div style={{marginBottom:1}}>{m.text}</div>
                  {m.failed
                    ? <div style={{fontSize:11}}>Pas encore reçu — <button onClick={()=>resendMsg(m.id)} style={{background:'none',border:'none',padding:0,color:'#b45309',textDecoration:'underline',cursor:'pointer',fontSize:11,fontWeight:600}}>Renvoyer</button></div>
                    : <div style={{fontSize:11,color:'#94a3b8'}}>Envoyé à {m.time}</div>}
                </div>
              ))}
            </div>}
          </div>
        </div>

        {/* ═══ PANNEAU EXAMEN ═══ */}
        <div className="exam-main-content" style={{flex:1,background:'#f8fafc',overflowY:'auto',display:'flex',flexDirection:'column'}}>
          {/* Header — fixe en haut de la zone de contenu pendant le défilement
              des questions (position:sticky sur son conteneur scrollable
              .exam-main-content, pas la fenêtre entière). */}
          <div style={{position:'sticky',top:0,zIndex:50,background:'white',padding:'16px 24px',borderBottom:'1px solid #e2e8f0',display:'flex',alignItems:'center',justifyContent:'space-between',flexShrink:0,boxShadow:'0 2px 4px rgba(0,0,0,.04)'}}>
            <div>
              <h1 style={{fontSize:21.5,fontWeight:700,color:'#0f172a',margin:0}}>{exam.title}</h1>
              <p style={{fontSize:14.5,color:'#64748b',margin:'2px 0 0'}}>Durée : {exam.duration_minutes} min · Commencé à {attempt?.started_at?new Date(attempt.started_at).toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'}):'—'}</p>
            </div>
            <div style={{display:'flex',alignItems:'center',gap:12}}>
              {lastSaved&&<span style={{fontSize:13,color:'#10b981'}}><i className="fas fa-cloud-arrow-up" style={{marginRight:4}}/>Sauvegardé {lastSaved.toLocaleTimeString('fr-FR')}</span>}
              {exam.enable_scratchpad&&(
                <button onClick={()=>setShowScratchpad(s=>!s)} title="Brouillon (privé, non envoyé, non noté)"
                  style={{padding:'9px 14px',background:showScratchpad?'#1e293b':'#f1f5f9',color:showScratchpad?'white':'#334155',border:'none',borderRadius:8,fontWeight:600,fontSize:15.5,cursor:'pointer',display:'flex',alignItems:'center',gap:7}}>
                  <i className="fas fa-pen-to-square"/> Brouillon
                </button>
              )}
              {exam.enable_calculator&&(
                <button onClick={()=>setShowCalculator(s=>!s)} title="Calculatrice"
                  style={{padding:'9px 14px',background:showCalculator?'#1e293b':'#f1f5f9',color:showCalculator?'white':'#334155',border:'none',borderRadius:8,fontWeight:600,fontSize:15.5,cursor:'pointer',display:'flex',alignItems:'center',gap:7}}>
                  <i className="fas fa-calculator"/> Calculatrice
                </button>
              )}
              {/* Badge cliquable — l'ajout initial se fait avant l'accès à
                  l'examen (écran de vérification d'environnement), mais si
                  le téléphone se déconnecte PENDANT la composition (WiFi
                  coupé, appareil éteint…), l'étudiant doit pouvoir le
                  reconnecter sans quitter l'examen (retour utilisateur du
                  25/08, remplace le badge purement passif du 24/08). */}
              {exam.allow_secondary_camera&&(
                <button onClick={openPhoneCameraModal} title={phoneCamLinked?'Caméra secondaire connectée — cliquer pour revoir/reconnecter':'Caméra secondaire déconnectée — cliquer pour reconnecter'}
                  style={{padding:'9px 14px',background:phoneCamLinked?'#dcfce7':'#fef2f2',color:phoneCamLinked?'#15803d':'#dc2626',border:'none',borderRadius:8,fontWeight:600,fontSize:15.5,display:'flex',alignItems:'center',gap:7,cursor:'pointer'}}>
                  <i className={`fas ${phoneCamLinked?'fa-mobile-screen':'fa-triangle-exclamation'}`}/> {phoneCamLinked?'Connectée':'Déconnectée'}
                </button>
              )}
              <div style={{display:'flex',alignItems:'center',gap:8,padding:'8px 16px',background:timerColor,color:'white',borderRadius:8,fontSize:24,fontWeight:700,fontVariantNumeric:'tabular-nums'}}>
                <i className="fas fa-clock" style={{fontSize:19}}/> {fmtTimer(timeLeft)}
              </div>
              <button onClick={startBreak} disabled={pauseUsedRef.current||isPreview} title={pauseUsedRef.current?'Pause déjà utilisée pour cet examen':'Pause de 3 minutes (besoin physiologique) — la surveillance est suspendue et le temps est reporté'}
                style={{padding:'9px 14px',background:'#f1f5f9',color:pauseUsedRef.current?'#94a3b8':'#334155',border:'none',borderRadius:8,fontWeight:600,fontSize:15.5,cursor:pauseUsedRef.current?'not-allowed':'pointer',display:'flex',alignItems:'center',gap:7,opacity:pauseUsedRef.current?.6:1}}>
                <i className="fas fa-pause"/> Pause (3 min)
              </button>
            </div>
          </div>

          <div style={{flex:1,padding:24,maxWidth:900,width:'100%',margin:'0 auto'}}>
            {/* Consignes saisies par le professeur pour cet examen (s'il y en a) */}
            {exam.instructions && exam.instructions.trim() && (
              <div style={{background:'#eff6ff',border:'1px solid #bfdbfe',borderRadius:12,padding:'14px 18px',marginBottom:20}}>
                <div style={{fontWeight:700,color:'#1e3a8a',fontSize:15.5,marginBottom:6}}><i className="fas fa-chalkboard-teacher" style={{marginRight:8}}/>Consignes de l&apos;enseignant</div>
                <div style={{whiteSpace:'pre-wrap',fontSize:15.5,lineHeight:1.55,color:'#0f172a'}}>{exam.instructions.trim()}</div>
              </div>
            )}
            {/* Filet de sécurité : aucune question reconnue → l'étudiant voit au moins le sujet complet */}
            {structuredQs.length===0&&!hasParsed&&(()=>{
              const raw=exam.subject_content?(typeof exam.subject_content==='object'?exam.subject_content.content:(exam.subject_content as string)):''
              return raw&&raw.trim()?(
                <div style={{background:'white',borderRadius:12,border:'1px solid #dbe7f7',padding:24,marginBottom:24}}>
                  <h2 style={{margin:'0 0 12px',fontSize:19,fontWeight:700,color:'#1e3a8a'}}><i className="fas fa-file-lines" style={{marginRight:8,color:'#2563eb'}}/> Sujet</h2>
                  <div style={{whiteSpace:'pre-wrap',fontSize:16,lineHeight:1.6,color:'#0f172a'}}>{raw}</div>
                </div>
              ):null
            })()}
            {/* Zone réponses */}
            <div style={{background:'white',borderRadius:12,border:'1px solid #e2e8f0',padding:24,marginBottom:24}}>
              <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:16}}>
                <h2 style={{margin:0,fontSize:19,fontWeight:700,display:'flex',alignItems:'center',gap:8}}><i className="fas fa-pen" style={{color:'#10b981'}}/> Vos Réponses</h2>
                <span style={{fontSize:14.5,color:'#64748b'}}>Sauvegarde automatique</span>
              </div>

              {/* CAS 1 — Questions structurées */}
              {structuredQs.length>0&&(()=>{
                const p1=structuredQs.filter(q=>q.question_type==='qcm'||q.question_type==='vf')
                const p2=structuredQs.filter(q=>q.question_type!=='qcm'&&q.question_type!=='vf')
                return(<>
                  <ProgBar answered={structAnswered} total={structuredQs.length}/>
                  {p1.length>0&&<SecHead icon="fa-check-square" color="#3b82f6" bg="#eff6ff" tc="#1e40af" title={p2.length>0?"Partie 1 — Questions à correction automatique":"Questions à correction automatique"} sub={`${p1.length} question${p1.length>1?'s':''} • Cochez la bonne réponse`}/>}
                  {p1.map((q,i)=><SQ rich={!!exam?.enable_rich_answers} allowPaste={!!exam?.enable_copy_paste} key={q.id} q={q} idx={i} answers={answers} setAnswers={setAnswers}/>)}
                  {p2.length>0&&<SecHead icon="fa-pen-alt" color="#10b981" bg="#ecfdf5" tc="#065f46" title={p1.length>0?"Partie 2 — Questions à réponses courtes / développées":"Questions à réponses courtes / développées"} sub={`${p2.length} question${p2.length>1?'s':''} • Rédigez vos réponses`}/>}
                  {p2.map((q,i)=><SQ rich={!!exam?.enable_rich_answers} allowPaste={!!exam?.enable_copy_paste} key={q.id} q={q} idx={i} answers={answers} setAnswers={setAnswers}/>)}
                </>)
              })()}

              {/* CAS 2 — Blocs parsés, paginés façon Moodle (N questions/page, configuré par le professeur) */}
              {structuredQs.length===0&&hasParsed&&(()=>{
                const saveNow=()=>{if(attemptRef.current)doAutoSave(attemptRef.current)}
                return(<>
                  <ProgBar answered={parsedAnswered} total={parsedTotal}/>
                  {/* Partie 1 QCM/VF — pagination par groupes. Masquée définitivement une
                      fois la partie 2 débloquée : un étudiant ne doit plus pouvoir revoir
                      ni modifier ses réponses QCM (risque de partage entre étudiants). */}
                  {p1Blocks.length>0&&!showPart2&&(
                    <div>
                      <SecHead icon="fa-check-square" color="#3b82f6" bg="#eff6ff" tc="#1e40af" title={p2Blocks.length>0?"Partie 1 — Questions à correction automatique":"Questions à correction automatique"} sub={`${p1Blocks.length} question${p1Blocks.length>1?'s':''}${totalUnits(p1Blocks)!==p1Blocks.length?` (${totalUnits(p1Blocks)} réponses à donner)`:''}${isFinite(perPage)?` • ${perPage} par page`:''}`}/>
                      {pageTimeLeft!==null&&(
                        <div style={{display:'flex',alignItems:'center',gap:8,background:pageTimeLeft<=10?'#fef2f2':'#fffbeb',border:`1px solid ${pageTimeLeft<=10?'#fca5a5':'#fde68a'}`,borderRadius:8,padding:'8px 14px',marginBottom:12,fontSize:15.5,fontWeight:700,color:pageTimeLeft<=10?'#b91c1c':'#92400e'}}>
                          <i className="fas fa-hourglass-half" style={{animation:pageTimeLeft<=10?'pulse 1s infinite':'none'}}/>
                          Passage automatique à la page suivante dans {fmtTimer(pageTimeLeft)}
                        </div>
                      )}
                      {p1Pages.length>1&&(
                        <div style={{background:'#1e293b',borderRadius:12,padding:'12px 16px',marginBottom:16}}>
                          <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:10}}>
                            <button onClick={()=>{setQcmIdx(i=>Math.max(0,i-1));saveNow()}} disabled={qcmIdx===0}
                              style={{background:'rgba(255,255,255,.1)',border:'none',color:'#fff',borderRadius:8,padding:'8px 16px',cursor:qcmIdx===0?'not-allowed':'pointer',fontSize:15.5,fontWeight:600,opacity:qcmIdx===0?.4:1}}>
                              <i className="fas fa-chevron-left"/> Préc.
                            </button>
                            <span style={{flex:1,textAlign:'center',fontSize:17,fontWeight:700,color:'#f1f5f9'}}>Page {qcmIdx+1} / {p1Pages.length}</span>
                            {qcmIdx<p1Pages.length-1?(
                              <button onClick={()=>{setQcmIdx(i=>i+1);saveNow()}} style={{background:'#3b82f6',border:'none',color:'#fff',borderRadius:8,padding:'8px 16px',cursor:'pointer',fontSize:15.5,fontWeight:600}}>
                                Suiv. <i className="fas fa-chevron-right"/>
                              </button>
                            ):(
                              <button onClick={confirmAndLockQcm} disabled={p2Blocks.length===0}
                                style={{background:p2Blocks.length?'#10b981':'#475569',border:'none',color:'#fff',borderRadius:8,padding:'8px 16px',cursor:p2Blocks.length?'pointer':'default',fontSize:15.5,fontWeight:600}}>
                                {p2Blocks.length?<><i className="fas fa-arrow-right"/> Terminer QCM</>:<><i className="fas fa-check"/> Fin</>}
                              </button>
                            )}
                          </div>
                          {/* Pastilles — une par question, clic saute à sa page */}
                          <div style={{display:'flex',gap:6,flexWrap:'wrap',justifyContent:'center'}}>
                            {p1Blocks.map((b,i)=>{
                              const ok=answeredAny(b, answers)
                              const pageOf=Math.floor(i/(isFinite(perPage)?perPage:p1Blocks.length))
                              const cur=pageOf===qcmIdx
                              return <span key={i} onClick={()=>{setQcmIdx(pageOf);saveNow()}} title={`Q${i+1} (page ${pageOf+1})`}
                                style={{width:24,height:24,borderRadius:'50%',background:cur?'#3b82f6':ok?'#10b981':'rgba(255,255,255,.15)',display:'inline-flex',alignItems:'center',justifyContent:'center',fontSize:13,fontWeight:700,color:'#fff',cursor:'pointer',border:cur?'2px solid #60a5fa':'1.5px solid rgba(255,255,255,.3)',flexShrink:0}}>
                                {i+1}
                              </span>
                            })}
                          </div>
                        </div>
                      )}
                      {(p1Pages[qcmIdx]??p1Blocks).map((b,i,arr)=><PQC rich={!!exam?.enable_rich_answers} allowPaste={!!exam?.enable_copy_paste} key={i} prev={arr[i-1]} onEdit={isPreview&&exam?.subject_edit?.subject_id?((n,c)=>setSubjectEditor({num:n,ctx:c})):undefined} block={b} answers={answers} setAnswers={setAnswers} onAnswer={checkAutoAdvance} attemptId={attemptRef.current} mediaMap={mediaMap} blockDownload={!exam.enable_file_download}/>)}
                      {p1Pages.length<=1&&p2Blocks.length>0&&(
                        <button onClick={confirmAndLockQcm} style={{marginTop:8,background:'#10b981',border:'none',color:'#fff',borderRadius:8,padding:'10px 18px',cursor:'pointer',fontSize:15.5,fontWeight:600}}>
                          <i className="fas fa-arrow-right"/> Passer aux questions ouvertes
                        </button>
                      )}
                    </div>
                  )}
                  {/* Partie 2 — questions ouvertes, pagination par groupes */}
                  {p2Blocks.length>0&&(p1Blocks.length===0||showPart2)&&(
                    <div>
                      <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:14,padding:'12px 16px',background:'#ecfdf5',borderRadius:10,borderLeft:'4px solid #10b981'}}>
                        <i className="fas fa-pen-alt" style={{color:'#10b981',fontSize:22}}/>
                        <div style={{flex:1}}>
                          <div style={{fontWeight:700,fontSize:17,color:'#065f46'}}>{p1Blocks.length>0?'Partie 2 — ':''}Questions à réponses courtes / développées</div>
                          <div style={{fontSize:14.5,color:'#10b981'}}>{p2Blocks.length} question{p2Blocks.length>1?'s':''}{totalUnits(p2Blocks)!==p2Blocks.length?` (${totalUnits(p2Blocks)} réponses à donner)`:''}{isFinite(perPage)?` • ${perPage} par page`:''} • Rédigez vos réponses dans les zones ci-dessous</div>
                          {p1Blocks.length>0&&<div style={{fontSize:13,color:'#059669',marginTop:4}}><i className="fas fa-lock" style={{marginRight:4}}/>Partie QCM terminée — retour impossible</div>}
                        </div>
                      </div>
                      {(p2Pages[p2PageIdx]??p2Items).map((b,i,arr)=>{
                        if(b.type==='description') return <div key={i} style={{margin:'6px 0 16px',padding:'18px 22px',background:'#fffbeb',border:'1.5px solid #fde68a',borderRadius:14,color:'#1e293b'}}>
                          {b.title&&<div style={{fontWeight:800,fontSize:18,color:'#92400e',marginBottom:8}}><i className="fas fa-file-alt" style={{marginRight:8}}/>{b.title}</div>}
                          {(b.text??'').split(/\n+/).filter(l=>l.trim()).map((l,li)=><p key={li} style={{margin:li?'8px 0 0':0,fontSize:17,lineHeight:1.65}}>{l}</p>)}
                        </div>
                        if(b.type==='section') return <div key={i} style={{margin:'18px 0 10px',padding:'10px 16px',background:'#f1f5f9',borderRadius:8,fontWeight:700,fontSize:17,color:'#334155',borderLeft:'4px solid #94a3b8'}}><i className="fas fa-layer-group" style={{color:'#64748b',marginRight:8}}/>{b.title}</div>
                        return <PQC rich={!!exam?.enable_rich_answers} allowPaste={!!exam?.enable_copy_paste} key={i} prev={arr[i-1]} onEdit={isPreview&&exam?.subject_edit?.subject_id?((n,c)=>setSubjectEditor({num:n,ctx:c})):undefined} block={b} answers={answers} setAnswers={setAnswers} attemptId={attemptRef.current} mediaMap={mediaMap} blockDownload={!exam.enable_file_download}/>
                      })}
                      {p2Pages.length>1&&(
                        <div style={{display:'flex',alignItems:'center',gap:10,marginTop:16}}>
                          <button onClick={()=>{setP2PageIdx(i=>Math.max(0,i-1));saveNow()}} disabled={p2PageIdx===0}
                            style={{background:'#f1f5f9',border:'1.5px solid #e2e8f0',color:'#334155',borderRadius:8,padding:'8px 16px',cursor:p2PageIdx===0?'not-allowed':'pointer',fontSize:15.5,fontWeight:600,opacity:p2PageIdx===0?.5:1}}>
                            <i className="fas fa-chevron-left"/> Préc.
                          </button>
                          <span style={{flex:1,textAlign:'center',fontSize:17,fontWeight:700,color:'#334155'}}>Page {p2PageIdx+1} / {p2Pages.length}</span>
                          <button onClick={()=>{setP2PageIdx(i=>Math.min(p2Pages.length-1,i+1));saveNow()}} disabled={p2PageIdx>=p2Pages.length-1}
                            style={{background:'#10b981',border:'none',color:'#fff',borderRadius:8,padding:'8px 16px',cursor:p2PageIdx>=p2Pages.length-1?'not-allowed':'pointer',fontSize:15.5,fontWeight:600,opacity:p2PageIdx>=p2Pages.length-1?.5:1}}>
                            Suiv. <i className="fas fa-chevron-right"/>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </>)
              })()}

              {/* CAS 3 — Fallback textarea */}
              {structuredQs.length===0&&!hasParsed&&exam?.enable_rich_answers&&(
                <RichAnswer value={richValue(answers,'answer')} onChange={richSetter(setAnswers,'answer')} allowPaste={!!exam?.enable_copy_paste} minHeight={300}
                  placeholder="Rédigez vos réponses ici en indiquant le numéro de chaque question…" borderColor="#e2e8f0" ariaLabel="Vos réponses"/>
              )}
              {structuredQs.length===0&&!hasParsed&&!exam?.enable_rich_answers&&(
                <textarea value={answers['answer']??''} onChange={e=>setAnswers({answer:e.target.value})}
                  placeholder="Rédigez vos réponses ici en indiquant le numéro de chaque question…"
                  style={{width:'100%',minHeight:300,padding:16,border:'2px solid #e2e8f0',borderRadius:8,fontSize:17,lineHeight:1.6,resize:'vertical',fontFamily:'inherit',color:'#0f172a',outline:'none',boxSizing:'border-box'}}/>
              )}
            </div>
          </div>

          <div style={{padding:'20px 24px',background:'white',borderTop:'1px solid #e2e8f0',display:'flex',justifyContent:'flex-end',gap:12,flexShrink:0}}>
            <button onClick={()=>{const aId=attemptRef.current;if(aId)doAutoSave(aId)}}
              style={{padding:'10px 20px',background:'#f1f5f9',color:'#475569',border:'none',borderRadius:8,fontWeight:600,fontSize:17,cursor:'pointer',display:'flex',alignItems:'center',gap:7}}>
              <i className="fas fa-save"/> Sauvegarder brouillon
            </button>
            <button onClick={()=>setShowReview(true)} disabled={submitting}
              style={{padding:'10px 24px',background:'#10b981',color:'white',border:'none',borderRadius:8,fontWeight:700,fontSize:17,cursor:submitting?'not-allowed':'pointer',display:'flex',alignItems:'center',gap:7}}>
              <i className="fas fa-paper-plane"/> Soumettre l&apos;examen
            </button>
          </div>
        </div>

        {/* Overlay surveillant — toujours dans le DOM pour que le ref soit disponible */}
        <div style={{display:proctorActive?'block':'none',position:'fixed',bottom:24,left:296,zIndex:9000,background:'rgba(10,16,32,.92)',border:'2px solid #3b82f6',borderRadius:12,overflow:'hidden',width:220,boxShadow:'0 8px 32px rgba(0,0,0,.6)'}}>
          <video ref={proctorVideoRef} autoPlay playsInline style={{width:'100%',display:'block',maxHeight:124,objectFit:'cover',background:'#0a1020'}}/>
          <audio ref={proctorAudioRef} autoPlay style={{display:'none'}}/>
          <div style={{padding:'6px 10px',display:'flex',alignItems:'center',gap:6,background:'rgba(37,99,235,.25)'}}>
            <span style={{display:'inline-block',width:7,height:7,background:'#ef4444',borderRadius:'50%',animation:'pulse 1s infinite'}}/>
            <span style={{color:'#bfdbfe',fontSize:14.5,fontWeight:600}}><i className="fas fa-user-shield" style={{marginRight:4}}/>Votre surveillant</span>
            <button onClick={()=>setProctorActive(false)} style={{marginLeft:'auto',background:'none',border:'none',color:'rgba(255,255,255,.5)',fontSize:17,cursor:'pointer'}}><i className="fas fa-times"/></button>
          </div>
        </div>

        {/* Calculatrice intégrée (Retour DFIP — évite la calculatrice physique/téléphone) */}
        {exam.enable_calculator&&showCalculator&&<Calculator onClose={()=>setShowCalculator(false)}/>}
        {exam.enable_scratchpad&&showScratchpad&&<Scratchpad attemptId={attempt?.id??null} onClose={()=>setShowScratchpad(false)}/>}

        {stuckForbidden.length>0 && !FORBIDDEN_BLOCKS_EXAM && (
          <div role="status" style={{position:'fixed',top:0,left:0,right:0,zIndex:9300,background:'#b45309',color:'#fff',padding:'8px 16px',fontSize:14.5,display:'flex',alignItems:'center',gap:10,flexWrap:'wrap'}}>
            <i className="fas fa-ban"/><span><b>Logiciel interdit actif : {stuckForbidden.map(prettyForbidden).join(', ')}.</b> Fermez-le (icône près de l&apos;horloge, ou Gestionnaire des tâches). Le surveillant en est informé.</span>
            <button onClick={stopForbiddenApps} disabled={stoppingForbidden} style={{marginLeft:'auto',padding:'4px 12px',border:'1px solid #fff',borderRadius:6,background:'transparent',color:'#fff',fontWeight:700,cursor:stoppingForbidden?'wait':'pointer'}}>{stoppingForbidden?'Arrêt…':'Arrêter (autorisation Windows)'}</button>
          </div>
        )}
        {stuckForbidden.length>0 && FORBIDDEN_BLOCKS_EXAM && (
          <div role="alertdialog" aria-live="assertive" style={{position:'fixed',inset:0,zIndex:9550,background:'rgba(15,23,42,.97)',display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>
            <div style={{maxWidth:480,width:'100%',background:'#1e293b',border:'1px solid #b91c1c',borderRadius:14,padding:'28px 26px',textAlign:'center',color:'#e2e8f0'}}>
              <div style={{fontSize:40,color:'#ef4444',marginBottom:10}}><i className="fas fa-ban"/></div>
              <h2 style={{margin:'0 0 10px',fontSize:21,fontWeight:700,color:'white'}}>Logiciel interdit actif</h2>
              <p style={{margin:'0 0 10px',fontSize:15.5,lineHeight:1.55}}>{stuckForbidden.map(prettyForbidden).join(', ')} {stuckForbidden.length>1?'sont ouverts':'est ouvert'} et l&apos;application n&apos;a pas pu {stuckForbidden.length>1?'les':'le'} arrêter. Votre copie est masquée tant {stuckForbidden.length>1?'qu\'ils restent':'qu\'il reste'} actif{stuckForbidden.length>1?'s':''}. <strong>Vos réponses sont conservées</strong> ; le temps continue de s&apos;écouler, et le surveillant est informé.</p>
              <button onClick={stopForbiddenApps} disabled={stoppingForbidden} style={{width:'100%',padding:13,background:'#b91c1c',color:'white',border:'none',borderRadius:10,fontSize:16,fontWeight:700,cursor:stoppingForbidden?'wait':'pointer'}}>
                {stoppingForbidden?<><i className="fas fa-spinner fa-spin" style={{marginRight:8}}/>Arrêt en cours…</>:<><i className="fas fa-power-off" style={{marginRight:8}}/>Arrêter {stuckForbidden.length>1?'ces logiciels':'ce logiciel'} (autoriser Windows)</>}
              </button>
              {forbiddenTried&&!stoppingForbidden&&<p style={{margin:'12px 0 0',fontSize:13.5,lineHeight:1.5,color:'#94a3b8'}}>Répondez « Oui » à la fenêtre de Windows. Sinon : icône près de l&apos;horloge → Quitter, ou Gestionnaire des tâches → Services → Arrêter.</p>}
            </div>
          </div>
        )}
        {phoneCamMissing && exam?.allow_secondary_camera && !phoneCamWaived && !phoneCamLinked && (
          <div role="alertdialog" aria-live="assertive" style={{position:'fixed',inset:0,zIndex:9500,background:'rgba(15,23,42,.97)',display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>
            <div style={{maxWidth:460,width:'100%',background:'#1e293b',border:'1px solid #475569',borderRadius:14,padding:'28px 26px',textAlign:'center',color:'#e2e8f0'}}>
              <div style={{fontSize:40,color:'#f59e0b',marginBottom:10}}><i className="fas fa-mobile-screen"/></div>
              <h2 style={{margin:'0 0 10px',fontSize:21,fontWeight:700,color:'white'}}>Caméra secondaire déconnectée</h2>
              <p style={{margin:'0 0 8px',fontSize:15.5,lineHeight:1.55}}>Cet examen exige la caméra secondaire. Votre copie est masquée tant qu&apos;elle n&apos;est pas reconnectée. <strong>Vos réponses sont conservées</strong> ; le temps continue de s&apos;écouler.</p>
              <p style={{margin:'0 0 18px',fontSize:14.5,lineHeight:1.5,color:'#94a3b8'}}>Téléphone en panne ou batterie vide ? Prévenez le surveillant : il peut vous dispenser de la caméra secondaire.</p>
              <button onClick={openPhoneCameraModal} style={{width:'100%',padding:13,background:'#2563eb',color:'white',border:'none',borderRadius:10,fontSize:16,fontWeight:700,cursor:'pointer'}}>
                <i className="fas fa-qrcode" style={{marginRight:8}}/>Reconnecter la caméra secondaire
              </button>
            </div>
          </div>
        )}
        {/* Couplage caméra secondaire (smartphone, angle latéral) */}
        <PhoneCameraModal show={showPhoneCamModal} busy={phoneCamBusy} connected={phoneCamModalConnected}
          code={phoneCamCode} url={phoneCamUrl} qr={phoneCamQr} onClose={closePhoneCameraModal}/>
        <ExitCodePanel prefilled={exitPrefilled} canQuit={exitCanQuit} onQuit={quitApplication} quitMsg={exitQuitMsg} quitBusy={exitQuitBusy} code={exitCode} open={exitCodeOpen} onOpen={()=>setExitCodeOpen(true)} onClose={()=>setExitCodeOpen(false)}/>

        {/* Modal appel privé entrant */}
        {showPrivateCallModal&&(
          <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,.6)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:9999}}>
            <div style={{background:'white',borderRadius:12,overflow:'hidden',maxWidth:400,width:'92%',boxShadow:'0 20px 40px rgba(0,0,0,.3)',borderTop:'4px solid #3b82f6'}}>
              <div style={{padding:'24px 28px',textAlign:'center'}}>
                <div style={{width:56,height:56,margin:'0 auto 14px',background:'rgba(37,99,235,.12)',borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',fontSize:26.5,color:'#3b82f6'}}>
                  <i className="fas fa-phone"/>
                </div>
                <h3 style={{fontSize:20.5,fontWeight:700,marginBottom:8,color:'#1e40af'}}>Appel du Surveillant</h3>
                <p style={{fontSize:15.5,color:'#475569',marginBottom:20,lineHeight:1.5}}>Le surveillant souhaite vous parler en privé.<br/>Votre micro sera activé automatiquement.</p>
                <div style={{display:'flex',gap:10,justifyContent:'center'}}>
                  <button onClick={acceptPrivateCall}
                    style={{padding:'9px 20px',background:'#10b981',color:'white',border:'none',borderRadius:8,fontWeight:700,cursor:'pointer',fontSize:15.5,display:'flex',alignItems:'center',gap:6}}>
                    <i className="fas fa-phone"/> Accepter
                  </button>
                  <button onClick={()=>setShowPrivateCallModal(false)}
                    style={{padding:'9px 20px',background:'#ef4444',color:'white',border:'none',borderRadius:8,fontWeight:700,cursor:'pointer',fontSize:15.5,display:'flex',alignItems:'center',gap:6}}>
                    <i className="fas fa-phone-slash"/> Refuser
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Relecture des réponses — passage obligatoire avant la soumission
            finale (déclenchée uniquement par le clic sur "Soumettre", jamais
            accessible autrement) : lecture seule (setAnswers no-op) pour ne
            pas permettre de modification accidentelle pendant la relecture —
            "Modifier mes réponses" ramène explicitement à l'examen pour ça. */}
        {showReview&&(
          <div style={{position:'fixed',inset:0,background:'rgba(15,23,42,.7)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:9999,padding:16}}>
            <div style={{background:'white',borderRadius:12,overflow:'hidden',maxWidth:760,width:'100%',maxHeight:'88vh',display:'flex',flexDirection:'column',boxShadow:'0 20px 40px rgba(0,0,0,.3)'}}>
              <div style={{padding:'18px 26px',borderBottom:'1px solid #e2e8f0',flexShrink:0}}>
                <h3 style={{fontSize:19,fontWeight:700,margin:'0 0 4px',color:'#0f172a',display:'flex',alignItems:'center',gap:8}}>
                  <i className="fas fa-list-check" style={{color:'#10b981'}}/> Relisez vos réponses avant de soumettre
                </h3>
                <p style={{fontSize:15,color:'#64748b',margin:0}}>
                  {structuredQs.length>0
                    ? `${structAnswered} / ${structuredQs.length} question(s) répondue(s)`
                    : `${parsedAnswered} / ${parsedTotal} réponse(s) donnée(s)`}
                  {' '}— vérifiez qu&apos;aucune réponse n&apos;a été oubliée avant de confirmer.
                </p>
              </div>
              <div style={{overflowY:'auto',flex:1,padding:'20px 26px',background:'#f8fafc'}}>
                {structuredQs.length>0 ? (
                  structuredQs.map((q,i)=><SQ review key={q.id} q={q} idx={i} answers={answers} setAnswers={()=>{}}/>)
                ) : hasParsed ? (
                  allQBlocks.map((b,i,arr)=><PQC review key={i} prev={arr[i-1]} block={b} answers={answers} setAnswers={()=>{}} mediaMap={mediaMap} blockDownload={!exam.enable_file_download}/>)
                ) : (
                  <p style={{color:'#94a3b8',fontSize:15.5}}>Aucune question détectée.</p>
                )}
              </div>
              <div style={{padding:'16px 26px',borderTop:'1px solid #e2e8f0',display:'flex',justifyContent:'flex-end',gap:10,flexShrink:0}}>
                <button onClick={()=>setShowReview(false)}
                  style={{padding:'10px 20px',background:'#f1f5f9',color:'#475569',border:'none',borderRadius:8,fontWeight:600,fontSize:17,cursor:'pointer',display:'flex',alignItems:'center',gap:7}}>
                  <i className="fas fa-pen"/> Modifier mes réponses
                </button>
                <button onClick={()=>{setShowReview(false);handleSubmit(false)}} disabled={submitting}
                  style={{padding:'10px 24px',background:'#10b981',color:'white',border:'none',borderRadius:8,fontWeight:700,fontSize:17,cursor:submitting?'not-allowed':'pointer',display:'flex',alignItems:'center',gap:7}}>
                  {submitting?<><i className="fas fa-spinner fa-spin"/>Soumission…</>:<><i className="fas fa-check"/>Confirmer et soumettre</>}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Panel appel privé — toujours dans le DOM pour que les refs soient disponibles */}
        <div style={{display:privateCallActive?'block':'none',position:'fixed',left:296,bottom:12,zIndex:9500,background:'#0f172a',border:'2px solid #3b82f6',borderRadius:8,overflow:'hidden',width:230,boxShadow:'0 8px 32px rgba(0,0,0,.6)'}}>
          <div style={{background:'#3b82f6',padding:'6px 10px',display:'flex',alignItems:'center',gap:8}}>
            <i className="fas fa-phone" style={{color:'white',fontSize:12}}/>
            <span style={{color:'white',fontSize:13,fontWeight:700}}>Appel privé avec le surveillant</span>
            <button onClick={()=>leavePrivateCall()} style={{marginLeft:'auto',background:'rgba(239,68,68,.85)',color:'white',border:'none',borderRadius:4,padding:'3px 8px',cursor:'pointer',fontSize:12,fontWeight:700}}>
              <i className="fas fa-phone-slash"/> Terminer
            </button>
          </div>
          <video ref={privateTeacherVidRef} autoPlay playsInline
            style={{width:'100%',display:'block',aspectRatio:'4/3',objectFit:'cover',background:'#000'}}/>
          <audio ref={privateTeacherAudRef} autoPlay style={{display:'none'}}/>
          <div style={{padding:'6px 10px',display:'flex',alignItems:'center',gap:6,background:'#1e293b'}}>
            <button onClick={togglePrivateMic}
              style={{background:privateMicOn?'rgba(16,185,129,.5)':'rgba(100,116,139,.2)',color:privateMicOn?'#a7f3d0':'#64748b',border:`1px solid ${privateMicOn?'rgba(16,185,129,.5)':'rgba(100,116,139,.3)'}`,borderRadius:4,padding:'4px 10px',cursor:'pointer',fontSize:12,fontWeight:600}}>
              <i className={`fas fa-microphone${privateMicOn?'':'-slash'}`}/> {privateMicOn?'Micro':'Micro coupé'}
            </button>
          </div>
        </div>

        {/* Modals */}
        {showWarnModal&&<Modal border="#f59e0b" icon="fa-chalkboard-teacher" iconBg="rgba(245,158,11,.1)" iconColor="#f59e0b" title="Avertissement" titleColor="#92400e" msg={warnText} msgColor="#78350f" bold onClose={()=>setShowWarnModal(false)}/>}
        {showMsgModal&&<Modal border="#2563eb" icon="fa-chalkboard-teacher" iconBg="rgba(37,99,235,.12)" iconColor="#2563eb" title="Message de l'Enseignant" titleColor="#1e40af" msg={msgModalText} onClose={()=>setShowMsgModal(false)}/>}
        {showBanModal&&(
          <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,.7)',backdropFilter:'blur(6px)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:9999}}>
            <div style={{background:'white',padding:32,borderRadius:16,maxWidth:440,width:'90%',textAlign:'center',boxShadow:'0 20px 40px rgba(0,0,0,.3)'}}>
              <div style={{width:64,height:64,margin:'0 auto 20px',background:'rgba(239,68,68,.1)',borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',fontSize:35,color:'#ef4444'}}><i className="fas fa-ban"/></div>
              <h2 style={{fontSize:24,fontWeight:700,marginBottom:12}}>Session terminée</h2>
              <p style={{fontSize:17,color:'#475569',marginBottom:24,lineHeight:1.5}}>Vous avez été exclu de cet examen.<br/><strong>Votre tentative sera notée 0.</strong></p>
              <button onClick={()=>router.push('/dashboard/student')} style={{padding:'10px 28px',background:'#ef4444',color:'white',border:'none',borderRadius:8,fontWeight:700,cursor:'pointer',fontSize:17}}>
                <i className="fas fa-arrow-left" style={{marginRight:6}}/>Retourner à l&apos;application
              </button>
            </div>
          </div>
        )}
      </div>
    )
  }
  return null
}

/* ── Composants partagés ──────────────────────────────────────────────────── */
function ProgBar({answered,total}:{answered:number;total:number}) {
  return(
    <div style={{marginBottom:20}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:6}}>
        <span style={{fontSize:14.5,color:'#64748b',fontWeight:600}}><i className="fas fa-tasks"/> Progression globale</span>
        <span style={{fontSize:14.5,color:'#2563eb',fontWeight:700}}>{answered} / {total} répondu(es)</span>
      </div>
      <div style={{height:7,background:'#e2e8f0',borderRadius:99,overflow:'hidden'}}>
        <div style={{height:'100%',width:`${total?Math.round(answered/total*100):0}%`,background:'#2563eb',borderRadius:99,transition:'width .3s'}}/>
      </div>
    </div>
  )
}

function SecHead({icon,color,bg,tc,title,sub}:{icon:string;color:string;bg:string;tc:string;title:string;sub:string}) {
  return(
    <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:14,padding:'12px 16px',background:bg,borderRadius:10,borderLeft:`4px solid ${color}`}}>
      <i className={`fas ${icon}`} style={{color,fontSize:22}}/>
      <div><div style={{fontWeight:700,fontSize:17,color:tc}}>{title}</div><div style={{fontSize:14.5,color}}>{sub}</div></div>
    </div>
  )
}

// Extrait en composant réutilisable (pas dupliqué) — le bouton qui l'ouvre
// existe dans DEUX écrans à des phases différentes (vérification
// d'environnement, puis en cours d'examen pour reconnecter) qui sont chacun
// des `return` distincts du composant principal. Avant cette extraction, la
// modale vivait UNIQUEMENT dans le JSX de la phase 'exam' — cliquer sur le
// bouton depuis la phase 'env_scan' déclenchait bien l'appel API (état
// showPhoneCamModal mis à jour, code généré) mais aucune modale n'apparaissait
// jamais, ce `return` n'étant simplement jamais atteint depuis cette phase-là
// (retour utilisateur du 24/08 : "je clique mais cela ne fonctionne pas" —
// reproduit et confirmé en réel avant ce correctif, aucune erreur JS,
// juste un rendu qui n'était jamais exécuté).
function PhoneCameraModal({show,busy,connected,code,url,qr,onClose}:{show:boolean;busy:boolean;connected:boolean;code:string|null;url:string|null;qr:string|null;onClose:()=>void}) {
  if (!show) return null
  return (
    <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,.6)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:9999}}>
      <div style={{background:'white',borderRadius:12,overflow:'hidden',maxWidth:400,width:'92%',boxShadow:'0 20px 40px rgba(0,0,0,.3)'}}>
        <div style={{padding:'24px 28px',textAlign:'center'}}>
          <div style={{width:56,height:56,margin:'0 auto 14px',background:'rgba(37,99,235,.12)',borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',fontSize:26.5,color:'#2563eb'}}>
            <i className="fas fa-mobile-screen"/>
          </div>
          <h3 style={{margin:'0 0 8px',fontSize:19,fontWeight:700,color:'#0f172a'}}>Caméra secondaire</h3>
          {connected ? (
            <>
              <p style={{color:'#15803d',fontSize:15.5,margin:'0 0 20px'}}><i className="fas fa-circle-check" style={{marginRight:6}}/>Téléphone connecté — vous pouvez le reposer, orienté sur votre poste de travail.</p>
              <button onClick={onClose} style={{width:'100%',padding:12,background:'#2563eb',color:'white',border:'none',borderRadius:8,fontWeight:600,fontSize:15.5,cursor:'pointer'}}>Fermer</button>
            </>
          ) : busy ? (
            <p style={{color:'#64748b',fontSize:15}}><i className="fas fa-spinner fa-spin" style={{marginRight:6}}/>Génération du code…</p>
          ) : (
            <>
              <p style={{color:'#64748b',fontSize:14.5,margin:'0 0 6px',lineHeight:1.5}}>Sur votre <strong>téléphone</strong> : scannez ce code avec l&apos;appareil photo, ou ouvrez le lien ci-dessous.</p>
              {qr&&<img src={qr} alt="QR code de couplage" style={{width:180,height:180,margin:'0 auto 10px',display:'block'}}/>}
              {url&&(
                <p style={{fontSize:12.5,color:'#94a3b8',wordBreak:'break-all',marginBottom:14}}>{url}</p>
              )}
              {code&&(
                <>
                  <p style={{color:'#64748b',fontSize:13,margin:'0 0 4px'}}>Puis, sur le téléphone, entrez ce code :</p>
                  <div style={{fontSize:26,fontWeight:700,letterSpacing:4,color:'#0f172a',marginBottom:10,fontVariantNumeric:'tabular-nums'}}>{code}</div>
                </>
              )}
              <p style={{fontSize:13,color:'#94a3b8',marginBottom:6}}>Positionnez ensuite le téléphone pour couvrir votre poste de travail.</p>
              <p style={{fontSize:13,color:'#94a3b8',marginBottom:16}}><i className="fas fa-hourglass-half" style={{marginRight:5}}/>Code valable 5 minutes — en attente de connexion…</p>
              <button onClick={onClose} style={{width:'100%',padding:12,background:'#f1f5f9',color:'#334155',border:'none',borderRadius:8,fontWeight:600,fontSize:15.5,cursor:'pointer'}}>Annuler</button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function Modal({border,icon,iconBg,iconColor,title,titleColor,msg,msgColor,bold,onClose}:{border:string;icon:string;iconBg:string;iconColor:string;title:string;titleColor:string;msg:string;msgColor?:string;bold?:boolean;onClose:()=>void}) {
  return(
    <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,.6)',backdropFilter:'blur(6px)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:9999}}>
      <div style={{background:'white',padding:32,borderRadius:16,maxWidth:440,width:'90%',textAlign:'center',borderTop:`4px solid ${border}`,boxShadow:'0 20px 40px rgba(0,0,0,.2)'}}>
        <div style={{width:64,height:64,margin:'0 auto 20px',background:iconBg,borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',fontSize:35,color:iconColor}}><i className={`fas ${icon}`}/></div>
        <h2 style={{fontSize:24,fontWeight:700,marginBottom:12,color:titleColor}}>{title}</h2>
        <p style={{fontSize:17,color:msgColor||'#475569',marginBottom:24,lineHeight:1.5,fontWeight:bold?600:400}}>{msg}</p>
        <button onClick={onClose} style={{padding:'10px 28px',background:'#2563eb',color:'white',border:'none',borderRadius:8,fontWeight:700,cursor:'pointer',fontSize:17}}>J&apos;ai compris</button>
      </div>
    </div>
  )
}

/* Question structurée (backend) */
/** Réponse à mise en forme : texte brut sous `k`, version mise en forme sous `k__rich` (vidée si l'éditeur est vide). */
const richSetter=(setAnswers:React.Dispatch<React.SetStateAction<Record<string,string>>>,k:string)=>(html:string,text:string)=>setAnswers(p=>{const n={...p,[k]:text};if(html)n[richKey(k)]=html;else delete n[richKey(k)];return n})
const richValue=(answers:Record<string,string>,k:string)=>answers[richKey(k)]||plainToHtml(answers[k]??'')

function SQ({q,idx,answers,setAnswers,rich,allowPaste,review}:{rich?:boolean;allowPaste?:boolean;review?:boolean;q:Question;idx:number;answers:Record<string,string>;setAnswers:React.Dispatch<React.SetStateAction<Record<string,string>>>}) {
  const isOpen=q.question_type!=='qcm'&&q.question_type!=='vf'
  const answered=(answers[q.id.toString()]??'').trim()!==''
  return(
    <div style={{border:`2px solid ${answered?'#10b981':'#e2e8f0'}`,borderRadius:16,padding:'22px 24px',background:'#fff',boxShadow:'0 2px 8px rgba(0,0,0,.05)',marginBottom:16,transition:'border-color .2s'}}>
      <div style={{display:'flex',alignItems:'flex-start',gap:12,marginBottom:16}}>
        <span style={{width:34,height:34,borderRadius:'50%',background:isOpen?'#065f46':'#1e40af',color:'#fff',fontWeight:800,fontSize:18,display:'inline-flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>{idx+1}</span>
        <div style={{flex:1}}><div style={{fontWeight:700,fontSize:18,color:'#0f172a',lineHeight:1.5}}>{q.content}</div>{q.points!=null&&<div style={{fontSize:14.5,color:'#64748b',marginTop:4}}>{q.points} pt{q.points>1?'s':''}</div>}</div>
        <span style={{padding:'2px 8px',borderRadius:99,fontSize:13,fontWeight:700,flexShrink:0,background:isOpen?'#ecfdf5':'#eff6ff',color:isOpen?'#065f46':'#1e40af'}}>{isOpen?'Ouvert':q.question_type==='vf'?'V/F':'QCM'}</span>
      </div>
      {q.question_type==='vf'?(
        <div style={{display:'flex',gap:12}}>
          {['Vrai','Faux'].map(opt=>{const sel=answers[q.id.toString()]===opt;const col=opt==='Vrai'?'#10b981':'#ef4444';return(
            <label key={opt} onClick={()=>setAnswers(p=>({...p,[q.id.toString()]:opt}))} style={{display:'flex',alignItems:'center',gap:10,cursor:'pointer',padding:'14px 18px',border:`2px solid ${sel?col:'#e2e8f0'}`,borderRadius:12,background:sel?col+'18':'#fff',flex:1,justifyContent:'center',transition:'all .18s'}}>
              <span style={{width:32,height:32,borderRadius:'50%',background:sel?col:'#f1f5f9',color:sel?'#fff':'#64748b',fontWeight:700,fontSize:17,display:'inline-flex',alignItems:'center',justifyContent:'center'}}>{opt[0]}</span>
              <span style={{fontSize:18,color:'#1e293b'}}>{opt}</span>
              {sel&&<i className="fas fa-check-circle" style={{color:col,fontSize:22}}/>}
            </label>
          )})}
        </div>
      ):q.question_type==='qcm'&&q.choices?(
        <div style={{display:'flex',flexDirection:'column',gap:10}}>
          {q.choices.map((ch,ci)=>{
            const letters=['A','B','C','D','E','F'];const colors={A:'#3b82f6',B:'#10b981',C:'#f59e0b',D:'#ef4444',E:'#0891b2',F:'#f97316'} as Record<string,string>
            const letter=letters[ci]??String(ci+1);const col=colors[letter]||'#3b82f6';const sel=answers[q.id.toString()]===ch
            return(
              <label key={ci} onClick={()=>setAnswers(p=>({...p,[q.id.toString()]:ch}))} style={{display:'flex',alignItems:'center',gap:14,cursor:'pointer',padding:'14px 18px',border:`2px solid ${sel?col:'#e2e8f0'}`,borderRadius:12,background:sel?col+'18':'#fff',transition:'all .18s',userSelect:'none'}}>
                <span style={{width:32,height:32,borderRadius:'50%',background:sel?col:'#f1f5f9',color:sel?'#fff':'#64748b',fontWeight:700,fontSize:17,display:'inline-flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>{letter}</span>
                <span style={{fontSize:18,color:'#1e293b',flex:1,lineHeight:1.5}}>{ch}</span>
                {sel&&<i className="fas fa-check-circle" style={{color:col,fontSize:22,flexShrink:0}}/>}
              </label>
            )
          })}
        </div>
      ):review&&!!answers[richKey(q.id.toString())]?(
        <div style={{border:'1.5px solid #10b981',borderRadius:8,padding:'12px 14px',fontSize:17,background:'#fff'}}><RichView html={answers[richKey(q.id.toString())]}/></div>
      ):rich&&!review?(
        <RichAnswer value={richValue(answers,q.id.toString())} onChange={richSetter(setAnswers,q.id.toString())} allowPaste={allowPaste} placeholder={`Rédigez votre réponse à la question ${idx+1}…`}
          borderColor={answers[q.id.toString()]?.trim()?'#10b981':'#e2e8f0'} ariaLabel={`Réponse à la question ${idx+1}`}/>
      ):(
        <textarea value={answers[q.id.toString()]??''} onChange={e=>setAnswers(p=>({...p,[q.id.toString()]:e.target.value}))} rows={6} placeholder={`Rédigez votre réponse à la question ${idx+1}…`}
          style={{width:'100%',padding:'12px 14px',border:'1.5px solid #e2e8f0',borderRadius:8,fontSize:17,fontFamily:'inherit',resize:'vertical',color:'#0f172a',outline:'none',boxSizing:'border-box',lineHeight:1.6}}
          onFocus={e=>{(e.target as HTMLElement).style.borderColor='#3b82f6'}}
          onBlur={e=>{(e.target as HTMLElement).style.borderColor=(answers[q.id.toString()]?.trim()?'#10b981':'#e2e8f0')}}/>
      )}
    </div>
  )
}

/** Fichier(s) joint(s) à une réponse rédigée (« Fichier : oui »). Le fichier part sur le serveur tout de suite ; la liste est gardée dans la copie (pq_<n>_files). */
function AttachmentBox({ attemptId, num, answers, setAnswers, required }: {
  attemptId: number | null; num: string; answers: Record<string, string>
  setAnswers: React.Dispatch<React.SetStateAction<Record<string, string>>>; required: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const k = `pq_${num}_files`
  let files: { key: string; name: string; size: number }[] = []
  try { files = JSON.parse(answers[k] || '[]') } catch { files = [] }
  const save = (next: typeof files) => setAnswers(p => ({ ...p, [k]: next.length ? JSON.stringify(next) : '' }))
  async function pick(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]; e.target.value = ''
    if (!f) return
    if (!attemptId) { setErr("L'envoi de fichier n'est pas disponible en prévisualisation."); return }
    setBusy(true); setErr('')
    try {
      const fd = new FormData(); fd.append('file', f); fd.append('num', String(num))
      const r = await api.upload<{ file: { key: string; name: string; size: number } }>(`/api/exam_attempts/${attemptId}/attachments`, fd, 'POST', { timeoutMs: 120000 })
      save([...files, r.file])
    } catch (ex: unknown) { setErr(errMsg(ex) || "Envoi impossible, réessayez") } finally { setBusy(false) }
  }
  const kb = (n: number) => n > 1048576 ? `${(n / 1048576).toFixed(1)} Mo` : `${Math.max(1, Math.round(n / 1024))} Ko`
  return (
    <div style={{ marginTop: 12, padding: '12px 14px', border: `1.5px dashed ${files.length ? '#10b981' : required ? '#f59e0b' : '#cbd5e1'}`, borderRadius: 10, background: files.length ? '#f0fdf4' : '#f8fafc' }}>
      <div style={{ fontSize: 15.5, fontWeight: 700, color: '#334155', marginBottom: 8 }}>
        <i className="fas fa-paperclip" style={{ marginRight: 6 }} />Fichier joint {required ? <span style={{ color: '#b45309' }}>(attendu pour cette question)</span> : <span style={{ color: '#64748b', fontWeight: 500 }}>(facultatif)</span>}
      </div>
      {files.map((f, i) => (
        <div key={f.key} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 15.5, color: '#0f172a', padding: '4px 0' }}>
          <i className="fas fa-file" style={{ color: '#059669' }} /><span style={{ flex: 1, wordBreak: 'break-all' }}>{f.name}</span><span style={{ color: '#64748b' }}>{kb(f.size)}</span>
          <button type="button" onClick={() => save(files.filter((_, j) => j !== i))} style={{ border: 'none', background: 'transparent', color: '#b91c1c', cursor: 'pointer', fontSize: 15 }} aria-label="Retirer ce fichier"><i className="fas fa-xmark" /></button>
        </div>
      ))}
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '9px 16px', borderRadius: 8, background: busy ? '#cbd5e1' : '#1d4ed8', color: '#fff', fontWeight: 600, fontSize: 15.5, cursor: busy ? 'wait' : 'pointer', marginTop: 6 }}>
        <i className={`fas ${busy ? 'fa-spinner fa-spin' : 'fa-upload'}`} />{busy ? 'Envoi en cours…' : files.length ? 'Ajouter un autre fichier' : 'Choisir un fichier'}
        <input type="file" onChange={pick} disabled={busy} style={{ display: 'none' }} />
      </label>
      <div style={{ fontSize: 13.5, color: '#64748b', marginTop: 6 }}>PDF, Word, Excel, PowerPoint, images, texte, code ou ZIP · 10 Mo maximum · 5 fichiers par question.</div>
      {err && <div style={{ fontSize: 14.5, color: '#b91c1c', marginTop: 6 }}>{err}</div>}
    </div>
  )
}

/** Retire le gras/italique Markdown (*mot*, **mot**, `code`) laissé par certains sujets rédigés par une IA : l'étudiant ne doit jamais voir de symboles. */
const plain = (t: string) => (t ?? '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/(^|[^*\w])\*(?!\s)([^*\n]+?)\*(?![*\w])/g, '$1$2').replace(/`([^`\n]+)`/g, '$1')

/* Question parsée (contenu brut) */
/* Énoncé de la partie (« Partie A — … », « On utilise les variables… ») affiché au-dessus de la première question qui en dépend sur la page :
   les questions QCM sont listées seules (et parfois mélangées), l'énoncé voyage donc avec chacune d'elles et n'est montré qu'une fois par suite. */
function PQC(props: React.ComponentProps<typeof PQ> & { prev?: ParsedBlock; onEdit?: (num: string, ctx: boolean) => void }) {
  const { prev, onEdit, ...rest } = props
  const c = props.block.context
  const key = (x?: ParsedBlock) => (x?.context ? `${x.context.title}|${x.context.text}` : '')
  const isP1 = P1_TYPES.includes(props.block.type)
  const showTitle = isP1 && !!c?.title                       // en partie rédaction, le titre est déjà affiché par l'en-tête de section
  const show = !!c && (showTitle || !!c.text) && key(props.block) !== key(prev)
  return (<>
    {show && c && <div style={{margin:'18px 0 14px',padding:'16px 20px',background:'#f8fafc',border:'1.5px solid #cbd5e1',borderRadius:14,color:'#1e293b',position:'relative'}}>
      {onEdit&&props.block.num&&<EditPencil label="Modifier cet énoncé" onClick={()=>onEdit(String(props.block.num),true)}/>}
      {showTitle&&<div style={{fontWeight:800,fontSize:18,color:'#334155',marginBottom:c.text?8:0}}><i className="fas fa-layer-group" style={{color:'#64748b',marginRight:8}}/>{c.title}</div>}
      {c.text.split(/\n+/).filter(l=>l.trim()).map((l,li)=><p key={li} style={{margin:li?'6px 0 0':0,fontSize:17,lineHeight:1.65}}>{l}</p>)}
    </div>}
    {onEdit&&props.block.num ? <div style={{position:'relative'}}><EditPencil label={`Modifier la question ${props.block.num}`} onClick={()=>onEdit(String(props.block.num),false)}/><PQ {...rest}/></div> : <PQ {...rest}/>}
  </>)
}

/* Crayon « Modifier » des aperçus enseignant : ouvre l'éditeur du sujet sur ce passage. */
function EditPencil({label,onClick}:{label:string;onClick:()=>void}) {
  return <button onClick={onClick} title={label} aria-label={label}
    style={{position:'absolute',top:-14,right:16,zIndex:3,background:'#fff',border:'1.5px solid #cbd5e1',color:'#1d4ed8',borderRadius:8,padding:'4px 9px',fontSize:13,fontWeight:700,cursor:'pointer',display:'inline-flex',alignItems:'center',gap:6}}>
    <i className="fas fa-pen"/>Modifier
  </button>
}

function PQ({block,answers,setAnswers,onAnswer,mediaMap,blockDownload,attemptId,rich,allowPaste,review}:{rich?:boolean;allowPaste?:boolean;review?:boolean;attemptId?:number|null;block:ParsedBlock;answers:Record<string,string>;setAnswers:React.Dispatch<React.SetStateAction<Record<string,string>>>;onAnswer?:(key:string,blockType:string)=>void;mediaMap?:Record<string,string>;blockDownload?:boolean}) {
  const isOpen=block.type==='open'||block.type==='subopen'||block.type==='code'
  const key=`pq_${block.num}`
  // Éditeur à mise en forme (tableaux, gras, souligné) : la réponse reste du texte brut sous `pq_n`, la version mise en forme est gardée à côté (`pq_n__rich`)
  const setRich=(k:string)=>richSetter(setAnswers,k)
  const richVal=(k:string)=>richValue(answers,k)
  const [armed,setArmed]=useState<string|null>(null)   // proposition « prise en main » (toucher puis toucher la ligne : repli du glisser-déposer sur écran tactile)
  // Mélange stable (par instance de bloc) des choix de droite de l'appariement,
  // indépendamment de l'ordre des items de gauche — façon Moodle (shufflestems +
  // choices mélangés séparément) — sinon la bonne réponse est toujours au même
  // index que la question, trivialement devinable.
  const shuffledRights = useMemo(
    () => block.type==='appariement' && block.pairs ? fisherYates(block.pairs.map(p=>p.right)) : [],
    [block]
  )
  const hasFiles=!!block.upload&&(answers[`${key}_files`]??'')!==''
  const answered=hasFiles||(block.type==='subopen'?block.choices?.some(c=>(answers[`${key}_${c.letter}`]??'').trim()!==''):answeredAll(block,answers))
  const TYPE_LABEL:Record<string,string>={vf:'V/F',qcm:'QCU',qcm_multi:'QCM',subopen:'Structuré',appariement:'Appariement',code:'Code / Maths',
    association:'Association',tri:'Classement',ordre:'Ordre',trous:'Texte à trous',court:'Réponse courte',numerique:'Numérique',cloze:'Champs à compléter',zones:'Placer sur l\'image',calculee:'Calcul'}
  // Texte à trous : {1} {2}… sont montrés comme (1) (2)… dans l'énoncé
  const [activeZone,setActiveZone]=useState(0)
  const showGaps=(t:string)=><MathText text={bulletize(block.type==='trous'?t.replace(/\{(\d{1,2})\}/g,'($1)'):t)} fmt={plain}/>
  return(
    <div style={{border:`2px solid ${answered?'#10b981':'#e2e8f0'}`,borderRadius:16,padding:'22px 24px',background:'#fff',boxShadow:'0 2px 8px rgba(0,0,0,.05)',marginBottom:16,transition:'border-color .2s'}}>
      <div style={{display:'flex',alignItems:'flex-start',gap:12,marginBottom:16}}>
        <span style={{width:34,height:34,borderRadius:'50%',background:isOpen?'#065f46':'#1e40af',color:'#fff',fontWeight:800,fontSize:18,display:'inline-flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>{block.num}</span>
        <div style={{flex:1}}>
          <div style={{fontWeight:700,fontSize:18,color:'#0f172a',lineHeight:1.5}}>{block.type==='cloze'&&/\{\d+\}/.test(block.text??'')?'Complétez le texte :':showGaps(block.text??'')}</div>
          {block.extraLines&&block.extraLines.filter(l=>l.trim()&&!(block.type==='cloze'&&/\{\d+\}/.test(l))).length>0&&<div style={{fontSize:17,color:'#475569',marginTop:6}}>{joinWrappedLines(block.extraLines.filter(l=>!(block.type==='cloze'&&/\{\d+\}/.test(l)))).map((l,i)=><div key={i} style={{marginTop:i?4:0,...(/^\s*[*•]\s/.test(l)?{paddingLeft:'1.1em',textIndent:'-1.1em'}:{})}}>{showGaps(l)}</div>)}</div>}
        </div>
        <span style={{padding:'2px 8px',borderRadius:99,fontSize:13,fontWeight:700,flexShrink:0,background:isOpen?'#ecfdf5':'#eff6ff',color:isOpen?'#065f46':'#1e40af'}}>
          {TYPE_LABEL[block.type]??'Ouvert'}
        </span>
      </div>
      {block.media&&block.media.length>0&&block.type!=='zones'&&(
        <div style={{display:'flex',flexDirection:'column',gap:10,marginBottom:16}}>
          {block.media.map((m,i)=>{
            const url=mediaMap?.[m.filename]
            if(!url) return null
            return m.type==='image'?(
              <img key={i} src={url} alt={m.filename} draggable={!blockDownload}
                onDragStart={blockDownload?(e)=>e.preventDefault():undefined}
                style={{maxWidth:'100%',maxHeight:360,borderRadius:10,border:'1px solid #e2e8f0',objectFit:'contain'}}/>
            ):m.type==='video'?(
              <video key={i} src={url} controls controlsList={blockDownload?'nodownload noremoteplayback':undefined}
                disablePictureInPicture={blockDownload} onContextMenu={blockDownload?(e)=>e.preventDefault():undefined}
                style={{width:'100%',maxHeight:400,borderRadius:10,border:'1px solid #e2e8f0',background:'#000'}}/>
            ):(
              <audio key={i} src={url} controls controlsList={blockDownload?'nodownload noremoteplayback':undefined}
                onContextMenu={blockDownload?(e)=>e.preventDefault():undefined} style={{width:'100%'}}/>
            )
          })}
        </div>
      )}
      {block.type==='vf'&&(
        <div style={{display:'flex',gap:12}}>
          {['Vrai','Faux'].map(opt=>{const sel=answers[key]===opt;const col=SELECTED_COLOR;return(
            <label key={opt} onClick={()=>{setAnswers(p=>({...p,[key]:opt}));onAnswer?.(key,block.type)}} style={{display:'flex',alignItems:'center',gap:10,cursor:'pointer',padding:'14px 18px',border:`2px solid ${sel?col:'#e2e8f0'}`,borderRadius:12,background:sel?col+'18':'#fff',flex:1,justifyContent:'center',transition:'all .18s'}}>
              <span style={{width:32,height:32,borderRadius:'50%',background:sel?col:'#f1f5f9',color:sel?'#fff':'#64748b',fontWeight:700,fontSize:17,display:'inline-flex',alignItems:'center',justifyContent:'center'}}>{opt[0]}</span>
              <span style={{fontSize:18,color:'#1e293b'}}>{opt}</span>{sel&&<i className="fas fa-check-circle" style={{color:col,fontSize:22}}/>}
            </label>
          )})}
        </div>
      )}
      {block.type==='qcm'&&block.choices&&(
        <div style={{display:'flex',flexDirection:'column',gap:10}}>
          {block.choices.map((c,ci)=>{
            const col=SELECTED_COLOR;const sel=answers[key]===c.letter
            return(
              <label key={ci} onClick={()=>{setAnswers(p=>({...p,[key]:c.letter}));onAnswer?.(key,block.type)}} style={{display:'flex',alignItems:'center',gap:14,cursor:'pointer',padding:'14px 18px',border:`2px solid ${sel?col:'#e2e8f0'}`,borderRadius:12,background:sel?col+'18':'#fff',transition:'all .18s',userSelect:'none'}}>
                <span style={{width:32,height:32,borderRadius:'50%',background:sel?col:'#f1f5f9',color:sel?'#fff':'#64748b',fontWeight:700,fontSize:17,display:'inline-flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>{c.letter}</span>
                <span style={{fontSize:18,color:'#1e293b',flex:1,lineHeight:1.5}}><MathText text={c.text}/></span>
                {sel&&<i className="fas fa-check-circle" style={{color:col,fontSize:22,flexShrink:0}}/>}
              </label>
            )
          })}
        </div>
      )}
      {block.type==='qcm_multi'&&block.choices&&(
        <div style={{display:'flex',flexDirection:'column',gap:10}}>
          <div style={{fontSize:14.5,color:'#64748b',marginBottom:2}}><i className="fas fa-info-circle"/> Plusieurs réponses possibles</div>
          {block.choices.map((c,ci)=>{
            const col=SELECTED_COLOR
            const selLetters=(answers[key]??'').split(',').map(s=>s.trim()).filter(Boolean)
            const sel=selLetters.includes(c.letter)
            const toggle=()=>{
              // Pas d'avance automatique ici : l'étudiant doit pouvoir cocher
              // plusieurs cases (QCM à choix multiples) avant de continuer.
              const next=sel?selLetters.filter(l=>l!==c.letter):[...selLetters,c.letter]
              setAnswers(p=>({...p,[key]:next.sort().join(',')}))
            }
            return(
              <label key={ci} onClick={toggle} style={{display:'flex',alignItems:'center',gap:14,cursor:'pointer',padding:'14px 18px',border:`2px solid ${sel?col:'#e2e8f0'}`,borderRadius:12,background:sel?col+'18':'#fff',transition:'all .18s',userSelect:'none'}}>
                <span style={{width:22,height:22,borderRadius:6,border:`2px solid ${sel?col:'#cbd5e1'}`,background:sel?col:'#fff',color:'#fff',display:'inline-flex',alignItems:'center',justifyContent:'center',flexShrink:0,fontSize:15.5}}>{sel&&<i className="fas fa-check"/>}</span>
                <span style={{width:28,height:28,borderRadius:'50%',background:sel?col:'#f1f5f9',color:sel?'#fff':'#64748b',fontWeight:700,fontSize:15.5,display:'inline-flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>{c.letter}</span>
                <span style={{fontSize:18,color:'#1e293b',flex:1,lineHeight:1.5}}><MathText text={c.text}/></span>
              </label>
            )
          })}
        </div>
      )}
      {block.type==='appariement'&&block.pairs&&(
        <div style={{display:'flex',flexDirection:'column',gap:10}}>
          <div style={{border:'1.5px solid #dbeafe',borderRadius:10,background:'#eff6ff',padding:'10px 14px',display:'flex',flexWrap:'wrap',gap:8,alignItems:'center'}}>
            <span style={{fontSize:14.5,fontWeight:700,color:'#1e40af'}}>Réponses — glissez-en une sur la ligne voulue (ou touchez-la puis touchez la ligne) :</span>
            {shuffledRights.map((r,j)=>(
              <span key={j} draggable onDragStart={e=>{e.dataTransfer.setData('text/plain',r);e.dataTransfer.effectAllowed='move'}} onClick={()=>setArmed(a=>a===r?null:r)}
                style={{padding:'6px 12px',border:`1.5px solid ${armed===r?'#1d4ed8':'#bfdbfe'}`,borderRadius:8,background:armed===r?'#dbeafe':'#fff',fontSize:16.5,cursor:'grab',userSelect:'none'}}><i className="fas fa-grip-vertical" style={{color:'#94a3b8',marginRight:6}}/><MathText text={r}/></span>))}
          </div>
          {block.pairs.map((pr,i)=>{
            const sk=`${key}_${i}`;const sv=answers[sk]??''
            const place=(v:string)=>{setAnswers(p=>({...p,[sk]:v}));setArmed(null)}
            return(
              <div key={i} onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();const v=e.dataTransfer.getData('text/plain');if(v&&shuffledRights.includes(v)) place(v)}}
                onClick={()=>{if(armed) place(armed)}} style={{display:'flex',alignItems:'center',gap:12,borderRadius:10,outline:armed?'2px dashed #93c5fd':'none',outlineOffset:2}}>
                <div style={{flex:1,padding:'12px 16px',border:'1.5px solid #e2e8f0',borderRadius:10,background:'#f8fafc',fontSize:17,color:'#0f172a',fontWeight:600}}><MathText text={pr.left}/></div>
                <i className="fas fa-arrow-right" style={{color:'#94a3b8',flexShrink:0}}/>
                {/* Pas d'avance automatique : l'appariement comporte plusieurs
                    paires à compléter avant de continuer. */}
                <select value={sv} onChange={e=>{setAnswers(p=>({...p,[sk]:e.target.value}))}}
                  style={{flex:1,padding:'12px 14px',border:`1.5px solid ${sv?'#10b981':'#e2e8f0'}`,borderRadius:10,fontSize:17,color:'#0f172a',background:'#fff',outline:'none'}}>
                  <option value="">— Choisir —</option>
                  {shuffledRights.map((r,j)=><option key={j} value={r}>{r}</option>)}
                </select>
              </div>
            )
          })}
        </div>
      )}
      {isGridType(block.type)&&block.type!=='cloze'&&block.type!=='zones'&&block.items&&block.options&&(
        <div style={{display:'flex',flexDirection:'column',gap:10}}>
          {(block.type==='association'||block.type==='trous'||block.type==='tri')&&(
            <div style={{border:'1.5px solid #dbeafe',borderRadius:10,background:'#eff6ff',padding:'12px 16px',display:'flex',flexDirection:'column',gap:6}}>
              <div style={{fontSize:14.5,fontWeight:700,color:'#1e40af'}}>{block.type==='trous'?'Propositions':block.type==='tri'?'Catégories':'Propositions'} — glissez-en une sur la ligne voulue, ou touchez-la puis touchez la ligne, ou choisissez dans la liste.</div>
              {block.options.map(o=>(
                <div key={o.letter} draggable onDragStart={e=>{e.dataTransfer.setData('text/plain',o.letter);e.dataTransfer.effectAllowed='move'}} onClick={()=>setArmed(a=>a===o.letter?null:o.letter)}
                  style={{display:'flex',gap:10,fontSize:16.5,color:'#1e293b',lineHeight:1.5,cursor:'grab',padding:'6px 10px',borderRadius:8,border:`1.5px solid ${armed===o.letter?'#1d4ed8':'#bfdbfe'}`,background:armed===o.letter?'#dbeafe':'#fff',userSelect:'none'}}>
                  <i className="fas fa-grip-vertical" style={{color:'#94a3b8',alignSelf:'center'}}/><b style={{color:'#1e40af',minWidth:22}}>{o.letter}.</b><span><MathText text={o.text}/></span>
                </div>))}
            </div>
          )}
          {block.type==='ordre'&&(()=>{
            const n=block.items!.length
            const idxs=Array.from({length:n},(_,i)=>i)
            const rankOf=(i:number)=>parseInt(answers[`${key}_${i}`]??'',10)
            const ranked=idxs.every(i=>rankOf(i)>=1&&rankOf(i)<=n)
            const order=ranked?[...idxs].sort((a,b)=>rankOf(a)-rankOf(b)):idxs
            const commit=(ord:number[])=>setAnswers(p=>{const nx={...p};ord.forEach((idx,pos)=>{nx[`${key}_${idx}`]=String(pos+1)});return nx})
            const move=(from:number,to:number)=>{if(to<0||to>=n||from===to) return;const o=[...order];const [m]=o.splice(from,1);o.splice(to,0,m);commit(o)}
            return(
              <div style={{display:'flex',flexDirection:'column',gap:8}}>
                <div style={{fontSize:14.5,color:'#64748b'}}><i className="fas fa-info-circle"/> Glissez les éléments pour les mettre dans le bon ordre (ou utilisez les flèches). Le premier de la liste est le 1<sup>er</sup>.</div>
                {order.map((idx,pos)=>{const it=block.items![idx];return(
                  <div key={idx} draggable onDragStart={e=>{e.dataTransfer.setData('text/plain',String(pos));e.dataTransfer.effectAllowed='move'}} onDragOver={e=>e.preventDefault()}
                    onDrop={e=>{e.preventDefault();const f=parseInt(e.dataTransfer.getData('text/plain'),10);if(!isNaN(f)) move(f,pos)}}
                    style={{display:'flex',alignItems:'center',gap:12,padding:'10px 14px',border:`1.5px solid ${ranked?'#10b981':'#e2e8f0'}`,borderRadius:10,background:'#f8fafc',cursor:'grab',userSelect:'none'}}>
                    <i className="fas fa-grip-vertical" style={{color:'#94a3b8'}}/>
                    <span style={{minWidth:28,height:28,borderRadius:'50%',background:ranked?'#059669':'#94a3b8',color:'#fff',fontWeight:700,display:'inline-flex',alignItems:'center',justifyContent:'center',fontSize:15}}>{pos+1}</span>
                    <span style={{flex:1,fontSize:17,color:'#0f172a',fontWeight:600,lineHeight:1.5}}>{it.letter?<b style={{color:'#1e40af',marginRight:8}}>{it.letter}.</b>:null}{it.text}</span>
                    <button type="button" onClick={()=>move(pos,pos-1)} disabled={pos===0} aria-label="Monter" style={{border:'none',background:'#e2e8f0',borderRadius:6,padding:'6px 9px',cursor:pos===0?'not-allowed':'pointer'}}><i className="fas fa-chevron-up"/></button>
                    <button type="button" onClick={()=>move(pos,pos+1)} disabled={pos===n-1} aria-label="Descendre" style={{border:'none',background:'#e2e8f0',borderRadius:6,padding:'6px 9px',cursor:pos===n-1?'not-allowed':'pointer'}}><i className="fas fa-chevron-down"/></button>
                  </div>)})}
                {!ranked&&<button type="button" onClick={()=>commit(order)} style={{alignSelf:'flex-start',padding:'9px 16px',border:'1.5px solid #1d4ed8',borderRadius:8,background:'#eff6ff',color:'#1d4ed8',fontWeight:700,cursor:'pointer',fontSize:15.5}}><i className="fas fa-check" style={{marginRight:6}}/>Valider cet ordre</button>}
              </div>)
          })()}
          {block.type!=='ordre'&&block.items.map((it,i)=>{
            const sk=`${key}_${i}`;const sv=answers[sk]??''
            const used=new Set<string>()
            const place=(L:string)=>{setAnswers(p=>({...p,[sk]:L}));setArmed(null)}
            return(
              <div key={i} onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();const L=e.dataTransfer.getData('text/plain');if(L&&block.options!.some(o=>o.letter===L)) place(L)}}
                onClick={()=>{if(armed) place(armed)}} style={{display:'flex',alignItems:'center',gap:12,flexWrap:'wrap',borderRadius:10,outline:armed?'2px dashed #93c5fd':'none',outlineOffset:2}}>
                <div style={{flex:'1 1 260px',padding:'12px 16px',border:'1.5px solid #e2e8f0',borderRadius:10,background:'#f8fafc',fontSize:17,color:'#0f172a',fontWeight:600,lineHeight:1.5}}>
                  {block.type==='ordre'&&it.letter?<b style={{color:'#1e40af',marginRight:8}}>{it.letter}.</b>:<b style={{color:'#1e40af',marginRight:8}}>{it.gap??i+1}.</b>}{block.type==='trous'?'':it.text}{block.type==='trous'&&<span>{it.text}</span>}
                </div>
                <i className="fas fa-arrow-right" style={{color:'#94a3b8',flexShrink:0}}/>
                <select value={sv} onChange={e=>{setAnswers(p=>({...p,[sk]:e.target.value}))}}
                  style={{flex:'1 1 200px',padding:'12px 14px',border:`1.5px solid ${sv?'#10b981':'#e2e8f0'}`,borderRadius:10,fontSize:17,color:'#0f172a',background:'#fff',outline:'none'}}>
                  <option value="">— Choisir —</option>
                  {block.options!.filter(o=>!used.has(o.letter)).map(o=><option key={o.letter} value={o.letter}>{block.type==='tri'?`${o.letter} — ${o.text}`:block.type==='ordre'?o.text:`${o.letter}`}</option>)}
                </select>
              </div>
            )
          })}
        </div>
      )}
      {block.type==='cloze'&&block.items&&block.grid&&block.grid.length>0&&(
        <CrosswordGrid grid={block.grid} items={block.items} answers={answers} setAnswers={setAnswers} keyPrefix={key}/>
      )}
      {block.type==='cloze'&&block.items&&(
        <div style={{display:'flex',flexDirection:'column',gap:12}}>
          {[block.text??'',...(block.extraLines??[])].filter(l=>/\{\d+\}/.test(l)).map((line,li)=>(
            <div key={li} style={{fontSize:18,lineHeight:2.2,color:'#1e293b'}}>
              {plain(line).split(/(\{\d+\})/).map((seg,si)=>{
                const m=seg.match(/^\{(\d+)\}$/); if(!m) return <span key={si}>{seg}</span>
                const gi=(block.items??[]).findIndex(it=>it.gap===parseInt(m[1],10)); if(gi<0) return <span key={si}>{seg}</span>
                const it=block.items![gi]; const sk=`${key}_${gi}`; const sv=answers[sk]??''
                const bd=`1.5px solid ${sv.trim()?'#10b981':'#cbd5e1'}`
                return it.kind==='choix'
                  ? <select key={si} value={sv} onChange={e=>setAnswers(p=>({...p,[sk]:e.target.value}))} style={{margin:'0 6px',padding:'6px 10px',border:bd,borderRadius:8,fontSize:17,background:'#fff'}}>
                      <option value="">({it.gap}) — choisir —</option>
                      {(it.options??[]).map((o,oi)=><option key={oi} value={String.fromCharCode(65+oi)}>{o}</option>)}
                    </select>
                  : <input key={si} value={sv} onChange={e=>setAnswers(p=>({...p,[sk]:e.target.value}))} inputMode={it.kind==='num'?'decimal':'text'} autoComplete="off" spellCheck={false}
                      placeholder={`(${it.gap})`} style={{margin:'0 6px',padding:'6px 10px',border:bd,borderRadius:8,fontSize:17,width:it.kind==='num'?110:170,outline:'none'}}/>
              })}
            </div>
          ))}
        </div>
      )}
      {block.type==='zones'&&block.items&&(()=>{
        const img=block.media?.find(m=>m.type==='image'); const url=img?mediaMap?.[img.filename]:undefined
        const place=(e:React.MouseEvent<HTMLDivElement>)=>{
          const r=e.currentTarget.getBoundingClientRect(); if(!r.width||!r.height) return
          const x=Math.max(0,Math.min(100,((e.clientX-r.left)/r.width)*100)), y=Math.max(0,Math.min(100,((e.clientY-r.top)/r.height)*100))
          setAnswers(p=>({...p,[`${key}_${activeZone}`]:`${x.toFixed(1)},${y.toFixed(1)}`}))
          const nextEmpty=block.items!.findIndex((_,j)=>j!==activeZone&&!(answers[`${key}_${j}`]??'').trim()); if(nextEmpty>=0) setActiveZone(nextEmpty)
        }
        return(
          <div style={{display:'flex',flexDirection:'column',gap:12}}>
            <div style={{fontSize:14.5,color:'#64748b'}}><i className="fas fa-info-circle"/> Choisissez une étiquette, puis cliquez sur l&apos;image à l&apos;endroit qui lui correspond. Un nouveau clic déplace l&apos;étiquette.</div>
            <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
              {block.items.map((it,i)=>{const placed=(answers[`${key}_${i}`]??'').trim()!=='';const act=i===activeZone
                return <button key={i} type="button" onClick={()=>setActiveZone(i)} style={{padding:'8px 14px',borderRadius:10,border:`2px solid ${act?'#1e40af':placed?'#10b981':'#cbd5e1'}`,background:act?'#dbeafe':placed?'#ecfdf5':'#fff',fontSize:16,fontWeight:700,color:'#0f172a',cursor:'pointer'}}>
                  <span style={{display:'inline-block',width:24,height:24,lineHeight:'24px',borderRadius:'50%',background:act?'#1e40af':'#64748b',color:'#fff',textAlign:'center',fontSize:14,marginRight:8}}>{i+1}</span>{it.text}{placed&&<i className="fas fa-check" style={{marginLeft:8,color:'#10b981'}}/>}
                </button>})}
            </div>
            {url?(
              <div onClick={place} style={{position:'relative',cursor:'crosshair',borderRadius:10,overflow:'hidden',border:'1px solid #e2e8f0',maxWidth:'100%',userSelect:'none'}}>
                <img src={url} alt="" draggable={false} style={{display:'block',width:'100%',height:'auto'}}/>
                {block.items.map((it,i)=>{const v=(answers[`${key}_${i}`]??'').split(',');if(v.length<2||!v[0].trim()) return null
                  return <span key={i} style={{position:'absolute',left:`${parseFloat(v[0])}%`,top:`${parseFloat(v[1])}%`,transform:'translate(-50%,-50%)',width:28,height:28,lineHeight:'28px',borderRadius:'50%',background:i===activeZone?'#1e40af':'#059669',color:'#fff',textAlign:'center',fontWeight:800,fontSize:15,boxShadow:'0 0 0 3px #fff, 0 2px 6px rgba(0,0,0,.35)',pointerEvents:'none'}}>{i+1}</span>})}
              </div>
            ):<div style={{padding:16,border:'1.5px dashed #f59e0b',borderRadius:10,background:'#fffbeb',color:'#92400e',fontSize:15.5}}>L&apos;image de cette question n&apos;est pas disponible : prévenez le surveillant.</div>}
          </div>
        )
      })()}
      {(block.type==='court'||block.type==='numerique'||block.type==='calculee')&&(
        <input value={answers[key]??''} onChange={e=>setAnswers(p=>({...p,[key]:e.target.value}))}
          inputMode={block.type==='court'?'text':'decimal'} autoComplete="off" spellCheck={false}
          placeholder={block.type==='court'?'Votre réponse…':'Votre valeur (ex : 12,5)…'}
          style={{width:'100%',padding:'12px 14px',border:`1.5px solid ${(answers[key]??'').trim()?'#10b981':'#e2e8f0'}`,borderRadius:10,fontSize:18,color:'#0f172a',outline:'none',boxSizing:'border-box',background:'#fff'}}/>
      )}
      {(block.type==='numerique'||block.type==='calculee')&&(answers[key]??'').trim()!==''&&(()=>{
        const {value:v,unit}=splitNumberUnit(answers[key]??'')
        return v===null
          ?<div style={{marginTop:6,fontSize:14.5,color:'#b45309'}}>Entrez un nombre, par exemple 12,5 (suivi de l&apos;unité si l&apos;énoncé la demande).</div>
          :<div style={{marginTop:6,fontSize:14.5,color:'#64748b'}}>Valeur lue : <b style={{color:'#0f172a'}}>{v.toLocaleString('fr-FR',{maximumFractionDigits:12})}{unit?` ${unit}`:''}</b></div>
      })()}
      {block.type==='code'&&(
        <CodeAnswer attemptId={attemptId} num={String(block.num)} value={answers[key]??''} onChange={v=>setAnswers(p=>({...p,[key]:v}))}
          borderColor={(answers[key]?.trim()?'#10b981':'#e2e8f0')}/>
      )}
      {block.upload&&(block.type==='open'||block.type==='code'||block.type==='subopen')&&<AttachmentBox attemptId={attemptId??null} num={block.num??''} answers={answers} setAnswers={setAnswers} required={block.upload==='required'}/>}
      {block.type==='open'&&review&&!!answers[richKey(key)]&&(
        <div style={{border:'1.5px solid #10b981',borderRadius:8,padding:'12px 14px',fontSize:17,background:'#fff'}}><RichView html={answers[richKey(key)]}/></div>
      )}
      {block.type==='open'&&rich&&!review&&(
        <RichAnswer value={richVal(key)} onChange={setRich(key)} allowPaste={allowPaste} placeholder={`Rédigez votre réponse à la question ${block.num}…`}
          borderColor={answers[key]?.trim()?'#10b981':'#e2e8f0'} ariaLabel={`Réponse à la question ${block.num}`}/>
      )}
      {block.type==='open'&&(!rich||(review&&!answers[richKey(key)]))&&(
        <textarea value={answers[key]??''} onChange={e=>setAnswers(p=>({...p,[key]:e.target.value}))} rows={6} placeholder={`Rédigez votre réponse à la question ${block.num}…`}
          style={{width:'100%',padding:'12px 14px',border:'1.5px solid #e2e8f0',borderRadius:8,fontSize:17,fontFamily:'inherit',resize:'vertical',color:'#0f172a',outline:'none',boxSizing:'border-box',lineHeight:1.6}}
          onFocus={e=>{(e.target as HTMLElement).style.borderColor='#3b82f6'}}
          onBlur={e=>{(e.target as HTMLElement).style.borderColor=(answers[key]?.trim()?'#10b981':'#e2e8f0')}}/>
      )}
      {block.type==='subopen'&&block.choices&&(
        <div style={{display:'flex',flexDirection:'column',gap:14}}>
          {block.choices.map((c,i)=>{
            const sk=`${key}_${c.letter}`;const sv=answers[sk]??''
            return(
              <div key={i} style={{border:'1.5px solid #d1fae5',borderRadius:10,padding:'14px 16px',background:'#f0fdf4'}}>
                <div style={{display:'flex',alignItems:'flex-start',gap:10,marginBottom:8}}>
                  <span style={{width:26,height:26,borderRadius:'50%',background:'#bbf7d0',color:'#065f46',fontWeight:700,fontSize:15.5,display:'inline-flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>{c.letter}</span>
                  <span style={{fontSize:17,fontWeight:600,color:'#1e293b',lineHeight:1.5}}>{c.text}</span>
                </div>
                {review&&!!answers[richKey(sk)]
                  ?<div style={{border:'1.5px solid #10b981',borderRadius:8,padding:'10px 12px',fontSize:17,background:'#fff'}}><RichView html={answers[richKey(sk)]}/></div>
                  :rich&&!review
                  ?<RichAnswer value={richVal(sk)} onChange={setRich(sk)} allowPaste={allowPaste} minHeight={100} placeholder="Rédigez votre réponse ici…"
                    borderColor={sv.trim()?'#10b981':'#86efac'} ariaLabel={`Réponse ${c.letter} de la question ${block.num}`}/>
                  :<textarea value={sv} onChange={e=>setAnswers(p=>({...p,[sk]:e.target.value}))} rows={4} placeholder="Rédigez votre réponse ici…"
                  style={{fontSize:17,fontFamily:'inherit',resize:'vertical',borderRadius:8,border:'1.5px solid #86efac',padding:'10px 12px',width:'100%',boxSizing:'border-box',outline:'none',lineHeight:1.6}}
                  onFocus={e=>{(e.target as HTMLElement).style.borderColor='#059669'}}
                  onBlur={e=>{(e.target as HTMLElement).style.borderColor=sv.trim()?'#10b981':'#86efac'}}/>}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** Code de sortie d'urgence affiché à l'étudiant lui-même (émis par un surveillant : personne n'a à le lui transmettre). */
function ExitCodePanel({code,open,onOpen,onClose,prefilled,canQuit,onQuit,quitMsg,quitBusy}:{code:string|null;open:boolean;onOpen:()=>void;onClose:()=>void;prefilled?:boolean;canQuit?:boolean;onQuit?:()=>void;quitMsg?:string;quitBusy?:boolean}) {
  if (!code) return null
  const mac = typeof navigator!=='undefined' && /Mac/i.test(navigator.platform||'')
  if (!open) return (
    <button onClick={onOpen} style={{position:'fixed',left:16,bottom:16,zIndex:10001,padding:'10px 16px',background:'#f59e0b',color:'#1c1917',border:'none',borderRadius:10,fontWeight:700,fontSize:15,cursor:'pointer',boxShadow:'0 6px 18px rgba(0,0,0,.35)'}}>
      <i className={canQuit?'fas fa-sign-out-alt':'fas fa-key'} style={{marginRight:8}}/>{canQuit?"Quitter l'application":'Mon code de sortie'}
    </button>
  )
  return (
    <div role="alertdialog" aria-live="assertive" style={{position:'fixed',inset:0,zIndex:10001,background:'rgba(0,0,0,.72)',display:'flex',alignItems:'center',justifyContent:'center',padding:20}}>
      <div style={{background:'white',borderRadius:14,maxWidth:440,width:'100%',padding:'26px 28px',textAlign:'center',boxShadow:'0 20px 50px rgba(0,0,0,.45)'}}>
        <div style={{fontSize:36,color:'#f59e0b',marginBottom:6}}><i className="fas fa-key"/></div>
        <h2 style={{margin:'0 0 6px',fontSize:20,fontWeight:800,color:'#0f172a'}}>Votre code de sortie</h2>
        <p style={{margin:'0 0 14px',fontSize:14.5,color:'#475569',lineHeight:1.5}}>Un surveillant vous autorise à quitter l&apos;application CEI Examen.</p>
        <div style={{fontSize:38,fontWeight:800,letterSpacing:4,color:'#0f172a',background:'#f1f5f9',borderRadius:10,padding:'14px 8px',marginBottom:14,fontVariantNumeric:'tabular-nums'}}>{code}</div>
        {canQuit ? (
          <p style={{margin:'0 0 14px',fontSize:15,color:'#334155',lineHeight:1.55}}>Le code est déjà prêt : cliquez sur le bouton pour quitter l&apos;application CEI Examen.</p>
        ) : (
        <ol style={{textAlign:'left',margin:'0 0 14px',paddingLeft:22,fontSize:14.5,color:'#334155',lineHeight:1.65}}>
          <li>Appuyez sur <strong>{mac?'⌘ ⇧ ⌥ Q':'Ctrl + Maj + Alt + Q'}</strong>.</li>
          {prefilled
            ? <li>Le code est <strong>déjà saisi</strong> dans la fenêtre qui s&apos;ouvre : cliquez sur <strong>« Quitter l&apos;application »</strong>.</li>
            : <li>Saisissez ce code dans la fenêtre qui s&apos;ouvre.</li>}
        </ol>
        )}
        <p style={{margin:'0 0 16px',fontSize:13,color:'#64748b',lineHeight:1.5}}>Valable 15 minutes, utilisable une seule fois, <strong>uniquement par vous</strong>. Ne le communiquez à personne.</p>
        {canQuit && (
          <>
            <button onClick={onQuit} disabled={quitBusy} style={{width:'100%',padding:13,marginBottom:10,background:'#dc2626',color:'white',border:'none',borderRadius:9,fontWeight:800,fontSize:16.5,cursor:quitBusy?'wait':'pointer',opacity:quitBusy?.7:1}}>
              <i className="fas fa-sign-out-alt" style={{marginRight:8}}/>{quitBusy?'Vérification…':"Quitter l'application"}
            </button>
            {quitMsg && <p role="alert" style={{margin:'0 0 10px',fontSize:13.5,color:'#b91c1c',lineHeight:1.45}}>{quitMsg}</p>}
          </>
        )}
        <button onClick={onClose} style={{width:'100%',padding:12,background:canQuit?'#e2e8f0':'#0f172a',color:canQuit?'#0f172a':'white',border:'none',borderRadius:9,fontWeight:700,fontSize:15.5,cursor:'pointer'}}>{canQuit?'Plus tard':"J'ai compris"}</button>
      </div>
    </div>
  )
}
