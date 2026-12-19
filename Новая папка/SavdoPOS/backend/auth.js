// SavdoPOS — autentifikatsiya: parol xeshlash, sessiya (cookie), Google token tekshiruvi,
// va login urinishlarini cheklash. Hammasi Node'ning o'z ichidagi 'crypto' moduli bilan,
// qo'shimcha paketsiz.
const crypto = require('crypto');

const newSalt = () => crypto.randomBytes(16).toString('hex');
const hashPassword = (password, salt) => crypto.scryptSync(password, salt, 64).toString('hex');
function verifyPassword(password, salt, hash) {
  try {
    const a = Buffer.from(hashPassword(password, salt), 'hex'), b = Buffer.from(hash, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch (e) { return false; }
}
const newToken = () => crypto.randomBytes(24).toString('hex');

// ---- Sessiyalar (db.sessions ichida saqlanadi, server qayta ishga tushsa ham kirgan holda qoladi) ----
function createSession(db, userId, days) {
  const token = newToken(), exp = Date.now() + days * 86400000;
  db.col('sessions').push({ token, userId, exp });
  db.save();
  return { token, exp };
}
function getSessionUser(db, req) {
  const cookie = req.headers.cookie || '', m = cookie.match(/(?:^|;\s*)sid=([a-f0-9]+)/);
  if (!m) return null;
  const s = db.col('sessions').find(x => x.token === m[1]);
  if (!s || s.exp < Date.now()) return null;
  const u = db.find('users', s.userId);
  // Bloklangan, tasdiqlanmagan yoki o'chirilgan akaunt darrov kirishdan to'xtaydi (ochiq sessiyasi bo'lsa ham)
  if (!u || u.pending || !u.active) return null;
  return u;
}
function purgeUserSessions(db, userId) {
  db.data.sessions = db.col('sessions').filter(x => x.userId !== userId);
}
function destroySession(db, req) {
  const cookie = req.headers.cookie || '', m = cookie.match(/(?:^|;\s*)sid=([a-f0-9]+)/);
  if (!m) return;
  db.data.sessions = db.col('sessions').filter(x => x.token !== m[1]);
  db.save();
}
// HTTPS orqali (masalan Caddy/Nginx ortida) kirilganda cookie'ga "Secure" belgisi qo'shiladi
const isHttps = (req) => !!req && (req.headers['x-forwarded-proto'] === 'https' || !!(req.socket && req.socket.encrypted));
function setCookie(res, token, days, req) {
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.round(days * 86400)}${isHttps(req) ? '; Secure' : ''}`);
}
function clearCookie(res) { res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'); }

// ---- Login urinishlarini cheklash (brute-force himoyasi, server tomonida) ----
const lockMap = new Map();
function checkLock(key) {
  const l = lockMap.get(key);
  return l && l.until > Date.now() ? Math.ceil((l.until - Date.now()) / 1000) : 0;
}
function registerFail(key) {
  const l = lockMap.get(key) || { n: 0, until: 0 };
  l.n++; l.until = l.n >= 5 ? Date.now() + Math.min(300000, 30000 * Math.pow(2, l.n - 5)) : 0;
  lockMap.set(key, l);
}
function clearFails(key) { lockMap.delete(key); }

// ---- Google ID token tekshiruvi (Google'ning tayyor "tokeninfo" xizmati orqali) ----
async function verifyGoogleToken(idToken, clientId) {
  const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken));
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error_description || "Google token tekshirilmadi");
  if (j.aud !== clientId) throw new Error("Token boshqa dastur uchun berilgan (aud mos emas)");
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(j.iss)) throw new Error("Noto'g'ri emitent (iss)");
  if (j.email_verified !== 'true' && j.email_verified !== true) throw new Error("Gmail tasdiqlanmagan");
  if (+j.exp * 1000 < Date.now()) throw new Error("Token muddati tugagan");
  return { email: String(j.email).toLowerCase(), name: j.name || j.email, picture: j.picture || '' };
}

module.exports = { purgeUserSessions, newSalt, hashPassword, verifyPassword, newToken, createSession, getSessionUser, destroySession, setCookie, clearCookie, checkLock, registerFail, clearFails, verifyGoogleToken };
