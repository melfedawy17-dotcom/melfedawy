'use strict';

const { sql, str, readSession } = require('../_lib');

const STAGES = ['received', 'analysis', 'build', 'delivery'];

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  const session = readSession(req);
  if (!session) { res.status(401).json({ ok: false, error: 'unauthorized' }); return; }

  try {
    if (req.method === 'GET') {
      const c = await sql`SELECT id, name, email, project_title, summary, stage, status, created_at FROM clients WHERE id = ${session.clientId}`;
      if (!c.length) { res.status(404).json({ ok: false, error: 'not_found' }); return; }
      const files = await sql`
        SELECT id, created_at, kind, name, mime, size_bytes, status
        FROM files WHERE client_id = ${session.clientId} AND status = 'ready'
        ORDER BY id DESC
      `;
      const messages = await sql`SELECT id, created_at, author, body FROM messages WHERE client_id = ${session.clientId} ORDER BY id ASC`;
      res.status(200).json({ ok: true, client: c[0], files: files, messages: messages, stages: STAGES });
      return;
    }

    if (req.method === 'POST') {
      let body = req.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
      const action = str(body && body.action, 30);
      if (action === 'message') {
        const text = str(body.body, 4000);
        if (!text) { res.status(400).json({ ok: false, error: 'empty_message' }); return; }
        const rows = await sql`INSERT INTO messages (client_id, author, body) VALUES (${session.clientId}, 'client', ${text}) RETURNING id, created_at`;
        res.status(200).json({ ok: true, id: rows[0].id });
        return;
      }
      res.status(400).json({ ok: false, error: 'unknown_action' });
      return;
    }

    res.status(405).json({ ok: false, error: 'method_not_allowed' });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'server_error' });
  }
};
