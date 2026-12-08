/* Dindie ♡ — your money diary. Um único arquivo de lógica, usado no Artifact (armazenamento pessoal do Claude) e na PWA (IndexedDB). */
{
'use strict';
const VERSION = 1;
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/-/g, '').slice(0, 16);
const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const ym = d => d.slice(0, 7);
const curYM = () => today().slice(0, 7);
const addM = (m, k) => { let [y, mo] = m.split('-').map(Number); mo += k; while (mo > 12) { mo -= 12; y++; } while (mo < 1) { mo += 12; y--; } return `${y}-${pad(mo)}`; };
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const mName = m => `${MONTHS[+m.slice(5) - 1]} ${m.slice(0, 4)}`;
const mShort = m => MONTHS[+m.slice(5) - 1].slice(0, 3) + '/' + m.slice(2, 4);
const fDate = d => d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '';
const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtRaw = c => BRL.format((c || 0) / 100).replace(/ /g, ' ');
const pct = (a, b) => b > 0 ? Math.round(a / b * 100) : 0;
function parseMoney(s) {
  s = String(s || '').replace(/[^\d,.-]/g, '').trim(); if (!s) return NaN;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if ((s.match(/\./g) || []).length > 1 || /\.\d{3}$/.test(s)) s = s.replace(/\./g, '');
  const v = Math.round(parseFloat(s) * 100); return isFinite(v) ? v : NaN;
}
const toInput = c => c ? (c / 100).toFixed(2).replace('.', ',') : '';
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(new Date(d + 'T12:00')) && +d.slice(0, 4) >= 2000 && +d.slice(0, 4) <= 2100;

/* ---------- planejamento inicial (da planilha e do documento) ---------- */
const CAT_COLORS = ['#c94f72', '#e8a0b4', '#9b6b8a', '#f0b78f', '#7d9c93', '#b58fc9', '#d9796b', '#8aa7c7', '#c9a66b', '#a06070', '#b9a8ad', '#e3c3cb'];
function defaultCfg() {
  const cin = ['Salário', 'Freelancer', 'Cliente', 'Comissão', 'Família', 'Presente', 'Venda', 'Outros'];
  const ids_in = ['sal', 'free', 'cli', 'com', 'fam', 'pres', 'vend', 'outi'];
  const cout = ['Alimentação', 'Transporte', 'Lazer', 'Saúde', 'Beleza e autocuidado', 'Compras', 'Assinaturas', 'Contas da casa', 'Educação', 'Trabalho', 'Outros'];
  const ids_out = ['ali', 'tra', 'laz', 'sau', 'bel', 'cmp', 'ass', 'cas', 'edu', 'trb', 'outo'];
  const base = {
    kind: 'cfg', v: VERSION, name: '', onboarded: false, hide: false,
    initialBalance: 0, initialDate: today(), plannedIncome: 0,
    catsIn: cin.map((n, i) => ({ id: ids_in[i], name: n, color: CAT_COLORS[i] })),
    catsOut: cout.map((n, i) => ({ id: ids_out[i], name: n, color: CAT_COLORS[i] })),
    accounts: [{ id: 'conta', name: 'Conta principal' }],
    cards: [], envelopes: {}, envelopeNotes: {}, extraBudget: {}, recurring: [], goals: [],
  };
  // Planejamento pessoal: só existe no arquivo seed.js do Artifact da dona. A PWA pública vem em branco.
  const seed = window.DINDIE_SEED;
  if (seed && typeof seed === 'object') { const x = structuredClone(seed); delete x.name; Object.assign(base, x); }
  return base;
}

/* ---------- armazenamento ---------- */
const S = { cfg: null, tx: new Map(), mode: '', ready: false, err: '' };
const Store = {
  impl: null,
  async init(onChange) {
    const hasClaude = typeof window.claude === 'object' && window.claude && typeof window.claude.use === 'function';
    if (hasClaude) {
      try {
        const [db, user] = await Promise.all([window.claude.use('db'), window.claude.use('user')]);
        const id = db && user ? await user.id() : null;
        if (db && id) { this.impl = dbImpl(db, id); S.mode = 'claude'; return this.impl.start(onChange); }
        S.err = 'Não consegui acessar o armazenamento pessoal do Claude nesta visualização. Verifique se você está logada e abra o Dindie pelo link dele.';
        S.mode = 'none'; onChange(true); return;
      } catch (e) { S.err = 'Erro ao abrir o armazenamento: ' + (e && e.message || e); S.mode = 'none'; onChange(true); return; }
    }
    this.impl = idbImpl(); S.mode = 'local'; return this.impl.start(onChange);
  },
  put(key, obj) { return this.impl.put(key, obj); },
  del(key) { return this.impl.del(key); },
};
function dbImpl(db, id) {
  const col = db.collection('data/users/' + id);
  const queues = new Map();
  const serial = (key, fn) => { const p = (queues.get(key) || Promise.resolve()).catch(() => {}).then(fn); queues.set(key, p); return p; };
  const safe = async fn => { try { return await fn(); } catch (e) { if (e && e.code === 'unavailable') { await new Promise(r => setTimeout(r, 600 + Math.random() * 800)); return fn(); } throw e; } };
  return {
    start(onChange) {
      let timer = setTimeout(() => { if (!S.ready) { S.err = 'Seu armazenamento ainda não respondeu. Confira sua internet; seus dados não foram alterados.'; onChange(true); } }, 10000);
      col.onSnapshot(snap => {
        S.tx.clear(); let cfg = null;
        for (const d of snap.docs) { const o = d.data(); if (!o) continue; if (d.id === 'cfg') cfg = o; else if (d.id.startsWith('t_')) S.tx.set(d.id.slice(2), o); }
        if (!snap.metadata.fromCache) { clearTimeout(timer); S.err = ''; }
        if (cfg) S.cfg = structuredClone(cfg);
        else if (!snap.metadata.fromCache && !S.cfg) { S.cfg = defaultCfg(); serial('cfg', () => safe(() => col.doc('cfg').set(S.cfg))).catch(e => toast('Não consegui salvar: ' + e.message)); }
        if (S.cfg) S.ready = true;
        onChange(snap.metadata.fromCache);
      }, e => { clearTimeout(timer); S.err = e.code === 'revoked' ? 'O acesso ao armazenamento foi interrompido. Recarregue o Dindie.' : 'Erro no armazenamento (' + e.code + ').'; onChange(true); });
    },
    put: (key, obj) => serial(key, () => safe(() => col.doc(key).set(obj))),
    del: key => serial(key, () => safe(() => col.doc(key).delete())),
  };
}
function idbImpl() {
  let dbp;
  const open = () => dbp || (dbp = new Promise((res, rej) => { const r = indexedDB.open('dindie', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }));
  const tx = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => { const t = db.transaction('kv', mode); const st = t.objectStore('kv'); const out = fn(st); t.oncomplete = () => res(out && out.result); t.onerror = () => rej(t.error); }); };
  let cb;
  return {
    async start(onChange) {
      cb = onChange;
      try {
        const keys = await tx('readonly', st => st.getAllKeys()); const vals = await tx('readonly', st => st.getAll());
        keys.forEach((k, i) => { if (k === 'cfg') S.cfg = vals[i]; else if (String(k).startsWith('t_')) S.tx.set(String(k).slice(2), vals[i]); });
        if (!S.cfg) { S.cfg = defaultCfg(); await this.put('cfg', S.cfg); }
        try { if (navigator.storage && navigator.storage.persist) S.persisted = await navigator.storage.persist(); } catch {}
        S.ready = true; onChange(false);
      } catch (e) { S.err = 'Este navegador não permitiu salvar dados (' + (e && e.message || e) + ').'; onChange(true); }
    },
    async put(key, obj) { await tx('readwrite', st => st.put(structuredClone(obj), key)); if (key === 'cfg') S.cfg = structuredClone(obj); else S.tx.set(key.slice(2), structuredClone(obj)); cb && cb(false); },
    async del(key) { await tx('readwrite', st => st.delete(key)); if (key.startsWith('t_')) S.tx.delete(key.slice(2)); cb && cb(false); },
  };
}
async function saveCfg() { S.cfg.updated = Date.now(); try { await Store.put('cfg', structuredClone(S.cfg)); } catch (e) { toast('Não consegui salvar: ' + (e.message || e.code)); throw e; } }
async function saveTx(t) { t.updated = Date.now(); if (!t.created) t.created = t.updated; S.tx.set(t.id, t); render(); try { await Store.put('t_' + t.id, t); } catch (e) { toast('Não consegui salvar: ' + (e.message || e.code)); throw e; } }
async function delTx(id) { const old = S.tx.get(id); S.tx.delete(id); render(); try { await Store.del('t_' + id); } catch (e) { toast('Não consegui excluir: ' + (e.message || e.code)); throw e; } return old; }

/* ---------- cálculos ---------- */
const txs = () => [...S.tx.values()];
const catOut = id => S.cfg.catsOut.find(c => c.id === id) || { id, name: 'Sem categoria', color: '#b9a8ad' };
const catIn = id => S.cfg.catsIn.find(c => c.id === id) || { id, name: 'Sem categoria', color: '#b9a8ad' };
const goalOf = id => S.cfg.goals.find(g => g.id === id);
const cardOf = id => S.cfg.cards.find(c => c.id === id);
const isReceived = t => t.kind === 'in' && t.status !== 'previsto';
/* saldo em conta = inicial + recebido − gastos pagos (não crédito) − aportes + retiradas − pagamentos de fatura. Compras no crédito só saem quando a fatura é paga. */
function cashDelta(t) {
  if (isReceived(t)) return t.amount;
  if (t.kind === 'out') return t.method === 'credito' ? 0 : -t.amount;
  if (t.kind === 'goal') return t.dir === 'out' ? t.amount : -t.amount;
  if (t.kind === 'cardpay') return -t.amount;
  return 0; // transferência entre contas próprias e previsões não mexem no saldo
}
function balanceAt(endDate) { let b = S.cfg.initialBalance; for (const t of txs()) if (!endDate || t.date <= endDate) b += cashDelta(t); return b; }
function cardUsed(cardId) { let u = 0; for (const t of txs()) { if (t.kind === 'out' && t.method === 'credito' && (t.cardId || S.cfg.cards[0]?.id) === cardId) u += t.amount; if (t.kind === 'cardpay' && t.cardId === cardId) u -= t.amount; } return Math.max(0, u); }
const totalCardOpen = () => S.cfg.cards.reduce((s, c) => s + cardUsed(c.id), 0);
function goalSaved(g, endDate) { let v = g.initialSaved || 0; for (const t of txs()) if (t.kind === 'goal' && t.goalId === g.id && (!endDate || t.date <= endDate)) v += t.dir === 'out' ? -t.amount : t.amount; return v; }
const inMonth = (t, m) => t.date && t.date.slice(0, 7) === m;
function monthStats(m) {
  let rec = 0, spent = 0, goalNet = 0, expected = 0; const byCat = {}, bySrc = {}, byInCat = {}, byType = { fixa: 0, variavel: 0, extra: 0 };
  for (const t of txs()) {
    if (!inMonth(t, m)) continue;
    if (t.kind === 'in') {
      if (t.status === 'previsto') { expected += t.amount; continue; }
      rec += t.amount; const src = (t.source || catIn(t.cat).name).trim(); bySrc[src] = (bySrc[src] || 0) + t.amount; byInCat[t.cat] = (byInCat[t.cat] || 0) + t.amount; byType[t.itype || 'variavel'] += t.amount;
    } else if (t.kind === 'out') { spent += t.amount; byCat[t.cat] = (byCat[t.cat] || 0) + t.amount; }
    else if (t.kind === 'goal') goalNet += t.dir === 'out' ? -t.amount : t.amount;
  }
  return { rec, spent, goalNet, expected, byCat, bySrc, byInCat, byType };
}
const activeRec = (r, m) => (!r.start || m >= r.start) && (!r.end || m <= r.end) && (r.freq !== 'anual' || +m.slice(5) === +(r.month || r.start.slice(5)));
const recOfMonth = m => S.cfg.recurring.filter(r => activeRec(r, m));
const recPaid = (r, m) => txs().find(t => t.kind === 'out' && t.recId === r.id && t.recMonth === m);
function budgetFor(cat, m) { return (S.cfg.envelopes[cat] || 0) + (S.cfg.extraBudget[cat] || 0) + recOfMonth(m).filter(r => r.cat === cat).reduce((s, r) => s + r.amount, 0); }
function budgetCats(m) { const set = new Set([...Object.keys(S.cfg.envelopes), ...Object.keys(S.cfg.extraBudget), ...recOfMonth(m).map(r => r.cat)]); return [...set].filter(c => budgetFor(c, m) > 0); }
const budgetTotal = m => budgetCats(m).reduce((s, c) => s + budgetFor(c, m), 0);
const planRuleAmt = (g, m) => (g.plan || []).filter(p => (!p.from || m >= p.from) && (!p.to || m <= p.to)).reduce((s, p) => s + p.amount, 0);
/* plano projetado (como a aba Plano da planilha): aporte do mês limitado ao que falta da meta no plano */
function goalSchedule(g, upto = '2027-12') {
  const start = (g.plan || []).reduce((a, p) => p.from && (!a || p.from < a) ? p.from : a, '') || curYM();
  const out = {}; let acc = g.initialSaved || 0;
  for (let m = start; m <= upto; m = addM(m, 1)) { const a = Math.max(0, Math.min(planRuleAmt(g, m), g.target - acc)); acc += a; out[m] = { amount: a, acc }; }
  return out;
}
const plannedGoalMonth = (g, m) => (goalSchedule(g, m)[m] || { amount: 0 }).amount;
function planFinishMonth(g) { const s = goalSchedule(g, '2035-12'); for (const m in s) if (s[m].acc >= g.target) return m; return ''; }
function nextDue(r, m) { if (!r.dueDay) return ''; const last = new Date(+m.slice(0, 4), +m.slice(5), 0).getDate(); return `${m}-${pad(Math.min(r.dueDay, last))}`; }

