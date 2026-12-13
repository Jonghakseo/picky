"""Generate self-contained HTML. User strings only appear in escaped text nodes."""
import argparse
from html import escape
import json
from pathlib import Path

PAGE = '''<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>
body{font:17px/1.6 system-ui;color:#183450;background:#f4f7fa;margin:auto;padding:5vw;max-width:48rem}
main{background:white;padding:5%;border-radius:1rem}h1{font-size:1.5rem;overflow-wrap:anywhere}
select,input{font:inherit;border:1px solid #8395a7;border-radius:.4rem;padding:.4rem;max-width:45%}
label,li{display:flex;justify-content:space-between;align-items:center;gap:1em;padding:.6rem 0}
ol{padding:0}li span{flex:1;overflow-wrap:anywhere}meter{width:36%}output{font-weight:bold;color:#074d98}
</style><main>'''

SORT = '''const list=document.querySelector('ol'), sort=document.querySelector('select');
sort.onchange=()=>{
 const rows=Array.from(list.children);
 rows.sort((a,b)=>sort.value==='name' ? a.firstChild.textContent.localeCompare(b.firstChild.textContent,document.documentElement.lang) : b.dataset.sales-a.dataset.sales);
 list.replaceChildren(...rows);
};'''

CALCULATE = '''const inputs=Array.from(document.querySelectorAll('input')), result=document.querySelector('output');
function update(){
 const [price,quantity,cost,fixed]=inputs.map(i=>i.valueAsNumber);
 const margin=(price-cost)*quantity, profit=margin-fixed;
 result.textContent=inputs.every(i=>i.validity.valid)&&Number.isSafeInteger(margin)&&Number.isSafeInteger(profit) ? profit.toLocaleString(document.documentElement.lang) : result.dataset.invalid;
}
inputs.forEach(i=>i.oninput=update);'''


def integer(value):
    if type(value) is not int or not 0 <= value <= 2**53 - 1:
        raise ValueError('Use nonnegative whole numbers within JavaScript safe integer range')
    return value


def chart(data, lang):
    if not isinstance(data['rows'], list) or not data['rows']:
        raise ValueError('Provide at least one row' if lang == 'en' else '매출 데이터를 한 행 이상 입력하세요')
    rows = [(escape(str(r['name'])), integer(r['sales'])) for r in data['rows']]
    maximum = max(1, max(n for _, n in rows))
    total = sum(n for _, n in rows)
    bars = ''.join(f'<li data-sales="{n}"><span>{name}</span><meter max="{maximum}" value="{n}"></meter><b>{n:,}</b></li>'
                   for name, n in sorted(rows, key=lambda row: -row[1]))
    heading, sort, sales, name = (('Total sales', 'Sort by', 'Highest sales', 'Name') if lang == 'en'
                                  else ('매출 합계', '정렬', '매출 높은 순', '이름순'))
    return (f'<p>{heading} {total:,}</p><label>{sort}<select><option value="sales">{sales}</option>'
            f'<option value="name">{name}</option></select></label><ol>{bars}</ol>', SORT)


def calculator(data, lang):
    keys = ('price', 'quantity', 'unitCost', 'fixedCost')
    if lang == 'en':
        labels = ('Unit price', 'Quantity', 'Unit cost', 'Fixed cost')
        heading, invalid = 'Profit', 'Check your inputs'
    else:
        labels = ('단가', '수량', '단위당 비용', '고정비')
        heading, invalid = '이익', '입력값을 확인하세요'
    values = [integer(data[key]) for key in keys]
    price, quantity, cost, fixed = values
    margin = (price-cost)*quantity
    integer(abs(margin))
    profit = margin-fixed
    integer(abs(profit))
    controls = ''.join(f'<label>{label}<input type="number" required min="0" max="9007199254740991" step="1" value="{n}"></label>'
                       for label, n in zip(labels, values))
    formula = f'{heading} = ({labels[0]} − {labels[2]}) × {labels[1]} − {labels[3]}'
    return (f'{controls}<p>{formula}</p><p>{heading} <output data-invalid="{invalid}">{profit:,}</output></p>', CALCULATE)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', choices=['chart', 'calculator'])
    parser.add_argument('input', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    if args.output.suffix.lower() != '.html':
        parser.error('Choose a fresh .html file')
    try:
        data = json.loads(args.input.read_text(encoding='utf-8'))
        if not isinstance(data, dict) or data.get('lang', 'ko') not in ('ko', 'en'):
            parser.error('Expected an object with lang set to ko or en')
        lang = data.get('lang', 'ko')
        title = escape(str(data['title']))
        body, script = (chart if args.mode == 'chart' else calculator)(data, lang)
    except (KeyError, TypeError, ValueError) as error:
        parser.error(str(error))
    page = (f'<!doctype html><html lang="{lang}"><meta charset="utf-8"><title>{title}</title>'
            f'{PAGE}<h1>{title}</h1>{body}</main><script>{script}</script></html>')
    with args.output.open('x', encoding='utf-8') as out:
        out.write(page)
