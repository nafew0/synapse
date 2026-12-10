"""layout.py copies the reader's text by citation and checks that every unit is placed once."""
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[3] / "skill" / "docx" / "scripts"
sys.path.insert(0, str(SCRIPTS))

pytest.importorskip("docx")
from PIL import Image  # noqa: E402
from docx import Document  # noqa: E402

from layout import Builder, arrange, check, placement_problems, unit_places, units  # noqa: E402


def line(text, x0=100, y0=100, x1=900, y1=140):
    return {"type": "NarrativeText", "text": text, "metadata": {"coordinates": {
        "points": [[x0, y0], [x0, y1], [x1, y1], [x1, y0]], "layout_width": 1000, "layout_height": 1400,
    }}}


@pytest.fixture
def page(tmp_path):
    path = tmp_path / "page.png"
    Image.new("RGB", (1000, 1400), "white").save(path)
    return path


def build(spec, elements, page, tmp_path):
    unit_list = units(elements, (1000, 1400))
    builder = Builder(spec, unit_list, [page], tmp_path / "qa")
    out = tmp_path / "out.docx"
    builder.build(out)
    return builder, check(spec, unit_list, builder, out), out


def test_text_is_copied_as_read_and_a_line_can_be_split_at_a_word(page, tmp_path):
    elements = [line("স্মারক নং- ৯১৬৮ তারিখ : ১৬ সেপ্টেম্বর ২০২৬")]
    spec = {"blocks": [{"type": "row", "columns": [
        {"width": 2, "blocks": [{"type": "text", "refs": ["e0.l0<তারিখ"]}]},
        {"width": 1, "blocks": [{"type": "text", "refs": ["e0.l0>তারিখ"], "align": "right"}]},
    ]}], "omit": []}
    _, problems, out = build(spec, elements, page, tmp_path)
    cells = Document(out).tables[0].rows[0].cells
    assert [cell.text for cell in cells] == ["স্মারক নং- ৯১৬৮", "তারিখ : ১৬ সেপ্টেম্বর ২০২৬"]
    assert not [p for p in problems if not p.startswith("validation")]


def test_a_unit_left_out_or_placed_twice_is_reported(page, tmp_path):
    elements = [line("প্রথম লাইন\nদ্বিতীয় লাইন\nতৃতীয় লাইন")]
    spec = {"blocks": [{"type": "text", "refs": ["e0.l0", "e0.l0"]}], "omit": [{"ref": "e0.l2", "why": "stray mark"}]}
    _, problems, _ = build(spec, elements, page, tmp_path)
    assert any("missing" in p and "e0.l1" in p for p in problems)
    assert any("more than once" in p and "e0.l0" in p for p in problems)
    assert not any("e0.l2" in p for p in problems)


def test_half_of_a_split_line_left_out_is_reported(page, tmp_path):
    elements = [line("স্মারক নং- ৯১৬৮ তারিখ : ১৬")]
    spec = {"blocks": [{"type": "text", "refs": ["e0.l0<তারিখ"]}], "omit": []}
    _, problems, _ = build(spec, elements, page, tmp_path)
    assert any("one side of a split" in p for p in problems)


def test_a_narrow_column_and_an_unknown_id_are_reported(page, tmp_path):
    elements = [line("বাম"), line("ডান", y0=200, y1=240)]
    spec = {"blocks": [{"type": "row", "columns": [
        {"width": 0.01, "blocks": [{"type": "text", "refs": ["e0.l0"]}]},
        {"width": 0.99, "blocks": [{"type": "text", "refs": ["e1.l0", "e9.l0"]}]},
    ]}], "omit": []}
    _, problems, _ = build(spec, elements, page, tmp_path)
    assert any("narrower than" in p for p in problems)
    assert any("unknown" in p and "e9.l0" in p for p in problems)


