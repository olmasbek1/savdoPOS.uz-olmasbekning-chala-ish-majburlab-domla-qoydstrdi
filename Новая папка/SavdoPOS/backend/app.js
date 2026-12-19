// SavdoPOS — asosiy server. Bitta buyruq bilan ishga tushadi: web-sahifani ham,
// barcha ma'lumotlarni (mahsulotlar, sotuvlar, qarzlar, xodimlar) ham shu server boshqaradi.
// Node 18+, hech qanday tashqi paket (npm install) shart emas.
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib');
// Papka tuzilishi: backend/ = server kodi, frontend/ = dizayn (index.html, assets/).
// Ma'lumotlar (data.json, accounts/, .env) loyiha ildizida saqlanadi.
const ROOT = path.basename(__dirname) === 'backend' ? path.dirname(__dirname) : __dirname;
const FRONT = fs.existsSync(path.join(ROOT, 'frontend')) ? path.join(ROOT, 'frontend') : ROOT;
// Modul fayllari shu papkada ham, "lib" papkasida ham bo'lishi mumkin
const lib = (n) => require(fs.existsSync(path.join(__dirname, 'lib', n + '.js')) ? './lib/' + n : './' + n);
const { Database } = lib('db');
const Auth = lib('auth');
const Mail = lib('mail');
const AI = lib('ai');
const Reminders = lib('reminders');

// ---------- .env ni o'qish (yo'q bo'lsa, o'zi yaratadi) ----------
const ENV_PATH = path.join(ROOT, '.env');
if (!fs.existsSync(ENV_PATH)) {
  fs.writeFileSync(ENV_PATH, [
    "# SavdoPOS avtomatik yaratdi. Kerakli joylarni to'ldiring (README.txt ga qarang).",
    'PORT=8787', '# 0.0.0.0 = boshqa kompyuter/telefonlar ham ulana oladi (bitta server, hammada bir xil ma\'lumot). Faqat shu kompyuter uchun: 127.0.0.1', 'HOST=0.0.0.0', 'ALLOW_ORIGIN=*', 'PUBLIC_URL=', '',
    '# Gmail orqali xodim arizalarini tasdiqlash (ilova paroli kerak, oddiy parol emas)',
    'SMTP_HOST=smtp.gmail.com', 'SMTP_PORT=465', 'SMTP_USER=', 'SMTP_PASS=', 'MAIL_TO=', '',
    '# Google bilan kirish (ixtiyoriy)', 'GOOGLE_CLIENT_ID=', '',
    '# Sun\'iy intellekt (ixtiyoriy, AI yordamchi va qarz eslatma matnlari uchun)',
    'ANTHROPIC_API_KEY=', 'ANTHROPIC_MODEL=claude-sonnet-5-5', '',
    '# Nasiya eslatmalari (ixtiyoriy)', 'DRY_RUN=1', 'CHANNELS=sms', 'RUN_HOUR=10', 'REMIND_EVERY_DAYS=2',
    'CALL_FROM_HOUR=9', 'CALL_TO_HOUR=20', 'CALL_LANG=ru-RU', 'CALL_VOICE=alice', '',
    'ESKIZ_EMAIL=', 'ESKIZ_PASSWORD=', 'ESKIZ_FROM=4546', '',
    'TWILIO_SID=', 'TWILIO_TOKEN=', 'TWILIO_FROM=', ''
  ].join('\n'));
  console.log("'.env' fayli yaratildi. Kerakli joylarni to'ldirish uchun README.txt ga qarang.\n");
}
fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/).forEach(l => {
  const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
});
const E = process.env;
const CFG = {
  port: +E.PORT || 8787, host: E.HOST || '127.0.0.1', origin: E.ALLOW_ORIGIN || '*',
  publicUrl: (E.PUBLIC_URL || '').replace(/\/+$/, ''), googleClientId: E.GOOGLE_CLIENT_ID || '',
  mail: { host: E.SMTP_HOST || 'smtp.gmail.com', port: +E.SMTP_PORT || 465, secure: E.SMTP_SECURE !== '0', user: E.SMTP_USER || '', pass: (E.SMTP_PASS || '').replace(/\s+/g, ''), to: E.MAIL_TO || E.SMTP_USER || '' },
  ai: { key: E.ANTHROPIC_API_KEY || '', model: E.ANTHROPIC_MODEL || 'claude-sonnet-5-5' },
  reminders: { dryRun: E.DRY_RUN !== '0', channels: (E.CHANNELS || 'sms').split(',').map(s => s.trim()).filter(Boolean), runHour: E.RUN_HOUR !== undefined ? +E.RUN_HOUR : 10, everyDays: +E.REMIND_EVERY_DAYS || 2, callFrom: +E.CALL_FROM_HOUR || 9, callTo: +E.CALL_TO_HOUR || 20, env: E }
};
const mailOn = () => !!(CFG.mail.user && CFG.mail.pass && CFG.mail.to);

// Serverda (Docker) ma'lumot alohida papkada saqlansin desangiz: DATA_FILE=/data/data.json
const db = new Database(E.DATA_FILE || path.join(ROOT, 'data.json'));
if (!db.col('settings').store) { db.col('settings').store = "Do'kon"; db.save(); }

