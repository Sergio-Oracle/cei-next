import Link from 'next/link'
export default function GuideSurveillant() {
  return (
    <>
      <style>{`
        * { margin:0; padding:0; box-sizing:border-box; }
        body { font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif; background:#f8fafc; color:#1e293b; line-height:1.7; }
        .topbar { background:#d97706; color:white; padding:14px 32px; display:flex; align-items:center; justify-content:space-between; position:sticky; top:0; z-index:100; box-shadow:0 2px 12px rgba(0,0,0,.2); }
        .topbar-brand { font-size:17px; font-weight:700; display:flex; align-items:center; gap:10px; }
        .topbar-brand i { font-size:22px; }
        .btn-back { background:rgba(255,255,255,.15); color:white; border:1px solid rgba(255,255,255,.3); padding:8px 18px; border-radius:8px; text-decoration:none; font-size:13px; font-weight:600; display:inline-flex; align-items:center; gap:6px; transition:.2s; }
        .btn-back:hover { background:rgba(255,255,255,.25); }
        .hero-doc { background:#d97706; color:white; padding:60px 32px; text-align:center; }
        .hero-doc h1 { font-size:2.4rem; font-weight:800; margin-bottom:12px; }
        .hero-doc p { font-size:1.1rem; opacity:.9; max-width:600px; margin:0 auto; }
        .hero-badge { display:inline-flex; align-items:center; gap:6px; background:rgba(255,255,255,.15); border:1px solid rgba(255,255,255,.3); padding:6px 16px; border-radius:99px; font-size:13px; font-weight:600; margin-bottom:20px; }
        .content-wrap { max-width:900px; margin:0 auto; padding:48px 24px 80px; }
        .toc { background:white; border-radius:14px; border:1px solid #e2e8f0; padding:24px 28px; margin-bottom:40px; }
        .toc h3 { font-size:14px; font-weight:700; color:#64748b; text-transform:uppercase; letter-spacing:.05em; margin-bottom:14px; }
        .toc-list { list-style:none; display:flex; flex-direction:column; gap:6px; }
        .toc-list a { color:#d97706; text-decoration:none; font-size:14px; font-weight:500; display:flex; align-items:center; gap:8px; }
        .toc-list a:hover { text-decoration:underline; }
        .toc-list a i { width:18px; text-align:center; font-size:13px; color:#94a3b8; }
        .section { background:white; border-radius:16px; border:1px solid #e2e8f0; margin-bottom:32px; overflow:hidden; }
        .section-header { background:#fffbeb; border-bottom:1px solid #fcd34d; padding:20px 28px; display:flex; align-items:center; gap:14px; }
        .section-icon { width:48px; height:48px; background:#d97706; border-radius:12px; display:flex; align-items:center; justify-content:center; font-size:20px; color:white; flex-shrink:0; }
        .section-header h2 { font-size:1.15rem; font-weight:700; color:#78350f; margin:0; }
        .section-body { padding:28px; }
        .steps { display:flex; flex-direction:column; gap:20px; }
        .step { display:flex; gap:16px; align-items:flex-start; }
        .step-num { width:36px; height:36px; background:#d97706; color:white; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:14px; font-weight:700; flex-shrink:0; margin-top:2px; }
        .step-content h4 { font-size:15px; font-weight:700; color:#0f172a; margin-bottom:6px; }
        .step-content p { font-size:14px; color:#475569; line-height:1.65; }
        .step-content ul { margin-top:8px; padding-left:18px; }
        .step-content li { font-size:13px; color:#64748b; margin-bottom:4px; }
        .tip { background:#fffbeb; border:1px solid #fcd34d; border-left:4px solid #f59e0b; border-radius:8px; padding:14px 16px; margin-top:14px; font-size:13px; color:#92400e; display:flex; align-items:flex-start; gap:10px; }
        .tip i { color:#f59e0b; margin-top:2px; flex-shrink:0; }
        .info { background:#eff6ff; border:1px solid #bfdbfe; border-left:4px solid #2563eb; border-radius:8px; padding:14px 16px; margin-top:14px; font-size:13px; color:#1e40af; display:flex; align-items:flex-start; gap:10px; }
        .info i { color:#2563eb; margin-top:2px; flex-shrink:0; }
        .danger { background:#fff1f2; border:1px solid #fecdd3; border-left:4px solid #ef4444; border-radius:8px; padding:14px 16px; margin-top:14px; font-size:13px; color:#9f1239; display:flex; align-items:flex-start; gap:10px; }
        .danger i { color:#ef4444; margin-top:2px; flex-shrink:0; }
        .success { background:#ecfdf5; border:1px solid #a7f3d0; border-left:4px solid #059669; border-radius:8px; padding:14px 16px; margin-top:14px; font-size:13px; color:#065f46; display:flex; align-items:flex-start; gap:10px; }
        .success i { color:#059669; margin-top:2px; flex-shrink:0; }
        .feature-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(220px,1fr)); gap:14px; margin-top:16px; }
        .feature-item { background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:16px; }
        .feature-item i { color:#d97706; font-size:18px; margin-bottom:10px; display:block; }
        .feature-item h5 { font-size:13px; font-weight:700; color:#0f172a; margin-bottom:6px; }
        .feature-item p { font-size:12px; color:#64748b; line-height:1.5; }
        .status-row { display:flex; align-items:center; gap:12px; padding:10px 14px; border-radius:8px; margin-bottom:8px; }
        .status-dot { width:14px; height:14px; border-radius:50%; flex-shrink:0; }
        .status-row p { font-size:13px; color:#475569; margin:0; }
        .action-card { border-radius:12px; padding:18px; border:1px solid; margin-bottom:12px; display:flex; align-items:flex-start; gap:14px; }
        .action-icon { width:40px; height:40px; border-radius:10px; display:flex; align-items:center; justify-content:center; flex-shrink:0; font-size:17px; }
        .guide-img { display:block; width:100%; max-width:720px; margin:18px auto 6px; border-radius:12px; border:1px solid #e2e8f0; box-shadow:0 4px 16px rgba(0,0,0,.08); }
        footer.doc-footer { background:#1e293b; color:rgba(255,255,255,.7); text-align:center; padding:32px; font-size:13px; }
        footer.doc-footer a { color:#fbbf24; text-decoration:none; font-weight:600; }
        @media(max-width:640px) { .hero-doc h1 { font-size:1.8rem; } .content-wrap { padding:24px 16px 60px; } }
      `}</style>

      <div className="topbar">
        <div className="topbar-brand"><i className="fas fa-graduation-cap" /> Centre d&apos;Examen Intelligent</div>
        <Link href="/" className="btn-back"><i className="fas fa-arrow-left" /> Retour à l&apos;accueil</Link>
      </div>

      <div className="hero-doc">
        <div className="hero-badge"><i className="fas fa-eye" /> Pour les Surveillants</div>
        <h1>Guide Surveillant</h1>
        <p>Tout ce que vous devez savoir pour surveiller des examens en ligne, gérer votre groupe d&apos;étudiants et garantir l&apos;intégrité académique.</p>
      </div>

      <div className="content-wrap">
        <div className="toc">
          <h3><i className="fas fa-list" /> &nbsp;Sommaire</h3>
          <ul className="toc-list">
            <li><a href="#role"><i className="fas fa-info-circle" /> 1. Le rôle Surveillant — vue d&apos;ensemble</a></li>
            <li><a href="#connexion"><i className="fas fa-sign-in-alt" /> 2. Se connecter et accéder à l&apos;interface</a></li>
            <li><a href="#dashboard"><i className="fas fa-tachometer-alt" /> 3. Tableau de bord — comprendre les statistiques</a></li>
            <li><a href="#surveiller"><i className="fas fa-shield-alt" /> 4. Surveiller un examen en direct</a></li>
            <li><a href="#detection"><i className="fas fa-user-check" /> 5. Indicateurs de détection et alertes</a></li>
            <li><a href="#actions"><i className="fas fa-tools" /> 6. Actions disponibles</a></li>
            <li><a href="#appel"><i className="fas fa-phone" /> 7. Appel privé avec un étudiant</a></li>
            <li><a href="#bannissement"><i className="fas fa-ban" /> 8. Bannissement et notification à l&apos;enseignant</a></li>
            <li><a href="#vigilance"><i className="fas fa-shield-halved" /> 9. Niveau de vigilance — comment votre engagement est mesuré</a></li>
            <li><a href="#reprise"><i className="fas fa-key" /> 10. Reprise après déconnexion — notification automatique</a></li>
            <li><a href="#identite"><i className="fas fa-camera" /> 11. Appel de vérification d&apos;identité (biométrie)</a></li>
            <li><a href="#client"><i className="fas fa-lock" /> 12. Examens avec l&apos;application CEI Examen — incidents et sortie d&apos;urgence</a></li>
            <li><a href="#conduite"><i className="fas fa-clipboard-check" /> 13. Conduite à tenir et questions fréquentes</a></li>
          </ul>
        </div>

        {/* 1. Rôle */}
        <div className="section" id="role">
          <div className="section-header"><div className="section-icon"><i className="fas fa-info-circle" /></div><h2>1. Le rôle Surveillant — vue d&apos;ensemble</h2></div>
          <div className="section-body">
            <p style={{color:'#475569',marginBottom:20}}>Le surveillant est un acteur clé de l&apos;intégrité des examens en ligne. Contrairement à l&apos;enseignant qui gère l&apos;ensemble de la promotion, le surveillant se concentre sur un <strong>groupe réduit d&apos;étudiants qui lui est assigné</strong>.</p>
            <div className="feature-grid">
              <div className="feature-item"><i className="fas fa-user-shield" /><h5>Affectation via un Groupe Surveillants</h5><p>Un enseignant (ou l&apos;admin) vous ajoute à un <strong>Groupe Surveillants</strong> rattaché à un ou plusieurs EC. Dès qu&apos;un examen est créé pour ces EC, vous y êtes <strong>automatiquement affecté</strong> — aucune action de votre part n&apos;est nécessaire.</p></div>
              <div className="feature-item"><i className="fas fa-bell" /><h5>Notifications automatiques</h5><p>Vous recevez une notification (in-app et par email) à chaque étape : ajout au groupe, nouvel EC couvert par votre groupe, et affectation à un examen concret.</p></div>
              <div className="feature-item"><i className="fas fa-filter" /><h5>Vue filtrée</h5><p>Vous ne voyez que les étudiants qui vous sont attribués — pas l&apos;ensemble de la promotion. Cela facilite une surveillance attentive.</p></div>
              <div className="feature-item"><i className="fas fa-bolt" /><h5>Action directe</h5><p>Vous pouvez avertir, envoyer un message ou bannir immédiatement un étudiant qui vous est attribué. L&apos;enseignant est notifié de vos actions.</p></div>
              <div className="feature-item"><i className="fas fa-phone" /><h5>Appel privé</h5><p>Vous pouvez ouvrir un appel audio/vidéo privé avec l&apos;un de vos étudiants à tout moment pendant l&apos;examen.</p></div>
              <div className="feature-item"><i className="fas fa-shield-halved" /><h5>Niveau de vigilance</h5><p>Votre engagement pendant une surveillance est suivi (interaction réelle, consultation d&apos;étudiants, et parfois vérification caméra) — voir la section 9 pour le détail.</p></div>
            </div>
            <div className="tip"><i className="fas fa-lightbulb" /> Un enseignant peut aussi se désigner lui-même comme surveillant en s&apos;ajoutant à un groupe.</div>
          </div>
        </div>

        {/* 2. Connexion */}
        <div className="section" id="connexion">
          <div className="section-header"><div className="section-icon"><i className="fas fa-sign-in-alt" /></div><h2>2. Se connecter et accéder à l&apos;interface</h2></div>
          <div className="section-body">
            <div className="steps">
              <div className="step"><div className="step-num">1</div><div className="step-content"><h4>Recevoir vos identifiants</h4><p>Un administrateur crée votre compte avec le rôle <strong>Surveillant</strong>. Vous recevez un email contenant votre adresse email et votre mot de passe temporaire.</p></div></div>
              <div className="step"><div className="step-num">2</div><div className="step-content"><h4>Se connecter sur la plateforme</h4><p>Rendez-vous sur l&apos;adresse communiquée par votre établissement. Entrez votre email et votre mot de passe, puis cliquez sur <strong>Connexion</strong>.</p></div></div>
              <div className="step"><div className="step-num">3</div><div className="step-content"><h4>Interface dédiée au surveillant</h4><p>Après connexion, vous accédez directement à votre <strong>Tableau de Bord Surveillant</strong>. Il n&apos;y a qu&apos;un seul onglet disponible : <em>Mes Examens</em>. Vous ne pouvez pas accéder aux autres fonctionnalités de la plateforme (correction, notes, etc.).</p><div className="info"><i className="fas fa-info-circle" /> Votre interface est intentionnellement épurée. Seuls les outils de surveillance vous sont accessibles.</div></div></div>
            </div>
          </div>
        </div>

        {/* 3. Dashboard */}
        <div className="section" id="dashboard">
          <div className="section-header"><div className="section-icon"><i className="fas fa-tachometer-alt" /></div><h2>3. Tableau de bord — comprendre les statistiques</h2></div>
          <div className="section-body">
            <p style={{color:'#475569',marginBottom:20}}>La page d&apos;accueil de votre espace affiche un résumé de vos missions en cours.</p>
            <img className="guide-img" src="/screenshots/capture-9.jpg" alt="Tableau de bord Surveillant avec statistiques et liste des étudiants par examen" />
            <div className="feature-grid">
              <div className="feature-item"><i className="fas fa-play-circle" style={{color:'#10b981'}} /><h5>En cours</h5><p>Nombre d&apos;examens actuellement actifs auxquels vous êtes affecté.</p></div>
              <div className="feature-item"><i className="fas fa-laptop-code" style={{color:'#3b82f6'}} /><h5>Examens assignés</h5><p>Total des examens (passés, présents et à venir) pour lesquels vous avez été désigné surveillant.</p></div>
              <div className="feature-item"><i className="fas fa-user-graduate" style={{color:'#2563eb'}} /><h5>Étudiants à surveiller</h5><p>Nombre total d&apos;étudiants dans vos groupes, tous examens confondus.</p></div>
            </div>
            <div style={{marginTop:24}}>
              <h4 style={{fontSize:17,fontWeight:700,color:'#0f172a',marginBottom:12}}><i className="fas fa-exclamation-circle" style={{color:'#d97706'}} /> &nbsp;Panneau &quot;Examens en cours — Action requise&quot;</h4>
              <p style={{fontSize:17,color:'#475569'}}>Quand un examen est actif, une bannière verte apparaît en haut du tableau de bord avec un bouton <strong>&quot;Surveiller maintenant&quot;</strong>. C&apos;est votre point d&apos;entrée principal pendant un examen.</p>
            </div>
            <div style={{marginTop:20}}>
              <h4 style={{fontSize:17,fontWeight:700,color:'#0f172a',marginBottom:12}}><i className="fas fa-table" style={{color:'#64748b'}} /> &nbsp;Tableau &quot;Tous mes examens assignés&quot;</h4>
              <p style={{fontSize:17,color:'#475569'}}>Le tableau liste tous vos examens avec leur statut et le nombre d&apos;étudiants dans votre groupe. Le bouton <strong>Surveiller</strong> n&apos;est actif que pour les examens <span style={{color:'#059669',fontWeight:700}}>En cours</span>.</p>
            </div>
          </div>
        </div>

        {/* 4. Surveiller */}
        <div className="section" id="surveiller">
          <div className="section-header"><div className="section-icon"><i className="fas fa-shield-alt" /></div><h2>4. Surveiller un examen en direct</h2></div>
          <div className="section-body">
            <div className="steps">
              <div className="step"><div className="step-num">1</div><div className="step-content"><h4>Ouvrir la salle de surveillance</h4><p>Cliquez sur <strong>&quot;Surveiller maintenant&quot;</strong> depuis le tableau de bord, ou sur <strong>&quot;Surveiller&quot;</strong> dans le tableau des examens. La salle de surveillance s&apos;ouvre dans une <strong>nouvelle fenêtre</strong>.</p><div className="tip"><i className="fas fa-lightbulb" /> Gardez cette fenêtre ouverte pendant toute la durée de l&apos;examen. Vous pouvez utiliser un second écran si disponible.</div><img className="guide-img" src="/screenshots/capture-10.jpg" alt="Liste Mes Examens avec les étudiants du groupe et le bouton Surveiller" /></div></div>
              <div className="step"><div className="step-num">2</div><div className="step-content"><h4>La grille de surveillance</h4><p>Vous voyez <strong>uniquement vos étudiants assignés</strong> sous forme de cartes vidéo. Chaque carte affiche :</p><ul><li>Le <strong>flux caméra</strong> de l&apos;étudiant en direct</li><li>Le <strong>nom et prénom</strong> de l&apos;étudiant</li><li>Le <strong>statut de détection faciale</strong> (indicateur coloré)</li><li>Le <strong>score de risque</strong> (0 à 100%)</li><li>Le <strong>temps restant</strong> dans l&apos;examen</li><li>Les <strong>boutons d&apos;action</strong> (avertir, bannir, appel)</li></ul></div></div>
              <div className="step"><div className="step-num">3</div><div className="step-content"><h4>Voir l&apos;écran d&apos;un étudiant</h4><p>Si l&apos;étudiant a activé le partage d&apos;écran complet, un bouton <strong style={{color:'#3b82f6'}}>&quot;Voir écran&quot;</strong> apparaît sur sa carte. Cliquez dessus pour voir son écran en temps réel dans une fenêtre dédiée.</p><div className="info"><i className="fas fa-info-circle" /> Seul le partage d&apos;écran complet (moniteur entier) est accepté. Si un étudiant tente de partager une fenêtre ou un onglet, le système le refuse automatiquement.</div></div></div>
              <div className="step"><div className="step-num">4</div><div className="step-content"><h4>Caméra secondaire (smartphone)</h4><p>Quand l&apos;examen l&apos;exige, une petite miniature du flux du téléphone de l&apos;étudiant s&apos;affiche en incrustation sur sa carte. <strong>Cliquez sur la miniature</strong> pour l&apos;agrandir et voir clairement les angles morts de son poste de travail.</p></div></div>
              <div className="step"><div className="step-num">5</div><div className="step-content"><h4>Consulter les logs d&apos;activité</h4><p>Cliquez sur le bouton <strong>&quot;Logs&quot;</strong> sur la carte d&apos;un étudiant pour voir son historique complet d&apos;événements horodatés : changements de fenêtre, alertes visage, avertissements reçus, etc.</p></div></div>
            </div>
          </div>
        </div>

        {/* 5. Détection */}
        <div className="section" id="detection">
          <div className="section-header"><div className="section-icon"><i className="fas fa-user-check" /></div><h2>5. Indicateurs de détection et alertes</h2></div>
          <div className="section-body">
            <p style={{color:'#475569',marginBottom:20}}>Sur chaque carte étudiant, un indicateur coloré vous donne l&apos;état de la détection faciale en temps réel.</p>
            <div className="status-row" style={{background:'#ecfdf5',border:'1px solid #a7f3d0'}}><div className="status-dot" style={{background:'#10b981'}} /><p><strong>Vert — Visage détecté :</strong> Le visage de l&apos;étudiant est correctement visible et reconnu. Tout va bien.</p></div>
            <div className="status-row" style={{background:'#fffbeb',border:'1px solid #fcd34d'}}><div className="status-dot" style={{background:'#f59e0b'}} /><p><strong>Jaune — Vérification en cours :</strong> La détection hésite (mauvais éclairage, mouvement, etc.). Une recapture automatique est déclenchée. Surveillez si cela persiste.</p></div>
            <div className="status-row" style={{background:'#fff1f2',border:'1px solid #fecdd3'}}><div className="status-dot" style={{background:'#ef4444'}} /><p><strong>Rouge — Visage absent ou non reconnu :</strong> Aucun visage détecté ou le visage ne correspond pas au profil. Un avertissement automatique est envoyé à l&apos;étudiant. Intervenez si la situation dure.</p></div>
            <div className="status-row" style={{background:'#fff7ed',border:'1px solid #fed7aa'}}><div className="status-dot" style={{background:'#f97316'}} /><p><strong>Orange — Plusieurs visages :</strong> Plus d&apos;un visage est détecté devant la caméra. Cela peut indiquer une tierce personne présente. Intervenez immédiatement.</p></div>
            <div className="status-row" style={{background:'#eff6ff',border:'1px solid #bfdbfe'}}><div className="status-dot" style={{background:'#3b82f6'}} /><p><strong>Bleu — Recapture en cours :</strong> Le système est en train de mettre à jour la référence faciale. Normal après un repositionnement de l&apos;étudiant.</p></div>
            <div style={{marginTop:24}}>
              <h4 style={{fontSize:17,fontWeight:700,color:'#0f172a',marginBottom:12}}>Score de risque</h4>
              <p style={{fontSize:17,color:'#475569'}}>Chaque étudiant dispose d&apos;un <strong>score de risque de 0 à 100%</strong> calculé en temps réel en fonction des incidents accumulés (changements de fenêtre, absence de visage, etc.). <strong>Survolez le score</strong> pour voir pourquoi (points par catégorie). Un étudiant avec un score ≥ 70% apparaît avec un encadré rouge dans la grille. Voir la <a href="#conduite" style={{color:'#d97706',fontWeight:600}}>section 13</a> pour savoir quoi faire.</p>
            </div>
            <div style={{marginTop:24}}>
              <h4 style={{fontSize:17,fontWeight:700,color:'#0f172a',marginBottom:12}}>Alertes en direct sur la vidéo</h4>
              <p style={{fontSize:17,color:'#475569'}}>Pour certains incidents méritant une attention immédiate — <strong>bruit ou parole prolongée</strong>, <strong>changement d&apos;onglet ou de focus</strong>, <strong>sortie du plein écran</strong>, <strong>plusieurs écrans détectés</strong> — un badge apparaît directement sur la vidéo de l&apos;étudiant concerné, en une seconde environ, sans attendre le rafraîchissement automatique de la grille. Il disparaît de lui-même après quelques secondes, mais l&apos;événement reste consultable dans les <strong>Logs</strong> de l&apos;étudiant.</p>
            </div>
          </div>
        </div>

        {/* 6. Actions */}
        <div className="section" id="actions">
          <div className="section-header"><div className="section-icon"><i className="fas fa-tools" /></div><h2>6. Actions disponibles</h2></div>
          <div className="section-body">
            <p style={{color:'#475569',marginBottom:20}}>Toutes les actions ci-dessous ne s&apos;appliquent qu&apos;aux étudiants de votre groupe. Vous ne pouvez pas agir sur les étudiants d&apos;un autre surveillant.</p>
            <img className="guide-img" src="/screenshots/capture-15.jpg" alt="Vue de surveillance live avec les boutons d'action : avertir, message, bannir, enregistrer, écran, appel" />
            <div className="action-card" style={{background:'#fffbeb',borderColor:'#fcd34d'}}><div className="action-icon" style={{background:'#fef3c7',color:'#f59e0b'}}><i className="fas fa-exclamation-triangle" /></div><div><h4 style={{fontSize:17,fontWeight:700,color:'#0f172a',marginBottom:4}}>Envoyer un avertissement</h4><p style={{fontSize:15.5,color:'#475569'}}>Un popup orange s&apos;affiche immédiatement sur l&apos;écran de l&apos;étudiant avec votre message. À utiliser en cas de comportement suspect (absence prolongée du visage, score de risque élevé).</p></div></div>
            <div className="action-card" style={{background:'#eff6ff',borderColor:'#bfdbfe'}}><div className="action-icon" style={{background:'#dbeafe',color:'#2563eb'}}><i className="fas fa-comment" /></div><div><h4 style={{fontSize:17,fontWeight:700,color:'#0f172a',marginBottom:4}}>Envoyer un message</h4><p style={{fontSize:15.5,color:'#475569'}}>Un popup bleu s&apos;affiche sur l&apos;écran de l&apos;étudiant. Utile pour une communication discrète : lui indiquer de se repositionner devant la caméra, de partager l&apos;écran complet, etc.</p></div></div>
            <div className="action-card" style={{background:'#ecfdf5',borderColor:'#a7f3d0'}}><div className="action-icon" style={{background:'#d1fae5',color:'#059669'}}><i className="fas fa-phone" /></div><div><h4 style={{fontSize:17,fontWeight:700,color:'#0f172a',marginBottom:4}}>Appel audio/vidéo privé</h4><p style={{fontSize:15.5,color:'#475569'}}>Lance un appel privé et isolé avec l&apos;étudiant. Voir la <a href="#appel" style={{color:'#059669',fontWeight:600}}>section 7</a> pour le détail.</p></div></div>
            <div className="action-card" style={{background:'#fff1f2',borderColor:'#fecdd3'}}><div className="action-icon" style={{background:'#ffe4e6',color:'#ef4444'}}><i className="fas fa-ban" /></div><div><h4 style={{fontSize:17,fontWeight:700,color:'#0f172a',marginBottom:4}}>Bannir l&apos;étudiant</h4><p style={{fontSize:15.5,color:'#475569'}}>Exclut immédiatement l&apos;étudiant de l&apos;examen (irréversible). Voir la <a href="#bannissement" style={{color:'#ef4444',fontWeight:600}}>section 8</a> pour le détail. Saisissez toujours un motif précis avant de confirmer.</p></div></div>
            <div className="tip"><i className="fas fa-lightbulb" /> Avant de bannir, envoyez au moins un avertissement ou un message, et tentez un appel privé si la situation le permet. Le bannissement est définitif et l&apos;étudiant ne peut plus accéder à l&apos;examen.</div>
          </div>
        </div>

        {/* 7. Appel */}
        <div className="section" id="appel">
          <div className="section-header"><div className="section-icon" style={{background:'#2563eb'}}><i className="fas fa-phone" /></div><h2>7. Appel privé avec un étudiant</h2></div>
          <div className="section-body">
            <div className="steps">
              <div className="step"><div className="step-num">1</div><div className="step-content"><h4>Initier l&apos;appel</h4><p>Sur la carte de l&apos;étudiant, cliquez sur le <strong>bouton téléphone vert</strong> <i className="fas fa-phone" style={{color:'#059669'}} />. Une fenêtre s&apos;ouvre avec votre aperçu caméra et le flux vidéo de l&apos;étudiant.</p></div></div>
              <div className="step"><div className="step-num">2</div><div className="step-content"><h4>Pendant l&apos;appel</h4><p>L&apos;examen de l&apos;étudiant continue en arrière-plan pendant l&apos;appel. Vous pouvez activer/désactiver votre caméra et microphone. L&apos;appel est totalement privé — ni les autres étudiants ni les autres surveillants ne peuvent l&apos;écouter.</p><div className="info"><i className="fas fa-info-circle" /> Si l&apos;étudiant refuse l&apos;appel, il recevra tout de même une notification. Vous pouvez lui envoyer un message pour lui demander d&apos;accepter.</div></div></div>
              <div className="step"><div className="step-num">3</div><div className="step-content"><h4>Répondre à une demande de l&apos;étudiant</h4><p>L&apos;étudiant peut cliquer sur le <strong>bouton microphone violet</strong> dans son interface pour vous demander un appel. Son message <em>&quot;[DEMANDE_APPEL]&quot;</em> apparaît dans votre liste de messages avec un bouton <strong>&quot;Rejoindre l&apos;appel&quot;</strong>.</p></div></div>
              <div className="step"><div className="step-num">4</div><div className="step-content"><h4>Terminer l&apos;appel</h4><p>Cliquez sur le <strong>bouton rouge &quot;Terminer&quot;</strong> dans la fenêtre d&apos;appel pour raccrocher.</p></div></div>
            </div>
          </div>
        </div>

        {/* 8. Bannissement */}
        <div className="section" id="bannissement">
          <div className="section-header"><div className="section-icon" style={{background:'#dc2626'}}><i className="fas fa-ban" /></div><h2>8. Bannissement et notification à l&apos;enseignant</h2></div>
          <div className="section-body">
            <div className="steps">
              <div className="step"><div className="step-num">1</div><div className="step-content"><h4>Décider du bannissement</h4><p>N&apos;utilisez le bannissement qu&apos;en cas de <strong>fraude avérée ou de comportement grave</strong> : présence d&apos;une tierce personne identifiée, utilisation d&apos;un autre appareil, violation répétée des règles après avertissements.</p><div className="danger"><i className="fas fa-exclamation-triangle" /> Le bannissement est <strong>immédiat et irréversible</strong>. L&apos;étudiant est expulsé de l&apos;examen sans possibilité de revenir. Agissez avec discernement.</div></div></div>
              <div className="step"><div className="step-num">2</div><div className="step-content"><h4>Saisir le motif</h4><p>Cliquez sur le bouton <strong style={{color:'#dc2626'}}>&quot;Bannir&quot;</strong> sur la carte de l&apos;étudiant. Une boîte de dialogue s&apos;ouvre. Saisissez un motif précis et circonstancié (ex : <em>&quot;Présence d&apos;une tierce personne devant la caméra à 10h23, après 2 avertissements&quot;</em>).</p></div></div>
              <div className="step"><div className="step-num">3</div><div className="step-content"><h4>Confirmation et exécution</h4><p>Après confirmation, l&apos;étudiant est immédiatement banni. Son interface affiche un message d&apos;exclusion et sa session se ferme.</p></div></div>
              <div className="step"><div className="step-num">4</div><div className="step-content"><h4>Notification automatique à l&apos;enseignant</h4><p>Une notification est <strong>automatiquement envoyée à l&apos;enseignant responsable</strong> de l&apos;examen. Elle apparaît dans son dashboard sous forme d&apos;un message d&apos;information avec :</p><ul><li>Votre nom (le surveillant qui a agi)</li><li>Le nom de l&apos;étudiant banni</li><li>Le motif saisi</li><li>L&apos;horodatage de l&apos;action</li></ul><div className="success"><i className="fas fa-check-circle" /> L&apos;enseignant reste informé de toutes vos actions de bannissement. Il peut contester ou prendre note dans le rapport d&apos;examen.</div></div></div>
            </div>
          </div>
        </div>

        {/* 9. Vigilance */}
        <div className="section" id="vigilance">
          <div className="section-header"><div className="section-icon"><i className="fas fa-shield-halved" /></div><h2>9. Niveau de vigilance — comment votre engagement est mesuré</h2></div>
          <div className="section-body">
            <p style={{color:'#475569',marginBottom:20}}>Un superviseur (s&apos;il en existe un pour votre groupe) suit votre engagement réel pendant une surveillance — pas seulement si votre onglet est ouvert. Le niveau exigé dépend du réglage choisi pour votre groupe par l&apos;enseignant/administrateur :</p>
            <div className="feature-grid">
              <div className="feature-item"><i className="fas fa-mouse-pointer" /><h5>Niveau A — Interaction</h5><p>Vous devez interagir réellement (souris, clavier) sur la page, visible et au premier plan.</p></div>
              <div className="feature-item"><i className="fas fa-user-check" /><h5>Niveau B — + Suivi réel</h5><p>Vous devez aussi avoir consulté un étudiant précis récemment (message, écran, logs…).</p></div>
              <div className="feature-item"><i className="fas fa-video" /><h5>Niveau C — + Présence caméra</h5><p>Une vérification périodique confirme qu&apos;un visage est présent devant votre caméra.</p></div>
            </div>
            <div className="info"><i className="fas fa-info-circle" /> Si le niveau C est actif, un bandeau visible sur votre interface vous en informe. <strong>Aucune image de votre caméra n&apos;est jamais transmise ni stockée</strong> — seul un résultat oui/non (visage détecté) est envoyé.</div>
          </div>
        </div>

        {/* 10. Reprise après déconnexion */}
        <div className="section" id="reprise">
          <div className="section-header"><div className="section-icon" style={{background:'#059669'}}><i className="fas fa-key" /></div><h2>10. Reprise après déconnexion — notification automatique</h2></div>
          <div className="section-body">
            <p style={{color:'#475569',marginBottom:20}}>Le processus a changé : un étudiant qui se déconnecte n&apos;a <strong>plus besoin de vous appeler</strong> pour reprendre son examen. Un code personnel lui est présenté automatiquement dès qu&apos;il rouvre l&apos;examen — il le copie-colle lui-même pour continuer.</p>
            <div className="steps">
              <div className="step"><div className="step-num">1</div><div className="step-content"><h4>Vous êtes notifié après coup</h4><p>Dès qu&apos;un étudiant qui vous est assigné reprend son examen, vous recevez une notification (avec un signal sonore) sur votre interface — pas de mise en attente, l&apos;étudiant a déjà repris au moment où vous la voyez.</p></div></div>
              <div className="step"><div className="step-num">2</div><div className="step-content"><h4>À vous de juger</h4><p>Rien n&apos;est requis de votre part. Si la fréquence des reprises ou le contexte vous semble suspect, vous pouvez toujours contacter l&apos;étudiant via la messagerie ou l&apos;appel privé (section 7) pour clarifier la situation.</p></div></div>
            </div>
            <div className="info"><i className="fas fa-info-circle" /> Ce n&apos;est pas un relâchement de la sécurité : l&apos;identité de l&apos;étudiant est désormais vérifiée par reconnaissance faciale à chaque accès à l&apos;examen — voir la section suivante.</div>
          </div>
        </div>

        {/* 11. Appel de vérification d'identité biométrique */}
        <div className="section" id="identite">
          <div className="section-header"><div className="section-icon" style={{background:'#2563eb'}}><i className="fas fa-camera" /></div><h2>11. Appel de vérification d&apos;identité (biométrie)</h2></div>
          <div className="section-body">
            <p style={{color:'#475569',marginBottom:20}}>Chaque étudiant doit désormais confirmer son identité par reconnaissance faciale avant chaque accès à un examen. Si la reconnaissance échoue plusieurs fois de suite, un appel de vérification manuelle est déclenché automatiquement vers vous (ou le superviseur/enseignant à défaut).</p>
            <div className="steps">
              <div className="step"><div className="step-num">1</div><div className="step-content"><h4>Repérer la demande</h4><p>Un appel entrant &quot;Vérification d&apos;identité&quot; apparaît, distinct de l&apos;appel de reprise habituel — l&apos;étudiant n&apos;a pas encore commencé sa tentative à ce stade.</p></div></div>
              <div className="step"><div className="step-num">2</div><div className="step-content"><h4>Vérifier l&apos;identité</h4><p>Répondez à l&apos;appel vidéo et confirmez qu&apos;il s&apos;agit bien de l&apos;étudiant attendu, comme pour tout contrôle d&apos;identité.</p></div></div>
              <div className="step"><div className="step-num">3</div><div className="step-content"><h4>Valider</h4><p>Cliquez sur <strong>&quot;Valider l&apos;identité&quot;</strong> — l&apos;étudiant peut alors accéder à son examen normalement, sans repasser par la reconnaissance automatique.</p></div></div>
            </div>
          </div>
        </div>

        <div className="section" id="client">
          <div className="section-header"><div className="section-icon" style={{background:'#1d4ed8'}}><i className="fas fa-lock" /></div><h2>12. Examens avec l&apos;application CEI Examen — incidents et sortie d&apos;urgence</h2></div>
          <div className="section-body">
            <p style={{color:'#475569',marginBottom:16}}>Quand l&apos;enseignant exige l&apos;application <strong>CEI Examen</strong>, le poste de l&apos;étudiant est verrouillé (plein écran, autres applications fermées). L&apos;application vous envoie ses propres alertes, qui apparaissent dans le fil des incidents comme les autres :</p>
            <div className="steps">
              <div className="step"><div className="step-num">•</div><div className="step-content"><h4>Perte de focus / changement de fenêtre</h4><p>L&apos;étudiant a tenté de quitter la fenêtre (Alt+Tab, menu Démarrer). Elle a repris le premier plan aussitôt. Une répétition rapide est suspecte.</p></div></div>
              <div className="step"><div className="step-num">•</div><div className="step-content"><h4>Logiciel interdit détecté / Application étrangère fermée</h4><p>Un logiciel de contrôle à distance, de partage d&apos;écran, de messagerie ou une autre application (navigateur, assistant IA) était ouvert ; l&apos;application l&apos;a fermé et l&apos;a signalé. Si le même nom revient, contactez l&apos;étudiant.</p></div></div>
              <div className="step"><div className="step-num">•</div><div className="step-content"><h4>Second écran détecté</h4><p>Un écran supplémentaire est branché ; il est masqué. Demandez à l&apos;étudiant de le débrancher.</p></div></div>
              <div className="step"><div className="step-num">•</div><div className="step-content"><h4>Raccourci bloqué, tentative de fermeture, navigation bloquée</h4><p>Tentatives de sortie. Isolées, elles sont souvent involontaires ; nombreuses, elles méritent un avertissement ou un appel.</p></div></div>
              <div className="step"><div className="step-num">•</div><div className="step-content"><h4>Clé USB / écran externe détecté</h4><p>Un disque USB ou un câble HDMI / VGA / de projection a été branché. L&apos;application éjecte le disque et coupe la sortie vidéo quand le système le permet ; elle le signale. Une répétition est suspecte : appelez l&apos;étudiant. Au démarrage, l&apos;examen est de toute façon refusé tant que le port est occupé.</p></div></div>
              <div className="step"><div className="step-num">•</div><div className="step-content"><h4>Machine virtuelle détectée</h4><p>L&apos;étudiant semble utiliser une machine virtuelle (faux positifs possibles). Selon le réglage de l&apos;examen, le démarrage est refusé ou seulement signalé : dans ce second cas, c&apos;est à vous et à l&apos;enseignant de décider, après un appel de vérification.</p></div></div>
            </div>
            <div className="tip"><i className="fas fa-lightbulb" /><div>Ces événements comptent comme des <strong>avertissements</strong> et n&apos;entraînent jamais de bannissement automatique : vous gardez la décision.</div></div>
            <h4 style={{fontSize:16,fontWeight:700,color:'#0f172a',margin:'22px 0 8px'}}>Sortie d&apos;urgence</h4>
            <p style={{color:'#475569',fontSize:14,lineHeight:1.7}}>Si l&apos;application d&apos;un étudiant se bloque réellement (panne), il ne peut la quitter qu&apos;avec un <strong>code de sortie d&apos;urgence</strong> que <strong>vous générez vous-même</strong>, pour lui seul : sur sa carte, cliquez sur la clé <i className="fas fa-key" /> et confirmez. Un code à 8 chiffres s&apos;affiche ; le même code s&apos;affiche de lui-même sur l&apos;écran de l&apos;étudiant, avec un bouton <em>Quitter l&apos;application</em> : il n&apos;a rien à saisir. (Application ancienne, avant la version 1.11 : il tape <em>Ctrl+Maj+Alt+Q</em>, ⌘⇧⌥Q sur Mac, et saisit le code.) Le code est <strong>aléatoire, valable 15 minutes et utilisable une seule fois</strong> ; il est vérifié par le serveur, ne marche que pour cet étudiant et cet examen, et est détruit après 5 essais ratés. Ne le donnez qu&apos;après avoir <strong>vérifié la panne</strong> (appel vidéo, message), jamais sur simple demande, et donnez-le oralement ou par message privé. Sa génération et son usage sont enregistrés et l&apos;enseignant est prévenu. Après une sortie ou un plantage, l&apos;étudiant peut rouvrir l&apos;application et reprendre avec son code personnel (section 10). Sans connexion au serveur, le code ne peut pas être vérifié : le verrouillage se lève alors tout seul à la fin de l&apos;examen.</p>
            <h4 style={{fontSize:16,fontWeight:700,color:'#0f172a',margin:'22px 0 8px'}}>Assistance technique et sites autorisés</h4>
            <p style={{color:'#475569',fontSize:14,lineHeight:1.7}}>L&apos;enseignant peut autoriser, pour un examen, un ou plusieurs sites d&apos;assistance (par exemple Teranga Meet ou Jokko Meet). L&apos;étudiant les ouvre avec le bouton <em>Assistance technique</em> : ils s&apos;affichent dans une fenêtre de l&apos;application, qui ne peut pas aller ailleurs. Chaque ouverture apparaît dans le fil des incidents (« Assistance technique ouverte »). Aucune autre application ni aucun autre site n&apos;est accessible, et les outils de bureau à distance (TeamViewer, AnyDesk, Bureau à distance Windows…) sont arrêtés dès leur détection. Un poste utilisé à distance ne peut pas démarrer l&apos;examen.</p>
          </div>
        </div>


        {/* 13. Conduite à tenir */}
        <div className="section" id="conduite">
          <div className="section-header"><div className="section-icon" style={{background:'#0d9488'}}><i className="fas fa-clipboard-check" /></div><h2>13. Conduite à tenir et questions fréquentes</h2></div>
          <div className="section-body">
            <h4 style={{fontSize:16,fontWeight:700,color:'#0f172a',margin:'0 0 8px'}}>Ce que signifient les mots de l&apos;écran</h4>
            <div className="steps">
              <div className="step"><div className="step-num">•</div><div className="step-content"><h4>Score de risque (0 à 100)</h4><p>Un indicateur d&apos;attention, <strong>jamais une preuve</strong>. Les signaux fréquents et peu fiables (voix, regard, perte de focus, visage absent) ne peuvent pas à eux seuls dépasser <strong>30</strong> : un score élevé suppose un signal fort (objet suspect confirmé, plusieurs personnes, identité non confirmée, collage de texte). Survolez le score pour voir le détail.</p></div></div>
              <div className="step"><div className="step-num">•</div><div className="step-content"><h4>Seuil d&apos;alerte (60)</h4><p>À partir de <strong>60/100</strong> l&apos;agent IA vous signale l&apos;étudiant : une seule fiche par étudiant, qui ne concerne <strong>que les étudiants qui vous sont affectés</strong>. Au-dessous, il n&apos;y a aucune alerte.</p></div></div>
              <div className="step"><div className="step-num">•</div><div className="step-content"><h4>Auto-soumis</h4><p>La copie a été remise <strong>automatiquement par la plateforme</strong> à l&apos;heure de fin de l&apos;examen. Ce n&apos;est ni une sanction ni un abandon : le contenu déjà saisi est conservé.</p></div></div>
              <div className="step"><div className="step-num">•</div><div className="step-content"><h4>Moyenne</h4><p>Moyenne <strong>provisoire</strong> des notes déjà calculées (copies à correction automatique). Elle évolue pendant la correction et n&apos;est pas la note finale.</p></div></div>
            </div>
            <h4 style={{fontSize:16,fontWeight:700,color:'#0f172a',margin:'22px 0 8px'}}>Que faire quand un étudiant affiche un risque élevé (60 ou plus, même 100/100)</h4>
            <div className="steps">
              <div className="step"><div className="step-num">1</div><div className="step-content"><h4>Regarder avant d&apos;agir</h4><p>Survolez le score (pourquoi ?), ouvrez son <strong>écran</strong>, sa <strong>caméra</strong> et son <strong>journal</strong>. Un mauvais éclairage, une caméra qui se coupe ou une connexion faible expliquent beaucoup de signaux.</p></div></div>
              <div className="step"><div className="step-num">2</div><div className="step-content"><h4>Avertir</h4><p>Envoyez un message précis (« Restez face à la caméra », « Revenez sur l&apos;examen »). Un avertissement suffit pour la plupart des cas.</p></div></div>
              <div className="step"><div className="step-num">3</div><div className="step-content"><h4>Appeler</h4><p>Si le doute persiste, lancez un <strong>appel privé</strong> pour le voir et lui parler.</p></div></div>
              <div className="step"><div className="step-num">4</div><div className="step-content"><h4>Exclure en dernier recours</h4><p>Seulement sur une <strong>preuve</strong> : une autre personne présente, un téléphone ou un document consulté, un changement de personne, un logiciel interdit utilisé. L&apos;exclusion est manuelle (le bannissement automatique est désactivé), <strong>irréversible</strong> et exige un motif précis. En cas de doute, prévenez l&apos;enseignant avant d&apos;exclure.</p></div></div>
            </div>
            <div className="info"><i className="fas fa-info-circle" /> Cette démarche est la conduite recommandée ; le Pôle peut la compléter par ses propres règles d&apos;exclusion.</div>
            <h4 style={{fontSize:16,fontWeight:700,color:'#0f172a',margin:'22px 0 8px'}}>Questions fréquentes</h4>
            <div className="steps">
              <div className="step"><div className="step-num">?</div><div className="step-content"><h4>Un étudiant peut-il se reconnecter après une sortie ?</h4><p><strong>Oui.</strong> Une déconnexion n&apos;est jamais une violation. Si sa copie ne s&apos;était pas encore affichée, il reprend <strong>immédiatement</strong>, sans code et sans appel. Si elle s&apos;était affichée, un <strong>code personnel</strong> s&apos;affiche pour lui et il reprend en un clic ; vous êtes prévenu de son retour.</p></div></div>
              <div className="step"><div className="step-num">?</div><div className="step-content"><h4>Un étudiant sans webcam peut-il composer ?</h4><p><strong>Non.</strong> La caméra, le micro et le partage de l&apos;écran entier sont obligatoires pour démarrer. Il doit utiliser un autre poste ; toute dérogation relève de l&apos;enseignant ou du responsable d&apos;examen. Le <strong>test technique</strong> fait avant l&apos;examen évite ce cas.</p></div></div>
              <div className="step"><div className="step-num">?</div><div className="step-content"><h4>Si un surveillant est déconnecté, ses étudiants sont-ils réaffectés ?</h4><p><strong>Oui, automatiquement.</strong> Un surveillant sans signe de vie depuis 4 minutes est considéré absent : ses étudiants passent aux surveillants présents (le moins chargé d&apos;abord), sans perte de messages. À son retour, la charge est rééquilibrée.</p></div></div>
              <div className="step"><div className="step-num">?</div><div className="step-content"><h4>Un étudiant a perdu du temps à cause d&apos;un incident technique</h4><p>Utilisez <strong>Temps supplémentaire</strong> sur sa carte : si l&apos;étudiant a attendu 5 minutes ou plus avant l&apos;affichage de sa copie, un bouton propose de compenser l&apos;attente.</p></div></div>
              <div className="step"><div className="step-num">?</div><div className="step-content"><h4>Les alertes sonores me gênent</h4><p>Le bouton en forme de haut-parleur (en haut de l&apos;écran) règle le son des alertes : <strong>normal, discret ou coupé</strong>. Les alertes rapprochées sont regroupées.</p></div></div>
              <div className="step"><div className="step-num">?</div><div className="step-content"><h4>Quels étudiants sont prêts avant l&apos;examen ?</h4><p>Le panneau <strong>Test technique des étudiants</strong> indique qui est prêt, à surveiller, non prêt ou jamais testé, avec ce qu&apos;il faut leur demander de corriger.</p></div></div>
            </div>
          </div>
        </div>
      </div>

      <footer className="doc-footer">
        <p>Centre d&apos;Examen Intelligent — <Link href="/">Retour à l&apos;accueil</Link> · <a href="/guide-enseignant">Guide Enseignant</a> · <a href="/guide-etudiant">Guide Étudiant</a> · <a href="/guide-superviseur">Guide Superviseur</a> · <a href="/conditions">Conditions d&apos;Utilisation</a></p>
        <p style={{marginTop:16,fontSize:14.5,opacity:.8,fontWeight:600}}>Contact</p>
        <p style={{marginTop:6,fontSize:14.5,opacity:.6}}><i className="fas fa-map-marker-alt" /> Cité du Savoir – Diamniadio, Castors, avenue Bourguiba, rue n°13<br /><i className="fas fa-phone" /> +221 30 108 41 53<br /><i className="fas fa-envelope" /> visioplus@unchk.edu.sn</p>
        <p style={{marginTop:12,opacity:.6}}>© 2026 CEI — Université Cheikh Hamidou Kane (UNCHK)</p>
      </footer>
    </>
  )
}
