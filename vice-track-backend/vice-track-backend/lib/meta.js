// Sincroniza campanhas do Meta Ads via Graph API usando o token do próprio usuário.
// Variáveis: META_ACCESS_TOKEN, META_AD_ACCOUNT_ID (sem o prefixo act_), META_API_VERSION (opcional)

const V = process.env.META_API_VERSION || 'v21.0';

function actionVal(actions, types) {
  if (!Array.isArray(actions)) return 0;
  let total = 0;
  for (const a of actions) if (types.includes(a.action_type)) total += Number(a.value) || 0;
  return total;
}

async function graph(path, params) {
  const token = process.env.META_ACCESS_TOKEN;
  const qs = new URLSearchParams({ ...params, access_token: token });
  const res = await fetch(`https://graph.facebook.com/${V}/${path}?${qs}`);
  const json = await res.json();
  if (!res.ok || json.error) {
    throw new Error(json.error?.message || `Meta API HTTP ${res.status}`);
  }
  return json;
}

export function metaConfigured() {
  return Boolean(process.env.META_ACCESS_TOKEN && process.env.META_AD_ACCOUNT_ID);
}

export async function syncMeta(datePreset = 'today') {
  if (!metaConfigured()) {
    return { ok: false, error: 'Meta não configurado: defina META_ACCESS_TOKEN e META_AD_ACCOUNT_ID no .env' };
  }
  const account = String(process.env.META_AD_ACCOUNT_ID).replace(/^act_/, '');
  const fields = [
    'campaign_id', 'campaign_name', 'adset_id', 'adset_name', 'ad_id', 'ad_name',
    'spend', 'impressions', 'reach', 'clicks', 'inline_link_clicks', 'ctr', 'cpc', 'cpm',
    'actions', 'action_values',
  ].join(',');

  const campaigns = [];
  for (const level of ['campaign', 'adset', 'ad']) {
    let url = `act_${account}/insights`;
    let params = { level, fields, date_preset: datePreset, limit: '500' };
    let guard = 0;
    while (url && guard < 10) {
      guard++;
      const json = url.includes('https://')
        ? await (await fetch(url)).json()
        : await graph(url, params);
      if (json.error) throw new Error(json.error.message);
      for (const row of json.data || []) {
        campaigns.push({
          level,
          campaignId: row.campaign_id || null,
          campaignName: row.campaign_name || null,
          adsetId: row.adset_id || null,
          adsetName: row.adset_name || null,
          adId: row.ad_id || null,
          adName: row.ad_name || null,
          spend: Number(row.spend) || 0,
          impressions: Number(row.impressions) || 0,
          reach: Number(row.reach) || 0,
          clicks: Number(row.clicks) || 0,
          linkClicks: Number(row.inline_link_clicks) || 0,
          ctr: Number(row.ctr) || 0,
          cpc: Number(row.cpc) || 0,
          cpm: Number(row.cpm) || 0,
          metaPurchases: actionVal(row.actions, ['purchase', 'omni_purchase', 'offsite_conversion.fb_pixel_purchase']),
          metaRevenue: actionVal(row.action_values, ['purchase', 'omni_purchase', 'offsite_conversion.fb_pixel_purchase']),
          datePreset,
          syncedAt: new Date().toISOString(),
        });
      }
      url = json.paging?.next || null;
      params = {};
    }
  }
  return { ok: true, campaigns, syncedAt: new Date().toISOString() };
}
