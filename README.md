# Shaxmat Mini App (server + ilova)

Onlayn 1v1, reyting (Elo), botga qarshi (Stockfish), Blitz 3+2 va Rapid 10+0.

## Kompyuterda sinab koʻrish
```
npm install
npm run dev          # DEV rejim, Telegram shart emas
```
Ikki brauzer oynasida oching:
- http://localhost:3000/?dev=Ali
- http://localhost:3000/?dev=Vali

Ikkalasida "Odam bilan oʻynash" bosing, oʻyin boshlanadi.
Avtomatik test: `npm run dev` ishlab turganda boshqa oynada `node test-server.js`.

## Haqiqiy ishga tushirish (Telegram uchun)
Bu endi oddiy statik sayt emas, **Node.js server**: Netlify/GitHub Pages ishlamaydi.
Node.js ishlaydigan hosting kerak (Render, Railway, Fly.io, VPS).

1. Papkani GitHub'ga yuklang (node_modules va data yuklanmaydi, .gitignore bor).
2. Hostingda "Web Service" yarating: Build `npm install`, Start `npm start`.
3. Muhit oʻzgaruvchisi (Environment): `BOT_TOKEN` = BotFather bergan token.
   **DEV oʻzgaruvchisini hech qachon qoʻymang**, aks holda har kim ism bilan kira oladi.
4. Hosting `https://....` manzil beradi. Brauzerda ochib `/healthz` ga "ok" chiqishini tekshiring.
5. @BotFather → `/mybots` → botingiz → Bot Settings → Menu Button → manzilni yuboring.

## Muhim cheklovlar
- Reyting `data/users.json` faylida saqlanadi. Arzon/bepul hostinglarda disk
  qayta ishga tushganda tozalanadi, **reytinglar yoʻqoladi**. Doimiy disk (Persistent Disk /
  Volume) ulang yoki keyingi bosqichda PostgreSQL ga oʻting (faqat `db.js` almashadi).
- Bepul tarifda server uxlab qoladi, birinchi kirish 30-60 soniya sekin boʻlishi mumkin.
- Bitta server jarayoni uchun moʻljallangan (navbat va oʻyinlar xotirada). Minglab oʻyinchi
  boʻlganda Redis kerak boʻladi.

## Qoidalar
- Yurishlar, soat va natija **serverda** tekshiriladi; ilova faqat koʻrsatadi.
- Ikki yurishdan oldin taslim/vaqt/uzilish: oʻyin reytingsiz bekor boʻladi.
- Botga qarshi reyting oʻzgarishi 30%; oʻyinchi botdan 400+ ball yuqori boʻlsa reyting oʻzgarmaydi.
- Aloqa uzilsa 30 soniya kutiladi, qaytib ulansa oʻyin davom etadi.
