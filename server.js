'use strict';
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const { spawn } = require('child_process');
const express = require('express');
const { Server } = require('socket.io');
const { Chess } = require('chess.js');
const db = require('./db');
const skins = require('./skins');

const PORT = Number(process.env.PORT) || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const DEV = process.env.DEV === '1';          // faqat kompyuterda sinash uchun
const TG_API = process.env.TELEGRAM_API || 'https://api.telegram.org';
// Stars sotuvi: faqat STARS=1, BOT_TOKEN va DATA_DIR (doimiy xotira papkasi) berilgandagina yoqiladi.
// DATA_DIR sharti bor: sotib olingan skin server qayta ishga tushganda yoʻqolib ketmasligi uchun.
const STARS_ENABLED = process.env.STARS === '1' && !!BOT_TOKEN && !!process.env.DATA_DIR;
const SUPPORT = process.env.SUPPORT_CONTACT || 'Savol va muammolar uchun shu botga yozing.'

const MODES = {
  blitz: { label: 'Blitz 3+2', base: 180000, inc: 2000 },
  rapid: { label: 'Rapid 10+0', base: 600000, inc: 0 }
};
const BOT_LEVELS = {
  1: { name: 'Oson', rating: 700, skill: 0, time: 100 },
  2: { name: 'Oʻrta', rating: 1000, skill: 6, time: 300 },
  3: { name: 'Qiyin', rating: 1400, skill: 14, time: 800 },
  4: { name: 'Usta', rating: 1800, skill: 20, time: 1500 }
};
const BOT_USERNAME_ENV = (process.env.BOT_USERNAME || '').replace(/^@/, '');
const APP_SHORT_NAME = process.env.APP_SHORT_NAME || '';
const INVITE_TTL_MS = 10 * 60 * 1000;
let botUsername = BOT_USERNAME_ENV;

// ---------- Kunlik masala ----------
let PUZZLES = [];
try { PUZZLES = JSON.parse(require('fs').readFileSync(path.join(__dirname, 'puzzles.json'), 'utf8')); }
catch (e) { console.warn('puzzles.json topilmadi: kunlik masala oʻchirilgan'); }
const dayKey = (t) => new Date((t === undefined ? Date.now() : t) + 5 * 3600e3).toISOString().slice(0, 10);   // Toshkent vaqti
function puzzleToday() {
  if (!PUZZLES.length) return null;
  const days = Math.floor((Date.parse(dayKey() + 'T00:00:00Z') - Date.parse('2026-01-01T00:00:00Z')) / 86400e3);
  return PUZZLES[((days % PUZZLES.length) + PUZZLES.length) % PUZZLES.length];
}
const treeDepth = t => (t ? 1 + Math.max(0, ...Object.values(t).map(treeDepth)) : 0);
// Foydalanuvchi yurishlari roʻyxati boʻyicha daraxtda yuradi.
// Qaytaradi: {status:'wrong'} | {status:'ok', reply, done} (reply — raqibning javobi, daraxtdagi eng uzoq qarshilik)
function puzzleStep(p, moves) {
  let node = p.tree, reply = null;
  for (let i = 0; i < moves.length; i++) {
    if (!node || !Object.prototype.hasOwnProperty.call(node, moves[i])) return { status: 'wrong' };
    const sub = node[moves[i]];
    if (sub === null) return { status: 'ok', reply: null, done: true };
    const keys = Object.keys(sub);
    reply = keys.sort((a, b) => treeDepth(sub[b]) - treeDepth(sub[a]))[0];
    if (i < moves.length - 1) {                    // keyingi yurishni daraxt javobi boʻyicha tekshiramiz
      node = sub[reply];
      if (node === null) return { status: 'wrong' };
    } else return { status: 'ok', reply, node: sub[reply], done: false };
  }
  return { status: 'wrong' };
}

const BOT_WEIGHT = 0.3;          // botga qarshi reyting oʻzgarishi 30% ga teng
const BOT_CAP_GAP = 400;         // oʻyinchi botdan 400+ ball yuqori boʻlsa reyting oʻzgarmaydi
const RECONNECT_MS = 30000;      // aloqa uzilsa 30 soniya kutiladi
const WAIT_BEFORE_BOT_MS = 12000;

