# Minimal stdlib reader for .xlsx sheets (shared strings + inline values); no third-party code.
import zipfile, re, sys
from xml.etree import ElementTree as ET
NS = {'m': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', 'r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'}
def col_idx(ref):
    n = 0
    for ch in ref:
        if ch.isalpha(): n = n * 26 + (ord(ch.upper()) - 64)
        else: break
    return n - 1
class Book:
    def __init__(self, path):
        self.z = zipfile.ZipFile(path)
        self.ss = []
        if 'xl/sharedStrings.xml' in self.z.namelist():
            for ev, el in ET.iterparse(self.z.open('xl/sharedStrings.xml')):
                if el.tag == '{%s}si' % NS['m']:
                    self.ss.append(''.join(t.text or '' for t in el.iter('{%s}t' % NS['m']))); el.clear()
        wb = ET.parse(self.z.open('xl/workbook.xml')).getroot()
        rels = ET.parse(self.z.open('xl/_rels/workbook.xml.rels')).getroot()
        rmap = {r.get('Id'): r.get('Target') for r in rels}
        self.sheets = [(s.get('name'), 'xl/' + rmap[s.get('{%s}id' % NS['r'])].lstrip('/').replace('xl/', '')) for s in wb.find('m:sheets', NS)]
    def rows(self, name):
        path = dict(self.sheets)[name]
        M = '{%s}' % NS['m']
        for ev, el in ET.iterparse(self.z.open(path)):
            if el.tag == M + 'row':
                out = []
                for c in el:
                    i = col_idx(c.get('r') or '')
                    while len(out) <= i: out.append('')
                    t = c.get('t'); v = c.find(M + 'v')
                    if t == 's' and v is not None: val = self.ss[int(v.text)]
                    elif t == 'inlineStr': val = ''.join(x.text or '' for x in c.iter(M + 't'))
                    else: val = v.text if v is not None else ''
                    out[i] = val
                yield out
                el.clear()
if __name__ == '__main__':
    b = Book(sys.argv[1])
    for name, p in b.sheets:
        n = 0; head = []
        for r in b.rows(name):
            if n < 3: head.append(r[:60])
            n += 1
        print('\n### sheet', repr(name), 'rows', n)
        for h in head: print('  ', [str(x)[:38] for x in h])
