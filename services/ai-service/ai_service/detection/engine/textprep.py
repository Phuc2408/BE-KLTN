"""Text preparation of the project, vendored so the package has no dependency on the thesis repository.

* `canonicalize`  : external/modelA_bundle/preprocess.py (official Model A preprocessing, train AND inference).
* `split_sentences`, `_is_abbrev`, `math_ratio`, `alpha_ratio` : mixed_v2/textseg.py.
* `is_heading` (+ helpers) : mixed_v2/parse_paper.py (`_is_heading`).
* `s40_units`     : the s40 rule of scripts/85_build_units_scale.py: paragraphs are the blocks separated by blank lines, headings are skipped, sentences are gathered until
                    >= 30 words, a last piece shorter than 20 words is merged into the previous piece, pieces shorter than 20 words are dropped.
Do not edit these functions: a one-character difference changes the scores (train/inference mismatch).
"""
import re
import unicodedata

# ----------------------------------------------------------------------------- canonicalize (preprocess.py)
_GREEK = {
    "α": " alpha ", "β": " beta ", "γ": " gamma ", "δ": " delta ", "ε": " epsilon ", "ζ": " zeta ", "η": " eta ", "θ": " theta ", "ϑ": " theta ", "ι": " iota ",
    "κ": " kappa ", "λ": " lambda ", "μ": " mu ", "µ": " mu ", "ν": " nu ", "ξ": " xi ", "ο": " o ", "π": " pi ", "ϖ": " pi ", "ρ": " rho ", "ς": " sigma ", "σ": " sigma ",
    "τ": " tau ", "υ": " upsilon ", "φ": " phi ", "ϕ": " phi ", "χ": " chi ", "ψ": " psi ", "ω": " omega ",
    "Α": " Alpha ", "Β": " Beta ", "Γ": " Gamma ", "Δ": " Delta ", "∆": " Delta ", "Ε": " Epsilon ", "Ζ": " Zeta ", "Η": " Eta ", "Θ": " Theta ", "Ι": " Iota ",
    "Κ": " Kappa ", "Λ": " Lambda ", "Μ": " Mu ", "Ν": " Nu ", "Ξ": " Xi ", "Ο": " O ", "Π": " Pi ", "Ρ": " Rho ", "Σ": " Sigma ", "Τ": " Tau ",
    "Υ": " Upsilon ", "Φ": " Phi ", "Χ": " Chi ", "Ψ": " Psi ", "Ω": " Omega ",
}
_MATH = {
    "∈": " in ", "∉": " notin ", "∋": " ni ", "⊂": " subset ", "⊃": " supset ", "⊆": " subseteq ", "⊇": " supseteq ", "∪": " union ", "∩": " intersect ",
    "∀": " forall ", "∃": " exists ", "¬": " not ", "∧": " and ", "∨": " or ", "→": " -> ", "←": " <- ", "↔": " <-> ", "↦": " mapsto ", "⇒": " => ",
    "⇐": " <= ", "⇔": " <=> ", "≤": " <= ", "≥": " >= ", "≠": " != ", "≈": " approx ", "≃": " approx ", "≅": " cong ", "≡": " equiv ",
    "∞": " infinity ", "∑": " sum ", "∏": " prod ", "∫": " integral ", "√": " sqrt ", "∂": " partial ", "∇": " nabla ", "∝": " propto ",
    "×": " x ", "÷": " / ", "·": " . ", "∘": " compose ", "⊕": " oplus ", "⊗": " otimes ", "⊙": " odot ", "±": " +- ", "∓": " -+ ",
    "∅": " emptyset ", "⊥": " bot ", "⊤": " top ", "⊢": " vdash ", "⊨": " models ", "≺": " prec ", "≻": " succ ", "⌈": " ceil ",
    "⌉": " ceil ", "⌊": " floor ", "⌋": " floor ", "ℓ": "l", "ℝ": "R", "ℕ": "N", "ℤ": "Z", "ℚ": "Q", "ℂ": "C", "†": " dagger ", "∥": " || ",
    "∼": " ~ ", "⁄": "/", "⋆": " * ", "§": " section ", "‖": " || ", "⊲": " lhd ", "⊳": " rhd ", "↓": " down ", "↑": " up ",
    "⊑": " sqsubseteq ", "⊒": " sqsupseteq ", "⊓": " sqcap ", "⊔": " sqcup ", "♯": " sharp ", "♭": " flat ", "≪": " << ", "≫": " >> ",
    "⟨": " < ", "⟩": " > ", "〈": " < ", "〉": " > ", "∗": " * ", "∙": " . ", "⇑": " up ", "⇓": " down ",
    "∴": " therefore ", "∵": " because ", "∦": " nparallel ",
}
_TYPO = {
    "‘": "'", "’": "'", "‚": "'", "‛": "'", "“": '"', "”": '"', "„": '"', "‟": '"', "′": "'", "″": "''", "‴": "'''",
    "–": "-", "—": "-", "―": "-", "−": "-", "‐": "-", "‑": "-", "‒": "-",
    "•": " * ", "◦": " * ", "‣": " * ", "▪": " * ", "●": " * ",
    "…": "...", " ": " ", "­": "", "​": "", " ": " ", " ": " ", "·": ".",
}
_DIGITS = {
    "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9",
    "₀": "0", "₁": "1", "₂": "2", "₃": "3", "₄": "4", "₅": "5", "₆": "6", "₇": "7", "₈": "8", "₉": "9",
    "½": " 1/2 ", "⅓": " 1/3 ", "¼": " 1/4 ", "¾": " 3/4 ", "⅔": " 2/3 ",
}
NON_ASCII_TABLE = {**_TYPO, **_DIGITS, **_GREEK, **_MATH}
# the invisible / space characters of the original table, written with explicit escapes so that they cannot be lost when the file is edited
NON_ASCII_TABLE.pop(" ", None)
NON_ASCII_TABLE.update({" ": " ", " ": " ", " ": " ", "­": "", "​": ""})
_ASSIGN_RE = re.compile(r"::=|:=")
_ASSIGN_HOLD = "\x00ASSIGN\x00"
_SENT_PUNCT_RE = re.compile(r"[;:!?]")
_DROP_QUOTE_RE = re.compile(r"['’]")
_SPACE_PUNCT_RE = re.compile(r"[\"()\[\]{}]")
_WS_RE = re.compile(r"\s+")


