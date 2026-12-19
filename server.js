'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const questionsData = JSON.parse(fs.readFileSync(path.join(ROOT, 'questions.json'), 'utf8'));
// Format actuel : { themes: [{ id, label, icon, questions: [...] }] }
// Ancien format accepté : { questions: [...] } (regroupé par category)
const THEMES = Array.isArray(questionsData.themes) ? questionsData.themes.map(t => ({
  id: String(t.id), label: String(t.label || t.id), icon: t.icon || '❓', duration: Number(t.duration) > 0 ? Number(t.duration) : null,
  questions: (t.questions || []).map((q, qi) => ({ ...q, qid: String(t.id) + '#' + qi, category: q.category || t.label, themeId: String(t.id), themeLabel: String(t.label || t.id), duration: Number(q.duration) > 0 ? Number(q.duration) : (Number(t.duration) > 0 ? Number(t.duration) : null) }))
})) : [...new Set((questionsData.questions || []).map(q => q.category || 'Divers'))].map((label, i) => ({
  id: 'theme' + i, label, icon: '❓',
  questions: questionsData.questions.filter(q => (q.category || 'Divers') === label).map((q, qi) => ({ ...q, qid: 'theme' + i + '#' + qi, themeId: 'theme' + i, themeLabel: label }))
}));
const ALL_QUESTIONS = THEMES.flatMap(t => t.questions);
function cleanThemes(list) {
  const ids = Array.isArray(list) ? list.filter(id => THEMES.some(t => t.id === id)) : [];
  return ids.length ? [...new Set(ids)] : THEMES.map(t => t.id);
}
function poolFor(themeIds) { return THEMES.filter(t => themeIds.includes(t.id)).flatMap(t => t.questions); }
// Mini-questions de déblocage : faciles, amusantes, oui/non, sans points.
// La bonne réponse reste côté serveur ; un seul essai par blocage.
const UNBLOCK_QUESTIONS = [
  ['Le soleil se lève-t-il à l’est ?', true], ['Un chat peut-il miauler ?', true],
  ['La neige est-elle généralement blanche ?', true], ['Un poisson a-t-il besoin d’eau pour nager ?', true],
  ['Le Père Noël porte-t-il traditionnellement du rouge ?', true], ['Une semaine compte-t-elle sept jours ?', true],
  ['Le citron est-il un agrume ?', true], ['Un vélo a-t-il habituellement deux roues ?', true],
  ['La mer Méditerranée borde-t-elle le sud de la France ?', true], ['Un chien peut-il aboyer ?', true],
  ['Le chocolat peut-il fondre au soleil ?', true], ['Une araignée a-t-elle huit pattes ?', true],
  ['Le mistral est-il un vent du sud de la France ?', true], ['Un avion peut-il voler ?', true],
  ['Les olives poussent-elles sur des oliviers ?', true], ['Un bébé peut-il pleurer ?', true],
  ['La lune brille-t-elle dans le ciel la nuit ?', true], ['Un train peut-il rouler sur des rails ?', true],
  ['Le fromage peut-il être fait avec du lait ?', true], ['Une grenouille peut-elle sauter ?', true],
  ['Les pingouins vivent-ils naturellement dans le désert du Sahara ?', false],
  ['Un éléphant est-il plus petit qu’une souris ?', false],
  ['Le feu est-il froid au toucher ?', false], ['Une voiture avance-t-elle normalement sans roues ?', false],
  ['Les poissons respirent-ils avec des poumons comme les humains ?', false],
  ['Le sucre a-t-il un goût salé ?', false], ['Un oiseau a-t-il quatre ailes ?', false],
  ['La glace est-elle plus chaude que l’eau bouillante ?', false],
  ['Les vaches pondent-elles des œufs ?', false], ['Un bateau est-il fait pour rouler sur l’autoroute ?', false],
  ['Le ciel est-il vert fluo tous les jours ?', false], ['Une banane est-elle bleue à maturité ?', false],
  ['Les escargots courent-ils plus vite que les guépards ?', false],
  ['Un livre peut-il se lire tout seul à voix haute sans appareil ?', false],
  ['La Provence se trouve-t-elle au pôle Nord ?', false], ['Un parapluie sert-il à se protéger de la pluie ?', true],
  ['Les abeilles peuvent-elles produire du miel ?', true], ['Un cheval peut-il galoper ?', true],
  ['Les étoiles sont-elles visibles en plein jour depuis une plage ensoleillée ?', false],
  ['Un croissant est-il une viennoiserie ?', true]
].map(([question, answer], i) => ({ id: 'unblock#' + i, question, answer }));
const BLOCK_PHOTO_MS = 2500;
const games = new Map();
// Anti-répétition entre parties : historique global (en mémoire serveur) des
// questions récemment posées, par thème, toutes parties confondues. Une
// nouvelle partie évite donc aussi les questions de la partie précédente,
// tant que la réserve du thème n'est pas épuisée. Perdu au redémarrage.
const globalRecent = new Map(); // themeId -> [qid, ...] du plus ancien au plus récent
function markGlobalRecent(q) {
  if (!q || !q.qid) return;
  const theme = THEMES.find(t => t.id === q.themeId);
  const cap = theme ? theme.questions.length : 100;
  const list = (globalRecent.get(q.themeId) || []).filter(x => x !== q.qid);
  list.push(q.qid);
  while (list.length > cap) list.shift();
  globalRecent.set(q.themeId, list);
}

