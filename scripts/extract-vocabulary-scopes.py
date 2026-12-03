"""Extract official scope rows without treating related forms as headwords.

Reproduce: python -m pip install --target .local/python PyMuPDF==1.26.7 pypdf==6.4.2
          python scripts/extract-vocabulary-scopes.py --audit
The two checked source PDFs must be downloaded to .local/sources first.
"""
from pathlib import Path
import argparse
import collections
import hashlib
import json
import re
import sys
import unicodedata

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / '.local/python'))
import fitz

SOURCES = {
    'cet-english-2016': {
        'title': '全国大学英语四、六级考试大纲（2016年修订版）',
        'authority': '教育部教育考试院', 'version': '2016',
        'url': 'https://cet.neea.cn/res/Home/1704/55b02330ac17274664f06d9d3db8249d.pdf',
        'landingUrl': 'https://cet.neea.cn/xhtml1/folder/16113/1588-1.htm',
        'sha256': '9166d3c03b7bc43abd9d9df91bd2ef8085b4419286f1e5ca100dea68f3cfd1f1',
        'declaredHeadwordCount': 5418, 'printedPages': [16, 144], 'pdfPages': [21, 149],
    },
    'hvet-english-2021': {
        'title': '高等职业教育专科英语课程标准（2021年版）',
        'authority': '中华人民共和国教育部', 'version': '2021',
        'url': 'https://www.moe.gov.cn/srcsite/A07/moe_737/s3876_qt/202104/W020210409562365459062.pdf',
        'landingUrl': 'https://www.moe.gov.cn/srcsite/A07/moe_737/s3876_qt/202104/t20210409_525482.html',
        'sha256': '727f1530c98a6076fa90122e7d4074651d0ecc1a1ce8cebe6bc21cc7a15d525d',
        'declaredHeadwordCount': 3000, 'printedPages': [21, 59], 'pdfPages': [23, 61],
    },
}


def clean(text):
    # These two codes are font encodings in the CET PDF, verified against rendering.
    text = text.replace('Ｇ', '-').replace('\U001001b3', "'")
    return re.sub(r'\s+', ' ', unicodedata.normalize('NFKC', text)).strip()


def forms(text):
    """Expand printed optional letters and slash alternatives, not derivations."""
    text = clean(text)
    # CET printed p15 / PDF p20 explicitly spells connection/connexion. The
    # related-column shorthand on printed p41 / PDF p46 is connection/-xion:
    # here -xion replaces -ction, not an equal-length ending. Do not guess a
    # generic suffix rule from this verified, source-specific exception.
    if text == 'connection/-xion':
        return ['connection', 'connexion']
    # On printed p97 / PDF p102 the related entry beside owe visibly has an
    # interword space. The PDF text stream encodes no space character there.
    if text == 'owingto':
        return ['owing to']
    # Printed p24 / PDF p29 visibly separates baby boomer in the related
    # column, although the PDF text stream joins it as babyboomer.
    if text == 'babyboomer':
        return ['baby boomer']
    alternatives = text.split('/')
    expanded = []
    for alternative in alternatives:
        alternative = alternative.strip()
        if alternative.startswith('-') and expanded:
            suffix = alternative[1:]
            alternative = expanded[0][:-len(suffix)] + suffix
        # The source's parenthetical phrase is not optional spelling letters.
        if "(d'état)" in alternative:
            options = [alternative.replace("(d'état)", ''), alternative.replace("(d'état)", " d'état")]
        else:
            options = [alternative]
            while any('(' in option for option in options):
                next_options = []
                for option in options:
                    match = re.search(r'\(([^()]*)\)', option)
                    if not match:
                        next_options.append(option)
                    else:
                        next_options += [option[:match.start()] + option[match.end():], option[:match.start()] + match[1] + option[match.end():]]
                if next_options == options:
                    break
                options = next_options
        expanded.extend(options)
    return list(dict.fromkeys(x.strip() for x in expanded if x.strip()))