// ---------- Telegram initData tekshiruvi ----------
function verifyInitData(initData) {
  if (!BOT_TOKEN || !initData) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const check = [...params.entries()].map(([k, v]) => k + '=' + v).sort().join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const calc = crypto.createHmac('sha256', secret).update(check).digest('hex');
  const a = Buffer.from(calc);
  const b = Buffer.from(hash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const age = Date.now() / 1000 - Number(params.get('auth_date') || 0);
  if (age > 86400) return null;
  try {
    const u = JSON.parse(params.get('user'));
    if (!u || !u.id) return null;
    u.start_param = String(params.get('start_param') || '');
    return u;
  } catch (e) { return null; }
}

// ---------- Stockfish (alohida jarayonda, server qotib qolmasligi uchun) ----------
let sf = null, sfReady = false, sfCurrent = null;
const sfQueue = [];

function startEngine() {
  try {
    const file = require.resolve('stockfish/src/stockfish.js');
    sf = spawn(process.execPath, [file], { stdio: ['pipe', 'pipe', 'ignore'] });
  } catch (e) {
    console.warn('Stockfish topilmadi, oddiy bot ishlatiladi');
    sf = null;
    return;
  }
  let buf = '';
  sf.stdout.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      onSfLine(buf.slice(0, i).trim());
      buf = buf.slice(i + 1);
    }
  });
  const dead = () => {
    sf = null; sfReady = false;
    if (sfCurrent) { sfCurrent.resolve(null); sfCurrent = null; }
    for (const q of sfQueue.splice(0)) q.resolve(null);
  };
  sf.on('exit', dead);
  sf.on('error', dead);
  sf.stdin.write('uci\n');
}

function onSfLine(line) {
  if (line === 'uciok') sf.stdin.write('isready\n');
  else if (line === 'readyok') { sfReady = true; pumpEngine(); }
  else if (line.startsWith('bestmove') && sfCurrent) {
    const c = sfCurrent;
    sfCurrent = null;
    c.resolve(line.split(' ')[1]);
    pumpEngine();
  }
}

function pumpEngine() {
  if (!sf || !sfReady || sfCurrent || !sfQueue.length) return;
  sfCurrent = sfQueue.shift();
  const { fen, skill, time } = sfCurrent;
  sf.stdin.write('setoption name Skill Level value ' + skill + '\nposition fen ' + fen + '\ngo movetime ' + time + '\n');
}

function engineMove(fen, skill, time) {
  return new Promise(resolve => {
    if (!sf) return resolve(null);
    sfQueue.push({ fen, skill, time, resolve });
    pumpEngine();
  });
}

// ---------- Holat ----------
const online = new Map();        // userId -> socket
const activeGame = new Map();    // userId -> game
const queues = { blitz: [], rapid: [] };
let gameSeq = 1;
const invites = new Map();       // kod -> { host, mode, created }

const other = c => (c === 'w' ? 'b' : 'w');
const humans = g => ['w', 'b'].filter(c => !g.players[c].bot);
const expected = (a, b) => 1 / (1 + Math.pow(10, (b - a) / 400));

function emitTo(userId, ev, data) {
  const s = online.get(userId);
  if (s) s.emit(ev, data);
}

function meInfo(u) {
  return { id: u.id, pid: u.pid, name: u.name, username: u.username || '', photo: u.photo || '',
           rating: u.rating, games: u.games, wins: u.wins, losses: u.losses, draws: u.draws,
           equipped: skins.equippedOf(u) };
}

function statePayload(g) {
  const clocks = { w: g.clocks.w, b: g.clocks.b };
  if (!g.over) clocks[g.chess.turn()] -= Date.now() - g.turnStartedAt;   // soat hozirgi holatda
  return {
    gameId: g.id,
    fen: g.chess.fen(),
    turn: g.chess.turn(),
    clocks: { w: Math.round(clocks.w), b: Math.round(clocks.b) },
    lastMove: g.lastMove
  };
}

function skinOfPlayer(p) {
  return p.bot ? Object.assign({}, skins.DEFAULTS) : skins.equippedOf(db.getUser(p.id));
}