function id() { return crypto.randomBytes(9).toString('hex'); }
function code4() {
  const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  let c;
  do { c = Array.from({length: 4}, () => letters[Math.floor(Math.random() * letters.length)]).join(''); } while (games.has(c));
  return c;
}
function shuffle(a) { const x = [...a]; for (let i = x.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [x[i], x[j]] = [x[j], x[i]]; } return x; }
function cleanName(n) { return String(n || '').trim().slice(0, 24) || 'Joueur'; }

function newPlayer(name) {
  return { id: id(), token: id(), name: cleanName(name), score: 0, connected: false,
    jokers: { double: true, block: true, fifty: true }, clients: new Set(),
    // Comptabilité de soirée (cumul des manches terminées, même code/lien)
    eveningTotal: 0, eveningThemePoints: {}, roundsPlayed: 0, roundThemePoints: {} };
}
function makeGame(hostName, opts = {}) {
  const host = newPlayer(hostName);
  const duration = [10, 20, 30].includes(opts.duration) ? opts.duration : 30;
  const themes = cleanThemes(opts.themes);
  const count = Math.max(1, Math.min(poolFor(themes).length, opts.count || 20));
  const game = { code: code4(), hostId: host.id, players: new Map([[host.id, host]]),
    phase: 'lobby', qIndex: -1, questions: [], duration, count, themes,
    answers: new Map(), blockedNow: new Set(), blockedBy: new Map(), blockChallenges: new Map(),
    doubleNow: new Set(), fiftyHidden: new Map(), startedAt: 0, endsAt: 0, currentDuration: duration, timer: null, revealTimer: null, lastReveal: null, notice: null,
    history: [], roundPlayerIds: new Set(), roundThemes: [], roundRecorded: false,
    seenQids: new Set(), lastRoundQids: new Set(), currentRoundQids: new Set() };
  games.set(game.code, game);
  return { game, player: host };
}
function leaderboard(game) {
  return [...game.players.values()].map(p => ({ id: p.id, name: p.name, score: p.score, connected: p.connected, isHost: p.id === game.hostId }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}
function eveningState(game) {
  const players = [...game.players.values()];
  const totals = players.map(p => ({ id: p.id, name: p.name, total: p.eveningTotal, roundsPlayed: p.roundsPlayed, isHost: p.id === game.hostId }))
    .sort((a,b) => b.total-a.total || a.name.localeCompare(b.name));
  const playedThemeIds = [...new Set(game.history.flatMap(h => h.themes.map(t => t.id)))];
  const categories = playedThemeIds.map(tid => {
    const t = THEMES.find(x => x.id === tid) || { id: tid, label: tid, icon: '❓' };
    return { id: t.id, label: t.label, icon: t.icon,
      rankings: players.map(p => ({ id: p.id, name: p.name, points: p.eveningThemePoints[tid] || 0 }))
        .sort((a,b) => b.points-a.points || a.name.localeCompare(b.name)) };
  });
  return { rounds: game.history, totals, categories };
}
function recordRound(game) {
  if (game.roundRecorded) return;
  game.roundRecorded = true;
  const rankings = [...game.players.values()]
    .filter(p => game.roundPlayerIds.has(p.id))
    .map(p => ({ id: p.id, name: p.name, score: p.score, themePoints: { ...p.roundThemePoints } }))
    .sort((a,b) => b.score-a.score || a.name.localeCompare(b.name));
  for (const p of game.players.values()) {
    if (!game.roundPlayerIds.has(p.id)) continue;
    p.eveningTotal += p.score;
    p.roundsPlayed += 1;
    for (const [tid, pts] of Object.entries(p.roundThemePoints)) p.eveningThemePoints[tid] = (p.eveningThemePoints[tid] || 0) + pts;
  }
  game.history.push({ number: game.history.length + 1, themes: game.roundThemes, count: game.questions.length, rankings });
}
function publicBlockChallenge(game, me) {
  const ch = game.blockChallenges.get(me.id);
  if (!ch) return null;
  const ready = ch.status === 'pending' && Date.now() >= ch.availableAt;
  return { status: ready ? 'pending' : ch.status, availableAt: ch.availableAt,
    question: ready ? ch.question : null, attemptsLeft: ch.attempted ? 0 : 1 };
}
function clearBlockChallenges(game) {
  for (const ch of game.blockChallenges.values()) clearTimeout(ch.timer);
  game.blockChallenges = new Map();
  game.blockedNow = new Set(); game.blockedBy = new Map();
}
function publicState(game, me) {
  const q = game.phase === 'question' || game.phase === 'reveal' ? game.questions[game.qIndex] : null;
  const state = {
    code: game.code, phase: game.phase, hostId: game.hostId, duration: game.duration, questionDuration: game.currentDuration || game.duration, count: game.count,
    themes: game.themes, availableThemes: THEMES.map(t => ({ id: t.id, label: t.label, icon: t.icon, count: t.questions.length, duration: t.duration })),
    totalQuestions: game.questions.length || game.count,
    qIndex: game.qIndex, players: leaderboard(game),
    me: me ? { id: me.id, name: me.name, score: me.score, isHost: me.id === game.hostId, jokers: me.jokers,
      answered: game.answers.has(me.id), blocked: game.blockedNow.has(me.id),
      blockedByName: game.blockedBy.has(me.id) ? (game.players.get(game.blockedBy.get(me.id)) || {}).name || null : null,
      blockChallenge: publicBlockChallenge(game, me),
      doubleActive: game.doubleNow.has(me.id), fiftyHidden: game.fiftyHidden.get(me.id) || [] } : null,
    notice: game.notice || null,
    evening: eveningState(game), currentRound: game.history.length + 1,
    blockedIds: [...game.blockedNow],
    blockedDetails: [...game.blockChallenges.entries()].map(([targetId, ch]) => ({
      targetId, targetName: (game.players.get(targetId) || {}).name || 'Joueur',
      blockerId: ch.blockerId, blockerName: (game.players.get(ch.blockerId) || {}).name || 'Joueur',
      status: ch.status })),
    // Fenêtre du joker Bloquer : 10 premières secondes de la question
    // (ou toute la question si elle dure moins ; Vrai ou faux dure 12 s, fenêtre 10 s).
    blockWindowSeconds: game.phase === 'question' ? Math.min(10, game.currentDuration || game.duration) : null,
    blockDeadline: game.phase === 'question' ? game.startedAt + Math.min(10, game.currentDuration || game.duration) * 1000 : null,
    answeredIds: [...game.answers.keys()],
    endsAt: game.phase === 'question' ? game.endsAt : null,
    serverNow: Date.now(),
    question: q ? { category: q.category, themeId: q.themeId, themeLabel: q.themeLabel, question: q.question, choices: q.choices,
      // Blind test : notes synthétisées (domaine public) et/ou fichier audio personnel.
      // Jamais la bonne réponse ni l'explication avant la révélation.
      notes: q.notes || null, tempo: q.tempo || null, audio: q.audio || null } : null,
    reveal: game.phase === 'reveal' || game.phase === 'finished' ? game.lastReveal : null
  };
  return state;
}
function sendEvent(player, game) {
  const data = `data: ${JSON.stringify(publicState(game, player))}\n\n`;
  for (const res of player.clients) { try { res.write(data); } catch (_) {} }
}
function broadcast(game) { for (const p of game.players.values()) sendEvent(p, game); }

function prepareQuestions(game) {
  // Anti-répétition entre manches et entre parties : pour chaque thème, on
  // trie la réserve en paliers, du moins récemment vu au plus récemment vu :
  //  1. jamais posé dans cette partie ni récemment sur le serveur ;
  //  2. jamais posé dans cette partie (mais vu dans une autre partie) ;
  //  3. déjà posé dans cette partie, mais pas à la manche précédente ;
  //  4. posé à la manche précédente (en dernier recours seulement).
  // Tant que la réserve d'un thème n'est pas épuisée, une manche ne répète
  // donc aucune question déjà posée dans la soirée ; réserve épuisée, on
  // réutilise les plus anciennes en évitant au moins la dernière manche.
  game.lastRoundQids = game.currentRoundQids;
  game.currentRoundQids = new Set();
  const tier = q => {
    const inGame = game.seenQids.has(q.qid);
    if (!inGame && !(globalRecent.get(q.themeId) || []).includes(q.qid)) return 1;
    if (!inGame) return 2;
    return game.lastRoundQids.has(q.qid) ? 4 : 3;
  };
  // Mélange équilibré : on pioche à tour de rôle dans chaque thème choisi,
  // pour qu'une partie "tous thèmes" ne soit pas dominée par un seul thème.
  const decks = THEMES.filter(t => game.themes.includes(t.id)).map(t =>
    shuffle(t.questions).sort((a, b) => tier(a) - tier(b)));
  const picked = [];
  let round = 0;
  while (picked.length < game.count && decks.some(d => d.length > round)) {
    for (const deck of shuffle(decks)) {
      if (picked.length >= game.count) break;
      if (deck[round]) picked.push(deck[round]);
    }
    round++;
  }
  game.questions = shuffle(picked).map(q => {
    const order = shuffle(q.choices.map((_, i) => i));
    return { qid: q.qid, category: q.category, themeId: q.themeId, themeLabel: q.themeLabel, question: q.question,
      choices: order.map(i => q.choices[i]), answer: order.indexOf(q.answer), explanation: q.explanation,
      detail: q.detail || null, source: (q.source && /^https:\/\//.test(q.source.url||'')) ? { label: String(q.source.label||'Source'), url: String(q.source.url) } : null,
      notes: q.notes || null, tempo: q.tempo || null, duration: q.duration || null,
      audio: q.audio ? path.basename(String(q.audio)) : null };
  });
}
function startQuestion(game) {
  clearTimeout(game.timer); clearTimeout(game.revealTimer);
  game.phase = 'question';
  game.answers = new Map(); game.doubleNow = new Set(); game.fiftyHidden = new Map();
  // Le blocage ne vaut que pour la question en cours : rien ne se reporte.
  clearBlockChallenges(game);
  const q = game.questions[game.qIndex];
  if (q && q.qid) { game.seenQids.add(q.qid); game.currentRoundQids.add(q.qid); markGlobalRecent(q); }
  game.currentDuration = q && q.duration ? q.duration : game.duration;
  game.startedAt = Date.now(); game.endsAt = game.startedAt + game.currentDuration * 1000;
  game.timer = setTimeout(() => reveal(game), game.currentDuration * 1000 + 250);
  broadcast(game);
}
function maybeEarlyReveal(game) {
  if (game.phase !== 'question') return;
  // Un joueur bloqué qui peut encore se débloquer retient la révélation
  // anticipée ; s'il a raté sa mini-question, il ne la retient plus.
  const waitingUnlock = [...game.blockChallenges.values()].some(ch => ch.status === 'photo' || ch.status === 'pending');
  if (waitingUnlock) return;
  const active = [...game.players.values()].filter(p => !game.blockedNow.has(p.id));
  if (active.length && active.every(p => game.answers.has(p.id))) reveal(game);
}
function reveal(game) {
  if (game.phase !== 'question') return;
  clearTimeout(game.timer);
  for (const ch of game.blockChallenges.values()) clearTimeout(ch.timer);
  const q = game.questions[game.qIndex];
  const results = [];
  for (const p of game.players.values()) {
    const a = game.answers.get(p.id);
    let gained = 0;
    if (a && a.choice === q.answer) {
      const ratio = Math.max(0, Math.min(1, 1 - (a.at - game.startedAt) / ((game.currentDuration || game.duration) * 1000)));
      gained = Math.round(500 + 500 * ratio);
      if (game.doubleNow.has(p.id)) gained *= 2;
      p.score += gained;
      p.roundThemePoints[q.themeId] = (p.roundThemePoints[q.themeId] || 0) + gained;
    }
    results.push({ id: p.id, name: p.name, choice: a ? a.choice : null, correct: !!(a && a.choice === q.answer),
      gained, blocked: game.blockedNow.has(p.id),
      blockStatus: game.blockChallenges.has(p.id) ? game.blockChallenges.get(p.id).status : null,
      unblocked: game.blockChallenges.has(p.id) && game.blockChallenges.get(p.id).status === 'unblocked',
      blockedByName: game.blockedBy.has(p.id) ? (game.players.get(game.blockedBy.get(p.id)) || {}).name || null : null,
      doubled: game.doubleNow.has(p.id) });
  }
  game.lastReveal = { answer: q.answer, explanation: q.explanation, detail: q.detail || null, source: q.source || null, results };
  game.phase = 'reveal';
  broadcast(game);
  // Révélation commune, sans enchaînement automatique : l'hôte passe à la
  // question suivante quand tout le monde a lu l'explication et discuté.
}
function next(game) {
  clearTimeout(game.revealTimer);
  if (game.phase !== 'reveal') return;
  if (game.qIndex + 1 >= game.questions.length) {
    recordRound(game);
    game.phase = 'finished'; broadcast(game); return;
  }
  game.qIndex++; startQuestion(game);
}
function resetGame(game, notice = null) {
  clearTimeout(game.timer); clearTimeout(game.revealTimer);
  game.timer = null; game.revealTimer = null;
  for (const p of game.players.values()) { p.score = 0; p.jokers = { double: true, block: true, fifty: true }; p.roundThemePoints = {}; }
  // Même code, mêmes joueurs et mêmes réglages : retour au lobby, repartir à zéro.
  game.phase = 'lobby'; game.qIndex = -1; game.questions = []; game.lastReveal = null;
  game.answers = new Map(); game.doubleNow = new Set(); game.fiftyHidden = new Map();
  clearBlockChallenges(game);
  game.startedAt = 0; game.endsAt = 0; game.currentDuration = game.duration;
  game.notice = notice;
  broadcast(game);
}

function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 20000) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function auth(game, body) {
  const p = game && game.players.get(body.playerId);
  return p && p.token === body.token ? p : null;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(html);
    }
    if (req.method === 'GET' && url.pathname.startsWith('/audio/')) {
      // Extraits personnels déposés dans public/audio/ (nom de fichier seul, pas de chemin)
      const file = path.basename(decodeURIComponent(url.pathname.slice('/audio/'.length)));
      const types = { '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4' };
      const type = types[path.extname(file).toLowerCase()];
      const full = path.join(ROOT, 'public', 'audio', file);
      if (!type || !fs.existsSync(full)) return json(res, 404, { error: 'Extrait audio introuvable' });
      const size = fs.statSync(full).size;
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      if (range) {
        const start = range[1] ? Number(range[1]) : 0;
        const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
        if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
        res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`,
          'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Cache-Control': 'public, max-age=3600' });
        return fs.createReadStream(full, { start, end }).pipe(res);
      }
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=3600' });
      return fs.createReadStream(full).pipe(res);
    }
    if (req.method === 'GET' && url.pathname.startsWith('/famille/')) {
      // Photos de famille personnalisées (public/famille/, JPEG seul, pas de chemin)
      const file = path.basename(decodeURIComponent(url.pathname.slice('/famille/'.length)));
      const full = path.join(ROOT, 'public', 'famille', file);
      if (!/\.jpe?g$/i.test(file) || !fs.existsSync(full)) return json(res, 404, { error: 'Photo introuvable' });
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': fs.statSync(full).size, 'Cache-Control': 'public, max-age=86400' });
      return fs.createReadStream(full).pipe(res);
    }
    if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true, games: games.size, questions: ALL_QUESTIONS.length, themes: THEMES.map(t => ({ id: t.id, label: t.label, count: t.questions.length })) });

    if (req.method === 'GET' && url.pathname === '/api/invite') {
      // Lien d'invitation : permet à la page de savoir si la partie existe et
      // si on peut encore la rejoindre, sans rien révéler d'autre.
      const game = games.get(String(url.searchParams.get('code') || '').toUpperCase());
      if (!game) return json(res, 404, { exists: false, error: 'Cette partie n\'existe plus (ou le code est faux). Demandez un nouveau lien à l\'hôte.' });
      const host = game.players.get(game.hostId);
      return json(res, 200, { exists: true, code: game.code, phase: game.phase,
        joinable: game.phase === 'lobby' && game.players.size < 30,
        players: game.players.size, hostName: host ? host.name : null });
    }

    if (req.method === 'GET' && url.pathname === '/events') {
      const game = games.get(String(url.searchParams.get('code') || '').toUpperCase());
      const player = auth(game, { playerId: url.searchParams.get('playerId'), token: url.searchParams.get('token') });
      if (!game || !player) return json(res, 404, { error: 'Partie ou joueur introuvable' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(': connecté\n\n');
      player.clients.add(res); player.connected = true;
      sendEvent(player, game); broadcast(game);
      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (_) {} }, 25000);
      req.on('close', () => { clearInterval(ping); player.clients.delete(res); player.connected = player.clients.size > 0; broadcast(game); });
      return;
    }

    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      const body = await readBody(req);
      if (url.pathname === '/api/create') {
        const { game, player } = makeGame(body.name, { duration: body.duration, count: body.count, themes: body.themes });
        return json(res, 200, { code: game.code, playerId: player.id, token: player.token, state: publicState(game, player) });
      }
      const game = games.get(String(body.code || '').toUpperCase());
      if (!game) return json(res, 404, { error: 'Cette partie n\'existe plus (ou le code est faux). Demandez un nouveau lien à l\'hôte.' });

      if (url.pathname === '/api/join') {
        // Reconnexion si playerId+token valides, sinon nouveau joueur (lobby uniquement)
        const existing = auth(game, body);
        if (existing) { broadcast(game); return json(res, 200, { code: game.code, playerId: existing.id, token: existing.token, state: publicState(game, existing) }); }
        if (game.phase === 'finished') return json(res, 409, { error: 'Cette partie est terminée. Demandez à l\'hôte de relancer et de vous renvoyer le lien.' });
        if (game.phase !== 'lobby') return json(res, 409, { error: 'La partie a déjà commencé, on ne peut plus la rejoindre. Attendez la prochaine manche.' });
        if (game.players.size >= 30) return json(res, 409, { error: 'Partie complète (30 joueurs max)' });
        const player = newPlayer(body.name);
        game.players.set(player.id, player); broadcast(game);
        return json(res, 200, { code: game.code, playerId: player.id, token: player.token, state: publicState(game, player) });
      }

      const player = auth(game, body);
      if (!player) return json(res, 401, { error: 'Joueur non reconnu, rejoignez la partie' });

      if (url.pathname === '/api/settings') {
        if (player.id !== game.hostId) return json(res, 403, { error: "Seul l'hôte peut régler la partie" });
        if (game.phase !== 'lobby') return json(res, 409, { error: 'Réglages possibles uniquement dans le lobby' });
        game.themes = cleanThemes(body.themes);
        if ([10, 20, 30].includes(body.duration)) game.duration = body.duration;
        game.count = Math.max(1, Math.min(poolFor(game.themes).length, Number(body.count) || game.count));
        broadcast(game);
        return json(res, 200, { ok: true, themes: game.themes, count: game.count, duration: game.duration });
      }
      if (url.pathname === '/api/start') {
        if (player.id !== game.hostId) return json(res, 403, { error: "Seul l'hôte peut lancer" });
        if (game.phase !== 'lobby' && game.phase !== 'finished') return json(res, 409, { error: 'Partie déjà en cours' });
        if (game.phase === 'finished') resetGame(game);
        for (const p of game.players.values()) { p.score = 0; p.jokers = { double: true, block: true, fifty: true }; p.roundThemePoints = {}; }
        game.roundPlayerIds = new Set(game.players.keys());
        game.roundThemes = THEMES.filter(t => game.themes.includes(t.id)).map(t => ({ id: t.id, label: t.label, icon: t.icon }));
        game.roundRecorded = false;
        prepareQuestions(game); game.qIndex = 0; game.lastReveal = null; game.notice = null;
        startQuestion(game);
        return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/answer') {
        if (game.phase !== 'question') return json(res, 409, { error: 'Pas de question en cours' });
        if (Date.now() > game.endsAt + 250) return json(res, 409, { error: 'Temps écoulé' });
        if (game.blockedNow.has(player.id)) return json(res, 403, { error: 'Vous êtes bloqué sur cette question' });
        if (game.answers.has(player.id)) return json(res, 409, { error: 'Réponse déjà envoyée' });
        const choice = Number(body.choice);
        const qNow = game.questions[game.qIndex];
        if (!Number.isInteger(choice) || choice < 0 || choice >= qNow.choices.length) return json(res, 400, { error: 'Choix invalide' });
        game.answers.set(player.id, { choice, at: Date.now() });
        broadcast(game); maybeEarlyReveal(game);
        return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/joker') {
        const type = body.type;
        if (!['double', 'block', 'fifty'].includes(type)) return json(res, 400, { error: 'Joker inconnu' });
        if (!player.jokers[type]) return json(res, 409, { error: 'Joker déjà utilisé' });
        if (game.phase !== 'question') return json(res, 409, { error: 'Jokers utilisables pendant une question' });
        if (game.answers.has(player.id) && type !== 'block') return json(res, 409, { error: 'Trop tard, vous avez déjà répondu' });
        if (type === 'double') {
          if (game.blockedNow.has(player.id)) return json(res, 403, { error: 'Vous êtes bloqué' });
          game.doubleNow.add(player.id);
        } else if (type === 'fifty') {
          if (game.blockedNow.has(player.id)) return json(res, 403, { error: 'Vous êtes bloqué' });
          const q = game.questions[game.qIndex];
          if (q.choices.length <= 2) return json(res, 409, { error: '50/50 impossible sur une question Vrai ou faux (2 choix) : joker conservé' });
          const wrong = shuffle(q.choices.map((_, i) => i).filter(i => i !== q.answer)).slice(0, 2);
          game.fiftyHidden.set(player.id, wrong);
        } else if (type === 'block') {
          // Bloquer agit immédiatement sur la question EN COURS, uniquement
          // pendant ses 10 premières secondes (toute la question si elle dure
          // moins ; Vrai ou faux dure 12 s, fenêtre 10 s), le temps de la lire et de repérer
          // qui est fort sur ce sujet. Jamais de report sur la question suivante.
          const windowSeconds = Math.min(10, game.currentDuration || game.duration);
          if (Date.now() > game.startedAt + windowSeconds * 1000)
            return json(res, 409, { error: `Trop tard pour bloquer : le délai de ${windowSeconds} secondes après le début de la question est dépassé. Joker conservé.` });
          const target = game.players.get(body.targetId);
          if (!target || target.id === player.id) return json(res, 400, { error: 'Choisissez un adversaire' });
          if (game.answers.has(target.id))
            return json(res, 409, { error: `${target.name} a déjà répondu à cette question : trop tard pour le bloquer, joker conservé. Choisissez un autre adversaire.` });
          if (game.blockedNow.has(target.id))
            return json(res, 409, { error: `${target.name} est déjà bloqué sur cette question par ${(game.players.get(game.blockedBy.get(target.id)) || {}).name || 'un adversaire'} : joker conservé.` });
          game.blockedNow.add(target.id);
          game.blockedBy.set(target.id, player.id);
          const mini = UNBLOCK_QUESTIONS[Math.floor(Math.random() * UNBLOCK_QUESTIONS.length)];
          const challenge = { blockerId: player.id, question: mini.question, answer: mini.answer,
            status: 'photo', attempted: false, blockedAt: Date.now(), availableAt: Date.now() + BLOCK_PHOTO_MS, timer: null };
          challenge.timer = setTimeout(() => {
            if (game.phase === 'question' && game.blockChallenges.get(target.id) === challenge && challenge.status === 'photo') {
              challenge.status = 'pending'; broadcast(game);
            }
          }, BLOCK_PHOTO_MS);
          game.blockChallenges.set(target.id, challenge);
          player.jokers.block = false;
          broadcast(game); maybeEarlyReveal(game);
          return json(res, 200, { ok: true, blockedNow: true, targetId: target.id, targetName: target.name });
        }
        player.jokers[type] = false;
        broadcast(game);
        return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/unblock-answer') {
        if (game.phase !== 'question') return json(res, 409, { error: 'Trop tard : la question principale est terminée' });
        if (Date.now() > game.endsAt + 250) return json(res, 409, { error: 'Trop tard : le temps de la question principale est écoulé' });
        const ch = game.blockChallenges.get(player.id);
        if (!ch || !game.blockedNow.has(player.id)) return json(res, 409, { error: 'Vous n’êtes pas bloqué sur cette question' });
        if (ch.attempted || ch.status === 'failed') return json(res, 409, { error: 'Mini-question déjà tentée : un seul essai, vous restez bloqué jusqu’à la révélation' });
        if (ch.status === 'photo' || Date.now() < ch.availableAt) return json(res, 409, { error: 'Regardez encore la photo quelques secondes avant la mini-question' });
        if (typeof body.answer !== 'boolean') return json(res, 400, { error: 'Répondez par oui ou par non' });
        ch.attempted = true; clearTimeout(ch.timer);
        if (body.answer === ch.answer) {
          ch.status = 'unblocked'; game.blockedNow.delete(player.id);
          broadcast(game);
          return json(res, 200, { ok: true, unblocked: true, remainingMs: Math.max(0, game.endsAt - Date.now()) });
        }
        ch.status = 'failed'; broadcast(game); maybeEarlyReveal(game);
        return json(res, 200, { ok: true, unblocked: false, remainingMs: Math.max(0, game.endsAt - Date.now()) });
      }
      if (url.pathname === '/api/next') {
        if (player.id !== game.hostId) return json(res, 403, { error: "Seul l'hôte peut continuer" });
        next(game); return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/stop') {
        if (player.id !== game.hostId) return json(res, 403, { error: "Seul l'hôte peut arrêter la partie" });
        if (game.phase !== 'question' && game.phase !== 'reveal') return json(res, 409, { error: 'Aucune partie en cours à arrêter' });
        resetGame(game, "⏹️ Partie arrêtée par l'hôte. Retour au lobby : scores de la manche annulés (non comptabilisés dans le cumul de soirée), de nouveaux joueurs peuvent rejoindre avec le même lien ou le même code.");
        return json(res, 200, { ok: true, code: game.code, phase: game.phase });
      }
      if (url.pathname === '/api/reset-evening') {
        if (player.id !== game.hostId) return json(res, 403, { error: "Seul l'hôte peut remettre les compteurs de soirée à zéro" });
        if (game.phase !== 'lobby' && game.phase !== 'finished') return json(res, 409, { error: 'Remise à zéro de la soirée possible uniquement dans le lobby ou au podium' });
        game.history = []; game.seenQids = new Set(); game.lastRoundQids = new Set(); game.currentRoundQids = new Set();
        for (const p of game.players.values()) { p.eveningTotal = 0; p.eveningThemePoints = {}; p.roundsPlayed = 0; }
        game.notice = '🧹 Compteurs de soirée remis à zéro par l\'hôte.';
        broadcast(game);
        return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/reset') {
        if (player.id !== game.hostId) return json(res, 403, { error: "Seul l'hôte peut relancer" });
        resetGame(game); return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: 'Route inconnue' });
    }
    json(res, 404, { error: 'Introuvable' });
  } catch (e) {
    console.error(e);
    json(res, 500, { error: 'Erreur serveur' });
  }
});

server.listen(PORT, '0.0.0.0', () => console.log(`Jeu quiz Noël sur http://0.0.0.0:${PORT} (${ALL_QUESTIONS.length} questions, ${THEMES.length} thèmes)`));
