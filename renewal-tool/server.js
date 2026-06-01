// server.js
// 極小の Express サーバ。仕事は「取得・生成・保存」の3つだけ。
//   GET  /            … public/ の静的配信
//   POST /api/analyze … 取得→抽出→スコアリング（高速）
//   POST /api/rebuild … 抽出結果を受けてClaudeで再構築（低速・要APIキー）
//   POST /api/lead    … リード情報を data/leads.json へ追記保存

import 'dotenv/config';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { promises as fs } from 'node:fs';

import { fetchSite } from './lib/fetcher.js';
import { extractContent } from './lib/extractor.js';
import { scoreSite } from './lib/scorer.js';
import { rebuildSite } from './lib/rebuilder.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const DATA_DIR = join(__dirname, 'data');
const LEADS_FILE = join(DATA_DIR, 'leads.json');

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(join(__dirname, 'public')));

// --- POST /api/analyze : 取得 → 抽出 → スコアリング ---
app.post('/api/analyze', async (req, res) => {
  const { url } = req.body || {};
  if (!url) {
    return res.status(400).json({ ok: false, reason: 'URLを入力してください' });
  }

  const fetched = await fetchSite(url);
  if (!fetched.ok) {
    return res.status(422).json({ ok: false, reason: fetched.reason });
  }

  let extracted;
  try {
    extracted = extractContent(fetched.html, fetched.finalUrl);
  } catch (err) {
    return res
      .status(500)
      .json({ ok: false, reason: `コンテンツ抽出に失敗しました: ${err.message}` });
  }

  const score = scoreSite(extracted, fetched.loadTimeMs);

  return res.json({
    ok: true,
    finalUrl: fetched.finalUrl,
    loadTimeMs: fetched.loadTimeMs,
    extracted,
    score,
  });
});

// --- POST /api/rebuild : Claude で再構築 ---
app.post('/api/rebuild', async (req, res) => {
  const { extracted } = req.body || {};
  if (!extracted || typeof extracted !== 'object') {
    return res
      .status(400)
      .json({ ok: false, reason: '抽出結果（extracted）が必要です' });
  }

  const result = await rebuildSite(extracted);
  if (!result.ok) {
    return res.status(502).json({ ok: false, reason: result.reason });
  }
  return res.json({ ok: true, html: result.html });
});

// --- POST /api/lead : リード保存（JSON追記） ---
app.post('/api/lead', async (req, res) => {
  const { name, contact, budget, url } = req.body || {};
  if (!name || !contact) {
    return res
      .status(400)
      .json({ ok: false, reason: 'お名前と連絡先は必須です' });
  }

  const lead = {
    name: String(name).slice(0, 200),
    contact: String(contact).slice(0, 200),
    budget: budget ? String(budget).slice(0, 200) : null,
    url: url ? String(url).slice(0, 500) : null,
    createdAt: new Date().toISOString(),
  };

  try {
    await fs.mkdir(DATA_DIR, { recursive: true });
    let leads = [];
    try {
      const existing = await fs.readFile(LEADS_FILE, 'utf-8');
      leads = JSON.parse(existing);
      if (!Array.isArray(leads)) leads = [];
    } catch {
      // ファイル未作成 or 壊れている場合は空配列から開始
      leads = [];
    }
    leads.push(lead);
    await fs.writeFile(LEADS_FILE, JSON.stringify(leads, null, 2), 'utf-8');
  } catch (err) {
    return res
      .status(500)
      .json({ ok: false, reason: `保存に失敗しました: ${err.message}` });
  }

  return res.json({ ok: true });
});

app.listen(PORT, () => {
  console.log(`renewal-tool listening on http://localhost:${PORT}`);
});
