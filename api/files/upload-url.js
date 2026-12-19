'use strict';

const crypto = require('crypto');
const {
  sql, str, adminAuth, readSession, checkUpload, presignPut, extOf
} = require('../_lib');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.method !== 'POST') { res.status(405).json({ ok: false, error: 'method_not_allowed' }); return; }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  if (!body || typeof body !== 'object') { res.status(400).json({ ok: false, error: 'bad_body' }); return; }

  const isAdmin = (await adminAuth(req)).ok;
  const session = isAdmin ? null : readSession(req);
  if (!isAdmin && !session) { res.status(401).json({ ok: false, error: 'unauthorized' }); return; }

  const clientId = isAdmin ? Number(body.clientId || 0) : session.clientId;
  if (!clientId) { res.status(400).json({ ok: false, error: 'missing_client' }); return; }

  const name = str(body.name, 200);
  const mime = str(body.mime, 120);
  const size = Number(body.size || 0);
  if (!name) { res.status(400).json({ ok: false, error: 'missing_name' }); return; }

  const chk = checkUpload(name, mime, size);
  if (!chk.ok) {
    res.status(400).json({ ok: false, error: chk.error === 'size' ? 'file_too_large' : 'type_not_allowed' });
    return;
  }

  try {
    const owned = await sql`SELECT id FROM clients WHERE id = ${clientId} AND status <> 'archived'`;
    if (!owned.length) { res.status(404).json({ ok: false, error: 'client_not_found' }); return; }

    const kind = isAdmin && body.kind === 'delivery' ? 'delivery' : 'upload';
    const safe = name.replace(/[^\w.\-\u0600-\u06FF ]+/g, '_').slice(0, 80);
    const key = 'c' + clientId + '/' + kind + '/' + Date.now() + '-' + crypto.randomBytes(6).toString('hex') + '.' + chk.ext;

    const rows = await sql`
      INSERT INTO files (client_id, kind, name, mime, size_bytes, object_key, status, uploaded_by)
      VALUES (${clientId}, ${kind}, ${safe}, ${mime}, ${size}, ${key}, 'pending', ${isAdmin ? 'admin' : 'client'})
      RETURNING id
    `;

    const url = await presignPut(key, mime);
    res.status(200).json({ ok: true, id: rows[0].id, key: key, url: url, method: 'PUT', headers: { 'content-type': mime } });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'upload_url_failed' });
  }
};
