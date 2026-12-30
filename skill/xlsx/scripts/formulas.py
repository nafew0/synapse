"""Check a workbook's formulas with Python alone, before LibreOffice is started.

LibreOffice takes seconds to start; reading the formulas takes a fraction of one. `inspect` finds
the mistakes that need no recalculation: a total looked for in the wrong cell, a sheet that does
not exist, text inside a sum, a formula that includes itself. It works out only sums and plain
arithmetic, and says nothing about a formula it cannot work out: LibreOffice decides those.
"""

import json
import math
import re
from collections import namedtuple

from openpyxl.formula import Tokenizer
from openpyxl.formula.tokenizer import Token
from openpyxl.utils import get_column_letter, range_boundaries

NEVER = {"XLOOKUP", "XMATCH", "SORT", "SORTBY", "FILTER", "UNIQUE", "SEQUENCE"}
NEEDS_PREFIX = {"TEXTJOIN", "CONCAT", "IFS", "SWITCH", "MAXIFS", "MINIFS"}
A1 = re.compile(r"\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?$")
WHOLE = re.compile(r"\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}$|\$?\d+:\$?\d+$")
MAX_LINES = 12
MAX_CELLS = 200_000

Ref = namedtuple("Ref", "sheet min_col min_row max_col max_row")


class Unknown(Exception):
    """Python cannot work this formula out; LibreOffice has to."""


class Broken(Exception):
    """The formula is certain to show an Excel error. `origin` is the cell the mistake is in."""

    origin = None


def formula_text(value):
    return value if isinstance(value, str) and value.startswith("=") and len(value) > 1 else None


def tokens_of(formula):
    try:
        return [token for token in Tokenizer(formula).items if token.type != Token.WSPACE]
    except Exception as error:
        raise Unknown(str(error)) from error


def function_name(token):
    return token.value.rstrip("(").upper()


def parse_ref(text, home):
    """The cells a reference names, or None for a defined name, a table or another workbook."""
    sheet, _, cells = text.rpartition("!")
    if "[" in text or not (A1.match(cells) or WHOLE.match(cells)):
        return None
    if sheet.startswith("'") and sheet.endswith("'"):
        sheet = sheet[1:-1].replace("''", "'")
    min_col, min_row, max_col, max_row = range_boundaries(cells.replace("$", "").upper())
    columns = sorted((min_col or 1, max_col or 16384))
    rows = sorted((min_row or 1, max_row or 1048576))
    return Ref(sheet or home, columns[0], rows[0], columns[1], rows[1])


class Book:
    """The workbook's formulas, and the values of the ones Python can work out."""

    def __init__(self, workbook):
        self.sheets = {ws.title.lower(): ws for ws in workbook.worksheets}
        self.known_sheets = {name.lower() for name in workbook.sheetnames}
        self.cache = {}
        self.active = set()

    def formulas(self):
        for ws in self.sheets.values():
            for row in ws.iter_rows():
                for cell in row:
                    text = formula_text(cell.value)
                    if text:
                        yield ws.title, cell, text

    def cells(self, ref):
        ws = self.sheets.get(ref.sheet.lower())
        if ws is None:
            raise Unknown("sheet")
        max_row, max_col = min(ref.max_row, ws.max_row), min(ref.max_col, ws.max_column)
        if max_row < ref.min_row or max_col < ref.min_col:
            return []
        if (max_row - ref.min_row + 1) * (max_col - ref.min_col + 1) > MAX_CELLS:
            raise Unknown("size")
        rows = ws.iter_rows(min_row=ref.min_row, max_row=max_row, min_col=ref.min_col, max_col=max_col)
        return [cell for row in rows for cell in row]

    def value(self, sheet, cell):
        """A cell's value, worked out when it is a formula. Raises Unknown or Broken."""
        text = formula_text(cell.value)
        if not text:
            if cell.data_type == "f":
                raise Unknown("array formula")
            if cell.data_type == "e":
                raise Broken(str(cell.value))
            return cell.value
        key = (sheet.lower(), cell.coordinate)
        if key in self.active:
            raise Broken("includes its own cell")
        if key not in self.cache:
            self.active.add(key)
            try:
                self.cache[key] = Arithmetic(self, sheet, tokens_of(text)).result()
            except RecursionError:
                raise Unknown("too long a chain") from None
            except Broken as problem:
                problem.origin = problem.origin or key
                self.cache[key] = problem
            except Unknown as problem:
                self.cache[key] = problem
            finally:
                self.active.discard(key)
        found = self.cache[key]
        if isinstance(found, Exception):
            raise found
        return found


