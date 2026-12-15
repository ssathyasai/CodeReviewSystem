import asyncio
import os
import shutil
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional
from pydantic import BaseModel

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Query, Response, UploadFile, status
from fastapi.responses import FileResponse, JSONResponse

from backend.app.config import settings
from backend.app.db.mongo import db
from backend.app.models.ai_review import ReviewActionEnum
from backend.app.models.finding import Finding, FindingStatusEnum
from backend.app.models.governance import (
    GovernanceEvaluationRequest,
    GovernanceEvaluationResult,
    PolicyRule,
)
from backend.app.models.scan import (
    GitHubScanRequest,
    InputTypeEnum,
    ModuleProgress,
    ModuleStatusEnum,
    Scan,
    ScanModulesConfig,
    ScanStatusEnum,
    ScanSummary,
)
from backend.app.models.user import (
    AuthTokenResponse,
    UserLoginRequest,
    UserPublic,
    UserRegisterRequest,
)
from backend.app.services.archive_service import ArchiveSecurityError, ArchiveService
from backend.app.services.auth_service import (
    AUTH_COOKIE_NAME,
    authenticate_user,
    create_access_token,
    get_current_user,
    register_user,
)
from backend.app.services.dast_engine import DastEngine
from backend.app.services.github_service import GitHubSecurityError, GitHubService
from backend.app.services.governance_engine import GovernanceEngine
from backend.app.services.orchestrator import ScanOrchestrator
from backend.app.services.remediation_service import RemediationService
from backend.app.services.report_generator import ReportGenerator

router = APIRouter()


def _get_owned_scan_or_404(scan_id: str, user_id: str) -> Dict[str, Any]:
    """Fetches a scan only if it belongs to the authenticated user."""
    scan = db.scans.find_one({"id": scan_id, "owner_id": user_id})
    if not scan:
        raise HTTPException(status_code=404, detail="Scan not found.")
    return scan


def _set_auth_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        key=AUTH_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        max_age=max(1, settings.AUTH_TOKEN_EXPIRE_HOURS) * 3600,
    )


# -----------------------------------------------------------------------------
# 0. User Accounts & Authentication
# -----------------------------------------------------------------------------
@router.post("/auth/register", response_model=AuthTokenResponse, status_code=status.HTTP_201_CREATED, tags=["Auth"])
async def register_account(payload: UserRegisterRequest, response: Response):
    """Creates a new user account and issues an authenticated session token."""
    user = register_user(payload.full_name, payload.email, payload.password)
    token = create_access_token(user["id"], user["email"])
    _set_auth_cookie(response, token)
    return {"access_token": token, "token_type": "bearer", "user": user}


@router.post("/auth/login", response_model=AuthTokenResponse, tags=["Auth"])
async def login_account(payload: UserLoginRequest, response: Response):
    """Authenticates an existing user and issues a session token."""
    user = authenticate_user(payload.email, payload.password)
    token = create_access_token(user["id"], user["email"])
    _set_auth_cookie(response, token)
    return {"access_token": token, "token_type": "bearer", "user": user}


@router.post("/auth/logout", tags=["Auth"])
async def logout_account(response: Response):
    """Clears the authentication cookie for the current session."""
    response.delete_cookie(key=AUTH_COOKIE_NAME, samesite="lax")
    return {"status": "SUCCESS", "message": "Signed out."}


@router.get("/auth/me", response_model=UserPublic, tags=["Auth"])
async def get_authenticated_user(current_user: Dict[str, Any] = Depends(get_current_user)):
    """Returns the currently authenticated user's profile."""
    return current_user


# -----------------------------------------------------------------------------
# 1. Health & Dashboard Metrics
# -----------------------------------------------------------------------------
@router.get("/health", tags=["System"])
async def health_check():
    return {
        "status": "HEALTHY",
        "app_name": settings.APP_NAME,
        "version": settings.APP_VERSION,
        "database_connected": db.is_connected,
        "database_mode": "MongoDB" if not db.use_fallback else "LocalDocumentStore",
        "timestamp": datetime.now(timezone.utc).isoformat()
    }


