// Appel privé surveillant ↔ étudiant : une « fin d'appel » n'agit que sur l'appel qu'elle termine.
//
// Le surveillant identifie chaque appel par un identifiant (eid) ; sa fin porte « end-<eid de l'appel> ». La fin d'appel n'arrive à l'étudiant que par la relève du serveur
// (jusqu'à 30 s plus tard) : si le surveillant a rappelé entre-temps, elle concernait l'appel PRÉCÉDENT et coupait le nouveau (test CEI Examen sous Windows, 30/11/2026 :
// coupure 10 à 20 s après chaque rappel, à chaque relève).

/** Vrai si cette « fin d'appel » concerne un appel autre que celui en cours ou en sonnerie : elle doit alors être ignorée. */
export function isStaleEndCall(endEid: string | null | undefined, currentCallEid: string | null | undefined): boolean {
  if (!endEid || !endEid.startsWith('end-')) return false      // sans identifiant (anciennes versions) : comportement d'avant, la fin s'applique
  if (!currentCallEid) return false                            // aucun appel connu de cette page : rien à protéger
  return endEid.slice(4) !== currentCallEid
}
