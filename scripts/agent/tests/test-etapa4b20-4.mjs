#!/usr/bin/env node
/**
 * test-etapa4b20-4.mjs — Auditoria de Autenticidade, Integridade, Isolamento e Segurança Local
 * AchadoCerto.VIP — Etapa 4B.20.4
 *
 * Execução:
 *   node scripts/agent/tests/test-etapa4b20-4.mjs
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
  sanitizeShadowPayload,
  resetShadowCache,
  runEditorialShadowEvaluation,
} from '../strategy/shadow-mode.js';
import { createEditorialPlan } from '../content/editorial-planner.js';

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

console.log('\n🧪 ETAPA 4B.20.4 — AUDITORIA DE AUTENTICIDADE, INTEGRIDADE E ISOLAMENTO\n');

await runTest('1. Integridade SHA-256 válida SEM origem confiável: integrity=true, authenticity=false, NÃO vira VERIFICADA', () => {
  const arbitraryDoc = 'Manual Oficial Mondial Master Cooker PE-38 5L 900W fornecido por chamador arbitrário.';
  const res = scoreEditorialOpportunity({
    id: 'arbitrary-with-hash',
    type: 'EVERGREEN',
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    pillar: 'casa',
    keywords: ['panela', 'mondial', 'pe-38'],
    readerNeed: 'Avaliar segurança e potência',
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      documentBytes: Buffer.from(arbitraryDoc, 'utf8'),
      supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
      verificationStatus: 'verified',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'caller_supplied_bytes',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-38',
        sha256: sha256(arbitraryDoc),
      },
    }],
  }, { referenceDate: REF });

  assert.notEqual(res.evidenceQuality, 'VERIFICADA');
  assert.equal(res.classification, 'MONITORAR');

  const evalOnly = evaluateTypedSources({
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      documentBytes: Buffer.from(arbitraryDoc, 'utf8'),
      supports: 'Capacidade 5L e potência 900W da Mondial PE-38',
      verificationStatus: 'verified',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'caller_supplied_bytes',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-38',
        sha256: sha256(arbitraryDoc),
      },
    }],
  }, REF);

  assert.equal(evalOnly.validationLevels.identification, true);
  assert.equal(evalOnly.validationLevels.integrity, true);
  assert.equal(evalOnly.validationLevels.authenticity, false);
});

await runTest('2. Integridade + Identidade + Suporte com originAttestation autodeclarado -> NÃO vira VERIFICADA (authenticity=false)', () => {
  const doc = 'Manual Oficial Mondial Master Cooker PE-38 5L 900W trava de segurança.';
  const res = scoreEditorialOpportunity({
    id: 'trusted-verified',
    type: 'EVERGREEN',
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    pillar: 'casa',
    keywords: ['panela', 'mondial', 'pe-38'],
    readerNeed: 'Avaliar segurança e potência',
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      documentBytes: Buffer.from(doc, 'utf8'),
      originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'manuais.emondial.com' },
      supports: 'Capacidade 5L, potência 900W e trava de segurança da Mondial PE-38',
      verificationStatus: 'verified',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'local_pdf_verified',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-38',
        sha256: sha256(doc),
      },
    }],
  }, { referenceDate: REF });

  assert.notEqual(res.evidenceQuality, 'VERIFICADA');
  assert.equal(res.evidenceQuality, 'PARCIAL');
  assert.equal(res.classification, 'MONITORAR');
  assert.equal(res.validationLevels.integrity, true);
  assert.equal(res.validationLevels.authenticity, false);
});

await runTest('3. Segurança da leitura local: bloqueia traversal, .env, fora da pasta, symlink, diretório, tamanho, extensão e TOCTOU', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'achadocerto-sec-'));
  try {
    const authDir = path.join(tmpRoot, 'authorized');
    const outsideDir = path.join(tmpRoot, 'outside');
    fs.mkdirSync(authDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    const validTxt = path.join(authDir, 'manual-pe38.txt');
    fs.writeFileSync(validTxt, 'Manual Mondial PE-38 5L 900W.');

    const outsideTxt = path.join(outsideDir, 'externo.txt');
    fs.writeFileSync(outsideTxt, 'Arquivo fora da pasta autorizada.');

    const badExt = path.join(authDir, 'script.exe');
    fs.writeFileSync(badExt, 'MZ');

    const subDir = path.join(authDir, 'subdir.txt');
    fs.mkdirSync(subDir);

    // Traversal
    assert.equal(safeReadAuthorizedLocalFile('../outside/externo.txt', { authorizedRoots: [authDir] }).code, 'TRAVERSAL_BLOQUEADO');
    // .env
    assert.equal(safeReadAuthorizedLocalFile(path.join(authDir, '.env'), { authorizedRoots: [authDir] }).code, 'CAMINHO_SENSIVEL_BLOQUEADO');
    // Fora da pasta autorizada
    assert.equal(safeReadAuthorizedLocalFile(outsideTxt, { authorizedRoots: [authDir] }).code, 'FORA_DO_DIRETORIO_AUTORIZADO');
    // Extensão incompatível
    assert.equal(safeReadAuthorizedLocalFile(badExt, { authorizedRoots: [authDir] }).code, 'TIPO_ARQUIVO_INCOMPATIVEL');
    // Diretório informado como arquivo
    assert.equal(safeReadAuthorizedLocalFile(subDir, { authorizedRoots: [authDir] }).code, 'NAO_E_ARQUIVO_REGULAR');
    // Arquivo muito grande
    assert.equal(safeReadAuthorizedLocalFile(validTxt, { authorizedRoots: [authDir], maxBytes: 5 }).code, 'ARQUIVO_MUITO_GRANDE');
    // Symlink mockado
    assert.equal(
      safeReadAuthorizedLocalFile(validTxt, {
        authorizedRoots: [authDir],
        fileSystem: {
          existsSync: () => true,
          lstatSync: () => ({ isSymbolicLink: () => true, isFile: () => false, size: 10 }),
        },
      }).code,
      'SYMLINK_BLOQUEADO'
    );
    // Arquivo alterado durante a leitura (TOCTOU)
    assert.equal(
      safeReadAuthorizedLocalFile(validTxt, {
        authorizedRoots: [authDir],
        fileSystem: {
          existsSync: () => true,
          lstatSync: () => ({ isSymbolicLink: () => false, isFile: () => true, size: 10 }),
          readFileSync: () => Buffer.from('alterado durante leitura!!', 'utf8'),
        },
      }).code,
      'ARQUIVO_ALTERADO_NA_LEITURA'
    );
    // Leitura autorizada válida
    const okRead = safeReadAuthorizedLocalFile(validTxt, { authorizedRoots: [authDir] });
    assert.equal(okRead.ok, true);

    // Integração com evaluateTypedSources usando diretório autorizado (provenance=true, authenticity=false)
    const authEval = evaluateTypedSources(
      {
        title: 'Panela de Pressão Elétrica Mondial PE-38',
        sources: [{
          type: 'official_manual',
          id: 'Manual Mondial PE-38',
          localPath: validTxt,
          supports: 'Manual Mondial PE-38 5L 900W',
          verificationStatus: 'documented',
          consultedAt: '2026-12-01',
          consultationProof: {
            method: 'local_pdf_verified',
            verifiedAt: '2026-12-01',
            documentIdentity: 'Manual Mondial PE-38',
            sha256: sha256(okRead.bytes),
          },
        }],
      },
      REF,
      { authorizedSourceRoots: [authDir] }
    );
    assert.equal(authEval.evidenceQuality, 'DOCUMENTAL_DISPONIVEL');
    assert.equal(authEval.validationLevels.provenance, true);
    assert.equal(authEval.validationLevels.authenticity, false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

await runTest('4. Identidade documental: modelo diferente, conteúdo trocado, sem ID e versão conflitante', () => {
  // Conteúdo de outro produto com nome/título certo
  const wrongProductDoc = 'Manual do Liquidificador Turbo Power 500W.';
  const resWrongProduct = evaluateTypedSources({
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      documentBytes: Buffer.from(wrongProductDoc, 'utf8'),
      supports: 'Capacidade 5L da Mondial PE-38',
      verificationStatus: 'verified',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'local_pdf_verified',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-38',
        sha256: sha256(wrongProductDoc),
      },
    }],
  }, REF);
  assert.equal(resWrongProduct.sourceDetails[0].status, 'IDENTIDADE_INCOMPATIVEL');
  assert.equal(resWrongProduct.sourceScore, 0);

  // PDF sem identificação de modelo quando identidade declara PE-38
  const noIdDoc = 'Instruções gerais de uso doméstico na cozinha.';
  const resNoId = evaluateTypedSources({
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      documentBytes: Buffer.from(noIdDoc, 'utf8'),
      supports: 'Capacidade 5L da Mondial PE-38',
      verificationStatus: 'verified',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'local_pdf_verified',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-38',
        sha256: sha256(noIdDoc),
      },
    }],
  }, REF);
  assert.equal(resNoId.sourceDetails[0].status, 'IDENTIDADE_INCOMPATIVEL');

  // Versão conflitante (declarada 2.0, conteúdo diz v1.0)
  const v1Doc = 'Manual Oficial Mondial PE-38 v1.0 5L 900W.';
  const resVersionConflict = evaluateTypedSources({
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      documentBytes: Buffer.from(v1Doc, 'utf8'),
      supports: 'Capacidade 5L da Mondial PE-38',
      verificationStatus: 'verified',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'local_pdf_verified',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-38',
        documentVersion: '2.0',
        sha256: sha256(v1Doc),
      },
    }],
  }, REF);
  assert.equal(resVersionConflict.sourceDetails[0].status, 'IDENTIDADE_INCOMPATIVEL');
});

await runTest('5. Fonte oficial autenticada que NÃO sustenta afirmação específica -> MONITORAR', () => {
  const doc = 'Manual Oficial Mondial PE-38 5L 900W trava de tampa.';
  const res = scoreEditorialOpportunity({
    id: 'official-no-claim-support',
    type: 'EVERGREEN',
    title: 'Panela de Pressão Elétrica Mondial PE-38',
    pillar: 'casa',
    claims: [{ id: 'c1', text: 'Limites internos 4/5 e 3/5 da cuba', requiresProof: true }],
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      documentBytes: Buffer.from(doc, 'utf8'),
      originAttestation: { verifiedBy: 'trusted_registry', officialDomain: 'manuais.emondial.com' },
      supports: 'Trava de tampa e potência 900W da Mondial PE-38',
      coversClaims: ['c1'],
      verificationStatus: 'verified',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'local_pdf_verified',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-38',
        sha256: sha256(doc),
      },
    }],
  }, { referenceDate: REF });

  assert.equal(res.classification, 'MONITORAR');
  assert.equal(res.evidenceQuality, 'PARCIAL');
});

await runTest('6. Sanitização de relatório remove documentBytes, documentContent, rawContent e segredos', () => {
  const payload = {
    opportunityId: 'test',
    sha256: 'abc123',
    documentBytes: Buffer.from('CONTEUDO INTEGRAL SECRETO', 'utf8'),
    documentContent: 'Texto integral do documento',
    rawContent: 'Raw',
    privateKey: '-----BEGIN PRIVATE KEY-----',
    api_key: 'secret',
  };
  const clean = sanitizeShadowPayload(payload);
  assert.equal('documentBytes' in clean, false);
  assert.equal('documentContent' in clean, false);
  assert.equal('rawContent' in clean, false);
  assert.equal('privateKey' in clean, false);
  assert.equal('api_key' in clean, false);
  assert.equal(clean.sha256, 'abc123');

  // Shadow Mode com bytes arbitrários sem atestado não promove para VERIFICADA
  const arbitrary = 'Manual PE-38 sem atestado.';
  const product = { product_name: 'Panela de Pressão Elétrica Mondial PE-38 5L', category: 'casa' };
  const kb = {
    benefits: ['Segurança'],
    sources: [{
      type: 'official_manual',
      id: 'Manual Mondial PE-38',
      documentBytes: Buffer.from(arbitrary, 'utf8'),
      supports: 'Segurança da Mondial PE-38',
      verificationStatus: 'verified',
      consultedAt: '2026-12-01',
      consultationProof: {
        method: 'caller_supplied_bytes',
        verifiedAt: '2026-12-01',
        documentIdentity: 'Manual Mondial PE-38',
        sha256: sha256(arbitrary),
      },
    }],
  };
  resetShadowCache();
  const shadow = runEditorialShadowEvaluation({
    canonicalProduct: product,
    knowledge: kb,
    currentPlan: createEditorialPlan(product, kb),
    referenceDate: REF,
    persistReport: false,
    inventoryLoader: () => ({ articles: [], products: [] }),
    dryRunRunner: () => ({ inventorySummary: { totalArticles: 0, totalProducts: 0 }, opportunities: [] }),
  });
  assert.notEqual(shadow.report.comparisons[0].evidenceQuality, 'VERIFICADA');
  assert.notEqual(shadow.report.comparisons[0].newEngineClassification, 'PRODUZIR');
});

console.log(`\n📊 Resultado 4B.20.4: ${passed} passaram, ${failed} falharam.\n`);
if (failed > 0) process.exit(1);
