// SavdoPOS — muddati kelgan qarzdorlarga SMS (Eskiz.uz) yoki qo'ng'iroq (Twilio) yuborish.
// Qarzlar endi to'g'ridan-to'g'ri serverning o'z bazasidan (db.debts) olinadi.
const { reminderText } = require('./ai');

const ymd = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const normPhone = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length === 9 ? '998' + d : d; };
const xml = (s) => String(s).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

let eskiz = { token: '', exp: 0 };
async function sendSms(E, phone, text) {
  if (!E.ESKIZ_EMAIL || !E.ESKIZ_PASSWORD) throw new Error("Eskiz ma'lumotlari .env da yo'q");
  if (Date.now() > eskiz.exp) {
    const r = await fetch('https://notify.eskiz.uz/api/auth/login', { method: 'POST', body: new URLSearchParams({ email: E.ESKIZ_EMAIL, password: E.ESKIZ_PASSWORD }) });
    const j = await r.json().catch(() => ({})); if (!r.ok || !j.data) throw new Error('Eskiz login: ' + (j.message || r.status));
    eskiz = { token: j.data.token, exp: Date.now() + 25 * 86400000 };
  }
  const r = await fetch('https://notify.eskiz.uz/api/message/sms/send', { method: 'POST', headers: { Authorization: 'Bearer ' + eskiz.token }, body: new URLSearchParams({ mobile_phone: phone, message: text, from: E.ESKIZ_FROM || '4546' }) });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error('Eskiz SMS: ' + (j.message || r.status));
}
async function placeCall(E, phone, text) {
  if (!E.TWILIO_SID || !E.TWILIO_TOKEN || !E.TWILIO_FROM) throw new Error("Twilio ma'lumotlari .env da yo'q");
  const twiml = `<Response><Pause length="1"/><Say voice="${xml(E.CALL_VOICE || 'alice')}" language="${xml(E.CALL_LANG || 'ru-RU')}">${xml(text)}</Say></Response>`;
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${E.TWILIO_SID}/Calls.json`, { method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(E.TWILIO_SID + ':' + E.TWILIO_TOKEN).toString('base64') }, body: new URLSearchParams({ To: '+' + phone, From: E.TWILIO_FROM, Twiml: twiml }) });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error('Twilio: ' + (j.message || r.status));
}

function dueList(db) {
  const today = ymd(new Date());
  return db.col('debts').filter(d => d.amount > 0 && d.due && d.due <= today);
}
function shouldRemind(db, d, everyDays) {
  if (!(d.amount > 0) || !d.due || !d.phone) return false;
  if (d.due > ymd(new Date())) return false;
  const log = db.col('reminderLog') || [];
  const last = log.filter(x => x.debtId === d.id && (x.status === 'ok' || x.status === 'dry')).slice(-1)[0];
  return !last || (Date.now() - last.ts) / 86400000 >= everyDays - 0.25;
}
function addLog(db, d, channel, status, text) {
  if (!db.data.reminderLog) db.data.reminderLog = [];
  const e = { ts: Date.now(), debtId: d.id, name: d.name, channel, status, text };
  db.data.reminderLog.push(e);
  if (db.data.reminderLog.length > 500) db.data.reminderLog = db.data.reminderLog.slice(-500);
  console.log(`[${new Date().toLocaleTimeString()}] eslatma: ${channel} -> ${d.name}: ${status}`);
  return e;
}
const inCallHours = (fromH, toH) => { const h = new Date().getHours(); return h >= fromH && h < toH; };

async function runOne(db, cfg, d, channel) {
  if (channel === 'call' && !inCallHours(cfg.callFrom, cfg.callTo)) return addLog(db, d, channel, 'skip', `Qo'ng'iroq faqat ${cfg.callFrom}:00–${cfg.callTo}:00 oralig'ida`);
  const ph = normPhone(d.phone);
  if (!ph) return addLog(db, d, channel, 'error', "Telefon raqami noto'g'ri");
  const text = await reminderText({ apiKey: cfg.aiKey, model: cfg.aiModel, d, store: db.col('settings').store, today: ymd(new Date()), kind: channel });
  if (cfg.dryRun) return addLog(db, d, channel, 'dry', text);
  try {
    if (channel === 'sms') await sendSms(cfg.env, ph, text); else await placeCall(cfg.env, ph, text);
    return addLog(db, d, channel, 'ok', text);
  } catch (e) { return addLog(db, d, channel, 'error', String(e.message)); }
}
let running = false;
async function runReminders(db, cfg, opts = {}) {
  if (running) return [{ status: 'skip', text: 'Allaqachon ishlayapti' }];
  running = true; const out = [];
  try {
    const targets = opts.debtId ? db.col('debts').filter(d => d.id === opts.debtId) : db.col('debts').filter(d => shouldRemind(db, d, cfg.everyDays));
    for (const d of targets) for (const ch of (opts.channel ? [opts.channel] : cfg.channels)) out.push(await runOne(db, cfg, d, ch));
  } finally { running = false; db.save(); }
  return out;
}

module.exports = { dueList, runReminders, ymd };
