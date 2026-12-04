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
  { group: 'Calcul', items: [
    ['√', 'racine'], ['∛', 'racine cubique'], ['∜', 'racine quatrième'], ['∑', 'somme'], ['∏', 'produit'], ['∫', 'intégrale'], ['∬', 'intégrale double'], ['∭', 'intégrale triple'], ['∮', 'intégrale curviligne'],
    ['∂', 'dérivée partielle'], ['∇', 'nabla'], ['∞', 'infini'], ['±', 'plus ou moins'], ['∓', 'moins ou plus'], ['×', 'fois'], ['÷', 'divisé'], ['·', 'point'], ['∘', 'composée'],
    ['^', 'puissance'], ['_', 'indice'], ['²', 'carré'], ['³', 'cube'], ['ⁿ', 'puissance n'], ['ₙ', 'indice n'], ['⁻¹', 'inverse'], ['′', 'prime'], ['″', 'seconde'], ['|x|', 'valeur absolue'], ['‖x‖', 'norme'],
    ['⌊x⌋', 'partie entière'], ['⌈x⌉', 'plafond'], ['( )/( )', 'fraction'], ['½', 'un demi'], ['⅓', 'un tiers'], ['¼', 'un quart'], ['¾', 'trois quarts'], ['%', 'pourcent'], ['‰', 'pour mille'], ['°', 'degré'], ['!', 'factorielle'],
    ['⁰', 'exposant 0'], ['¹', 'exposant 1'], ['⁴', 'exposant 4'], ['⁵', 'exposant 5'], ['⁶', 'exposant 6'], ['⁷', 'exposant 7'], ['⁸', 'exposant 8'], ['⁹', 'exposant 9'], ['⁺', 'exposant plus'], ['⁻', 'exposant moins'],
    ['₀', 'indice 0'], ['₁', 'indice 1'], ['₂', 'indice 2'], ['₃', 'indice 3'], ['₄', 'indice 4'], ['₅', 'indice 5'], ['₆', 'indice 6'], ['₇', 'indice 7'], ['₈', 'indice 8'], ['₉', 'indice 9'], ['₊', 'indice plus'], ['₋', 'indice moins'],
    ['(', 'parenthèse ouvrante'], [')', 'parenthèse fermante'], ['[', 'crochet ouvrant'], [']', 'crochet fermant'], ['{', 'accolade ouvrante'], ['}', 'accolade fermante'], ['⟨', 'chevron ouvrant'], ['⟩', 'chevron fermant'],
    ['⅔', 'deux tiers'], ['⅕', 'un cinquième'], ['⅖', 'deux cinquièmes'], ['⅙', 'un sixième'], ['⅛', 'un huitième'], ['⅜', 'trois huitièmes'], ['⅝', 'cinq huitièmes'], ['⅞', 'sept huitièmes'], ['⅐', 'un septième'], ['⅑', 'un neuvième'], ['⅒', 'un dixième'],
    ['⃗', 'vecteur (après la lettre)'], ['̄', 'barre (après la lettre)'], ['̂', 'chapeau (après la lettre)'], ['̃', 'tilde (après la lettre)'], ['̇', 'point dessus (après la lettre)'], ['̈', 'deux points dessus (après la lettre)'],
    ['⋅', 'point centré'], ['∗', 'astérisque'], ['⋆', 'étoile'], ['∔', 'plus pointé'], ['∸', 'moins pointé'], ['⨯', 'produit vectoriel'], ['⊙', 'rond pointé'], ['⊖', 'rond moins'], ['⊘', 'rond barré'], ['⨁', 'grande somme directe'], ['⨂', 'grand produit tensoriel'], ['⋃', 'grande union'], ['⋂', 'grande intersection'], ['⊎', 'union disjointe'], ['⊔', 'union carrée'], ['⊓', 'intersection carrée'], ['∐', 'coproduit'], ['⟦', 'double crochet ouvrant'], ['⟧', 'double crochet fermant'], ['‖', 'double barre'], ['∣', 'barre verticale'], ['℃', 'degré Celsius'], ['µ', 'micro'], ['‱', 'pour dix mille']] },
  { group: 'Relations', items: [
    ['≤', 'inférieur ou égal'], ['≥', 'supérieur ou égal'], ['≠', 'différent'], ['≈', 'environ'], ['≃', 'asymptotiquement égal'], ['≅', 'congru ou isomorphe'], ['≡', 'équivalent'], ['∼', 'équivalent à (tilde)'], ['∝', 'proportionnel'], ['≪', 'très inférieur'], ['≫', 'très supérieur'], ['≺', 'précède'], ['≻', 'succède'],
    ['→', 'tend vers'], ['←', 'flèche gauche'], ['↔', 'flèche double sens'], ['↦', 'associe'], ['⇒', 'implique'], ['⇐', 'implication réciproque'], ['⇔', 'équivaut'], ['⟹', 'implique (long)'], ['⟺', 'équivaut (long)'], ['↑', 'flèche haut'], ['↓', 'flèche bas'],
    ['∈', 'appartient'], ['∉', 'n’appartient pas'], ['∋', 'contient comme élément'], ['⊂', 'inclus'], ['⊆', 'inclus ou égal'], ['⊃', 'contient'], ['⊇', 'contient ou égal'], ['⊄', 'non inclus'], ['∪', 'union'], ['∩', 'intersection'], ['∖', 'privé de'], ['∅', 'ensemble vide'], ['△', 'différence symétrique'],
    ['∀', 'pour tout'], ['∃', 'il existe'], ['∄', 'il n’existe pas'], ['∧', 'et'], ['∨', 'ou'], ['¬', 'non'], ['⊕', 'ou exclusif'], ['⊗', 'produit tensoriel'], ['⊢', 'démontre'], ['⊨', 'satisfait'],
    ['∴', 'donc'], ['∵', 'car'], ['∣', 'divise'], ['∤', 'ne divise pas'], ['⊥', 'perpendiculaire'], ['∥', 'parallèle'], ['∠', 'angle'], ['∎', 'fin de démonstration'], ['□', 'carré vide'], ['…', 'points de suspension'], ['⋯', 'points centrés'], ['⋮', 'points verticaux'], ['⋱', 'points diagonaux'],
    ['≜', 'égal par définition'], ['≝', 'égal par définition (bis)'], ['≐', 'approche'], ['≔', 'prend la valeur'], ['≕', 'reçoit la valeur'], ['≢', 'non équivalent'], ['≲', 'inférieur ou environ'], ['≳', 'supérieur ou environ'], ['≶', 'inférieur ou supérieur'], ['≷', 'supérieur ou inférieur'], ['≮', 'non inférieur'], ['≯', 'non supérieur'], ['≰', 'non inférieur ou égal'], ['≱', 'non supérieur ou égal'],
    ['⊊', 'inclus strictement'], ['⊋', 'contient strictement'], ['⊏', 'sous-structure'], ['⊐', 'sur-structure'], ['⊑', 'sous-structure ou égal'], ['⊒', 'sur-structure ou égal'], ['∌', 'ne contient pas'], ['⋈', 'jointure'], ['⊣', 'accroche gauche'], ['⊤', 'vrai'], ['⊻', 'ou exclusif (xor)'], ['⊼', 'non et (nand)'], ['⊽', 'non ou (nor)'],
    ['↠', 'surjection'], ['↪', 'injection'], ['↩', 'retour'], ['⇝', 'flèche ondulée'], ['⇄', 'flèches opposées'], ['⇆', 'flèches opposées inversées'], ['⇀', 'harpon droit'], ['⇁', 'harpon bas'], ['⇌', 'équilibre'], ['↗', 'flèche haut droite'], ['↘', 'flèche bas droite'], ['↖', 'flèche haut gauche'], ['↙', 'flèche bas gauche'], ['⟶', 'flèche longue'], ['⟵', 'flèche longue gauche'], ['⟷', 'flèche longue double'], ['⟸', 'implication longue gauche'], ['⇑', 'flèche double haut'], ['⇓', 'flèche double bas'], ['⇕', 'flèche double verticale'], ['↺', 'rotation gauche'], ['↻', 'rotation droite'], ['⟼', 'associe (long)']] },
  { group: 'Lettres', items: [
    ['π', 'pi'], ['α', 'alpha'], ['β', 'bêta'], ['γ', 'gamma'], ['δ', 'delta'], ['ε', 'epsilon'], ['ζ', 'zêta'], ['η', 'êta'], ['θ', 'thêta'], ['ι', 'iota'], ['κ', 'kappa'], ['λ', 'lambda'], ['μ', 'mu'], ['ν', 'nu'], ['ξ', 'xi'], ['ο', 'omicron'],
    ['ρ', 'rho'], ['σ', 'sigma'], ['ς', 'sigma final'], ['τ', 'tau'], ['υ', 'upsilon'], ['φ', 'phi'], ['ϕ', 'phi (variante)'], ['χ', 'khi'], ['ψ', 'psi'], ['ω', 'oméga'], ['ϑ', 'thêta (variante)'], ['ϵ', 'epsilon (variante)'],
    ['Γ', 'Gamma'], ['Δ', 'Delta'], ['Θ', 'Thêta'], ['Λ', 'Lambda'], ['Ξ', 'Xi'], ['Π', 'Pi'], ['Σ', 'Sigma'], ['Φ', 'Phi'], ['Ψ', 'Psi'], ['Ω', 'Oméga'],
    ['ℝ', 'réels'], ['ℕ', 'entiers'], ['ℤ', 'relatifs'], ['ℚ', 'rationnels'], ['ℂ', 'complexes'], ['ℙ', 'premiers ou probabilité'], ['ℍ', 'quaternions'], ['ℝ⁺', 'réels positifs'], ['ℝ*', 'réels non nuls'], ['ℕ*', 'entiers non nuls'], ['ℤ*', 'relatifs non nuls'], ['ℚ*', 'rationnels non nuls'], ['ℂ*', 'complexes non nuls'],
    ['ℓ', 'l cursif'], ['ℏ', 'h barre'], ['ℵ', 'aleph'], ['ℜ', 'partie réelle'], ['ℑ', 'partie imaginaire'], ['℘', 'p de Weierstrass'], ['ℯ', 'e cursif'],
    ['ℒ', 'L cursif'], ['ℱ', 'F cursif'], ['ℋ', 'H cursif'], ['ℬ', 'B cursif'], ['ℰ', 'E cursif'], ['ℳ', 'M cursif'], ['ℛ', 'R cursif'], ['ℐ', 'I cursif'], ['ℊ', 'g cursif'], ['ℶ', 'beth'], ['ℷ', 'gimel'], ['ℸ', 'daleth'], ['Å', 'angström'], ['ϰ', 'kappa (variante)'], ['ϱ', 'rho (variante)'], ['ϖ', 'pi (variante)'], ['∂', 'd rond'], ['ð', 'eth'], ['ħ', 'h barré'], ['ı', 'i sans point'], ['ȷ', 'j sans point'], ['«', 'guillemet ouvrant'], ['»', 'guillemet fermant'], ['œ', 'e dans l’o'], ['Œ', 'E dans l’O'], ['æ', 'ae'], ['ç', 'c cédille'], ['É', 'E accent aigu'], ['È', 'E accent grave'], ['À', 'A accent grave']] },
  { group: 'Géométrie', items: [
    ['∠', 'angle'], ['∡', 'angle mesuré'], ['∢', 'angle sphérique'], ['⊾', 'angle droit'], ['⊿', 'triangle rectangle'], ['△', 'triangle'], ['▲', 'triangle plein'], ['▽', 'triangle inversé'], ['□', 'carré'], ['■', 'carré plein'], ['▭', 'rectangle'], ['◇', 'losange'], ['○', 'cercle'], ['●', 'disque'], ['◯', 'grand cercle'], ['⌒', 'arc'], ['⊙', 'cercle pointé'],
    ['⊥', 'perpendiculaire'], ['∥', 'parallèle'], ['∦', 'non parallèle'], ['≅', 'isométrique'], ['∼', 'semblable'], ['⌀', 'diamètre'], ['°', 'degré'], ['′', 'minute'], ['″', 'seconde'], ['↗', 'vecteur montant'], ['→', 'vecteur droit'], ['⇒', 'implique'], ['⃗', 'vecteur (après la lettre)'],
    ['(AB)', 'droite AB'], ['[AB]', 'segment AB'], ['[AB)', 'demi-droite AB'], ['AB⃗', 'vecteur AB'], ['AB̄', 'longueur AB (barre)'], ['(d)', 'droite d'], ['(Δ)', 'droite Delta'], ['(C)', 'cercle C'], ['(P)', 'plan P'], ['O(0 ; 0)', 'origine du repère'], ['(O ; i⃗, j⃗)', 'repère orthonormé'], ['⟨u, v⟩', 'produit scalaire'], ['u⃗ · v⃗', 'produit scalaire de vecteurs'], ['u⃗ ∧ v⃗', 'produit vectoriel'], ['‖u⃗‖', 'norme du vecteur'], ['π/2', 'pi sur 2'], ['π/3', 'pi sur 3'], ['π/4', 'pi sur 4'], ['π/6', 'pi sur 6'], ['√2/2', 'racine de 2 sur 2'], ['√3/2', 'racine de 3 sur 2'], ['2π', 'deux pi'], ['cos θ', 'cosinus thêta'], ['sin θ', 'sinus thêta']] },
  { group: 'Probabilités', items: [
    ['P(A)', 'probabilité de A'], ['P(A∩B)', 'probabilité de A et B'], ['P(A∪B)', 'probabilité de A ou B'], ['P(A|B)', 'probabilité de A sachant B'], ['P_B(A)', 'probabilité conditionnelle'], ['Ā', 'événement contraire'], ['Ω', 'univers'], ['∅', 'événement impossible'], ['A ∩ B', 'A inter B'], ['A ∪ B', 'A union B'],
    ['E(X)', 'espérance'], ['V(X)', 'variance'], ['σ(X)', 'écart-type'], ['Cov(X, Y)', 'covariance'], ['ρ(X, Y)', 'corrélation'], ['X ~ ', 'suit la loi'], ['B(n, p)', 'loi binomiale'], ['N(μ, σ²)', 'loi normale'], ['P(λ)', 'loi de Poisson'], ['U([a, b])', 'loi uniforme'], ['E(λ)', 'loi exponentielle'], ['G(p)', 'loi géométrique'],
    ['C(n, k)', 'combinaisons'], ['A(n, k)', 'arrangements'], ['n!', 'factorielle de n'], ['(n k)', 'coefficient binomial'], ['x̄', 'moyenne de x'], ['ȳ', 'moyenne de y'], ['p̂', 'fréquence'], ['σ²', 'variance (sigma carré)'], ['s²', 'variance empirique'], ['Σxᵢ', 'somme des xi'], ['Σxᵢyᵢ', 'somme des xi yi'], ['xᵢ', 'x indice i'], ['yᵢ', 'y indice i'], ['nᵢ', 'effectif'], ['fᵢ', 'fréquence relative'], ['Σ nᵢ', 'effectif total'], ['H₀', 'hypothèse nulle'], ['H₁', 'hypothèse alternative'], ['α = 5 %', 'risque de première espèce'], ['IC', 'intervalle de confiance'], ['χ²', 'khi deux'], ['t_α', 'quantile de Student'], ['z_α', 'quantile normal'], ['Φ(z)', 'fonction de répartition normale'], ['F(x)', 'fonction de répartition'], ['f(x)', 'densité'], ['i = 1', 'indice de départ'], ['n → ∞', 'n tend vers l’infini'], ['≈ 0,95', 'environ 0,95']] },
  { group: 'Logique et info', items: [
    ['∧', 'et'], ['∨', 'ou'], ['¬', 'non'], ['⊕', 'ou exclusif'], ['⊤', 'vrai'], ['⊥', 'faux'], ['⇒', 'implique'], ['⇔', 'équivaut'], ['∀', 'pour tout'], ['∃', 'il existe'], ['∃!', 'il existe un unique'], ['⊢', 'démontre'], ['⊨', 'satisfait'], ['≡', 'équivalent logique'], ['≔', 'prend la valeur'], ['←', 'affectation'],
    ['O(n)', 'complexité linéaire'], ['O(1)', 'complexité constante'], ['O(log n)', 'complexité logarithmique'], ['O(n log n)', 'complexité quasi-linéaire'], ['O(n²)', 'complexité quadratique'], ['O(2ⁿ)', 'complexité exponentielle'], ['Θ(n)', 'borne exacte'], ['Ω(n)', 'borne inférieure asymptotique'], ['o(n)', 'négligeable'], ['log₂', 'log base 2'], ['log₁₀', 'log base 10'], ['⌈log₂ n⌉', 'plafond du log base 2'], ['2ⁿ', 'deux puissance n'], ['n mod p', 'n modulo p'], ['a ≡ b [n]', 'congruence'], ['a | b', 'a divise b'], ['pgcd(a, b)', 'pgcd de a et b'], ['ppcm(a, b)', 'ppcm de a et b'],
    ['Σ*', 'mots sur l’alphabet'], ['ε', 'mot vide'], ['∅', 'ensemble vide'], ['λ', 'mot vide (lambda)'], ['δ(q, a)', 'fonction de transition'], ['q₀', 'état initial'], ['F', 'états finaux'], ['L(A)', 'langage de l’automate'], ['a*', 'étoile de Kleene'], ['a⁺', 'plus de Kleene'], ['a|b', 'alternative (regex)'], ['→*', 'dérivation en plusieurs étapes'], ['⊆', 'inclus ou égal'], ['∈', 'appartient'],
    ['0b', 'préfixe binaire'], ['0x', 'préfixe hexadécimal'], ['(1010)₂', 'nombre en base 2'], ['(FF)₁₆', 'nombre en base 16'], ['<<', 'décalage gauche'], ['>>', 'décalage droite'], ['&', 'et bit à bit'], ['^', 'xor bit à bit'], ['~', 'non bit à bit'], ['≪', 'très inférieur'], ['≫', 'très supérieur'], ['⟨⟩', 'chevrons'], ['→', 'flèche'], ['↦', 'associe'], ['⟹', 'implique (long)']] },
  { group: 'Fonctions', items: [
    ['sin(', 'sinus'], ['cos(', 'cosinus'], ['tan(', 'tangente'], ['cot(', 'cotangente'], ['arcsin(', 'arc sinus'], ['arccos(', 'arc cosinus'], ['arctan(', 'arc tangente'], ['sh(', 'sinus hyperbolique'], ['ch(', 'cosinus hyperbolique'], ['th(', 'tangente hyperbolique'],
    ['ln(', 'logarithme népérien'], ['log(', 'logarithme décimal'], ['exp(', 'exponentielle'], ['e^(', 'e puissance'], ['lim ', 'limite'], ['max(', 'maximum'], ['min(', 'minimum'], ['sup ', 'borne supérieure'], ['inf ', 'borne inférieure'],
    ['det(', 'déterminant'], ['tr(', 'trace'], ['rg(', 'rang'], ['dim ', 'dimension'], ['ker ', 'noyau'], ['Im ', 'image'], ['Card ', 'cardinal'], ['pgcd(', 'pgcd'], ['ppcm(', 'ppcm'], ['mod ', 'modulo'], ['P(', 'probabilité'], ['E(', 'espérance'], ['V(', 'variance'], ['Cov(', 'covariance'], ['f′(x)', 'dérivée'], ['d/dx', 'dérivée en x'], ['∂/∂x', 'dérivée partielle en x']] },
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
      width: 'min(560px, 94vw)', height: 'min(520px, 76vh)', minWidth: 300, minHeight: 280, maxWidth: '98vw', maxHeight: '92vh',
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
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
              {SYMBOLS.map((g, i) => (
                <button key={g.group} onClick={() => setSymGroup(i)} style={{ ...TOOL, padding: '4px 10px', fontSize: 13.5, background: symGroup === i ? '#eff6ff' : 'white', color: symGroup === i ? '#1d4ed8' : '#475569', borderColor: symGroup === i ? '#93c5fd' : '#cbd5e1' }}>{g.group}</button>
              ))}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, maxHeight: 156, overflowY: 'auto' }}>
              {SYMBOLS[symGroup].items.map(([s, t]) => (
                <button key={s} title={t} aria-label={t} onMouseDown={e => e.preventDefault()} onClick={() => insertSym(s === '( )/( )' ? '( ) / ( )' : s)}
                  style={{ ...TOOL, minWidth: 34, padding: '4px 7px', fontSize: s.length > 2 ? 14 : 16, color: '#0f172a', background: '#f8fafc' }}>{/^\p{M}$/u.test(s) ? '◌' + s : s}</button>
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
