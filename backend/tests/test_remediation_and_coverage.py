import shutil
import uuid
from pathlib import Path

import pytest

from backend.app.config import settings
from backend.app.db.mongo import db
from backend.app.models.finding import FindingStatusEnum
from backend.app.models.scan import ModuleStatusEnum
from backend.app.services.orchestrator import ScanOrchestrator
from backend.app.services.remediation_service import RemediationService
from backend.app.services.risk_scoring import calculate_risk_score


def _cleanup_scan(scan_id: str):
    db.scans.delete_many({"id": scan_id})
    db.findings.delete_many({"scan_id": scan_id})
    db.ai_reviews.delete_many({"scan_id": scan_id})
    for path in (
        settings.WORKSPACES_DIR / scan_id,
        settings.WORKSPACES_DIR / f"{scan_id}_remediated",
        settings.WORKSPACES_DIR / f"{scan_id}_remediation_history",
    ):
        if path.exists():
            shutil.rmtree(path, ignore_errors=True)
    for file_p in (
        settings.REPORTS_DIR / f"{scan_id}_remediated.zip",
        settings.REPORTS_DIR / f"security_report_{scan_id}.pdf",
    ):
        if file_p.exists():
            file_p.unlink()


def test_risk_score_recalculation_and_breakdown():
    findings = [
        {"severity": "CRITICAL", "status": "OPEN"},
        {"severity": "HIGH", "status": "FIX_SUGGESTED"},
        {"severity": "MEDIUM", "status": "VERIFIED"},        # excluded
        {"severity": "LOW", "status": "FALSE_POSITIVE"},     # excluded
        {"severity": "HIGH", "status": "IGNORED"},           # excluded
    ]
    score, breakdown, active = calculate_risk_score(findings)
    # 1 CRITICAL (25) + 1 HIGH (10) = 35.0
    assert score == 35.0
    assert active["CRITICAL"] == 1
    assert active["HIGH"] == 1
    assert active["MEDIUM"] == 0
    assert breakdown["raw_score"] == 35.0
    assert breakdown["excluded_counts"]["VERIFIED"] == 1
    assert breakdown["excluded_counts"]["FALSE_POSITIVE"] == 1
    assert breakdown["excluded_counts"]["IGNORED"] == 1

    # Cap at 100.0
    many = [{"severity": "CRITICAL", "status": "OPEN"} for _ in range(6)]
    capped_score, capped_breakdown, _ = calculate_risk_score(many)
    assert capped_breakdown["raw_score"] == 150.0
    assert capped_score == 100.0


def test_zero_fixes_applied_when_none_approved(tmp_path):
    scan_id = f"scan-zero-{uuid.uuid4().hex[:6]}"
    ws = settings.WORKSPACES_DIR / scan_id
    ws.mkdir(parents=True, exist_ok=True)
    orig_code = "AWS_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE'\n"
    (ws / "config.py").write_text(orig_code, encoding="utf-8")

    db.scans.insert_one({
        "id": scan_id,
        "scan_id": scan_id,
        "project_name": "ZeroFix",
        "workspace_path": str(ws),
        "status": "COMPLETED",
        "summary": {"total_findings": 1, "critical": 1, "risk_score": 25.0},
    })
    db.findings.insert_one({
        "id": "f-zero-1",
        "scan_id": scan_id,
        "title": "Exposed AWS Key",
        "severity": "CRITICAL",
        "rule_id": "GITLEAKS-AWS-KEY",
        "file_path": "config.py",
        "line_number": 1,
        "code_snippet": orig_code.strip(),
        "status": FindingStatusEnum.FIX_SUGGESTED.value,  # Not approved
    })

    try:
        res = RemediationService.apply_all_fixes(scan_id)
        assert res["success"] is False
        assert res["status"] == "NO_APPROVED_FIXES"
        assert res["fixes_applied_count"] == 0
        assert res["files_modified"] == []
        assert res["risk_score"] == 25.0
        assert (ws / "config.py").read_text(encoding="utf-8") == orig_code
    finally:
        _cleanup_scan(scan_id)



