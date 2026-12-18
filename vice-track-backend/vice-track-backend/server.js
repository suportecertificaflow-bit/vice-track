// Vice Track — backend de traqueamento Meta Ads (zero dependências, Node >= 18)
// Rotas:
//   GET  /                        painel
//   GET  /track.js                script de captura de UTMs para suas páginas
//   POST /webhook/:platform       webhook das plataformas de venda (hotmart, kiwify, kirvano, cakto, braip, perfectpay, generic)
//   POST /api/events              eventos do script (pageview, initiate_checkout, click)
//   GET  /api/dashboard           KPIs + campanhas com atribuição + vendas recentes
//   GET  /api/campaigns           campanhas sincronizadas do Meta
//   POST /api/meta/sync           sincroniza agora com o Meta (requer META_ACCESS_TOKEN)
//   POST /api/campaigns/import    importa campanhas manualmente (JSON) — útil para testes/sem token
//   GET  /api/sales               vendas recebidas
//   GET  /api/export/sales.csv | /api/export/campaigns.csv
//   GET  /api/health

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeSale } from './lib/normalize.js';
import { INDEX_HTML, TRACK_JS } from './lib/assets.js';
import { syncMeta, metaConfigured } from './lib/meta.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'db.json');
const PORT = Number(process.env.PORT) || 8787;

// Armazenamento: Upstash Redis (recomendado na Vercel, onde o disco é temporário)
// ou arquivo local (Railway/Render/VPS/local).
const UPSTASH_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
const DB_KEY = 'vicetrack:db';
const emptyDb = () => ({ sales: [], events: [], campaigns: [], meta: { lastSync: null, error: null, configured: false } });

async function upstash(command) {
  const res = await fetch(UPSTASH_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  });
  const json = await res.json();
  if (!res.ok || json.error) throw new Error(json.error || `Upstash HTTP ${res.status}`);
  return json.result;
}

