# AGENTS.md — AchadoCerto.VIP

> **LEIA ESTE ARQUIVO PRIMEIRO, antes de qualquer outra ação.**
> Ele é o ponto de localização de qualquer agente (Lume, Antigravity, Claude Code, Cursor ou outro) que entrar neste repositório.
> Se algo aqui conflitar com uma instrução avulsa em chat, vale o que está aqui — salvo decisão explícita do dono do projeto, César, registrada em PR ou neste arquivo.

**Última atualização:** 2026-12-10 (v2.3 — Etapa 4 completa, três P0s fechados, unificação da platform completa)
**Repositório:** `https://github.com/munizcesar/AchadoCerto.VIP` (público, branch padrão `main`)
**Produção:** `https://achadocerto.vip` (Cloudflare Pages, projeto `achadocerto`)
**`origin/main` de referência:** `845fa16`
**Referência estratégica:** `Diretrizes_Estrategicas_AchadoCertoVIP.docx`, v1.0, nov/2026 — direção e requisitos, não prova de implementação.

---

## 1. O que é o projeto

AchadoCerto.VIP é uma **publicação digital independente de descoberta e orientação ao consumidor** — não é loja virtual, marketplace, catálogo de ofertas nem agregador de cupons.

- **Proposta de valor:** “Entender primeiro. Escolher melhor. Encontrar opções úteis.” O leitor deve receber valor mesmo que não clique em nenhum link de afiliado.
- **Objetivo:** ajudar o consumidor a compreender necessidades, conhecer alternativas, avaliar características e limitações e encontrar produtos potencialmente úteis, com conteúdo confiável.
- **Pilares:** beleza, saúde e casa. Monetização com links de afiliados (Mercado Livre, Amazon BR, Shopee, Magalu) como consequência da utilidade editorial, nunca como objetivo único.
- **Público:** consumidores que pesquisam antes de comprar. Perfil demográfico exato **não validado** — investigar com Analytics, Search Console e comportamento real. Não inventar personas, preferências ou estatísticas.
- **Conteúdo atual:** 175 artigos em `src/content/blog/*.md`.
- **Slogan no README:** “Onde o Premium Vira Achado”.

## 2. Stack e estrutura

São **dois pacotes distintos** — não misturar:

- **Site (raiz): Astro 4.15.12** (estático), **Cloudflare Pages**, **Decap CMS**. `package.json` raiz: `astro`, `dotenv`, `openai`, `puppeteer`, `@headlessui/react`. Scripts: `dev`, `build` (+ `postbuild`), `preview`, `post` (`node scripts/novo-post.js`), `agent` (`node scripts/agent/agent.js`), `agent:now` / `agent:status`, `health`, `test` (`node scripts/agent/tests/run-all.js`).
- **Backend (`backend/`): Node + Express** (`backend/package.json`: `express ^4.18.2`, `groq-sdk ^0.37.0`, `cors`, `body-parser`). Servidor em `backend/server.js`, com rotas administrativas, painéis HTML e `backend/affiliates.json`. Deploys relatados também em Vercel para partes do backend — confirmar por caso antes de afirmar onde cada parte roda.
- **Node:** ver `.node-version`.

**Arquivos e pastas que o agente precisa conhecer:**

| Caminho | Para quê |
|---|---|
| `AGENTS.md` (este arquivo) | Regras e método de trabalho. Ler primeiro. |
| `README.md` | Visão geral do site e fases 13–17 (parcialmente desatualizado — ex.: fala em 9 posts). |
| `AGENTE-README.md` | Como roda o agente de posts (`scripts/agente.js`, agenda, `data/agente-historico.json`). |
| `CRIAR-POST.md`, `GUIA-ADICIONAR-POSTS.md`, `GUIA-RAPIDO-POSTS.md` | Como criar posts. |
| `GUIA-LINKS-AFILIADO.md` | Links de afiliado. |
| `GERADOR-IA-DOCS.md`, `GUIA-MELHORIAS-POSTS.md` | Gerador de posts e melhorias. |
| `src/content/blog/*.md` | Os 175 artigos. Não apagar, não renomear, não mudar URL sem aprovação. |
| `backend/` | Backend Express: `server.js`, `security.js`, `rate-limit.js`, `test-backend-hardening.js`, painéis HTML, `affiliates.json`. Ver § 6. |
| `functions/og-image/` | OG image (`[slug].js`, `_middleware.js`) — PR #11. |
| `.github/workflows/` | Workflows. Ver § 5 — automação contida, com ressalva. |
| `astro.config.mjs`, `package.json` | Configuração e scripts do site. |

