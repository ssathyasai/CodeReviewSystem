import shutil
import uuid
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from backend.app.config import settings
from backend.app.db.mongo import db
from backend.app.main import app
from backend.app.models.ai_review import ValidationStatusEnum
from backend.app.models.finding import Finding, FindingCategoryEnum, FindingStatusEnum, ScannerTypeEnum, SeverityEnum
from backend.app.services.ai_review_engine import AiReviewEngine
from backend.app.services.recommendation_validator import (
    assess_contextual_false_positive,
    detect_language_and_framework,
    validate_patch_recommendation,
)
from backend.app.services.remediation_service import RemediationService

client = TestClient(app)


def _cleanup_scan(scan_id: str):
    db.scans.delete_many({"id": scan_id})
    db.findings.delete_many({"scan_id": scan_id})
    db.ai_reviews.delete_many({"scan_id": scan_id})
    db.finding_feedback.delete_many({"scan_id": scan_id})
    for p in [
        settings.WORKSPACES_DIR / scan_id,
        settings.WORKSPACES_DIR / f"{scan_id}_remediated",
        settings.WORKSPACES_DIR / f"{scan_id}_remediation_history",
        settings.REPORTS_DIR / f"{scan_id}_remediated.zip",
    ]:
        if p.exists():
            if p.is_dir():
                shutil.rmtree(p, ignore_errors=True)
            else:
                p.unlink(missing_ok=True)


@pytest.mark.anyio
async def test_python_streamlit_never_gets_js_or_react_patch():
    scan_id = f"scan-st-{uuid.uuid4().hex[:6]}"
    ws = settings.WORKSPACES_DIR / scan_id
    ws.mkdir(parents=True, exist_ok=True)
    app_code = (
        "import streamlit as st\n"
        "\n"
        "def render_profile(user_name, bio_html):\n"
        "    st.title('Profile')\n"
        "    st.markdown(user_name, unsafe_allow_html=True)\n"
        "    st.markdown(f'<p>{bio_html}</p>', unsafe_allow_html=True)\n"
        "    return True\n"
    )
    (ws / "app.py").write_text(app_code, encoding="utf-8")

    f_plain = Finding(
        id="f-st-plain",
        scan_id=scan_id,
        title="Cross-Site Scripting (XSS) / Raw HTML Injection in Streamlit",
        description="unsafe_allow_html=True used on plain text",
        severity=SeverityEnum.HIGH,
        category=FindingCategoryEnum.XSS,
        scanner=ScannerTypeEnum.MULTI_LANG_SAST,
        rule_id="PY-STREAMLIT-XSS",
        file_path="app.py",
        line_number=5,
        code_snippet="st.markdown(user_name, unsafe_allow_html=True)",
    )
    f_html = Finding(
        id="f-st-html",
        scan_id=scan_id,
        title="Cross-Site Scripting (XSS) / Raw HTML Injection in Streamlit",
        description="unsafe_allow_html=True with interpolated HTML",
        severity=SeverityEnum.HIGH,
        category=FindingCategoryEnum.XSS,
        scanner=ScannerTypeEnum.MULTI_LANG_SAST,
        rule_id="PY-STREAMLIT-XSS",
        file_path="app.py",
        line_number=6,
        code_snippet="st.markdown(f'<p>{bio_html}</p>', unsafe_allow_html=True)",
    )

    try:
        summary = await AiReviewEngine.generate_code_reviews(ws, [f_plain, f_html], scan_id)
        assert len(summary.recommendations) == 2

        for rec in summary.recommendations:
            assert rec.applicable_language == "Python"
            assert rec.applicable_framework == "Streamlit"
            if rec.patch and rec.patch.suggested_code:
                sug = rec.patch.suggested_code
                assert "textContent" not in sug
                assert "DOMPurify" not in sug
                assert "<div>{" not in sug
                assert ".innerHTML" not in sug
                assert "// Use" not in sug

        plain_rec = next(r for r in summary.recommendations if r.linked_finding_id == "f-st-plain")
        assert plain_rec.validation_status == ValidationStatusEnum.VALIDATED.value
        assert plain_rec.patch is not None
        assert plain_rec.patch.suggested_code == "st.markdown(user_name)"
        # Real unified diff preserves surrounding context lines
        assert "def render_profile" in plain_rec.patch.diff_unified
        assert "st.title('Profile')" in plain_rec.patch.diff_unified

        html_rec = next(r for r in summary.recommendations if r.linked_finding_id == "f-st-html")
        assert html_rec.validation_status == ValidationStatusEnum.MANUAL_REVIEW_REQUIRED.value
        assert html_rec.patch is None
        assert html_rec.human_review_required is True
        assert "Manual review required" in (html_rec.manual_review_reason or "")
    finally:
        _cleanup_scan(scan_id)


