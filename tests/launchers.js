'use strict';

/**
 * Registre des launchers, service réel et client réel (src/main/registre.js) sur cette machine :
 *   node tests/launchers.js
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { demarrer } = require('../serveur/launchers');
const config = require('../src/shared/config');

const racine = fs.mkdtempSync(path.join(os.tmpdir(), 'aethoria-launchers-'));
const paths = require('../src/main/game/paths');
let dossier = null;
Object.defineProperty(paths, 'userData', { get: () => dossier });

/** Un launcher : sa propre copie du module, son propre dossier. */
function launcher(nom, pseudo, source = {}) {
  delete require.cache[require.resolve('../src/main/registre')];
  const r = require('../src/main/registre');
  const d = path.join(racine, nom);
  fs.mkdirSync(d, { recursive: true });
  const avec = (fn) => async (...a) => { dossier = d; return fn(...a); };
  const moi = { pseudo, version: '1.9.0', etat: 'launcher', joue: 120, ...source };
  dossier = d;
  r.id();
  const o = { moi, d, r, id: r.id(), battre: avec(r.battre), changer: avec(r.changerPseudo), liste: avec(r.liste), action: avec(r.action), lu: avec(r.messageLu) };
  return { ...o, async demarre() { dossier = d; r.demarrer(() => moi, () => {}); await r.battre(); } };
}

let nb = 0;
async function ok(nom, fn) {
  try { await fn(); nb += 1; console.log(`OK    ${nom}`); } catch (e) { console.error(`ECHEC ${nom} : ${e.message}`); process.exitCode = 1; }
}
const refuse = (p, motif) => assert.rejects(p, motif);

