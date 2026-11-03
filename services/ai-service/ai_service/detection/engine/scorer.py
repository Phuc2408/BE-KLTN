"""A' unit scorer: DeBERTa-v3-large sequence classifier, score lo = logit[1] - logit[0], max_length 256, same routine as the R82/R89 worker (`logits_of`)."""
import os
import time

import numpy as np

MAX_LENGTH = 256


class AprimeScorer:
    def __init__(self, model_dir, device=None, batch_size=32, vram_fraction=None):
        import torch
        from transformers import AutoModelForSequenceClassification, AutoTokenizer
        self.torch = torch
        self.device = device or ("cuda" if torch.cuda.is_available() else "cpu")
        if self.device == "cuda" and vram_fraction:
            torch.cuda.set_per_process_memory_fraction(float(vram_fraction))
        self.tok = AutoTokenizer.from_pretrained(model_dir, local_files_only=True)
        self.model = AutoModelForSequenceClassification.from_pretrained(model_dir, num_labels=2, dtype=torch.float32, local_files_only=True).to(self.device).eval()
        if self.device == "cuda":
            self.amp = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
        self.batch_size = batch_size

    def score(self, texts, progress=None):
        torch = self.torch
        order = np.argsort([len(t) for t in texts], kind="stable")
        res = np.zeros(len(texts), dtype=np.float64)
        bs, i, t0 = self.batch_size, 0, time.time()
        with torch.no_grad():
            while i < len(texts):
                idx = order[i:i + bs]
                try:
                    enc = self.tok([texts[j] for j in idx], truncation=True, max_length=MAX_LENGTH, padding=True, return_tensors="pt").to(self.device)
                    if self.device == "cuda":
                        with torch.autocast("cuda", dtype=self.amp):
                            lo = self.model(**enc).logits.float()
                    else:
                        lo = self.model(**enc).logits.float()
                except torch.OutOfMemoryError:
                    if self.device == "cuda":
                        torch.cuda.empty_cache()
                    if len(idx) == 1:
                        raise
                    bs = max(1, bs // 2)
                    continue
                res[idx] = (lo[:, 1] - lo[:, 0]).cpu().numpy()
                i += len(idx)
                if progress:
                    progress(i, len(texts), time.time() - t0)
        return res
