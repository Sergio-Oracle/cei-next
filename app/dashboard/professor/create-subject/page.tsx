'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import api from '@/lib/api'
import SubjectChat, { type ChatDraft } from '@/components/shared/SubjectChat'
import { useToast } from '@/contexts/ToastContext'
import { AI_TIMEOUT_MS } from '@/lib/api'
import { useSubjectUpload, type QTypes } from '@/hooks/useSubjectUpload'
import { useQuestionBank, BankQuestion } from '@/hooks/useQuestionBank'
import SearchableSelect from '@/components/ui/SearchableSelect'
import { errMsg } from '@/lib/errors'
import { MathText } from '@/components/shared/MathText'
import MathPreview from '@/components/shared/MathPreview'
import { fitTitle } from '@/lib/format'

/* ── Types ────────────────────────────────────────────────────── */
interface ECItem {
  id: number; code: string; name: string
  ue_code?: string; ue_id?: number; ue_name?: string
  formation_id?: number; formation_name?: string; formation_level?: string
  pole_id?: number; pole_code?: string; pole_name?: string
}
interface FormationItem { id: number; code: string; name: string; level: string; pole_id?: number; pole_code?: string; pole_name?: string }

const poleColor = (_code?: string | null) => '#3b82f6'
interface BasketVersion { label: string; content: string; rubric: string }

type Mode = 'upload' | 'bank'

const TYPE_LABELS: Record<string, string>  = { qcm: 'QCU', qcm_multi: 'QCM', vf: 'Vrai/Faux', open: 'Ouvert', subopen: 'Sous-questions', appariement: 'Appariement', code: 'Maths / Code' }
const TYPE_COLORS: Record<string, { bg: string; fg: string }> = {
  qcm:         { bg: '#dbeafe', fg: '#1d4ed8' },
  qcm_multi:   { bg: '#f0fdfa', fg: '#0d9488' },
  vf:          { bg: '#dcfce7', fg: '#15803d' },
  open:        { bg: '#fef9c3', fg: '#854d0e' },
  subopen:     { bg: '#fee2e2', fg: '#b91c1c' },
  appariement: { bg: '#fdf2f8', fg: '#be185d' },
  code:        { bg: '#ffedd5', fg: '#c2410c' },
}
const BLOOM_LEVELS = ['Connaissance','Compréhension','Application','Analyse','Synthèse','Évaluation']

