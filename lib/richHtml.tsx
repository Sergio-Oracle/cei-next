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
