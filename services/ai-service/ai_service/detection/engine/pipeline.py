"""Detector = text -> s40 units -> A' scores -> RIVF layer (two branches).  One object per process (the model is loaded once)."""
import time

import numpy as np

from .layer import RivfLayer
from .textprep import normalize_input, s40_units

MIN_UNITS, SHORT_UNITS, MAX_UNITS = 5, 30, 3000          # calibration documents have about 100 units (about 4,400 words)


class Detector:
    def __init__(self, model_dir, calib_path, device=None, vram_fraction=None, batch_size=32):
        from .scorer import AprimeScorer
        self.layer = RivfLayer.load(calib_path)
        self.scorer = AprimeScorer(model_dir, device=device, batch_size=batch_size, vram_fraction=vram_fraction)

    def info(self):
        c = self.layer.cfg
        return dict(device=self.scorer.device, model=c["model"]["system"], layer=c["layer"], fit=c["fit"])

    def analyze_units(self, units):
        lo = self.scorer.score([u["text"] for u in units])
        return lo, self.layer.analyze(lo)

    def analyze(self, text, extra_warnings=()):
        t0 = time.time()
        text = normalize_input(text or "")
        units = s40_units(text)
        k = len(units)
        warnings = list(extra_warnings)
        if k < MIN_UNITS:
            return dict(ok=False, error=f"Văn bản quá ngắn: chỉ cắt được {k} đoạn (cần ít nhất {MIN_UNITS}, nên có ≥ {SHORT_UNITS} đoạn, khoảng 1.300 từ trở lên).", n_units=k)
        if k > MAX_UNITS:
            return dict(ok=False, error=f"Văn bản quá dài: {k} đoạn (tối đa {MAX_UNITS}, khoảng 130.000 từ).", n_units=k)
        if k < SHORT_UNITS:
            warnings.append(f"Văn bản ngắn ({k} đoạn, khoảng {sum(u['words'] for u in units)} từ). Lớp RIVF được hiệu chuẩn trên bài dài khoảng 100 đoạn; kết quả và khoảng tin cậy ở đây chưa được kiểm chứng.")
        lo, r = self.analyze_units(units)
        pi, (a, b) = r["pihat"], r["interval"]
        hmm = r["unit_post"] is not None
        out_units = [dict(idx=i, start=u["start"], end=u["end"], para=u["para"], words=u["words"], score=round(float(r["scores"][i]), 4), p=round(float(r["unit_p"][i]), 4),
                          post=(round(float(r["unit_post"][i]), 4) if hmm else None), flagged=bool(r["unit_flag"][i]), flagged_p=bool(r["unit_flag_p"][i]))
                     for i, u in enumerate(units)]
        localization = dict(method=("HMM làm mượt theo các đoạn lân cận (R90)" if hmm else "p-value so với hồ chứa bài người"), threshold=(self.layer.hmm["threshold"] if hmm else self.layer.unit_p),
                            n_flagged_hmm=int(r["unit_flag"].sum()), n_flagged_p=int(r["unit_flag_p"].sum()))
        return dict(
            ok=True, text=text, n_units=k, n_words=int(sum(u["words"] for u in units)), warnings=warnings,
            estimation=dict(pihat=pi, pihat_clipped=float(min(1.0, max(0.0, pi))), interval=[a, b], interval_clipped=[float(min(1.0, max(0.0, a))), float(min(1.0, max(0.0, b)))], level=0.95),
            decision=dict(flag=r["zk_flag"], statistic=r["zk"], threshold=r["zk_threshold"], p_value=r["zk_p_value"], alpha=r["alpha"], rho_z=r["rho_z"], meaning="chứa AI (kiểm định H0: không có AI)"),
            units=out_units, n_flagged_units=int(r["unit_flag"].sum()), localization=localization, elapsed_s=round(time.time() - t0, 2), **self.info())
