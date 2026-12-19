'use strict';

const crypto = require('crypto');
const { sql, str } = require('../_lib');

function keyOk(req) {
  const expected = process.env.ADMIN_KEY || '';
  const got = String(req.headers['x-admin-key'] || '');
  if (!expected || !got) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(got);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (!keyOk(req)) {
    res.status(401).json({ ok: false, error: 'unauthorized' });
    return;
  }

  try {
    if (req.method === 'GET') {
      const url = new URL(req.url, 'https://x');
      const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '100', 10) || 100, 1), 300);
      const before = parseInt(url.searchParams.get('before') || '0', 10) || 0;
      const rows = before
        ? await sql`SELECT * FROM requests WHERE id < ${before} ORDER BY id DESC LIMIT ${limit}`
        : await sql`SELECT * FROM requests ORDER BY id DESC LIMIT ${limit}`;
      const counts = await sql`SELECT status, count(*)::int AS n FROM requests GROUP BY status`;
      res.status(200).json({ ok: true, rows: rows, counts: counts });
      return;
    }

    if (req.method === 'POST') {
      let body = req.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
      const id = parseInt((body && body.id) || 0, 10);
      const status = str(body && body.status, 20);
      const allowed = ['new', 'contacted', 'quoted', 'won', 'lost', 'spam'];
      if (!id || !status || allowed.indexOf(status) === -1) {
        res.status(400).json({ ok: false, error: 'bad_input' });
        return;
      }
      await sql`UPDATE requests SET status = ${status} WHERE id = ${id}`;
      res.status(200).json({ ok: true, id: id, status: status });
      return;
    }

    res.status(405).json({ ok: false, error: 'method_not_allowed' });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'server_error' });
  }
};
