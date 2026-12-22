"""Values the builders work out themselves: amounts in words, Bangla digits and calendar dates.

The model never writes these. Bangladesh's revised Bangla calendar (2019): Boishakh 1 is 14 April;
Boishakh to Ashwin have 31 days, Falgun 29 (30 in a Gregorian leap year), the rest 30.
"""

import datetime as dt
import re

BN_DIGITS = str.maketrans("0123456789", "০১২৩৪৫৬৭৮৯")
EN_DIGITS = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")

BN_MONTHS = [
    "বৈশাখ", "জ্যৈষ্ঠ", "আষাঢ়", "শ্রাবণ", "ভাদ্র", "আশ্বিন",
    "কার্তিক", "অগ্রহায়ণ", "পৌষ", "মাঘ", "ফাল্গুন", "চৈত্র",
]
GREGORIAN_BN = [
    "জানুয়ারি", "ফেব্রুয়ারি", "মার্চ", "এপ্রিল", "মে", "জুন",
    "জুলাই", "আগস্ট", "সেপ্টেম্বর", "অক্টোবর", "নভেম্বর", "ডিসেম্বর",
]
GREGORIAN_EN = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
]

MONTH_NUMBERS = {
    **{name.lower(): index + 1 for index, name in enumerate(GREGORIAN_EN)},
    **{name.lower()[:3]: index + 1 for index, name in enumerate(GREGORIAN_EN)},
    **{name: index + 1 for index, name in enumerate(GREGORIAN_BN)},
}

BN_0_99 = (
    "শূন্য এক দুই তিন চার পাঁচ ছয় সাত আট নয় দশ এগারো বারো তেরো চৌদ্দ পনেরো ষোলো সতেরো আঠারো "
    "উনিশ বিশ একুশ বাইশ তেইশ চব্বিশ পঁচিশ ছাব্বিশ সাতাশ আটাশ ঊনত্রিশ ত্রিশ একত্রিশ বত্রিশ তেত্রিশ "
    "চৌত্রিশ পঁয়ত্রিশ ছত্রিশ সাঁইত্রিশ আটত্রিশ ঊনচল্লিশ চল্লিশ একচল্লিশ বিয়াল্লিশ তেতাল্লিশ চুয়াল্লিশ "
    "পঁয়তাল্লিশ ছেচল্লিশ সাতচল্লিশ আটচল্লিশ ঊনপঞ্চাশ পঞ্চাশ একান্ন বায়ান্ন তিপ্পান্ন চুয়ান্ন পঞ্চান্ন "
    "ছাপ্পান্ন সাতান্ন আটান্ন ঊনষাট ষাট একষট্টি বাষট্টি তেষট্টি চৌষট্টি পঁয়ষট্টি ছেষট্টি সাতষট্টি আটষট্টি "
    "ঊনসত্তর সত্তর একাত্তর বাহাত্তর তিয়াত্তর চুয়াত্তর পঁচাত্তর ছিয়াত্তর সাতাত্তর আটাত্তর ঊনআশি আশি "
    "একাশি বিরাশি তিরাশি চুরাশি পঁচাশি ছিয়াশি সাতাশি অষ্টআশি ঊননব্বই নব্বই একানব্বই বিরানব্বই "
    "তিরানব্বই চুরানব্বই পঁচানব্বই ছিয়ানব্বই সাতানব্বই আটানব্বই নিরানব্বই"
).split()
assert len(BN_0_99) == 100

EN_ONES = (
    "Zero One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen "
    "Fifteen Sixteen Seventeen Eighteen Nineteen"
).split()
EN_TENS = "_ _ Twenty Thirty Forty Fifty Sixty Seventy Eighty Ninety".split()

# South Asian grouping, as amounts are written in Bangladesh: crore, lakh, thousand, hundred.
SCALES = [(10_000_000, "Crore", "কোটি"), (100_000, "Lakh", "লক্ষ"), (1000, "Thousand", "হাজার"), (100, "Hundred", "শত")]


def bn_digits(value):
    return str(value).translate(BN_DIGITS)


def to_number(value):
    """A number from 1500, "1,500", "১৫০০" or "BDT 150"; None when there is none."""
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        return value
    text = str(value).translate(EN_DIGITS).replace(",", "")
    match = re.search(r"-?\d+(?:\.\d+)?", text)
    if not match:
        return None
    number = float(match.group())
    return int(number) if number.is_integer() else number


def _en_below_100(n):
    if n < 20:
        return EN_ONES[n]
    tens, ones = divmod(n, 10)
    return EN_TENS[tens] + (f" {EN_ONES[ones]}" if ones else "")


