#!/usr/bin/env python
"""Brouillon intégré (components/exam/Scratchpad.tsx) — essai en Chromium réel, sans serveur CEI.
    cd cei-next && ESBUILD=/chemin/vers/esbuild /tmp/pwenv/bin/python scripts/test_scratchpad.py
Vérifie : insertion de symboles au curseur, sauvegarde LOCALE (clé par tentative) et reprise après rechargement, AUCUNE requête réseau pendant l'usage,
dessin (trait enregistré et visible, annuler, gomme, effacement en deux temps), effacement à la remise, purge des brouillons périmés, tactile/stylet."""
import glob, http.server, os, shutil, socketserver, subprocess, sys, tempfile, threading, time
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHROME = (sorted(glob.glob('/root/.cache/ms-playwright/chromium-*/chrome-linux*/chrome')) or [None])[-1]
ESB = os.environ.get('ESBUILD') or (glob.glob('/tmp/claude-0/*/*/scratchpad/esb/node_modules/.bin/esbuild') or [None])[0]
if not (ESB and os.path.exists(ESB) and CHROME):
    print('== esbuild ou Chromium absents : essai ignoré =='); print('0/0 vérifications réussies'); sys.exit(0)
D = tempfile.mkdtemp(prefix='sp-')
open(D + '/entry.tsx', 'w').write("""import React from 'react'
import { createRoot } from 'react-dom/client'
import Scratchpad, { clearScratchpad, scratchpadKey } from '%s/components/exam/Scratchpad'
;(window as any).mount = (id: any) => { const root = createRoot(document.getElementById('root')!); (window as any).__root = root; root.render(<Scratchpad attemptId={id} onClose={() => ((window as any).__closed = true)} />) }
;(window as any).clearScratchpad = clearScratchpad; (window as any).scratchpadKey = scratchpadKey
""" % ROOT)
subprocess.run([ESB, D + '/entry.tsx', '--bundle', '--outfile=' + D + '/bundle.js', '--jsx=automatic', '--define:process.env.NODE_ENV="production"', '--log-level=error'],
               check=True, env={**os.environ, 'NODE_PATH': ROOT + '/node_modules'})
open(D + '/index.html', 'w').write('<!doctype html><meta charset=utf-8><body style="margin:0;height:100vh"><div id=root></div><script src=bundle.js></script>')

class H(http.server.SimpleHTTPRequestHandler):
    def __init__(s, *a, **k): super().__init__(*a, directory=D, **k)
    def log_message(s, *a): pass
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), H); PORT = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{PORT}/index.html'

RES = []
def chk(n, ok, d=''):
    RES.append(bool(ok)); print(('  ✔ ' if ok else '  ✘ ') + n + (f'  — {str(d)[:300]}' if d and not ok else ''), flush=True)

