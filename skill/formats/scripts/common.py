"""Shared by the format builders: reading a format bundle and resolving field values."""

import json
import re
import sys
from pathlib import Path

import compute

SLOT = re.compile(r"\{([a-z][a-z0-9_]*)\}")


class Bundle:
    """`<name>.format.json` as `institution_format` saved it, with the original beside it."""

    def __init__(self, path):
        self.path = Path(path)
        data = json.loads(self.path.read_text(encoding="utf-8"))
        self.name = data.get("name", self.path.stem)
        self.spec = data["spec"]
        self.folder = self.path.parent
        self.original = self.folder / data["original"] if data.get("original") else None
        self.assets = {name: self.folder / name for name in data.get("assets", [])}

    @property
    def lang(self):
        return self.spec.get("lang", "en")


def load_content(path):
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        sys.exit("content.json must be an object of field name -> value")
    return data


def is_blank(value):
    return value is None or (isinstance(value, str) and not value.strip()) or value == [] or value == {}


def plain(value):
    """A value as one line of text: a person by their name, a list joined with commas."""
    if isinstance(value, dict):
        return str(value.get("name") or ", ".join(str(v) for v in value.values() if not is_blank(v)))
    if isinstance(value, list):
        return ", ".join(plain(item) for item in value)
    return value


def placeholder(name, field):
    return field.get("placeholder") or f"[{field.get('label') or name}]"


class Values:
    """Every field's final text, and which ones were left as placeholders."""

    def __init__(self, fields, content, lang="en", table_total=None):
        self.fields = fields
        self.content = content
        self.lang = lang
        self.table_total = table_total
        self.placeholders = []
        self.missing_required = []
        self._cache = {}

    def raw(self, name):
        field = self.fields.get(name, {})
        if field.get("blank"):
            return None
        computed = field.get("computed")
        if computed:
            return self._computed(computed, field)
        value = self.content.get(name)
        if is_blank(value) and not field.get("neverGuess") and field.get("default"):
            value = compute.today().isoformat() if field["default"] == "today" else field["default"]
        return None if is_blank(value) else value

    def _computed(self, kind, field):
        if kind == "today":
            return compute.today().isoformat()
        if kind == "table_total":
            return self.table_total
        if kind in ("words_en", "words_bn"):
            source = self.content.get(field.get("of", "")) if field.get("of") else None
            amount = source if source is not None else self.table_total
            if amount is None:
                amount = next(
                    (
                        self.content.get(name)
                        for name, other in self.fields.items()
                        if other.get("type") == "number" and not other.get("computed")
                        and self.content.get(name) is not None
                    ),
                    None,
                )
            return compute.words_en(amount) if kind == "words_en" else compute.words_bn(amount)
        return None

    def text(self, name):
        """The field's text, or its placeholder (recorded once)."""
        if name in self._cache:
            return self._cache[name]
        field = self.fields.get(name, {"label": name})
        value = self.raw(name)
        if value is None:
            text, filled = placeholder(name, field), False
            if name not in self.placeholders:
                self.placeholders.append(name)
            if field.get("required") and not field.get("blank") and name not in self.missing_required:
                self.missing_required.append(name)
        elif field.get("type") == "date":
            text, filled = compute.format_date(value, field.get("format"), self.lang), True
        elif field.get("format") == "bangla-digits":
            text, filled = compute.bn_digits(value), True
        elif isinstance(value, (list, dict)):
            text, filled = value, True
        else:
            text, filled = value, True
        self._cache[name] = (text, filled)
        return self._cache[name]

    def fill_template(self, template, own=None):
        """Fills every `{slot}`; returns the text and whether any slot was a placeholder."""
        holes = False

        def slot(match):
            nonlocal holes
            text, filled = self.text(match.group(1))
            holes = holes or not filled
            return str(plain(text))

        return SLOT.sub(slot, template), holes

    def report(self):
        return {
            "placeholders": [
                {"field": entry[0], "label": entry[1]} if isinstance(entry, tuple)
                else {"field": entry, "label": self.fields.get(entry, {}).get("label", entry)}
                for entry in self.placeholders
            ],
            "missing_required": self.missing_required,
        }