def table(rows, y0=300):
    cells = "".join("<tr>" + "".join(f"<td>{c}</td>" for c in row) + "</tr>" for row in rows)
    element = line("", y0=y0, y1=y0 + 200)
    element.update({"type": "Table", "text": " ".join(c for row in rows for c in row)})
    element["metadata"]["text_as_html"] = f"<table>{cells}</table>"
    return element


def test_a_whole_table_citation_copies_the_reader_grid_and_drops_a_repeated_header(page, tmp_path):
    elements = [table([["ক্রমিক", "বিবরণ"], ["০১", "ফি ৩০০/-"]]), table([["ক্রমিক", "বিবরণ"], ["০২", "ফি ২৫০/-"]], y0=600)]
    spec = {"blocks": [{"type": "table", "table": ["e0", "e1"], "drop_rows": ["e1.r0"], "header_rows": 1, "widths": [1, 3]}], "omit": []}
    _, problems, out = build(spec, elements, page, tmp_path)
    rows = [[cell.text for cell in row.cells] for row in Document(out).tables[0].rows]
    assert rows == [["ক্রমিক", "বিবরণ"], ["০১", "ফি ৩০০/-"], ["০২", "ফি ২৫০/-"]]
    assert not [p for p in problems if not p.startswith("validation")]


def test_bulleted_cell_lines_are_split_and_the_plan_sets_column_alignment_and_bold(page, tmp_path):
    elements = [table([
        ["Description", "Qty", "Amount"],
        ["Photo Booth * Size: 4 x 7 fit * 5mm PVC Board", "1 pcs", "7,000/-"],
        ["Rate 2 * 3", "---", "600/-"],
        ["Total :", "", "7,600/-"],
    ])]
    spec = {"blocks": [{"type": "table", "table": "e0", "header_rows": 1, "widths": [3, 1, 1],
                        "align": ["left", "center", "center"], "bold_rows": [-1], "lead_bold": True}], "omit": []}
    _, problems, out = build(spec, elements, page, tmp_path)
    rows = Document(out).tables[0].rows
    item = rows[1].cells[0].paragraphs
    assert [p.text for p in item] == ["Photo Booth", "* Size: 4 x 7 fit", "* 5mm PVC Board"]
    assert [bool(p.runs[0].bold) for p in item] == [True, False, False]
    assert [p.text for p in rows[2].cells[0].paragraphs] == ["Rate 2 * 3"]
    assert not rows[2].cells[0].paragraphs[0].runs[0].bold
    assert rows[0].cells[0].paragraphs[0].alignment == 1
    assert rows[1].cells[1].paragraphs[0].alignment == 1 and rows[1].cells[0].paragraphs[0].alignment == 0
    assert all(p.runs[0].bold for p in rows[3].cells[0].paragraphs + rows[3].cells[2].paragraphs)
    assert not [p for p in problems if not p.startswith("validation")]


def test_a_rule_is_a_paragraph_border_and_only_clear_colours_are_kept(page, tmp_path):
    from docx.oxml.ns import qn

    elements = [line("INVOICE / BILL", y0=100, y1=140), line("Bill To", y0=200, y1=240), table([["Item", "Amount"], ["Fee", "300"]])]
    spec = {"blocks": [
        {"type": "rule", "weight": "thick", "double": True, "color": "#8B1A1A"},
        {"type": "text", "refs": ["e0.l0"], "color": "#C00000"},
        {"type": "text", "refs": ["e1.l0"], "color": "#3A3A3A"},
        {"type": "table", "table": "e2", "header_rows": 1, "row_colors": {"0": "#1F4E79", "-1": "not a colour"}},
    ], "omit": []}
    _, problems, out = build(spec, elements, page, tmp_path)
    document = Document(out)
    border = document.paragraphs[0]._p.find(qn("w:pPr")).find(qn("w:pBdr")).find(qn("w:bottom"))
    assert (border.get(qn("w:val")), border.get(qn("w:color"))) == ("thickThinSmallGap", "8B1A1A")
    red, grey = document.paragraphs[1].runs[0], document.paragraphs[2].runs[0]
    assert str(red.font.color.rgb) == "C00000" and grey.font.color.rgb is None
    rows = document.tables[0].rows
    assert str(rows[0].cells[0].paragraphs[0].runs[0].font.color.rgb) == "1F4E79"
    assert rows[1].cells[0].paragraphs[0].runs[0].font.color.rgb is None
    assert not [p for p in problems if not p.startswith("validation")]