// ====================== JONLI YANGILASH (bir nechta kompyuter) ======================
// Har qanday o'zgarish (sotuv, mahsulot, qarz, akaunt...) saqlanishi bilan ulangan hamma
// brauzerga xabar ketadi va ular yangi ma'lumotni darrov oladi.
const sseClients = new Set();
const sendPresence = () => { const m = `data: ${JSON.stringify({ p: 1, online: sseClients.size })}\n\n`; for (const c of [...sseClients]) { try { c.res.write(m); } catch (e) { sseClients.delete(c); } } };
let bcastTimer = null;
db.onChange = () => {
  clearTimeout(bcastTimer);
  bcastTimer = setTimeout(() => {
    const msg = `data: ${JSON.stringify({ t: Date.now(), online: sseClients.size })}\n\n`;
    for (const c of [...sseClients]) {
      try { c.res.write(msg); } catch (e) { sseClients.delete(c); continue; }
      const u = db.find('users', c.userId);
      if (!u || !u.active || u.pending) { try { c.res.end(); } catch (e) {} sseClients.delete(c); }  // bloklangan — aloqa uziladi
    }
  }, 60);
};
setInterval(() => { for (const c of [...sseClients]) { try { c.res.write(': ping\n\n'); } catch (e) { sseClients.delete(c); } } }, 20000);

// accounts/ papkasidagi fayllarni qo'lda tahrirlash/o'chirish mumkin — server ularni kuzatib turadi
db.normalizeUser = (u) => {
  u.login = String(u.login || '').trim().toLowerCase();
  if (typeof u.password === 'string') { if (u.password.length >= 6) { u.salt = Auth.newSalt(); u.hash = Auth.hashPassword(u.password, u.salt); } delete u.password; }
  if (!['kassir', 'omborchi', 'menejer'].includes(u.role)) u.role = 'kassir';
  if (u.pending === undefined) u.pending = false;
  if (u.active === undefined) u.active = !u.pending;
  u.active = !!u.active; u.pending = !!u.pending;
  if (!u.name) u.name = u.login;
  if (!u.createdTs) u.createdTs = Date.now();
  if (!u.salt) u.salt = Auth.newSalt();
  if (u.hash === undefined) u.hash = '';
  u.email = String(u.email || '').toLowerCase(); u.phone = u.phone || ''; u.picture = u.picture || '';
  return u;
};
db.watchAccounts(2000);

// ====================== YORDAMCHI FUNKSIYALAR ======================
const esc = Mail.esc;
const json = (res, code, obj) => {
  const body = JSON.stringify(obj), h = { 'content-type': 'application/json', 'cache-control': 'no-store' };
  const ae = (res.req && res.req.headers['accept-encoding']) || '';
  if (body.length > 1024 && /\bgzip\b/.test(ae)) { h['content-encoding'] = 'gzip'; h.vary = 'Accept-Encoding'; res.writeHead(code, h); return res.end(zlib.gzipSync(body)); }
  res.writeHead(code, h); res.end(body);
};
const readBody = (req) => new Promise((ok, no) => { let b = ''; req.on('data', c => { b += c; if (b.length > 5e6) { no(new Error('Juda katta')); req.destroy(); } }); req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { no(new Error("JSON noto'g'ri")); } }); });
const sanitizeUser = (u) => ({ id: u.id, name: u.name, login: u.login, email: u.email || '', phone: u.phone || '', role: u.role, active: u.active, pending: !!u.pending, picture: u.picture || '', createdTs: u.createdTs });
const ymd = Reminders.ymd;
const todayStr = () => ymd(new Date());
const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d); };
const phoneKey = (v) => String(v || '').replace(/\D/g, '');
class ApiError extends Error { constructor(code, message) { super(message); this.code = code; } }
const bad = (msg, code = 400) => { throw new ApiError(code, msg); };

