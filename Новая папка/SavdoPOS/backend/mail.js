// SavdoPOS — Gmail orqali xat yuborish uchun qo'shimcha paketsiz SMTP mijozi.
// Gmail: smtp.gmail.com:465 (TLS), "Ilova paroli" bilan ishlaydi (oddiy parol bilan emas).
const tls = require('tls'), net = require('net'), crypto = require('crypto');

function smtpSend({ host, port, secure, user, pass, to, subject, text, html }) {
  return new Promise((resolve, reject) => {
    const sock = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    let buf = '', step = 0, done = false;
    const fail = (e) => { if (!done) { done = true; try { sock.destroy(); } catch (x) {} reject(e instanceof Error ? e : new Error(String(e))); } };
    sock.setTimeout(20000, () => fail(new Error('SMTP: vaqt tugadi')));
    sock.on('error', fail);
    const b64 = (x) => Buffer.from(x, 'utf8').toString('base64'), wrap = (x) => x.match(/.{1,76}/g).join('\r\n'), bd = 'sp' + crypto.randomBytes(8).toString('hex');
    const msg = [`From: SavdoPOS <${user}>`, `To: ${to}`, `Subject: =?UTF-8?B?${b64(subject)}?=`, 'MIME-Version: 1.0', `Content-Type: multipart/alternative; boundary="${bd}"`, '',
      `--${bd}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(text)),
      `--${bd}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(html)), `--${bd}--`, ''].join('\r\n');
    const cmds = [null, 'EHLO savdopos', 'AUTH LOGIN', b64(user), b64(pass), `MAIL FROM:<${user}>`, `RCPT TO:<${to}>`, 'DATA', msg + '\r\n.', 'QUIT'];
    const expect = [220, 250, 334, 334, 235, 250, 250, 354, 250, 221];
    sock.on('data', (d) => {
      buf += d.toString(); let m;
      while ((m = buf.match(/^(\d{3})([ -])(.*)\r?\n/))) {
        buf = buf.slice(m[0].length); if (m[2] === '-') continue;
        if (+m[1] !== expect[step]) return fail(new Error(`SMTP xato (${step}): ${m[1]} ${m[3]}`));
        step++; if (step >= cmds.length) { done = true; sock.end(); return resolve(); }
        sock.write(cmds[step] + '\r\n');
      }
    });
  });
}

const esc = (v) => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const maskMail = (m) => String(m).replace(/^(.).*(.@)/, '$1***$2');

function approvalMail({ publicUrl, id, secret, name, phone, login, role, store }) {
  const ok = `${publicUrl}/d/${id}/${secret}/approve`, no = `${publicUrl}/d/${id}/${secret}/reject`;
  const roleLabel = { kassir: 'Kassir', omborchi: 'Omborchi', menejer: 'Menejer (administrator)' }[role] || role;
  const text = `${store}: yangi xodim arizasi\n\nIsm: ${name}\nTelefon: ${phone || '—'}\nLogin: ${login}\nLavozim: ${roleLabel}\n\nTasdiqlash: ${ok}\nRad etish: ${no}\n\nHavola 7 kun amal qiladi. Agar bu odamni tanimasangiz, "Rad etish" ni bosing.`;
  const row = (a, b) => `<tr><td style="padding:6px 14px 6px 0;color:#666">${a}</td><td style="padding:6px 0;font-weight:600">${esc(b)}</td></tr>`;
  const btn = (u, label, bg) => `<a href="${u}" style="display:inline-block;padding:13px 24px;border-radius:10px;background:${bg};color:#fff;text-decoration:none;font-weight:700;margin-right:10px">${label}</a>`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;color:#181C1C"><h2 style="color:#005C55;margin:0 0 4px">${esc(store)}</h2><p style="margin:0 0 18px;color:#555">Yangi xodim ro'yxatdan o'tmoqchi</p>
    <table style="border-collapse:collapse;margin-bottom:22px">${row('Ism', name)}${row('Telefon', phone || '—')}${row('Login', login)}${row('Lavozim', roleLabel)}</table>
    ${btn(ok, 'Tasdiqlash', '#005C55')}${btn(no, 'Rad etish', '#BA1A1A')}<p style="color:#777;font-size:13px;margin-top:22px">Havola 7 kun amal qiladi. Bu odamni tanimasangiz, "Rad etish" ni bosing.</p></div>`;
  return { subject: `${store}: yangi xodim arizasi — ${name}`, text, html };
}

module.exports = { smtpSend, approvalMail, maskMail, esc };
