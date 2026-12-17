import pathlib
import re
from urllib.parse import unquote

import pymysql
from opencc import OpenCC

cc = OpenCC('t2s')
url = [l.split('=', 1)[1].strip().strip('"')
       for l in (pathlib.Path(__file__).resolve().parent.parent / '.env').read_text(encoding='utf-8').splitlines()
       if l.startswith('DATABASE_URL')][0]
m = re.match(r'mysql://([^:]+):([^@]*)@([^:/]+):(\d+)/([^?]+)', url)
conn = pymysql.connect(host=m.group(3), port=int(m.group(4)), user=m.group(1),
                       password=unquote(m.group(2)), database=m.group(5), charset='utf8mb4')
cur = conn.cursor()

for table, cols in [
    ('poet_relations', ['source', 'target']),
    ('poet_bios', ['name']),
    ('poem_imagery', ['imagery_char']),
    ('quiz_records', ['question']),
]:
    for col in cols:
        cur.execute(f'SELECT DISTINCT {col} FROM {table}')
        vals = [r[0] for r in cur.fetchall() if r[0]]
        bad = [v for v in vals if cc.convert(v) != v]
        print(table, col, 'total', len(vals), 'traditional', len(bad), bad[:3])
conn.close()