@router.get("/metrics", tags=["Dashboard"])
async def get_dashboard_metrics(current_user: Dict[str, Any] = Depends(get_current_user)):
    """Returns aggregated security metrics across the authenticated user's scans."""
    user_id = current_user["id"]
    all_scans = list(db.scans.find({"owner_id": user_id}).sort("created_at", -1))
    all_findings = list(db.findings.find({"owner_id": user_id}))

    total_scans = len(all_scans)
    completed_scans = sum(1 for s in all_scans if s.get("status") == "COMPLETED")
    running_scans = sum(1 for s in all_scans if s.get("status") in ["RUNNING", "QUEUED"])

    crit_cnt = sum(1 for f in all_findings if f.get("severity") == "CRITICAL")
    high_cnt = sum(1 for f in all_findings if f.get("severity") == "HIGH")
    med_cnt = sum(1 for f in all_findings if f.get("severity") == "MEDIUM")
    low_cnt = sum(1 for f in all_findings if f.get("severity") == "LOW")
    info_cnt = sum(1 for f in all_findings if f.get("severity") == "INFO")

    # Severity distribution
    severity_distribution = [
        {"name": "Critical", "value": crit_cnt, "color": "#EF4444"},
        {"name": "High", "value": high_cnt, "color": "#F97316"},
        {"name": "Medium", "value": med_cnt, "color": "#EAB308"},
        {"name": "Low", "value": low_cnt, "color": "#3B82F6"},
        {"name": "Info", "value": info_cnt, "color": "#94A3B8"}
    ]

    # Findings by language
    lang_counts: Dict[str, int] = {}
    for s in all_scans:
        for l in s.get("languages", []):
            lang_name = l.get("language", "Unknown")
            lang_counts[lang_name] = lang_counts.get(lang_name, 0) + l.get("files_count", 0)

    findings_by_lang = [{"language": k, "files": v} for k, v in sorted(lang_counts.items(), key=lambda x: x[1], reverse=True)[:6]]

    # Vulnerability trends over recent scans
    recent_trends = []
    for s in reversed(all_scans[:7]):
        summary = s.get("summary", {})
        recent_trends.append({
            "scan_id": s.get("id", "")[:8],
            "project": s.get("project_name", "Project")[:12],
            "critical": summary.get("critical", 0),
            "high": summary.get("high", 0),
            "medium": summary.get("medium", 0),
            "total": summary.get("total_findings", 0)
        })

    return {
        "total_scans": total_scans,
        "completed_scans": completed_scans,
        "running_scans": running_scans,
        "total_vulnerabilities": len(all_findings),
        "critical_count": crit_cnt,
        "high_count": high_cnt,
        "medium_count": med_cnt,
        "low_count": low_cnt,
        "projects_analyzed": len({s.get("project_name") for s in all_scans}),
        "severity_distribution": severity_distribution,
        "findings_by_language": findings_by_lang,
        "vulnerability_trends": recent_trends,
        "recent_scans": all_scans[:5]
    }