function startPayload(g, color, resumed) {
  const opp = g.players[other(color)];
  return Object.assign(statePayload(g), {
    mode: g.mode,
    modeLabel: MODES[g.mode].label,
    color,
    myRating: g.players[color].rating,
    opponent: { name: opp.name, rating: opp.rating, bot: !!opp.bot },
    skins: { me: skinOfPlayer(g.players[color]), opp: skinOfPlayer(opp) },
    weight: g.friendly ? 0 : opp.bot ? BOT_WEIGHT : 1,
    friendly: !!g.friendly,
    resumed: !!resumed
  });
}

// ---------- Oʻyin ----------
function newGame(mode, white, black, opts) {
  const m = MODES[mode];
  const g = {
    id: String(gameSeq++),
    mode,
    chess: new Chess(),
    players: { w: white, b: black },
    clocks: { w: m.base, b: m.base },
    turnStartedAt: Date.now(),
    timer: null,
    over: false,
    lastMove: null,
    friendly: !!(opts && opts.friendly),
    discTimers: {}
  };
  for (const c of humans(g)) {
    activeGame.set(g.players[c].id, g);
    emitTo(g.players[c].id, 'game_start', startPayload(g, c, false));
  }
  schedule(g);
  if (g.players.w.bot) botTurn(g);
  return g;
}

function schedule(g) {
  clearTimeout(g.timer);
  if (g.over) return;
  const turn = g.chess.turn();
  const left = g.clocks[turn] - (Date.now() - g.turnStartedAt);
  g.timer = setTimeout(() => flag(g, turn), Math.max(left, 0) + 50);
}

function flag(g, turn) {
  if (g.over || g.chess.turn() !== turn) return;
  const left = g.clocks[turn] - (Date.now() - g.turnStartedAt);
  if (left <= 0) finish(g, other(turn), 'timeout');
  else schedule(g);
}

function applyMove(g, color, mv) {
  if (g.over || g.chess.turn() !== color) return 'turn';
  const now = Date.now();
  const left = g.clocks[color] - (now - g.turnStartedAt);
  if (left <= 0) { finish(g, other(color), 'timeout'); return 'timeout'; }
  const res = g.chess.move({ from: mv.from, to: mv.to, promotion: mv.promotion || 'q' });
  if (!res) return 'illegal';
  g.clocks[color] = left + MODES[g.mode].inc;
  g.turnStartedAt = now;
  g.lastMove = { from: res.from, to: res.to };
  const payload = statePayload(g);
  for (const c of humans(g)) emitTo(g.players[c].id, 'state', payload);
  const c = g.chess;
  if (c.in_checkmate()) finish(g, color, 'checkmate');
  else if (c.in_stalemate()) finish(g, 'd', 'stalemate');
  else if (c.insufficient_material()) finish(g, 'd', 'insufficient');
  else if (c.in_threefold_repetition()) finish(g, 'd', 'repetition');
  else if (c.in_draw()) finish(g, 'd', 'fifty');
  else {
    schedule(g);
    if (g.players[c.turn()].bot) botTurn(g);
  }
  return 'ok';
}

async function botTurn(g) {
  const color = g.chess.turn();
  const lvl = BOT_LEVELS[g.players[color].bot];
  const fen = g.chess.fen();
  const best = await engineMove(fen, lvl.skill, lvl.time);
  if (g.over || g.chess.fen() !== fen) return;
  let mv = null;
  if (best && best.length >= 4 && best !== '(none)') {
    mv = { from: best.slice(0, 2), to: best.slice(2, 4), promotion: best[4] };
  } else {                                   // dvigatel ishlamasa tasodifiy yurish
    const ms = g.chess.moves({ verbose: true });
    const p = ms[Math.floor(Math.random() * ms.length)];
    mv = { from: p.from, to: p.to, promotion: 'q' };
  }
  applyMove(g, color, mv);
}

