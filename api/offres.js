// Publication des offres depuis la page de gestion (admin.html).
// Variables à définir dans Vercel : ADMIN_PASSWORD, GITHUB_TOKEN (accès « Contents » au seul dépôt du site).
const crypto = require('node:crypto');

const REPO = process.env.GITHUB_REPO || 'mattlern/its-interim-site';
const BRANCH = process.env.GITHUB_BRANCH || 'main';
const FILE = 'offres.json';
const TEXT_FIELDS = { titre: 160, lieu: 120, date: 80, ref: 40, url: 400, description: 2000,
  contrat: 80, duree: 80, salaire: 200, horaires: 120, famille: 60 };
const LIST_FIELDS = { missions: 20, profil: 20 };

const send = (res, status, body) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
};

const passwordOk = (given) => {
  const expected = process.env.ADMIN_PASSWORD || '';
  if (!expected || typeof given !== 'string') return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
};

const readBody = (req) => new Promise((resolve, reject) => {
  if (req.body && typeof req.body === 'object') return resolve(req.body);
  let raw = '';
  req.on('data', (c) => {
    raw += c;
    if (raw.length > 300_000) { reject(new Error('trop gros')); req.destroy(); }
  });
  req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch (e) { reject(e); } });
  req.on('error', reject);
});

const clean = (o) => {
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('Offre invalide.');
  const out = {};
  for (const [k, max] of Object.entries(TEXT_FIELDS)) {
    if (o[k] == null || o[k] === '') continue;
    const v = String(o[k]).trim();
    if (v.length > max) throw new Error(`Le champ « ${k} » est trop long.`);
    out[k] = v;
  }
  for (const [k, max] of Object.entries(LIST_FIELDS)) {
    if (!Array.isArray(o[k])) continue;
    out[k] = o[k].slice(0, max).map((x) => String(x).trim().slice(0, 400)).filter(Boolean);
  }
  if (!out.titre) throw new Error('Chaque offre doit avoir un intitulé.');
  if (out.url && !/^https:\/\/[^\s"<>]+$/.test(out.url)) throw new Error(`Le lien de l'offre « ${out.titre} » doit commencer par https://`);
  if (out.ref) out.ref = out.ref.replace(/\s+/g, '');
  return out;
};

const github = async (path, init = {}) => {
  const r = await fetch(`https://api.github.com/repos/${REPO}/${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'its-interim-admin',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data };
};

const readCurrent = async () => {
  const { status, data } = await github(`contents/${FILE}?ref=${encodeURIComponent(BRANCH)}`);
  if (status !== 200) throw Object.assign(new Error(`GitHub a répondu ${status}`), { code: status });
  const json = JSON.parse(Buffer.from(data.content, 'base64').toString('utf8'));
  return { sha: data.sha, offres: Array.isArray(json) ? json : json.offres || [] };
};

module.exports = async (req, res) => {
  if (req.method !== 'POST') return send(res, 405, { error: 'Méthode non autorisée.' });
  let body;
  try { body = await readBody(req); } catch { return send(res, 400, { error: 'Requête illisible.' }); }

  if (!passwordOk(body.password)) {
    await new Promise((r) => setTimeout(r, 900));
    return send(res, 401, { error: 'Mot de passe incorrect.' });
  }
  if (!process.env.GITHUB_TOKEN) return send(res, 500, { error: "La publication n'est pas encore configurée sur l'hébergement." });

  try {
    if (body.action === 'list') {
      const { sha, offres } = await readCurrent();
      return send(res, 200, { sha, offres });
    }
    if (body.action === 'publish') {
      if (!Array.isArray(body.offres) || body.offres.length > 100) return send(res, 400, { error: 'Liste des offres invalide.' });
      let offres;
      try { offres = body.offres.map(clean); } catch (e) { return send(res, 400, { error: e.message }); }
      const refs = offres.map((o) => (o.ref || '').toLowerCase()).filter(Boolean);
      if (new Set(refs).size !== refs.length) return send(res, 400, { error: 'Deux offres ont la même référence.' });

      const current = await readCurrent();
      if (body.sha && body.sha !== current.sha) {
        return send(res, 409, { error: "Les offres ont été modifiées entre-temps. Rechargez la page pour repartir de la dernière version." });
      }
      const content = Buffer.from(JSON.stringify({ offres }, null, 2) + '\n', 'utf8').toString('base64');
      const { status, data } = await github(`contents/${FILE}`, {
        method: 'PUT',
        body: JSON.stringify({
          message: `Mise à jour des offres depuis la page de gestion (${offres.length} offre${offres.length > 1 ? 's' : ''})`,
          content, sha: current.sha, branch: BRANCH,
        }),
      });
      if (status === 409 || status === 422) return send(res, 409, { error: 'Conflit de version. Rechargez la page et recommencez.' });
      if (status !== 200 && status !== 201) return send(res, 502, { error: `La publication a échoué (GitHub ${status}).` });
      return send(res, 200, { ok: true, sha: data.content && data.content.sha, count: offres.length });
    }
    return send(res, 200, { ok: true });
  } catch (e) {
    return send(res, 502, { error: "L'hébergement n'a pas pu joindre GitHub. Réessayez dans un instant." });
  }
};
