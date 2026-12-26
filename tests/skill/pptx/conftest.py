"""The layout tests build pages of filler text, so they switch the content checks off;
test_evidence.py switches them back on. A new deck draws its design at random, so these tests name
one: `classic` unless PPTX_TEST_DESIGN says another. test_style.py covers the drawn designs."""
import os

os.environ.setdefault('PPTX_CONTENT_CHECKS', 'off')
os.environ.setdefault('PPTX_TEST_DESIGN', 'classic')
