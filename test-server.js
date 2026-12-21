const { io } = require('socket.io-client');
const URL = 'http://localhost:3000';
const wait = ms => new Promise(r => setTimeout(r, ms));
function client(name, auth) {
  const s = io(URL, { auth: auth || { dev: name }, reconnection: false });
  s.ev = {};
  for (const e of ['me','game_start','state','game_over','searching','resync','opp_status','connect_error'])
    s.on(e, d => { s.ev[e] = d; (s.q = s.q || []).push([e, d]); });
  s.until = async (e, ms = 8000) => {
    const t = Date.now();
    while (Date.now() - t < ms) { const i = (s.q||[]).findIndex(x => x[0] === e); if (i >= 0) return s.q.splice(i,1)[0][1]; await wait(30); }
    throw new Error('timeout waiting for ' + e);
  };
  return s;
}
let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FAIL ') + m); if (!c) fails++; };

(async () => {
  // 1) soxta kirish rad etiladi
  const bad = client('x', { initData: 'user=%7B%22id%22%3A1%7D&hash=abc' });
  const err = await bad.until('connect_error').catch(() => null);
  ok(err && /auth/.test(err.message), 'soxta initData rad etildi');

  // 2) ikki oyinchi topishadi, "ahmoq mat" (fool's mate)
  const A = client('Ali'), B = client('Vali');
  await A.until('me'); await B.until('me');
  A.emit('find', { mode: 'rapid' }); B.emit('find', { mode: 'rapid' });
  const sa = await A.until('game_start'), sb = await B.until('game_start');
  ok(sa.color !== sb.color, 'ranglar har xil: ' + sa.color + '/' + sb.color);
  ok(sa.opponent.bot === false && sa.weight === 1, 'raqib odam, ogirligi 1');
  const white = sa.color === 'w' ? A : B, black = sa.color === 'w' ? B : A;
  const seq = [[white,'f2','f3'],[black,'e7','e5'],[white,'g2','g4'],[black,'d8','h4']];
  // notogri yurish: oq navbatida qora yurmoqchi
  black.emit('move', { from: 'e7', to: 'e5' });
  const rs = await black.until('resync');
  ok(!!rs && rs.turn === 'w', 'navbatsiz/notogri yurish rad etildi va resync keldi');
  white.emit('move', { from: 'e2', to: 'e5' });   // qonunsiz
  await white.until('resync');
  ok(true, 'qonunsiz yurish rad etildi');
  for (const [p, f, t] of seq) { p.emit('move', { from: f, to: t }); await wait(150); }
  const go = await A.until('game_over'); await B.until('game_over');
  ok(go.reason === 'checkmate' && go.winner === 'b', 'mat: qora yutdi');
  const wGo = white === A ? go : await B.ev.game_over;
  const meB = black === A ? A.ev.me : B.ev.me;
  ok(black.ev.me.rating.rapid > 1200 && white.ev.me.rating.rapid < 1200, 'reyting: yutgan oshdi, yutqazgan tushdi (' + black.ev.me.rating.rapid + ' / ' + white.ev.me.rating.rapid + ')');
  ok(black.ev.me.rating.rapid + white.ev.me.rating.rapid === 2400, 'reyting yigindisi saqlandi');

  // 3) bot bilan oyin: reyting kamroq ozgaradi
  const C = client('Karim'); await C.until('me');
  C.emit('bot', { mode: 'blitz', level: 1 });
  const sc = await C.until('game_start');
  ok(sc.opponent.bot === true && sc.weight === 0.3, 'bot rejimi, ogirligi 0.3, raqib: ' + sc.opponent.name);
  if (sc.color === 'b') await C.until('state', 8000);   // bot birinchi yuradi
  C.emit('resign');
  const ab = await C.until('game_over');
  ok(ab.reason === 'aborted' && ab.change === 0, 'yurishsiz taslim: reytingsiz bekor');

  // 4) bot bilan haqiqiy oyin: bir necha yurish, keyin taslim
  C.emit('bot', { mode: 'blitz', level: 2 });
  const sc2 = await C.until('game_start');
  let st = sc2;
  if (sc2.color === 'b') st = await C.until('state', 8000);
  const myColor = sc2.color;
  const Chess = require('chess.js').Chess; const ch = new Chess(st.fen);
  for (let i = 0; i < 2; i++) {
    if (ch.turn() !== myColor) break;
    const m = ch.moves({ verbose: true })[0];
    C.emit('move', { from: m.from, to: m.to, promotion: 'q' });
    st = await C.until('state'); ch.load(st.fen);       // oz yurishim
    st = await C.until('state', 10000); ch.load(st.fen); // bot javobi
  }
  ok(ch.history().length === 0 && ch.turn() === myColor, 'bot (Stockfish) qonuniy javob qaytardi: ' + st.lastMove.from + st.lastMove.to);
  C.emit('resign');
  const g2 = await C.until('game_over');
  ok(g2.reason === 'resign' && g2.change <= 0 && g2.change > -10, 'botga yutqazish: reyting kam tushdi (' + g2.change + ')');

  // 5) vaqt: soat serverda yuradi
  ok(typeof st.clocks.w === 'number' && typeof st.clocks.b === 'number' && st.clocks.w > 150000 && st.clocks.w < 180000 + 3 * 2000 && st.clocks.b < 180000 + 3 * 2000, 'soat serverdan keladi: w=' + st.clocks.w + ' b=' + st.clocks.b);

  // 6) reyting jadvali
  const lb = await (await fetch(URL + '/api/leaderboard?mode=rapid')).json();
  ok(lb.length === 2 && lb[0].rating >= lb[1].rating, 'reyting jadvali: ' + lb.map(x => x.name + ' ' + x.rating).join(', '));

  // 7) aloqa uzilib qayta ulansa oyin davom etadi
  const D = client('Dilshod'), E = client('Eldor');
  await D.until('me'); await E.until('me');
  D.emit('find', { mode: 'blitz' }); E.emit('find', { mode: 'blitz' });
  const sd = await D.until('game_start'); await E.until('game_start');
  D.disconnect(); await wait(300);
  const st2 = await E.until('opp_status');
  ok(st2.online === false, 'raqib aloqasi uzilgani haqida xabar keldi');
  const D2 = client('Dilshod'); 
  const resumed = await D2.until('game_start');
  ok(resumed.resumed === true && resumed.color === sd.color, 'qayta ulandi, oyin davom etmoqda');

  console.log(fails ? '\nXATOLAR: ' + fails : '\nHAMMASI OK');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('TEST XATOSI:', e.message); process.exit(2); });