function finish(g, winner, reason) {
  if (g.over) return;
  g.over = true;
  clearTimeout(g.timer);
  Object.values(g.discTimers).forEach(clearTimeout);

  // Ikki yurishdan oldin taslim/vaqt/uzilish: reytingsiz bekor qilinadi
  const aborted = g.chess.history().length < 2 && ['resign', 'timeout', 'abandon'].includes(reason);
  const change = { w: 0, b: 0 };
  if (!aborted && g.friendly) {                 // doʻstona oʻyin: reyting va statistikaga taʼsir qilmaydi
    for (const c of humans(g)) {
      const o = other(c);
      const user = db.getUser(g.players[c].id);
      const r = winner === 'd' ? 'd' : winner === c ? 'w' : 'l';
      db.addHistory(user, { t: Date.now(), mode: g.mode, color: c, result: r, change: 0, reason, friend: true,
                            opp: g.players[o].name, oppRating: g.players[o].rating, bot: false });
    }
    db.save();
  } else if (!aborted) {
    const score = {
      w: winner === 'w' ? 1 : winner === 'd' ? 0.5 : 0,
      b: winner === 'b' ? 1 : winner === 'd' ? 0.5 : 0
    };
    for (const c of humans(g)) {
      const o = other(c);
      const user = db.getUser(g.players[c].id);
      const k = user.games[g.mode] < 15 ? 40 : 24;
      let d = k * (score[c] - expected(g.players[c].rating, g.players[o].rating));
      if (g.players[o].bot) {
        d *= BOT_WEIGHT;
        if (g.players[c].rating >= g.players[o].rating + BOT_CAP_GAP) d = 0;
      }
      d = Math.round(d);
      user.rating[g.mode] = Math.max(100, user.rating[g.mode] + d);
      user.games[g.mode] += 1;
      if (score[c] === 1) user.wins++;
      else if (score[c] === 0) user.losses++;
      else user.draws++;
      change[c] = d;
      db.addHistory(user, {
        t: Date.now(), mode: g.mode, color: c,
        result: score[c] === 1 ? 'w' : score[c] === 0 ? 'l' : 'd',
        change: d, reason,
        opp: g.players[o].name, oppRating: g.players[o].rating, bot: !!g.players[o].bot
      });
    }
    db.save();
  }
  const unlocked = {};
  for (const c of humans(g)) {
    const u = db.getUser(g.players[c].id);
    unlocked[c] = skins.checkUnlocks(u).map(s => ({ id: s.id, name: s.name, type: s.type }));
    if (unlocked[c].length) db.save();
  }
  for (const c of humans(g)) {
    const user = db.getUser(g.players[c].id);
    emitTo(user.id, 'game_over', {
      gameId: g.id,
      winner,
      reason: aborted ? 'aborted' : reason,
      change: change[c],
      newRating: user.rating[g.mode],
      fen: g.chess.fen()
    });
    emitTo(user.id, 'me', meInfo(user));
    if (unlocked[c].length) emitTo(user.id, 'skins_unlocked', unlocked[c]);
    activeGame.delete(user.id);
  }
}

// ---------- Raqib topish ----------
function removeFromQueues(userId) {
  for (const m of Object.keys(queues)) queues[m] = queues[m].filter(e => e.id !== userId);
}

function humanPlayer(user, mode) {
  return { id: user.id, name: user.name, rating: user.rating[mode], bot: 0 };
}

function pair(mode, a, b) {
  const ua = db.getUser(a.id), ub = db.getUser(b.id);
  const aWhite = Math.random() < 0.5;
  const pa = humanPlayer(ua, mode), pb = humanPlayer(ub, mode);
  newGame(mode, aWhite ? pa : pb, aWhite ? pb : pa);
}

function tryMatch(mode) {
  const q = queues[mode];
  const now = Date.now();
  for (let i = 0; i < q.length; i++) {
    for (let j = i + 1; j < q.length; j++) {
      const a = q[i], b = q[j];
      const waited = Math.max(now - a.since, now - b.since) / 1000;
      const window = 150 + 30 * waited;          // kutgan sari oraliq kengayadi
      if (Math.abs(a.rating - b.rating) <= window) {
        q.splice(j, 1);
        q.splice(i, 1);
        pair(mode, a, b);
        return tryMatch(mode);
      }
    }
  }
}
setInterval(() => { for (const m of Object.keys(queues)) tryMatch(m); }, 2000);

// ---------- HTTP ----------
const app = express();
const server = http.createServer(app);
const io = new Server(server);

