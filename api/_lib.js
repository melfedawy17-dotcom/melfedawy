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

async function sendMail(opts) {
  const key = process.env.BREVO_API_KEY;
  const to = process.env.MAIL_TO;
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
      headers: {
        'api-key': key,
        'content-type': 'application/json',
        accept: 'application/json'
      },
      body: JSON.stringify(payload)
    });
    const body = await r.text();
    return { ok: r.ok, status: r.status, body: body.slice(0, 300) };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

module.exports = { sql, str, isEmail, hashIp, clientIp, esc, fieldRows, sendMail, LABELS };