def as_number(value):
    if value is None:
        return 0
    if isinstance(value, bool):
        raise Unknown("logical")
    if isinstance(value, (int, float)):
        return value
    if isinstance(value, str):
        # Text that starts with a digit may be a number or date Excel converts, so it is left alone.
        if value.strip()[:1].isdigit() or value.strip()[:1] in tuple("+-.,(") or not value.strip():
            raise Unknown("text that may be a number")
        raise Broken(f'uses the text "{value.strip()[:40]}" as a number')
    raise Unknown("date")


class Arithmetic:
    """Works out + - * / %, brackets and SUM; anything else is Unknown."""

    def __init__(self, book, sheet, tokens):
        self.book, self.sheet, self.tokens, self.at = book, sheet, tokens, 0

    def peek(self):
        return self.tokens[self.at] if self.at < len(self.tokens) else None

    def take(self):
        token = self.peek()
        if token is None:
            raise Unknown("incomplete")
        self.at += 1
        return token

    def result(self):
        value = self.add()
        if self.peek() is not None:
            raise Unknown(self.peek().value)
        return 0 if value is None else value

    def infix(self, signs):
        token = self.peek()
        if token is not None and token.type == Token.OP_IN and token.value in signs:
            return self.take().value
        return None

    def add(self):
        value = self.multiply()
        while sign := self.infix("+-"):
            right = as_number(self.multiply())
            value = as_number(value) + (right if sign == "+" else -right)
        return value

    def multiply(self):
        value = self.unary()
        while sign := self.infix("*/"):
            right = as_number(self.unary())
            if sign == "/" and right == 0:
                raise Broken("divides by zero or a blank cell")
            value = as_number(value) * right if sign == "*" else as_number(value) / right
        return value

    def unary(self):
        token = self.peek()
        if token is not None and token.type == Token.OP_PRE:
            self.take()
            value = as_number(self.unary())
            return -value if token.value == "-" else value
        value = self.operand()
        while (token := self.peek()) is not None and token.type == Token.OP_POST:
            self.take()
            value = as_number(value) / 100
        return value

    def operand(self):
        token = self.take()
        if token.type == Token.PAREN and token.subtype == Token.OPEN:
            value = self.add()
            self.close(Token.PAREN)
            return value
        if token.type == Token.FUNC and token.subtype == Token.OPEN and function_name(token) == "SUM":
            return self.sum()
        if token.type != Token.OPERAND:
            raise Unknown(token.value)
        if token.subtype == Token.NUMBER:
            return float(token.value)
        if token.subtype == Token.RANGE:
            ref = parse_ref(token.value, self.sheet)
            if ref is None or (ref.min_col, ref.min_row) != (ref.max_col, ref.max_row):
                raise Unknown(token.value)
            cells = self.book.cells(ref)
            return self.book.value(ref.sheet, cells[0]) if cells else None
        raise Unknown(token.value)

    def close(self, kind):
        token = self.take()
        if token.type != kind or token.subtype != Token.CLOSE:
            raise Unknown(token.value)

    def sum(self):
        total = []
        while True:
            token = self.peek()
            ref = None
            if token is not None and token.type == Token.OPERAND and token.subtype == Token.RANGE:
                following = self.tokens[self.at + 1] if self.at + 1 < len(self.tokens) else None
                if following is not None and (following.type == Token.SEP or following.subtype == Token.CLOSE):
                    ref = parse_ref(token.value, self.sheet)
            if ref is not None:
                self.take()
                for cell in self.book.cells(ref):
                    value = self.book.value(ref.sheet, cell)
                    if isinstance(value, (int, float)) and not isinstance(value, bool):
                        total.append(value)
                    elif value is not None and not isinstance(value, str):
                        raise Unknown("a date, or a TRUE/FALSE that Excel and LibreOffice add differently")
            else:
                total.append(as_number(self.add()))
            token = self.take()
            if token.type == Token.FUNC and token.subtype == Token.CLOSE:
                return math.fsum(total)
            if token.type != Token.SEP or token.value != ",":
                raise Unknown(token.value)


def split_cell(reference):
    sheet, _, cell = reference.rpartition("!")
    if len(sheet) > 1 and sheet[0] == sheet[-1] == "'":
        sheet = sheet[1:-1].replace("''", "'")
    return sheet, cell.replace("$", "").upper()


def static_problems(book, sheet, tokens):
    """Mistakes visible in the formula's own text."""
    for token in tokens:
        if token.type == Token.FUNC and token.subtype == Token.OPEN:
            name = function_name(token)
            bare = name.replace("_XLFN.", "").replace("_XLWS.", "")
            if bare in NEVER:
                yield f"uses {bare}, which cannot be calculated here; use INDEX/MATCH, or prepare the rows in Python"
            elif name in NEEDS_PREFIX:
                yield f"uses {name} without its prefix; write _xlfn.{name}"
        elif token.type == Token.OPERAND and token.subtype == Token.ERROR:
            yield f"contains {token.value}"
        elif token.type == Token.OPERAND and token.subtype == Token.RANGE and "[" not in token.value:
            ref = parse_ref(token.value, sheet)
            if ref is not None and ref.sheet.lower() not in book.known_sheets and ":" not in ref.sheet:
                yield f'refers to the sheet "{ref.sheet}", which does not exist'