def _transliterate(text):
    text = "".join(NON_ASCII_TABLE.get(c, c) for c in text)
    text = "".join(c for c in unicodedata.normalize("NFKD", text) if not unicodedata.combining(c))
    return "".join(c if ord(c) < 128 else " " for c in text)


def canonicalize(text):
    if text is None:
        return None
    text = _transliterate(str(text))
    text = _ASSIGN_RE.sub(_ASSIGN_HOLD, text)
    text = _SENT_PUNCT_RE.sub(".", text)
    text = _DROP_QUOTE_RE.sub("", text)
    text = _SPACE_PUNCT_RE.sub(" ", text)
    text = text.replace(_ASSIGN_HOLD, " := ")
    return _WS_RE.sub(" ", text).strip()


# ----------------------------------------------------------------------------- sentences (textseg.py)
_ABBREV = {
    "e.g", "i.e", "cf", "vs", "etc", "et al", "al", "fig", "figs", "eq", "eqs", "sec", "secs", "ref", "refs", "tab", "no", "vol", "pp", "ch", "app", "resp", "approx",
    "dr", "prof", "mr", "mrs", "ms", "st", "inc", "ltd", "univ", "dept", "thm", "lem", "def", "prop", "cor", "alg", "ex", "obs", "rem", "min", "max", "avg", "std", "err",
    "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
}
_SENT_END = re.compile(r'([.!?])(["\')\]]*)(\s+)')
_ALPHA = re.compile(r"[A-Za-z]")
_MATH_RE = re.compile(r"[Ͱ-Ͽ∀-⋿℀-⅏←-⇿⟰-⟿⨀-⫿±×÷√≠≤≥∈∑∏]|\$[^$]{1,200}\$|\[a-zA-Z]+")


def alpha_ratio(text):
    solid = [c for c in text if not c.isspace()]
    if not solid:
        return 0.0
    return sum(1 for c in solid if _ALPHA.match(c)) / len(solid)


def math_ratio(text):
    if not text:
        return 0.0
    return sum(len(m.group(0)) for m in _MATH_RE.finditer(text)) / len(text)


def _is_abbrev(chunk):
    tail = re.split(r"[\s(\[]", chunk.strip())[-1].lower().rstrip(".")
    if tail in _ABBREV:
        return True
    if len(tail) == 1 and tail.isalpha():
        return True
    return False


def split_sentences(text):
    """list of (start, end) offsets of the sentences, covering the whole text"""
    if not text.strip():
        return []
    spans, start = [], 0
    for m in _SENT_END.finditer(text):
        end = m.end(2)
        before = text[start:m.start(1)]
        if _is_abbrev(before):
            continue
        if m.start(1) > 0 and text[m.start(1) - 1].isdigit():
            nxt = text[m.end(3):m.end(3) + 1]
            if nxt.isdigit():
                continue
        nxt = text[m.end(3):m.end(3) + 1]
        if nxt and not (nxt.isupper() or nxt.isdigit() or nxt in "([\"'$\\"):
            continue
        if end - start < 2:
            continue
        spans.append((start, end))
        start = m.end(3)
    if start < len(text):
        spans.append((start, len(text)))
    return spans


