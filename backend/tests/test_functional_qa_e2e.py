import io
import shutil
import uuid
import zipfile
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.app.config import settings
from backend.app.db.mongo import db
from backend.app.main import app
from backend.app.services.ai_review_engine import AiReviewEngine
from backend.app.services.github_service import GitHubService

client = TestClient(app)


def _cleanup_user(user_id: str, scan_ids: list):
    db.users.delete_many({"id": user_id})
    db.user_settings.delete_many({"user_id": user_id})
    db.finding_feedback.delete_many({"user_id": user_id})
    for sid in scan_ids:
        db.scans.delete_many({"id": sid})
        db.findings.delete_many({"scan_id": sid})
        db.ai_reviews.delete_many({"scan_id": sid})
        for p in [
            settings.WORKSPACES_DIR / sid,
            settings.WORKSPACES_DIR / f"{sid}_remediated",
            settings.WORKSPACES_DIR / f"{sid}_remediation_history",
            settings.REPORTS_DIR / f"{sid}_remediated.zip",
            settings.REPORTS_DIR / f"{sid}_original.zip",
            settings.REPORTS_DIR / f"security_report_{sid}.pdf",
        ]:
            if p.exists():
                if p.is_dir():
                    shutil.rmtree(p, ignore_errors=True)
                else:
                    p.unlink(missing_ok=True)
        for z in settings.UPLOADS_DIR.glob(f"{sid}_*"):
            z.unlink(missing_ok=True)


def test_end_to_end_local_qa_workflow():
    """
    Controlled local QA workflow testing Authentication, ZIP upload, Discovery & Coverage,
    Modules, Python/Streamlit language compatibility, Selective Approval & Apply,
    Original repo preservation, Verification, Risk recalculation, Before/After comparison,
    Fresh PDF/JSON reporting, Modified vs Original ZIP downloads, Scan history, Error handling,
    and Missing AI provider fallback.
    """
    email = f"qa-{uuid.uuid4().hex[:6]}@example.com"
    created_scans = []

    # 1. Authentication
    reg = client.post(
        "/api/auth/register",
        json={"full_name": "QA Engineer", "email": email, "password": "StrongPassword123!"},
    )
    assert reg.status_code == 201
    user_id = reg.json()["user"]["id"]

    login = client.post("/api/auth/login", json={"email": email, "password": "StrongPassword123!"})
    assert login.status_code == 200
    token = login.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}
    assert client.get("/api/auth/me", headers=headers).status_code == 200

    try:
        # 18. Error handling: invalid ZIP rejected
        bad_zip_resp = client.post(
            "/api/scans/upload",
            headers=headers,
            files={"file": ("not_a_zip.txt", io.BytesIO(b"hello"), "text/plain")},
        )
        assert bad_zip_resp.status_code == 400

        # 3 & 4 & 5 & 6 & 20: ZIP upload with Streamlit XSS + AWS key + broken syntax + binary asset + skipped DAST
        buf = io.BytesIO()
        orig_app_py = (
            "import streamlit as st\n"
            "AWS_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE'\n"
            "def show(user_name, bio_html):\n"
            "    st.markdown(user_name, unsafe_allow_html=True)\n"
            "    st.markdown(f'<p>{bio_html}</p>', unsafe_allow_html=True)\n"
        )
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr("app.py", orig_app_py)
            zf.writestr("broken_syntax.py", "def incomplete(:\n")
            zf.writestr("logo.png", b"\x89PNG\r\n\x1a\n\x00\x00")
        buf.seek(0)

        up = client.post(
            "/api/scans/upload",
            headers=headers,
            files={"file": ("streamlit_qa.zip", buf, "application/zip")},
            data={
                "project_name": "StreamlitQA",
                "enable_sast": "true",
                "enable_secrets": "true",
                "enable_dependencies": "true",
                "enable_dast": "false",
                "enable_governance": "true",
                "enable_ai_review": "true",
            },
        )
        assert up.status_code == 200
        scan_id = up.json()["scan_id"]
        created_scans.append(scan_id)

        scan_data = client.get(f"/api/scans/{scan_id}", headers=headers).json()
        assert scan_data["status"] in ("COMPLETED", "PARTIALLY_COMPLETED")
        assert scan_data["module_dast"]["status"] == "SKIPPED"
        assert scan_data["module_dependencies"]["status"] == "NOT_APPLICABLE"
        cov = scan_data["summary"]["file_coverage"]
        assert cov["total_discovered_files"] == 3
        assert cov["skipped_files"] >= 1
        assert cov["failed_files"] >= 1
        initial_risk = scan_data["summary"]["risk_score"]
        assert initial_risk > 0

        # 14 & 18. Modified ZIP download blocked (404) before any fix is applied
        pre_mod = client.get(f"/api/scans/{scan_id}/download-fixed", headers=headers)
        assert pre_mod.status_code == 404
        pre_art = client.get(f"/api/scans/{scan_id}/artifacts", headers=headers).json()
        assert pre_art["original_zip_available"] is True
        assert pre_art["modified_zip_available"] is False

        # Download pre-remediation PDF
        pre_pdf = client.get(f"/api/scans/{scan_id}/report?format=pdf", headers=headers)
        assert pre_pdf.status_code == 200
        assert pre_pdf.content.startswith(b"%PDF")

        # 6. AI recommendation language compatibility for Streamlit Python
        reviews = client.get(f"/api/scans/{scan_id}/reviews", headers=headers).json()
        recs = reviews["recommendations"]
        assert len(recs) >= 2
        for r in recs:
            assert r["applicable_language"] == "Python"
            if r.get("patch") and r["patch"].get("suggested_code"):
                assert "textContent" not in r["patch"]["suggested_code"]
                assert "<div>{" not in r["patch"]["suggested_code"]

        # Find validated secret fix and manual-review HTML fix
        secret_rec = next(r for r in recs if "AWS" in r["title"] or "AKIA" in (r.get("patch") or {}).get("original_code", ""))
        assert secret_rec["validation_status"] == "VALIDATED"

        # 7. Individual fix approval (approve ONLY the secret fix)
        app_resp = client.post(
            f"/api/scans/{scan_id}/reviews/{secret_rec['id']}/action",
            headers=headers,
            data={"action": "APPROVE"},
        )
        assert app_resp.status_code == 200

        # 8, 9, 10, 11, 12. Apply selected fix, preserve original, verify & recalculate risk
        rem_resp = client.post(
            f"/api/scans/{scan_id}/remediate",
            headers=headers,
            json={"recommendation_ids": [secret_rec["id"]]},
        )
        assert rem_resp.status_code == 200
        rem = rem_resp.json()
        assert rem["fixes_applied_count"] == 1
        assert secret_rec["linked_finding_id"] in rem["verified_finding_ids"]
        assert rem["original_workspace_preserved"] is True
        assert rem["risk_score"] < initial_risk
        assert rem["verification"]["resolved_issues_count"] >= 1

        # Original untouched
        assert (Path(scan_data["workspace_path"]) / "app.py").read_text(encoding="utf-8") == orig_app_py

        # 14. Modified ZIP now exists and has fixed code while Original ZIP still has secret
        post_art = client.get(f"/api/scans/{scan_id}/artifacts", headers=headers).json()
        assert post_art["modified_zip_available"] is True

        orig_zip_resp = client.get(f"/api/scans/{scan_id}/download-original", headers=headers)
        assert orig_zip_resp.status_code == 200
        with zipfile.ZipFile(io.BytesIO(orig_zip_resp.content), "r") as zf:
            assert "AKIAIOSFODNN7EXAMPLE" in zf.read("app.py").decode("utf-8")

        mod_zip_resp = client.get(f"/api/scans/{scan_id}/download-fixed", headers=headers)
        assert mod_zip_resp.status_code == 200
        with zipfile.ZipFile(io.BytesIO(mod_zip_resp.content), "r") as zf:
            fixed_txt = zf.read("app.py").decode("utf-8")
            assert "AKIAIOSFODNN7EXAMPLE" not in fixed_txt
            assert "os.getenv" in fixed_txt

        # 13. JSON & PDF report reflect updated recalculated risk score (no stale PDF)
        post_json = client.get(f"/api/scans/{scan_id}/report?format=json", headers=headers).json()
        assert post_json["summary"]["risk_score"] == rem["risk_score"]
        post_pdf = client.get(f"/api/scans/{scan_id}/report?format=pdf", headers=headers)
        assert post_pdf.status_code == 200
        assert post_pdf.content != pre_pdf.content

        # 15. Scan History & Metrics
        hist_resp = client.get("/api/scans", headers=headers)
        assert hist_resp.status_code == 200
        assert any(s["id"] == scan_id for s in hist_resp.json()["scans"])

        metrics_resp = client.get("/api/metrics", headers=headers)
        assert metrics_resp.status_code == 200
        assert metrics_resp.json()["total_scans"] >= 1
    finally:
        _cleanup_user(user_id, created_scans)