@pytest.mark.anyio
async def test_llm_js_suggestion_for_python_file_is_rejected():
    scan_id = f"scan-rej-{uuid.uuid4().hex[:6]}"
    ws = settings.WORKSPACES_DIR / scan_id
    ws.mkdir(parents=True, exist_ok=True)
    (ws / "dashboard.py").write_text(
        "import streamlit as st\n\ndef show(msg):\n    st.markdown(f'<b>{msg}</b>', unsafe_allow_html=True)\n",
        encoding="utf-8",
    )

    finding = Finding(
        id="f-llm-bad",
        scan_id=scan_id,
        title="Cross-Site Scripting (XSS) / Raw HTML Injection in Streamlit",
        description="Raw HTML in Streamlit",
        severity=SeverityEnum.HIGH,
        category=FindingCategoryEnum.XSS,
        scanner=ScannerTypeEnum.MULTI_LANG_SAST,
        rule_id="PY-STREAMLIT-XSS",
        file_path="dashboard.py",
        line_number=4,
        code_snippet="st.markdown(f'<b>{msg}</b>', unsafe_allow_html=True)",
    )

    fake_js_llm_response = {
        "issue_explanation": "DOM XSS risk",
        "root_cause": "Unescaped HTML",
        "confidence": 0.9,
        "original_code": "st.markdown(f'<b>{msg}</b>', unsafe_allow_html=True)",
        "suggested_code": "// Use textContent\nelement.textContent = msg;\n<div>{msg}</div>",
        "explanation_of_changes": "Replaced with DOM textContent",
        "applicable_language": "JavaScript",
        "human_review_required": True,
        "safety_notes": "Check DOM output",
    }

    try:
        with patch.object(AiReviewEngine, "_call_llm_for_review", new=AsyncMock(return_value=fake_js_llm_response)):
            summary = await AiReviewEngine.generate_code_reviews(ws, [finding], scan_id)

        rec = summary.recommendations[0]
        assert rec.suggestion_source == "AI_GENERATED"
        assert rec.validation_status == ValidationStatusEnum.REJECTED.value
        assert rec.patch is None
        assert rec.human_review_required is True
        assert "Manual review required" in (rec.manual_review_reason or "")
        assert finding.suggested_fix is None

        # Even if caller passes bad JS patch directly to RemediationService, it refuses to mutate dashboard.py
        ok, err = RemediationService._apply_patch_to_file(
            ws,
            "dashboard.py",
            "st.markdown(f'<b>{msg}</b>', unsafe_allow_html=True)",
            "element.textContent = msg;",
            finding=None,
            patch_meta={"applicable_language": "JavaScript", "validation_status": "REJECTED"},
        )
        assert ok is False
        assert err is not None
        assert "st.markdown" in (ws / "dashboard.py").read_text(encoding="utf-8")
    finally:
        _cleanup_scan(scan_id)


