// Normaliza webhooks das principais plataformas de venda BR para um formato único.
// Formato de saída (sale):
// { id, platform, txId, status, product, value, currency, buyerName, buyerEmail,
//   utms: {utm_source, utm_medium, utm_campaign, utm_content, utm_term, src, sck, fbclid},
//   createdAt, raw }

function pick(obj, paths) {
  for (const p of paths) {
    let cur = obj;
    for (const k of p.split('.')) {
      if (cur == null) break;
      cur = cur[k];
    }
    if (cur !== undefined && cur !== null && cur !== '') return cur;
  }
  return undefined;
}

function findUtms(obj, found = {}) {
  if (!obj || typeof obj !== 'object') return found;
  for (const [k, v] of Object.entries(obj)) {
    const key = k.toLowerCase();
    if (['utm_source','utm_medium','utm_campaign','utm_content','utm_term','src','sck','fbclid','xcod'].includes(key)) {
      if (found[key] === undefined && (typeof v === 'string' || typeof v === 'number')) found[key] = String(v);
    }
    if (typeof v === 'string' && v.includes('utm_')) {
      try {
        const u = new URL(v.startsWith('http') ? v : 'https://x.local/?' + v.replace(/^\?/, ''));
        for (const p of ['utm_source','utm_medium','utm_campaign','utm_content','utm_term','src','sck','fbclid']) {
          const val = u.searchParams.get(p);
          if (val && found[p] === undefined) found[p] = val;
        }
      } catch {}
    }
    if (v && typeof v === 'object') findUtms(v, found);
  }
  return found;
}

function mapStatus(raw) {
  const s = String(raw || '').toLowerCase();
  if (/(approved|paid|complete|completed|aprovad|pago|concluid|active|assinatura_ativa)/.test(s)) return 'approved';
  if (/(refund|reembols|chargeback|estorn|dispute)/.test(s)) return 'refunded';
  if (/(cancel|recusad|refused|failed|expired|expirad)/.test(s)) return 'canceled';
  if (/(pending|waiting|aguard|boleto|pix_gerado|created|initiated)/.test(s)) return 'pending';
  return s || 'pending';
}

function money(v, divideBy100) {
  if (v === undefined || v === null) return 0;
  const n = typeof v === 'string' ? parseFloat(v.replace(/\./g, '').replace(',', '.')) || parseFloat(v) || 0 : Number(v) || 0;
  return divideBy100 ? n / 100 : n;
}

export function normalizeSale(platform, body) {
  const p = String(platform || 'generic').toLowerCase();
  const b = body || {};
  let txId, statusRaw, product, value, currency, buyerName, buyerEmail;

  if (p === 'hotmart') {
    txId = pick(b, ['data.purchase.transaction', 'data.purchase.order_ref', 'id']);
    statusRaw = pick(b, ['data.purchase.status', 'event']);
    product = pick(b, ['data.product.name']);
    value = money(pick(b, ['data.purchase.price.value', 'data.purchase.full_price.value']));
    currency = pick(b, ['data.purchase.price.currency_value', 'data.purchase.price.currency']) || 'BRL';
    buyerName = pick(b, ['data.buyer.name']);
    buyerEmail = pick(b, ['data.buyer.email']);
  } else if (p === 'kiwify') {
    txId = pick(b, ['order.id', 'order_id', 'id']);
    statusRaw = pick(b, ['order.status', 'status', 'webhook_event_type', 'event']);
    product = pick(b, ['Product.name', 'product.name', 'order.product_name']);
    value = money(pick(b, ['order.total_amount', 'total_amount', 'order.amount']), true);
    currency = 'BRL';
    buyerName = pick(b, ['Customer.name', 'customer.name', 'order.customer_name']);
    buyerEmail = pick(b, ['Customer.email', 'customer.email', 'order.customer_email']);
  } else if (p === 'kirvano') {
    txId = pick(b, ['sale_id', 'id', 'checkout_id']);
    statusRaw = pick(b, ['status', 'event', 'type']);
    product = pick(b, ['products.0.name', 'product.name', 'offer.name']);
    value = money(pick(b, ['total_price', 'total', 'amount', 'products.0.price']));
    currency = 'BRL';
    buyerName = pick(b, ['customer.name', 'buyer.name']);
    buyerEmail = pick(b, ['customer.email', 'buyer.email']);
  } else if (p === 'cakto') {
    txId = pick(b, ['data.id', 'id', 'data.refId']);
    statusRaw = pick(b, ['data.status', 'event', 'status']);
    product = pick(b, ['data.product.name', 'data.offer.name']);
    value = money(pick(b, ['data.amount', 'data.total', 'amount']), true);
    currency = 'BRL';
    buyerName = pick(b, ['data.customer.name', 'customer.name']);
    buyerEmail = pick(b, ['data.customer.email', 'customer.email']);
  } else if (p === 'braip') {
    txId = pick(b, ['trans_code', 'trans_id', 'id']);
    statusRaw = pick(b, ['trans_status', 'status']);
    product = pick(b, ['product_name', 'prod_name']);
    value = money(pick(b, ['trans_value', 'value', 'amount']));
    currency = 'BRL';
    buyerName = pick(b, ['client_name', 'buyer_name']);
    buyerEmail = pick(b, ['client_email', 'buyer_email']);
  } else if (p === 'perfectpay') {
    txId = pick(b, ['code', 'sale_code', 'id']);
    statusRaw = pick(b, ['sale_status_enum', 'status', 'event']);
    product = pick(b, ['product.name', 'product_name']);
    value = money(pick(b, ['sale_amount', 'amount', 'total_amount']));
    currency = 'BRL';
    buyerName = pick(b, ['customer.full_name', 'customer.name']);
    buyerEmail = pick(b, ['customer.email']);
  } else {
    // genérico / GGCheckout / outras: tenta os campos mais comuns
    txId = pick(b, ['transaction_id', 'tx_id', 'order_id', 'id', 'code', 'data.id', 'data.transaction_id']);
    statusRaw = pick(b, ['status', 'event', 'type', 'data.status', 'payment_status']);
    product = pick(b, ['product_name', 'product.name', 'data.product.name', 'offer.name', 'item_name']);
    value = money(pick(b, ['amount', 'value', 'total', 'price', 'data.amount', 'data.total', 'sale_amount']));
    currency = pick(b, ['currency', 'data.currency']) || 'BRL';
    buyerName = pick(b, ['buyer_name', 'customer.name', 'customer.full_name', 'data.customer.name', 'name']);
    buyerEmail = pick(b, ['buyer_email', 'customer.email', 'data.customer.email', 'email']);
  }

  const utms = findUtms(b);
  return {
    id: `${p}:${txId || Date.now()}`,
    platform: p,
    txId: txId ? String(txId) : null,
    status: mapStatus(statusRaw),
    statusRaw: statusRaw ? String(statusRaw) : null,
    product: product ? String(product) : 'Produto sem nome',
    value: Math.round(value * 100) / 100,
    currency,
    buyerName: buyerName ? String(buyerName) : null,
    buyerEmail: buyerEmail ? String(buyerEmail) : null,
    utms,
    createdAt: new Date().toISOString(),
    raw: b,
  };
}
