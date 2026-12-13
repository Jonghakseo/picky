"""Substitute only literal text, never XML attributes, formulas or package paths."""
import argparse
from io import BytesIO
import json
from pathlib import Path
import re
from xml.dom import minidom
from zipfile import ZipFile, ZIP_DEFLATED

TOKEN = re.compile(r'\{\{([a-z][a-z0-9_]{0,63})\}\}')
PARTS = {'.docx': 'word/document.xml', '.xlsx': 'xl/workbook.xml', '.pptx': 'ppt/presentation.xml'}


def transform(data, suffix, replace):
    if suffix == '.md':
        return replace(data.decode('utf-8')).encode('utf-8')
    output = BytesIO()
    with ZipFile(BytesIO(data)) as source, ZipFile(output, 'w', compression=ZIP_DEFLATED) as dest:
        names = source.namelist()
        if PARTS[suffix] not in names or len(names) != len(set(names)) or sum(i.file_size for i in source.infolist()) > 100_000_000:
            raise ValueError('Invalid or oversized Office package')
        for name in names:
            lower = name.lower()
            if any(x in lower for x in ('vbaproject', 'embeddings/', 'comments', 'externallinks/', 'activex/')):
                raise ValueError(f'Remove active, linked or review content first: {name}')
            part = source.read(name)
            if lower.endswith(('.xml', '.rels')):
                if b'<!DOCTYPE' in part.upper().replace(b'\0', b''):
                    raise ValueError('DTD not supported')
                with minidom.parseString(part) as doc:
                    changed = False
                    for element in doc.getElementsByTagName('*'):
                        if element.localName in ('del', 'ins', 'delText', 'moveFrom', 'moveTo') or element.getAttribute('TargetMode') == 'External':
                            raise ValueError(f'Resolve revisions and external links first: {name}')
                        if name == 'docProps/core.xml':
                            if element.localName in ('creator', 'lastModifiedBy', 'title', 'subject', 'keywords', 'description'):
                                while element.firstChild:
                                    element.removeChild(element.firstChild)
                                changed = True
                        elif element.localName == 't' and name.startswith(('word/', 'xl/', 'ppt/')):
                            for node in element.childNodes:
                                if node.nodeType == node.TEXT_NODE:
                                    text = replace(node.data)
                                    if text != node.data:
                                        node.data = text
                                        changed = True
                    if changed:
                        part = doc.toxml(encoding='utf-8')
                        minidom.parseString(part).unlink()
            dest.writestr(name, part)
    return output.getvalue()


def render(template, values):
    seen = set()
    def fill(match):
        key = match[1]
        seen.add(key)
        if key not in values or not isinstance(values[key], str):
            raise ValueError(f'Missing string: {key}')
        return values[key]
    result = transform(template.read_bytes(), template.suffix, lambda text: TOKEN.sub(fill, text))
    if not seen or seen != set(values):
        raise ValueError('Supply exactly the template fields')
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('values', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    template = next(Path(__file__).parent.glob('template.*'))
    if args.output.suffix != template.suffix:
        parser.error('Keep the template file extension')
    result = render(template, json.loads(args.values.read_text(encoding='utf-8')))
    with args.output.open('xb') as out:
        out.write(result)
