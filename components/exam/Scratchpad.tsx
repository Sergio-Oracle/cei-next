'use client'

/**
 * Brouillon intégré à la page de composition (demande des auditeurs de maths de la formation continue) — remplace la feuille de
 * brouillon papier : l'étudiant calcule, raisonne et démontre à côté de la question avant de saisir sa réponse définitive.
 *
 * PRIVÉ PAR CONCEPTION (comme les notes d'Inspera) : le contenu reste dans le navigateur de l'étudiant (localStorage, par tentative),
 * n'est JAMAIS envoyé au serveur, ni noté, ni lisible de l'enseignant, et est effacé à la remise de la copie (voir clearScratchpad).
 * Il survit à un rechargement de page pendant l'examen. Aucun appel réseau, aucune bibliothèque externe.
 *
 * Deux onglets : « Texte » (zone de texte + barre de symboles mathématiques) et « Dessin » (crayon / gomme / annuler, souris, stylet ou doigt).
 * Les traits sont gardés sous forme de points (pas de bitmap) : le redimensionnement de la fenêtre ne les déforme pas.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

interface Props { attemptId: number | string | null; onClose: () => void }

type Pt = [number, number, number]               // x, y, pression (0..1)
interface Stroke { c: string; w: number; e: boolean; p: Pt[] }
interface Saved { text: string; strokes: Stroke[]; ts: number }

const KEY_PREFIX = 'cei_exam_scratch_'
const MAX_AGE_MS = 3 * 24 * 3600 * 1000
const MAX_STROKES = 1500                         // garde-fou de taille (localStorage ≈ 5 Mo)

export const scratchpadKey = (attemptId: number | string) => `${KEY_PREFIX}${attemptId}`
/** Efface le brouillon d'une tentative — appelé à la remise de la copie. */
export function clearScratchpad(attemptId: number | string | null | undefined) {
  if (attemptId == null) return
  try { localStorage.removeItem(scratchpadKey(attemptId)) } catch {}
}

function load(attemptId: number | string | null): Saved {
  const empty: Saved = { text: '', strokes: [], ts: 0 }
  if (attemptId == null) return empty
  try {
    const raw = localStorage.getItem(scratchpadKey(attemptId))
    if (!raw) return empty
    const d = JSON.parse(raw)
    return { text: typeof d.text === 'string' ? d.text : '', strokes: Array.isArray(d.strokes) ? d.strokes : [], ts: Number(d.ts) || 0 }
  } catch { return empty }
}

function purgeOld() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i)
      if (!k || !k.startsWith(KEY_PREFIX)) continue
      let ts = 0
      try { ts = Number(JSON.parse(localStorage.getItem(k) || '{}').ts) || 0 } catch {}
      if (!ts || Date.now() - ts > MAX_AGE_MS) localStorage.removeItem(k)
    }
  } catch {}
}

const SYMBOLS: { group: string; items: [string, string][] }[] = [
  { group: 'Calcul', items: [['√', 'racine'], ['∑', 'somme'], ['∏', 'produit'], ['∫', 'intégrale'], ['∂', 'dérivée partielle'], ['∞', 'infini'], ['±', 'plus ou moins'], ['×', 'fois'], ['÷', 'divisé'], ['·', 'point'], ['^', 'puissance'], ['_', 'indice'], ['²', 'carré'], ['³', 'cube'], ['ⁿ', 'puissance n'], ['ₙ', 'indice n'], ['⁻¹', 'inverse'], ['′', 'prime'], ['|x|', 'valeur absolue'], ['( )/( )', 'fraction']] },
  { group: 'Relations', items: [['≤', 'inférieur ou égal'], ['≥', 'supérieur ou égal'], ['≠', 'différent'], ['≈', 'environ'], ['≡', 'équivalent'], ['→', 'tend vers'], ['⇒', 'implique'], ['⇔', 'équivaut'], ['∈', 'appartient'], ['∉', 'n’appartient pas'], ['⊂', 'inclus'], ['∪', 'union'], ['∩', 'intersection'], ['∅', 'ensemble vide'], ['∀', 'pour tout'], ['∃', 'il existe'], ['∴', 'donc'], ['∵', 'car']] },
  { group: 'Lettres', items: [['π', 'pi'], ['α', 'alpha'], ['β', 'bêta'], ['γ', 'gamma'], ['δ', 'delta'], ['Δ', 'Delta'], ['ε', 'epsilon'], ['θ', 'thêta'], ['λ', 'lambda'], ['μ', 'mu'], ['σ', 'sigma'], ['Σ', 'Sigma'], ['φ', 'phi'], ['ω', 'oméga'], ['Ω', 'Oméga'], ['ℝ', 'réels'], ['ℕ', 'entiers'], ['ℤ', 'relatifs'], ['ℚ', 'rationnels'], ['ℂ', 'complexes']] },
]

