import asyncio
import logging
import os
import shutil
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from backend.app.config import settings
from backend.app.db.mongo import db
from backend.app.models.finding import Finding, FindingStatusEnum, SeverityEnum
from backend.app.models.scan import (
    FileCoverageSummary,
    LanguageStats,
    ModuleProgress,
    ModuleStatusEnum,
    RiskScoreBreakdown,
    Scan,
    ScanStatusEnum,
    ScanSummary,
)
from backend.app.services.ai_review_engine import AiReviewEngine
from backend.app.services.dast_engine import DastEngine
from backend.app.services.governance_engine import GovernanceEngine
from backend.app.services.language_detector import LanguageDetector
from backend.app.services.report_generator import ReportGenerator
from backend.app.services.risk_scoring import calculate_risk_score, compute_quality_grade
from backend.app.services.sast_engine import SastEngine

logger = logging.getLogger("codereview.orchestrator")


class ScanOrchestrator:
    _cancelled_scans = set()

    @classmethod
    def cancel_scan(cls, scan_id: str) -> bool:
        cls._cancelled_scans.add(scan_id)
        db.scans.update_one(
            {"id": scan_id},
            {"$set": {
                "status": ScanStatusEnum.CANCELLED.value,
                "current_stage": "Scan cancelled by user",
                "completed_at": datetime.now(timezone.utc).isoformat()
            }}
        )
        return True

    @classmethod
    async def run_analysis_pipeline(cls, scan_id: str, workspace_path: Path):
        """
        Main end-to-end background orchestration pipeline.
        Executes all configured modules, tracks progress, and saves findings.
        """
        scan_doc = db.scans.find_one({"id": scan_id})
        if not scan_doc:
            logger.error(f"Scan {scan_id} not found in database.")
            return

        owner_id = scan_doc.get("owner_id")
        user_settings = db.user_settings.find_one({"user_id": owner_id}) if owner_id else None
        start_time = time.time()
        logger.info(f"Starting analysis pipeline for scan {scan_id} at {workspace_path}")

        try:
            # Update Status to RUNNING
            cls._update_scan(scan_id, {
                "status": ScanStatusEnum.RUNNING.value,
                "started_at": datetime.now(timezone.utc).isoformat(),
                "progress_percentage": 5,
                "current_stage": "Detecting programming languages and project structure...",
                "logs": [f"[{datetime.now(timezone.utc).strftime('%H:%M:%S')}] Scan pipeline initialized."]
            })

            if scan_id in cls._cancelled_scans:
                return

            # -------------------------------------------------------------
            # STAGES 1–3: Run Language Detection, SAST, Secrets, Dependencies & Governance concurrently
            # -------------------------------------------------------------
            scan_cfg = scan_doc.get("config", {})
            enable_sast = bool(scan_cfg.get("sast", True))
            enable_secrets = bool(scan_cfg.get("secret_scanning", True))
            enable_deps = bool(scan_cfg.get("dependency_scanning", True))
            enable_governance = bool(scan_cfg.get("llm_governance", True))
            enable_ai_review = bool(scan_cfg.get("ai_code_review", True))

            stage_start = time.time()
            cls._update_scan(scan_id, {
                "progress_percentage": 20,
                "current_stage": "Analyzing codebase (Languages, SAST, Secrets, Dependencies, LLM Governance)...",
                "module_sast.status": ModuleStatusEnum.RUNNING.value if enable_sast else ModuleStatusEnum.SKIPPED.value,
                "module_sast.message": "Running Static Code Analyzers..." if enable_sast else "Skipped by scan configuration.",
                "module_secrets.status": ModuleStatusEnum.RUNNING.value if enable_secrets else ModuleStatusEnum.SKIPPED.value,
                "module_secrets.message": "Scanning for credentials and secrets..." if enable_secrets else "Skipped by scan configuration.",
                "module_dependencies.status": ModuleStatusEnum.RUNNING.value if enable_deps else ModuleStatusEnum.SKIPPED.value,
                "module_dependencies.message": "Auditing dependency manifests..." if enable_deps else "Skipped by scan configuration.",
                "module_governance.status": ModuleStatusEnum.RUNNING.value if enable_governance else ModuleStatusEnum.SKIPPED.value,
                "module_governance.message": "Inspecting AI integrations and prompt security..." if enable_governance else "Skipped by scan configuration.",
            })

            user_policy_cfg: Dict[str, Any] = {}
            if owner_id:
                try:
                    u_settings = db.user_settings.find_one({"user_id": owner_id}) or {}
                    user_policy_cfg = {
                        "allowed_llm_providers": u_settings.get("allowed_llm_providers") or [],
                        "allowed_llm_models": u_settings.get("allowed_llm_models") or [],
                    }
                except Exception:
                    user_policy_cfg = {}

            async def _noop_gov():
                return [], [], {
                    "status_label": "Skipped",
                    "files_scanned": 0,
                    "llm_integrations_detected": 0,
                    "risks_identified": 0,
                    "integrations": [],
                    "providers_detected": [],
                    "models_detected": [],
                }

            (languages, lang_meta), (sast_findings, sast_coverage, module_meta), (gov_risks, gov_findings, gov_summary) = await asyncio.gather(
                asyncio.to_thread(LanguageDetector.analyze_workspace, workspace_path),
                asyncio.to_thread(
                    SastEngine.run_sast_with_coverage,
                    workspace_path,
                    scan_id,
                    enable_sast,
                    enable_secrets,
                    enable_deps,
                ),
                asyncio.to_thread(
                    GovernanceEngine.inspect_source_code_ai_risks_full,
                    workspace_path,
                    scan_id,
                    user_policy_cfg,
                )
                if enable_governance
                else _noop_gov(),
            )
            gov_files_checked = int(gov_summary.get("files_scanned", 0))
            gov_integrations_count = int(gov_summary.get("llm_integrations_detected", 0))

            all_findings: List[Finding] = []
            all_findings.extend(sast_findings)
            all_findings.extend(gov_findings)
            all_findings = SastEngine._deduplicate(all_findings)

            static_elapsed = round(time.time() - stage_start, 2)

            # Determine honest module statuses
            sast_info = module_meta["sast"]
            if not sast_info["enabled"]:
                sast_status, sast_msg = ModuleStatusEnum.SKIPPED.value, "Skipped by scan configuration."
            elif sast_info.get("error"):
                sast_status, sast_msg = ModuleStatusEnum.FAILED.value, sast_info["error"]
            elif sast_info["eligible_files"] == 0:
                sast_status, sast_msg = ModuleStatusEnum.NOT_APPLICABLE.value, "No eligible source files found."
            elif sast_info["issues_count"] > 0:
                sast_status, sast_msg = ModuleStatusEnum.ISSUES_FOUND.value, f"Found {sast_info['issues_count']} SAST/quality issues across {sast_info['analyzed_files']} files."
            else:
                sast_status, sast_msg = ModuleStatusEnum.COMPLETED.value, f"Analyzed {sast_info['analyzed_files']} files with 0 issues."

            sec_info = module_meta["secrets"]
            if not sec_info["enabled"]:
                sec_status, sec_msg = ModuleStatusEnum.SKIPPED.value, "Skipped by scan configuration."
            elif sec_info["eligible_files"] == 0:
                sec_status, sec_msg = ModuleStatusEnum.NOT_APPLICABLE.value, "No eligible files for secret scanning."
            elif sec_info["issues_count"] > 0:
                sec_status, sec_msg = ModuleStatusEnum.ISSUES_FOUND.value, f"Found {sec_info['issues_count']} potential secrets."
            else:
                sec_status, sec_msg = ModuleStatusEnum.COMPLETED.value, f"Scanned {sec_info['analyzed_files']} files with 0 secrets."

            dep_info = module_meta["dependencies"]
            if not dep_info["enabled"]:
                dep_status, dep_msg = ModuleStatusEnum.SKIPPED.value, "Skipped by scan configuration."
            elif dep_info["manifests_checked"] == 0:
                dep_status, dep_msg = ModuleStatusEnum.NOT_APPLICABLE.value, "No dependency manifest (requirements.txt or package.json) found."
            elif dep_info["issues_count"] > 0:
                dep_status, dep_msg = ModuleStatusEnum.ISSUES_FOUND.value, f"Found {dep_info['issues_count']} vulnerable dependencies across {dep_info['manifests_checked']} manifest(s)."
            else:
                dep_status, dep_msg = ModuleStatusEnum.COMPLETED.value, f"Audited {dep_info['manifests_checked']} manifest(s) with 0 known CVEs."

            if not enable_governance:
                gov_status, gov_msg = ModuleStatusEnum.SKIPPED.value, "Skipped by scan configuration."
            elif gov_integrations_count == 0 and len(gov_findings) == 0:
                gov_status, gov_msg = ModuleStatusEnum.NOT_APPLICABLE.value, "No LLM Integration Detected"
            elif len(gov_findings) > 0:
                gov_status, gov_msg = ModuleStatusEnum.ISSUES_FOUND.value, "LLM Security Risks Detected"
            else:
                gov_status, gov_msg = ModuleStatusEnum.COMPLETED.value, "No LLM Security Risks Detected"

            cls._update_scan(scan_id, {
                "languages": [l.model_dump() for l in languages],
                "progress_percentage": 65,
                "current_stage": "Generating AI Code Reviews and patches..." if enable_ai_review else "Skipping AI Code Review (disabled)...",
                "module_sast.status": sast_status,
                "module_sast.message": sast_msg,
                "module_sast.elapsed_seconds": static_elapsed,
                "module_sast.items_analyzed": sast_info["analyzed_files"],
                "module_sast.errors": [sast_info["error"]] if sast_info.get("error") else [],
                "module_secrets.status": sec_status,
                "module_secrets.message": sec_msg,
                "module_secrets.elapsed_seconds": static_elapsed,
                "module_secrets.items_analyzed": sec_info["analyzed_files"],
                "module_dependencies.status": dep_status,
                "module_dependencies.message": dep_msg,
                "module_dependencies.elapsed_seconds": static_elapsed,
                "module_dependencies.items_analyzed": dep_info["manifests_checked"],
                "module_governance.status": gov_status,
                "module_governance.message": gov_msg,
                "module_governance.elapsed_seconds": static_elapsed,
                "module_governance.items_analyzed": gov_files_checked,
                "governance_summary": gov_summary,
                "module_ai_review.status": ModuleStatusEnum.RUNNING.value if enable_ai_review else ModuleStatusEnum.SKIPPED.value,
                "module_ai_review.message": "Generating code explanations & suggested patches..." if enable_ai_review else "Skipped by scan configuration.",
            })
            cls._log(
                scan_id,
                f"Static analysis complete in {static_elapsed}s. Discovered: {sast_coverage['total_discovered_files']}, Analyzed: {sast_coverage['successfully_analyzed_files']}, Skipped: {sast_coverage['skipped_files']}, Findings: {len(all_findings)}.",
            )

            if scan_id in cls._cancelled_scans:
                return

            # -------------------------------------------------------------
            # STAGE 4: AI Code Review & Remediation Suggestions
            # -------------------------------------------------------------
            ai_review = None
            if enable_ai_review:
                ai_start = time.time()
                ai_review = await AiReviewEngine.generate_code_reviews(
                    workspace_path,
                    all_findings,
                    scan_id,
                    user_settings=user_settings,
                    project_context={
                        "primary_language": lang_meta.get("primary_language"),
                        "manifests": lang_meta.get("manifests", []),
                    },
                )
                ai_review.owner_id = owner_id
                db.ai_reviews.insert_one(ai_review.model_dump())

                # Mark findings that have a validated/applicable patch as FIX_SUGGESTED
                suggested_finding_ids = {
                    r.linked_finding_id
                    for r in ai_review.recommendations
                    if r.linked_finding_id
                    and r.patch
                    and (r.patch.suggested_code or r.patch.allow_deletion)
                    and r.validation_status in {"VALIDATED", "UNVERIFIED"}
                }
                for f in all_findings:
                    if f.id in suggested_finding_ids and f.status == FindingStatusEnum.OPEN.value:
                        f.status = FindingStatusEnum.FIX_SUGGESTED.value

                ai_elapsed = round(time.time() - ai_start, 2)
                ai_status = ModuleStatusEnum.COMPLETED.value if ai_review.total_recommendations > 0 or not all_findings else ModuleStatusEnum.NOT_APPLICABLE.value
                if all_findings and ai_review.total_recommendations == 0:
                    ai_status = ModuleStatusEnum.NOT_APPLICABLE.value
                cls._update_scan(scan_id, {
                    "module_ai_review.status": ai_status,
                    "module_ai_review.message": f"Generated {ai_review.total_recommendations} patch suggestions (awaiting approval).",
                    "module_ai_review.elapsed_seconds": ai_elapsed,
                    "module_ai_review.items_analyzed": ai_review.total_recommendations,
                })
                cls._log(scan_id, f"AI Code Review complete ({ai_review.total_recommendations} suggestions).")

            cls._update_scan(scan_id, {"progress_percentage": 80, "current_stage": "Evaluating DAST Dynamic Application Security..."})

            if scan_id in cls._cancelled_scans:
                return

            # -------------------------------------------------------------
            # STAGE 5: DAST Dynamic Analysis
            # -------------------------------------------------------------
            dast_target = scan_cfg.get("dast_target_url")
            enable_dast = bool(scan_cfg.get("dast", False))
            dast_result = None

            if not enable_dast:
                cls._update_module_status(scan_id, "module_dast", ModuleStatusEnum.SKIPPED, "DAST disabled in scan configuration.")
            elif not dast_target:
                cls._update_module_status(scan_id, "module_dast", ModuleStatusEnum.NOT_APPLICABLE, "No authorized runtime DAST target URL provided.")
            else:
                cls._update_module_status(scan_id, "module_dast", ModuleStatusEnum.RUNNING, f"Probing {dast_target}...")
                cls._log(scan_id, f"Starting DAST dynamic scan on target {dast_target}")
                dast_result = await DastEngine.run_dast_scan(dast_target, scan_id)

                if dast_result.status == "COMPLETED":
                    dast_findings = DastEngine.convert_dast_alerts_to_findings(dast_result, scan_id)
                    all_findings.extend(dast_findings)
                    dast_mod_status = ModuleStatusEnum.ISSUES_FOUND if dast_findings else ModuleStatusEnum.COMPLETED
                    cls._update_scan(scan_id, {
                        "dast_endpoints": [ep.model_dump() for ep in (dast_result.endpoints or [])],
                    })
                    cls._update_module_status(
                        scan_id,
                        "module_dast",
                        dast_mod_status,
                        f"Spidered {dast_result.spider_endpoints_found} endpoints, {dast_result.total_alerts} alerts",
                        dast_result.scan_duration_seconds,
                    )
                elif dast_result.status == "BLOCKED":
                    cls._update_module_status(
                        scan_id,
                        "module_dast",
                        ModuleStatusEnum.SKIPPED,
                        dast_result.reason or "Target blocked by security policy",
                        dast_result.scan_duration_seconds,
                    )
                else:
                    cls._update_module_status(
                        scan_id,
                        "module_dast",
                        ModuleStatusEnum.FAILED,
                        dast_result.reason or "DAST probe failed",
                        dast_result.scan_duration_seconds,
                    )

            cls._update_scan(scan_id, {"progress_percentage": 90, "current_stage": "Persisting findings and calculating risk metrics..."})

            # -------------------------------------------------------------
            # STAGE 6: Persist Findings and Calculate Metrics & Coverage
            # -------------------------------------------------------------
            if all_findings:
                for f in all_findings:
                    f.owner_id = owner_id
                finding_dicts = [f.model_dump() for f in all_findings]
                db.findings.insert_many(finding_dicts)

            # Calculate Severity & Dynamic Risk Metrics
            crit_cnt = sum(1 for f in all_findings if f.severity == SeverityEnum.CRITICAL.value)
            high_cnt = sum(1 for f in all_findings if f.severity == SeverityEnum.HIGH.value)
            med_cnt = sum(1 for f in all_findings if f.severity == SeverityEnum.MEDIUM.value)
            low_cnt = sum(1 for f in all_findings if f.severity == SeverityEnum.LOW.value)
            info_cnt = sum(1 for f in all_findings if f.severity == SeverityEnum.INFO.value)

            risk_score, risk_breakdown, active_counts = calculate_risk_score(all_findings)
            latest_scan_doc = db.scans.find_one({"id": scan_id}) or scan_doc
            has_failed_mod = any(
                (latest_scan_doc.get(m) or {}).get("status") == ModuleStatusEnum.FAILED.value
                for m in ("module_sast", "module_secrets", "module_dependencies", "module_dast", "module_governance", "module_ai_review")
            )
            quality_grade = compute_quality_grade(risk_score, active_counts, has_failed_modules=has_failed_mod)
            total_duration = round(time.time() - start_time, 2)

            file_coverage = FileCoverageSummary(
                total_discovered_files=sast_coverage["total_discovered_files"],
                eligible_files=sast_coverage["eligible_files"],
                successfully_analyzed_files=sast_coverage["successfully_analyzed_files"],
                skipped_files=sast_coverage["skipped_files"],
                failed_files=sast_coverage["failed_files"],
                skip_reasons=sast_coverage["skip_reasons"],
                skipped_file_details=sast_coverage["skipped_file_details"],
                failed_file_details=sast_coverage["failed_file_details"],
                lines_analyzed=sast_coverage["lines_analyzed"],
                languages=[l.language for l in languages],
                scan_duration_seconds=total_duration,
            )

            summary = ScanSummary(
                total_findings=len(all_findings),
                critical=crit_cnt,
                high=high_cnt,
                medium=med_cnt,
                low=low_cnt,
                info=info_cnt,
                scanners_used=sorted({str(f.scanner) for f in all_findings}),
                languages_detected=[l.language for l in languages],
                files_analyzed=sast_coverage["successfully_analyzed_files"],
                total_lines_of_code=sast_coverage["lines_analyzed"],
                risk_score=risk_score,
                risk_breakdown=RiskScoreBreakdown(**risk_breakdown),
                quality_grade=quality_grade,
                file_coverage=file_coverage,
                scan_duration_seconds=total_duration,
            )

            # -------------------------------------------------------------
            # STAGE 7: Generate Unified Reports (JSON & PDF)
            # -------------------------------------------------------------
            final_status = ScanStatusEnum.PARTIALLY_COMPLETED.value if has_failed_mod else ScanStatusEnum.COMPLETED.value
            current_scan_obj = Scan(**{**latest_scan_doc, "summary": summary, "languages": languages, "status": final_status})
            try:
                await asyncio.to_thread(
                    ReportGenerator.generate_pdf_report,
                    current_scan_obj,
                    all_findings,
                    dast_result,
                    ai_review,
                    gov_risks,
                )
            except Exception as pdf_err:
                logger.warning(f"PDF pre-generation skipped for {scan_id}: {pdf_err}")

            # Finalize Scan Record
            cls._update_scan(scan_id, {
                "status": final_status,
                "progress_percentage": 100,
                "current_stage": "Analysis completed with warnings." if has_failed_mod else "Analysis completed successfully.",
                "summary": summary.model_dump(),
                "completed_at": datetime.now(timezone.utc).isoformat(),
            })
            cls._log(scan_id, f"Pipeline finished in {total_duration}s. Total findings: {len(all_findings)}. Risk score: {risk_score}/100.")

        except Exception as e:
            logger.exception(f"Error executing scan pipeline for {scan_id}: {e}")
            cls._update_scan(scan_id, {
                "status": ScanStatusEnum.FAILED.value,
                "current_stage": "Scan failed due to an internal error.",
                "error_message": str(e),
                "completed_at": datetime.now(timezone.utc).isoformat()
            })
            cls._log(scan_id, f"Scan failed: {str(e)}")

    @classmethod
    def _update_scan(cls, scan_id: str, fields: Dict[str, Any]):
        db.scans.update_one({"id": scan_id}, {"$set": fields})

    @classmethod
    def _update_module_status(cls, scan_id: str, module_name: str, status: ModuleStatusEnum, message: str = "", elapsed: float = 0.0):
        db.scans.update_one(
            {"id": scan_id},
            {"$set": {
                f"{module_name}.status": status.value,
                f"{module_name}.message": message,
                f"{module_name}.elapsed_seconds": elapsed
            }}
        )

    @classmethod
    def _log(cls, scan_id: str, message: str):
        timestamp_str = datetime.now(timezone.utc).strftime("%H:%M:%S")
        db.scans.update_one(
            {"id": scan_id},
            {"$push": {"logs": f"[{timestamp_str}] {message}"}}
        )