def test_validator_rejects_placeholders_and_broken_syntax():
    py_content = "import os\n\ndef greet(name):\n    return f'hi {name}'\n"
    lang, fw = detect_language_and_framework("app.py", py_content)
    assert lang == "Python"
    assert fw == "Python Standard Library"

    # Reject placeholder / explanatory comment
    res_placeholder = validate_patch_recommendation(
        file_path="app.py",
        file_content=py_content,
        expected_language="Python",
        original_code="return f'hi {name}'",
        suggested_code="# Remediation: Manual review required",
        line_number=4,
    )
    assert res_placeholder["is_valid"] is False
    assert res_placeholder["validation_status"] == "REJECTED"

    # Reject syntax error breaking surrounding Python file
    res_syntax = validate_patch_recommendation(
        file_path="app.py",
        file_content=py_content,
        expected_language="Python",
        original_code="return f'hi {name}'",
        suggested_code="return ('hi' + ",
        line_number=4,
    )
    assert res_syntax["is_valid"] is False
    assert res_syntax["validation_status"] == "REJECTED"

    # Valid Python patch passes AST and preserves function
    res_ok = validate_patch_recommendation(
        file_path="app.py",
        file_content=py_content,
        expected_language="Python",
        original_code="return f'hi {name}'",
        suggested_code="return f'hello {name}'",
        line_number=4,
    )
    assert res_ok["is_valid"] is True
    assert res_ok["validation_status"] == "VALIDATED"
    assert "def greet(name):" in res_ok["patched_content"]


def test_secret_redaction_before_external_llm_prompt():
    raw_aws = "AKIAIOSFODNN7EXAMPLE"
    raw_openai = "sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz1234567890"
    raw_db_pw = "SuperSecretDbPass99!"
    file_scope = (
        f"import streamlit as st\n"
        f"AWS_ACCESS_KEY_ID = '{raw_aws}'\n"
        f"OPENAI_KEY = '{raw_openai}'\n"
        f"DB_URL = 'postgresql://admin:{raw_db_pw}@db.internal:5432/app'\n"
    )
    finding = Finding(
        id="f-sec-1",
        scan_id="s-redact",
        title="Hardcoded API Key",
        description=f"Exposed secret {raw_openai}",
        severity=SeverityEnum.CRITICAL,
        category=FindingCategoryEnum.SENSITIVE_DATA,
        scanner=ScannerTypeEnum.GITLEAKS,
        rule_id="GITLEAKS-OPENAI-KEY",
        file_path="streamlit_app.py",
        line_number=3,
        code_snippet=f"OPENAI_KEY = '{raw_openai}'",
    )
    prompt = AiReviewEngine._build_redacted_llm_prompt(
        finding,
        finding.code_snippet or "",
        {
            "language": "Python",
            "framework": "Streamlit",
            "imports": "import streamlit as st",
            "surrounding_scope": file_scope,
            "project_context": {"primary_language": "Python"},
        },
    )
    assert "Language: Python" in prompt
    assert "Framework: Streamlit" in prompt
    assert "import streamlit as st" in prompt
    assert raw_aws not in prompt
    assert raw_openai not in prompt
    assert raw_db_pw not in prompt
    assert "[REDACTED_" in prompt