const VENDOR = {
  'jquery.min.js': 'jquery/dist/jquery.min.js',
  'chessboard.min.js': '@chrisoakman/chessboardjs/dist/chessboard-1.0.0.min.js',
  'chessboard.min.css': '@chrisoakman/chessboardjs/dist/chessboard-1.0.0.min.css',
  'chess.js': 'chess.js/chess.js',
  'stockfish.js': 'stockfish/src/stockfish.js'
};
app.get('/vendor/:file', (req, res) => {
  const f = VENDOR[req.params.file];
  if (!f) return res.sendStatus(404);
  res.sendFile(path.join(__dirname, 'node_modules', f), { maxAge: '7d' });
});
app.get('/api/leaderboard', (req, res) => {
  const mode = MODES[req.query.mode] ? req.query.mode : 'rapid';
  res.json(db.top(mode, 20));
});
app.get('/healthz', (req, res) => res.send('ok'));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- Socket.IO ----------
io.use((socket, next) => {
  const a = socket.handshake.auth || {};
  let tg = verifyInitData(a.initData);
  if (!tg && DEV && a.dev) {
    const n = String(a.dev).slice(0, 20);
    tg = { id: 'dev:' + n, first_name: n };
  }
  if (!tg) return next(new Error('auth'));
  const name = [tg.first_name, tg.last_name].filter(Boolean).join(' ') || tg.username;
  socket.data.start = tg.start_param || '';
  socket.data.user = db.getUser(tg.id, name, { photo: tg.photo_url, username: tg.username });
  next();
});

