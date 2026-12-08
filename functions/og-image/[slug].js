/**
 * Cloudflare Pages Function — OG Image dinâmica
 * Rota: /og-image/:slug
 *
 * Gera um card SVG 1200×630 com título + marca para cada post.
 *
 * Query params aceitos:
 *   ?title=   — título do post (URL encoded)
 *   ?img=     — caminho interno /images/... ou URL https://achadocerto.vip/images/...
 *   ?cat=     — categoria
 */

const ALLOWED_ORIGIN = 'https://achadocerto.vip';
const MAX_SLUG_LENGTH = 120;
const MAX_TITLE_LENGTH = 160;
const MAX_CATEGORY_LENGTH = 32;
const MAX_IMG_LENGTH = 512;

const SLUG_RE = new RegExp(`^[a-zA-Z0-9_-]{1,${MAX_SLUG_LENGTH}}$`);
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const SAFE_IMAGE_EXT_RE = /\.(webp|png|jpe?g|avif|gif)$/i;

export const CSP_HEADER = "default-src 'none'; img-src 'self' https://achadocerto.vip; frame-ancestors 'none'; sandbox";

const CAT_COLORS = Object.freeze(Object.assign(Object.create(null), {
  'beleza': '#d946ef',
  'saúde': '#10b981',
  'saude': '#10b981',
  'casa': '#f59e0b',
  'lar': '#f59e0b',
  'esportes': '#3b82f6',
  'esporte': '#3b82f6',
  'tecnologia': '#6366f1',
  'bebê': '#ec4899',
  'bebe': '#ec4899',
  'pet': '#14b8a6',
}));

