# Procedimento de Cadastramento do Registro Documental de Fontes — AchadoCerto.VIP

**Etapas:** 4B.24 / 4B.24.1 / 4B.24.2  
**Regra fundamental:** Cadastrar um documento no registro documental **não** comprova autenticidade externa do emissor (`issuerAuthenticated` e `authenticity` permanecem `false`).

## 1. Distinções Obrigatórias de Confiança

1. **Origem observada vs. Origem aprovada vs. Autenticidade:**
   - `ORIGEM_OBSERVADA`: domínio e URL HTTPS registrados no momento da coleta.
   - `ORIGEM_APROVADA`: domínio aprovado pelo mantenedor no manifesto assinado (não prova que o arquivo veio do fabricante/órgão público).
   - **Autenticidade externa (`issuerAuthenticated`):** exige infraestrutura criptográfica externa independente (PKI do emissor ou captura auditável homologada). **Atualmente impossível comprovar no projeto** — por isso `AUTENTICIDADE_NAO_COMPROVADA` é obrigatório.
2. **Integridade declarada vs. Integridade verificada:**
   - Uma string SHA-256 informada no cadastro é apenas **declarada**; a integridade **verificada** exige cálculo real sobre os bytes obtidos (`captureCompleted: true`) e confronto com o manifesto Ed25519.
3. **Revisão humana declarada vs. Revisão autenticada:**
   - `reviewState: 'human_verified'` e `reviewerId` no catálogo são apenas declarações de curadoria. `humanReviewAuthenticated` permanece `false` até existir assinatura individual verificável do revisor.
4. **Sem campos comerciais:** é estritamente proibido incluir `price`, `commission`, `discount` ou `payout`.
5. **Ausência de evidência:** nunca é convertida em evidência positiva ou autorização de publicação.

## 2. Etapas do Cadastramento (Offline / Manual)

1. **Identificação:** atribuir `sourceId` único à entidade responsável e `documentId` único por versão/edição (validados contra colisões NFC/case e caracteres de controle), classificando em uma das 7 categorias de `SOURCE_CATEGORIES`.
2. **Captura e Integridade:** registrar `originalUrl` HTTPS, `observedDomain`, datas não futuras (`consultedAt` <= `obtainedAt`), `sha256`, `byteSize`, `mimeType` compatível com `format`, e — quando houver extração de texto — `extractedTextSha256` + `extractionMethodVersion` (`pages-v1`).
3. **Delimitação de Escopo:** listar explicitamente `modelsOrNorms`, `editorialCategories`, `allowedClaimDomains` e `knownLimitations`.
4. **Evidências Localizadas:** vincular cada `exactExcerpt` à `page`, `section` (existentes em `integrity.pagesAndSections`), `relatedClaimId` e `claimDomain` dentro do escopo, preenchendo `reviewerId` somente quando `reviewState === 'human_verified'`.
5. **Validação Estrutural:** executar `validateSourceCatalog` / `validateSourceCatalogEntry` ([source-catalog.js](file:///C:/Projetos/AchadoCerto.Vip/AchadoCerto.VIP/scripts/agent/trust/source-catalog.js)).
6. **Projeção para Rascunho de Manifesto:** gerar `RegistryEntry` via `toRegistryEntryDraft` (`status: 'pending'`, `issuerAuthenticated: false`) para posterior revisão e assinatura Ed25519 manual pelo mantenedor fora do ambiente do agente.

## 3. Revogação, Desatualização e Substituição

- **Revogação:** adicionar `REVOGADO` em `states`, preencher `revokedAt` e `revocationReason` e emitir nova versão assinada do manifesto. Documentos `REVOGADO` são bloqueados em `toRegistryEntryDraft` e não podem ser revertidos por atualização comum.
- **Desatualização:** marcar `DESATUALIZADO` quando fora da janela de validade ou sem vigência normativa; bloqueado em `toRegistryEntryDraft`.
- **Substituição:** preservar todas as versões anteriores em `versionHistory` (ordem cronológica estrita, sem datas futuras) e referenciar `supersedesDocumentId` existente sem ciclos nem reutilização de versão.
