// Le backend renvoie parfois une note avec de nombreuses décimales
// (ex. 11.111111111111111/20, résidu de la mise à l'échelle sur 20) —
// arrondie à 2 décimales pour l'affichage, sans zéros superflus (15, pas 15.00).
export function fmtScore(score: number): number {
  return Math.round(score * 100) / 100
}

// Titre de sujet : la base accepte 200 caractères. Au-delà, on coupe au DERNIER MOT entier (jamais en plein mot : « …POUR L'ANALYSE D »)
// et on termine par « … ». (02/12/2026)
export const SUBJECT_TITLE_MAX = 200
export function fitTitle(title: string, max: number = SUBJECT_TITLE_MAX): string {
  const t = String(title || '').trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max - 1)
  const lastSpace = cut.lastIndexOf(' ')
  const base = (lastSpace > max * 0.5 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:.\-–—(]+$/, '')
  return base + '…'
}
