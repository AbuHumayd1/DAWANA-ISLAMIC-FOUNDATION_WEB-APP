"""Bounded, text-only Word parsing for reviewed Kahoot imports."""
import base64
import io
import re
import zipfile

from docx import Document
from rest_framework.exceptions import ValidationError


def parse_word(encoded):
    if not isinstance(encoded, str) or len(encoded) > 2_796_204:
        raise ValidationError('Choose a DOCX smaller than 2 MB.')
    try:
        payload = base64.b64decode(encoded, validate=True)
        if len(payload) > 2 * 1024 * 1024:
            raise ValueError
        with zipfile.ZipFile(io.BytesIO(payload)) as package:
            members = package.infolist()
            if (len(members) > 250 or sum(m.file_size for m in members) > 12 * 1024 * 1024
                    or any(m.filename.startswith('word/media/') for m in members)):
                raise ValueError
        document = Document(io.BytesIO(payload))
        if document.tables or len(document.paragraphs) > 2500:
            raise ValueError
    except Exception as exc:
        raise ValidationError('Choose a readable, text-only DOCX without images or tables.') from exc
    rows, current, keys, in_key = [], None, {}, False

    def finish():
        if current:
            rows.append(current.copy())
    option_re = re.compile(r'^([A-Da-d])\s*[.)\-:]\s*(.+)$')
    answer_re = re.compile(r'^(?:correct\s+)?answer\s*[:\-]?\s*\(?([A-Da-d])\)?(?:\b|\s|$)', re.I)
    for paragraph in document.paragraphs:
        for line in paragraph.text.splitlines():
            line = line.strip()
            if re.fullmatch(r'(?:suggested\s+)?answer\s*key\s*:?', line, re.I):
                finish()
                current = None
                in_key = True
                continue
            if in_key:
                for n, letter in re.findall(r'(\d+)\s*[.)\-:]\s*([A-Da-d])\b', line):
                    index = ord(letter.upper()) - ord('A')
                    if n in keys and keys[n] != index:
                        raise ValidationError('Conflicting answer key entries; correct the Word file.')
                    keys[n] = index
                continue
            question = re.match(r'^(?:Q(?:uestion)?\s*)?(\d+)\s*[.)\-:]\s*(.+)$', line, re.I)
            option, answer = option_re.match(line), answer_re.match(line)
            if answer and current:
                current['correct'] = ord(answer.group(1).upper()) - ord('A')
            elif option and current:
                current['options'][ord(option.group(1).upper()) - ord('A')] = option.group(2).strip()
            elif question:
                finish()
                current = dict(number=question.group(1), prompt=question.group(2), options=['']*4, correct=-1)
    finish()
    if not 0 < len(rows) <= 200:
        raise ValidationError('Use 1–200 numbered questions with four lettered options and answer lines.')
    numbers = [row.pop('number') for row in rows]
    if len(set(numbers)) != len(numbers):
        raise ValidationError('Each question number must be unique.')
    for n, row in zip(numbers, rows):
        if n in keys:
            if row['correct'] not in (-1, keys[n]):
                raise ValidationError('Inline answer disagrees with the answer key.')
            row['correct'] = keys[n]
    return rows
