'use strict';

/* ------------------------------------------------------------------ *
 *  Lien avec l'équipe : ce qu'elle a réglé pour ce launcher, et le
 *  panneau « Joueurs » pour ses membres. Chargé avant app.js, qui
 *  fournit $, api, toast, escapeHtml, openDrawer et closeHooks.
 * ------------------------------------------------------------------ */

const equipe = { droits: null, launchers: [], minuterie: null, lettre: null, refus: null };

const quand = (t) => {
  const min = Math.floor((Date.now() - t) / 60000);
  if (min < 60) return `il y a ${Math.max(1, min)} min`;
  if (min < 1440) return `il y a ${Math.floor(min / 60)} h`;
  const jours = Math.floor(min / 1440);
  return jours === 1 ? 'hier' : `il y a ${jours} jours`;
};

/** Ce que l'équipe a réglé pour ce joueur vient de changer. */
function appliquerDroits(droits) {
  const avant = equipe.droits;
  equipe.droits = droits;
  $('btn-joueurs').hidden = !droits.admin;
  $('form-changer-pseudo').hidden = !droits.pseudoLibre;
  $('profile-titre').hidden = !droits.titre;
  $('profile-titre').textContent = droits.titre || '';
  if (droits.pseudoLibre && avant && !avant.pseudoLibre) toast('L’équipe t’autorise à changer de pseudo : ouvre ton profil.', 'success', 10000);
  if (droits.bloque && droits.bloque !== avant?.bloque) toast(`Ton launcher est bloqué par l’équipe.\n${droits.bloque}`, 'error', 20000);
  if (!droits.bloque && avant?.bloque) toast('Ton launcher est débloqué. Tu peux jouer.', 'success', 8000);

  if (droits.message && droits.message.id !== equipe.lettre && state.account) {
    equipe.lettre = droits.message.id;
    $('lettre-texte').textContent = droits.message.texte;
    openDrawer('modal-lettre');
    api.app.notify('Message de l’équipe', droits.message.texte).catch(() => {});
  }
}

async function changerPseudo(event) {
  event.preventDefault();
  const bouton = $('btn-changer-pseudo');
  const nouveau = $('input-nouveau-pseudo').value.trim();
  $('changer-erreur').hidden = true;
  // Deux clics : le premier demande confirmation, le second change.
  if (bouton.dataset.pour !== nouveau) {
    bouton.dataset.pour = nouveau;
    bouton.textContent = `Oui, devenir ${nouveau}`;
    return;
  }
  bouton.disabled = true;
  try {
    const compte = await api.account.changer(nouveau);
    state.tete = null;
    applyAccount(compte);
    openProfile();
    toast(`Ton pseudo est maintenant ${compte.name}.\nSur le serveur, refais /register pour le protéger.`, 'success', 15000);
    $('input-nouveau-pseudo').value = '';
  } catch (err) {
    $('changer-erreur').textContent = err.message;
    $('changer-erreur').hidden = false;
  } finally {
    bouton.disabled = false;
    bouton.textContent = 'Changer';
    delete bouton.dataset.pour;
  }
}

/* --- Panneau « Joueurs » --- */

function ficheJoueur(j, doubles) {
  const e = escapeHtml;
  const etat = !j.enLigne ? `Vu ${quand(j.vu)}` : j.etat === 'jeu' ? 'En jeu' : 'Launcher ouvert';
  const infos = [
    `Launcher ${j.version}`, j.systeme, `${formatPlaytime(j.joue)} de jeu`,
    `premier passage le ${new Date(j.premier).toLocaleDateString('fr-FR')}`,
  ];
  if (j.anciens.length) infos.push(`anciens pseudos : ${j.anciens.join(', ')}`);
  return `
    <details class="joueur${j.bloque ? ' is-bloque' : ''}" data-id="${e(j.id)}">
      <summary>
        <span class="dot ${j.enLigne ? 'is-online' : ''}"></span>
        <span class="joueur__nom">${e(j.pseudo)}</span>
        ${j.titre ? `<span class="joueur__marque">${e(j.titre)}</span>` : ''}
        ${j.bloque ? '<span class="joueur__marque joueur__marque--rouge">Bloqué</span>' : ''}
        ${j.pseudoLibre ? '<span class="joueur__marque">Peut changer de pseudo</span>' : ''}
        ${doubles.has(j.pseudo.toLowerCase()) ? '<span class="joueur__marque" title="Plusieurs launchers utilisent ce pseudo">2 PC ou plus</span>' : ''}
        <span class="joueur__etat">${etat}</span>
      </summary>
      <div class="joueur__detail">
        <p class="help">${e(infos.join(' · '))}</p>
        <label class="switch">
          <span class="switch__text">
            <strong>Autoriser un changement de pseudo</strong>
            <span>Une seule fois. Son inventaire et sa faction restent sur l’ancien pseudo.</span>
          </span>
          <input type="checkbox" data-faire="pseudo" ${j.pseudoLibre ? 'checked' : ''}>
          <span class="switch__track"></span>
        </label>
        <form class="field__row" data-faire="titre">
          <span class="label">Titre</span>
          <input class="input" maxlength="24" value="${e(j.titre || '')}" placeholder="Affiché dans son profil du launcher">
          <button class="btn btn--ghost">Donner</button>
        </form>
        <form class="field__row" data-faire="message">
          <span class="label">Message</span>
          <input class="input" maxlength="300" value="${e(j.message || '')}" placeholder="S’affiche dans son launcher">
          <button class="btn btn--ghost">Envoyer</button>
        </form>
        ${j.bloque ? `
        <div class="field__row">
          <span class="help field__grow">Bloqué : ${e(j.bloque)}</span>
          <button class="btn btn--ghost" data-clic="debloquer">Débloquer</button>
        </div>` : `
        <form class="field__row" data-faire="bloquer" title="Il ne peut plus lancer le jeu avec ce launcher. Pour l’interdire de serveur, bannis-le aussi.">
          <span class="label">Bloquer</span>
          <input class="input" maxlength="300" placeholder="Raison, montrée au joueur">
          <button class="btn btn--danger">Bloquer</button>
        </form>`}
        <div class="joueur__pied"><button class="link" data-clic="oublier">Retirer de la liste</button></div>
      </div>
    </details>`;
}