def entry(source, sequence, raw, grade, page, pdf_page, homograph=None, related=None):
    normalized = clean(raw).lstrip('★*').strip()
    inflections = re.fullmatch(r'be\s*\((am,\s*is,\s*are)\)', normalized)
    if inflections:
        normalized = 'be'
        related = [{'raw': word, 'headword': word, 'variants': [], 'relationship': 'inflection'} for word in ['am', 'is', 'are']]
    candidates = forms(normalized)
    row = {
        'id': f'{source}:{sequence:05d}', 'raw': raw, 'headword': candidates[0],
        'page': page, 'pdfPage': pdf_page, 'grade': grade,
        'variants': candidates[1:], 'homograph': homograph, 'related': related or [],
    }
    if normalized in ('Celsius/-cius', 'sober/-re'):
        row['editorialCorrection'] = {'status': 'needs-review', 'sourceForm': normalized, 'issue': 'The printed suffix alternative produces a questionable spelling. Preserve the source form and require editorial review; do not silently correct it.'}
    return row


def cet_rows(document):
    entries = []
    for pi in range(20, 149):
        page = document[pi]
        # Correct each font's baseline before joining split parentheses/slashes.
        rows = {}
        superscripts = []
        for block in page.get_text('rawdict')['blocks']:
            for line in block.get('lines', []):
                for span in line['spans']:
                    if not (70 < span['bbox'][1] < 680):
                        continue
                    if 5 < span['size'] < 6 and span['font'] == 'E-B4':
                        superscripts.extend(span['chars'])
                        continue
                    if not (9 < span['size'] < 10):
                        continue
                    baseline = span['origin'][1] + (1.552 if span['font'] == 'E-B6' else 0)
                    key = next((key for key in rows if abs(key - baseline) < 1.0), baseline)
                    rows.setdefault(key, []).extend(span['chars'])
        for baseline, chars in sorted(rows.items()):
            chars.sort(key=lambda ch: ch['origin'][0])
            # Headword and related columns have wide gaps. A star has its own
            # column; its gap is excluded before splitting words into columns.
            marker = any(ch['c'] == '★' and ch['origin'][0] < 85 for ch in chars)
            chars = [ch for ch in chars if ch['c'] != '★']
            if not chars or not 79 < chars[0]['origin'][0] < 86:
                continue
            if not any(re.search('[A-Za-z]', ch['c']) for ch in chars):
                continue  # The last page has a separate printed total row.
            chunks, current = [], []
            for ch in chars:
                if current and ch['origin'][0] - current[-1]['origin'][0] > 10.5:
                    chunks.append(current)
                    current = []
                current.append(ch)
            if current:
                chunks.append(current)
            # A few short headword/related pairs are joined into one text span
            # with an actual space (esthetic/aesthetic esthetics/aesthetics).
            # Visible multiword headwords below carry no encoded space instead.
            raw_chunks = [part for chunk in chunks for part in ''.join(ch['c'] for ch in chunk).strip().split()]
            raw = raw_chunks[0]
            # These visible word spaces have no space character in the PDF text.
            raw = {'accordingto': 'according to', 'babyboom': 'baby boom', 'oughtto': 'ought to'}.get(raw, raw)
            numbered = [ch for ch in superscripts if abs(ch['origin'][1] - (baseline - 4.596)) < 0.7 and ch['origin'][0] < chunks[0][-1]['origin'][0] + 15]
            homograph = int(clean(''.join(ch['c'] for ch in numbered))) if numbered else None
            related = []
            for related_raw in raw_chunks[1:]:
                candidates = forms(related_raw)
                related_row = {'raw': related_raw, 'headword': candidates[0], 'variants': candidates[1:]}
                if clean(related_raw) == 'instal(l)ation':
                    # Printed p77 / PDF p82 really includes the optional (l).
                    # Preserve the literal expansion; this is a source-spelling
                    # review, not evidence for silently correcting the source.
                    related_row['editorialCorrection'] = {'status': 'needs-review', 'sourceForm': 'instal(l)ation', 'issue': 'The printed optional-l notation expands to instalation and installation. Preserve the raw notation and both forms; validity of the l-less spelling requires editorial review.', 'evidence': {'page': 77, 'pdfPage': 82}}
                if clean(raw) == 'coup' and clean(related_raw) == "(d'état)":
                    # Printed p44 / PDF p49 is one main line: coup (d'état).
                    # Keep the physical fragment, but do not teach it as an
                    # independent lemma or make the whole phrase a main variant.
                    related_row.update({'relationship': 'parenthetical-complement', 'composedHeadword': "coup d'état", 'includeAsStandalone': False, 'compositionEvidence': {'page': 44, 'pdfPage': 49, 'visibleText': '★coup (d’état)', 'basis': 'The parenthesized completion follows coup on the same main headword line.'}})
                related.append(related_row)
            item = entry('cet-english-2016', len(entries) + 1, ('★' if marker else '') + raw, 'cet6' if marker else 'cet4', pi - 4, pi + 1, homograph, related)
            if homograph:
                item['raw'] += str(homograph)
            entries.append(item)
    return entries


