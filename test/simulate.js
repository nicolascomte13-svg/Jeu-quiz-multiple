'use strict';
// Simule une partie complète à 2 joueurs contre un serveur démarré pour le test.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const PORT = 3456;
const BASE = `http://127.0.0.1:${PORT}`;
const _qd = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'questions.json'), 'utf8'));
const QUESTIONS = _qd.themes ? _qd.themes.flatMap(t => t.questions.map(q => ({ ...q, themeId: t.id }))) : _qd.questions;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
function check(label, cond) { console.log((cond ? '✅' : '❌') + ' ' + label); if (!cond) failures++; }
async function api(p, body) {
  const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json();
  return { status: r.status, d };
}
function correctChoice(state) {
  const q = QUESTIONS.find(x => x.question === state.question.question && (!state.question.notes || x.notes === state.question.notes));
  return state.question.choices.indexOf(q.choices[q.answer]);
}
async function stateOf(sess) { const { d } = await api('/api/join', { ...sess, name: 'x' }); return d.state; }

(async () => {
  const server = spawn('node', ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(PORT) } });
  try {
    for (let i = 0; i < 50; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) break; } catch (_) {} await sleep(200); }
    const health = await (await fetch(BASE + '/health')).json();
    check(`serveur démarré, ${health.questions} questions`, health.ok && health.questions >= 120);
    check('6 thèmes exposés (dont musique)', Array.isArray(health.themes) && health.themes.length === 6 && health.themes.every(t => t.count >= 20) && health.themes.some(t => t.id === 'musique' && t.count >= 24));
    const home = await (await fetch(BASE + '/')).text();
    check('page HTML servie', home.includes('Quiz de Noël'));
    check('lecteur blind test dans la page (WebAudio + réécoute)', home.includes('playNotes') && home.includes('audioBox') && home.includes('réécoute libre'));
    const music = _qd.themes.find(t => t.id === 'musique');
    const noteRe = /^([A-G](#|b)?\d|R)(:\d+(\.\d+)?)?$/;
    check('questions musique : notes valides, tempo, 4 réponses combinées',
      music.questions.length >= 24 && music.questions.every(q => q.notes && q.tempo >= 50 && q.tempo <= 180 &&
        q.notes.trim().split(/\s+/).every(tok => noteRe.test(tok)) &&
        q.choices.length === 4 && q.choices.every(c => c.includes(' — ')) && new Set(q.choices).size === 4));

    const a = (await api('/api/create', { name: 'Alice', count: 3, duration: 10, themes: ['provence'] })).d;
    const alice = { code: a.code, playerId: a.playerId, token: a.token };
    check('partie créée, code 4 lettres', /^[A-Z]{4}$/.test(a.code));
    const b = (await api('/api/join', { code: a.code, name: 'Bob' })).d;
    const bob = { code: b.code, playerId: b.playerId, token: b.token };
    check('Bob a rejoint le lobby', b.state.players.length === 2);

    // Connexion SSE de Bob
    const sse = await fetch(`${BASE}/events?code=${bob.code}&playerId=${bob.playerId}&token=${bob.token}`);
    check('flux temps réel (SSE) connecté', sse.ok && (sse.headers.get('content-type') || '').includes('text/event-stream'));
    sse.body.cancel().catch(() => {});

    check('thème unique sélectionné à la création', a.state.themes.length === 1 && a.state.themes[0] === 'provence');
    const setRes = await api('/api/settings', { ...alice, themes: ['provence', 'noel'], count: 3, duration: 10 });
    check('réglages hôte (thèmes) acceptés', setRes.status === 200 && setRes.d.themes.length === 2);
    const setBob = await api('/api/settings', { ...bob, themes: ['politique'], count: 3, duration: 10 });
    check('non-hôte ne peut pas régler les thèmes', setBob.status === 403);
    await api('/api/start', alice);
    let st = await stateOf(alice);
    check('question 1 en cours, bonne réponse non envoyée', st.phase === 'question' && !('answer' in st.question));
    check('minuteur ~10 s (réglage test)', st.endsAt - st.serverNow > 9000 && st.endsAt - st.serverNow <= 10000);
    check('question filtrée sur les thèmes choisis', ['provence','noel'].includes(st.question.themeId));

    // Q1 : Alice double, Bob 50/50, les deux répondent juste
    check('joker Doubler accepté', (await api('/api/joker', { ...alice, type: 'double' })).status === 200);
    check('joker 50/50 accepté', (await api('/api/joker', { ...bob, type: 'fifty' })).status === 200);
    st = await stateOf(bob);
    check('50/50 masque 2 réponses', st.me.fiftyHidden.length === 2);
    const c1 = correctChoice(st);
    await api('/api/answer', { ...alice, choice: c1 });
    await api('/api/answer', { ...bob, choice: c1 });
    st = await stateOf(alice);
    check('révélation dès que tout le monde a répondu', st.phase === 'reveal');
    const rA = st.reveal.results.find(r => r.id === alice.playerId);
    const rB = st.reveal.results.find(r => r.id === bob.playerId);
    check('points doublés pour Alice', rA.correct && rA.gained === 2 * Math.round(rA.gained / 2) && rA.gained > rB.gained);
    check('explication affichée', typeof st.reveal.explanation === 'string' && st.reveal.explanation.length > 10);
    check('révélation commune: réponse et points de chaque joueur', st.reveal.results.length === 2 && st.reveal.results.every(r => r.choice !== null && typeof r.gained === 'number'));
    await sleep(2000);
    st = await stateOf(alice);
    check('pas d\'enchaînement automatique (hôte passe manuellement)', st.phase === 'reveal' && st.qIndex === 0);

    // Q2 : Alice bloque Bob, Bob ne peut pas répondre
    await api('/api/next', alice);
    st = await stateOf(alice);
    check('question 2 en cours', st.phase === 'question' && st.qIndex === 1);
    check('joker Bloquer accepté', (await api('/api/joker', { ...alice, type: 'block', targetId: bob.playerId })).status === 200);
    const blockedTry = await api('/api/answer', { ...bob, choice: 0 });
    check('Bob bloqué ne peut pas répondre', blockedTry.status === 403);
    check('joker déjà utilisé refusé', (await api('/api/joker', { ...alice, type: 'double' })).status === 409);
    await api('/api/answer', { ...alice, choice: correctChoice(await stateOf(alice)) });
    st = await stateOf(bob);
    check('révélation Q2 sans attendre Bob bloqué', st.phase === 'reveal' && st.reveal.results.find(r => r.id === bob.playerId).blocked);

    // Q3 : réponses fausses, puis podium
    await api('/api/next', alice);
    st = await stateOf(alice);
    const wrong = (correctChoice(st) + 1) % 4;
    await api('/api/answer', { ...alice, choice: wrong });
    await api('/api/answer', { ...bob, choice: wrong });
    await api('/api/next', alice);
    st = await stateOf(alice);
    check('partie terminée, podium/classement présent', st.phase === 'finished' && st.players.length === 2 && st.players[0].score >= st.players[1].score);
    check('Alice gagne (doubler + blocage)', st.players[0].name === 'Alice');

    // Reconnexion + relance
    const re = await api('/api/join', { ...bob, name: 'Bob' });
    check('reconnexion avec jeton', re.status === 200 && re.d.playerId === bob.playerId);
    await api('/api/reset', alice);
    st = await stateOf(alice);
    check('retour lobby, scores et jokers remis à zéro', st.phase === 'lobby' && st.players.every(p => p.score === 0) && st.me.jokers.double && st.me.jokers.block);
    check('thèmes conservés après relance', st.themes.length === 2);

    // Blind test musical : partie thème musique seul
    const m1 = (await api('/api/create', { name: 'Mélomane', count: 2, duration: 10, themes: ['musique'] })).d;
    const melo = { code: m1.code, playerId: m1.playerId, token: m1.token };
    const m2 = (await api('/api/join', { code: m1.code, name: 'Auditeur' })).d;
    const audi = { code: m2.code, playerId: m2.playerId, token: m2.token };
    await api('/api/start', melo);
    let mst = await stateOf(melo);
    check('question musique : notes + tempo envoyés, bonne réponse absente',
      mst.phase === 'question' && mst.question.themeId === 'musique' && typeof mst.question.notes === 'string' &&
      mst.question.notes.length > 5 && mst.question.tempo > 0 && !('answer' in mst.question) && !('explanation' in mst.question));
    const mc = correctChoice(mst);
    await api('/api/answer', { ...melo, choice: mc });
    await api('/api/answer', { ...audi, choice: (mc + 1) % 4 });
    mst = await stateOf(melo);
    check('révélation musique : explication + qui a trouvé',
      mst.phase === 'reveal' && mst.reveal.explanation.length > 10 &&
      mst.reveal.results.find(r => r.id === melo.playerId).correct &&
      !mst.reveal.results.find(r => r.id === audi.playerId).correct);

    // Fichier audio personnel : service /audio/ + requêtes Range, traversée refusée
    const fixture = path.join(__dirname, '..', 'public', 'audio', 'test-son.wav');
    fs.writeFileSync(fixture, Buffer.alloc(2048, 7));
    try {
      const full = await fetch(BASE + '/audio/test-son.wav');
      check('extrait audio personnel servi', full.ok && (full.headers.get('content-type') || '').includes('audio/wav') && (await full.arrayBuffer()).byteLength === 2048);
      const part = await fetch(BASE + '/audio/test-son.wav', { headers: { Range: 'bytes=0-99' } });
      check('lecture audio en Range (206)', part.status === 206 && (await part.arrayBuffer()).byteLength === 100);
      const traversal = await fetch(BASE + '/audio/..%2f..%2fserver.js');
      check('traversée de chemin refusée', traversal.status === 404);
    } finally { fs.unlinkSync(fixture); }
  } finally {
    server.kill();
  }
  console.log(failures ? `\n${failures} échec(s)` : '\nTous les tests passent 🎄');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
