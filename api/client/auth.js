'use strict';

const crypto = require('crypto');
const { sql, str, makeSession, cookieHeader, COOKIE } = require('../_lib');

function tokenHash(t) {
  return crypto.createHash('sha256').update(String(t)).digest('hex');
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method === 'DELETE') {
    res.setHeader('Set-Cookie', COOKIE + '=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
    res.status(200).json({ ok: true });
    return;
  }

  if (req.method !== 'POST') { res.status(405).json({ ok: false, error: 'method_not_allowed' }); return; }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  const token = str(body && body.token, 200);
  if (!token) { res.status(400).json({ ok: false, error: 'missing_token' }); return; }

  try {
    const rows = await sql`
      SELECT t.id, t.client_id, t.expires_at, t.used_at, c.status AS client_status
      FROM login_tokens t JOIN clients c ON c.id = t.client_id
      WHERE t.token_hash = ${tokenHash(token)}
    `;
    if (!rows.length) { res.status(401).json({ ok: false, error: 'invalid_link' }); return; }
    const t = rows[0];
    if (t.used_at) { res.status(401).json({ ok: false, error: 'link_used' }); return; }
    if (new Date(t.expires_at).getTime() < Date.now()) { res.status(401).json({ ok: false, error: 'link_expired' }); return; }
    if (t.client_status === 'archived') { res.status(403).json({ ok: false, error: 'archived' }); return; }

    await sql`UPDATE login_tokens SET used_at = now() WHERE id = ${t.id}`;
    res.setHeader('Set-Cookie', cookieHeader(makeSession(t.client_id), 30 * 24 * 3600));
    res.status(200).json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'server_error' });
  }
};
