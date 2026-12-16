from pathlib import Path
from backend.app.services.sast_engine import SastEngine
from backend.app.models.finding import FindingCategoryEnum, SeverityEnum

def test_sast_on_vulnerable_project(tmp_path):
    app_file = tmp_path / "app.py"
    app_file.write_text(
        'AWS_ACCESS_KEY_ID = "AKIAIOSFODNN7EXAMPLE"\n'
        'AWS_SECRET_ACCESS_KEY = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"\n'
        'def get_user(user_id):\n'
        '    query = f"SELECT * FROM users WHERE id = \'{user_id}\' AND active = 1"\n'
        '    return query\n'
    )
    reqs_file = tmp_path / "requirements.txt"
    reqs_file.write_text("pyyaml==5.3.1\nurllib3==1.26.5\n")

    findings = SastEngine.run_sast(tmp_path, "test-scan-123")
    
    assert len(findings) > 0
    rule_ids = {f.rule_id for f in findings}
    
    # Check that key vulnerabilities were identified
    assert any("SQLI" in r or "89" in str(r) for r in rule_ids)
    assert any("AWS" in r or "GITLEAKS" in r for r in rule_ids)
    assert any("CVE" in f.rule_id or "VULN" in str(f.category) for f in findings)


def test_secret_detection_and_masking(tmp_path):
    secret_file = tmp_path / "credentials.py"
    secret_file.write_text("AWS_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE'\n")

    findings = SastEngine._run_secret_scanner(tmp_path, "scan-sec")
    assert len(findings) >= 1
    assert findings[0].severity == SeverityEnum.CRITICAL
    assert "AKIA" in findings[0].code_snippet
    assert "***" in findings[0].code_snippet


def test_code_quality_and_linting_checks(tmp_path):
    # File with syntax error
    bad_syntax_file = tmp_path / "broken.py"
    bad_syntax_file.write_text("def broken_syntax(\n")

    # File with code quality issues (unused import, mutable default, zero division, unused var, high complexity)
    quality_file = tmp_path / "quality_issues.py"
    quality_file.write_text(
        "import math\n"
        "import os\n"
        "def compute(data, items=[]):\n"
        "    unused_val = 100\n"
        "    crash = 10 / 0\n"
        "    if data == 1:\n"
        "        return 1\n"
        "    elif data == 2:\n"
        "        return 2\n"
        "    elif data == 3:\n"
        "        return 3\n"
        "    elif data == 4:\n"
        "        return 4\n"
        "    elif data == 5:\n"
        "        return 5\n"
        "    elif data == 6:\n"
        "        return 6\n"
        "    elif data == 7:\n"
        "        return 7\n"
        "    elif data == 8:\n"
        "        return 8\n"
        "    elif data == 9:\n"
        "        return 9\n"
        "    elif data == 10:\n"
        "        return 10\n"
        "    elif data == 11:\n"
        "        return 11\n"
        "    return 0\n"
    )

    findings = SastEngine._run_code_quality_and_lint(tmp_path, "scan-qual")
    rule_ids = {f.rule_id for f in findings}
    
    assert "CODE-SYNTAX-ERROR" in rule_ids
    assert "CODE-MUTABLE-DEFAULT" in rule_ids
    assert "CODE-ZERO-DIVISION" in rule_ids
    assert "CODE-UNUSED-IMPORT" in rule_ids
    assert "CODE-UNUSED-VARIABLE" in rule_ids
    assert "CODE-HIGH-COMPLEXITY" in rule_ids


def test_sast_ssrf_and_access_control(tmp_path):
    vuln_file = tmp_path / "api_routes.py"
    vuln_file.write_text(
        "import requests\n"
        "import random\n"
        "def fetch_remote(request):\n"
        "    res = requests.get(request.args['url'])\n"
        "    token = random.random()\n"
        "    user = User.objects.get(id=request.GET['id'])\n"
        "    admin_pass = 'admin'\n"
        "    return res.text\n"
    )

    findings = SastEngine._run_pattern_rules(tmp_path, "scan-ssrf")
    rule_ids = {f.rule_id for f in findings}

    assert "SEC-SSRF-UNVALIDATED" in rule_ids
    assert "SEC-IDOR-QUERY" in rule_ids
    assert "SEC-WEAK-RNG-AUTH" in rule_ids
    assert "SEC-DEFAULT-CREDENTIALS" in rule_ids