def test_a_table_id_cited_as_text_is_reported(page, tmp_path):
    elements = [table([["ক", "খ"]])]
    spec = {"blocks": [{"type": "text", "refs": ["e0"]}, {"type": "table", "table": "e0"}], "omit": []}
    _, problems, _ = build(spec, elements, page, tmp_path)
    assert any("unknown" in p and "e0" in p for p in problems)


def test_a_picture_is_placed_from_a_reader_ref_or_a_box_2d_and_a_bad_ref_is_reported(page, tmp_path):
    Image.new("RGB", (1000, 1400), "white").save(page)
    ink = Image.open(page)
    ink.paste((0, 0, 0), (100, 100, 200, 150))
    ink.paste((0, 0, 0), (600, 700, 800, 760))
    ink.save(page)
    logo = line("", x0=100, y0=100, x1=200, y1=150)
    logo["type"] = "Image"
    spec = {"blocks": [
        {"type": "picture", "ref": "e0", "kind": "logo"},
        {"type": "picture", "page": 1, "box_2d": [490, 590, 550, 810], "kind": "signature"},
        {"type": "picture", "ref": "e9", "kind": "stamp"},
    ], "omit": []}
    builder, problems, _ = build(spec, [logo], page, tmp_path)
    assert builder.pictures == 2
    assert any("unknown" in p and "e9" in p for p in problems)


def test_a_malformed_plan_is_reported_not_crashed(page, tmp_path):
    elements = [line("প্রথম"), line("দ্বিতীয়", y0=200, y1=240)]
    spec = {"blocks": [
        {"text": {"refs": ["e0.l0", 7], "indent": "wide"}},
        {"type": "table", "rows": [{"cells": ["e1.l0"]}], "widths": ["a"]},
        {"type": "picture", "kind": "signature", "page": 1, "box_2d": [900, 100, 800, 300]},
        {"type": "picture", "kind": "stamp", "page": 4, "box_2d": [10, 10, 50, 50]},
        "stray text",
        {"type": "spacer", "lines": "two"},
    ], "omit": ["e9"]}
    builder, problems, out = build(spec, elements, page, tmp_path)
    assert builder.pictures == 0
    assert Document(out).tables[0].rows[0].cells[0].text == "দ্বিতীয়"
    assert any("unknown" in p and "7" in p for p in problems)
    assert sum("is not on the page" in p for p in problems) == 2
    assert not any("missing" in p for p in problems)


def test_the_build_command_exits_2_and_writes_a_report_when_a_check_fails(page, tmp_path):
    import json

    from layout import main

    elements_path = tmp_path / "elements.json"
    elements_path.write_text(json.dumps([line("একা"), line("বাকি", y0=200, y1=240)]), encoding="utf-8")
    spec_path = tmp_path / "spec.json"
    spec_path.write_text(json.dumps({"blocks": [{"type": "text", "refs": ["e0.l0"]}], "omit": []}), encoding="utf-8")
    report = tmp_path / "report.json"
    code = main(["build", str(spec_path), str(elements_path), str(page), str(tmp_path / "out.docx"), "--report", str(report)])
    result = json.loads(report.read_text(encoding="utf-8"))
    assert code == 2
    assert result["passed"] is False
    assert any("e1.l0" in p for p in result["problems"])