io.on('connection', socket => {
  const user = socket.data.user;
  const uid = user.id;

  const prev = online.get(uid);
  online.set(uid, socket);
  if (prev && prev !== socket) { prev.emit('replaced'); prev.disconnect(true); }

  if (skins.checkUnlocks(user).length) db.save();
  socket.emit('me', meInfo(user));

  const g = activeGame.get(uid);
  if (g && !g.over) {                                  // qaytib ulandi: oʻyinni davom ettiramiz
    const c = g.players.w.id === uid ? 'w' : 'b';
    clearTimeout(g.discTimers[c]);
    socket.emit('game_start', startPayload(g, c, true));
    emitTo(g.players[other(c)].id, 'opp_status', { online: true });
  }

  socket.on('find', (d) => {
    const mode = d && d.mode;
    if (!MODES[mode] || activeGame.has(uid)) return;
    removeFromQueues(uid);
    queues[mode].push({ id: uid, since: Date.now(), rating: user.rating[mode] });
    socket.emit('searching', { mode, botAfterMs: WAIT_BEFORE_BOT_MS });
    tryMatch(mode);
  });

  socket.on('cancel', () => removeFromQueues(uid));

  // Profil: pid yoʻq boʻlsa oʻzimiznikini (tarix bilan), boʻlsa boshqaning ochiq profilini beradi
  socket.on('profile', (d, cb) => {
    if (typeof cb !== 'function') return;
    const pid = d && d.pid;
    if (!pid || pid === user.pid) return cb({ ok: true, own: true, profile: db.profileOf(user, true) });
    const other = db.getByPid(pid);
    if (!other) return cb({ ok: false });
    cb({ ok: true, own: false, profile: db.profileOf(other, false) });
  });

  // ----- Skinlar -----
  function skinsPayload() {
    return {
      catalog: skins.CATALOG,
      owned: skins.CATALOG.filter(s => skins.owns(user, s.id)).map(s => s.id),
      equipped: skins.equippedOf(user),
      progress: skins.progressOf(user),
      starsEnabled: STARS_ENABLED
    };
  }
  socket.on('skins', (d, cb) => { if (typeof cb === 'function') cb(skinsPayload()); });

  socket.on('equip', (d, cb) => {
    if (typeof cb !== 'function') cb = () => {};
    if (!d || typeof d !== 'object') return cb({ ok: false });
    const next = Object.assign({}, user.equipped);
    for (const k of Object.keys(skins.DEFAULTS)) {
      if (d[k] === undefined) continue;
      const s = skins.BY_ID[d[k]];
      if (!s || s.type !== k || !skins.owns(user, s.id)) return cb({ ok: false, error: 'locked' });
      next[k] = s.id;
    }
    user.equipped = next;
    db.save();
    cb({ ok: true, equipped: skins.equippedOf(user) });
  });

  let lastBuy = 0;
  socket.on('buy', async (d, cb) => {
    if (typeof cb !== 'function') return;
    if (!STARS_ENABLED) return cb({ ok: false, error: 'disabled' });
    const s = d && skins.BY_ID[d.skin];
    if (!s || s.rule.t !== 'stars') return cb({ ok: false, error: 'bad_skin' });
    if (skins.owns(user, s.id)) return cb({ ok: false, error: 'owned' });
    if (Date.now() - lastBuy < 3000) return cb({ ok: false, error: 'slow' });
    lastBuy = Date.now();
    try {
      const url = await tgApi('createInvoiceLink', {
        title: s.name.slice(0, 32),
        description: 'Shaxmat skini: ' + s.name,
        payload: 's:' + s.id + ':' + uid,
        currency: 'XTR',
        prices: [{ label: s.name.slice(0, 32), amount: s.rule.v }]
      });
      cb({ ok: true, url });
    } catch (e) {
      console.error('createInvoiceLink xatosi:', e.message);
      cb({ ok: false, error: 'telegram' });
    }
  });

  // ----- Kunlik masala -----
  socket.on('puzzle', (d, cb) => {
    if (typeof cb !== 'function') return;
    const p = puzzleToday();
    if (!p) return cb({ ok: false });
    const pz = user.puzzle;
    cb({ ok: true, date: dayKey(), fen: p.fen, n: p.n, solved: pz.last === dayKey(),
         streak: pz.last === dayKey() || pz.last === dayKey(Date.now() - 86400e3) ? pz.streak : 0, count: pz.solved });
  });

  socket.on('puzzle_move', (d, cb) => {
    if (typeof cb !== 'function') return;
    const p = puzzleToday();
    const mv = d && Array.isArray(d.moves) ? d.moves.slice(0, 6) : null;
    if (!p || !mv || !mv.length || !mv.every(m => typeof m === 'string' && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(m))) return cb({ ok: false });
    const r = puzzleStep(p, mv);
    if (r.status === 'wrong') return cb({ ok: true, status: 'wrong' });
    let streak = user.puzzle.streak;
    if (r.done) {
      const today = dayKey();
      if (user.puzzle.last !== today) {
        user.puzzle.streak = user.puzzle.last === dayKey(Date.now() - 86400e3) ? user.puzzle.streak + 1 : 1;
        user.puzzle.last = today;
        user.puzzle.solved += 1;
        db.save();
      }
      streak = user.puzzle.streak;
    }
    cb({ ok: true, status: 'ok', reply: r.reply, done: !!r.done, streak });
  });

  socket.on('puzzle_hint', (d, cb) => {
    if (typeof cb !== 'function') return;
    const p = puzzleToday();
    const mv = d && Array.isArray(d.moves) ? d.moves.slice(0, 6) : [];
    if (!p) return cb({ ok: false });
    let node = p.tree;
    for (let i = 0; i < mv.length; i++) {          // oldingi yurishlar boʻyicha joriy tugunni topamiz
      const sub = node && node[mv[i]];
      if (!sub) return cb({ ok: false });
      const keys = Object.keys(sub);
      const reply = keys.sort((a, b) => treeDepth(sub[b]) - treeDepth(sub[a]))[0];
      node = sub[reply];
    }
    if (!node) return cb({ ok: false });
    cb({ ok: true, from: Object.keys(node)[0].slice(0, 2) });
  });

  // ----- Doʻstni chaqirish -----
  function dropInvites() {
    for (const [code, inv] of invites) if (inv.host === uid) invites.delete(code);
  }
  socket.on('invite', (d, cb) => {
    if (typeof cb !== 'function') return;
    const mode = d && d.mode;
    if (!MODES[mode] || activeGame.has(uid)) return cb({ ok: false, error: 'busy' });
    removeFromQueues(uid);
    dropInvites();
    const code = crypto.randomBytes(6).toString('base64url');
    invites.set(code, { host: uid, mode, created: Date.now() });
    cb({ ok: true, code, link: inviteLink(code), modeLabel: MODES[mode].label, ttlMs: INVITE_TTL_MS });
  });
  socket.on('cancel_invite', () => dropInvites());

  socket.on('join', (d, cb) => {
    if (typeof cb !== 'function') cb = () => {};
    const code = d && typeof d.code === 'string' ? d.code.slice(0, 40) : '';
    const inv = invites.get(code);
    if (!inv || Date.now() - inv.created > INVITE_TTL_MS) { invites.delete(code); return cb({ ok: false, error: 'expired' }); }
    if (inv.host === uid) return cb({ ok: false, error: 'self' });
    if (activeGame.has(uid)) return cb({ ok: false, error: 'ingame' });
    if (!online.has(inv.host) || activeGame.has(inv.host)) return cb({ ok: false, error: 'host_gone' });
    invites.delete(code);
    removeFromQueues(uid); removeFromQueues(inv.host);
    const hostP = humanPlayer(db.getUser(inv.host), inv.mode), meP = humanPlayer(user, inv.mode);
    const hostWhite = Math.random() < 0.5;
    cb({ ok: true });
    newGame(inv.mode, hostWhite ? hostP : meP, hostWhite ? meP : hostP, { friendly: true });
  });

  socket.on('bot', (d) => {
    const mode = d && d.mode;
    const level = Number(d && d.level);
    if (!MODES[mode] || !BOT_LEVELS[level] || activeGame.has(uid)) return;
    removeFromQueues(uid);
    const me = humanPlayer(user, mode);
    const lvl = BOT_LEVELS[level];
    const bot = { id: 'bot', name: 'Bot (' + lvl.name + ')', rating: lvl.rating, bot: level };
    const meWhite = Math.random() < 0.5;
    newGame(mode, meWhite ? me : bot, meWhite ? bot : me);
  });

  socket.on('move', (d) => {
    const gm = activeGame.get(uid);
    if (!gm || gm.over || !d) return;
    if (!/^[a-h][1-8]$/.test(d.from) || !/^[a-h][1-8]$/.test(d.to)) return;
    const promotion = d.promotion && 'qrbn'.includes(d.promotion) ? d.promotion : 'q';
    const color = gm.players.w.id === uid ? 'w' : 'b';
    const res = applyMove(gm, color, { from: d.from, to: d.to, promotion });
    if (res === 'illegal' || res === 'turn') socket.emit('resync', statePayload(gm));
  });

  socket.on('resign', () => {
    const gm = activeGame.get(uid);
    if (!gm || gm.over) return;
    const color = gm.players.w.id === uid ? 'w' : 'b';
    finish(gm, other(color), 'resign');
  });

  socket.on('disconnect', () => {
    if (online.get(uid) !== socket) return;            // boshqa oynada ochilgan edi
    online.delete(uid);
    removeFromQueues(uid);
    dropInvites();
    const gm = activeGame.get(uid);
    if (gm && !gm.over) {
      const c = gm.players.w.id === uid ? 'w' : 'b';
      emitTo(gm.players[other(c)].id, 'opp_status', { online: false });
      gm.discTimers[c] = setTimeout(() => finish(gm, other(c), 'abandon'), RECONNECT_MS);
    }
  });
});