function pageHtml(title, msg, color) {
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SavdoPOS</title><body style="font-family:Arial,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;background:#F7FAF8;margin:0"><div style="text-align:center;padding:32px;max-width:380px"><div style="font-size:56px;color:${color}">${title}</div><h2 style="margin:8px 0">${esc(msg)}</h2><p style="color:#555">Bu oynani yopishingiz mumkin.</p></div></body>`;
}
function openBrowser(url) {
  const plat = process.platform, cmd = plat === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : plat === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { require('child_process').spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' }).unref(); } catch (e) {}
}

// ====================== FOYDALANUVCHI / ARIZA ======================
function createUser({ name, login, role, password, email, active, pending }) {
  const salt = Auth.newSalt();
  const u = { id: db.nextId('users'), name, login: String(login).toLowerCase(), email: (email || '').toLowerCase(), phone: '', role, salt, hash: password ? Auth.hashPassword(password, salt) : '', active: !!active, pending: !!pending, picture: '', createdTs: Date.now(), secret: Auth.newToken() };
  db.col('users').push(u);
  return u;
}
function findLogin(login) {
  const l = String(login || '').toLowerCase();
  return db.col('users').find(u => u.login === l || u.email === l);
}
const LOGIN_RE = /^[a-z0-9._@+-]{3,60}$/i;
const activeManagers = () => db.col('users').filter(u => u.role === 'menejer' && u.active && !u.pending);

async function sendApprovalMail(u) {
  if (!mailOn()) return { emailed: false };
  const info = Mail.approvalMail({ publicUrl: CFG.publicUrl || `http://localhost:${CFG.port}`, id: u.id, secret: u.secret, name: u.name, phone: u.phone, login: u.login || u.email, role: u.role, store: db.col('settings').store });
  try { await Mail.smtpSend({ ...CFG.mail, ...info }); return { emailed: true, to: Mail.maskMail(CFG.mail.to) }; }
  catch (e) { console.error('Gmail xabari yuborilmadi:', e.message); return { emailed: false, error: e.message }; }
}
function decidePage(res, id, secret, decision) {
  const u = db.find('users', +id);
  const send = (code, title, msg, color) => { res.writeHead(code, { 'content-type': 'text/html; charset=utf-8' }); res.end(pageHtml(title, msg, color)); };
  if (!u || u.secret !== secret) return send(404, '✕', "Havola noto'g'ri", '#BA1A1A');
  if (!u.pending) return send(200, '•', `Bu ariza allaqachon ko'rib chiqilgan: ${u.active ? 'tasdiqlangan' : 'rad etilgan'}`, '#8A5300');
  if (Date.now() - u.createdTs > 7 * 86400000) return send(410, '✕', 'Havola muddati tugagan', '#BA1A1A');
  u.pending = false; u.active = decision === 'approve';
  if (decision !== 'approve') db.data.users = db.col('users').filter(x => x.id !== u.id);
  db.save();
  console.log(`[${new Date().toLocaleTimeString()}] ariza ${u.name}: ${decision === 'approve' ? 'tasdiqlandi' : 'rad etildi'}`);
  return send(200, decision === 'approve' ? '✓' : '✕', decision === 'approve' ? `${u.name} tasdiqlandi` : `${u.name} arizasi rad etildi`, decision === 'approve' ? '#146C2E' : '#BA1A1A');
}

// ====================== MAHSULOT / SAVDO ======================
const DEC_UNITS = ['kg', 'litr', 'metr'];
function r3(n) { return Math.round(n * 1000) / 1000; }
function genBarcode() {
  let code, tries = 0;
  do { const b = '20' + String(Math.floor(Math.random() * 1e10)).padStart(10, '0'); let t = 0; for (let i = 0; i < 12; i++) t += +b[i] * (i % 2 ? 3 : 1); code = b + ((10 - t % 10) % 10); tries++; }
  while (db.col('products').some(p => p.sku === code) && tries < 20);
  return code;
}
function sellPrice(p, qty) { return r3(p.price * qty); }

async function recordSale(db, { items, discountType, discountValue, method, received, customer, due, cashier }) {
  if (!Array.isArray(items) || !items.length) bad("Savat bo'sh");
  const lines = [];
  for (const it of items) {
    const p = db.find('products', +it.id); if (!p) bad(`Mahsulot topilmadi (#${it.id})`);
    const qty = Number(it.qty); if (!(qty > 0)) bad(`${p.name}: miqdor noto'g'ri`);
    if (!DEC_UNITS.includes(p.unit) && !Number.isInteger(qty)) bad(`${p.name}: "${p.unit}" uchun butun son kerak`);
    if (qty > p.stock + 1e-6) bad(`${p.name}: omborda faqat ${p.stock} ${p.unit} bor`);
    lines.push({ p, qty: r3(qty) });
  }
  // Hamma mahsulot yetarli — endi haqiqatan ayiramiz (bu yerda await yo'q, shuning uchun boshqa so'rov orasiga kira olmaydi)
  for (const { p, qty } of lines) p.stock = r3(p.stock - qty);
  const itemsSnap = lines.map(({ p, qty }) => ({ id: p.id, name: p.name, unit: p.unit, qty, price: p.price, cost: p.buyPrice || 0 }));
  const sub = itemsSnap.reduce((t, i) => t + i.price * i.qty, 0);
  const disc = discountType === 'sum' ? Math.min(Number(discountValue) || 0, sub) : Math.round(sub * (Number(discountValue) || 0) / 100);
  const total = sub - disc, cost = itemsSnap.reduce((t, i) => t + i.cost * i.qty, 0);
  let debt = null, custName = customer && customer.name;
  if (method === 'nasiya') {
    if (!due) bad("To'lash muddatini kiriting");
    debt = findOrCreateDebt(customer);
    ensureHistory(debt);
    debt.amount += total; debt.due = due;
    debt.history.push({ ts: Date.now(), type: 'qarz', amount: total, due, items: itemsSnap, note: 'Nasiyaga sotuv' });
    custName = debt.name;
  }
  const sale = { id: db.nextId('sales'), ts: Date.now(), items: itemsSnap, sub, discount: disc, total, cost, method, received: received || null, change: received ? r3(received - total) : null, customer: custName || null, cashier: cashier || null };
  db.col('sales').push(sale);
  db.save();
  return { sale, debt };
}
function ensureHistory(d) { if (!d.history) d.history = []; return d; }
function findOrCreateDebt(customer) {
  if (customer && customer.id) { const d = db.find('debts', +customer.id); if (d) return d; }
  const key = phoneKey(customer && customer.phone);
  if (key.length >= 9) { const d = db.col('debts').find(x => phoneKey(x.phone) === key); if (d) return d; }
  if (!customer || !customer.name) bad('Mijoz nomi kerak');
  const d = { id: db.nextId('debts'), name: customer.name, phone: customer.phone || '', amount: 0, due: '', history: [] };
  db.col('debts').push(d);
  return d;
}