def test_the_build_command_takes_the_units_the_backend_numbered(page, tmp_path):
    import json

    from layout import main

    layout = {
        "units": [
            {"id": "e0.l0", "kind": "line", "page": 1, "box": [100, 100, 900, 140], "text": "শিরোনাম"},
            {"id": "e1", "kind": "table", "page": 1, "box": [100, 200, 900, 400], "rows": 2, "cols": 2},
            {"id": "e1.r0c0", "kind": "cell", "page": 1, "box": [100, 200, 900, 400], "text": "ক্রমিক", "row": 0, "col": 0, "rowspan": 1, "colspan": 1},
            {"id": "e1.r0c1", "kind": "cell", "page": 1, "box": [100, 200, 900, 400], "text": "টাকা", "row": 0, "col": 1, "rowspan": 1, "colspan": 1},
            {"id": "e1.r1c0", "kind": "cell", "page": 1, "box": [100, 200, 900, 400], "text": "০১", "row": 1, "col": 0, "rowspan": 1, "colspan": 1},
            {"id": "e1.r1c1", "kind": "cell", "page": 1, "box": [100, 200, 900, 400], "text": "৩০০/-", "row": 1, "col": 1, "rowspan": 1, "colspan": 1},
        ],
        "plan": {"blocks": [{"type": "text", "refs": ["e0.l0"]}, {"type": "table", "table": "e1", "header_rows": 1}], "omit": []},
    }
    layout_path = tmp_path / "doc.layout.json"
    layout_path.write_text(json.dumps(layout, ensure_ascii=False), encoding="utf-8")
    elements_path = tmp_path / "doc.elements.json"
    elements_path.write_text("[]", encoding="utf-8")
    out = tmp_path / "out.docx"
    report = tmp_path / "report.json"
    code = main(["build", str(layout_path), str(elements_path), str(page), str(out), "--report", str(report)])
    problems = [p for p in json.loads(report.read_text(encoding="utf-8"))["problems"] if not p.startswith("validation")]
    assert problems == []
    assert code in (0, 2)
    document = Document(out)
    assert document.paragraphs[0].text == "শিরোনাম"
    assert [[c.text for c in row.cells] for row in document.tables[0].rows] == [["ক্রমিক", "টাকা"], ["০১", "৩০০/-"]]


def test_a_signature_crop_loses_the_printed_line_the_plan_places_as_text(page, tmp_path):
    from layout import printed_lines

    ink = Image.open(page)
    ink.paste((0, 0, 0), (150, 420, 850, 462))
    ink.paste((0, 0, 0), (300, 476, 500, 540))
    ink.save(page)
    name = line("মোঃ নজরুল ইসলাম", x0=150, y0=420, x1=850, y1=462)
    signature = {"type": "picture", "kind": "signature", "page": 1, "box_2d": [290, 90, 400, 900]}

    def crop_height(spec):
        elements = [name]
        unit_list = units(elements, (1000, 1400))
        builder = Builder(spec, unit_list, [page], tmp_path / "qa", printed_lines(elements, [page]))
        builder.build(tmp_path / "out.docx")
        with Image.open(tmp_path / "qa" / "picture1.png") as crop:
            return crop.height

    cited = crop_height({"blocks": [signature, {"type": "text", "refs": ["e0.l0"]}], "omit": []})
    omitted = crop_height({"blocks": [signature], "omit": [{"ref": "e0.l0", "why": "handwriting"}]})
    assert cited <= 66
    assert omitted >= 118


