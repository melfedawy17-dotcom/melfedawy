'use strict';

const crypto = require('crypto');
const {
  sql, str, hashIp, clientIp, adminAuth, adminCookieHeader, clearAdminCookieHeader,
  hashToken, ADMIN_SESSION_DAYS
} = require('../_lib');

function baseUrl(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'melfedawy-portal.vercel.app';
  return 'https://' + host;
}

function ua(req) {
  return String((req.headers && req.headers['user-agent']) || '').slice(0, 200);
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  body = body && typeof body === 'object' ? body : {};
  const action = str(body.action, 30);

  try {
    /* who am I */
    if (req.method === 'GET') {
      const a = await adminAuth(req);
      res.status(a.ok ? 200 : 401).json(a.ok ? { ok: true, via: a.via } : { ok: false, error: 'unauthorized' });
      return;
    }

    if (req.method !== 'POST') { res.status(405).json({ ok: false, error: 'method_not_allowed' }); return; }

    /* exchange a one-time setup link for a 90-day admin cookie */
    if (action === 'exchange') {
      const token = str(body.token, 200);
      if (!token) { res.status(400).json({ ok: false, error: 'missing_token' }); return; }
      const rows = await sql`SELECT id, used_at, expires_at FROM admin_tokens WHERE token_hash = ${hashToken(token)}`;
      if (!rows.length) { res.status(401).json({ ok: false, error: 'invalid_link' }); return; }
      const t = rows[0];
      if (t.used_at) { res.status(401).json({ ok: false, error: 'link_used' }); return; }
      if (new Date(t.expires_at).getTime() < Date.now()) { res.status(401).json({ ok: false, error: 'link_expired' }); return; }

      await sql`UPDATE admin_tokens SET used_at = now() WHERE id = ${t.id}`;
      const sessionToken = crypto.randomBytes(32).toString('base64url');
      const expires = new Date(Date.now() + ADMIN_SESSION_DAYS * 24 * 3600 * 1000).toISOString();
      await sql`INSERT INTO admin_sessions (token_hash, expires_at, ip_hash, ua)
                VALUES (${hashToken(sessionToken)}, ${expires}, ${hashIp(clientIp(req))}, ${ua(req)})`;
      res.setHeader('Set-Cookie', adminCookieHeader(sessionToken, ADMIN_SESSION_DAYS * 24 * 3600));
      res.status(200).json({ ok: true, days: ADMIN_SESSION_DAYS });
      return;
    }

    /* everything else needs admin rights (cookie or key) */
    const a = await adminAuth(req);
    if (!a.ok) { res.status(401).json({ ok: false, error: 'unauthorized' }); return; }

    if (action === 'create') {
      const days = Math.min(Math.max(Number(body.days || 7) || 7, 1), 30);
      const token = crypto.randomBytes(32).toString('base64url');
      const expires = new Date(Date.now() + days * 24 * 3600 * 1000).toISOString();
      await sql`INSERT INTO admin_tokens (token_hash, expires_at) VALUES (${hashToken(token)}, ${expires})`;
      res.status(200).json({
        ok: true,
        url: baseUrl(req) + '/admin/setup/?t=' + encodeURIComponent(token),
        expires_at: expires,
        days: days
      });
      return;
    }

    if (action === 'revoke') {
      const rows = await sql`UPDATE admin_sessions SET revoked_at = now()
        WHERE revoked_at IS NULL RETURNING id`;
      await sql`UPDATE admin_tokens SET used_at = now() WHERE used_at IS NULL`;
      res.setHeader('Set-Cookie', clearAdminCookieHeader());
      res.status(200).json({ ok: true, revoked: rows.length });
      return;
    }

    if (action === 'sessions') {
      const rows = await sql`SELECT id, created_at, expires_at, revoked_at, ua
        FROM admin_sessions ORDER BY id DESC LIMIT 20`;
      res.status(200).json({ ok: true, sessions: rows });
      return;
    }

    res.status(400).json({ ok: false, error: 'unknown_action' });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'server_error' });
  }
};
