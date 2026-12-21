'use strict';
// Oddiy fayl omborxona (users.json). Keyinchalik PostgreSQL bilan almashtiriladi,
// shuning uchun faqat shu 4 ta funksiya ishlatiladi: getUser, save, top, flush.
const fs = require('fs');
const path = require('path');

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

function getUser(id, name) {
  id = String(id);
  let u = users[id];
  if (!u) {
    u = users[id] = {
      id,
      name: cleanName(name),
      rating: { blitz: 1200, rapid: 1200 },
      games: { blitz: 0, rapid: 0 },
      wins: 0, losses: 0, draws: 0,
      created: Date.now()
    };
    save();
  } else if (name && cleanName(name) !== u.name) {
    u.name = cleanName(name);
    save();
  }
  return u;
}

function top(mode, n) {
  return Object.values(users)
    .filter(u => u.games[mode] > 0)
    .sort((a, b) => b.rating[mode] - a.rating[mode])
    .slice(0, n)
    .map(u => ({ name: u.name, rating: u.rating[mode], games: u.games[mode] }));
}

module.exports = { getUser, save, top, flush };