// ====================== HTTP YO'LLARI ======================

// Serverni to'xtatish: tokenni faqat SavdoPOS.vbs o'qiy oladi (.control fayli orqali)
const CONTROL_PATH = path.join(ROOT, '.control');
const CONTROL_TOKEN = Auth.newToken();
function shutdown(code = 0) {
  try { db.save(); } catch (e) {}
  try { fs.unlinkSync(CONTROL_PATH); } catch (e) {}
  console.log('SavdoPOS to\'xtatildi.');
  setTimeout(() => process.exit(code), 200);
}

function servePage(req, res) {
  let html;
  try { html = fs.readFileSync(path.join(FRONT, 'index.html'), 'utf8'); }
  catch (e) { res.writeHead(500); return res.end("index.html topilmadi."); }
  const inject = `<script>window.__SAVDOPOS_GOOGLE_CLIENT_ID=${JSON.stringify(CFG.googleClientId)};</script>`;
  html = html.includes('</head>') ? html.replace('</head>', inject + '</head>') : inject + html;
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html);
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', CFG.origin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const url = new URL(req.url, 'http://x');
  const seg = url.pathname.split('/').filter(Boolean); // masalan ['api','products','5']

  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return servePage(req, res);

    // Mijoz ekrani sahifasi (savat ma'lumoti kassir brauzeridan BroadcastChannel orqali keladi — serverdan hech narsa o'qimaydi)
    if (req.method === 'GET' && url.pathname === '/display') {
      let h; try { h = fs.readFileSync(path.join(FRONT, 'display.html')); } catch (e) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(h);
    }

    // Mahalliy fayllar: CSS, shriftlar, ikonkalar (internet kerak emas)
    if (req.method === 'GET' && url.pathname.startsWith('/assets/')) {
      const root = path.join(FRONT, 'assets'); let fp;
      try { fp = path.join(root, decodeURIComponent(url.pathname.slice(8))); } catch (e) { res.writeHead(400); return res.end(); }
      if (!fp.startsWith(root + path.sep)) { res.writeHead(403); return res.end(); }
      let st; try { st = fs.statSync(fp); if (!st.isFile()) throw 0; } catch (e) { res.writeHead(404); return res.end(); }
      const ext = path.extname(fp).toLowerCase();
      const MIME = { '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon' };
      const etag = `"${st.size}-${Math.round(st.mtimeMs)}"`;
      const h = { 'content-type': MIME[ext] || 'application/octet-stream', etag, 'cache-control': ext === '.woff2' ? 'public, max-age=31536000, immutable' : 'no-cache' };
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, h); return res.end(); }
      res.writeHead(200, h); return fs.createReadStream(fp).pipe(res);
    }

    const m0 = url.pathname.match(/^\/d\/(\d+)\/([a-f0-9]+)\/(approve|reject)$/);
    if (req.method === 'GET' && m0) return decidePage(res, m0[1], m0[2], m0[3]);

    if (req.method === 'POST' && url.pathname === '/api/_local/stop') {
      const b = await readBody(req);
      if (!b.token || b.token !== CONTROL_TOKEN) bad('Ruxsat yo\'q', 403);
      json(res, 200, { ok: true }); return shutdown(0);
    }

    // ---------- OCHIQ YO'LLAR (kirishsiz) ----------
    if (req.method === 'GET' && url.pathname === '/api/health') return json(res, 200, { ok: true, setup: db.col('users').length > 0 });

    if (req.method === 'POST' && url.pathname === '/api/auth/setup') {
      if (db.col('users').length) bad('Administrator allaqachon yaratilgan', 409);
      const b = await readBody(req);
      const store = String(b.store || '').trim(), name = String(b.name || '').trim(), login = String(b.login || '').trim(), pass = String(b.password || '');
      if (store.length < 2) bad("Do'kon nomini kiriting");
      if (!name) bad('Ism-familiyani kiriting');
      if (!LOGIN_RE.test(login)) bad("Login noto'g'ri");
      if (pass.length < 6) bad('Parol kamida 6 belgi bo\'lsin');
      db.col('settings').store = store;
      const u = createUser({ name, login, role: 'menejer', password: pass, email: login.includes('@') ? login : '', active: true, pending: false });
      db.save();
      const { token } = Auth.createSession(db, u.id, 30); Auth.setCookie(res, token, 30, req);
      return json(res, 200, { user: sanitizeUser(u) });
    }

    if (req.method === 'POST' && url.pathname === '/api/auth/login') {
      const b = await readBody(req), login = String(b.login || '').trim().toLowerCase(), pass = String(b.password || '');
      const wait = Auth.checkLock(login);
      if (wait) bad(`Juda ko'p urinish. ${wait} soniyadan keyin urinib ko'ring.`, 429);
      const u = findLogin(login);
      if (!u || !u.hash || !Auth.verifyPassword(pass, u.salt, u.hash)) { Auth.registerFail(login); bad("Login yoki parol noto'g'ri", 401); }
      if (u.pending) bad("Arizangiz hali ko'rib chiqilmagan", 403);
      if (!u.active) bad("Bu hisob o'chirilgan. Menejerga murojaat qiling.", 403);
      Auth.clearFails(login);
      const days = b.remember ? 30 : 1; // "Eslab qolish" belgilansa 30 kun, aks holda 1 kun
      const { token } = Auth.createSession(db, u.id, days); Auth.setCookie(res, token, days, req);
      return json(res, 200, { user: sanitizeUser(u) });
    }

    if (req.method === 'POST' && url.pathname === '/api/auth/google') {
      if (!CFG.googleClientId) bad("Google bilan kirish sozlanmagan (.env dagi GOOGLE_CLIENT_ID)", 400);
      const b = await readBody(req);
      const info = await Auth.verifyGoogleToken(b.credential, CFG.googleClientId);
      let u = findLogin(info.email);
      if (!u) {
        if (!db.col('users').length) u = createUser({ name: info.name, login: info.email, role: 'menejer', password: '', email: info.email, active: true, pending: false });
        else {
          if (!['kassir', 'omborchi', 'menejer'].includes(b.role)) bad("Lavozimni tanlang");
          u = createUser({ name: info.name, login: info.email, role: b.role, password: '', email: info.email, active: false, pending: true });
          u.picture = info.picture;
          const r = await sendApprovalMail(u);
          db.save();
          return json(res, 200, { pending: true, emailed: r.emailed, to: r.to || '' });
        }
      }
      if (u.pending) bad("Arizangiz hali ko'rib chiqilmagan", 403);
      if (!u.active) bad("Bu hisob o'chirilgan", 403);
      u.picture = info.picture || u.picture; db.save();
      const gDays = b.remember ? 30 : 1;
      const { token } = Auth.createSession(db, u.id, gDays); Auth.setCookie(res, token, gDays, req);
      return json(res, 200, { user: sanitizeUser(u) });
    }

    if (req.method === 'POST' && url.pathname === '/api/auth/register') {
      const b = await readBody(req);
      const name = String(b.name || '').trim(), phone = String(b.phone || '').trim(), login = String(b.login || '').trim().toLowerCase(), pass = String(b.password || '');
      if (!name) bad('Ism-familiyani kiriting');
      if (phoneKey(phone).length !== 12) bad("Telefon raqamini to'liq kiriting");
      if (!LOGIN_RE.test(login)) bad("Login noto'g'ri");
      if (findLogin(login)) bad('Bu login yoki Gmail band', 409);
      if (pass.length < 6) bad('Parol kamida 6 belgi bo\'lsin');
      if (!['kassir', 'omborchi', 'menejer'].includes(b.role)) bad('Lavozimni tanlang');
      const recent = db.col('users').filter(u => Date.now() - u.createdTs < 3600000).length;
      if (recent >= 10) bad("Juda ko'p ariza. Keyinroq urinib ko'ring", 429);
      const u = createUser({ name, login, role: b.role, password: pass, email: login.includes('@') ? login : '', active: false, pending: true });
      u.phone = phone;
      const r = await sendApprovalMail(u);
      db.save();
      return json(res, 200, { pending: true, emailed: r.emailed, to: r.to || '' });
    }

    // ---------- BUNDAN KEYINGISI — FAQAT KIRGAN FOYDALANUVCHI ----------
    const me = Auth.getSessionUser(db, req);
    if (!me) return bad('Tizimga kiring', 401);
    const isManager = me.role === 'menejer';
    const needManager = () => { if (!isManager) bad('Bu amal uchun menejer huquqi kerak', 403); };

    if (req.method === 'GET' && url.pathname === '/api/auth/me') return json(res, 200, { user: sanitizeUser(me) });
    if (req.method === 'POST' && url.pathname === '/api/auth/logout') { Auth.destroySession(db, req); Auth.clearCookie(res); return json(res, 200, { ok: true }); }

    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      res.write('retry: 2000\n\n');
      req.socket.setTimeout(0); req.socket.setKeepAlive(true);
      const c = { res, userId: me.id }; sseClients.add(c); sendPresence();
      req.on('close', () => { sseClients.delete(c); sendPresence(); });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/bootstrap') {
      return json(res, 200, {
        user: sanitizeUser(me), store: db.col('settings').store, settings: db.col('settings'),
        products: db.col('products'), sales: db.col('sales'), debts: db.col('debts'), suppliers: db.col('suppliers'),
        users: isManager ? db.col('users').map(sanitizeUser) : undefined,
        ai: !!CFG.ai.key, google: !!CFG.googleClientId
      });
    }

    if (url.pathname === '/api/products' && req.method === 'POST') {
      const b = await readBody(req);
      const name = String(b.name || '').trim(), cat = String(b.cat || '').trim(), unit = String(b.unit || 'dona');
      if (!name) bad('Mahsulot nomini kiriting'); if (!cat) bad('Kategoriyani kiriting');
      const price = Number(b.price); if (!(price > 0)) bad('Sotuv narxini kiriting');
      const stock = Number(b.stock); if (!(stock >= 0)) bad("Qoldiq noto'g'ri");
      let sku = String(b.sku || '').trim();
      if (sku && db.col('products').some(p => p.sku === sku)) bad('Bu shtrix-kod allaqachon mavjud', 409);
      if (!sku) sku = genBarcode();
      const p = { id: db.nextId('products'), name, sku, cat, unit, price, buyPrice: Number(b.buyPrice) || 0, stock, minStock: Number(b.minStock) || 10, image: b.image || '' };
      db.col('products').push(p); db.save();
      return json(res, 200, { product: p });
    }
    const pm = url.pathname.match(/^\/api\/products\/(\d+)$/);
    if (pm && req.method === 'PUT') {
      const p = db.find('products', +pm[1]); if (!p) bad('Mahsulot topilmadi', 404);
      const b = await readBody(req);
      for (const k of ['name', 'cat', 'unit', 'sku', 'image']) if (b[k] !== undefined) p[k] = String(b[k]);
      for (const k of ['price', 'buyPrice', 'stock', 'minStock']) if (b[k] !== undefined) p[k] = Number(b[k]);
      db.save(); return json(res, 200, { product: p });
    }
    if (pm && req.method === 'DELETE') { needManager(); db.data.products = db.col('products').filter(p => p.id !== +pm[1]); db.save(); return json(res, 200, { ok: true }); }

    if (url.pathname === '/api/sales' && req.method === 'POST') {
      const b = await readBody(req);
      const { sale, debt } = await recordSale(db, { ...b, cashier: me.name });
      return json(res, 200, { sale, debt, products: db.col('products') });
    }

    if (url.pathname === '/api/debts' && req.method === 'POST') {
      const b = await readBody(req);
      const name = String(b.name || '').trim(), phone = String(b.phone || '').trim();
      if (!name) bad('Mijoz ismini kiriting');
      const amount = Number(b.amount) || 0;
      if (amount > 0 && !b.due) bad("To'lash muddatini kiriting");
      const d = findOrCreateDebt({ name, phone });
      d.name = name; if (phone) d.phone = phone;
      if (amount > 0) { ensureHistory(d); d.amount += amount; d.due = b.due; d.history.push({ ts: Date.now(), type: 'qarz', amount, due: b.due, note: "Qo'lda qo'shildi" }); }
      db.save(); return json(res, 200, { debt: d });
    }
    const dm = url.pathname.match(/^\/api\/debts\/(\d+)\/repay$/);
    if (dm && req.method === 'POST') {
      const d = db.find('debts', +dm[1]); if (!d) bad('Qarzdor topilmadi', 404);
      const b = await readBody(req), v = Number(b.amount);
      if (!(v > 0)) bad("Summani kiriting");
      ensureHistory(d);
      const paid = Math.min(v, d.amount); d.amount -= paid;
      d.history.push({ ts: Date.now(), type: 'tolov', amount: paid });
      if (d.amount <= 0) { d.amount = 0; d.history = []; d.due = ''; }
      db.save(); return json(res, 200, { debt: d });
    }

    if (url.pathname === '/api/suppliers' && req.method === 'POST') {
      const b = await readBody(req);
      if (!String(b.company || '').trim()) bad('Kompaniya nomini kiriting');
      const s = { id: db.nextId('suppliers'), company: b.company, category: b.category || '', contact: b.contact || '', phone: b.phone || '', payable: Number(b.payable) || 0, lastDelivery: b.lastDelivery || "Hali yetkazilmagan" };
      db.col('suppliers').push(s); db.save(); return json(res, 200, { supplier: s });
    }
    const sm = url.pathname.match(/^\/api\/suppliers\/(\d+)$/);
    if (sm && req.method === 'PUT') {
      const s = db.find('suppliers', +sm[1]); if (!s) bad('Topilmadi', 404);
      Object.assign(s, await readBody(req)); db.save(); return json(res, 200, { supplier: s });
    }
    if (sm && req.method === 'DELETE') { needManager(); db.data.suppliers = db.col('suppliers').filter(s => s.id !== +sm[1]); db.save(); return json(res, 200, { ok: true }); }

    if (url.pathname === '/api/server/stop' && req.method === 'POST') {
      needManager(); console.log(`Server to'xtatildi (${me.name} so'rovi bilan)`);
      json(res, 200, { ok: true }); return shutdown(0);
    }

    if (url.pathname === '/api/settings' && req.method === 'PUT') {
      needManager(); Object.assign(db.col('settings'), await readBody(req)); db.save(); return json(res, 200, { settings: db.col('settings') });
    }

    // ---- Xodimlar (menejer) ----
    if (url.pathname === '/api/staff' && req.method === 'POST') {
      needManager(); const b = await readBody(req);
      const name = String(b.name || '').trim(), login = String(b.login || '').trim().toLowerCase(), pass = String(b.password || '');
      if (!name) bad('Ism-familiyani kiriting'); if (!LOGIN_RE.test(login)) bad("Login noto'g'ri");
      if (findLogin(login)) bad('Bu login band', 409); if (pass.length < 6) bad('Parol kamida 6 belgi');
      const u = createUser({ name, login, role: b.role || 'kassir', password: pass, email: b.email || '', active: true, pending: false });
      db.save(); return json(res, 200, { user: sanitizeUser(u) });
    }
    const um = url.pathname.match(/^\/api\/staff\/(\d+)\/(approve|reject|toggle|delete|password|email)$/);
    if (um && req.method === 'POST') {
      needManager();
      const u = db.find('users', +um[1]); if (!u) bad('Topilmadi', 404);
      const action = um[2], b = await readBody(req);
      if (action === 'approve') { u.pending = false; u.active = true; }
      else if (action === 'reject') { db.data.users = db.col('users').filter(x => x.id !== u.id); Auth.purgeUserSessions(db, u.id); }
      else if (action === 'toggle') {
        if (u.id === me.id) bad("O'zingizni o'chira olmaysiz");
        if (u.role === 'menejer' && u.active && activeManagers().length <= 1) bad('Kamida bitta faol menejer qolishi kerak');
        u.active = !u.active;
        if (!u.active) Auth.purgeUserSessions(db, u.id);
      } else if (action === 'delete') {
        if (u.id === me.id) bad("O'zingizni o'chira olmaysiz");
        if (u.role === 'menejer' && u.active && !u.pending && activeManagers().length <= 1) bad('Kamida bitta faol menejer qolishi kerak');
        db.data.users = db.col('users').filter(x => x.id !== u.id);
        Auth.purgeUserSessions(db, u.id);
      } else if (action === 'password') {
        const pass = String(b.password || ''); if (pass.length < 6) bad('Parol kamida 6 belgi');
        u.salt = Auth.newSalt(); u.hash = Auth.hashPassword(pass, u.salt);
      } else if (action === 'email') {
        const em = String(b.email || '').trim().toLowerCase();
        if (em && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) bad("Gmail manzili noto'g'ri");
        if (em && db.col('users').some(x => x.id !== u.id && x.email === em)) bad('Bu Gmail boshqa xodimga biriktirilgan', 409);
        u.email = em;
      }
      db.save(); return json(res, 200, { users: db.col('users').map(sanitizeUser) });
    }

    // ---- AI yordamchi ----
    if (url.pathname === '/api/ai/chat' && req.method === 'POST') {
      const b = await readBody(req);
      if (!Array.isArray(b.messages) || !b.messages.length) bad("Xabar yo'q");
      const sys = aiSystemPrompt();
      try { const reply = await AI.askClaude({ apiKey: CFG.ai.key, model: CFG.ai.model, system: sys, messages: b.messages.slice(-12) }); return json(res, 200, { reply }); }
      catch (e) { return json(res, e.code === 'NOKEY' ? 400 : 502, { error: e.message }); }
    }

    // ---- Eslatmalar (menejer) ----
    if (url.pathname === '/api/reminders/status' && req.method === 'GET') {
      needManager();
      return json(res, 200, { dryRun: CFG.reminders.dryRun, channels: CFG.reminders.channels, runHour: CFG.reminders.runHour, everyDays: CFG.reminders.everyDays, ai: !!CFG.ai.key, mail: mailOn(), sms: !!E.ESKIZ_EMAIL, call: !!E.TWILIO_SID, pending: db.col('users').filter(u => u.pending).length });
    }
    if (url.pathname === '/api/reminders/log' && req.method === 'GET') { needManager(); return json(res, 200, (db.data.reminderLog || []).slice(-200)); }
    if (url.pathname === '/api/reminders/run' && req.method === 'POST') { needManager(); return json(res, 200, await Reminders.runReminders(db, { ...CFG.reminders, aiKey: CFG.ai.key, aiModel: CFG.ai.model })); }
    if (url.pathname === '/api/reminders/text' && req.method === 'POST') {
      needManager(); const b = await readBody(req);
      const d = db.find('debts', +b.debtId); if (!d) bad('Qarzdor topilmadi', 404);
      const text = await AI.reminderText({ apiKey: CFG.ai.key, model: CFG.ai.model, d, store: db.col('settings').store, today: todayStr(), kind: b.kind === 'call' ? 'call' : 'sms' });
      return json(res, 200, { text });
    }
    if (url.pathname === '/api/reminders/send' && req.method === 'POST') {
      needManager(); const b = await readBody(req);
      return json(res, 200, await Reminders.runReminders(db, { ...CFG.reminders, aiKey: CFG.ai.key, aiModel: CFG.ai.model }, { debtId: +b.debtId, channel: b.channel === 'call' ? 'call' : 'sms' }));
    }

    if (url.pathname === '/api/backup' && req.method === 'GET') {
      needManager();
      res.writeHead(200, { 'content-type': 'application/json', 'content-disposition': 'attachment; filename="savdopos-zaxira.json"' });
      return res.end(JSON.stringify({ app: 'savdopos-backend', v: 1, ts: Date.now(), data: db.data }));
    }
    if (url.pathname === '/api/restore' && req.method === 'POST') {
      needManager();
      const b = await readBody(req);
      if (!b || b.app !== 'savdopos-backend' || !b.data || !Array.isArray(b.data.users)) bad("Bu SavdoPOS zaxira fayli emas");
      db.data = b.data; db.save();
      return json(res, 200, { ok: true });
    }

    json(res, 404, { error: 'Topilmadi' });
  } catch (e) {
    const code = e instanceof ApiError ? e.code : 500;
    if (code === 500) console.error('Server xatosi:', e);
    json(res, code, { error: e.message || 'Server xatosi' });
  }
});

