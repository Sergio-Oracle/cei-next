'use client'

/**
 * Éditeur à mise en forme pour les questions ouvertes (demande de la filière finance-comptabilité : tracer un tableau, mettre en gras,
 * souligner). TipTap (ProseMirror) restreint au strict nécessaire : gras, italique, souligné, listes, tableaux, annuler/rétablir.
 *
 * - Sortie : (html, texte). Un éditeur vide (ou un tableau sans aucun texte) donne '' des deux côtés — jamais « <p></p> ».
 *   Le serveur ré-assainit le HTML (liste fermée) et recalcule le texte brut : le client n'est jamais cru sur parole.
 * - Collage : converti en TEXTE SIMPLE (aucune mise en forme venue de l'extérieur) ; bloqué si l'examen interdit copier/coller
 *   (ProseMirror gère le presse-papiers lui-même, donc l'interdiction doit être appliquée ici, pas seulement au niveau du document).
 *   Les événements copy/paste/cut continuent d'être journalisés par l'écouteur global de la page d'examen.
 * - Déposer un contenu venu de l'extérieur dans la zone est refusé.
 */
import { useEffect, useRef, useState } from 'react'
import { useEditor, EditorContent, useEditorState } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { Table, TableRow, TableHeader, TableCell } from '@tiptap/extension-table'
import { Placeholder } from '@tiptap/extensions'
import { MathInline } from './MathInline'
import { RICH_CSS } from '@/lib/richHtml'

interface Props {
  value: string                                   // HTML (déjà assaini côté serveur) ou ''
  onChange: (html: string, text: string) => void
  placeholder?: string
  borderColor?: string                            // couleur de bordure au repos (vert quand répondu, comme la zone de texte simple)
  allowPaste?: boolean                            // l'examen autorise copier/coller
  minHeight?: number
  ariaLabel?: string
}

const MAX_TABLE_ROWS = 30
const MAX_TABLE_COLS = 10

/** Texte brut → HTML (une réponse déjà saisie avant l'activation de la mise en forme, ou restaurée sans sa version mise en forme). */
export function plainToHtml(text: string): string {
  if (!text || !text.trim()) return ''
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return text.split(/\r?\n/).map(l => `<p>${esc(l)}</p>`).join('')
}

const btn = (active: boolean, disabled = false): React.CSSProperties => ({
  minWidth: 34, height: 34, padding: '0 9px', border: '1px solid ' + (active ? '#93c5fd' : 'transparent'), borderRadius: 7,
  background: active ? '#dbeafe' : 'transparent', color: disabled ? '#cbd5e1' : active ? '#1d4ed8' : '#334155', fontSize: 15, fontWeight: 700,
  cursor: disabled ? 'not-allowed' : 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontFamily: 'inherit',
})
const sep = <span aria-hidden style={{ width: 1, alignSelf: 'stretch', background: '#e2e8f0', margin: '4px 4px' }} />