let db = null;
async function ensureDb() {
  if (db) return db;
  if (UPSTASH_URL && UPSTASH_TOKEN) {
    try {
      const raw = await upstash(['GET', DB_KEY]);
      db = raw ? JSON.parse(raw) : emptyDb();
    } catch { db = emptyDb(); }
  } else {
    try { db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8')); }
    catch { db = emptyDb(); }
  }
  db.meta.configured = metaConfigured();
  return db;
}
async function saveDb() {
  if (UPSTASH_URL && UPSTASH_TOKEN) {
    await upstash(['SET', DB_KEY, JSON.stringify(db)]);
  } else {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
  }
}

function norm(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

function attribute() {
  // atribui vendas aprovadas às campanhas por utm_campaign = campaign_id, senão por nome
  const byId = new Map();
  const byName = new Map();
  for (const c of db.campaigns.filter((x) => x.level === 'campaign')) {
    if (c.campaignId) byId.set(String(c.campaignId), c);
    if (c.campaignName) byName.set(norm(c.campaignName), c);
  }
  const stats = new Map();
  const ensure = (key, base) => {
    if (!stats.has(key)) stats.set(key, { ...base, sales: 0, revenue: 0, refunds: 0, pending: 0, checkouts: 0, pageviews: 0 });
    return stats.get(key);
  };
  for (const c of db.campaigns.filter((x) => x.level === 'campaign')) {
    ensure(c.campaignId || norm(c.campaignName), {
      campaignId: c.campaignId, campaignName: c.campaignName, spend: c.spend || 0,
      impressions: c.impressions || 0, clicks: c.clicks || 0, linkClicks: c.linkClicks || 0,
      ctr: c.ctr || 0, cpc: c.cpc || 0, cpm: c.cpm || 0,
    });
  }
  const match = (utms) => {
    if (!utms) return null;
    const uc = utms.utm_campaign;
    if (uc && byId.has(String(uc))) return byId.get(String(uc)).campaignId;
    if (uc && byName.has(norm(uc))) return byName.get(norm(uc)).campaignId || norm(uc);
    return null;
  };
  let unattributed = { sales: 0, revenue: 0 };
  for (const s of db.sales) {
    const key = match(s.utms);
    if (!key) {
      if (s.status === 'approved') { unattributed.sales++; unattributed.revenue += s.value; }
      continue;
    }
    const st = ensure(key, { campaignId: key, campaignName: s.utms.utm_campaign, spend: 0, impressions: 0, clicks: 0, linkClicks: 0, ctr: 0, cpc: 0, cpm: 0 });
    if (s.status === 'approved') { st.sales++; st.revenue += s.value; }
    else if (s.status === 'refunded') { st.refunds++; st.revenue -= s.value; }
    else if (s.status === 'pending') { st.pending++; }
  }
  for (const e of db.events) {
    const key = match(e.utms);
    if (!key || !stats.has(key)) continue;
    const st = stats.get(key);
    if (e.type === 'initiate_checkout') st.checkouts++;
    if (e.type === 'pageview') st.pageviews++;
  }
  const campaigns = [...stats.values()].map((c) => ({
    ...c,
    cpa: c.sales > 0 ? round2(c.spend / c.sales) : null,
    roas: c.spend > 0 ? round2(c.revenue / c.spend) : null,
    profit: round2(c.revenue - c.spend),
    revenue: round2(c.revenue),
    spend: round2(c.spend),
  })).sort((a, b) => b.spend - a.spend);
  return { campaigns, unattributed: { sales: unattributed.sales, revenue: round2(unattributed.revenue) } };
}

const round2 = (n) => Math.round(n * 100) / 100;

function dashboard() {
  const { campaigns, unattributed } = attribute();
  const approved = db.sales.filter((s) => s.status === 'approved');
  const refunded = db.sales.filter((s) => s.status === 'refunded');
  const revenue = round2(approved.reduce((a, s) => a + s.value, 0) - refunded.reduce((a, s) => a + s.value, 0));
  const spend = round2(campaigns.reduce((a, c) => a + c.spend, 0));
  const salesCount = approved.length;
  const byPlatform = {};
  for (const s of approved) byPlatform[s.platform] = round2((byPlatform[s.platform] || 0) + s.value);
  const byProduct = {};
  for (const s of approved) byProduct[s.product] = round2((byProduct[s.product] || 0) + s.value);
  return {
    kpis: {
      spend, revenue, profit: round2(revenue - spend),
      sales: salesCount, refunds: refunded.length,
      roas: spend > 0 ? round2(revenue / spend) : null,
      cpa: salesCount > 0 ? round2(spend / salesCount) : null,
      ticket: salesCount > 0 ? round2(revenue / salesCount) : null,
      checkouts: db.events.filter((e) => e.type === 'initiate_checkout').length,
      pageviews: db.events.filter((e) => e.type === 'pageview').length,
    },
    campaigns,
    unattributed,
    byPlatform, byProduct,
    recentSales: [...db.sales].slice(-30).reverse().map(({ raw, ...s }) => s),
    meta: db.meta,
    generatedAt: new Date().toISOString(),
  };
}

async function maybeSync() {
  // Na Vercel Hobby o cron roda 1x/dia; então sincronizamos sob demanda:
  // se a última sincronização tem mais de 5 min, atualiza antes de responder.
  if (!metaConfigured()) return;
  const last = db.meta.lastSync ? Date.parse(db.meta.lastSync) : 0;
  if (Date.now() - last > 5 * 60 * 1000) await doSync();
}

async function doSync() {
  try {
    const r = await syncMeta(process.env.META_DATE_PRESET || 'today');
    if (r.ok) {
      db.campaigns = r.campaigns;
      db.meta = { lastSync: r.syncedAt, error: null, configured: true };
    } else {
      db.meta = { lastSync: db.meta.lastSync, error: r.error, configured: false };
    }
  } catch (e) {
    db.meta = { lastSync: db.meta.lastSync, error: String(e.message || e), configured: metaConfigured() };
  }
  await saveDb();
  return db.meta;
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 5_000_000) req.destroy(); });
    req.on('end', () => {
      try { resolve(JSON.parse(data || '{}')); }
      catch {
        try { resolve(Object.fromEntries(new URLSearchParams(data))); } catch { resolve({}); }
      }
    });
  });
}
function authorized(req) {
  const token = process.env.TRACK_TOKEN;
  if (!token) return true;
  return req.headers['x-track-token'] === token || req.headers.authorization === `Bearer ${token}`;
}

export async function handler(req, res) {
  try {
    await route(req, res);
  } catch (e) {
    console.error('Vice Track erro:', e);
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: String(e && e.message || e) });
    else res.end();
  }
}

