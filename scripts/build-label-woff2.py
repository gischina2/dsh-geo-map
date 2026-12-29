#!/usr/bin/env python3
"""Generate offline 2D/3D label woff2 fonts (GB2312-subsetted) from local Windows fonts.

Why woff2 + CJK-fallback merging instead of PBF glyph pages:
- ArcGIS 2D labels normally request `${fontsUrl}/<fontstack>/<start>-<end>.pbf`,
  whose offline pack only covers Arial Unicode MS. When complex shaping is forced
  (`has` flag `esri-2d-force-complex-shaping`), the 2D GlyphWorker shapes locally
  with HarfBuzz from `${fontsUrl}/woff2/<fully-qualified-font>.woff2` and renders
  SDF glyphs directly from font outlines (true bold/italic outlines, zero PBFs).
- Complex shaping loads ONE woff2 per label fontstack (no cross-font fallback chain).
  Therefore Latin fonts (Arial / Times New Roman / Courier New, all four
  regular/bold/italic/bold-italic combinations) get CJK fallback outlines merged
  from a GB2312-subsetted Microsoft YaHei (regular or bold) for codepoints the
  Latin font itself lacks. English uses the real Latin glyph outlines while Chinese
  characters still render as real Chinese glyphs (never .notdef tofu boxes).
- `hinting=False` in the subsetter drops CJK TrueType bytecode instructions, which
  shrink each woff2 from ~8-10 MB to ~0.9-1.7 MB (SDF rasterization does not use
  hinting). Subsetting to GB2312 (6763 hanzi) + ASCII/Latin-1 + common punctuation
  keeps all everyday Chinese (school / place / personal names) covered.
- 3D TextSymbol3DLayer renders with browser Canvas FontFace and also finds local
  `${fontsUrl}/woff2/<...>.woff2` files shipped here when a font is not installed.

File naming rule (must match @arcgis/core `core/fontUtils.js`):
  family lowercase with spaces replaced by '-', then:
    normal/normal -> `<base>-regular.woff2`
    bold/normal  -> `<base>-bold.woff2`
    normal/italic-> `<base>-italic.woff2`
    bold/italic  -> `<base>-bold-italic.woff2`

Windows SimSun has NO native bold face (`simsunb.ttf` is SimSun-ExtB, a rare
ideograph extension font that lacks common characters), so only `simsun-regular`
is generated and the 2D capability table maps SimSun bold to regular.

Requirements: Python 3 with `fonttools` and `brotli` installed
  pip install fonttools brotli
Usage (from repo root):
  python scripts/build-label-woff2.py            # build missing/invalid outputs only
  python scripts/build-label-woff2.py --force    # rebuild all outputs atomically

Note: Output font files come from Windows system fonts on the build machine and
are intended for local/offline deployment. Review each font's EULA before any
public redistribution outside the target offline environment.
"""

from __future__ import annotations

import argparse
import copy
import json
import multiprocessing as mp
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

import brotli
import fontTools.ttLib.woff2 as woff2mod
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables._c_m_a_p import CmapSubtable

ROOT = Path(__file__).resolve().parent.parent
WIN_FONTS = Path(os.environ.get('WINDIR', r'C:\Windows')) / 'Fonts'
MANIFEST_SCHEMA = 2

# Common hanzi that MUST exist in every generated CJK / merged-Latin woff2.
# Guards against shipping an extension-only font such as SimSun-ExtB by mistake.
REQUIRED_HANZI = '西围幼儿园北京上海广州深圳杭州成都'

# Additional place-name / personal-name characters that fall outside GB2312 but
# are frequently seen in Chinese place names; ignored if absent in the source font.
EXTRA_RARE_CHARS = (
    '囧喆堃淼鑫晟彧頔甪滘塱厝埭浜泾渭沣滦滹婺衢亳鄱盱眙泗沭莒沂郯郓鄄莘茌滕峄'
    '淄博潍坊菏泽聊城滨州临沂日照莱芜济宁泰安威海烟台蓬莱曲阜邹城兖州汶上梁山'
    '巨野单县成武曹县定陶东明柘荣霞浦福鼎福安周宁寿宁古田屏南罗源连江闽侯永泰'
    '婺源歙县黟县祁门休宁绩溪旌德泾县郎溪广德宁国石台青阳东至望江太湖宿松岳西'
)

