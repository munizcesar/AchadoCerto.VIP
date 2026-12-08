/**
 * Middleware para a rota /og-image/*
 * Adiciona headers de CORS e segurança para crawlers de redes sociais,
 * preservando a política de cache definida pela função.
 */
const DEFAULT_CSP = "default-src 'none'; img-src 'self' https://achadocerto.vip; frame-ancestors 'none'; sandbox";

export async function onRequest(context) {
  const response = await context.next();

  // Clone para poder modificar headers
  const newResponse = new Response(response.body, response);

  newResponse.headers.set('Access-Control-Allow-Origin', '*');
  newResponse.headers.set('X-Content-Type-Options', 'nosniff');

  if (!newResponse.headers.has('Content-Security-Policy')) {
    newResponse.headers.set('Content-Security-Policy', DEFAULT_CSP);
  }
  if (!newResponse.headers.has('X-Frame-Options')) {
    newResponse.headers.set('X-Frame-Options', 'DENY');
  }
  if (!newResponse.headers.has('Referrer-Policy')) {
    newResponse.headers.set('Referrer-Policy', 'no-referrer');
  }

  return newResponse;
}
