# Conectores de Afiliados — Contrato e Guia de Extensão (Etapa 4B.17)

Este documento descreve a arquitetura expansível de conectores de afiliados implementada para desacoplar o núcleo editorial do AchadoCerto.VIP dos marketplaces.

---

## 1. Princípios Obrigatórios

1. **Independência do núcleo editorial:** O planejador, o orquestrador de seleção e o gerador de conteúdo consomem exclusivamente o contrato `EditorialProductCandidate` ([connector-contract.js](file:///c:/Projetos/AchadoCerto.Vip/AchadoCerto.VIP/scripts/agent/connectors/connector-contract.js)), sem depender de campos exclusivos de um marketplace.
2. **Isolamento entre marketplaces:** Cada conector gerencia suas próprias credenciais, autenticação, identificadores (`itemId`/`shopId` na Shopee, `ASIN` na Amazon), normalização e validação de URLs.
3. **Resiliência a falhas:** A falha ou indisponibilidade de um conector é capturada em `connectorErrors` pelo [connector-registry.js](file:///c:/Projetos/AchadoCerto.Vip/AchadoCerto.VIP/scripts/agent/connectors/connector-registry.js) sem interromper os demais conectores.
4. **Proibição de dados comerciais voláteis:** Nenhum conector pode inserir `price`, `priceMin`, `priceMax`, `discount` ou `commission` no candidato editorial.
5. **Separação de proveniência:** Dados retornados por API de marketplace são marcados como `sellerDeclared` / `marketplaceData`, mantendo `manufacturerSpecsVerified: false`, `isOfficialStoreVerified: false` e `licenseVerified: false` até validação documental explícita.

---

## 2. Contrato de um Conector

Todo conector registrado no `connector-registry.js` deve exportar um objeto com:

- `marketplace` (`string`): identificador único em minúsculas (ex.: `'shopee'`, `'amazon_br'`, `'mercadolivre'`, `'magalu'`).
- `searchByKeyword(query, options)`: recebe `{ keyword, page, limit, ... }` e retorna `{ marketplace, keyword, ok, error, candidates, rejectedRecords, queriedAt }`. Nunca deve propagar exceções não tratadas para o orquestrador.
- `validateLinks(links)`: valida URL original e URL de afiliado segundo as regras do respectivo marketplace.
- `normalizeItem(rawItem, options)`: converte o item bruto usando `createEditorialProductCandidate(...)`.

---

## 3. Como Adicionar um Novo Conector no Futuro

1. **Criar o serviço de API/fonte isolado** em `scripts/` (se ainda não existir), sem misturar credenciais ou identificadores com outros marketplaces.
2. **Criar o adaptador do conector** em `scripts/agent/connectors/<marketplace>-connector.js`, implementando `{ marketplace, searchByKeyword, validateLinks, normalizeItem }` e convertendo cada item com `createEditorialProductCandidate(...)`.
3. **Adicionar as regras de validação de URL** do novo marketplace em `scripts/agent/affiliate/link-builder.js` (`validateMarketplaceAffiliateUrl`).
4. **Registrar o conector** em `defaultConnectorRegistry` dentro de `scripts/agent/connectors/connector-registry.js`.
5. **Criar testes offline** validando normalização, rejeição de URLs com credenciais/portas inválidas, ausência de preço/comissão e isolamento de falhas.

> **Nota:** O fluxo atual da Amazon em `scripts/agent/agent.js` e `scripts/amazon-service.js` permanece integralmente preservado até que uma etapa futura autorize sua migração gradual para adaptador deste registro.