# (output name -> Windows font file, ttc face index)
# SimSun intentionally has regular only: Windows ships no native SimSun bold face
# and `simsunb.ttf` is SimSun-ExtB (no common hanzi), so SimSun bold converges to
# regular in OFFLINE_WOFF2_FONTS.
CJK_SOURCES: dict[str, tuple[str, int]] = {
    'microsoft-yahei-regular': ('msyh.ttc', 0),
    'microsoft-yahei-bold': ('msyhbd.ttc', 0),
    'simsun-regular': ('simsun.ttc', 0),
    'simhei-regular': ('simhei.ttf', 0),
    'kaiti-regular': ('simkai.ttf', 0),
    'fangsong-regular': ('simfang.ttf', 0),
    'dengxian-regular': ('Deng.ttf', 0),
    'dengxian-bold': ('Dengb.ttf', 0),
}

# output name -> (Latin source font file, CJK fallback source name in CJK_SOURCES)
# Matches OFFLINE_WOFF2_FONTS in src/client/map/labeling.ts.
LATIN_MERGE_SOURCES: dict[str, tuple[str, str]] = {
    'arial-regular': ('arial.ttf', 'microsoft-yahei-regular'),
    'arial-bold': ('arialbd.ttf', 'microsoft-yahei-bold'),
    'arial-italic': ('ariali.ttf', 'microsoft-yahei-regular'),
    'arial-bold-italic': ('arialbi.ttf', 'microsoft-yahei-bold'),
    'courier-new-regular': ('cour.ttf', 'microsoft-yahei-regular'),
    'courier-new-bold': ('courbd.ttf', 'microsoft-yahei-bold'),
    'courier-new-italic': ('couri.ttf', 'microsoft-yahei-regular'),
    'courier-new-bold-italic': ('courbi.ttf', 'microsoft-yahei-bold'),
    'times-new-roman-regular': ('times.ttf', 'microsoft-yahei-regular'),
    'times-new-roman-bold': ('timesbd.ttf', 'microsoft-yahei-bold'),
    'times-new-roman-italic': ('timesi.ttf', 'microsoft-yahei-regular'),
    'times-new-roman-bold-italic': ('timesbi.ttf', 'microsoft-yahei-bold'),
}

ALL_WOFF2_FILES = sorted(f'{name}.woff2' for name in [*CJK_SOURCES.keys(), *LATIN_MERGE_SOURCES.keys()])


def _gb2312_hanzi() -> str:
    chars: list[str] = []
    for hi in range(0xB0, 0xF8):
        for lo in range(0xA1, 0xFF):
            try:
                ch = bytes([hi, lo]).decode('gb2312')
            except UnicodeDecodeError:
                continue
            if '\u4e00' <= ch <= '\u9fff':
                chars.append(ch)
    return ''.join(chars)


GB2312_HANZI = _gb2312_hanzi()
if len(GB2312_HANZI) != 6763:
    raise RuntimeError(f'GB2312 hanzi table expected 6763 chars, got {len(GB2312_HANZI)}')

# ASCII + Latin-1 + general punctuation + CJK symbols/punctuation + fullwidth forms
# + Euro + GB2312 hanzi + extra rare place-name chars.
SUBSET_CODEPOINTS: set[int] = set()
SUBSET_CODEPOINTS.update(range(0x20, 0x7F))
SUBSET_CODEPOINTS.update(range(0xA0, 0x100))
SUBSET_CODEPOINTS.update(range(0x2000, 0x2070))
SUBSET_CODEPOINTS.update(range(0x3000, 0x3040))
SUBSET_CODEPOINTS.update(range(0xFF00, 0xFF66))
SUBSET_CODEPOINTS.add(0x20AC)
SUBSET_CODEPOINTS.update(ord(ch) for ch in GB2312_HANZI)
SUBSET_CODEPOINTS.update(ord(ch) for ch in EXTRA_RARE_CHARS)


def _subset_options() -> subset.Options:
    opts = subset.Options()
    opts.name_IDs = [1, 2, 4, 6]
    opts.name_legacy = False
    opts.name_languages = ['*']
    opts.layout_features = []
    opts.hinting = False  # CJK bytecode hinting is huge and unused by SDF rasterizer
    opts.desubroutinize = True
    opts.drop_tables += ['DSIG', 'meta', 'MERG', 'GASP']
    return opts


