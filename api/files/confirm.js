'use strict';

const { sql, adminAuth, readSession, headObject, deleteObject, MAX_FILE } = require('../_lib');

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
    const rows = await sql`SELECT id, client_id, object_key, mime, status FROM files WHERE id = ${id}`;
    if (!rows.length) { res.status(404).json({ ok: false, error: 'not_found' }); return; }
    const f = rows[0];
    if (!isAdmin && Number(f.client_id) !== session.clientId) { res.status(403).json({ ok: false, error: 'forbidden' }); return; }

    const head = await headObject(f.object_key);
    const size = Number(head.ContentLength || 0);
    if (!size || size > MAX_FILE) {
      await deleteObject(f.object_key).catch(function () {});
      await sql`DELETE FROM files WHERE id = ${id}`;
      res.status(400).json({ ok: false, error: 'file_too_large' });
      return;
    }
    await sql`UPDATE files SET status = 'ready', size_bytes = ${size} WHERE id = ${id}`;
    res.status(200).json({ ok: true, id: id, size: size });
  } catch (e) {
    res.status(400).json({ ok: false, error: 'upload_not_found' });
  }
};