const COLORS: [string, string][] = [['#0f172a', 'Noir'], ['#1d4ed8', 'Bleu'], ['#dc2626', 'Rouge'], ['#15803d', 'Vert']]
const SIZES: [number, string][] = [[2, 'Fin'], [4, 'Moyen'], [8, 'Épais']]

const GRID_BG = `url("data:image/svg+xml,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24'><path d='M24 0H0V24' fill='none' stroke='#e2e8f0' stroke-width='1'/></svg>")}")`

const TAB: React.CSSProperties = { border: 'none', borderRadius: 8, padding: '7px 14px', fontSize: 15, fontWeight: 600, cursor: 'pointer' }
const TOOL: React.CSSProperties = { border: '1px solid #cbd5e1', borderRadius: 8, padding: '6px 10px', fontSize: 14.5, fontWeight: 600, cursor: 'pointer', background: 'white', color: '#334155' }

export default function Scratchpad({ attemptId, onClose }: Props) {
  const [initial] = useState<Saved>(() => load(attemptId))
  const [tab, setTab] = useState<'texte' | 'dessin'>('texte')
  const [text, setText] = useState(initial.text)
  const [strokes, setStrokes] = useState<Stroke[]>(initial.strokes)
  const [color, setColor] = useState(COLORS[0][0])
  const [size, setSize] = useState(SIZES[1][0])
  const [eraser, setEraser] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [symGroup, setSymGroup] = useState(0)
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)

  const boxRef = useRef<HTMLDivElement>(null)
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const drawing = useRef<Stroke | null>(null)
  const strokesRef = useRef<Stroke[]>(initial.strokes)

  useEffect(() => { purgeOld() }, [])

  // Sauvegarde locale (anti-rebond) — jamais d'appel réseau
  useEffect(() => {
    if (attemptId == null) return
    const t = setTimeout(() => {
      try {
        const kept = strokes.length > MAX_STROKES ? strokes.slice(strokes.length - MAX_STROKES) : strokes
        localStorage.setItem(scratchpadKey(attemptId), JSON.stringify({ text, strokes: kept, ts: Date.now() }))
      } catch {}
    }, 400)
    return () => clearTimeout(t)
  }, [attemptId, text, strokes])

  // ── Dessin ────────────────────────────────────────────────────────────────────
  const paintStroke = useCallback((ctx: CanvasRenderingContext2D, s: Stroke) => {
    if (!s.p.length) return
    ctx.save()
    ctx.globalCompositeOperation = s.e ? 'destination-out' : 'source-over'
    ctx.strokeStyle = s.c; ctx.fillStyle = s.c; ctx.lineCap = 'round'; ctx.lineJoin = 'round'
    const wAt = (pr: number) => (s.e ? s.w * 3 : s.w) * (0.6 + 0.8 * (pr || 0.5))
    if (s.p.length === 1) {
      ctx.beginPath(); ctx.arc(s.p[0][0], s.p[0][1], wAt(s.p[0][2]) / 2, 0, Math.PI * 2); ctx.fill()
    } else {
      for (let i = 1; i < s.p.length; i++) {
        const a = s.p[i - 1], b = s.p[i], mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
        const prev = i > 1 ? [(s.p[i - 2][0] + a[0]) / 2, (s.p[i - 2][1] + a[1]) / 2] : [a[0], a[1]]
        ctx.beginPath(); ctx.lineWidth = wAt(b[2]); ctx.moveTo(prev[0], prev[1]); ctx.quadraticCurveTo(a[0], a[1], mid[0], mid[1]); ctx.stroke()
      }
    }
    ctx.restore()
  }, [])

  const redraw = useCallback(() => {
    const cv = canvasRef.current; if (!cv) return
    const ctx = cv.getContext('2d'); if (!ctx) return
    const dpr = window.devicePixelRatio || 1
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, cv.width, cv.height)
    for (const s of strokesRef.current) paintStroke(ctx, s)
    if (drawing.current) paintStroke(ctx, drawing.current)
  }, [paintStroke])

  // Ajuste la taille du canevas à celle de la fenêtre (redimensionnable) puis redessine les traits tels quels
  useEffect(() => {
    if (tab !== 'dessin') return
    const wrap = wrapRef.current, cv = canvasRef.current
    if (!wrap || !cv) return
    const fit = () => {
      const dpr = window.devicePixelRatio || 1
      const w = Math.max(50, wrap.clientWidth), h = Math.max(50, wrap.clientHeight)
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr)
      cv.style.width = w + 'px'; cv.style.height = h + 'px'
      redraw()
    }
    fit()
    const ro = new ResizeObserver(fit); ro.observe(wrap)
    return () => ro.disconnect()
  }, [tab, redraw])

  useEffect(() => { strokesRef.current = strokes; redraw() }, [strokes, redraw])

  const point = (e: React.PointerEvent): Pt => {
    const r = canvasRef.current!.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top, e.pointerType === 'pen' ? e.pressure : 0.5]
  }
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.preventDefault()
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch {}
    drawing.current = { c: color, w: size, e: eraser, p: [point(e)] }
    redraw()
  }
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const s = drawing.current; if (!s) return
    e.preventDefault()
    const evs = (e.nativeEvent as PointerEvent).getCoalescedEvents?.() ?? []
    const src = evs.length ? evs : [e.nativeEvent as PointerEvent]
    const r = canvasRef.current!.getBoundingClientRect()
    for (const pe of src) s.p.push([pe.clientX - r.left, pe.clientY - r.top, pe.pointerType === 'pen' ? pe.pressure : 0.5])
    redraw()
  }
  const up = () => {
    const s = drawing.current; if (!s) return
    drawing.current = null
    setStrokes(prev => [...prev, s])
  }

  // ── Texte : insertion d'un symbole à la position du curseur ─────────────────────
  const insertSym = (sym: string) => {
    const ta = areaRef.current
    if (!ta) { setText(t => t + sym); return }
    const a = ta.selectionStart ?? text.length, b = ta.selectionEnd ?? text.length
    const next = text.slice(0, a) + sym + text.slice(b)
    setText(next)
    requestAnimationFrame(() => { ta.focus(); const p = a + sym.length; ta.setSelectionRange(p, p) })
  }

  // ── Déplacement de la fenêtre ───────────────────────────────────────────────────
  const dragStart = (e: React.PointerEvent) => {
    const box = boxRef.current; if (!box) return
    if ((e.target as HTMLElement).closest('button')) return
    const r = box.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top
    const mv = (ev: PointerEvent) => setPos({
      x: Math.min(Math.max(0, ev.clientX - dx), window.innerWidth - 120),
      y: Math.min(Math.max(0, ev.clientY - dy), window.innerHeight - 50),
    })
    const end = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', end) }
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', end)
  }

  const hasContent = text.trim().length > 0 || strokes.length > 0

  return (
    <div ref={boxRef} role="dialog" aria-label="Brouillon" style={{
      position: 'fixed', zIndex: 9390, ...(pos ? { left: pos.x, top: pos.y } : { left: 16, bottom: 16 }),
      width: 'min(560px, 94vw)', height: 'min(460px, 70vh)', minWidth: 300, minHeight: 280, maxWidth: '98vw', maxHeight: '92vh',
      resize: 'both', overflow: 'hidden', display: 'flex', flexDirection: 'column', background: 'white', borderRadius: 14,
      boxShadow: '0 10px 30px rgba(0,0,0,.25)', border: '1px solid #e2e8f0', fontFamily: "-apple-system,'Segoe UI',Roboto,sans-serif",
    }}>
      <div onPointerDown={dragStart} style={{ background: '#1e293b', padding: '9px 12px', display: 'flex', alignItems: 'center', gap: 8, cursor: 'move', touchAction: 'none', flexShrink: 0 }}>
        <i className="fas fa-pen-to-square" style={{ color: '#60a5fa' }} />
        <span style={{ color: 'white', fontWeight: 700, fontSize: 15.5, flex: 1 }}>Brouillon <span style={{ fontWeight: 400, fontSize: 13, color: '#94a3b8' }}>· privé, non envoyé, non noté</span></span>
        <button onClick={() => setTab('texte')} style={{ ...TAB, background: tab === 'texte' ? '#3b82f6' : 'rgba(255,255,255,.12)', color: 'white' }}>Texte</button>
        <button onClick={() => setTab('dessin')} style={{ ...TAB, background: tab === 'dessin' ? '#3b82f6' : 'rgba(255,255,255,.12)', color: 'white' }}>Dessin</button>
        <button onClick={onClose} title="Fermer (le contenu est conservé)" style={{ background: 'rgba(255,255,255,.12)', border: 'none', color: 'white', borderRadius: 6, width: 28, height: 28, cursor: 'pointer' }}>
          <i className="fas fa-times" style={{ fontSize: 14 }} />
        </button>
      </div>

      {tab === 'texte' ? (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <div style={{ padding: '8px 10px 4px', borderBottom: '1px solid #e2e8f0', flexShrink: 0 }}>
            <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
              {SYMBOLS.map((g, i) => (
                <button key={g.group} onClick={() => setSymGroup(i)} style={{ ...TOOL, padding: '4px 10px', fontSize: 13.5, background: symGroup === i ? '#eff6ff' : 'white', color: symGroup === i ? '#1d4ed8' : '#475569', borderColor: symGroup === i ? '#93c5fd' : '#cbd5e1' }}>{g.group}</button>
              ))}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, maxHeight: 76, overflowY: 'auto' }}>
              {SYMBOLS[symGroup].items.map(([s, t]) => (
                <button key={s} title={t} aria-label={t} onMouseDown={e => e.preventDefault()} onClick={() => insertSym(s === '( )/( )' ? '( ) / ( )' : s)}
                  style={{ ...TOOL, minWidth: 34, padding: '4px 7px', fontSize: 16, color: '#0f172a', background: '#f8fafc' }}>{s}</button>
              ))}
            </div>
          </div>
          <textarea ref={areaRef} value={text} onChange={e => setText(e.target.value)} spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off"
            placeholder="Écrivez ici vos calculs et vos raisonnements. Ce brouillon est privé : il n'est ni envoyé, ni noté. Votre réponse définitive se saisit dans la question."
            style={{ flex: 1, minHeight: 0, resize: 'none', border: 'none', outline: 'none', padding: '10px 12px', fontSize: 17, lineHeight: 1.55, fontFamily: "'Cambria Math','STIX Two Math','Segoe UI',system-ui,sans-serif", color: '#0f172a', background: '#fffef8' }} />
        </div>
      ) : (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <div style={{ padding: '8px 10px', borderBottom: '1px solid #e2e8f0', display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', flexShrink: 0 }}>
            {COLORS.map(([c, n]) => (
              <button key={c} title={n} aria-label={n} onClick={() => { setColor(c); setEraser(false) }}
                style={{ width: 26, height: 26, borderRadius: '50%', background: c, border: !eraser && color === c ? '3px solid #93c5fd' : '2px solid white', boxShadow: '0 0 0 1px #94a3b8', cursor: 'pointer' }} />
            ))}
            <span style={{ width: 1, height: 22, background: '#cbd5e1', margin: '0 2px' }} />
            {SIZES.map(([w, n]) => (
              <button key={w} onClick={() => setSize(w)} title={n} style={{ ...TOOL, padding: '4px 9px', background: size === w ? '#eff6ff' : 'white', borderColor: size === w ? '#93c5fd' : '#cbd5e1', color: size === w ? '#1d4ed8' : '#334155' }}>{n}</button>
            ))}
            <button onClick={() => setEraser(v => !v)} style={{ ...TOOL, background: eraser ? '#1e293b' : 'white', color: eraser ? 'white' : '#334155' }}><i className="fas fa-eraser" /> Gomme</button>
            <button onClick={() => setStrokes(s => s.slice(0, -1))} disabled={!strokes.length} style={{ ...TOOL, opacity: strokes.length ? 1 : 0.45 }}><i className="fas fa-rotate-left" /> Annuler</button>
            {confirmClear ? (
              <>
                <button onClick={() => { setStrokes([]); setConfirmClear(false) }} style={{ ...TOOL, background: '#dc2626', borderColor: '#dc2626', color: 'white' }}>Tout effacer ?</button>
                <button onClick={() => setConfirmClear(false)} style={TOOL}>Non</button>
              </>
            ) : (
              <button onClick={() => setConfirmClear(true)} disabled={!strokes.length} style={{ ...TOOL, opacity: strokes.length ? 1 : 0.45 }}><i className="fas fa-trash" /> Effacer</button>
            )}
          </div>
          <div ref={wrapRef} style={{ flex: 1, minHeight: 0, position: 'relative', background: '#fffef8',
            backgroundImage: GRID_BG, backgroundSize: '24px 24px' }}>
            <canvas ref={canvasRef} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
              style={{ position: 'absolute', inset: 0, touchAction: 'none', cursor: eraser ? 'cell' : 'crosshair' }} />
          </div>
        </div>
      )}
      <div style={{ padding: '5px 12px', fontSize: 12.5, color: '#64748b', background: '#f8fafc', borderTop: '1px solid #e2e8f0', flexShrink: 0 }}>
        {hasContent ? 'Conservé sur cet appareil pendant l’examen · effacé à la remise de la copie' : 'Vide · reste sur cet appareil, jamais envoyé'}
      </div>
    </div>
  )
}
