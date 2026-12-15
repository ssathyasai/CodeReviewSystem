from typing import Any, Dict, Iterable, Tuple

RISK_WEIGHTS: Dict[str, float] = {
    "CRITICAL": 25.0,
    "HIGH": 10.0,
    "MEDIUM": 4.0,
    "LOW": 1.0,
    "INFO": 0.0,
}

RISK_FORMULA = "min(100.0, critical*25 + high*10 + medium*4 + low*1)"

INACTIVE_FINDING_STATUSES = {"VERIFIED", "FALSE_POSITIVE", "IGNORED", "RESOLVED"}


def _get_field(item: Any, key: str, default: Any = None) -> Any:
    if isinstance(item, dict):
        return item.get(key, default)
    return getattr(item, key, default)


def calculate_risk_score(findings: Iterable[Any]) -> Tuple[float, Dict[str, Any], Dict[str, int]]:
    """
    Computes dynamic risk score and breakdown from active (non-verified, non-ignored,
    non-false-positive) findings using documented severity weights.
    """
    active_counts = {"CRITICAL": 0, "HIGH": 0, "MEDIUM": 0, "LOW": 0, "INFO": 0}
    excluded_counts = {"VERIFIED": 0, "FALSE_POSITIVE": 0, "IGNORED": 0, "RESOLVED": 0}

    for f in findings:
        status = str(_get_field(f, "status", "OPEN") or "OPEN").upper()
        is_fp = bool(_get_field(f, "is_false_positive", False))
        if is_fp:
            status = "FALSE_POSITIVE"

        if status in INACTIVE_FINDING_STATUSES:
            excluded_counts[status] = excluded_counts.get(status, 0) + 1
            continue

        sev = str(_get_field(f, "severity", "INFO") or "INFO").upper()
        if sev not in active_counts:
            sev = "INFO"
        active_counts[sev] += 1

    raw_score = sum(active_counts[sev] * RISK_WEIGHTS[sev] for sev in active_counts)
    final_score = round(min(100.0, raw_score), 1)

    breakdown = {
        "formula": RISK_FORMULA,
        "weights": dict(RISK_WEIGHTS),
        "active_counts": active_counts,
        "excluded_counts": excluded_counts,
        "raw_score": round(raw_score, 1),
        "capped_at": 100.0,
        "final_score": final_score,
    }
    return final_score, breakdown, active_counts


def compute_quality_grade(
    risk_score: float,
    active_counts: Dict[str, int],
    has_failed_modules: bool = False,
) -> str:
    """Computes an honest quality grade from actual risk score and module completion."""
    if has_failed_modules:
        return "Incomplete"
    critical = active_counts.get("CRITICAL", 0)
    active_total = sum(active_counts.values())
    if active_total == 0 and risk_score == 0.0:
        return "A"
    if risk_score <= 10.0 and critical == 0:
        return "A-"
    if risk_score <= 25.0 and critical == 0:
        return "B"
    if risk_score <= 50.0:
        return "C"
    if risk_score <= 75.0:
        return "D"
    return "F"
