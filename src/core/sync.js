// DL一覧（個人用カタログの書き出しJSON）を、既存の個人用カタログへ差分同期する。
// 読み込み（importList）は新しいカタログを足す形だが、こちらは既存のカタログの中身を
// ファイルの内容に合わせる。差分の計算と適用だけをここに置き、画面と保存は app 側で行う。

import { sanitizeEntry, CATALOG_FORMAT } from './catalog.js';
import { workKey, nextPersonalId } from './catalogs.js';

/** 変更があった項目の表示名（プレビュー用） */
const FIELD_LABELS = {
  name: '名前', author: '作者', version: '版', updated: '更新日', format: '形式', type: '種類',
  wsn_version: 'WSN版', compat: '相性', convert: '改変の可否', downloads: '配布元', file: 'ファイル情報',
  readme: 'Readme', level: 'レベル', tags: 'タグ', labels: '分類名', description: '説明',
  rating: '対象年齢', content: '注意ラベル', state: '状態', held_reason: '保留の理由', site: '作者サイト',
  checked: '確認方法', checked_note: '確認のメモ', derivative: '改変版の情報', origin: '出典',
  requires: '必要な作品', related: '関連作品', links: 'リンク', intro: '紹介ページ',
  owner: '登録者', claim: '登録の区分', verified_site: '認証サイト',
};

const isPersonalId = (id) => typeof id === 'string' && /^p\d{5,}$/.test(id);
const isAnyId = (id) => typeof id === 'string' && /^[ep]\d{5,}$/.test(id);

/** 配布元からDLキーを外す（ファイル側のDLキーは取り込まない。既存のDLキーは適用時に引き継ぐ） */
const stripKeys = (downloads) => (downloads || []).map(({ dlkey, ...rest }) => rest);

/**
 * 項目の比較用にそろえる。配布元は並び順の違いだけでは「変更」にしない
 * （書き出しではデフォルトのDL先が先頭に来るため、順番だけ違うことがある）。
 */
function comparable(entry, field) {
  const v = entry[field];
  if (field === 'downloads') return JSON.stringify(stripKeys(v).map((d) => JSON.stringify(d)).sort());
  return JSON.stringify(v ?? null);
}

/** 既存とファイル側で、内容が変わる項目の表示名一覧 */
export function changedFields(existing, incoming) {
  return Object.keys(FIELD_LABELS).filter((f) => comparable(existing, f) !== comparable(incoming, f)).map((f) => FIELD_LABELS[f]);
}

/**
 * 同期するファイル（DL一覧JSON）の形を確かめて、作品を整える。
 * 形が違えば Error を投げる（何もしない）。知らないキーは無視する。
 * @returns {{name: string, authors: object, entries: object[], unmatched: {name: string, author: string, reason: string}[]}}
 *   entries は整えた作品（id が無い・形が違うものは id: ''）。整えられなかったものは unmatched に入る。
 */
export function parseSyncFile(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('DL一覧の形式が正しくありません');
  if (json.format !== CATALOG_FORMAT) throw new Error(`このツールが知らない形式です（format: ${json.format}）`);
  if (json.kind !== 'cw-catalog/personal') throw new Error('個人用カタログのDL一覧ではありません（kind が cw-catalog/personal ではありません）');
  if (!Array.isArray(json.entries)) throw new Error('DL一覧の形式が正しくありません（entries がありません）');
  const entries = [];
  const unmatched = [];
  for (const raw of json.entries) {
    const label = { name: typeof raw?.name === 'string' ? raw.name.slice(0, 200) : '', author: typeof raw?.author === 'string' ? raw.author.slice(0, 200) : '' };
    if (!raw || typeof raw !== 'object') { unmatched.push({ ...label, reason: '作品の形が正しくありません' }); continue; }
    // 名前が空白だけの作品も実在するので、ここでは落とさない（idで照合できる。照合の段で判断する）
    // id が無い・形が違うものも、名前＋作者で照合できるよう仮のidで整える
    const e = sanitizeEntry(isAnyId(raw.id) ? raw : { ...raw, id: 'p00000' });
    if (!e) { unmatched.push({ ...label, reason: '作品の形が正しくありません' }); continue; }
    e.id = isAnyId(raw.id) ? raw.id : '';
    e.downloads = stripKeys(e.downloads); // ファイル側のDLキーは取り込まない
    entries.push(e);
  }
  const authors = {};
  for (const [k, a] of Object.entries(json.authors && typeof json.authors === 'object' ? json.authors : {})) {
    if (a && typeof a === 'object') authors[k] = a;
  }
  return { name: typeof json.name === 'string' ? json.name.slice(0, 60) : '', authors, entries, unmatched };
}

