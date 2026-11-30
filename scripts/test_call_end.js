#!/usr/bin/env node
// Appel privé : une « fin d'appel » ne coupe que l'appel qu'elle termine (lib/callEnd.ts). Reproduit le test CEI Examen du 30/11/2026.
// Usage : cd cei-next && node scripts/test_call_end.js
const { execSync } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path')
const root = path.join(__dirname, '..'), out = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-'))
execSync(`node_modules/.bin/tsc lib/callEnd.ts --outDir ${out} --module commonjs --target es2020 --skipLibCheck`, { cwd: root, stdio: 'pipe' })
const { isStaleEndCall } = require(path.join(out, 'callEnd.js'))
let ok = 0, ko = 0
const check = (n, c) => { c ? ok++ : ko++; console.log((c ? '  ✔ ' : '  ✘ ') + n) }
check("la fin d'un ANCIEN appel ne coupe pas le nouvel appel (cas du test : coupure à chaque relève)", isStaleEndCall('end-A', 'B') === true)
check("la fin de l'appel EN COURS est appliquée", isStaleEndCall('end-B', 'B') === false)
check("fin sans identifiant (anciennes versions du surveillant) : appliquée comme avant", isStaleEndCall(undefined, 'B') === false && isStaleEndCall(null, 'B') === false && isStaleEndCall('', 'B') === false)
check("identifiant qui n'est pas de la forme « end-… » : appliqué comme avant", isStaleEndCall('xyz', 'B') === false)
check("page sans appel connu (rechargée) : rien à protéger, fin appliquée", isStaleEndCall('end-A', null) === false && isStaleEndCall('end-A', undefined) === false)
// Scénario complet : appel A, fin A (livrée par la relève 30 s plus tard), rappel B juste après
let current = null, inCall = false
const ring = eid => { current = eid }
const accept = () => { inCall = true }
const end = eid => { if (isStaleEndCall(eid, current)) return; inCall = false }
ring('A'); accept(); ring('B'); accept(); end('end-A')
check("rappel B accepté, puis la relève livre « end-A » : l'étudiant reste en communication", inCall === true)
end('end-B')
check("la vraie fin de B coupe bien l'appel", inCall === false)
console.log(`\n${ok}/${ok + ko} vérifications réussies`); process.exit(ko ? 1 : 0)
