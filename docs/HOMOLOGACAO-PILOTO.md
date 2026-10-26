# Homologação antes de produção — 2026-10-24

## Bloqueio de base atualizado — 2026-10-26
Relato encaminhado pelo usuário: cópia Windows em `C:\Central FG 1.0`, branch main, HEAD 1419be5; dez commits à frente de origin/main ab991f9 e alterações não commitadas em LeadsView, webhook Watidy, globals.css e lib/leads.ts, além de arquivos não rastreados. Informação ainda não verificada diretamente nessa cópia. Substitui a premissa anterior de que ab991f9 representa o código mais recente. Não publicar a branch local pantera/automation-safety sobre produção: integrar suas correções à base atual preservada e repetir validação. Os 29 testes anteriores não homologam a versão integrada. Próximo passo: backup local completo, revisão de conteúdo sensível antes de qualquer push, disponibilização de branch de integração sem force-push nem deploy. Correspondência entre 1419be5 e versão Worker 0b091fab permanece não comprovada.
Owner: Pantera. Branch: pantera/automation-safety. Escopo: nenhum preço, estoque ou anúncio alterado.

## Fotos
Reutilizada biblioteca image-size 2.0.4 (sem decodificador nativo; buffers Uint8Array compatíveis com Worker). Fonte primária: https://github.com/image-size/image-size, consultada em 2026-10-24; projeto indica manutenção atual em Codeberg.

Upload autenticado de anúncios agora confere assinatura JPG/PNG/WebP compatível com MIME, dimensões positivas e limites locais: 8 MiB por arquivo, 9 MiB por formulário, 40 megapixels. Estes limites de recursos não são requisitos oficiais do Mercado Livre. Registra dimensões como metadados R2; não modifica os pixels nem remove EXIF.

Limitações: leitura de cabeçalho não prova decodificação completa ou qualidade visual; arquivos com cabeçalho íntegro e raster danificado ainda podem exigir rejeição por decoder/plataforma. Fotos existentes e importador remoto do Bling não são retroativamente validados por este endpoint. Validar rotação, foco, fundo, identidade do produto e embalagem em homologação. Nenhuma promessa de aprovação automática pelo marketplace.

## Piloto real preparado
Consulta GET /api/produtos?limite=10 do conector Bling retornou 10 produtos. Candidatos e CSV em `.pilot/` (ignorado pelo Git, contém dados comerciais locais). São os primeiros resultados retornados, não amostra representativa aprovada. Não copiar preço de venda como custo.

A listagem não traz dimensões nem peso da embalagem. Por isso não calculamos preços fictícios preenchendo medidas padrão. Custo da listagem também deve ser conferido contra detalhe e cadastro da intranet antes de aprovação.

## Sequência e critério de aceite por SKU
1. Confirmar SKU/ID Bling e vínculo intranet; comparar custo de aquisição e data.
2. Confirmar peso em kg e dimensões em cm da embalagem final, não apenas do produto.
3. Confirmar tarifa da conta/categoria/modalidade/logística e margem desejada. Defaults existentes não são tarifas homologadas.
4. Revisar fotos reais e confirmar que representam o SKU e a quantidade vendida.
5. Simular na calculadora e no servidor: ambos devem coincidir; testar baixo custo, faixa de frete, premium/clássico e estoque zero.
6. Aprovar por SKU ou registrar motivo de bloqueio. Não publicar os 10 produtos como parte do teste.
7. Ambiente de homologação: preservar bindings D1/R2 e segredos existentes. Deploy e publicação comercial são etapas separadas com aprovação.

Pendências para executar o piloto: sessão/ambiente de homologação e exportação dos cadastros da intranet (medidas e fotos), política de margem e tarifas reais. Até lá: preparação, não piloto concluído.

## Evidência final
29/29 testes locais aprovados; build e validação de artefato aprovados. TypeScript: 22 erros idênticos à base, sem novos diagnósticos. Testes do upload usam cabeçalhos e mocks de armazenamento/rede, não alegam decodificação de raster nem conectividade R2 real.
Dos 10 candidatos Bling, 9 trazem custo numérico positivo; 1 exige revisão de custo. Todos pendentes de medidas/tarifas/margem/fotos. Nada publicado.

## Retomada — 2026-10-25
- Inspeção do conector Bling disponível: allowlist contempla listagem de produtos, estoque e pedidos; não oferece `/produtos/{id}`. Não ampliar nem publicar o conector sem revisão.
- GET sem sessão à intranet em `/api/listings` e `/api/pricing-config`: HTTP 500. O código exige `requirePermission` e lança Response quando não autenticado, mas sem logs de produção não é possível atribuir o 500 somente à autenticação. Não declarar sessão disponível nem falha de banco comprovada.
- Próximo insumo: exportações JSON desses dois endpoints abertas pelo próprio operador já autenticado. Não solicitar cookies, senha ou token. Não precisam incluir credenciais.
- Custos, medidas e fotos serão cruzados por ID Bling/SKU exato; divergências e duplicatas devem bloquear o piloto, não ser resolvidas por aproximação do nome.

## Decisão de embalagem — 2026-10-25
Usuário confirmou R$ 2,00 de embalagem somados ao custo vindo do Bling. Manter custo de aquisição intacto e embalagem em campo separado; aplicar uma única vez por unidade precificada no piloto. Não somar novamente ao sincronizar custo. Simulação local atualizada; nenhuma alteração de produção. Custos dos kits permanecem pendentes.

## Revalidação para atualização — 2026-10-25
Task: fg-web-release-validation-20261025. Owner: Pantera. Prazo: esta sessão; validação online depende de acesso humano. Objetivo: verificar prontidão da versão local para atualização do painel, sem publicar anúncios ou alterar dados comerciais.

- Fato: `npm run build` inicialmente falhou com Permission denied ao executar sites-env.sh (arquivos versionados em modo 100644). Corrigida chamada encadeada para `exec bash ... -- bash ...`, sem alterar variáveis ou configurações do ambiente.
- Fato: após correção, build e validação de artefato passaram; `node --test tests/*.test.mjs`: 29 aprovados, zero falhas. Logs locais: `.pilot/validation-2026-10-25/build.log` e `tests.log`.
- Fato: TypeScript retorna 22 erros; não é aprovação de tipos. Log: `.pilot/validation-2026-10-25/typecheck.log`. A equivalência histórica com a base não foi reavaliada nesta rodada.
- Fato: GET público da raiz retorna 200; GET sem sessão de /api/listings e /api/pricing-config retorna 500. Não comprova causa nem funcionamento autenticado.
- Fato: browser profile user não conecta a Chrome; `wrangler whoami` informa ausência de autenticação. Nenhum deploy executado. Bindings/secrets atuais da produção não foram obtidos.
- Risco observado: script de deploy usa D1 padrão e remove binding R2 quando R2_BUCKET_NAME está vazio. Não executar sem conferir e preservar bindings reais; IDs locais não são evidência suficiente do estado remoto.
- Limite: testes usam mocks/SQLite local; login, D1/R2 remoto, responsividade, acessibilidade e jornada visual autenticada não comprovados. Não há trace/screenshot de sessão autenticada.
- Embalagem: motor soma campo separado; R$ 2,00 ainda é decisão/simulação, não cadastro atualizado nem default universal implementado.
- Decisão: validação funcional local aprovada com ressalva TypeScript; liberação online pendente. Próximo passo: disponibilizar navegador conectado à intranet e acesso Cloudflare, conferir bindings e testar versão em homologação isolada antes de atualizar produção. Não confundir atualização de código com publicação de anúncios.
