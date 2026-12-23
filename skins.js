'use strict';
// Skin katalogi: nima bor, qanday ochiladi. Rasmlari (ranglari) mijoz tomonda, id boʻyicha.
// Ochilish qoidalari:  free | rating (eng yuqori reyting) | games (jami oʻyin) | wins (gʻalaba) | stars (Telegram Stars narxi)
const CATALOG = [
  // ----- Taxtalar: oddiy (oʻyin orqali ochiladi) -----
  { id: 'board_klassik',   type: 'board', name: 'Klassik',        rule: { t: 'free' } },
  { id: 'board_yashil',    type: 'board', name: 'Turnir yashili', rule: { t: 'free' } },
  { id: 'board_kok',       type: 'board', name: 'Okean',          rule: { t: 'rating', v: 1300 } },
  { id: 'board_marmar',    type: 'board', name: 'Marmar',         rule: { t: 'games', v: 20 } },
  { id: 'board_binafsha',  type: 'board', name: 'Binafsha',       rule: { t: 'wins', v: 25 } },
  { id: 'board_qum',       type: 'board', name: 'Sahro',          rule: { t: 'games', v: 40 } },
  { id: 'board_muz',       type: 'board', name: 'Qish muzi',      rule: { t: 'wins', v: 40 } },
  { id: 'board_neon',      type: 'board', name: 'Neon tun',       rule: { t: 'rating', v: 1700 } },
  { id: 'board_oltin',     type: 'board', name: 'Qirollik oltini', rule: { t: 'rating', v: 1900 } },
  // ----- Taxtalar: premium (rasmli) -----
  { id: 'board_okean',     type: 'board', name: 'Chuqur okean',   rule: { t: 'free' }, premium: true },
  { id: 'board_misr',      type: 'board', name: 'Qadimgi Misr',   rule: { t: 'stars', v: 50 }, premium: true },
  { id: 'board_samuray',   type: 'board', name: 'Samuray bogʻi',  rule: { t: 'stars', v: 50 }, premium: true },
  { id: 'board_konfet',    type: 'board', name: 'Konfet oʻlkasi', rule: { t: 'stars', v: 50 }, premium: true },
  { id: 'board_qish',      type: 'board', name: 'Qishki qor',     rule: { t: 'stars', v: 40 }, premium: true },
  { id: 'board_ormon',     type: 'board', name: 'Sehrli oʻrmon',  rule: { t: 'stars', v: 70 }, premium: true },
  { id: 'board_vulqon',    type: 'board', name: 'Vulqon olovi',   rule: { t: 'stars', v: 80 }, premium: true },
  { id: 'board_qirol',     type: 'board', name: 'Qirol javohiri', rule: { t: 'stars', v: 100 }, premium: true },
  // ----- Dona toʻplamlari -----
  { id: 'set_klassik',     type: 'set', name: 'Klassik',          rule: { t: 'free' } },
  { id: 'set_oddiy',       type: 'set', name: 'Oddiy (eski)',     rule: { t: 'games', v: 3 } },
  { id: 'set_yogoch',      type: 'set', name: 'Yogʻoch',          rule: { t: 'games', v: 10 } },
  { id: 'set_jang',        type: 'set', name: 'Jang (qizil-koʻk)', rule: { t: 'wins', v: 10 } },
  { id: 'set_muz',         type: 'set', name: 'Muz',              rule: { t: 'rating', v: 1500 } },
  { id: 'set_kumush',      type: 'set', name: 'Kumush va oltin',  rule: { t: 'wins', v: 50 } },
  { id: 'set_neon',        type: 'set', name: 'Neon',             rule: { t: 'games', v: 100 } },
  // ----- Dona toʻplamlari: premium (rasmli) -----
  { id: 'set_okean',       type: 'set', name: 'Chuqur okean',     rule: { t: 'free' }, premium: true },
  { id: 'set_konfet',      type: 'set', name: 'Konfet shohligi',  rule: { t: 'free' }, premium: true },
  { id: 'set_misr',        type: 'set', name: 'Qadimgi Misr',     rule: { t: 'stars', v: 60 }, premium: true },
  { id: 'set_samuray',     type: 'set', name: 'Samuray jangchi',  rule: { t: 'stars', v: 60 }, premium: true },
  { id: 'set_bayram',      type: 'set', name: 'Qishki bayram',    rule: { t: 'stars', v: 50 }, premium: true },
  { id: 'set_qorodam',     type: 'set', name: 'Muz va qor odamlar', rule: { t: 'stars', v: 50 }, premium: true },
  { id: 'set_qirollik',    type: 'set', name: 'Qirollik bayrami', rule: { t: 'stars', v: 100 }, premium: true },
  { id: 'set_magiya',      type: 'set', name: 'Qora sehr',        rule: { t: 'stars', v: 80 }, premium: true },
  // ----- Aksessuarlar (donalar ustiga) -----
  { id: 'acc_yoq',         type: 'acc', name: 'Yoʻq',             rule: { t: 'free' } },
  { id: 'acc_sharf_qizil', type: 'acc', name: 'Qizil sharf',      rule: { t: 'games', v: 5 } },
  { id: 'acc_sharf_yashil',type: 'acc', name: 'Yashil sharf',     rule: { t: 'wins', v: 5 } },
  { id: 'acc_sharf_kok',   type: 'acc', name: 'Koʻk sharf',       rule: { t: 'games', v: 15 } },
  { id: 'acc_toj',         type: 'acc', name: 'Toj',              rule: { t: 'rating', v: 1500 } },
  { id: 'acc_sharf_sariq', type: 'acc', name: 'Sariq sharf',      rule: { t: 'games', v: 25 } },
  { id: 'acc_sharf_pushti',type: 'acc', name: 'Pushti sharf',     rule: { t: 'wins', v: 15 } },
  { id: 'acc_qorbobo',     type: 'acc', name: 'Qorbobo qalpogʻi', rule: { t: 'games', v: 30 } },
  { id: 'acc_bayram',      type: 'acc', name: 'Bayram qalpoqchasi', rule: { t: 'wins', v: 20 } },
  { id: 'acc_sharf_kamalak', type: 'acc', name: 'Kamalak sharf',  rule: { t: 'games', v: 60 } },
  { id: 'acc_nur',         type: 'acc', name: 'Nur halqasi',      rule: { t: 'rating', v: 1700 } }
];

