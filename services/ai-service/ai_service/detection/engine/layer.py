"""The RIVF post-hoc layer, two branches exactly as in the RIVF paper (user decision of 29/10), on the unit scores of the A' detector.  numpy + standard library only.

 unit score lo (logit[1] - logit[0] of the detector)
   -> logistic calibration                                       s = sigmoid(coef * (lo - mean) / scale + intercept)      (the "lg" system of R89, fitted on the fit table T)
   -> ESTIMATION branch (L_aff):  pihat = (mean(s) - mu0) / (mu1 - mu0)        mu0 = mean score of pure-human units, mu1 = mean score of units with ai_frac >= 0.95
                                  95% interval = [pihat - hi_err, pihat - lo_err], the 2.5% / 97.5% quantiles of the out-of-sample errors of the 60 calibration documents whose pihat is closest (kNN-60 plug-in)
   -> DECISION branch (Z_k):      mid-p value of each unit against the sorted pool of human-unit scores, z_i = Phi^-1(1 - p_i),  Z_k = sum(z_i) / sqrt(k),
                                  flag "contains AI" when Z_k > z_{1-alpha} * sqrt(1 + (k - 1) * rho_z),  alpha = 1%,  rho_z by the Hartung formula (R86)
   -> LOCALIZATION (highlighting, not a RIVF branch):  two-state HMM (0 = not AI, 1 = AI) over the s of the adjacent units of the document, emission LR = s / (1 - s), transition matrix counted on the fit documents,
                                  smoothed score m = logit of the forward-backward posterior P(AI); a unit is highlighted when m > threshold (99th percentile of the human + polish units of the fit documents).  Same code path as
                                  scripts/386_r90_hmm_localization.py.  pi-hat and Z_k above never use the smoothed scores (the smoothed units are not independent).
The numbers (pool, mu0, mu1, rho_z, kNN table) come from `tools/export_calibration.py`, the HMM constants from `tools/export_hmm.py` -> calibration/rivf_layer.json.
"""
import json
from statistics import NormalDist

import numpy as np

_ND = NormalDist()


def ppf(p):
    return np.array([_ND.inv_cdf(float(x)) for x in np.atleast_1d(p)])


def mid_p_z(pool_sorted, s):
    """RIVF eq. (4): mid-p right-tail p-value of the scores s against the sorted human pool, then z = Phi^-1(1 - p).  Returns (p, z)."""
    m = len(pool_sorted)
    ge = m - np.searchsorted(pool_sorted, s, side="left")
    p = (ge + 0.5) / (m + 1)
    return p, ppf(1 - p)


def hmm_logit(s, trans, prior, clip=(1e-6, 1 - 1e-6)):
    """forward-backward posterior log-odds of state 1 (AI) for the units of one document, in document order; s = calibrated P(AI) per unit"""
    s = np.clip(np.asarray(s, dtype=float), clip[0], clip[1]); n = len(s); Tm = np.asarray(trans, dtype=float); pi0 = np.asarray(prior, dtype=float)
    e = np.column_stack([np.ones(n), s / (1 - s)]); al = np.empty((n, 2)); be = np.ones((n, 2)); a = pi0 * e[0]; al[0] = a / a.sum()
    for t in range(1, n):
        a = (al[t - 1] @ Tm) * e[t]; al[t] = a / a.sum()
    for t in range(n - 2, -1, -1):
        b = Tm @ (e[t + 1] * be[t + 1]); be[t] = b / b.sum()
    g = al * be; g = g / g.sum(1, keepdims=True)
    return np.log(np.clip(g[:, 1], 1e-12, 1)) - np.log(np.clip(g[:, 0], 1e-12, 1))


class RivfLayer:
    def __init__(self, cfg):
        self.cfg = cfg
        c, l = cfg["calibrator"], cfg["layer"]
        self.mean, self.scale, self.coef, self.intercept = c["mean"], c["scale"], c["coef"], c["intercept"]
        self.pool = np.sort(np.asarray(cfg["pool_scores"], dtype=float))
        self.mu0, self.mu1, self.rho, self.alpha, self.knn = l["mu0"], l["mu1"], l["rho_hartung"], l["alpha"], l["knn_k"]
        self.za = _ND.inv_cdf(1 - self.alpha)
        self.oof_pihat = np.asarray(cfg["oof"]["pihat"], dtype=float)
        self.oof_err = self.oof_pihat - np.asarray(cfg["oof"]["pi_true"], dtype=float)
        self.unit_p = cfg.get("unit_flag_p", 0.01)
        self.hmm = cfg.get("hmm")

    @classmethod
    def load(cls, path):
        with open(path, encoding="utf-8") as f:
            return cls(json.load(f))

    def calibrate(self, lo):
        x = self.coef * (np.asarray(lo, dtype=float) - self.mean) / self.scale + self.intercept
        return 1.0 / (1.0 + np.exp(-x))

    def analyze(self, lo):
        s = self.calibrate(lo)
        k = len(s)
        p_unit, z = mid_p_z(self.pool, s)
        zk = float(z.sum() / np.sqrt(k))
        inflate = float(np.sqrt(1 + (k - 1) * self.rho))
        thr = self.za * inflate
        pihat = float((s.mean() - self.mu0) / (self.mu1 - self.mu0))
        j = np.argsort(np.abs(self.oof_pihat - pihat))[:self.knn]
        lo_e, hi_e = np.quantile(self.oof_err[j], [0.025, 0.975])
        flag_p = p_unit <= self.unit_p
        if self.hmm:                                              # localization: HMM over the adjacent units (R90); falls back to the p-value flag when the json has no `hmm` section
            m = hmm_logit(s, self.hmm["trans"], self.hmm["prior"], tuple(self.hmm.get("clip", (1e-6, 1 - 1e-6)))); flag = m > self.hmm["threshold"]; post = 1.0 / (1.0 + np.exp(-m))
        else:
            m, post, flag = None, None, flag_p
        return dict(
            k=k, scores=s, unit_p=p_unit, unit_flag=flag, unit_flag_p=flag_p, unit_smoothed=m, unit_post=post,
            pihat=pihat, interval=(float(pihat - hi_e), float(pihat - lo_e)),
            zk=zk, zk_threshold=float(thr), zk_p_value=float(1 - _ND.cdf(zk / inflate)), zk_flag=bool(zk > thr), rho_z=self.rho, alpha=self.alpha)
