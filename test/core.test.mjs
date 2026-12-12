// 中核処理のテスト。
// 実物の作品ファイルを使う試験は、作者様の作品を公開リポジトリに入れないため、
// 環境変数 CW_FIXTURES のフォルダにある場合だけ実行する。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { decodeText, decodeZipName, repairMojibake, encodeCp932, nonCp932Chars } from '../src/core/text.js';
import { readZip, safeRelativePath, writeZip, ZipError, crc32 } from '../src/core/zip.js';
import { guessVersion, readmeScore } from '../src/core/scenario.js';
import { openArchive } from '../src/core/archive.js';
import { planInstall, performInstall, exportForWeb } from '../src/core/install.js';
import { scanScenarioFolder, detectEngineKind } from '../src/core/scan.js';
import { MemDir, readAt, existsAt } from '../src/core/fs.js';
import { parseCatalog, matchEntry, compareVersions, updateState, usableDownloads, playability } from '../src/core/catalog.js';

const FX = process.env.CW_FIXTURES;
const fx = (n) => new Uint8Array(readFileSync(join(FX, n)));
const hasFx = FX && existsSync(FX);
// 実物の作品名・作者名は書かない。日本語の文字として読めているかを見る（文字化けすると、ここに当たらない）
const JP_TEXT = /^[^\uFFFD]*[\u3040-\u30ff\u3400-\u9fff][^\uFFFD]*$/;

test('文字コード判定：UTF-8・CP932・BOM', () => {
  assert.equal(decodeText(new TextEncoder().encode('りどみ①')).encoding, 'utf-8');
  const sjis = encodeCp932('りどみ①髙﨑');
  const r = decodeText(sjis);
  assert.equal(r.encoding, 'shift_jis');
  assert.equal(r.text, 'りどみ①髙﨑');
  assert.equal(decodeText(Uint8Array.of(0xef, 0xbb, 0xbf, 0x41)).text, 'A');
});

test('化けたファイル名を元に戻す', () => {
  assert.equal(repairMojibake('02_闡嶺ｽ懈ｨｩ.txt'), '02_著作権.txt');
  assert.equal(repairMojibake('03_繧ｯ繝ｪ繧｢蠕後↓.txt'), '03_クリア後に.txt');
  assert.equal(repairMojibake('普通の名前.txt'), null);
});

test('zipの名前：フラグ無しのCP932とUTF-8、Macの濁点', () => {
  assert.equal(decodeZipName(encodeCp932('りどみ.txt'), false), 'りどみ.txt');
  assert.equal(decodeZipName(new TextEncoder().encode('りどみ.txt'), false), 'りどみ.txt');
  const nfd = new TextEncoder().encode('か\u3099'); // 「が」の分離形
  assert.equal(decodeZipName(nfd, true), 'が');
});

test('1.50／Nextで使えない文字', () => {
  assert.deepEqual(nonCp932Chars('普通のシナリオ①'), []);
  assert.deepEqual(nonCp932Chars('絵文字🌸'), ['🌸']);
});

test('危険なパスを拒否・Windowsで使えない名前を直す', () => {
  assert.equal(safeRelativePath('../evil.txt'), null);
  assert.equal(safeRelativePath('a/../../b'), null);
  assert.equal(safeRelativePath('C:/Windows/x'), null);
  assert.equal(safeRelativePath('/abs/x'), null);
  assert.equal(safeRelativePath('a\\b\\c.txt'), 'a/b/c.txt');
  assert.equal(safeRelativePath('ok/CON.txt'), 'ok/_CON.txt');
  assert.equal(safeRelativePath('what?.txt'), 'what？.txt');
  assert.equal(safeRelativePath('dots...'), 'dots');
});

test('バージョンの推測と比較', () => {
  assert.equal(guessVersion('サンプル店ver1_01'), '1.01');
  assert.equal(guessVersion('テスト冒険譚Ver1.12'), '1.12');
  assert.equal(guessVersion('デバッグ読みシナ(Next)ver1.00'), '1.00');
  assert.equal(guessVersion('サンプル短編_230124'), '230124');
  assert.equal(guessVersion('テスト用シナリオ(NEXT専用)1.02'), '1.02');
  assert.equal(guessVersion('サンプル店'), null);
  assert.equal(compareVersions('1.10', '1.9'), 1);
  assert.equal(compareVersions('1.09', '1.10'), -1);
  assert.equal(compareVersions('ver1.0', '1.0.0'), 0);
});

test('りどみらしさ', () => {
  for (const n of ['01_Readme.txt', '!readme.txt', '@Readme.txt', 'read me.txt', 'りどみ.txt', '02_著作権表記.txt']) {
    assert.ok(readmeScore(n, false) > 10, n);
  }
  assert.ok(readmeScore('@あとがき.txt', true) < readmeScore('@Readme.txt', true));
  assert.equal(readmeScore('image.png', false), 0);
});

