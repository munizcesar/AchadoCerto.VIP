export function validateMandatoryDraftFrontmatter(markdown) {
  if (typeof markdown !== 'string' || !markdown.trim()) {
    return { valid: false, reason: 'Markdown vazio ou inválido: frontmatter obrigatório com draft: true ausente' };
  }
  const fmMatch = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!fmMatch) {
    return { valid: false, reason: 'Frontmatter YAML ausente: draft: true obrigatório' };
  }
  const frontmatter = fmMatch[1];
  const draftLines = frontmatter
    .split(/\r?\n/)
    .map(line => line.match(/^draft\s*:\s*(.*)$/i))
    .filter(Boolean);

  if (draftLines.length === 0) {
    return { valid: false, reason: 'Campo obrigatório "draft" ausente no frontmatter' };
  }
  if (draftLines.length > 1) {
    return { valid: false, reason: 'Campo "draft" duplicado no frontmatter' };
  }

  const rawValue = draftLines[0][1].replace(/\s+#.*$/, '').trim().toLowerCase();
  if (rawValue !== 'true') {
    return { valid: false, reason: `Campo "draft" inválido ("${draftLines[0][1].trim()}"): somente "draft: true" é permitido` };
  }
  return { valid: true, reason: 'ok' };
}

export function assertMandatoryDraftFrontmatter(markdown, context = 'artigo gerado') {
  const check = validateMandatoryDraftFrontmatter(markdown);
  if (!check.valid) {
    const err = new Error(`Bloqueio de rascunho obrigatório (${context}): ${check.reason}`);
    err.fatalDraftViolation = true;
    throw err;
  }
  return check;
}
