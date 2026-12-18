import ast
import logging
import os
import re
import shutil
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Set, Tuple

from backend.app.config import settings
from backend.app.db.mongo import db
from backend.app.models.finding import FindingStatusEnum, ScannerTypeEnum
from backend.app.services.archive_service import ArchiveService
from backend.app.services.github_service import GitHubService
from backend.app.services.governance_engine import GovernanceEngine
from backend.app.services.recommendation_validator import (
    detect_language_and_framework,
    validate_patch_recommendation,
)
from backend.app.services.risk_scoring import (
    INACTIVE_FINDING_STATUSES,
    calculate_risk_score,
    compute_quality_grade,
)
from backend.app.services.sast_engine import SastEngine

logger = logging.getLogger("codereview.remediation")


def _norm_path(path_str: Optional[str]) -> str:
    return (path_str or "").replace("\\", "/").lstrip("/")


def _finding_signature(finding: Any) -> Tuple[str, str, str]:
    if isinstance(finding, dict):
        fp = _norm_path(finding.get("file_path"))
        rule = str(finding.get("rule_id") or "")
        snippet = " ".join(str(finding.get("code_snippet") or "").split())
        return (fp, rule, snippet)
    fp = _norm_path(getattr(finding, "file_path", ""))
    rule = str(getattr(finding, "rule_id", "") or "")
    snippet = " ".join(str(getattr(finding, "code_snippet", "") or "").split())
    return (fp, rule, snippet)


def _apply_rule_fallback_to_line(content: str, finding: Dict[str, Any], ext: str) -> Tuple[Optional[str], Optional[str]]:
    """
    Attempts a targeted rule-specific replacement on the finding's code snippet or target line.
    Returns (new_content, failure_reason).
    """
    rule_id = str(finding.get("rule_id") or "").upper()
    title_lower = str(finding.get("title") or "").lower()
    snippet = (finding.get("code_snippet") or "").strip()
    line_no = finding.get("line_number")

    lines = content.splitlines(keepends=True)
    if line_no is not None and (line_no < 1 or line_no > len(lines)):
        return None, f"Target line {line_no} is out of bounds."

    def _replace_snippet_or_line(transform_fn) -> Tuple[Optional[str], Optional[str]]:
        if snippet and snippet in content:
            updated = transform_fn(snippet)
            if updated != snippet:
                return content.replace(snippet, updated, 1), None
        if line_no is not None:
            orig_line = lines[line_no - 1]
            updated_line = transform_fn(orig_line)
            if updated_line != orig_line:
                new_lines = list(lines)
                new_lines[line_no - 1] = updated_line
                return "".join(new_lines), None
        return None, "No exact matching vulnerable expression found for targeted remediation."

    # 1. Hardcoded AWS / OpenAI keys
    if "GITLEAKS-AWS-KEY" in rule_id or "aws" in title_lower:
        replacement = "os.getenv('AWS_ACCESS_KEY_ID', '')" if ext == ".py" else "process.env.AWS_ACCESS_KEY_ID"
        return _replace_snippet_or_line(
            lambda txt: re.sub(
                r"['\"](?:A3T[A-Z0-9]|AKIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA|ASIA)[A-Z0-9]{16}['\"]",
                replacement,
                txt,
            )
        )

    if "GITLEAKS-AWS-SECRET" in rule_id:
        replacement = "os.getenv('AWS_SECRET_ACCESS_KEY', '')" if ext == ".py" else "process.env.AWS_SECRET_ACCESS_KEY"
        return _replace_snippet_or_line(
            lambda txt: re.sub(r"['\"][A-Za-z0-9/+=]{40}['\"]", replacement, txt)
        )

    if "OPENAI" in rule_id or "AI-EXPOSED-KEY" in rule_id or "sk-" in snippet:
        replacement = "os.getenv('OPENAI_API_KEY', '')" if ext == ".py" else "process.env.OPENAI_API_KEY"
        return _replace_snippet_or_line(
            lambda txt: re.sub(r"['\"]sk-[a-zA-Z0-9]{16,64}['\"]", replacement, txt)
        )

    # 2. SQL Injection f-string
    if ("SQLI" in rule_id or "sql" in title_lower) and ext == ".py":
        return _replace_snippet_or_line(
            lambda txt: re.sub(
                r'f(["\'])SELECT\s+\*\s+FROM\s+(\w+)\s+WHERE\s+(\w+)\s*=\s*[\'"]?\{(\w+)\}[\'"]?\1',
                r'"SELECT * FROM \2 WHERE \3 = %s", (\4,)',
                txt,
            )
        )

    # 3. Insecure deserialization pickle.loads -> json.loads (Python only)
    if ext == ".py" and ("PICKLE" in rule_id or "DESERIAL" in rule_id or "pickle.loads(" in snippet):
        new_txt, err = _replace_snippet_or_line(lambda txt: txt.replace("pickle.loads(", "json.loads("))
        if new_txt is not None and "import json" not in new_txt:
            new_txt = "import json\n" + new_txt
        return new_txt, err

    # 4. Zero division
    if "ZERO-DIVISION" in rule_id:
        return _replace_snippet_or_line(lambda txt: re.sub(r"/\s*0(?:\.0)?\b", "/ 1.0", txt))

    # 5. Mutable default argument
    if "MUTABLE-DEFAULT" in rule_id:
        return _replace_snippet_or_line(lambda txt: re.sub(r"=\s*(\[\s*\]|\{\s*\})", "=None", txt))

    # 6. DOM XSS innerHTML -> textContent
    if ("XSS" in rule_id or "innerHTML" in snippet) and ext in {".js", ".ts", ".jsx", ".tsx"}:
        return _replace_snippet_or_line(lambda txt: txt.replace(".innerHTML", ".textContent"))

    # 7. Vulnerable requirements.txt packages
    if _norm_path(finding.get("file_path")).endswith("requirements.txt"):
        upgrades = {
            "pyyaml": "pyyaml>=6.0.1",
            "urllib3": "urllib3>=2.0.7",
            "requests": "requests>=2.31.0",
            "django": "django>=4.2.14",
            "flask": "flask>=2.3.3",
        }

        def _upgrade_req(txt: str) -> str:
            stripped = txt.strip().lower()
            for pkg, fixed in upgrades.items():
                if stripped.startswith(f"{pkg}=="):
                    return fixed + ("\n" if txt.endswith("\n") else "")
            return txt

        return _replace_snippet_or_line(_upgrade_req)

    return None, "No automated remediation rule available for this finding; manual review or AI patch match required."