def _words(n, below_100, scale_index):
    parts = []
    for size, en, bn in SCALES:
        count, n = divmod(n, size)
        if count:
            parts.append(f"{_words(count, below_100, scale_index)} {en if scale_index == 0 else bn}")
    if n or not parts:
        parts.append(below_100(n))
    return " ".join(parts)


def words_en(value):
    """1500 -> "One Thousand Five Hundred"; paisa are added after "and"."""
    number = to_number(value)
    if number is None:
        return None
    whole = int(number)
    text = _words(whole, _en_below_100, 0)
    paisa = round((number - whole) * 100)
    return f"{text} and {_en_below_100(paisa)} Paisa" if paisa else text


def words_bn(value):
    """1500 -> "এক হাজার পাঁচ শত"."""
    number = to_number(value)
    if number is None:
        return None
    whole = int(number)
    text = _words(whole, lambda n: BN_0_99[n], 1)
    paisa = round((number - whole) * 100)
    return f"{text} টাকা {BN_0_99[paisa]} পয়সা" if paisa else text


ERA = re.compile(r"\s*(খ্রিস্টাব্দ|খ্রিষ্টাব্দ|খ্রিঃ|খ্রি\.?|A\.?D\.?|C\.?E\.?)\s*$", re.IGNORECASE)


def parse_date(value):
    """A date from ISO text, dd/mm/yyyy, dd.mm.yyyy or dd-mm-yyyy (Bangla digits allowed)."""
    if isinstance(value, dt.datetime):
        return value.date()
    if isinstance(value, dt.date):
        return value
    if value is None:
        return None
    text = ERA.sub("", str(value).strip().translate(EN_DIGITS)).strip()
    match = re.fullmatch(r"(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?", text)
    if match:
        year, month, day = (int(part) for part in match.groups())
        return dt.date(year, month, day)
    match = re.fullmatch(r"(\d{1,2})[./-](\d{1,2})[./-](\d{4})", text)
    if match:
        day, month, year = (int(part) for part in match.groups())
        return dt.date(year, month, day)
    match = re.fullmatch(r"(\d{1,2})(?:st|nd|rd|th)?\s+([^\d\s,]+),?\s+(\d{4})", text)
    month = MONTH_NUMBERS.get(match.group(2).lower()) if match else None
    if month:
        return dt.date(int(match.group(3)), month, int(match.group(1)))
    return None


def _is_leap(year):
    return year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)


def bangla_date(value):
    """(day, month index 0-11, Bangla year) in Bangladesh's revised calendar."""
    date = parse_date(value)
    start_year = date.year if date >= dt.date(date.year, 4, 14) else date.year - 1
    offset = (date - dt.date(start_year, 4, 14)).days
    falgun = 30 if _is_leap(start_year + 1) else 29
    lengths = [31] * 6 + [30, 30, 30, 30, falgun, 30]
    month = 0
    while offset >= lengths[month]:
        offset -= lengths[month]
        month += 1
    return offset + 1, month, start_year - 593


def bangla_date_text(value):
    """2026-09-16 -> "০১ আশ্বিন ১৪৩৩"; text that is not a date comes back as it is."""
    if parse_date(value) is None:
        return str(value)
    day, month, year = bangla_date(value)
    return f"{bn_digits(f'{day:02d}')} {BN_MONTHS[month]} {bn_digits(year)}"


def gregorian_text(value, lang="en"):
    """2026-09-16 -> "১৬ সেপ্টেম্বর ২০২৬" (bn) or "16 September 2026" (en); text that is not a date comes back as it is."""
    date = parse_date(value)
    if date is None:
        return str(value)
    if lang == "bn":
        return f"{bn_digits(f'{date.day:02d}')} {GREGORIAN_BN[date.month - 1]} {bn_digits(date.year)}"
    return f"{date.day} {GREGORIAN_EN[date.month - 1]} {date.year}"


def format_date(value, layout=None, lang="en"):
    """Writes a date in a form's own layout: dd/mm/yyyy, dd.mm.yyyy, d month yyyy, bangla-digits."""
    date = parse_date(value)
    if date is None:
        return value
    layout = layout or "dd/mm/yyyy"
    if layout in ("long", "d month yyyy"):
        return gregorian_text(date, lang)
    text = (
        layout.replace("dd", f"{date.day:02d}")
        .replace("mm", f"{date.month:02d}")
        .replace("yyyy", str(date.year))
    )
    return bn_digits(text) if lang == "bn" or "bangla" in layout else text


def today():
    return dt.date.today()