export function escapeXml(str) {
  return String(str)
    .replace(CONTROL_CHARS_RE, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeTextParam(raw, maxLen) {
  if (typeof raw !== 'string') {
    return { value: '', manipulated: false };
  }
  const trimmed = raw.trim();
  const hasControlOrMarkup = CONTROL_CHARS_RE.test(trimmed) || trimmed.includes('<') || trimmed.includes('>');
  CONTROL_CHARS_RE.lastIndex = 0;

  const cleaned = trimmed
    .replace(CONTROL_CHARS_RE, '')
    .replace(/\s+/g, ' ')
    .trim();

  const overLimit = cleaned.length > maxLen;
  return {
    value: overLimit ? cleaned.slice(0, maxLen) : cleaned,
    manipulated: hasControlOrMarkup || overLimit,
  };
}

export function validateSafeImageUrl(rawImg) {
  if (typeof rawImg !== 'string' || rawImg.trim() === '') {
    return { valid: true, url: '', manipulated: false };
  }

  const trimmed = rawImg.trim();
  if (trimmed.length > MAX_IMG_LENGTH) {
    return { valid: false, url: '', manipulated: true };
  }

  if (/[\u0000-\u001F\u007F\s<>"'`\\]/.test(trimmed)) {
    return { valid: false, url: '', manipulated: true };
  }

  let decodedRaw;
  try {
    decodedRaw = decodeURIComponent(trimmed);
  } catch {
    return { valid: false, url: '', manipulated: true };
  }

  if (trimmed.includes('..') || decodedRaw.includes('..') || decodedRaw.includes('\\')) {
    return { valid: false, url: '', manipulated: true };
  }

  if (trimmed.startsWith('/images/')) {
    let parsed;
    try {
      parsed = new URL(trimmed, ALLOWED_ORIGIN);
    } catch {
      return { valid: false, url: '', manipulated: true };
    }

    let decodedPath;
    try {
      decodedPath = decodeURIComponent(parsed.pathname);
    } catch {
      return { valid: false, url: '', manipulated: true };
    }

    if (
      parsed.origin !== ALLOWED_ORIGIN ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.port !== '' ||
      !parsed.pathname.startsWith('/images/') ||
      !decodedPath.startsWith('/images/') ||
      decodedPath.includes('..') ||
      decodedPath.includes('\\') ||
      !SAFE_IMAGE_EXT_RE.test(decodedPath)
    ) {
      return { valid: false, url: '', manipulated: true };
    }

    return { valid: true, url: parsed.pathname, manipulated: false };
  }

  if (trimmed.toLowerCase().startsWith('https://')) {
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      return { valid: false, url: '', manipulated: true };
    }

    let decodedPath;
    try {
      decodedPath = decodeURIComponent(parsed.pathname);
    } catch {
      return { valid: false, url: '', manipulated: true };
    }

    if (
      parsed.protocol !== 'https:' ||
      parsed.hostname.toLowerCase() !== 'achadocerto.vip' ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.port !== '' ||
      !parsed.pathname.startsWith('/images/') ||
      !decodedPath.startsWith('/images/') ||
      decodedPath.includes('..') ||
      decodedPath.includes('\\') ||
      !SAFE_IMAGE_EXT_RE.test(decodedPath)
    ) {
      return { valid: false, url: '', manipulated: true };
    }

    return { valid: true, url: `${ALLOWED_ORIGIN}${parsed.pathname}`, manipulated: false };
  }

  return { valid: false, url: '', manipulated: true };
}

function sliceCodePoints(str, start, end) {
  return Array.from(String(str)).slice(start, end).join('');
}

function buildSecurityHeaders(cacheControl, extraHeaders = {}) {
  return {
    'Content-Security-Policy': CSP_HEADER,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'X-Robots-Tag': 'noindex',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': cacheControl,
    ...extraHeaders,
  };
}

export async function onRequestGet(context) {
  const { params, request } = context;
  const method = request?.method || 'GET';
  if (method !== 'GET') {
    return new Response('Method Not Allowed', {
      status: 405,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        ...buildSecurityHeaders('no-store, max-age=0', { Allow: 'GET' }),
      },
    });
  }

  const slug = typeof params?.slug === 'string' ? params.slug : '';

  if (!SLUG_RE.test(slug)) {
    return new Response('Slug inválido.', {
      status: 400,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        ...buildSecurityHeaders('no-store, max-age=0'),
      },
    });
  }

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return new Response('Requisição inválida.', {
      status: 400,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        ...buildSecurityHeaders('no-store, max-age=0'),
      },
    });
  }

  const rawTitle = url.searchParams.get('title');
  const titleSanitized = sanitizeTextParam(
    rawTitle === null ? 'AchadoCerto — Melhores Produtos' : rawTitle,
    MAX_TITLE_LENGTH
  );
  const title = titleSanitized.value || 'AchadoCerto — Melhores Produtos';

  const catSanitized = sanitizeTextParam(url.searchParams.get('cat'), MAX_CATEGORY_LENGTH);
  const category = catSanitized.value;

  const imgCheck = validateSafeImageUrl(url.searchParams.get('img'));
  const productImg = imgCheck.valid ? imgCheck.url : '';

  const manipulated = titleSanitized.manipulated || catSanitized.manipulated || imgCheck.manipulated;

  // Trunca título por code points para caber no card sem dividir pares substitutos UTF-16
  const titleChars = Array.from(title);
  const titleDisplay = titleChars.length > 72 ? `${titleChars.slice(0, 69).join('')}...` : title;
  const titleLine1 = sliceCodePoints(titleDisplay, 0, 38);
  const titleLine2 = Array.from(titleDisplay).length > 38 ? sliceCodePoints(titleDisplay, 38, 76) : '';

  // Cor de fundo por categoria (lookup seguro sem acesso ao prototype)
  const catKey = category.toLowerCase();
  const accentColor = Object.prototype.hasOwnProperty.call(CAT_COLORS, catKey)
    ? CAT_COLORS[catKey]
    : '#1a56db';

  const categoryUpper = category ? category.toUpperCase() : '';
  const categoryBadgeWidth = categoryUpper ? Math.max(80, Math.min(360, categoryUpper.length * 10 + 32)) : 0;

  // SVG do OG card — 1200×630
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#1e293b"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${accentColor}"/>
      <stop offset="100%" stop-color="${accentColor}88"/>
    </linearGradient>
    <clipPath id="imgClip">
      <rect x="720" y="80" width="400" height="400" rx="20"/>
    </clipPath>
  </defs>

  <!-- Fundo -->
  <rect width="1200" height="630" fill="url(#bg)"/>

  <!-- Barra accent lateral esquerda -->
  <rect x="0" y="0" width="8" height="630" fill="url(#accent)"/>

  <!-- Barra accent inferior -->
  <rect x="0" y="590" width="1200" height="40" fill="url(#accent)" opacity="0.15"/>

  <!-- Círculo decorativo fundo direita -->
  <circle cx="980" cy="80" r="220" fill="${accentColor}" opacity="0.06"/>
  <circle cx="1100" cy="520" r="160" fill="${accentColor}" opacity="0.05"/>

  <!-- Logo marca -->
  <text x="60" y="82" font-family="system-ui, -apple-system, sans-serif" font-size="22" font-weight="800" fill="white" opacity="0.95" letter-spacing="-0.5">
    ✓ AchadoCerto
  </text>
  <text x="60" y="104" font-family="system-ui, -apple-system, sans-serif" font-size="13" fill="white" opacity="0.5" letter-spacing="0.5">
    achadocerto.vip
  </text>

  <!-- Divisor -->
  <rect x="60" y="120" width="80" height="3" rx="2" fill="${accentColor}"/>

  <!-- Categoria -->
  ${categoryUpper ? `<rect x="60" y="145" width="${categoryBadgeWidth}" height="28" rx="14" fill="${accentColor}" opacity="0.2"/>
  <text x="76" y="163" font-family="system-ui, -apple-system, sans-serif" font-size="12" font-weight="700" fill="${accentColor}" letter-spacing="1" text-transform="uppercase">${escapeXml(categoryUpper)}</text>` : ''}

  <!-- Título linha 1 -->
  <text x="60" y="${categoryUpper ? 230 : 200}" font-family="system-ui, -apple-system, sans-serif" font-size="46" font-weight="800" fill="white" letter-spacing="-1">
    ${escapeXml(titleLine1)}
  </text>
  ${titleLine2 ? `<text x="60" y="${categoryUpper ? 290 : 260}" font-family="system-ui, -apple-system, sans-serif" font-size="46" font-weight="800" fill="white" letter-spacing="-1">${escapeXml(titleLine2)}</text>` : ''}

  <!-- Tagline -->
  <text x="60" y="${categoryUpper ? 345 : 315}" font-family="system-ui, -apple-system, sans-serif" font-size="20" fill="white" opacity="0.55">
    Review completo · Melhor preço · Compra segura
  </text>

  <!-- Estrelas rating -->
  <text x="60" y="${categoryUpper ? 400 : 370}" font-size="28" font-family="system-ui">⭐⭐⭐⭐⭐</text>
  <text x="185" y="${categoryUpper ? 398 : 368}" font-family="system-ui, -apple-system, sans-serif" font-size="16" fill="white" opacity="0.6">Review verificado pela equipe</text>

  <!-- Badge CTA -->
  <rect x="60" y="${categoryUpper ? 430 : 400}" width="200" height="48" rx="24" fill="${accentColor}"/>
  <text x="160" y="${categoryUpper ? 460 : 430}" font-family="system-ui, -apple-system, sans-serif" font-size="16" font-weight="700" fill="white" text-anchor="middle">Ver review completo →</text>

  <!-- Placeholder imagem produto se não houver URL segura -->
  ${!productImg ? `
  <rect x="720" y="80" width="400" height="400" rx="20" fill="white" opacity="0.05"/>
  <rect x="720" y="80" width="400" height="400" rx="20" fill="none" stroke="white" stroke-width="1" opacity="0.1"/>
  <text x="920" y="300" font-size="80" text-anchor="middle" dominant-baseline="middle" font-family="system-ui">🛍️</text>
  <text x="920" y="390" font-size="16" text-anchor="middle" fill="white" opacity="0.3" font-family="system-ui, sans-serif">achadocerto.vip</text>
  ` : `
  <rect x="720" y="80" width="400" height="400" rx="20" fill="white" opacity="0.08"/>
  <image href="${escapeXml(productImg)}" x="740" y="100" width="360" height="360" clip-path="url(#imgClip)" preserveAspectRatio="xMidYMid meet"/>
  `}

  <!-- Rodapé -->
  <text x="600" y="615" font-family="system-ui, -apple-system, sans-serif" font-size="13" fill="white" opacity="0.35" text-anchor="middle">
    achadocerto.vip — Reviews honestos para compras inteligentes
  </text>
</svg>`;

  const cacheControl = manipulated
    ? 'no-store, max-age=0'
    : 'public, max-age=86400, stale-while-revalidate=604800';

  return new Response(svg, {
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      ...buildSecurityHeaders(cacheControl),
    },
  });
}

export async function onRequest(context) {
  return onRequestGet(context);
}
