const express = require('express');
const cors    = require('cors');
const fetch   = require('node-fetch');

const app = express();
app.use(express.json());
app.use(cors({ origin: '*' }));

// ── Variáveis de ambiente (configuradas no Render) ──
const CLIENT_ID     = process.env.ML_CLIENT_ID     || '';
const CLIENT_SECRET = process.env.ML_CLIENT_SECRET || '';
const REDIRECT_URI  = process.env.ML_REDIRECT_URI  || '';

// Armazena tokens em memória (Render mantém o processo ativo)
// Para produção robusta, usar Redis ou banco — aqui é suficiente para uso pessoal
let tokenStore = {
  access_token:  null,
  refresh_token: null,
  expires_at:    0,
  user_id:       null,
};

// ── Utilitários ──
async function mlFetch(path, opts = {}) {
  const token = await getValidToken();
  const res = await fetch(`https://api.mercadolivre.com.br${path}`, {
    ...opts,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(opts.headers || {}) }
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || `ML API error ${res.status}`);
  }
  return res.json();
}

async function getValidToken() {
  if (!tokenStore.access_token) throw new Error('Não autenticado. Faça login pelo dashboard.');
  // renova se expirar em menos de 5 minutos
  if (Date.now() > tokenStore.expires_at - 300_000) {
    await refreshToken();
  }
  return tokenStore.access_token;
}

async function refreshToken() {
  const res = await fetch('https://api.mercadolivre.com.br/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type:    'refresh_token',
      client_id:     CLIENT_ID,
      client_secret: CLIENT_SECRET,
      refresh_token: tokenStore.refresh_token,
    })
  });
  const data = await res.json();
  if (!data.access_token) throw new Error('Falha ao renovar token: ' + JSON.stringify(data));
  tokenStore.access_token  = data.access_token;
  tokenStore.refresh_token = data.refresh_token || tokenStore.refresh_token;
  tokenStore.expires_at    = Date.now() + (data.expires_in * 1000);
  console.log('[token] renovado, expira em', new Date(tokenStore.expires_at).toISOString());
}

// ════════════════════════════════════════
//  ROTAS
// ════════════════════════════════════════

// Health check
app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    autenticado: !!tokenStore.access_token,
    user_id: tokenStore.user_id,
    expira_em: tokenStore.expires_at ? new Date(tokenStore.expires_at).toISOString() : null
  });
});

// ── 1. URL de login ML ──
app.get('/auth/url', (req, res) => {
  const url = `https://auth.mercadolivre.com.br/authorization?response_type=code&client_id=${CLIENT_ID}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}`;
  res.json({ url });
});

// ── 2. Callback OAuth (ML redireciona aqui com ?code=...) ──
app.get('/auth/callback', async (req, res) => {
  const { code } = req.query;
  if (!code) return res.status(400).json({ error: 'Code não informado' });
  try {
    const r = await fetch('https://api.mercadolivre.com.br/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type:   'authorization_code',
        client_id:    CLIENT_ID,
        client_secret: CLIENT_SECRET,
        code,
        redirect_uri: REDIRECT_URI,
      })
    });
    const data = await r.json();
    if (!data.access_token) throw new Error(JSON.stringify(data));
    tokenStore.access_token  = data.access_token;
    tokenStore.refresh_token = data.refresh_token;
    tokenStore.expires_at    = Date.now() + (data.expires_in * 1000);
    tokenStore.user_id       = data.user_id;
    console.log('[auth] login OK, user_id:', data.user_id);
    // redireciona de volta para o dashboard com sucesso
    res.redirect(REDIRECT_URI.replace('/auth/callback','') + '?ml_auth=ok');
  } catch (err) {
    console.error('[auth] erro:', err.message);
    res.redirect(REDIRECT_URI.replace('/auth/callback','') + '?ml_auth=erro&msg=' + encodeURIComponent(err.message));
  }
});

