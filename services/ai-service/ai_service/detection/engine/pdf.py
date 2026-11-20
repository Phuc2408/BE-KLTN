"""Best-effort PDF -> text for the demo (pypdf, pure Python).  The detector was trained on clean paper text, so PDF extraction noise (hyphenation, columns, formulas, tables) can raise false flags.
The result is a text with blank lines between paragraphs, ready for `textprep.s40_units`; everything after a "References" heading is dropped."""
import io
import re

_REF = re.compile(r"^\s*(\d+\.?\s*)?(references|bibliography|works cited)\s*$", re.I)


def pdf_to_text(data: bytes):
    """-> (text, warnings)"""
    from pypdf import PdfReader
    reader = PdfReader(io.BytesIO(data))
    lines, warn = [], []
    for page in reader.pages:
        t = page.extract_text() or ""
        lines += t.split("\n") + [""]
    if not any(l.strip() for l in lines):
        return "", ["No text could be read from the PDF (it may be a scanned image; OCR is needed)."]
    kept = []
    for l in lines:
        if _REF.match(l):
            warn.append("The references were cut off (from the 'References' line on).")
            break
        kept.append(l.rstrip())
    longest = max((len(l) for l in kept), default=0) or 1
    paras, cur = [], ""
    for l in kept:
        s = l.strip()
        if not s:
            if cur:
                paras.append(cur); cur = ""
            continue
        if cur.endswith("-") and not cur.endswith(" -") and s[:1].islower():
            cur = cur[:-1] + s                                    # hyphenated word at a line break
        elif cur and re.search(r"[.!?]$", cur) and len(cur) < 0.6 * longest and s[:1].isupper():
            paras.append(cur); cur = s                            # a short last line of a paragraph
        else:
            cur = (cur + " " + s) if cur else s
    if cur:
        paras.append(cur)
    warn.append("Text extracted from a PDF can contain noise (columns, math, tables, headers and footers); check it, or paste clean text for a more reliable result.")
    return "\n\n".join(paras), warn
