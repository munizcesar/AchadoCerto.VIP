const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const tls = require('node:tls');
const axios = require('axios');

const urlGuard = require('./url-guard');
const {
  MERCADO_LIVRE_DOMAINS,
  SUPPORTED_MARKETPLACE_DOMAINS,
  UrlSecurityError,
  UrlUpstreamError,
  isBlockedIp,
  isShortenedMercadoLivreUrl,
  validateUrlSyntax,
  resolveAndValidateHost,
  createPinnedLookup,
  defaultHttpRequest,
  safeExpandUrl
} = urlGuard;
const MercadoLivreAPI = require('./mercadolivre-api');

// ============ Gerador puro em node:crypto de Certificado X.509v3 para testes TLS locais ============
function derLen(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
  return Buffer.concat([Buffer.from([tag]), derLen(buf.length), buf]);
}

function derSeq(...items) {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(...items) {
  return derTag(0x31, Buffer.concat(items));
}

function derInt(value) {
  let buf = Buffer.isBuffer(value) ? value : Buffer.from(value.toString(16).padStart(2, '0'), 'hex');
  if (buf.length === 0) buf = Buffer.from([0]);
  if (buf[0] & 0x80) buf = Buffer.concat([Buffer.from([0x00]), buf]);
  return derTag(0x02, buf);
}

function derBitString(buf) {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), buf]));
}

function derOctetString(buf) {
  return derTag(0x04, buf);
}

function derOid(oidStr) {
  const parts = oidStr.split('.').map(Number);
  const out = [40 * parts[0] + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i];
    if (val === 0) {
      out.push(0);
      continue;
    }
    const stack = [];
    while (val > 0) {
      stack.unshift((val & 0x7f) | (stack.length > 0 ? 0x80 : 0));
      val >>= 7;
    }
    out.push(...stack);
  }
  return derTag(0x06, Buffer.from(out));
}

