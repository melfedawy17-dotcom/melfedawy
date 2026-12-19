'use strict';

const { sql, adminAuth, readSession, presignGet, hashIp, clientIp } = require('../_lib');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.method !== 'POST') { res.status(405).json({ ok: false, error: 'method_not_allowed' }); return; }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  const id = Number((body && body.id) || 0);
  if (!id) { res.status(400).json({ ok: false, error: 'bad_id' }); return; }

  const isAdmin = (await adminAuth(req)).ok;
  const session = isAdmin ? null : readSession(req);
  if (!isAdmin && !session) { res.status(401).json({ ok: false, error: 'unauthorized' }); return; }

  try {
    const rows = await sql`SELECT id, client_id, name, object_key, status FROM files WHERE id = ${id}`;
    if (!rows.length) { res.status(404).json({ ok: false, error: 'not_found' }); return; }
    const f = rows[0];
    if (!isAdmin && Number(f.client_id) !== session.clientId) { res.status(403).json({ ok: false, error: 'forbidden' }); return; }
    if (f.status !== 'ready') { res.status(409).json({ ok: false, error: 'not_ready' }); return; }

    const url = await presignGet(f.object_key);
    const actor = isAdmin ? 'admin' : 'client';
    await sql`
      INSERT INTO downloads (file_id, client_id, actor, ip_hash)
      VALUES (${f.id}, ${f.client_id}, ${actor}, ${hashIp(clientIp(req))})
    `;
    res.status(200).json({ ok: true, url: url, name: f.name });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'download_failed' });
  }
};