function aiSystemPrompt() {
  const products = db.col('products'), debts = db.col('debts').filter(d => d.amount > 0);
  const now = Date.now(), from30 = now - 30 * 86400000;
  const sales30 = db.col('sales').filter(s => s.ts >= from30);
  const prodStats = {};
  sales30.forEach(s => s.items.forEach(i => { const r = prodStats[i.id] || (prodStats[i.id] = { nom: i.name, soni: 0, tushum: 0, foyda: 0 }); r.soni += i.qty; r.tushum += i.price * i.qty; r.foyda += (i.price - i.cost) * i.qty; }));
  const top = Object.values(prodStats).sort((a, b) => b.tushum - a.tushum).slice(0, 10);
  const ctx = {
    sana: todayStr(), dokon: db.col('settings').store,
    oxirgi_30_kun: { savdo: sales30.reduce((t, s) => t + s.total, 0), foyda: sales30.reduce((t, s) => t + (s.total - s.cost), 0), cheklar: sales30.length, eng_kop_sotilgan: top },
    mahsulotlar: products.slice(0, 150).map(p => ({ nom: p.name, birlik: p.unit, qoldiq: p.stock, min_qoldiq: p.minStock, narx: p.price })),
    qarzdorlar: debts.map(d => ({ ism: d.name, qarz: d.amount, muddat: d.due }))
  };
  return "Sen SavdoPOS kassa dasturining do'kon yordamchisisan. O'zbek tilida (lotin yozuvida) qisqa, aniq va amaliy javob ber. Faqat quyidagi ma'lumotlarga tayan, yetmasa ochiq ayt. Summalar so'mda. Ro'yxat uchun '- ', muhim joyni **qalin** qil.\n\nDo'kon ma'lumotlari:\n" + JSON.stringify(ctx);
}