/* ---------- formatação respeitando "ocultar valores" ---------- */
const money = (c, cls = '') => `<span class="money ${cls}">${S.cfg.hide ? 'R$ •••' : esc(fmtRaw(c))}</span>`;
const fmt = c => S.cfg.hide ? 'R$ •••' : fmtRaw(c);
const ini = s => esc((s || '?').trim().slice(0, 2));

/* ---------- estado de tela ---------- */
const UI = { month: curYM(), route: 'inicio', sub: { saidas: 'gastos' }, filt: { cat: '', method: '', from: '', to: '', custom: false } };
const route = () => { const h = (location.hash || '#inicio').slice(1); return ['inicio', 'entradas', 'saidas', 'metas', 'perfil', 'cartao', 'orcamento', 'analises', 'fixas'].includes(h) ? h : 'inicio'; };
const METHODS_OUT = [['pix', 'Pix'], ['debito', 'Débito'], ['credito', 'Crédito'], ['dinheiro', 'Dinheiro'], ['transferencia', 'Transferência'], ['outro', 'Outro']];
const METHODS_IN = [['pix', 'Pix'], ['dinheiro', 'Dinheiro'], ['transferencia', 'Transferência'], ['outro', 'Outro']];
const ITYPES = [['fixa', 'Renda fixa'], ['variavel', 'Renda variável'], ['extra', 'Entrada extra']];
const mLabel = (list, v) => (list.find(x => x[0] === v) || [, '—'])[1];

function monthBar() { return `<div class="monthbar"><button data-act="mprev" aria-label="Mês anterior">‹</button><b>${mName(UI.month)}</b><button data-act="mnext" aria-label="Próximo mês">›</button></div>`; }
function emptyBox(t, s) { return `<div class="empty"><div class="em">♡</div><b>${t}</b><br><small>${s}</small></div>`; }
function rowsBars(entries, total, colorOf, nameOf) {
  if (!entries.length) return '';
  const seg = entries.map(([k, v]) => `<i style="flex:${v};background:${colorOf(k)}" title="${esc(nameOf(k))}"></i>`).join('');
  return `<div class="stack-bar" role="img" aria-label="Distribuição">${seg}</div><ul class="list">` + entries.map(([k, v]) => `<li class="row" style="padding:7px 0"><span><i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${colorOf(k)};margin-right:8px"></i>${esc(nameOf(k))}</span><span>${money(v)} <small class="mut">${pct(v, total)}%</small></span></li>`).join('') + '</ul>';
}
function txItem(t) {
  let name, sub, amt, color, cls = '';
  if (t.kind === 'in') { const c = catIn(t.cat); name = t.source || c.name; sub = c.name + (t.status === 'previsto' ? ' · previsto' : '') + ' · ' + fDate(t.date); amt = '+ ' + fmt(t.amount); color = c.color; cls = t.status === 'previsto' ? 'mut' : 'pos'; }
  else if (t.kind === 'out') { const c = catOut(t.cat); name = t.desc || c.name; sub = c.name + ' · ' + mLabel(METHODS_OUT, t.method) + (t.recId ? ' · fixa' : '') + ' · ' + fDate(t.date); amt = '− ' + fmt(t.amount); color = c.color; }
  else if (t.kind === 'goal') { const g = goalOf(t.goalId); name = (t.dir === 'out' ? 'Retirei de ' : 'Guardei em ') + (g ? g.name : 'meta'); sub = 'Meta · ' + fDate(t.date); amt = (t.dir === 'out' ? '+ ' : '→ ') + fmt(t.amount); color = '#9b6b8a'; }
  else if (t.kind === 'cardpay') { const c = cardOf(t.cardId); name = 'Pagamento da fatura'; sub = (c ? c.name : 'Cartão') + ' · ' + fDate(t.date); amt = '− ' + fmt(t.amount); color = '#b9a8ad'; }
  else { name = 'Transferência entre contas'; sub = fDate(t.date); amt = fmt(t.amount); color = '#b9a8ad'; }
  return `<li class="item" data-edit="${esc(t.id)}"><span class="dot" style="background:${color}">${ini(name)}</span><span class="t"><b>${esc(name)}</b><small>${esc(sub)}</small></span><span class="a money ${cls}">${esc(amt)}</span></li>`;
}
const sortTx = a => a.sort((x, y) => (y.date || '').localeCompare(x.date || '') || (y.created || 0) - (x.created || 0));

/* ---------- mensagem do Dindie ---------- */
function dindieMessage() {
  const m = UI.month, st = monthStats(m), n = txs().filter(t => inMonth(t, m)).length, d = new Date().getDate();
  if (!txs().length) return 'Página em branco. Comece pelo que aconteceu hoje, mesmo que seja um café. O resto se organiza com o tempo.';
  if (st.spent > 0 && budgetTotal(m) > 0 && st.spent / budgetTotal(m) > 1) return 'Este mês passou do planejado. Tudo bem: olhe com carinho para onde foi e ajuste o próximo, sem culpa.';
  if (st.goalNet > 0) return `Você já separou ${fmt(st.goalNet)} para os seus planos neste mês. Cada aporte é uma promessa cumprida com você mesma.`;
  if (n >= 10) return `${n} registros neste mês. Seu diário está ficando com a sua cara.`;
  if (d >= 25) return 'Fim de mês chegando. Um bom momento para conferir as contas fixas e ver o que ainda falta pagar.';
  if (d <= 5) return 'Mês novo, páginas novas. Que tal registrar o primeiro recebimento e separar o das metas logo cedo?';
  return 'Anotar é o primeiro passo para escolher. Obrigada por passar aqui hoje.';
}

/* ---------- telas ---------- */
function vInicio() {
  const m = UI.month, st = monthStats(m), bal = balanceAt(), open = totalCardOpen(), bt = budgetTotal(m), bp = pct(st.spent, bt);
  const upcoming = recOfMonth(m).map(r => ({ r, paid: recPaid(r, m), due: nextDue(r, m) })).filter(x => !x.paid).sort((a, b) => (a.due || '9').localeCompare(b.due || '9')).slice(0, 5);
  const expected = txs().filter(t => t.kind === 'in' && t.status === 'previsto').sort((a, b) => a.date.localeCompare(b.date)).slice(0, 3);
  const outE = Object.entries(st.byCat).sort((a, b) => b[1] - a[1]); const inE = Object.entries(st.bySrc).sort((a, b) => b[1] - a[1]);
  const hr = new Date().getHours(), hi = hr < 5 ? 'Boa noite' : hr < 12 ? 'Bom dia' : hr < 18 ? 'Boa tarde' : 'Boa noite';
  let h = `<div class="top"><div class="brand"><small>Dindie ♡ · your money diary</small><h1>${hi}, ${esc(S.cfg.name || 'você')} <span class="heart">♡</span></h1></div><button class="iconbtn" data-act="hide" aria-label="${S.cfg.hide ? 'Mostrar valores' : 'Ocultar valores'}">${S.cfg.hide ? '<svg viewBox="0 0 24 24"><path d="M3 3l18 18"/><path d="M10.6 6.1A9.8 9.8 0 0 1 12 6c5 0 9 6 9 6a15 15 0 0 1-3 3.4M6.2 7.6C4.2 9.1 3 12 3 12s4 6 9 6a8.6 8.6 0 0 0 3.4-.7"/></svg>' : '<svg viewBox="0 0 24 24"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>'}</button></div>`;
  if (!S.cfg.onboarded) h += `<div class="card"><h2>Boas-vindas ao seu diário ♡</h2><p class="mut" style="margin-top:0">Para o saldo ficar certo, me conte quanto você tem hoje${S.cfg.goals.length ? ' e quanto já guardou em cada meta' : ''}. ${S.cfg.recurring.length ? 'Seu planejamento já está aqui.' : 'Depois você pode cadastrar suas contas fixas, seu orçamento e suas metas.'}</p><button class="btn pri wide" data-act="onboard">Começar</button></div>`;
  h += `<section class="card hero"><div class="lbl">Saldo disponível</div><div class="big num">${money(bal)}</div>`;
  h += open > 0 ? `<div class="lbl">Fatura do cartão em aberto: ${money(open)} · depois de pagar: ${money(bal - open)}</div>` : `<div class="lbl">Só dinheiro recebido menos o que já saiu. Nada previsto entra aqui.</div>`;
  h += `<div class="grid2" style="margin-top:14px"><div class="stat"><div class="lbl">Recebido no mês</div><div class="v pos">${money(st.rec)}</div></div><div class="stat"><div class="lbl">Gasto no mês</div><div class="v">${money(st.spent)}</div></div><div class="stat"><div class="lbl">Para as metas</div><div class="v">${money(st.goalNet)}</div></div><div class="stat"><div class="lbl">Orçamento usado</div><div class="v">${bt ? bp + '%' : '—'}</div></div></div></section>`;
  h += `<div class="actions"><button class="qa" data-act="new-in"><span>+</span>Recebi dinheiro</button><button class="qa" data-act="new-out"><span>−</span>Registrar gasto</button><button class="qa" data-act="new-goal"><span>♡</span>Guardei dinheiro</button></div>`;
  h += monthBar();
  h += `<section class="card"><div class="row"><h2>Orçamento do mês</h2><a class="link" href="#orcamento">Ver tudo</a></div>`;
  h += bt ? `<div class="row lbl"><span>${money(st.spent)} de ${money(bt)}</span><span>${bp}%</span></div><div class="bar ${bp > 100 ? 'bad' : bp >= 85 ? 'warn' : 'ok'}"><i style="width:${Math.min(100, bp)}%"></i></div>` : '<p class="mut">Nenhum orçamento para este mês.</p>';
  h += planBlock(m) + `</section>`;
  h += `<section class="card"><h2>Para onde foi</h2>${outE.length ? rowsBars(outE, st.spent, k => catOut(k).color, k => catOut(k).name) : emptyBox('Nenhum gasto neste mês', 'Quando você registrar um gasto, ele aparece aqui por categoria.')}</section>`;
  h += `<section class="card"><h2>De onde veio</h2>${inE.length ? rowsBars(inE, st.rec, (k => CAT_COLORS[inE.findIndex(e => e[0] === k) % CAT_COLORS.length]), k => k) : emptyBox('Nenhum recebimento neste mês', 'Salário, freela, presente: tudo o que entrar aparece aqui por fonte.')}</section>`;
  h += `<section class="card"><div class="row"><h2>Próximos compromissos</h2><a class="link" href="#fixas">Contas fixas</a></div>`;
  h += upcoming.length ? '<ul class="list">' + upcoming.map(x => `<li class="item" data-act="pay-rec" data-id="${esc(x.r.id)}"><span class="dot" style="background:${catOut(x.r.cat).color}">${ini(x.r.name)}</span><span class="t"><b>${esc(x.r.name)}</b><small>${x.due ? 'vence ' + fDate(x.due) : 'sem dia definido'}${x.r.method === 'credito' ? ' · no cartão' : ''}${x.r.estimate ? ' · estimativa' : ''}</small></span><span class="a money">${fmt(x.r.amount)}</span></li>`).join('') + '</ul>' : '<p class="mut">Tudo pago neste mês ♡</p>';
  if (expected.length) h += `<h3 style="margin-top:12px">Recebimentos previstos</h3><ul class="list">${expected.map(txItem).join('')}</ul><p class="lbl">Previstos não entram no saldo até você marcar como recebidos.</p>`;
  h += `</section><section class="card"><div class="row"><h2>Minhas metas</h2><a class="link" href="#metas">Ver metas</a></div>${S.cfg.goals.length ? S.cfg.goals.map(goalMini).join('') : '<p class="mut">Nenhuma meta ainda. <a class="link" href="#metas">Criar a primeira</a></p>'}</section>`;
  h += `<section class="card"><div class="lbl">Mensagem do Dindie</div><p class="msg">${esc(dindieMessage())}</p><a class="link" href="#analises">O que o Dindie percebeu ♡</a></section>`;
  return h;
}
function planBlock(m) {
  const inc = S.cfg.plannedIncome, exp = budgetTotal(m), sav = S.cfg.goals.reduce((s, g) => s + plannedGoalMonth(g, m), 0), mar = inc - exp - sav;
  return `<details style="margin-top:10px"><summary>Planejado para ${mName(m)}</summary><table class="t"><tr><td>Renda planejada</td><td>${money(inc)}</td></tr><tr><td>Despesas planejadas</td><td>− ${money(exp)}</td></tr><tr><td>Aportes planejados</td><td>− ${money(sav)}</td></tr><tr><td><b>Margem planejada</b></td><td><b>${money(mar, mar < 0 ? 'neg' : '')}</b></td></tr></table><p class="lbl">Isto é plano, não dinheiro real. O saldo usa só o que você registrou.</p></details>`;
}
function goalMini(g) { const s = goalSaved(g), p = pct(s, g.target); return `<div style="padding:8px 0"><div class="row"><b>${esc(g.name)}</b><small class="mut">${p}%</small></div><div class="bar"><i style="width:${Math.min(100, p)}%"></i></div><div class="row lbl"><span>${money(s)}</span><span>de ${money(g.target)}</span></div></div>`; }