function inviteLink(code) {
  if (!botUsername) return '';
  const base = 'https://t.me/' + botUsername + (APP_SHORT_NAME ? '/' + APP_SHORT_NAME : '');
  return base + '?startapp=j_' + code;
}
setInterval(() => { for (const [c, i] of invites) if (Date.now() - i.created > INVITE_TTL_MS) invites.delete(c); }, 60000);

// ---------- Telegram Bot API (Stars toʻlovlari) ----------
async function tgApi(method, body) {
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), 40000);
  try {
    const r = await fetch(TG_API + '/bot' + BOT_TOKEN + '/' + method, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}), signal: ctl.signal
    });
    const j = await r.json();
    if (!j.ok) { const e = new Error(j.description || 'telegram error'); e.code = j.error_code; throw e; }
    return j.result;
  } finally { clearTimeout(to); }
}

// Toʻlov payloadini tekshiradi: "s:<skin>:<userId>". Skin sotuvda, narx va foydalanuvchi mos boʻlishi shart.
function checkPayment(payload, fromId, currency, amount) {
  const m = /^s:([a-z_]+):(.+)$/.exec(String(payload || ''));
  if (!m) return { ok: false, why: 'Notoʻgʻri buyurtma' };
  const s = skins.BY_ID[m[1]];
  if (!s || s.rule.t !== 'stars') return { ok: false, why: 'Bu skin sotilmaydi' };
  if (m[2] !== String(fromId)) return { ok: false, why: 'Buyurtma boshqa foydalanuvchiga tegishli' };
  if (currency !== 'XTR' || Number(amount) !== s.rule.v) return { ok: false, why: 'Narx mos kelmadi' };
  return { ok: true, skin: s, uid: m[2] };
}