def test_partial_remediation_and_original_preservation_and_rollback():
    scan_id = f"scan-part-{uuid.uuid4().hex[:6]}"
    ws = settings.WORKSPACES_DIR / scan_id
    ws.mkdir(parents=True, exist_ok=True)
    orig_app = (
        "import os\n"
        "AWS_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE'\n"
        "def run_cmd(host):\n"
        "    import os\n"
        "    os.system(f'ping -c 1 {host}')\n"
    )
    (ws / "app.py").write_text(orig_app, encoding="utf-8")

    db.scans.insert_one({
        "id": scan_id,
        "scan_id": scan_id,
        "project_name": "PartialRepo",
        "workspace_path": str(ws),
        "status": "COMPLETED",
        "config": {"sast": True, "secret_scanning": True, "dependency_scanning": False, "llm_governance": False},
        "summary": {"total_findings": 2, "critical": 1, "high": 1, "risk_score": 35.0},
    })
    db.findings.insert_many([
        {
            "id": "f-part-1",
            "scan_id": scan_id,
            "title": "AWS Access Key ID Detected",
            "severity": "CRITICAL",
            "scanner": "Gitleaks Secret Scanner",
            "rule_id": "GITLEAKS-AWS-KEY",
            "file_path": "app.py",
            "line_number": 2,
            "code_snippet": "AWS_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE'",
            "status": FindingStatusEnum.APPROVED.value,
        },
        {
            "id": "f-part-2",
            "scan_id": scan_id,
            "title": "Command Injection",
            "severity": "HIGH",
            "scanner": "Semgrep AST Rules",
            "rule_id": "PY-CMD-INJ",
            "file_path": "app.py",
            "line_number": 5,
            "code_snippet": "os.system(f'ping -c 1 {host}')",
            "status": FindingStatusEnum.OPEN.value,  # NOT approved
        },
    ])

    try:
        res = RemediationService.apply_all_fixes(scan_id)
        assert res["success"] is True
        assert res["fixes_applied_count"] == 1
        assert "f-part-1" in res["verified_finding_ids"]
        assert res["risk_score"] > 0.0  # f-part-2 (HIGH) remains active -> 10.0

        # Original repo untouched
        assert (ws / "app.py").read_text(encoding="utf-8") == orig_app
        # Separate remediated workspace copy modified
        rem_ws = Path(res["remediated_workspace_path"])
        assert rem_ws != ws
        assert "AKIAIOSFODNN7EXAMPLE" not in (rem_ws / "app.py").read_text(encoding="utf-8")

        f1 = db.findings.find_one({"id": "f-part-1", "scan_id": scan_id})
        f2 = db.findings.find_one({"id": "f-part-2", "scan_id": scan_id})
        assert f1["status"] == FindingStatusEnum.VERIFIED.value
        assert f2["status"] == FindingStatusEnum.OPEN.value

        # Rollback restores remediated workspace & finding states
        rb = RemediationService.rollback_changes(scan_id, change_id=res["change_id"])
        assert rb["success"] is True
        assert (rem_ws / "app.py").read_text(encoding="utf-8") == orig_app
        f1_after = db.findings.find_one({"id": "f-part-1", "scan_id": scan_id})
        assert f1_after["status"] == FindingStatusEnum.APPROVED.value
        assert rb["risk_score"] >= 35.0
    finally:
        _cleanup_scan(scan_id)



def test_failed_remediation_when_patch_cannot_apply():
    scan_id = f"scan-failrem-{uuid.uuid4().hex[:6]}"
    ws = settings.WORKSPACES_DIR / scan_id
    ws.mkdir(parents=True, exist_ok=True)
    (ws / "clean.py").write_text("x = 1\n", encoding="utf-8")

    db.scans.insert_one({
        "id": scan_id,
        "scan_id": scan_id,
        "project_name": "FailRemed",
        "workspace_path": str(ws),
        "status": "COMPLETED",
        "summary": {"total_findings": 1, "high": 1, "risk_score": 10.0},
    })
    db.findings.insert_one({
        "id": "f-missing-1",
        "scan_id": scan_id,
        "title": "Nonexistent Target",
        "severity": "HIGH",
        "rule_id": "CUSTOM-RULE",
        "file_path": "does_not_exist.py",
        "line_number": 10,
        "code_snippet": "missing()",
        "status": FindingStatusEnum.APPROVED.value,
    })

    try:
        res = RemediationService.apply_all_fixes(scan_id)
        assert res["success"] is False
        assert res["status"] == "FAILED"
        assert res["fixes_applied_count"] == 0
        assert "f-missing-1" in res["failed_finding_ids"]
        assert res["risk_score"] == 10.0
        f_doc = db.findings.find_one({"id": "f-missing-1", "scan_id": scan_id})
        assert f_doc["status"] == FindingStatusEnum.FAILED.value
    finally:
        _cleanup_scan(scan_id)



