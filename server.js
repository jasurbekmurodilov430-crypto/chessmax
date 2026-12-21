'use strict';
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const { spawn } = require('child_process');
const express = require('express');
const { Server } = require('socket.io');
const { Chess } = require('chess.js');
const db = require('./db');

const PORT = Number(process.env.PORT) || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const DEV = process.env.DEV === '1';          // faqat kompyuterda sinash uchun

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
    return u && u.id ? u : null;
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

const other = c => (c === 'w' ? 'b' : 'w');
const humans = g => ['w', 'b'].filter(c => !g.players[c].bot);
const expected = (a, b) => 1 / (1 + Math.pow(10, (b - a) / 400));

function emitTo(userId, ev, data) {
  const s = online.get(userId);
  if (s) s.emit(ev, data);
}

function meInfo(u) {
  return { id: u.id, pid: u.pid, name: u.name, username: u.username || '', photo: u.photo || '',
           rating: u.rating, games: u.games, wins: u.wins, losses: u.losses, draws: u.draws };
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

function startPayload(g, color, resumed) {
  const opp = g.players[other(color)];
  return Object.assign(statePayload(g), {
    mode: g.mode,
    modeLabel: MODES[g.mode].label,
    color,
    myRating: g.players[color].rating,
    opponent: { name: opp.name, rating: opp.rating, bot: !!opp.bot },
    weight: opp.bot ? BOT_WEIGHT : 1,
    resumed: !!resumed
  });
}

// ---------- Oʻyin ----------
function newGame(mode, white, black) {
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
  if (!aborted) {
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
  socket.data.user = db.getUser(tg.id, name, { photo: tg.photo_url, username: tg.username });
  next();
});

io.on('connection', socket => {
  const user = socket.data.user;
  const uid = user.id;

  const prev = online.get(uid);
  online.set(uid, socket);
  if (prev && prev !== socket) { prev.emit('replaced'); prev.disconnect(true); }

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
    const gm = activeGame.get(uid);
    if (gm && !gm.over) {
      const c = gm.players.w.id === uid ? 'w' : 'b';
      emitTo(gm.players[other(c)].id, 'opp_status', { online: false });
      gm.discTimers[c] = setTimeout(() => finish(gm, other(c), 'abandon'), RECONNECT_MS);
    }
  });
});

startEngine();
server.listen(PORT, () => {
  console.log('Shaxmat server: http://localhost:' + PORT + (DEV ? '  (DEV rejim)' : ''));
  if (!DEV && !BOT_TOKEN) console.warn('Diqqat: BOT_TOKEN oʻrnatilmagan, hech kim kira olmaydi!');
});

function shutdown() { db.flush(); process.exit(0); }
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
