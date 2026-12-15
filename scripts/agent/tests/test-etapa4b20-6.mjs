#!/usr/bin/env node
/**
 * test-etapa4b20-6.mjs — Correção das Falhas de Validação e Isolamento da Confiança
 * AchadoCerto.VIP — Etapa 4B.20.6
 *
 * Execução:
 *   node scripts/agent/tests/test-etapa4b20-6.mjs
 */

import assert from 'assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  safeReadAuthorizedLocalFile,
  evaluateTypedSources,
  scoreEditorialOpportunity,
} from '../strategy/opportunity-scorer.js';
import {
  buildSourcesFromKnowledge,
  sanitizeShadowPayload,
  isControlledShadowEnvironment,
  isShadowModeEnabled,
} from '../strategy/shadow-mode.js';

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ❌ ${name} — ${err.message}`);
  }
}

const REF = new Date('2026-12-02T00:00:00Z');
const sha256 = (buf) => crypto.createHash('sha256').update(Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'utf8')).digest('hex');

const baseOpp = (sources, extra = {}) => ({
  id: 'opp-4b206',
  type: 'EVERGREEN',
  title: 'Panela de Pressão Elétrica Mondial PE-38',
  pillar: 'casa',
  keywords: ['panela', 'mondial', 'pe-38'],
  readerNeed: 'Avaliar segurança e potência da panela elétrica',
  sources,
  ...extra,
});

console.log('\n🧪 ETAPA 4B.20.6 — TESTES ADVERSARIAIS E DE REGRESSÃO\n');

// 1. Atestação fabricada
await runTest('1. Atestação fabricada pelo chamador NÃO autentica nem promove para VERIFICADA', () => {
  const doc = 'Manual Oficial Mondial Master Cooker PE-38 5L 900W.';
  const evalRes = evaluateTypedSources(baseOpp([{
    type: 'official_manual',
    id: 'Manual Mondial PE-38',
    documentBytes: Buffer.from(doc, 'utf8'),
    originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'manuais.emondial.com' },
    supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
    verificationStatus: 'verified',
    consultedAt: '2026-12-01',
    consultationProof: {
      method: 'caller_supplied',
      verifiedAt: '2026-12-01',
      documentIdentity: 'Manual Mondial PE-38',
      sha256: sha256(doc),
    },
  }]), REF);

  assert.notEqual(evalRes.evidenceQuality, 'VERIFICADA');
  assert.equal(evalRes.validationLevels.integrity, true);
  assert.equal(evalRes.validationLevels.authenticity, false);
});

// 2. Domínio oficial inventado
await runTest('2. Domínio oficial inventado (ex: blog-falso-xyz.invalid) é rejeitado como prova', () => {
  const doc = 'Manual Oficial Mondial PE-38 5L 900W.';
  const evalRes = evaluateTypedSources(baseOpp([{
    type: 'official_manual',
    id: 'Manual Mondial PE-38',
    documentBytes: Buffer.from(doc, 'utf8'),
    originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'blog-falso-xyz.invalid' },
    supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
    verificationStatus: 'verified',
    consultedAt: '2026-12-01',
    consultationProof: {
      method: 'caller_supplied',
      verifiedAt: '2026-12-01',
      documentIdentity: 'Manual Mondial PE-38',
      sha256: sha256(doc),
    },
  }]), REF);

  assert.notEqual(evalRes.evidenceQuality, 'VERIFICADA');
  assert.equal(evalRes.validationLevels.authenticity, false);
});

// 3. Reutilização de atestação em documento diferente
await runTest('3. Reutilização de mesma atestação em documento diferente é bloqueada (ATESTACAO_REUTILIZADA)', () => {
  const docA = 'Manual Oficial Mondial PE-38 5L 900W versão A.';
  const docB = 'Manual Oficial Mondial PE-38 5L 2000W versão B adulterada.';
  const sharedAttestation = { verifiedBy: 'trusted_registry', officialDomain: 'manuais.emondial.com' };

  const evalRes = evaluateTypedSources(baseOpp([
    {
      type: 'official_manual',
      id: 'Manual Mondial PE-38 A',
      documentBytes: Buffer.from(docA, 'utf8'),
      originAttestation: sharedAttestation,
      supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
      verificationStatus: 'documented',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'local_pdf_verified',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-38',
        sha256: sha256(docA),
      },
    },
    {
      type: 'official_manual',
      id: 'Manual Mondial PE-38 B',
      documentBytes: Buffer.from(docB, 'utf8'),
      originAttestation: sharedAttestation,
      supports: 'Capacidade 5L e potência 2000W da Mondial PE-38',
      verificationStatus: 'documented',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'local_pdf_verified',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-38',
        sha256: sha256(docB),
      },
    },
  ]), REF);

  assert.equal(evalRes.sourceDetails[1].status, 'ATESTACAO_REUTILIZADA');
  assert.equal(evalRes.sourceDetails[1].score, 0);
  assert.equal(evalRes.validationLevels.integrity, false);
  assert.equal(evalRes.validationLevels.authenticity, false);
});

// 4. Arquivo local indevidamente tratado como oficial
await runTest('4. Arquivo em diretório local autorizado confirma proveniência/integridade, mas authenticity=false', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'achadocerto-4b206-'));
  try {
    const localFile = path.join(tmpDir, 'manual-pe38.txt');
    fs.writeFileSync(localFile, 'Manual Mondial PE-38 5L 900W.');
    const bytes = fs.readFileSync(localFile);

    const evalRes = evaluateTypedSources(baseOpp([{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      localPath: localFile,
      supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
      verificationStatus: 'verified',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'local_file',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-38',
        sha256: sha256(bytes),
      },
    }]), REF, { authorizedSourceRoots: [tmpDir] });

    assert.equal(evalRes.validationLevels.identification, true);
    assert.equal(evalRes.validationLevels.integrity, true);
    assert.equal(evalRes.validationLevels.provenance, true);
    assert.equal(evalRes.validationLevels.authenticity, false);
    assert.notEqual(evalRes.evidenceQuality, 'VERIFICADA');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// 5. URL não oficial com domínio declarado oficial
await runTest('5. URL não oficial divergente de officialDomain é bloqueada (DIVERGENCIA_DOMINIO)', () => {
  const doc = 'Manual Oficial Mondial PE-38 5L 900W.';
  const evalRes = evaluateTypedSources(baseOpp([{
    type: 'official_manual',
    id: 'Manual Mondial PE-38',
    url: 'https://site-terceiro-nao-oficial.com/manual-pe38.pdf',
    documentBytes: Buffer.from(doc, 'utf8'),
    originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'manuais.emondial.com' },
    supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
    verificationStatus: 'documented',
    consultedAt: '2026-12-01',
    consultationProof: {
      method: 'remote_fetch',
      verifiedAt: '2026-12-01',
      documentIdentity: 'Manual Mondial PE-38',
      sha256: sha256(doc),
    },
  }]), REF);

  assert.equal(evalRes.sourceDetails[0].status, 'DIVERGENCIA_DOMINIO');
  assert.equal(evalRes.sourceDetails[0].score, 0);
  assert.equal(evalRes.evidenceQuality, 'INTEGRIDADE_INVALIDA');
  assert.equal(evalRes.validationLevels.authenticity, false);
});

// 6. Documento cujo conteúdo contradiz supports
await runTest('6. Documento que nega característica declarada em supports/claims é bloqueado (CONTRADICAO_DOCUMENTAL)', () => {
  const doc = 'Manual Oficial Mondial PE-38 5L 900W. Este modelo não possui desligamento automático.';
  const evalRes = evaluateTypedSources(baseOpp([{
    type: 'official_manual',
    id: 'Manual Mondial PE-38',
    documentBytes: Buffer.from(doc, 'utf8'),
    supports: 'Desligamento automático integrado da Mondial PE-38',
    coversClaims: ['c1'],
    verificationStatus: 'documented',
    consultedAt: '2026-12-01',
    consultationProof: {
      method: 'local_file',
      verifiedAt: '2026-12-01',
      documentIdentity: 'Manual Mondial PE-38',
      sha256: sha256(doc),
    },
  }], {
    claims: [{ id: 'c1', text: 'Desligamento automático integrado da Mondial PE-38', requiresProof: true }],
  }), REF);

  assert.equal(evalRes.sourceDetails[0].status, 'CONTRADICAO_DOCUMENTAL');
  assert.equal(evalRes.sourceDetails[0].score, 0);
  assert.equal(evalRes.validationLevels.editorialSupport, false);
  assert.equal(evalRes.claimCoverage.covered, 0);
});

// 7. Mutação dos objetos após avaliação
await runTest('7. Mutação dos objetos de entrada após scoreEditorialOpportunity não altera o resultado retornado', () => {
  const doc = 'Manual Oficial Mondial PE-38 5L 900W.';
  const src = {
    type: 'official_manual',
    id: 'Manual Mondial PE-38',
    url: 'https://manuais.emondial.com/pe38.pdf',
    documentBytes: Buffer.from(doc, 'utf8'),
    originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'manuais.emondial.com' },
    supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
    verificationStatus: 'documented',
    consultedAt: '2026-12-01',
    consultationProof: {
      method: 'local_file',
      verifiedAt: '2026-12-01',
      documentIdentity: 'Manual Mondial PE-38',
      sha256: sha256(doc),
    },
  };
  const opp = baseOpp([src]);
  const res = scoreEditorialOpportunity(opp, { referenceDate: REF });

  // Tentativa de mutação pós-avaliação
  src.originAttestation.officialDomain = 'atacante.evil';
  src.url = 'https://atacante.evil/fake.pdf';
  src.verificationStatus = 'verified';
  opp.sources.push({ type: 'official_manual', id: 'Injetada' });

  assert.equal(res.sources.length, 1);
  assert.equal(res.sources[0].originAttestation.officialDomain, 'manuais.emondial.com');
  assert.equal(res.sources[0].url, 'https://manuais.emondial.com/pe38.pdf');
  assert.equal(res.sources[0].verificationStatus, 'documented');
  assert.equal('documentBytes' in res.sources[0], false);
});

// 8. Leitura direta fora da barreira segura no Shadow Mode
await runTest('8. Shadow Mode bloqueia leitura fora dos diretórios autorizados via safeReadAuthorizedLocalFile', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'achadocerto-sm-'));
  try {
    const outsideFile = path.join(tmpRoot, 'fora.txt');
    fs.writeFileSync(outsideFile, 'Conteúdo fora da pasta autorizada.');
    let directReadCalled = false;

    const { sources, provenanceNotes } = buildSourcesFromKnowledge(
      { product_name: 'Panela Mondial PE-38' },
      {
        sources: [{
          type: 'official_manual',
          id: 'Manual fora',
          localPath: outsideFile,
          supports: 'Capacidade 5L da Mondial PE-38',
          verificationStatus: 'verified',
          consultedAt: '2026-12-01',
        }],
      },
      REF,
      {
        existsSync: () => { directReadCalled = true; return true; },
        lstatSync: () => { directReadCalled = true; return { isSymbolicLink: () => false, isFile: () => true, size: 10 }; },
        readFileSync: () => { directReadCalled = true; return Buffer.from('x'); },
      }
    );

    assert.equal(directReadCalled, false);
    assert.equal(sources[0].provenanceStatus, 'FORA_DO_DIRETORIO_AUTORIZADO');
    assert.equal(sources[0].verificationStatus, 'unverified');
    assert.equal(sources[0].type, 'unverified_reference');
    assert.ok(provenanceNotes.some(n => n.includes('fora dos diretórios autorizados')));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

// 9. Documento com hash divergente
await runTest('9. Documento com SHA-256 divergente é bloqueado (INTEGRIDADE_HASH_INVALIDA, score 0)', () => {
  const doc = 'Manual Oficial Mondial PE-38 5L 900W.';
  const evalRes = evaluateTypedSources(baseOpp([{
    type: 'official_manual',
    id: 'Manual Mondial PE-38',
    documentBytes: Buffer.from(doc, 'utf8'),
    supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
    verificationStatus: 'documented',
    consultedAt: '2026-12-01',
    consultationProof: {
      method: 'local_file',
      verifiedAt: '2026-12-01',
      documentIdentity: 'Manual Mondial PE-38',
      sha256: '0'.repeat(64),
    },
  }]), REF);

  assert.equal(evalRes.sourceDetails[0].status, 'INTEGRIDADE_HASH_INVALIDA');
  assert.equal(evalRes.evidenceQuality, 'INTEGRIDADE_INVALIDA');
  assert.equal(evalRes.validationLevels.integrity, false);
});

// 10. Documento sem evidência suficiente
await runTest('10. Documento sem bytes/hash nem evidência suficiente não atinge DOCUMENTAL_DISPONIVEL nem VERIFICADA', () => {
  const evalRes = evaluateTypedSources(baseOpp([{
    type: 'official_manual',
    id: 'Manual Mondial PE-38',
    supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
    verificationStatus: 'verified',
    consultedAt: '2026-12-01',
  }]), REF);

  assert.notEqual(evalRes.evidenceQuality, 'VERIFICADA');
  assert.notEqual(evalRes.evidenceQuality, 'DOCUMENTAL_DISPONIVEL');
  assert.equal(evalRes.validationLevels.integrity, false);
  assert.equal(evalRes.validationLevels.authenticity, false);
});

// 11. verificationStatus alterado artificialmente
await runTest('11. Elevar verificationStatus de documented para verified manualmente é bloqueado e rebaixado', () => {
  const doc = 'Manual Oficial Mondial PE-38 5L 900W.';
  const res = scoreEditorialOpportunity(baseOpp([{
    type: 'official_manual',
    id: 'Manual Mondial PE-38',
    documentBytes: Buffer.from(doc, 'utf8'),
    supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
    verificationStatus: 'verified',
    consultedAt: '2026-12-01',
    consultationProof: {
      method: 'caller_supplied',
      verifiedAt: '2026-12-01',
      documentIdentity: 'Manual Mondial PE-38',
      sha256: sha256(doc),
    },
  }]), { referenceDate: REF });

  assert.notEqual(res.evidenceQuality, 'VERIFICADA');
  assert.equal(res.classification, 'MONITORAR');
  assert.equal(res.validationLevels.authenticity, false);
});

// 12. Conteúdo documental ausente ou ilegível
await runTest('12. Conteúdo documental ausente ou ilegível retorna FONTE_INDISPONIVEL e score 0', () => {
  const evalRes = evaluateTypedSources(baseOpp([{
    type: 'official_manual',
    id: 'Manual Mondial PE-38',
    documentAccessible: false,
    provenanceStatus: 'ARQUIVO_LOCAL_AUSENTE',
    supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
    verificationStatus: 'verified',
    consultedAt: '2026-12-01',
  }]), REF);

  assert.equal(evalRes.evidenceQuality, 'FONTE_INDISPONIVEL');
  assert.equal(evalRes.sourceScore, 0);
  assert.equal(evalRes.validationLevels.authenticity, false);
});

// Regressão: documented legítimo com suporte no conteúdo real -> DOCUMENTAL_DISPONIVEL
await runTest('Regressão 1: Fonte documented com SHA-256 e conteúdo compatível preserva DOCUMENTAL_DISPONIVEL', () => {
  const doc = 'Manual Oficial Mondial Master Cooker PE-38 5L 900W com trava de segurança.';
  const res = scoreEditorialOpportunity(baseOpp([{
    type: 'official_manual',
    id: 'Manual Mondial PE-38',
    url: 'https://manuais.emondial.com/pe38.pdf',
    documentBytes: Buffer.from(doc, 'utf8'),
    supports: 'Capacidade 5L, potência 900W e trava de segurança da Mondial PE-38',
    coversClaims: ['c1'],
    verificationStatus: 'documented',
    consultedAt: '2026-12-01',
    consultationProof: {
      method: 'local_file',
      verifiedAt: '2026-12-01',
      documentIdentity: 'Manual Mondial PE-38',
      sha256: sha256(doc),
    },
  }], {
    claims: [{ id: 'c1', text: 'Trava de segurança e potência 900W da Mondial PE-38', requiresProof: true }],
  }), { referenceDate: REF });

  assert.equal(res.evidenceQuality, 'DOCUMENTAL_DISPONIVEL');
  assert.equal(res.validationLevels.identification, true);
  assert.equal(res.validationLevels.integrity, true);
  assert.equal(res.validationLevels.provenance, true);
  assert.equal(res.validationLevels.authenticity, false);
  assert.equal(res.validationLevels.editorialSupport, true);
  assert.equal(res.validationLevels.semanticMethod, 'heuristic_lexical_overlap_with_negation_check');
});

// Regressão 2: Comissão/preço bloqueado, data futura em proof.verifiedAt bloqueada e sanitização
await runTest('Regressão 2: Comissão bloqueada, verifiedAt futuro bloqueado e sanitização preservada', () => {
  assert.throws(
    () => scoreEditorialOpportunity(baseOpp([], { commissionRate: 10 }), { referenceDate: REF }),
    /campos comerciais\/comissão/
  );

  const doc = 'Manual Oficial Mondial PE-38 5L 900W.';
  const futureRes = evaluateTypedSources(baseOpp([{
    type: 'official_manual',
    id: 'Manual Mondial PE-38',
    documentBytes: Buffer.from(doc, 'utf8'),
    supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
    verificationStatus: 'documented',
    consultedAt: '2026-12-01',
    consultationProof: {
      method: 'local_file',
      verifiedAt: '2027-01-01',
      documentIdentity: 'Manual Mondial PE-38',
      sha256: sha256(doc),
    },
  }]), REF);
  assert.equal(futureRes.sourceDetails[0].status, 'DATA_FUTURA_INVALIDA');
  assert.equal(futureRes.sourceScore, 0);

  const clean = sanitizeShadowPayload({ a: 1, documentBytes: Buffer.from('x'), api_key: '123' });
  assert.equal('documentBytes' in clean, false);
  assert.equal('api_key' in clean, false);
  assert.equal(isControlledShadowEnvironment({ forceUncontrolledForTest: true }), false);
  assert.equal(isShadowModeEnabled({ forceUncontrolledForTest: true, shadowMode: true }), false);
  assert.equal(safeReadAuthorizedLocalFile('../.env').code, 'CAMINHO_SENSIVEL_BLOQUEADO');
});

console.log(`\n📊 Resultado 4B.20.6: ${passed} passaram, ${failed} falharam.\n`);
if (failed > 0) process.exit(1);