// ── 3. Status da autenticação ──
app.get('/auth/status', (req, res) => {
  res.json({
    autenticado: !!tokenStore.access_token,
    user_id: tokenStore.user_id,
    expira_em: tokenStore.expires_at ? new Date(tokenStore.expires_at).toISOString() : null
  });
});

// ── 4. Logout ──
app.post('/auth/logout', (req, res) => {
  tokenStore = { access_token: null, refresh_token: null, expires_at: 0, user_id: null };
  res.json({ ok: true });
});

// ── 5. PEDIDOS (vendas realizadas) ──
app.get('/pedidos', async (req, res) => {
  try {
    const { dias = 30, offset = 0, limit = 50 } = req.query;
    const dataInicio = new Date(Date.now() - dias * 86400000).toISOString().split('T')[0];
    const uid = tokenStore.user_id;

    const data = await mlFetch(
      `/orders/search?seller=${uid}&order.date_created.from=${dataInicio}T00:00:00.000-03:00&sort=date_desc&offset=${offset}&limit=${limit}`
    );

    const pedidos = (data.results || []).map(o => ({
      id:         o.id,
      data:       o.date_created?.slice(0,10),
      status:     o.status,
      total:      o.total_amount,
      itens:      (o.order_items || []).map(i => ({
        titulo:    i.item?.title,
        sku:       i.item?.seller_sku,
        quantidade: i.quantity,
        preco:     i.unit_price,
      })),
      comprador:  o.buyer?.nickname,
      envio_id:   o.shipping?.id,
    }));

    res.json({ total: data.paging?.total || 0, pedidos });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── 6. ANÚNCIOS ──
app.get('/anuncios', async (req, res) => {
  try {
    const { status = 'active', offset = 0, limit = 50 } = req.query;
    const uid = tokenStore.user_id;

    // busca IDs
    const search = await mlFetch(
      `/users/${uid}/items/search?status=${status}&offset=${offset}&limit=${limit}`
    );
    const ids = search.results || [];
    if (!ids.length) return res.json({ total: search.paging?.total || 0, anuncios: [] });

    // busca detalhes em lote
    const details = await mlFetch(`/items?ids=${ids.join(',')}&attributes=id,title,price,available_quantity,status,permalink,thumbnail,seller_sku,category_id`);

    const anuncios = details
      .filter(d => d.code === 200)
      .map(d => ({
        id:          d.body.id,
        titulo:      d.body.title,
        preco:       d.body.price,
        estoque:     d.body.available_quantity,
        status:      d.body.status,
        sku:         d.body.seller_sku,
        url:         d.body.permalink,
        thumbnail:   d.body.thumbnail,
      }));

    res.json({ total: search.paging?.total || 0, anuncios });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── 7. RESUMO GERAL ──
app.get('/resumo', async (req, res) => {
  try {
    const { dias = 30 } = req.query;
    const uid = tokenStore.user_id;
    const dataInicio = new Date(Date.now() - dias * 86400000).toISOString().split('T')[0];

    const [pedidosData, ativosData, pausadosData] = await Promise.all([
      mlFetch(`/orders/search?seller=${uid}&order.date_created.from=${dataInicio}T00:00:00.000-03:00&order.status=paid&limit=1`),
      mlFetch(`/users/${uid}/items/search?status=active&limit=1`),
      mlFetch(`/users/${uid}/items/search?status=paused&limit=1`),
    ]);

    // faturamento dos últimos N dias (soma dos pagos)
    const pedidosPagos = await mlFetch(
      `/orders/search?seller=${uid}&order.date_created.from=${dataInicio}T00:00:00.000-03:00&order.status=paid&limit=50`
    );
    const faturamento = (pedidosPagos.results || []).reduce((s, o) => s + (o.total_amount || 0), 0);

    res.json({
      anuncios_ativos:  ativosData.paging?.total  || 0,
      anuncios_pausados: pausadosData.paging?.total || 0,
      pedidos_pagos:    pedidosData.paging?.total  || 0,
      faturamento_ml:   faturamento,
      periodo_dias:     Number(dias),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── START ──
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Servidor rodando na porta ${PORT}`));