def hvet_rows(document):
    entries, headings = [], set()
    for pi in range(22, len(document)):
        tables = sorted(document[pi].find_tables().tables, key=lambda table: table.bbox[0])
        if len(tables) != 3:
            raise ValueError(f'HVET PDF page {pi + 1}: expected three vocabulary tables, found {len(tables)}')
        for table in tables:
            for cells in table.extract():
                if len(cells) != 2:
                    raise ValueError(f'Unexpected table row: {cells}')
                marker, word = (clean(x or '') for x in cells)
                if not word:
                    continue
                if re.fullmatch('[A-Z]', word) and not (word == 'I' and word in headings):
                    headings.add(word)
                    continue
                if marker not in ('', '*', '**'):
                    raise ValueError(f'Unexpected HVET marker {marker!r}')
                grade = {'': 'entry', '*': 'foundation', '**': 'extension'}[marker]
                entries.append(entry('hvet-english-2021', len(entries) + 1, marker + word, grade, pi - 1, pi + 1))
    return entries


def counts(entries):
    return {
        'headwordRows': len(entries),
        'distinctHeadwords': len({item['headword'].casefold() for item in entries}),
        'variantForms': sum(len(item['variants']) for item in entries),
        'relatedRows': sum(len(item['related']) for item in entries),
        'byGrade': dict(collections.Counter(item['grade'] for item in entries)),
    }


def canonical_hash(value):
    # Scope schema keys are ASCII, all numbers are integers. This encoding is
    # byte-identical to the JS compiler's recursive key-sorted JSON encoding.
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')).hexdigest()


def scope_hash(scope):
    # Confirmation binds the scope hash itself, so the compiler excludes this
    # one top-level field. Everything else, including status and order, is bound.
    return canonical_hash({key: value for key, value in scope.items() if key != 'confirmation'})


