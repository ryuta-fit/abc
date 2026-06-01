// lib/rebuilder.js
// 抽出済みコンテンツ「のみ」を使い、Anthropic Messages API で現代的・レスポンシブな
// 素のHTML+CSS（1ページ）を生成する。事実の創作を禁止し、取得できなかった項目は
// プレースホルダにする。生成HTMLには必ず robots noindex を強制注入する（二重防御）。

import Anthropic from '@anthropic-ai/sdk';

const MODEL = 'claude-sonnet-4-6';
const MAX_TOKENS = 8000; // 出力上限（コスト・暴走対策）
const API_TIMEOUT_MS = 60_000; // API 呼び出しのタイムアウト
const MAX_INPUT_BODY_CHARS = 3000; // 入力本文の truncate 上限（コスト対策）

const ROBOTS_META = '<meta name="robots" content="noindex,nofollow">';

const SYSTEM_PROMPT = `あなたは熟練のWebデザイナー兼フロントエンド実装者です。
与えられた「抽出済みコンテンツ」だけを使い、現代的でレスポンシブな1ページのWebサイトをHTMLで再構築します。

# 絶対的なルール（違反厳禁）
- 提供されたコンテンツに**存在しない事実を創作してはいけません**。実在しない実績・価格・資格・受賞歴・統計・顧客の声・数値を一切書かないこと。
- 抽出できなかった項目は、それらしい文言をでっち上げず、明確なプレースホルダ（例：「［ここにキャッチコピーが入ります］」「［電話番号未取得］」）にすること。
- 出力は**フレームワークを一切使わない素のHTML + CSS**のみ。CSSは<head>内の<style>に書くこと。外部CSS/JS/フォントの読み込みやReact等は使わない。
- レスポンシブ（モバイルファースト、viewport metaあり）で、清潔で読みやすいモダンなデザインにすること。
- 画像は提供された画像URLのみ使用可。無ければ装飾的なプレースホルダ領域にする。
- 日本語コンテンツの場合は日本語のまま、トーンを保つこと。情報を要約・整形してよいが、新情報を足さないこと。

# 出力形式
- 完全な単一のHTMLドキュメント（<!DOCTYPE html>から</html>まで）のみを出力する。
- マークダウンのコードフェンス（\`\`\`）や解説文を一切付けない。HTMLそのものだけを返す。`;

function truncate(str, n) {
  if (!str) return str;
  return str.length > n ? str.slice(0, n) + '…' : str;
}

// 抽出結果をプロンプト用の構造化テキストに変換
function buildContentBrief(extracted) {
  const e = extracted || {};
  const c = e.contacts || {};
  const lines = [];
  lines.push(`会社名/サイト名: ${e.companyName || '［未取得］'}`);
  lines.push(
    `主要見出し: ${e.headings?.length ? e.headings.join(' / ') : '［未取得］'}`
  );
  lines.push(
    `サービス項目: ${e.services?.length ? e.services.join(' / ') : '［未取得］'}`
  );
  lines.push(`メール: ${c.emails?.length ? c.emails.join(', ') : '［未取得］'}`);
  lines.push(`電話: ${c.phones?.length ? c.phones.join(', ') : '［未取得］'}`);
  lines.push(
    `画像URL: ${e.images?.length ? e.images.join('\n  ') : '［なし］'}`
  );
  lines.push('');
  lines.push('本文テキスト（抜粋・これ以外の事実を加えないこと）:');
  lines.push(truncate(e.bodyText, MAX_INPUT_BODY_CHARS) || '［未取得］');
  return lines.join('\n');
}

// モデル出力からコードフェンス等を除去し、HTMLとして抽出
function cleanHtml(raw) {
  if (!raw) return '';
  let html = raw.trim();
  // ```html ... ``` を剥がす
  const fence = html.match(/```(?:html)?\s*([\s\S]*?)```/i);
  if (fence) html = fence[1].trim();
  // 先頭の <!DOCTYPE 以降を採用（前置きの除去）
  const idx = html.search(/<!DOCTYPE html|<html/i);
  if (idx > 0) html = html.slice(idx);
  return html.trim();
}

// 生成HTMLに robots noindex が無ければ <head> 直後に強制注入する
function ensureRobotsMeta(html) {
  if (/name=["']robots["']/i.test(html)) return html;
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (m) => `${m}\n  ${ROBOTS_META}`);
  }
  // <head> が無い場合は先頭に付与
  return `${ROBOTS_META}\n${html}`;
}

/**
 * 抽出済みコンテンツから再構築HTMLを生成する。
 * @param {object} extracted  extractor の戻り値
 * @returns {Promise<{ ok: true, html: string } | { ok: false, reason: string }>}
 */
export async function rebuildSite(extracted) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return {
      ok: false,
      reason: 'ANTHROPIC_API_KEY が設定されていません（.env を確認してください）',
    };
  }

  const client = new Anthropic({ apiKey, timeout: API_TIMEOUT_MS });
  const brief = buildContentBrief(extracted);

  let message;
  try {
    message = await client.messages.create({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: 'user',
          content: `以下の抽出済みコンテンツだけを使って、現代的でレスポンシブな1ページのサイトをHTMLで再構築してください。\n\n--- 抽出済みコンテンツ ---\n${brief}\n--- ここまで ---`,
        },
      ],
    });
  } catch (err) {
    if (err?.name === 'APIConnectionTimeoutError' || /timeout/i.test(err?.message || '')) {
      return { ok: false, reason: 'AI生成がタイムアウトしました。時間をおいて再試行してください。' };
    }
    const status = err?.status ? `（HTTP ${err.status}）` : '';
    return {
      ok: false,
      reason: `AI生成に失敗しました${status}: ${err?.message || '不明なエラー'}`,
    };
  }

  const rawText = message?.content
    ?.filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n');

  let html = cleanHtml(rawText);
  if (!html || !/<html|<body|<!DOCTYPE/i.test(html)) {
    return { ok: false, reason: 'AIが有効なHTMLを返しませんでした' };
  }
  html = ensureRobotsMeta(html);

  return { ok: true, html };
}
