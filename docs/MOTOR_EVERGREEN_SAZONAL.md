# Motor Editorial Evergreen + Sazonal — Arquitetura e Contrato (Etapa 4B.19)

Este documento descreve os módulos do motor editorial estratégico em modo **DRY-RUN**, projetados para identificar e classificar oportunidades de conteúdo independentemente da descoberta de produtos em marketplaces.

---

## 1. Módulos e Responsabilidades

| Módulo | Responsabilidade | Entradas | Saídas |
| :--- | :--- | :--- | :--- |
| [inventory-analyzer.js](file:///c:/Projetos/AchadoCerto.Vip/AchadoCerto.VIP/scripts/agent/strategy/inventory-analyzer.js) | Leitura read-only do acervo (`src/content/blog/*.md` e `src/content/products/*.json`) e cálculo de sobreposição/canibalização | Diretórios do acervo e oportunidade candidata | `{ duplicityRisk, maxSimilarity, relatedArticles, exactOrNearDuplicate, updateCandidate }` |
| [seasonal-calendar.json](file:///c:/Projetos/AchadoCerto.Vip/AchadoCerto.VIP/scripts/agent/strategy/seasonal-calendar.json) + [seasonal-calendar.js](file:///c:/Projetos/AchadoCerto.Vip/AchadoCerto.VIP/scripts/agent/strategy/seasonal-calendar.js) | Calendário brasileiro configurável (datas fixas e móveis) com janelas preparatórias (`D-90` a pós-evento) | `referenceDate`, calendário, inventário | Lista de oportunidades `SAZONAL` com fase ativa e checagem de sobreposição |
| [evergreen-engine.js](file:///c:/Projetos/AchadoCerto.Vip/AchadoCerto.VIP/scripts/agent/strategy/evergreen-engine.js) | Descoberta de lacunas permanentes e artigos existentes elegíveis para aprofundamento/atualização | Inventário, `themeSeeds` | Lista de oportunidades `EVERGREEN` com checagem de duplicidade |
| [opportunity-scorer.js](file:///c:/Projetos/AchadoCerto.Vip/AchadoCerto.VIP/scripts/agent/strategy/opportunity-scorer.js) | Pontuação explicável em 8 dimensões (sem comissão/preço) e separação entre potencial e prontidão de publicação | Oportunidade, pesos opcionais, produtos opcionais | Classificação `PRODUZIR`, `MONITORAR`, `ATUALIZAR` ou `REJEITAR`, `dimensions`, `assessments` |
| [editorial-dry-run.js](file:///c:/Projetos/AchadoCerto.Vip/AchadoCerto.VIP/scripts/agent/strategy/editorial-dry-run.js) | Simulação ponta a ponta sem efeitos colaterais (não gera artigos, não grava catálogo, não chama IA paga) | `referenceDate`, `inventory`, `calendar` | Relatório estruturado com `sideEffects` todos `false` |

---

## 2. Tratamento de Erros, Limites e Dependências

- **Dependências:** Apenas módulos nativos do Node.js (`fs`, `path`, `url`). Zero dependências externas, zero acesso a Groq, Serper ou APIs de marketplaces nesta camada.
- **Erros de leitura:** JSONs malformados em `products/` são ignorados individualmente sem interromper o inventário; ausência de fontes técnicas ou presença de campos de comissão (`commission`, `price`, etc.) é bloqueada explicitamente no scorer.
- **Limites atuais:** A análise de duplicidade usa similaridade lexical sobre títulos, descrições e tags; volumes de busca e tendências externas ainda ficam registrados como `unknowns` até integração futura com fontes validadas (ex.: Google Search Console).

---

## 3. Pontos de Integração Futura (Somente após Aprovação)

1. O relatório de `editorial-dry-run.js` (`byClassification.PRODUZIR` e `ATUALIZAR`) alimentará `editorial-planner.js` como `Briefing` temático independente de marketplace.
2. Somente quando a pauta exigir exemplos de produtos, o orquestrador consultará `product-discovery.js` (`4B.17`), respeitando `validationState.readyForPublication` e revisão humana obrigatória para saúde/suplementos/segurança.