// Kunlik avtomatik eslatma (bir marta, server soat RUN_HOUR da)
let lastRun = '';
setInterval(() => {
  const n = new Date();
  if (n.getHours() === CFG.reminders.runHour && lastRun !== ymd(n)) { lastRun = ymd(n); Reminders.runReminders(db, { ...CFG.reminders, aiKey: CFG.ai.key, aiModel: CFG.ai.model }); }
}, 60000);

// Muddati o'tgan sessiyalarni har soatda tozalaymiz
setInterval(() => { const n = db.col('sessions').length; db.data.sessions = db.col('sessions').filter(x => x.exp > Date.now()); if (db.col('sessions').length !== n) db.save(); }, 3600000);

// Server o'chirilganda (Ctrl+C, Windows o'chishi) ma'lumot saqlanib qoladi
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('uncaughtException', (e) => { console.error('Kutilmagan xato:', e); });
process.on('unhandledRejection', (e) => { console.error('Kutilmagan xato (promise):', e); });

// Port band bo'lsa — demak SavdoPOS allaqachon ishlayapti: yangisini ochmaymiz
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.log(`Port ${CFG.port} band — SavdoPOS allaqachon ishlayotgan bo'lishi mumkin.`);
    if (!process.env.SAVDOPOS_NO_OPEN) openBrowser(`http://localhost:${CFG.port}`);
    process.exit(0);
  }
  console.error('Server xatosi:', e); process.exit(1);
});