with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path=CHROME, args=['--no-sandbox']); ctx = b.new_context(viewport={'width': 1100, 'height': 760}, has_touch=True); pg = ctx.new_page()
    errors = []; pg.on('pageerror', lambda e: errors.append(str(e))); pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'favicon' not in m.text and '404' not in m.text else None)
    reqs = []
    pg.goto(URL); pg.evaluate('window.mount(77)'); pg.wait_for_selector('textarea')
    pg.on('request', lambda r: reqs.append(r.url) if not r.url.endswith(('/index.html', '/bundle.js', '/favicon.ico')) else None)   # tout ce qui part pendant l'usage (hors rechargement de la page et favicon)
    key = pg.evaluate('window.scratchpadKey(77)')
    saved = lambda: pg.evaluate('k=>JSON.parse(localStorage.getItem(k)||"null")', key)

    print('== Texte et symboles ==')
    ta = pg.locator('textarea'); ta.click(); pg.keyboard.type('f(x) = ab')
    pg.keyboard.press('Home'); [pg.keyboard.press('ArrowRight') for _ in range(7)]            # curseur entre « f(x) = » et « ab »
    pg.get_by_role('button', name='racine', exact=True).click()
    chk('un symbole s\'insère à la position du curseur', ta.input_value() == 'f(x) = √ab', ta.input_value())
    pg.get_by_role('button', name='Relations').click(); pg.get_by_role('button', name='implique', exact=True).click()
    chk('l\'autre groupe de symboles fonctionne', '⇒' in ta.input_value(), ta.input_value())
    pg.get_by_role('button', name='Lettres').click(); pg.get_by_role('button', name='pi', exact=True).click()
    chk('lettres grecques', 'π' in ta.input_value())
    pg.get_by_role('button', name='Fonctions').click(); pg.get_by_role('button', name='sinus', exact=True).click()
    chk('groupe « Fonctions » : insertion de sin(', 'sin(' in ta.input_value(), ta.input_value())
    tot = 0; dup = []
    for g in ('Calcul', 'Relations', 'Lettres', 'Géométrie', 'Probabilités', 'Logique et info', 'Fonctions'):
        pg.get_by_role('button', name=g, exact=True).click()
        t = pg.evaluate('()=>[...document.querySelectorAll("[role=dialog] button[title]")].map(b=>b.title).filter(t=>t!=="Fermer (le contenu est conservé)")'); tot += len(t)
        dup += [x for x in set(t) if t.count(x) > 1]
    chk('les sept groupes proposent plus de 450 symboles, chacun avec un nom distinct dans son groupe', tot > 450 and not dup, (tot, dup))
    pg.get_by_role('button', name='Probabilités', exact=True).click(); pg.get_by_role('button', name='probabilité de A sachant B', exact=True).click()
    chk('groupe « Probabilités » : insertion d\'une expression complète', 'P(A|B)' in ta.input_value(), ta.input_value())
    pg.get_by_role('button', name='Calcul', exact=True).click(); pg.get_by_role('button', name='vecteur (après la lettre)', exact=True).click()
    chk('un accent combinant (vecteur) s\'insère après la lettre', '\u20d7' in ta.input_value())
    pg.wait_for_timeout(700)
    s = saved(); chk('sauvegarde LOCALE sous la clé de la tentative', s and s['text'] == ta.input_value() and s['ts'] > 0, s)

    print('== Reprise après rechargement ==')
    pg.reload(); pg.evaluate('window.mount(77)'); pg.wait_for_selector('textarea')
    chk('le texte est retrouvé après un rechargement de page', pg.locator('textarea').input_value() == s['text'])
    pg.evaluate('window.__root.unmount()'); pg.evaluate('window.mount(77)'); pg.wait_for_selector('textarea')
    chk('fermer puis rouvrir le brouillon conserve le texte', pg.locator('textarea').input_value() == s['text'])
    pg.evaluate('window.__root.unmount()'); pg.evaluate('window.mount(78)'); pg.wait_for_selector('textarea')
    chk('un autre examen (autre tentative) n\'y voit rien', pg.locator('textarea').input_value() == '')
    pg.evaluate('window.__root.unmount()'); pg.evaluate('window.mount(77)'); pg.wait_for_selector('textarea')

    print('== Dessin ==')
    pg.get_by_role('button', name='Dessin').click(); cv = pg.locator('canvas'); cv.wait_for()
    bb = cv.bounding_box()
    def stroke(x0, y0, x1, y1, n=12):
        pg.mouse.move(bb['x'] + x0, bb['y'] + y0); pg.mouse.down()
        for i in range(1, n + 1): pg.mouse.move(bb['x'] + x0 + (x1 - x0) * i / n, bb['y'] + y0 + (y1 - y0) * i / n)
        pg.mouse.up()
    ink = lambda: pg.evaluate('()=>{const c=document.querySelector("canvas");const d=c.getContext("2d").getImageData(0,0,c.width,c.height).data;let n=0;for(let i=3;i<d.length;i+=4)if(d[i]>0)n++;return n}')
    chk('le canevas est vide au départ', ink() == 0)
    stroke(40, 60, 240, 160)
    chk('un trait à la souris laisse de l\'encre', ink() > 200, ink())
    pg.wait_for_timeout(700); s = saved(); chk('le trait est enregistré (points, couleur, épaisseur)', s and len(s['strokes']) == 1 and len(s['strokes'][0]['p']) >= 5, s and s['strokes'][:1])
    before = ink()
    pg.get_by_role('button', name='Rouge').click(); pg.get_by_role('button', name='Épais').click(); stroke(40, 160, 240, 60)
    chk('couleur et épaisseur changées : deuxième trait', ink() > before)
    # redimensionnement de la fenêtre : les traits restent
    pg.evaluate('()=>{const b=document.querySelector("[role=dialog]");b.style.width="700px";b.style.height="520px"}'); pg.wait_for_timeout(300)
    chk('la fenêtre agrandie garde les traits', ink() >= before)
    n_before_eraser = ink()
    pg.get_by_role('button', name='Gomme').click(); stroke(30, 55, 250, 170, 30)
    chk('la gomme enlève de l\'encre', ink() < n_before_eraser, (n_before_eraser, ink()))
    pg.get_by_role('button', name='Gomme').click()
    pg.get_by_role('button', name='Annuler').click(); pg.wait_for_timeout(700)
    chk('« Annuler » retire le dernier trait', len(saved()['strokes']) == 2, len(saved()['strokes']))
    pg.get_by_role('button', name='Effacer').click()
    chk('« Effacer » demande une confirmation avant de tout supprimer', len(saved()['strokes']) == 2 and pg.get_by_role('button', name='Tout effacer ?').count() == 1)
    pg.get_by_role('button', name='Non').click(); chk('« Non » conserve les traits', ink() > 0)
    pg.get_by_role('button', name='Effacer').click(); pg.get_by_role('button', name='Tout effacer ?').click(); pg.wait_for_timeout(700)
    chk('« Tout effacer ? » vide le dessin', ink() == 0 and len(saved()['strokes']) == 0)
    # toucher / stylet
    box = cv.bounding_box(); pg.touchscreen.tap(box['x'] + 100, box['y'] + 100); pg.wait_for_timeout(700)
    chk('un toucher au doigt dessine un point', len(saved()['strokes']) == 1)
    pg.screenshot(path=D + '/dessin.png')

    print('== Confidentialité et fin d\'examen ==')
    chk('AUCUNE requête réseau pendant tout l\'usage (texte, dessin, sauvegarde)', not reqs, reqs)
    pg.get_by_role('button', name='Texte').click(); pg.wait_for_selector('textarea')
    pg.evaluate('window.clearScratchpad(77)')
    chk('à la remise, le brouillon de la tentative est effacé', saved() is None)
    pg.evaluate('k=>localStorage.setItem(k, JSON.stringify({text:"vieux",strokes:[],ts:Date.now()-5*24*3600*1000}))', 'cei_exam_scratch_5')
    pg.evaluate('k=>localStorage.setItem(k, JSON.stringify({text:"récent",strokes:[],ts:Date.now()}))', 'cei_exam_scratch_6')
    pg.evaluate('window.__root.unmount()'); pg.evaluate('window.mount(79)'); pg.wait_for_selector('textarea')
    chk('un brouillon abandonné depuis plus de 3 jours est purgé, un récent est gardé',
        pg.evaluate('()=>localStorage.getItem("cei_exam_scratch_5")') is None and pg.evaluate('()=>localStorage.getItem("cei_exam_scratch_6")') is not None)
    pg.get_by_role('button', name='Fermer (le contenu est conservé)').click()
    chk('le bouton Fermer prévient la page', pg.evaluate('()=>window.__closed===true'))
    chk('aucune erreur dans la console', not errors, errors)
    b.close()
shutil.copy(D + '/dessin.png', '/tmp/scratchpad_dessin.png') if os.path.exists(D + '/dessin.png') else None
print(f"\n{sum(RES)}/{len(RES)} vérifications réussies"); sys.exit(0 if all(RES) else 1)