class RemediationService:
    @classmethod
    def resolve_or_restore_workspace(cls, scan: Dict[str, Any], scan_id: str) -> Optional[Path]:
        """
        Resolves the scan's workspace directory on disk, falling back to `WORKSPACES_DIR / scan_id`
        or restoring from the uploaded ZIP archive / GitHub repository if ephemeral disk was reset.
        """
        orig_str = scan.get("workspace_path")
        if orig_str:
            orig_path = Path(orig_str)
            if orig_path.exists() and orig_path.is_dir():
                return orig_path

        default_ws = settings.WORKSPACES_DIR / scan_id
        if default_ws.exists() and default_ws.is_dir() and any(default_ws.iterdir()):
            db.scans.update_one({"id": scan_id}, {"$set": {"workspace_path": str(default_ws)}})
            return default_ws

        # Attempt restore from saved upload ZIP archive
        if settings.UPLOADS_DIR.exists():
            for archive in sorted(settings.UPLOADS_DIR.glob(f"{scan_id}_*")):
                if archive.is_file() and archive.suffix.lower() == ".zip":
                    try:
                        ok, _, _ = ArchiveService.validate_and_extract_zip(archive, default_ws)
                        if ok and default_ws.exists() and any(default_ws.iterdir()):
                            db.scans.update_one({"id": scan_id}, {"$set": {"workspace_path": str(default_ws)}})
                            return default_ws
                    except Exception as ex:
                        logger.warning(f"Failed restoring workspace from archive {archive}: {ex}")

        # Attempt restore from public GitHub source if applicable
        if scan.get("input_type") == "GITHUB" and scan.get("source_identifier"):
            branch_val = scan.get("branch_or_commit")
            branch_arg = None if not branch_val or branch_val == "default" else str(branch_val)
            try:
                GitHubService.clone_repository(
                    repo_url=str(scan["source_identifier"]),
                    target_dir=default_ws,
                    branch=branch_arg,
                )
                if default_ws.exists() and any(default_ws.iterdir()):
                    db.scans.update_one({"id": scan_id}, {"$set": {"workspace_path": str(default_ws)}})
                    return default_ws
            except Exception as ex:
                logger.warning(f"Failed restoring GitHub workspace for {scan_id}: {ex}")

        return None

    @classmethod
    def _ensure_remediated_workspace(cls, scan: Dict[str, Any], scan_id: str) -> Tuple[Optional[Path], Optional[str]]:
        """
        Ensures a separate remediated workspace copy exists so the original uploaded
        repository under `workspace_path` is never mutated.
        """
        rem_str = scan.get("remediated_workspace_path")
        rem_path = Path(rem_str) if rem_str else (settings.WORKSPACES_DIR / f"{scan_id}_remediated")
        if rem_path.exists() and rem_path.is_dir() and any(rem_path.iterdir()):
            return rem_path, None

        orig_path = cls.resolve_or_restore_workspace(scan, scan_id)
        if not orig_path:
            return None, (
                "Original scan workspace files are no longer on disk (for example, after a server "
                "restart on ephemeral storage). Click Rescan or re-upload the ZIP to apply fixes."
            )

        if rem_path.exists():
            shutil.rmtree(rem_path, ignore_errors=True)
        shutil.copytree(orig_path, rem_path)
        db.scans.update_one(
            {"id": scan_id},
            {"$set": {"remediated_workspace_path": str(rem_path)}},
        )

        return rem_path, None

    @classmethod
    def _apply_patch_to_file(
        cls,
        remediated_root: Path,
        rel_file: str,
        orig_code: str,
        suggested_code: str,
        finding: Optional[Dict[str, Any]] = None,
        patch_meta: Optional[Dict[str, Any]] = None,
    ) -> Tuple[bool, Optional[str]]:
        """Applies a validated patch safely inside remediated_root without touching the original repo."""
        clean_rel = _norm_path(rel_file)
        if not clean_rel:
            return False, "Missing target file path."

        root_resolved = remediated_root.resolve()
        target_file = (remediated_root / clean_rel).resolve()
        try:
            target_file.relative_to(root_resolved)
        except ValueError:
            return False, f"Path traversal blocked for '{clean_rel}'."

        if not target_file.exists() or not target_file.is_file():
            return False, f"Target file '{clean_rel}' does not exist in workspace."

        try:
            content = target_file.read_text(encoding="utf-8", errors="ignore")
        except Exception as e:
            return False, f"Failed to read '{clean_rel}': {e}"

        ext = target_file.suffix.lower()
        detected_lang, _ = detect_language_and_framework(clean_rel, content)
        line_no = (patch_meta or {}).get("line_start") or (finding or {}).get("line_number")

        # Never apply rejected or manual-review-only suggestions
        patch_val_status = (patch_meta or {}).get("validation_status")
        if patch_val_status in {"REJECTED", "MANUAL_REVIEW_REQUIRED"}:
            return False, f"Manual review required: patch has validation status '{patch_val_status}'."

        allow_deletion = bool((patch_meta or {}).get("allow_deletion", False))

        # Prefer validated patch from AI review (including verified line deletions like unused imports)
        if orig_code and (suggested_code != orig_code or allow_deletion) and (suggested_code or allow_deletion):
            val = validate_patch_recommendation(
                file_path=clean_rel,
                file_content=content,
                expected_language=detected_lang,
                original_code=orig_code,
                suggested_code=suggested_code,
                llm_applicable_language=(patch_meta or {}).get("applicable_language"),
                suggestion_source=(patch_meta or {}).get("suggestion_source", "RULE_BASED"),
                line_number=line_no,
                allow_deletion=allow_deletion,
            )
            if val["is_valid"] and val["patched_content"] is not None:
                try:
                    target_file.write_text(val["patched_content"], encoding="utf-8")
                    return True, None
                except Exception as e:
                    return False, f"Failed to write '{clean_rel}': {e}"
            if patch_meta and (patch_meta.get("suggested_code") or allow_deletion):
                return False, "Patch validation rejected: " + "; ".join(val["reasons"])

        # Fall back to targeted rule-based fix if finding metadata is available
        if finding is not None:
            new_content, err = _apply_rule_fallback_to_line(content, finding, ext)
            if new_content is not None and new_content != content:
                if ext == ".py":
                    orig_parses = True
                    try:
                        ast.parse(content)
                    except SyntaxError:
                        orig_parses = False
                    if orig_parses:
                        try:
                            ast.parse(new_content)
                        except SyntaxError as se:
                            return False, f"Rule fallback introduced Python syntax error: {se.msg}"
                try:
                    target_file.write_text(new_content, encoding="utf-8")
                    return True, None
                except Exception as e:
                    return False, f"Failed to write '{clean_rel}': {e}"
            if err:
                return False, err

        return False, f"Original code snippet did not match current contents of '{clean_rel}'."

    @classmethod
    def _verify_remediated_workspace(
        cls,
        scan: Dict[str, Any],
        remediated_path: Path,
        scan_id: str,
        verifier: Optional[Callable[[Path, str, Dict[str, Any]], List[Any]]] = None,
    ) -> Tuple[bool, Dict[str, Any]]:
        """
        Re-runs the static & governance analysis pipeline on the remediated workspace copy
        and compares findings against the previous scan state.
        """
        scan_cfg = scan.get("config", {})
        try:
            if verifier is not None:
                current_raw = verifier(remediated_path, scan_id, scan_cfg)
            else:
                sast_findings, _, _ = SastEngine.run_sast_with_coverage(
                    remediated_path,
                    scan_id,
                    enable_sast=bool(scan_cfg.get("sast", True)),
                    enable_secrets=bool(scan_cfg.get("secret_scanning", True)),
                    enable_dependencies=bool(scan_cfg.get("dependency_scanning", True)),
                )
                gov_findings: List[Any] = []
                if bool(scan_cfg.get("llm_governance", True)):
                    _, gov_findings, _ = GovernanceEngine.inspect_source_code_ai_risks_with_stats(
                        remediated_path, scan_id
                    )
                current_raw = list(sast_findings) + list(gov_findings)
        except Exception as e:
            logger.exception(f"Verification pipeline failed for scan {scan_id}: {e}")
            return False, {
                "verification_status": "FAILED",
                "error": str(e),
                "verified_finding_ids": [],
                "failed_finding_ids": [],
                "remaining_issues_count": 0,
                "resolved_issues_count": 0,
                "newly_introduced_issues": [],
            }

        # Group current findings by (file_path, rule_id)
        current_by_rule: Dict[Tuple[str, str], List[Any]] = {}
        current_by_sig: Dict[Tuple[str, str, str], int] = {}
        for cf in current_raw:
            fp, rule, snip = _finding_signature(cf)
            current_by_rule.setdefault((fp, rule), []).append(cf)
            current_by_sig[(fp, rule, snip)] = current_by_sig.get((fp, rule, snip), 0) + 1

        previous_findings = list(db.findings.find({"scan_id": scan_id}))
        previous_sigs: Dict[Tuple[str, str, str], int] = {}
        previous_by_rule: Set[Tuple[str, str]] = set()
        for pf in previous_findings:
            fp, rule, snip = _finding_signature(pf)
            previous_sigs[(fp, rule, snip)] = previous_sigs.get((fp, rule, snip), 0) + 1
            previous_by_rule.add((fp, rule))

        verified_ids: List[str] = []
        failed_ids: List[str] = []
        now_iso = datetime.now(timezone.utc).isoformat()

        for pf in previous_findings:
            if pf.get("status") != FindingStatusEnum.APPLIED.value:
                continue

            fp, rule, snip = _finding_signature(pf)
            # Only verify static/governance/dependency findings that the pipeline can actually re-check
            scanner_name = str(pf.get("scanner") or "")
            if "DAST" in scanner_name or "ZAP" in scanner_name:
                # DAST findings cannot be verified via static re-scan without an authorized runtime probe
                db.findings.update_one(
                    {"id": pf["id"], "scan_id": scan_id},
                    {"$set": {
                        "status": FindingStatusEnum.FAILED.value,
                        "review_notes": "Runtime DAST verification requires an authorized live target probe.",
                        "updated_at": now_iso,
                    }},
                )
                failed_ids.append(pf["id"])
                continue

            still_present = False
            if (fp, rule, snip) in current_by_sig and current_by_sig[(fp, rule, snip)] > 0:
                still_present = True
            elif (fp, rule) in current_by_rule:
                # Check if same line or remaining occurrences exist for this rule in the same file,
                # skipping candidates whose distinct snippet already identifies another pre-existing finding.
                for cand in current_by_rule[(fp, rule)]:
                    _, _, cand_snip = _finding_signature(cand)
                    if snip and cand_snip and cand_snip != snip and (fp, rule, cand_snip) in previous_sigs:
                        continue
                    cand_line = cand.get("line_number") if isinstance(cand, dict) else getattr(cand, "line_number", None)
                    pf_line = pf.get("line_number")
                    if pf_line is None or cand_line is None or abs(int(cand_line) - int(pf_line)) <= 3:
                        still_present = True
                        break

            if still_present:
                db.findings.update_one(
                    {"id": pf["id"], "scan_id": scan_id},
                    {"$set": {
                        "status": FindingStatusEnum.FAILED.value,
                        "review_notes": "Fix was applied, but verification re-scan still detected this issue.",
                        "updated_at": now_iso,
                    }},
                )
                failed_ids.append(pf["id"])
            else:
                db.findings.update_one(
                    {"id": pf["id"], "scan_id": scan_id},
                    {"$set": {
                        "status": FindingStatusEnum.VERIFIED.value,
                        "review_notes": "Verified fixed by post-remediation analysis pipeline.",
                        "updated_at": now_iso,
                    }},
                )
                verified_ids.append(pf["id"])

        # Detect newly introduced findings not present in previous scan
        newly_introduced: List[Dict[str, Any]] = []
        owner_id = scan.get("owner_id")
        for cf in current_raw:
            fp, rule, snip = _finding_signature(cf)
            if (fp, rule, snip) not in previous_sigs and (fp, rule) not in previous_by_rule:
                cf_dict = cf.model_dump() if hasattr(cf, "model_dump") else dict(cf)
                cf_dict["id"] = cf_dict.get("id") or f"find-reg-{uuid.uuid4().hex[:8]}"
                cf_dict["scan_id"] = scan_id
                cf_dict["owner_id"] = owner_id
                cf_dict["status"] = FindingStatusEnum.OPEN.value
                cf_dict["review_notes"] = "Newly introduced issue detected during post-remediation verification."
                cf_dict["created_at"] = now_iso
                cf_dict["updated_at"] = now_iso
                db.findings.insert_one(cf_dict)
                newly_introduced.append(cf_dict)

        all_current_db = list(db.findings.find({"scan_id": scan_id}))
        remaining_count = sum(
            1
            for f in all_current_db
            if str(f.get("status", "OPEN")).upper() not in INACTIVE_FINDING_STATUSES
            and not f.get("is_false_positive", False)
        )
        resolved_count = sum(
            1
            for f in all_current_db
            if str(f.get("status", "")).upper() in ("VERIFIED", "RESOLVED")
        )

        return True, {
            "verification_status": "PASSED" if not failed_ids and not newly_introduced else "ISSUES_REMAINING",
            "verified_finding_ids": verified_ids,
            "failed_finding_ids": failed_ids,
            "remaining_issues_count": remaining_count,
            "resolved_issues_count": resolved_count,
            "newly_introduced_count": len(newly_introduced),
            "newly_introduced_issues": [
                {"id": n["id"], "rule_id": n.get("rule_id"), "file_path": n.get("file_path"), "title": n.get("title")}
                for n in newly_introduced
            ],
            "verified_at": now_iso,
        }

    @classmethod
    def _recompute_scan_metrics(cls, scan_id: str) -> Tuple[Dict[str, Any], str]:
        """Recomputes scan summary counts, risk score, breakdown, and grade from actual DB findings."""
        findings = list(db.findings.find({"scan_id": scan_id}))
        risk_score, risk_breakdown, active_counts = calculate_risk_score(findings)
        scan = db.scans.find_one({"id": scan_id}) or {}
        has_failed_mod = any(
            (scan.get(m) or {}).get("status") == "FAILED"
            for m in ("module_sast", "module_secrets", "module_dependencies", "module_dast", "module_governance", "module_ai_review")
        )
        quality_grade = compute_quality_grade(risk_score, active_counts, has_failed_modules=has_failed_mod)

        summary_updates = {
            "summary.total_findings": len(findings),
            "summary.critical": active_counts["CRITICAL"],
            "summary.high": active_counts["HIGH"],
            "summary.medium": active_counts["MEDIUM"],
            "summary.low": active_counts["LOW"],
            "summary.info": active_counts["INFO"],
            "summary.risk_score": risk_score,
            "summary.risk_breakdown": risk_breakdown,
            "summary.quality_grade": quality_grade,
        }
        db.scans.update_one({"id": scan_id}, {"$set": summary_updates})

        status_counts: Dict[str, int] = {}
        for f in findings:
            st = str(f.get("status", "OPEN")).upper()
            status_counts[st] = status_counts.get(st, 0) + 1

        return {
            "risk_score": risk_score,
            "risk_breakdown": risk_breakdown,
            "quality_grade": quality_grade,
            "active_counts": active_counts,
            "status_counts": status_counts,
        }, quality_grade

    @classmethod
    def apply_all_fixes(
        cls,
        scan_id: str,
        finding_ids: Optional[List[str]] = None,
        recommendation_ids: Optional[List[str]] = None,
        verifier: Optional[Callable[[Path, str, Dict[str, Any]], List[Any]]] = None,
    ) -> Dict[str, Any]:
        """
        Applies ONLY approved remediations to a separate remediated workspace copy,
        records change history for rollback, re-runs verification on modified code,
        and recalculates the real risk score from remaining findings.
        """
        scan = db.scans.find_one({"id": scan_id})
        if not scan:
            return {"success": False, "status": "NOT_FOUND", "message": "Scan not found"}

        remediated_path, ws_err = cls._ensure_remediated_workspace(scan, scan_id)
        if ws_err or remediated_path is None:
            return {"success": False, "status": "FAILED", "message": ws_err or "Workspace unavailable."}

        all_findings = list(db.findings.find({"scan_id": scan_id}))
        findings_by_id = {f["id"]: f for f in all_findings if f.get("id")}
        ai_rev_doc = db.ai_reviews.find_one({"scan_id": scan_id})
        recs = list(ai_rev_doc.get("recommendations", [])) if ai_rev_doc else []

        explicit_fids = set(finding_ids or [])
        explicit_rids = set(recommendation_ids or [])

        # Identify approved recommendations & approved findings (no auto-approval)
        approved_recs: List[Dict[str, Any]] = []
        rec_by_finding: Dict[str, Dict[str, Any]] = {}
        for r in recs:
            linked_fid = r.get("linked_finding_id")
            if linked_fid:
                rec_by_finding[linked_fid] = r
            is_explicit = (r.get("id") in explicit_rids) or (linked_fid in explicit_fids)
            is_approved = (
                r.get("status") == "APPROVE"
                or (linked_fid and findings_by_id.get(linked_fid, {}).get("status") == FindingStatusEnum.APPROVED.value)
            )
            if is_explicit or (not explicit_fids and not explicit_rids and is_approved):
                approved_recs.append(r)

        approved_findings: List[Dict[str, Any]] = []
        for f in all_findings:
            fid = f.get("id")
            if not fid:
                continue
            if explicit_fids:
                if fid in explicit_fids:
                    approved_findings.append(f)
            elif not explicit_rids and f.get("status") == FindingStatusEnum.APPROVED.value:
                approved_findings.append(f)

        # If caller explicitly passed IDs, mark them APPROVED before applying
        now_iso = datetime.now(timezone.utc).isoformat()
        for f in approved_findings:
            if f.get("status") != FindingStatusEnum.APPROVED.value:
                db.findings.update_one(
                    {"id": f["id"], "scan_id": scan_id},
                    {"$set": {"status": FindingStatusEnum.APPROVED.value, "updated_at": now_iso}},
                )
                f["status"] = FindingStatusEnum.APPROVED.value

        # Build deduplicated list of remediation targets
        targets: List[Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]] = []
        seen_fids: Set[str] = set()
        for r in approved_recs:
            fid = r.get("linked_finding_id")
            f_doc = findings_by_id.get(fid) if fid else None
            if fid:
                seen_fids.add(fid)
            targets.append((f_doc, r))
        for f in approved_findings:
            if f["id"] not in seen_fids:
                targets.append((f, rec_by_finding.get(f["id"])))

        if not targets:
            metrics, grade = cls._recompute_scan_metrics(scan_id)
            return {
                "success": False,
                "status": "NO_APPROVED_FIXES",
                "message": "No approved findings or recommendations to remediate.",
                "scan_id": scan_id,
                "files_modified": [],
                "fixes_applied_count": 0,
                "applied_finding_ids": [],
                "verified_finding_ids": [],
                "failed_finding_ids": [],
                "quality_grade": grade,
                "risk_score": metrics["risk_score"],
                "risk_breakdown": metrics["risk_breakdown"],
                "finding_counts_by_status": metrics["status_counts"],
                "original_workspace_preserved": True,
                "download_url": f"/api/scans/{scan_id}/download-fixed",
            }

        # Snapshot pre-change state for rollback
        change_id = f"chg-{uuid.uuid4().hex[:8]}"
        history_dir = settings.WORKSPACES_DIR / f"{scan_id}_remediation_history" / change_id
        history_dir.mkdir(parents=True, exist_ok=True)
        backed_up_files: Set[str] = set()
        previous_finding_states = {
            f["id"]: {"status": f.get("status", "OPEN"), "review_notes": f.get("review_notes")}
            for f in all_findings
            if f.get("id")
        }

        files_modified: Set[str] = set()
        applied_finding_ids: List[str] = []
        failed_finding_ids: List[str] = []
        fixes_applied_count = 0

        for f_doc, r_doc in targets:
            patch = (r_doc or {}).get("patch") or {}
            rel_file = patch.get("file_path") or (r_doc or {}).get("file_path") or (f_doc or {}).get("file_path")
            orig_code = (patch.get("original_code") or "").strip()
            suggested_code = (patch.get("suggested_code") or "").strip()

            clean_rel = _norm_path(rel_file)
            if clean_rel and clean_rel not in backed_up_files:
                candidate = (remediated_path / clean_rel).resolve()
                try:
                    candidate.relative_to(remediated_path.resolve())
                    if candidate.exists() and candidate.is_file():
                        backup_file = history_dir / clean_rel
                        backup_file.parent.mkdir(parents=True, exist_ok=True)
                        shutil.copy2(candidate, backup_file)
                        backed_up_files.add(clean_rel)
                except ValueError:
                    pass

            ok, err_msg = cls._apply_patch_to_file(
                remediated_path,
                clean_rel,
                orig_code,
                suggested_code,
                finding=f_doc,
                patch_meta=patch or None,
            )

            if ok:
                files_modified.add(clean_rel)
                fixes_applied_count += 1
                if f_doc and f_doc.get("id"):
                    db.findings.update_one(
                        {"id": f_doc["id"], "scan_id": scan_id},
                        {"$set": {
                            "status": FindingStatusEnum.APPLIED.value,
                            "review_notes": f"Remediation applied in workspace copy ({change_id}); pending verification.",
                            "updated_at": now_iso,
                        }},
                    )
                    applied_finding_ids.append(f_doc["id"])
            else:
                if f_doc and f_doc.get("id"):
                    db.findings.update_one(
                        {"id": f_doc["id"], "scan_id": scan_id},
                        {"$set": {
                            "status": FindingStatusEnum.FAILED.value,
                            "review_notes": err_msg or "Failed to apply remediation patch.",
                            "updated_at": now_iso,
                        }},
                    )
                    failed_finding_ids.append(f_doc["id"])

        # Re-run verification pipeline only if fixes were applied
        verification_summary: Dict[str, Any] = {
            "verification_status": "NOT_RUN" if fixes_applied_count == 0 else "PENDING",
            "verified_finding_ids": [],
            "failed_finding_ids": list(failed_finding_ids),
            "remaining_issues_count": len(all_findings),
            "resolved_issues_count": 0,
            "newly_introduced_count": 0,
            "newly_introduced_issues": [],
        }

        if fixes_applied_count > 0:
            ver_ok, ver_data = cls._verify_remediated_workspace(scan, remediated_path, scan_id, verifier=verifier)
            if not ver_ok:
                # Verification crashed -> mark APPLIED findings as FAILED, never VERIFIED
                for fid in applied_finding_ids:
                    db.findings.update_one(
                        {"id": fid, "scan_id": scan_id},
                        {"$set": {
                            "status": FindingStatusEnum.FAILED.value,
                            "review_notes": f"Post-remediation verification failed: {ver_data.get('error')}",
                            "updated_at": datetime.now(timezone.utc).isoformat(),
                        }},
                    )
                ver_data["failed_finding_ids"] = list(set(failed_finding_ids + applied_finding_ids))
            else:
                ver_data["failed_finding_ids"] = list(set(failed_finding_ids + ver_data.get("failed_finding_ids", [])))
            verification_summary = ver_data

        # Recompute metrics dynamically from actual DB finding states
        metrics, grade = cls._recompute_scan_metrics(scan_id)

        # Record change history for rollback
        history_entry = {
            "change_id": change_id,
            "timestamp": now_iso,
            "files_modified": sorted(files_modified),
            "applied_finding_ids": applied_finding_ids,
            "verified_finding_ids": verification_summary.get("verified_finding_ids", []),
            "failed_finding_ids": verification_summary.get("failed_finding_ids", []),
            "backup_dir": str(history_dir),
            "previous_finding_states": previous_finding_states,
            "newly_introduced_finding_ids": [i["id"] for i in verification_summary.get("newly_introduced_issues", [])],
            "verification_status": verification_summary.get("verification_status"),
            "rolled_back": False,
        }
        existing_history = list(scan.get("remediation_history", []))
        existing_history.append(history_entry)

        # Package remediated archive (no production-ready claims)
        remediated_zip_path = settings.REPORTS_DIR / f"{scan_id}_remediated.zip"
        if fixes_applied_count > 0:
            cls.package_workspace_zip(remediated_path, remediated_zip_path)

        stage_msg = (
            f"Applied {fixes_applied_count} fix(es); "
            f"verified={len(verification_summary.get('verified_finding_ids', []))}, "
            f"failed={len(verification_summary.get('failed_finding_ids', []))}, "
            f"remaining={verification_summary.get('remaining_issues_count', 0)}."
        )
        db.scans.update_one(
            {"id": scan_id},
            {"$set": {
                "remediation_history": existing_history,
                "last_verification": verification_summary,
                "current_stage": stage_msg,
            }},
        )

        if fixes_applied_count == 0:
            overall_status = "FAILED"
            overall_success = False
        elif verification_summary.get("verification_status") == "FAILED" or verification_summary.get("failed_finding_ids"):
            overall_status = "PARTIAL" if verification_summary.get("verified_finding_ids") else "FAILED"
            overall_success = bool(verification_summary.get("verified_finding_ids"))
        else:
            overall_status = "VERIFIED"
            overall_success = True

        return {
            "success": overall_success,
            "status": overall_status,
            "scan_id": scan_id,
            "change_id": change_id,
            "files_modified": sorted(files_modified),
            "fixes_applied_count": fixes_applied_count,
            "applied_finding_ids": applied_finding_ids,
            "verified_finding_ids": verification_summary.get("verified_finding_ids", []),
            "failed_finding_ids": verification_summary.get("failed_finding_ids", []),
            "verification": verification_summary,
            "quality_grade": grade,
            "risk_score": metrics["risk_score"],
            "risk_breakdown": metrics["risk_breakdown"],
            "finding_counts_by_status": metrics["status_counts"],
            "original_workspace_preserved": True,
            "remediated_workspace_path": str(remediated_path),
            "download_url": f"/api/scans/{scan_id}/download-fixed",
        }

    @classmethod
    def rollback_changes(cls, scan_id: str, change_id: Optional[str] = None) -> Dict[str, Any]:
        """Rolls back a recorded remediation batch (defaults to the latest non-rolled-back entry)."""
        scan = db.scans.find_one({"id": scan_id})
        if not scan:
            return {"success": False, "message": "Scan not found."}

        history = list(scan.get("remediation_history", []))
        target_entry = None
        for entry in reversed(history):
            if entry.get("rolled_back"):
                continue
            if change_id is None or entry.get("change_id") == change_id:
                target_entry = entry
                break

        if not target_entry:
            return {"success": False, "message": "No active remediation change entry found to roll back."}

        rem_path_str = scan.get("remediated_workspace_path")
        if not rem_path_str:
            return {"success": False, "message": "Remediated workspace path not found."}
        rem_path = Path(rem_path_str)
        backup_dir = Path(target_entry["backup_dir"])

        restored_files: List[str] = []
        if backup_dir.exists():
            for root, _, files in os.walk(backup_dir):
                for fname in files:
                    src = Path(root) / fname
                    rel = src.relative_to(backup_dir)
                    dst = (rem_path / rel).resolve()
                    try:
                        dst.relative_to(rem_path.resolve())
                    except ValueError:
                        continue
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(src, dst)
                    restored_files.append(str(rel).replace("\\", "/"))

        # Restore finding statuses and remove newly introduced findings from that batch
        now_iso = datetime.now(timezone.utc).isoformat()
        for new_fid in target_entry.get("newly_introduced_finding_ids", []):
            db.findings.delete_one({"id": new_fid, "scan_id": scan_id})

        for fid, prev_state in target_entry.get("previous_finding_states", {}).items():
            db.findings.update_one(
                {"id": fid, "scan_id": scan_id},
                {"$set": {
                    "status": prev_state.get("status", "OPEN"),
                    "review_notes": prev_state.get("review_notes"),
                    "updated_at": now_iso,
                }},
            )

        target_entry["rolled_back"] = True
        target_entry["rolled_back_at"] = now_iso

        remediated_zip_path = settings.REPORTS_DIR / f"{scan_id}_remediated.zip"
        if rem_path.exists():
            cls.package_workspace_zip(rem_path, remediated_zip_path)

        metrics, grade = cls._recompute_scan_metrics(scan_id)
        db.scans.update_one(
            {"id": scan_id},
            {"$set": {
                "remediation_history": history,
                "current_stage": f"Rolled back remediation {target_entry['change_id']}.",
            }},
        )

        return {
            "success": True,
            "scan_id": scan_id,
            "rolled_back_change_id": target_entry["change_id"],
            "restored_files": sorted(restored_files),
            "risk_score": metrics["risk_score"],
            "risk_breakdown": metrics["risk_breakdown"],
            "quality_grade": grade,
            "finding_counts_by_status": metrics["status_counts"],
        }

    @classmethod
    def package_workspace_zip(cls, workspace_path: Path, output_zip_path: Path) -> Path:
        """Packages the workspace directory into a distributable ZIP archive."""
        output_zip_path.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(output_zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
            for root, dirs, files in os.walk(workspace_path):
                dirs[:] = [d for d in dirs if d not in [".git", "node_modules", "venv", ".venv", "__pycache__", "dist"]]
                for file_name in files:
                    full_p = Path(root) / file_name
                    arc_name = str(full_p.relative_to(workspace_path))
                    zf.write(full_p, arc_name)
        return output_zip_path
