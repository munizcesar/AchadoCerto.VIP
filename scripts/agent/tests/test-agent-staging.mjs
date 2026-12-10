#!/usr/bin/env node
import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  APPROVED_STAGING_MANIFEST,
  validateStagingPath,
  buildApprovedArtifactPaths,
  writeApprovedStagingManifest,
  readAndValidateStagingManifest,
  hasPreExistingCollision,
} from '../agent.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'test-agent-staging-'));
let passed = 0;
const total = 4;

try {
  // Prepara estrutura mínima em tmpdir
  const blogDir = path.join(tmpRoot, 'src', 'content', 'blog');
  const imgDir = path.join(tmpRoot, 'public', 'images', 'posts');
  const agentDir = path.join(tmpRoot, 'scripts', 'agent');
  fs.mkdirSync(blogDir, { recursive: true });
  fs.mkdirSync(imgDir, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const mdRel = 'src/content/blog/produto-teste.md';
  const imgRel = 'public/images/posts/produto-teste.webp';
  const histRel = 'scripts/agent/history.json';
  const outsideRel = 'package.json';

  const mdPath = path.join(tmpRoot, mdRel);
  const imgPath = path.join(tmpRoot, imgRel);
  const histPath = path.join(tmpRoot, histRel);
  fs.writeFileSync(mdPath, '---\ntitle: "Teste"\ndraft: true\n---\n', 'utf8');
  fs.writeFileSync(imgPath, 'webp-stub', 'utf8');
  fs.writeFileSync(histPath, '[]', 'utf8');
  fs.writeFileSync(path.join(tmpRoot, outsideRel), '{}', 'utf8');

  // Caso 1: validateStagingPath aceita padrões autorizados e rejeita os demais
  assert.strictEqual(validateStagingPath(mdRel, tmpRoot), mdRel);
  assert.strictEqual(validateStagingPath(imgRel, tmpRoot), imgRel);
  assert.strictEqual(validateStagingPath(histRel, tmpRoot), histRel);
  assert.throws(() => validateStagingPath(outsideRel, tmpRoot), /fora das áreas autorizadas/);
  assert.throws(() => validateStagingPath('../src/content/blog/produto-teste.md', tmpRoot), /Path traversal/);
  assert.throws(() => validateStagingPath(path.resolve(mdPath), tmpRoot), /Caminho absoluto/);
  assert.throws(() => validateStagingPath('src/content/blog/inexistente.md', tmpRoot), /não existe no disco/);
  console.log('✅ Caso 1: validateStagingPath aceita padrões autorizados e rejeita os demais');
  passed++;

  // Caso 2: buildApprovedArtifactPaths inclui só caminhos autorizados (e respeita historyPreDirty)
  const cleanPaths = buildApprovedArtifactPaths({
    projectRoot: tmpRoot,
    mdPath,
    imgPath,
    preBlogFiles: new Map(),
    preImgFiles: new Map(),
    historyPreDirty: { checked: true, dirty: false },
  });
  assert.deepStrictEqual(cleanPaths, [mdRel, imgRel, histRel]);

  const dirtyHistoryPaths = buildApprovedArtifactPaths({
    projectRoot: tmpRoot,
    mdPath,
    imgPath,
    preBlogFiles: new Map(),
    preImgFiles: new Map(),
    historyPreDirty: { checked: true, dirty: true, reason: 'já modificado' },
  });
  assert.deepStrictEqual(dirtyHistoryPaths, [mdRel, imgRel]);
  console.log('✅ Caso 2: buildApprovedArtifactPaths inclui só caminhos autorizados');
  passed++;

  // Caso 3: writeApprovedStagingManifest e readAndValidateStagingManifest em tmpdir
  const writtenPath = writeApprovedStagingManifest({
    projectRoot: tmpRoot,
    executionId: 'exec-test-001',
    paths: cleanPaths,
  });
  assert.strictEqual(writtenPath, path.join(tmpRoot, APPROVED_STAGING_MANIFEST));
  const readBack = readAndValidateStagingManifest(tmpRoot);
  assert.strictEqual(readBack.exists, true);
  assert.strictEqual(readBack.executionId, 'exec-test-001');
  assert.deepStrictEqual(readBack.paths, [mdRel, imgRel, histRel]);
  console.log('✅ Caso 3: write/read do manifesto em tmpdir funciona e valida caminhos');
  passed++;

  // Caso 4: hasPreExistingCollision detecta colisão com artigo/imagem preexistente
  const colMd = hasPreExistingCollision({
    mdPath,
    imgPath,
    preBlogFiles: new Map([['produto-teste.md', Buffer.from('orig')]]),
    preImgFiles: new Map(),
  });
  assert.strictEqual(colMd.collided, true);

  const noCol = hasPreExistingCollision({
    mdPath,
    imgPath,
    preBlogFiles: new Map([['outro.md', Buffer.from('orig')]]),
    preImgFiles: new Map(),
  });
  assert.strictEqual(noCol.collided, false);
  console.log('✅ Caso 4: hasPreExistingCollision detecta colisão preexistente');
  passed++;

  console.log(`\n📊 Resultado offline: ${passed}/${total}`);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