def test_cross_analyzer_deduplication_and_documented_confidence():
    from backend.app.models.finding import Finding, ScannerTypeEnum

    # Bare Finding defaults to UNKNOWN confidence instead of fabricating HIGH
    bare = Finding(
        id="f-bare",
        scan_id="s-dedup",
        title="Custom Finding",
        description="No confidence passed",
        severity=SeverityEnum.LOW,
        scanner=ScannerTypeEnum.MULTI_LANG_SAST,
        rule_id="CUSTOM-NO-CONF",
    )
    assert bare.confidence == "UNKNOWN"

    # Two analyzers report identical issue on app.py:10 (same CWE-78) -> grouped
    f_bandit = Finding(
        id="f-b1",
        scan_id="s-dedup",
        title="subprocess call with shell=True",
        description="Bandit shell injection",
        severity=SeverityEnum.HIGH,
        category=FindingCategoryEnum.INJECTION,
        scanner=ScannerTypeEnum.BANDIT,
        rule_id="BANDIT-B602",
        file_path="./app.py",
        line_number=10,
        cwe_ids=["CWE-78"],
        confidence="HIGH",
    )
    f_sast = Finding(
        id="f-s1",
        scan_id="s-dedup",
        title="Command Injection via shell=True",
        description="SAST shell injection",
        severity=SeverityEnum.CRITICAL,
        category=FindingCategoryEnum.INJECTION,
        scanner=ScannerTypeEnum.MULTI_LANG_SAST,
        rule_id="PY-CMD-INJECTION",
        file_path="app.py",
        line_number=10,
        cwe_ids=["CWE-78"],
    )

    # Distinct finding on the SAME line (different CWE & rule) -> preserved
    f_distinct_rule = Finding(
        id="f-s2",
        scan_id="s-dedup",
        title="Unused Variable 'cmd'",
        description="Unused local variable",
        severity=SeverityEnum.LOW,
        category=FindingCategoryEnum.CODE_QUALITY,
        scanner=ScannerTypeEnum.CODE_QUALITY_LINTER,
        rule_id="CODE-UNUSED-VARIABLE",
        file_path="app.py",
        line_number=10,
        cwe_ids=["CWE-561"],
    )

    # Distinct per-symbol findings with same rule_id on same line -> both preserved
    f_ui_a = Finding(
        id="f-ui-a",
        scan_id="s-dedup",
        title="Unused Import: 'sin'",
        description="Unused sin",
        severity=SeverityEnum.LOW,
        category=FindingCategoryEnum.CODE_QUALITY,
        scanner=ScannerTypeEnum.CODE_QUALITY_LINTER,
        rule_id="CODE-UNUSED-IMPORT",
        file_path="app.py",
        line_number=2,
        cwe_ids=["CWE-561"],
    )
    f_ui_b = Finding(
        id="f-ui-b",
        scan_id="s-dedup",
        title="Unused Import: 'cos'",
        description="Unused cos",
        severity=SeverityEnum.LOW,
        category=FindingCategoryEnum.CODE_QUALITY,
        scanner=ScannerTypeEnum.CODE_QUALITY_LINTER,
        rule_id="CODE-UNUSED-IMPORT",
        file_path="app.py",
        line_number=2,
        cwe_ids=["CWE-561"],
    )

    dup_block = Finding(
        id="f-dup",
        scan_id="s-dedup",
        title="Duplicate Code Block Detected",
        description="Repeated block",
        severity=SeverityEnum.LOW,
        category=FindingCategoryEnum.CODE_QUALITY,
        scanner=ScannerTypeEnum.CODE_QUALITY_LINTER,
        rule_id="CODE-DUPLICATE-BLOCK",
        file_path="other.py",
        line_number=20,
    )

    result = SastEngine._deduplicate([f_bandit, f_sast, f_distinct_rule, f_ui_a, f_ui_b, dup_block, bare])
    # 7 inputs -> f_bandit + f_sast grouped into 1 -> 6 total distinct findings
    assert len(result) == 6

    cmd_finding = next(f for f in result if "CWE-78" in f.cwe_ids)
    assert cmd_finding.severity == "CRITICAL"  # promoted to highest severity
    assert set(cmd_finding.detected_by) == {
        ScannerTypeEnum.BANDIT.value,
        ScannerTypeEnum.MULTI_LANG_SAST.value,
    }
    assert set(cmd_finding.grouped_rules) == {"BANDIT-B602", "PY-CMD-INJECTION"}

    ui_titles = {f.title for f in result if f.rule_id == "CODE-UNUSED-IMPORT"}
    assert ui_titles == {"Unused Import: 'sin'", "Unused Import: 'cos'"}

    res_by_id = {f.id: f for f in result}
    assert res_by_id["f-ui-a"].confidence == "HIGH"
    assert res_by_id["f-dup"].confidence == "LOW"
    assert res_by_id["f-bare"].confidence == "UNKNOWN"
