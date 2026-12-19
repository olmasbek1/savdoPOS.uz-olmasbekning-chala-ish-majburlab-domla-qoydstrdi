// SavdoPOS — Claude (Anthropic) bilan ishlash. API kaliti faqat serverda (.env),
// brauzerga hech qachon yuborilmaydi.
async function askClaude({ apiKey, model, system, messages, maxTokens }) {
  if (!apiKey) throw Object.assign(new Error("AI kaliti sozlanmagan (.env dagi ANTHROPIC_API_KEY)"), { code: 'NOKEY' });
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: model || 'claude-sonnet-5-5', max_tokens: maxTokens || 1200, system, messages })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j.error && j.error.message) || ('HTTP ' + r.status));
  return (j.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
}

const overdueDays = (ymd, due) => Math.round((Date.parse(ymd) - Date.parse(due)) / 86400000);

function reminderTemplate(d, store, today, kind) {
  const n = overdueDays(today, d.due), money = Number(d.amount).toLocaleString('ru-RU');
  const lang = kind === 'call' ? 'ru' : 'uz';
  if (lang === 'ru') return `Здравствуйте, ${d.name}! Это магазин ${store}. Напоминаем о задолженности ${money} сум${n > 0 ? `, срок оплаты истёк ${n} дн. назад` : ', срок оплаты сегодня'}. Пожалуйста, внесите оплату. Спасибо!`;
  return `Hurmatli ${d.name}! ${store} do'konidan ${money} so'm nasiya qarzingiz muddati ${n > 0 ? n + " kun oldin tugagan" : 'bugun tugaydi'}. Iltimos, to'lovni amalga oshiring. Rahmat!`;
}
async function reminderText({ apiKey, model, d, store, today, kind }) {
  if (!apiKey) return reminderTemplate(d, store, today, kind);
  const lang = kind === 'call' ? "rus tilida, og'zaki gap (telefonda o'qiladi), 2–3 qisqa jumla" : "o'zbek tilida (lotin yozuvida), SMS, 300 belgidan oshmasin";
  const system = `Sen do'kon nomidan nasiya qarz eslatmasi yozasan. Xabarni ${lang} yoz. Hurmatli va xotirjam bo'l, tahdid qilma, sud yoki jarima haqida gapirma, faqat berilgan ma'lumotlardan foydalan, o'zingdan raqam to'qima. Do'kon nomini, qarz summasini va holatni ayt, to'lovni so'ra. Kechikish 7 kundan ko'p bo'lsa ohang biroz qat'iyroq, lekin baribir hurmatli. Faqat xabar matnini yoz, izoh yozma.`;
  try {
    const t = await askClaude({ apiKey, model, system, messages: [{ role: 'user', content: JSON.stringify({ dokon: store, mijoz: d.name, qarz_somda: d.amount, muddat: d.due, kechikish_kun: overdueDays(today, d.due) }) }], maxTokens: 300 });
    return (t || '').trim() || reminderTemplate(d, store, today, kind);
  } catch (e) { return reminderTemplate(d, store, today, kind); }
}

module.exports = { askClaude, reminderText, overdueDays };
