# Vice Track — sua plataforma particular de traqueamento Meta Ads

Painel estilo UTMFY com tema Vice City (GTA VI): campanhas do Meta em tempo real, gastos, vendas por webhook, atribuição por UTM, ROAS/CPA/lucro por campanha, script de UTMs e gerador de links. Sem mensalidade de ferramenta de terceiros — roda no seu servidor.

## O que já funciona

- **Meta Ads em tempo real**: sincroniza campanhas, conjuntos e anúncios (gasto, impressões, cliques, CTR, CPC, CPM) a cada 5 minutos via Graph API.
- **Webhooks de vendas**: Hotmart, Kiwify, Kirvano, Cakto, Braip, PerfectPay e genérico (GGCheckout e outras via `/webhook/generic`).
- **Atribuição automática**: venda com `utm_campaign={{campaign.id}}` casa sozinha com a campanha; sem ID, casa pelo nome.
- **Script de UTMs** (`/track.js`): captura UTMs/fbclid, guarda 30 dias, anexa nos links de checkout e manda pageview/checkout pro painel.
- **KPIs**: gasto, receita, lucro, vendas, ROAS, CPA, ticket, checkouts — por campanha e geral.
- **Exportação CSV** de vendas e campanhas.

## Passo 1 — Subir o servidor (escolha um)

**Vercel (grátis, recomendado para começar):**
1. Crie o banco grátis: na Vercel, **Storage → Create → Upstash Redis** (ou em upstash.com). Guarde `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN` — na Vercel o disco é temporário, então o banco precisa ser esse.
2. Suba esta pasta: pelo site da Vercel, **Add New → Project** e importe do GitHub (crie um repositório e faça upload dos arquivos), ou pelo terminal com `npx vercel deploy --prod` dentro da pasta.
3. Em **Settings → Environment Variables**, cadastre as variáveis do `.env.example` (Meta, Upstash e segredos) e faça um **Redeploy**.
4. Abra `https://SEU-PROJETO.vercel.app/api/health` — tem que responder `{"ok":true,...,"storage":"upstash"}`.

> No plano Hobby o agendamento da Vercel roda 1x/dia, então o Vice Track sincroniza o Meta **sob demanda**: toda vez que o painel pede os dados e a última sincronização tem mais de 5 minutos, ele atualiza na hora. Na prática, com o painel aberto, os números ficam sempre frescos.

**Railway ou Render:**
1. Crie um projeto novo apontando para esta pasta (ou suba o zip).
2. Comando de start: `node server.js` (já está no package.json).
3. Cadastre as variáveis do `.env.example` no painel da hospedagem. (Nessas o banco em arquivo funciona, Upstash é opcional.)

**VPS/Docker:** `docker build -t vice-track . && docker run -p 8787:8787 --env-file .env vice-track`

**Local (teste):** `node server.js` → http://localhost:8787

## Passo 2 — Conectar o Meta Ads

1. Business Manager → **Configurações do negócio → Usuários → Usuários do sistema** → criar usuário com acesso à sua conta de anúncios.
2. Gerar token com permissão **ads_read** (token de longa duração).
3. No servidor: `META_ACCESS_TOKEN=<token>` e `META_AD_ACCOUNT_ID=<id sem act_>`.
4. Abra o painel e clique **Sincronizar Meta**. Depois ele atualiza sozinho a cada `META_POLL_MINUTES`.

## Passo 3 — UTMs nos anúncios

No Gerenciador de Anúncios, em cada anúncio → **Parâmetros de URL**, cole:

```
utm_source=facebook&utm_medium=cpc&utm_campaign={{campaign.id}}&utm_content={{ad.id}}&utm_term={{adset.id}}&placement={{placement}}
```

O gerador dentro do painel monta o link completo para você.

## Passo 4 — Script na sua página de vendas

Cole antes do `</body>` (o painel gera com seu domínio):

```html
<script src="https://SEU-DOMINIO/track.js" data-endpoint="https://SEU-DOMINIO"></script>
```

## Passo 5 — Webhook na plataforma de vendas

Cadastre a URL da sua plataforma (o painel lista todas, prontas para copiar):

- Hotmart: `https://SEU-DOMINIO/webhook/hotmart`
- Kiwify: `https://SEU-DOMINIO/webhook/kiwify`
- Kirvano: `https://SEU-DOMINIO/webhook/kirvano`
- Cakto: `https://SEU-DOMINIO/webhook/cakto`
- Braip: `https://SEU-DOMINIO/webhook/braip`
- PerfectPay: `https://SEU-DOMINIO/webhook/perfectpay`
- Outras/GGCheckout: `https://SEU-DOMINIO/webhook/generic`

Ative os eventos de venda aprovada, reembolso e chargeback. Se definir `WEBHOOK_SECRET`, adicione `?secret=SEU_SEGREDO` no fim da URL.

## Teste rápido (sem Meta)

```bash
# importa uma campanha fake
curl -X POST localhost:8787/api/campaigns/import -H 'Content-Type: application/json' -d '{"campaigns":[{"campaignId":"123","campaignName":"[CBO] Oferta Teste","spend":100,"impressions":5000,"clicks":120,"ctr":2.4,"cpc":0.83,"cpm":20}]}'

# simula uma venda Kiwify atribuída à campanha 123
curl -X POST localhost:8787/webhook/kiwify -H 'Content-Type: application/json' -d '{"order":{"id":"t1","status":"paid","total_amount":4990},"Product":{"name":"Oferta Teste"},"Customer":{"name":"Cliente","email":"c@c.com"},"utm_campaign":"123","utm_source":"facebook"}'

curl localhost:8787/api/dashboard
```

## Conferência importante na primeira venda real

Cada plataforma manda o valor num formato (Kiwify/Cakto em centavos, Hotmart/Braip/PerfectPay em reais). O normalizador já trata isso, mas **confira o valor da primeira venda real no painel** — se vier 100x maior/menor, me avise que ajusto o divisor da sua plataforma.

## Limites honestos

- Banco: Upstash Redis na Vercel ou arquivo JSON em servidor próprio — ótimo para operação low ticket; se passar de dezenas de milhares de vendas/mês, migramos para Postgres.
- O Meta entrega insights com alguns minutos de atraso (limite da própria Meta) — "tempo real" aqui = sincronização a cada 5 min (agendada em servidor próprio; sob demanda na Vercel).
- Atribuição é por UTM (last-click de 30 dias no script), igual às ferramentas do mercado.
