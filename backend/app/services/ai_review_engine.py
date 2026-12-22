import asyncio
import json
import logging
import re
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx
from backend.app.config import settings
from backend.app.models.ai_review import (
    AiReviewItem,
    AiReviewSummary,
    PatchSuggestion,
    ReviewActionEnum,
    SuggestionSourceEnum,
    ValidationStatusEnum,
)
from backend.app.models.finding import Finding
from backend.app.services.governance_engine import GovernanceEngine
from backend.app.services.recommendation_validator import (
    assess_contextual_false_positive,
    build_real_unified_diff,
    detect_language_and_framework,
    extract_code_context,
    validate_patch_recommendation,
)
from backend.app.services.risk_scoring import calculate_risk_score, compute_quality_grade

logger = logging.getLogger("codereview.ai_review")


def _confidence_label(score: Optional[float]) -> str:
    if score is None or score <= 0.0:
        return "UNKNOWN"
    if score >= 0.8:
        return "HIGH"
    if score >= 0.55:
        return "MEDIUM"
    return "LOW"


def _strip_code_fences(raw: str) -> str:
    text = (raw or "").strip()
    if text.startswith("```"):
        lines = text.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        text = "\n".join(lines).strip()
    return text


class AiReviewEngine:
    @classmethod
    async def generate_code_reviews(
        cls,
        workspace_path: Path,
        findings: List[Finding],
        scan_id: str,
        user_settings: Optional[Dict[str, Any]] = None,
        project_context: Optional[Dict[str, Any]] = None,
    ) -> AiReviewSummary:
        """
        Generates language-aware, context-grounded, validated AI code reviews and patches.
        Pre-redacts secrets before calling external AI providers and separates deterministic
        code-quality fixes, rule-based security fixes, and AI-generated suggestions.
        """
        recommendations: List[AiReviewItem] = []

        # Prioritize CRITICAL/HIGH/MEDIUM first, and cover all findings (up to 150) with deterministic/rule checks
        # while capping external LLM calls to top 15 priority findings for latency safety.
        priority_ordered = sorted(
            findings,
            key=lambda f: {"CRITICAL": 0, "HIGH": 1, "MEDIUM": 2, "LOW": 3, "INFO": 4}.get(
                str(getattr(f, "severity", "LOW")).upper(), 5
            ),
        )[:150]
        llm_eligible_ids = {f.id for f in priority_ordered[:15]}

        file_cache: Dict[str, List[str]] = {}
        sem = asyncio.Semaphore(5)

        def _read_lines(rel_path: str) -> List[str]:
            if rel_path in file_cache:
                return file_cache[rel_path]
            lines: List[str] = []
            file_full = workspace_path / rel_path
            if file_full.exists() and file_full.is_file():
                try:
                    with open(file_full, "r", encoding="utf-8", errors="ignore") as fp:
                        lines = fp.readlines()
                except Exception:
                    lines = []
            file_cache[rel_path] = lines
            return lines

        # Annotate all findings with language/framework & contextual false-positive hints
        for f in findings:
            if not f.file_path:
                continue
            lines = _read_lines(f.file_path)
            lang, fw = detect_language_and_framework(f.file_path, "".join(lines))
            f.language = lang
            f.framework = fw
            fp_likely, fp_reason = assess_contextual_false_positive(f, f.file_path, lines, lang, fw)
            if fp_likely:
                f.contextual_false_positive_likely = True
                f.false_positive_reason = fp_reason

        provider_errors: List[str] = []

        async def _build_review(finding: Finding) -> Optional[AiReviewItem]:
            if not finding.file_path:
                return None
            orig_lines = _read_lines(finding.file_path)
            allow_external_llm = finding.id in llm_eligible_ids
            async with sem:
                return await cls._generate_single_review(
                    finding,
                    orig_lines,
                    scan_id,
                    user_settings=user_settings if allow_external_llm else {"ai_provider": "local"},
                    project_context=project_context,
                    provider_errors=provider_errors,
                )

        review_results = await asyncio.gather(*(_build_review(f) for f in priority_ordered))
        recommendations = [r for r in review_results if r is not None]

        # Link validated suggestions back to findings
        rec_by_fid = {r.linked_finding_id: r for r in recommendations if r.linked_finding_id}
        for f in findings:
            rec = rec_by_fid.get(f.id)
            if rec and rec.patch and (rec.patch.suggested_code or rec.patch.allow_deletion) and rec.validation_status in {
                ValidationStatusEnum.VALIDATED.value,
                ValidationStatusEnum.UNVERIFIED.value,
            }:
                f.suggested_fix = rec.patch.suggested_code

        strengths = [
            "Modular project structure checked with language- and framework-aware rules.",
            "Secrets and sensitive tokens are redacted before external AI inspection.",
            "Deterministic code quality patches and AI suggestions undergo AST/syntax validation prior to approval.",
        ]
        top_risks = list({f.title for f in priority_ordered[:4]})

        risk_score, _, active_counts = calculate_risk_score(findings)
        grade = compute_quality_grade(risk_score, active_counts)

        cfg = user_settings or {}
        p = (cfg.get("ai_provider") or settings.AI_PROVIDER or "local").lower()
        groq_key = cfg.get("groq_api_key") or settings.GROQ_API_KEY
        openai_key = cfg.get("openai_api_key") or settings.OPENAI_API_KEY
        gemini_key = cfg.get("gemini_api_key") or settings.GEMINI_API_KEY
        groq_model = cfg.get("groq_model") or settings.GROQ_MODEL
        ollama_model = cfg.get("ollama_model") or settings.OLLAMA_MODEL
        openai_model = cfg.get("openai_model") or settings.OPENAI_MODEL
        used_live_llm = any(r.suggestion_source == SuggestionSourceEnum.AI_GENERATED.value for r in recommendations)
        diag_note = provider_errors[0] if provider_errors else None

        if p == "groq":
            if not groq_key:
                model_display = "Hybrid Security Reviewer (Local fallback: missing Groq API key)"
            elif used_live_llm or not recommendations:
                model_display = f"Groq Cloud ({groq_model})"
            else:
                model_display = f"Hybrid Security Reviewer (Local fallback: Groq {groq_model} unavailable)"
        elif p == "ollama":
            if used_live_llm or not recommendations:
                model_display = f"Ollama Local ({ollama_model})"
            else:
                model_display = f"Hybrid Security Reviewer (Local fallback: Ollama {ollama_model} unavailable)"
        elif p == "openai":
            if not openai_key:
                model_display = "Hybrid Security Reviewer (Local fallback: missing OpenAI API key)"
            elif used_live_llm or not recommendations:
                model_display = f"OpenAI ({openai_model})"
            else:
                model_display = f"Hybrid Security Reviewer (Local fallback: OpenAI {openai_model} unavailable)"
        elif p == "gemini":
            if not gemini_key:
                model_display = "Hybrid Security Reviewer (Local fallback: missing Gemini API key)"
            elif used_live_llm or not recommendations:
                model_display = "Google Gemini (gemini-2.0-flash)"
            else:
                model_display = "Hybrid Security Reviewer (Local fallback: Gemini unavailable)"
        else:
            model_display = "Hybrid Security Reviewer (LOCAL)"

        return AiReviewSummary(
            scan_id=scan_id,
            total_recommendations=len(recommendations),
            approved_count=0,
            rejected_count=0,
            pending_count=len(recommendations),
            model_used=model_display,
            provider_status=diag_note,
            overall_code_quality_grade=grade,
            key_strengths=strengths,
            top_risks=top_risks,
            recommendations=recommendations,
        )

    @classmethod
    def _build_redacted_llm_prompt(
        cls,
        finding: Finding,
        orig_code: str,
        code_ctx: Dict[str, Any],
    ) -> str:
        """Builds a structured, secret-redacted prompt with full language & framework context."""
        safe_orig = GovernanceEngine.sanitize_code_for_ai(orig_code)
        safe_imports = GovernanceEngine.sanitize_code_for_ai(code_ctx.get("imports", "") or "None detected")
        safe_scope = GovernanceEngine.sanitize_code_for_ai(code_ctx.get("surrounding_scope", "") or safe_orig)
        safe_desc = GovernanceEngine.sanitize_code_for_ai(finding.description or "")
        safe_title = GovernanceEngine.sanitize_code_for_ai(finding.title or "")
        proj_ctx_str = GovernanceEngine.sanitize_code_for_ai(
            json.dumps(code_ctx.get("project_context", {}), default=str)
        )

        lang = code_ctx.get("language", "Unknown")
        fw = code_ctx.get("framework", "General")

        return f"""You are a senior application security engineer and code reviewer.
Analyze this security/quality finding strictly in the context of the target language and framework.

CRITICAL CONSTRAINTS:
1. Target language is "{lang}" and framework is "{fw}".
2. Suggested code MUST be valid "{lang}" ({fw}) syntax matching the surrounding file.
3. NEVER output JavaScript, React JSX, or Node.js code for Python/Streamlit files, and never mix unrelated languages.
4. Preserve surrounding code and functionality. Do NOT output placeholder code, TODOs, comments-only fixes, or generic unrelated examples.
5. If a safe, directly applicable fix cannot be synthesized without broader architectural changes, set "suggested_code" to "" and "human_review_required" to true.

Context:
- File Path: {finding.file_path} (Line {finding.line_number or 1})
- Language: {lang}
- Framework: {fw}
- Relevant Imports:
{safe_imports}
- Project Context: {proj_ctx_str}
- Finding Title: {safe_title}
- Rule ID: {finding.rule_id} | Severity: {finding.severity} | Category: {finding.category}
- Finding Description: {safe_desc}
- Vulnerable Code:
{safe_orig}
- Surrounding Function / Scope:
{safe_scope}

Respond ONLY with valid JSON with these exact keys:
{{
  "issue_explanation": "clear technical explanation of the issue in {lang}/{fw}",
  "root_cause": "root cause in this code context",
  "confidence": 0.85,
  "original_code": "exact vulnerable line(s) from the file",
  "suggested_code": "exact {lang} replacement code (or empty string if manual review required)",
  "explanation_of_changes": "why these changes fix the flaw while preserving behavior",
  "applicable_language": "{lang}",
  "human_review_required": true,
  "safety_notes": "verification and regression checks"
}}
"""

    @classmethod
    async def _call_llm_for_review(
        cls,
        finding: Finding,
        orig_code: str,
        code_ctx: Dict[str, Any],
        user_settings: Optional[Dict[str, Any]] = None,
        error_sink: Optional[List[str]] = None,
    ) -> Optional[Dict[str, Any]]:
        """
        Queries configured AI provider (Groq, Ollama, OpenAI, Gemini) with redacted rich context.
        Returns a structured dictionary or None on local/fallback, recording concrete error diagnostics.
        """
        cfg = user_settings or {}
        provider = (cfg.get("ai_provider") or settings.AI_PROVIDER or "local").lower()
        if provider == "local":
            return None
        groq_key = cfg.get("groq_api_key") or settings.GROQ_API_KEY
        groq_model = cfg.get("groq_model") or settings.GROQ_MODEL
        ollama_url = cfg.get("ollama_url") or settings.OLLAMA_URL
        ollama_model = cfg.get("ollama_model") or settings.OLLAMA_MODEL
        openai_key = cfg.get("openai_api_key") or settings.OPENAI_API_KEY
        openai_model = cfg.get("openai_model") or settings.OPENAI_MODEL
        gemini_key = cfg.get("gemini_api_key") or settings.GEMINI_API_KEY

        if provider == "groq" and not groq_key:
            if error_sink is not None:
                error_sink.append("Groq provider selected without API key.")
            return None
        if provider == "openai" and not openai_key:
            if error_sink is not None:
                error_sink.append("OpenAI provider selected without API key.")
            return None
        if provider == "gemini" and not gemini_key:
            if error_sink is not None:
                error_sink.append("Gemini provider selected without API key.")
            return None

        prompt = cls._build_redacted_llm_prompt(finding, orig_code, code_ctx)

        def _parse_json_response(content: str, default_lang: str) -> Optional[Dict[str, Any]]:
            parsed = json.loads(_strip_code_fences(content))
            if not isinstance(parsed, dict):
                return None
            raw_conf = parsed.get("confidence")
            if raw_conf is None:
                conf = 0.0
            else:
                try:
                    conf = max(0.0, min(1.0, float(raw_conf)))
                except (TypeError, ValueError):
                    conf = 0.0
            return {
                "issue_explanation": parsed.get("issue_explanation") or parsed.get("explanation") or finding.description,
                "root_cause": parsed.get("root_cause") or "Security or quality defect identified by AI review.",
                "confidence": conf,
                "original_code": parsed.get("original_code") or orig_code,
                "suggested_code": _strip_code_fences(parsed.get("suggested_code") or ""),
                "explanation_of_changes": parsed.get("explanation_of_changes") or parsed.get("explanation") or finding.description,
                "applicable_language": parsed.get("applicable_language") or default_lang,
                "human_review_required": bool(parsed.get("human_review_required", True)),
                "safety_notes": parsed.get("safety_notes") or "Verify patch with automated tests and code review.",
            }

        try:
            lang = code_ctx.get("language", "Unknown")
            async with httpx.AsyncClient(timeout=8.0) as client:
                if provider == "groq":
                    resp = await client.post(
                        "https://api.groq.com/openai/v1/chat/completions",
                        headers={
                            "Authorization": f"Bearer {groq_key}",
                            "Content-Type": "application/json",
                        },
                        json={
                            "model": groq_model,
                            "messages": [
                                {"role": "system", "content": "You are a language-strict security code reviewer outputting only JSON."},
                                {"role": "user", "content": prompt},
                            ],
                            "temperature": 0.15,
                            "response_format": {"type": "json_object"},
                        },
                    )
                    if resp.status_code == 200:
                        content = resp.json()["choices"][0]["message"]["content"]
                        return _parse_json_response(content, lang)
                    if error_sink is not None:
                        error_sink.append(f"Groq API returned HTTP {resp.status_code}.")

                elif provider == "ollama":
                    resp = await client.post(
                        f"{ollama_url.rstrip('/')}/api/chat",
                        json={
                            "model": ollama_model,
                            "messages": [
                                {"role": "system", "content": "You are a language-strict security code reviewer outputting only JSON."},
                                {"role": "user", "content": prompt},
                            ],
                            "stream": False,
                            "format": "json",
                        },
                    )
                    if resp.status_code == 200:
                        content = resp.json().get("message", {}).get("content", "")
                        return _parse_json_response(content, lang)
                    if error_sink is not None:
                        error_sink.append(f"Ollama returned HTTP {resp.status_code}.")

                elif provider == "openai":
                    resp = await client.post(
                        "https://api.openai.com/v1/chat/completions",
                        headers={
                            "Authorization": f"Bearer {openai_key}",
                            "Content-Type": "application/json",
                        },
                        json={
                            "model": openai_model,
                            "messages": [
                                {"role": "system", "content": "You are a language-strict security code reviewer outputting only JSON."},
                                {"role": "user", "content": prompt},
                            ],
                            "temperature": 0.15,
                            "response_format": {"type": "json_object"},
                        },
                    )
                    if resp.status_code == 200:
                        content = resp.json()["choices"][0]["message"]["content"]
                        return _parse_json_response(content, lang)
                    if error_sink is not None:
                        error_sink.append(f"OpenAI API returned HTTP {resp.status_code}.")

                elif provider == "gemini":
                    resp = await client.post(
                        f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key={gemini_key}",
                        headers={"Content-Type": "application/json"},
                        json={
                            "contents": [{"parts": [{"text": prompt}]}],
                            "generationConfig": {
                                "temperature": 0.15,
                                "responseMimeType": "application/json",
                            },
                        },
                    )
                    if resp.status_code == 200:
                        candidates = resp.json().get("candidates", [])
                        content = candidates[0]["content"]["parts"][0]["text"] if candidates else ""
                        if content:
                            return _parse_json_response(content, lang)
                    if error_sink is not None:
                        error_sink.append(f"Gemini API returned HTTP {resp.status_code}.")
        except Exception as e:
            logger.warning(f"Live LLM call to {provider} failed, falling back to local engine: {e}")
            if error_sink is not None:
                error_sink.append(f"{provider} request error: {e}")

        return None

    @classmethod
    async def _generate_single_review(
        cls,
        finding: Finding,
        file_lines: List[str],
        scan_id: str,
        user_settings: Optional[Dict[str, Any]] = None,
        project_context: Optional[Dict[str, Any]] = None,
        provider_errors: Optional[List[str]] = None,
    ) -> Optional[AiReviewItem]:
        """
        Generates a structured, validated recommendation with a real unified diff
        or marks it 'Manual review required' if no safe language-compatible fix can be verified.
        """
        line_num = finding.line_number or 1
        file_content = "".join(file_lines)
        raw_line = file_lines[line_num - 1].rstrip("\r\n") if file_lines and 1 <= line_num <= len(file_lines) else ""
        orig_code = (finding.code_snippet or raw_line).strip()
        if orig_code not in file_content and raw_line.strip():
            orig_code = raw_line.strip()

        code_ctx = extract_code_context(
            finding.file_path or "",
            file_lines,
            line_num,
            orig_code,
            project_context=project_context,
        )
        language = code_ctx["language"]
        framework = code_ctx["framework"]
        fp_likely, fp_reason = assess_contextual_false_positive(
            finding, finding.file_path or "", file_lines, language, framework
        )

        # 1. Try external AI provider if configured
        call_errors: List[str] = []
        llm_res = await cls._call_llm_for_review(finding, orig_code, code_ctx, user_settings=user_settings)
        if llm_res is None and (user_settings or {}).get("ai_provider", "local").lower() != "local":
            # Diagnose config vs network state cleanly without altering test mocks of _call_llm_for_review
            cfg_p = (user_settings or {}).get("ai_provider", "local").lower()
            if cfg_p == "groq" and not ((user_settings or {}).get("groq_api_key") or settings.GROQ_API_KEY):
                call_errors.append("External Groq key missing; deterministic/rule engine used.")
            elif cfg_p == "openai" and not ((user_settings or {}).get("openai_api_key") or settings.OPENAI_API_KEY):
                call_errors.append("External OpenAI key missing; deterministic/rule engine used.")
            elif cfg_p == "gemini" and not ((user_settings or {}).get("gemini_api_key") or settings.GEMINI_API_KEY):
                call_errors.append("External Gemini key missing; deterministic/rule engine used.")
            if provider_errors is not None and call_errors:
                provider_errors.extend(call_errors)

        suggestion_source = SuggestionSourceEnum.RULE_BASED.value
        validation_status = ValidationStatusEnum.MANUAL_REVIEW_REQUIRED.value
        validation_details: List[str] = list(call_errors)
        manual_review_reason: Optional[str] = None
        human_review_required = True
        confidence_score = 0.0

        suggested_code: Optional[str] = None
        issue_explanation = finding.description
        change_explanation = ""
        root_cause = finding.description
        safety_notes = finding.remediation_guidance or "Verify changes against existing tests."
        matched_orig = orig_code
        patched_content: Optional[str] = None
        allow_deletion = False

        if llm_res is not None:
            suggestion_source = SuggestionSourceEnum.AI_GENERATED.value
            issue_explanation = llm_res["issue_explanation"]
            change_explanation = llm_res["explanation_of_changes"]
            root_cause = llm_res["root_cause"]
            safety_notes = llm_res["safety_notes"]
            confidence_score = llm_res["confidence"]
            human_review_required = True
            candidate_sug = (llm_res.get("suggested_code") or "").strip()
            candidate_orig = (llm_res.get("original_code") or orig_code).strip() or orig_code

            if candidate_sug:
                val = validate_patch_recommendation(
                    file_path=finding.file_path or "",
                    file_content=file_content,
                    expected_language=language,
                    original_code=candidate_orig,
                    suggested_code=candidate_sug,
                    llm_applicable_language=llm_res.get("applicable_language"),
                    suggestion_source=SuggestionSourceEnum.AI_GENERATED.value,
                    line_number=line_num,
                )
                validation_details.extend(val["reasons"])
                if val["is_valid"]:
                    suggested_code = val["applied_suggested"]
                    matched_orig = val["matched_original"]
                    patched_content = val["patched_content"]
                    validation_status = val["validation_status"]
                else:
                    validation_status = ValidationStatusEnum.REJECTED.value
                    manual_review_reason = (
                        "Manual review required: AI-generated suggestion failed validation ("
                        + "; ".join(val["reasons"])
                        + ")"
                    )
                    confidence_score = min(confidence_score, 0.4)
            else:
                validation_status = ValidationStatusEnum.MANUAL_REVIEW_REQUIRED.value
                manual_review_reason = "Manual review required: AI reviewer could not synthesize a safe automated replacement."
                validation_details.append(manual_review_reason)
        else:
            # 2. Deterministic & language-aware rule engine
            rule_res = cls._craft_language_aware_rule_patch(
                finding, orig_code, code_ctx, file_content, file_lines=file_lines
            )
            (
                candidate_orig,
                candidate_sug,
                change_explanation,
                root_cause,
                safety_notes,
                confidence_score,
                rule_manual_reason,
                det_source,
                allow_deletion,
            ) = rule_res
            issue_explanation = finding.description

            if candidate_sug is not None and (candidate_sug != "" or allow_deletion):
                val = validate_patch_recommendation(
                    file_path=finding.file_path or "",
                    file_content=file_content,
                    expected_language=language,
                    original_code=candidate_orig,
                    suggested_code=candidate_sug,
                    llm_applicable_language=language,
                    suggestion_source=det_source,
                    line_number=line_num,
                    allow_deletion=allow_deletion,
                )
                validation_details.extend(val["reasons"])
                if val["is_valid"]:
                    suggestion_source = det_source
                    suggested_code = val["applied_suggested"]
                    matched_orig = val["matched_original"]
                    patched_content = val["patched_content"]
                    validation_status = val["validation_status"]
                    human_review_required = True
                else:
                    suggestion_source = SuggestionSourceEnum.MANUAL_REVIEW_REQUIRED.value
                    validation_status = ValidationStatusEnum.MANUAL_REVIEW_REQUIRED.value
                    manual_review_reason = (
                        "Manual review required: automated patch failed safety validation ("
                        + "; ".join(val["reasons"])
                        + ")"
                    )
            else:
                suggestion_source = SuggestionSourceEnum.MANUAL_REVIEW_REQUIRED.value
                validation_status = ValidationStatusEnum.MANUAL_REVIEW_REQUIRED.value
                manual_review_reason = rule_manual_reason or "Manual review required"
                validation_details.append(manual_review_reason)

        patch: Optional[PatchSuggestion] = None
        if patched_content is not None and (suggested_code or allow_deletion):
            real_diff = build_real_unified_diff(finding.file_path or "unknown", file_content, patched_content)
            patch = PatchSuggestion(
                id=f"patch-{uuid.uuid4().hex[:6]}",
                file_path=finding.file_path or "unknown",
                line_start=line_num,
                line_end=line_num,
                original_code=matched_orig,
                suggested_code=suggested_code or "",
                diff_unified=real_diff,
                explanation=change_explanation or issue_explanation,
                safety_notes=safety_notes,
                applicable_language=language,
                applicable_framework=framework,
                suggestion_source=suggestion_source,
                validation_status=validation_status,
                validation_details=validation_details,
                allow_deletion=allow_deletion,
                status=ReviewActionEnum.PENDING,
            )

        if fp_likely:
            confidence_score = min(confidence_score, 0.45)

        return AiReviewItem(
            id=f"rev-{uuid.uuid4().hex[:8]}",
            scan_id=scan_id,
            file_path=finding.file_path or "unknown",
            line_number=line_num,
            title=f"Review for {finding.title}",
            linked_finding_id=finding.id,
            severity=finding.severity,
            category=finding.category,
            explanation_simple=change_explanation or issue_explanation,
            issue_explanation=issue_explanation,
            root_cause=root_cause,
            patch=patch,
            maintainability_impact=(
                "High: Language-verified remediation patch available for developer approval."
                if patch
                else "Manual review required before modifying source code."
            ),
            confidence_score=round(confidence_score, 2),
            confidence_label=_confidence_label(confidence_score),
            applicable_language=language,
            applicable_framework=framework,
            suggestion_source=suggestion_source,
            validation_status=validation_status,
            validation_details=validation_details,
            human_review_required=human_review_required,
            manual_review_reason=manual_review_reason,
            contextual_false_positive_likely=fp_likely,
            false_positive_reason=fp_reason,
            status=ReviewActionEnum.PENDING,
        )

    @staticmethod
    def _craft_language_aware_rule_patch(
        finding: Finding,
        orig_code: str,
        code_ctx: Dict[str, Any],
        file_content: str,
        file_lines: Optional[List[str]] = None,
    ) -> Tuple[str, Optional[str], str, str, str, float, Optional[str], str, bool]:
        """
        Generates strictly language- and framework-compatible patches derived from actual source code.
        Separates deterministic AST/code-quality fixes (`DETERMINISTIC`) from security rules (`RULE_BASED`),
        and returns `(orig_block, None, ..., manual_reason, ...)` when reliable patching requires manual design.
        """
        rule_id = (finding.rule_id or "").upper()
        title_lower = f"{finding.title} {rule_id}".lower()
        language = code_ctx.get("language", "Unknown")
        framework = code_ctx.get("framework", "General")
        file_path_lower = (finding.file_path or "").lower()
        line_num = finding.line_number or 1
        DET = SuggestionSourceEnum.DETERMINISTIC.value
        RULE = SuggestionSourceEnum.RULE_BASED.value

        # 0A. Deterministic Python Code Quality: Unused Import
        if ("UNUSED-IMPORT" in rule_id or "unused import" in title_lower) and language == "Python":
            m_alias = re.search(r"Unused Import:\s*['\"]([^'\"]+)['\"]", finding.title or "")
            unused_sym = m_alias.group(1) if m_alias else None
            stripped = orig_code.strip()
            root_cause = "Imported module or symbol is never referenced in the file."
            safety = "Run tests after removing the unused import to confirm no side-effect-on-import dependency was intended."

            # Multi-item `from pkg import a, b` or `import a, b`
            if unused_sym and "," in stripped:
                if stripped.startswith("from ") and " import " in stripped:
                    head, tail = stripped.split(" import ", 1)
                    items = [p.strip() for p in tail.split(",")]
                    kept = [p for p in items if not (p == unused_sym or p.endswith(f" as {unused_sym}"))]
                    if kept:
                        sug = f"{head} import {', '.join(kept)}"
                        return orig_code, sug, f"Removed unused symbol '{unused_sym}' from import statement.", root_cause, safety, 0.96, None, DET, False
                elif stripped.startswith("import "):
                    items = [p.strip() for p in stripped[len("import "):].split(",")]
                    kept = [p for p in items if not (p == unused_sym or p.endswith(f" as {unused_sym}"))]
                    if kept:
                        sug = f"import {', '.join(kept)}"
                        return orig_code, sug, f"Removed unused module '{unused_sym}' from import statement.", root_cause, safety, 0.96, None, DET, False

            # Standalone single-line import -> deterministic line deletion
            if stripped.startswith(("import ", "from ")) and "(" not in stripped and "\\" not in stripped:
                return (
                    orig_code,
                    "",
                    f"Removed unused import line `{stripped}`.",
                    root_cause,
                    safety,
                    0.96,
                    None,
                    DET,
                    True,
                )

            return orig_code, None, finding.description, root_cause, safety, 0.7, "Manual review required: multi-line grouped import requires manual editing.", DET, False

        # 0B. Deterministic Python Code Quality: Unused Variable
        if ("UNUSED-VARIABLE" in rule_id or ("unused" in title_lower and "variable" in title_lower)) and language == "Python":
            root_cause = "Local variable is assigned a value that is never subsequently read."
            safety = "Verify no downstream code relies on reading the variable via locals()."
            m_var = re.match(r"^([A-Za-z_]\w*)\s*=\s*(.+)$", orig_code.strip())
            if m_var and not m_var.group(2).lstrip().startswith("="):
                sug = f"_ = {m_var.group(2)}"
                return orig_code, sug, f"Replaced unused assignment target `{m_var.group(1)}` with `_` while preserving expression evaluation.", root_cause, safety, 0.93, None, DET, False
            return orig_code, None, finding.description, root_cause, safety, 0.65, "Manual review required: unpacked or chained unused assignment needs manual refactoring.", DET, False

        # 0C. Deterministic Python Code Quality: Bare / Overly Broad Except
        if ("BARE-EXCEPT" in rule_id or "bare except" in title_lower or "broad exception" in title_lower) and language == "Python":
            root_cause = "Bare `except:` catches BaseException including KeyboardInterrupt and SystemExit."
            safety = "Narrow exception types further if specific operational errors are expected."
            m_bare = re.match(r"^except(?:\s+BaseException)?\s*:\s*(#.*)?$", orig_code.strip())
            if m_bare:
                comment_part = f"  {m_bare.group(1)}" if m_bare.group(1) else ""
                sug = f"except Exception as exc:{comment_part}"
                return orig_code, sug, "Replaced bare/BaseException handler with `except Exception as exc:`.", root_cause, safety, 0.94, None, DET, False

        # 0D. Deterministic Python Code Quality: Mutable Default Argument
        if ("MUTABLE-DEFAULT" in rule_id or "mutable default" in title_lower) and language == "Python":
            root_cause = "Mutable default arguments (`[]`, `{}`) are shared across all invocations in Python."
            safety = "Verify callers do not intentionally rely on shared state across calls."
            lines_list = file_lines or file_content.splitlines(keepends=True)
            if 1 <= line_num <= len(lines_list):
                def_line = lines_list[line_num - 1].rstrip("\r\n")
                m_mut = re.search(r"\b([A-Za-z_]\w*)\s*=\s*(\[\s*\]|\{\s*\})", def_line)
                if m_mut and line_num < len(lines_list):
                    param_name, mut_lit = m_mut.group(1), m_mut.group(2).strip()
                    next_line = lines_list[line_num].rstrip("\r\n")
                    def_indent = len(def_line) - len(def_line.lstrip(" \t"))
                    body_indent = next_line[: len(next_line) - len(next_line.lstrip(" \t"))] if next_line.strip() else (" " * (def_indent + 4))
                    rel_body = body_indent[def_indent:] if len(body_indent) > def_indent else "    "
                    new_def = def_line[: m_mut.start()] + f"{param_name}=None" + def_line[m_mut.end():]
                    if "def " in def_line and line_num <= len(lines_list):
                        orig_block = f"{def_line}\n{next_line}"
                        sug_block = (
                            f"{new_def}\n"
                            f"{' ' * def_indent}{rel_body}if {param_name} is None:\n"
                            f"{' ' * def_indent}{rel_body}    {param_name} = {mut_lit}\n"
                            f"{next_line}"
                        )
                        return (
                            orig_block,
                            sug_block,
                            f"Replaced mutable default `{param_name}={mut_lit}` with `None` and initialized inside function body.",
                            root_cause,
                            safety,
                            0.93,
                            None,
                            DET,
                            False,
                        )
            return orig_code, None, finding.description, root_cause, safety, 0.7, "Manual review required: replace mutable default with `None` and initialize inside function body.", DET, False

        # 0E. Flask/Django Debug Mode Enabled
        if ("DEBUG-ENABLED" in rule_id or "debug mode enabled" in title_lower) and language == "Python":
            root_cause = "Debug mode exposes interactive tracebacks and environment state in production."
            safety = "Ensure local development enables debug explicitly via environment configuration."
            if "debug=True" in orig_code or "debug = True" in orig_code or "DEBUG = True" in orig_code:
                sug = re.sub(r"\b(debug|DEBUG)\s*=\s*True\b", r"\1=False", orig_code)
                if sug != orig_code:
                    return orig_code, sug, "Disabled hardcoded debug=True flag.", root_cause, safety, 0.91, None, RULE, False

        # 0F. JS Insecure TLS
        if ("INSECURE-TLS" in rule_id) and language in {"JavaScript", "TypeScript"}:
            if "rejectUnauthorized" in orig_code and "false" in orig_code:
                sug = re.sub(r"rejectUnauthorized\s*:\s*false", "rejectUnauthorized: true", orig_code)
                return orig_code, sug, "Enabled TLS certificate validation (`rejectUnauthorized: true`).", "Disabling TLS validation permits MITM attacks.", "Configure trusted CA certificates if using internal endpoints.", 0.92, None, RULE, False

        # 1. Hardcoded Credentials & API Keys
        if (
            "gitleaks" in rule_id.lower()
            or "ai-exposed-key" in rule_id.lower()
            or "secret" in title_lower
            or "api key" in title_lower
            or "aws" in title_lower
        ):
            root_cause = "Cleartext credential embedded directly in source code."
            explanation = "Credentials stored in source code can be exposed via version control and logs; load them from environment variables instead."
            safety = "Configure the corresponding environment variable in deployment secrets and revoke the exposed credential."

            if language == "Python":
                m_assign = re.match(r"^([A-Za-z_][\w]*)\s*=\s*['\"][^'\"]+['\"]", orig_code.strip())
                m_aws = re.search(r"['\"](?:A3T[A-Z0-9]|AKIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA|ASIA)[A-Z0-9]{16}['\"]", orig_code)
                m_openai = re.search(r"['\"](?:sk-[a-zA-Z0-9]{16,64}|sk-proj-[a-zA-Z0-9_-]{20,160})['\"]", orig_code)
                if m_aws and m_assign:
                    env_name = m_assign.group(1).upper()
                    sug = re.sub(
                        r"['\"](?:A3T[A-Z0-9]|AKIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA|ASIA)[A-Z0-9]{16}['\"]",
                        f"os.getenv('{env_name}', '')",
                        orig_code,
                    )
                    if "import os" not in file_content:
                        sug = f"import os\n{sug}"
                    return orig_code, sug, f"Replaced hardcoded AWS credential with Python os.getenv('{env_name}', '').", root_cause, safety, 0.92, None, RULE, False
                if m_openai:
                    var_name = m_assign.group(1).upper() if m_assign else "OPENAI_API_KEY"
                    sug = re.sub(
                        r"['\"](?:sk-[a-zA-Z0-9]{16,64}|sk-proj-[a-zA-Z0-9_-]{20,160})['\"]",
                        f"os.getenv('{var_name}', '')",
                        orig_code,
                    )
                    if sug != orig_code:
                        if "import os" not in file_content:
                            sug = f"import os\n{sug}"
                        return orig_code, sug, f"Replaced hardcoded AI key literal with os.getenv('{var_name}', '').", root_cause, safety, 0.92, None, RULE, False
                if m_assign:
                    env_name = m_assign.group(1).upper()
                    sug = f"{m_assign.group(1)} = os.getenv('{env_name}', '')"
                    if "import os" not in file_content:
                        sug = f"import os\n{sug}"
                    return orig_code, sug, f"Externalized secret assignment '{m_assign.group(1)}' to environment lookup.", root_cause, safety, 0.88, None, RULE, False

            elif language in {"JavaScript", "TypeScript"}:
                m_js = re.match(r"^((?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*)['\"][^'\"]+['\"](;?)$", orig_code.strip())
                if m_js:
                    env_name = m_js.group(2).upper()
                    sug = f"{m_js.group(1)}process.env.{env_name} || ''{m_js.group(3)}"
                    return orig_code, sug, f"Externalized credential '{m_js.group(2)}' to process.env.{env_name}.", root_cause, safety, 0.86, None, RULE, False

            return (
                orig_code,
                None,
                explanation,
                root_cause,
                safety,
                0.7,
                f"Manual review required: externalize credential in {language} using environment variables or a secret manager.",
                RULE,
                False,
            )

        # 2. SQL Injection (strictly language-matched)
        if "sqli" in rule_id or "sql injection" in title_lower:
            root_cause = "String interpolation inside a raw SQL statement allows untrusted input to alter query logic."
            explanation = "Use parameterized SQL placeholders rather than formatting user inputs directly into query strings."
            safety = "Confirm your database driver placeholder style (`%s` for psycopg2/MySQLdb, `?` for sqlite3)."

            if language == "Python":
                m_sql = re.sub(
                    r'f(["\'])SELECT\s+\*\s+FROM\s+(\w+)\s+WHERE\s+(\w+)\s*=\s*[\'"]?\{(\w+)\}[\'"]?\1',
                    r'"SELECT * FROM \2 WHERE \3 = %s", (\4,)',
                    orig_code,
                )
                if m_sql != orig_code:
                    return (
                        orig_code,
                        m_sql,
                        "Converted f-string SQL interpolation into a parameterized Python SQL tuple.",
                        root_cause,
                        safety,
                        0.9,
                        None,
                        RULE,
                        False,
                    )
            return (
                orig_code,
                None,
                explanation,
                root_cause,
                safety,
                0.65,
                f"Manual review required: parameterize SQL query in {language} ({framework}) according to your database driver.",
                RULE,
                False,
            )

        # 3. Streamlit / Python XSS vs JS DOM XSS (STRICT SEPARATION)
        if "streamlit-xss" in rule_id.lower() or (
            language == "Python" and framework == "Streamlit" and ("xss" in title_lower or "unsafe_allow_html" in orig_code)
        ):
            root_cause = "Rendering raw HTML via Streamlit's `unsafe_allow_html=True` bypasses Streamlit's built-in output escaping."
            explanation = (
                "In Python Streamlit apps, `unsafe_allow_html=True` can expose users to Cross-Site Scripting (XSS) if untrusted text is interpolated. "
                "Prefer native Streamlit components (`st.write`, `st.text`, `st.markdown` without `unsafe_allow_html=True`) or sanitize dynamic values with Python `html.escape()` / `bleach.clean()`."
            )
            safety = "Verify UI rendering visually in Streamlit after removing raw HTML or escaping dynamic variables."

            m_plain = re.match(
                r"^((?:st\.(?:markdown|write|caption))\s*\(\s*[^,]+?)\s*,\s*unsafe_allow_html\s*=\s*True\s*(\))$",
                orig_code.strip(),
            )
            if m_plain and "<" not in orig_code and ">" not in orig_code:
                sug = f"{m_plain.group(1)}{m_plain.group(2)}"
                return (
                    orig_code,
                    sug,
                    "Removed `unsafe_allow_html=True` from Streamlit Python call so Streamlit renders safe escaped Markdown/text.",
                    root_cause,
                    safety,
                    0.88,
                    None,
                    RULE,
                    False,
                )

            return (
                orig_code,
                None,
                explanation,
                root_cause,
                safety,
                0.7,
                "Manual review required: review Streamlit raw HTML usage in Python; escape dynamic inputs with `html.escape()` or use native Streamlit layout components.",
                RULE,
                False,
            )

        if "dom-xss" in rule_id.lower() or (language in {"JavaScript", "TypeScript"} and "innerhtml" in orig_code.lower()):
            root_cause = "Assigning untrusted content to `innerHTML` executes embedded HTML/JavaScript in the browser."
            explanation = "Using `textContent` renders plain text safely without parsing HTML or executing scripts."
            safety = "If formatted HTML is intentionally required, sanitize the string with DOMPurify before rendering."
            if ".innerHTML" in orig_code:
                sug = orig_code.replace(".innerHTML", ".textContent")
                return orig_code, sug, "Replaced `.innerHTML` assignment with safe `.textContent` in JavaScript/TypeScript.", root_cause, safety, 0.9, None, RULE, False
            return (
                orig_code,
                None,
                explanation,
                root_cause,
                safety,
                0.65,
                f"Manual review required: sanitize DOM/JSX sink in {language} ({framework}) with DOMPurify or safe component bindings.",
                RULE,
                False,
            )

        # 4. Insecure Deserialization (Python)
        if ("deserial" in title_lower or "pickle" in rule_id.lower()) and language == "Python":
            root_cause = "Deserializing untrusted payloads with `pickle` or unsafe `yaml.load` allows arbitrary Python object execution."
            explanation = "Safe formats like JSON (`json.loads`) or `yaml.safe_load` prevent object instantiation gadgets."
            safety = "Ensure serialized payloads use JSON or SafeLoader-compatible structures."
            if "pickle.loads(" in orig_code:
                sug = orig_code.replace("pickle.loads(", "json.loads(")
                if "import json" not in file_content:
                    sug = f"import json\n{sug}"
                return orig_code, sug, "Replaced `pickle.loads(` with `json.loads(` in Python.", root_cause, safety, 0.87, None, RULE, False
            m_yaml = re.sub(r"\byaml\.load\s*\(([^,)]+)\)", r"yaml.safe_load(\1)", orig_code)
            if m_yaml != orig_code:
                return orig_code, m_yaml, "Replaced unsafe `yaml.load(...)` with `yaml.safe_load(...)` in Python.", root_cause, safety, 0.9, None, RULE, False
            return (
                orig_code,
                None,
                explanation,
                root_cause,
                safety,
                0.7,
                "Manual review required: validate model/artifact checksums or migrate to `json.loads` / `yaml.safe_load` / `safetensors`.",
                RULE,
                False,
            )

        # 5. Weak Cryptographic Hash (Python)
        if "weak-hash" in rule_id.lower() and language == "Python":
            root_cause = "MD5 and SHA-1 are cryptographically broken against collision attacks."
            explanation = "Replaced weak hash algorithm with SHA-256."
            safety = "Ensure downstream consumers/stored digests are updated if switching hash lengths."
            if "hashlib.md5(" in orig_code or "hashlib.sha1(" in orig_code:
                sug = orig_code.replace("hashlib.md5(", "hashlib.sha256(").replace("hashlib.sha1(", "hashlib.sha256(")
                return orig_code, sug, "Upgraded Python hash call from MD5/SHA-1 to SHA-256.", root_cause, safety, 0.88, None, RULE, False

        # 5B. Unsafe Execution of Untrusted/LLM Output (eval -> ast.literal_eval)
        if (
            "unsafe-code-exec" in rule_id.lower()
            or "b307" in rule_id.lower()
            or "use of possibly insecure function" in title_lower
        ) and language == "Python":
            if re.search(r"(?<![\w.])eval\s*\(", orig_code) and "literal_eval" not in orig_code:
                sug = re.sub(r"(?<![\w.])eval\s*\(", "ast.literal_eval(", orig_code)
                if "import ast" not in file_content:
                    sug = f"import ast\n{sug}"
                return (
                    orig_code,
                    sug,
                    "Replaced unsafe `eval(...)` call with `ast.literal_eval(...)` to prevent arbitrary code execution.",
                    "Using Python `eval()` on untrusted or LLM-generated output allows arbitrary code execution.",
                    "Verify expected output uses JSON/Python literals (`dict`, `list`, `str`, numbers); use `json.loads()` for JSON.",
                    0.91,
                    None,
                    RULE,
                    False,
                )

        # 5C. Command Injection (subprocess with shell=True and simple f-string/string args)
        if ("cmd-injection" in rule_id.lower() or "command injection" in title_lower) and language == "Python":
            m_sub = re.search(
                r"\bsubprocess\.(run|call|Popen|check_output)\s*\(\s*f(['\"])([^'\"]+)\2\s*,\s*shell\s*=\s*True\s*\)",
                orig_code,
            )
            if m_sub:
                fn_name, cmd_body = m_sub.group(1), m_sub.group(3).strip()
                parts = cmd_body.split()
                if parts and all(re.fullmatch(r"[A-Za-z0-9._:/-]+|\{[A-Za-z_]\w*\}", tok) for tok in parts):
                    py_elems = [
                        tok[1:-1] if (tok.startswith("{") and tok.endswith("}")) else repr(tok)
                        for tok in parts
                    ]
                    replacement_call = f"subprocess.{fn_name}([{', '.join(py_elems)}], shell=False)"
                    sug = orig_code[: m_sub.start()] + replacement_call + orig_code[m_sub.end():]
                    return (
                        orig_code,
                        sug,
                        "Converted `shell=True` command string into an explicit argument list with `shell=False`.",
                        "Passing interpolated input with `shell=True` allows shell command injection.",
                        "Verify command binary and arguments execute as intended without shell expansion.",
                        0.9,
                        None,
                        RULE,
                        False,
                    )

        # 5D. Client-Controlled Dynamic LLM Model Selection
        if "unauthorized-model" in rule_id.lower() and language == "Python":
            m_dyn = re.search(
                r"\bmodel\s*=\s*request\.(?:args|form|values)\.get\([^,)]+,\s*(['\"][A-Za-z0-9._:/-]+['\"])\s*\)",
                orig_code,
            )
            if m_dyn:
                sug = orig_code[: m_dyn.start()] + f"model={m_dyn.group(1)}" + orig_code[m_dyn.end():]
                return (
                    orig_code,
                    sug,
                    f"Replaced client-controlled model parameter with fixed server-side model {m_dyn.group(1)}.",
                    "Allowing HTTP query/body parameters to select the LLM model bypasses model allowlist controls.",
                    "If multiple models are needed, map request input against a strict server-side allowlist dict.",
                    0.89,
                    None,
                    RULE,
                    False,
                )

        # 6. Vulnerable Dependency in requirements.txt
        if file_path_lower.endswith("requirements.txt") and ("dependency" in title_lower or "osv" in rule_id.lower() or "cve" in title_lower):
            upgrades = {
                "pyyaml": "pyyaml>=6.0.1",
                "urllib3": "urllib3>=2.0.7",
                "requests": "requests>=2.31.0",
                "django": "django>=4.2.14",
                "flask": "flask>=2.3.3",
            }
            stripped = orig_code.strip().lower()
            for pkg, fixed in upgrades.items():
                if stripped.startswith(f"{pkg}=="):
                    return (
                        orig_code,
                        fixed,
                        f"Updated vulnerable pin `{orig_code.strip()}` to `{fixed}` in requirements.txt.",
                        "Pinned dependency version has a known security vulnerability.",
                        "Run regression tests and reinstall dependencies after upgrading package versions.",
                        0.93,
                        None,
                        RULE,
                        False,
                    )

        # 7. Default: Meaningful Manual Review Required explanation
        reason_map = {
            "CODE-HIGH-COMPLEXITY": "Manual review required: reducing cyclomatic complexity requires extracting domain-specific helper functions.",
            "CODE-LONG-FUNCTION": "Manual review required: decomposing long functions requires understanding business sub-steps.",
            "CODE-TOO-MANY-PARAMS": "Manual review required: refactoring function signature affects all callers.",
            "CODE-DUPLICATE-BLOCK": "Manual review required: extracting shared helper functions requires designing module boundaries.",
            "CODE-ZERO-DIVISION": "Manual review required: division by zero fallback value depends on business semantics.",
            "SEC-SSRF-UNVALIDATED": "Manual review required: allowed destination hosts must be configured in an explicit allowlist.",
            "SEC-IDOR-QUERY": "Manual review required: tenant/user ownership checks depend on your auth/session context.",
        }
        manual_msg = reason_map.get(
            rule_id,
            f"Manual review required: safe context-preserving fix for `{finding.rule_id}` in {language} ({framework}) requires developer design review or a configured external AI provider.",
        )
        return (
            orig_code,
            None,
            finding.description,
            f"Pattern flagged in {language} ({framework}) by rule `{finding.rule_id}`.",
            finding.remediation_guidance or "Review surrounding control flow and apply framework-appropriate remediation.",
            0.6,
            manual_msg,
            SuggestionSourceEnum.MANUAL_REVIEW_REQUIRED.value,
            False,
        )

    @classmethod
    def _craft_patch_and_explanation(cls, finding: Finding, orig_code: str) -> Tuple[str, str, str, str]:
        """Legacy compatibility wrapper returning language-aware guidance without fake cross-language code."""
        lang, fw = detect_language_and_framework(finding.file_path or "", orig_code)
        _, sug, exp, root, safety, _, manual, _, _ = cls._craft_language_aware_rule_patch(
            finding, orig_code, {"language": lang, "framework": fw}, orig_code
        )
        return sug or "", exp, root, safety if sug is not None else f"{safety} ({manual})"
