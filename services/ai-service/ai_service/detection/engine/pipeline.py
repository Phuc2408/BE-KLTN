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
            return dict(ok=False, error=f"The text is too short: only {k} units could be cut (at least {MIN_UNITS} are needed; {SHORT_UNITS} or more, about 1,300 words, is best).", n_units=k)
        if k > MAX_UNITS:
            return dict(ok=False, error=f"The text is too long: {k} units (at most {MAX_UNITS}, about 130,000 words).", n_units=k)
        if k < SHORT_UNITS:
            warnings.append(f"Short text ({k} units, about {sum(u['words'] for u in units)} words). The RIVF layer is calibrated on papers of about 100 units; the result and confidence interval are not validated for this length.")
        lo, r = self.analyze_units(units)
        pi, (a, b) = r["pihat"], r["interval"]
        hmm = r["unit_post"] is not None
        out_units = [dict(idx=i, start=u["start"], end=u["end"], para=u["para"], words=u["words"], score=round(float(r["scores"][i]), 4), p=round(float(r["unit_p"][i]), 4),
                          post=(round(float(r["unit_post"][i]), 4) if hmm else None), flagged=bool(r["unit_flag"][i]), flagged_p=bool(r["unit_flag_p"][i]))
                     for i, u in enumerate(units)]
        localization = dict(method=("HMM smoothed over neighbouring units (R90)" if hmm else "p-value against the human-written reservoir"), threshold=(self.layer.hmm["threshold"] if hmm else self.layer.unit_p),
                            n_flagged_hmm=int(r["unit_flag"].sum()), n_flagged_p=int(r["unit_flag_p"].sum()))
        return dict(
            ok=True, text=text, n_units=k, n_words=int(sum(u["words"] for u in units)), warnings=warnings,
            estimation=dict(pihat=pi, pihat_clipped=float(min(1.0, max(0.0, pi))), interval=[a, b], interval_clipped=[float(min(1.0, max(0.0, a))), float(min(1.0, max(0.0, b)))], level=0.95),
            decision=dict(flag=r["zk_flag"], statistic=r["zk"], threshold=r["zk_threshold"], p_value=r["zk_p_value"], alpha=r["alpha"], rho_z=r["rho_z"], meaning="contains AI (test of H0: no AI)"),
            units=out_units, n_flagged_units=int(r["unit_flag"].sum()), localization=localization, elapsed_s=round(time.time() - t0, 2), **self.info())
