// SavdoPOS — oddiy fayl-baza (hech qanday tashqi paket kerak emas).
//  - Mahsulotlar, sotuvlar, qarzlar va h.k. — data.json faylida.
//  - AKAUNTLAR — "accounts" papkasida, har biri alohida fayl (masalan accounts/001-ali.json).
//    Papkani VS Code yoki Explorer'da ochib ko'rish mumkin. Fayl ichida "active": false qilsangiz
//    akaunt bloklanadi, faylni o'chirsangiz akaunt butunlay o'chadi. Yangi ariza/Google orqali
//    kirgan odam ham shu zahoti shu papkada fayl bo'lib paydo bo'ladi.
//    Qo'lda o'zgartirilgan fayllar server ishlab turganda ham ~2 soniyada o'qiladi.
// Node bir oqimli bo'lgani uchun await bo'lmagan sinxron bo'limlar xavfsiz hisoblanadi.
const fs = require('fs');
const path = require('path');

const DEFAULT_DATA = () => ({
  users: [], products: [], sales: [], debts: [], suppliers: [],
  settings: { store: "Do'kon", autoPrint: false, notify: false, lastNotify: '' },
  sessions: [], seq: {}
});

const ACCOUNT_HINT = "active:false = BLOKLANGAN (kira olmaydi). Faylni o'chirsangiz akaunt butunlay o'chadi. pending:true = hali tasdiqlanmagan ariza. Parolni almashtirish uchun \"password\": \"yangi-parol\" qatorini qo'shing — server uni xeshlab, shu qatorni o'zi olib tashlaydi.";

class Database {
  constructor(file, opts = {}) {
    this.file = file;
    this.accountsDir = opts.accountsDir || path.join(path.dirname(file), 'accounts');
    this.data = DEFAULT_DATA();
    this.onChange = null;        // ma'lumot o'zgarganda chaqiriladi (jonli yangilash uchun)
    this.normalizeUser = null;   // qo'lda yozilgan akaunt faylini tartibga solish (app.js beradi)
    this._written = new Map();   // fayl nomi -> oxirgi yozilgan/o'qilgan matn
    this._mtime = new Map();     // fayl nomi -> oxirgi o'zgarish vaqti
    this._idOf = new Map();      // fayl nomi -> foydalanuvchi id si
    this._timer = null;
    this.load();
  }