async function route(req, res) {
  await ensureDb();
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, X-Track-Token, Authorization', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' });
    return res.end();
  }

  if (p === '/' || p === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(INDEX_HTML);
  }
  if (p === '/track.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    return res.end(TRACK_JS);
  }
  if (p === '/api/health') return sendJson(res, 200, { ok: true, metaConfigured: metaConfigured(), storage: (UPSTASH_URL && UPSTASH_TOKEN) ? 'upstash' : 'file', sales: db.sales.length, campaigns: db.campaigns.length });

  const webhookMatch = p.match(/^\/webhook\/([a-z0-9_-]+)$/i);
  if (webhookMatch && req.method === 'POST') {
    const secret = process.env.WEBHOOK_SECRET;
    if (secret && url.searchParams.get('secret') !== secret && req.headers['x-webhook-secret'] !== secret) {
      return sendJson(res, 401, { ok: false, error: 'secret inválido' });
    }
    const body = await readBody(req);
    const sale = normalizeSale(webhookMatch[1], body);
    const idx = db.sales.findIndex((s) => s.id === sale.id);
    if (idx >= 0) db.sales[idx] = { ...db.sales[idx], ...sale, createdAt: db.sales[idx].createdAt, updatedAt: new Date().toISOString() };
    else db.sales.push(sale);
    await saveDb();
    return sendJson(res, 200, { ok: true, id: sale.id, status: sale.status, attributedTo: sale.utms.utm_campaign || null });
  }

  if (p === '/api/events' && req.method === 'POST') {
    const body = await readBody(req);
    db.events.push({ type: String(body.type || 'pageview'), utms: body.utms || {}, url: body.url || null, ts: new Date().toISOString() });
    if (db.events.length > 20000) db.events = db.events.slice(-20000);
    await saveDb();
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/dashboard') { await maybeSync(); return sendJson(res, 200, dashboard()); }
  if (p === '/api/cron/sync') {
    const secret = process.env.CRON_SECRET;
    if (secret && req.headers.authorization !== `Bearer ${secret}` && url.searchParams.get('secret') !== secret) return sendJson(res, 401, { ok: false, error: 'não autorizado' });
    const meta = await doSync();
    return sendJson(res, meta.error ? 400 : 200, { ok: !meta.error, meta });
  }
  if (p === '/api/campaigns') return sendJson(res, 200, { campaigns: attribute().campaigns, meta: db.meta });
  if (p === '/api/sales') return sendJson(res, 200, { sales: [...db.sales].slice(-200).reverse().map(({ raw, ...s }) => s) });

  if (p === '/api/meta/sync' && req.method === 'POST') {
    if (!authorized(req)) return sendJson(res, 401, { ok: false, error: 'não autorizado' });
    const meta = await doSync();
    return sendJson(res, meta.error ? 400 : 200, { ok: !meta.error, meta });
  }
  if (p === '/api/campaigns/import' && req.method === 'POST') {
    if (!authorized(req)) return sendJson(res, 401, { ok: false, error: 'não autorizado' });
    const body = await readBody(req);
    const list = Array.isArray(body.campaigns) ? body.campaigns : [];
    db.campaigns = list.map((c) => ({ level: 'campaign', ...c }));
    await saveDb();
    return sendJson(res, 200, { ok: true, imported: db.campaigns.length });
  }
  if (p === '/api/export/sales.csv') {
    const rows = [['data', 'plataforma', 'transacao', 'status', 'produto', 'valor', 'comprador', 'email', 'utm_source', 'utm_campaign', 'utm_content', 'utm_term']];
    for (const s of db.sales) rows.push([s.createdAt, s.platform, s.txId, s.status, s.product, s.value, s.buyerName, s.buyerEmail, s.utms.utm_source, s.utms.utm_campaign, s.utms.utm_content, s.utms.utm_term]);
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="vendas.csv"' });
    return res.end(rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n'));
  }
  if (p === '/api/export/campaigns.csv') {
    const rows = [['campanha_id', 'campanha', 'gasto', 'impressoes', 'cliques', 'ctr', 'cpc', 'vendas', 'receita', 'cpa', 'roas', 'lucro']];
    for (const c of attribute().campaigns) rows.push([c.campaignId, c.campaignName, c.spend, c.impressions, c.clicks, c.ctr, c.cpc, c.sales, c.revenue, c.cpa, c.roas, c.profit]);
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="campanhas.csv"' });
    return res.end(rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n'));
  }
  return sendJson(res, 404, { ok: false, error: 'rota não encontrada' });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  http.createServer(handler).listen(PORT, () => {
    console.log(`Vice Track rodando em http://localhost:${PORT}`);
    console.log(metaConfigured() ? 'Meta: configurado' : 'Meta: NÃO configurado (defina META_ACCESS_TOKEN e META_AD_ACCOUNT_ID)');
  });
  const minutes = Number(process.env.META_POLL_MINUTES) || 5;
  if (metaConfigured()) {
    doSync();
    setInterval(doSync, minutes * 60 * 1000);
  }
}
