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
const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const UNBLOCK_BANK = [...serverSrc.matchAll(/\['([^']+)', (true|false)\]/g)].map(m => ({ question: m[1], answer: m[2] === 'true' }));
function miniCorrect(state) { const q = UNBLOCK_BANK.find(x => x.question === state.me.blockChallenge.question); return q && q.answer; }

(async () => {
  const server = spawn('node', ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(PORT) } });
  try {
    for (let i = 0; i < 50; i++) { try { const r = await fetch(BASE + '/health'); if (r.ok) break; } catch (_) {} await sleep(200); }
    const health = await (await fetch(BASE + '/health')).json();
    check(`serveur démarré, ${health.questions} questions`, health.ok && health.questions >= 120);
    check('10 thèmes exposés (dont musique, expressions, cuisine, sport, vrai/faux)', Array.isArray(health.themes) && health.themes.length === 10 && health.questions === 600 && health.themes.every(t => t.count === 60));
    const home = await (await fetch(BASE + '/')).text();
    check('page HTML servie', home.includes('Quiz de Noël'));
    check('bouton explication détaillée dépliable dans la page', home.includes('Lire l\'explication détaillée') && home.includes('detailBox') && home.includes('rel="noopener noreferrer"'));
    const allQ=_qd.themes.flatMap(t=>t.questions);
    check('detail/source: champs valides, expressions toutes détaillées', _qd.themes.find(t=>t.id==='expressions').questions.every(q=>typeof q.detail==='string'&&q.detail.length>40) && allQ.every(q=>(!q.detail||typeof q.detail==='string')&&(!q.source||(/^https:\/\//.test(q.source.url)&&q.source.label))));
    check('lecteur blind test dans la page (WebAudio + réécoute)', home.includes('playNotes') && home.includes('audioBox') && home.includes('réécoute libre'));
    const music = _qd.themes.find(t => t.id === 'musique');
    const noteRe = /^([A-G](#|b)?\d|R)(:\d+(\.\d+)?)?$/;
    check('questions musique : notes valides, tempo, 4 réponses combinées',
      music.questions.length >= 24 && music.questions.every(q => q.notes && q.tempo >= 50 && q.tempo <= 180 &&
        q.notes.trim().split(/\s+/).every(tok => noteRe.test(tok)) &&
        q.choices.length === 4 && q.choices.every(c => c.includes(' — ')) && new Set(q.choices).size === 4));

    check('bouton hôte arrêter partie + confirmation dans la page', (home.match(/⏹️ Arrêter la partie/g)||[]).length>=2 && home.includes("confirm('Arrêter la partie") && home.includes('/api/stop'));
    check('lien invitation rejoindre-seulement dans la page', home.includes('inviteCode') && home.includes('inviteHome') && home.includes('Vous êtes invité à jouer') && home.includes('Ce lien ne sert qu'));
    // Explication détaillée : absente pendant la question, présente à la révélation (expressions: toutes détaillées)
    const ex1 = (await api('/api/create', { name: 'Curieux', count: 1, duration: 10, themes: ['expressions'] })).d;
    const curieux = { code: ex1.code, playerId: ex1.playerId, token: ex1.token };
    await api('/api/start', curieux);
    let exSt = await stateOf(curieux);
    const detailHidden = !JSON.stringify(exSt).includes('"detail"') || exSt.reveal === null;
    await api('/api/answer', { ...curieux, choice: 0 });
    exSt = await stateOf(curieux);
    check('explication détaillée: seulement à la révélation, texte présent', detailHidden && exSt.phase === 'reveal' && typeof exSt.reveal.detail === 'string' && exSt.reveal.detail.length > 40);
    const inv404 = await fetch(BASE + '/api/invite?code=ZZZZ');
    check('invitation partie introuvable: 404 clair', inv404.status === 404 && (await inv404.json()).exists === false);
    const pol = _qd.themes.find(t => t.id === 'politique');
    const candCount = {};
    pol.questions.forEach(q => { const c = q.choices[q.answer]; candCount[c] = (candCount[c] || 0) + 1; });
    check(`politique élargie: ${pol.questions.length} questions, ${Object.keys(candCount).length} candidats bonnes réponses`,
      pol.questions.length >= 48 && Object.keys(candCount).length >= 12 &&
      pol.questions.every(q => q.choices.length === 4 && new Set(q.choices).size === 4));
    check('politique: aucune question en double', new Set(pol.questions.map(q => q.question)).size === pol.questions.length);
    const sport = _qd.themes.find(t => t.id === 'sport');
    check('sport: 60 questions, 4 réponses uniques, explications, sans doublon',
      sport && sport.questions.length === 60 && new Set(sport.questions.map(q => q.question)).size === 60 &&
      sport.questions.every(q => q.choices.length === 4 && new Set(q.choices).size === 4 &&
        q.answer >= 0 && q.answer < 4 && typeof q.explanation === 'string' && q.explanation.length > 10));

    // Anti-répétition : 2 manches Sport même partie sans recouvrement, puis
    // nouvelle partie évitant aussi les questions déjà posées (réserve 30)
    async function playSportRound(sess, nq) {
      await api('/api/start', sess);
      const seen = [];
      for (let i = 0; i < nq; i++) {
        const st = await stateOf(sess);
        seen.push(st.question.question);
        await api('/api/answer', { ...sess, choice: correctChoice(st) });
        await api('/api/next', sess);
      }
      return seen;
    }
    const sp1 = (await api('/api/create', { name: 'Sportif', count: 10, duration: 10, themes: ['sport'] })).d;
    const sportif = { code: sp1.code, playerId: sp1.playerId, token: sp1.token };
    const sportR1 = await playSportRound(sportif, 10);
    await api('/api/reset', sportif);
    const sportR2 = await playSportRound(sportif, 10);
    check('anti-répétition: 2 manches Sport même partie, aucun recouvrement (10+10)',
      new Set(sportR1).size === 10 && new Set(sportR2).size === 10 &&
      sportR2.every(q => !sportR1.includes(q)));
    const sp2 = (await api('/api/create', { name: 'Sportif2', count: 10, duration: 10, themes: ['sport'] })).d;
    const sportif2 = { code: sp2.code, playerId: sp2.playerId, token: sp2.token };
    const sportR3 = await playSportRound(sportif2, 10);
    check('anti-répétition: nouvelle partie évite les 20 questions déjà posées sur le serveur',
      sportR3.every(q => !sportR1.includes(q) && !sportR2.includes(q)));
    await api('/api/reset', sportif2);
    const sportR4 = await playSportRound(sportif2, 10);
    check('anti-répétition réserve épuisée: manche suivante évite au moins la dernière manche',
      sportR4.every(q => !sportR3.includes(q)));

    const a = (await api('/api/create', { name: 'Alice', count: 3, duration: 10, themes: ['provence'] })).d;
    const inv = await (await fetch(BASE + '/api/invite?code=' + a.code)).json();
    check('invitation valide: partie joignable, hôte nommé', inv.exists && inv.joinable && inv.hostName === 'Alice' && inv.players === 1);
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
    check('Q2: révélation anticipée attend la mini-question de Bob bloqué', st.phase === 'question' && st.me.blockChallenge.status === 'photo' && !st.me.blockChallenge.question);
    await sleep(2700); st = await stateOf(bob);
    check('Q2: mini-question oui/non après photo 2-3 s', st.me.blockChallenge.status === 'pending' && typeof st.me.blockChallenge.question === 'string');
    const bobMini = await api('/api/unblock-answer', { ...bob, answer: !miniCorrect(st) });
    st = await stateOf(bob);
    check('mini-question fausse: Bob reste bloqué, révélation, 0 pt', bobMini.d.unblocked === false && st.phase === 'reveal' && st.reveal.results.find(r => r.id === bob.playerId).blocked && st.reveal.results.find(r => r.id === bob.playerId).blockStatus === 'failed');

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

    // Tirage aléatoire sans répétition : 10 questions politique, toutes distinctes
    const r1 = (await api('/api/create', { name: 'Hasard', count: 10, duration: 10, themes: ['politique'] })).d;
    const hasard = { code: r1.code, playerId: r1.playerId, token: r1.token };
    await api('/api/start', hasard);
    const seenQ = [];
    for (let i = 0; i < 10; i++) {
      const s = await stateOf(hasard);
      seenQ.push(s.question.question);
      await api('/api/answer', { ...hasard, choice: correctChoice(s) });
      await api('/api/next', hasard);
    }
    check('tirage aléatoire sans répétition dans une partie (10 questions distinctes)', new Set(seenQ).size === 10);
    const invStarted = await (await fetch(BASE + '/api/invite?code=' + r1.code)).json();
    check('invitation partie terminée: non joignable', invStarted.exists && !invStarted.joinable && invStarted.phase === 'finished');
    const joinLate = await api('/api/join', { code: r1.code, name: 'Retardataire' });
    check('rejoindre une partie terminée refusé avec message clair', joinLate.status === 409 && /terminée/.test(joinLate.d.error));

    // Vrai ou faux : 2 choix, 12 secondes imposées, 50/50 refusé sans consommer
    const vf = _qd.themes.find(t => t.id === 'vrai-faux');
    check('vrai/faux: 60 questions, 2 choix, durée thème 12 s, équilibre 30/30',
      vf && vf.duration === 12 && vf.questions.length === 60 &&
      vf.questions.every(q => q.choices.length === 2 && q.choices[0] === 'Vrai' && q.choices[1] === 'Faux') &&
      vf.questions.filter(q => q.answer === 0).length === 30);
    const v1 = (await api('/api/create', { name: 'Rapide', count: 2, duration: 30, themes: ['vrai-faux'] })).d;
    const rapide = { code: v1.code, playerId: v1.playerId, token: v1.token };
    const v2 = (await api('/api/join', { code: v1.code, name: 'Éclair' })).d;
    const eclair = { code: v2.code, playerId: v2.playerId, token: v2.token };
    await api('/api/start', rapide);
    let vst = await stateOf(rapide);
    check('vrai/faux: minuteur 12 s malgré réglage hôte 30 s', vst.questionDuration === 12 && vst.endsAt - vst.serverNow > 11000 && vst.endsAt - vst.serverNow <= 12000 && vst.question.choices.length === 2);
    const fiftyVF = await api('/api/joker', { ...rapide, type: 'fifty' });
    vst = await stateOf(rapide);
    check('50/50 refusé en vrai/faux, joker conservé', fiftyVF.status === 409 && vst.me.jokers.fifty === true);
    check('doubler accepté en vrai/faux', (await api('/api/joker', { ...rapide, type: 'double' })).status === 200);
    const vc = correctChoice(vst);
    await api('/api/answer', { ...rapide, choice: vc });
    await api('/api/answer', { ...eclair, choice: (vc + 1) % 2 });
    vst = await stateOf(rapide);
    const vr = vst.reveal.results.find(r => r.id === rapide.playerId);
    check('vrai/faux: révélation, points 500-1000 doublés selon rapidité', vst.phase === 'reveal' && vr.correct && vr.gained >= 1000 && vr.gained <= 2000 && vst.reveal.explanation.length > 10);
    // Expiration automatique après 12 s sur la question suivante
    await api('/api/next', rapide);
    await sleep(12600);
    vst = await stateOf(rapide);
    check('vrai/faux: révélation automatique après 12 s sans réponse', vst.phase === 'reveal' && vst.qIndex === 1);


    // Arrêt hôte en pleine partie : retour lobby même code, retardataire peut rejoindre, relance à zéro
    const s1 = (await api('/api/create', { name: 'Admin', count: 3, duration: 10, themes: ['provence'] })).d;
    const admin = { code: s1.code, playerId: s1.playerId, token: s1.token };
    const s2 = (await api('/api/join', { code: s1.code, name: 'Invitée' })).d;
    const invitee = { code: s2.code, playerId: s2.playerId, token: s2.token };
    await api('/api/start', admin);
    await api('/api/joker', { ...admin, type: 'double' });
    await api('/api/joker', { ...invitee, type: 'fifty' });
    let sst = await stateOf(admin);
    const sc = correctChoice(sst);
    await api('/api/answer', { ...admin, choice: sc });
    await api('/api/answer', { ...invitee, choice: sc });
    sst = await stateOf(admin);
    check('arrêt test: scores > 0 avant stop', sst.phase === 'reveal' && sst.players.every(p => p.score > 0));
    await api('/api/next', admin);
    check('non-hôte ne peut pas arrêter la partie', (await api('/api/stop', invitee)).status === 403);
    check('jeton invalide ne peut pas arrêter la partie', (await api('/api/stop', { ...admin, token: 'faux' })).status === 401);
    const joinDuring = await api('/api/join', { code: s1.code, name: 'TropTôt' });
    check('rejoindre pendant la partie toujours refusé', joinDuring.status === 409);
    const stopRes = await api('/api/stop', admin);
    sst = await stateOf(admin);
    const gst = await stateOf(invitee);
    check('hôte arrête mi-partie: retour lobby même code, joueurs conservés',
      stopRes.status === 200 && stopRes.d.code === s1.code && sst.phase === 'lobby' && sst.code === s1.code && sst.players.length === 2);
    check('après stop: scores 0, jokers restaurés, question/timer/réponses effacés',
      sst.players.every(p => p.score === 0) && sst.me.jokers.double && sst.me.jokers.block && sst.me.jokers.fifty &&
      gst.me.jokers.fifty && sst.question === null && sst.endsAt === null && sst.answeredIds.length === 0 && sst.qIndex === -1);
    check('après stop: message clair visible par les non-hôtes', /Partie arrêtée par l'hôte/.test(gst.notice || ''));
    check('après stop: réglages conservés', sst.themes.length === 1 && sst.themes[0] === 'provence' && sst.count === 3 && sst.duration === 10);
    const invAfterStop = await (await fetch(BASE + '/api/invite?code=' + s1.code)).json();
    check('après stop: lien invitation de nouveau joignable', invAfterStop.exists && invAfterStop.joinable && invAfterStop.phase === 'lobby');
    const late = await api('/api/join', { code: s1.code, name: 'Retardataire' });
    check('nouveau joueur rejoint après stop avec même code', late.status === 200 && late.d.code === s1.code && late.d.state.players.length === 3);
    const lateSess = { code: late.d.code, playerId: late.d.playerId, token: late.d.token };
    check('réglages modifiables après stop', (await api('/api/settings', { ...admin, themes: ['provence', 'noel'], count: 2, duration: 10 })).status === 200);
    await api('/api/start', admin);
    sst = await stateOf(admin);
    check('relance après stop: question en cours, scores 0, message effacé, 3 joueurs',
      sst.phase === 'question' && sst.players.length === 3 && sst.players.every(p => p.score === 0) && !sst.notice);
    const rc = correctChoice(sst);
    await api('/api/answer', { ...admin, choice: rc });
    await api('/api/answer', { ...invitee, choice: rc });
    await api('/api/answer', { ...lateSess, choice: rc });
    sst = await stateOf(admin);
    check('relance après stop: révélation normale', sst.phase === 'reveal');
    check('hôte peut aussi arrêter pendant la révélation', (await api('/api/stop', admin)).status === 200 && (await stateOf(admin)).phase === 'lobby');
    check('arrêter dans le lobby refusé clairement', (await api('/api/stop', admin)).status === 409);


    // Comptabilité de soirée : 2 manches terminées (catégories différentes), arrêt non compté, reset soirée
    check('page: cumul soirée, catégories, historique, reset soirée', home.includes('Cumul de la soirée') && home.includes('Classements par catégorie') && home.includes('Détail des manches') && home.includes('resetEvening'));
    const e1 = (await api('/api/create', { name: 'SoiréeHôte', count: 2, duration: 10, themes: ['provence'] })).d;
    const hostE = { code: e1.code, playerId: e1.playerId, token: e1.token };
    const e2 = (await api('/api/join', { code: e1.code, name: 'SoiréeBob' })).d;
    const bobE = { code: e2.code, playerId: e2.playerId, token: e2.token };
    async function playRound(winnerSess, sessList, nq) {
      await api('/api/start', hostE);
      for (let i = 0; i < nq; i++) {
        const s = await stateOf(hostE);
        const c = correctChoice(s);
        for (const sess of sessList) await api('/api/answer', { ...sess, choice: sess === winnerSess ? c : (c + 1) % s.question.choices.length });
        await api('/api/next', hostE);
      }
      return stateOf(hostE);
    }
    let est = await playRound(hostE, [hostE, bobE], 2);
    check('manche 1 terminée enregistrée (Provence, classement)', est.phase === 'finished' && est.evening.rounds.length === 1 &&
      est.evening.rounds[0].number === 1 && est.evening.rounds[0].themes[0].id === 'provence' &&
      est.evening.rounds[0].rankings[0].name === 'SoiréeHôte' && est.evening.rounds[0].rankings[0].score > 0);
    const hostRound1 = est.evening.totals.find(p => p.name === 'SoiréeHôte').total;
    check('cumul après manche 1 = points manche 1, 1 manche jouée', hostRound1 === est.evening.rounds[0].rankings[0].score &&
      est.evening.totals.every(p => p.roundsPlayed === 1));
    check('catégorie Provence: hôte premier', est.evening.categories.length === 1 && est.evening.categories[0].id === 'provence' &&
      est.evening.categories[0].rankings[0].name === 'SoiréeHôte' && est.evening.categories[0].rankings[0].points === hostRound1);
    await api('/api/reset', hostE);
    est = await stateOf(hostE);
    check('retour lobby: historique et cumul conservés, scores manche à 0', est.phase === 'lobby' && est.evening.rounds.length === 1 &&
      est.players.every(p => p.score === 0) && est.evening.totals.find(p => p.name === 'SoiréeHôte').total === hostRound1);
    const e3 = (await api('/api/join', { code: e1.code, name: 'CharlieTard' })).d;
    const charlie = { code: e3.code, playerId: e3.playerId, token: e3.token };
    check('arrivé tardif rejoint entre manches, cumul 0, 0 manche', e3.state.evening.totals.find(p => p.name === 'CharlieTard').total === 0 &&
      e3.state.evening.totals.find(p => p.name === 'CharlieTard').roundsPlayed === 0);
    await api('/api/settings', { ...hostE, themes: ['cuisine'], count: 2, duration: 10 });
    est = await playRound(bobE, [hostE, bobE, charlie], 2);
    const bobTotal = est.evening.totals.find(p => p.name === 'SoiréeBob').total;
    const bobRound2 = est.evening.rounds[1].rankings.find(p => p.name === 'SoiréeBob').score;
    check('manche 2 (Cuisine) enregistrée, Bob premier de la manche', est.evening.rounds.length === 2 &&
      est.evening.rounds[1].themes[0].id === 'cuisine' && est.evening.rounds[1].rankings[0].name === 'SoiréeBob');
    check('cumul général = somme des manches, manches jouées indiquées', bobTotal === bobRound2 &&
      est.evening.totals.find(p => p.name === 'SoiréeHôte').total === hostRound1 &&
      est.evening.totals.find(p => p.name === 'CharlieTard').roundsPlayed === 1 &&
      est.evening.totals.find(p => p.name === 'SoiréeHôte').roundsPlayed === 2);
    check('classements par catégorie séparés (Provence hôte, Cuisine Bob)',
      est.evening.categories.length === 2 &&
      est.evening.categories.find(c => c.id === 'provence').rankings[0].name === 'SoiréeHôte' &&
      est.evening.categories.find(c => c.id === 'cuisine').rankings[0].name === 'SoiréeBob' &&
      est.evening.categories.find(c => c.id === 'cuisine').rankings[0].points === bobRound2);
    // Manche 3 arrêtée mi-partie : aucun comptage
    await api('/api/reset', hostE);
    await api('/api/settings', { ...hostE, themes: ['noel'], count: 3, duration: 10 });
    await api('/api/start', hostE);
    let s3 = await stateOf(hostE);
    const c3 = correctChoice(s3);
    for (const sess of [hostE, bobE, charlie]) await api('/api/answer', { ...sess, choice: c3 });
    s3 = await stateOf(hostE);
    check('manche 3 en cours: points provisoires > 0, cumul inchangé avant fin', s3.players.every(p => p.score > 0) &&
      s3.evening.rounds.length === 2 && s3.evening.totals.find(p => p.name === 'SoiréeHôte').total === hostRound1);
    await api('/api/stop', hostE);
    est = await stateOf(bobE);
    check('arrêt mi-partie: manche non enregistrée, cumul et catégories inchangés, message clair',
      est.phase === 'lobby' && est.evening.rounds.length === 2 && est.evening.categories.length === 2 &&
      est.evening.totals.find(p => p.name === 'SoiréeHôte').total === hostRound1 &&
      est.evening.totals.find(p => p.name === 'SoiréeBob').total === bobTotal &&
      /non comptabilisés dans le cumul/.test(est.notice || ''));
    check('reset soirée refusé au non-hôte', (await api('/api/reset-evening', bobE)).status === 403);
    check('reset soirée hôte accepté', (await api('/api/reset-evening', hostE)).status === 200);
    est = await stateOf(hostE);
    check('après reset soirée: historique, cumul, catégories, manches jouées à zéro, même code',
      est.code === e1.code && est.evening.rounds.length === 0 && est.evening.categories.length === 0 &&
      est.evening.totals.every(p => p.total === 0 && p.roundsPlayed === 0));


    // Joker Bloquer : question EN COURS, fenêtre 10 s, jamais la suivante
    check('page: bloquer 10 premières secondes, compte à rebours, qui bloque qui',
      home.includes('10 premières secondes') && home.includes('encore ') && home.includes('bloqué par') &&
      home.includes('a déjà répondu, trop tard') && !home.includes('blocage vaudra pour la question suivante'));
    const bl1 = (await api('/api/create', { name: 'Bloqueur', count: 3, duration: 30, themes: ['provence'] })).d;
    const bloqueur = { code: bl1.code, playerId: bl1.playerId, token: bl1.token };
    const bl2 = (await api('/api/join', { code: bl1.code, name: 'Fort' })).d;
    const fort = { code: bl2.code, playerId: bl2.playerId, token: bl2.token };
    const bl3 = (await api('/api/join', { code: bl1.code, name: 'Cible' })).d;
    const cible = { code: bl3.code, playerId: bl3.playerId, token: bl3.token };
    await api('/api/start', bloqueur);
    let bst = await stateOf(bloqueur);
    check('bloquer: fenêtre 10 s exposée (deadline = début + 10 s)',
      bst.blockWindowSeconds === 10 && bst.blockDeadline > bst.serverNow && bst.blockDeadline <= bst.serverNow + 10000);
    // Cible déjà répondu : refus sans consommer, puis blocage d'un autre OK même question
    await api('/api/answer', { ...fort, choice: correctChoice(bst) });
    const tooLateTarget = await api('/api/joker', { ...bloqueur, type: 'block', targetId: fort.playerId });
    bst = await stateOf(bloqueur);
    check('bloquer un adversaire déjà répondu: refusé 409, joker conservé, message clair',
      tooLateTarget.status === 409 && /déjà répondu/.test(tooLateTarget.d.error) && bst.me.jokers.block === true &&
      !bst.blockedIds.includes(fort.playerId));
    const blockOk = await api('/api/joker', { ...bloqueur, type: 'block', targetId: cible.playerId });
    const cibleSt = await stateOf(cible);
    bst = await stateOf(bloqueur);
    check('bloquer dans le délai: cible bloquée immédiatement sur CETTE question, sait par qui',
      blockOk.status === 200 && cibleSt.me.blocked === true && cibleSt.me.blockedByName === 'Bloqueur' &&
      bst.blockedDetails.length === 1 && bst.blockedDetails[0].targetName === 'Cible' && bst.blockedDetails[0].blockerName === 'Bloqueur' &&
      bst.me.jokers.block === false);
    check('cible bloquée ne peut pas répondre à cette question', (await api('/api/answer', { ...cible, choice: 0 })).status === 403);
    const doubleBlock = await api('/api/joker', { ...fort, type: 'block', targetId: cible.playerId });
    check('bloquer une cible déjà bloquée: refusé, joker conservé',
      doubleBlock.status === 409 && /déjà bloqué/.test(doubleBlock.d.error) && (await stateOf(fort)).me.jokers.block === true);
    await api('/api/answer', { ...bloqueur, choice: correctChoice(await stateOf(bloqueur)) });
    bst = await stateOf(cible);
    check('bloquer: révélation attend mini-question, autres voient tentative déblocage', bst.phase === 'question' && bst.blockedDetails[0].status === 'photo');
    await sleep(2700); bst = await stateOf(cible);
    await api('/api/unblock-answer', { ...cible, answer: !miniCorrect(bst) });
    bst = await stateOf(bloqueur);
    const cibleReveal = bst.reveal.results.find(r => r.id === cible.playerId);
    check('révélation: cible bloquée par Bloqueur, 0 pt, Fort a gardé sa réponse',
      bst.phase === 'reveal' && cibleReveal.blocked && cibleReveal.blockedByName === 'Bloqueur' && cibleReveal.gained === 0 &&
      bst.reveal.results.find(r => r.id === fort.playerId).correct);
    // Question suivante : aucun report du blocage
    await api('/api/next', bloqueur);
    bst = await stateOf(cible);
    check('question suivante: blocage non reporté, cible peut répondre',
      bst.phase === 'question' && bst.qIndex === 1 && bst.me.blocked === false && bst.blockedIds.length === 0);
    await api('/api/answer', { ...cible, choice: correctChoice(bst) });
    await api('/api/answer', { ...bloqueur, choice: 0 });
    await api('/api/answer', { ...fort, choice: 0 });
    bst = await stateOf(bloqueur);
    check('question suivante: réponse de l\'ex-cible bien prise en compte',
      bst.phase === 'reveal' && bst.reveal.results.find(r => r.id === cible.playerId).choice !== null);

    // Après 10 s : refus sans consommer, cible peut répondre
    const bl4 = (await api('/api/create', { name: 'Lent', count: 1, duration: 30, themes: ['provence'] })).d;
    const lent = { code: bl4.code, playerId: bl4.playerId, token: bl4.token };
    const bl5 = (await api('/api/join', { code: bl4.code, name: 'Épargné' })).d;
    const epargne = { code: bl5.code, playerId: bl5.playerId, token: bl5.token };
    await api('/api/start', lent);
    await sleep(10500);
    const lateBlock = await api('/api/joker', { ...lent, type: 'block', targetId: epargne.playerId });
    let lst = await stateOf(lent);
    check('bloquer après 10 s: refusé 409 délai dépassé, joker conservé, cible non bloquée',
      lateBlock.status === 409 && /délai de 10 secondes/.test(lateBlock.d.error) && lst.me.jokers.block === true &&
      lst.blockedIds.length === 0 && lst.phase === 'question');
    await api('/api/answer', { ...epargne, choice: correctChoice(lst) });
    await api('/api/answer', { ...lent, choice: 0 });
    lst = await stateOf(lent);
    check('après refus tardif: la cible a pu répondre normalement',
      lst.phase === 'reveal' && lst.reveal.results.find(r => r.id === epargne.playerId).choice !== null);

    // Vrai ou faux (12 s) : fenêtre de blocage = 10 s, blocage immédiat
    const bv1 = (await api('/api/create', { name: 'VFbloqueur', count: 1, duration: 30, themes: ['vrai-faux'] })).d;
    const vfBloqueur = { code: bv1.code, playerId: bv1.playerId, token: bv1.token };
    const bv2 = (await api('/api/join', { code: bv1.code, name: 'VFcible' })).d;
    const vfCible = { code: bv2.code, playerId: bv2.playerId, token: bv2.token };
    await api('/api/start', vfBloqueur);
    let bvst = await stateOf(vfBloqueur);
    check('vrai/faux: fenêtre de blocage = 10 s (question de 12 s)', bvst.blockWindowSeconds === 10 && bvst.questionDuration === 12);
    check('vrai/faux: bloquer dans les 10 s accepté',
      (await api('/api/joker', { ...vfBloqueur, type: 'block', targetId: vfCible.playerId })).status === 200);
    check('vrai/faux: cible bloquée ne peut pas répondre', (await api('/api/answer', { ...vfCible, choice: 0 })).status === 403);
    await api('/api/answer', { ...vfBloqueur, choice: correctChoice(await stateOf(vfBloqueur)) });
    await sleep(2700); bvst = await stateOf(vfCible);
    await api('/api/unblock-answer', { ...vfCible, answer: !miniCorrect(bvst) });
    bvst = await stateOf(vfBloqueur);
    check('vrai/faux: révélation, cible bloquée par VFbloqueur',
      bvst.phase === 'reveal' && bvst.reveal.results.find(r => r.id === vfCible.playerId).blockedByName === 'VFbloqueur');

    // Déblocage réussi : retour question principale, temps réel, points réduits
    const ub1 = (await api('/api/create', { name: 'BloqueurMini', count: 1, duration: 10, themes: ['provence'] })).d;
    const ubHost = { code: ub1.code, playerId: ub1.playerId, token: ub1.token };
    const ub2 = (await api('/api/join', { code: ub1.code, name: 'CibleMini' })).d;
    const ubTarget = { code: ub2.code, playerId: ub2.playerId, token: ub2.token };
    await api('/api/start', ubHost);
    let ubSt = await stateOf(ubHost);
    await api('/api/answer', { ...ubHost, choice: correctChoice(ubSt) });
    await api('/api/joker', { ...ubHost, type: 'block', targetId: ubTarget.playerId });
    ubSt = await stateOf(ubTarget);
    check('déblocage: photo d\'abord, mini-question masquée, réponse principale refusée',
      ubSt.me.blockChallenge.status === 'photo' && !ubSt.me.blockChallenge.question &&
      (await api('/api/unblock-answer', { ...ubTarget, answer: true })).status === 409 &&
      (await api('/api/answer', { ...ubTarget, choice: 0 })).status === 403);
    await sleep(2700); ubSt = await stateOf(ubTarget);
    const ubRes = await api('/api/unblock-answer', { ...ubTarget, answer: miniCorrect(ubSt) });
    ubSt = await stateOf(ubTarget);
    check('déblocage: mini juste = retour question en cours, autres voient débloqué',
      ubRes.d.unblocked === true && ubSt.phase === 'question' && ubSt.me.blocked === false &&
      ubSt.me.blockChallenge.status === 'unblocked' && ubSt.blockedDetails[0].status === 'unblocked');
    await api('/api/answer', { ...ubTarget, choice: correctChoice(ubSt) });
    ubSt = await stateOf(ubHost);
    const ubHostRes = ubSt.reveal.results.find(r => r.id === ubHost.playerId);
    const ubTargetRes = ubSt.reveal.results.find(r => r.id === ubTarget.playerId);
    check('déblocage: bonne réponse après retour, points réduits par temps perdu',
      ubSt.phase === 'reveal' && ubTargetRes.correct && ubTargetRes.unblocked &&
      ubTargetRes.gained > 500 && ubTargetRes.gained < ubHostRes.gained);
    check('banque mini-questions: environ 40 oui/non', UNBLOCK_BANK.length >= 40);

    // Expiration pendant mini-question : révélation normale, trop tard
    const exb1 = (await api('/api/create', { name: 'BloqueurExpire', count: 1, duration: 10, themes: ['provence'] })).d;
    const exbHost = { code: exb1.code, playerId: exb1.playerId, token: exb1.token };
    const exb2 = (await api('/api/join', { code: exb1.code, name: 'CibleExpire' })).d;
    const exbTarget = { code: exb2.code, playerId: exb2.playerId, token: exb2.token };
    await api('/api/start', exbHost);
    await api('/api/joker', { ...exbHost, type: 'block', targetId: exbTarget.playerId });
    await sleep(2700);
    let exbSt = await stateOf(exbTarget);
    check('expiration: mini-question en attente avant fin question principale', exbSt.phase === 'question' && exbSt.me.blockChallenge.status === 'pending');
    await sleep(8200); exbSt = await stateOf(exbTarget);
    check('expiration: révélation normale, bloqué, mini trop tard refusée',
      exbSt.phase === 'reveal' && exbSt.reveal.results.find(r => r.id === exbTarget.playerId).blocked &&
      (await api('/api/unblock-answer', { ...exbTarget, answer: true })).status === 409);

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
    // Photos de famille personnalisées : servies en JPEG, traversée refusée
    const photo = await fetch(BASE + '/famille/alycia-poney.jpg');
    check('photo famille servie en JPEG', photo.ok && (photo.headers.get('content-type') || '').includes('image/jpeg') && (await photo.arrayBuffer()).byteLength > 1000);
    const photoTrav = await fetch(BASE + '/famille/..%2f..%2fserver.js');
    check('photo famille: traversée refusée', photoTrav.status === 404);
    const homeHtml = await (await fetch(BASE + '/')).text();
    check('accueil personnalisé Alycia + vignettes questions', homeHtml.includes('Alycia') && homeHtml.includes('familyBanner') && homeHtml.includes('familyThumb'));
    check('écran bloqué: grande photo famille floue/décomposée, reduced-motion, révélation annoncée',
      homeHtml.includes('blockedScreenHtml') && homeHtml.includes('blockedPhotoWrap') &&
      homeHtml.includes('Grande photo de famille avec Alycia pendant que vous êtes bloqué') &&
      homeHtml.includes('prefers-reduced-motion:reduce') && homeHtml.includes('Question principale : plus que') && homeHtml.includes('Mini-question pour se débloquer') && homeHtml.includes('/api/unblock-answer'));
  } finally {
    server.kill();
  }
  console.log(failures ? `\n${failures} échec(s)` : '\nTous les tests passent 🎄');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
