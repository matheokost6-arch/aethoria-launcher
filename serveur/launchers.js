'use strict';

/**
 * Registre des launchers, sur le VPS (tâche Windows « Aethoria launchers »).
 * Caddy lui passe https://aethoria-rp.fr/launchers/* ; il n'écoute que sur 127.0.0.1.
 *
 *   node launchers.js <dossier de données> [port]
 *
 * Chaque launcher signe ses messages avec sa propre clé Ed25519 : personne ne peut
 * parler à la place d'un autre. Les launchers listés dans admins.json (empreintes de
 * clés) ont le panneau « Joueurs ». Ni adresse IP, ni mot de passe ne sont gardés.
 *
 * Message : POST { cle, corps, sig } ; corps = JSON { route, t, ... }, sig = signature de corps.
 * « t » doit toujours augmenter pour une même clé : un message copié ne peut pas resservir.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PSEUDO = /^[A-Za-z0-9_]{3,16}$/;
const ID = /^[0-9a-f]{24}$/;
const MAX_CORPS = 4096;
const MAX_FICHES = 5000;
const EN_LIGNE_MS = 4 * 60 * 1000;
const JOUR = 24 * 3600 * 1000;
const PREFIXE_CLE = Buffer.from('302a300506032b6570032100', 'hex'); // en-tête d'une clé publique Ed25519

class Refus extends Error {
  constructor(code, message, plus) { super(message); this.code = code; this.plus = plus; }
}

const ligne = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim().slice(0, max);

function creerRegistre(dossier, { maintenant = Date.now } = {}) {
  fs.mkdirSync(dossier, { recursive: true });
  const fichier = path.join(dossier, 'launchers.json');
  const fichierAdmins = path.join(dossier, 'admins.json');
  let fiches = {};
  try {
    fiches = JSON.parse(fs.readFileSync(fichier, 'utf8'));
  } catch (err) {
    // Un fichier illisible est mis de côté, jamais écrasé.
    if (err.code !== 'ENOENT') fs.renameSync(fichier, `${fichier}.illisible-${maintenant()}`);
  }
  fiches = Object.assign(Object.create(null), fiches);

  let minuterie = null;
  const ecrire = () => {
    clearTimeout(minuterie);
    minuterie = null;
    fs.writeFileSync(`${fichier}.tmp`, JSON.stringify(fiches));
    fs.renameSync(`${fichier}.tmp`, fichier);
  };
  const plusTard = () => { minuterie ||= setTimeout(() => { try { ecrire(); } catch (e) { console.error(e.message); } }, 5000); };

  const admins = () => {
    try { return JSON.parse(fs.readFileSync(fichierAdmins, 'utf8')); } catch { return []; }
  };

  /** Vérifie la signature et rend { id, m }. */
  function ouvrir(requete) {
    const { cle, corps, sig } = requete || {};
    if (typeof cle !== 'string' || typeof corps !== 'string' || typeof sig !== 'string') throw new Refus(400, 'Message incomplet.');
    const der = Buffer.from(cle, 'base64');
    if (der.length !== 44 || !der.subarray(0, 12).equals(PREFIXE_CLE)) throw new Refus(400, 'Clé refusée.');
    let bon = false;
    try {
      bon = crypto.verify(null, Buffer.from(corps, 'utf8'), crypto.createPublicKey({ key: der, format: 'der', type: 'spki' }), Buffer.from(sig, 'base64'));
    } catch { /* clé ou signature mal formée */ }
    if (!bon) throw new Refus(403, 'Signature refusée.');
    let m;
    try { m = JSON.parse(corps); } catch { throw new Refus(400, 'Message illisible.'); }
    if (!m || typeof m !== 'object' || !Number.isSafeInteger(m.t) || m.t < 1) throw new Refus(400, 'Message illisible.');
    return { id: crypto.createHash('sha256').update(der).digest('hex').slice(0, 24), m };
  }

  function faireDeLaPlace() {
    const ids = Object.keys(fiches);
    if (ids.length < MAX_FICHES) return;
    // La plus ancienne fiche que personne n'a réglée laisse sa place.
    const libres = ids.filter((i) => !fiches[i].bloque && !fiches[i].titre && !fiches[i].pseudoLibre && maintenant() - fiches[i].vu > JOUR)
      .sort((a, b) => fiches[a].vu - fiches[b].vu);
    if (!libres.length) throw new Refus(503, 'Registre plein.');
    delete fiches[libres[0]];
  }

  const droits = (id) => {
    const f = fiches[id];
    return {
      admin: admins().includes(id),
      pseudoLibre: Boolean(f.pseudoLibre),
      titre: f.titre || null,
      bloque: f.bloque || null,
      message: f.message || null,
    };
  };

  function battement(id, m) {
    if (!PSEUDO.test(m.pseudo)) throw new Refus(400, 'Pseudo refusé.');
    if (!fiches[id]) {
      faireDeLaPlace();
      // Identité effacée pour échapper à un blocage : le pseudo reste bloqué.
      const bloque = Object.values(fiches).find((g) => g.bloque && g.pseudo?.toLowerCase() === m.pseudo.toLowerCase())?.bloque;
      fiches[id] = { premier: maintenant(), ...(bloque && { bloque }) };
    }
    const f = fiches[id];
    if (f.pseudo && f.pseudo !== m.pseudo) f.anciens = [...new Set([...(f.anciens || []), f.pseudo])].slice(-5);
    Object.assign(f, {
      t: m.t,
      vu: maintenant(),
      pseudo: m.pseudo,
      version: ligne(m.version, 20),
      systeme: ['Windows', 'macOS', 'Linux'].includes(m.systeme) ? m.systeme : '?',
      etat: m.etat === 'jeu' ? 'jeu' : 'launcher',
      joue: Math.max(0, Math.min(1e9, Math.floor(Number(m.joue)) || 0)),
    });
    if (f.message && m.lu === f.message.id) delete f.message;
    plusTard();
    return droits(id);
  }

  /** Le joueur utilise l'autorisation donnée par l'équipe : elle ne sert qu'une fois. */
  function changerPseudo(id, m) {
    const f = fiches[id];
    if (!PSEUDO.test(m.nouveau)) throw new Refus(400, 'Le pseudo doit faire 3 à 16 caractères : lettres, chiffres ou « _ ».');
    // Réponse perdue en route : le même changement peut être redemandé.
    if (!f.pseudoLibre && f.dernier !== m.nouveau) throw new Refus(403, 'L’équipe ne t’a pas autorisé à changer de pseudo.');
    const pris = m.nouveau.toLowerCase();
    if (Object.entries(fiches).some(([i, g]) => i !== id && g.pseudo?.toLowerCase() === pris)) throw new Refus(409, 'Ce pseudo est déjà pris.');
    if (f.pseudo !== m.nouveau) f.anciens = [...new Set([...(f.anciens || []), f.pseudo])].slice(-5);
    f.pseudo = m.nouveau;
    f.dernier = m.nouveau;
    delete f.pseudoLibre;
    ecrire();
    return droits(id);
  }

  function liste() {
    const la = maintenant();
    return Object.entries(fiches).map(([id, f]) => ({
      id, pseudo: f.pseudo, anciens: f.anciens || [], version: f.version, systeme: f.systeme, joue: f.joue, vu: f.vu, premier: f.premier,
      enLigne: la - f.vu < EN_LIGNE_MS, etat: f.etat,
      pseudoLibre: Boolean(f.pseudoLibre), titre: f.titre || null, bloque: f.bloque || null, message: f.message?.texte || null,
    })).sort((a, b) => b.enLigne - a.enLigne || b.vu - a.vu);
  }

  function action(id, m) {
    const tous = m.cible === '*' && m.action === 'message';
    if (!tous && (!ID.test(m.cible) || !fiches[m.cible])) throw new Refus(404, 'Ce launcher n’existe plus dans la liste.');
    const cibles = tous ? Object.keys(fiches).filter((i) => i !== id) : [m.cible];
    const texte = ligne(m.valeur, m.action === 'titre' ? 24 : 300);
    for (const c of cibles) {
      const f = fiches[c];
      switch (m.action) {
        case 'pseudo': if (m.valeur) f.pseudoLibre = true; else delete f.pseudoLibre; break;
        case 'titre': if (texte) f.titre = texte; else delete f.titre; break;
        case 'message':
          if (texte) f.message = { id: crypto.randomBytes(6).toString('hex'), texte }; else delete f.message;
          break;
        case 'bloquer':
          if (admins().includes(c)) throw new Refus(403, 'Impossible de bloquer un launcher de l’équipe.');
          f.bloque = texte || 'Contacte l’équipe sur Discord.';
          break;
        case 'debloquer': delete f.bloque; break;
        case 'oublier':
          // Une fiche supprimée revient au prochain message : refusé si un blocage serait perdu.
          if (f.bloque) throw new Refus(409, 'Débloque d’abord ce launcher.');
          delete fiches[c];
          break;
        default: throw new Refus(400, 'Action inconnue.');
      }
    }
    ecrire();
    return { launchers: liste() };
  }

  function traiter(requete) {
    const { id, m } = ouvrir(requete);
    const f = fiches[id];
    if (f && m.t <= f.t) throw new Refus(409, 'Message déjà reçu.', { dernier: f.t });
    if (m.route === 'battement') return battement(id, m);
    if (!f) throw new Refus(404, 'Launcher inconnu.');
    f.t = m.t;
    plusTard();
    if (m.route === 'pseudo') return changerPseudo(id, m);
    if (!admins().includes(id)) throw new Refus(403, 'Réservé à l’équipe.');
    if (m.route === 'liste') return { launchers: liste() };
    if (m.route === 'action') return action(id, m);
    throw new Refus(404, 'Demande inconnue.');
  }

  return { traiter, ecrire };
}