export default function RichAnswer({ value, onChange, placeholder, borderColor = '#e2e8f0', allowPaste = false, minHeight = 150, ariaLabel }: Props) {
  const [focus, setFocus] = useState(false)
  const [tableOpen, setTableOpen] = useState(false)
  const [rows, setRows] = useState('3')
  const [cols, setCols] = useState('3')
  const [header, setHeader] = useState(true)
  const [formula, setFormula] = useState<null | { latex: string; pos: number | null }>(null)   // panneau « Formule » (pos : nœud modifié, null : nouvelle formule)
  const mfHost = useRef<HTMLDivElement>(null)
  const mfRef = useRef<any>(null)
  const openFormulaRef = useRef<(latex: string, pos: number | null) => void>(() => {})
  const last = useRef(value)                      // dernière valeur émise ou reçue : évite de réécrire l'éditeur pendant la frappe
  const allowRef = useRef(allowPaste); allowRef.current = allowPaste
  const cbRef = useRef(onChange); cbRef.current = onChange

  const editor = useEditor({
    immediatelyRender: false,                     // Next.js : pas de rendu serveur de l'éditeur (évite l'écart d'hydratation)
    extensions: [
      StarterKit.configure({
        heading: false, blockquote: false, codeBlock: false, horizontalRule: false, strike: false, code: false, link: false, trailingNode: false,
      }),
      Table.configure({ resizable: false }), TableRow, TableHeader, TableCell,
      Placeholder.configure({ placeholder: placeholder || '' }),
      MathInline.configure({ onEdit: (latex, pos) => openFormulaRef.current(latex, pos) }),
    ],
    content: value || '',
    editorProps: {
      attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': ariaLabel || 'Votre réponse', class: 'cei-rich', style: `outline:none;min-height:${minHeight}px;padding:12px 14px;font-size:17px;` },
      handlePaste: (view, event) => {
        event.preventDefault()
        if (!allowRef.current) return true        // copier/coller interdit : l'écouteur global journalise et avertit
        const text = event.clipboardData?.getData('text/plain') ?? ''
        if (!text) return true
        const lines = text.replace(/\r\n?/g, '\n').split('\n')
        const { state, dispatch } = view
        if (lines.length === 1) { dispatch(state.tr.insertText(lines[0])); return true }
        const para = state.schema.nodes.paragraph
        const frag = lines.map(l => para.create(null, l ? state.schema.text(l) : undefined))
        dispatch(state.tr.replaceSelectionWith(frag.length ? frag[0] : para.create(), false).scrollIntoView())
        // un seul bloc remplacé ci-dessus ; les lignes suivantes sont insérées une à une pour rester dans le tableau/la liste en cours
        let pos = view.state.selection.to
        for (const n of frag.slice(1)) { view.dispatch(view.state.tr.insert(pos, n)); pos = view.state.selection.to }
        return true
      },
      handleDrop: (_v, _e, _s, moved) => !moved,  // refuse tout contenu venu de l'extérieur
      handleDOMEvents: {
        copy: (_v, e) => { if (allowRef.current) return false; e.preventDefault(); return true },
        cut: (_v, e) => { if (allowRef.current) return false; e.preventDefault(); return true },
      },
    },
    onUpdate: ({ editor: ed }) => {
      const text = ed.getText({ blockSeparator: '\n' })
      const html = /\S/.test(text) ? ed.getHTML() : ''
      last.current = html
      cbRef.current(html, html ? text : '')
    },
    onFocus: () => setFocus(true),
    onBlur: () => setFocus(false),
  })

  // Valeur modifiée de l'extérieur (restauration de la copie, reprise après coupure) : on réécrit l'éditeur, jamais pendant la frappe.
  useEffect(() => {
    if (!editor || value === last.current) return
    last.current = value
    editor.commands.setContent(value || '', { emitUpdate: false })
  }, [value, editor])

  const st = useEditorState({
    editor,
    selector: ({ editor: ed }) => ed ? {
      bold: ed.isActive('bold'), italic: ed.isActive('italic'), underline: ed.isActive('underline'),
      ul: ed.isActive('bulletList'), ol: ed.isActive('orderedList'), inTable: ed.isActive('table'),
      undo: ed.can().undo(), redo: ed.can().redo(), math: ed.isActive('mathInline'),
    } : null,
  })
  // Panneau de formule : l'éditeur visuel MathLive (comme pour les questions Maths / Programmation), chargé à la demande
  openFormulaRef.current = (latex, pos) => { setTableOpen(false); setFormula({ latex, pos }) }
  useEffect(() => {
    if (!formula) return
    let off = false
    ;(async () => {
      const { MathfieldElement } = await import('mathlive')
      if (off || !mfHost.current) return
      MathfieldElement.fontsDirectory = '/mathlive/fonts'          // polices servies par notre site
      MathfieldElement.soundsDirectory = null
      const mf: any = new MathfieldElement()
      mf.setAttribute('aria-label', 'Éditeur de formule')
      mf.style.cssText = 'display:block;width:100%;font-size:22px;padding:8px 12px;border:1.5px solid #cbd5e1;border-radius:8px;background:#fff'
      try { mf.menuItems = [] } catch {}
      mfHost.current.replaceChildren(mf); mfRef.current = mf
      if (formula.latex) { try { mf.setValue(formula.latex) } catch {} }
      setTimeout(() => { try { mf.focus() } catch {} }, 50)
    })()
    return () => { off = true; try { mfRef.current?.remove() } catch {}; mfRef.current = null }
  }, [formula])   // eslint-disable-line react-hooks/exhaustive-deps
  const applyFormula = () => {
    if (!editor || !formula) return
    const latex = String(mfRef.current?.getValue?.('latex') ?? '').trim().slice(0, 500)
    if (formula.pos !== null) {
      const pos = formula.pos
      if (latex) editor.chain().focus().command(({ tr }) => { tr.setNodeMarkup(pos, undefined, { latex }); return true }).run()
      else editor.chain().focus().deleteRange({ from: pos, to: pos + 1 }).run()
    } else if (latex) {
      editor.chain().focus().insertContent({ type: 'mathInline', attrs: { latex } }).insertContent(' ').run()
    }
    setFormula(null)
  }
  const toggleFormula = () => {
    if (!editor) return
    const sel: any = editor.state.selection
    if (sel.node?.type?.name === 'mathInline') { setTableOpen(false); setFormula({ latex: sel.node.attrs.latex, pos: sel.from }); return }
    setTableOpen(false); setFormula(f => f ? null : { latex: '', pos: null })
  }
  const num = (s: string, min: number, max: number, dflt: number) => { const n = parseInt(s, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt }
  const run = (fn: () => void) => (e: React.MouseEvent) => { e.preventDefault(); fn(); editor?.view.focus() }   // mousedown : garde le curseur dans l'éditeur

  if (!editor) return <div style={{ minHeight: minHeight + 48, border: `1.5px solid ${borderColor}`, borderRadius: 8, background: '#f8fafc' }} aria-busy />
  // Une chaîne TipTap EXÉCUTE ses commandes dès qu'on les appelle (même sans run()) : elle doit être créée au clic, jamais pendant le rendu
  // (sinon chaque rendu redonne le focus à l'éditeur et vole la saisie des champs du tableau).
  const c = () => editor.chain().focus()
  const tbl = st?.inTable
  return (
    <div style={{ border: `1.5px solid ${focus ? '#3b82f6' : borderColor}`, borderRadius: 8, background: '#fff', overflow: 'hidden' }}>
      <style>{RICH_CSS}{`.cei-rich p.is-editor-empty:first-child::before{content:attr(data-placeholder);color:#94a3b8;float:left;height:0;pointer-events:none}`}</style>
      <div role="toolbar" aria-label="Mise en forme" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, padding: '6px 8px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
        <button type="button" title="Gras (Ctrl+B)" aria-label="Gras" aria-pressed={!!st?.bold} onMouseDown={run(() => c().toggleBold().run())} style={btn(!!st?.bold)}><i className="fas fa-bold" aria-hidden /></button>
        <button type="button" title="Italique (Ctrl+I)" aria-label="Italique" aria-pressed={!!st?.italic} onMouseDown={run(() => c().toggleItalic().run())} style={btn(!!st?.italic)}><i className="fas fa-italic" aria-hidden /></button>
        <button type="button" title="Souligné (Ctrl+U)" aria-label="Souligné" aria-pressed={!!st?.underline} onMouseDown={run(() => c().toggleUnderline().run())} style={btn(!!st?.underline)}><i className="fas fa-underline" aria-hidden /></button>
        {sep}
        <button type="button" title="Liste à puces" aria-label="Liste à puces" aria-pressed={!!st?.ul} onMouseDown={run(() => c().toggleBulletList().run())} style={btn(!!st?.ul)}><i className="fas fa-list-ul" aria-hidden /></button>
        <button type="button" title="Liste numérotée" aria-label="Liste numérotée" aria-pressed={!!st?.ol} onMouseDown={run(() => c().toggleOrderedList().run())} style={btn(!!st?.ol)}><i className="fas fa-list-ol" aria-hidden /></button>
        {sep}
        <button type="button" title={st?.math ? 'Modifier la formule sélectionnée' : 'Insérer une formule'} aria-label="Formule" aria-expanded={!!formula} aria-pressed={!!st?.math}
          onMouseDown={e => { e.preventDefault(); toggleFormula() }} style={btn(!!formula || !!st?.math)}><i className="fas fa-square-root-variable" aria-hidden /> Formule</button>
        <button type="button" title="Insérer un tableau" aria-label="Insérer un tableau" aria-expanded={tableOpen} disabled={!!tbl}
          onMouseDown={e => { e.preventDefault(); if (!tbl) { setFormula(null); setTableOpen(o => !o) } }} style={btn(tableOpen, !!tbl)}><i className="fas fa-table" aria-hidden /> Tableau</button>
        {tbl && (<>
          <button type="button" title="Ajouter une ligne en dessous" onMouseDown={run(() => c().addRowAfter().run())} style={btn(false)}><i className="fas fa-plus" aria-hidden /> Ligne</button>
          <button type="button" title="Supprimer la ligne" onMouseDown={run(() => c().deleteRow().run())} style={btn(false)}><i className="fas fa-minus" aria-hidden /> Ligne</button>
          <button type="button" title="Ajouter une colonne à droite" onMouseDown={run(() => c().addColumnAfter().run())} style={btn(false)}><i className="fas fa-plus" aria-hidden /> Colonne</button>
          <button type="button" title="Supprimer la colonne" onMouseDown={run(() => c().deleteColumn().run())} style={btn(false)}><i className="fas fa-minus" aria-hidden /> Colonne</button>
          <button type="button" title="Supprimer le tableau" onMouseDown={run(() => c().deleteTable().run())} style={{ ...btn(false), color: '#b91c1c' }}><i className="fas fa-trash" aria-hidden /> Tableau</button>
        </>)}
        <span style={{ flex: 1 }} />
        <button type="button" title="Annuler (Ctrl+Z)" aria-label="Annuler" disabled={!st?.undo} onMouseDown={run(() => c().undo().run())} style={btn(false, !st?.undo)}><i className="fas fa-rotate-left" aria-hidden /></button>
        <button type="button" title="Rétablir (Ctrl+Y)" aria-label="Rétablir" disabled={!st?.redo} onMouseDown={run(() => c().redo().run())} style={btn(false, !st?.redo)}><i className="fas fa-rotate-right" aria-hidden /></button>
      </div>
      {tableOpen && !tbl && (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, padding: '10px 12px', background: '#eff6ff', borderBottom: '1px solid #bfdbfe', fontSize: 15 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>Lignes
            <input type="text" inputMode="numeric" value={rows} onChange={e => setRows(e.target.value.replace(/\D/g, '').slice(0, 2))} onBlur={() => setRows(String(num(rows, 1, MAX_TABLE_ROWS, 3)))}
              aria-label="Nombre de lignes" style={{ width: 56, padding: '5px 8px', border: '1px solid #93c5fd', borderRadius: 6, fontSize: 15 }} /></label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>Colonnes
            <input type="text" inputMode="numeric" value={cols} onChange={e => setCols(e.target.value.replace(/\D/g, '').slice(0, 2))} onBlur={() => setCols(String(num(cols, 1, MAX_TABLE_COLS, 3)))}
              aria-label="Nombre de colonnes" style={{ width: 56, padding: '5px 8px', border: '1px solid #93c5fd', borderRadius: 6, fontSize: 15 }} /></label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input type="checkbox" checked={header} onChange={e => setHeader(e.target.checked)} style={{ width: 'auto' }} /> Première ligne en en-tête</label>
          <button type="button" onMouseDown={e => { e.preventDefault()
              const r = num(rows, 1, MAX_TABLE_ROWS, 3), k = num(cols, 1, MAX_TABLE_COLS, 3)
              setRows(String(r)); setCols(String(k))
              editor.chain().focus().insertTable({ rows: r, cols: k, withHeaderRow: header }).run(); setTableOpen(false) }}
            style={{ padding: '7px 16px', background: '#2563eb', color: '#fff', border: 'none', borderRadius: 7, fontWeight: 700, fontSize: 15, cursor: 'pointer' }}>Insérer</button>
          <button type="button" onMouseDown={e => { e.preventDefault(); setTableOpen(false) }}
            style={{ padding: '7px 12px', background: 'transparent', color: '#475569', border: 'none', fontSize: 15, cursor: 'pointer' }}>Annuler</button>
        </div>
      )}
      {formula && (
        <div style={{ padding: '10px 12px', background: '#eff6ff', borderBottom: '1px solid #bfdbfe' }}>
          <div style={{ fontSize: 14, color: '#1e40af', marginBottom: 6, fontWeight: 600 }}>
            {formula.pos !== null ? 'Modifiez la formule' : 'Composez votre formule'}, puis cliquez sur « {formula.pos !== null ? 'Enregistrer' : 'Insérer'} » (le clavier mathématique s&apos;ouvre avec l&apos;icône du clavier).
          </div>
          <div ref={mfHost} style={{ minHeight: 48 }}>Chargement de l&apos;éditeur de formule…</div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button type="button" onMouseDown={e => { e.preventDefault(); applyFormula() }}
              style={{ padding: '7px 16px', background: '#2563eb', color: '#fff', border: 'none', borderRadius: 7, fontWeight: 700, fontSize: 15, cursor: 'pointer' }}>{formula.pos !== null ? 'Enregistrer' : 'Insérer'}</button>
            <button type="button" onMouseDown={e => { e.preventDefault(); setFormula(null); editor.view.focus() }}
              style={{ padding: '7px 12px', background: 'transparent', color: '#475569', border: 'none', fontSize: 15, cursor: 'pointer' }}>Annuler</button>
          </div>
        </div>
      )}
      <EditorContent editor={editor} />
    </div>
  )
}