function afficherJoueurs() {
  const tous = equipe.launchers;
  const cherche = $('joueurs-recherche').value.trim().toLowerCase();
  const vus = new Set();
  const doubles = new Set();
  for (const { pseudo } of tous) (vus.has(pseudo.toLowerCase()) ? doubles : vus).add(pseudo.toLowerCase());
  const ouverts = new Set([...document.querySelectorAll('.joueur[open]')].map((el) => el.dataset.id));
  const liste = tous.filter((j) => !cherche || [j.pseudo, ...j.anciens].some((p) => p.toLowerCase().includes(cherche)));
  const enLigne = tous.filter((j) => j.enLigne);
  $('joueurs-resume').textContent = `${plural(tous.length, 'launcher')} · ${plural(enLigne.length, 'ouvert')} · ${enLigne.filter((j) => j.etat === 'jeu').length} en jeu. Clique sur un joueur pour agir.`;
  $('joueurs-liste').innerHTML = liste.map((j) => ficheJoueur(j, doubles)).join('')
    || `<p class="help">${cherche ? 'Aucun joueur à ce nom.' : 'Aucun launcher pour le moment. Un joueur apparaît dès qu’il ouvre la nouvelle version.'}</p>`;
  for (const el of document.querySelectorAll('.joueur')) el.open = ouverts.has(el.dataset.id);
}

async function actualiserJoueurs() {
  try {
    const { launchers } = await api.equipe.liste();
    equipe.launchers = launchers;
    // Ne pas effacer ce que l'équipe est en train d'écrire.
    const actif = document.activeElement;
    if (!$('joueurs-liste').contains(actif) || actif.tagName !== 'INPUT' || actif.type === 'checkbox') afficherJoueurs();
  } catch (err) {
    $('joueurs-resume').textContent = err.message;
  }
}

function ouvrirJoueurs() {
  openDrawer('drawer-joueurs');
  actualiserJoueurs();
  clearInterval(equipe.minuterie);
  equipe.minuterie = setInterval(actualiserJoueurs, 20000);
}

async function agirJoueur(cible, action, valeur, fait) {
  try {
    const { launchers } = await api.equipe.action(cible, action, valeur);
    equipe.launchers = launchers;
    toast(fait, 'success', 5000);
  } catch (err) {
    toast(err.message, 'error');
  }
  document.activeElement?.blur();
  afficherJoueurs();
}

function brancherEquipe() {
  closeHooks['drawer-joueurs'] = () => clearInterval(equipe.minuterie);
  closeHooks['modal-lettre'] = () => api.equipe.lu(equipe.lettre).catch(() => {});
  $('btn-joueurs').addEventListener('click', ouvrirJoueurs);
  $('joueurs-recherche').addEventListener('input', afficherJoueurs);
  $('form-changer-pseudo').addEventListener('submit', changerPseudo);

  const nomDe = (id) => equipe.launchers.find((j) => j.id === id)?.pseudo || 'ce joueur';
  const liste = $('joueurs-liste');
  liste.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = e.target.closest('.joueur').dataset.id;
    const { faire } = e.target.dataset;
    const texte = e.target.querySelector('input').value.trim();
    const nom = nomDe(id);
    agirJoueur(id, faire, texte, {
      titre: texte ? `${nom} a le titre « ${texte} ».` : `Titre retiré à ${nom}.`,
      message: texte ? `Message envoyé à ${nom}.` : 'Message retiré.',
      bloquer: `Le launcher de ${nom} est bloqué.`,
    }[faire]);
  });
  liste.addEventListener('change', (e) => {
    if (e.target.dataset.faire !== 'pseudo') return;
    const id = e.target.closest('.joueur').dataset.id;
    agirJoueur(id, 'pseudo', e.target.checked, e.target.checked ? `${nomDe(id)} peut changer de pseudo une fois.` : 'Autorisation retirée.');
  });
  liste.addEventListener('click', (e) => {
    const clic = e.target.closest('[data-clic]')?.dataset.clic;
    if (!clic) return;
    const id = e.target.closest('.joueur').dataset.id;
    agirJoueur(id, clic, '', clic === 'debloquer' ? `${nomDe(id)} est débloqué.` : `${nomDe(id)} est retiré de la liste.`);
  });
  $('btn-joueurs-annonce').addEventListener('click', async () => {
    const texte = $('joueurs-annonce').value.trim();
    if (!texte) return;
    await agirJoueur('*', 'message', texte, 'Message envoyé à tous les launchers.');
    $('joueurs-annonce').value = '';
  });

  api.equipe.onDroits(appliquerDroits);
}
