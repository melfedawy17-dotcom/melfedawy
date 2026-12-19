'use strict';

const crypto = require('crypto');

function cleanUrl(raw) {
  return String(raw || '')
    .replace(/[?&]channel_binding=require/g, '')
    .trim();
}

function dbUrl() {
  const url = cleanUrl(process.env.DATABASE_URL || process.env.DATABASE_URL_POOLED);
  if (!url) throw new Error('DATABASE_URL is not set');
  return url;
}

async function sql(strings, ...values) {
  const { neon } = require('@neondatabase/serverless');
  const q = neon(dbUrl());
  return q(strings, ...values);
}

function str(v, max) {
  if (v === undefined || v === null) return null;
  const s = String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
  if (!s) return null;
  return s.slice(0, max || 4000);
}

function isEmail(v) {
  const s = String(v || '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) && s.length <= 254;
}

function hashIp(ip) {
  const salt = process.env.IP_SALT || 'melfedawy-static-salt';
  return crypto.createHash('sha256').update(salt + '|' + String(ip || '')).digest('hex').slice(0, 32);
}

function clientIp(req) {
  const h = req.headers || {};
  const xff = h['x-forwarded-for'] || h['x-real-ip'] || '';
  return String(xff).split(',')[0].trim();
}

function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ---------- admin key ---------- */

function adminOk(req) {
  const expected = process.env.ADMIN_KEY || '';
  const got = String(req.headers['x-admin-key'] || '');
  if (!expected || !got) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(got);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/* ---------- admin cookie sessions ---------- */

const ADMIN_COOKIE = 'mf_admin';
const ADMIN_SESSION_DAYS = 90;

function hashToken(t) {
  return crypto.createHash('sha256').update(String(t || '')).digest('hex');
}

function cookieValue(req, name) {
  const raw = (req.headers && req.headers.cookie) || '';
  const parts = raw.split(';');
  for (const p of parts) {
    const i = p.indexOf('=');
    if (i === -1) continue;
    if (p.slice(0, i).trim() !== name) continue;
    try { return decodeURIComponent(p.slice(i + 1).trim()); } catch (e) { return null; }
  }
  return null;
}

async function adminAuth(req) {
  if (adminOk(req)) return { ok: true, via: 'key' };
  const tok = cookieValue(req, ADMIN_COOKIE);
  if (!tok) return { ok: false, via: null };
  try {
    const rows = await sql`SELECT id FROM admin_sessions
      WHERE token_hash = ${hashToken(tok)} AND revoked_at IS NULL AND expires_at > now()`;
    if (!rows.length) return { ok: false, via: null };
    return { ok: true, via: 'cookie', sessionId: Number(rows[0].id) };
  } catch (e) {
    return { ok: false, via: null };
  }
}

function adminCookieHeader(value, maxAgeSec) {
  return [
    ADMIN_COOKIE + '=' + value,
    'Path=/',
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
    'Max-Age=' + maxAgeSec
  ].join('; ');
}

function clearAdminCookieHeader() {
  return ADMIN_COOKIE + '=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
}

/* ---------- client sessions ---------- */

const COOKIE = 'mf_client';
const SESSION_DAYS = 30;

function secret() {
  return process.env.SESSION_SECRET || '';
}

function sign(payload) {
  return crypto.createHmac('sha256', secret()).update(payload).digest('base64url');
}

function makeSession(clientId) {
  const exp = Date.now() + SESSION_DAYS * 24 * 3600 * 1000;
  const payload = clientId + '.' + exp;
  return payload + '.' + sign(payload);
}

function readSession(req) {
  const raw = req.headers.cookie || '';
  const parts = raw.split(';');
  for (const p of parts) {
    const i = p.indexOf('=');
    if (i === -1) continue;
    if (p.slice(0, i).trim() !== COOKIE) continue;
    const val = decodeURIComponent(p.slice(i + 1).trim());
    const seg = val.split('.');
    if (seg.length !== 3) return null;
    const payload = seg[0] + '.' + seg[1];
    if (sign(payload) !== seg[2]) return null;
    if (Number(seg[1]) < Date.now()) return null;
    return { clientId: Number(seg[0]) };
  }
  return null;
}

function cookieHeader(value, maxAgeSec) {
  const bits = [
    COOKIE + '=' + value,
    'Path=/',
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
    'Max-Age=' + maxAgeSec
  ];
  return bits.join('; ');
}

/* ---------- object storage ---------- */

const MAX_FILE = 25 * 1024 * 1024;

const ALLOWED = {
  'application/pdf': ['pdf'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'image/heic': ['heic'],
  'image/heif': ['heif']
};

function extOf(name) {
  const m = String(name || '').toLowerCase().match(/\.([a-z0-9]{1,6})$/);
  return m ? m[1] : '';
}

function checkUpload(name, mime, size) {
  const ext = extOf(name);
  const byMime = ALLOWED[String(mime || '').toLowerCase()];
  if (!byMime) return { ok: false, error: 'type' };
  if (byMime.indexOf(ext) === -1) {
    const okExt = Object.keys(ALLOWED).some(function (k) { return ALLOWED[k].indexOf(ext) !== -1; });
    if (!okExt) return { ok: false, error: 'type' };
  }
  const n = Number(size || 0);
  if (!n || n > MAX_FILE) return { ok: false, error: 'size' };
  return { ok: true, ext: ext };
}

function s3() {
  const { S3Client } = require('@aws-sdk/client-s3');
  return new S3Client({
    region: process.env.AWS_REGION || 'eu-central-1',
    endpoint: process.env.AWS_ENDPOINT_URL_S3,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
    }
  });
}

async function presignPut(key, mime) {
  const { PutObjectCommand } = require('@aws-sdk/client-s3');
  const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
  return getSignedUrl(
    s3(),
    new PutObjectCommand({ Bucket: process.env.S3_BUCKET, Key: key, ContentType: mime }),
    { expiresIn: 600 }
  );
}

async function presignGet(key) {
  const { GetObjectCommand } = require('@aws-sdk/client-s3');
  const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
  return getSignedUrl(
    s3(),
    new GetObjectCommand({ Bucket: process.env.S3_BUCKET, Key: key }),
    { expiresIn: 300 }
  );
}

async function headObject(key) {
  const { HeadObjectCommand } = require('@aws-sdk/client-s3');
  return s3().send(new HeadObjectCommand({ Bucket: process.env.S3_BUCKET, Key: key }));
}

async function deleteObject(key) {
  const { DeleteObjectCommand } = require('@aws-sdk/client-s3');
  return s3().send(new DeleteObjectCommand({ Bucket: process.env.S3_BUCKET, Key: key }));
}

/* ---------- mail ---------- */

const LABELS = {
  name: 'الاسم',
  email: 'الإيميل',
  whatsapp: 'واتساب',
  country: 'الدولة',
  city: 'المدينة',
  company: 'الشركة / المشروع',
  website: 'الموقع',
  instagram: 'إنستجرام',
  linkedin: 'لينكدإن',
  nature: 'طبيعة المشروع',
  needs: 'الخدمات المطلوبة',
  stage: 'مرحلة المشروع',
  age: 'عمر المشروع',
  team: 'حجم الفريق',
  sales: 'المبيعات',
  markets: 'الأسواق المستهدفة',
  problem: 'التحدي الأساسي',
  goal: 'الهدف',
  timeline: 'التوقيت',
  story: 'وصف المشروع',
  tried: 'ما تم تجربته',
  compete: 'المنافسون',
  resources: 'الموارد المتاحة',
  free_note: 'ملاحظات إضافية',
  magic_question: 'السؤال الأهم'
};

function fieldRows(fields) {
  return Object.keys(LABELS)
    .filter(function (k) { return fields[k]; })
    .map(function (k) {
      return '<tr><td style="padding:6px 10px;border-bottom:1px solid #eee;color:#666;white-space:nowrap;vertical-align:top">' +
        esc(LABELS[k]) + '</td><td style="padding:6px 10px;border-bottom:1px solid #eee">' +
        esc(fields[k]).replace(/\n/g, '<br>') + '</td></tr>';
    })
    .join('');
}

function mailConfigured() {
  return !!(process.env.BREVO_API_KEY && process.env.MAIL_TO && process.env.MAIL_FROM);
}

async function sendMail(opts) {
  const key = process.env.BREVO_API_KEY;
  const to = opts.to || process.env.MAIL_TO;
  const from = process.env.MAIL_FROM;
  if (!key || !to || !from) {
    return { ok: false, skipped: 'mail-not-configured' };
  }
  const payload = {
    sender: { name: 'موقع محمد الفداوي', email: from },
    to: [{ email: to }],
    subject: opts.subject,
    htmlContent: opts.html,
    textContent: opts.text || undefined,
    replyTo: opts.replyTo ? { email: opts.replyTo } : undefined
  };
  try {
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': key, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload)
    });
    const body = await r.text();
    return { ok: r.ok, status: r.status, body: body.slice(0, 300) };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

module.exports = {
  sql, str, isEmail, hashIp, clientIp, esc, fieldRows, sendMail, LABELS, mailConfigured,
  adminOk, adminAuth, adminCookieHeader, clearAdminCookieHeader, cookieValue, hashToken,
  ADMIN_COOKIE, ADMIN_SESSION_DAYS,
  readSession, makeSession, cookieHeader, COOKIE,
  MAX_FILE, ALLOWED, checkUpload, extOf, presignPut, presignGet, headObject, deleteObject
};