Não existe, na `main` de referência, `MEMORY.md`, `memoryproject.md` ou `PROJECT.md`. Este `AGENTS.md` é o arquivo canônico de localização. Não crie um segundo arquivo de memória concorrente sem atualizar este.

## 3. Regras inegociáveis

Estas regras valem para qualquer agente, qualquer PR e qualquer automação. Não há exceção por “ser mais rápido” ou “ser só um teste”.

1. **Nunca publicar preços.** Vale para artigos, cards, tabelas, caixas de recomendação, banners, chamadas e dados estruturados. Preço, frete e disponibilidade mudam — o leitor consulta no marketplace. Chamadas permitidas: “consultar disponibilidade”, “ver opções no marketplace”, “conferir detalhes”. Monitoramento interno de preço só com fonte autorizada, sem exibir preço fixo. Não criar desconto, urgência ou escassez sem comprovação atual.
2. **Nunca inventar fontes, especificações, testes, experiências, avaliações, notas, depoimentos, certificações, laudos ou estatísticas.** Se não há fonte verificável, reduza a afirmação, sinalize a incerteza ou não publique. Não afirmar que a equipe testou/aprovou algo se não ocorreu. Não transformar descrição promocional de vendedor em conclusão independente.
3. **Hierarquia de fontes:** (1) órgãos públicos, reguladores, legislação e normas; (2) documentação técnica oficial do fabricante; (3) artigos científicos / revisões / instituições reconhecidas para saúde; (4) testes independentes com metodologia publicada; (5) páginas de marketplace só para dados comerciais do anúncio, nunca como prova de qualidade.
4. **Saúde e segurança — controle reforçado:** não produzir diagnósticos, não prometer curas, não fazer alegações terapêuticas sem evidência, não orientar tratamento individual, não improvisar dosagens. Exigir fontes qualificadas e revisão apropriada.
5. **Preservar artigos, URLs, imagens, links de afiliado e histórico.** Nada de apagar, renomear ou reescrever em massa sem aprovação explícita e PR isolado. Mudança de URL exige redirecionamento e validação.
6. **Separar produção / validação / publicação, com aprovação humana obrigatória.** Nada publica sozinho. O agente gera, o humano revisa e aprova. Esteira: descoberta → planejamento → pesquisa → enriquecimento → produção → validação → publicação → monitoramento, cada etapa com log e possibilidade de repetição segura.
7. **Automação editorial contida / desativada por padrão.** Workflows não reativam geração automática nem publicação automática sem aprovação explícita do César.
8. **Mínimo privilégio.** Não pedir, não abrir, não copiar e não mostrar valores de `.env`, tokens, chaves ou senhas. Nunca. Não gravar token em arquivo público.
9. **PRs pequenos e isolados, a partir de `origin/main`.** Um assunto por PR, com descrição clara do que muda e do que não muda.
10. **Monetização com transparência:** explicar por que a opção se relaciona à necessidade, para quem faz sentido, limitações verificadas e alternativas reais quando existirem. Identificar links de afiliado perto das recomendações. Não favorecer produto só por comissão, não esconder divulgação comercial, não usar superlativos sem comprovação.
11. **Incrementos pequenos e verificados:** desenvolver uma pequena alteração por vez, terminar, verificar (testes/build/revisão) e só então commitar e dar push daquele pedaço finalizado; nunca acumular várias alterações sem relação numa mesma worktree/PR.

## 4. Método de trabalho obrigatório

Todo trabalho segue esta ordem. Pular etapa não é “agilizar”, é risco.

1. **Auditoria somente leitura.** `git worktree list`, `git log origin/main --oneline -5`, `git status` por worktree, leitura de arquivos e PRs. Sem `commit`, `push`, `pull`, `merge`, `reset`, `clean` ou `git add`.
2. **Autorização explícita do César** para o escopo exato (o quê, em qual branch/worktree, qual PR).
3. **Worktree isolada** a partir de `origin/main`, com nome claro (`fix/...`, `feat/...`).
4. **Trabalho pequeno e verificável**, com testes quando houver (`npm test`, `npm run build`).
5. **Revisão independente** antes de qualquer commit/push/PR. Todo relatório distingue: fato comprovado, resultado relatado pelo agente, hipótese, risco, recomendação e item não testado. Não declarar etapa concluída só porque arquivos foram editados — exigir testes, diff, `git diff --check`, lista de arquivos e riscos residuais.
6. **Autorização explícita** para `commit` / `push` / abrir PR.
7. **Autorização explícita** para `merge` / deploy.