def test_contextual_false_positive_and_feedback_api():
    scan_id = f"scan-fb-{uuid.uuid4().hex[:6]}"
    static_css_line = "st.markdown('<style>.btn{color:red;}</style>', unsafe_allow_html=True)"
    finding_obj = Finding(
        id="f-css-1",
        scan_id=scan_id,
        title="Streamlit Raw HTML",
        description="unsafe_allow_html=True",
        severity=SeverityEnum.HIGH,
        category=FindingCategoryEnum.XSS,
        scanner=ScannerTypeEnum.MULTI_LANG_SAST,
        rule_id="PY-STREAMLIT-XSS",
        file_path="ui.py",
        line_number=2,
        code_snippet=static_css_line,
    )
    fp_likely, fp_reason = assess_contextual_false_positive(
        finding_obj,
        "ui.py",
        ["import streamlit as st\n", static_css_line + "\n"],
        "Python",
        "Streamlit",
    )
    assert fp_likely is True
    assert fp_reason is not None

    # Register & authenticate user for feedback API check
    email = f"fb-{uuid.uuid4().hex[:6]}@example.com"
    reg = client.post(
        "/api/auth/register",
        json={"full_name": "Reviewer", "email": email, "password": "Password123!"},
    )
    assert reg.status_code == 201
    token = reg.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}
    owner_id = reg.json()["user"]["id"]

    db.scans.insert_one({
        "id": scan_id,
        "scan_id": scan_id,
        "owner_id": owner_id,
        "project_name": "FeedbackTest",
        "input_type": "ZIP",
        "source_identifier": "ui.zip",
        "status": "COMPLETED",
        "summary": {"total_findings": 1, "high": 1, "risk_score": 10.0},
    })
    db.findings.insert_one({
        "id": "f-css-1",
        "scan_id": scan_id,
        "owner_id": owner_id,
        "title": "Streamlit Raw HTML",
        "severity": "HIGH",
        "status": FindingStatusEnum.OPEN.value,
        "rule_id": "PY-STREAMLIT-XSS",
        "file_path": "ui.py",
        "line_number": 2,
    })
    db.ai_reviews.insert_one({
        "scan_id": scan_id,
        "owner_id": owner_id,
        "recommendations": [{
            "id": "rev-manual-1",
            "scan_id": scan_id,
            "file_path": "ui.py",
            "line_number": 2,
            "title": "Manual review item",
            "linked_finding_id": "f-css-1",
            "severity": "HIGH",
            "category": "XSS",
            "explanation_simple": "Manual review required",
            "root_cause": "Raw HTML",
            "patch": None,
            "validation_status": "MANUAL_REVIEW_REQUIRED",
            "status": "PENDING",
        }],
    })

    try:
        # Cannot approve a MANUAL_REVIEW_REQUIRED recommendation without a patch
        bad_approve = client.post(
            f"/api/scans/{scan_id}/reviews/rev-manual-1/action",
            headers=headers,
            data={"action": "APPROVE"},
        )
        assert bad_approve.status_code == 400

        # Developer marks finding as FALSE_POSITIVE via structured feedback API
        fb_resp = client.post(
            f"/api/scans/{scan_id}/findings/f-css-1/feedback",
            headers=headers,
            json={
                "feedback_type": "FALSE_POSITIVE",
                "comment": "Static CSS styling literal with no user input.",
                "mark_false_positive": True,
            },
        )
        assert fb_resp.status_code == 200
        body = fb_resp.json()
        assert body["marked_false_positive"] is True
        assert body["risk_score"] == 0.0

        updated_f = db.findings.find_one({"id": "f-css-1", "scan_id": scan_id})
        assert updated_f["status"] == FindingStatusEnum.FALSE_POSITIVE.value
        assert updated_f["user_feedback"] == "FALSE_POSITIVE"
        assert updated_f["false_positive_reason"] == "Static CSS styling literal with no user input."
    finally:
        _cleanup_scan(scan_id)


def test_distinguishes_validated_and_unverified_suggestions():
    js_content = "const el = document.getElementById('msg');\nel.innerHTML = userInput;\n"
    val_rule = validate_patch_recommendation(
        file_path="app.js",
        file_content=js_content,
        expected_language="JavaScript",
        original_code="el.innerHTML = userInput;",
        suggested_code="el.textContent = userInput;",
        llm_applicable_language="JavaScript",
        suggestion_source="RULE_BASED",
        line_number=2,
    )
    assert val_rule["is_valid"] is True
    assert val_rule["validation_status"] == "VALIDATED"

    val_ai = validate_patch_recommendation(
        file_path="app.js",
        file_content=js_content,
        expected_language="JavaScript",
        original_code="el.innerHTML = userInput;",
        suggested_code="el.textContent = DOMPurify.sanitize(userInput);",
        llm_applicable_language="JavaScript",
        suggestion_source="AI_GENERATED",
        line_number=2,
    )
    assert val_ai["is_valid"] is True
    assert val_ai["validation_status"] == "UNVERIFIED"