# -----------------------------------------------------------------------------
# 2. Project Submissions & Scans
# -----------------------------------------------------------------------------
@router.post("/scans/upload", tags=["Scans"])
async def upload_and_scan_zip(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    project_name: Optional[str] = Form(None),
    dast_target_url: Optional[str] = Form(None),
    enable_sast: bool = Form(True),
    enable_secrets: bool = Form(True),
    enable_dependencies: bool = Form(True),
    enable_dast: bool = Form(False),
    enable_governance: bool = Form(True),
    enable_ai_review: bool = Form(True),
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Accepts project ZIP archive, performs security validation, and triggers background scan pipeline."""
    if not file.filename.lower().endswith(".zip"):
        raise HTTPException(status_code=400, detail="Only ZIP archive files (.zip) are accepted.")

    scan_id = f"scan-{uuid.uuid4().hex[:8]}"
    proj_title = project_name or file.filename.removesuffix(".zip").removesuffix(".ZIP")
    
    # Save uploaded file
    zip_dest = settings.UPLOADS_DIR / f"{scan_id}_{file.filename}"
    try:
        with open(zip_dest, "wb") as buffer:
            shutil.copyfileobj(file.file, buffer)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to save uploaded file: {str(e)}")

    # Extract safely
    workspace_path = settings.WORKSPACES_DIR / scan_id
    try:
        success, msg, meta = ArchiveService.validate_and_extract_zip(zip_dest, workspace_path)
    except ArchiveSecurityError as e:
        if zip_dest.exists():
            zip_dest.unlink()
        raise HTTPException(status_code=400, detail=f"Archive validation failed: {str(e)}")

    # Create scan record in database
    config = ScanModulesConfig(
        sast=enable_sast,
        secret_scanning=enable_secrets,
        dependency_scanning=enable_dependencies,
        dast=enable_dast,
        llm_governance=enable_governance,
        ai_code_review=enable_ai_review,
        dast_target_url=dast_target_url
    )

    scan = Scan(
        id=scan_id,
        owner_id=current_user["id"],
        project_name=proj_title,
        input_type=InputTypeEnum.ZIP,
        source_identifier=file.filename,
        workspace_path=str(workspace_path),
        config=config,
        status=ScanStatusEnum.QUEUED,
        current_stage="Queued for analysis..."
    )

    db.scans.insert_one(scan.model_dump())

    # Trigger background pipeline
    background_tasks.add_task(ScanOrchestrator.run_analysis_pipeline, scan_id, workspace_path)

    return {
        "status": "SUCCESS",
        "message": "Project ZIP accepted and scan initiated successfully.",
        "scan_id": scan_id,
        "project_name": proj_title,
        "metadata": meta
    }


@router.post("/scans/github", tags=["Scans"])
async def scan_github_repository(
    request: GitHubScanRequest,
    background_tasks: BackgroundTasks,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Clones GitHub repository using shallow clone, validates URL safety, and starts scan pipeline."""
    valid, err_or_url = GitHubService.validate_repo_url(request.repo_url)
    if not valid:
        raise HTTPException(status_code=400, detail=f"Invalid GitHub repository URL: {err_or_url}")

    scan_id = f"scan-{uuid.uuid4().hex[:8]}"
    repo_name = request.repo_url.rstrip("/").split("/")[-1].removesuffix(".git")
    workspace_path = settings.WORKSPACES_DIR / scan_id

    # Create scan record in database
    config = ScanModulesConfig(
        sast=request.enable_sast,
        secret_scanning=request.enable_secrets,
        dependency_scanning=request.enable_dependencies,
        dast=request.enable_dast,
        llm_governance=request.enable_governance,
        ai_code_review=request.enable_ai_review,
        dast_target_url=request.dast_target_url
    )

    scan = Scan(
        id=scan_id,
        owner_id=current_user["id"],
        project_name=repo_name,
        input_type=InputTypeEnum.GITHUB,
        source_identifier=request.repo_url,
        branch_or_commit=request.branch or request.commit or "default",
        workspace_path=str(workspace_path),
        config=config,
        status=ScanStatusEnum.QUEUED,
        current_stage="Cloning GitHub repository..."
    )

    db.scans.insert_one(scan.model_dump())

    async def _async_clone_and_start():
        try:
            clone_info = await asyncio.to_thread(
                GitHubService.clone_repository,
                repo_url=request.repo_url,
                target_dir=workspace_path,
                branch=request.branch,
                commit=request.commit,
                auth_token=request.auth_token,
            )
            db.scans.update_one({"id": scan_id}, {"$set": {"commit_hash": clone_info.get("commit_sha")}})
            await ScanOrchestrator.run_analysis_pipeline(scan_id, workspace_path)
        except GitHubSecurityError as e:
            db.scans.update_one({"id": scan_id}, {"$set": {
                "status": ScanStatusEnum.FAILED.value,
                "current_stage": f"GitHub checkout failed: {str(e)}",
                "error_message": str(e)
            }})
        except Exception as e:
            db.scans.update_one({"id": scan_id}, {"$set": {
                "status": ScanStatusEnum.FAILED.value,
                "current_stage": f"Scan failed: {str(e)}",
                "error_message": str(e)
            }})

    background_tasks.add_task(_async_clone_and_start)

    return {
        "status": "SUCCESS",
        "message": "GitHub repository scan job queued.",
        "scan_id": scan_id,
        "repo_url": request.repo_url,
        "project_name": repo_name
    }


@router.get("/scans", tags=["Scans"])
async def list_scans(
    status: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=100),
    skip: int = Query(0, ge=0),
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Lists recent scans owned by the authenticated user."""
    query: Dict[str, Any] = {"owner_id": current_user["id"]}
    if status:
        query["status"] = status.upper()

    cursor = db.scans.find(query).sort("created_at", -1).skip(skip).limit(limit)
    scans = list(cursor)
    return {"total": db.scans.count_documents(query), "scans": scans}


@router.get("/scans/{scan_id}", tags=["Scans"])
async def get_scan_details(scan_id: str, current_user: Dict[str, Any] = Depends(get_current_user)):
    """Retrieves full status, progress percentage, stage, and module state of a scan."""
    return _get_owned_scan_or_404(scan_id, current_user["id"])


@router.post("/scans/{scan_id}/cancel", tags=["Scans"])
async def cancel_scan(scan_id: str, current_user: Dict[str, Any] = Depends(get_current_user)):
    """Cancels a currently queued or running scan."""
    _get_owned_scan_or_404(scan_id, current_user["id"])
    ScanOrchestrator.cancel_scan(scan_id)
    return {"status": "SUCCESS", "message": f"Scan {scan_id} cancellation requested."}


@router.get("/scans/{scan_id}/directory", tags=["Scans"])
async def get_scan_directory(scan_id: str, current_user: Dict[str, Any] = Depends(get_current_user)):
    """
    Returns the workspace directory structure, file hierarchy, file metadata,
    and associated finding counts for the uploaded or cloned project.
    """
    scan = _get_owned_scan_or_404(scan_id, current_user["id"])

    workspace_str = scan.get("workspace_path")
    workspace_path = Path(workspace_str) if workspace_str else None

    # Fetch findings to annotate files with issue counts
    findings = list(db.findings.find({"scan_id": scan_id}))
    file_findings_map: Dict[str, Dict[str, Any]] = {}
    for f in findings:
        fpath = (f.get("file_path") or "").replace("\\", "/").lstrip("/")
        if fpath:
            if fpath not in file_findings_map:
                file_findings_map[fpath] = {"total": 0, "critical": 0, "high": 0, "medium": 0, "low": 0}
            file_findings_map[fpath]["total"] += 1
            sev = (f.get("severity") or "LOW").lower()
            if sev in file_findings_map[fpath]:
                file_findings_map[fpath][sev] += 1

    files_list = []
    tree = {
        "name": scan.get("project_name") or "root",
        "path": "",
        "type": "directory",
        "children": [],
        "findings_count": len(findings)
    }

    def insert_into_tree(root_node: Dict[str, Any], rel_parts: List[str], file_info: Dict[str, Any]):
        curr = root_node
        curr_path = ""
        for part in rel_parts[:-1]:
            curr_path = f"{curr_path}/{part}" if curr_path else part
            found = next((c for c in curr["children"] if c["name"] == part and c["type"] == "directory"), None)
            if not found:
                found = {
                    "name": part,
                    "path": curr_path,
                    "type": "directory",
                    "children": [],
                    "findings_count": 0
                }
                curr["children"].append(found)
            found["findings_count"] += file_info.get("findings_count", 0)
            curr = found

        curr["children"].append({
            "name": rel_parts[-1],
            "path": file_info["path"],
            "type": "file",
            "size": file_info.get("size", 0),
            "lines": file_info.get("lines", 0),
            "extension": file_info.get("extension", ""),
            "findings_count": file_info.get("findings_count", 0),
            "severity_breakdown": file_info.get("severity_breakdown", {})
        })

    # 1. Walk workspace if on disk
    if workspace_path and workspace_path.exists():
        excluded_dirs = {".git", ".svn", "__pycache__", "node_modules", ".venv", "venv", ".idea", ".vscode"}
        for root, dirs, files in os.walk(workspace_path):
            dirs[:] = [d for d in dirs if d not in excluded_dirs]
            for file_name in files:
                full_path = Path(root) / file_name
                try:
                    rel_p = str(full_path.relative_to(workspace_path)).replace("\\", "/")
                    size_b = full_path.stat().st_size
                    ext = full_path.suffix.lower()

                    lines_cnt = 0
                    if size_b < 500000:
                        try:
                            with open(full_path, "r", encoding="utf-8", errors="ignore") as fp:
                                lines_cnt = sum(1 for _ in fp)
                        except Exception:
                            pass

                    f_findings = file_findings_map.get(rel_p, {"total": 0, "critical": 0, "high": 0, "medium": 0, "low": 0})
                    file_info = {
                        "path": rel_p,
                        "name": file_name,
                        "size": size_b,
                        "lines": lines_cnt,
                        "extension": ext,
                        "findings_count": f_findings["total"],
                        "severity_breakdown": f_findings
                    }
                    files_list.append(file_info)
                    insert_into_tree(tree, rel_p.split("/"), file_info)
                except Exception:
                    pass

    # 2. If workspace empty, populate from findings
    if not files_list and file_findings_map:
        for fpath, fstats in file_findings_map.items():
            parts = fpath.split("/")
            ext = "." + parts[-1].split(".")[-1] if "." in parts[-1] else ""
            file_info = {
                "path": fpath,
                "name": parts[-1],
                "size": 1500,
                "lines": 45,
                "extension": ext,
                "findings_count": fstats["total"],
                "severity_breakdown": fstats
            }
            files_list.append(file_info)
            insert_into_tree(tree, parts, file_info)

    def sort_tree(node: Dict[str, Any]):
        if "children" in node:
            node["children"].sort(key=lambda x: (0 if x["type"] == "directory" else 1, x["name"].lower()))
            for child in node["children"]:
                if child["type"] == "directory":
                    sort_tree(child)

    sort_tree(tree)

    total_dirs = max(1, len(set("/".join(f["path"].split("/")[:-1]) for f in files_list if "/" in f["path"])))
    total_size = sum(f.get("size", 0) for f in files_list)

    return {
        "status": "SUCCESS",
        "scan_id": scan_id,
        "project_name": scan.get("project_name"),
        "input_type": scan.get("input_type"),
        "source_identifier": scan.get("source_identifier"),
        "workspace_path": str(workspace_path) if workspace_path else "",
        "total_files": len(files_list),
        "total_directories": max(1, total_dirs),
        "total_size_bytes": total_size,
        "tree": tree,
        "files": files_list
    }


@router.get("/scans/{scan_id}/files/content", tags=["Scans"])
async def get_scan_file_content(
    scan_id: str,
    file_path: str = Query(...),
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Retrieves safe file content from the scan workspace for preview."""
    scan = _get_owned_scan_or_404(scan_id, current_user["id"])

    workspace_str = scan.get("workspace_path")
    if not workspace_str:
        raise HTTPException(status_code=404, detail="Workspace not available.")

    workspace_path = Path(workspace_str).resolve()
    target_file = (workspace_path / file_path.lstrip("/\\")).resolve()

    try:
        target_file.relative_to(workspace_path)
    except ValueError:
        raise HTTPException(status_code=403, detail="Access denied: path traversal detected.")

    if not target_file.exists() or not target_file.is_file():
        raise HTTPException(status_code=404, detail=f"File '{file_path}' not found in workspace.")

    if target_file.stat().st_size > 200000:
        return {"file_path": file_path, "truncated": True, "content": "File is too large for inline preview."}

    try:
        with open(target_file, "r", encoding="utf-8", errors="replace") as f:
            content = f.read()
        return {"file_path": file_path, "content": content, "lines": len(content.splitlines())}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to read file: {str(e)}")


# -----------------------------------------------------------------------------
# 3. Findings Management
# -----------------------------------------------------------------------------
@router.get("/scans/{scan_id}/findings", tags=["Findings"])
async def get_scan_findings(
    scan_id: str,
    severity: Optional[str] = Query(None),
    category: Optional[str] = Query(None),
    scanner: Optional[str] = Query(None),
    status: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Returns normalized security findings for a scan with full filtering support."""
    _get_owned_scan_or_404(scan_id, current_user["id"])
    query: Dict[str, Any] = {"scan_id": scan_id}
    
    if severity:
        query["severity"] = severity.upper()
    if category:
        query["category"] = category
    if scanner:
        query["scanner"] = {"$regex": scanner, "$options": "i"}
    if status:
        query["status"] = status.upper()
    if search:
        query["$or"] = [
            {"title": {"$regex": search, "$options": "i"}},
            {"description": {"$regex": search, "$options": "i"}},
            {"file_path": {"$regex": search, "$options": "i"}},
            {"rule_id": {"$regex": search, "$options": "i"}}
        ]

    findings = list(db.findings.find(query).sort("severity", 1))
    return {
        "scan_id": scan_id,
        "total": len(findings),
        "findings": findings
    }


@router.get("/findings", tags=["Findings"])
async def get_all_findings(
    severity: Optional[str] = Query(None),
    status: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    limit: int = Query(100, ge=1, le=500),
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Global findings query across the authenticated user's scanned projects."""
    query: Dict[str, Any] = {"owner_id": current_user["id"]}
    if severity:
        query["severity"] = severity.upper()
    if status:
        query["status"] = status.upper()
    if search:
        query["$or"] = [
            {"title": {"$regex": search, "$options": "i"}},
            {"file_path": {"$regex": search, "$options": "i"}}
        ]
    findings = list(db.findings.find(query).sort("created_at", -1).limit(limit))
    return {"total": len(findings), "findings": findings}


@router.post("/scans/{scan_id}/findings/{finding_id}/status", tags=["Findings"])
async def update_finding_status(
    scan_id: str,
    finding_id: str,
    new_status: FindingStatusEnum = Form(...),
    notes: Optional[str] = Form(None),
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Updates status of a finding (e.g. FALSE_POSITIVE, CONFIRMED, RESOLVED)."""
    _get_owned_scan_or_404(scan_id, current_user["id"])
    update_data: Dict[str, Any] = {
        "status": new_status.value,
        "is_false_positive": (new_status == FindingStatusEnum.FALSE_POSITIVE),
        "updated_at": datetime.now(timezone.utc).isoformat()
    }
    if notes:
        update_data["review_notes"] = notes

    res = db.findings.update_one({"id": finding_id, "scan_id": scan_id}, {"$set": update_data})
    if res.modified_count == 0:
        raise HTTPException(status_code=404, detail="Finding not found.")
    return {"status": "SUCCESS", "message": f"Finding status updated to {new_status.value}"}


# -----------------------------------------------------------------------------
# 4. AI Code Review & Remediation
# -----------------------------------------------------------------------------
@router.get("/scans/{scan_id}/reviews", tags=["AI Code Review"])
async def get_ai_reviews(scan_id: str, current_user: Dict[str, Any] = Depends(get_current_user)):
    """Retrieves AI-generated code review recommendations and patch diffs."""
    _get_owned_scan_or_404(scan_id, current_user["id"])
    review_doc = db.ai_reviews.find_one({"scan_id": scan_id})
    if not review_doc:
        raise HTTPException(status_code=404, detail="AI review not found for this scan.")
    return review_doc


@router.post("/scans/{scan_id}/reviews/{recommendation_id}/action", tags=["AI Code Review"])
async def apply_review_action(
    scan_id: str,
    recommendation_id: str,
    action: ReviewActionEnum = Form(...),
    comment: Optional[str] = Form(None),
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Allows developer to approve, reject, or mark verified for an AI suggested patch."""
    _get_owned_scan_or_404(scan_id, current_user["id"])
    review_doc = db.ai_reviews.find_one({"scan_id": scan_id})
    if not review_doc:
        raise HTTPException(status_code=404, detail="AI review not found.")

    recs = review_doc.get("recommendations", [])
    updated = False
    for r in recs:
        if r.get("id") == recommendation_id:
            r["status"] = action.value
            r["reviewer_comment"] = comment
            if "patch" in r and r["patch"]:
                r["patch"]["status"] = action.value
            updated = True
            break

    if not updated:
        raise HTTPException(status_code=404, detail="Recommendation not found.")

    # Recompute summary counts
    app_cnt = sum(1 for r in recs if r.get("status") == ReviewActionEnum.APPROVE.value)
    rej_cnt = sum(1 for r in recs if r.get("status") == ReviewActionEnum.REJECT.value)
    pend_cnt = sum(1 for r in recs if r.get("status") == ReviewActionEnum.PENDING.value)

    db.ai_reviews.update_one(
        {"scan_id": scan_id},
        {"$set": {
            "recommendations": recs,
            "approved_count": app_cnt,
            "rejected_count": rej_cnt,
            "pending_count": pend_cnt
        }}
    )
    return {"status": "SUCCESS", "message": f"Review action '{action.value}' recorded."}


# -----------------------------------------------------------------------------
# 4.1 Automated Remediation & Production-Ready Code Export
# -----------------------------------------------------------------------------
@router.post("/scans/{scan_id}/remediate", tags=["Remediation"])
async def remediate_scan_code(scan_id: str, current_user: Dict[str, Any] = Depends(get_current_user)):
    """
    Executes automated end-to-end remediations across the scanned codebase:
    - Patches SQL injections into parameterized queries
    - Eliminates hardcoded secrets into secure environment variables
    - Removes deserialization vulnerabilities (pickle -> json)
    - Fixes XSS sinks and missing input validations
    - Resolves mutable defaults and syntax/complexity bugs
    - Upgrades vulnerable dependencies
    - Packages 100% production-ready clean repository
    """
    _get_owned_scan_or_404(scan_id, current_user["id"])
    res = RemediationService.apply_all_fixes(scan_id)
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("message", "Remediation failed"))
    return res


@router.get("/scans/{scan_id}/download-fixed", tags=["Remediation"])
async def download_production_ready_zip(scan_id: str, current_user: Dict[str, Any] = Depends(get_current_user)):
    """Downloads the cleanly remediated, production-ready code archive."""
    scan = _get_owned_scan_or_404(scan_id, current_user["id"])

    clean_zip = settings.REPORTS_DIR / f"{scan_id}_production_ready.zip"
    if not clean_zip.exists():
        workspace_str = scan.get("workspace_path")
        if not workspace_str:
            raise HTTPException(status_code=404, detail="Workspace directory unavailable.")
        workspace_path = Path(workspace_str)
        if not workspace_path.exists():
            raise HTTPException(status_code=404, detail="Workspace files not found on disk.")
        RemediationService.apply_all_fixes(scan_id)

    if not clean_zip.exists():
        raise HTTPException(status_code=500, detail="Failed to package production-ready archive.")

    proj_name = (scan.get("project_name") or "codebase").replace(" ", "_")
    return FileResponse(
        str(clean_zip),
        media_type="application/zip",
        filename=f"{proj_name}_production_ready.zip"
    )


# -----------------------------------------------------------------------------
# 5. DAST Dynamic Analysis
# -----------------------------------------------------------------------------
@router.post("/scans/{scan_id}/dast", tags=["DAST"])
async def trigger_dast_scan(
    scan_id: str,
    target_url: str = Form(...),
    background_tasks: BackgroundTasks = None,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Configures and runs an authorized DAST scan against target URL."""
    _get_owned_scan_or_404(scan_id, current_user["id"])
    valid, msg = DastEngine.validate_target_safety(target_url)
    if not valid:
        raise HTTPException(status_code=400, detail=f"DAST Target Rejected: {msg}")

    dast_res = await DastEngine.run_dast_scan(target_url, scan_id)
    dast_findings = DastEngine.convert_dast_alerts_to_findings(dast_res, scan_id)
    if dast_findings:
        for f in dast_findings:
            f.owner_id = current_user["id"]
        db.findings.insert_many([f.dict() for f in dast_findings])

    return dast_res.dict()


@router.get("/scans/{scan_id}/dast", tags=["DAST"])
async def get_scan_dast_results(scan_id: str, current_user: Dict[str, Any] = Depends(get_current_user)):
    """Retrieves DAST analysis results, alerts, and endpoint security tree."""
    scan = _get_owned_scan_or_404(scan_id, current_user["id"])

    target = scan.get("config", {}).get("dast_target_url")
    if not target:
        return {"status": "NOT_RUN", "message": "No DAST target configured for this scan."}

    # Fetch DAST alerts from findings collection
    dast_findings = list(db.findings.find({"scan_id": scan_id, "scanner": "OWASP ZAP / DAST Engine"}))
    return {
        "target_url": target,
        "status": scan.get("module_dast", {}).get("status", "NOT_RUN"),
        "alerts_count": len(dast_findings),
        "findings": dast_findings
    }


# -----------------------------------------------------------------------------
# 6. LLM Governance
# -----------------------------------------------------------------------------
@router.post("/governance/evaluate", response_model=GovernanceEvaluationResult, tags=["LLM Governance"])
async def evaluate_governance(
    request: GovernanceEvaluationRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Real-time policy evaluation endpoint: checks prompt injection, entity redaction, and policy enforcement."""
    result = GovernanceEngine.evaluate_text(request, owner_id=current_user["id"])
    return result


@router.get("/governance/policies", tags=["LLM Governance"])
async def list_governance_policies(current_user: Dict[str, Any] = Depends(get_current_user)):
    """Returns configured LLM Governance guardrail policies."""
    policies = list(db.governance_policies.find())
    if not policies:
        # Return default initialized rules
        from backend.app.services.governance_engine import PROMPT_INJECTION_PATTERNS
        return [{"id": p["id"], "name": p["name"], "category": p["category"].value, "severity": p["severity"], "action": p["action"].value, "is_enabled": True} for p in PROMPT_INJECTION_PATTERNS]
    return policies


@router.get("/governance/events", tags=["LLM Governance"])
async def list_governance_audit_events(
    limit: int = Query(50, ge=1, le=200),
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Returns immutable governance audit logs for the authenticated user."""
    events = list(db.governance_events.find({"owner_id": current_user["id"]}).sort("timestamp", -1).limit(limit))
    return {"total": len(events), "events": events}


# -----------------------------------------------------------------------------
# 7. Unified Reports (JSON & PDF)
# -----------------------------------------------------------------------------
@router.get("/scans/{scan_id}/report", tags=["Reports"])
async def get_scan_report(
    scan_id: str,
    format: str = Query("json", pattern="^(json|pdf)$"),
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    """Generates and downloads Unified Security Report in JSON or PDF format."""
    scan_doc = _get_owned_scan_or_404(scan_id, current_user["id"])

    findings = [Finding(**f) for f in db.findings.find({"scan_id": scan_id})]
    ai_rev_doc = db.ai_reviews.find_one({"scan_id": scan_id})
    ai_review = None
    if ai_rev_doc:
        try:
            from backend.app.models.ai_review import AiReviewSummary
            ai_review = AiReviewSummary(**ai_rev_doc)
        except Exception:
            pass

    scan_obj = Scan(**scan_doc)

    if format == "pdf":
        pdf_path = settings.REPORTS_DIR / f"security_report_{scan_id}.pdf"
        if not pdf_path.exists():
            pdf_path = ReportGenerator.generate_pdf_report(scan_obj, findings, None, ai_review, None)
        return FileResponse(
            str(pdf_path),
            media_type="application/pdf",
            filename=f"Security_Report_{scan_obj.project_name}_{scan_id}.pdf"
        )
    else:
        report_data = ReportGenerator.generate_json_report(scan_obj, findings, None, ai_review, None)
        return report_data


# -----------------------------------------------------------------------------
# 12. Settings & AI Engine Configuration
# -----------------------------------------------------------------------------
class SystemSettingsUpdate(BaseModel):
    ai_provider: Optional[str] = None
    groq_api_key: Optional[str] = None
    groq_model: Optional[str] = None
    ollama_url: Optional[str] = None
    ollama_model: Optional[str] = None
    openai_api_key: Optional[str] = None
    gemini_api_key: Optional[str] = None
    max_upload_size_mb: Optional[int] = None
    dast_allow_local_targets: Optional[bool] = None


def _get_user_settings_doc(user_id: str) -> Dict[str, Any]:
    return db.user_settings.find_one({"user_id": user_id}) or {}


@router.get("/settings", tags=["Settings"])
async def get_system_settings(current_user: Dict[str, Any] = Depends(get_current_user)):
    cfg = _get_user_settings_doc(current_user["id"])
    return {
        "ai_provider": cfg.get("ai_provider", settings.AI_PROVIDER),
        "groq_configured": bool(cfg.get("groq_api_key") or settings.GROQ_API_KEY),
        "groq_model": cfg.get("groq_model", settings.GROQ_MODEL),
        "ollama_url": cfg.get("ollama_url", settings.OLLAMA_URL),
        "ollama_model": cfg.get("ollama_model", settings.OLLAMA_MODEL),
        "openai_configured": bool(cfg.get("openai_api_key") or settings.OPENAI_API_KEY),
        "openai_model": cfg.get("openai_model", settings.OPENAI_MODEL),
        "gemini_configured": bool(cfg.get("gemini_api_key") or settings.GEMINI_API_KEY),
        "max_upload_size_mb": cfg.get("max_upload_size_mb", settings.MAX_UPLOAD_SIZE_MB),
        "dast_allow_local_targets": cfg.get("dast_allow_local_targets", settings.DAST_ALLOW_LOCAL_TARGETS),
    }


@router.post("/settings", tags=["Settings"])
async def update_system_settings(
    payload: SystemSettingsUpdate,
    current_user: Dict[str, Any] = Depends(get_current_user),
):
    user_id = current_user["id"]
    existing = _get_user_settings_doc(user_id)
    updates: Dict[str, Any] = {"user_id": user_id, "updated_at": datetime.now(timezone.utc).isoformat()}

    if payload.ai_provider is not None:
        updates["ai_provider"] = payload.ai_provider.lower()
    if payload.groq_api_key is not None and payload.groq_api_key.strip():
        updates["groq_api_key"] = payload.groq_api_key.strip()
    if payload.groq_model is not None and payload.groq_model.strip():
        updates["groq_model"] = payload.groq_model.strip()
    if payload.ollama_url is not None and payload.ollama_url.strip():
        updates["ollama_url"] = payload.ollama_url.strip()
    if payload.ollama_model is not None and payload.ollama_model.strip():
        updates["ollama_model"] = payload.ollama_model.strip()
    if payload.openai_api_key is not None and payload.openai_api_key.strip():
        updates["openai_api_key"] = payload.openai_api_key.strip()
    if payload.gemini_api_key is not None and payload.gemini_api_key.strip():
        updates["gemini_api_key"] = payload.gemini_api_key.strip()
    if payload.max_upload_size_mb is not None:
        updates["max_upload_size_mb"] = payload.max_upload_size_mb
    if payload.dast_allow_local_targets is not None:
        updates["dast_allow_local_targets"] = payload.dast_allow_local_targets

    if existing:
        db.user_settings.update_one({"user_id": user_id}, {"$set": updates})
    else:
        db.user_settings.insert_one(updates)

    merged = {**existing, **updates}
    active_provider = merged.get("ai_provider", settings.AI_PROVIDER)
    groq_model = merged.get("groq_model", settings.GROQ_MODEL)
    ollama_model = merged.get("ollama_model", settings.OLLAMA_MODEL)

    return {
        "status": "SUCCESS",
        "message": "Settings updated successfully.",
        "current_ai_provider": active_provider,
        "current_model": groq_model if active_provider == "groq" else (ollama_model if active_provider == "ollama" else active_provider),
    }