/* ── Page ─────────────────────────────────────────────────────── */
export default function ProfessorCreateSubjectPage() {
  const router  = useRouter()
  const { error: toastErr, success: toastOk } = useToast()
  const fileRef = useRef<HTMLInputElement>(null)

  /* ── shared ── */
  const [allEcs,     setAllEcs]     = useState<ECItem[]>([])
  const [formations, setFormations] = useState<FormationItem[]>([])
  const [dataReady,  setDataReady]  = useState(false)
  const [mode,       setMode]       = useState<Mode>('upload')

  /* ── upload form ── */
  const [title,           setTitle]           = useState('')
  const [ecId,            setEcId]            = useState('')
  const [filterPole,      setFilterPole]      = useState('')
  const [filterFormation, setFilterFormation] = useState('')
  const [filterLevel,     setFilterLevel]     = useState('')
  const [files,           setFiles]           = useState<File[]>([])
  const [finishing, setFinishing] = useState(false)
  const [mediaMarker, setMediaMarker] = useState('')
  const [mediaBusy, setMediaBusy] = useState(false)
  const [qTypes, setQTypes] = useState<QTypes>({ qcm: true, open: true, vf: false, association: false, tri: false, ordre: false, trous: false, court: false, numerique: false, cloze: false, calculee: false, zones: false })
  // Atelier CEI 7/08 — le barème n'est plus laissé entièrement à l'IA :
  // l'enseignant choisit le total ET peut rédiger le barème lui-même
  // (mode manuel = squelette vierge à compléter, plutôt que généré par l'IA).
  const [rubricMode,  setRubricMode]  = useState<'ai' | 'manual'>('ai')
  const [totalPoints, setTotalPoints] = useState(20)
  const [expectedQ, setExpectedQ] = useState('')
  const [counting, setCounting] = useState(false)

  /* ── basket ── */
  const [basket,      setBasket]      = useState<BasketVersion[]>([])
  const [showCompare, setShowCompare] = useState(false)

  /* ── bank save modal ── */
  const [showBankModal, setShowBankModal] = useState(false)
  const [bankSaveType,  setBankSaveType]  = useState<'open'|'qcm'|'vf'>('open')
  const [bankSaveBloom, setBankSaveBloom] = useState('')
  const [bankSaveEc,    setBankSaveEc]    = useState('')
  const [bankSaving,    setBankSaving]    = useState(false)

  /* ── bank browser ── */
  const [bankSel,      setBankSel]      = useState<Set<number>>(new Set())
  const [bankSearch,   setBankSearch]   = useState('')
  const [bankTypeF,    setBankTypeF]    = useState('')
  const [bankPoleF,    setBankPoleF]    = useState('')
  const [bankFormF,    setBankFormF]    = useState('')
  const [bankUeF,      setBankUeF]      = useState('')
  const [bankEcF,      setBankEcF]      = useState('')
  const [showAssemble, setShowAssemble] = useState(false)
  const [asmTitle,     setAsmTitle]     = useState('Examen Assemblé')
  const [asmDuration,  setAsmDuration]  = useState('60')
  const [asmLevel,     setAsmLevel]     = useState('Licence 3')
  const [asmEc,        setAsmEc]        = useState('')
  const [assembling,   setAssembling]   = useState(false)
  const [preview,      setPreview]      = useState<BankQuestion | null>(null)

  /* ── hooks ── */
  const {
    uploading, phase, progress, created, editContent, editRubric, dragOver,
    setEditContent, setEditRubric, setDragOver, setCreated,
    upload, reset: resetUpload,
  } = useSubjectUpload(
    () => { setBankSaveEc(ecId) },
    (msg) => toastErr(msg),
    (dups) => toastErr(`${dups.length} question(s) du document ressemble(nt) fortement à des questions déjà présentes dans la banque (${dups[0].similarity}% similaire)`),
  )

  /* ── Terminer / Annuler : le sujet est enregistré dès le dépôt (brouillon sans perte) ; Terminer enregistre aussi les
        modifications du texte et du barème, Annuler le supprime. ── */
  const dirty = !!created && (editContent !== (created.content ?? '') || editRubric !== (created.rubric ?? ''))
  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  async function countQuestions() {
    if (!files.length) return
    setCounting(true)
    try {
      const fd = new FormData(); files.forEach(f => fd.append('files', f))
      const r = await api.upload<{ questions: number; declared?: number | null; by_type?: Record<string, number> }>('/api/subjects/count-questions', fd, 'POST', { timeoutMs: 120000 })
      setExpectedQ(String(r.questions))
      toastOk(`${r.questions} question(s) reconnue(s) dans votre fichier${r.declared ? ` (le document en annonce ${r.declared})` : ''}`)
    } catch (e: unknown) { toastErr(errMsg(e) || 'Comptage impossible') } finally { setCounting(false) }
  }

  /* Assistant IA (discussion) : le brouillon retenu devient un sujet enregistré, modifiable comme après un import. */
  async function adoptChatDraft(d: ChatDraft) {
    try {
      const res = await api.post<{ subject: any }>('/api/subjects', {
        title: (d.title || title || 'Sujet (assistant IA)').slice(0, 200), content: d.content, rubric: d.rubric || '',
        ec_id: ecId ? parseInt(ecId, 10) : null,
      })
      setCreated(res.subject); setEditContent(res.subject.content || ''); setEditRubric(res.subject.rubric || '')
      toastOk(`Sujet créé avec l'assistant — ${d.report.questions} question(s). Vérifiez-le avant de le valider.`)
    } catch (e: unknown) { toastErr(errMsg(e) || 'Création du sujet impossible (choisissez un EC si nécessaire)') }
  }

  function resetForm() { setCreated(null); setTitle(''); setFiles([]); setEcId(''); setEditContent(''); setEditRubric(''); setMediaMarker('') }
  async function handleFinish() {
    if (!created) return
    setFinishing(true)
    try {
      if (dirty) await api.put(`/api/subjects/${created.id}`, { title: created.title, content: editContent, rubric: editRubric })
      toastOk(dirty ? 'Sujet enregistré avec vos modifications' : 'Sujet enregistré')
      router.push('/dashboard/professor/subjects')
    } catch (e: unknown) { toastErr(errMsg(e) || "Enregistrement impossible") }
    finally { setFinishing(false) }
  }
  async function handleCancelSubject() {
    if (!created) return
    if (!window.confirm('Annuler ce sujet ? Il sera supprimé définitivement, avec son barème.')) return
    try { await api.delete(`/api/subjects/${created.id}`); toastOk('Sujet annulé et supprimé'); resetForm() }
    catch (e: unknown) { toastErr(errMsg(e) || 'Suppression impossible') }
  }


  const { questions: bankQ, loading: bankLoading, saveQuestion, deleteQuestion, refresh: refreshBank } = useQuestionBank()

  /* ── load shared data ── */
  useEffect(() => {
    Promise.all([api.get<ECItem[]>('/api/ecs'), api.get<FormationItem[]>('/api/formations')])
      .then(([ecs, fms]) => {
        const list = Array.isArray(ecs) ? ecs : []
        setAllEcs(list); setFormations(Array.isArray(fms) ? fms : [])
        // Présélectionne Pôle/Formation sur les VRAIES affectations du prof —
        // sans ça, un Pôle/Formation resté sur une valeur périmée masque
        // silencieusement l'EC qu'on vient de lui assigner.
        if (list.length > 0 && list[0].pole_id) {
          setFilterPole(String(list[0].pole_id))
          if (list[0].formation_id) setFilterFormation(String(list[0].formation_id))
        }
      })
      .catch(e => toastErr(e.message || 'Erreur chargement'))
      .finally(() => setDataReady(true))
  }, []) // eslint-disable-line

  /* ── reload bank when entering bank mode ── */
  useEffect(() => { if (mode === 'bank') refreshBank() }, [mode]) // eslint-disable-line

  /* ── derived ── */
  const uniquePoles  = Array.from(new Map(formations.filter(f=>f.pole_id).map(f=>[f.pole_id,{id:f.pole_id!,code:f.pole_code!,name:f.pole_name!}])).values())
  const uniqueLevels = Array.from(new Set(allEcs.filter(e=>!filterPole||String(e.pole_id)===filterPole).map(e => e.formation_level).filter(Boolean))) as string[]
  const filteredForms = formations.filter(f => !filterPole || String(f.pole_id) === filterPole)
  const filteredEcs  = allEcs.filter(ec => {
    if (filterPole      && String(ec.pole_id)       !== filterPole)      return false
    if (filterFormation && String(ec.formation_id) !== filterFormation) return false
    if (filterLevel     && ec.formation_level      !== filterLevel)     return false
    return true
  })

  const bankPoles      = Array.from(new Map(bankQ.filter(q=>q.pole_id).map(q=>[q.pole_id,{id:q.pole_id!,code:q.pole_code||'',name:q.pole_name||''}])).values())
  const bankFormations = Array.from(new Map(bankQ.filter(q=>q.formation_id&&(!bankPoleF||String(q.pole_id)===bankPoleF)).map(q=>[q.formation_id,{id:q.formation_id!,name:q.formation_name||''}])).values())
  const bankUes        = Array.from(new Map(bankQ.filter(q=>q.ue_id&&(!bankFormF||String(q.formation_id)===bankFormF)).map(q=>[q.ue_id,{id:q.ue_id!,code:q.ue_code||'',name:q.ue_name||''}])).values())
  const bankEcs        = Array.from(new Map(bankQ.filter(q=>q.ec_id&&(!bankUeF||String(q.ue_id)===bankUeF)).map(q=>[q.ec_id,{id:q.ec_id!,code:q.ec_code||'',name:q.ec_name||''}])).values())
  const bankFiltered   = bankQ.filter(q => {
    if (bankPoleF && String(q.pole_id)       !== bankPoleF) return false
    if (bankTypeF && q.question_type         !== bankTypeF) return false
    if (bankFormF && String(q.formation_id)  !== bankFormF) return false
    if (bankUeF   && String(q.ue_id)         !== bankUeF)   return false
    if (bankEcF   && String(q.ec_id)         !== bankEcF)   return false
    if (bankSearch) { const s = bankSearch.toLowerCase(); if (!q.title.toLowerCase().includes(s) && !(q.ec_name||'').toLowerCase().includes(s)) return false }
    return true
  })
  const asmEcOptions = Array.from(new Map(bankQ.filter(q=>bankSel.has(q.id)&&q.ec_id).map(q=>[q.ec_id,{id:q.ec_id!,label:`${q.ue_code?q.ue_code+' › ':''}${q.ec_code||''} — ${q.ec_name||''}`}])).values())

  /* ── determine bank type from form selection ── */
  function typeFromSelection(): 'qcm' | 'vf' | 'open' {
    if (qTypes.qcm) return 'qcm'
    if (qTypes.vf)  return 'vf'
    return 'open'
  }

  function openBankModal() {
    setBankSaveType(typeFromSelection())
    setShowBankModal(true)
  }

  /* ── file handlers ── */
  function handleDrop(e: React.DragEvent) { e.preventDefault(); setDragOver(false); const fs=Array.from(e.dataTransfer.files); if(fs.length) setFiles(p=>[...p,...fs]) }
  function removeFile(idx: number) { setFiles(p => p.filter((_, i) => i !== idx)); if (fileRef.current) fileRef.current.value = '' }
  function clearFile() { setFiles([]); if (fileRef.current) fileRef.current.value = '' }

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault()
    if (!title.trim())    { toastErr('Le titre est requis'); return }
    if (!files.length)    { toastErr('Sélectionnez au moins un fichier'); return }
    await upload({ title, ecId, qTypes, files, rubricMode, totalPoints, expectedQuestions: parseInt(expectedQ,10) > 0 ? parseInt(expectedQ,10) : undefined })
  }

  /* ── basket ── */
  function addToBasket() {
    if (!created) return
    const label = `Version ${basket.length + 1} — ${new Date().toLocaleTimeString('fr-FR')}`
    setBasket(p => [...p, { label, content: editContent, rubric: editRubric }])
    toastOk('Version ajoutée au panier')
  }
  function removeFromBasket(i: number) { setBasket(p => p.filter((_, j) => j !== i)) }

  /* ── bank save ── */
  async function handleBankSave() {
    if (!editContent.trim()) { toastErr('Aucun contenu à sauvegarder'); return }
    setBankSaving(true)
    try {
      const contentLines = editContent.split('\n')
      const titleLine = contentLines.map(l=>l.replace(/^#+\s*/,'').replace(/^[\s═─━=\-_*]+$/,'').trim()).find(l=>l.length>2) || created?.title || 'Question'
      const res = await saveQuestion({
        title: fitTitle(titleLine),
        content: editContent,
        rubric:  editRubric,
        question_type: bankSaveType,
        bloom_level:   bankSaveBloom || undefined,
        ec_id: bankSaveEc ? parseInt(bankSaveEc) : null,
      })
      if (res.duplicates && res.duplicates.length > 0) {
        toastOk(`Sauvegardé — Doublon probable détecté (${res.duplicates[0].similarity}% similaire à "${res.duplicates[0].title}")`)
      } else {
        toastOk('Sauvegardé dans la banque de questions')
      }
      setShowBankModal(false)
    } catch (err: unknown) { toastErr(errMsg(err) || 'Erreur sauvegarde banque') }
    finally { setBankSaving(false) }
  }

  /* ── bank browser ── */
  function bankToggle(id: number) { setBankSel(p=>{ const n=new Set(p); n.has(id)?n.delete(id):n.add(id); return n }) }
  function bankSelectAll()        { setBankSel(new Set(bankFiltered.map(q=>q.id))) }
  function bankClearAll()         { setBankSel(new Set()) }

  async function handleAssemble() {
    if (!asmTitle.trim()) { toastErr('Le titre est requis'); return }
    const ids = Array.from(bankSel)
    if (!ids.length) { toastErr('Sélectionnez au moins une question'); return }
    setAssembling(true)
    try {
      const res = await api.post<{ success: boolean; subject: { id:number; title:string; content?:string; rubric?:string; created_at?:string|null }; duplicates?: { similarity: number; titles: string[] }[] }>('/api/question_bank/assemble', {
        question_ids: ids, title: asmTitle,
        duration: parseInt(asmDuration)||60, student_level: asmLevel,
        ec_id: asmEc ? parseInt(asmEc) : null,
      })
      if (res.duplicates && res.duplicates.length > 0) {
        toastErr(`Sujet créé, mais ${res.duplicates.length} question(s) sélectionnée(s) se ressemblent fortement (${res.duplicates[0].similarity}% — "${res.duplicates[0].titles[0]}")`)
      } else {
        toastOk(`Sujet "${asmTitle}" créé — ${ids.length} question(s).`)
      }
      setShowAssemble(false); setBankSel(new Set())
      setCreated(res.subject)
      setEditContent(res.subject.content || '')
      setEditRubric(res.subject.rubric || '')
      setMode('upload')
    } catch (err: unknown) { toastErr(errMsg(err) || 'Erreur création') }
    finally { setAssembling(false) }
  }

  async function deleteBankQ(id: number) {
    if (!confirm('Supprimer cette question de la banque ?')) return
    try {
      await deleteQuestion(id)
      setBankSel(p=>{ const n=new Set(p); n.delete(id); return n })
      toastOk('Question supprimée')
    } catch (err: unknown) { toastErr(errMsg(err)||'Erreur') }
  }

  /* ═══════════════════════════════════════════════════════════════
   * PROCESSING SCREEN
   * ═══════════════════════════════════════════════════════════════ */
  if (uploading) {
    const phases = [
      { icon: 'fa-file-arrow-up',    label: 'Extraction du contenu du fichier',   desc: 'Lecture et analyse du document' },
      { icon: 'fa-magnifying-glass', label: 'Analyse des questions et structure',  desc: 'Identification des types et niveaux' },
      { icon: 'fa-sliders',          label: 'Génération du barème de notation',    desc: 'Calcul automatique des points par question' },
    ]
    return (
      <div>
        <div className="page-header">
          <div>
            <h2 style={{ display:'flex', alignItems:'center', gap:10 }}>
              <i className="fas fa-file-circle-plus" style={{ color:'var(--primary)' }} />Créer un Sujet d&apos;Examen
            </h2>
            <p>Uploadez un fichier ou assemblez des questions depuis la banque</p>
          </div>
        </div>
        <div style={{ maxWidth:560, margin:'0 auto' }}>
          <div style={{ background:'var(--surface)', borderRadius:16, border:'1px solid var(--border)', overflow:'hidden', boxShadow:'var(--shadow-md)' }}>
            <div style={{ background:'var(--primary)', padding:'28px 28px 24px', textAlign:'center' }}>
              <div style={{ width:60, height:60, borderRadius:14, background:'rgba(255,255,255,.15)', display:'flex', alignItems:'center', justifyContent:'center', margin:'0 auto 14px' }}>
                <i className="fas fa-robot" style={{ fontSize:29, color:'#fff' }} />
              </div>
              <h3 style={{ margin:0, fontSize:20.5, fontWeight:700, color:'#fff' }}>Analyse IA en cours…</h3>
              <p style={{ margin:'6px 0 0', color:'rgba(255,255,255,.75)', fontSize:15.5 }}>
                L&apos;IA analyse votre fichier et génère le barème de notation
              </p>
            </div>
            <div style={{ padding:'24px 28px', display:'flex', flexDirection:'column', gap:10 }}>
              {phases.map((p, i) => {
                const pNum   = i + 1
                const isDone = phase > pNum || phase === 4
                const isActive = phase === pNum
                return (
                  <div key={p.icon} style={{ display:'flex', alignItems:'center', gap:14, padding:'14px 16px', background: isDone ? '#f0fdf4' : 'var(--background)', borderRadius:12, border:`1px solid ${isDone ? '#bbf7d0' : isActive ? 'var(--primary)' : 'var(--border)'}`, transition:'all .4s' }}>
                    <div style={{ width:40, height:40, borderRadius:10, flexShrink:0, display:'flex', alignItems:'center', justifyContent:'center', background: isDone ? '#dcfce7' : isActive ? '#eff6ff' : 'var(--surface)', border:`1px solid ${isDone ? '#bbf7d0' : isActive ? '#bfdbfe' : 'var(--border)'}` }}>
                      {isDone
                        ? <i className="fas fa-check" style={{ fontSize:18, color:'#16a34a' }} />
                        : isActive
                          ? <i className={`fas ${p.icon} fa-spin`} style={{ fontSize:17, color:'var(--primary)' }} />
                          : <i className={`fas ${p.icon}`} style={{ fontSize:17, color:'var(--text-muted)' }} />
                      }
                    </div>
                    <div style={{ flex:1 }}>
                      <div style={{ fontSize:17, fontWeight: isActive||isDone ? 600 : 400, color: isDone ? '#15803d' : isActive ? 'var(--primary)' : 'var(--text-muted)' }}>{p.label}</div>
                      <div style={{ fontSize:14.5, color:'var(--text-muted)', marginTop:2 }}>{p.desc}</div>
                    </div>
                    {isActive && (
                      <div style={{ display:'flex', gap:3, flexShrink:0 }}>
                        {[0,1,2].map(d => (
                          <span key={d} style={{ width:6, height:6, borderRadius:'50%', background:'var(--primary)', display:'inline-block', animation:`dot-pulse 1.2s ${d*0.2}s ease-in-out infinite` }} />
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            <div style={{ padding:'0 28px 24px' }}>
              <div style={{ height:6, background:'var(--border)', borderRadius:99, overflow:'hidden' }}>
                <div style={{ height:'100%', borderRadius:99, background:'var(--primary)', transition:'width .6s ease', width: phase===1?'20%': phase===2?'50%': phase===3?`${55 + (progress && progress.stage==='rubric' && progress.total>0 ? Math.round(35*progress.done/progress.total) : 0)}%`: phase===4?'100%':'5%' }} />
              </div>
              <div style={{ marginTop:8, fontSize:14.5, color:'var(--text-muted)', textAlign:'center' }}>
                {phase===1?'Extraction en cours…': phase===2?'Analyse en cours…': phase===3?(progress && progress.stage==='rubric' && progress.total>1 ? `Génération du barème : lot ${Math.min(progress.done + 1, progress.total)} sur ${progress.total}…` : progress && progress.stage==='finalize' ? 'Vérifications finales…' : 'Génération du barème…'): 'Finalisation…'}
              </div>
            </div>
          </div>
        </div>
        <style>{`@keyframes dot-pulse { 0%,100%{opacity:.3;transform:scale(1)} 50%{opacity:1;transform:scale(1.3)} }`}</style>
      </div>
    )
  }

  /* ═══════════════════════════════════════════════════════════════
   * RESULT SCREEN
   * ═══════════════════════════════════════════════════════════════ */
  if (created) return (
    <div>
      <div className="page-header">
        <div>
          <h2 style={{ display:'flex', alignItems:'center', gap:10 }}>
            <i className="fas fa-file-circle-plus" style={{ color:'var(--primary)' }} />Créer un Sujet d&apos;Examen
          </h2>
          <p>Uploadez un fichier ou assemblez des questions depuis la banque</p>
        </div>
      </div>
      <div style={{ maxWidth:900, margin:'0 auto' }}>
        <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:18, flexWrap:'wrap', gap:10 }}>
          <div style={{ display:'flex', alignItems:'center', gap:10 }}>
            <div style={{ width:38, height:38, background:'#dcfce7', borderRadius:10, display:'flex', alignItems:'center', justifyContent:'center' }}>
              <i className="fas fa-circle-check" style={{ color:'#16a34a', fontSize:22 }} />
            </div>
            <div>
              <div style={{ fontWeight:700, fontSize:19 }}>Sujet créé avec succès</div>
              <div style={{ fontSize:15.5, color:'var(--text-muted)' }}>Barème généré automatiquement par l&apos;IA — modifiable ci-dessous</div>
            </div>
          </div>
          <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
            <button onClick={() => router.push('/dashboard/professor/subjects')} className="btn btn-secondary" style={{ fontSize:14.5 }}>
              <i className="fas fa-list" /> Voir les sujets
            </button>
            <button onClick={() => { setCreated(null); setTitle(''); setFiles([]); setEcId(''); setEditContent(''); setEditRubric('') }} className="btn btn-primary" style={{ fontSize:14.5 }}>
              <i className="fas fa-plus" /> Créer un autre
            </button>
          </div>
        </div>

        <SubjectChat storageKey="create-professor" context={ecId ? `EC n°${ecId} ; total ${totalPoints} points` : `total ${totalPoints} points`}
          draft={created ? { title: created.title, content: editContent, rubric: editRubric } : null} onUseDraft={adoptChatDraft} useLabel="Créer ce sujet" />

        <div style={{ display:'flex', alignItems:'center', gap:10, padding:'14px 18px', background:'var(--surface)', border:'1px solid var(--border)', borderLeft:'4px solid var(--primary)', borderRadius:10, marginBottom:16 }}>
          <i className="fas fa-file-alt" style={{ color:'var(--primary)', fontSize:22 }} />
          <div>
            <div style={{ fontWeight:700, fontSize:18 }}>{created.title}</div>
            {created.created_at && <div style={{ fontSize:14.5, color:'var(--text-muted)' }}>Créé le {new Date(created.created_at).toLocaleString('fr-FR')}</div>}
            {created.normalization && created.normalization.length>0 && (
              <div style={{ marginTop:8, fontSize:14.5, color:'#065f46', background:'#ecfdf5', border:'1px solid #a7f3d0', borderRadius:8, padding:'8px 12px', lineHeight:1.6 }}>
                <i className="fas fa-wand-magic-sparkles" style={{ marginRight:6 }}/>
                Épreuve reconnue automatiquement : {created.normalization[0].questions} question(s)
                {' — '}{Object.entries(created.normalization[0].counts).map(([k,v])=>`${v} ${({qcm:'QCM',vf:'vrai/faux',association:'association',tri:'tri',open:'ouverte(s)'} as Record<string,string>)[k]??k}`).join(', ')}.
                {created.rubric_source==='corrigé' && <> Barème écrit <b>directement depuis votre corrigé</b> (sans IA).</>}
                {created.has_corrige && created.rubric_source!=='corrigé' && <> Corrigé lu par l&apos;IA : <b>vérifiez le barème ci-dessous</b>{created.corrige_warnings && created.corrige_warnings.length>0 ? ` (${created.corrige_warnings.length} point(s) à contrôler : ${created.corrige_warnings.slice(0,2).join(' ; ')})` : ''}.</>}
                {!created.has_corrige && <> Aucun corrigé fourni : barème proposé par l&apos;IA, à vérifier.</>}
                {created.normalization[0].warnings.length>0 && <div style={{ color:'#b45309' }}>À contrôler : {created.normalization[0].warnings.join(' ; ')}</div>}
              </div>
            )}
            {created.detection && Object.keys(created.detection.counts).length>0 && (
              <div style={{ marginTop:8, fontSize:14.5, color:'#1e3a8a', background:'#eff6ff', border:'1px solid #bfdbfe', borderRadius:8, padding:'8px 12px', lineHeight:1.6 }}>
                <i className="fas fa-list-check" style={{ marginRight:6 }}/>
                {created.detection.questions_found!=null && <b>{created.detection.questions_found} question(s) reconnue(s){created.detection.expected ? ` sur ${created.detection.expected} attendue(s)` : ''}. </b>}Types de questions reconnus dans votre document : {Object.entries(created.detection.counts).map(([k,v])=>`${v} ${({qcm:'QCM',qcm_multi:'QCM à réponses multiples',vf:'vrai/faux',association:'association',tri:'classement',ordre:'remise en ordre',trous:'texte à trous',cloze:'champs à compléter',court:'réponse courte',numerique:'réponse numérique',calculee:'calcul à variables',zones:'placement sur image',open:'ouverte(s)',subopen:'sous-questions liées',code:'code',appariement:'appariement'} as Record<string,string>)[k]??k}`).join(', ')}.
                {created.detection.warnings.length>0 && <div style={{ color:'#b45309' }}>À contrôler : {created.detection.warnings.join(' ; ')}</div>}
                {created.detection.points_note && <div style={{ color:'#475569' }}><i className="fas fa-scale-balanced" style={{ marginRight:4 }}/>{created.detection.points_note}</div>}
                {created.detection.lost_lines && created.detection.lost_lines.length>0 && <div style={{ color:'#b91c1c' }}><b>Texte de votre document absent du sujet reconstruit :</b> {created.detection.lost_lines.map(l=>`« ${l} »`).join(' ; ')}</div>}
                {created.detection.review && created.detection.review.issues.length>0 && <div style={{ color:'#b45309' }}><b>Relecture par l&apos;IA — à vérifier :</b> {created.detection.review.issues.map(i=>`${i.question ? i.question + ' : ' : ''}${i.probleme}`).join(' ; ')}</div>}
                {created.detection.review && created.detection.review.ok===true && (!created.detection.lost_lines || created.detection.lost_lines.length===0) && <div style={{ color:'#047857' }}><i className="fas fa-circle-check" style={{ marginRight:4 }}/>Relecture complète par l&apos;IA : le sujet reconstruit est fidèle à votre document.</div>}
                <div style={{ color:'#475569' }}>Vérifiez l&apos;aperçu ci-dessous : si un type ne correspond pas, modifiez le sujet avant de l&apos;enregistrer.</div>
              </div>
            )}
            <div style={{ marginTop:8, fontSize:14.5, color:'var(--text-muted)', lineHeight:1.6 }}>
              <i className="fas fa-image" style={{ marginRight:6 }}/>Une question utilise une image (ex. « Placer sur l&apos;image ») ?{' '}
              <label style={{ color:'var(--primary)', fontWeight:700, cursor:'pointer' }}>
                {mediaBusy ? 'Envoi…' : 'Ajouter une image, un son ou une vidéo'}
                <input type="file" accept="image/*,audio/*,video/*" hidden disabled={mediaBusy} onChange={async e => {
                  const f = e.target.files?.[0]; e.target.value = ''; if (!f) return
                  const kind = f.type.startsWith('audio') ? 'audio' : f.type.startsWith('video') ? 'video' : 'image'
                  setMediaBusy(true)
                  try {
                    const fd = new FormData(); fd.append('file', f); fd.append('media_type', kind); fd.append('subject_id', String(created.id))
                    const r = await api.upload<{ media: { marker: string } }>('/api/subjects/upload_media', fd, 'POST', { timeoutMs: AI_TIMEOUT_MS })
                    setMediaMarker(r.media.marker)
                  } catch (err: unknown) { setMediaMarker('Erreur : ' + (errMsg(err) || 'envoi impossible')) }
                  finally { setMediaBusy(false) }
                }}/>
              </label>
              {mediaMarker && <div>Copiez <b style={{ fontFamily:'monospace', background:'var(--background)', padding:'1px 6px', borderRadius:4 }}>{mediaMarker}</b> sous le titre de la question dans le texte du sujet ci-dessous.</div>}
            </div>
          </div>
          <span style={{ marginLeft:'auto', background:'#dcfce7', color:'#15803d', padding:'2px 10px', borderRadius:99, fontSize:13, fontWeight:700 }}>
            <i className="fas fa-robot" style={{ marginRight:4 }} />IA — Modifiable
          </span>
        </div>

        <div style={{ background:'var(--surface)', borderRadius:12, border:'1px solid var(--border)', overflow:'hidden', boxShadow:'var(--shadow-sm)', marginBottom:14 }}>
          <div style={{ padding:'13px 18px', borderBottom:'1px solid var(--border)', display:'flex', alignItems:'center', gap:8, background:'var(--background)' }}>
            <i className="fas fa-file-lines" style={{ color:'var(--primary)' }} />
            <span style={{ fontWeight:600, fontSize:15.5 }}>Sujet d&apos;Examen &amp; Questions</span>
            <span style={{ marginLeft:'auto', background:'#eff6ff', color:'var(--primary)', padding:'2px 8px', borderRadius:99, fontSize:13, fontWeight:600 }}>Généré par IA — modifiable</span>
          </div>
          <div style={{ padding:'0 14px 14px' }}>
            <textarea value={editContent} onChange={e => setEditContent(e.target.value)} rows={14}
              style={{ width:'100%', padding:14, background:'var(--background)', borderRadius:8, fontFamily:'monospace', fontSize:15.5, lineHeight:1.7, border:'1px solid var(--border)', resize:'vertical', boxSizing:'border-box', outline:'none', color:'var(--text)', marginTop:14, transition:'border-color .2s' }}
              onFocus={e => e.target.style.borderColor='var(--primary)'}
              onBlur={e => e.target.style.borderColor='var(--border)'} />
            <MathPreview text={editContent} />
          </div>
        </div>

        <div style={{ background:'var(--surface)', borderRadius:12, border:'1px solid var(--border)', borderLeft:'4px solid #10b981', overflow:'hidden', boxShadow:'var(--shadow-sm)', marginBottom:16 }}>
          <div style={{ padding:'13px 18px', borderBottom:'1px solid var(--border)', display:'flex', alignItems:'center', gap:8, background:'var(--background)' }}>
            <i className="fas fa-clipboard-list" style={{ color:'#10b981' }} />
            <span style={{ fontWeight:600, fontSize:15.5 }}>Barème de Notation</span>
            <span style={{ marginLeft:'auto', background:'#f0fdf4', color:'#15803d', padding:'2px 8px', borderRadius:99, fontSize:13, fontWeight:600 }}>
              <i className="fas fa-pencil-alt" style={{ marginRight:4 }} />Modifiable
            </span>
          </div>
          <div style={{ padding:'0 14px 14px' }}>
            <textarea value={editRubric} onChange={e => setEditRubric(e.target.value)} rows={9}
              style={{ width:'100%', padding:14, background:'#f0fdf4', borderRadius:8, fontFamily:'monospace', fontSize:15.5, lineHeight:1.8, border:'1px solid #bbf7d0', resize:'vertical', boxSizing:'border-box', outline:'none', color:'var(--text)', marginTop:14, transition:'border-color .2s' }}
              onFocus={e => e.target.style.borderColor='#10b981'}
              onBlur={e => e.target.style.borderColor='#bbf7d0'} />
          </div>
        </div>

        <div style={{ padding:12, background:'#fffbeb', border:'1px solid #fcd34d', borderRadius:8, marginBottom:18, fontSize:15.5, color:'#92400e' }}>
          <i className="fas fa-info-circle" style={{ marginRight:6 }} />
          <strong>Information :</strong> Le sujet est déjà enregistré automatiquement (brouillon, rien n&apos;est perdu). Modifiez-le si besoin puis cliquez sur <b>Terminer</b> pour valider vos modifications, ou sur <b>Annuler</b> pour le supprimer. Vous pouvez aussi le sauvegarder dans la banque de questions.
        </div>

        <div style={{ display:'flex', gap:10, justifyContent:'flex-end', flexWrap:'wrap' }}>
          <button onClick={() => { setCreated(null); setTitle(''); setFiles([]); setEcId('') }} className="btn btn-secondary" style={{ fontSize:15.5 }}>
            <i className="fas fa-arrow-left" /> Retour
          </button>
          <button onClick={addToBasket} style={{ display:'flex', alignItems:'center', gap:7, padding:'9px 16px', border:'1px solid #bbf7d0', background:'#f0fdf4', color:'#15803d', borderRadius:8, fontSize:15.5, fontWeight:600, cursor:'pointer', position:'relative' }}>
            <i className="fas fa-shopping-basket" /> Panier
            {basket.length > 0 && <span style={{ position:'absolute', top:-6, right:-6, background:'#ef4444', color:'#fff', borderRadius:'50%', width:18, height:18, fontSize:12, fontWeight:700, display:'flex', alignItems:'center', justifyContent:'center' }}>{basket.length}</span>}
          </button>
          <button onClick={() => setShowCompare(true)} disabled={basket.length === 0} style={{ display:'flex', alignItems:'center', gap:7, padding:'9px 16px', border:'1px solid #bfdbfe', background:'#eff6ff', color:basket.length>0?'var(--primary)':'var(--text-muted)', borderRadius:8, fontSize:15.5, fontWeight:600, cursor:basket.length>0?'pointer':'not-allowed' }}>
            <i className="fas fa-columns" /> Comparer
          </button>
          <button onClick={openBankModal} style={{ display:'flex', alignItems:'center', gap:7, padding:'9px 16px', border:'1px solid #bfdbfe', background:'#eff6ff', color:'var(--primary)', borderRadius:8, fontSize:15.5, fontWeight:600, cursor:'pointer' }}>
            <i className="fas fa-database" /> Banque
          </button>
          <button onClick={handleCancelSubject} disabled={finishing} style={{ display:'flex', alignItems:'center', gap:7, padding:'9px 16px', border:'1px solid #fecaca', background:'#fef2f2', color:'#b91c1c', borderRadius:8, fontSize:15.5, fontWeight:600, cursor:'pointer' }}>
            <i className="fas fa-trash" /> Annuler
          </button>
          <button onClick={handleFinish} disabled={finishing} className="btn btn-primary" style={{ fontSize:15.5 }}>
            <i className={`fas ${finishing ? 'fa-spinner fa-spin' : 'fa-save'}`} /> Terminer{dirty ? ' (enregistrer les modifications)' : ''}
          </button>
        </div>
      </div>

      {/* BANK SAVE MODAL */}
      {showBankModal && (
        <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.45)', zIndex:9999, display:'flex', alignItems:'center', justifyContent:'center', padding:16 }}
          onClick={e => { if (e.target===e.currentTarget) setShowBankModal(false) }}>
          <div style={{ background:'var(--surface)', borderRadius:16, width:'100%', maxWidth:480, boxShadow:'var(--shadow-lg)', overflow:'hidden' }}>
            <div style={{ padding:'16px 22px', borderBottom:'1px solid var(--border)', display:'flex', alignItems:'center', gap:9 }}>
              <i className="fas fa-database" style={{ color:'var(--primary)', fontSize:19 }} />
              <h3 style={{ margin:0, fontSize:18, fontWeight:700 }}>Sauvegarder dans la banque</h3>
              <button onClick={() => setShowBankModal(false)} style={{ marginLeft:'auto', background:'none', border:'none', fontSize:20.5, cursor:'pointer', color:'var(--text-muted)' }}><i className="fas fa-times" /></button>
            </div>
            <div style={{ padding:'18px 22px', display:'flex', flexDirection:'column', gap:14 }}>
              <div>
                <label style={{ fontSize:15.5, fontWeight:600, display:'block', marginBottom:8 }}>
                  <i className="fas fa-brain" style={{ color:'var(--primary)', marginRight:6 }} />Niveau de Bloom <span style={{ fontSize:13, fontWeight:400, color:'var(--text-muted)' }}>(optionnel)</span>
                </label>
                <select value={bankSaveBloom} onChange={e => setBankSaveBloom(e.target.value)}
                  style={{ width:'100%', padding:'9px 11px', border:'1.5px solid var(--border)', borderRadius:8, fontSize:15.5, background:'var(--background)', color:'var(--text)', outline:'none', boxSizing:'border-box' }}>
                  <option value="">— Sélectionner un niveau —</option>
                  {BLOOM_LEVELS.map(b => <option key={b} value={b}>{b}</option>)}
                </select>
              </div>
              <div>
                <label style={{ fontSize:15.5, fontWeight:600, display:'block', marginBottom:8 }}>
                  <i className="fas fa-book-open" style={{ color:'var(--primary)', marginRight:6 }} />EC associé <span style={{ fontSize:13, fontWeight:400, color:'var(--text-muted)' }}>(optionnel)</span>
                </label>
                <select value={bankSaveEc} onChange={e => setBankSaveEc(e.target.value)}
                  style={{ width:'100%', padding:'9px 11px', border:'1.5px solid var(--border)', borderRadius:8, fontSize:15.5, background:'var(--background)', color:'var(--text)', outline:'none', boxSizing:'border-box' }}>
                  <option value="">— Aucun EC —</option>
                  {allEcs.map(ec => <option key={ec.id} value={String(ec.id)}>{ec.ue_code?`${ec.ue_code} › `:''}{ec.code} — {ec.name}</option>)}
                </select>
              </div>
            </div>
            <div style={{ padding:'14px 22px', borderTop:'1px solid var(--border)', display:'flex', gap:10, justifyContent:'flex-end' }}>
              <button onClick={() => setShowBankModal(false)} className="btn btn-secondary">Annuler</button>
              <button onClick={handleBankSave} disabled={bankSaving} className="btn btn-primary" style={{ minWidth:150 }}>
                {bankSaving?<><i className="fas fa-spinner fa-spin" style={{ marginRight:6 }} />Sauvegarde…</>:<><i className="fas fa-database" style={{ marginRight:6 }} />Sauvegarder</>}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* COMPARE MODAL */}
      {showCompare && (
        <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.5)', zIndex:9999, display:'flex', alignItems:'center', justifyContent:'center', padding:16 }}
          onClick={e => { if (e.target===e.currentTarget) setShowCompare(false) }}>
          <div style={{ background:'var(--surface)', borderRadius:16, width:'100%', maxWidth:Math.min(280*basket.length+80, 1400), boxShadow:'var(--shadow-lg)', overflow:'hidden', maxHeight:'90vh', display:'flex', flexDirection:'column' }}>
            <div style={{ padding:'16px 22px', borderBottom:'1px solid var(--border)', display:'flex', alignItems:'center', gap:9, flexShrink:0 }}>
              <i className="fas fa-columns" style={{ color:'var(--primary)', fontSize:19 }} />
              <h3 style={{ margin:0, fontSize:18, fontWeight:700 }}>Comparer les versions ({basket.length})</h3>
              <button onClick={() => setShowCompare(false)} style={{ marginLeft:'auto', background:'none', border:'none', fontSize:20.5, cursor:'pointer', color:'var(--text-muted)' }}><i className="fas fa-times" /></button>
            </div>
            <div className="grid" style={{ display:'grid', gridTemplateColumns:`repeat(${basket.length}, 1fr)`, gap:14, padding:20, overflowY:'auto', flex:1 }}>
              {basket.map((v, i) => (
                <div key={i} style={{ minWidth:240 }}>
                  <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:10 }}>
                    <div style={{ fontWeight:700, fontSize:15.5, flex:1 }}>{v.label}</div>
                    <button onClick={() => removeFromBasket(i)} style={{ background:'#fee2e2', border:'none', color:'#dc2626', padding:'3px 7px', borderRadius:6, fontSize:13, cursor:'pointer' }}>
                      <i className="fas fa-trash" />
                    </button>
                  </div>
                  <div style={{ marginBottom:8 }}>
                    <div style={{ fontSize:13, fontWeight:700, color:'var(--text-muted)', marginBottom:4 }}>CONTENU</div>
                    <pre style={{ background:'var(--background)', border:'1px solid var(--border)', borderRadius:8, padding:10, fontSize:13, whiteSpace:'pre-wrap', maxHeight:200, overflowY:'auto', margin:0 }}><MathText text={v.content} /></pre>
                  </div>
                  <div>
                    <div style={{ fontSize:13, fontWeight:700, color:'#15803d', marginBottom:4 }}>BARÈME</div>
                    <pre style={{ background:'#f0fdf4', border:'1px solid #bbf7d0', borderRadius:8, padding:10, fontSize:13, whiteSpace:'pre-wrap', maxHeight:180, overflowY:'auto', color:'#15803d', margin:0 }}>{v.rubric}</pre>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )

  /* ═══════════════════════════════════════════════════════════════
   * MAIN FORM + BANK
   * ═══════════════════════════════════════════════════════════════ */
  return (
    <div>
      <div className="page-header">
        <div>
          <h2 style={{ display:'flex', alignItems:'center', gap:10 }}>
            <i className="fas fa-file-circle-plus" style={{ color:'var(--primary)' }} />Créer un Sujet d&apos;Examen
          </h2>
          <p>Uploadez un fichier ou assemblez des questions depuis la banque</p>
          <p style={{ fontSize:14.5, color:'var(--text-muted)', marginTop:2 }}>
            <i className="fas fa-circle-info" style={{ marginRight:5 }} />
            Utilise un contenu <strong>déjà existant</strong> (fichier déjà rédigé ou questions déjà en banque) — l&apos;IA analyse et note, sans générer de nouvelles questions. Pour générer de nouvelles questions à partir de rien, utilisez plutôt « Générer Suggestions ».
          </p>
        </div>
      </div>

      <SubjectChat storageKey="create-professor" context={ecId ? `EC n°${ecId} ; total ${totalPoints} points` : `total ${totalPoints} points`}
        draft={null} onUseDraft={adoptChatDraft} useLabel="Créer ce sujet" />

      {/* Mode selector */}
      <div style={{ display:'flex', gap:0, background:'var(--surface)', border:'1px solid var(--border)', borderRadius:12, padding:4, marginBottom:24, width:'fit-content', boxShadow:'var(--shadow-sm)' }}>
        {([{ key:'upload', icon:'fa-cloud-arrow-up', label:'Uploader un fichier' }, { key:'bank', icon:'fa-database', label:'Banque de questions' }] as { key:Mode; icon:string; label:string }[]).map(m => (
          <button key={m.key} onClick={() => setMode(m.key)} style={{ display:'flex', alignItems:'center', gap:8, padding:'9px 18px', border:'none', borderRadius:9, fontSize:15.5, fontWeight:mode===m.key?700:500, cursor:'pointer', transition:'all .2s', background:mode===m.key?'var(--primary)':'transparent', color:mode===m.key?'#fff':'var(--text-muted)' }}>
            <i className={`fas ${m.icon}`} style={{ fontSize:16 }} />{m.label}
          </button>
        ))}
      </div>

      {/* UPLOAD MODE */}
      {mode === 'upload' && (
        <div className="grid" style={{ display:'grid', gridTemplateColumns:'1fr 300px', gap:24, alignItems:'start' }}>
          <div style={{ background:'var(--surface)', borderRadius:14, border:'1px solid var(--border)', borderTop:'3px solid var(--primary)', boxShadow:'var(--shadow-sm)' }}>
            <div style={{ padding:'18px 24px 14px', borderBottom:'1px solid var(--border)', display:'flex', alignItems:'center', gap:9 }}>
              <i className="fas fa-pen-to-square" style={{ color:'var(--primary)', fontSize:18 }} />
              <h3 style={{ margin:0, fontSize:18, fontWeight:700 }}>Informations du sujet</h3>
            </div>
            <form onSubmit={handleUpload} style={{ padding:24 }}>
              {/* Titre */}
              <div style={{ marginBottom:20 }}>
                <label style={{ display:'flex', alignItems:'center', gap:6, fontSize:15.5, fontWeight:600, marginBottom:7 }}>
                  <i className="fas fa-heading" style={{ color:'var(--primary)', width:14 }} />Titre du sujet <span style={{ color:'#ef4444', fontSize:13 }}>*</span>
                </label>
                <input type="text" value={title} onChange={e => setTitle(e.target.value)} required
                  placeholder="Ex : Examen final — Réseaux informatiques S2"
                  style={{ width:'100%', padding:'11px 13px', border:'1.5px solid var(--border)', borderRadius:8, fontSize:17, background:'var(--background)', color:'var(--text)', outline:'none', boxSizing:'border-box', transition:'border-color .2s' }}
                  onFocus={e=>e.target.style.borderColor='var(--primary)'} onBlur={e=>e.target.style.borderColor='var(--border)'} />
              </div>

              {/* Types de questions — cochez UNIQUEMENT les types réellement présents dans
                  le document : ça conditionne à la fois l'étiquetage automatique [QCM]/[VF]/
                  [OUVERT] du contenu (annotate_markers, pur Python) et le format du barème
                  que l'IA doit produire (_build_rubric_prompt) — un type non coché ne sera
                  jamais détecté même s'il est bien présent dans le fichier. */}
              <div style={{ marginBottom:22 }}>
                <label style={{ display:'flex', alignItems:'center', gap:6, fontSize:15.5, fontWeight:600, marginBottom:10 }}
                  title="Détermine comment le document est analysé et noté">
                  <i className="fas fa-list-check" style={{ color:'var(--primary)', width:14 }} />Types de questions présents dans le document (facultatif)
                </label>
                <div style={{ display:'flex', gap:10, flexWrap:'wrap' }}>
                  {([['qcm','QCM','fa-circle-question','#1d4ed8','#dbeafe','#bfdbfe'],['open','Questions ouvertes','fa-pen-line','#0369a1','#e0f2fe','#7dd3fc'],['vf','Vrai / Faux','fa-toggle-on','#15803d','#dcfce7','#86efac'],
                    ['association','Association','fa-link','#b45309','#fef3c7','#fcd34d'],['tri','Classement (tri)','fa-layer-group','#0f766e','#ccfbf1','#5eead4'],['ordre','Remise en ordre','fa-arrow-down-1-9','#1d4ed8','#dbeafe','#bfdbfe'],
                    ['trous','Texte à trous','fa-ellipsis','#475569','#f1f5f9','#cbd5e1'],['court','Réponse courte','fa-i-cursor','#15803d','#dcfce7','#86efac'],['numerique','Réponse numérique','fa-calculator','#0369a1','#e0f2fe','#7dd3fc'],
                    ['cloze','Champs à compléter','fa-keyboard','#15803d','#dcfce7','#86efac'],['calculee','Calcul à variables','fa-square-root-variable','#b45309','#fef3c7','#fcd34d'],['zones','Placer sur image','fa-location-dot','#0f766e','#ccfbf1','#5eead4']] as const).map(([k,label,icon,color,bg,border])=>(
                    <button key={k} type="button" onClick={()=>setQTypes(p=>({...p,[k]:!p[k]}))}
                      style={{ display:'flex', alignItems:'center', gap:8, padding:'9px 16px', border:`1.5px solid ${qTypes[k]?border:'var(--border)'}`, borderRadius:10, cursor:'pointer', background:qTypes[k]?bg:'var(--surface)', transition:'all .15s', fontWeight:qTypes[k]?700:400, fontSize:15.5, color:qTypes[k]?color:'var(--text)' }}>
                      <i className={`fas ${icon}`} style={{ fontSize:17, color:qTypes[k]?color:'var(--text-muted)' }} />{label}
                      {qTypes[k]&&<i className="fas fa-check" style={{ fontSize:12, marginLeft:2, color }} />}
                    </button>
                  ))}
                </div>
                <p style={{ margin:'8px 0 0', fontSize:14, color:'var(--text-muted)' }}>
                  <i className="fas fa-circle-info" style={{ marginRight:4 }} />
                  Facultatif : ces cases guident la lecture, mais ne limitent plus rien. Même si vous ne cochez rien, la plateforme lit le fichier complet (Word, PDF ou texte), reconnaît le type de chaque question d&apos;après sa structure et reproduit le sujet tel qu&apos;il est. L&apos;encadré après l&apos;import indique ce qui a été trouvé. Si vous déposez aussi le corrigé (nom de fichier contenant « corrigé »), le barème en recopie les réponses sans jamais les afficher aux étudiants.</p>
              </div>

              {/* Nombre de questions — facultatif : sert à CONTRÔLER que toutes les questions du document ont été reconnues */}
              <div style={{ marginBottom:22 }}>
                <label style={{ display:'flex', alignItems:'center', gap:6, fontSize:15.5, fontWeight:600, marginBottom:9 }}>
                  <i className="fas fa-hashtag" style={{ color:'var(--primary)', width:14 }} />Nombre de questions <span style={{ fontWeight:400, color:'var(--text-muted)' }}>(facultatif)</span>
                </label>
                <div style={{ display:'flex', gap:10, alignItems:'center', flexWrap:'wrap' }}>
                  <input type="number" inputMode="numeric" min={1} max={300} value={expectedQ} placeholder="Ex : 25"
                    onChange={e=>setExpectedQ(e.target.value)}
                    onBlur={()=>{ const n=parseInt(expectedQ,10); setExpectedQ(Number.isFinite(n)&&n>0 ? String(Math.min(300,n)) : '') }}
                    style={{ width:120, padding:'11px 13px', border:'1.5px solid var(--border)', borderRadius:8, fontSize:17, background:'var(--background)', color:'var(--text)', outline:'none' }} />
                  <button type="button" disabled={counting||files.length===0} onClick={countQuestions}
                    style={{ display:'flex', alignItems:'center', gap:8, padding:'10px 16px', border:'1.5px solid #bfdbfe', borderRadius:8, background:'#eff6ff', color:'#1d4ed8', fontWeight:600, fontSize:15.5, cursor:counting||files.length===0?'not-allowed':'pointer', opacity:files.length===0?0.6:1 }}>
                    <i className={`fas ${counting?'fa-spinner fa-spin':'fa-wand-magic-sparkles'}`} />{counting?'Lecture du fichier…':'Compter (fichier)'}
                  </button>
                </div>
                <p style={{ margin:'8px 0 0', fontSize:14, color:'var(--text-muted)' }}>
                  <i className="fas fa-circle-info" style={{ marginRight:4 }} />
                  Indiquez combien de questions contient votre document (une association de 5 notions compte pour 5, une grille de 5 mots pour 5). Après l&apos;import, la plateforme vous prévient si elle n&apos;en a pas reconnu autant. « Compter » lit vos fichiers et propose le nombre trouvé.
                </p>
              </div>

              {/* Barème — Atelier CEI 7/08 : l'enseignant garde la main, l'IA ne
                  décide plus seule du barème */}
              <div style={{ marginBottom:22 }}>
                <label style={{ display:'flex', alignItems:'center', gap:6, fontSize:15.5, fontWeight:600, marginBottom:9 }}>
                  <i className="fas fa-scale-balanced" style={{ color:'#16a34a', width:15 }} />Barème
                </label>
                <div style={{ display:'flex', gap:8, marginBottom:12 }}>
                  <button type="button" onClick={()=>setRubricMode('ai')}
                    style={{ flex:1, display:'flex', alignItems:'center', justifyContent:'center', gap:8, padding:'10px 14px', border:`1.5px solid ${rubricMode==='ai'?'#16a34a':'var(--border)'}`, borderRadius:10, cursor:'pointer', background:rubricMode==='ai'?'#f0fdf4':'var(--surface)', fontWeight:rubricMode==='ai'?700:400, fontSize:15.5, color:rubricMode==='ai'?'#15803d':'var(--text)' }}>
                    <i className="fas fa-robot" />IA génère le barème
                  </button>
                  <button type="button" onClick={()=>setRubricMode('manual')}
                    style={{ flex:1, display:'flex', alignItems:'center', justifyContent:'center', gap:8, padding:'10px 14px', border:`1.5px solid ${rubricMode==='manual'?'#16a34a':'var(--border)'}`, borderRadius:10, cursor:'pointer', background:rubricMode==='manual'?'#f0fdf4':'var(--surface)', fontWeight:rubricMode==='manual'?700:400, fontSize:15.5, color:rubricMode==='manual'?'#15803d':'var(--text)' }}>
                    <i className="fas fa-pen" />Je rédige moi-même
                  </button>
                </div>
                <div style={{ display:'flex', alignItems:'center', gap:10 }}>
                  <span style={{ fontSize:15.5, color:'var(--text-muted)' }}>Note totale sur</span>
                  <input type="number" min={1} max={200} value={totalPoints}
                    onChange={e=>setTotalPoints(parseInt(e.target.value,10))}
                    onBlur={()=>setTotalPoints(v=>Math.max(1,Math.min(200,Number.isNaN(v)?20:v)))}
                    style={{ width:80, padding:'8px 10px', border:'1.5px solid var(--border)', borderRadius:8, fontSize:15.5, background:'var(--background)', color:'var(--text)' }} />
                  <span style={{ fontSize:15.5, color:'var(--text-muted)' }}>points</span>
                </div>
                <p style={{ margin:'8px 0 0', fontSize:14, color:'var(--text-muted)' }}>
                  <i className="fas fa-circle-info" style={{ marginRight:4 }} />
                  {rubricMode==='ai'
                    ? "L'IA propose un barème détaillé question par question sur ce total — vous pourrez toujours l'ajuster avant publication."
                    : "Un squelette vierge (une entrée par question détectée, sur ce total) sera créé pour que vous rédigiez vous-même les critères."}
                </p>
              </div>

              {/* EC filters — cascade Pôle → Formation → Niveau → EC */}
              <div className="grid" style={{ display:'grid', gridTemplateColumns:'1fr 1fr 1fr', gap:10, marginBottom:8 }}>
                <div>
                  <label style={{ display:'flex', alignItems:'center', gap:5, fontSize:14.5, fontWeight:700, color:'#2563eb', marginBottom:5 }}>
                    <i className="fas fa-sitemap" style={{ width:12 }} />Pôle
                  </label>
                  <select value={filterPole} onChange={e=>{setFilterPole(e.target.value);setFilterFormation('');setFilterLevel('');setEcId('')}} style={{ width:'100%', padding:'8px 11px', border:'1.5px solid var(--border)', borderRadius:8, fontSize:14.5, background:'var(--background)', color:'var(--text)', outline:'none', boxSizing:'border-box' }}>
                    <option value="">— Tous —</option>
                    {uniquePoles.map(p=><option key={p.id} value={String(p.id)} style={{ color: poleColor(p.code) }}>{p.code} — {p.name}</option>)}
                  </select>
                </div>
                <div>
                  <label style={{ display:'flex', alignItems:'center', gap:5, fontSize:14.5, fontWeight:600, color:'var(--text-muted)', marginBottom:5 }}>
                    <i className="fas fa-university" style={{ color:'var(--primary)', width:12 }} />Formation
                  </label>
                  <select value={filterFormation} onChange={e=>{setFilterFormation(e.target.value);setEcId('')}} style={{ width:'100%', padding:'8px 11px', border:'1.5px solid var(--border)', borderRadius:8, fontSize:14.5, background:'var(--background)', color:'var(--text)', outline:'none', boxSizing:'border-box' }}>
                    <option value="">— Toutes —</option>
                    {filteredForms.map(f=><option key={f.id} value={String(f.id)}>{f.name}</option>)}
                  </select>
                </div>
                <div>
                  <label style={{ display:'flex', alignItems:'center', gap:5, fontSize:14.5, fontWeight:600, color:'var(--text-muted)', marginBottom:5 }}>
                    <i className="fas fa-layer-group" style={{ color:'var(--primary)', width:12 }} />Niveau
                  </label>
                  <select value={filterLevel} onChange={e=>{setFilterLevel(e.target.value);setEcId('')}} style={{ width:'100%', padding:'8px 11px', border:'1.5px solid var(--border)', borderRadius:8, fontSize:14.5, background:'var(--background)', color:'var(--text)', outline:'none', boxSizing:'border-box' }}>
                    <option value="">— Tous —</option>
                    {uniqueLevels.map(l=><option key={l} value={l}>{l}</option>)}
                  </select>
                </div>
              </div>

              {/* EC */}
              <div style={{ marginBottom:22 }}>
                <label style={{ display:'flex', alignItems:'center', gap:6, fontSize:15.5, fontWeight:600, marginBottom:7 }}>
                  <i className="fas fa-book-open" style={{ color:'var(--primary)', width:15 }} />EC <span style={{ color:'var(--text-muted)', fontSize:13, fontWeight:400 }}>optionnel</span>
                </label>
                <SearchableSelect
                  value={ecId} onChange={setEcId} disabled={!dataReady}
                  placeholder={!dataReady ? 'Chargement…' : '— Aucun (sujet indépendant) —'}
                  emptyLabel="— Aucun (sujet indépendant) —"
                  options={filteredEcs.map(ec => ({ value: String(ec.id), label: `${ec.ue_code ? ec.ue_code + ' › ' : ''}${ec.code} — ${ec.name}` }))} />
                {dataReady && filteredEcs.length === 0 && allEcs.length > 0 && (
                  <p style={{ margin: '6px 0 0', fontSize:14.5, color: '#b45309' }}>
                    <i className="fas fa-triangle-exclamation" style={{ marginRight: 4 }} />
                    Aucun de vos EC ne correspond à ce Pôle/Formation — vous avez {allEcs.length} EC assigné(s) au total, changez le filtre ci-dessus pour le(s) voir.
                  </p>
                )}
                {dataReady && allEcs.length === 0 && (
                  <p style={{ margin: '6px 0 0', fontSize:14.5, color: 'var(--text-muted)' }}>
                    <i className="fas fa-info-circle" style={{ marginRight: 4 }} />
                    Aucun EC ne vous est encore assigné — demandez à un administrateur de vous rattacher via « Affectations EC ».
                  </p>
                )}
              </div>

              {/* Files */}
              <div style={{ marginBottom:22 }}>
                <label style={{ display:'flex', alignItems:'center', gap:6, fontSize:15.5, fontWeight:600, marginBottom:7 }}>
                  <i className="fas fa-file-arrow-up" style={{ color:'#16a34a', width:15 }} />Fichier(s) <span style={{ color:'#ef4444', fontSize:13 }}>*</span>
                </label>
                <label style={{ display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:10, padding:'28px 20px', border:`2px dashed ${dragOver?'#16a34a':'var(--border)'}`, borderRadius:12, cursor:'pointer', background:dragOver?'#f0fdf4':'var(--background)', transition:'all .2s', textAlign:'center' }}
                  onDragOver={e=>{e.preventDefault();setDragOver(true)}} onDragLeave={()=>setDragOver(false)} onDrop={handleDrop}>
                  <i className="fas fa-cloud-arrow-up" style={{ fontSize:37, color:'var(--text-muted)' }} />
                  <div><div style={{ fontWeight:600, fontSize:17 }}>Glissez un ou plusieurs fichiers ici</div><div style={{ fontSize:14.5, color:'var(--text-muted)', marginTop:2 }}>ou cliquez pour parcourir</div></div>
                  <div style={{ display:'flex', gap:6 }}>
                    {[{l:'PDF',bg:'#dbeafe',fg:'#1d4ed8'},{l:'DOCX',bg:'#dcfce7',fg:'#15803d'},{l:'TXT',bg:'#fef9c3',fg:'#854d0e'}].map(b=><span key={b.l} style={{ background:b.bg,color:b.fg,padding:'2px 9px',borderRadius:99,fontSize:13,fontWeight:700 }}>{b.l}</span>)}
                  </div>
                  <input ref={fileRef} type="file" accept=".pdf,.docx,.doc,.txt" multiple style={{ display:'none' }} onChange={e=>{const fs=Array.from(e.target.files||[]); if(fs.length) setFiles(p=>[...p,...fs])}} />
                </label>
                {files.length > 0 && (
                  <div style={{ display:'flex', flexDirection:'column', gap:6, marginTop:10 }}>
                    {files.map((f, idx) => (
                      <div key={idx} style={{ display:'flex', alignItems:'center', gap:12, padding:'10px 14px', background:'#f0fdf4', border:'1px solid #86efac', borderRadius:10 }}>
                        <i className="fas fa-file-check" title="Fichier chargé" style={{ color:'#16a34a', fontSize:22, flexShrink:0 }} />
                        <div style={{ flex:1 }}>
                          <div style={{ fontWeight:600, color:'#15803d', fontSize:15.5 }}>{f.name}</div>
                          <div style={{ fontSize:14.5, color:'var(--text-muted)' }}>{(f.size/1024/1024).toFixed(2)} Mo</div>
                        </div>
                        <button type="button" onClick={() => removeFile(idx)} style={{ background:'none', border:'none', color:'var(--text-muted)', cursor:'pointer', fontSize:19, padding:4 }}><i className="fas fa-times-circle" /></button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Submit */}
              <div style={{ display:'flex', gap:10, paddingTop:8, borderTop:'1px solid var(--border)' }}>
                <button type="submit" className="btn btn-primary" style={{ flex:1, padding:'12px', fontSize:17, fontWeight:600 }}>
                  <i className="fas fa-wand-magic-sparkles" style={{ marginRight:7 }} />Créer le Sujet
                </button>
                <button type="button" onClick={()=>router.push('/dashboard/professor/subjects')} className="btn btn-secondary" style={{ padding:'12px 18px' }}>
                  <i className="fas fa-times" />
                </button>
              </div>
            </form>
          </div>

          {/* Side panel */}
          <div style={{ display:'flex', flexDirection:'column', gap:14 }}>
            <div style={{ background:'var(--surface)', borderRadius:12, border:'1px solid var(--border)', borderTop:'3px solid #16a34a', padding:18 }}>
              <h4 style={{ margin:'0 0 12px', fontSize:15.5, fontWeight:700, display:'flex', alignItems:'center', gap:7 }}>
                <i className="fas fa-file-circle-check" style={{ color:'#16a34a' }} />Formats acceptés
              </h4>
              {[{icon:'fa-file-pdf',color:'#ef4444',label:'PDF',desc:'Natif ou scanné'},{icon:'fa-file-word',color:'var(--primary)',label:'DOCX / DOC',desc:'Microsoft Word'},{icon:'fa-file-lines',color:'#16a34a',label:'TXT',desc:'Texte brut'}].map(f=>(
                <div key={f.label} style={{ display:'flex', alignItems:'center', gap:10, padding:'8px 10px', background:'var(--background)', borderRadius:8, marginBottom:6 }}>
                  <i className={`fas ${f.icon}`} style={{ color:f.color, fontSize:22, width:22, textAlign:'center', flexShrink:0 }} />
                  <div><div style={{ fontWeight:600, fontSize:14.5 }}>{f.label}</div><div style={{ fontSize:13, color:'var(--text-muted)' }}>{f.desc}</div></div>
                </div>
              ))}
            </div>
            <div style={{ background:'var(--surface)', borderRadius:12, border:'1px solid var(--border)', borderTop:'3px solid var(--primary)', padding:18 }}>
              <h4 style={{ margin:'0 0 12px', fontSize:15.5, fontWeight:700, display:'flex', alignItems:'center', gap:7 }}>
                <i className="fas fa-robot" style={{ color:'var(--primary)' }} />Ce que fait l&apos;IA
              </h4>
              {[{icon:'fa-magnifying-glass',text:'Analyse le contenu et la structure des questions'},{icon:'fa-scale-balanced',text:'Attribue des points selon la difficulté et les types choisis'},{icon:'fa-list-check',text:'Génère un barème détaillé adapté aux types sélectionnés'}].map(item=>(
                <div key={item.icon} style={{ display:'flex', gap:9, alignItems:'flex-start', marginBottom:9 }}>
                  <i className={`fas ${item.icon}`} style={{ color:'var(--primary)', marginTop:2, flexShrink:0 }} />
                  <p style={{ margin:0, fontSize:14.5, color:'var(--text-muted)', lineHeight:1.5 }}>{item.text}</p>
                </div>
              ))}
            </div>
            <div style={{ padding:14, background:'#fffbeb', border:'1px solid #fde68a', borderRadius:10 }}>
              <p style={{ margin:'0 0 5px', fontWeight:600, fontSize:14.5, color:'#92400e' }}><i className="fas fa-lightbulb" style={{ color:'#f59e0b', marginRight:5 }} />Conseil</p>
              <p style={{ margin:0, fontSize:14.5, color:'#78350f', lineHeight:1.6 }}>Sélectionnez les types de questions présents dans votre document pour que l&apos;IA génère un barème adapté.</p>
            </div>
          </div>
        </div>
      )}

      {/* BANK MODE */}
      {mode === 'bank' && (
        <div>
          <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:14, flexWrap:'wrap', gap:10 }}>
            <div>
              <div style={{ fontWeight:700, fontSize:18 }}>Banque de questions</div>
              <div style={{ fontSize:15.5, color:'var(--text-muted)' }}>{bankQ.length} question(s) — sélectionnez pour assembler un sujet</div>
            </div>
            <button onClick={bankSelectAll} className="btn btn-secondary" style={{ fontSize:14.5 }}>
              <i className="fas fa-check-square" />Tout sélectionner
            </button>
          </div>

          {/* Filters — cascade Pôle → Formation → UE → EC */}
          <div style={{ display:'flex', gap:8, marginBottom:14, flexWrap:'wrap' }}>
            <input type="text" value={bankSearch} onChange={e=>setBankSearch(e.target.value)} placeholder="Rechercher…"
              style={{ flex:1, minWidth:140, padding:'8px 12px', border:'1.5px solid var(--border)', borderRadius:8, fontSize:15.5, background:'var(--background)', color:'var(--text)', outline:'none' }} />
            <select value={bankTypeF} onChange={e=>setBankTypeF(e.target.value)} style={{ padding:'8px 10px', border:'1.5px solid var(--border)', borderRadius:8, fontSize:14.5, background:'var(--background)', color:'var(--text)', outline:'none' }}>
              <option value="">Type</option><option value="qcm">QCU</option><option value="qcm_multi">QCM</option><option value="vf">Vrai/Faux</option><option value="open">Ouvert</option><option value="subopen">Sous-questions</option><option value="appariement">Appariement</option><option value="code">Maths/Code</option>
            </select>
            <select value={bankPoleF} onChange={e=>{setBankPoleF(e.target.value);setBankFormF('');setBankUeF('');setBankEcF('')}} style={{ padding:'8px 10px', border:`1.5px solid ${bankPoleF?poleColor(bankPoles.find(p=>String(p.id)===bankPoleF)?.code):'var(--border)'}`, borderRadius:8, fontSize:14.5, background:'var(--background)', color:'var(--text)', outline:'none' }}>
              <option value="">Pôle</option>
              {bankPoles.map(p=><option key={p.id} value={String(p.id)}>{p.code} — {p.name}</option>)}
            </select>
            <select value={bankFormF} onChange={e=>{setBankFormF(e.target.value);setBankUeF('');setBankEcF('')}} style={{ padding:'8px 10px', border:'1.5px solid var(--border)', borderRadius:8, fontSize:14.5, background:'var(--background)', color:'var(--text)', outline:'none' }}>
              <option value="">Formation</option>
              {bankFormations.map(f=><option key={f.id} value={String(f.id)}>{f.name}</option>)}
            </select>
            <select value={bankUeF} onChange={e=>{setBankUeF(e.target.value);setBankEcF('')}} style={{ padding:'8px 10px', border:'1.5px solid var(--border)', borderRadius:8, fontSize:14.5, background:'var(--background)', color:'var(--text)', outline:'none' }}>
              <option value="">UE</option>
              {bankUes.map(u=><option key={u.id} value={String(u.id)}>{u.code} — {u.name}</option>)}
            </select>
            <select value={bankEcF} onChange={e=>setBankEcF(e.target.value)} style={{ padding:'8px 10px', border:'1.5px solid var(--border)', borderRadius:8, fontSize:14.5, background:'var(--background)', color:'var(--text)', outline:'none' }}>
              <option value="">EC</option>
              {bankEcs.map(ec=><option key={ec.id} value={String(ec.id)}>{ec.code} — {ec.name}</option>)}
            </select>
            {(bankSearch||bankTypeF||bankPoleF||bankFormF||bankUeF||bankEcF)&&(
              <button onClick={()=>{setBankSearch('');setBankTypeF('');setBankPoleF('');setBankFormF('');setBankUeF('');setBankEcF('')}} style={{ padding:'8px 12px', border:'1px solid var(--border)', borderRadius:8, fontSize:14.5, background:'var(--background)', color:'var(--text-muted)', cursor:'pointer' }}>
                <i className="fas fa-times" />
              </button>
            )}
          </div>

          {/* Toolbar */}
          {bankSel.size>0&&(
            <div style={{ display:'flex', alignItems:'center', gap:12, padding:'12px 18px', background:'var(--primary)', borderRadius:12, marginBottom:14, flexWrap:'wrap' }}>
              <div style={{ flex:1, color:'#fff', fontWeight:700, fontSize:17 }}>{bankSel.size} question{bankSel.size>1?'s':''} sélectionnée{bankSel.size>1?'s':''}</div>
              <button onClick={bankClearAll} style={{ background:'rgba(255,255,255,.15)', border:'none', color:'#fff', padding:'7px 13px', borderRadius:8, fontSize:14.5, fontWeight:600, cursor:'pointer' }}>
                <i className="fas fa-times" style={{ marginRight:5 }} />Désélectionner
              </button>
              <button onClick={()=>setShowAssemble(true)} style={{ background:'#fff', border:'none', color:'var(--primary)', padding:'9px 18px', borderRadius:8, fontSize:15.5, fontWeight:700, cursor:'pointer', display:'flex', alignItems:'center', gap:7 }}>
                <i className="fas fa-layer-group" />Créer un sujet
              </button>
            </div>
          )}

          {/* Table */}
          <div style={{ background:'var(--surface)', borderRadius:12, border:'1px solid var(--border)', overflow:'hidden', boxShadow:'var(--shadow-sm)' }}>
            {bankLoading?(
              <div style={{ padding:48, textAlign:'center', color:'var(--text-muted)' }}><i className="fas fa-spinner fa-spin" style={{ fontSize:26, display:'block', marginBottom:10 }} />Chargement…</div>
            ):bankQ.length===0?(
              <div style={{ padding:56, textAlign:'center', color:'var(--text-muted)' }}><i className="fas fa-inbox" style={{ fontSize:40, display:'block', marginBottom:12 }} />Banque vide — sauvegardez des questions depuis la génération IA pour les réutiliser ici.</div>
            ):(
              <div style={{ overflowX:'auto' }}>
              <table style={{ width:'100%', borderCollapse:'collapse' }}>
                <thead>
                  <tr style={{ background:'var(--background)' }}>
                    <th style={{ padding:'10px 14px', width:36 }}></th>
                    <th style={{ padding:'10px 14px', textAlign:'left', fontSize:13, fontWeight:700, color:'var(--text-muted)', textTransform:'uppercase', letterSpacing:'.05em' }}>Type</th>
                    <th style={{ padding:'10px 14px', textAlign:'left', fontSize:13, fontWeight:700, color:'var(--text-muted)', textTransform:'uppercase', letterSpacing:'.05em' }}>Titre</th>
                    <th style={{ padding:'10px 14px', textAlign:'left', fontSize:13, fontWeight:700, color:'var(--text-muted)', textTransform:'uppercase', letterSpacing:'.05em' }}>Formation / UE / EC</th>
                    <th style={{ padding:'10px 14px', textAlign:'left', fontSize:13, fontWeight:700, color:'var(--text-muted)', textTransform:'uppercase', letterSpacing:'.05em' }}>Bloom</th>
                    <th style={{ padding:'10px 14px', textAlign:'left', fontSize:13, fontWeight:700, color:'var(--text-muted)', textTransform:'uppercase', letterSpacing:'.05em' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {bankFiltered.length===0?(
                    <tr><td colSpan={6} style={{ padding:32, textAlign:'center', color:'var(--text-muted)', fontSize:15.5 }}>Aucune question ne correspond aux filtres</td></tr>
                  ):bankFiltered.map(q=>{
                    const tc=TYPE_COLORS[q.question_type]||{bg:'#f1f5f9',fg:'#475569'}; const sel=bankSel.has(q.id)
                    return(
                      <tr key={q.id} onClick={()=>bankToggle(q.id)} style={{ background:sel?'#eff6ff':'var(--surface)', borderBottom:'1px solid var(--border)', transition:'background .15s', cursor:'pointer' }}>
                        <td style={{ padding:'10px 14px' }} onClick={e=>e.stopPropagation()}>
                          <input type="checkbox" checked={sel} onChange={()=>bankToggle(q.id)} style={{ width:16, height:16, accentColor:'var(--primary)', cursor:'pointer' }} />
                        </td>
                        <td style={{ padding:'10px 14px' }}>
                          <span style={{ fontSize:13, fontWeight:700, padding:'2px 8px', borderRadius:99, background:tc.bg, color:tc.fg, whiteSpace:'nowrap' }}>{TYPE_LABELS[q.question_type]||q.question_type}</span>
                        </td>
                        <td style={{ padding:'10px 14px', fontSize:15.5, fontWeight:600, maxWidth:280 }}>
                          <div style={{ overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{q.title}</div>
                        </td>
                        <td style={{ padding:'10px 14px' }}>
                          <div style={{ fontSize:13, color:'var(--text-muted)', lineHeight:1.7 }}>
                            {q.formation_name&&<div style={{ fontWeight:600, color:'var(--text)' }}>{q.formation_name}{q.formation_level&&` — ${q.formation_level}`}</div>}
                            {q.ue_code&&<div><i className="fas fa-book" style={{ marginRight:4, fontSize:11 }} />{q.ue_code}{q.ue_name&&` — ${q.ue_name}`}</div>}
                            {q.ec_code&&<div><i className="fas fa-puzzle-piece" style={{ marginRight:4, fontSize:11 }} />{q.ec_code}{q.ec_name&&` — ${q.ec_name}`}</div>}
                            {!q.formation_name&&!q.ec_name&&<span>—</span>}
                          </div>
                        </td>
                        <td style={{ padding:'10px 14px', fontSize:14.5, color:'var(--text-muted)', whiteSpace:'nowrap' }}>{q.bloom_level||'—'}</td>
                        <td style={{ padding:'10px 14px' }} onClick={e=>e.stopPropagation()}>
                          <div style={{ display:'flex', gap:5 }}>
                            <button onClick={()=>setPreview(q)} title="Aperçu" style={{ background:'#dbeafe', border:'none', color:'#1d4ed8', padding:'5px 9px', borderRadius:6, fontSize:14.5, cursor:'pointer' }}><i className="fas fa-eye" /></button>
                            <button onClick={()=>deleteBankQ(q.id)} title="Supprimer" style={{ background:'#fee2e2', border:'none', color:'#dc2626', padding:'5px 9px', borderRadius:6, fontSize:14.5, cursor:'pointer' }}><i className="fas fa-trash" /></button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              </div>
            )}
          </div>
          <div style={{ marginTop:12, display:'flex', gap:10, flexWrap:'wrap' }}>
            {Object.entries(TYPE_LABELS).map(([k,v])=>{const tc=TYPE_COLORS[k]||{bg:'#f1f5f9',fg:'#475569'};return<span key={k} style={{ fontSize:13, padding:'2px 8px', borderRadius:99, background:tc.bg, color:tc.fg, fontWeight:600 }}>{v}</span>})}
          </div>
        </div>
      )}

      {/* ASSEMBLE MODAL */}
      {showAssemble&&(
        <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.45)', zIndex:9999, display:'flex', alignItems:'center', justifyContent:'center', padding:16 }} onClick={e=>{if(e.target===e.currentTarget)setShowAssemble(false)}}>
          <div style={{ background:'var(--surface)', borderRadius:16, width:'100%', maxWidth:580, boxShadow:'var(--shadow-lg)', overflow:'hidden', maxHeight:'90vh', display:'flex', flexDirection:'column' }}>
            <div style={{ padding:'18px 24px', borderBottom:'1px solid var(--border)', display:'flex', alignItems:'center', gap:10, flexShrink:0 }}>
              <i className="fas fa-layer-group" style={{ color:'var(--primary)', fontSize:20 }} />
              <h3 style={{ margin:0, fontSize:18, fontWeight:700 }}>Créer un sujet à partir de {bankSel.size} question{bankSel.size>1?'s':''}</h3>
              <button onClick={()=>setShowAssemble(false)} style={{ marginLeft:'auto', background:'none', border:'none', fontSize:21.5, cursor:'pointer', color:'var(--text-muted)' }}><i className="fas fa-times" /></button>
            </div>
            <div style={{ padding:'20px 24px', overflowY:'auto', flex:1, display:'flex', flexDirection:'column', gap:14 }}>
              <div><label style={{ fontSize:15.5, fontWeight:600, display:'block', marginBottom:6 }}>Titre de l&apos;examen *</label>
                <input type="text" value={asmTitle} onChange={e=>setAsmTitle(e.target.value)} style={{ width:'100%', padding:'10px 12px', border:'1.5px solid var(--border)', borderRadius:8, fontSize:17, background:'var(--background)', color:'var(--text)', outline:'none', boxSizing:'border-box' }} onFocus={e=>e.target.style.borderColor='var(--primary)'} onBlur={e=>e.target.style.borderColor='var(--border)'} /></div>
              <div className="grid" style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:12 }}>
                <div><label style={{ fontSize:15.5, fontWeight:600, display:'block', marginBottom:6 }}>Durée (min)</label><input type="number" value={asmDuration} onChange={e=>setAsmDuration(e.target.value)} min="15" max="360" style={{ width:'100%', padding:'10px 12px', border:'1.5px solid var(--border)', borderRadius:8, fontSize:17, background:'var(--background)', color:'var(--text)', outline:'none', boxSizing:'border-box' }} /></div>
                <div><label style={{ fontSize:15.5, fontWeight:600, display:'block', marginBottom:6 }}>Niveau</label>
                  <select value={asmLevel} onChange={e=>setAsmLevel(e.target.value)} style={{ width:'100%', padding:'10px 12px', border:'1.5px solid var(--border)', borderRadius:8, fontSize:17, background:'var(--background)', color:'var(--text)', outline:'none', boxSizing:'border-box' }}>
                    <option>Licence 1</option><option>Licence 2</option><option>Licence 3</option><option>Master 1</option><option>Master 2</option><option>Doctorat</option>
                  </select></div>
              </div>
              <div><label style={{ fontSize:15.5, fontWeight:600, display:'block', marginBottom:6 }}>EC</label>
                <select value={asmEc} onChange={e=>setAsmEc(e.target.value)} style={{ width:'100%', padding:'10px 12px', border:'1.5px solid var(--border)', borderRadius:8, fontSize:17, background:'var(--background)', color:'var(--text)', outline:'none', boxSizing:'border-box' }}>
                  <option value="">— Aucun —</option>
                  {asmEcOptions.map(ec=><option key={ec.id} value={String(ec.id)}>{ec.label}</option>)}
                </select></div>
              <div style={{ background:'var(--background)', borderRadius:8, padding:12, maxHeight:180, overflowY:'auto' }}>
                <p style={{ margin:'0 0 8px', fontSize:13, fontWeight:700, color:'var(--text-muted)', textTransform:'uppercase' }}>Questions sélectionnées :</p>
                {Array.from(bankSel).map((id,i)=>{const q=bankQ.find(x=>x.id===id);if(!q)return null;const tc=TYPE_COLORS[q.question_type]||{bg:'#f1f5f9',fg:'#475569'};return(
                  <div key={id} style={{ display:'flex', alignItems:'center', gap:8, padding:'4px 0', borderBottom:'1px solid var(--border)' }}>
                    <span style={{ background:tc.bg, color:tc.fg, fontSize:12, fontWeight:700, padding:'1px 6px', borderRadius:99, flexShrink:0 }}>{TYPE_LABELS[q.question_type]}</span>
                    <span style={{ fontSize:14.5, flex:1 }}>{i+1}. {q.title}</span>
                    {q.ec_name&&<span style={{ fontSize:13, color:'var(--text-muted)', whiteSpace:'nowrap' }}>{q.ec_name}</span>}
                  </div>
                )})}
              </div>
            </div>
            <div style={{ padding:'14px 24px', borderTop:'1px solid var(--border)', display:'flex', gap:10, justifyContent:'flex-end', flexShrink:0 }}>
              <button onClick={()=>setShowAssemble(false)} className="btn btn-secondary">Annuler</button>
              <button onClick={handleAssemble} disabled={assembling} className="btn btn-primary" style={{ minWidth:160 }}>
                {assembling?<><i className="fas fa-spinner fa-spin" style={{ marginRight:6 }} />Création…</>:<><i className="fas fa-layer-group" style={{ marginRight:6 }} />Créer le sujet</>}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PREVIEW MODAL */}
      {preview&&(
        <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.45)', zIndex:9999, display:'flex', alignItems:'center', justifyContent:'center', padding:16 }} onClick={e=>{if(e.target===e.currentTarget)setPreview(null)}}>
          <div style={{ background:'var(--surface)', borderRadius:16, width:'100%', maxWidth:560, boxShadow:'var(--shadow-lg)', overflow:'hidden' }}>
            <div style={{ padding:'15px 20px', borderBottom:'1px solid var(--border)', display:'flex', alignItems:'center', gap:10 }}>
              <span style={{ fontSize:13, fontWeight:700, padding:'2px 8px', borderRadius:99, background:(TYPE_COLORS[preview.question_type]||{bg:'#f1f5f9'}).bg, color:(TYPE_COLORS[preview.question_type]||{fg:'#475569'}).fg }}>{TYPE_LABELS[preview.question_type]}</span>
              <h3 style={{ margin:0, fontSize:17, fontWeight:700, flex:1 }}>{preview.title}</h3>
              <button onClick={()=>setPreview(null)} style={{ background:'none', border:'none', fontSize:19, cursor:'pointer', color:'var(--text-muted)' }}><i className="fas fa-times" /></button>
            </div>
            <div style={{ padding:'16px 20px' }}>
              {(preview.formation_name||preview.ec_name)&&(
                <div style={{ display:'flex', gap:8, flexWrap:'wrap', marginBottom:12 }}>
                  {preview.formation_name&&<span style={{ fontSize:13, background:'var(--background)', border:'1px solid var(--border)', padding:'2px 8px', borderRadius:99, color:'var(--text-muted)' }}>{preview.formation_name}{preview.formation_level&&` — ${preview.formation_level}`}</span>}
                  {preview.ue_code&&<span style={{ fontSize:13, background:'var(--background)', border:'1px solid var(--border)', padding:'2px 8px', borderRadius:99, color:'var(--text-muted)' }}>{preview.ue_code}</span>}
                  {preview.ec_name&&<span style={{ fontSize:13, background:'var(--background)', border:'1px solid var(--border)', padding:'2px 8px', borderRadius:99, color:'var(--text-muted)' }}>{preview.ec_name}</span>}
                </div>
              )}
              <pre style={{ background:'var(--background)', border:'1px solid var(--border)', borderRadius:8, padding:12, fontSize:15.5, whiteSpace:'pre-wrap', maxHeight:280, overflowY:'auto', margin:0 }}><MathText text={preview.content} /></pre>
              {preview.rubric&&(<><h4 style={{ margin:'14px 0 6px', fontSize:15.5 }}>Barème</h4><pre style={{ background:'#f0fdf4', border:'1px solid #bbf7d0', borderRadius:8, padding:12, fontSize:14.5, whiteSpace:'pre-wrap', maxHeight:180, overflowY:'auto', color:'#15803d', margin:0 }}>{preview.rubric}</pre></>)}
            </div>
            <div style={{ padding:'12px 20px', borderTop:'1px solid var(--border)', display:'flex', justifyContent:'flex-end' }}>
              <button onClick={()=>setPreview(null)} className="btn btn-secondary" style={{ fontSize:15.5 }}>Fermer</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