(async () => {
  const donnees = path.join(racine, 'serveur');
  const serveur = demarrer(donnees, 0);
  await new Promise((r) => { serveur.on('listening', r); });
  const url = `http://127.0.0.1:${serveur.address().port}/launchers/`;
  Object.defineProperty(config, 'registreUrl', { value: url });

  const chef = launcher('chef', 'Chef');
  const lea = launcher('lea', 'Lea_1');
  const tom = launcher('tom', 'Tom');
  fs.writeFileSync(path.join(donnees, 'admins.json'), JSON.stringify([chef.id]));
  await chef.demarre(); await lea.demarre(); await tom.demarre();

  await ok('seul le launcher de l’équipe a le panneau', async () => {
    assert.equal(chef.r.etat().admin, true);
    assert.equal(lea.r.etat().admin, false);
    await refuse(lea.liste(), /Réservé/);
    await refuse(lea.action(lea.id, 'pseudo', true), /Réservé/);
    assert.deepEqual((await chef.liste()).launchers.map((l) => l.pseudo).sort(), ['Chef', 'Lea_1', 'Tom']);
  });
  await ok('changement de pseudo : refusé sans accord, une seule fois avec', async () => {
    await refuse(lea.changer('Lea_2'), /autorisé/);
    await chef.action(lea.id, 'pseudo', true);
    await refuse(lea.changer('tom'), /déjà pris/);
    await lea.changer('Lea_2');
    await lea.changer('Lea_2'); // réponse perdue : redemander le même passe
    await refuse(lea.changer('Lea_3'), /autorisé/);
    lea.moi.pseudo = 'Lea_2';
    await lea.battre();
    const f = (await chef.liste()).launchers.find((l) => l.id === lea.id);
    assert.equal(f.pseudo, 'Lea_2');
    assert.ok(f.anciens.includes('Lea_1'));
  });
  await ok('message, titre, blocage', async () => {
    await chef.action(tom.id, 'message', 'Bonjour\u202e <b>Tom</b>');
    await chef.action(tom.id, 'titre', 'Chevalier');
    await chef.action(tom.id, 'bloquer', 'Triche');
    const e = await tom.battre();
    assert.match(e.message.texte, /^Bonjour +<b>Tom<\/b>$/);
    assert.equal(e.titre, 'Chevalier');
    assert.equal(e.bloque, 'Triche');
    assert.equal((await tom.lu(e.message.id)).message, null);
    await refuse(chef.action(chef.id, 'bloquer', 'x'), /équipe/);
  });
  await ok('identité effacée : le pseudo reste bloqué', async () => {
    const tom2 = launcher('tom2', 'TOM');
    await tom2.demarre();
    assert.equal(tom2.r.etat().bloque, 'Triche');
    await chef.action(tom.id, 'debloquer', '');
    assert.equal((await tom.battre()).bloque, null);
  });
  await ok('message pour tous', async () => {
    await chef.action('*', 'message', 'Fête ce soir');
    assert.equal((await lea.battre()).message.texte, 'Fête ce soir');
    assert.equal((await chef.battre()).message, null);
  });

  const poster = (corps, t) => fetch(url, { method: 'POST', body: typeof corps === 'string' ? corps : JSON.stringify(corps), ...t });
  const paire = crypto.generateKeyPairSync('ed25519');
  const signer = (m, k = paire) => { const corps = JSON.stringify(m); return { cle: k.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), corps, sig: crypto.sign(null, Buffer.from(corps), k.privateKey).toString('base64') }; };
  await ok('messages faux, rejoués ou abîmés refusés', async () => {
    const bon = signer({ route: 'battement', t: Date.now(), pseudo: 'Zoe', version: '1', joue: 1 });
    assert.equal((await poster(bon)).status, 200);
    assert.equal((await poster(bon)).status, 409, 'rejoué');
    assert.equal((await poster({ ...bon, corps: bon.corps.replace('Zoe', 'Zoa') })).status, 403, 'modifié');
    const ch = crypto.createPrivateKey(fs.readFileSync(path.join(chef.d, 'launcher.cle')));
    const clChef = crypto.createPublicKey(ch).export({ type: 'spki', format: 'der' }).toString('base64');
    assert.equal((await poster({ ...signer({ route: 'liste', t: Date.now() + 1000 }), cle: clChef })).status, 403, 'clé du chef sans sa signature');
    for (const x of ['', '{', '[]', 'null', '{"cle":1}', JSON.stringify(signer(null)), JSON.stringify(signer({ t: 'a' }))]) assert.equal((await poster(x)).status, 400, x);
    assert.equal((await poster(signer({ route: 'battement', t: Date.now() + 5, pseudo: '<script>' }))).status, 400);
    assert.equal((await poster(signer({ route: 'action', t: Date.now() + 9, cible: '__proto__', action: 'bloquer' }))).status, 403);
    assert.ok([413, 0].includes(await poster('x'.repeat(9000)).then((r) => r.status, () => 0)));
    assert.equal((await fetch(url)).status, 405);
  });
  await ok('horloge du PC reculée : le launcher reprend à l’heure connue', async () => {
    const vrai = Date.now;
    delete require.cache[require.resolve('../src/main/registre')];
    const r = require('../src/main/registre');
    dossier = lea.d;
    Date.now = () => vrai() - 86400000;
    r.demarrer(() => lea.moi, () => {});
    const e = await r.battre();
    Date.now = vrai;
    assert.ok(e.message, 'réponse reçue malgré l’horloge');
  });
  await ok('service injoignable : pas d’erreur, blocage gardé', async () => {
    await chef.action(tom.id, 'bloquer', 'Pause');
    await tom.battre();
    serveur.close(); serveur.closeAllConnections();
    assert.equal((await tom.battre()).bloque, 'Pause');
    await refuse(tom.changer('Tomy'), /ne répond pas/);
    const t3 = launcher('tom', 'Tom');
    await t3.demarre();
    assert.equal(t3.r.etat().bloque, 'Pause');
  });
  const relu = JSON.parse(fs.readFileSync(path.join(donnees, 'launchers.json'), 'utf8'));
  assert.ok(!JSON.stringify(relu).includes('127.0.0.1'), 'aucune adresse IP gardée');
  console.log(`${nb} contrôles`);
  fs.rmSync(racine, { recursive: true, force: true });
  process.exit();
})();