def test_github_ingestion_and_missing_ai_provider_fallback(tmp_path):
    """Tests #2 GitHub ingestion with local mocked clone and #19 missing AI provider config fallback."""
    email = f"ghqa-{uuid.uuid4().hex[:6]}@example.com"
    reg = client.post(
        "/api/auth/register",
        json={"full_name": "GH QA", "email": email, "password": "StrongPassword123!"},
    )
    assert reg.status_code == 201
    user_id = reg.json()["user"]["id"]
    headers = {"Authorization": f"Bearer {reg.json()['access_token']}"}
    created_scans = []

    def _mock_clone(repo_url, target_dir, branch=None, commit=None, auth_token=None):
        Path(target_dir).mkdir(parents=True, exist_ok=True)
        (Path(target_dir) / "main.py").write_text("import pickle\ndef load(d):\n    return pickle.loads(d)\n", encoding="utf-8")
        return {"status": "SUCCESS", "commit_sha": "deadbeef1234", "branch": branch or "main"}

    try:
        # Save groq provider WITHOUT API key to verify #19 missing AI provider fallback
        set_resp = client.post(
            "/api/settings",
            headers=headers,
            json={"ai_provider": "groq", "groq_api_key": ""},
        )
        assert set_resp.status_code == 200

        # Reject invalid non-GitHub URL
        bad_gh = client.post(
            "/api/scans/github",
            headers=headers,
            json={"repo_url": "http://169.254.169.254/owner/repo"},
        )
        assert bad_gh.status_code == 400

        with patch.object(GitHubService, "clone_repository", side_effect=_mock_clone):
            gh_resp = client.post(
                "/api/scans/github",
                headers=headers,
                json={"repo_url": "https://github.com/octocat/Hello-World", "branch": "main"},
            )
        assert gh_resp.status_code == 200
        scan_id = gh_resp.json()["scan_id"]
        created_scans.append(scan_id)

        rev_resp = client.get(f"/api/scans/{scan_id}/reviews", headers=headers)
        assert rev_resp.status_code == 200
        model_used = rev_resp.json()["model_used"]
        assert "Local fallback: missing Groq API key" in model_used
    finally:
        _cleanup_user(user_id, created_scans)
