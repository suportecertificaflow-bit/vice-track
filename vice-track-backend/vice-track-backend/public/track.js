/* Vice Track — script de UTMs
   Instalação: <script src="https://SEU-DOMINIO/track.js" data-endpoint="https://SEU-DOMINIO"></script>
   O que faz:
   - Captura utm_*, src, sck e fbclid da URL e guarda por 30 dias (cookie + localStorage)
   - Anexa as UTMs automaticamente em todos os links de checkout da página
   - Envia pageview e initiate_checkout para o painel
   - Expõe window.ViceTrack.getUTMs() e window.ViceTrack.checkoutUrl(url)
*/
(function () {
  var script = document.currentScript;
  var ENDPOINT = (script && script.getAttribute('data-endpoint')) || '';
  var KEYS = ['utm_source','utm_medium','utm_campaign','utm_content','utm_term','src','sck','fbclid'];
  var CHECKOUT_HINTS = ['checkout','pay.','hotmart','kiwify','kirvano','cakto','braip','perfectpay','ggcheckout','monetizze','eduzz','cartpanda','yampi'];

  function readStored() {
    try { return JSON.parse(localStorage.getItem('vicetrack_utms') || '{}'); } catch (e) { return {}; }
  }
  function store(utms) {
    try { localStorage.setItem('vicetrack_utms', JSON.stringify(utms)); } catch (e) {}
    var exp = new Date(Date.now() + 30 * 864e5).toUTCString();
    document.cookie = 'vicetrack_utms=' + encodeURIComponent(JSON.stringify(utms)) + '; expires=' + exp + '; path=/; SameSite=Lax';
  }
  function fromUrl() {
    var q = new URLSearchParams(location.search), out = {};
    KEYS.forEach(function (k) { var v = q.get(k); if (v) out[k] = v; });
    return out;
  }
  var utms = Object.assign({}, readStored(), fromUrl());
  if (Object.keys(fromUrl()).length) store(utms);

  function append(url) {
    try {
      var u = new URL(url, location.href);
      KEYS.forEach(function (k) { if (utms[k] && !u.searchParams.get(k)) u.searchParams.set(k, utms[k]); });
      if (utms.utm_campaign && !u.searchParams.get('src')) u.searchParams.set('src', utms.utm_campaign);
      return u.toString();
    } catch (e) { return url; }
  }
  function isCheckout(href) {
    var h = String(href || '').toLowerCase();
    return CHECKOUT_HINTS.some(function (x) { return h.indexOf(x) !== -1; });
  }
  function decorate() {
    document.querySelectorAll('a[href]').forEach(function (a) {
      if (isCheckout(a.href)) a.href = append(a.href);
    });
  }
  function send(type) {
    if (!ENDPOINT) return;
    var payload = JSON.stringify({ type: type, utms: utms, url: location.href });
    if (navigator.sendBeacon) navigator.sendBeacon(ENDPOINT + '/api/events', new Blob([payload], { type: 'application/json' }));
    else fetch(ENDPOINT + '/api/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, keepalive: true }).catch(function () {});
  }
  document.addEventListener('click', function (ev) {
    var a = ev.target.closest && ev.target.closest('a[href]');
    if (a && isCheckout(a.href)) send('initiate_checkout');
  }, true);

  window.ViceTrack = { getUTMs: function () { return Object.assign({}, utms); }, checkoutUrl: append, track: send };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', decorate); else decorate();
  send('pageview');
})();
