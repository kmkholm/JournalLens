# Builds data/scopus-sources.tsv + data/scopus-meta.json from Elsevier's official Scopus source title list.
# Usage: python tools/build_db.py ext_list_<Mon>_<Year>.xlsx data
import sys, json, re, io
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from xl import Book
src, out = sys.argv[1], sys.argv[2]
b = Book(src)
main = [n for n, _ in b.sheets if n.startswith('Scopus Sources')][0]
disc = [n for n, _ in b.sheets if n.startswith('Discontinued')][0]
asjc = [n for n, _ in b.sheets if n.startswith('ASJC')][0]
clean = lambda s: re.sub(r'\s+', ' ', str(s or '')).replace('\t', ' ').strip()
issn = lambda s: (lambda d: d if len(d) == 8 else '')(re.sub(r'[^0-9X]', '', str(s or '').upper()))

# discontinuation year per source id (quality-related removals)
disc_year = {}
rows = b.rows(disc); head = None
for r in rows:
    if r and clean(r[0]) == 'Sourcerecord ID': head = r; continue
    if head and r and clean(r[0]).isdigit():
        disc_year[clean(r[0])] = clean(r[6]) if len(r) > 6 else ''

it = b.rows(main); h = [clean(x) for x in next(it)]
col = lambda name: next(i for i, x in enumerate(h) if x.lower().startswith(name.lower()))
C = dict(id=col('Sourcerecord ID'), title=col('Source Title'), issn=col('ISSN'), eissn=col('EISSN'), act=col('Active or Inactive'),
         cov=col('Coverage'), disc=col('Titles Discontinued'), oa=col('Open Access'), typ=col('Source Type'), pub=col('Publisher'), asjc=col('All Science Journal'))
TYPES = {'journal': 'j', 'book series': 'k', 'conference proceeding': 'p', 'trade journal': 'd'}
lines = []; n = 0; seen = set()
for r in it:
    g = lambda k: clean(r[C[k]]) if len(r) > C[k] else ''
    sid = g('id')
    if not sid.isdigit() or sid in seen: continue
    seen.add(sid)
    i1, i2 = issn(g('issn')), issn(g('eissn'))
    years = [int(y) for y in re.findall(r'\b(1[89]\d\d|20\d\d)\b', g('cov'))]
    flags = ('A' if g('act').lower() == 'active' else 'I') + ('D' if (g('disc') or sid in disc_year) else '') + ('O' if g('oa') else '')
    lines.append('\t'.join([sid, i1, i2, flags, str(min(years)) if years else '', str(max(years)) if years else '', disc_year.get(sid, ''),
                            TYPES.get(g('typ').lower(), ''), g('title'), g('pub'), g('asjc').replace('; ', ',').replace(';', ',').strip(', ')]))
    n += 1
codes = {}
for r in b.rows(asjc):
    if r and re.fullmatch(r'\d{4}', clean(r[0])) and len(r) > 1 and clean(r[1]): codes[clean(r[0])] = clean(r[1])
label = re.search(r'Scopus Sources (.+)$', main).group(1).replace('.', '').strip()
io.open(out + '/scopus-sources.tsv', 'w', encoding='utf-8', newline='\n').write('\n'.join(lines) + '\n')
json.dump({'label': label, 'file': src.replace('\\', '/').split('/')[-1], 'sources': n, 'subjects': codes}, io.open(out + '/scopus-meta.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
act = sum(1 for l in lines if l.split('\t')[3].startswith('A')); d = sum(1 for l in lines if 'D' in l.split('\t')[3])
print('sources', n, 'active', act, 'discontinued', d, 'with issn', sum(1 for l in lines if l.split('\t')[1] or l.split('\t')[2]), 'asjc names', len(codes), 'label', label)
