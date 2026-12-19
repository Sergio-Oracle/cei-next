'use client'

/**
 * Réponses à mise en forme (gras, italique, souligné, listes, tableaux) aux questions ouvertes.
 *
 * Le serveur stocke la version mise en forme à côté du texte brut, sous « pq_<n>__rich » (HTML déjà assaini par liste fermée, voir
 * services/rich_answers.py). Ici, par défense en profondeur, l'HTML n'est JAMAIS injecté tel quel : il est relu par le navigateur
 * (DOMParser, document inerte) puis reconstruit en éléments React à partir d'une liste fermée de balises, sans aucun attribut
 * hormis colspan/rowspan bornés. Aucun dangerouslySetInnerHTML.
 */
import React from 'react'
import { MathText } from '@/components/shared/MathText'

export const RICH_SUFFIX = '__rich'
export const richKey = (key: string) => `${key}${RICH_SUFFIX}`

/** Style commun de l'éditeur et de l'affichage (un seul bleu ; tableaux lisibles même vides). */
export const RICH_CSS = `
.cei-rich{line-height:1.6;color:#0f172a;word-break:break-word}
.cei-rich p{margin:0 0 .5em}
.cei-rich p:last-child{margin-bottom:0}
.cei-rich ul,.cei-rich ol{margin:0 0 .5em;padding-left:1.5em}
.cei-rich ul{list-style:disc}
.cei-rich ol{list-style:decimal}
.cei-rich li>p{margin:0}
.cei-rich table{border-collapse:collapse;margin:.4em 0 .7em;max-width:100%;table-layout:fixed;width:auto}
.cei-rich th,.cei-rich td{border:1px solid #94a3b8;padding:5px 9px;min-width:3.2em;height:2.4em;vertical-align:top;text-align:left;position:relative}
.cei-rich th{background:#eff6ff;font-weight:700;color:#1e3a8a}
.cei-rich td>p,.cei-rich th>p{margin:0}
.cei-rich .selectedCell:after{content:"";position:absolute;inset:0;background:rgba(59,130,246,.18);pointer-events:none}
.cei-rich .tableWrapper{overflow-x:auto;max-width:100%}
.cei-rich-scroll{overflow-x:auto;max-width:100%}
.cei-rich .cei-math{display:inline-block;padding:0 3px;border-radius:5px;cursor:pointer;vertical-align:baseline}
.cei-rich .cei-math.is-selected{outline:2px solid #3b82f6;background:#dbeafe}
`