def test_a_handwriting_box_drawn_over_print_is_read_the_other_way_or_left_out(page, tmp_path):
    from layout import printed_lines

    ink = Image.open(page)
    ink.paste((0, 0, 0), (150, 420, 850, 462))
    ink.paste((0, 0, 0), (300, 900, 330, 1000))
    ink.save(page)
    elements = [line("মোঃ নজরুল ইসলাম", x0=150, y0=420, x1=850, y1=462)]
    text = {"type": "text", "refs": ["e0.l0"]}

    def build_with(box_2d):
        spec = {"blocks": [text, {"type": "picture", "kind": "signature", "page": 1, "box_2d": box_2d}], "omit": []}
        unit_list = units(elements, (1000, 1400))
        builder = Builder(spec, unit_list, [page], tmp_path / "qa", printed_lines(elements, [page]))
        builder.build(tmp_path / "out.docx")
        return builder

    swapped = build_with([295, 600, 335, 800])
    assert swapped.pictures == 1 and not swapped.notes
    with Image.open(tmp_path / "qa" / "picture1.png") as crop:
        assert (crop.width, crop.height) == (30, 100)
    on_print = build_with([295, 160, 335, 300])
    assert on_print.pictures == 0
    assert any("left out" in note for note in on_print.notes)


def picture(x0, y0, x1, y1):
    element = line("", x0, y0, x1, y1)
    element["type"] = "Image"
    return element


def places_of(elements):
    unit_list = units(elements, (1000, 1400))
    lines = {u["id"]: (1, u["box"]) for u in unit_list if u["kind"] == "line"}
    return unit_places(unit_list, lines)


def test_a_logo_the_plan_stacked_above_the_heading_beside_it_goes_beside_it():
    elements = [picture(80, 50, 200, 150), line("বাংলাদেশ মেরিটাইম বিশ্ববিদ্যালয়", 260, 80, 800, 120), line("অফিস আদেশ", 340, 300, 540, 340)]
    spec = {"blocks": [
        {"type": "picture", "ref": "e0", "kind": "logo"},
        {"type": "text", "refs": ["e1.l0"], "role": "title", "align": "center"},
        {"type": "text", "refs": ["e2.l0"]},
    ]}
    arranged, notes = arrange(spec, places_of(elements))
    row = arranged["blocks"][0]
    assert row["type"] == "row"
    assert [c["blocks"][0].get("ref") or c["blocks"][0]["refs"][0] for c in row["columns"]] == ["e0", "e1.l0"]
    assert row["columns"][0]["width"] < row["columns"][1]["width"]
    assert arranged["blocks"][1] == {"type": "text", "refs": ["e2.l0"], "align": "center"}
    assert any("side by side" in n for n in notes) and any("aligned" in n for n in notes)
    assert placement_problems(arranged, places_of(elements)) == []


def test_text_already_aligned_or_printed_under_a_picture_is_left_as_planned():
    elements = [picture(400, 50, 600, 150), line("শিরোনাম", 100, 200, 900, 240)]
    spec = {"blocks": [{"type": "picture", "ref": "e0", "kind": "logo"}, {"type": "text", "refs": ["e1.l0"], "align": "left"}]}
    arranged, notes = arrange(spec, places_of(elements))
    assert arranged["blocks"] == spec["blocks"]
    assert notes == []


def test_blocks_placed_unlike_the_scan_are_reported_without_failing():
    elements = [
        line("স্মারক নং ৯১৬৮", 100, 100, 400, 140), line("তারিখ: ১৬/০৯/২০২৬", 600, 100, 900, 140),
        line("উপরের লাইন", 100, 200, 900, 240), line("নিচের লাইন", 100, 400, 900, 440),
        line("মাঝখানে", 400, 600, 600, 640),
    ]
    spec = {"blocks": [
        {"type": "text", "refs": ["e0.l0"]}, {"type": "text", "refs": ["e1.l0"], "align": "right"},
        {"type": "text", "refs": ["e3.l0"]}, {"type": "text", "refs": ["e2.l0"]},
        {"type": "text", "refs": ["e4.l0"], "align": "left"},
    ]}
    problems = placement_problems(spec, places_of(elements))
    assert any("side by side" in p and "e0.l0" in p and "e1.l0" in p for p in problems)
    assert any("e2.l0 is printed above" in p for p in problems)
    assert any("e4.l0 is center-aligned on the scan but placed left" in p for p in problems)
    assert len(problems) == 3