function vEntradas() {
  const m = UI.month, st = monthStats(m), prev = monthStats(addM(m, -1));
  const list = sortTx(txs().filter(t => t.kind === 'in' && inMonth(t, m)));
  const inE = Object.entries(st.bySrc).sort((a, b) => b[1] - a[1]); const catE = Object.entries(st.byInCat).sort((a, b) => b[1] - a[1]);
  let h = `<div class="top"><h1>Meu dinheiro chegando</h1></div><button class="btn pri wide" data-act="new-in" style="margin-bottom:14px">+ Recebi dinheiro</button>${monthBar()}`;
  h += `<section class="card hero"><div class="lbl">Recebido em ${mName(m)}</div><div class="big num">${money(st.rec)}</div><div class="lbl">${prev.rec ? (st.rec >= prev.rec ? 'Mais' : 'Menos') + ' que o mês anterior (' + fmt(prev.rec) + ')' : 'Sem recebimentos no mês anterior para comparar'}</div>${st.expected ? `<div class="lbl" style="margin-top:6px">Previsto, ainda não recebido: ${money(st.expected)}</div>` : ''}<div class="grid2" style="margin-top:12px">${ITYPES.map(([k, l]) => `<div class="stat"><div class="lbl">${l}</div><div class="v">${money(st.byType[k])}</div></div>`).join('')}</div></section>`;
  h += `<section class="card"><h2>Por fonte</h2>${inE.length ? rowsBars(inE, st.rec, k => CAT_COLORS[inE.findIndex(e => e[0] === k) % CAT_COLORS.length], k => k) : emptyBox('Ainda sem recebimentos', 'Toque em “Recebi dinheiro” para registrar o primeiro.')}</section>`;
  if (catE.length) h += `<section class="card"><h2>Por categoria</h2>${rowsBars(catE, st.rec, k => catIn(k).color, k => catIn(k).name)}</section>`;
  h += `<section class="card"><h2>Últimos meses</h2>${monthsChart(m, 'in')}</section>`;
  h += `<section class="card"><h2>Histórico do mês</h2>${list.length ? '<ul class="list">' + list.map(txItem).join('') + '</ul>' : '<p class="mut">Nada registrado neste mês.</p>'}</section>`;
  return h;
}
function monthsChart(m, mode) {
  const ms = []; for (let i = 5; i >= 0; i--) ms.push(addM(m, -i));
  const data = ms.map(x => monthStats(x)); const vals = data.map(d => mode === 'in' ? [d.rec] : [d.rec, d.spent]);
  const max = Math.max(1, ...vals.flat()); if (vals.flat().every(v => !v)) return '<p class="mut">Os gráficos aparecem quando houver registros.</p>';
  return `<div class="cols">${vals.map(v => `<div class="c">${v.map((x, i) => `<i class="${i ? 'o' : ''}" style="height:${x / max * 100}%" title="${fmt(x)}"></i>`).join('')}</div>`).join('')}</div><div class="collbl">${ms.map(x => `<span>${mShort(x)}</span>`).join('')}</div>` + (mode === 'io' ? '<div class="legend"><span><i style="background:var(--rose)"></i>Entradas</span><span><i style="background:var(--pastel)"></i>Saídas</span></div>' : '');
}