def test_results_artifacts_revalidate_rescan_and_binary_guard():
    scan_id = f"scan-art-{uuid.uuid4().hex[:6]}"
    rescan_id = None
    ws = settings.WORKSPACES_DIR / scan_id
    ws.mkdir(parents=True, exist_ok=True)
    (ws / "app.py").write_text("import hashlib\ndigest = hashlib.md5(b'data').hexdigest()\n", encoding="utf-8")
    (ws / "img.png").write_bytes(b"\x89PNG\r\n\x1a\n\x00\x00")

    email = f"art-{uuid.uuid4().hex[:6]}@example.com"
    reg = client.post(
        "/api/auth/register",
        json={"full_name": "Art User", "email": email, "password": "Password123!"},
    )
    assert reg.status_code == 201
    token = reg.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}
    owner_id = reg.json()["user"]["id"]

    db.scans.insert_one({
        "id": scan_id,
        "scan_id": scan_id,
        "owner_id": owner_id,
        "project_name": "ArtifactsRepo",
        "input_type": "ZIP",
        "source_identifier": "art.zip",
        "workspace_path": str(ws),
        "status": "COMPLETED",
        "summary": {
            "total_findings": 1,
            "file_coverage": {
                "skipped_file_details": [{"path": "img.png", "reason": "binary_or_media_extension"}],
            },
        },
    })
    db.ai_reviews.insert_one({
        "scan_id": scan_id,
        "owner_id": owner_id,
        "recommendations": [{
            "id": "rev-art-1",
            "scan_id": scan_id,
            "file_path": "app.py",
            "line_number": 2,
            "title": "Weak hash",
            "severity": "MEDIUM",
            "category": "WEAK_CRYPTO",
            "explanation_simple": "Use SHA-256",
            "root_cause": "MD5 is weak",
            "applicable_language": "Python",
            "suggestion_source": "RULE_BASED",
            "validation_status": "UNVERIFIED",
            "patch": {
                "id": "p-art-1",
                "file_path": "app.py",
                "line_start": 2,
                "line_end": 2,
                "original_code": "digest = hashlib.md5(b'data').hexdigest()",
                "suggested_code": "digest = hashlib.sha256(b'data').hexdigest()",
                "diff_unified": "--- a/app.py\n+++ b/app.py\n@@ -1,2 +1,2 @@\n-digest = hashlib.md5(b'data').hexdigest()\n+digest = hashlib.sha256(b'data').hexdigest()",
                "explanation": "Upgrade hash",
                "safety_notes": "Verify",
                "validation_status": "UNVERIFIED",
            },
            "status": "PENDING",
        }],
    })

    try:
        # 1. Binary guard & file status in explorer endpoints
        dir_resp = client.get(f"/api/scans/{scan_id}/directory", headers=headers)
        assert dir_resp.status_code == 200
        png_meta = next(f for f in dir_resp.json()["files"] if f["path"] == "img.png")
        assert png_meta["is_binary"] is True
        assert png_meta["analysis_status"] == "SKIPPED"

        bin_resp = client.get(f"/api/scans/{scan_id}/files/content", headers=headers, params={"file_path": "img.png"})
        assert bin_resp.status_code == 200
        assert bin_resp.json()["is_binary"] is True
        assert bin_resp.json()["content"] is None

        # 2. Revalidate upgrades Python patch to VALIDATED
        rev_resp = client.post(f"/api/scans/{scan_id}/reviews/rev-art-1/revalidate", headers=headers)
        assert rev_resp.status_code == 200
        assert rev_resp.json()["recommendation"]["validation_status"] == "VALIDATED"

        # 3. Artifacts check & downloads
        art_resp = client.get(f"/api/scans/{scan_id}/artifacts", headers=headers)
        assert art_resp.status_code == 200
        art = art_resp.json()
        assert art["original_zip_available"] is True
        assert art["modified_zip_available"] is False
        assert art["patch_file_available"] is True

        orig_dl = client.get(f"/api/scans/{scan_id}/download-original", headers=headers)
        assert orig_dl.status_code == 200

        patch_dl = client.get(f"/api/scans/{scan_id}/download-patch", headers=headers)
        assert patch_dl.status_code == 200
        assert "sha256" in patch_dl.text

        # 4. Rescan creates a new scan preserving original
        rescan_resp = client.post(f"/api/scans/{scan_id}/rescan", headers=headers)
        assert rescan_resp.status_code == 200
        rescan_id = rescan_resp.json()["scan_id"]
        assert rescan_id != scan_id
    finally:
        _cleanup_scan(scan_id)
        if rescan_id:
            _cleanup_scan(rescan_id)
        orig_zip = settings.REPORTS_DIR / f"{scan_id}_original.zip"
        if orig_zip.exists():
            orig_zip.unlink(missing_ok=True)


