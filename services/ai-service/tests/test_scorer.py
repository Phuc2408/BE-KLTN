import contextlib
import types
import unittest
from unittest.mock import Mock

import numpy as np

from ai_service.detection.engine.scorer import AprimeScorer


class OOM(Exception):
    pass


class Enc(dict):
    def to(self, _device):
        return self


class Logits:
    def float(self):
        return self

    def __getitem__(self, _key):
        return self

    def __sub__(self, _other):
        return self

    def cpu(self):
        return self

    def numpy(self):
        return np.array([0.0])


class ScorerTests(unittest.TestCase):
    def test_single_unit_oom_after_successful_batch_exits_instead_of_retrying_forever(self):
        scorer = AprimeScorer.__new__(AprimeScorer)
        scorer.torch = types.SimpleNamespace(no_grad=contextlib.nullcontext, OutOfMemoryError=OOM)
        scorer.device, scorer.batch_size = "cpu", 1
        scorer.tok = Mock(return_value=Enc())
        scorer.model = Mock(side_effect=[types.SimpleNamespace(logits=Logits()), OOM("out of memory")])
        with self.assertRaises(OOM):
            scorer.score(["first", "second"])
        self.assertEqual(scorer.model.call_count, 2)


if __name__ == "__main__":
    unittest.main()