test('zipの書き出し：UTF-8の目印が付き、読み戻せる', () => {
  const z = writeZip([{ path: 'テスト/りどみ.txt', data: new TextEncoder().encode('こんにちは') }]);
  const { entries } = readZip(z);
  assert.equal(entries[0].path, 'テスト/りどみ.txt');
  assert.equal(entries[0].utf8Flag, true);
  assert.equal(new TextDecoder().decode(entries[0].read()), 'こんにちは');
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('カタログ：整形・照合・更新判定', () => {
  const cat = parseCatalog({
    format: 1,
    entries: [
      { id: 'e00001', name: 'サンプルの森', author: '見本作者', version: '1.10', format: 'classic',
        compat: { cw150: 'verified', next: 'verified', py: 'expected' }, convert: 'self',
        downloads: [
          { url: 'javascript:alert(1)', kind: 'direct', status: 'active' },
          { url: 'https://example.com/old', kind: 'page', status: 'closed', until: '2026-11-25' },
          { url: 'https://example.com/mirror', kind: 'page', status: 'mirror' },
          { url: 'https://example.com/new.zip', kind: 'direct', status: 'active' },
        ], file: { sha256: 'a'.repeat(64) } },
      { id: 'bad-id', name: 'x' },
    ],
  });
  assert.equal(cat.entries.length, 1);
  const e = cat.entries[0];
  assert.equal(e.downloads.length, 3, '危険なURLは捨てる');
  assert.deepEqual(usableDownloads(e).map((d) => d.url), ['https://example.com/new.zip', 'https://example.com/mirror']);
  assert.equal(matchEntry(cat, { sha256: 'a'.repeat(64) }).by, 'sha256');
  assert.equal(matchEntry(cat, { name: 'サンプル の 森', author: '見本作者' }).by, 'name');
  assert.equal(updateState({ version: '1.09' }, e), 'update');
  assert.equal(updateState({ version: '1.10' }, e), 'latest');
  assert.equal(updateState({ version: '' }, e), 'unknown');
  assert.throws(() => parseCatalog({ format: 99 }));
});

test('遊べるかどうかの判定', () => {
  assert.equal(playability({ format: 'classic' }, 'py').level, 'ok');
  assert.equal(playability({ format: 'next' }, 'py').level, 'convert');
  assert.equal(playability({ format: 'next' }, 'cw150').level, 'no');
  assert.equal(playability({ format: 'wsn', wsnVersion: 5 }, 'next').level, 'no');
  assert.equal(playability({ format: 'wsn', wsnVersion: 5 }, 'wcw').level, 'caution');
});

// ---- 実物を使う試験 ----
test('実物：クラシック（CP932の名前・トップにりどみ）', { skip: !hasFx }, async () => {
  const o = await openArchive(fx('classic_cp932.zip'), 'classic_cp932.zip');
  assert.equal(o.scenarios.length, 1);
  const s = o.scenarios[0];
  // 作品名・作者名は書かない。Summary.wsm から読んだ名前と、zip のフォルダ名（別の読み方）がそろうかで確かめる
  assert.match(s.name, JP_TEXT);
  assert.match(s.author, JP_TEXT);
  assert.equal(s.format, 'classic');
  assert.equal(s.dataVersion, 4);
  assert.equal(s.encrypted, false);
  assert.ok(s.folderName.startsWith(s.name), `${s.folderName} / ${s.name}`);
  assert.equal(s.versionGuess, guessVersion(s.folderName));
  assert.ok(s.versionGuess);
  assert.equal(o.readmes[0].path, 'りどみ.txt', 'トップのりどみが一番');
  const rd = o.files.find((f) => f.path === 'りどみ.txt');
  const t = decodeText(await rd.read());
  assert.equal(t.encoding, 'shift_jis');
  assert.match(t.text, /①テスト用りどみです。髙﨑/);
  assert.ok(o.nonUtf8Names > 0);
});

test('実物：Next（二重フォルダ・暗号化なし）', { skip: !hasFx }, async () => {
  const o = await openArchive(fx('next_nested.zip'), 'next_nested.zip');
  const s = o.scenarios[0];
  assert.match(s.name, JP_TEXT);
  assert.match(s.author, JP_TEXT);
  assert.equal(s.format, 'next');
  assert.equal(s.dataVersion, 7);
  assert.equal(s.encrypted, false);
  // 二重フォルダ：外側（版つき）/内側（作品名）
  const [outer, inner, ...rest] = s.root.split('/');
  assert.equal(rest.length, 0);
  assert.equal(inner, s.name);
  assert.ok(outer.startsWith(s.name) && outer !== inner, s.root);
  assert.equal(s.versionGuess, guessVersion(outer), '内側のフォルダ名に版が無ければ外側から');
  assert.ok(s.versionGuess);
});

test('実物：Next（WDP暗号化あり）', { skip: !hasFx }, async () => {
  const o = await openArchive(fx('next_wdp.zip'), 'next_wdp.zip');
  const s = o.scenarios[0];
  assert.match(s.name, JP_TEXT);
  assert.equal(s.format, 'next');
  assert.equal(s.encrypted, true);
  assert.equal(o.readmes[0].path.endsWith('!readme.txt'), true);
});

test('実物：UTF-8なのに目印の無いzip', { skip: !hasFx }, async () => {
  const o = await openArchive(fx('utf8_noflag.zip'), 'x.zip');
  assert.ok(o.files.some((f) => /^[^/]+\/02_著作権\.txt$/.test(f.path)), '目印が無くても UTF-8 として読めている');
});

test('実物：危険なパスは無視される', { skip: !hasFx }, async () => {
  const o = await openArchive(fx('zipslip.zip'), 'zipslip.zip');
  assert.deepEqual(o.files.map((f) => f.path).sort(), ['ok/Summary.wsm', 'ok/_CON.txt']);
  assert.equal(o.warnings.filter((w) => w.includes('危険なパス')).length, 3);
});

test('実物：壊れたzipは止まる', { skip: !hasFx }, async () => {
  const o = await openArchive(fx('badcrc.zip'), 'badcrc.zip');
  // CRCを壊したのは1件目（りどみ.txt）
  await assert.rejects(() => o.files.find((f) => f.path === 'りどみ.txt').read(), ZipError);
});

test('実物：WSN（.wsn）', { skip: !hasFx }, async () => {
  const o = await openArchive(fx('alice.wsn'), 'テスト冒険譚Py.wsn');
  const s = o.scenarios[0];
  assert.match(s.name, JP_TEXT);
  assert.match(s.author, JP_TEXT);
  assert.equal(s.format, 'wsn');
  assert.equal(s.wsnVersion, 5);
  assert.equal(s.root, '');
  assert.equal(o.source.isWsn, true);
});

test('実物：インストール→再インストールでバックアップ→スキャン', { skip: !hasFx }, async () => {
  // メモリ上に「Next」と「Py」のフォルダを作る
  const next = new MemDir('CardWirthNext');
  await next.writeFile('CardWirthNext.exe', new Uint8Array(1));
  await next.dir('Scenario', { create: true });
  assert.equal(await detectEngineKind(next), 'next');

  const o = await openArchive(fx('next_nested.zip'), 'next_nested.zip');
  const nextName = o.scenarios[0].name;
  const plan = planInstall(o, 0, { kind: 'next' }, '_サンプル分類');
  assert.equal(plan.dest, `Scenario/_サンプル分類/${nextName}`);
  assert.equal(plan.play.level, 'ok');
  const r1 = await performInstall(next, plan);
  assert.equal(r1.backup, null);
  assert.ok(await existsAt(next, `Scenario/_サンプル分類/${nextName}/Summary.wsm`));
  const r2 = await performInstall(next, plan);
  assert.match(r2.backup, /^CWCatalog_backup\/\d{8}_\d{6}_/);
  assert.ok(r2.backup.endsWith(`_${nextName}`), r2.backup);
  assert.ok(await existsAt(next, `${r2.backup}/Summary.wsm`));

  // 1.50形式も同じフォルダに入れて、スキャン
  const c = await openArchive(fx('classic_cp932.zip'), 'classic_cp932.zip');
  await performInstall(next, planInstall(c, 0, { kind: 'next' }, ''));
  const scan = await scanScenarioFolder(next);
  const names = scan.items.map((i) => `${i.name}:${i.format}`).sort();
  assert.deepEqual(names, [`${nextName}:next`, `${c.scenarios[0].name}:classic`].sort());
  assert.deepEqual(scan.categories, ['_サンプル分類']);

  // Next仕様はPyに入れると「変換が必要」と出る
  const py = new MemDir('CardWirthPy');
  assert.equal(planInstall(o, 0, { kind: 'py' }, '').play.level, 'convert');

  // .wsn は Py には解凍せずにファイルのまま置く
  const w = await openArchive(fx('alice.wsn'), 'テスト冒険譚Py.wsn');
  const wp = planInstall(w, 0, { kind: 'py' }, '');
  assert.equal(wp.passthrough, true);
  await performInstall(py, wp);
  assert.equal((await readAt(py, 'Scenario/テスト冒険譚Py.wsn')).length, w.bytes.length);
  const pscan = await scanScenarioFolder(py);
  assert.equal(pscan.items[0].format, 'wsn');
  assert.equal(pscan.items[0].wsnVersion, 5);
});

test('実物：WebCardWirth用の書き出し', { skip: !hasFx }, async () => {
  const o = await openArchive(fx('classic_cp932.zip'), 'classic_cp932.zip');
  const out = await exportForWeb(o, 0);
  const folder = o.scenarios[0].folderName;
  assert.equal(out.fileName, `${folder}.zip`);
  const back = readZip(out.data).entries;
  assert.ok(back.every((e) => e.utf8Flag || !/[^\x00-\x7f]/.test(e.path)));
  assert.ok(back.some((e) => e.path === `${folder}/Summary.wsm`));
  assert.ok(!back.some((e) => e.path.includes('りどみ.txt')), 'シナリオ外のりどみは入れない');
});

// ---- URLから取得する ----
import { decodeHtml, extractDownloadLinks, fileNameFrom, siteNotice, pageTitle } from '../src/core/weblink.js';

test('HTMLの文字コード（EUC-JP・Shift_JISの個人サイト）', () => {
  const euc = new Uint8Array([0x3c, 0x6d, 0x65, 0x74, 0x61, 0x20, 0x63, 0x68, 0x61, 0x72, 0x73, 0x65, 0x74, 0x3d, 0x22, 0x45, 0x55, 0x43, 0x2d, 0x4a, 0x50, 0x22, 0x3e, 0xb3, 0xab, 0xa4, 0xb1]); // 開け
  assert.match(decodeHtml(euc), /開け/);
  assert.equal(decodeHtml(encodeCp932('サンプル店'), 'text/html; charset=Shift_JIS'), 'サンプル店');
  assert.equal(decodeHtml(new TextEncoder().encode('サンプル店')), 'サンプル店');
});

test('ページからダウンロードのリンクを探す', () => {
  const enc = encodeURIComponent('サンプル店');
  const html = `<title>サンプル店 - テスト用サイト</title>
    <a href="https://ux.getuploader.com/sample_account/download/12">サンプル店ver1_01.zip</a>
    <a href="/files/${enc}_v1.zip">こちら</a>
    <a href="https://uu.getuploader.com/sample_account/ranking">ランキング</a>
    <a href="other.html">ダウンロードはこちら</a>
    <a href="javascript:void(0)">DL</a>
    <a href="https://example.com/about">作者について</a>`;
  const links = extractDownloadLinks(html, 'https://sample.example/wiki/d/page');
  assert.deepEqual(links.map((l) => [l.kind, l.url]), [
    ['file', `https://sample.example/files/${enc}_v1.zip`],
    ['page', 'https://ux.getuploader.com/sample_account/download/12'],
    ['page', 'https://sample.example/wiki/d/other.html'],
  ]);
  assert.equal(pageTitle(html), 'サンプル店 - テスト用サイト');
});

test('ファイル名の取り出しと、終了するサイトの注意', () => {
  assert.equal(fileNameFrom('https://x/a', `attachment; filename*=UTF-8''${encodeURIComponent('サンプル')}.zip`), 'サンプル.zip');
  assert.equal(fileNameFrom('https://x/a', 'attachment; filename="sample.zip"'), 'sample.zip');
  assert.equal(fileNameFrom(`https://x/dl/${encodeURIComponent('サンプル店')}.zip?x=1`), 'サンプル店.zip');
  assert.match(siteNotice('https://ux.getuploader.com/a/download/1'), /2026年11月25日/);
  assert.equal(siteNotice('https://github.com/a/b'), '');
});

import { extractDownloadForms, metaRefreshUrl, pageText } from '../src/core/weblink.js';

// uploader.jpと同じ形の見本（実際のページの構造を確かめて作ったもの。中身は架空）
const AXE_1 = `<html><body><nav><a href="/x/ranking">ランキング</a></nav>
  <form><input class="form-control" value="https://uu.example-uploader.com/x/download/12" readonly></form>
  <p>ファイルをダウンロードするには「ダウンロード」ボタンを押下してください。利用規約に同意したものとみなします。</p>
  <form method="POST" onsubmit="download()" name="agree">
    <input type="hidden" name="token" value="6adb7ba6-354c-4509-8ef9-124ea010e467">
    <input class="btn" type="submit" value="ダウンロード" name="yes">
  </form>
  <form id="goog" action="//translate.googleapis.com/translate_voting?client=te" method="post"><input type="text" name="sl"></form>
</body></html>`;
const AXE_2 = `<html><head><meta http-equiv="refresh" content="6;URL=https://downloadx.example-uploader.com/g/6adb7ba6/x/12/%E9%B3%A5.zip"></head>
  <body><a href="https://downloadx.example-uploader.com/g/6adb7ba6/x/12/%E9%B3%A5.zip">Download Now</a></body></html>`;

test('同意ページのダウンロードフォームを読み取る（uploader.jp と同じ形）', () => {
  const forms = extractDownloadForms(AXE_1, 'https://ux.example-uploader.com/x/download/12');
  assert.equal(forms.length, 1, '翻訳ボタンなど別サイト行きのフォームは除く');
  assert.deepEqual(forms[0], {
    action: 'https://ux.example-uploader.com/x/download/12', method: 'POST',
    fields: [['token', '6adb7ba6-354c-4509-8ef9-124ea010e467'], ['yes', 'ダウンロード']], label: 'ダウンロード', inputs: [], kind: 'agree',
  });
  assert.match(pageText(AXE_1), /利用規約に同意したものとみなします/);
  assert.doesNotMatch(pageText(AXE_1), /ランキング/);
});

test('同意したあとのページから本物のファイルを見つける', () => {
  assert.equal(metaRefreshUrl(AXE_2, 'https://ux.example-uploader.com/x/download/12'), 'https://downloadx.example-uploader.com/g/6adb7ba6/x/12/%E9%B3%A5.zip');
  const links = extractDownloadLinks(AXE_2, 'https://ux.example-uploader.com/x/download/12');
  assert.equal(links[0].kind, 'file');
});

test('DLキーの入力欄があるフォーム', () => {
  const html = `<form action="/dl" method="post"><input type="password" name="key" placeholder="DLキー"><button type="submit">DLする</button></form>`;
  const f = extractDownloadForms(html, 'https://example.com/p')[0];
  assert.deepEqual(f.inputs, [{ name: 'key', type: 'password', label: 'DLキー' }]);
  assert.equal(f.action, 'https://example.com/dl');
});

// ------------------------------------------------------------ 複数のカタログ
import { combine, matchWork, chooseDownloads, statusOf, ageRoleOf, exportPersonal, nextPersonalId, workKey, introKind } from '../src/core/catalogs.js';
import { parseOgp } from '../src/core/weblink.js';
import { checkEngineFolder } from '../src/core/scan.js';

const ent = (id, name, extra = {}) => ({ id, name, author: '見本作者', version: '1.0', format: 'classic', downloads: [], ...extra });

test('カタログ：個人用のID（p…）と紹介ページを受け付ける', () => {
  const c = parseCatalog({ format: 1, entries: [
    ent('p00001', '森', { intro: ['https://misskey.io/notes/abc', { url: 'https://x.com/a/status/1', label: '告知' }, { url: 'javascript:alert(1)' }] }),
    ent('x1', 'だめなID'),
  ] });
  assert.equal(c.entries.length, 1);
  assert.deepEqual(c.entries[0].intro, [{ url: 'https://misskey.io/notes/abc', label: '' }, { url: 'https://x.com/a/status/1', label: '告知' }]);
  assert.equal(introKind('https://misskey.io/notes/abc'), 'misskey');
  assert.equal(introKind('https://x.com/a'), 'x');
  assert.equal(introKind('https://example.com/'), 'site');
});

test('カタログをまとめる：同じ作品は1つに、配布元は合わせる、外したもの', () => {
  const shared = parseCatalog({ format: 1, entries: [ent('e00001', 'サンプルの森', { version: '1.10', downloads: [{ url: 'https://a.example/f.zip', kind: 'direct', status: 'active' }], file: { sha256: 'a'.repeat(64) } })] });
  const own = parseCatalog({ format: 1, entries: [
    ent('p00001', 'サンプルの　森', { version: '1.02', downloads: [{ url: 'https://b.example/dl', status: 'mirror' }, { url: 'https://a.example/f.zip', kind: 'direct' }], intro: ['https://b.example/'] }),
    ent('p00002', '別の作品'),
  ] });
  const c = combine([
    { id: 'own1', kind: 'own', name: 'マイ', catalog: own, hidden: [workKey({ name: '別の作品', author: '見本作者' })] },
    { id: 'sh1', kind: 'shared', name: '共用', catalog: shared },
  ]);
  assert.equal(c.works.length, 2);
  const w = c.works.find((x) => x.name === 'サンプルの森');
  assert.equal(w.version, '1.10', '新しい方の版');
  assert.equal(w.downloads.length, 2, 'URLが同じ配布元は1つに');
  assert.equal(w.refs[0].kind, 'shared', '共用カタログが先');
  assert.equal(w.intro.length, 1);
  assert.equal(c.works.find((x) => x.name === '別の作品').hidden, true);
  assert.equal(matchWork(c, { name: 'x', sha256: 'a'.repeat(64) }).by, 'sha256');
  assert.equal(matchWork(c, { name: 'サンプルの森', author: '見本作者' }).work, w);
});

test('DLの順番：デフォルト → 現役 → 予備 → 旧（終了は使わない）', () => {
  const w = { downloads: [
    { url: 'https://old', status: 'old' }, { url: 'https://mirror', status: 'mirror' },
    { url: 'https://closed', status: 'closed' }, { url: 'https://active', status: 'active' },
  ] };
  assert.deepEqual(chooseDownloads(w).map((d) => d.url), ['https://active', 'https://mirror', 'https://old']);
  assert.deepEqual(chooseDownloads(w, 'https://mirror').map((d) => d.url), ['https://mirror', 'https://active', 'https://old']);
  assert.deepEqual(chooseDownloads(w, 'https://closed').map((d) => d.url)[0], 'https://active', '終了したものはデフォルトでも使わない');
  for (const s of ['active', 'mirror', 'old', 'closed']) { const { age, role } = ageRoleOf(s); assert.equal(statusOf(age, role), s); }
});

test('個人用カタログの書き出し：外した作品は入れない、ID の採番', () => {
  const entries = [ent('p00001', 'A'), ent('p00007', 'B')];
  const out = exportPersonal('一覧', entries, { hidden: [workKey(entries[1])] });
  assert.equal(out.format, 1);
  assert.equal(out.kind, 'cw-catalog/personal');
  assert.deepEqual(out.entries.map((e) => e.id), ['p00001']);
  assert.equal(parseCatalog(out).entries.length, 1, '書き出したものは、そのまま読み込める');
  assert.equal(nextPersonalId(entries), 'p00008');
});

test('紹介ページのカード情報（OGP）', () => {
  const og = parseOgp(`<html><head><title>代わり</title>
    <meta content="森の紹介 &amp; 告知" property="og:title">
    <meta property="og:image" content="/img/c.png"><meta name="description" content="説明文"></head></html>`, 'https://site.example/cw/');
  assert.equal(og.title, '森の紹介 & 告知');
  assert.equal(og.image, 'https://site.example/img/c.png');
  assert.equal(og.description, '説明文');
  assert.equal(parseOgp('<title>だけ</title>', 'https://a/').title, 'だけ');
  assert.equal(parseOgp('<meta property="og:image" content="javascript:x">', 'https://a/').image, '');
});

test('エンジンのフォルダの選び間違いを見分ける', async () => {
  const eng = new MemDir('CardWirth');
  await eng.writeFile('CardWirth.exe', Uint8Array.of(1));
  const scen = await eng.dir('Scenario', { create: true });
  const one = await scen.dir('森', { create: true });
  await one.writeFile('Summary.wsm', Uint8Array.of(1));
  const yado = await eng.dir('Yado', { create: true });
  assert.deepEqual(await checkEngineFolder(eng), { ok: true, problem: '', kind: 'cw150' });
  assert.equal((await checkEngineFolder(scen)).problem, 'scenario');
  assert.equal((await checkEngineFolder(one)).problem, 'inside');
  assert.equal((await checkEngineFolder(yado)).problem, 'yado');
  assert.equal((await checkEngineFolder(new MemDir('どこか'))).problem, 'noscenario');
});

// ------------------------------------------------------------ LZH・CAB・7z
import { archiveKind } from '../src/core/archive.js';
import { readLzh, crc16 } from '../src/core/lzh.js';
import { expiresAt, driveId, oneDriveKind, fetchUrlFor, inAppSite, urlAdvice, downloadsFromZone } from '../src/core/urls.js';
import { extractDriveFolder } from '../src/core/weblink.js';

const tfx = (n) => new Uint8Array(readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));

test('LZH・CAB・7z を開ける（名前はShift_JIS・UTF-16、中身はCRCで確認）', async () => {
  for (const [f, kind] of [['sample.lzh', 'lzh'], ['sample.cab', 'cab'], ['sample.7z', '7z']]) {
    const bytes = tfx(f);
    assert.equal(archiveKind(bytes), kind);
    const o = await openArchive(bytes, f);
    const names = o.files.map((x) => x.path).sort();
    assert.deepEqual(names, ['森/data.bin', '森/りどみ.txt'], f);
    const txt = decodeText(await o.files.find((x) => x.path.endsWith('.txt')).read());
    assert.match(txt.text, /^テスト用りどみ①/, f);
    assert.equal((await o.files.find((x) => x.path.endsWith('.bin')).read()).length, 20000, f);
  }
});

test('LZH：Shift_JISの2バイト目が「\\」の文字（ソ・表）を区切りと間違えない', () => {
  const data = new TextEncoder().encode('hello');
  const name = new Uint8Array([...encodeCp932('ソフト'), 0x5c, ...encodeCp932('表.txt')]);
  const body = new Uint8Array([...new TextEncoder().encode('-lh0-'), ...[5, 0, 0, 0, 5, 0, 0, 0], 0, 0, 0, 0, 0x20, 0, name.length, ...name, crc16(data) & 0xff, crc16(data) >> 8]);
  const lzh = new Uint8Array([body.length, 0, ...body, ...data, 0]);
  const { entries } = readLzh(lzh);
  assert.equal(entries[0].name, 'ソフト/表.txt');
  assert.deepEqual([...entries[0].read()], [...data]);
});

test('実物：CAB（LZX・窓21ビット）', { skip: !hasFx || !existsSync(join(FX, 'maigo.cab')) }, async () => {
  const o = await openArchive(fx('maigo.cab'), 'アナタ迷子ノコナノネ！？.CAB');
  assert.equal(o.files.length, 46);
  assert.equal(o.scenarios.length, 1);
  assert.equal(o.scenarios[0].folderName, 'アナタ迷子ノコナノネ！？');
  assert.ok(o.files.some((x) => x.path === 'ネタバレ防止キャスト/女の人２.bmp'));
  for (const f of o.files) await f.read(); // CRCは無いので、展開できることだけ
});

test('配布元のURLの見分け方（期限付き・Googleドライブ・OneDrive・ログインが要るサイト）', () => {
  const notion = 'https://file.notion.so/f/f/a/b/x.wsn?table=block&id=1&spaceId=a&expirationTimestamp=1792836000000&signature=s&downloadName=x.wsn';
  assert.equal(expiresAt(notion).toISOString(), '2026-10-24T10:00:00.000Z');
  assert.equal(urlAdvice(notion, new Date('2026-10-25')).level, 'warn');
  assert.match(urlAdvice(notion, new Date('2026-10-25')).text, /もう使えなく/);
  assert.equal(expiresAt('https://cdn.discordapp.com/attachments/1/2/a.zip?ex=6720a000&is=1&hm=2').getTime(), 0x6720a000 * 1000);
  assert.equal(expiresAt('https://ux.getuploader.com/a/download/1'), null);
  assert.deepEqual(driveId('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view?usp=sharing'), { kind: 'file', id: '1AbCdEfGhIjKlMnOp' });
  assert.deepEqual(driveId('https://drive.google.com/drive/folders/16NP57gwcu2NThYR8ILVB7TAG8vFspA7L?usp=sharing'), { kind: 'folder', id: '16NP57gwcu2NThYR8ILVB7TAG8vFspA7L' });
  assert.equal(fetchUrlFor('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view').url, 'https://drive.usercontent.google.com/download?id=1AbCdEfGhIjKlMnOp&export=download&confirm=t');
  assert.equal(oneDriveKind('https://onedrive.live.com/?id=7FACE5BCD3295F06%21s7&cid=7FACE5BCD3295F06&parId=root'), 'private');
  assert.equal(oneDriveKind('https://1drv.ms/u/s!AbCd'), 'share');
  assert.equal(fetchUrlFor('https://1drv.ms/u/s!AbCd').url, 'https://api.onedrive.com/v1.0/shares/u!aHR0cHM6Ly8xZHJ2Lm1zL3UvcyFBYkNk/root/content');
  assert.equal(inAppSite('https://atelier-cw.booth.pm/items/7248386').site, 'BOOTH');
  assert.equal(inAppSite('https://note.com/asuka_cw/n/n67a274905e00').site, 'note');
  assert.equal(inAppSite('https://note.com/asuka_cw'), null);
  assert.equal(inAppSite('https://wakeful-quarter-c0e.notion.site/etc-1').site, 'Notion');
});

test('ブラウザのDL元の記録から、登録するDL先を作る', () => {
  assert.deepEqual(downloadsFromZone({ hostUrl: 'https://example.com/cw/forest_v1.zip', referrerUrl: 'https://example.com/cw/' }),
    [{ url: 'https://example.com/cw/forest_v1.zip', kind: 'direct' }, { url: 'https://example.com/cw/', kind: 'page' }]);
  // 期限付きのファイルURLは使わず、DLしたページだけ
  assert.deepEqual(downloadsFromZone({ hostUrl: 'https://file.notion.so/f/f/a/b/x.wsn?expirationTimestamp=1&signature=s', referrerUrl: 'https://x.notion.site/p' }),
    [{ url: 'https://x.notion.site/p', kind: 'page' }]);
  assert.deepEqual(downloadsFromZone({}), []);
});

test('Googleドライブのフォルダの一覧と、DLキーのフォーム', () => {
  const links = extractDriveFolder('<div class="flip-entry"><a href="https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view?usp=drive_web" target="_blank"><div class="flip-entry-title">森.zip</div></a></div><a href="https://drive.google.com/drive/folders/1ZyXwVuTsRqPoNm">旧版</a>');
  assert.deepEqual(links.map((l) => [l.text, l.kind, l.type]), [['旧版', 'page', 'folder'], ['森.zip', 'file', 'file']]);
  const forms = extractDownloadForms('<form method="POST"><input type="password" name="password"><input type="submit" value="認証"></form><form><input name="q"><input type="submit" value="送信"></form>', 'https://uu.getuploader.com/x/download/6');
  assert.equal(forms.length, 1);
  assert.equal(forms[0].kind, 'key');
  assert.equal(forms[0].inputs[0].type, 'password');
});

test('実物：zipの中にwsnが入っている（BOOTHの配り方）', { skip: !hasFx }, async () => {
  const outer = writeZip([{ path: '海底のアルフェラッツ_260823.wsn', data: fx('alice.wsn') }]);
  const o = await openArchive(outer, '海底のアルフェラッツ_260823.zip');
  assert.equal(o.scenarios.length, 1);
  assert.equal(o.source.name, '海底のアルフェラッツ_260823.wsn');
  assert.equal(o.source.isWsn, true, 'Pyでは展開せずに置ける');
  assert.equal(o.archiveName, '海底のアルフェラッツ_260823.zip', '保存場所には外側のzipを残す');
  assert.match(o.warnings[0], /の中の 海底のアルフェラッツ_260823\.wsn を開きました/);
  // 中に2つ
  const two = writeZip([{ path: 'a/森.zip', data: fx('classic_cp932.zip') }, { path: 'b.wsn', data: fx('alice.wsn') }]);
  const o2 = await openArchive(two, 'セット.zip');
  assert.equal(o2.scenarios.length, 2);
});

test('スキン（Skin.xml）を見分ける', async () => {
  const { skinRootOf, parseSkinXml } = await import('../src/core/skin.js');
  assert.equal(skinRootOf([{ path: '和風/Skin.xml' }, { path: '和風/Resource/a.png' }]), '和風/');
  assert.equal(skinRootOf([{ path: 'Skin.xml' }]), '');
  assert.equal(skinRootOf([{ path: 'a/b.png' }]), null);
  assert.deepEqual(parseSkinXml('<Skin><Property><Name>和風 &amp; 夜</Name><Type>MedievalFantasy</Type><Author>清葉</Author></Property></Skin>'), { name: '和風 & 夜', type: 'MedievalFantasy', author: '清葉' });
});

test('アップローダーの一覧から、作品の最新のファイルを探す', async () => {
  const { extractFileList, findNewest } = await import('../src/core/filelist.js');
  const html = `<table><tr><td><a href="https://uu.getuploader.com/u/download/17" title="デバッグ読みシナ_ver1_02.zip">デバッグ読みシナ_ver1_02.zip</a></td><td><a href="https://uu.getuploader.com/u/edit/17" title="編集">編集</a></td></tr>
    <tr><td><a href="https://uu.getuploader.com/u/download/9" title="デバッグ読みシナ_ver1_01.zip">デバッグ読みシナ_ver1_01.zip</a></td></tr>
    <tr><td><a href="https://uu.getuploader.com/u/download/13" title="テスト冒険譚ver1.0.0.zip">テスト冒険譚ver1.0.0.zip</a></td></tr>
    <tr><td><a href="https://uu.getuploader.com/u/index/date/asc/1" title="日時">日時</a></td></tr></table>`;
  const list = extractFileList(html, 'https://uu.getuploader.com/u/');
  assert.equal(list.length, 3);
  const n = findNewest(list, 'デバッグ読みシナ');
  assert.equal(n.url, 'https://uu.getuploader.com/u/download/17');
  assert.equal(n.version, '1.02');
  assert.equal(findNewest(list, 'テスト冒険譚').version, '1.0.0');
  assert.equal(findNewest(list, 'ない作品'), null);
});

test('Readmeからタグを見つける', async () => {
  const { findTags } = await import('../src/core/autotag.js');
  assert.deepEqual(findTags('これは男性１人専用の読み物です。戦闘はありません。'), ['読み物', '1人専用', '戦闘なし']);
  assert.deepEqual(findTags('【店シナ】冒険者向けのアイテムを売っています。'), ['店シナ']);
  assert.deepEqual(findTags('推奨：3人以上／ボス戦あり／短編／対象レベル：3～5'), ['3人以上', '戦闘あり', '短編', 'Lv3以上', 'Lv5以下']);
  assert.deepEqual(findTags('二人用シナリオ'), ['2人用']);
  assert.deepEqual(findTags('普通の説明です'), []);
});

test('firestorage のワンタイムURLをたどる', async () => {
  const { oneTimeNext } = await import('../src/core/weblink.js');
  const cushion = '<a href="https://firestorage.jp/download/d0cbfc555a06eadbfdee66b0644906182ddc7ed69brjoktswdom31sqy4ls"><img src="b.png"></a>';
  assert.equal(oneTimeNext(cushion, 'https://firestorage.jp/download/0e946d5542168fb66d8edcdc8c0cbbc8f3ba02bf8u8thsp2as'), 'https://firestorage.jp/download/d0cbfc555a06eadbfdee66b0644906182ddc7ed69brjoktswdom31sqy4ls');
  const dl = '<a href="https://proxy7.firestorage.jp/download25.mcgi?act=download_file&amp;d=5d8e62&amp;key=4d26">今度.zip</a><a href="//url.firestorage.jp/urlimage.fcgi?key=4d26&amp;url=download">フル機能のURL</a>';
  assert.equal(oneTimeNext(dl, 'https://firestorage.jp/download/4d26d013a37ca361e3992e1a68fefe5e16c14bf9a87709'), 'https://proxy7.firestorage.jp/download25.mcgi?act=download_file&d=5d8e62&key=4d26');
  assert.equal(oneTimeNext(cushion, 'https://example.com/x'), null);
});

test('登録フォーム（Google Apps Script）の共用カタログを読む', async () => {
  const { parseCatalog } = await import('../src/core/catalog.js');
  const cat = parseCatalog({
    format: 1, kind: 'cw-catalog/shared', name: '共用', links: { register: 'https://docs.google.com/forms/d/e/x/viewform', manage: 'javascript:alert(1)' }, authors: {},
    entries: [{ id: 'e00001', type: 'scenario', name: 'デバッグ読みシナ', author: 'テスト作者', version: '1.02', format: 'wsn', compat: { cw150: 'no', next: 'no', py: 'expected' }, downloads: [{ label: '配布元', url: 'https://uu.getuploader.com/u/', kind: 'list', status: 'active' }], tags: ['長編'], claim: 'proxy' }],
  });
  assert.equal(cat.entries[0].claim, 'proxy');
  assert.equal(cat.entries[0].downloads[0].kind, 'list');
  assert.equal(cat.links.register, 'https://docs.google.com/forms/d/e/x/viewform');
  assert.equal(cat.links.manage, undefined, 'http(s) 以外のリンクは捨てる');
});

import { findExecutables, includeExecutables, execSignature } from '../src/core/safety.js';
import { peekArchive, PeekUnsupported } from '../src/core/peek.js';

/** 手元のバイト列を、Range に対応したサイトのように読ませる */
const rangeServer = (bytes, { partial = true, contentType = 'application/zip' } = {}) => {
  const calls = [];
  const fn = async ({ suffix, start = 0, end }) => {
    calls.push({ suffix, start, end });
    if (!partial) return { bytes: bytes.slice(0, 4 * 1024 * 1024), partial: false, total: bytes.length, complete: bytes.length <= 4 * 1024 * 1024, contentType, fileName: 'x' };
    const s = suffix ? Math.max(0, bytes.length - suffix) : start;
    const e = Math.min(bytes.length - 1, end ?? bytes.length - 1);
    calls.got = (calls.got || 0) + (e - s + 1);
    return { bytes: bytes.slice(s, e + 1), partial: true, total: bytes.length, complete: false, contentType, fileName: 'x' };
  };
  fn.calls = calls;
  return fn;
};

test('実行ファイルを見つける（名前・中身の頭のMZ）、入れるものから外す', async () => {
  const mz = new Uint8Array(3000); mz[0] = 0x4d; mz[1] = 0x5a;
  const zip = writeZip([
    { path: '森/Summary.wsm', data: new Uint8Array(10) },
    { path: '森/りどみ.txt', data: new TextEncoder().encode('りどみ') },
    { path: '森/setup.exe', data: new Uint8Array(5) },
    { path: '森/data.dat', data: mz },
    { path: '森/絵.bmp', data: mz },
  ]);
  const o = await openArchive(zip, 'mori.zip');
  const ex = o.executables.map((x) => x.path).sort();
  assert.deepEqual(ex, ['森/data.dat', '森/setup.exe']);
  assert.match(o.executables.find((x) => x.path.endsWith('.dat')).why, /MZ/);
  // いつもは外してある。本人が選べば戻せる
  assert.ok(o.execExcluded);
  assert.ok(!o.files.some((f) => /setup\.exe|data\.dat/.test(f.path)));
  assert.ok(o.files.some((f) => f.path.endsWith('りどみ.txt')));
  includeExecutables(o);
  assert.equal(o.files.length, 5);
  assert.equal(execSignature(new TextEncoder().encode('PK')), '');
  // 圧縮されたものでも頭だけで分かる（全部は展開しない）
  const big = new Uint8Array(2 * 1024 * 1024); big[0] = 0x4d; big[1] = 0x5a;
  const z2 = readZip(writeZip([{ path: 'a/noext', data: big }]));
  assert.equal((await findExecutables(z2.entries)).length, 1);
});

test('ダウンロードせずに目次だけ読む（zip・cab・7z、ページやlzhは読まない）', async () => {
  const pad = new Uint8Array(400 * 1024).map((_, i) => (i * 7919) % 251);
  const zip = writeZip([{ path: '森/Summary.wsm', data: new Uint8Array(10) }, { path: '森/big.png', data: pad }, { path: '森/tool.bat', data: new Uint8Array(3) }]);
  const srv = rangeServer(zip);
  const r = await peekArchive(srv);
  assert.equal(r.format, 'zip');
  assert.deepEqual(r.entries.map((e) => e.path).sort(), ['森/Summary.wsm', '森/big.png', '森/tool.bat']);
  assert.equal(r.entries.find((e) => e.path.endsWith('.bat')).exec, true);
  // 読んだのは頭と後ろだけ
  assert.ok(srv.calls.got < zip.length / 2, `${srv.calls.got} < ${zip.length}`);
  for (const f of ['sample.cab', 'sample.7z']) {
    const p = await peekArchive(rangeServer(tfx(f)));
    assert.deepEqual(p.entries.map((e) => e.path).sort(), ['森/data.bin', '森/りどみ.txt'], f);
  }
  await assert.rejects(peekArchive(rangeServer(tfx('sample.lzh'))), PeekUnsupported);
  await assert.rejects(peekArchive(rangeServer(new TextEncoder().encode('<!doctype html><title>DL</title>'), { contentType: 'text/html' })), PeekUnsupported);
  // 一部だけに対応していないサイトでも、小さいファイルなら全部来るので読める
  assert.equal((await peekArchive(rangeServer(zip, { partial: false }))).entries.length, 3);
});

import { combine as combineCats, mirrorsOf } from '../src/core/catalogs.js';

test('共用カタログ：一時保留中・出典・改変版・確かめたところ、写し（jsDelivr）のURL', () => {
  const shared = parseCatalog({
    format: 1, attribution: { name: 'CW共用カタログ', url: 'https://example.github.io/cw/' }, license: 'CC0-1.0',
    entries: [
      { id: 'e00001', name: 'サンプル店', author: 'テスト作者', state: 'held', held_reason: '無断改変の疑い', downloads: [{ url: 'https://a.example/x.zip' }] },
      { id: 'e00002', name: '森', author: 'テスト作者', checked: 'readme', derivative: { of: '元の森', basis: 'Readmeに改変可と記載' }, origin: { name: '前の一覧', url: 'https://old.example/' }, downloads: [] },
      { id: 'e00003', name: '海', author: '空', state: 'deleted', downloads: [] },
    ],
  });
  assert.equal(shared.attribution.name, 'CW共用カタログ');
  assert.equal(shared.byId.get('e00003').state, 'public'); // 知らない状態は公開扱い（非公開のものは、そもそも配られない）
  const own = parseCatalog({ format: 1, entries: [{ id: 'p00001', name: '海', author: '空', downloads: [] }] });
  const c = combineCats([{ id: 's', kind: 'shared', name: '共用', catalog: shared }, { id: 'o', kind: 'own', name: 'マイ', catalog: own }]);
  const w = (n) => c.works.find((x) => x.name === n);
  assert.equal(w('サンプル店').held, true);
  assert.equal(w('サンプル店').heldReason, '無断改変の疑い');
  assert.deepEqual(w('サンプル店').origins.map((o) => o.name), ['CW共用カタログ']);
  assert.deepEqual(w('森').origins.map((o) => o.name), ['前の一覧']);
  assert.equal(w('森').derivative.basis, 'Readmeに改変可と記載');
  assert.equal(w('森').checked, 'readme');
  assert.equal(w('海').held, false);
  const sha = 'a'.repeat(64);
  assert.deepEqual(mirrorsOf({ sha256: sha, mirrors: ['https://cdn.jsdelivr.net/gh/u/r@0123abc/index.json', 'https://evil.example/index.json', 'http://cdn.jsdelivr.net/gh/u/r/index.json'] }), ['https://cdn.jsdelivr.net/gh/u/r@0123abc/index.json']);
  assert.deepEqual(mirrorsOf({ mirrors: ['https://cdn.jsdelivr.net/gh/u/r@1/index.json'] }), []); // 指紋がなければ使わない
});

import { findRating, mergeLabelDefs, sanitizeLabelDefs, stricter } from '../src/core/ratings.js';
import { findTags, parseLevel, levelTags } from '../src/core/autotag.js';

test('シナリオラベル：対象年齢・注意のラベル・管理人が増やしたラベル・Readmeから見つける', () => {
  assert.equal(findRating('このシナリオはR-18です'), 'r18');
  assert.equal(findRating('18禁'), 'r18');
  assert.equal(findRating('R18要素はありません'), '');
  assert.equal(findRating('非R18'), '');
  assert.equal(findRating('R15程度の表現があります'), 'r15');
  assert.equal(findRating('R180'), '');
  assert.ok(findTags('成人向けの作品です').includes('R18'));
  assert.equal(stricter('r15', 'r18'), 'r18');
  assert.equal(stricter('r18', 'all'), 'r18');
  const defs = mergeLabelDefs(sanitizeLabelDefs([{ id: 'utsu', name: '鬱・救いのない展開' }, { id: 'BAD ID', name: 'x' }, { id: 'gore', name: 'グロ' }]));
  assert.deepEqual(defs.map((d) => d.id), ['gore', 'horror', 'sexual', 'utsu']);
  assert.equal(defs.find((d) => d.id === 'gore').name, 'グロ');
  const cat = parseCatalog({ format: 1, content_labels: [{ id: 'utsu', name: '鬱' }], entries: [
    { id: 'e00001', name: 'A', author: 'x', rating: 'r18', content: ['gore', 'utsu', 'NG!'], downloads: [] },
    { id: 'e00002', name: 'B', author: 'x', rating: 'adult', downloads: [] },
  ] });
  assert.deepEqual(cat.byId.get('e00001').content, ['gore', 'utsu']);
  assert.equal(cat.byId.get('e00002').rating, 'all');
  const own = parseCatalog({ format: 1, entries: [{ id: 'p00001', name: 'A', author: 'x', rating: 'r15', content: ['horror'], downloads: [] }] });
  const c = combineCats([{ id: 's', kind: 'shared', name: '共用', catalog: cat }, { id: 'o', kind: 'own', name: 'マイ', catalog: own }]);
  const a = c.works.find((w) => w.name === 'A');
  assert.equal(a.rating, 'r18'); // いちばん厳しいもの
  assert.deepEqual(a.content.sort(), ['gore', 'horror', 'utsu']);
  assert.ok(c.contentLabels.some((d) => d.id === 'utsu'));
});

import { parseChangelog, newSince } from '../src/core/changelog.js';

test('更新履歴：CHANGELOG.md を読む・更新したあとに出す版（版ごと）', () => {
  const log = parseChangelog(readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8'));
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(log[0].version, pkg.version, 'いちばん上が今の版');
  assert.ok(log.every((e) => /^\d{4}-\d{2}-\d{2}$/.test(e.date) && e.points.length), '版ごとに日付と要点がある');
  const md = '## 1.0.2（2027-01-03）\n### 要点\n- C\n### もっと詳しく\n- c1\n- c2\n## 1.0.1（2027-01-02）\n### 要点\n- B\n## 1.0.0（2027-01-01）\n### 要点\n- A\n';
  const l = parseChangelog(md);
  assert.deepEqual(l[0].details, ['c1', 'c2']);
  assert.deepEqual(newSince(l, '1.0.0', '1.0.2').map((e) => e.version), ['1.0.2', '1.0.1']);
  assert.deepEqual(newSince(l, '', '1.0.2'), []); // 初めて使うときは出さない
  assert.deepEqual(newSince(l, '1.0.2', '1.0.2'), []);
  // 版のあとの見出し
  const t = parseChangelog('## 1.0.0　正式版公開（2026-11-02）\n### 要点\n- A\n## 1.0.1（2026-11-03）\n### 要点\n- B\n');
  assert.deepEqual(t.map((e) => [e.version, e.label, e.date]), [['1.0.1', '', '2026-11-03'], ['1.0.0', '正式版公開', '2026-11-02']]);
});

import { guessFromLink, urlLines, bulkEntry, mergeEntry } from '../src/core/bulkentry.js';

test('一括登録：リンクから作品名とバージョンを推測する', () => {
  // リンクの文字が作品名なら、それを使う（バージョンは外す）
  assert.deepEqual(guessFromLink({ url: 'https://example.com/dl/sample_v1_01.zip', text: 'サンプル店 ver1.01' }),
    { name: 'サンプル店', version: '1.01', fileName: 'sample_v1_01.zip' });
  // 「ダウンロード」などのときは、ファイル名から
  assert.deepEqual(guessFromLink({ url: `https://example.com/files/${encodeURIComponent('テスト冒険譚Ver1.12')}.zip`, text: 'ダウンロード' }),
    { name: 'テスト冒険譚', version: '1.12', fileName: 'テスト冒険譚Ver1.12.zip' });
  assert.equal(guessFromLink({ url: 'https://example.com/debug_230124.wsn', text: 'DL' }).version, '230124');
  assert.equal(guessFromLink({ url: 'https://example.com/debug_230124.wsn', text: 'DL' }).name, 'debug');
  assert.equal(guessFromLink({ url: 'https://example.com/a/b.zip', text: 'b.zip' }).name, 'b');
});

test('一括登録：URLの行・作品のデータ・すでにある作品に足す', () => {
  assert.deepEqual(urlLines('https://a.example/\n\n https://b.example/x \nhttps://a.example/'), ['https://a.example/', 'https://b.example/x']);
  assert.throws(() => urlLines('javascript:alert(1)'), /https:\/\//);
  const e = bulkEntry({ name: ' 森 ', author: '作者', version: '1.0', format: 'wsn', wsnVersion: 5, url: 'https://new.example/mori.zip', rating: 'r18' },
    { pages: ['https://new.example/'], oldPages: ['https://old.example/dl.html', 'https://new.example/'], intro: ['https://site.example/'], site: 'https://top.example/' });
  assert.equal(e.site, 'https://top.example/');
  assert.equal(bulkEntry({ name: 'x', url: 'https://a.example/' }, { site: 'javascript:alert(1)' }).site, '');
  assert.equal(e.name, '森');
  assert.equal(e.wsn_version, 5);
  assert.equal(e.rating, 'r18');
  assert.deepEqual(e.downloads.map((d) => [d.url, d.kind, d.status]), [
    ['https://new.example/mori.zip', 'direct', 'active'],
    ['https://new.example/', 'page', 'active'],
    ['https://old.example/dl.html', 'page', 'old'],
  ]);
  assert.deepEqual(e.intro, [{ url: 'https://site.example/', label: '' }]);
  assert.equal(bulkEntry({ name: 'x', url: 'https://a.example/page', format: 'none', rating: '??' }).downloads[0].kind, 'page');
  assert.equal(bulkEntry({ name: 'x', url: 'https://a.example/page', format: 'none', rating: '??' }).rating, 'all');
  const cur = { name: '森', author: '作者', version: '0.9', downloads: [{ url: 'https://old.example/dl.html', kind: 'page', status: 'active' }], intro: [], file: {}, note: 'そのまま' };
  const m = mergeEntry(cur, e);
  assert.equal(m.version, '0.9'); // 今ある値はそのまま
  assert.equal(m.note, 'そのまま');
  assert.deepEqual(m.downloads.map((d) => [d.url, d.status]), [
    ['https://old.example/dl.html', 'old'], // 「移転前」に書いたものは、旧（移転済み）にする
    ['https://new.example/mori.zip', 'active'],
    ['https://new.example/', 'active'],
  ]);
  assert.equal(m.intro.length, 1);
  assert.equal(m.site, 'https://top.example/'); // 空だったので入れる
  assert.equal(mergeEntry({ ...cur, site: 'https://keep.example/' }, e).site, 'https://keep.example/');
  // 移転前に書いていないDL先は、今の設定のまま
  assert.equal(mergeEntry({ ...cur, downloads: [{ url: 'https://keep.example/', kind: 'page', status: 'mirror' }] }, e).downloads[0].status, 'mirror');
});

test('DLキー：自分の個人用カタログのものだけ使う（受け取ったDL一覧・共用カタログのDLキーは使わない）', () => {
  const entry = (dlkey) => ({ name: '森', author: '作者', version: '1.0', downloads: [{ url: 'https://a.example/dl', kind: 'page', status: 'active', ...(dlkey ? { dlkey } : {}) }] });
  const cat = (e) => ({ entries: [e], authors: {} });
  const fromSub = combine([{ id: 's', kind: 'sub', name: 'もらった一覧', catalog: cat(entry('KEY-FROM-LIST')) }]);
  assert.equal(fromSub.works[0].downloads[0].dlkey, undefined);
  const fromShared = combine([{ id: 'c', kind: 'shared', name: '共用', catalog: cat(entry('KEY-SHARED')) }]);
  assert.equal(fromShared.works[0].downloads[0].dlkey, undefined);
  const own = combine([
    { id: 's', kind: 'sub', name: 'もらった一覧', catalog: cat(entry('KEY-FROM-LIST')) },
    { id: 'o', kind: 'own', name: 'マイカタログ', catalog: cat(entry('MY-KEY')) },
  ]);
  assert.equal(own.works[0].downloads[0].dlkey, 'MY-KEY');
  // 共用カタログと同じ DL先 でも、自分の個人用カタログのDLキーを使う
  const both = combine([
    { id: 'c', kind: 'shared', name: '共用', catalog: cat(entry('')) },
    { id: 'o', kind: 'own', name: 'マイカタログ', catalog: cat(entry('MY-KEY')) },
  ]);
  assert.equal(both.works[0].downloads.length, 1);
  assert.equal(both.works[0].downloads[0].dlkey, 'MY-KEY');
});

test('対象レベル：いろいろな書き方を「Lv3以上」「Lv5以下」に分ける', () => {
  const T = (s) => levelTags(parseLevel(s));
  assert.deepEqual(T('3～5'), ['Lv3以上', 'Lv5以下']);
  assert.deepEqual(T('1-3'), ['Lv1以上', 'Lv3以下']);
  assert.deepEqual(T('２ー４'), ['Lv2以上', 'Lv4以下']);
  assert.deepEqual(T('Lv5～Lv3'), ['Lv3以上', 'Lv5以下']);
  assert.deepEqual(T('3以上'), ['Lv3以上']);
  assert.deepEqual(T('5以下'), ['Lv5以下']);
  assert.deepEqual(T('4'), ['Lv4以上', 'Lv4以下']);
  assert.equal(parseLevel('なし'), null);
  assert.deepEqual(findTags('対象Lv：1～3'), ['Lv1以上', 'Lv3以下']);
  assert.deepEqual(findTags('推奨レベル 6以上'), ['Lv6以上']);
});

import { insertTag, arrangeTags } from '../src/core/tagorder.js';

test('タグの並び：対象レベルのタグは後ろのまとまりに、以上（小さい順）→ 以下（小さい順）で入れる。今ある順は動かさない', () => {
  let l = ['後で遊ぶ', '短編'];
  for (const t of ['Lv5以下', 'Lv3以上', 'Lv1以上', 'Lv3以下']) l = insertTag(l, t);
  assert.deepEqual(l, ['後で遊ぶ', '短編', 'Lv1以上', 'Lv3以上', 'Lv3以下', 'Lv5以下']);
  assert.deepEqual(insertTag(l, 'Lv3以上'), l); // もうあれば動かさない
  assert.deepEqual(insertTag(['店シナ', 'Lv3以上', 'Lv5以下', '100KB祭り'], 'Lv1以上'), ['店シナ', 'Lv1以上', 'Lv3以上', 'Lv5以下', '100KB祭り']); // 整えたあと：真ん中のまとまりに入れる
  assert.deepEqual(insertTag(['Lv5以下', 'Lv1以上', '読み物'], 'Lv2以上'), ['Lv5以下', 'Lv1以上', 'Lv2以上', '読み物']); // 並べ替えてあるときは、今ある順を崩さない
  assert.deepEqual(insertTag(['a'], 'b'), ['a', 'b']);
});

test('タグを自動で整える：店シナ → 読み物 → 人数 → 人数専用 → 長さ → 戦闘・Lv → そのほか', () => {
  const list = ['後で遊ぶ', 'お気に入り', '100KB祭り', 'Lv5以下', '長編', '6人専用', '戦闘あり', '3人以上', '読み物', 'Lv3以上', '店シナ', '短編', '1人用', 'ギャグ', 'Lv1以上'];
  assert.deepEqual(arrangeTags(list, ['後で遊ぶ', 'プレイ中', 'クリア', 'お気に入り']),
    ['後で遊ぶ', 'お気に入り', '店シナ', '読み物', '1人用', '3人以上', '6人専用', '短編', '長編', '戦闘あり', 'Lv1以上', 'Lv3以上', 'Lv5以下', '100KB祭り', 'ギャグ']);
});

// ------------------------------------------------------------ DL一覧の差分同期
import { parseSyncFile, planSync, applySync } from '../src/core/sync.js';

const syncFile = (entries, extra = {}) => parseSyncFile({ format: 1, kind: 'cw-catalog/personal', name: 'マイカタログ', entries, ...extra });
const ownEntries = (entries) => parseCatalog({ format: 1, entries }).entries;

test('同期：追加・変更・ファイル側に無い作品・変わらない作品', () => {
  const existing = ownEntries([
    ent('p00001', '森の作品', { version: '1.0' }),
    ent('p00002', '海の作品', { version: '1.0', tags: ['短編'] }),
    ent('p00003', '山の作品'),
  ]);
  const file = syncFile([
    ent('p00001', '森の作品', { version: '1.0' }),
    ent('p00002', '海の作品', { version: '2.0', tags: ['短編', 'おすすめ'], downloads: [{ url: 'https://a.example/dl', status: 'active' }] }),
    ent('p00009', '空の作品'),
  ]);
  const plan = planSync(existing, file);
  assert.equal(plan.unchanged, 1);
  assert.deepEqual(plan.added.map((e) => e.name), ['空の作品']);
  assert.equal(plan.changed.length, 1);
  assert.deepEqual(plan.changed[0].fields, ['版', '配布元', 'タグ']);
  assert.deepEqual(plan.missing.map((e) => e.name), ['山の作品']);
  assert.equal(plan.unmatched.length, 0);
  // 既定ではファイル側に無い作品を残し、追加分はファイル側のidのまま入る
  const kept = applySync(existing, plan);
  assert.deepEqual(kept.map((e) => `${e.id}:${e.name}`), ['p00001:森の作品', 'p00002:海の作品', 'p00003:山の作品', 'p00009:空の作品']);
  assert.equal(kept[1].version, '2.0');
  // 削除を選んだときだけ消える
  const deleted = applySync(existing, plan, { deleteMissing: true });
  assert.deepEqual(deleted.map((e) => e.name), ['森の作品', '海の作品', '空の作品']);
});

test('同期：idが無くても名前＋作者で照合し、既存のidを保持する', () => {
  const existing = ownEntries([ent('p00005', '森の作品', { version: '1.0' })]);
  const file = syncFile([{ name: '森の　作品', author: '見本作者', version: '1.1', format: 'classic', downloads: [] }]);
  const plan = planSync(existing, file);
  assert.equal(plan.changed.length, 1);
  assert.deepEqual(plan.changed[0].fields, ['名前', '版']);
  const out = applySync(existing, plan);
  assert.equal(out[0].id, 'p00005');
  assert.equal(out[0].version, '1.1');
});

test('同期：照合できない作品（名前が空・idと名前の食い違い・idの重複）', () => {
  const existing = ownEntries([ent('p00001', '森の作品'), ent('p00002', '海の作品')]);
  const file = syncFile([
    { name: '　', author: '見本作者', format: 'classic', downloads: [] }, // 名前が空白でidも無い
    ent('p00001', '海の作品'), // idは森、名前＋作者は海
    ent('p00004', '空の作品'),
    ent('p00004', '別の作品'),
  ]);
  const plan = planSync(existing, file);
  assert.deepEqual(plan.added.map((e) => e.name), ['空の作品']);
  assert.equal(plan.unmatched.length, 3);
  assert.match(plan.unmatched[0].reason, /名前が空/);
  assert.match(plan.unmatched[1].reason, /どちらか決められません/);
  assert.match(plan.unmatched[2].reason, /重複/);
});

test('同期：DLキーはファイル側から取り込まず、既存のものをURL一致で引き継ぐ', () => {
  const existing = ownEntries([
    ent('p00001', '森の作品', { downloads: [{ url: 'https://a.example/dl', status: 'active', dlkey: 'KEY-OWN' }] }),
  ]);
  const file = syncFile([
    ent('p00001', '森の作品', { version: '2.0', downloads: [{ url: 'https://a.example/dl', status: 'active', dlkey: 'KEY-FROM-FILE' }] }),
    ent('p00002', '海の作品', { downloads: [{ url: 'https://b.example/dl', status: 'active', dlkey: 'KEY-NEW' }] }),
  ]);
  const plan = planSync(existing, file);
  assert.deepEqual(plan.changed[0].fields, ['版'], 'DLキーの違いだけでは変更にしない');
  const out = applySync(existing, plan);
  assert.equal(out[0].downloads[0].dlkey, 'KEY-OWN');
  assert.equal(out[1].downloads[0].dlkey, undefined);
});

test('同期：追加分のid衝突・欠落は採番する', () => {
  const existing = ownEntries([ent('p00001', '森の作品'), ent('p00002', '海の作品')]);
  const file = syncFile([
    ent('p00001', '森の作品'),
    ent('p00002', '山の作品', { author: '別の作者' }), // idは海の作品と衝突するが名前＋作者は当たらない → idで照合され変更になる
    { name: '空の作品', author: '見本作者', format: 'classic', downloads: [] },
  ]);
  const plan = planSync(existing, file);
  assert.equal(plan.changed.length, 1, 'idが一致すれば、名前が違っても変更として扱う');
  assert.deepEqual(plan.added.map((e) => e.name), ['空の作品']);
  const out = applySync(existing, plan);
  assert.equal(out.find((e) => e.name === '空の作品').id, 'p00003');
  // 共用カタログ形式のid（e…）の追加分は、個人用のidに採番し直す
  const plan2 = planSync(existing, syncFile([ent('e00001', '川の作品', { author: '別の作者' })]));
  const out2 = applySync(existing, plan2);
  assert.equal(out2.find((e) => e.name === '川の作品').id, 'p00003');
  assert.equal(new Set(out2.map((e) => e.id)).size, out2.length, 'idが重複しない');
});

test('同期：形式が違うファイルはエラーにする', () => {
  assert.throws(() => parseSyncFile(null), /形式が正しくありません/);
  assert.throws(() => parseSyncFile({ format: 2, kind: 'cw-catalog/personal', entries: [] }), /知らない形式/);
  assert.throws(() => parseSyncFile({ format: 1, kind: 'cw-catalog-tool/records', entries: [] }), /DL一覧ではありません/);
  assert.throws(() => parseSyncFile({ format: 1, kind: 'cw-catalog/personal' }), /entries がありません/);
});
