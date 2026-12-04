import Link from 'next/link'
export default function GuideEnseignant() {
  return (
    <>
      <style>{`
        * { margin:0; padding:0; box-sizing:border-box; }
        body { font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif; background:#f8fafc; color:#1e293b; line-height:1.7; }
        .topbar { background:#2563eb; color:white; padding:14px 32px; display:flex; align-items:center; justify-content:space-between; position:sticky; top:0; z-index:100; box-shadow:0 2px 12px rgba(0,0,0,.2); }
        .topbar-brand { font-size:17px; font-weight:700; display:flex; align-items:center; gap:10px; }
        .topbar-brand i { font-size:22px; }
        .btn-back { background:rgba(255,255,255,.15); color:white; border:1px solid rgba(255,255,255,.3); padding:8px 18px; border-radius:8px; text-decoration:none; font-size:13px; font-weight:600; display:inline-flex; align-items:center; gap:6px; transition:.2s; }
        .btn-back:hover { background:rgba(255,255,255,.25); }
        .hero-doc { background:#2563eb; color:white; padding:60px 32px; text-align:center; }
        .hero-doc h1 { font-size:2.4rem; font-weight:800; margin-bottom:12px; }
        .hero-doc p { font-size:1.1rem; opacity:.9; max-width:600px; margin:0 auto; }
        .hero-badge { display:inline-flex; align-items:center; gap:6px; background:rgba(255,255,255,.15); border:1px solid rgba(255,255,255,.3); padding:6px 16px; border-radius:99px; font-size:13px; font-weight:600; margin-bottom:20px; }
        .content-wrap { max-width:900px; margin:0 auto; padding:48px 24px 80px; }
        .toc { background:white; border-radius:14px; border:1px solid #e2e8f0; padding:24px 28px; margin-bottom:40px; }
        .toc h3 { font-size:14px; font-weight:700; color:#64748b; text-transform:uppercase; letter-spacing:.05em; margin-bottom:14px; }
        .toc-list { list-style:none; display:flex; flex-direction:column; gap:6px; }
        .toc-list a { color:#2563eb; text-decoration:none; font-size:14px; font-weight:500; display:flex; align-items:center; gap:8px; }
        .toc-list a:hover { text-decoration:underline; }
        .toc-list a i { width:18px; text-align:center; font-size:13px; color:#94a3b8; }
        .section { background:white; border-radius:16px; border:1px solid #e2e8f0; margin-bottom:32px; overflow:hidden; }
        .section-header { background:#eff6ff; border-bottom:1px solid #bfdbfe; padding:20px 28px; display:flex; align-items:center; gap:14px; }
        .section-icon { width:48px; height:48px; background:#2563eb; border-radius:12px; display:flex; align-items:center; justify-content:center; font-size:20px; color:white; flex-shrink:0; }
        .section-header h2 { font-size:1.15rem; font-weight:700; color:#1e3a8a; margin:0; }
        .section-body { padding:28px; }
        .steps { display:flex; flex-direction:column; gap:20px; }
        .step { display:flex; gap:16px; align-items:flex-start; }
        .step-num { width:36px; height:36px; background:#2563eb; color:white; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:14px; font-weight:700; flex-shrink:0; margin-top:2px; }
        .step-content h4 { font-size:15px; font-weight:700; color:#0f172a; margin-bottom:6px; }
        .step-content p { font-size:14px; color:#475569; line-height:1.65; }
        .step-content ul { margin-top:8px; padding-left:18px; }
        .step-content li { font-size:13px; color:#64748b; margin-bottom:4px; }
        .tip { background:#fffbeb; border:1px solid #fcd34d; border-left:4px solid #f59e0b; border-radius:8px; padding:14px 16px; margin-top:14px; font-size:13px; color:#92400e; display:flex; align-items:flex-start; gap:10px; }
        .tip i { color:#f59e0b; margin-top:2px; flex-shrink:0; }
        .info { background:#eff6ff; border:1px solid #bfdbfe; border-left:4px solid #2563eb; border-radius:8px; padding:14px 16px; margin-top:14px; font-size:13px; color:#1e40af; display:flex; align-items:flex-start; gap:10px; }
        .info i { color:#2563eb; margin-top:2px; flex-shrink:0; }
        .feature-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(240px,1fr)); gap:14px; margin-top:16px; }
        .feature-item { background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:16px; }
        .feature-item i { color:#2563eb; font-size:18px; margin-bottom:10px; display:block; }
        .feature-item h5 { font-size:13px; font-weight:700; color:#0f172a; margin-bottom:6px; }
        .feature-item p { font-size:12px; color:#64748b; line-height:1.5; }
        .guide-img { display:block; width:100%; max-width:720px; margin:18px auto 6px; border-radius:12px; border:1px solid #e2e8f0; box-shadow:0 4px 16px rgba(0,0,0,.08); }
        footer.doc-footer { background:#1e293b; color:rgba(255,255,255,.7); text-align:center; padding:32px; font-size:13px; }
        footer.doc-footer a { color:#60a5fa; text-decoration:none; font-weight:600; }
        @media(max-width:640px) { .hero-doc h1 { font-size:1.8rem; } .content-wrap { padding:24px 16px 60px; } }
      `}</style>

      <div className="topbar">
        <div className="topbar-brand">
          <i className="fas fa-graduation-cap" /> Centre d&apos;Examen Intelligent
        </div>
        <Link href="/" className="btn-back"><i className="fas fa-arrow-left" /> Retour à l&apos;accueil</Link>
      </div>

      <div className="hero-doc">
        <div className="hero-badge"><i className="fas fa-chalkboard-teacher" /> Pour les Enseignants</div>
        <h1>Guide Enseignant</h1>
        <p>Tout ce que vous devez savoir pour créer, surveiller et corriger des examens sur la plateforme CEI.</p>
      </div>

      <div className="content-wrap">

        <div className="toc">
          <h3><i className="fas fa-list" /> &nbsp;Sommaire</h3>
          <ul className="toc-list">
            <li><a href="#creer-sujet"><i className="fas fa-file-alt" /> 1. Créer un sujet d&apos;examen</a></li>
            <li><a href="#creer-examen"><i className="fas fa-plus-circle" /> 2. Créer et configurer un examen en ligne</a></li>
            <li><a href="#client"><i className="fas fa-lock" /> 2b. Exiger l&apos;application CEI Examen — poste verrouillé</a></li>
            <li><a href="#parametres"><i className="fas fa-sliders" /> 2c. Modifier les paramètres d&apos;un examen après sa création</a></li>
            <li><a href="#activer"><i className="fas fa-play-circle" /> 3. Activer l&apos;examen et surveiller</a></li>
            <li><a href="#dashboard"><i className="fas fa-tachometer-alt" /> 4. Dashboard de surveillance en temps réel</a></li>
            <li><a href="#corriger"><i className="fas fa-robot" /> 5. Corriger les copies avec l&apos;IA</a></li>
            <li><a href="#enregistrements"><i className="fas fa-film" /> 6. Accéder aux enregistrements</a></li>
            <li><a href="#appel-prive"><i className="fas fa-phone" /> 6b. Appel privé étudiant</a></li>
            <li><a href="#notes"><i className="fas fa-star" /> 7. Publier les notes</a></li>
            <li><a href="#surveillants"><i className="fas fa-user-shield" /> 8. Groupes Surveillants — affectation automatique, vigilance et reprise</a></li>
          </ul>
        </div>

        {/* 1. Créer un sujet */}
        <div className="section" id="creer-sujet">
          <div className="section-header">
            <div className="section-icon"><i className="fas fa-file-alt" /></div>
            <h2>1. Créer un sujet d&apos;examen</h2>
          </div>
          <div className="section-body">
            <div className="steps">
              <div className="step">
                <div className="step-num">1</div>
                <div className="step-content">
                  <h4>Accéder à la gestion des sujets</h4>
                  <p>Dans le menu principal, cliquez sur <strong>Sujets d&apos;Examens</strong>. Vous verrez la liste de vos sujets existants et le bouton <strong>+ Nouveau Sujet</strong>.</p>
                </div>
              </div>
              <div className="step">
                <div className="step-num">2</div>
                <div className="step-content">
                  <h4>Rédiger ou téléverser le sujet</h4>
                  <p>Deux méthodes disponibles :</p>
                  <ul>
                    <li><strong>Téléversement</strong> : importez un fichier PDF ou Word — l&apos;IA analyse automatiquement le contenu et génère un barème de notation correspondant.</li>
                    <li><strong>Génération IA</strong> : choisissez un EC (Élément Constitutif), la difficulté, le niveau et la <strong>durée souhaitée de l&apos;examen</strong>, puis cliquez sur &quot;Générer des Suggestions d&apos;Examen avec IA&quot;. Sélectionnez une suggestion pour générer un examen complet avec questions numérotées et points.</li>
                  </ul>
                  <div className="tip"><i className="fas fa-lightbulb" /> Après création, un aperçu du sujet ET du barème généré s&apos;affiche pour validation avant utilisation — le contenu généré par l&apos;IA reste entièrement modifiable dans cet aperçu, rien n&apos;est jamais enregistré sans votre validation.</div>
                  <div className="info"><i className="fas fa-info-circle" /> Les suggestions générées affichent désormais le domaine et le niveau détectés par l&apos;IA, ainsi qu&apos;un aperçu dépliable des questions type — utile pour comparer plusieurs suggestions avant de lancer la génération complète du sujet.</div>
                  <div className="info"><i className="fas fa-shield-halved" /> La difficulté et la durée que vous choisissez sont des contraintes imposées à l&apos;IA, jamais laissées à sa discrétion : les 3 suggestions générées respectent toujours exactement vos réglages (l&apos;IA adapte le nombre et la complexité des questions à la durée demandée, sans jamais en proposer une autre).</div>
                  <img className="guide-img" src="/screenshots/capture-4.jpg" alt="Suggestions de sujets générées par l'IA, avec bouton Utiliser ce Sujet" />
                </div>
              </div>
              <div className="step">
                <div className="step-num">3</div>
                <div className="step-content">
                  <h4>Vérifier la séparation questions / barème</h4>
                  <p>Le barème de notation (qui contient les réponses) est stocké séparément. Les étudiants ne voient <strong>jamais</strong> le barème pendant l&apos;examen.</p>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 2. Créer un examen */}
        <div className="section" id="creer-examen">
          <div className="section-header">
            <div className="section-icon"><i className="fas fa-plus-circle" /></div>
            <h2>2. Créer et configurer un examen en ligne</h2>
          </div>
          <div className="section-body">
            <div className="steps">
              <div className="step">
                <div className="step-num">1</div>
                <div className="step-content">
                  <h4>Ouvrir la création d&apos;examen</h4>
                  <p>Dans <strong>Examens en Ligne</strong>, cliquez sur <strong>+ Créer un Examen</strong>. Remplissez le formulaire :</p>
                  <ul>
                    <li>Titre de l&apos;examen, sujet associé</li>
                    <li>Date/heure de début et de fin — la <strong>durée est calculée automatiquement</strong> à partir de ces deux dates</li>
                    <li>Instructions optionnelles</li>
                  </ul>
                  <div className="info"><i className="fas fa-info-circle" /> Si l&apos;EC du sujet a un <a href="#surveillants" style={{color:'#2563eb',fontWeight:600}}>Groupe Surveillants</a> rattaché, ses membres sont automatiquement affectés à cet examen dès sa création — aucune sélection manuelle de surveillants n&apos;est nécessaire ici.</div>
                  <img className="guide-img" src="/screenshots/capture-5.jpg" alt="Formulaire de création d'un examen en ligne avec paramètres de sécurité" />
                </div>
              </div>
              <div className="step">
                <div className="step-num">2</div>
                <div className="step-content">
                  <h4>Configurer la sécurité anti-triche</h4>
                  <p>Ajustez les paramètres de surveillance selon vos besoins :</p>
                  <div className="feature-grid">
                    <div className="feature-item"><i className="fas fa-exchange-alt" /><h5>Changements de fenêtre</h5><p>Nombre max avant bannissement automatique</p></div>
                    <div className="feature-item"><i className="fas fa-eye-slash" /><h5>Visage absent</h5><p>Seuil de détections &quot;aucun visage&quot; avant alerte</p></div>
                    <div className="feature-item"><i className="fas fa-ban" /><h5>Copier/Coller</h5><p>Activer/désactiver le presse-papier</p></div>
                    <div className="feature-item"><i className="fas fa-mouse-pointer" /><h5>Clic droit</h5><p>Bloquer le menu contextuel</p></div>
                    <div className="feature-item"><i className="fas fa-terminal" /><h5>Outils Dev</h5><p>Bannir si outils développeur détectés</p></div>
                    <div className="feature-item"><i className="fas fa-file-download" /><h5>Téléchargement des fichiers</h5><p>Interdit par défaut — bloque notamment le bouton de téléchargement natif des vidéos/audios du sujet, indépendamment du clic droit</p></div>
                    <div className="feature-item"><i className="fas fa-calculator" /><h5>Calculatrice intégrée</h5><p>Désactivée par défaut — activez-la pour les examens qui en ont besoin (maths, sciences, finance...). Calculatrice scientifique accessible directement sur la page de composition, pour éviter que l&apos;étudiant sorte une calculatrice physique ou un téléphone, du matériel que le surveillant ne peut pas vérifier</p></div>
                    <div className="feature-item"><i className="fas fa-pen-to-square" /><h5>Brouillon intégré</h5><p>Désactivé par défaut — activez-le pour les épreuves où les étudiants ont besoin de poser des calculs ou une démonstration avant de répondre (maths surtout). Zone de texte avec symboles mathématiques et dessin libre, à la place de la feuille papier. Il est privé : il reste sur l&apos;appareil de l&apos;étudiant, n&apos;est ni envoyé, ni noté, ni visible de vous, et il est effacé à la remise</p></div>
                    <div className="feature-item"><i className="fas fa-mobile-screen" /><h5>Caméra secondaire (smartphone)</h5><p>Désactivée par défaut — activez-la pour exiger un second angle de vue (via le téléphone de l&apos;étudiant) en plus de la caméra de l&apos;ordinateur, utile pour couvrir le bureau et les mains. L&apos;étudiant couple son téléphone par QR code avant d&apos;accéder à l&apos;examen</p></div>
                  </div>
                  <div className="info"><i className="fas fa-info-circle" /> Aucun site web ne peut techniquement empêcher la fermeture d&apos;un onglet — c&apos;est une restriction de sécurité de tous les navigateurs.</div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 3. Activer */}
        <div className="section" id="client">
          <div className="section-header"><div className="section-icon"><i className="fas fa-lock" /></div><h2>2b. Exiger l&apos;application CEI Examen — poste verrouillé</h2></div>
          <div className="section-body">
            <p style={{color:'#475569',marginBottom:16}}>L&apos;application <strong>CEI Examen</strong> est l&apos;équivalent de Safe Exam Browser pour la plateforme : une application que l&apos;étudiant installe et qui <strong>prend le contrôle de son poste</strong> pendant l&apos;examen. Un navigateur ne peut pas le faire : seule une application installée peut empêcher de quitter.</p>
            <div className="steps">
              <div className="step"><div className="step-num">1</div><div className="step-content"><h4>L&apos;activer</h4><p>À la création de l&apos;examen (section Sécurité) ou plus tard dans <strong>Paramètres</strong>, cochez <strong>« Exiger l&apos;application CEI Examen »</strong>. Sans cette case, l&apos;examen reste accessible dans un navigateur ; avec elle, un étudiant sans l&apos;application voit l&apos;écran « Application CEI Examen requise » et ne peut pas démarrer. Le contrôle s&apos;applique aussi à la reprise après déconnexion.</p></div></div>
              <div className="step"><div className="step-num">2</div><div className="step-content"><h4>Ce que fait l&apos;application</h4>
                <ul>
                  <li>Plein écran verrouillé, toujours au premier plan, impossible à fermer, réduire ou déplacer.</li>
                  <li>Raccourcis de sortie bloqués (Alt+Tab, touche Windows, F5, F12, Ctrl+W…) et un seul site autorisé.</li>
                  <li><strong>Toutes les autres applications sont fermées</strong> : bloc-notes, Word, navigateurs, assistants d&apos;intelligence artificielle (Claude, ChatGPT…), messageries. L&apos;étudiant voit la liste et peut les fermer avant de commencer ; toute application qui s&apos;ouvre ensuite est fermée aussitôt.</li>
                  <li>Second écran masqué, presse-papiers vidé en continu, captures d&apos;écran noires.</li>
                  <li>Logiciels de partage d&apos;écran, de contrôle à distance et machines virtuelles détectés. Les <strong>outils de bureau à distance</strong> (TeamViewer, AnyDesk, Bureau à distance Windows…) sont <strong>arrêtés dès leur détection</strong>, et un poste utilisé à distance <strong>ne peut pas démarrer</strong> l&apos;examen.</li>
                  <li><strong>Ports bloqués</strong> : l&apos;examen <strong>ne démarre pas</strong> tant qu&apos;un second écran ou un câble de projection (HDMI, VGA, DisplayPort, projection sans fil) ou une clé / un disque USB est branché ; l&apos;étudiant reçoit la consigne de les débrancher. Pendant l&apos;examen, un disque USB est <strong>éjecté</strong> et une sortie vidéo externe est <strong>coupée</strong> dès que le système le permet, l&apos;écran supplémentaire est recouvert de noir, et chaque tentative apparaît au surveillant. Les claviers, souris, casques et la caméra restent autorisés.</li>
                  <li>La touche <strong>Échap</strong>, les touches de fonction et les raccourcis de sortie n&apos;atteignent jamais la page : plus de message « Revenir à l&apos;examen » provoqué par une touche.</li>
                </ul></div></div>
              <div className="step"><div className="step-num">+</div><div className="step-content"><h4>Assistance technique, applications tolérées, machines virtuelles</h4>
                <p>Quand l&apos;application est exigée, trois réglages apparaissent (à la création ou dans <strong>Paramètres</strong>) :</p>
                <ul>
                  <li><strong>Sites d&apos;assistance</strong> : cochez Teranga Meet ou Jokko Meet, ou ajoutez vos propres adresses https (5 au plus). L&apos;étudiant les ouvre avec le bouton <em>Assistance technique</em>, dans une fenêtre de l&apos;application qui ne peut pas aller ailleurs : vous pouvez ainsi dépanner un étudiant sans lui ouvrir le reste d&apos;Internet. Modifiable même examen en cours. Chaque ouverture est enregistrée.</li>
                  <li><strong>Applications tolérées</strong> : noms de programmes (ex. <em>whatsapp</em>) que l&apos;application ne ferme pas. Jamais un outil de contrôle à distance. Modifiable même examen en cours.</li>
                  <li><strong>Refuser les machines virtuelles</strong> : l&apos;étudiant doit composer sur un ordinateur physique (verrouillé une fois l&apos;examen ouvert).</li>
                </ul>
                <p>La <strong>sortie d&apos;urgence</strong> n&apos;est plus un code unique : le surveillant (ou vous) génère pour un étudiant précis un code aléatoire, à usage unique, valable 15 minutes, vérifié par le serveur.</p></div></div>
              <div className="step"><div className="step-num">3</div><div className="step-content"><h4>Préparer vos étudiants</h4><p>Annoncez l&apos;exigence <strong>au moins une semaine avant</strong> et donnez le lien <a href="/telecharger-client" style={{color:'#2563eb',fontWeight:600}}>/telecharger-client</a>. Demandez-leur de tester l&apos;installation et de lancer le <a href="/test-poste" style={{color:'#2563eb',fontWeight:600}}>test du poste</a> (caméra, micro, partage d&apos;écran, connexion) quelques jours avant. Rappelez-leur d&apos;enregistrer leur travail avant l&apos;examen : les autres applications seront fermées.</p></div></div>
              <div className="step"><div className="step-num">4</div><div className="step-content"><h4>Suivre les incidents</h4><p>Les alertes de l&apos;application apparaissent comme les autres incidents (surveillance en direct, rapport de sécurité, feuille de la copie) : <em>Logiciel interdit détecté</em>, <em>Application étrangère fermée</em>, <em>Second écran détecté</em>, <em>Raccourci clavier bloqué</em>, <em>Tentative de fermeture</em>, <em>Machine virtuelle détectée</em>. Le bannissement n&apos;est jamais automatique pour ces événements : ils comptent comme avertissements et la décision vous revient.</p></div></div>
            </div>
            <div className="info"><i className="fas fa-info-circle" /> Verrouillé dès l&apos;ouverture de l&apos;examen : l&apos;exigence de l&apos;application ne peut plus être modifiée une fois l&apos;examen en cours (règle du standard : on ne change pas les règles en cours de partie).</div>
            <div className="tip"><i className="fas fa-lightbulb" /><div><strong>Limites à connaître :</strong> aucune application ne peut intercepter Ctrl+Alt+Suppr ni la coupure de courant, et un étudiant très déterminé peut chercher à usurper l&apos;application ; tout est donc enregistré pour que le surveillant et vous décidiez. Les versions Windows et Mac ne sont pas signées par un éditeur : l&apos;étudiant peut voir un avertissement à la première ouverture, qu&apos;il doit passer (voir le Guide Étudiant). Faites passer un examen test avec l&apos;option avant un examen important.</div></div>
          </div>
        </div>

        <div className="section" id="parametres">
          <div className="section-header"><div className="section-icon"><i className="fas fa-sliders" /></div><h2>2c. Modifier les paramètres d&apos;un examen après sa création</h2></div>
          <div className="section-body">
            <p style={{color:'#475569',marginBottom:16}}>Sur la carte d&apos;un examen <strong>Planifié</strong> ou <strong>En cours</strong>, le bouton <strong>Paramètres</strong> rouvre tous les réglages de la création. Les règles suivent le standard des plateformes d&apos;examen :</p>
            <ul style={{paddingLeft:20,color:'#475569',fontSize:14,lineHeight:1.8}}>
              <li><strong>Planifié :</strong> tout est modifiable (titre, sujet tant qu&apos;aucune copie n&apos;existe, horaire, composition, surveillance, autorisations, correction, application CEI Examen).</li>
              <li><strong>En cours :</strong> vous pouvez changer le titre, la consigne, les seuils d&apos;alerte, les autorisations (copier-coller, clic droit, téléchargement, calculatrice), la caméra secondaire et la correction automatique ; la <strong>fin ne peut qu&apos;être repoussée</strong>. Le sujet, la date de début, la pagination, l&apos;ordre aléatoire, le minuteur par page, la vérification d&apos;identité, le scan de l&apos;environnement et l&apos;application CEI Examen sont verrouillés (la raison est affichée à côté de chaque champ grisé).</li>
              <li><strong>Terminé :</strong> plus rien ne se modifie.</li>
            </ul>
            <div className="info"><i className="fas fa-info-circle" /> Les changements faits pendant l&apos;examen préviennent le personnel de surveillance ; les réglages de surveillance s&apos;appliquent aux étudiants à leur prochain chargement de page, une prolongation les atteint tout de suite.</div>
          </div>
        </div>

        <div className="section" id="activer">
          <div className="section-header">
            <div className="section-icon"><i className="fas fa-play-circle" /></div>
            <h2>3. Activer l&apos;examen</h2>
          </div>
          <div className="section-body">
            <div className="steps">
              <div className="step">
                <div className="step-num">1</div>
                <div className="step-content">
                  <h4>Passer de &quot;Planifié&quot; à &quot;En cours&quot;</h4>
                  <p>Sur la carte de l&apos;examen, cliquez sur le bouton <strong>Activer</strong>. Le statut passe à <span style={{color:'#059669',fontWeight:700}}>En cours</span>. Les étudiants peuvent maintenant composer pendant la plage horaire définie.</p>
                  <div className="info"><i className="fas fa-info-circle" /> Si un étudiant clique sur &quot;Composer&quot; avant l&apos;heure, il voit une alerte avec la date et l&apos;heure exactes de début.</div>
                  <img className="guide-img" src="/screenshots/capture-6.jpg" alt="Carte d'examen planifié avec le bouton Activer" />
                </div>
              </div>
              <div className="step">
                <div className="step-num">2</div>
                <div className="step-content">
                  <h4>Reprogrammer sans recréer l&apos;examen</h4>
                  <p>Tant que l&apos;examen est en <strong>Brouillon</strong> ou <strong>Planifié</strong>, le bouton <strong>Reprogrammer</strong> permet de changer directement la nouvelle date/heure de début et de fin — la durée est recalculée automatiquement, pas besoin de recréer l&apos;examen.</p>
                </div>
              </div>
              <div className="step">
                <div className="step-num">3</div>
                <div className="step-content">
                  <h4>Ouvrir le Dashboard de Surveillance</h4>
                  <p>Cliquez sur <strong>Surveiller</strong> sur la carte de l&apos;examen. Le dashboard s&apos;ouvre dans un nouvel onglet avec les flux vidéo en direct de tous les étudiants.</p>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 4. Dashboard */}
        <div className="section" id="dashboard">
          <div className="section-header">
            <div className="section-icon"><i className="fas fa-tachometer-alt" /></div>
            <h2>4. Dashboard de surveillance en temps réel</h2>
          </div>
          <div className="section-body">
            <p style={{color:'#475569',marginBottom:20}}>Le dashboard affiche une grille de toutes les tentatives actives avec vidéo en direct de chaque étudiant.</p>
            <img className="guide-img" src="/screenshots/capture-15.jpg" alt="Dashboard de surveillance en temps réel avec flux vidéo et actions par étudiant" />
            <div className="feature-grid">
              <div className="feature-item"><i className="fas fa-video" /><h5>Flux caméra HD</h5><p>Vidéo en direct de chaque étudiant (caméra + détection faciale IA)</p></div>
              <div className="feature-item"><i className="fas fa-desktop" /><h5>Partage d&apos;écran</h5><p>Bouton <span style={{color:'#3b82f6',fontWeight:700}}>Voir écran</span> quand l&apos;étudiant partage son écran — seul l&apos;écran complet est accepté</p></div>
              <div className="feature-item"><i className="fas fa-user-check" /><h5>Détection faciale IA</h5><p>Alerte automatique en cas de visage absent, non reconnu ou de plusieurs visages devant la caméra</p></div>
              <div className="feature-item"><i className="fas fa-mobile-screen" /><h5>Caméra secondaire</h5><p>Quand activée pour l&apos;examen, une miniature du flux du téléphone apparaît en incrustation sur la carte de l&apos;étudiant — cliquez dessus pour l&apos;agrandir et voir clairement les angles morts du poste de travail</p></div>
              <div className="feature-item"><i className="fas fa-bell" /><h5>Alertes en direct sur la tuile vidéo</h5><p>Bruit/parole prolongée, changement d&apos;onglet ou de focus, plein écran quitté, plusieurs écrans : un badge apparaît directement sur la vidéo de l&apos;étudiant concerné en environ une seconde, sans attendre le rafraîchissement du dashboard. L&apos;événement reste aussi consultable en détail dans &quot;Logs&quot;</p></div>
              <div className="feature-item"><i className="fas fa-phone" style={{color:'#2563eb'}} /><h5>Appel privé étudiant</h5><p>Bouton <span style={{color:'#2563eb',fontWeight:700}}>téléphone vert</span> sur chaque carte étudiant — lance un appel audio/vidéo privé isolé</p></div>
              <div className="feature-item"><i className="fas fa-chart-line" /><h5>Score de risque</h5><p>0–100% calculé en temps réel selon les incidents détectés</p></div>
              <div className="feature-item"><i className="fas fa-exclamation-triangle" /><h5>Envoyer un avertissement</h5><p>Message affiché immédiatement sur l&apos;écran de l&apos;étudiant avec popup orange</p></div>
              <div className="feature-item"><i className="fas fa-comment" /><h5>Envoyer un message</h5><p>Communication directe avec l&apos;étudiant (popup bleue sur son écran)</p></div>
              <div className="feature-item"><i className="fas fa-comment-dots" /><h5>Messages des étudiants</h5><p>Les étudiants peuvent vous écrire et demander un appel vocal via le bouton messages étudiants</p></div>
              <div className="feature-item"><i className="fas fa-ban" /><h5>Exclure un étudiant</h5><p>Bannissement immédiat avec saisie de la raison — irréversible</p></div>
              <div className="feature-item"><i className="fas fa-list" /><h5>Logs d&apos;activité</h5><p>Historique complet des événements pour chaque étudiant</p></div>
            </div>
            <div className="tip"><i className="fas fa-lightbulb" /> Les étudiants à risque élevé (score ≥ 70%) apparaissent avec un encadré rouge dans la grille pour les repérer rapidement.</div>
          </div>
        </div>

        {/* 5. Corriger */}
        <div className="section" id="corriger">
          <div className="section-header">
            <div className="section-icon"><i className="fas fa-robot" /></div>
            <h2>5. Corriger les copies avec l&apos;IA</h2>
          </div>
          <div className="section-body">
            <div className="steps">
              <div className="step">
                <div className="step-num">1</div>
                <div className="step-content">
                  <h4>Clôturer l&apos;examen</h4>
                  <p>Cliquez sur <strong>Clôturer</strong> sur la carte de l&apos;examen. Les étudiants encore en session sont soumis automatiquement.</p>
                </div>
              </div>
              <div className="step">
                <div className="step-num">2</div>
                <div className="step-content">
                  <h4>Accéder aux copies</h4>
                  <p>Rendez-vous dans <strong>Copies d&apos;Étudiants</strong>. Sélectionnez les copies soumises et lancez la correction IA. L&apos;IA utilise le barème du sujet pour noter chaque réponse avec un feedback détaillé.</p>
                </div>
              </div>
              <div className="step">
                <div className="step-num">3</div>
                <div className="step-content">
                  <h4>Revoir la correction — question par question si besoin</h4>
                  <p>CEI utilise l&apos;IA pour aller plus vite sur les tâches de correction, mais vous gardez toujours la main. Sur la page de détail d&apos;une copie corrigée, deux niveaux de révision sont possibles :</p>
                  <ul>
                    <li><strong>Note globale</strong> : remplace intégralement la note et le commentaire.</li>
                    <li><strong>Détail par question</strong> (nouveau) : ajustez le score et le commentaire d&apos;une seule question précise — la note totale se recalcule automatiquement comme la somme, sans avoir à tout renoter.</li>
                  </ul>
                  <div className="tip"><i className="fas fa-lightbulb" /> Le détail par question n&apos;est disponible que pour les copies corrigées après cette mise à jour — les copies plus anciennes n&apos;ont que la révision globale.</div>
                </div>
              </div>
              <div className="step">
                <div className="step-num">4</div>
                <div className="step-content">
                  <h4>Publier les résultats</h4>
                  <p><strong>Tant que vous n&apos;avez pas cliqué sur &quot;Publier les notes&quot;</strong> (sur la page de détail de l&apos;examen), les étudiants ne voient aucune note ni feedback — même si la copie est déjà corrigée. Vous, en revanche, voyez toujours les notes.</p>
                  <div className="info"><i className="fas fa-info-circle" /> La publication n&apos;envoie pas d&apos;email automatique — les étudiants voient simplement leur note apparaître dans &quot;Mes Copies&quot; dès que vous publiez, ou &quot;En attente de publication&quot; avant.</div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 6. Enregistrements */}
        <div className="section" id="enregistrements">
          <div className="section-header">
            <div className="section-icon"><i className="fas fa-film" /></div>
            <h2>6. Accéder aux enregistrements</h2>
          </div>
          <div className="section-body">
            <div className="steps">
              <div className="step">
                <div className="step-num">1</div>
                <div className="step-content">
                  <h4>Snapshots caméra automatiques</h4>
                  <p>Depuis le dashboard, cliquez sur le bouton <strong>Enregistrements</strong> en haut à droite. L&apos;onglet &quot;Snapshots caméra&quot; affiche toutes les captures d&apos;écran horodatées prises automatiquement pendant l&apos;examen.</p>
                </div>
              </div>
              <div className="step">
                <div className="step-num">2</div>
                <div className="step-content">
                  <h4>Vidéos enregistrées (REC)</h4>
                  <p>Si vous avez activé le bouton <strong>REC</strong> sur une carte étudiant pendant l&apos;examen, la vidéo est sauvegardée sur le serveur. L&apos;onglet &quot;Vidéos enregistrées&quot; génère des liens de téléchargement valables 2 heures.</p>
                  <div className="tip"><i className="fas fa-lightbulb" /> Les liens d&apos;accès expirent après 2 heures. Cliquez sur &quot;Actualiser&quot; pour en obtenir de nouveaux.</div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 6b. Appel privé */}
        <div className="section" id="appel-prive">
          <div className="section-header">
            <div className="section-icon" style={{background:'#2563eb'}}><i className="fas fa-phone" /></div>
            <h2>6b. Appel privé avec un étudiant</h2>
          </div>
          <div className="section-body">
            <div className="steps">
              <div className="step">
                <div className="step-num">1</div>
                <div className="step-content">
                  <h4>Initier un appel depuis le dashboard</h4>
                  <p>Sur la carte d&apos;un étudiant dans le dashboard de surveillance, cliquez sur le <strong>bouton téléphone vert</strong> <i className="fas fa-phone" style={{color:'#059669'}} />. Une fenêtre modale s&apos;ouvre avec le flux vidéo de l&apos;étudiant et votre aperçu caméra.</p>
                  <div className="info"><i className="fas fa-info-circle" /> L&apos;étudiant reçoit une notification et peut accepter ou refuser l&apos;appel. Un appel privé est totalement isolé des autres étudiants.</div>
                </div>
              </div>
              <div className="step">
                <div className="step-num">2</div>
                <div className="step-content">
                  <h4>Pendant l&apos;appel</h4>
                  <p>Vous pouvez activer/désactiver votre caméra et microphone via les boutons dans la fenêtre d&apos;appel. L&apos;étudiant peut également couper son micro. L&apos;examen continue en arrière-plan pendant l&apos;appel.</p>
                </div>
              </div>
              <div className="step">
                <div className="step-num">3</div>
                <div className="step-content">
                  <h4>Répondre à une demande d&apos;appel étudiant</h4>
                  <p>Quand un étudiant clique sur le <strong>bouton messages étudiants</strong>, le message <em>&quot;[DEMANDE_APPEL]&quot;</em> apparaît dans sa liste de messages avec un bouton <strong>&quot;Rejoindre l&apos;appel&quot;</strong>. Cliquez dessus pour démarrer l&apos;appel privé.</p>
                </div>
              </div>
              <div className="step">
                <div className="step-num">4</div>
                <div className="step-content">
                  <h4>Terminer l&apos;appel</h4>
                  <p>Cliquez sur le bouton <strong>rouge &quot;Terminer&quot;</strong> dans la fenêtre d&apos;appel. La connexion se ferme et l&apos;étudiant retourne à son interface d&apos;examen normale.</p>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 7. Notes */}
        <div className="section" id="notes">
          <div className="section-header">
            <div className="section-icon"><i className="fas fa-star" /></div>
            <h2>7. Publier les notes et relevés</h2>
          </div>
          <div className="section-body">
            <div className="steps">
              <div className="step">
                <div className="step-num">1</div>
                <div className="step-content">
                  <h4>Saisie / import des notes</h4>
                  <p>Allez dans <strong>Notes</strong>. Les notes des copies corrigées sont automatiquement associées. Vous pouvez aussi importer en masse via CSV ou saisir manuellement.</p>
                </div>
              </div>
              <div className="step">
                <div className="step-num">2</div>
                <div className="step-content">
                  <h4>Générer les relevés</h4>
                  <p>Depuis <strong>Relevés de Notes</strong>, générez les relevés semestriels officiels (PDF) avec calcul automatique du GPA et crédit ECTS.</p>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 8. Surveillants */}
        <div className="section" id="surveillants">
          <div className="section-header">
            <div className="section-icon" style={{background:'#d97706'}}><i className="fas fa-user-shield" /></div>
            <h2>8. Groupes Surveillants — affectation, vigilance et reprise</h2>
          </div>
          <div className="section-body">
            <p style={{color:'#475569',marginBottom:20}}>La surveillance ne se gère plus examen par examen : vous créez des <strong>Groupes Surveillants</strong>, les rattachez aux EC dont vous avez la charge, et tout le reste — affectation aux examens, répartition des étudiants — se fait automatiquement.</p>
            <div className="steps">
              <div className="step">
                <div className="step-num">1</div>
                <div className="step-content">
                  <h4>Créer un groupe</h4>
                  <p>Dans le menu, allez dans <strong>Groupes Surveillants</strong>. Cliquez sur <strong>+ Nouveau Groupe</strong>, donnez-lui un nom (ex. &quot;Surveillants L3 Réseaux&quot;). Vous ne voyez et ne gérez que les groupes que vous créez vous-même.</p>
                </div>
              </div>
              <div className="step">
                <div className="step-num">2</div>
                <div className="step-content">
                  <h4>Ajouter des surveillants au groupe</h4>
                  <p>Sélectionnez un ou plusieurs utilisateurs de rôle <strong>Surveillant</strong> et cliquez sur <strong>Ajouter</strong>. Chacun reçoit une notification (in-app et par email) l&apos;informant de son ajout au groupe.</p>
                </div>
              </div>
              <div className="step">
                <div className="step-num">3</div>
                <div className="step-content">
                  <h4>Rattacher le groupe à un ou plusieurs EC</h4>
                  <p>Toujours depuis la page du groupe, rattachez-le aux <strong>EC dont vous avez la charge</strong> (vous ne pouvez rattacher que vos propres EC). Les membres du groupe reçoivent une notification pour chaque nouvel EC couvert.</p>
                </div>
              </div>
              <div className="step">
                <div className="step-num">4</div>
                <div className="step-content">
                  <h4>Affectation et répartition entièrement automatiques</h4>
                  <p>Dès qu&apos;un examen est créé pour un EC couvert par un groupe, <strong>tous les membres du groupe sont automatiquement affectés</strong> comme surveillants de cet examen, et les étudiants inscrits sont <strong>répartis automatiquement</strong> entre eux (round-robin alphabétique). Aucune action manuelle n&apos;est requise.</p>
                  <div className="info"><i className="fas fa-info-circle" /> Ajouter ou retirer un membre du groupe, ou rattacher/détacher un EC, se propage immédiatement à tous les examens déjà planifiés de cet EC (pas seulement aux futurs) — les surveillants et la répartition des étudiants sont recalculés à la volée. Un examen déjà <strong>en cours</strong> n&apos;est pas touché, pour ne pas perturber une surveillance active.</div>
                </div>
              </div>
              <div className="step">
                <div className="step-num">5</div>
                <div className="step-content">
                  <h4>Un renfort ponctuel = un ajout au groupe</h4>
                  <p>Besoin d&apos;un surveillant supplémentaire pour un examen particulier ? Ajoutez-le simplement au groupe correspondant — il sera affecté automatiquement à cet examen (et à tous ceux du même EC). Il n&apos;existe plus de gestion &quot;par examen&quot; isolée du groupe.</p>
                </div>
              </div>
              <div className="step">
                <div className="step-num">6</div>
                <div className="step-content">
                  <h4>Recevoir les notifications de bannissement</h4>
                  <p>Quand un surveillant bannit un étudiant, vous recevez automatiquement une notification dans votre dashboard : le nom du surveillant, le nom de l&apos;étudiant et le motif saisi. Vous restez informé de toutes les actions disciplinaires.</p>
                </div>
              </div>
              <div className="step">
                <div className="step-num">7</div>
                <div className="step-content">
                  <h4>Régler le niveau de vigilance du groupe</h4>
                  <p>Depuis la page de gestion du groupe, choisissez le <strong>niveau de vigilance (A, B ou C)</strong> exigé de ses membres pour être comptés comme réellement actifs — pas seulement &quot;onglet ouvert&quot; :</p>
                  <ul>
                    <li><strong>A</strong> — interaction réelle (souris/clavier) sur un onglet visible</li>
                    <li><strong>B</strong> — A + a effectivement consulté un étudiant récemment</li>
                    <li><strong>C</strong> — B + vérification périodique de présence par la caméra du surveillant (aucune image transmise ni stockée)</li>
                  </ul>
                  <div className="info"><i className="fas fa-info-circle" /> Ce niveau est visible et exploité par le <strong>superviseur</strong> rattaché au groupe (s&apos;il y en a un) — c&apos;est lui qui suit l&apos;engagement réel des surveillants au quotidien. Le rattachement d&apos;un superviseur à un groupe reste réservé à l&apos;administrateur.</div>
                </div>
              </div>
              <div className="step">
                <div className="step-num">8</div>
                <div className="step-content">
                  <h4>Reprise après déconnexion — désormais automatique</h4>
                  <p>Un étudiant qui se déconnecte n&apos;a plus besoin d&apos;appeler personne pour reprendre : un code personnel lui est présenté automatiquement, qu&apos;il copie-colle lui-même. Vous êtes simplement notifié après coup (comme le surveillant et le superviseur) — aucune action requise de votre part sauf si le contexte vous semble suspect.</p>
                </div>
              </div>
              <div className="step">
                <div className="step-num">9</div>
                <div className="step-content">
                  <h4>Vérification d&apos;identité biométrique — votre rôle de dernier recours</h4>
                  <p>Chaque étudiant doit confirmer son identité par reconnaissance faciale avant chaque accès à un examen. En cas d&apos;échec répété, un appel de vérification manuelle est déclenché — l&apos;ordre de priorité pour y répondre est : <strong>surveillant assigné</strong> → <strong>superviseur du groupe</strong> → <strong>vous (enseignant), en dernier recours</strong>. Une bannière &quot;Vérification d&apos;identité&quot; apparaît alors où que vous soyez dans l&apos;application, avec un bouton pour répondre et valider.</p>
                </div>
              </div>
            </div>
          </div>
        </div>

      </div>

      <footer className="doc-footer">
        <p>Centre d&apos;Examen Intelligent — <Link href="/">Retour à l&apos;accueil</Link> · <a href="/guide-etudiant">Guide Étudiant</a> · <a href="/guide-surveillant">Guide Surveillant</a> · <a href="/guide-superviseur">Guide Superviseur</a> · <a href="/conditions">Conditions d&apos;Utilisation</a></p>
        <p style={{marginTop:16,fontSize:14.5,opacity:.8,fontWeight:600}}>Contact</p>
        <p style={{marginTop:6,fontSize:14.5,opacity:.6}}>
          <i className="fas fa-map-marker-alt" /> Cité du Savoir – Diamniadio, Castors, avenue Bourguiba, rue n°13<br />
          <i className="fas fa-phone" /> +221 30 108 41 53<br />
          <i className="fas fa-envelope" /> visioplus@unchk.edu.sn
        </p>
        <p style={{marginTop:12,opacity:.6}}>© 2026 CEI — Université Cheikh Hamidou Kane (UNCHK)</p>
      </footer>
    </>
  )
}
