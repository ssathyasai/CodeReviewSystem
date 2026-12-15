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


def _confidence_label(score: float) -> str:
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
        Pre-redacts secrets before calling external AI providers and falls back to
        'Manual review required' whenever a reliable, language-compatible fix cannot be verified.
        """
        recommendations: List[AiReviewItem] = []

        priority_findings = [f for f in findings if getattr(f, "severity", "") in ["CRITICAL", "HIGH", "MEDIUM"]]
        if len(priority_findings) < 15:
            for f in findings:
                if f not in priority_findings:
                    priority_findings.append(f)
                if len(priority_findings) >= 15:
                    break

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

        async def _build_review(finding: Finding) -> Optional[AiReviewItem]:
            if not finding.file_path:
                return None
            orig_lines = _read_lines(finding.file_path)
            async with sem:
                return await cls._generate_single_review(
                    finding,
                    orig_lines,
                    scan_id,
                    user_settings=user_settings,
                    project_context=project_context,
                )

        review_results = await asyncio.gather(*(_build_review(f) for f in priority_findings))
        recommendations = [r for r in review_results if r is not None]

        # Link validated suggestions back to findings
        rec_by_fid = {r.linked_finding_id: r for r in recommendations if r.linked_finding_id}
        for f in findings:
            rec = rec_by_fid.get(f.id)
            if rec and rec.patch and rec.patch.suggested_code and rec.validation_status in {
                ValidationStatusEnum.VALIDATED.value,
                ValidationStatusEnum.UNVERIFIED.value,
            }:
                f.suggested_fix = rec.patch.suggested_code

        strengths = [
            "Modular project structure checked with language- and framework-aware rules.",
            "Secrets and sensitive tokens are redacted before external AI inspection.",
            "Code suggestions undergo syntax, applicability, and language validation prior to approval.",
        ]
        top_risks = list({f.title for f in priority_findings[:4]})

        risk_score, _, active_counts = calculate_risk_score(findings)
        grade = compute_quality_grade(risk_score, active_counts)

        cfg = user_settings or {}
        p = (cfg.get("ai_provider") or settings.AI_PROVIDER or "local").lower()
        groq_model = cfg.get("groq_model") or settings.GROQ_MODEL
        ollama_model = cfg.get("ollama_model") or settings.OLLAMA_MODEL
        openai_model = cfg.get("openai_model") or settings.OPENAI_MODEL
        if p == "groq":
            model_display = f"Groq Cloud ({groq_model})"
        elif p == "ollama":
            model_display = f"Ollama Local ({ollama_model})"
        elif p == "openai":
            model_display = f"OpenAI ({openai_model})"
        elif p == "gemini":
            model_display = "Google Gemini"
        else:
            model_display = "Hybrid Security Reviewer (LOCAL)"

        return AiReviewSummary(
            scan_id=scan_id,
            total_recommendations=len(recommendations),
            approved_count=0,
            rejected_count=0,
            pending_count=len(recommendations),
            model_used=model_display,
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
    ) -> Optional[Dict[str, Any]]:
        """
        Queries configured AI provider (Groq, Ollama, OpenAI) with redacted rich context.
        Returns a structured dictionary or None on local/fallback.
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

        prompt = cls._build_redacted_llm_prompt(finding, orig_code, code_ctx)

        def _parse_json_response(content: str, default_lang: str) -> Optional[Dict[str, Any]]:
            parsed = json.loads(_strip_code_fences(content))
            if not isinstance(parsed, dict):
                return None
            try:
                conf = float(parsed.get("confidence", 0.75))
            except (TypeError, ValueError):
                conf = 0.75
            conf = max(0.0, min(1.0, conf))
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
                if provider == "groq" and groq_key:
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

                elif provider == "openai" and openai_key:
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
        except Exception as e:
            logger.warning(f"Live LLM call to {provider} failed, falling back to local rule engine: {e}")

        return None

    @classmethod
    async def _generate_single_review(
        cls,
        finding: Finding,
        file_lines: List[str],
        scan_id: str,
        user_settings: Optional[Dict[str, Any]] = None,
        project_context: Optional[Dict[str, Any]] = None,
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
        llm_res = await cls._call_llm_for_review(finding, orig_code, code_ctx, user_settings=user_settings)

        suggestion_source = SuggestionSourceEnum.RULE_BASED.value
        validation_status = ValidationStatusEnum.MANUAL_REVIEW_REQUIRED.value
        validation_details: List[str] = []
        manual_review_reason: Optional[str] = None
        human_review_required = True
        confidence_score = 0.85

        suggested_code: Optional[str] = None
        issue_explanation = finding.description
        change_explanation = ""
        root_cause = finding.description
        safety_notes = finding.remediation_guidance or "Verify changes against existing tests."
        matched_orig = orig_code
        patched_content: Optional[str] = None

        if llm_res is not None:
            suggestion_source = SuggestionSourceEnum.AI_GENERATED.value
            issue_explanation = llm_res["issue_explanation"]
            change_explanation = llm_res["explanation_of_changes"]
            root_cause = llm_res["root_cause"]
            safety_notes = llm_res["safety_notes"]
            confidence_score = llm_res["confidence"]
            human_review_required = True if llm_res["human_review_required"] else True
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
                manual_review_reason = "Manual review required"
                validation_details.append("AI reviewer determined automated code replacement requires manual design review.")
        else:
            # 2. Deterministic language- and framework-aware rule engine
            rule_res = cls._craft_language_aware_rule_patch(finding, orig_code, code_ctx, file_content)
            candidate_sug, change_explanation, root_cause, safety_notes, confidence_score, rule_manual_reason = rule_res
            issue_explanation = finding.description

            if candidate_sug:
                val = validate_patch_recommendation(
                    file_path=finding.file_path or "",
                    file_content=file_content,
                    expected_language=language,
                    original_code=orig_code,
                    suggested_code=candidate_sug,
                    llm_applicable_language=language,
                    suggestion_source=SuggestionSourceEnum.RULE_BASED.value,
                    line_number=line_num,
                )
                validation_details.extend(val["reasons"])
                if val["is_valid"]:
                    suggestion_source = SuggestionSourceEnum.RULE_BASED.value
                    suggested_code = val["applied_suggested"]
                    matched_orig = val["matched_original"]
                    patched_content = val["patched_content"]
                    validation_status = val["validation_status"]
                    human_review_required = True
                else:
                    suggestion_source = SuggestionSourceEnum.MANUAL_REVIEW_REQUIRED.value
                    validation_status = ValidationStatusEnum.MANUAL_REVIEW_REQUIRED.value
                    manual_review_reason = (
                        "Manual review required: rule-based patch could not be safely applied ("
                        + "; ".join(val["reasons"])
                        + ")"
                    )
            else:
                suggestion_source = SuggestionSourceEnum.MANUAL_REVIEW_REQUIRED.value
                validation_status = ValidationStatusEnum.MANUAL_REVIEW_REQUIRED.value
                manual_review_reason = rule_manual_reason or "Manual review required"
                validation_details.append(manual_review_reason)

        patch: Optional[PatchSuggestion] = None
        if suggested_code and patched_content is not None:
            real_diff = build_real_unified_diff(finding.file_path or "unknown", file_content, patched_content)
            patch = PatchSuggestion(
                id=f"patch-{uuid.uuid4().hex[:6]}",
                file_path=finding.file_path or "unknown",
                line_start=line_num,
                line_end=line_num,
                original_code=matched_orig,
                suggested_code=suggested_code,
                diff_unified=real_diff,
                explanation=change_explanation or issue_explanation,
                safety_notes=safety_notes,
                applicable_language=language,
                applicable_framework=framework,
                suggestion_source=suggestion_source,
                validation_status=validation_status,
                validation_details=validation_details,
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
    ) -> Tuple[Optional[str], str, str, str, float, Optional[str]]:
        """
        Generates strictly language- and framework-compatible rule patches derived from
        actual source code. Never returns cross-language snippets, placeholder code, or
        comment-only stubs; returns None + 'Manual review required' when uncertain.
        """
        rule_id = (finding.rule_id or "").upper()
        title_lower = f"{finding.title} {rule_id}".lower()
        language = code_ctx.get("language", "Unknown")
        framework = code_ctx.get("framework", "General")
        file_path_lower = (finding.file_path or "").lower()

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
                    return sug, f"Replaced hardcoded AWS credential with Python os.getenv('{env_name}', '').", root_cause, safety, 0.92, None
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
                        return sug, f"Replaced hardcoded AI key literal with os.getenv('{var_name}', '').", root_cause, safety, 0.92, None
                if m_assign:
                    env_name = m_assign.group(1).upper()
                    sug = f"{m_assign.group(1)} = os.getenv('{env_name}', '')"
                    if "import os" not in file_content:
                        sug = f"import os\n{sug}"
                    return sug, f"Externalized secret assignment '{m_assign.group(1)}' to environment lookup.", root_cause, safety, 0.88, None

            elif language in {"JavaScript", "TypeScript"}:
                m_js = re.match(r"^((?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*)['\"][^'\"]+['\"](;?)$", orig_code.strip())
                if m_js:
                    env_name = m_js.group(2).upper()
                    sug = f"{m_js.group(1)}process.env.{env_name} || ''{m_js.group(3)}"
                    return sug, f"Externalized credential '{m_js.group(2)}' to process.env.{env_name}.", root_cause, safety, 0.86, None

            return (
                None,
                explanation,
                root_cause,
                safety,
                0.7,
                f"Manual review required: externalize credential in {language} using environment variables or a secret manager.",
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
                        m_sql,
                        "Converted f-string SQL interpolation into a parameterized Python SQL tuple.",
                        root_cause,
                        safety,
                        0.9,
                        None,
                    )
            return (
                None,
                explanation,
                root_cause,
                safety,
                0.65,
                f"Manual review required: parameterize SQL query in {language} ({framework}) according to your database driver.",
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
                    sug,
                    "Removed `unsafe_allow_html=True` from Streamlit Python call so Streamlit renders safe escaped Markdown/text.",
                    root_cause,
                    safety,
                    0.88,
                    None,
                )

            return (
                None,
                explanation,
                root_cause,
                safety,
                0.7,
                "Manual review required: review Streamlit raw HTML usage in Python; escape dynamic inputs with `html.escape()` or use native Streamlit layout components.",
            )

        if "dom-xss" in rule_id.lower() or (language in {"JavaScript", "TypeScript"} and "innerhtml" in orig_code.lower()):
            root_cause = "Assigning untrusted content to `innerHTML` executes embedded HTML/JavaScript in the browser."
            explanation = "Using `textContent` renders plain text safely without parsing HTML or executing scripts."
            safety = "If formatted HTML is intentionally required, sanitize the string with DOMPurify before rendering."
            if ".innerHTML" in orig_code:
                sug = orig_code.replace(".innerHTML", ".textContent")
                return sug, "Replaced `.innerHTML` assignment with safe `.textContent` in JavaScript/TypeScript.", root_cause, safety, 0.9, None
            return (
                None,
                explanation,
                root_cause,
                safety,
                0.65,
                f"Manual review required: sanitize DOM/JSX sink in {language} ({framework}) with DOMPurify or safe component bindings.",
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
                return sug, "Replaced `pickle.loads(` with `json.loads(` in Python.", root_cause, safety, 0.87, None
            m_yaml = re.sub(r"\byaml\.load\s*\(([^,)]+)\)", r"yaml.safe_load(\1)", orig_code)
            if m_yaml != orig_code:
                return m_yaml, "Replaced unsafe `yaml.load(...)` with `yaml.safe_load(...)` in Python.", root_cause, safety, 0.9, None
            return (
                None,
                explanation,
                root_cause,
                safety,
                0.7,
                "Manual review required: validate model/artifact checksums or migrate to `json.loads` / `yaml.safe_load` / `safetensors`.",
            )

        # 5. Weak Cryptographic Hash (Python)
        if "weak-hash" in rule_id.lower() and language == "Python":
            root_cause = "MD5 and SHA-1 are cryptographically broken against collision attacks."
            explanation = "Replaced weak hash algorithm with SHA-256."
            safety = "Ensure downstream consumers/stored digests are updated if switching hash lengths."
            if "hashlib.md5(" in orig_code or "hashlib.sha1(" in orig_code:
                sug = orig_code.replace("hashlib.md5(", "hashlib.sha256(").replace("hashlib.sha1(", "hashlib.sha256(")
                return sug, "Upgraded Python hash call from MD5/SHA-1 to SHA-256.", root_cause, safety, 0.88, None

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
                        fixed,
                        f"Updated vulnerable pin `{orig_code.strip()}` to `{fixed}` in requirements.txt.",
                        "Pinned dependency version has a known security vulnerability.",
                        "Run regression tests and reinstall dependencies after upgrading package versions.",
                        0.93,
                        None,
                    )

        # 7. Default: Honest Manual Review Required (no fabricated placeholder/generic code)
        return (
            None,
            finding.description,
            f"Pattern flagged in {language} ({framework}) by rule `{finding.rule_id}`.",
            finding.remediation_guidance or "Review surrounding control flow and apply framework-appropriate remediation.",
            0.6,
            f"Manual review required: reliable automated patch is not available for `{finding.rule_id}` in {language} ({framework}).",
        )

    @classmethod
    def _craft_patch_and_explanation(cls, finding: Finding, orig_code: str) -> Tuple[str, str, str, str]:
        """Legacy compatibility wrapper returning language-aware guidance without fake cross-language code."""
        lang, fw = detect_language_and_framework(finding.file_path or "", orig_code)
        sug, exp, root, safety, _, manual = cls._craft_language_aware_rule_patch(
            finding, orig_code, {"language": lang, "framework": fw}, orig_code
        )
        return sug or "", exp, root, safety if sug else f"{safety} ({manual})"