def _save_woff2(font: TTFont, target: Path) -> None:
    """Write woff2 via a unique temp file + atomic replace (never leaves partial files)."""
    font.flavor = 'woff2'
    font.flavorData = woff2mod.WOFF2FlavorData(transformedTables={'glyf', 'loca', 'hmtx'})
    tmp_target = target.with_name(f'.tmp-{target.stem}-{os.getpid()}.woff2')
    try:
        font.save(str(tmp_target))
        os.replace(str(tmp_target), str(target))
    finally:
        if tmp_target.exists():
            tmp_target.unlink(missing_ok=True)


def _save_ttf(font: TTFont, target: Path) -> None:
    font.flavor = None
    font.flavorData = None
    tmp_target = target.with_name(f'.tmp-{target.stem}-{os.getpid()}.ttf')
    try:
        font.save(str(tmp_target))
        os.replace(str(tmp_target), str(target))
    finally:
        if tmp_target.exists():
            tmp_target.unlink(missing_ok=True)


def _load_subset_font(path: Path, face_index: int, require_hanzi: bool) -> TTFont:
    if not path.exists():
        raise FileNotFoundError(f'缺少系统字体文件：{path}')
    font = TTFont(str(path), fontNumber=face_index, recalcBBoxes=False, recalcTimestamp=False)
    if 'glyf' not in font:
        raise RuntimeError(f'{path.name} 不是 TrueType glyf 字体，无法用于 woff2 合并/复杂塑形')
    cmap = font.getBestCmap() or {}
    if require_hanzi:
        missing = [ch for ch in REQUIRED_HANZI if ord(ch) not in cmap]
        if missing:
            raise RuntimeError(
                f'{path.name} cmap 缺少常用汉字 {"".join(missing)!r}'
                '（可能是扩展生僻字库，不是正文字体）；拒绝生成避免豆腐块'
            )
    setter = subset.Subsetter(options=_subset_options())
    setter.populate(unicodes=sorted(SUBSET_CODEPOINTS))
    setter.subset(font)
    return font


def _verify_subset_font(font: TTFont, label: str, expect_latin: bool) -> None:
    cmap = font.getBestCmap() or {}
    missing = [ch for ch in REQUIRED_HANZI if ord(ch) not in cmap]
    if missing:
        raise RuntimeError(f'{label} 子集缺少常用汉字 {"".join(missing)!r}')
    if expect_latin and ord('A') not in cmap:
        raise RuntimeError(f'{label} 缺少拉丁字符 A')
    hanzi_count = sum(1 for cp in cmap if 0x4E00 <= cp <= 0x9FFF)
    if hanzi_count < 6700:
        raise RuntimeError(f'{label} 汉字数量过少（{hanzi_count}），预期覆盖 GB2312 全部 6763 汉字')


def _existing_output_ok(target: Path, merged_latin: bool) -> bool:
    """Check an existing woff2's cmap; invalid / old tofu fonts count as stale."""
    if not target.exists() or target.stat().st_size < 1024:
        return False
    try:
        font = TTFont(str(target))
        cmap = font.getBestCmap() or {}
        ok = all(ord(ch) in cmap for ch in REQUIRED_HANZI)
        if ok and merged_latin:
            ok = ord('A') in cmap
        font.close()
        return ok
    except Exception:
        return False


def _build_cjk_subset(job: tuple[str, str, int, str, str | None]) -> dict:
    """Subset one CJK family once; cache its TTF and optionally write the woff2 target."""
    name, src_name, face_index, cache_dir, target_str = job
    woff2mod.brotli.compress = _fast_brotli_compress
    t0 = time.time()
    font = _load_subset_font(WIN_FONTS / src_name, face_index, require_hanzi=True)
    _verify_subset_font(font, f'{name}.woff2', expect_latin=True)
    cache_path = Path(cache_dir) / f'{name}.ttf'
    _save_ttf(font, cache_path)
    target_size = None
    if target_str:
        target = Path(target_str)
        _save_woff2(font, target)
        target_size = target.stat().st_size
    return {
        'name': name,
        'cache': str(cache_path),
        'woff2_size': target_size,
        'seconds': round(time.time() - t0, 1),
    }