/** Au plus 60 messages par minute et par adresse, gardée en mémoire une minute seulement. */
function creerLimite(max = 60) {
  let compte = new Map();
  setInterval(() => { compte = new Map(); }, 60000).unref();
  return (adresse) => {
    const n = (compte.get(adresse) || 0) + 1;
    compte.set(adresse, n);
    return n <= max;
  };
}

function demarrer(dossier, port) {
  const registre = creerRegistre(dossier);
  const permis = creerLimite();
  const serveur = http.createServer((req, res) => {
    const repondre = (code, objet) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(objet));
    };
    // Caddy ajoute l'adresse réelle à la fin ; ce que le client a écrit avant n'est pas cru.
    const adresse = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').pop().trim();
    if (!permis(adresse)) { repondre(429, { erreur: 'Trop de demandes, réessaie dans une minute.' }); req.resume(); return; }
    if (req.method !== 'POST') { repondre(405, { erreur: 'Refusé.' }); return; }
    const morceaux = [];
    let taille = 0;
    req.on('data', (d) => {
      taille += d.length;
      if (taille > MAX_CORPS) { repondre(413, { erreur: 'Message trop long.' }); req.destroy(); } else morceaux.push(d);
    });
    req.on('end', () => {
      if (taille > MAX_CORPS) return;
      try {
        let requete;
        try { requete = JSON.parse(Buffer.concat(morceaux).toString('utf8')); } catch { throw new Refus(400, 'Message illisible.'); }
        repondre(200, registre.traiter(requete));
      } catch (err) {
        if (!(err instanceof Refus)) console.error(err);
        repondre(err instanceof Refus ? err.code : 500, { erreur: err instanceof Refus ? err.message : 'Erreur du service.', ...err.plus });
      }
    });
    req.on('error', () => {});
  });
  serveur.requestTimeout = 10000;
  serveur.headersTimeout = 8000;
  serveur.listen(port, '127.0.0.1', () => console.log(`launchers : 127.0.0.1:${serveur.address().port}`));
  return serveur;
}

if (require.main === module) demarrer(process.argv[2] || path.join(__dirname, 'donnees'), Number(process.argv[3]) || 8791);

module.exports = { creerRegistre, demarrer };