const ALLOWED = new Set(['p', 'br', 'strong', 'em', 'u', 's', 'sub', 'sup', 'code', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td'])
const SKIP = new Set(['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'template', 'noscript'])
const MAX_NODES = 5000

function convert(node: Node, key: string, budget: { n: number }): React.ReactNode {
  if (budget.n-- <= 0) return null
  if (node.nodeType === 3) return node.textContent
  if (node.nodeType !== 1) return null
  const el = node as Element
  const tag = el.tagName.toLowerCase()
  if (SKIP.has(tag)) return null
  if (tag === 'span') {                                   // formule : <span data-latex="…"> → KaTeX (MathText : trust désactivé, repli texte brut)
    const latex = (el.getAttribute('data-latex') || '').slice(0, 500)
    return latex ? <span key={key} className="cei-math-view"><MathText text={`\\(${latex}\\)`} /></span> : null
  }
  const kids: React.ReactNode[] = []
  el.childNodes.forEach((c, i) => { const k = convert(c, `${key}.${i}`, budget); if (k !== null && k !== undefined) kids.push(k) })
  if (!ALLOWED.has(tag)) return kids.length ? <React.Fragment key={key}>{kids}</React.Fragment> : null
  if (tag === 'br') return <br key={key} />
  const props: Record<string, unknown> = { key }
  if (tag === 'td' || tag === 'th') {
    for (const a of ['colspan', 'rowspan'] as const) {
      const n = parseInt(el.getAttribute(a) || '', 10)
      if (n > 1 && n <= 12) props[a === 'colspan' ? 'colSpan' : 'rowSpan'] = n
    }
  }
  return React.createElement(tag, props, ...kids)
}

/** HTML assaini du serveur → éléments React (sans injection de HTML). Vide si rien d'affichable. */
export function RichView({ html, style }: { html?: string | null; style?: React.CSSProperties }) {
  const nodes = React.useMemo(() => {
    if (!html || typeof html !== 'string') return null
    if (typeof DOMParser === 'undefined') return html.replace(/<[^>]*>/g, ' ')
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const budget = { n: MAX_NODES }
    const out: React.ReactNode[] = []
    doc.body.childNodes.forEach((c, i) => { const k = convert(c, `r${i}`, budget); if (k !== null && k !== undefined) out.push(k) })
    return out
  }, [html])
  if (!nodes || (Array.isArray(nodes) && !nodes.length)) return null
  return (
    <div className="cei-rich cei-rich-scroll" style={style}>
      <style>{RICH_CSS}</style>
      {nodes}
    </div>
  )
}

/** Version mise en forme d'une réponse (« pq_<num> »), lue dans les réponses brutes (chaîne JSON ou objet). '' si absente. */
export function richAnswerFor(rawAnswers: unknown, num: string | number): string {
  let d: unknown = rawAnswers
  if (typeof d === 'string') { try { d = JSON.parse(d) } catch { return '' } }
  if (!d || typeof d !== 'object') return ''
  const v = (d as Record<string, unknown>)[richKey(`pq_${num}`)]
  return typeof v === 'string' ? v : ''
}

/** Vrai si la copie contient au moins une réponse mise en forme. */
export function hasRichAnswers(rawAnswers: unknown): boolean {
  if (!rawAnswers) return false
  if (typeof rawAnswers === 'string') return rawAnswers.includes(RICH_SUFFIX)
  return Object.keys(rawAnswers as object).some(k => k.endsWith(RICH_SUFFIX))
}

/** Libellé d'une clé de réponse (pq_3 → « Question 3 », answer → « Réponse », 4521 → « Question 4521 »). */
function answerLabel(k: string): string {
  const m = k.match(/^pq_(\d+)(?:_(.+))?$/)
  if (m) return `Question ${m[1]}${m[2] ? ` — ${m[2]}` : ''}`
  if (k === 'answer' || k === 'reponse' || k === 'text' || k === 'content') return 'Réponse'
  return `Question ${k}`
}

/** Toutes les réponses d'une copie qui en contient à mise en forme, dans l'ordre des clés : zone de repli (« answer »), questions de banque (n° de question)
 *  et questions structurées. Chaque réponse enrichie est affichée telle que composée, les autres en texte. Les clés techniques (pièces jointes) sont ignorées. */
export function RichAnswersList({ raw }: { raw: unknown }) {
  let d: unknown = raw
  if (typeof d === 'string') { try { d = JSON.parse(d) } catch { return null } }
  if (!d || typeof d !== 'object') return null
  const o = d as Record<string, unknown>
  const keys = Object.keys(o).filter(k => !k.endsWith(RICH_SUFFIX) && !k.endsWith('_files') && typeof o[k] === 'string' && (o[k] as string).trim() !== '')
  keys.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  if (!keys.length) return null
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxHeight: 520, overflowY: 'auto' }}>
      {keys.map(k => {
        const rich = typeof o[richKey(k)] === 'string' ? (o[richKey(k)] as string) : ''
        return (
          <div key={k} style={{ border: '1px solid #e2e8f0', borderLeft: '4px solid #3b82f6', borderRadius: 8, padding: '10px 14px', background: '#f8fafc' }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: '#64748b', marginBottom: 4 }}>{answerLabel(k)}</div>
            {rich ? <RichView html={rich} style={{ fontSize: 15.5 }} /> : <div style={{ fontSize: 15.5, color: '#334155', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{String(o[k])}</div>}
          </div>
        )
      })}
    </div>
  )
}
