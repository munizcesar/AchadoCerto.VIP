const assert = require('node:assert/strict');
const {
  MERCADO_LIVRE_DOMAINS,
  UrlSecurityError,
  isBlockedIp,
  validateUrlSyntax
} = require('./url-guard');

let passed = 0;
function ok(name) {
  passed += 1;
  console.log(`PASS: ${name}`);
}

// 1. URL de domínio permitido passa na validação
{
  const parsed = validateUrlSyntax('https://www.mercadolivre.com.br/item-teste', {
    allowedDomains: MERCADO_LIVRE_DOMAINS
  });
  assert.equal(parsed.hostname, 'www.mercadolivre.com.br');
  ok('1. URL de dominio permitido passa na validacao');
}

// 2. URL com IP privado/loopback/metadata falha
{
  assert.equal(isBlockedIp('127.0.0.1'), true);
  assert.equal(isBlockedIp('10.0.0.1'), true);
  assert.equal(isBlockedIp('169.254.169.254'), true);
  assert.throws(
    () => validateUrlSyntax('http://127.0.0.1/admin', { allowedDomains: MERCADO_LIVRE_DOMAINS }),
    err => err instanceof UrlSecurityError
  );
  assert.throws(
    () => validateUrlSyntax('http://169.254.169.254/latest/meta-data/', { allowedDomains: MERCADO_LIVRE_DOMAINS }),
    err => err instanceof UrlSecurityError
  );
  ok('2. URL com IP privado/loopback/metadata falha');
}

// 3. URL javascript: ou data: falha
{
  assert.throws(
    () => validateUrlSyntax('javascript:alert(1)', { allowedDomains: MERCADO_LIVRE_DOMAINS }),
    err => err instanceof UrlSecurityError
  );
  assert.throws(
    () => validateUrlSyntax('data:text/html,<script>alert(1)</script>', { allowedDomains: MERCADO_LIVRE_DOMAINS }),
    err => err instanceof UrlSecurityError
  );
  ok('3. URL javascript: ou data: falha');
}

// 4. URL de domínio fora da allowlist falha
{
  assert.throws(
    () => validateUrlSyntax('https://evil.example.com/produto', { allowedDomains: MERCADO_LIVRE_DOMAINS }),
    err => err instanceof UrlSecurityError
  );
  ok('4. URL de dominio fora da allowlist falha');
}

console.log(`\nALL PASSED: ${passed}/4 cases`);
