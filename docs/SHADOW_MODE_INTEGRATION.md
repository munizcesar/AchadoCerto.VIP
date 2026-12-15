# Integração em Modo Sombra (Shadow Mode) — Etapa 4B.20

## 1. Visão Geral

O **Shadow Mode** integra o motor editorial estratégico (`scripts/agent/strategy/`) ao planejador existente (`scripts/agent/content/editorial-planner.js`) exclusivamente em modo de observação paralela.

O planejador principal (`createEditorialPlan`) continua sendo a única fonte de decisão do pipeline ativo. O motor novo apenas observa, avalia, compara e registra divergências sem modificar o plano retornado.

## 2. Arquitetura

- **Ponto de integração**: `createEditorialPlan(canonicalProduct, knowledge, options = {})` em `scripts/agent/content/editorial-planner.js`.
- **Adaptador isolado**: `scripts/agent/strategy/shadow-mode.js`.
  - `isShadowModeEnabled(options)`: verifica `options.shadowMode` ou `process.env.EDITORIAL_SHADOW_MODE` (`'true'` / `'1'`). **Desativado por padrão.**
  - `runEditorialShadowEvaluation(...)`: executa análise de inventário, avaliação do candidato atual e execução do dry-run estratégico (`runEditorialStrategyDryRun`), gera comparação e grava relatório sanitizado.
  - `sanitizeShadowPayload(...)`: remove recursivamente quaisquer chaves sensíveis (`price`, `commission`, `token`, `secret`, `api_key`, etc.).

## 3. Garantias de Isolamento

1. **Preservação do plano**: `createEditorialPlan` computa e retorna o mesmo objeto `plan` com ou sem Shadow Mode ativo.
2. **Isolamento de falhas**: o gancho roda em `try/catch` isolado; erros no motor sombra, dados incompletos ou falhas de gravação em disco nunca interrompem o pipeline principal.
3. **Proteção de execução**: possui limite de tempo (`maxExecutionMs = 1500` ms), bloqueio de reentrância e cache por ciclo.
4. **Persistência segura**: os relatórios são gravados apenas em `reports/shadow/` (diretório já ignorado pelo `.gitignore`), sem alterar arquivos versionados.
5. **Sem efeitos colaterais**: nenhuma chamada a APIs externas, IA paga, escrita em catálogo/artigos ou operações Git.