def test_failed_verification_marks_finding_failed():
    scan_id = f"scan-failver-{uuid.uuid4().hex[:6]}"
    ws = settings.WORKSPACES_DIR / scan_id
    ws.mkdir(parents=True, exist_ok=True)
    (ws / "app.py").write_text("AWS_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE'\n", encoding="utf-8")

    db.scans.insert_one({
        "id": scan_id,
        "scan_id": scan_id,
        "project_name": "FailVerify",
        "workspace_path": str(ws),
        "status": "COMPLETED",
        "summary": {"total_findings": 1, "critical": 1, "risk_score": 25.0},
    })
    db.findings.insert_one({
        "id": "f-ver-1",
        "scan_id": scan_id,
        "title": "AWS Key",
        "severity": "CRITICAL",
        "scanner": "Gitleaks Secret Scanner",
        "rule_id": "GITLEAKS-AWS-KEY",
        "file_path": "app.py",
        "line_number": 1,
        "code_snippet": "AWS_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE'",
        "status": FindingStatusEnum.APPROVED.value,
    })

    def _failing_verifier(_path, _sid, _cfg):
        raise RuntimeError("Simulated verifier crash")

    try:
        res = RemediationService.apply_all_fixes(scan_id, verifier=_failing_verifier)
        assert res["success"] is False
        assert res["status"] == "FAILED"
        assert "f-ver-1" in res["failed_finding_ids"]
        assert res["verified_finding_ids"] == []
        f_doc = db.findings.find_one({"id": "f-ver-1", "scan_id": scan_id})
        assert f_doc["status"] == FindingStatusEnum.FAILED.value
        assert res["risk_score"] == 25.0
    finally:
        _cleanup_scan(scan_id)



