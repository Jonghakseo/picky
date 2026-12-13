"""Exercise installed personal skills and the interaction handlers shipped in offline HTML."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from importlib.util import find_spec

SKILLS = Path(__file__).resolve().parents[2] / 'pi-skills'
CREATOR = SKILLS / 'picky-template-creator/scripts/main.py'
VISUALIZE = SKILLS / 'picky-visualize/scripts/main.py'


class LocalSkills(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.agent = self.root / 'custom agent'

    def invoke(self, *args, fail=False):
        result = subprocess.run([sys.executable, '-I', '-B', *args], cwd=self.root, text=True,
                                capture_output=True, env=dict(os.environ, PI_CODING_AGENT_DIR=str(self.agent)))
        self.assertEqual(result.returncode == 0, not fail, result.stderr)
        return result.stderr if fail else result.stdout

    def spec(self, data):
        path = self.root / 'input.json'
        path.write_text(json.dumps(data))
        return path

    def reuse(self, source):
        original = source.read_bytes()
        review = self.root / ('review' + source.suffix)
        name = 'weekly-' + source.suffix[1:]
        skill = self.agent / 'skills' / name
        result = json.loads(self.invoke(CREATOR, 'prepare', source, self.spec({'team': 'EXAMPLE'}), review))
        save = [CREATOR, 'install', review, name, '--reviewed-sha256']
        self.invoke(*save, 'invalid', fail=True)
        self.assertFalse(skill.exists())
        self.invoke(*save, result['sha256'])
        self.assertIn('team', (skill / 'SKILL.md').read_text())
        self.invoke(*save, result['sha256'], fail=True)
        self.assertEqual(original, source.read_bytes())
        source.unlink()
        review.unlink()
        output = self.root / ('final' + source.suffix)
        command = [skill / 'render.py', self.spec({'team': 'A&B <팀>'}), output]
        self.invoke(*command)
        self.invoke(*command, fail=True)
        return output

    def test_rejects_revision_history_and_external_links_before_review(self):
        from zipfile import ZipFile
        path = self.root / 'private.docx'
        review = self.root / 'review.docx'
        for extra in ['<del>SECRET</del>', '<Relationship TargetMode="External"/>']:
            with ZipFile(path, 'w') as package:
                package.writestr('word/document.xml', f'<body><t>EXAMPLE</t>{extra}</body>')
            self.invoke(CREATOR, 'prepare', path, self.spec({'team': 'EXAMPLE'}), review, fail=True)
            self.assertFalse(review.exists())

    def test_markdown(self):
        path = self.root / 'weekly.md'
        path.write_text('# EXAMPLE\n\n**fixed**')
        self.assertEqual(self.reuse(path).read_text(), '# A&B <팀>\n\n**fixed**')

    @unittest.skipUnless(all(find_spec(m) for m in ('docx', 'pptx', 'openpyxl')), 'Office readers required')
    def test_office_reopens_with_styles_and_formulas(self):
        from docx import Document
        from openpyxl import Workbook, load_workbook
        from pptx import Presentation
        path = self.root / 'input.docx'
        doc = Document()
        doc.add_heading('EXAMPLE', 1)
        doc.core_properties.author = 'PRIVATE'
        doc.save(path)
        doc = Document(self.reuse(path))
        self.assertNotEqual(doc.core_properties.author, 'PRIVATE')
        self.assertEqual((doc.paragraphs[0].text, doc.paragraphs[0].style.name), ('A&B <팀>', 'Heading 1'))
        path = path.with_suffix('.xlsx')
        book = Workbook()
        book.active['A1'] = 'EXAMPLE'
        book.active['A2'] = '=1+1'
        book.save(path)
        sheet = load_workbook(self.reuse(path)).active
        self.assertEqual((sheet['A1'].value, sheet['A2'].value), ('A&B <팀>', '=1+1'))
        path = path.with_suffix('.pptx')
        deck = Presentation()
        deck.slides.add_slide(deck.slide_layouts[0]).shapes.title.text = 'EXAMPLE'
        deck.save(path)
        self.assertEqual(Presentation(self.reuse(path)).slides[0].shapes.title.text, 'A&B <팀>')

    def html(self, mode, data, setup, actions):
        path = self.root / 'report.html'
        self.invoke(VISUALIZE, mode, self.spec(data), path)
        page = path.read_text()
        self.assertEqual(page.count('<script>'), 1)
        script = page.split('<script>')[1].split('</script>')[0]
        subprocess.run(['node', '-e', setup + '\n' + script + '\n' + actions], check=True)
        return page

    def test_sort_and_escape(self):
        page = self.html('chart', {'title': '</script><script>alert(1)', 'rows': [
            {'name': 'A<img>', 'sales': 1}, {'name': 'B', 'sales': 9}]}, '''
const items={children:['B','A'].map((textContent,i)=>({firstChild:{textContent},dataset:{sales:i?1:9}})),
 replaceChildren(...rows){this.children=rows}}, select={};
const document={documentElement:{lang:'ko'},querySelector:q=>q==='ol'?items:select};''', '''
for(const value of ['name','sales']){select.value=value;select.onchange();
 if(items.children[0].firstChild.textContent!==(value==='name'?'A':'B')) throw Error(value)}''')
        self.assertIn('매출 합계 10', page)
        self.assertIn('A&lt;img&gt;', page)
        self.assertLess(page.index('data-sales="9"'), page.index('data-sales="1"'))

    def test_english_numeric_names_and_empty_chart(self):
        data = dict(lang='en', title='Sales & returns', rows=[])
        error = self.invoke(VISUALIZE, 'chart', self.spec(data), 'report.html', fail=True)
        self.assertIn('at least one row', error)
        self.assertNotIn('Traceback', error)
        data['rows'].append(dict(name=2024, sales=1200))
        self.invoke(VISUALIZE, 'chart', self.spec(data), 'report.html')
        page = (self.root / 'report.html').read_text()
        for text in ['<html lang="en">', '<title>Sales &amp; returns</title>', '<span>2024</span>',
                     'Total sales 1,200', 'Sort by', 'Highest sales', 'Name']:
            self.assertIn(text, page)

    def test_profit(self):
        page = self.html('calculator', dict(lang='en', title='Test', price=5, quantity=20, unitCost=3, fixedCost=10), '''
const values=[5,20,3,10].map(valueAsNumber=>({valueAsNumber,validity:{valid:true}})), out={};
const document={documentElement:{lang:'en'},querySelectorAll:()=>values,querySelector:()=>out};''', '''
values[0].valueAsNumber=2;values[0].oninput();if(out.textContent!=='-30')throw Error(out.textContent);
values[1].valueAsNumber=7;values[1].oninput();if(out.textContent!=='-17')throw Error(out.textContent);''')
        self.assertIn('Profit = (Unit price − Unit cost) × Quantity − Fixed cost', page)
        self.assertIn('<output data-invalid="Check your inputs">30</output>', page)


if __name__ == '__main__':
    unittest.main()
