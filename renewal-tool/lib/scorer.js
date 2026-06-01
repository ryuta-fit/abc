// lib/scorer.js
// 軽量ヒューリスティックで「老朽度スコア」（0–100, 高いほど古い）と判定理由を返す。
// 各理由は { label, detail, points } で返し、UIで根拠を表示できるようにする。

const CURRENT_YEAR = new Date().getFullYear();
const STALE_YEAR_THRESHOLD = 3; // 現在より概ね3年以上前の©は「古い」とみなす
const SLOW_LOAD_MS = 3000; // これ以上は読み込みが遅いと判定

/**
 * @param {object} extracted  extractor の戻り値
 * @param {number} loadTimeMs  fetcher が計測した概算ロード時間
 * @returns {{ score: number, level: string, reasons: Array<{label:string, detail:string, points:number}> }}
 */
export function scoreSite(extracted, loadTimeMs) {
  const reasons = [];
  const meta = extracted?.meta || {};

  // 1) viewport meta が無い → 非レスポンシブの可能性大（最重要）
  if (!meta.hasViewport) {
    reasons.push({
      label: '非レスポンシブの疑い',
      detail:
        'viewport メタタグが見つかりません。スマートフォンで正しく表示されない可能性が高いです。',
      points: 40,
    });
  }

  // 2) HTTPS でない → セキュリティ・信頼性
  if (!meta.isHttps) {
    reasons.push({
      label: 'HTTPS 非対応',
      detail:
        '通信が暗号化されていません（http）。ブラウザに「保護されていない通信」と表示されます。',
      points: 25,
    });
  }

  // 3) ©年号が古い／不明
  if (meta.copyrightYear == null) {
    reasons.push({
      label: '更新年が不明',
      detail: 'コピーライト年号が見つからず、更新状況が判断できません。',
      points: 10,
    });
  } else if (CURRENT_YEAR - meta.copyrightYear >= STALE_YEAR_THRESHOLD) {
    reasons.push({
      label: '更新が古い可能性',
      detail: `コピーライト年が ${meta.copyrightYear} 年です（現在 ${CURRENT_YEAR} 年）。長期間更新されていない可能性があります。`,
      points: 20,
    });
  }

  // 4) ロード時間（任意）
  if (typeof loadTimeMs === 'number' && loadTimeMs >= SLOW_LOAD_MS) {
    reasons.push({
      label: '読み込みが遅い',
      detail: `ページ取得に約 ${(loadTimeMs / 1000).toFixed(1)} 秒かかりました。表示速度の改善余地があります。`,
      points: 10,
    });
  }

  const rawScore = reasons.reduce((sum, r) => sum + r.points, 0);
  const score = Math.min(100, rawScore);

  let level;
  if (score >= 60) level = '要刷新';
  else if (score >= 30) level = '改善余地あり';
  else level = '比較的良好';

  return { score, level, reasons };
}
