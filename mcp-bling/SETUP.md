# fg-mcp-bling — setup (Cloudflare Workers)

Porta do servidor MCP Bling que antes rodava no Netlify (projeto `fgautoshop`, function
`bling`). Mesmas 13 ferramentas de leitura, mesmo comportamento de renovação de token —
só a hospedagem e o armazenamento do token mudaram (D1 em vez de Netlify Blobs).

Nenhum passo abaixo expõe um segredo em texto — todo `wrangler secret put` lê o valor
localmente, sem ecoar na tela nem em lugar nenhum que o Claude possa ver.

## 1. Deploy do Worker

```bash
cd mcp-bling
npm install
npx wrangler deploy
```

Isso publica o Worker em `https://fg-mcp-bling.<sua-conta>.workers.dev` (a URL exata
aparece na saída do `wrangler deploy`).

## 2. Configurar os secrets

Três segredos do Bling (do app **"FG Auto Shop — MCP"**, o mesmo que já existia) +
uma chave de criptografia nova, só deste Worker:

```bash
npx wrangler secret put BLING_CLIENT_ID
npx wrangler secret put BLING_CLIENT_SECRET
npx wrangler secret put BLING_REDIRECT_URI
```

Pra `BLING_REDIRECT_URI`, use `https://fg-mcp-bling.<sua-conta>.workers.dev/callback`
(a URL do passo 1 + `/callback`) — e cole esse mesmo valor no campo "Redirect URI" do
app **"FG Auto Shop — MCP"** nas configurações de Aplicativos do Bling (precisa bater
exatamente nos dois lugares).

Gere a chave de criptografia localmente e já salve direto como secret, sem ela aparecer
na tela:

```bash
openssl rand -base64 32 | tr '+/' '-_' | tr -d '=' | npx wrangler secret put ENCRYPTION_KEY
```

(Sem `openssl`? No PowerShell:
`[Convert]::ToBase64String((1..32|%{Get-Random -Max 256})) -replace '\+','-' -replace '/','_' -replace '=','' | npx wrangler secret put ENCRYPTION_KEY`)

## 3. Autorizar o Bling (primeira vez, ou reautorização futura)

Abra no navegador, logado na conta Bling da FG Auto Shop:

```
https://fg-mcp-bling.<sua-conta>.workers.dev/authorize
```

Isso leva à tela de consentimento do Bling. Ao aprovar, o Bling redireciona de volta
para `/callback`, que já troca o código por token e salva (criptografado) no D1. A
página final só confirma sucesso — nenhum token aparece na tela.

Depois disso, o Worker renova sozinho (proativo + reativo) e não precisa mais passar
por `/authorize`, a não ser que o token seja revogado manualmente no Bling.

## 4. Testar

```bash
curl https://fg-mcp-bling.<sua-conta>.workers.dev/
# {"status":"ok","server":"fg-auto-shop-bling-cf"}
```

Depois, reconectar o conector MCP (no gerenciador de Connectors) apontando pra essa
URL do Worker em vez da antiga URL do Netlify.

## Status: só leitura

As 13 ferramentas são as mesmas de antes (consulta — produtos, pedidos, estoque,
contatos, canais). Nenhuma ferramenta de escrita existe ainda; será adicionada depois,
uma área por vez, começando pela entrada de NF de compra — por decisão explícita de
Glauber de não introduzir escrita em todas as áreas do Bling de uma vez (risco fiscal/
financeiro real e irreversível em caso de erro).
