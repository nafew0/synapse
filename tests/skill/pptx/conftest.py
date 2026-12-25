"""The layout tests build pages of filler text, so they switch the content checks off;
test_evidence.py switches them back on."""
import os

os.environ.setdefault('PPTX_CONTENT_CHECKS', 'off')
