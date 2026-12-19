'use client'

/**
 * Formule dans une réponse à mise en forme : nœud TipTap « en ligne » indivisible qui garde le LaTeX et l'affiche avec KaTeX
 * (le même moteur que les énoncés : MathText). Sérialisation : <span data-latex="…">\(…\)</span> — le serveur ne conserve que cette forme
 * (LaTeX re-généré depuis data-latex, borné) et le texte brut de la réponse contient \(…\), ce que lisent l'IA et l'affichage existant.
 */
import { Node, mergeAttributes } from '@tiptap/core'
import katex from 'katex'

export interface MathInlineOptions { onEdit: (latex: string, pos: number) => void }

export const MathInline = Node.create<MathInlineOptions>({
  name: 'mathInline',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,
  addOptions() { return { onEdit: () => {} } },
  addAttributes() {
    return { latex: { default: '', parseHTML: el => el.getAttribute('data-latex') || '', renderHTML: a => ({ 'data-latex': a.latex }) } }
  },
  parseHTML() { return [{ tag: 'span[data-latex]' }] },
  renderHTML({ node, HTMLAttributes }) { return ['span', mergeAttributes(HTMLAttributes), `\\(${node.attrs.latex}\\)`] },
  renderText({ node }) { return `\\(${node.attrs.latex}\\)` },
  addNodeView() {
    const opts = this.options
    return ({ node, getPos }) => {
      const dom = document.createElement('span')
      dom.className = 'cei-math'
      dom.setAttribute('data-latex', node.attrs.latex)
      dom.contentEditable = 'false'
      dom.title = 'Double-clic pour modifier la formule'
      try { katex.render(node.attrs.latex, dom, { throwOnError: true, strict: 'ignore', trust: false, output: 'htmlAndMathml', maxExpand: 1000 }) }
      catch { dom.textContent = node.attrs.latex }          // formule invalide : le LaTeX tel qu'écrit, jamais un message technique
      dom.addEventListener('dblclick', e => { e.preventDefault(); const p = typeof getPos === 'function' ? getPos() : undefined; if (typeof p === 'number') opts.onEdit(node.attrs.latex, p) })
      return {
        dom,
        update: n => n.type === node.type && n.attrs.latex === node.attrs.latex,
        selectNode() { dom.classList.add('is-selected') },
        deselectNode() { dom.classList.remove('is-selected') },
      }
    }
  },
})
