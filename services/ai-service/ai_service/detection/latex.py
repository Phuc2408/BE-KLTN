"""Extract prose without executing TeX or resolving project/local input files.

Uses pylatexenc 2.10's parser/converter API:
https://pylatexenc.readthedocs.io/en/v2.10/latex2text/
Detector canonicalization and calibration remain unchanged.
"""
from pylatexenc import latex2text, latexwalker, macrospec

from ..errors import ApiError


class ProseConverter(latex2text.LatexNodes2Text):
    def read_input_file(self, _filename):
        # Explicitly forbid file resolution, even if converter defaults change.
        return ""


def latex_to_prose(source):
    parser_context = latexwalker.get_default_latex_context_db()
    text_context = latex2text.get_default_latex_context_db()
    macro_args = {
        **{name: "*[[{" for name in ("cite", "citep", "citet", "citealp", "citeauthor", "citeyear", "autocite", "parencite", "textcite")},
        **{name: "{" for name in ("label", "ref", "eqref", "pageref", "bibliography", "bibliographystyle", "input", "include", "url")},
        "includegraphics": "*[{", "printbibliography": "[",
    }
    discarded_environments = (
        "figure", "figure*", "table", "table*", "tabular", "tabular*", "thebibliography",
        "equation", "equation*", "align", "align*", "gather", "gather*", "displaymath",
        "tikzpicture", "verbatim", "lstlisting", "minted", "algorithm", "algorithmic",
    )
    parser_context.add_context_category(
        "detector-prose", prepend=True,
        macros=[macrospec.MacroSpec(name, args) for name, args in macro_args.items()],
    )
    text_context.add_context_category(
        "detector-prose", prepend=True,
        macros=[latex2text.MacroTextSpec(name, discard=True) for name in macro_args],
        environments=[latex2text.EnvironmentTextSpec(name, discard=True) for name in discarded_environments],
    )
    try:
        nodes, _, _ = latexwalker.LatexWalker(
            source, latex_context=parser_context, tolerant_parsing=False,
        ).get_latex_nodes()
        # When a full document is supplied, exclude its preamble and definitions.
        documents = [node for node in nodes if isinstance(node, latexwalker.LatexEnvironmentNode)
                     and node.environmentname == "document"]
        if documents:
            nodes = documents[0].nodelist
        text = ProseConverter(latex_context=text_context, math_mode="remove", keep_comments=False).nodelist_to_text(nodes)
    except (latexwalker.LatexWalkerParseError, RecursionError, ValueError):
        raise ApiError(400, "VALIDATION_FAILED", "LaTeX could not be parsed; scan a complete fragment or upload clean TXT/PDF") from None
    warnings = [
        "The text was extracted from the current LaTeX file without math, citations, tables, figures and commands. "
        "Check the highlighted text below, since custom macros may not be extracted correctly. "
        "Input/include files are not read; this is not an analysis of the whole project.",
    ]
    return text, warnings