@pytest.mark.anyio
async def test_deterministic_python_code_quality_fixes_and_apply_delete():
    from backend.app.models.ai_review import ReviewActionEnum, SuggestionSourceEnum
    from backend.app.models.scan import InputTypeEnum, Scan, ScanStatusEnum

    scan_id = f"scan-det-{uuid.uuid4().hex[:6]}"
    ws = settings.WORKSPACES_DIR / scan_id
    ws.mkdir(parents=True, exist_ok=True)
    source = (
        "import os\n"
        "from math import sin, cos\n"
        "\n"
        "def process(x, items=[]):\n"
        "    temp_unused = 42\n"
        "    try:\n"
        "        return sin(x)\n"
        "    except:\n"
        "        return 0\n"
    )
    (ws / "quality_demo.py").write_text(source, encoding="utf-8")

    findings = [
        Finding(
            id="f-ui-1",
            scan_id=scan_id,
            title="Unused Import: 'os'",
            description="Unused import 'os' in quality_demo.py",
            severity=SeverityEnum.LOW,
            category=FindingCategoryEnum.CODE_QUALITY,
            scanner=ScannerTypeEnum.MULTI_LANG_SAST,
            rule_id="CODE-UNUSED-IMPORT",
            file_path="quality_demo.py",
            line_number=1,
            code_snippet="import os",
        ),
        Finding(
            id="f-ui-2",
            scan_id=scan_id,
            title="Unused Import: 'cos'",
            description="Unused import 'cos' from math",
            severity=SeverityEnum.LOW,
            category=FindingCategoryEnum.CODE_QUALITY,
            scanner=ScannerTypeEnum.MULTI_LANG_SAST,
            rule_id="CODE-UNUSED-IMPORT",
            file_path="quality_demo.py",
            line_number=2,
            code_snippet="from math import sin, cos",
        ),
        Finding(
            id="f-md-1",
            scan_id=scan_id,
            title="Mutable Default Argument 'items'",
            description="Mutable list default argument in process()",
            severity=SeverityEnum.MEDIUM,
            category=FindingCategoryEnum.CODE_QUALITY,
            scanner=ScannerTypeEnum.MULTI_LANG_SAST,
            rule_id="CODE-MUTABLE-DEFAULT",
            file_path="quality_demo.py",
            line_number=4,
            code_snippet="def process(x, items=[]):",
        ),
        Finding(
            id="f-uv-1",
            scan_id=scan_id,
            title="Unused Local Variable 'temp_unused'",
            description="Local variable 'temp_unused' is assigned but never used.",
            severity=SeverityEnum.LOW,
            category=FindingCategoryEnum.CODE_QUALITY,
            scanner=ScannerTypeEnum.MULTI_LANG_SAST,
            rule_id="CODE-UNUSED-VARIABLE",
            file_path="quality_demo.py",
            line_number=5,
            code_snippet="    temp_unused = 42",
        ),
        Finding(
            id="f-be-1",
            scan_id=scan_id,
            title="Broad Bare Except Block",
            description="Bare except catches SystemExit and KeyboardInterrupt.",
            severity=SeverityEnum.MEDIUM,
            category=FindingCategoryEnum.CODE_QUALITY,
            scanner=ScannerTypeEnum.MULTI_LANG_SAST,
            rule_id="CODE-BARE-EXCEPT",
            file_path="quality_demo.py",
            line_number=8,
            code_snippet="    except:",
        ),
    ]

    try:
        summary = await AiReviewEngine.generate_code_reviews(ws, findings, scan_id)
        assert len(summary.recommendations) == 5

        by_finding = {r.linked_finding_id: r for r in summary.recommendations}
        for fid in ["f-ui-1", "f-ui-2", "f-md-1", "f-uv-1", "f-be-1"]:
            rec = by_finding[fid]
            assert rec.validation_status == ValidationStatusEnum.VALIDATED.value
            assert rec.suggestion_source == SuggestionSourceEnum.DETERMINISTIC.value
            assert rec.patch is not None

        assert by_finding["f-ui-1"].patch.allow_deletion is True
        assert by_finding["f-ui-1"].patch.suggested_code == ""
        assert by_finding["f-ui-2"].patch.suggested_code == "from math import sin"
        assert "items=None" in by_finding["f-md-1"].patch.suggested_code
        assert "_ = 42" in by_finding["f-uv-1"].patch.suggested_code
        assert "except Exception as exc:" in by_finding["f-be-1"].patch.suggested_code

        # Persist scan, approve unused import deletion, and apply into isolated remediated workspace
        scan_doc = Scan(
            id=scan_id,
            project_name="det-demo",
            input_type=InputTypeEnum.ZIP,
            source_identifier="det.zip",
            status=ScanStatusEnum.COMPLETED,
            workspace_path=str(ws),
        )
        db.scans.insert_one(scan_doc.model_dump())
        db.findings.insert_many([f.model_dump() for f in findings])
        rec_delete = by_finding["f-ui-1"]
        rec_delete.status = ReviewActionEnum.APPROVE
        summary.recommendations = [
            rec_delete if r.id == rec_delete.id else r for r in summary.recommendations
        ]
        db.ai_reviews.insert_one(summary.model_dump())

        res = RemediationService.apply_all_fixes(
            scan_id, recommendation_ids=[rec_delete.id]
        )
        assert res["fixes_applied_count"] == 1
        assert "f-ui-1" in res["verified_finding_ids"]

        # Original workspace preserved, remediated copy removed `import os` cleanly
        assert "import os" in (ws / "quality_demo.py").read_text(encoding="utf-8")
        rem_text = (settings.WORKSPACES_DIR / f"{scan_id}_remediated" / "quality_demo.py").read_text(encoding="utf-8")
        assert "import os" not in rem_text
        assert "from math import sin, cos" in rem_text
    finally:
        _cleanup_scan(scan_id)


