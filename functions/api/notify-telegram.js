/**
 * Cloudflare Pages Function — POST/ALL /api/notify-telegram
 * Desativado definitivamente (410 Gone): não lê env/secrets, não processa payload e não chama APIs externas.
 */
const DISABLED_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  'Pragma': 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
};

function disabledResponse() {
  return new Response(JSON.stringify({ error: 'Endpoint desativado' }), {
    status: 410,
    headers: DISABLED_HEADERS,
  });
}

export async function onRequestPost() {
  return disabledResponse();
}

export async function onRequest() {
  return disabledResponse();
}