# ----------------------------------------------------------------------------- headings (parse_paper.py)
_SECTION_PATTERNS = [
    ("Abstract", r"^abstract\b|^summary$"),
    ("Introduction", r"^introduction|^intro\b|introduction and motivation|^motivation$"),
    ("Related Work", r"related work|prior work|previous work|literature|state of the art|^related\b"),
    ("Background", r"^background|^preliminar|^notation|^definitions?$|^problem (statement|formulation|setting)"),
    ("Method", r"^method|^approach|^model\b|^framework|^algorithm|^architecture|^our |^proposed|^system\b|^design\b|^theory|^analysis of|^construction"),
    ("Experiments", r"^experiment|^evaluation|^setup|^implementation|^dataset|^simulation|^empirical|^benchmark"),
    ("Results", r"^result|^findings|^performance|^observations"),
    ("Discussion", r"^discussion|^limitation|^threats to validity|^ablation"),
    ("Conclusion", r"^conclusion|^concluding|^future work|^summary and|^final remarks"),
    ("Acknowledgments", r"^acknowledg"),
    ("References", r"^references|^bibliography|^works cited"),
    ("Appendix", r"^appendix|^supplement"),
]
_SECTION_RE = [(name, re.compile(pat, re.I)) for name, pat in _SECTION_PATTERNS]
_NUM_PREFIX = re.compile(r"^\s*((\d+(\.\d+)*)|([IVXLCDM]+)|([A-Za-z]))[\.\)]\s+")
_CAPTION_RE = re.compile(r"^\s*(figure|fig|table|tab|algorithm|alg|listing|lemma|theorem|proof|corollary|proposition|definition|remark|claim|example|equation|appendix)\.?\s*[:0-9]", re.I)
_DRAFT_RE = re.compile(r"\bdraft\b|^\s*(page\s+)?\d+\s*$|^\s*\d{1,2}\s+\w+\s+\d{4}\s*$", re.I)
_DIGIT = re.compile(r"\d")


def _clean_heading(heading):
    h = heading.strip()
    for _ in range(2):
        h2 = _NUM_PREFIX.sub("", h).strip()
        if h2 == h:
            break
        h = h2
    return h


def classify_section(heading):
    h = _clean_heading(heading).lower()
    for name, rx in _SECTION_RE:
        if rx.search(h):
            return name
    return "Other"


def is_heading(block):
    b = block.strip()
    if not b or "\n" in b:
        return False
    n_words = len(b.split())
    if n_words > 12 or len(b) > 100:
        return False
    if b.endswith((".", ",", ";")) and not _NUM_PREFIX.match(b):
        return False
    if _CAPTION_RE.match(b) or _DRAFT_RE.search(b):
        return False
    body = _clean_heading(b)
    if not body:
        return False
    if math_ratio(body) > 0.05:
        return False
    if alpha_ratio(body) < 0.80:
        return False
    if len(_DIGIT.findall(body)) > 2:
        return False
    if classify_section(b) != "Other":
        return True
    if _NUM_PREFIX.match(b) and n_words >= 2:
        return True
    letters = [c for c in body if c.isalpha()]
    if len(letters) >= 4 and all(c.isupper() for c in letters):
        return True
    words = [w for w in body.split() if w[:1].isalpha()]
    if 2 <= len(words) <= 8 and sum(1 for w in words if w[:1].isupper()) >= max(2, int(0.7 * len(words))):
        return True
    return False


# ----------------------------------------------------------------------------- s40 units (85_build_units_scale.py)
TARGET_WORDS, MIN_WORDS = 30, 20


def s40_units(text):
    """-> list of dict(start, end, para, text, words): the s40 units of a document. `text` is the raw text; `text` of a unit is canonicalized (what the detector sees)."""
    out, pos = [], 0
    for pi, blk in enumerate(text.split("\n\n")):
        st = text.find(blk, pos); pos = st + len(blk); en = pos
        if is_heading(blk):
            continue
        cur, cw, pieces = None, 0, []
        for a, b in split_sentences(blk):
            cur = (st + a) if cur is None else cur
            cw += len(blk[a:b].split())
            if cw >= TARGET_WORDS:
                pieces.append([cur, st + b, cw]); cur, cw = None, 0
        if cur is not None:
            if pieces and cw < MIN_WORDS:
                pieces[-1][1] = en; pieces[-1][2] += cw
            else:
                pieces.append([cur, en, cw])
        for a, b, w in pieces:
            if w >= MIN_WORDS:
                out.append(dict(start=a, end=b, para=pi, words=len(text[a:b].split()), text=canonicalize(re.sub(r"\s+", " ", text[a:b]).strip())))
    return out


def normalize_input(text):
    """light normalization of pasted text: NFC, unified newlines, no control characters; a text with no blank line at all is split into paragraphs at single newlines"""
    text = unicodedata.normalize("NFC", text).replace("\r\n", "\n").replace("\r", "\n")
    text = "".join(ch for ch in text if ch in "\n\t" or not unicodedata.category(ch).startswith("C")).replace("\t", " ")
    if "\n\n" not in text and "\n" in text:
        text = re.sub(r"\n+", "\n\n", text)
    return text.strip()