  // ---------- data.json ----------
  load() {
    let raw = null;
    try { raw = fs.readFileSync(this.file, 'utf8'); } catch (e) { /* fayl yo'q — yangi o'rnatish */ }
    if (raw !== null) {
      try { this.data = { ...DEFAULT_DATA(), ...JSON.parse(raw) }; }
      catch (e) {
        // Buzilgan fayl ustidan yozib yubormaymiz — nusxasini saqlab qo'yamiz
        const bak = this.file + '.buzilgan-' + Date.now();
        try { fs.copyFileSync(this.file, bak); console.error(`data.json buzilgan! Nusxasi saqlandi: ${bak}`); } catch (x) {}
      }
    }
    this.loadAccounts();
    this.save();
  }
  _writeMain() {
    const { users, ...rest } = this.data;   // akauntlar data.json'da emas, accounts/ papkasida
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(rest));
    fs.renameSync(tmp, this.file);
  }
  save() {
    this.syncAccounts(true);   // avval qo'lda qilingan o'zgarishlar (o'chirish/bloklash) hisobga olinadi
    this._writeMain();
    this.writeAccounts();
    this._emit();
  }
  _emit() { if (this.onChange) { try { this.onChange(); } catch (e) { console.error(e); } } }
  nextId(collection) {
    this.data.seq[collection] = (this.data.seq[collection] || 0) + 1;
    return this.data.seq[collection];
  }
  col(name) { return this.data[name]; }
  find(name, id) { return this.data[name].find(x => x.id === id); }

  // ---------- accounts/ papkasi ----------
  fileFor(u) {
    const slug = String(u.login || 'user').toLowerCase().replace(/[^a-z0-9@._+-]/g, '_').slice(0, 60);
    return String(u.id).padStart(3, '0') + '-' + slug + '.json';
  }
  serialize(u) { const { _izoh, ...rest } = u; return JSON.stringify({ _izoh: ACCOUNT_HINT, ...rest }, null, 2); }
  _listAccountFiles() {
    return fs.readdirSync(this.accountsDir).filter(n => n.toLowerCase().endsWith('.json'));
  }
  loadAccounts() {
    fs.mkdirSync(this.accountsDir, { recursive: true });
    let names = [];
    try { names = this._listAccountFiles(); } catch (e) {}
    if (!names.length) return;   // papka bo'sh: eski data.json dagi users (agar bo'lsa) papkaga ko'chiriladi
    this.data.users = [];
    for (const n of names.sort()) {
      try {
        const fp = path.join(this.accountsDir, n);
        const text = fs.readFileSync(fp, 'utf8');
        this._mtime.set(n, fs.statSync(fp).mtimeMs);
        const obj = JSON.parse(text.replace(/^\uFEFF/, ''));
        if (obj && obj.login) this._applyAccount(n, obj, text);
      } catch (e) { console.error(`accounts/${n} o'qilmadi: ${e.message}`); }
    }
  }
  _applyAccount(n, obj, text) {
    delete obj._izoh;
    const u = this.normalizeUser ? this.normalizeUser(obj) : obj;
    const login = String(u.login).toLowerCase();
    // Boshqa akauntda xuddi shu login bo'lsa — nusxa fayl, e'tiborsiz qoldiramiz
    const twin = this.data.users.find(x => String(x.login).toLowerCase() === login && x.id !== u.id);
    if (twin) { console.error(`accounts/${n}: "${login}" logini band — fayl e'tiborsiz qoldirildi`); return false; }
    if (!u.id) u.id = this.nextId('users');
    else if (u.id > (this.data.seq.users || 0)) this.data.seq.users = u.id;
    // Fayl nusxalangan bo'lsa (id bir xil, login boshqa) — yangi id beramiz
    const other = [...this._idOf].find(([nm, id]) => id === u.id && nm !== n);
    if (other) u.id = this.nextId('users');
    const idx = this.data.users.findIndex(x => x.id === u.id);
    if (idx >= 0) {
      const wasName = [...this._idOf].find(([nm, id]) => id === u.id);
      // Xotirada hali diskka yozilmagan o'zgarish bo'lsa — o'sha ustun
      if (wasName && this._written.has(wasName[0]) && this.serialize(this.data.users[idx]) !== this._written.get(wasName[0])) return false;
      this.data.users[idx] = u;
    } else this.data.users.push(u);
    this._idOf.set(n, u.id);
    this._written.set(n, text);
    return true;
  }
  // Papkadagi qo'lda qilingan o'zgarishlarni xotiraga olish. Qaytaradi: o'zgarish bo'ldimi.
  syncAccounts(silent) {
    let names;
    try { names = this._listAccountFiles(); } catch (e) { return false; }
    const seen = new Set(names);
    let changed = false;
    for (const n of names) {
      const fp = path.join(this.accountsDir, n);
      let st; try { st = fs.statSync(fp); } catch (e) { continue; }
      if (this._mtime.get(n) === st.mtimeMs && this._written.has(n)) continue;
      let text; try { text = fs.readFileSync(fp, 'utf8'); } catch (e) { continue; }
      this._mtime.set(n, st.mtimeMs);
      if (text === this._written.get(n)) continue;
      let obj;
      try { obj = JSON.parse(text.replace(/^\uFEFF/, '')); }
      catch (e) { console.error(`accounts/${n}: JSON xato (${e.message}) — fayl e'tiborsiz qoldirildi`); continue; }
      if (!obj || typeof obj !== 'object' || !obj.login) continue;
      if (this._applyAccount(n, obj, text)) changed = true;
    }
    // Qo'lda o'chirilgan fayllar = o'chirilgan akauntlar
    const gone = [...this._idOf].filter(([n]) => !seen.has(n));
    if (gone.length) {
      const goneIds = new Set(gone.map(([, id]) => id));
      for (const [n, id] of this._idOf) if (seen.has(n)) goneIds.delete(id);   // fayl shunchaki qayta nomlangan
      const remain = this.data.users.filter(u => !goneIds.has(u.id));
      if (goneIds.size && !remain.length) {
        console.error("accounts/ papkasidagi HAMMA fayl o'chirilgan — himoya uchun akauntlar qaytarib yozildi.");
        for (const [n] of gone) this._written.delete(n);
      } else if (goneIds.size) {
        this.data.users = remain; changed = true;
        console.log(`accounts/ dan o'chirilgan akauntlar: ${[...goneIds].join(', ')}`);
      }
      for (const [n] of gone) { this._idOf.delete(n); this._mtime.delete(n); if (!(goneIds.size && !remain.length)) this._written.delete(n); }
    }
    if (changed) { this.writeAccounts(); if (!silent) this._emit(); }
    return changed;
  }
  writeAccounts() {
    fs.mkdirSync(this.accountsDir, { recursive: true });
    for (const u of this.data.users) {
      const name = this.fileFor(u), text = this.serialize(u), fp = path.join(this.accountsDir, name);
      if (this._written.get(name) !== text) {
        try {
          fs.writeFileSync(fp + '.tmp', text); fs.renameSync(fp + '.tmp', fp);
          this._written.set(name, text); this._mtime.set(name, fs.statSync(fp).mtimeMs);
        } catch (e) { console.error(`accounts/${name} yozilmadi: ${e.message}`); }
      }
      this._idOf.set(name, u.id);
      for (const [nm, id] of [...this._idOf]) {      // eski nomdagi (qayta nomlangan) fayllarni olib tashlaymiz
        if (id === u.id && nm !== name) { try { fs.unlinkSync(path.join(this.accountsDir, nm)); } catch (e) {} this._idOf.delete(nm); this._written.delete(nm); this._mtime.delete(nm); }
      }
    }
    for (const [nm, id] of [...this._idOf]) {        // dasturdan o'chirilgan akauntlarning fayllari
      if (!this.data.users.some(u => u.id === id)) { try { fs.unlinkSync(path.join(this.accountsDir, nm)); } catch (e) {} this._idOf.delete(nm); this._written.delete(nm); this._mtime.delete(nm); }
    }
  }
  watchAccounts(ms = 2000) {
    if (this._timer) clearInterval(this._timer);
    this._timer = setInterval(() => { try { this.syncAccounts(false); } catch (e) { console.error(e); } }, ms);
  }
}

module.exports = { Database, DEFAULT_DATA };
