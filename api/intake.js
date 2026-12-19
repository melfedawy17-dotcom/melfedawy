'use strict';

const { sql, str, isEmail, hashIp, clientIp, fieldRows, sendMail } = require('./_lib');

const MAX_PER_HOUR = 6;

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'method_not_allowed' });
    return;
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { body = null; }
  }
  if (!body || typeof body !== 'object') {
    res.status(400).json({ ok: false, error: 'bad_body' });
    return;
  }

  // Honeypot: a bot filled the hidden field. Answer like success, write nothing.
  if (str(body.honey, 100)) {
    res.status(200).json({ ok: true });
    return;
  }

  const f = (body.fields && typeof body.fields === 'object') ? body.fields : {};
  const name = str(f.name, 120);
  const email = str(f.email, 254);
  const country = str(f.country, 80);

  if (!name || !email || !country) {
    res.status(400).json({ ok: false, error: 'missing_required' });
    return;
  }
  if (!isEmail(email)) {
    res.status(400).json({ ok: false, error: 'bad_email' });
    return;
  }

  const ipHash = hashIp(clientIp(req));

  try {
    const recent = await sql`
      SELECT count(*)::int AS n FROM requests
      WHERE ip_hash = ${ipHash} AND created_at > now() - interval '1 hour'
    `;
    if (recent[0] && recent[0].n >= MAX_PER_HOUR) {
      res.status(429).json({ ok: false, error: 'rate_limited' });
      return;
    }

    const rows = await sql`
      INSERT INTO requests (
        lang, name, email, phone, country, city, company, website, instagram, linkedin,
        nature, needs, stage, age, team, sales, markets, problem, goal, timeline,
        story, tried, compete, resources, free_note, magic_question,
        consent, source, user_agent, ip_hash
      ) VALUES (
        ${str(body.lang, 8)},
        ${name},
        ${email},
        ${str(f.whatsapp, 40)},
        ${country},
        ${str(f.city, 120)},
        ${str(f.company, 160)},
        ${str(f.website, 300)},
        ${str(f.instagram, 200)},
        ${str(f.linkedin, 300)},
        ${str(f.nature, 120)},
        ${str(f.needs, 400)},
        ${str(f.stage, 120)},
        ${str(f.age, 60)},
        ${str(f.team, 60)},
        ${str(f.sales, 60)},
        ${str(f.markets, 300)},
        ${str(f.problem, 200)},
        ${str(f.goal, 160)},
        ${str(f.timeline, 80)},
        ${str(f.story, 6000)},
        ${str(f.tried, 4000)},
        ${str(f.compete, 4000)},
        ${str(f.resources, 4000)},
        ${str(f.free_note, 4000)},
        ${str(f.magic_question, 2000)},
        ${true},
        ${str(body.source, 200)},
        ${str(req.headers['user-agent'], 400)},
        ${ipHash}
      ) RETURNING id, created_at
    `;

    const id = rows[0].id;

    // The row is saved at this point. Mail is a notification, not the record.
    const html = '<div style="font-family:Tahoma,Arial,sans-serif;direction:rtl;text-align:right;color:#111">' +
      '<h2 style="margin:0 0 4px">طلب مشروع جديد — ' + (f.name || '') + '</h2>' +
      '<p style="margin:0 0 14px;color:#666">#' + id + ' · ' + (f.country || '') + ' · ' + new Date().toISOString() + '</p>' +
      '<table style="border-collapse:collapse;width:100%;font-size:14px">' + fieldRows(f) + '</table>' +
      '<p style="margin:18px 0 0;font-size:13px;color:#666">رد على العميل مباشرة: <a href="mailto:' + (f.email || '') + '">' + (f.email || '') + '</a></p>' +
      '</div>';
    const text = Object.keys(f).filter(function (k) { return f[k]; }).map(function (k) { return k + ': ' + f[k]; }).join('\n');

    const mail = await sendMail({
      subject: 'طلب مشروع جديد — ' + name + ' (' + country + ')',
      html: html,
      text: text,
      replyTo: email
    });

    res.status(200).json({ ok: true, id: id, mail: mail.ok ? 'sent' : (mail.skipped ? 'skipped' : 'failed') });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'db_write_failed' });
  }
};
