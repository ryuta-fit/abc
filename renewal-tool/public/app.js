// app.js — 最小限の vanilla JS。/api/analyze → /api/rebuild を順に呼び、
// スコア・比較表示・CTAフォームを描画する。

const $ = (id) => document.getElementById(id);

let lastExtracted = null; // /api/rebuild に渡すための直近の抽出結果
let lastUrl = null; // リード保存に添える対象URL

// --- ユーティリティ ---
function setStatus(el, message, kind) {
  el.textContent = message;
  el.className = 'status' + (kind ? ' ' + kind : '');
  el.hidden = !message;
}

function show(id) {
  $(id).hidden = false;
}
function hide(id) {
  $(id).hidden = true;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// --- 老朽度スコアの描画 ---
function renderScore(score) {
  $('score-value').textContent = score.score;
  $('score-level').textContent = score.level;
  const reasonsEl = $('reasons');
  reasonsEl.innerHTML = '';
  if (!score.reasons.length) {
    const li = document.createElement('li');
    li.innerHTML =
      '<span class="r-label">大きな問題は検出されませんでした</span>';
    reasonsEl.appendChild(li);
  }
  for (const r of score.reasons) {
    const li = document.createElement('li');
    li.innerHTML =
      `<span class="r-points">+${r.points}</span>` +
      `<span class="r-label">${escapeHtml(r.label)}</span>` +
      `<p class="r-detail">${escapeHtml(r.detail)}</p>`;
    reasonsEl.appendChild(li);
  }
  show('score-section');
}

// --- 「今のサイト」抽出内容の素朴表示 ---
function renderOriginal(extracted, finalUrl) {
  const link = $('original-link');
  link.href = finalUrl;
  link.textContent = finalUrl + ' ↗';

  const e = extracted;
  const c = e.contacts || {};
  const ph = (v) => (v ? escapeHtml(v) : '<span class="ph">（未取得）</span>');

  const rows = [];
  rows.push(`<div class="kv"><span class="k">会社名:</span> ${ph(e.companyName)}</div>`);
  rows.push(
    `<div class="kv"><span class="k">主な見出し:</span> ${e.headings?.length ? escapeHtml(e.headings.join(' / ')) : '<span class="ph">（未取得）</span>'}</div>`
  );
  rows.push(
    `<div class="kv"><span class="k">サービス:</span> ${e.services?.length ? escapeHtml(e.services.join(' / ')) : '<span class="ph">（未取得）</span>'}</div>`
  );
  rows.push(
    `<div class="kv"><span class="k">連絡先:</span> ${[...(c.emails || []), ...(c.phones || [])].length ? escapeHtml([...(c.emails || []), ...(c.phones || [])].join(', ')) : '<span class="ph">（未取得）</span>'}</div>`
  );
  if (e.bodyText) {
    const snippet = e.bodyText.slice(0, 300);
    rows.push(
      `<div class="kv"><span class="k">本文抜粋:</span><br>${escapeHtml(snippet)}…</div>`
    );
  }
  if (e.images?.length) {
    rows.push(`<img class="thumb" src="${escapeHtml(e.images[0])}" alt="" loading="lazy">`);
  }

  $('original-summary').innerHTML = rows.join('');
  show('compare-section');
}

// --- 再構築プレビューの描画 ---
function renderPreview(html) {
  const frame = $('preview-frame');
  frame.srcdoc = html;
  frame.hidden = false;
  $('preview-status').hidden = true;
}

// --- メイン処理：診断ボタン ---
$('url-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const url = $('url-input').value.trim();
  if (!url) return;
  lastUrl = url;

  const btn = $('analyze-btn');
  const statusEl = $('status');
  btn.disabled = true;

  // 前回結果を隠す
  hide('score-section');
  hide('compare-section');
  hide('cta-section');

  // 1) analyze
  setStatus(statusEl, 'サイトを取得して診断しています…', 'loading');
  let analyzeData;
  try {
    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    analyzeData = await res.json();
    if (!analyzeData.ok) {
      setStatus(statusEl, '取得できませんでした：' + analyzeData.reason, 'error');
      btn.disabled = false;
      return;
    }
  } catch (err) {
    setStatus(statusEl, '通信エラー：' + err.message, 'error');
    btn.disabled = false;
    return;
  }

  lastExtracted = analyzeData.extracted;
  renderScore(analyzeData.score);
  renderOriginal(analyzeData.extracted, analyzeData.finalUrl);

  // 2) rebuild（時間がかかるため別表示）
  setStatus(statusEl, 'AIで再構築プレビューを生成しています…（数十秒かかる場合があります）', 'loading');
  $('preview-status').hidden = false;
  $('preview-status').textContent = '生成中…';
  $('preview-frame').hidden = true;

  try {
    const res = await fetch('/api/rebuild', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ extracted: lastExtracted }),
    });
    const rebuildData = await res.json();
    if (!rebuildData.ok) {
      $('preview-status').textContent = '再構築に失敗しました：' + rebuildData.reason;
      setStatus(statusEl, '診断は完了しましたが、プレビュー生成に失敗しました。', 'error');
    } else {
      renderPreview(rebuildData.html);
      setStatus(statusEl, '診断とプレビュー生成が完了しました。', 'success');
    }
  } catch (err) {
    $('preview-status').textContent = '通信エラー：' + err.message;
    setStatus(statusEl, 'プレビュー生成中に通信エラーが発生しました。', 'error');
  }

  // CTA は診断完了時点で表示（プレビュー成否に関わらず）
  show('cta-section');
  btn.disabled = false;
});

// --- リードフォーム送信 ---
$('lead-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const btn = $('lead-btn');
  const statusEl = $('lead-status');
  btn.disabled = true;

  const payload = {
    name: $('lead-name').value.trim(),
    contact: $('lead-contact').value.trim(),
    budget: $('lead-budget').value,
    url: lastUrl,
  };

  try {
    const res = await fetch('/api/lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (data.ok) {
      setStatus(statusEl, 'ありがとうございます。送信しました。', 'success');
      $('lead-form').reset();
    } else {
      setStatus(statusEl, '送信できませんでした：' + data.reason, 'error');
      btn.disabled = false;
    }
  } catch (err) {
    setStatus(statusEl, '通信エラー：' + err.message, 'error');
    btn.disabled = false;
  }
});
