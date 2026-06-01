// lib/fetcher.js
// 対象サイトのHTMLを取得する。robots.txt を尊重し、timeout / サイズ上限 / 明示的な
// User-Agent を設定する。失敗時は理由を文字列で返す（throw ではなく { ok:false } を返す）。

import robotsParser from 'robots-parser';

// このツールが名乗る User-Agent（取得対象サイトのログに残る）
export const USER_AGENT =
  'SiteRenewalPreviewBot/0.1 (+https://example.com/bot; MVP demo)';

const FETCH_TIMEOUT_MS = 10_000; // 本体HTMLの取得タイムアウト
const ROBOTS_TIMEOUT_MS = 5_000; // robots.txt の取得タイムアウト
const MAX_BYTES = 2 * 1024 * 1024; // 取得HTMLのサイズ上限（2MB）

/**
 * 入力URLを正規化する。スキームが無ければ https:// を補完する。
 * 不正なURLなら null を返す。
 */
export function normalizeUrl(input) {
  if (!input || typeof input !== 'string') return null;
  let raw = input.trim();
  if (!raw) return null;
  if (!/^https?:\/\//i.test(raw)) {
    raw = 'https://' + raw;
  }
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u;
  } catch {
    return null;
  }
}

/**
 * timeout 付き fetch。AbortController で中断する。
 */
async function fetchWithTimeout(url, { timeoutMs, ...options } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * robots.txt を取得して、与えられたURLの取得が許可されているか判定する。
 * robots.txt が取得できない／存在しない場合は「許可」とみなす（保守的すぎると何も診断できないため、
 * 明示的な Disallow のみブロックする方針）。
 * @returns {Promise<{ allowed: boolean, reason: string }>}
 */
async function checkRobots(targetUrl) {
  const robotsUrl = new URL('/robots.txt', targetUrl.origin).href;
  try {
    const res = await fetchWithTimeout(robotsUrl, {
      timeoutMs: ROBOTS_TIMEOUT_MS,
      headers: { 'User-Agent': USER_AGENT },
      redirect: 'follow',
    });
    if (!res.ok) {
      // 404 等は robots.txt 不在とみなし許可
      return { allowed: true, reason: 'robots.txt なし（取得許可とみなす）' };
    }
    const body = await res.text();
    const robots = robotsParser(robotsUrl, body);
    const allowed = robots.isAllowed(targetUrl.href, USER_AGENT);
    // robots-parser は判定不能時 undefined を返すことがある → その場合は許可
    if (allowed === false) {
      return {
        allowed: false,
        reason: 'robots.txt によりこのページの取得がブロックされています',
      };
    }
    return { allowed: true, reason: 'robots.txt で許可' };
  } catch {
    // robots.txt 取得失敗（タイムアウト等）は許可とみなす
    return { allowed: true, reason: 'robots.txt 取得不可（取得許可とみなす）' };
  }
}

/**
 * ストリームを読みつつ MAX_BYTES を超えたら中断して、上限までのテキストを返す。
 */
async function readBodyCapped(res) {
  const reader = res.body?.getReader?.();
  if (!reader) {
    // フォールバック：getReader 非対応環境
    const text = await res.text();
    return text.slice(0, MAX_BYTES);
  }
  const decoder = new TextDecoder('utf-8');
  let received = 0;
  let text = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.length;
    text += decoder.decode(value, { stream: true });
    if (received >= MAX_BYTES) {
      try {
        await reader.cancel();
      } catch {
        /* noop */
      }
      break;
    }
  }
  text += decoder.decode();
  return text;
}

/**
 * 対象URLのHTMLを取得する。
 * @param {string} inputUrl ユーザー入力URL
 * @returns {Promise<
 *   | { ok: true, finalUrl: string, status: number, html: string, loadTimeMs: number }
 *   | { ok: false, reason: string }
 * >}
 */
export async function fetchSite(inputUrl) {
  const u = normalizeUrl(inputUrl);
  if (!u) {
    return { ok: false, reason: 'URLの形式が正しくありません' };
  }

  // 1) robots.txt 判定
  const robots = await checkRobots(u);
  if (!robots.allowed) {
    return { ok: false, reason: robots.reason };
  }

  // 2) 本体HTML取得
  const startedAt = Date.now();
  let res;
  try {
    res = await fetchWithTimeout(u.href, {
      timeoutMs: FETCH_TIMEOUT_MS,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml',
      },
      redirect: 'follow',
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      return { ok: false, reason: '取得がタイムアウトしました（10秒）' };
    }
    return {
      ok: false,
      reason: `サイトに接続できませんでした（${err?.code || err?.message || 'ネットワークエラー'}）`,
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      reason: `対象サイトがエラーを返しました（HTTP ${res.status}）`,
    };
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType && !/text\/html|application\/xhtml/i.test(contentType)) {
    return {
      ok: false,
      reason: `HTMLページではありません（Content-Type: ${contentType}）`,
    };
  }

  let html;
  try {
    html = await readBodyCapped(res);
  } catch {
    return { ok: false, reason: '本文の読み込みに失敗しました' };
  }

  const loadTimeMs = Date.now() - startedAt;
  return {
    ok: true,
    finalUrl: res.url || u.href,
    status: res.status,
    html,
    loadTimeMs,
  };
}
