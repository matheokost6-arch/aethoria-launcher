'use strict';

/**
 * Lien avec le registre des launchers (serveur/launchers.js, sur le serveur d'Aethoria).
 *
 * Le launcher dit qu'il est ouvert (pseudo, version, système, en jeu ou non, temps de
 * jeu) et reçoit ce que l'équipe a réglé pour lui : autorisation de changer de pseudo,
 * titre, message, blocage. Chaque installation signe avec sa propre clé, créée ici et
 * jamais envoyée. Registre injoignable : le launcher marche normalement.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const paths = require('./game/paths');
const config = require('../shared/config');

const PERIODE_MS = 90 * 1000;
const SYSTEMES = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };

const VIDE = { admin: false, pseudoLibre: false, titre: null, bloque: null, message: null };
let cle = null;
let dernierT = 0;
let etat = VIDE;
let lu = null;
let source = null; // () => { pseudo, version, etat, joue }
let prevenir = () => {};

const fichierCle = () => path.join(paths.userData, 'launcher.cle');
const fichierEtat = () => path.join(paths.userData, 'launcher-droits.json');

function identite() {
  if (cle) return cle;
  let privee;
  try {
    privee = crypto.createPrivateKey(fs.readFileSync(fichierCle(), 'utf8'));
  } catch {
    privee = crypto.generateKeyPairSync('ed25519').privateKey;
    fs.mkdirSync(path.dirname(fichierCle()), { recursive: true });
    fs.writeFileSync(fichierCle(), privee.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  }
  const publique = crypto.createPublicKey(privee).export({ type: 'spki', format: 'der' });
  cle = { privee, publique: publique.toString('base64'), id: crypto.createHash('sha256').update(publique).digest('hex').slice(0, 24) };
  return cle;
}

// Un message à la fois : le serveur n'accepte que des heures croissantes.
let file = Promise.resolve();
function envoyer(message) {
  const suite = file.then(() => transmettre(message));
  file = suite.catch(() => {});
  return suite;
}

async function transmettre(message, { retente = true } = {}) {
  const { privee, publique } = identite();
  dernierT = Math.max(Date.now(), dernierT + 1);
  const corps = JSON.stringify({ ...message, t: dernierT });
  let reponse;
  let donnees;
  try {
    reponse = await fetch(config.registreUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cle: publique, corps, sig: crypto.sign(null, Buffer.from(corps, 'utf8'), privee).toString('base64') }),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    donnees = await reponse.json();
  } catch {
    throw new Error('Le service d’Aethoria ne répond pas. Réessaie dans un moment.');
  }
  // Horloge du PC reculée depuis la dernière fois : on repart de la dernière heure connue.
  if (reponse.status === 409 && Number.isSafeInteger(donnees.dernier) && retente) {
    dernierT = donnees.dernier;
    return transmettre(message, { retente: false });
  }
  if (!reponse.ok) throw new Error(String(donnees?.erreur || 'Demande refusée.').slice(0, 200));
  return donnees;
}

const texte = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : null);

function appliquer(d) {
  etat = {
    admin: d.admin === true,
    pseudoLibre: d.pseudoLibre === true,
    titre: texte(d.titre, 24),
    bloque: texte(d.bloque, 300),
    message: d.message && typeof d.message.id === 'string' ? { id: d.message.id.slice(0, 20), texte: texte(d.message.texte, 300) || '' } : null,
  };
  // Gardé sur le disque : couper internet ne suffit pas à lever un blocage.
  try { fs.writeFileSync(fichierEtat(), JSON.stringify({ bloque: etat.bloque, titre: etat.titre })); } catch { /* facultatif */ }
  prevenir(etat);
  return etat;
}

/** Signale que le launcher est ouvert. Silencieux en cas d'échec. */
async function battre() {
  const moi = source?.();
  if (!moi?.pseudo) return etat;
  try {
    return appliquer(await envoyer({ route: 'battement', systeme: SYSTEMES[process.platform] || '?', lu, ...moi }));
  } catch {
    return etat;
  }
}

function demarrer(lireSource, surChangement) {
  source = lireSource;
  prevenir = surChangement;
  try {
    const garde = JSON.parse(fs.readFileSync(fichierEtat(), 'utf8'));
    etat = { ...VIDE, bloque: texte(garde.bloque, 300), titre: texte(garde.titre, 24) };
  } catch { /* premier démarrage */ }
  battre();
  setInterval(battre, PERIODE_MS).unref();
}

module.exports = {
  demarrer,
  battre,
  etat: () => etat,
  id: () => identite().id,
  /** Le joueur a fermé le message : le serveur l'efface. */
  messageLu(id) { lu = id; return battre(); },
  async changerPseudo(nouveau) {
    // L'équipe doit connaître l'autorisation du moment, pas celle d'il y a une minute.
    await battre();
    return envoyer({ route: 'pseudo', nouveau });
  },
  appliquer,
  liste: () => envoyer({ route: 'liste' }),
  action: (cible, action, valeur) => envoyer({ route: 'action', cible, action, valeur }),
};