def audit_cet(path, entries):
    """Independent parser: count body-column text matrices in the PDF stream."""
    import pypdf
    document = pypdf.PdfReader(path)
    observed = collections.Counter(item['pdfPage'] for item in entries)
    observed_stars = collections.Counter(item['pdfPage'] for item in entries if item['grade'] == 'cet6')
    pages = []
    for pi in range(20, 149):
        baselines, stars = [], 0

        def visit(text, cm, tm, font, size):
            nonlocal stars
            if not 9 < size < 10:
                return
            x = cm[4] + tm[4]
            y = cm[5] + tm[5]
            if '★' in text and x < 80:
                stars += text.count('★')
            if font and 'E-B4' in font.get('/BaseFont', '') and 79 < x < 86 and re.search('[A-Za-z]', text):
                if not any(abs(y - existing) < 1 for existing in baselines):
                    baselines.append(y)

        document.pages[pi].extract_text(visitor_text=visit)
        pages.append({'pdfPage': pi + 1, 'page': pi - 4, 'pymupdfHeadwordRows': observed[pi + 1], 'pypdfHeadwordRows': len(baselines), 'pymupdfStarredRows': observed_stars[pi + 1], 'pypdfStarredRows': stars, 'agree': observed[pi + 1] == len(baselines) and observed_stars[pi + 1] == stars})
    if not all(page['agree'] for page in pages):
        raise ValueError('Independent per-page count audit disagrees: ' + repr([page for page in pages if not page['agree']]))
    return {'id': 'cet-english-2016-count-audit', 'sourceId': 'cet-english-2016', 'type': 'extraction-audit', 'engine': 'pypdf', 'engineVersion': pypdf.__version__, 'method': 'Count distinct headword-column text baselines from independently parsed PDF text matrices; no declared-count padding.', 'headwordRows': sum(page['pypdfHeadwordRows'] for page in pages), 'starredRows': sum(page['pypdfStarredRows'] for page in pages), 'allPagesAgree': True, 'inferences': [{'status': 'unconfirmed-by-source-authority', 'observation': 'The declared 5418 equals 129 pages * 42 rows. The observed 5377 equals 128 * 42 + 1, because the last vocabulary page contains only zoom. The difference is 41. This arithmetic pattern is not a confirmed official erratum or an explanation of the authorial counting rules.'}], 'pages': pages}


