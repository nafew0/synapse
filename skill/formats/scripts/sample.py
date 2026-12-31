"""Write the values the uploaded sample showed as a content.json, to rebuild the sample itself.

    python3 sample.py <slug>.format.json /mnt/data/qa/content.json

With build_docx.py this turns a picture or PDF of a document into an editable Word file that
reads like the original, which an admin can check, correct and upload as the institution's
Word format.
"""

import json
import sys
from pathlib import Path

from common import Bundle


def samples(spec):
    values = {
        name: field["sample"] if "sample" in field else field["default"]
        for name, field in spec.get("fields", {}).items()
        if "sample" in field or field.get("default") not in (None, "today")
    }
    table = spec.get("table") or {}
    rows = [field["sample"] for field in table.get("fields", {}).values() if isinstance(field.get("sample"), list)]
    if rows:
        names = [name for name, field in table["fields"].items() if isinstance(field.get("sample"), list)]
        values["items"] = [dict(zip(names, row)) for row in zip(*rows)]
    return values


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    values = samples(Bundle(sys.argv[1]).spec)
    Path(sys.argv[2]).write_text(json.dumps(values, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({"fields": sorted(values)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