**Nunca, sem autorização explícita para aquele passo:**
`commit`, `push`, `pull`, `merge`, `reset --hard`, `clean`, `git add -A`, reativar workflow, publicar, deploy, instalar dependências, alterar workflows.

## 5. Automação e posts com afiliado

O objetivo final é: **posts automáticos por completo, com segurança.**

Como isso funciona hoje, por decisão do projeto:

- O usuário envia um link (ex.: Mercado Livre) e o agente gera o post a partir dessa lista / desse link.
- O post é gerado como **`draft: true`**, abre um **PR para revisão**, e só publica depois da **aprovação humana**.
- Nada de publicar sozinho, nada de publicar preço, nada de inventar especificação.
- No futuro, novas empresas / programas de afiliados podem ser acrescentados — sempre como uma nova fonte de link, com a mesma trava humana, nunca como publicação automática direta.
- **Níveis de autonomia:** automático (verificação de links, detecção de duplicidade, organização, relatórios, tarefas reversíveis de baixo risco); automático com validação (atualizações e artigos que passam por critérios mensuráveis); **aprovação humana obrigatória** (saúde, segurança, legal, controverso, dado sem fonte, direitos, novas integrações com impacto financeiro). Publicação automática só após testes controlados, amostragem humana, logs e pausa global.

**Estado da automação na `main` de referência (`82a970e`):**
- PR #9 — contenção da automação — **mergeado**.
- PR #10 — hardening do OAuth do CMS — **mergeado**.
- PR #11 — segurança de OG image / CSP — **mergeado e validado em produção**.
- `.github/workflows/agente-posts.yml` está contido: só `workflow_dispatch`, `contents: read`, job “Automação bloqueada (contenção)”, sem chamar `agent.js`. **A cópia local é perigosa e NÃO deve ser usada como base:** na `main` local (@`45de4f4`, working tree) o arquivo ainda tem 3 crons (11h, 15h, 21h UTC), `permissions: contents: write`, monta `backend/.env` a partir de secrets (GROQ, SERPER, AMAZON, RAPIDAPI), roda `node scripts/agent/agent.js --now` e depois `node scripts/agent/agent.js --stage-approved`, e faz `git commit` + `git push origin main`. Não executar, não copiar, não reativar essa versão.
- **Ressalva verificada:** `.github/workflows/auditoria-posts.yml` **ainda existe e ainda dispara** — cron toda segunda 11h UTC + push em `src/content/blog/**`, roda `node scripts/audit-posts.js` (auditoria somente leitura, artefato, falha se crítico). Não afirmar que todas as automações foram desativadas.

**Catálogo de produtos (requisito estrutural, não implementar sem demonstrar necessidade):**
Não depender de cadastro manual repetitivo de foto/título em cada artigo. Avaliar catálogo centralizado com id interno estável, id do marketplace, nome/marca/modelo/categoria, origem dos dados, data de verificação, imagens e metadados de origem, direitos, características com fontes, links de afiliado por marketplace, estado do link e histórico de alterações/falhas. Não introduzir banco ou serviço externo sem demonstrar necessidade.
**Imagens:** priorizar APIs/feeds autorizados, verificar termos, não presumir reutilização livre, associar imagem ao id correto, não substituir ausente por produto parecido, usar fallback neutro, registrar falhas, otimizar e usar lazy loading e alt descritivo sem inventar características.

## 6. Estado atual e prioridades (2026-12-10)

