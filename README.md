# Sucatão ML Server

Backend OAuth para integração com API do Mercado Livre.

## Variáveis de ambiente (configurar no Render)

| Variável | Valor |
|---|---|
| ML_CLIENT_ID | 5262271486988767 |
| ML_CLIENT_SECRET | (seu client secret do ML) |
| ML_REDIRECT_URI | https://SEU-SERVIDOR.onrender.com/auth/callback |

## Endpoints

- `GET /` — status do servidor
- `GET /auth/url` — URL de login ML
- `GET /auth/callback` — callback OAuth (ML redireciona aqui)
- `GET /auth/status` — verifica se está autenticado
- `GET /resumo?dias=30` — KPIs gerais
- `GET /pedidos?dias=30&limit=50` — lista de pedidos
- `GET /anuncios?status=active&limit=50` — lista de anúncios
