# Integração validada localmente — 2026-10-26

Task: fg-integrated-20261026. Owner: Pantera. Prazo: sessão atual.
Base remota verificada: clean/leads-watidy-campanha-2026-10-25, d57b1fd2a19544a3601b6b12dcd2757366fe035b. Um commit sobre ab991f9; histórico inédito antigo não incorporado como ancestral.

## Entrega
Correções de precificação, atualização de custo, estoque zero, medidas, proteção contra repetição de publicação e validação de imagens integradas à base atual. Conflitos em initListings/PATCH resolvidos preservando colunas e campos Shopee e Bling. Regras privadas do .gitignore preservadas. Nenhum arquivo de Leads/Watidy/Compras/Inteligência/Worker/deploy da base foi substituído.

## Evidência
- npm run build: aprovado; artefato validado.
- node --test tests/*.test.mjs: 36/36 aprovados, sem skips.
- Novo teste executa initListings e PATCH reais contra SQLite em memória: preservação dos IDs Bling/Shopee, categoria/logística, estoque zero, embalagem 2, custo/data/origem e edição manual.
- Teste de HTML compilado corrigido para descobrir símbolo de exportação no trecho da rota, sem número fixo dependente da quantidade de rotas.
- TypeScript: 36 erros na base limpa e 36 na integrada; diagnósticos idênticos após normalização das posições. Não é aprovação de tipos.
- git diff --check aprovado.
- Logs locais ignorados em .pilot/validation-integrated-2026-10-26/. Dependências reaproveitadas da instalação local existente compatível com package-lock; instalação limpa no computador de destino ainda deve ser verificada.

## Limites / próxima etapa
Sem push desta branch, deploy ou escrita comercial. Não validamos login, D1/R2 remotos, imagens reais ou publicação nos marketplaces. R$ 2 de embalagem confirmado como campo separado; dados existentes não atualizados automaticamente. Não liberar automação comercial com base apenas nestes testes.

Script de deploy da base preservado: inclui cinco crons e bindings. Conferir estado real remoto e manter crons/segredos/bindings existentes antes de publicar; não usar bindings de produção em homologação com rotinas de escrita habilitadas. Executar testes no computador de publicação e homologação autenticada antes de deploy. A antiga versão ativa 0b091fab foi informada por captura, não por API; obter ID completo e backup do banco antes de uma eventual implantação.