function createSelfSignedCert(dnsName) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });

  const sha256WithRsaAlg = derSeq(derOid('1.2.840.113549.1.1.11'), derTag(0x05, Buffer.alloc(0)));
  const commonName = derSeq(
    derSet(derSeq(derOid('2.5.4.3'), derTag(0x0c, Buffer.from(dnsName, 'utf8'))))
  );
  const validity = derSeq(
    derTag(0x17, Buffer.from('260101000000Z', 'ascii')),
    derTag(0x17, Buffer.from('320101000000Z', 'ascii'))
  );

  // SAN extension (2.5.29.17): dNSName [2] IMPLICIT IA5String
  const sanSeq = derSeq(derTag(0x82, Buffer.from(dnsName, 'ascii')));
  const sanExt = derSeq(derOid('2.5.29.17'), derOctetString(sanSeq));

  // BasicConstraints (2.5.29.19): CA=false
  const bcExt = derSeq(derOid('2.5.29.19'), derOctetString(derSeq()));

  const extensions = derTag(0xa3, derSeq(sanExt, bcExt));
  const serial = crypto.randomBytes(8);
  serial[0] &= 0x7f;
  if (serial[0] === 0) serial[0] = 1;

  const tbs = derSeq(
    derTag(0xa0, derInt(2)), // v3
    derInt(serial),
    sha256WithRsaAlg,
    commonName,
    validity,
    commonName,
    spkiDer,
    extensions
  );

  const signature = crypto.sign('sha256', tbs, privateKey);
  const certDer = derSeq(tbs, sha256WithRsaAlg, derBitString(signature));
  const b64 = certDer.toString('base64').match(/.{1,64}/g).join('\n');
  const certPem = `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;

  const parsedCert = new crypto.X509Certificate(certPem);
  assert.ok(parsedCert.subjectAltName.includes(`DNS:${dnsName}`), 'Generated cert must contain SAN');

  return { key: keyPem, cert: certPem };
}

async function runTests() {
  let passed = 0;
  let trapHits = 0;

  function testOk(name) {
    passed += 1;
    console.log(`PASS: ${name}`);
  }

  // Trap server simulating internal/metadata endpoint (must NEVER be contacted)
  const trapServer = http.createServer((_req, res) => {
    trapHits += 1;
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('INTERNAL_SECRET_DATA');
  });
  await new Promise((resolve) => trapServer.listen(0, '127.0.0.1', resolve));
  const trapPort = trapServer.address().port;

  // Real local HTTP test server for defaultHttpRequest behavioral tests
  let lastHttpHostHeader = null;
  let bodyBytesAbortedCounter = 0;
  const httpTestServer = http.createServer((req, res) => {
    lastHttpHostHeader = req.headers.host;

    if (req.url === '/head-large-cl') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': '250000'
      });
      res.end();
      return;
    }

    if (req.url === '/sec/get-fallback') {
      if (req.method === 'HEAD') {
        res.writeHead(405, { Allow: 'GET' });
        res.end();
        return;
      }
      res.writeHead(302, {
        Location: '/p/MLB123456',
        'Content-Type': 'text/html'
      });
      res.write('<html><body>Redirecting...');
      setTimeout(() => {
        if (!res.destroyed) {
          res.end('x'.repeat(200 * 1024));
        }
      }, 20);
      return;
    }

    if (req.url === '/p/MLB123456') {
      res.writeHead(200, {
        'Content-Type': 'text/html',
        'Content-Length': '200000'
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      // Large HTML body on GET; when readBody=false client destroys socket immediately
      res.write('<html><body>');
      const chunk = 'A'.repeat(64 * 1024);
      let sent = 0;
      const sendMore = () => {
        if (res.destroyed || req.destroyed) {
          bodyBytesAbortedCounter += 1;
          return;
        }
        if (sent >= 3) {
          res.end('</body></html>');
          return;
        }
        sent += 1;
        res.write(chunk);
        setTimeout(sendMore, 10);
      };
      setTimeout(sendMore, 10);
      return;
    }

    if (req.url === '/slow') {
      setTimeout(() => {
        if (!res.destroyed) {
          res.writeHead(200);
          res.end('too late');
        }
      }, 500);
      return;
    }

    if (req.url === '/chunked-huge') {
      res.writeHead(200, { 'Content-Type': 'text/plain' }); // Transfer-Encoding: chunked (no Content-Length)
      let chunksSent = 0;
      const interval = setInterval(() => {
        if (res.destroyed || chunksSent >= 12) {
          clearInterval(interval);
          if (!res.destroyed) res.end();
          return;
        }
        chunksSent += 1;
        res.write('B'.repeat(512));
      }, 5);
      return;
    }

    if (req.url === '/cl-huge') {
      res.writeHead(200, {
        'Content-Type': 'text/plain',
        'Content-Length': '200000'
      });
      res.end('C'.repeat(2048));
      return;
    }

    if (req.url === '/pin-proof') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('PINNED_OK');
      return;
    }

    res.writeHead(404);
    res.end('not found');
  });
  await new Promise((resolve) => httpTestServer.listen(0, '127.0.0.1', resolve));
  const httpTestPort = httpTestServer.address().port;

  // Real local HTTPS servers for SNI & TLS verification tests
  const validMlCert = createSelfSignedCert('www.mercadolivre.com.br');
  const wrongHostCert = createSelfSignedCert('wrong-host.example');

  let capturedSniServername = null;
  const validHttpsServer = https.createServer(
    {
      key: validMlCert.key,
      cert: validMlCert.cert,
      SNICallback: (servername, cb) => {
        capturedSniServername = servername;
        cb(null, tls.createSecureContext({ key: validMlCert.key, cert: validMlCert.cert }));
      }
    },
    (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': '120000' });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end('HTTPS_OK');
      }
    }
  );
  await new Promise((resolve) => validHttpsServer.listen(0, '127.0.0.1', resolve));
  const validHttpsPort = validHttpsServer.address().port;

  const wrongHostHttpsServer = https.createServer(
    { key: wrongHostCert.key, cert: wrongHostCert.cert },
    (_req, res) => {
      res.writeHead(200);
      res.end('SHOULD_FAIL_TLS');
    }
  );
  await new Promise((resolve) => wrongHostHttpsServer.listen(0, '127.0.0.1', resolve));
  const wrongHostHttpsPort = wrongHostHttpsServer.address().port;

  try {
    // 1. Disallowed protocols
    for (const badUrl of [
      'file:///etc/passwd',
      'ftp://mercadolivre.com.br/item',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'gopher://127.0.0.1:6379/_INFO'
    ]) {
      assert.throws(
        () => validateUrlSyntax(badUrl),
        (err) => err instanceof UrlSecurityError && err.code === 'DISALLOWED_PROTOCOL'
      );
    }
    testOk('1. Disallowed protocols rejected');

    // 2. Localhost, loopback, 0.0.0.0, IPv6 loopback, mapped IPv4, alternative IPv4 notations
    for (const badUrl of [
      `http://127.0.0.1:${trapPort}/secret`,
      'http://localhost/admin',
      'http://localhost.localdomain/',
      'http://sub.localhost/',
      'http://0.0.0.0/',
      'http://2130706433/',
      'http://0177.0.0.1/',
      'http://0x7f000001/',
      'http://127.1/',
      'http://[::1]/',
      'http://[::ffff:127.0.0.1]/'
    ]) {
      assert.throws(
        () => validateUrlSyntax(badUrl),
        (err) => err instanceof UrlSecurityError
      );
    }
    testOk('2. Loopback, localhost, and alternative IPv4 notations rejected');

    // 3. Private/CGNAT/link-local/reserved IPv4 & IPv6 (including IPv4-translated & ORCHIDv2) + Cloud Metadata
    for (const blockedIp of [
      '10.0.0.1',
      '10.255.255.254',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.0.1',
      '192.168.1.100',
      '100.64.0.1',
      '100.127.255.254',
      '169.254.169.254',
      '169.254.0.1',
      '192.0.2.1',
      '198.18.0.1',
      '224.0.0.1',
      '255.255.255.255',
      '::',
      '::1',
      '::ffff:10.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:0:127.0.0.1',
      '::ffff:0:10.0.0.1',
      '64:ff9b::127.0.0.1',
      '2001::1',
      '2001:20::1',
      '2002:7f00:0001::',
      'fc00::1',
      'fd00:ec2::254',
      'fe80::1',
      'fe80::1%eth0',
      'ff02::1'
    ]) {
      assert.equal(isBlockedIp(blockedIp), true, `Expected blocked IP: ${blockedIp}`);
    }
    assert.equal(isBlockedIp('172.32.0.1'), false);
    assert.equal(isBlockedIp('8.8.8.8'), false);
    assert.equal(isBlockedIp('2001:4860:4860::8888'), false);
    assert.equal(isBlockedIp('2606:4700:4700::1111'), false);

    assert.throws(
      () => validateUrlSyntax('http://metadata.google.internal/computeMetadata/v1/'),
      (err) => err instanceof UrlSecurityError
    );
    assert.throws(
      () => validateUrlSyntax('http://[fd00:ec2::254]/latest/meta-data/'),
      (err) => err instanceof UrlSecurityError
    );
    testOk('3. Private/reserved/IPv4-translated/ORCHIDv2 CIDRs & cloud metadata blocked, public IPv6 allowed');

    // 4. Embedded credentials, explicit ports, control chars, oversized URLs
    for (const badUrl of [
      'https://user:pass@mercadolivre.com.br/sec/abc',
      'https://mercadolivre.com@evil.com/sec/abc',
      'https://mercadolivre.com.br:8080/sec/abc',
      'http://mercadolivre.com.br:443/sec/abc',
      'https://mercadolivre.com.br:80/sec/abc',
      'https://mercadolivre.com.br/sec/abc\r\nInjected: true',
      `https://mercadolivre.com.br/${'a'.repeat(2050)}`
    ]) {
      assert.throws(
        () => validateUrlSyntax(badUrl),
        (err) => err instanceof UrlSecurityError
      );
    }
    testOk('4. Embedded credentials, explicit ports, control chars, and long URLs rejected');

    // 5. Domain allowlist & spoofing/homograph checks
    for (const badUrl of [
      'https://example.com/item',
      'https://evil-mercadolivre.com.br/sec/abc',
      'https://mercadolivre.com.br.evil.com/sec/abc',
      'https://m\u0435rcadolivre.com/sec/abc'
    ]) {
      assert.throws(
        () => validateUrlSyntax(badUrl),
        (err) => err instanceof UrlSecurityError && err.code === 'DISALLOWED_HOST'
      );
    }
    testOk('5. Non-allowlisted and spoofed/homograph domains rejected');

    // 6. REAL defaultHttpRequest: HEAD with Content-Length > 64KB, trailing-dot normalization, & GET readBody=false
    const headLargeRes = await defaultHttpRequest({
      parsedUrl: new URL('http://www.mercadolivre.com.br./head-large-cl'),
      method: 'HEAD',
      pinnedAddresses: [{ address: '127.0.0.1', family: 4 }],
      timeoutMs: 2000,
      maxResponseBytes: 64 * 1024,
      readBody: false,
      port: httpTestPort
    });
    assert.equal(headLargeRes.statusCode, 200);
    assert.equal(headLargeRes.bytesRead, 0);
    assert.equal(headLargeRes.headers['content-length'], '250000');
    assert.equal(lastHttpHostHeader, `www.mercadolivre.com.br:${httpTestPort}`);

    const getFallbackStep1 = await defaultHttpRequest({
      parsedUrl: new URL('http://www.mercadolivre.com.br/sec/get-fallback'),
      method: 'HEAD',
      pinnedAddresses: [{ address: '127.0.0.1', family: 4 }],
      timeoutMs: 2000,
      maxResponseBytes: 64 * 1024,
      readBody: false,
      port: httpTestPort
    });
    assert.equal(getFallbackStep1.statusCode, 405);

    const getFallbackStep2 = await defaultHttpRequest({
      parsedUrl: new URL('http://www.mercadolivre.com.br/sec/get-fallback'),
      method: 'GET',
      pinnedAddresses: [{ address: '127.0.0.1', family: 4 }],
      timeoutMs: 2000,
      maxResponseBytes: 64 * 1024,
      readBody: false,
      port: httpTestPort
    });
    assert.equal(getFallbackStep2.statusCode, 302);
    assert.equal(getFallbackStep2.headers.location, '/p/MLB123456');
    assert.equal(getFallbackStep2.bytesRead, 0);

    const getFinalNoBody = await defaultHttpRequest({
      parsedUrl: new URL('http://www.mercadolivre.com.br/p/MLB123456'),
      method: 'GET',
      pinnedAddresses: [{ address: '127.0.0.1', family: 4 }],
      timeoutMs: 2000,
      maxResponseBytes: 64 * 1024,
      readBody: false,
      port: httpTestPort
    });
    assert.equal(getFinalNoBody.statusCode, 200);
    assert.equal(getFinalNoBody.bytesRead, 0);
    testOk('6. Real defaultHttpRequest handles HEAD >64KB CL, trailing dot, and GET without body download');

    // 7. REAL defaultHttpRequest: real timeout, chunked overflow, & Content-Length overflow when readBody=true
    const t0 = Date.now();
    await assert.rejects(
      () => defaultHttpRequest({
        parsedUrl: new URL('http://www.mercadolivre.com.br/slow'),
        method: 'GET',
        pinnedAddresses: [{ address: '127.0.0.1', family: 4 }],
        timeoutMs: 60,
        maxResponseBytes: 64 * 1024,
        readBody: true,
        port: httpTestPort
      }),
      (err) => err instanceof UrlUpstreamError && err.code === 'REQUEST_TIMEOUT' && err.statusCode === 504
    );
    const elapsedReqTimeout = Date.now() - t0;
    assert.ok(elapsedReqTimeout < 400, `Expected fast real timeout, took ${elapsedReqTimeout}ms`);

    await assert.rejects(
      () => defaultHttpRequest({
        parsedUrl: new URL('http://www.mercadolivre.com.br/chunked-huge'),
        method: 'GET',
        pinnedAddresses: [{ address: '127.0.0.1', family: 4 }],
        timeoutMs: 2000,
        maxResponseBytes: 1024,
        readBody: true,
        port: httpTestPort
      }),
      (err) => err instanceof UrlUpstreamError && err.code === 'RESPONSE_TOO_LARGE' && err.statusCode === 502
    );

    await assert.rejects(
      () => defaultHttpRequest({
        parsedUrl: new URL('http://www.mercadolivre.com.br/cl-huge'),
        method: 'GET',
        pinnedAddresses: [{ address: '127.0.0.1', family: 4 }],
        timeoutMs: 2000,
        maxResponseBytes: 1024,
        readBody: true,
        port: httpTestPort
      }),
      (err) => err instanceof UrlUpstreamError && err.code === 'RESPONSE_TOO_LARGE' && err.statusCode === 502
    );
    testOk('7. Real defaultHttpRequest enforces real timeout (504) and chunked/CL byte limits (502)');

    // 8. REAL createPinnedLookup + http.request integration (async callback + non-existent DNS host -> pinned IP)
    const pinnedLookup = createPinnedLookup([{ address: '127.0.0.1', family: 4 }]);
    let syncReturnCheck = false;
    await new Promise((resolve, reject) => {
      pinnedLookup('nao-existe-no-dns.mercadolivre.com.br', { all: true }, (err, list) => {
        assert.equal(syncReturnCheck, true, 'createPinnedLookup must invoke callback asynchronously');
        if (err) return reject(err);
        assert.deepEqual(list, [{ address: '127.0.0.1', family: 4 }]);
        resolve();
      });
      syncReturnCheck = true;
    });

    const pinnedHttpProof = await defaultHttpRequest({
      parsedUrl: new URL('http://nao-existe-no-dns-real-12345.mercadolivre.com.br/pin-proof'),
      method: 'GET',
      pinnedAddresses: [{ address: '127.0.0.1', family: 4 }],
      timeoutMs: 2000,
      maxResponseBytes: 4096,
      readBody: true,
      port: httpTestPort
    });
    assert.equal(pinnedHttpProof.statusCode, 200);
    assert.equal(pinnedHttpProof.bytesRead, 9);
    testOk('8. Real createPinnedLookup + http.request connects exclusively to pinned IP asynchronously');

    // 9. REAL HTTPS SNI & TLS certificate validation via defaultHttpRequest
    capturedSniServername = null;
    const httpsOk = await defaultHttpRequest({
      parsedUrl: new URL('https://www.mercadolivre.com.br./tls-ok'),
      method: 'HEAD',
      pinnedAddresses: [{ address: '127.0.0.1', family: 4 }],
      timeoutMs: 2000,
      maxResponseBytes: 64 * 1024,
      port: validHttpsPort,
      tlsOptions: { ca: validMlCert.cert }
    });
    assert.equal(httpsOk.statusCode, 200);
    assert.equal(capturedSniServername, 'www.mercadolivre.com.br');

    // Hostname mismatch rejected with TLS_ERROR (502)
    await assert.rejects(
      () => defaultHttpRequest({
        parsedUrl: new URL('https://www.mercadolivre.com.br/tls-mismatch'),
        method: 'HEAD',
        pinnedAddresses: [{ address: '127.0.0.1', family: 4 }],
        timeoutMs: 2000,
        maxResponseBytes: 64 * 1024,
        port: wrongHostHttpsPort,
        tlsOptions: { ca: wrongHostCert.cert }
      }),
      (err) => err instanceof UrlUpstreamError && err.code === 'TLS_ERROR' && err.statusCode === 502
    );

    // Untrusted CA rejected with TLS_ERROR (502)
    await assert.rejects(
      () => defaultHttpRequest({
        parsedUrl: new URL('https://www.mercadolivre.com.br/tls-untrusted'),
        method: 'HEAD',
        pinnedAddresses: [{ address: '127.0.0.1', family: 4 }],
        timeoutMs: 2000,
        maxResponseBytes: 64 * 1024,
        port: validHttpsPort
      }),
      (err) => err instanceof UrlUpstreamError && err.code === 'TLS_ERROR' && err.statusCode === 502
    );
    testOk('9. Real HTTPS preserves SNI (without trailing dot) and enforces TLS cert/hostname checks');

    // 10. DNS validation: private/mixed IPs blocked, real DNS timeout enforced, DNS rebinding between hops blocked
    let httpCalled = 0;
    await assert.rejects(
      () => safeExpandUrl('https://www.mercadolivre.com/sec/abc', {
        dnsLookup: async () => [{ address: '127.0.0.1', family: 4 }],
        httpRequest: async () => { httpCalled += 1; return { statusCode: 200, headers: {} }; }
      }),
      (err) => err instanceof UrlSecurityError && err.code === 'BLOCKED_IP' && err.statusCode === 400
    );
    await assert.rejects(
      () => safeExpandUrl('https://www.mercadolivre.com/sec/abc', {
        dnsLookup: async () => [
          { address: '18.154.0.10', family: 4 },
          { address: '169.254.169.254', family: 4 }
        ],
        httpRequest: async () => { httpCalled += 1; return { statusCode: 200, headers: {} }; }
      }),
      (err) => err instanceof UrlSecurityError && err.code === 'BLOCKED_IP' && err.statusCode === 400
    );
    assert.equal(httpCalled, 0);

    const dnsStart = Date.now();
    await assert.rejects(
      () => resolveAndValidateHost('www.mercadolivre.com.br', () => new Promise((resolve) => {
        setTimeout(() => resolve([{ address: '18.154.0.10', family: 4 }]), 500);
      }), { timeoutMs: 60 }),
      (err) => err instanceof UrlUpstreamError && err.code === 'REQUEST_TIMEOUT' && err.statusCode === 504
    );
    const dnsElapsed = Date.now() - dnsStart;
    assert.ok(dnsElapsed < 350, `Expected fast DNS timeout, took ${dnsElapsed}ms`);

    // DNS rebinding between hop 0 (public IP) and hop 1 (private IP)
    let rebindHopCalls = 0;
    await assert.rejects(
      () => safeExpandUrl('https://meli.la/1AbCdEf', {
        dnsLookup: async (host) => {
          if (host === 'meli.la') return [{ address: '18.154.0.10', family: 4 }];
          return [{ address: '10.0.0.5', family: 4 }];
        },
        httpRequest: async () => {
          rebindHopCalls += 1;
          return { statusCode: 302, headers: { location: 'https://produto.mercadolivre.com.br/p/MLB1' } };
        }
      }),
      (err) => err instanceof UrlSecurityError && err.code === 'BLOCKED_IP' && err.statusCode === 400
    );
    assert.equal(rebindHopCalls, 1);
    testOk('10. DNS private/mixed blocked, real DNS timeout (504), and inter-hop DNS rebinding blocked');

    // 11. Redirect vectors (relative, protocol-relative, disallowed protocol, disallowed domain, private IP, loop, missing location)
    const relativeExpand = await safeExpandUrl('https://www.mercadolivre.com.br/sec/rel1', {
      dnsLookup: async () => [{ address: '18.154.0.10', family: 4 }],
      httpRequest: async ({ parsedUrl }) => {
        if (parsedUrl.pathname === '/sec/rel1') {
          return { statusCode: 302, headers: { location: '/p/MLB987654' } };
        }
        return { statusCode: 200, headers: {} };
      }
    });
    assert.equal(relativeExpand.finalUrl, 'https://www.mercadolivre.com.br/p/MLB987654');
    assert.equal(relativeExpand.expanded, true);
    assert.equal(relativeExpand.redirects, 1);

    for (const [locationHeader, expectedCode] of [
      ['//evil.com/steal', 'DISALLOWED_HOST'],
      ['file:///etc/passwd', 'DISALLOWED_PROTOCOL'],
      ['ftp://mercadolivre.com.br/item', 'DISALLOWED_PROTOCOL'],
      ['https://attacker.example/steal', 'DISALLOWED_HOST'],
      [`http://127.0.0.1:${trapPort}/secret`, 'DISALLOWED_PORT'],
      ['http://127.0.0.1/secret', 'DISALLOWED_HOST'],
      ['http://169.254.169.254/latest/meta-data/', 'DISALLOWED_HOST']
    ]) {
      let hopsBeforeBlock = 0;
      await assert.rejects(
        () => safeExpandUrl('https://mercadolivre.com/sec/redirect-bad', {
          dnsLookup: async () => [{ address: '18.154.0.10', family: 4 }],
          httpRequest: async () => {
            hopsBeforeBlock += 1;
            return { statusCode: 302, headers: { location: locationHeader } };
          }
        }),
        (err) => err instanceof UrlSecurityError && err.code === expectedCode && err.statusCode === 400
      );
      assert.equal(hopsBeforeBlock, 1, `Should block before 2nd hop for ${locationHeader}`);
    }

    let loopCalls = 0;
    await assert.rejects(
      () => safeExpandUrl('https://mercadolivre.com/sec/loop', {
        maxRedirects: 3,
        dnsLookup: async () => [{ address: '18.154.0.10', family: 4 }],
        httpRequest: async () => {
          loopCalls += 1;
          return { statusCode: 302, headers: { location: `https://mercadolivre.com/sec/hop-${loopCalls}` } };
        }
      }),
      (err) => err instanceof UrlSecurityError && err.code === 'TOO_MANY_REDIRECTS' && err.statusCode === 400
    );
    assert.equal(loopCalls, 4);

    await assert.rejects(
      () => safeExpandUrl('https://mercadolivre.com/sec/no-loc', {
        dnsLookup: async () => [{ address: '18.154.0.10', family: 4 }],
        httpRequest: async () => ({ statusCode: 302, headers: {} })
      }),
      (err) => err instanceof UrlUpstreamError && err.code === 'MISSING_REDIRECT_LOCATION' && err.statusCode === 502
    );
    testOk('11. Relative, protocol, domain, IP, loop, and missing-Location redirects validated');

    // 12. HTTP 403/404/405/500/501 behavior & expanded flag semantics
    for (const noFallbackStatus of [403, 404, 500]) {
      const seenMethods = [];
      const resNoRedirect = await safeExpandUrl('https://mercadolivre.com/sec/status-check', {
        dnsLookup: async () => [{ address: '18.154.0.10', family: 4 }],
        httpRequest: async ({ method }) => {
          seenMethods.push(method);
          return { statusCode: noFallbackStatus, headers: {} };
        }
      });
      assert.deepEqual(seenMethods, ['HEAD'], `Status ${noFallbackStatus} must not fallback to GET`);
      assert.equal(resNoRedirect.statusCode, noFallbackStatus);
      assert.equal(resNoRedirect.redirects, 0);
      assert.equal(resNoRedirect.expanded, false);
    }

    for (const fallbackStatus of [405, 501]) {
      const seenMethods = [];
      const resFallback = await safeExpandUrl('https://mercadolivre.com/sec/fallback-check', {
        dnsLookup: async () => [{ address: '18.154.0.10', family: 4 }],
        httpRequest: async ({ parsedUrl, method }) => {
          seenMethods.push(`${method} ${parsedUrl.pathname}`);
          if (parsedUrl.pathname === '/sec/fallback-check' && method === 'HEAD') {
            return { statusCode: fallbackStatus, headers: {} };
          }
          if (parsedUrl.pathname === '/sec/fallback-check' && method === 'GET') {
            return { statusCode: 302, headers: { location: 'https://www.mercadolivre.com.br/p/MLB123456' } };
          }
          return { statusCode: 200, headers: {} };
        }
      });
      assert.deepEqual(seenMethods, [
        'HEAD /sec/fallback-check',
        'GET /sec/fallback-check',
        'HEAD /p/MLB123456'
      ]);
      assert.equal(resFallback.finalUrl, 'https://www.mercadolivre.com.br/p/MLB123456');
      assert.equal(resFallback.expanded, true);
    }
    testOk('12. 403/404/500 do not bypass with GET; 405/501 fallback cleanly; expanded flag accurate');

    // 13. MercadoLivreAPI hardening, shortened ML formats (/sec/, /SEC/, meli.la), & maxRedirects: 0
    assert.equal(isShortenedMercadoLivreUrl(validateUrlSyntax('https://www.mercadolivre.com.br/p/MLB123456')), false);
    assert.equal(isShortenedMercadoLivreUrl(validateUrlSyntax('https://mercadolivre.com/sec/2xAbCdE')), true);
    assert.equal(isShortenedMercadoLivreUrl(validateUrlSyntax('https://www.mercadolivre.com.br/SEC/2xAbCdE')), true);
    assert.equal(isShortenedMercadoLivreUrl(validateUrlSyntax('https://meli.la/1AbCdEf')), true);

    const mlApi = new MercadoLivreAPI('fake-key', 'mercado-libre7.p.rapidapi.com');
    const passthrough = await mlApi.resolverUrlCurta('https://www.mercadolivre.com.br/p/MLB123456');
    assert.equal(passthrough, 'https://www.mercadolivre.com.br/p/MLB123456');

    const origSafeExpand = urlGuard.safeExpandUrl;
    urlGuard.safeExpandUrl = async () => ({
      finalUrl: 'https://mercadolivre.com/sec/blocked',
      statusCode: 403,
      redirects: 0,
      expanded: false
    });
    try {
      await assert.rejects(
        () => mlApi.resolverUrlCurta('https://mercadolivre.com/sec/blocked'),
        (err) => err instanceof UrlUpstreamError && err.code === 'UPSTREAM_HTTP_ERROR' && err.statusCode === 502
      );
    } finally {
      urlGuard.safeExpandUrl = origSafeExpand;
    }

    await assert.rejects(
      () => mlApi.resolverUrlCurta(`http://127.0.0.1:${trapPort}/sec/trap`),
      (err) => err instanceof UrlSecurityError
    );
    await assert.rejects(
      () => mlApi.buscarProduto('http://169.254.169.254/latest/meta-data/'),
      (err) => err instanceof UrlSecurityError
    );
    await assert.rejects(
      () => mlApi.buscarAvaliacoes(`http://127.0.0.1:${trapPort}/admin`),
      (err) => err instanceof UrlSecurityError
    );

    const origAxiosGet = axios.get;
    const seenConfigs = [];
    axios.get = async (_url, config) => {
      seenConfigs.push(config);
      return {
        data: {
          title: 'Produto Teste ML',
          price: 199.9,
          original_price: 299.9,
          permalink: 'https://www.mercadolivre.com.br/p/MLB999',
          thumbnail: 'https://http2.mlstatic.com/D_NQ_NP_123.jpg',
          rating: 4.8,
          sold_quantity: 50,
          seller_nickname: 'Loja Oficial',
          condition: 'novo',
          available_quantity: 10
        }
      };
    };
    try {
      await mlApi.buscarProduto('https://www.mercadolivre.com.br/p/MLB999');
      await mlApi.buscarAvaliacoes('https://www.mercadolivre.com.br/p/MLB999');
      await mlApi.buscarPorTermo('notebook');
      await mlApi.buscarPorCategoria('MLB1051');
      assert.equal(seenConfigs.length, 4);
      for (const cfg of seenConfigs) {
        assert.equal(cfg.maxRedirects, 0);
        assert.equal(cfg.maxContentLength, 2 * 1024 * 1024);
      }
    } finally {
      axios.get = origAxiosGet;
    }
    testOk('13. MercadoLivreAPI validates URLs, preserves shortened formats, and enforces maxRedirects: 0');

    // 14. Express route integration & regression (isolated, zero external calls, zero disk writes)
    const adminToken = 'etapa2a-test-admin-token-0123456789';
    process.env.VERCEL = '1';
    process.env.DISABLE_AFFILIATES_FILE_WRITE = 'true';
    process.env.ADMIN_API_TOKEN = adminToken;
    process.env.ALLOWED_ORIGIN = 'http://localhost:3001';
    delete process.env.RAPIDAPI_KEY;
    delete process.env.GROQ_API_KEY;

    const app = require('./server');
    const apiServer = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const apiPort = apiServer.address().port;
    const baseUrl = `http://127.0.0.1:${apiPort}`;

    try {
      // Etapa 1 protections preserved
      assert.equal((await fetch(`${baseUrl}/api/health`)).status, 200);
      assert.equal((await fetch(`${baseUrl}/package.json`)).status, 404);
      assert.equal((await fetch(`${baseUrl}/admin-local/teste.html`)).status, 404);
      assert.equal((await fetch(`${baseUrl}/api/afiliados/stats`)).status, 401);
      assert.equal((await fetch(`${baseUrl}/api/cache/limpar`, {
        headers: { 'X-Admin-Token': adminToken }
      })).status, 405);

      // Public affiliate route preserved
      const publicExistingAff = await fetch(`${baseUrl}/api/afiliado/motorola-moto-e14?pagina=blog/test.html`);
      assert.equal(publicExistingAff.status, 200);
      const publicExistingJson = await publicExistingAff.json();
      assert.equal(publicExistingJson.sucesso, true);
      assert.ok(publicExistingJson.url.includes('mercadolivre.com.br'));

      assert.equal((await fetch(`${baseUrl}/api/afiliado/id-inexistente-etapa2a`)).status, 404);

      // SSRF vectors rejected (400) without fallback
      for (const badTarget of [
        `http://127.0.0.1:${trapPort}/secret`,
        'http://169.254.169.254/latest/meta-data/',
        'http://2130706433/secret',
        'file:///etc/passwd',
        'https://evil.com/sec/abc',
        'https://user:pass@mercadolivre.com/sec/abc'
      ]) {
        const expRes = await fetch(`${baseUrl}/api/expandir-link`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: badTarget })
        });
        assert.equal(expRes.status, 400);
        assert.equal((await expRes.json()).expandido, false);

        const prodRes = await fetch(`${baseUrl}/api/produto`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: badTarget })
        });
        assert.equal(prodRes.status, 400);
      }

      // Non-shortened ML URL
      const validNonShort = await fetch(`${baseUrl}/api/expandir-link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://www.mercadolivre.com.br/p/MLB123456' })
      });
      assert.equal(validNonShort.status, 200);
      assert.equal((await validNonShort.json()).expandido, false);

      // /api/expandir-link upstream 403/404/500/200-no-redirect/timeout behavior
      const origRouteExpand = urlGuard.safeExpandUrl;
      try {
        for (const upstreamErrStatus of [403, 404, 500]) {
          urlGuard.safeExpandUrl = async () => ({
            finalUrl: 'https://mercadolivre.com/sec/abc',
            statusCode: upstreamErrStatus,
            redirects: 0,
            expanded: false
          });
          const resErr = await fetch(`${baseUrl}/api/expandir-link`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: 'https://mercadolivre.com/sec/abc' })
          });
          assert.equal(resErr.status, 502, `Expected 502 for upstream ${upstreamErrStatus}`);
          const jsonErr = await resErr.json();
          assert.equal(jsonErr.expandido, false);
          assert.equal(jsonErr.codigo, 'UPSTREAM_HTTP_ERROR');
        }

        urlGuard.safeExpandUrl = async () => ({
          finalUrl: 'https://mercadolivre.com/sec/abc',
          statusCode: 200,
          redirects: 0,
          expanded: false
        });
        const noRedirRes = await fetch(`${baseUrl}/api/expandir-link`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: 'https://mercadolivre.com/sec/abc' })
        });
        assert.equal(noRedirRes.status, 200);
        assert.equal((await noRedirRes.json()).expandido, false);

        urlGuard.safeExpandUrl = async () => {
          throw new UrlUpstreamError('Tempo limite excedido.', 'REQUEST_TIMEOUT', 504);
        };
        const timeoutRouteRes = await fetch(`${baseUrl}/api/expandir-link`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: 'https://mercadolivre.com/sec/abc' })
        });
        assert.equal(timeoutRouteRes.status, 504);
        const timeoutRouteJson = await timeoutRouteRes.json();
        assert.equal(timeoutRouteJson.expandido, false);
        assert.equal(timeoutRouteJson.codigo, 'REQUEST_TIMEOUT');
      } finally {
        urlGuard.safeExpandUrl = origRouteExpand;
      }

      // /api/comparativo limit (>10 URLs rejected with 400 TOO_MANY_URLS)
      const elevenUrls = Array.from({ length: 11 }, (_, i) => `https://www.mercadolivre.com.br/p/MLB${100 + i}`);
      const tooManyCompRes = await fetch(`${baseUrl}/api/comparativo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls: elevenUrls })
      });
      assert.equal(tooManyCompRes.status, 400);
      assert.equal((await tooManyCompRes.json()).codigo, 'TOO_MANY_URLS');

      // /api/comparativo rejects SSRF URL
      const compSsrfRes = await fetch(`${baseUrl}/api/comparativo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          urls: [
            'https://www.mercadolivre.com.br/p/MLB123',
            `http://127.0.0.1:${trapPort}/admin`
          ]
        })
      });
      assert.equal(compSsrfRes.status, 400);

      // /api/avaliacoes SSRF rejected
      const revRes = await fetch(`${baseUrl}/api/avaliacoes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'http://10.0.0.1/' })
      });
      assert.equal(revRes.status, 400);

      // /api/gerar-post auth, SSRF, and validated og:url regression
      assert.equal((await fetch(`${baseUrl}/api/gerar-post`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: `http://127.0.0.1:${trapPort}/x` })
      })).status, 401);

      assert.equal((await fetch(`${baseUrl}/api/gerar-post`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Token': adminToken },
        body: JSON.stringify({ url: `http://127.0.0.1:${trapPort}/x` })
      })).status, 400);

      const origAxiosPostTest = axios.get;
      axios.get = async () => ({
        data: {
          title: 'Produto Regressao',
          price: 150,
          original_price: 200,
          permalink: 'https://www.mercadolivre.com.br/p/MLB777',
          thumbnail: 'https://http2.mlstatic.com/img.jpg',
          rating: 4.9,
          sold_quantity: 100,
          seller_nickname: 'Vendedor',
          condition: 'novo',
          available_quantity: 5
        }
      });
      try {
        const genPostOk = await fetch(`${baseUrl}/api/gerar-post`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Admin-Token': adminToken },
          body: JSON.stringify({ url: '  https://WWW.MERCADOLIVRE.COM.BR/p/MLB777  ' })
        });
        assert.equal(genPostOk.status, 200);
        const genPostJson = await genPostOk.json();
        assert.equal(genPostJson.sucesso, true);
        assert.ok(genPostJson.postHTML.includes('<meta property="og:url" content="https://www.mercadolivre.com.br/p/MLB777" />'));

        const prodOk = await fetch(`${baseUrl}/api/produto`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: 'https://www.mercadolivre.com.br/p/MLB777' })
        });
        assert.equal(prodOk.status, 200);
        assert.equal((await prodOk.json()).sucesso, true);

        const avalOk = await fetch(`${baseUrl}/api/avaliacoes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: 'https://www.mercadolivre.com.br/p/MLB777' })
        });
        assert.equal(avalOk.status, 200);
        assert.equal((await avalOk.json()).sucesso, true);

        const compOk = await fetch(`${baseUrl}/api/comparativo`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            urls: [
              'https://www.mercadolivre.com.br/p/MLB777',
              'https://www.mercadolivre.com.br/p/MLB778'
            ]
          })
        });
        assert.equal(compOk.status, 200);
        assert.equal((await compOk.json()).sucesso, true);
      } finally {
        axios.get = origAxiosPostTest;
      }

      // /api/gerar-post-ia SSRF blocked
      const authGenIaSsrf = await fetch(`${baseUrl}/api/gerar-post-ia`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Token': adminToken },
        body: JSON.stringify({ url: 'http://169.254.169.254/latest/meta-data/' })
      });
      assert.equal(authGenIaSsrf.status, 400);

      // Admin affiliate routes URL validation & local admin panel check (with DISABLE_AFFILIATES_FILE_WRITE='true')
      delete process.env.VERCEL;
      const prevAdminPanels = process.env.ENABLE_LOCAL_ADMIN_PANELS;
      process.env.ENABLE_LOCAL_ADMIN_PANELS = 'true';
      try {
        const localPanelRes = await fetch(`${baseUrl}/admin-local/teste.html`);
        assert.equal(localPanelRes.status, 200);
        for (const badAffUrl of [
          'javascript:alert(1)',
          'http://127.0.0.1/admin',
          'https://evil.example/phish'
        ]) {
          const addBad = await fetch(`${baseUrl}/api/afiliado/adicionar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Admin-Token': adminToken },
            body: JSON.stringify({ produtoId: 'produto-teste-sec', afiliado_url: badAffUrl })
          });
          assert.equal(addBad.status, 400);

          const updBad = await fetch(`${baseUrl}/api/atualizar-afiliados`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Admin-Token': adminToken },
            body: JSON.stringify({
              'produto-teste-sec': {
                mercadolivre: 'https://meli.la/1AbCdEf',
                amazon: badAffUrl
              }
            })
          });
          assert.equal(updBad.status, 400);
        }

        // Legitimate marketplace URLs accepted in admin affiliate routes (Amazon, Magalu, ML)
        assert.ok(SUPPORTED_MARKETPLACE_DOMAINS.includes('a.co'));
        assert.ok(SUPPORTED_MARKETPLACE_DOMAINS.includes('magalu.com.br'));

        const addOk = await fetch(`${baseUrl}/api/afiliado/adicionar`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Admin-Token': adminToken },
          body: JSON.stringify({
            produtoId: 'produto-teste-sec',
            ml_url: 'https://www.mercadolivre.com.br/p/MLB999',
            afiliado_url: 'https://meli.la/2eoLxTJ'
          })
        });
        assert.equal(addOk.status, 200);

        const updOk = await fetch(`${baseUrl}/api/atualizar-afiliados`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Admin-Token': adminToken },
          body: JSON.stringify({
            'produto-teste-sec': {
              mercadolivre: 'https://meli.la/2iwxxhu',
              amazon: 'https://a.co/d/example123',
              magalu: 'https://divulgador.magalu.com/abc123'
            }
          })
        });
        assert.equal(updOk.status, 200);
      } finally {
        if (prevAdminPanels === undefined) {
          delete process.env.ENABLE_LOCAL_ADMIN_PANELS;
        } else {
          process.env.ENABLE_LOCAL_ADMIN_PANELS = prevAdminPanels;
        }
        process.env.VERCEL = '1';
      }

      testOk('14. Express routes enforce limits, error separation, affiliate URL validation, and preserve regressions');
    } finally {
      await new Promise((resolve) => apiServer.close(resolve));
    }

    assert.equal(trapHits, 0, `Trap HTTP server should never be contacted, got ${trapHits} hit(s)`);
    console.log(`\nALL PASSED: ${passed}/14 groups | trapHits=${trapHits} | bodyAbortedOnReadBodyFalse=${bodyBytesAbortedCounter}`);
  } finally {
    await new Promise((resolve) => validHttpsServer.close(resolve));
    await new Promise((resolve) => wrongHostHttpsServer.close(resolve));
    await new Promise((resolve) => httpTestServer.close(resolve));
    await new Promise((resolve) => trapServer.close(resolve));
  }
}

runTests().catch((err) => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