def sum_notes(book, sheet, cell, tokens):
    """Things about a SUM that may be deliberate, so they are pointed out and never fail."""
    for opener, token in zip(tokens, tokens[1:]):
        if opener.type != Token.FUNC or opener.subtype != Token.OPEN or function_name(opener) != "SUM":
            continue
        ref = parse_ref(token.value, sheet) if token.type == Token.OPERAND and token.subtype == Token.RANGE else None
        if ref is None or ref.min_col != ref.max_col or ref.min_row == ref.max_row:
            continue
        try:
            cells = book.cells(ref)
        except Unknown:
            continue
        text = [c.coordinate for c in cells if isinstance(c.value, str) and c.value.strip() and not formula_text(c.value)]
        numbers = [c for c in cells if isinstance(c.value, (int, float)) or formula_text(c.value)]
        if text and numbers:
            yield f"skips {len(text)} cell(s) holding text, not numbers: {', '.join(text[:5])}"
        elif not numbers:
            yield f"adds up {token.value}, which holds no numbers"
        if ref.sheet.lower() == sheet.lower() and cell.column == ref.min_col and cell.row > ref.max_row + 1:
            ws = book.sheets[sheet.lower()]
            below = ws.cell(row=ref.max_row + 1, column=ref.min_col)
            if isinstance(below.value, (int, float)) and not isinstance(below.value, bool):
                yield f"stops at row {ref.max_row}, but {below.coordinate} below it also holds a number"


def asked_problems(book, required, expected):
    """--formula and --expect, as far as Python can answer them."""
    for reference in required:
        sheet, coordinate = split_cell(reference)
        ws = book.sheets.get(sheet.lower())
        if ws is None:
            yield f'{reference}: there is no sheet named "{sheet}"'
            continue
        cell = ws[coordinate]
        if formula_text(cell.value) or cell.data_type == "f":
            continue
        column = [c.coordinate for c in ws[get_column_letter(cell.column)] if formula_text(c.value)]
        shown = column if len(column) <= 6 else [*column[:2], "...", *column[-2:]]
        where = f"; column {get_column_letter(cell.column)} has formulas in {', '.join(shown)}" if column else ""
        yield f"{reference} holds {cell.value!r}, not a formula{where}"
    for item in expected:
        reference, _, wanted = item.partition("=")
        sheet, coordinate = split_cell(reference)
        ws = book.sheets.get(sheet.lower())
        if ws is None:
            yield f'{reference}: there is no sheet named "{sheet}"'
            continue
        try:
            wanted = json.loads(wanted)
            actual = book.value(ws.title, ws[coordinate])
        except (Unknown, Broken, json.JSONDecodeError):
            continue
        both = all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in (wanted, actual))
        if both and not math.isclose(actual, wanted, rel_tol=1e-9, abs_tol=1e-9):
            yield f"{reference} works out to {actual:.15g}, expected {wanted:.15g}"


def original_formulas(workbook):
    if workbook is None:
        return {}
    return {(sheet, cell.coordinate): text for sheet, cell, text in Book(workbook).formulas()}


def inspect(workbook, required=(), expected=(), original=None):
    """(problems, notes). A formula the user's original already had is theirs, and is not judged."""
    book = Book(workbook)
    problems = list(asked_problems(book, required, expected))
    notes = []
    theirs = original_formulas(original)
    for sheet, cell, text in book.formulas():
        if theirs.get((sheet, cell.coordinate)) == text:
            continue
        name = f"{sheet}!{cell.coordinate}"
        try:
            tokens = tokens_of(text)
        except Unknown:
            continue
        found = list(static_problems(book, sheet, tokens))
        problems.extend(f"{name} {problem}" for problem in found)
        if found:
            continue
        notes.extend(f"{name} {note}" for note in sum_notes(book, sheet, cell, tokens))
        try:
            book.value(sheet, cell)
        except Broken as problem:
            if problem.origin == (sheet.lower(), cell.coordinate):
                problems.append(f"{name} {problem}")
        except Unknown:
            pass
    return problems, notes


def shorten(lines):
    kept = lines[:MAX_LINES]
    return kept + [f"and {len(lines) - MAX_LINES} more"] if len(lines) > MAX_LINES else kept