@pytest.mark.anyio
async def test_ai_review_provider_diagnostic_reported_when_key_missing():
    scan_id = f"scan-diag-{uuid.uuid4().hex[:6]}"
    ws = settings.WORKSPACES_DIR / scan_id
    ws.mkdir(parents=True, exist_ok=True)
    (ws / "complex_mod.py").write_text(
        "def huge_fn(a, b):\n    if a and b:\n        return a + b\n    return 0\n",
        encoding="utf-8",
    )
    finding = Finding(
        id="f-hc-1",
        scan_id=scan_id,
        title="High Cyclomatic Complexity in huge_fn",
        description="Function exceeds complexity threshold.",
        severity=SeverityEnum.MEDIUM,
        category=FindingCategoryEnum.CODE_QUALITY,
        scanner=ScannerTypeEnum.MULTI_LANG_SAST,
        rule_id="CODE-HIGH-COMPLEXITY",
        file_path="complex_mod.py",
        line_number=1,
        code_snippet="def huge_fn(a, b):",
    )

    try:
        summary = await AiReviewEngine.generate_code_reviews(
            ws,
            [finding],
            scan_id,
            user_settings={"ai_provider": "gemini", "gemini_api_key": "", "groq_api_key": "", "openai_api_key": ""},
        )
        assert summary.provider_status is not None
        assert "GEMINI" in summary.provider_status.upper() or "KEY" in summary.provider_status.upper()
        assert len(summary.recommendations) == 1
        rec = summary.recommendations[0]
        assert rec.validation_status == ValidationStatusEnum.MANUAL_REVIEW_REQUIRED.value
        assert rec.patch is None
        assert "Manual review required" in (rec.manual_review_reason or "")
    finally:
        _cleanup_scan(scan_id)