def audit_hvet(path, entries):
    """Independently reconstruct words/grade markers from PDF text matrices.

    Primary extraction uses MuPDF's ruled-table cell detector. This audit uses
    pypdf's independent content-stream parser and three text-column bands;
    it never consumes MuPDF cells, table boundaries, or its extracted words.
    """
    import pypdf
    document = pypdf.PdfReader(path)
    pages, headings, observed_grades = [], set(), collections.Counter()
    for pi in range(22, len(document.pages)):
        columns = [[], [], []]

        def visit(text, cm, tm, font, size):
            value = text.strip()
            # This PDF scales its text matrix by 10.5 and uses font size 1.
            x, y = cm[4] + tm[4], cm[5] + tm[5]
            if not value or abs(tm[0] - 10.5) >= 0.1 or not (70 < y < 780 and 89 < x < 507):
                return
            column = 0 if x < 220 else 1 if x < 365 else 2
            columns[column].append({'text': value, 'x': x, 'y': y})

        document.pages[pi].extract_text(visitor_text=visit)
        independent = []
        for chunks in columns:
            markers = [chunk for chunk in chunks if re.fullmatch(r'\*{1,2}', chunk['text'])]
            words = [chunk for chunk in chunks if chunk not in markers]
            # Two-line words have about 12pt leading; adjacent table rows are
            # about 26pt apart. Rebuild from coordinates rather than PDF tables.
            grouped = []
            for chunk in sorted(words, key=lambda item: (-item['y'], item['x'])):
                if grouped and grouped[-1][-1]['y'] - chunk['y'] < 14:
                    grouped[-1].append(chunk)
                else:
                    grouped.append([chunk])
            for group in grouped:
                word = clean(' '.join(chunk['text'] for chunk in group))
                if re.fullmatch('[A-Z]', word) and not (word == 'I' and word in headings):
                    headings.add(word)
                    continue
                center = (max(chunk['y'] for chunk in group) + min(chunk['y'] for chunk in group)) / 2
                found = [marker['text'] for marker in markers if abs(marker['y'] - center) < 8]
                if len(found) > 1:
                    raise ValueError(f'HVET independent audit page {pi + 1}: ambiguous grade marker for {word!r}')
                marker = found[0] if found else ''
                grade = {'': 'entry', '*': 'foundation', '**': 'extension'}[marker]
                independent.append({'raw': marker + word, 'grade': grade})
                observed_grades[grade] += 1
        primary = [item for item in entries if item['pdfPage'] == pi + 1]
        # Disregard extraction-only whitespace, not letters, punctuation,
        # printed alternatives, grade markers, or record order.
        signatures = lambda rows: [{'raw': re.sub(r'\s+', '', clean(item['raw'])), 'grade': item['grade']} for item in rows]
        primary_signature, audit_signature = signatures(primary), signatures(independent)
        agree = primary_signature == audit_signature
        page = {'pdfPage': pi + 1, 'page': pi - 1, 'pymupdfHeadwordRows': len(primary), 'pypdfHeadwordRows': len(independent), 'pymupdfRowsSha256': canonical_hash(primary_signature), 'pypdfRowsSha256': canonical_hash(audit_signature), 'byGrade': dict(collections.Counter(item['grade'] for item in independent)), 'agree': agree}
        if not agree:
            page['firstDifferences'] = [{'index': i + 1, 'primary': a, 'independent': b} for i, (a, b) in enumerate(zip(primary_signature, audit_signature)) if a != b][:5]
        pages.append(page)
    if not all(page['agree'] for page in pages):
        raise ValueError('HVET independent audit disagrees: ' + repr([page for page in pages if not page['agree']]))
    return {'id': 'hvet-english-2021-count-audit', 'sourceId': 'hvet-english-2021', 'type': 'extraction-audit', 'engine': 'pypdf', 'engineVersion': pypdf.__version__, 'method': 'Independently reconstruct three text-column bands and multiline rows from PDF content-stream text matrices; compare every raw row, grade marker and ordering with MuPDF ruled-table extraction, ignoring whitespace only.', 'headwordRows': sum(page['pypdfHeadwordRows'] for page in pages), 'byGrade': dict(observed_grades), 'allPagesAgree': True, 'pages': pages}


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    # Source metadata hashes the audit file's exact bytes. Avoid Windows text
    # newline translation, so worktree, Git archive and Linux share the binding.
    path.write_bytes((json.dumps(data, ensure_ascii=False, indent=2) + '\n').encode('utf-8'))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', choices=list(SOURCES) + ['all'], default='all')
    parser.add_argument('--audit', action='store_true', help='Independently audit each source with pypdf 6.4.2 and bind the current scope hashes')
    args = parser.parse_args()
    for source_id, spec in SOURCES.items():
        if args.source not in (source_id, 'all'):
            continue
        path = ROOT / '.local/sources' / (source_id + '.pdf')
        checksum = hashlib.sha256(path.read_bytes()).hexdigest()
        if checksum != spec['sha256']:
            raise ValueError(f'{source_id}: source checksum changed; review before extracting')
        with fitz.open(path) as document:
            entries = cet_rows(document) if source_id.startswith('cet') else hvet_rows(document)
            metadata = {'id': source_id, **spec, 'retrievedAt': '2026-12-03', 'localPath': '.local/sources/' + path.name, 'pdfPageCount': len(document), 'extraction': {'script': 'scripts/extract-vocabulary-scopes.py', 'engine': 'PyMuPDF', 'engineVersion': fitz.VersionBind}, 'counts': counts(entries)}
        discrepancy = len(entries) - spec['declaredHeadwordCount']
        metadata['countDiscrepancy'] = discrepancy
        metadata['status'] = 'extracted-count-review' if discrepancy else 'extracted'
        metadata['countBasis'] = 'Visible headword rows; slash alternatives and optional spellings remain variants in the same row; homographs remain separate; related-column forms are excluded.'
        metadata['scopeLimitations'] = ['The source declares 5418 entries; 5377 visible headword rows were extracted. The 41-entry difference is unresolved and must not be filled with inferred words.', 'This is a spelling-level inventory. Dictionary meanings and homograph senses need separate review.'] if source_id.startswith('cet') else ['The 2021 curriculum appendix is a complete baseline inventory, not confirmation of Guangdong 2027 examination requirements.']
        metadata['reviewedPdfPages'] = [21, 63, 70, 94, 114, 149] if source_id.startswith('cet') else [23, 24, 40, 61]
        if source_id.startswith('cet'):
            metadata['normalizationEvidence'] = [
                {'raw': 'connection/Ｇxion', 'normalizedForms': ['connection', 'connexion'], 'page': 41, 'pdfPage': 46, 'evidencePage': 15, 'evidencePdfPage': 20, 'basis': 'The source instructions explicitly spell connection/connexion; equal-length suffix replacement would incorrectly construct connecxion.'},
                {'raw': 'owingto', 'normalizedForms': ['owing to'], 'page': 97, 'pdfPage': 102, 'basis': 'The rendered related-column entry beside owe visibly separates owing and to, despite the missing PDF text-stream space.'},
                {'raw': 'instal(l)ation', 'page': 77, 'pdfPage': 82, 'basis': 'The optional-l notation is visibly printed in the source. Its expanded spellings remain unchanged and are flagged for editorial review.'},
                {'raw': 'babyboomer', 'normalizedForms': ['baby boomer'], 'page': 24, 'pdfPage': 29, 'basis': 'The rendered related-column entry visibly separates baby and boomer; raw text-stream spelling remains preserved.'},
                {'raw': '(d􀆳état)', 'parentHeadword': 'coup', 'composedHeadword': "coup d'état", 'includeAsStandalone': False, 'page': 44, 'pdfPage': 49, 'basis': 'The source main line is coup (d’état). Preserve the physical related fragment while classifying it as a parenthetical complement, not an independent lemma or a main-scope variant.'},
            ]
        scopes = [('cet4-2016', 'cet4', [x for x in entries if x['grade'] == 'cet4']), ('cet6-increment-2016', 'cet6', [x for x in entries if x['grade'] == 'cet6']), ('cet6-full-2016', 'cet6', entries)] if source_id.startswith('cet') else [('hvet-english-2021', 'gd-upgrade', entries)]
        scope_hashes = {}
        for scope_id, book_id, rows in scopes:
            scope = {'id': scope_id, 'sourceId': source_id, 'bookId': book_id, 'status': metadata['status'], 'entries': rows, 'counts': counts(rows)}
            write_json(ROOT / 'content/scopes' / (scope_id + '.json'), scope)
            scope_hashes[scope_id] = scope_hash(scope)
        # Write the exact scoped data first, then bind an independent audit to
        # its hash and the original PDF. Finally bind the audit bytes in source.
        audit_path = ROOT / 'content/sources' / (source_id + '.audit.json')
        if args.audit:
            audit = audit_cet(path, entries) if source_id.startswith('cet') else audit_hvet(path, entries)
            audit['sourceSha256'] = checksum
            audit['scopeHashes'] = scope_hashes
            write_json(audit_path, audit)
        if audit_path.exists():
            audit = json.loads(audit_path.read_text(encoding='utf-8'))
            if audit.get('sourceSha256') == checksum and audit.get('scopeHashes') == scope_hashes:
                metadata['independentAudit'] = {'path': audit_path.relative_to(ROOT).as_posix(), 'sha256': hashlib.sha256(audit_path.read_bytes()).hexdigest()}
        write_json(ROOT / 'content/sources' / (source_id + '.json'), metadata)
        print(json.dumps({'sourceId': source_id, 'sourceDeclared': spec['declaredHeadwordCount'], **counts(entries), 'discrepancy': discrepancy}, ensure_ascii=False))
    if args.source == 'all':
        write_json(ROOT / 'content/scopes/gd-upgrade-public-english-2027.json', {
            'id': 'gd-upgrade-public-english-2027', 'sourceId': 'hvet-english-2021',
            'bookId': 'gd-upgrade', 'status': 'pending', 'referenceScopeId': 'hvet-english-2021',
            'provisional': True, 'examYear': 2027, 'entries': [], 'counts': counts([]),
            'confirmationRequired': 'Obtain the official Guangdong 2027 public English subject requirements before confirming the examination scope.',
            'noticeUrl': 'https://eea.gd.gov.cn/ptgk/content/post_4986276.html',
            'note': 'The 2027 admissions notice does not enumerate the public English vocabulary list. The 2021 curriculum appendix is retained as a provisional study baseline only.'
        })


if __name__ == '__main__':
    main()