function vSaidas() {
  const sub = UI.sub.saidas;
  let h = `<div class="top"><h1>Meus gastos</h1></div><button class="btn pri wide" data-act="new-out" style="margin-bottom:14px">+ Registrar gasto</button>`;
  h += `<div class="tabs">${[['gastos', 'Gastos'], ['fixas', 'Contas fixas'], ['cartao', 'Cartão'], ['orcamento', 'Orçamento']].map(([k, l]) => `<button class="chip" data-sub="${k}" aria-pressed="${sub === k}">${l}</button>`).join('')}</div>`;
  if (sub === 'fixas') return h + vFixas();
  if (sub === 'cartao') return h + vCartao();
  if (sub === 'orcamento') return h + vOrcamento();
  const f = UI.filt, m = UI.month;
  let list = txs().filter(t => t.kind === 'out' && (f.custom ? (!f.from || t.date >= f.from) && (!f.to || t.date <= f.to) : inMonth(t, m)) && (!f.cat || t.cat === f.cat) && (!f.method || t.method === f.method));
  sortTx(list); const tot = list.reduce((s, t) => s + t.amount, 0), fix = list.filter(t => t.recId).reduce((s, t) => s + t.amount, 0);
  h += f.custom ? `<div class="grid2" style="margin-bottom:10px"><label class="f"><span>De</span><input class="inp" type="date" id="ff" value="${esc(f.from)}"></label><label class="f"><span>Até</span><input class="inp" type="date" id="ft" value="${esc(f.to)}"></label></div>` : monthBar();
  h += `<div class="grid2" style="margin-bottom:14px"><select class="inp" id="fc" aria-label="Categoria"><option value="">Todas as categorias</option>${S.cfg.catsOut.map(c => `<option value="${esc(c.id)}" ${f.cat === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select><select class="inp" id="fm" aria-label="Forma de pagamento"><option value="">Todas as formas</option>${METHODS_OUT.map(([k, l]) => `<option value="${k}" ${f.method === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>`;
  h += `<button class="link" data-act="toggle-period">${f.custom ? 'Voltar para mês' : 'Escolher período'}</button>`;
  h += `<section class="card hero"><div class="lbl">Total ${f.custom ? 'no período' : 'em ' + mName(m)}${f.cat || f.method ? ' (filtrado)' : ''}</div><div class="big num">${money(tot)}</div><div class="grid2"><div class="stat"><div class="lbl">Fixas</div><div class="v">${money(fix)}</div></div><div class="stat"><div class="lbl">Variáveis</div><div class="v">${money(tot - fix)}</div></div></div></section>`;
  h += `<section class="card"><h2>Histórico</h2>${list.length ? '<ul class="list">' + list.map(txItem).join('') + '</ul>' : emptyBox('Nenhum gasto aqui', f.cat || f.method ? 'Tente outro filtro.' : 'Registre um gasto para começar o histórico.')}</section>`;
  return h;
}
function vFixas() {
  const m = UI.month, rs = recOfMonth(m);
  const tot = rs.reduce((s, r) => s + r.amount, 0), paid = rs.filter(r => recPaid(r, m));
  let h = monthBar() + `<section class="card"><div class="row"><h2>Contas fixas</h2><button class="link" data-act="new-rec">+ Nova</button></div><p class="lbl" style="margin-top:0">Aparecem como compromissos previstos. Só saem do saldo quando você marca como paga.</p><div class="row lbl"><span>${paid.length} de ${rs.length} pagas</span><span>${money(tot)} previsto</span></div>`;
  h += rs.length ? '<ul class="list">' + rs.map(r => { const p = recPaid(r, m), due = nextDue(r, m); return `<li class="item"><span class="dot" style="background:${catOut(r.cat).color}" data-act="edit-rec" data-id="${esc(r.id)}">${ini(r.name)}</span><span class="t" data-act="edit-rec" data-id="${esc(r.id)}"><b>${esc(r.name)}</b><small>${esc(catOut(r.cat).name)} · ${due ? 'dia ' + r.dueDay : 'sem dia'}${r.estimate ? ' · estimativa' : ''}</small></span>${p ? `<span class="a"><span class="money">${fmt(p.amount)}</span><br><span class="pill ok" data-edit="${esc(p.id)}">paga ✓</span></span>` : `<span class="a"><span class="money">${fmt(r.amount)}</span><br><button class="chip" style="min-height:34px;padding:4px 12px" data-act="pay-rec" data-id="${esc(r.id)}">Paguei</button></span>`}</li>`; }).join('') + '</ul>' : '<p class="mut">Nenhuma conta fixa neste mês.</p>';
  const inactive = S.cfg.recurring.filter(r => !activeRec(r, m));
  if (inactive.length) h += `<p class="lbl">Fora deste mês: ${inactive.map(r => `<button class="link" data-act="edit-rec" data-id="${esc(r.id)}">${esc(r.name)}</button>`).join(', ')}</p>`;
  return h + '</section>';
}
function vCartao() {
  let h = S.cfg.cards.length ? '' : `<section class="card">${emptyBox('Nenhum cartão cadastrado', 'Adicione um cartão para acompanhar limite e fatura.')}</section>`;
  for (const c of S.cfg.cards) {
    const used = cardUsed(c.id), avail = c.limit - used, p = pct(used, c.limit);
    const subs = recOfMonth(UI.month).filter(r => r.method === 'credito' && (r.cardId || S.cfg.cards[0].id) === c.id && !recPaid(r, UI.month)).reduce((s, r) => s + r.amount, 0);
    const purchases = sortTx(txs().filter(t => (t.kind === 'out' && t.method === 'credito' && (t.cardId || S.cfg.cards[0].id) === c.id) || (t.kind === 'cardpay' && t.cardId === c.id))).slice(0, 30);
    h += `<section class="card hero"><div class="row"><h2 style="margin:0">${esc(c.name)}</h2><button class="link" data-act="edit-card" data-id="${esc(c.id)}">Editar</button></div><div class="lbl" style="margin-top:8px">Limite disponível</div><div class="big num">${money(avail, avail < 0 ? 'neg' : '')}</div><div class="bar ${p > 100 ? 'bad' : p >= 80 ? 'warn' : 'ok'}"><i style="width:${Math.min(100, p)}%"></i></div><div class="grid2" style="margin-top:12px"><div class="stat"><div class="lbl">Limite total</div><div class="v">${money(c.limit)}</div></div><div class="stat"><div class="lbl">Fatura em aberto</div><div class="v">${money(used)}</div></div><div class="stat"><div class="lbl">Fecha / vence</div><div class="v">dia ${c.closeDay || '—'} / ${c.dueDay || '—'}</div></div><div class="stat"><div class="lbl">Assinaturas a lançar</div><div class="v">${money(subs)}</div></div></div>${used + subs > c.limit ? `<p class="lbl" style="color:var(--bad)">Com as assinaturas previstas deste mês, o cartão passaria do limite em ${fmt(used + subs - c.limit)}.</p>` : ''}<button class="btn pri wide" style="margin-top:12px" data-act="cardpay" data-id="${esc(c.id)}" ${used ? '' : 'disabled'}>Paguei a fatura</button></section>`;
    h += `<section class="card"><h2>Compras e pagamentos</h2>${purchases.length ? '<ul class="list">' + purchases.map(txItem).join('') + '</ul>' : emptyBox('Nenhuma compra no cartão', 'Registre um gasto com forma “Crédito” e ele aparece aqui.')}</section>`;
  }
  h += `<div class="note"><b>Como funciona:</b> a compra no crédito conta como gasto no dia em que você compra (entra no orçamento e nos gráficos) e ocupa o limite. Ela só sai do saldo quando você registra o pagamento da fatura, que libera o limite e não conta como gasto de novo. Assim nada é contado duas vezes. Compras parceladas: registre cada parcela no mês dela.</div><button class="btn ghost wide" style="margin-top:12px" data-act="new-card">+ Adicionar cartão</button>`;
  return h;
}
function vOrcamento() {
  const m = UI.month, st = monthStats(m), cats = budgetCats(m), tot = budgetTotal(m);
  const extraCats = Object.keys(st.byCat).filter(c => !cats.includes(c));
  let h = monthBar() + `<section class="card hero"><div class="lbl">Orçamento de ${mName(m)}</div><div class="big num">${money(tot - st.spent, tot - st.spent < 0 ? 'neg' : '')}</div><div class="lbl">disponível · gasto ${fmt(st.spent)} de ${fmt(tot)} (${pct(st.spent, tot)}%)</div></section><section class="card"><div class="row"><h2>Por categoria</h2><button class="link" data-act="edit-budget">Editar limites</button></div>`;
  h += cats.map(c => { const b = budgetFor(c, m), s = st.byCat[c] || 0, p = pct(s, b), state = p > 100 ? 'bad' : p >= 80 ? 'warn' : 'ok'; return `<div style="padding:10px 0;border-bottom:1px solid var(--line)"><div class="row"><b>${esc(catOut(c).name)}</b><span class="pill ${state}">${state === 'bad' ? 'Ultrapassado' : state === 'warn' ? 'Perto do limite' : 'Dentro'}</span></div><div class="bar ${state}" style="margin:6px 0"><i style="width:${Math.min(100, p)}%"></i></div><div class="row lbl"><span>Gasto ${money(s)} de ${money(b)}</span><span>Resta ${money(b - s, b - s < 0 ? 'neg' : '')}</span></div></div>`; }).join('');
  if (extraCats.length) h += `<p class="lbl" style="margin-top:10px">Sem limite definido: ${extraCats.map(c => esc(catOut(c).name) + ' ' + fmt(st.byCat[c])).join(' · ')}</p>`;
  h += `<p class="lbl">O orçamento de cada categoria soma as contas fixas dela com o valor livre que você definir (ex.: Alimentação, Uber, Lazer).</p>` + planBlock(m);
  return h + '</section>';
}

function vMetas() {
  let h = `<div class="top"><h1>Minhas metas</h1><button class="iconbtn" data-act="new-goalitem" aria-label="Nova meta"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button></div><button class="btn pri wide" data-act="new-goal" style="margin-bottom:14px">♡ Guardei dinheiro</button>`;
  const total = S.cfg.goals.reduce((s, g) => s + goalSaved(g), 0);
  h += `<section class="card hero"><div class="lbl">Guardado nas metas</div><div class="big num">${money(total)}</div><div class="lbl">Guardar não é gasto: esse dinheiro sai do saldo disponível e fica separado aqui.</div></section>`;
  if (!S.cfg.goals.length) h += `<section class="card">${emptyBox('Nenhuma meta ainda', 'Uma viagem, uma reserva, um sonho: crie sua primeira meta.')}<button class="btn pri wide" data-act="new-goalitem">Criar meta</button></section>`;
  for (const g of S.cfg.goals) {
    const s = goalSaved(g), p = pct(s, g.target), plannedNow = plannedGoalMonth(g, curYM()), fin = planFinishMonth(g);
    const hist = sortTx(txs().filter(t => t.kind === 'goal' && t.goalId === g.id));
    h += `<section class="card"><div class="row"><h2 style="margin:0">${esc(g.name)}</h2><button class="link" data-act="edit-goal" data-id="${esc(g.id)}">Editar</button></div><div class="row" style="margin:10px 0 6px"><span class="num" style="font-size:26px">${money(s)}</span><span class="pill">${p}%</span></div><div class="bar"><i style="width:${Math.min(100, p)}%"></i></div><table class="t" style="margin-top:8px"><tr><td>Meta</td><td>${money(g.target)}</td></tr><tr><td>Falta</td><td>${money(Math.max(0, g.target - s))}</td></tr><tr><td>Prazo</td><td>${g.deadline ? mName(g.deadline) : 'sem prazo'}</td></tr><tr><td>Aporte planejado em ${mName(curYM())}</td><td>${money(plannedNow)}</td></tr><tr><td>Conclusão pelo plano</td><td>${fin ? mName(fin) : '—'}</td></tr></table>`;
    if ((g.plan || []).length) h += `<p class="lbl">Plano: ${g.plan.map(r => `${fmt(r.amount)}/mês ${r.from ? 'de ' + mShort(r.from) : ''}${r.to ? ' até ' + mShort(r.to) : ''}${r.note ? ' (' + esc(r.note) + ')' : ''}`).join(' · ')}. Planejado não é guardado: o valor só muda quando você registra o aporte.</p>`;
    if (g.note) h += `<p class="lbl">${esc(g.note)}</p>`;
    h += `<div class="row" style="gap:8px;margin-top:6px"><button class="btn wide" data-act="new-goal" data-id="${esc(g.id)}">Guardei</button><button class="btn ghost wide" data-act="withdraw" data-id="${esc(g.id)}">Retirei</button></div>`;
    h += hist.length ? `<details><summary>Histórico de aportes (${hist.length})</summary><ul class="list">${hist.map(txItem).join('')}</ul></details>` : '<p class="lbl">Nenhum aporte registrado ainda.</p>';
    h += '</section>';
  }
  return h;
}

function insights() {
  const m = curYM(), pm = addM(m, -1), a = monthStats(m), b = monthStats(pm), out = [];
  for (const c of new Set([...Object.keys(a.byCat), ...Object.keys(b.byCat)])) { const x = a.byCat[c] || 0, y = b.byCat[c] || 0; if (x && y && x > y * 1.15 && x - y >= 2000) out.push(`Você gastou mais com ${catOut(c).name.toLowerCase()} neste mês (${fmt(x)}) do que no anterior (${fmt(y)}).`); else if (x && y && x < y * 0.85 && y - x >= 2000) out.push(`Seus gastos com ${catOut(c).name.toLowerCase()} caíram: ${fmt(x)} contra ${fmt(y)} no mês passado.`); }
  const ex = a.byType.extra + a.byType.variavel, ey = b.byType.extra + b.byType.variavel;
  if (ex && ey && ex > ey) out.push(`Sua renda variável e extra aumentou: ${fmt(ex)} neste mês contra ${fmt(ey)} no anterior.`);
  for (const g of S.cfg.goals) { const s = goalSaved(g), p = pct(s, g.target); if (s > 0 && p >= 100) out.push(`Você completou a meta ${g.name}! ♡`); else if (s > 0 && p >= 10) out.push(`Você já alcançou ${p}% da meta ${g.name}.`); }
  for (const c of budgetCats(m)) { const bud = budgetFor(c, m), s = a.byCat[c] || 0; if (s > bud) out.push(`O orçamento de ${catOut(c).name.toLowerCase()} passou do limite em ${fmt(s - bud)}.`); else if (s >= bud * 0.8 && s > 0) out.push(`Você está perto do limite de ${catOut(c).name.toLowerCase()}: ${pct(s, bud)}% usado.`); }
  for (const c of S.cfg.cards) { const u = cardUsed(c.id); if (u >= c.limit * 0.8 && u > 0) out.push(`O ${c.name} está com ${pct(u, c.limit)}% do limite usado.`); }
  const top = Object.entries(a.byCat).sort((x, y) => y[1] - x[1])[0]; if (top && a.spent && Object.keys(a.byCat).length > 1) out.push(`${catOut(top[0]).name} foi a categoria com mais gastos neste mês: ${pct(top[1], a.spent)}% do total.`);
  return out;
}
function vAnalises() {
  const m = UI.month, st = monthStats(m);
  const topC = Object.entries(st.byCat).sort((a, b) => b[1] - a[1])[0], topS = Object.entries(st.bySrc).sort((a, b) => b[1] - a[1])[0];
  let h = `<div class="top"><h1>Análises</h1><a class="link" href="#inicio">Voltar</a></div>`;
  const ins = insights();
  h += `<section class="card hero"><h2>O que o Dindie percebeu ♡</h2>${ins.length ? '<ul style="margin:0;padding-left:18px">' + ins.map(i => `<li style="margin:6px 0">${esc(i)}</li>`).join('') + '</ul>' : '<p class="mut" style="margin:0">Ainda não tenho registros suficientes para perceber padrões. Conforme você anota, eu começo a contar o que vejo, sempre com base no que você registrou.</p>'}</section>`;
  h += monthBar();
  h += `<section class="card"><div class="grid2"><div class="stat"><div class="lbl">Recebido</div><div class="v pos">${money(st.rec)}</div></div><div class="stat"><div class="lbl">Gasto</div><div class="v">${money(st.spent)}</div></div><div class="stat"><div class="lbl">Mais gastei com</div><div class="v" style="font-size:16px">${topC ? esc(catOut(topC[0]).name) : '—'}</div></div><div class="stat"><div class="lbl">Maior fonte</div><div class="v" style="font-size:16px">${topS ? esc(topS[0]) : '—'}</div></div><div class="stat"><div class="lbl">Renda para despesas</div><div class="v">${st.rec ? pct(st.spent, st.rec) + '%' : '—'}</div></div><div class="stat"><div class="lbl">Renda para metas</div><div class="v">${st.rec ? pct(st.goalNet, st.rec) + '%' : '—'}</div></div></div></section>`;
  h += `<section class="card"><h2>Entradas x saídas</h2>${monthsChart(m, 'io')}</section>`;
  h += `<section class="card"><h2>Evolução do saldo</h2><div class="fig" id="balfig"></div></section>`;
  h += `<section class="card"><h2>Evolução das metas</h2>${S.cfg.goals.map(g => { const ms = []; for (let i = 5; i >= 0; i--) ms.push(addM(m, -i)); const vs = ms.map(x => goalSaved(g, x + '-31')); return `<div style="padding:6px 0"><div class="row"><b>${esc(g.name)}</b><small class="mut">${money(vs[5])} · plano ${money((goalSchedule(g, m)[m] || { acc: g.initialSaved || 0 }).acc)}</small></div><div class="cols" style="height:56px">${vs.map(v => `<div class="c"><i style="height:${g.target ? Math.max(2, v / g.target * 100) : 2}%;width:60%"></i></div>`).join('')}</div></div>`; }).join('')}<div class="collbl">${[5, 4, 3, 2, 1, 0].map(i => `<span>${mShort(addM(m, -i))}</span>`).join('')}</div><p class="lbl">“Plano” é quanto o planejamento previa acumulado até este mês.</p></section>`;
  return h;
}
function drawBalance() {
  const el = $('#balfig'); if (!el) return;
  const m = UI.month, ms = [], first = ym(S.cfg.initialDate || today()); for (let i = 5; i >= 0; i--) { const x = addM(m, -i); if (x >= first) ms.push(x); }
  if (!txs().length || !ms.length) { el.innerHTML = '<p class="mut">O gráfico aparece quando houver registros a partir da data do saldo inicial.</p>'; el.style.height = 'auto'; return; }
  const vals = ms.map(x => balanceAt(x + '-31')); const W = el.clientWidth || 320, H = el.clientHeight || 170, p = 26;
  const mn = Math.min(0, ...vals), mx = Math.max(1, ...vals), y = v => H - p - (v - mn) / (mx - mn || 1) * (H - p * 2), n = ms.length, x = i => n === 1 ? W / 2 : 28 + i * (W - 56) / (n - 1);
  const pts = vals.map((v, i) => `${x(i)},${y(v)}`).join(' ');
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Saldo ao fim de cada mês"><polyline points="${x(0)},${H - p} ${pts} ${x(n - 1)},${H - p}" fill="var(--blush)" stroke="none"/><polyline points="${pts}" fill="none" stroke="var(--rose)" stroke-width="2.5" stroke-linejoin="round"/>${vals.map((v, i) => `<circle cx="${x(i)}" cy="${y(v)}" r="4" fill="var(--page)" stroke="var(--rose)" stroke-width="2"/><text x="${x(i)}" y="${H - 6}" text-anchor="middle" font-size="11" fill="var(--muted)">${mShort(ms[i])}</text>`).join('')}${S.cfg.hide ? '' : `<text x="${Math.min(x(n - 1) + 20, W - 4)}" y="${Math.max(12, y(vals[n - 1]) - 10)}" text-anchor="end" font-size="12" font-weight="700" fill="var(--ink)">${esc(fmtRaw(vals[n - 1]))}</text>`}</svg>`;
}

function vPerfil() {
  const c = S.cfg;
  let h = `<div class="top"><h1>Perfil e ajustes</h1></div>`;
  h += `<section class="card"><div class="row"><h2 style="margin:0">Oi, ${esc(c.name)} ♡</h2><button class="link" data-act="rename">Mudar nome</button></div></section><section class="card"><h2>Meu dinheiro</h2><table class="t"><tr><td>Saldo inicial (${fDate(c.initialDate)})</td><td>${money(c.initialBalance)}</td></tr><tr><td>Renda mensal planejada</td><td>${money(c.plannedIncome)}</td></tr></table><button class="btn wide" style="margin-top:10px" data-act="onboard">Editar saldo inicial e renda</button></section>`;
  h += `<section class="card"><h2>Organização</h2><div style="display:grid;gap:8px"><button class="btn ghost wide" data-act="cats" data-k="out">Categorias de gastos</button><button class="btn ghost wide" data-act="cats" data-k="in">Categorias de entradas</button><button class="btn ghost wide" data-act="accounts">Contas</button><button class="btn ghost wide" data-sub-go="cartao">Cartões</button><button class="btn ghost wide" data-sub-go="orcamento">Orçamento</button><button class="btn ghost wide" data-sub-go="fixas">Contas fixas</button><a class="btn ghost wide" style="text-align:center;text-decoration:none" href="#metas">Metas</a><a class="btn ghost wide" style="text-align:center;text-decoration:none" href="#analises">Análises</a><button class="btn ghost wide" data-act="transfer">Transferência entre minhas contas</button><button class="btn ghost wide" data-act="hide">${c.hide ? 'Mostrar valores' : 'Ocultar valores'}</button></div></section>`;
  h += `<section class="card"><h2>Backup e relatórios</h2><p class="lbl" style="margin-top:0">${S.cfg.lastBackup ? 'Último backup: ' + fDate(S.cfg.lastBackup) : 'Você ainda não fez nenhum backup.'}</p><div style="display:grid;gap:8px"><button class="btn pri wide" data-act="export">Exportar backup (JSON)</button><button class="btn wide" data-act="import">Importar backup</button><button class="btn wide" data-act="csv">Exportar relatório (CSV)</button></div></section>`;
  h += `<section class="card"><h2>Onde seus dados ficam</h2><div class="note">${S.mode === 'claude' ? 'Seus registros ficam no armazenamento pessoal deste Artifact, na sua conta do Claude, numa área privada só sua: outras pessoas que abrirem o link não veem nada, nem quem é dono do artifact. Eles sobrevivem a limpar o navegador e aparecem no celular e no computador quando você entra com a mesma conta. Precisa de internet. Não é criptografia de ponta a ponta: ficam nos servidores da Anthropic protegidos pelo controle de acesso da sua conta. Faça backups em JSON de vez em quando, porque se o artifact for excluído os dados vão junto.' : 'Seus registros ficam só neste aparelho, neste navegador (IndexedDB). Eles somem se você limpar os dados do site, desinstalar o app ou trocar de aparelho, e o sistema pode apagá-los se faltar espaço ou se o app ficar muito tempo sem uso. ' + (S.persisted ? 'O navegador concedeu armazenamento persistente, o que reduz esse risco.' : 'O navegador não garantiu armazenamento persistente.') + ' Faça backup em JSON com frequência e guarde o arquivo fora do celular.'}</div><p class="lbl">Para restaurar: Importar backup e escolha o arquivo .json exportado. A importação substitui os dados atuais depois de confirmar.</p></section>`;
  h += `<section class="card"><h2>Zona de cuidado</h2><button class="btn danger wide" data-act="wipe">Apagar todos os dados</button></section><p class="lbl" style="text-align:center">Dindie ♡ · your money diary · v${VERSION}</p>`;
  return h;
}

function vWelcome() {
  const local = S.mode === 'local';
  return `<div class="welcome"><img src="icon.svg" alt="" width="132" height="132"><h1>Dindie <span class="heart">♡</span></h1><p class="tag">your money diary</p><p class="mut">Um diário para acompanhar o dinheiro que entra, o que sai e o que você está guardando para os seus sonhos.</p><form id="wf" novalidate class="card" style="text-align:left"><label class="f"><span>Como posso te chamar?</span><input class="inp" id="wn" maxlength="30" autocomplete="given-name" placeholder="Seu nome" autofocus></label><div class="err" id="we"></div><button class="btn pri wide">Entrar</button></form><p class="lbl">Sem senha e sem conta de banco. ${local ? 'Seus dados ficam só neste aparelho; o Dindie não envia nada para nenhum servidor.' : 'Seus dados ficam na área privada da sua conta do Claude.'}</p></div>`;
}
/* ---------- render ---------- */
function render() {
  const app = $('#app');
  if (!S.ready) { app.innerHTML = `<div class="loading"><h1>Dindie <span class="heart">♡</span></h1><p>${esc(S.err || 'Abrindo seu diário…')}</p></div>`; return; }
  UI.route = route();
  UI.sub.saidas = ['cartao', 'orcamento', 'fixas'].includes(UI.route) ? UI.route : 'gastos';
  const r = ['cartao', 'orcamento', 'fixas'].includes(UI.route) ? 'saidas' : UI.route;
  if (!S.cfg.name) {
    app.innerHTML = vWelcome(); $('#nav').hidden = true; $('#fab').hidden = true;
    const f = $('#wf'); setTimeout(() => $('#wn') && $('#wn').focus(), 50);
    f.addEventListener('submit', async e => { e.preventDefault(); const v = $('#wn').value.trim(); if (!v) return $('#we').textContent = 'Escreva seu nome ou apelido.'; S.cfg.name = v.slice(0, 30); try { await saveCfg(); } catch { return; } location.hash = 'inicio'; render(); toast(`Que bom te ver, ${v} ♡`); });
    return;
  }
  const y = window.scrollY;
  app.innerHTML = (S.err ? `<div class="note" style="margin-bottom:12px">${esc(S.err)}</div>` : '') + ({ inicio: vInicio, entradas: vEntradas, saidas: vSaidas, metas: vMetas, perfil: vPerfil, analises: vAnalises }[r])();
  document.body.classList.toggle('hide-money', !!S.cfg.hide);
  $('#nav').hidden = false; $('#fab').hidden = false;
  document.querySelectorAll('nav.bottom a').forEach(a => a.setAttribute('aria-current', a.dataset.r === (r === 'analises' ? 'inicio' : r) ? 'page' : 'false'));
  if (r === 'analises') drawBalance();
  if (render.lastRoute === UI.route) window.scrollTo(0, y); render.lastRoute = UI.route;
}
let balRO = new ResizeObserver(() => drawBalance()); balRO.observe(document.body);

/* ---------- folhas (formulários) ---------- */
let sheetEl = null;
function openSheet(html, onMount) {
  closeSheet();
  sheetEl = document.createElement('div'); sheetEl.className = 'sheet-bg';
  sheetEl.innerHTML = `<div class="sheet" role="dialog" aria-modal="true"><div class="grab"></div>${html}</div>`;
  sheetEl.addEventListener('click', e => { if (e.target === sheetEl) closeSheet(); });
  document.body.appendChild(sheetEl); document.body.style.overflow = 'hidden';
  onMount && onMount(sheetEl.firstElementChild);
  const f = sheetEl.querySelector('[autofocus]'); f && setTimeout(() => f.focus(), 60);
}
function closeSheet() { if (sheetEl) { sheetEl.remove(); sheetEl = null; document.body.style.overflow = ''; } }
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });
function confirmBox(title, text, okLabel, danger = true, requireWord = '') {
  return new Promise(res => {
    openSheet(`<h2>${esc(title)}</h2><p class="mut">${esc(text)}</p>${requireWord ? `<label class="f"><span>Digite ${esc(requireWord)} para confirmar</span><input class="inp" id="cw" autocomplete="off"></label>` : ''}<div class="grid2"><button class="btn ghost" id="cn">Cancelar</button><button class="btn ${danger ? 'danger' : 'pri'}" id="cy" ${requireWord ? 'disabled' : ''}>${esc(okLabel)}</button></div>`, el => {
      if (requireWord) $('#cw', el).addEventListener('input', e => { $('#cy', el).disabled = e.target.value.trim().toUpperCase() !== requireWord; });
      $('#cn', el).onclick = () => { closeSheet(); res(false); }; $('#cy', el).onclick = () => { closeSheet(); res(true); };
    });
  });
}
let toastT;
function toast(text, undo) {
  document.querySelectorAll('.toast').forEach(t => t.remove()); clearTimeout(toastT);
  const t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status');
  t.innerHTML = `<span>${esc(text)}</span>${undo ? '<button>Desfazer</button>' : ''}`;
  if (undo) t.querySelector('button').onclick = () => { t.remove(); undo(); };
  document.body.appendChild(t); toastT = setTimeout(() => t.remove(), undo ? 6000 : 2600);
}
const chipGroup = (name, opts, val) => `<div class="chips" data-group="${name}">${opts.map(([k, l]) => `<button type="button" class="chip" data-v="${esc(k)}" aria-pressed="${k === val}">${esc(l)}</button>`).join('')}</div>`;
function bindChips(el, onPick) { el.querySelectorAll('[data-group]').forEach(g => g.addEventListener('click', e => { const b = e.target.closest('.chip'); if (!b) return; g.querySelectorAll('.chip').forEach(c => c.setAttribute('aria-pressed', c === b)); onPick && onPick(g.dataset.group, b.dataset.v); })); }
const picked = (el, name) => { const b = el.querySelector(`[data-group="${name}"] [aria-pressed=true]`); return b ? b.dataset.v : ''; };
function isDup(t) { return txs().some(o => o.id !== t.id && o.kind === t.kind && o.amount === t.amount && o.date === t.date && (o.desc || o.source || '') === (t.desc || t.source || '') && (o.cat || '') === (t.cat || '') && Date.now() - (o.created || 0) < 10 * 60 * 1000); }

function txForm(kind, t, preset = {}) {
  const edit = !!t; t = t ? structuredClone(t) : { id: uid(), kind, date: today(), ...preset };
  const goals = S.cfg.goals, isIn = kind === 'in', isOut = kind === 'out', isGoal = kind === 'goal';
  const title = edit ? 'Editar registro' : isIn ? 'Recebi dinheiro' : isOut ? (t.recId ? 'Pagar ' + (S.cfg.recurring.find(r => r.id === t.recId) || {}).name : 'Registrar gasto') : isGoal ? (t.dir === 'out' ? 'Retirei de uma meta' : 'Guardei dinheiro') : kind === 'cardpay' ? 'Paguei a fatura' : 'Transferência entre contas';
  const sources = [...new Set(txs().filter(x => x.kind === 'in' && x.source).map(x => x.source))].slice(0, 30);
  let h = `<h2>${esc(title)}</h2><form id="tf" novalidate><label class="f"><span>Valor</span><input class="inp amount" id="am" inputmode="decimal" placeholder="R$ 0,00" value="${toInput(t.amount)}" autofocus autocomplete="off"></label>`;
  if (isIn) {
    h += `<label class="f"><span>Fonte do dinheiro</span><input class="inp" id="src" list="srcs" placeholder="Ex.: Empresa, cliente, mãe" value="${esc(t.source || '')}" maxlength="80"><datalist id="srcs">${sources.map(s => `<option value="${esc(s)}">`).join('')}</datalist></label>`;
    h += `<div class="f"><span class="lbl">Categoria</span>${chipGroup('cat', S.cfg.catsIn.map(c => [c.id, c.name]), t.cat || '')}</div><div style="height:12px"></div>`;
    h += `<div class="f"><span class="lbl">Tipo</span>${chipGroup('itype', ITYPES, t.itype || 'variavel')}</div><div style="height:12px"></div>`;
    h += `<div class="f"><span class="lbl">Situação</span>${chipGroup('status', [['recebido', 'Já recebi'], ['previsto', 'Previsto']], t.status || 'recebido')}</div><div style="height:12px"></div>`;
    h += `<label class="f"><span>Data</span><input class="inp" type="date" id="dt" value="${esc(t.date)}"></label><div class="f"><span class="lbl">Forma de recebimento</span>${chipGroup('method', METHODS_IN, t.method || 'pix')}</div><div style="height:12px"></div><label class="f"><span>Descrição (opcional)</span><input class="inp" id="ds" value="${esc(t.desc || '')}" maxlength="120"></label>`;
  } else if (isOut) {
    h += `<div class="f"><span class="lbl">Categoria</span>${chipGroup('cat', S.cfg.catsOut.map(c => [c.id, c.name]), t.cat || '')}</div><div style="height:12px"></div>`;
    h += `<label class="f"><span>Descrição</span><input class="inp" id="ds" placeholder="Ex.: almoço, Uber, farmácia" value="${esc(t.desc || '')}" maxlength="120"></label><label class="f"><span>Data</span><input class="inp" type="date" id="dt" value="${esc(t.date)}"></label>`;
    h += `<div class="f"><span class="lbl">Forma de pagamento</span>${chipGroup('method', METHODS_OUT, t.method || 'pix')}</div><div style="height:12px"></div>`;
    h += `<label class="f" id="cardwrap" ${t.method === 'credito' ? '' : 'hidden'}><span>Cartão</span><select class="inp" id="cd">${S.cfg.cards.length ? '' : '<option value="">Nenhum cartão cadastrado</option>'}${S.cfg.cards.map(c => `<option value="${esc(c.id)}" ${t.cardId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>`;
    h += `<label class="f"><span>Conta utilizada (opcional)</span><select class="inp" id="ac"><option value="">—</option>${S.cfg.accounts.map(a => `<option value="${esc(a.id)}" ${t.account === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>`;
  } else if (isGoal) {
    h += `<div class="f"><span class="lbl">Meta</span>${chipGroup('goal', goals.map(g => [g.id, g.name]), t.goalId || '')}</div><div style="height:12px"></div>${chipGroup('dir', [['in', 'Guardei'], ['out', 'Retirei']], t.dir || 'in')}<div style="height:12px"></div><label class="f"><span>Data</span><input class="inp" type="date" id="dt" value="${esc(t.date)}"></label>`;
  } else if (kind === 'cardpay') {
    h += `<label class="f"><span>Cartão</span><select class="inp" id="cd">${S.cfg.cards.map(c => `<option value="${esc(c.id)}" ${t.cardId === c.id ? 'selected' : ''}>${esc(c.name)} (em aberto ${fmtRaw(cardUsed(c.id))})</option>`).join('')}</select></label><label class="f"><span>Data do pagamento</span><input class="inp" type="date" id="dt" value="${esc(t.date)}"></label><p class="lbl">O pagamento sai do saldo e libera o limite. Não conta como gasto, porque as compras já foram contadas.</p>`;
  } else {
    h += `<div class="grid2"><label class="f"><span>De</span><select class="inp" id="fa">${S.cfg.accounts.map(a => `<option value="${esc(a.id)}" ${t.from === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label><label class="f"><span>Para</span><select class="inp" id="ta">${S.cfg.accounts.map((a, i) => `<option value="${esc(a.id)}" ${(t.to ? t.to === a.id : i === 1) ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label></div><label class="f"><span>Data</span><input class="inp" type="date" id="dt" value="${esc(t.date)}"></label><p class="lbl">Transferência entre suas próprias contas não é renda nem gasto: o saldo total não muda.</p>`;
  }
  h += `<label class="f"><span>Observações (opcional)</span><textarea class="inp" id="nt" maxlength="400">${esc(t.note || '')}</textarea></label><div class="err" id="er"></div><button class="btn pri wide" id="sv">${edit ? 'Salvar alterações' : 'Salvar'}</button>${edit ? '<button type="button" class="btn danger wide" id="dl" style="margin-top:10px">Excluir</button>' : ''}</form>`;
  openSheet(h, el => {
    bindChips(el, (g, v) => { if (g === 'method' && isOut) $('#cardwrap', el).hidden = v !== 'credito'; });
    let dupOk = false;
    $('#tf', el).addEventListener('submit', async e => {
      e.preventDefault(); const er = $('#er', el); er.textContent = '';
      const amount = parseMoney($('#am', el).value), date = $('#dt', el).value;
      if (!(amount > 0)) return er.textContent = 'Informe um valor maior que zero, como 35,00.';
      if (amount > 100000000) return er.textContent = 'Esse valor parece alto demais. Confira os números.';
      if (!validDate(date)) return er.textContent = 'Escolha uma data válida.';
      const n = { ...t, amount, date, note: $('#nt', el).value.trim() };
      if (isIn) {
        Object.assign(n, { source: $('#src', el).value.trim(), cat: picked(el, 'cat'), itype: picked(el, 'itype'), status: picked(el, 'status'), method: picked(el, 'method'), desc: $('#ds', el).value.trim() });
        if (!n.cat) return er.textContent = 'Escolha uma categoria.';
        if (n.status !== 'previsto' && date > today()) return er.textContent = 'A data está no futuro. Se ainda não recebeu, marque como “Previsto”.';
      } else if (isOut) {
        Object.assign(n, { cat: picked(el, 'cat'), desc: $('#ds', el).value.trim(), method: picked(el, 'method'), account: $('#ac', el).value });
        n.cardId = n.method === 'credito' ? $('#cd', el).value : '';
        if (n.method === 'credito' && !n.cardId) return er.textContent = 'Cadastre um cartão primeiro (Saídas, Cartão).';
        if (!n.cat) return er.textContent = 'Escolha uma categoria.';
        if (date > today()) return er.textContent = 'A data está no futuro. Registre o gasto quando ele acontecer; contas futuras ficam em Contas fixas.';
        if (n.recId && n.recMonth) { const other = txs().find(x => x.id !== n.id && x.kind === 'out' && x.recId === n.recId && x.recMonth === n.recMonth); if (other) return er.textContent = 'Esta conta já está marcada como paga neste mês.'; }
      } else if (isGoal) {
        Object.assign(n, { goalId: picked(el, 'goal'), dir: picked(el, 'dir') || 'in' });
        if (!n.goalId) return er.textContent = 'Escolha a meta.';
        if (n.dir === 'out' && amount > goalSaved(goalOf(n.goalId)) + (edit && t.dir === 'out' ? t.amount : 0) + (edit && t.dir !== 'out' ? -t.amount : 0)) return er.textContent = 'Você não tem esse valor guardado nesta meta.';
        if (date > today()) return er.textContent = 'A data está no futuro. Aporte planejado não conta como guardado; registre quando guardar.';
      } else if (kind === 'cardpay') {
        n.cardId = $('#cd', el).value; if (date > today()) return er.textContent = 'Registre o pagamento quando ele acontecer.';
      } else {
        n.from = $('#fa', el).value; n.to = $('#ta', el).value; if (n.from === n.to) return er.textContent = 'Escolha contas diferentes.';
      }
      if (!edit && !dupOk && isDup(n)) { dupOk = true; return er.textContent = 'Você acabou de registrar algo igual. Toque em Salvar de novo se for mesmo outro registro.'; }
      $('#sv', el).disabled = true;
      try { await saveTx(n); closeSheet(); toast(edit ? 'Alterações salvas ♡' : 'Registrado ♡', edit ? null : () => removeTx(n.id, true)); } catch { $('#sv', el).disabled = false; }
    });
    if (edit) $('#dl', el).onclick = async () => { if (await confirmBox('Excluir este registro?', `${fDate(t.date)} · ${fmtRaw(t.amount)}. O saldo e os gráficos serão recalculados.`, 'Excluir')) removeTx(t.id); };
  });
}
async function removeTx(id, silent) { const old = await delTx(id).catch(() => null); if (!old) return; if (!silent) toast('Registro excluído', () => saveTx(old)); else toast('Desfeito'); }

function payRec(id) {
  const r = S.cfg.recurring.find(x => x.id === id), m = UI.month; if (!r) return;
  const p = recPaid(r, m); if (p) return txForm('out', p);
  let d = nextDue(r, m) || (m === curYM() ? today() : m + '-01'); if (d > today()) d = today();
  txForm('out', null, { recId: r.id, recMonth: m, amount: r.amount, cat: r.cat, desc: r.name, method: r.method || 'pix', cardId: r.cardId || '', date: d });
}
function recForm(r) {
  const edit = !!r; r = r ? structuredClone(r) : { id: uid(), name: '', amount: 0, cat: 'cas', dueDay: null, freq: 'mensal', start: curYM(), end: '', method: '', cardId: '', note: '' };
  openSheet(`<h2>${edit ? 'Editar conta fixa' : 'Nova conta fixa'}</h2><form id="rf" novalidate><label class="f"><span>Nome</span><input class="inp" id="nm" value="${esc(r.name)}" maxlength="60" autofocus></label><label class="f"><span>Valor previsto</span><input class="inp" id="am" inputmode="decimal" value="${toInput(r.amount)}"></label><div class="f"><span class="lbl">Categoria</span>${chipGroup('cat', S.cfg.catsOut.map(c => [c.id, c.name]), r.cat)}</div><div style="height:12px"></div><div class="grid2"><label class="f"><span>Dia do vencimento</span><input class="inp" id="dd" inputmode="numeric" placeholder="1 a 31" value="${r.dueDay || ''}"></label><label class="f"><span>Frequência</span><select class="inp" id="fq"><option value="mensal" ${r.freq !== 'anual' ? 'selected' : ''}>Mensal</option><option value="anual" ${r.freq === 'anual' ? 'selected' : ''}>Anual</option></select></label></div><div class="grid2"><label class="f"><span>Começa em</span><input class="inp" type="month" id="st" value="${esc(r.start)}"></label><label class="f"><span>Termina em (opcional)</span><input class="inp" type="month" id="en" value="${esc(r.end)}"></label></div><div class="f"><span class="lbl">Forma de pagamento habitual</span>${chipGroup('method', METHODS_OUT, r.method || '')}</div><div style="height:12px"></div><label class="f"><span><input type="checkbox" id="es" ${r.estimate ? 'checked' : ''}> Valor é uma estimativa</span></label><label class="f"><span>Observações</span><input class="inp" id="nt" value="${esc(r.note || '')}" maxlength="200"></label><div class="err" id="er"></div><button class="btn pri wide">Salvar</button>${edit ? '<button type="button" class="btn danger wide" id="dl" style="margin-top:10px">Excluir conta fixa</button>' : ''}</form>`, el => {
    bindChips(el);
    $('#rf', el).addEventListener('submit', async e => {
      e.preventDefault(); const er = $('#er', el); const amount = parseMoney($('#am', el).value), dd = $('#dd', el).value.trim();
      const n = { ...r, name: $('#nm', el).value.trim(), amount, cat: picked(el, 'cat'), dueDay: dd ? +dd : null, freq: $('#fq', el).value, start: $('#st', el).value, end: $('#en', el).value, method: picked(el, 'method'), estimate: $('#es', el).checked, note: $('#nt', el).value.trim() };
      n.cardId = n.method === 'credito' ? (r.cardId || S.cfg.cards[0]?.id || '') : ''; if (n.freq === 'anual') n.month = (n.start || curYM()).slice(5);
      if (!n.name) return er.textContent = 'Dê um nome à conta.'; if (!(amount > 0)) return er.textContent = 'Informe o valor previsto.'; if (!n.cat) return er.textContent = 'Escolha a categoria.';
      if (dd && !(+dd >= 1 && +dd <= 31)) return er.textContent = 'O dia precisa ser de 1 a 31.'; if (!n.start) return er.textContent = 'Informe o mês de início.'; if (n.end && n.end < n.start) return er.textContent = 'O fim precisa ser depois do início.';
      const i = S.cfg.recurring.findIndex(x => x.id === n.id); if (i >= 0) S.cfg.recurring[i] = n; else S.cfg.recurring.push(n);
      await saveCfg(); closeSheet(); render(); toast('Conta fixa salva ♡');
    });
    if (edit) $('#dl', el).onclick = async () => { if (await confirmBox('Excluir esta conta fixa?', 'Os pagamentos já registrados continuam no histórico.', 'Excluir')) { const old = structuredClone(S.cfg.recurring); S.cfg.recurring = S.cfg.recurring.filter(x => x.id !== r.id); await saveCfg(); render(); toast('Conta fixa excluída', async () => { S.cfg.recurring = old; await saveCfg(); render(); }); } };
  });
}
function goalForm(g) {
  const edit = !!g; g = g ? structuredClone(g) : { id: uid(), name: '', target: 0, initialSaved: 0, deadline: '', note: '', plan: [{ from: curYM(), to: '', amount: 0 }] };
  const planRow = (p, i) => `<div class="grid2" data-pr="${i}" style="grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin-bottom:8px"><input class="inp" inputmode="decimal" placeholder="Valor/mês" value="${toInput(p.amount)}" data-k="amount" aria-label="Valor por mês"><input class="inp" type="month" value="${esc(p.from || '')}" data-k="from" aria-label="De"><input class="inp" type="month" value="${esc(p.to || '')}" data-k="to" aria-label="Até"></div>`;
  openSheet(`<h2>${edit ? 'Editar meta' : 'Nova meta'}</h2><form id="gf" novalidate><label class="f"><span>Nome da meta</span><input class="inp" id="nm" value="${esc(g.name)}" maxlength="60"></label><div class="grid2"><label class="f"><span>Valor desejado</span><input class="inp" id="tg" inputmode="decimal" value="${toInput(g.target)}"></label><label class="f"><span>Já guardado antes do Dindie</span><input class="inp" id="is" inputmode="decimal" value="${toInput(g.initialSaved)}" placeholder="0,00"></label></div><label class="f"><span>Prazo (opcional)</span><input class="inp" type="month" id="dl2" value="${esc(g.deadline || '')}"></label><div class="f"><span class="lbl">Aporte mensal planejado (valor, de, até)</span><div id="prs">${(g.plan || []).map(planRow).join('')}</div><button type="button" class="link" id="addpr">+ outra faixa (ex.: redirecionamento)</button></div><label class="f"><span>Observações</span><textarea class="inp" id="nt">${esc(g.note || '')}</textarea></label><div class="err" id="er"></div><button class="btn pri wide">Salvar</button>${edit ? '<button type="button" class="btn danger wide" id="dl" style="margin-top:10px">Excluir meta</button>' : ''}</form>`, el => {
    $('#addpr', el).onclick = () => { const d = document.createElement('div'); d.innerHTML = planRow({ from: curYM(), to: '', amount: 0 }, $('#prs', el).children.length); $('#prs', el).appendChild(d.firstElementChild); };
    $('#gf', el).addEventListener('submit', async e => {
      e.preventDefault(); const er = $('#er', el); const target = parseMoney($('#tg', el).value), is = $('#is', el).value.trim() ? parseMoney($('#is', el).value) : 0;
      const plan = [...el.querySelectorAll('[data-pr]')].map((row, i) => { const v = k => row.querySelector(`[data-k=${k}]`).value; return { ...(g.plan[i] || {}), amount: parseMoney(v('amount')) || 0, from: v('from'), to: v('to') }; }).filter(p => p.amount > 0);
      const n = { ...g, name: $('#nm', el).value.trim(), target, initialSaved: is, deadline: $('#dl2', el).value, note: $('#nt', el).value.trim(), plan };
      if (!n.name) return er.textContent = 'Dê um nome à meta.'; if (!(target > 0)) return er.textContent = 'Informe o valor desejado.'; if (!(is >= 0)) return er.textContent = 'Valor já guardado inválido.';
      if (plan.some(p => p.to && p.from && p.to < p.from)) return er.textContent = 'Em cada faixa, o “até” precisa ser depois do “de”.';
      const i = S.cfg.goals.findIndex(x => x.id === n.id); if (i >= 0) S.cfg.goals[i] = n; else S.cfg.goals.push(n);
      await saveCfg(); closeSheet(); render(); toast('Meta salva ♡');
    });
    if (edit) $('#dl', el).onclick = async () => { const has = txs().some(t => t.kind === 'goal' && t.goalId === g.id); if (has) return confirmBox('Esta meta tem aportes', 'Exclua ou mova os aportes antes de excluir a meta, para o saldo continuar certo.', 'Entendi', false); if (await confirmBox('Excluir esta meta?', 'Ela ainda não tem aportes registrados.', 'Excluir')) { S.cfg.goals = S.cfg.goals.filter(x => x.id !== g.id); await saveCfg(); closeSheet(); render(); } };
  });
}
function budgetForm() {
  const m = UI.month;
  openSheet(`<h2>Limites do orçamento</h2><p class="lbl">Valor livre por categoria, além das contas fixas dela. Ex.: Alimentação, Uber (Transporte), Lazer.</p><form id="bf">${S.cfg.catsOut.map(c => { const fixed = recOfMonth(m).filter(r => r.cat === c.id).reduce((s, r) => s + r.amount, 0); const v = (S.cfg.envelopes[c.id] || 0) + (S.cfg.extraBudget[c.id] || 0); return `<label class="f"><span>${esc(c.name)}${fixed ? ` <small class="mut">(+ ${fmtRaw(fixed)} de contas fixas)</small>` : ''}</span><input class="inp" inputmode="decimal" data-c="${esc(c.id)}" value="${toInput(v)}" placeholder="0,00"></label>`; }).join('')}<label class="f"><span>Renda mensal planejada</span><input class="inp" id="pi" inputmode="decimal" value="${toInput(S.cfg.plannedIncome)}"></label><div class="err" id="er"></div><button class="btn pri wide">Salvar</button></form>`, el => {
    $('#bf', el).addEventListener('submit', async e => {
      e.preventDefault(); const env = {}; let bad = false;
      el.querySelectorAll('[data-c]').forEach(i => { const v = i.value.trim() ? parseMoney(i.value) : 0; if (!(v >= 0)) bad = true; else if (v) env[i.dataset.c] = v; });
      const pi = parseMoney($('#pi', el).value); if (bad || !(pi >= 0)) return $('#er', el).textContent = 'Confira os valores digitados.';
      S.cfg.envelopes = env; S.cfg.extraBudget = {}; S.cfg.plannedIncome = pi; await saveCfg(); closeSheet(); render(); toast('Orçamento atualizado ♡');
    });
  });
}
function cardForm(c) {
  const edit = !!c; c = c ? structuredClone(c) : { id: uid(), name: '', limit: 0, closeDay: 1, dueDay: 10 };
  openSheet(`<h2>${edit ? 'Editar cartão' : 'Novo cartão'}</h2><form id="cf" novalidate><label class="f"><span>Nome do cartão</span><input class="inp" id="nm" value="${esc(c.name)}" maxlength="40"></label><label class="f"><span>Limite total</span><input class="inp" id="lm" inputmode="decimal" value="${toInput(c.limit)}"></label><div class="grid2"><label class="f"><span>Dia do fechamento</span><input class="inp" id="cl" inputmode="numeric" value="${c.closeDay || ''}"></label><label class="f"><span>Dia do vencimento</span><input class="inp" id="du" inputmode="numeric" value="${c.dueDay || ''}"></label></div><p class="lbl">Não peço número do cartão nem dados bancários. Só o que serve para acompanhar.</p><div class="err" id="er"></div><button class="btn pri wide">Salvar</button>${edit && S.cfg.cards.length > 1 ? '<button type="button" class="btn danger wide" id="dl" style="margin-top:10px">Excluir cartão</button>' : ''}</form>`, el => {
    $('#cf', el).addEventListener('submit', async e => {
      e.preventDefault(); const lim = parseMoney($('#lm', el).value), cl = +$('#cl', el).value, du = +$('#du', el).value, er = $('#er', el);
      if (!$('#nm', el).value.trim()) return er.textContent = 'Dê um nome ao cartão.'; if (!(lim >= 0)) return er.textContent = 'Informe o limite.'; if (!(cl >= 1 && cl <= 31 && du >= 1 && du <= 31)) return er.textContent = 'Os dias precisam ser de 1 a 31.';
      const n = { ...c, name: $('#nm', el).value.trim(), limit: lim, closeDay: cl, dueDay: du }; const i = S.cfg.cards.findIndex(x => x.id === n.id); if (i >= 0) S.cfg.cards[i] = n; else S.cfg.cards.push(n);
      await saveCfg(); closeSheet(); render(); toast('Cartão salvo ♡');
    });
    const dl = $('#dl', el); if (dl) dl.onclick = async () => { if (txs().some(t => t.cardId === c.id)) return confirmBox('Cartão em uso', 'Há compras ou pagamentos ligados a este cartão. Mantenha-o para o histórico continuar certo.', 'Entendi', false); if (await confirmBox('Excluir cartão?', c.name, 'Excluir')) { S.cfg.cards = S.cfg.cards.filter(x => x.id !== c.id); await saveCfg(); closeSheet(); render(); } };
  });
}
function listEditor(title, key, usedFn, extra = '') {
  const items = S.cfg[key];
  openSheet(`<h2>${esc(title)}</h2>${extra}<ul class="list" id="le">${items.map(c => `<li class="row" style="padding:6px 0;gap:8px"><input class="inp" data-id="${esc(c.id)}" value="${esc(c.name)}" maxlength="40" aria-label="Nome"><button type="button" class="iconbtn" data-del="${esc(c.id)}" aria-label="Excluir ${esc(c.name)}"><svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13"/></svg></button></li>`).join('')}</ul><div class="row" style="gap:8px;margin:10px 0"><input class="inp" id="nn" placeholder="Nova" maxlength="40"><button type="button" class="btn" id="ad">Adicionar</button></div><div class="err" id="er"></div><button class="btn pri wide" id="sv">Salvar</button>`, el => {
    const er = $('#er', el);
    $('#ad', el).onclick = async () => { const v = $('#nn', el).value.trim(); if (!v) return; items.push({ id: uid(), name: v, color: CAT_COLORS[items.length % CAT_COLORS.length] }); await saveCfg(); listEditor(title, key, usedFn, extra); render(); };
    el.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => { const id = b.dataset.del; if (usedFn(id)) return er.textContent = 'Este item já tem registros. Renomeie em vez de excluir, para o histórico continuar certo.'; if (items.length <= 1) return er.textContent = 'Mantenha pelo menos um item.'; S.cfg[key] = items.filter(c => c.id !== id); await saveCfg(); listEditor(title, key, usedFn, extra); render(); });
    $('#sv', el).onclick = async () => { let bad = false; el.querySelectorAll('[data-id]').forEach(i => { const c = items.find(x => x.id === i.dataset.id); const v = i.value.trim(); if (!v) bad = true; else if (c) c.name = v; }); if (bad) return er.textContent = 'Os nomes não podem ficar vazios.'; await saveCfg(); closeSheet(); render(); toast('Salvo ♡'); };
  });
}
function onboardForm() {
  const c = S.cfg;
  openSheet(`<h2>${c.onboarded ? 'Saldo inicial e renda' : 'Vamos começar ♡'}</h2><form id="of" novalidate><label class="f"><span>Quanto você tem hoje nas suas contas</span><input class="inp amount" id="ib" inputmode="decimal" value="${toInput(c.initialBalance)}" placeholder="R$ 0,00"></label><label class="f"><span>Data desse saldo</span><input class="inp" type="date" id="idt" value="${esc(c.initialDate)}"></label><p class="lbl">Registre no Dindie só o que acontecer a partir dessa data, para nada ser contado duas vezes. Não inclua aqui o que já está guardado nas metas.</p>${c.goals.map(g => `<label class="f"><span>Já guardado para ${esc(g.name)}</span><input class="inp" inputmode="decimal" data-g="${esc(g.id)}" value="${toInput(g.initialSaved)}" placeholder="0,00"></label>`).join('')}<label class="f"><span>Renda mensal planejada</span><input class="inp" id="pi" inputmode="decimal" value="${toInput(c.plannedIncome)}"></label><div class="err" id="er"></div><button class="btn pri wide">Salvar</button></form>`, el => {
    $('#of', el).addEventListener('submit', async e => {
      e.preventDefault(); const er = $('#er', el); const v = s => s.trim() ? parseMoney(s) : 0;
      const ib = v($('#ib', el).value), pi = v($('#pi', el).value), d = $('#idt', el).value;
      if (isNaN(ib) || isNaN(pi) || pi < 0) return er.textContent = 'Confira os valores.'; if (!validDate(d)) return er.textContent = 'Escolha uma data válida.';
      const gs = {}; for (const i of el.querySelectorAll('[data-g]')) { const x = v(i.value); if (!(x >= 0)) return er.textContent = 'Confira os valores das metas.'; gs[i.dataset.g] = x; }
      c.initialBalance = ib; c.initialDate = d; c.plannedIncome = pi; c.goals.forEach(g => { if (g.id in gs) g.initialSaved = gs[g.id]; }); c.onboarded = true;
      await saveCfg(); closeSheet(); render(); toast('Tudo pronto ♡');
    });
  });
}

/* ---------- backup, CSV, limpeza ---------- */
async function offerFile(filename, text, mime) {
  try { if (window.claude && window.claude.use) { const dl = await window.claude.use('downloads'); if (dl) { await dl.save({ filename, data: text }); return true; } } } catch (e) { if (e && /declin|cancel/i.test(e.code || e.message || '')) return false; }
  try { if (S.mode === 'local') { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: mime })); a.download = filename; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); return true; } } catch {}
  openSheet(`<h2>Copiar ${esc(filename)}</h2><p class="lbl">Não foi possível baixar o arquivo aqui. Copie o conteúdo e cole num arquivo de texto chamado ${esc(filename)}.</p><textarea class="inp" style="min-height:200px;font-size:12px" readonly id="bx"></textarea><button class="btn pri wide" id="cp">Copiar</button>`, el => { $('#bx', el).value = text; $('#cp', el).onclick = async () => { try { await navigator.clipboard.writeText(text); toast('Copiado ♡'); } catch { $('#bx', el).select(); toast('Selecione e copie o texto'); } }; });
  return false;
}
function backupObj() { return { app: 'dindie', version: VERSION, exportedAt: new Date().toISOString(), cfg: S.cfg, transactions: txs() }; }
async function doExport() { const ok = await offerFile(`dindie-backup-${today()}.json`, JSON.stringify(backupObj(), null, 1), 'application/json'); if (ok) { S.cfg.lastBackup = today(); await saveCfg(); render(); toast('Backup exportado ♡'); } }
async function doCSV() {
  const q = v => { v = String(v ?? ''); if (/^[=+\-@]/.test(v)) v = "'" + v; return /[";\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const kindName = { in: 'Entrada', out: 'Saída', goal: 'Meta', cardpay: 'Pagamento de fatura', transfer: 'Transferência' };
  const rows = [['Data', 'Tipo', 'Situação', 'Categoria', 'Descrição/Fonte', 'Forma', 'Valor (R$)', 'Meta', 'Observações']];
  for (const t of sortTx(txs()).reverse()) rows.push([fDate(t.date), kindName[t.kind] || t.kind, t.kind === 'in' ? (t.status === 'previsto' ? 'Previsto' : 'Recebido') : t.kind === 'goal' ? (t.dir === 'out' ? 'Retirada' : 'Aporte') : '', t.kind === 'in' ? catIn(t.cat).name : t.kind === 'out' ? catOut(t.cat).name : '', t.kind === 'in' ? [t.source, t.desc].filter(Boolean).join(' · ') : t.desc || '', mLabel(t.kind === 'in' ? METHODS_IN : METHODS_OUT, t.method) === '—' ? '' : mLabel(t.kind === 'in' ? METHODS_IN : METHODS_OUT, t.method), (t.amount / 100).toFixed(2).replace('.', ','), t.goalId ? (goalOf(t.goalId) || {}).name : '', t.note || '']);
  await offerFile(`dindie-relatorio-${today()}.csv`, '﻿' + rows.map(r => r.map(q).join(';')).join('\n'), 'text/csv');
}
function doImport() { const f = $('#file'); f.value = ''; f.click(); }
$('#file').addEventListener('change', async e => {
  const file = e.target.files[0]; if (!file) return;
  let data; try { data = JSON.parse(await file.text()); } catch { return confirmBox('Arquivo inválido', 'Não consegui ler esse arquivo como backup do Dindie.', 'Ok', false); }
  if (!data || data.app !== 'dindie' || !data.cfg || !Array.isArray(data.transactions)) return confirmBox('Arquivo inválido', 'Esse arquivo não parece um backup do Dindie.', 'Ok', false);
  const list = data.transactions.filter(t => t && t.id && t.kind && Number.isFinite(t.amount) && validDate(t.date));
  if (!(await confirmBox('Restaurar este backup?', `Backup de ${fDate((data.exportedAt || '').slice(0, 10))} com ${list.length} registros. Ele vai substituir os ${S.tx.size} registros e ajustes atuais. Se quiser, exporte um backup atual antes.`, 'Restaurar', true))) return;
  try {
    toast('Restaurando…');
    for (const id of [...S.tx.keys()]) if (!list.some(t => t.id === id)) await Store.del('t_' + id);
    S.cfg = { ...defaultCfg(), ...data.cfg, kind: 'cfg' }; await saveCfg();
    for (const t of list) await Store.put('t_' + String(t.id).replace(/[^\w-]/g, ''), { ...t, id: String(t.id).replace(/[^\w-]/g, '') });
    if (S.mode === 'local') { S.tx.clear(); list.forEach(t => S.tx.set(t.id, t)); }
    render(); toast('Backup restaurado ♡');
  } catch (err) { confirmBox('A restauração parou no meio', 'Erro: ' + (err.message || err.code) + '. Tente importar o mesmo arquivo de novo.', 'Ok', false); }
});
async function doWipe() {
  if (!(await confirmBox('Apagar todos os dados?', 'Todos os registros, metas e ajustes serão apagados e o planejamento volta ao inicial. Isso não pode ser desfeito. Exporte um backup antes se quiser guardar algo.', 'Apagar tudo', true, 'APAGAR'))) return;
  try { for (const id of [...S.tx.keys()]) await Store.del('t_' + id); S.tx.clear(); S.cfg = defaultCfg(); await saveCfg(); render(); toast('Dados apagados'); } catch (e) { toast('Não consegui apagar tudo: ' + (e.message || e.code)); }
}

/* ---------- eventos ---------- */
document.addEventListener('click', async e => {
  const ed = e.target.closest('[data-edit]'); if (ed && !e.target.closest('.sheet')) { const t = S.tx.get(ed.dataset.edit); if (t) txForm(t.kind, t); return; }
  const sub = e.target.closest('[data-sub]'); if (sub) { location.hash = sub.dataset.sub === 'gastos' ? 'saidas' : sub.dataset.sub; UI.sub.saidas = sub.dataset.sub; render(); return; }
  const sg = e.target.closest('[data-sub-go]'); if (sg) { location.hash = sg.dataset.subGo; return; }
  const b = e.target.closest('[data-act]'); if (!b || (b.closest('.sheet') && !b.closest('.sheet [data-act]'))) return;
  const a = b.dataset.act, id = b.dataset.id;
  if (a === 'mprev' || a === 'mnext') { UI.month = addM(UI.month, a === 'mprev' ? -1 : 1); render(); }
  else if (a === 'hide') { S.cfg.hide = !S.cfg.hide; render(); saveCfg().catch(() => {}); }
  else if (a === 'new-in') txForm('in');
  else if (a === 'new-out') txForm('out');
  else if (a === 'new-goal') txForm('goal', null, { goalId: id || '', dir: 'in' });
  else if (a === 'withdraw') txForm('goal', null, { goalId: id, dir: 'out' });
  else if (a === 'pay-rec') payRec(id);
  else if (a === 'edit-rec') recForm(S.cfg.recurring.find(r => r.id === id));
  else if (a === 'new-rec') recForm();
  else if (a === 'edit-goal') goalForm(goalOf(id));
  else if (a === 'new-goalitem') goalForm();
  else if (a === 'edit-budget') budgetForm();
  else if (a === 'edit-card') cardForm(cardOf(id));
  else if (a === 'new-card') cardForm();
  else if (a === 'cardpay') txForm('cardpay', null, { cardId: id, amount: cardUsed(id) });
  else if (a === 'transfer') { if (S.cfg.accounts.length < 2) return confirmBox('Você tem uma conta só', 'Cadastre outra conta em Perfil, Contas, para registrar transferências entre elas.', 'Entendi', false); txForm('transfer'); }
  else if (a === 'toggle-period') { UI.filt.custom = !UI.filt.custom; if (UI.filt.custom && !UI.filt.from) { UI.filt.from = UI.month + '-01'; UI.filt.to = today(); } render(); }
  else if (a === 'onboard') onboardForm();
  else if (a === 'rename') openSheet(`<h2>Como posso te chamar?</h2><form id="rn" novalidate><label class="f"><span>Nome ou apelido</span><input class="inp" id="rv" maxlength="30" value="${esc(S.cfg.name)}" autofocus></label><div class="err" id="re"></div><button class="btn pri wide">Salvar</button></form>`, el => $('#rn', el).addEventListener('submit', async ev => { ev.preventDefault(); const v = $('#rv', el).value.trim(); if (!v) return $('#re', el).textContent = 'Escreva seu nome ou apelido.'; S.cfg.name = v; await saveCfg(); closeSheet(); render(); }));
  else if (a === 'cats') { const k = b.dataset.k; listEditor(k === 'in' ? 'Categorias de entradas' : 'Categorias de gastos', k === 'in' ? 'catsIn' : 'catsOut', cid => txs().some(t => t.cat === cid && t.kind === (k === 'in' ? 'in' : 'out')) || (k !== 'in' && S.cfg.recurring.some(r => r.cat === cid))); }
  else if (a === 'accounts') listEditor('Minhas contas', 'accounts', aid => txs().some(t => t.account === aid || t.from === aid || t.to === aid), '<p class="lbl">Só um nome para você reconhecer (ex.: Nubank, Carteira). Nada de número de conta ou senha.</p>');
  else if (a === 'export') doExport(); else if (a === 'import') doImport(); else if (a === 'csv') doCSV(); else if (a === 'wipe') doWipe();
});
document.addEventListener('change', e => {
  const f = UI.filt;
  if (e.target.id === 'fc') { f.cat = e.target.value; render(); } else if (e.target.id === 'fm') { f.method = e.target.value; render(); }
  else if (e.target.id === 'ff') { f.from = e.target.value; render(); } else if (e.target.id === 'ft') { f.to = e.target.value; render(); }
});
$('#fab').addEventListener('click', () => openSheet(`<h2>O que aconteceu?</h2><div style="display:grid;gap:10px"><button class="btn pri wide" data-q="in">+ Recebi dinheiro</button><button class="btn wide" data-q="out">− Registrei um gasto</button><button class="btn wide" data-q="goal">♡ Guardei dinheiro em uma meta</button></div>`, el => el.querySelectorAll('[data-q]').forEach(b => b.onclick = () => txForm(b.dataset.q, null, b.dataset.q === 'goal' ? { dir: 'in' } : {}))));
window.addEventListener('hashchange', () => { closeSheet(); render(); window.scrollTo(0, 0); });

/* ---------- início ---------- */
let rq = 0;
Store.init(() => { if (sheetEl && S.ready) return; cancelAnimationFrame(rq); rq = requestAnimationFrame(render); });
if (!(window.claude && window.claude.use) && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) { try { navigator.serviceWorker.register('sw.js').catch(() => {}); } catch {} }
window.__dindie = { S, monthStats, balanceAt, cardUsed, goalSaved, budgetTotal, budgetFor, plannedGoalMonth, goalSchedule, saveTx, delTx, parseMoney, recPaid };
}
