// Relais Cloudflare Worker entre l'appli « Ma cave » et l'API Mistral.
// Variables à définir dans Cloudflare (Settings > Variables and Secrets) :
//   MISTRAL_API_KEY  (secret) : ta clé API Mistral
//   ACCESS_CODE      (secret) : un code d'accès que tu inventes, à recopier dans l'appli
//   ALLOWED_ORIGIN   (texte)  : l'adresse de ton site, ex. https://ton-pseudo.github.io
export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGIN || '').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
    const okOrigin = allowed.length === 0 || allowed.includes(origin);
    const cors = {
      'Access-Control-Allow-Origin': okOrigin && origin ? origin : 'null',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Cave-Code',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin'
    };
    const json = (status, message) => new Response(JSON.stringify({ message }), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'POST') return json(405, 'Méthode non autorisée');
    if (!okOrigin) return json(403, 'Site non autorisé : vérifie ALLOWED_ORIGIN');
    if (!env.ACCESS_CODE || req.headers.get('X-Cave-Code') !== env.ACCESS_CODE) return json(401, "Code d'accès incorrect");
    if (!env.MISTRAL_API_KEY) return json(500, 'MISTRAL_API_KEY manquante dans Cloudflare');

    const body = await req.text();
    if (body.length > 8000000) return json(413, 'Image trop lourde');

    const r = await fetch('https://api.mistral.ai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + env.MISTRAL_API_KEY },
      body
    });
    return new Response(r.body, { status: r.status, headers: { ...cors, 'Content-Type': 'application/json' } });
  }
};