server.listen(CFG.port, CFG.host, () => {
  try { fs.writeFileSync(CONTROL_PATH, JSON.stringify({ port: CFG.port, token: CONTROL_TOKEN })); } catch (e) {}
  const openUrl = `http://${CFG.host === '0.0.0.0' ? 'localhost' : CFG.host}:${CFG.port}`;
  console.log('========================================================');
  console.log(' SavdoPOS ishga tushdi: ' + openUrl);
  console.log(' Xodimlar soni: ' + db.col('users').length + (db.col('users').length === 0 ? ' — birinchi ochilganda administrator yaratiladi' : ''));
  console.log(' Gmail orqali ariza tasdiqlash: ' + (mailOn() ? 'YOQILGAN (' + Mail.maskMail(CFG.mail.to) + ')' : "O'CHIRILGAN — .env dagi SMTP_USER/SMTP_PASS/MAIL_TO ni to'ldiring"));
  console.log(' Google bilan kirish: ' + (CFG.googleClientId ? 'YOQILGAN' : "O'CHIRILGAN"));
  console.log(' AI (yordamchi va eslatma matnlari): ' + (CFG.ai.key ? 'YOQILGAN' : "O'CHIRILGAN"));
  // Boshqa kompyuterlar uchun manzillar (ular brauzerga shuni yozadi — ularda SavdoPOS.vbs ni ishga tushirish KERAK EMAS)
  const lan = [];
  if (CFG.host === '0.0.0.0') for (const list of Object.values(require('os').networkInterfaces())) for (const i of list || []) if (i.family === 'IPv4' && !i.internal) lan.push(`http://${i.address}:${CFG.port}`);
  if (lan.length) console.log(' Boshqa kompyuter/telefonlar uchun manzil: ' + lan.join('  yoki  '));
  try { fs.writeFileSync(path.join(ROOT, 'savdopos-manzil.txt'), ['SavdoPOS manzillari', '', 'Shu kompyuterda:  ' + openUrl, ...(lan.length ? ['Boshqa kompyuter/telefonda (bir xil Wi-Fi/tarmoqda):', ...lan.map(x => '  ' + x), '', 'Boshqa kompyuterlarda SavdoPOS.vbs ni ishga tushirmang — faqat brauzerda shu manzilni oching.'] : [])].join('\r\n')); } catch (e) {}
  console.log('========================================================');
  if (!process.env.SAVDOPOS_NO_OPEN) openBrowser(openUrl);
});

module.exports = { server, db, CFG };