/**
 * 既存カタログとファイルの差分を計算する（何も書き換えない）。
 * 照合は entry id を先に、無ければ名前＋作者（workKey）。
 * @param {object[]} existing 既存カタログの作品（整えたもの）
 * @param {ReturnType<typeof parseSyncFile>} file
 * @returns {{added: object[], changed: {existing: object, incoming: object, fields: string[]}[],
 *   missing: object[], unmatched: object[], unchanged: number}}
 *   added＝追加される作品、changed＝内容が変わる作品、missing＝ファイル側に無い既存の作品、
 *   unmatched＝照合できなかったファイル側の作品（理由付き）、unchanged＝変わらない件数
 */
export function planSync(existing, file) {
  const byId = new Map(existing.map((e) => [e.id, e]));
  const byKey = new Map();
  for (const e of existing) if (!byKey.has(workKey(e))) byKey.set(workKey(e), e);
  const added = [];
  const changed = [];
  const unmatched = [...file.unmatched];
  const matched = new Set(); // 照合できた既存作品のid
  const seenFileIds = new Set();
  let unchanged = 0;
  for (const e of file.entries) {
    const label = { name: e.name, author: e.author };
    if (e.id && seenFileIds.has(e.id)) { unmatched.push({ ...label, reason: `ファイルの中でid（${e.id}）が重複しています` }); continue; }
    if (e.id) seenFileIds.add(e.id);
    if (!e.name.trim() && !e.id) { unmatched.push({ ...label, reason: '名前が空で、idも無いため照合できません' }); continue; }
    const hitById = e.id ? byId.get(e.id) : null;
    const hitByKey = byKey.get(workKey(e));
    if (hitById && hitByKey && hitById !== hitByKey) {
      unmatched.push({ ...label, reason: `id（${e.id}）は「${hitById.name}」、名前＋作者は「${hitByKey.name}」に当たるため、どちらか決められません` });
      continue;
    }
    const hit = hitById || hitByKey;
    if (!hit) { added.push(e); continue; }
    if (matched.has(hit.id)) { unmatched.push({ ...label, reason: `「${hit.name}」に当たる作品がファイルの中に複数あります` }); continue; }
    matched.add(hit.id);
    const fields = changedFields(hit, e);
    if (fields.length) changed.push({ existing: hit, incoming: e, fields });
    else unchanged++;
  }
  const missing = existing.filter((e) => !matched.has(e.id));
  return { added, changed, missing, unmatched, unchanged };
}

/**
 * 差分を適用した新しい作品一覧を作る（既存の一覧は書き換えない）。
 * 既存作品のidは保持し、DLキーはURLが一致する配布元へ引き継ぐ。
 * @param {object[]} existing
 * @param {ReturnType<typeof planSync>} plan
 * @param {{deleteMissing?: boolean}} opt deleteMissing のときだけ、ファイル側に無い作品を消す
 */
export function applySync(existing, plan, { deleteMissing = false } = {}) {
  const changedById = new Map(plan.changed.map((c) => [c.existing.id, c]));
  const missingIds = new Set(plan.missing.map((e) => e.id));
  const out = [];
  for (const e of existing) {
    if (deleteMissing && missingIds.has(e.id)) continue;
    const c = changedById.get(e.id);
    if (!c) { out.push(e); continue; }
    const keys = new Map(e.downloads.filter((d) => d.dlkey).map((d) => [d.url, d.dlkey]));
    out.push({
      ...c.incoming,
      id: e.id,
      downloads: c.incoming.downloads.map((d) => (keys.has(d.url) ? { ...d, dlkey: keys.get(d.url) } : d)),
    });
  }
  const used = new Set(out.map((e) => e.id));
  for (const e of plan.added) {
    // ファイル側のid（個人用カタログの p…）が空いていればそのまま、衝突・欠落なら採番する
    let id = isPersonalId(e.id) && !used.has(e.id) ? e.id : nextPersonalId(out);
    while (used.has(id)) id = nextPersonalId([...out, { id }]);
    used.add(id);
    out.push({ ...e, id });
  }
  return out;
}
