// lib/extractor.js
// cheerio で取得HTMLからコンテンツを抽出する。抽出できなかった項目は null / 空配列にし、
// 後段（AI再構築）で創作させないことを徹底する。scorer 用のメタ情報も同時に集める。

import * as cheerio from 'cheerio';

const MAX_HEADINGS = 8;
const MAX_BODY_CHARS = 4000;
const MAX_IMAGES = 8;
const MAX_SERVICES = 12;

// 絶対URL化（失敗時は null）
function toAbsolute(src, baseUrl) {
  if (!src) return null;
  try {
    return new URL(src, baseUrl).href;
  } catch {
    return null;
  }
}

// 連絡先らしき情報を集める（mailto / tel / 電話番号らしき文字列）
function extractContacts($, text) {
  const emails = new Set();
  const phones = new Set();

  $('a[href^="mailto:"]').each((_, el) => {
    const v = ($(el).attr('href') || '').replace(/^mailto:/i, '').split('?')[0];
    if (v) emails.add(v.trim());
  });
  $('a[href^="tel:"]').each((_, el) => {
    const v = ($(el).attr('href') || '').replace(/^tel:/i, '');
    if (v) phones.add(v.trim());
  });

  // テキストからの素朴なメール抽出
  const emailRe = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  for (const m of text.matchAll(emailRe)) emails.add(m[0]);

  // 日本の電話番号らしきパターン（保守的）
  const phoneRe = /0\d{1,4}[-(\s]?\d{1,4}[-)\s]?\d{3,4}/g;
  for (const m of text.matchAll(phoneRe)) phones.add(m[0].trim());

  return {
    emails: [...emails].slice(0, 5),
    phones: [...phones].slice(0, 5),
  };
}

/**
 * @param {string} html  取得HTML
 * @param {string} baseUrl  finalUrl（相対URL解決のベース）
 * @returns {{
 *   companyName: string|null,
 *   headings: string[],
 *   bodyText: string|null,
 *   images: string[],
 *   contacts: { emails: string[], phones: string[] },
 *   services: string[],
 *   meta: {
 *     hasViewport: boolean,
 *     isHttps: boolean,
 *     copyrightYear: number|null,
 *     title: string|null,
 *     lang: string|null
 *   }
 * }}
 */
export function extractContent(html, baseUrl) {
  const $ = cheerio.load(html);

  // ノイズ除去（本文テキスト抽出のため）
  $('script, style, noscript, svg, iframe').remove();

  // --- 会社名：og:site_name → <title> → 最初の h1 ---
  const ogSiteName = $('meta[property="og:site_name"]').attr('content')?.trim();
  const title = $('title').first().text().trim() || null;
  const firstH1 = $('h1').first().text().trim();
  const companyName = ogSiteName || title || firstH1 || null;

  // --- 主要見出し ---
  const headings = [];
  $('h1, h2').each((_, el) => {
    const t = $(el).text().replace(/\s+/g, ' ').trim();
    if (t && !headings.includes(t)) headings.push(t);
  });
  const trimmedHeadings = headings.slice(0, MAX_HEADINGS);

  // --- 本文の主要テキスト（段落を結合） ---
  const paragraphs = [];
  $('p, li').each((_, el) => {
    const t = $(el).text().replace(/\s+/g, ' ').trim();
    if (t && t.length >= 8) paragraphs.push(t);
  });
  let bodyText = paragraphs.join('\n');
  if (bodyText.length > MAX_BODY_CHARS) {
    bodyText = bodyText.slice(0, MAX_BODY_CHARS) + '…';
  }
  bodyText = bodyText || null;

  // --- 画像URL（絶対URL化、データURIや極小スペーサは除外） ---
  const images = [];
  $('img').each((_, el) => {
    const src = $(el).attr('src') || $(el).attr('data-src');
    const abs = toAbsolute(src, baseUrl);
    if (abs && !abs.startsWith('data:') && !images.includes(abs)) {
      images.push(abs);
    }
  });
  const trimmedImages = images.slice(0, MAX_IMAGES);

  // --- サービス項目（nav やリストの短い項目を推定） ---
  const services = [];
  $('nav a, ul li a, .service, .services li').each((_, el) => {
    const t = $(el).text().replace(/\s+/g, ' ').trim();
    if (t && t.length >= 2 && t.length <= 30 && !services.includes(t)) {
      services.push(t);
    }
  });
  const trimmedServices = services.slice(0, MAX_SERVICES);

  // --- 連絡先 ---
  const wholeText = $('body').text();
  const contacts = extractContacts($, wholeText);

  // --- scorer 用メタ情報 ---
  const hasViewport = $('meta[name="viewport"]').length > 0;
  let isHttps = false;
  try {
    isHttps = new URL(baseUrl).protocol === 'https:';
  } catch {
    /* noop */
  }

  // ©年号：フッター or 全文から 4桁西暦を探す（直近の年号を採用）
  let copyrightYear = null;
  const footerText = $('footer').text() || '';
  const yearSource =
    (/(?:©|&copy;|copyright)/i.test(footerText) ? footerText : '') +
    ' ' +
    wholeText;
  const years = [...yearSource.matchAll(/\b(19\d{2}|20\d{2})\b/g)].map((m) =>
    parseInt(m[1], 10)
  );
  if (years.length) {
    copyrightYear = Math.max(...years.filter((y) => y <= 2100));
    if (!Number.isFinite(copyrightYear)) copyrightYear = null;
  }

  const lang = $('html').attr('lang')?.trim() || null;

  return {
    companyName,
    headings: trimmedHeadings,
    bodyText,
    images: trimmedImages,
    contacts,
    services: trimmedServices,
    meta: { hasViewport, isHttps, copyrightYear, title, lang },
  };
}