@pytest.mark.anyio
async def test_skipped_modules_and_file_coverage_reporting():
    scan_id = f"scan-cov-{uuid.uuid4().hex[:6]}"
    ws = settings.WORKSPACES_DIR / scan_id
    ws.mkdir(parents=True, exist_ok=True)
    (ws / "ok.py").write_text("def add(a, b):\n    return a + b\n", encoding="utf-8")
    (ws / "broken.py").write_text("def bad(\n", encoding="utf-8")
    (ws / "logo.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    (ws / "package-lock.json").write_text("{}", encoding="utf-8")

    db.scans.insert_one({
        "id": scan_id,
        "scan_id": scan_id,
        "project_name": "CoverageRepo",
        "input_type": "ZIP",
        "source_identifier": "cov.zip",
        "workspace_path": str(ws),
        "status": "QUEUED",
        "config": {
            "sast": True,
            "secret_scanning": True,
            "dependency_scanning": True,
            "dast": False,
            "llm_governance": False,
            "ai_code_review": False,
        },
    })

    try:
        await ScanOrchestrator.run_analysis_pipeline(scan_id, ws)
        scan = db.scans.find_one({"id": scan_id})
        assert scan["module_dast"]["status"] == ModuleStatusEnum.SKIPPED.value
        assert scan["module_governance"]["status"] == ModuleStatusEnum.SKIPPED.value
        assert scan["module_dependencies"]["status"] == ModuleStatusEnum.NOT_APPLICABLE.value
        assert scan["module_sast"]["status"] == ModuleStatusEnum.ISSUES_FOUND.value

        cov = scan["summary"]["file_coverage"]
        assert cov["total_discovered_files"] == 4
        assert cov["eligible_files"] == 2
        assert cov["successfully_analyzed_files"] == 1
        assert cov["failed_files"] == 1
        assert cov["skipped_files"] == 2
        assert cov["skip_reasons"]["binary_or_media_extension"] == 1
        assert cov["skip_reasons"]["lockfile_or_minified"] == 1
        assert scan["summary"]["risk_score"] > 0.0
    finally:
        _cleanup_scan(scan_id)



def test_verification_detects_newly_introduced_issues():
    scan_id = f"scan-reg-{uuid.uuid4().hex[:6]}"
    ws = settings.WORKSPACES_DIR / scan_id
    ws.mkdir(parents=True, exist_ok=True)
    (ws / "app.py").write_text("AWS_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE'\n", encoding="utf-8")

    db.scans.insert_one({
        "id": scan_id,
        "scan_id": scan_id,
        "project_name": "RegressionCheckRepo",
        "input_type": "ZIP",
        "source_identifier": "reg.zip",
        "workspace_path": str(ws),
        "status": "COMPLETED",
        "summary": {"total_findings": 1, "critical": 1, "risk_score": 25.0},
    })
    db.findings.insert_one({
        "id": "f-orig-1",
        "scan_id": scan_id,
        "title": "AWS Key",
        "severity": "CRITICAL",
        "scanner": "Gitleaks Secret Scanner",
        "rule_id": "GITLEAKS-AWS-KEY",
        "file_path": "app.py",
        "line_number": 1,
        "code_snippet": "AWS_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE'",
        "status": FindingStatusEnum.APPROVED.value,
    })

    def _verifier_with_regression(_path, _sid, _cfg):
        # Original secret was removed, but a new HIGH issue appeared
        return [{
            "title": "Newly introduced eval",
            "severity": "HIGH",
            "scanner": "Bandit SAST",
            "rule_id": "B307",
            "file_path": "app.py",
            "line_number": 2,
            "code_snippet": "eval(user_input)",
        }]

    try:
        res = RemediationService.apply_all_fixes(scan_id, verifier=_verifier_with_regression)
        assert "f-orig-1" in res["verified_finding_ids"]
        assert res["verification"]["verification_status"] == "ISSUES_REMAINING"
        assert res["verification"]["newly_introduced_count"] == 1
        assert res["verification"]["newly_introduced_issues"][0]["rule_id"] == "B307"
        assert res["verification"]["resolved_issues_count"] == 1
        assert res["verification"]["remaining_issues_count"] == 1
        # Original CRITICAL (25) verified, replaced by new HIGH (10)
        assert res["risk_score"] == 10.0
    finally:
        _cleanup_scan(scan_id)


def test_workspace_restore_from_saved_zip_when_original_dir_missing():
    import zipfile

    scan_id = f"scan-rst-{uuid.uuid4().hex[:6]}"
    zip_path = settings.UPLOADS_DIR / f"{scan_id}_sample.zip"
    with zipfile.ZipFile(zip_path, "w") as zf:
        zf.writestr("main.py", "AWS_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE'\n")

    db.scans.insert_one({
        "id": scan_id,
        "scan_id": scan_id,
        "project_name": "RestoreZipRepo",
        "input_type": "ZIP",
        "source_identifier": "sample.zip",
        "workspace_path": "/nonexistent/remote/workspace",
        "status": "COMPLETED",
        "summary": {"total_findings": 1, "critical": 1, "risk_score": 25.0},
    })
    db.findings.insert_one({
        "id": "f-rst-1",
        "scan_id": scan_id,
        "title": "AWS Key",
        "severity": "CRITICAL",
        "scanner": "Gitleaks Secret Scanner",
        "rule_id": "GITLEAKS-AWS-KEY",
        "file_path": "main.py",
        "line_number": 1,
        "code_snippet": "AWS_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE'",
        "status": FindingStatusEnum.APPROVED.value,
    })

    try:
        res = RemediationService.apply_all_fixes(scan_id, verifier=lambda _p, _s, _c: [])
        assert res["success"] is True
        assert "f-rst-1" in res["verified_finding_ids"]
        restored_ws = settings.WORKSPACES_DIR / scan_id
        assert restored_ws.exists()
        rem_ws = settings.WORKSPACES_DIR / f"{scan_id}_remediated"
        assert "os.getenv('AWS_ACCESS_KEY_ID', '')" in (rem_ws / "main.py").read_text(encoding="utf-8")
    finally:
        if zip_path.exists():
            zip_path.unlink()
        _cleanup_scan(scan_id)

