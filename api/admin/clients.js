'use strict';

const crypto = require('crypto');
const { sql, str, isEmail, adminAuth, sendMail, mailConfigured } = require('../_lib');

const STAGES = ['received', 'analysis', 'build', 'delivery'];

function tokenHash(t) {
  return crypto.createHash('sha256').update(t).digest('hex');
}

function baseUrl(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'melfedawy-portal.vercel.app';
  return 'https://' + host;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  const auth = await adminAuth(req);
  if (!auth.ok) { res.status(401).json({ ok: false, error: 'unauthorized' }); return; }

  try {
    if (req.method === 'GET') {
      const id = Number((new URL(req.url, 'https://x')).searchParams.get('id') || 0);
      if (id) {
        const c = await sql`SELECT * FROM clients WHERE id = ${id}`;
        if (!c.length) { res.status(404).json({ ok: false, error: 'not_found' }); return; }
        const files = await sql`SELECT id, created_at, kind, name, mime, size_bytes, status, uploaded_by FROM files WHERE client_id = ${id} ORDER BY id DESC`;
        const messages = await sql`SELECT id, created_at, author, body FROM messages WHERE client_id = ${id} ORDER BY id ASC`;
        const dls = await sql`SELECT file_id, count(*)::int AS n, max(created_at) AS last FROM downloads WHERE client_id = ${id} GROUP BY file_id`;
        res.status(200).json({ ok: true, client: c[0], files: files, messages: messages, downloads: dls, stages: STAGES });
        return;
      }
      const rows = await sql`
        SELECT c.*, (SELECT count(*)::int FROM files f WHERE f.client_id = c.id) AS files_count,
               (SELECT count(*)::int FROM messages m WHERE m.client_id = c.id) AS messages_count
        FROM clients c ORDER BY c.id DESC
      `;
      res.status(200).json({ ok: true, clients: rows, stages: STAGES });
      return;
    }

    if (req.method === 'POST') {
      let body = req.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
      if (!body || typeof body !== 'object') { res.status(400).json({ ok: false, error: 'bad_body' }); return; }
      const action = str(body.action, 40);

      if (action === 'create') {
        const name = str(body.name, 160);
        const email = str(body.email, 254);
        if (!name || !email || !isEmail(email)) { res.status(400).json({ ok: false, error: 'bad_input' }); return; }
        const rows = await sql`
          INSERT INTO clients (name, email, project_title, summary, stage, request_id)
          VALUES (${name}, ${email}, ${str(body.project_title, 200)}, ${str(body.summary, 4000)},
                  ${STAGES.indexOf(str(body.stage, 20)) >= 0 ? str(body.stage, 20) : 'received'},
                  ${Number(body.request_id || 0) || null})
          RETURNING id
        `;
        res.status(200).json({ ok: true, id: rows[0].id });
        return;
      }

      if (action === 'update') {
        const id = Number(body.id || 0);
        if (!id) { res.status(400).json({ ok: false, error: 'bad_id' }); return; }
        const stage = str(body.stage, 20);
        if (stage && STAGES.indexOf(stage) === -1) { res.status(400).json({ ok: false, error: 'bad_stage' }); return; }
        await sql`
          UPDATE clients SET
            project_title = COALESCE(${str(body.project_title, 200)}, project_title),
            summary = COALESCE(${str(body.summary, 4000)}, summary),
            stage = COALESCE(${stage}, stage)
          WHERE id = ${id}
        `;
        res.status(200).json({ ok: true });
        return;
      }

      if (action === 'message') {
        const id = Number(body.id || 0);
        const text = str(body.body, 4000);
        if (!id || !text) { res.status(400).json({ ok: false, error: 'bad_input' }); return; }
        const rows = await sql`INSERT INTO messages (client_id, author, body) VALUES (${id}, 'admin', ${text}) RETURNING id, created_at`;
        res.status(200).json({ ok: true, id: rows[0].id });
        return;
      }

      if (action === 'invite') {
        const id = Number(body.id || 0);
        if (!id) { res.status(400).json({ ok: false, error: 'bad_id' }); return; }
        const c = await sql`SELECT id, name, email FROM clients WHERE id = ${id}`;
        if (!c.length) { res.status(404).json({ ok: false, error: 'not_found' }); return; }
        const token = crypto.randomBytes(24).toString('base64url');
        const expires = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
        await sql`
          INSERT INTO login_tokens (client_id, token_hash, expires_at)
          VALUES (${id}, ${tokenHash(token)}, ${expires})
        `;
        const link = baseUrl(req) + '/ar/client/?t=' + encodeURIComponent(token);
        const linkEn = baseUrl(req) + '/client/?t=' + encodeURIComponent(token);
        let mail = 'skipped';
        if (mailConfigured()) {
          const r = await sendMail({
            to: c[0].email,
            subject: 'رابط الدخول إلى صفحة مشروعك',
            html: '<div style="direction:rtl;font-family:Tahoma,Arial,sans-serif"><p>مرحبًا ' + c[0].name + '،</p><p>هذا رابط الدخول إلى صفحة مشروعك:</p><p><a href="' + link + '">' + link + '</a></p><p>الرابط صالح 7 أيام ولمرة واحدة.</p></div>',
            text: link
          });
          mail = r.ok ? 'sent' : 'failed';
        }
        res.status(200).json({ ok: true, link: link, link_en: linkEn, expires_at: expires, mail: mail });
        return;
      }

      if (action === 'archive') {
        const id = Number(body.id || 0);
        if (!id) { res.status(400).json({ ok: false, error: 'bad_id' }); return; }
        await sql`UPDATE clients SET status = 'archived' WHERE id = ${id}`;
        res.status(200).json({ ok: true });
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