def _merge_cjk_into_latin(latin_font: TTFont, cjk_font: TTFont) -> TTFont:
    lat = latin_font
    cjk = cjk_font
    if 'glyf' not in lat or 'glyf' not in cjk:
        raise RuntimeError('Latin/CJK 字体必须均为 glyf 轮廓')
    if lat['head'].unitsPerEm != cjk['head'].unitsPerEm:
        from fontTools.ttLib.scaleUpem import scale_upem

        scale_upem(cjk, lat['head'].unitsPerEm)

    lat_cmap = dict(lat.getBestCmap())
    cjk_cmap = cjk.getBestCmap()
    selected = {cp: gname for cp, gname in cjk_cmap.items() if cp not in lat_cmap}

    cjk_glyf = cjk['glyf']
    cjk_hmtx = cjk['hmtx']

    needed = set(selected.values())
    stack = list(needed)
    while stack:
        g = stack.pop()
        gl = cjk_glyf[g]
        if gl.isComposite():
            for comp in gl.components:
                if comp.glyphName not in needed:
                    needed.add(comp.glyphName)
                    stack.append(comp.glyphName)

    lat_glyf = lat['glyf']
    name_map = {}
    used_names = set(lat_glyf.glyphs.keys())
    for g in sorted(needed):
        new_name = 'cjkfb_' + g
        while new_name in used_names:
            new_name = '_' + new_name
        used_names.add(new_name)
        name_map[g] = new_name

    order = list(lat.getGlyphOrder())
    for old_g, new_g in name_map.items():
        gl = copy.deepcopy(cjk_glyf[old_g])
        if gl.isComposite():
            for comp in gl.components:
                comp.glyphName = name_map[comp.glyphName]
        lat_glyf.glyphs[new_g] = gl
        order.append(new_g)
        lat['hmtx'].metrics[new_g] = cjk_hmtx.metrics[old_g]
    lat.setGlyphOrder(order)
    lat['maxp'].numGlyphs = len(order)

    merged_cmap = {cp: name_map[g] for cp, g in selected.items()}
    all_cmap = {**merged_cmap, **lat_cmap}

    sub4 = CmapSubtable.newSubtable(4)
    sub4.platformID, sub4.platEncID, sub4.language = 3, 1, 0
    sub4.cmap = {cp: g for cp, g in all_cmap.items() if cp <= 0xFFFF}
    sub12 = CmapSubtable.newSubtable(12)
    sub12.platformID, sub12.platEncID, sub12.language = 3, 10, 0
    sub12.cmap = all_cmap
    sub4u = CmapSubtable.newSubtable(4)
    sub4u.platformID, sub4u.platEncID, sub4u.language = 0, 3, 0
    sub4u.cmap = sub4.cmap
    lat['cmap'].tables = [sub4u, sub4, sub12]
    return lat


def _build_latin_merged(job: tuple[str, str, str, str]) -> dict:
    out_name, latin_src, cjk_cache_path, out_dir = job
    woff2mod.brotli.compress = _fast_brotli_compress
    t0 = time.time()
    latin_font = _load_subset_font(WIN_FONTS / latin_src, 0, require_hanzi=False)
    cjk_font = TTFont(cjk_cache_path, recalcBBoxes=False, recalcTimestamp=False)
    merged = _merge_cjk_into_latin(latin_font, cjk_font)
    _verify_subset_font(merged, f'{out_name}.woff2', expect_latin=True)
    target = Path(out_dir) / f'{out_name}.woff2'
    _save_woff2(merged, target)
    return {
        'name': out_name,
        'woff2_size': target.stat().st_size,
        'seconds': round(time.time() - t0, 1),
    }


_ORIG_BROTLI_COMPRESS = brotli.compress


def _fast_brotli_compress(data, mode=None, **kw):
    # No hinting + GB2312 subset makes files small; quality 9 maximizes compression.
    return _ORIG_BROTLI_COMPRESS(data, mode=mode, quality=9)


def _write_manifest(out_dir: Path) -> None:
    manifest = {
        'schema': MANIFEST_SCHEMA,
        'generator': 'scripts/build-label-woff2.py',
        'subset': 'GB2312-6763-hanzi+ASCII+Latin1+punct+rare-place-names',
        'files': ALL_WOFF2_FILES,
    }
    target = out_dir / 'label-font-manifest.json'
    tmp = target.with_name(f'.tmp-manifest-{os.getpid()}.json')
    try:
        tmp.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        os.replace(str(tmp), str(target))
    finally:
        if tmp.exists():
            tmp.unlink(missing_ok=True)