@pytest.mark.anyio
async def test_requirements_cve_eval_cmd_and_dynamic_model_patches_validated():
    scan_id = f"scan-valrules-{uuid.uuid4().hex[:6]}"
    ws = settings.WORKSPACES_DIR / scan_id
    ws.mkdir(parents=True, exist_ok=True)
    (ws / "requirements.txt").write_text("requests==2.25.0\n", encoding="utf-8")
    (ws / "svc.py").write_text(
        "import subprocess\n"
        "from flask import request\n"
        "def ping(host):\n"
        "    return subprocess.run(f'ping -c 1 {host}', shell=True)\n"
        "def call_llm(client):\n"
        "    res = client.chat.completions.create(model=request.args.get('model', 'gpt-4o-mini'))\n"
        "    return eval(res.choices[0].message.content)\n",
        encoding="utf-8",
    )

    findings = [
        Finding(
            id="f-req-1",
            scan_id=scan_id,
            title="Vulnerable Dependency: requests (CVE-2023-32681)",
            description="Outdated requests version.",
            severity=SeverityEnum.HIGH,
            category=FindingCategoryEnum.VULNERABLE_DEPENDENCY,
            scanner=ScannerTypeEnum.DEPENDENCY,
            rule_id="CVE-2023-32681",
            file_path="requirements.txt",
            line_number=1,
            code_snippet="requests==2.25.0",
        ),
        Finding(
            id="f-cmd-1",
            scan_id=scan_id,
            title="Command Injection in OS / Subprocess Execution",
            description="shell=True command injection.",
            severity=SeverityEnum.CRITICAL,
            category=FindingCategoryEnum.INJECTION,
            scanner=ScannerTypeEnum.MULTI_LANG_SAST,
            rule_id="PY-CMD-INJECTION",
            file_path="svc.py",
            line_number=4,
            code_snippet="return subprocess.run(f'ping -c 1 {host}', shell=True)",
        ),
        Finding(
            id="f-mod-1",
            scan_id=scan_id,
            title="LLM Governance: Unauthorized LLM Provider or Model Policy Violation",
            description="Client-controlled model.",
            severity=SeverityEnum.HIGH,
            category=FindingCategoryEnum.AI_SECURITY,
            scanner=ScannerTypeEnum.LLM_GOVERNANCE,
            rule_id="AI-UNAUTHORIZED-MODEL",
            file_path="svc.py",
            line_number=6,
            code_snippet="res = client.chat.completions.create(model=request.args.get('model', 'gpt-4o-mini'))",
        ),
        Finding(
            id="f-eval-1",
            scan_id=scan_id,
            title="LLM Governance: Unsafe Execution of LLM-Generated Output",
            description="eval() on LLM output.",
            severity=SeverityEnum.CRITICAL,
            category=FindingCategoryEnum.AI_SECURITY,
            scanner=ScannerTypeEnum.LLM_GOVERNANCE,
            rule_id="AI-UNSAFE-CODE-EXEC",
            file_path="svc.py",
            line_number=7,
            code_snippet="return eval(res.choices[0].message.content)",
        ),
    ]

    try:
        summary = await AiReviewEngine.generate_code_reviews(
            ws, findings, scan_id, user_settings={"ai_provider": "local"}
        )
        by_fid = {r.linked_finding_id: r for r in summary.recommendations}
        assert by_fid["f-req-1"].validation_status == ValidationStatusEnum.VALIDATED.value
        assert "requests>=2.31.0" in by_fid["f-req-1"].patch.suggested_code
        assert by_fid["f-cmd-1"].validation_status == ValidationStatusEnum.VALIDATED.value
        assert "shell=False" in by_fid["f-cmd-1"].patch.suggested_code
        assert by_fid["f-mod-1"].validation_status == ValidationStatusEnum.VALIDATED.value
        assert "model='gpt-4o-mini'" in by_fid["f-mod-1"].patch.suggested_code
        assert by_fid["f-eval-1"].validation_status == ValidationStatusEnum.VALIDATED.value
        assert "ast.literal_eval(" in by_fid["f-eval-1"].patch.suggested_code
    finally:
        _cleanup_scan(scan_id)