const BY_ID = {};
CATALOG.forEach(s => { BY_ID[s.id] = s; });

const DEFAULTS = { board: 'board_klassik', set: 'set_klassik', acc: 'acc_yoq' };
const isFree = s => s.rule.t === 'free';

function progressOf(u) {
  return {
    rating: Math.max(u.rating.blitz, u.rating.rapid),
    games: u.games.blitz + u.games.rapid,
    wins: u.wins
  };
}

function ruleMet(rule, p) {
  if (rule.t === 'rating') return p.rating >= rule.v;
  if (rule.t === 'games') return p.games >= rule.v;
  if (rule.t === 'wins') return p.wins >= rule.v;
  return false;
}

// Shartlari bajarilgan skinlarni foydalanuvchiga doimiy qoʻshadi (reyting tushsa ham qolsin).
function checkUnlocks(u) {
  if (!u.skins) u.skins = [];
  const p = progressOf(u);
  const fresh = [];
  for (const s of CATALOG) {
    if (isFree(s) || s.rule.t === 'stars' || u.skins.includes(s.id)) continue;
    if (ruleMet(s.rule, p)) { u.skins.push(s.id); fresh.push(s); }
  }
  return fresh;
}

const owns = (u, id) => !!BY_ID[id] && (isFree(BY_ID[id]) || (u.skins || []).includes(id));

function equippedOf(u) {
  const e = Object.assign({}, DEFAULTS, u.equipped || {});
  for (const k of Object.keys(DEFAULTS)) {          // endi egalik qilmaydigan skin boʻlsa, standartga qaytaramiz
    if (!BY_ID[e[k]] || BY_ID[e[k]].type !== k || !owns(u, e[k])) e[k] = DEFAULTS[k];
  }
  return e;
}

module.exports = { CATALOG, BY_ID, DEFAULTS, progressOf, checkUnlocks, owns, equippedOf, isFree };