function grantPaid(chk, sp) {
  const user = db.getUser(chk.uid);
  if (!user.skins.includes(chk.skin.id)) user.skins.push(chk.skin.id);
  db.addPayment(user, { id: sp.telegram_payment_charge_id, skin: chk.skin.id, stars: sp.total_amount, t: Date.now() });
  db.flush();                                          // pul olingan: darrov diskka yozamiz
  emitTo(user.id, 'skin_granted', { id: chk.skin.id, name: chk.skin.name, type: chk.skin.type });
  console.log('Stars toʻlovi: ' + chk.skin.id + ' ' + sp.total_amount + '⭐ foydalanuvchi ' + user.pid);
}

async function handleUpdate(up) {
  if (up.pre_checkout_query) {
    const q = up.pre_checkout_query;
    const chk = checkPayment(q.invoice_payload, q.from && q.from.id, q.currency, q.total_amount);
    const own = chk.ok && skins.owns(db.getUser(chk.uid), chk.skin.id);
    await tgApi('answerPreCheckoutQuery', chk.ok && !own
      ? { pre_checkout_query_id: q.id, ok: true }
      : { pre_checkout_query_id: q.id, ok: false, error_message: own ? 'Bu skin sizda allaqachon bor' : chk.why });
  } else if (up.message && up.message.successful_payment) {
    const sp = up.message.successful_payment;
    if (db.findPayment(sp.telegram_payment_charge_id)) return;            // takroriy xabar
    const chk = checkPayment(sp.invoice_payload, up.message.from && up.message.from.id, sp.currency, sp.total_amount);
    if (!chk.ok) { console.error('QO‘LDA KO‘RIB CHIQING: yaroqsiz toʻlov', sp.telegram_payment_charge_id, chk.why); return; }
    grantPaid(chk, sp);
  } else if (up.message && up.message.text) {
    const text = up.message.text.split(/[\s@]/)[0];
    const reply = {
      '/paysupport': 'Toʻlov bilan bogʻliq muammo boʻlsa: ' + SUPPORT + ' Toʻlov raqamingizni yuboring.',
      '/terms': 'Skinlar faqat bezak uchun, oʻyin kuchiga taʼsir qilmaydi. Sotib olingan skin hisobingizga biriktiriladi.',
      '/start': 'Shaxmat oʻynash uchun pastdagi menyu tugmasini bosing.'
    }[text];
    if (reply) await tgApi('sendMessage', { chat_id: up.message.chat.id, text: reply });
  }
}

async function pollTelegram() {
  try { await tgApi('deleteWebhook', {}); } catch (e) { console.error('deleteWebhook:', e.message); }
  let offset = 0;
  for (;;) {
    try {
      const ups = await tgApi('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'pre_checkout_query'] });
      for (const up of ups) {
        offset = up.update_id + 1;
        try { await handleUpdate(up); } catch (e) { console.error('update xatosi:', e.message); }
      }
    } catch (e) {
      await new Promise(r => setTimeout(r, e.code === 409 ? 10000 : 5000));   // 409: eski server hali ishlayapti
    }
  }
}

startEngine();
if (BOT_TOKEN && !botUsername) tgApi('getMe', {}).then(r => { botUsername = r.username || ''; }).catch(e => console.error('getMe:', e.message));
if (STARS_ENABLED) pollTelegram(); else if (process.env.STARS === '1') console.warn('STARS=1, lekin BOT_TOKEN yoki DATA_DIR yoʻq: sotuv oʻchirilgan');
server.listen(PORT, () => {
  console.log('Shaxmat server: http://localhost:' + PORT + (DEV ? '  (DEV rejim)' : ''));
  if (!DEV && !BOT_TOKEN) console.warn('Diqqat: BOT_TOKEN oʻrnatilmagan, hech kim kira olmaydi!');
});

function shutdown() { db.flush(); process.exit(0); }
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