def _pool_workers(job_count: int) -> int:
    cpu = os.cpu_count() or 4
    return max(1, min(job_count, cpu))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--force', action='store_true', help='Rebuild all woff2 even if present and valid')
    parser.add_argument('--out', default=str(ROOT / 'public/fonts/woff2'))
    args = parser.parse_args()

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    # Decide which standalone CJK and merged Latin outputs actually need rebuilding.
    stale_cjk = []
    for name, (src, idx) in CJK_SOURCES.items():
        target = out_dir / f'{name}.woff2'
        if args.force or not _existing_output_ok(target, merged_latin=False):
            if not (WIN_FONTS / src).exists():
                print(f'WARNING 缺少系统字体 {WIN_FONTS / src}，跳过 {name}.woff2', flush=True)
                continue
            stale_cjk.append((name, src, idx, str(out_dir), str(target)))

    stale_latin = []
    for name, (src, cjk_src) in LATIN_MERGE_SOURCES.items():
        target = out_dir / f'{name}.woff2'
        if args.force or not _existing_output_ok(target, merged_latin=True):
            if not (WIN_FONTS / src).exists():
                print(f'WARNING 缺少系统字体 {WIN_FONTS / src}，跳过 {name}.woff2', flush=True)
                continue
            if cjk_src not in CJK_SOURCES:
                raise RuntimeError(f'{name} 引用了未知 CJK 回退源 {cjk_src}')
            stale_latin.append((name, src, cjk_src, str(out_dir)))

    if not stale_cjk and not stale_latin:
        _write_manifest(out_dir)
        print(f'所有 {len(ALL_WOFF2_FILES)} 个离线标注 woff2 已存在且 cmap 自检通过，无需重建。', flush=True)
        return 0

    needed_cjk = {job[0] for job in stale_cjk} | {job[2] for job in stale_latin}
    t_all = time.time()
    tmp_dir = Path(tempfile.mkdtemp(prefix='dsh-label-fonts-'))
    try:
        # Phase 1: subset each required CJK source once; outputs feed Latin merges via temp TTF cache.
        cjk_jobs = []
        stale_cjk_names = {job[0] for job in stale_cjk}
        for name in sorted(needed_cjk):
            src, idx = CJK_SOURCES[name]
            target = out_dir / f'{name}.woff2'
            # Write standalone woff2 only when stale/forced; otherwise just create the subset cache.
            write_target = str(target) if name in stale_cjk_names else None
            cjk_jobs.append((name, src, idx, str(tmp_dir), write_target))

        cjk_cache: dict[str, str] = {}
        if cjk_jobs:
            workers = _pool_workers(len(cjk_jobs))
            with mp.get_context('spawn').Pool(processes=workers) as pool:
                for res in pool.imap_unordered(_build_cjk_subset, cjk_jobs):
                    cjk_cache[res['name']] = res['cache']
                    if res['woff2_size'] is not None:
                        size_mb = res['woff2_size'] / (1024 * 1024)
                        print(f"{res['name']}.woff2: {size_mb:.2f} MB in {res['seconds']}s", flush=True)
                    else:
                        print(f"{res['name']}: subset cache ready in {res['seconds']}s", flush=True)

        # Phase 2: merge cached CJK subsets into stale Latin fonts.
        latin_jobs = [(name, src, cjk_cache[cjk_src], out) for name, src, cjk_src, out in stale_latin]
        if latin_jobs:
            workers = _pool_workers(len(latin_jobs))
            with mp.get_context('spawn').Pool(processes=workers) as pool:
                for res in pool.imap_unordered(_build_latin_merged, latin_jobs):
                    size_mb = res['woff2_size'] / (1024 * 1024)
                    print(f"{res['name']}.woff2 (with GB2312 CJK fallback): {size_mb:.2f} MB in {res['seconds']}s", flush=True)
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)

    _write_manifest(out_dir)
    print(
        f'done in {time.time() - t_all:.1f}s; {len(ALL_WOFF2_FILES)} outputs tracked, '
        f'subset = GB2312 {len(GB2312_HANZI)} hanzi + ASCII/Latin1/punct + rare place names.',
        flush=True,
    )
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as exc:  # make failures loud so build scripts / QA notice
        print(f'ERROR: {exc}', file=sys.stderr, flush=True)
        sys.exit(1)
