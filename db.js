'use strict';
// Oddiy fayl omborxona (users.json). Keyinchalik PostgreSQL bilan almashtiriladi,
// shuning uchun faqat shu 4 ta funksiya ishlatiladi: getUser, save, top, flush.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const FILE = path.join(DIR, 'users.json');

let users = {};
try { users = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { users = {}; }

let timer = null;

function flush() {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(users));
    fs.renameSync(tmp, FILE);
  } catch (e) {
    console.error('Saqlashda xato:', e.message);
  }
}

function save() {
  if (timer) return;
  timer = setTimeout(() => { timer = null; flush(); }, 1000);
}

function cleanName(n) {
  const s = String(n || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 24);
  return s || 'Oʻyinchi';
}

// Ochiq (boshqalarga koʻrinadigan) identifikator: Telegram ID ni oshkor qilmaymiz
function makePid(id) {
  return crypto.createHash('sha256').update('pid:' + id).digest('hex').slice(0, 12);
}

// Faqat Telegram rasm manzillariga ruxsat (boshqa saytga yoʻnaltirib yubormasligi uchun)
function cleanPhoto(u) {
  u = String(u || '');
  return /^https:\/\/t\.me\/[\w\-\/.%]+$/.test(u) && u.length < 300 ? u : '';
}

function cleanUsername(u) {
  u = String(u || '');
  return /^[A-Za-z0-9_]{3,32}$/.test(u) ? u : '';
}

function getUser(id, name, extra) {
  id = String(id);
  let u = users[id];
  let changed = false;
  if (!u) {
    u = users[id] = {
      id,
      name: cleanName(name),
      rating: { blitz: 1200, rapid: 1200 },
      games: { blitz: 0, rapid: 0 },
      wins: 0, losses: 0, draws: 0,
      created: Date.now()
    };
    changed = true;
  } else if (name && cleanName(name) !== u.name) {
    u.name = cleanName(name);
    changed = true;
  }
  // eski foydalanuvchilarda yoʻq maydonlar
  if (!u.history) { u.history = []; changed = true; }
  if (!u.skins) { u.skins = []; changed = true; }
  if (!u.equipped) { u.equipped = {}; changed = true; }
  if (!u.payments) { u.payments = []; changed = true; }
  if (!u.puzzle) { u.puzzle = { last: '', streak: 0, solved: 0 }; changed = true; }
  if (!u.pid) { u.pid = makePid(id); changed = true; }
  if (extra) {
    const photo = cleanPhoto(extra.photo), username = cleanUsername(extra.username);
    if (photo !== (u.photo || '')) { u.photo = photo; changed = true; }
    if (username !== (u.username || '')) { u.username = username; changed = true; }
  }
  if (changed) save();
  return u;
}

const HISTORY_MAX = 20;
function addHistory(u, entry) {
  u.history.unshift(entry);
  if (u.history.length > HISTORY_MAX) u.history.length = HISTORY_MAX;
}

function stats(u) {
  const total = u.wins + u.losses + u.draws;
  return {
    total, wins: u.wins, losses: u.losses, draws: u.draws,
    winRate: total ? Math.round((u.wins / total) * 100) : 0
  };
}

// Oʻz profili (tarix bilan) yoki ochiq profil (tarixsiz)
function profileOf(u, withHistory) {
  const p = {
    pid: u.pid, name: u.name, username: u.username || '', photo: u.photo || '',
    rating: u.rating, games: u.games, stats: stats(u), created: u.created
  };
  if (withHistory) p.history = u.history;
  return p;
}

// Toʻlovlar: bir xil toʻlov ikki marta hisoblanmasligi uchun Telegram charge id si saqlanadi
function findPayment(chargeId) {
  chargeId = String(chargeId || '');
  if (!chargeId) return null;
  for (const u of Object.values(users)) {
    const p = (u.payments || []).find(x => x.id === chargeId);
    if (p) return { user: u, payment: p };
  }
  return null;
}
function addPayment(u, rec) { if (!u.payments) u.payments = []; u.payments.push(rec); }

function getByPid(pid) {
  pid = String(pid || '');
  return Object.values(users).find(u => u.pid === pid) || null;
}

function top(mode, n) {
  return Object.values(users)
    .filter(u => u.games[mode] > 0)
    .sort((a, b) => b.rating[mode] - a.rating[mode])
    .slice(0, n)
    .map(u => ({ pid: u.pid || makePid(u.id), name: u.name, rating: u.rating[mode], games: u.games[mode] }));
}

module.exports = { getUser, save, top, flush, addHistory, profileOf, getByPid, findPayment, addPayment };
