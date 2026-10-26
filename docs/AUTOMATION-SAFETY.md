# Preparação para automação — 2026-10-23

Owner: Pantera. Branch: pantera/automation-safety. Base: ab991f9.
Status: alterações locais; nenhuma publicação ou alteração de anúncio feita.

## Implementado
- Estoque zero preservado na edição, gravação e importação CSV. Publicação ML rejeita zero, negativos e fracionários e preço não positivo/não finito.
- Medidas canônicas kg/cm; removida conversão baseada em magnitude. Conversões g/mm/m somente com unidade explícita na função. Não há migração automática de dados existentes: unidades antigas devem ser auditadas antes do piloto.
- Medidas de embalagem ausentes impedem publicação tradicional antes de upload das imagens.
- Motor de precificação compartilhado pela tela React e pelo servidor; enumera faixas e verifica margem final, sem aceitar valores derivados enviados pelo cliente.
- POST/PATCH de pricing recalculam preço/margem/lucro/cubagem. Endpoint autenticado POST /api/pricing/calculate permite simulação sem salvar preços comerciais ou publicar.
- Tabelas existentes preservadas em pricing-defaults.json. Valores não certificados como tarifas atuais; cálculo é estimativa.
- Script de build chama verificação via bash, independente do bit executável do arquivo.

## Validação
- 11 testes de regressão locais, incluindo handler de publicação real com dependências simuladas e estoque zero explícito sobre estoque salvo positivo.
- Teste de HTML renderizado.
- Compilação vinext e validação do artefato.
- TypeScript: 22 erros na base e na branch, diagnósticos idênticos. Não afirmar typecheck aprovado.

## Ainda necessário antes de automação sem supervisão
- Homologar as prévias/importações/edições HTML unificadas com o motor do servidor e comparar resultados com o usuário.
- Atualização sob demanda pelo Bling implementada com origem/data, identidade e proteção contra edição concorrente. Agendamento e regra de obsolescência ainda não definidos.
- Conferência das tarifas por conta/categoria/logística e política de margem do ML.
- Auditoria e confirmação das unidades antigas/importadas, sem adivinhar ou reescrever valores históricos.
- Bloqueio durável de repetição implementado. Reconciliação de resultado incerto ainda é manual; não liberar a tentativa sem conferir o Mercado Livre. Não ativar publicação automática ainda.
- Upload de fotos com assinatura/MIME, dimensões e limites locais validado; fotos antigas/importadas e revisão visual pendentes. Ver docs/HOMOLOGACAO-PILOTO.md.
- Piloto de 10 SKUs com preços/medidas/custos reais; sem anúncio/preço alterado por estes testes.
- Build não prova funcionamento do D1/R2 ou da autenticação de produção. Homologação exige sessão de teste ou ambiente configurado.

## Implantação / reversão
Não substituir o Worker da intranet pelo arquivo dos conectores. Esta aplicação exige build do projeto completo e seus bindings atuais. Revisar diff e homologar antes de deploy. Reverter o commit desta branch reverte código; não foi criada migração destrutiva nem alterado dado existente.


## Segundo bloco — 2026-10-24
Task: intranet-stage2-safety. Owner: Pantera. Entrega local nesta data; sem deploy.

- Calculadora HTML, React e servidor compartilham motor e defaults; validação de faixas/taxas na configuração.
- Edição HTML trabalha em cópia: falha no cálculo/salvamento não modifica o catálogo local.
- POST /api/listings/:id/refresh-cost: permissão anuncios, vínculo Bling e SKU conferidos; rejeição ou conflito preserva o custo anterior. Não altera preço de venda.
- Publicação ML adquire trava SQLite/D1 antes de POST /items. Timeout/5xx fica bloqueado para reconciliação; rejeição explícita permite correção. ID remoto salvo antes da descrição e auditoria. UI mostra pendências sem recomendar republicar.
- Fotos: revisão de código encontrou whitelist MIME declarada e limite 8 MB; não há validação de assinatura binária/resolução no upload. Nenhuma alteração de imagens realizada. Validação e homologação visual continuam necessárias antes da rotina automática.

### Evidências e limites
Contrato inferido do código (não certificação da API externa). Testes locais em `tests/stage2-safety.test.mjs`: SQLite real em memória, rede simulada. Cobrem identidade/custo, concorrência, rejeição, resultado incerto, persistência e auditoria. Teste executa o script HTML produzido pelo build em VM com DOM simulado, sem substituir um teste visual real.

Inventário: `POST /api/listings/:id/refresh-cost`, `POST /api/marketplaces/mercado-livre/publish`, `PUT /api/pricing-config`, `GET /api/preco-ecommerce`. Autenticação nos handlers preservada; mocks não validam sessão real nem permissões do D1/R2.
Estado de publicação: livre → tentativa persistida → publicado; rejeição conhecida → livre; timeout/erro ambíguo → bloqueado. Invariantes: no máximo uma criação por cadastro, nunca sobrescrever custo em conflito, preço calculado ≥ margem configurada, nenhum preço de produção alterado pelos testes.

Riscos restantes: validação histórica de unidades e tarifas, autorização em ambiente real, fotos, reconciliação de publicação, regra de custo desatualizado, piloto de 10 SKUs. Não considerar o bloco como automação ponta a ponta pronta.

### Resultado da verificação do segundo bloco
- 22/22 testes passaram (11 regressões iniciais, 10 cenários novos, 1 renderização).
- Build e verificação de artefato concluídos após as alterações finais.
- TypeScript mantém 22 erros; comparação com checkout isolado de ab991f9 retornou diagnósticos idênticos, desconsiderando posições. Não é typecheck aprovado.
- git diff --check sem erros. Nenhuma requisição de escrita a Bling/ML/Cloudflare executada.
