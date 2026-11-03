import unittest
from unittest.mock import patch

from ai_service.detection.latex import ProseConverter, latex_to_prose


class LatexTests(unittest.TestCase):
    def test_fragment_preserves_unicode_and_nested_prose(self):
        text, warnings = latex_to_prose(r"The \textit{new \textbf{method}} explains \% and caf\'e without $x=y$.")
        self.assertIn("new method", text)
        self.assertIn("café", text)
        self.assertIn("%", text)
        self.assertNotIn("x=y", text)
        self.assertTrue(warnings)

    def test_input_and_include_never_read_external_files(self):
        with patch.object(ProseConverter, "read_input_file", side_effect=AssertionError("External files must not be read")):
            text, _ = latex_to_prose(r"Before. \input{/etc/passwd} \include{chapter} After.")
        self.assertIn("Before.", text)
        self.assertIn("After.", text)
        self.assertNotIn("passwd", text)


if __name__ == "__main__":
    unittest.main()