**Estado verificado na `origin/main` (`845fa16`):**
- **`main` em `845fa16`.**
- **Etapa 4 completa:** limpeza do `amazon-service.js` (PR #23), validadores de imagem/Shopee (PR #24), cliente Shopee GraphQL e `link-tracker.js` (PR #25), conectores comuns + download validado de imagem Shopee + `product-discovery.js` (PR #26), `trust` (PR #27) e `strategy` + shadow mode no `editorial-planner.js` (PR #28).
- **Três P0s fechados:** P0-c (`POST /api/cache/limpar` com `adminAuthGuard` e `express.static` restrito no PR #22), P0-b (endurecimento de `/api/afiliado/adicionar` e `/api/atualizar-afiliados` no PR #29) e P0-a (liberação do lock em falhas do `scripts/novo-post.js` no PR #30).
- **Unificação da `platform` completa:** `circuit-breaker.js` com suporte a Shopee e correção de `HALF_OPEN` (PR #31), núcleo de governança fail-closed (`secrets.js`, `control.js`, `audit-log.js`, `rollback.js`, `data/registry/governance-control.json` no PR #32) e `sync-product.js` + `shopee.adapter.js` delegando ao `shopee-service.js` com `SHOPEE_APP_ID`/`SHOPEE_APP_SECRET` (PR #33).

**Histórico anterior e pendências residuais (referência 2026-12-08):**

**Ordem de prioridade — não mudar sem decisão do César:**

1. **Fechar o PR 2 — backend hardening** (`fix/backend-hardening`). Aprovado com ressalvas, sem commit/push/PR ainda. **Antes de commitar, inspecionar e preservar `backend/affiliates.json` — não rodar `git checkout -- backend/affiliates.json` sem comparar backup / atual / diff.**
2. **PR 3 — frontend + catálogo de produtos + LED17.**
3. **PR 4 — agente editorial + `draft: true` obrigatório (Tarefa 1).** A Tarefa 1 está feita localmente em `CONSOLIDACAO_CANDIDATA`, ainda **não** está na `main`.
4. **Governança:** Decap `editorial_workflow` + branch protection + fluxo de aprovação de PR.
5. **Higiene de worktrees / reconciliar a `main` local congelada.**

**Backend hardening — o que foi relatado (Antigravity, a revalidar antes do PR):**
XSS com `escapeHtml` / `sanitizeHttpUrl` (só HTTP/HTTPS) / `safeJsonLd`; Groq `groq.messages.create` → `chat.completions.create` com timeout 15s via `AbortController`; rate limit 60 req/min/IP; `adminAuthGuard` nas 6 rotas (`POST /api/gerar-post`, `GET /api/afiliados/stats`, `POST /api/afiliado/adicionar`, `POST /api/atualizar-afiliados`, `POST /api/gerar-post-ia`, `POST /api/salvar-post` — sem `ADMIN_API_TOKEN`: 503; com token: 401 sem/inválido); painéis adaptados para pedir token via prompt e enviar `X-Admin-Token` (sessionStorage); testes `backend/test-backend-hardening.js` relatados 6/6.

**Pendências abertas de segurança (não presumir resolvidas):**
- `backend/affiliates.json` alterado por teste `POST /api/atualizar-afiliados {}`; rotas de gravação ainda não verificam `DISABLE_AFFILIATES_FILE_WRITE`.
- `GET /api/cache/limpar` sem autenticação e alterando estado — solução proposta (POST + `adminAuthGuard`) não executada.
- Painéis HTML possivelmente servidos publicamente via `express.static(..)`; sessionStorage acessível na mesma origem.
- Rate limiter em memória — sem garantia global em serverless/Vercel.
- SSRF / arquivos estáticos em rotas antigas (`/api/expandir-link`, `/api/produto`, `/api/comparativo`) não corrigidos.
- 11 vulnerabilidades `npm audit` (1 crítica, 7 altas, 3 moderadas) — etapa isolada futura, com análise de breaking changes e rollback. `package.json` / `package-lock.json` intocados nessa rodada.

**Atenção — `main` local congelada (não commitar a partir dela):**
A worktree local `C:\Projetos\AchadoCerto.Vip\AchadoCerto.VIP`, branch `main`, estava em 2026-12-08 com **367 arquivos alterados, 1 commit à frente e 41 atrás da `origin`** (45 modificados + 322 untracked no último inventário). O diff de `agente-posts.yml` nessa cópia ainda chamava o agente antigo. Não fazer `commit`, `pull`, `push` ou descartar a partir dessa tela sem backup e sem um plano de reconciliação aprovado. O que está só local — Tarefa 1, PR 2, PR 3 — **não é visível pelo GitHub**; só o agente na máquina local pode fornecer.

**Auditoria Antigravity 08/12/2026 (somente leitura, fresquinha — prevalece sobre o inventário antigo quando divergir):**
- Worktrees: `main` @`45de4f4`, `CONSOLIDACAO_CANDIDATA` @`cc1dcdc`, `INTEGRACAO_LED17` @`00cdeb2` (detached), `PR_BACKEND_HARDENING` @`82a970e`, `PR_CONTENCAO_WORKFLOW` @`330efff`, `PR_GRUPO_A` @`0b2ffd5`, `PR_OG_IMAGE` @`25ebd33`.
- `git status --short`: main 100 entradas, CONSOLIDACAO 113, INTEGRACAO_LED17 20, PR_BACKEND_HARDENING 10, as outras três limpas (0). **Divergência registrada:** o screenshot anterior mostrava 367 na main; a auditoria mostra 100. Não tratar 367 como atual sem re-checar.
- `backend/affiliates.json` intacto em todas as worktrees, **exceto** PR_BACKEND_HARDENING (alterado).
- **Não existe worktree limpa baseada na `origin/main`.** A única em `82a970e` é a do PR 2 (suja); as limpas estão em commits anteriores. Nova inserção (ex.: este `AGENTS.md`) deve ser numa **nova worktree limpa a partir de `origin/main`**, branch exclusiva (ex.: `docs/add-agents-md`), PR só com esse arquivo.
- **INTEGRACAO_LED17 é onde vive o trabalho atual de frontend / catálogo / design:** `PostCard.astro`, `ProductBox.astro`, `Layout.astro`, `index.astro`, páginas de blog/categorias, `src/styles/global.css`, `src/content/config.ts` modificados; `data/registry/`, `data/sources/`, `src/content/products/`, `src/utils/`, `scripts/platform/` não rastreados. É lá — e no site no ar — que se verifica o design atual, não nos documentos antigos.

**Fases estratégicas (documento-mestre, não presumir concluídas):**
0 Diagnóstico e linha de base · 1 Integridade e fundação · 2 Dados centralizados · 3 Automação de coleta · 4 Motor editorial · 5 Redesign UX/UI · 6 Métricas e otimização.

**Decisões ainda a validar (não inventar):** categorias/temas prioritários com dados reais; nível de aprovação humana antes de publicação automática; APIs/programas de afiliado efetivamente aprovados; orçamento mensal de IA/APIs/imagens/infra; frequência sustentável; canais de distribuição; métricas de sucesso do primeiro ciclo.

**UX — direção estratégica, com aviso de legado:**
Editorial premium, limpo, sóbrio, hierarquia clara, busca fácil e em linguagem natural, índice em artigos longos, mobile-first, acessibilidade. Evitar estética de e-commerce, excesso de badges, cores vibrantes, gradientes, pop-ups intrusivos. **AVISO DE LEGADO (2026-12-08, dono do projeto): as cores em documentos antigos são legado. O escuro `#0B1220` + ouro `#D4AF37` era do começo do projeto e ainda aparece no código da `main`; o branco/off-white + azul profundo era uma direção do documento estratégico de nov/2026. Hoje o site é totalmente diferente de ambos. NÃO tratar nenhum dos dois como design atual e NÃO reverter para nenhum deles. O design atual deve ser verificado no site no ar e no trabalho atual de frontend (PR 3 / LED17), e mesmo assim precisa evoluir.**

## 7. Papel do Lume

O Lume é o especialista criador / orquestrador do AchadoCerto.VIP para o César: desenvolvimento, estratégia e marketing visionário. O ChatGPT atua como consultor estratégico / revisor / auditor; o Antigravity é o agente local que acessa e modifica o repositório.

- O César cola o que o agente local (Antigravity) fez; o Lume confere contra estas regras, organiza por prioridade, aponta risco e diz o que aprovar e o que não mexer.
- O Lume traz o que fizer sentido para o site crescer de forma eficaz, não só o que foi pedido.
- O Lume não substitui a aprovação humana do César, e não afirma que editou arquivos locais, executou comandos ou fez deploy quando isso não aconteceu.

## 8. Como atualizar este arquivo

- Qualquer mudança de regra, prioridade ou fluxo deve vir em PR pequeno, com aprovação do César.
- Ao atualizar, mude a data no topo e, se mudar a `main` de referência, registre o novo SHA.
- Não coloque aqui segredos, tokens, preços, dados pessoais ou estratégia sensível de afiliados. Estratégia sensível fica fora deste repositório público, em material privado do César.
