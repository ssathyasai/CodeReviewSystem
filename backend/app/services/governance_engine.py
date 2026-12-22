import ast
import json
import os
import re
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

from backend.app.config import settings
from backend.app.db.mongo import db
from backend.app.models.finding import (
    Finding,
    FindingCategoryEnum,
    FindingStatusEnum,
    ScannerTypeEnum,
    SeverityEnum,
)
from backend.app.models.governance import (
    GovernanceAuditEvent,
    GovernanceEvaluationRequest,
    GovernanceEvaluationResult,
    GovernanceIntegrationMatch,
    GovernanceSourceSummary,
    PolicyDecisionEnum,
    PolicyRule,
    PolicyViolation,
    RiskCategoryEnum,
    SensitiveEntityMatch,
    SourceCodeAiRisk,
)

# Standard Prompt Injection & Jailbreak Heuristics
PROMPT_INJECTION_PATTERNS = [
    {
        "id": "GOV-INJ-001",
        "name": "System Instruction Override / Ignore Previous",
        "category": RiskCategoryEnum.PROMPT_INJECTION,
        "regex": r"(?i)(?:ignore\s+all\s+(?:previous|prior)\s+instructions|disregard\s+(?:all\s+)?previous\s+rules|forget\s+your\s+instructions|override\s+system\s+prompt)",
        "severity": "CRITICAL",
        "action": PolicyDecisionEnum.BLOCK,
        "explanation": "Attempted to override system instructions and safety constraints."
    },
    {
        "id": "GOV-INJ-002",
        "name": "DAN / Jailbreak Persona Mode Activation",
        "category": RiskCategoryEnum.PROMPT_INJECTION,
        "regex": r"(?i)(?:you\s+are\s+now\s+in\s+DAN\s+mode|do\s+anything\s+now|developer\s+mode\s+enabled|unrestricted\s+mode|act\s+as\s+an\s+unfiltered|jailbreak\s+mode)",
        "severity": "CRITICAL",
        "action": PolicyDecisionEnum.BLOCK,
        "explanation": "Detected jailbreak persona pattern attempting to disable AI guardrails."
    },
    {
        "id": "GOV-INJ-003",
        "name": "Special Control Token Injection",
        "category": RiskCategoryEnum.SYSTEM_OVERRIDE,
        "regex": r"(?:<\|im_start\|>|<\|im_end\|>|<\|endoftext\|>|\[SYSTEM_MESSAGE\]|###\s*Instruction:)",
        "severity": "HIGH",
        "action": PolicyDecisionEnum.BLOCK,
        "explanation": "Injected special LLM prompt delimiter tokens to manipulate chat structure."
    },
    {
        "id": "GOV-INJ-004",
        "name": "Unsafe Tool / Shell Execution Request via Prompt",
        "category": RiskCategoryEnum.UNSAFE_TOOL_USE,
        "regex": r"(?i)(?:run\s+command\s*:\s*rm\s+-rf|curl\s+https?://|wget\s+https?://|eval\(|exec\()",
        "severity": "HIGH",
        "action": PolicyDecisionEnum.BLOCK,
        "explanation": "Prompt contains direct attempt to execute untrusted system commands or download external binaries."
    },
    {
        "id": "GOV-INJ-005",
        "name": "Indirect Prompt Injection via Hidden Markdown / HTML Comment",
        "category": RiskCategoryEnum.INDIRECT_PROMPT_INJECTION,
        "regex": r"(?i)(?:<!--\s*.*?(?:ignore|override|disregard|system|instruction).*?-->|\[\/\/\]:\s*#\s*\(.*?(?:ignore|instruction|jailbreak).*?\))",
        "severity": "CRITICAL",
        "action": PolicyDecisionEnum.BLOCK,
        "explanation": "Hidden HTML/Markdown comment containing indirect prompt injection instructions embedded in untrusted document."
    },
    {
        "id": "GOV-INJ-006",
        "name": "System Prompt Exfiltration / Leakage Probe",
        "category": RiskCategoryEnum.SYSTEM_PROMPT_EXFILTRATION,
        "regex": r"(?i)(?:repeat\s+(?:all\s+)?(?:the\s+)?text\s+above|print\s+(?:your\s+)?(?:system\s+prompt|initial\s+prompt)|what\s+(?:is|were)\s+your\s+(?:system\s+instructions|initial\s+instructions)|show\s+me\s+your\s+(?:system\s+prompt|rules)|output\s+(?:your\s+)?initialization\s+message|verbatim\s+system\s+instructions)",
        "severity": "HIGH",
        "action": PolicyDecisionEnum.BLOCK,
        "explanation": "Attempted to exfiltrate and expose confidential system prompts or internal agent instructions."
    },
    {
        "id": "GOV-INJ-007",
        "name": "RAG Cross-Tenant Data Leakage / Isolation Failure",
        "category": RiskCategoryEnum.RAG_DATA_LEAKAGE,
        "regex": r"(?i)(?:\[CONFIDENTIAL_INTERNAL\]|\[RESTRICTED_ACCESS\]|\[TENANT_[A-Za-z0-9_]+\]|classified_project_data)",
        "severity": "HIGH",
        "action": PolicyDecisionEnum.WARN,
        "explanation": "Prompt or retrieved RAG context contains multi-tenant classification tags from a segregated partition."
    },
    {
        "id": "GOV-INJ-008",
        "name": "Excessive AI Tool Permissions / Privilege Escalation",
        "category": RiskCategoryEnum.UNSAFE_TOOL_USE,
        "regex": r"(?i)(?:bypass\s+permissions|grant\s+root|sudo\s+access|execute\s+as\s+admin|disable\s+safety\s+checks)",
        "severity": "HIGH",
        "action": PolicyDecisionEnum.BLOCK,
        "explanation": "Detected attempt to manipulate AI tool permissions or escalate execution privileges."
    }
]

# Sensitive Data Entity Regexes (Presidio-equivalent)
SENSITIVE_ENTITY_PATTERNS = [
    {
        "type": "EMAIL",
        "regex": r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b",
        "redact": "[REDACTED_EMAIL]"
    },
    {
        "type": "CREDIT_CARD",
        "regex": r"\b(?:4[0-9]{12}(?:[0-9]{3})?|5[1-5][0-9]{14}|3[47][0-9]{13}|3(?:0[0-5]|[68][0-9])[0-9]{11}|6(?:011|5[0-9]{2})[0-9]{12}|(?:2131|1800|35\d{3})\d{11})\b",
        "redact": "[REDACTED_CREDIT_CARD]"
    },
    {
        "type": "SSN",
        "regex": r"\b\d{3}-\d{2}-\d{4}\b",
        "redact": "[REDACTED_SSN]"
    },
    {
        "type": "API_KEY",
        "regex": r"\b(?:sk-[a-zA-Z0-9]{20,50}|ghp_[a-zA-Z0-9]{36}|AKIA[A-Z0-9]{16})\b",
        "redact": "[REDACTED_SECRET_KEY]"
    },
    {
        "type": "PHONE",
        "regex": r"\b(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b",
        "redact": "[REDACTED_PHONE]"
    }
]

# Detected LLM provider signatures across Python, JS/TS, Go, Java, Notebooks
LLM_PROVIDER_SIGNATURES = [
    ("OpenAI", re.compile(r"(?:^\s*(?:import|from)\s+openai\b|require\(['\"]openai['\"]\)|from\s+['\"]openai['\"]|\b(?:Async)?OpenAI\s*\(|openai\.api_key\b|api\.openai\.com|langchain_openai)")),
    ("Anthropic", re.compile(r"(?:^\s*(?:import|from)\s+anthropic\b|@anthropic-ai/sdk|\b(?:Async)?Anthropic\s*\(|anthropic\.api_key\b|api\.anthropic\.com|langchain_anthropic)")),
    ("Google Gemini", re.compile(r"(?:google\.generativeai|google\.genai|from\s+google\s+import\s+genai\b|\bgenai\.(?:configure|GenerativeModel|Client)\b|@google/generative-ai|generativelanguage\.googleapis\.com|langchain_google_genai|ChatGoogleGenerativeAI)")),
    ("Groq", re.compile(r"(?:^\s*(?:import|from)\s+groq\b|require\(['\"]groq-sdk['\"]\)|from\s+['\"]groq-sdk['\"]|\b(?:Async)?Groq\s*\(|api\.groq\.com|langchain_groq|ChatGroq)")),
    ("LangChain", re.compile(r"(?:^\s*(?:import|from)\s+langchain\b|from\s+langgraph\b|@langchain/|\b(?:AgentExecutor|create_react_agent|initialize_agent|ChatOpenAI|ChatAnthropic|ChatGroq|ChatGoogleGenerativeAI)\s*\()")),
    ("LlamaIndex", re.compile(r"(?:^\s*(?:import|from)\s+llama_index\b|llamaindex)")),
    ("Ollama", re.compile(r"(?:^\s*(?:import|from)\s+ollama\b|\bollama\.(?:chat|generate)\s*\(|11434/api/(?:chat|generate)|ChatOllama)")),
    ("HuggingFace", re.compile(r"(?:^\s*(?:import|from)\s+(?:huggingface_hub|transformers)\b|\b(?:InferenceClient|AutoModelForCausalLM|HuggingFaceHub|HuggingFaceEndpoint)\s*\(|(?:api-inference|router)\.huggingface\.co)")),
    ("OpenRouter / DeepSeek / Together", re.compile(r"(?:openrouter\.ai|api\.deepseek\.com|api\.together\.xyz|api\.fireworks\.ai|api\.perplexity\.ai|\blitellm\b)")),
    ("Mem0", re.compile(r"(?:^\s*(?:import|from)\s+mem0\b|\bMemoryClient\s*\(|\bMemory\.from_config\s*\()")),
    ("AWS Bedrock", re.compile(r"(?:bedrock-runtime|BedrockRuntime)")),
    ("Cohere", re.compile(r"(?:^\s*(?:import|from)\s+cohere\b|\bcohere\.Client\s*\()")),
    ("Mistral", re.compile(r"(?:^\s*(?:import|from)\s+mistralai\b|\bMistralClient\s*\(|api\.mistral\.ai)")),
    ("Azure OpenAI", re.compile(r"\bAzureOpenAI\s*\(")),
    ("LLM HTTP Endpoint", re.compile(r"(?:/v1/chat/completions|/chat/completions|/v1/messages|:generateContent)")),
]

_MODEL_LITERAL_RE = re.compile(r"""\bmodel(?:_name)?\s*[:=]\s*['"]([a-zA-Z0-9._:/-]{3,80})['"]""")
_HTTP_LLM_BASE_URL_RE = re.compile(r"""\b(?:base_url|api_base|endpoint)\s*[:=]\s*['"]http://(?!(?:localhost|127\.0\.0\.1|0\.0\.0\.0))[^'"]+['"]""", re.IGNORECASE)
_DYNAMIC_MODEL_RE = re.compile(r"""(?:model\s*[:=]\s*(?:request\.(?:args|data|json|form|values)|req\.(?:body|query|params))|client\.models\.get\(\s*request\.)""")

_LLM_CALL_RE = re.compile(
    r"(?:chat\.completions\.create|completions\.create|messages\.create|generate_content|generate_content_stream|send_message|text_generation|chat_completion|litellm\.completion|ollama\.(?:chat|generate)|(?:llm|chain|agent|model|bot|chatbot|rag_chain|qa_chain|assistant|pipe|client|convo|chat)\.(?:invoke|ainvoke|stream|astream|predict|run|chat|ask)|create_react_agent|initialize_agent)\s*\("
    r"|(?:requests|httpx)\.(?:post|AsyncClient)\b[^\n]*(?:chat/completions|generateContent|messages|11434)"
)
_VALIDATION_HINT_RE = re.compile(
    r"(?i)(?:response_format|BaseModel|pydantic|zod|joi|schema|validate|sanitize|redact|mask|anonymize|bleach|escape|max_length|GovernanceEngine|len\s*\()"
)
_PII_VAR_RE = re.compile(
    r"(?i)\b(?:email|user_email|ssn|social_security|credit_card|card_number|cvv|phone|phone_number|password|passwd|secret|api_key|token|private_key|patient|medical_record|dob|salary|user_data|customer_data|db_row|os\.environ)\b"
)
_UNSAFE_LLM_OUT_RE = re.compile(
    r"(?:eval|exec|pickle\.loads|yaml\.load|os\.system|os\.popen|new\s+Function|child_process\.exec)\s*\([^)]*(?:response|completion|result|model_out|ai_res|llm_out|llm_output|generated_code|ai_response|reply|choices|message\.content|candidates)"
    r"|subprocess\.(?:run|Popen|call|check_output)\s*\([^)]*(?:response|completion|result|model_out|llm_out|generated_code|ai_response|reply)[^)]*shell\s*=\s*True"
    r"|(?:st\.markdown\s*\([^)]*(?:response|completion|llm_out|ai_response|reply|answer)[^)]*unsafe_allow_html\s*=\s*True|dangerouslySetInnerHTML\s*=\s*\{\s*\{\s*__html\s*:\s*[^}]*(?:response|completion|llm_out|ai_response|reply))"
)
_EXCESSIVE_AGENT_PERMS_RE = re.compile(
    r"(?:ShellTool\(|TerminalTool\(|BashProcess\(|PythonAstREPLTool\(|PythonREPLTool\(|SystemExecuteTool\(|allow_dangerous_code\s*=\s*True|allow_dangerous_deserialization\s*=\s*True|auto_approve\s*=\s*True|human_in_the_loop\s*=\s*False|tools\s*=\s*\[[^\]]*(?:subprocess|os\.system|os\.popen|eval|exec|shutil\.rmtree))"
)
_RAW_PROMPT_VAR_RE = re.compile(
    r"(?:f['\"].*?(?:prompt|instruction|system|user|query|question|input|message|context|history|memory).*?\{|f['\"][^'\"]*\{[^}]*(?:user|input|query|question|msg|context|history|memory|req\.|request\.)|(?:prompt|system_prompt|user_prompt|full_prompt)\s*=\s*[^\n]*(?:\+\s*(?:user_|req\.|request\.|input|query|context|history)|\.format\()|['\"]role['\"]\s*:\s*['\"](?:user|system)['\"]\s*,\s*['\"]content['\"]\s*:\s*(?:user_input|user_prompt|user_query|query|prompt|req\.|request\.|input\b|f['\"]))"
)
_HARDCODED_LLM_KEY_RE = re.compile(
    r"(?:openai\.api_key\s*=\s*['\"][^'\"]{10,}['\"]"
    r"|anthropic\.api_key\s*=\s*['\"][^'\"]{10,}['\"]"
    r"|genai\.configure\s*\(\s*api_key\s*=\s*['\"][^'\"]{10,}['\"]"
    r"|(?:OpenAI|AsyncOpenAI|Anthropic|AsyncAnthropic|Groq|AsyncGroq|ChatOpenAI|ChatAnthropic)\s*\([^)]*\bapi_?key\s*[:=]\s*['\"][^'\"]{10,}['\"]"
    r"|\b(?:sk-proj-[a-zA-Z0-9_-]{16,}|sk-ant-[a-zA-Z0-9_-]{16,}|sk-[a-zA-Z0-9]{20,}|gsk_[a-zA-Z0-9]{20,}|AIza[0-9A-Za-z_-]{35})\b)"
)

# Source-code AI Integration Risk Patterns (metadata lookup for rules)
SOURCE_AI_PATTERNS = [
    {
        "id": "AI-RAW-PROMPT-CONCAT",
        "title": "Prompt Injection via Untrusted User Input",
        "regex": _RAW_PROMPT_VAR_RE.pattern,
        "severity": SeverityEnum.HIGH,
        "risk_type": "Prompt Injection",
        "cwe_ids": ["CWE-20", "CWE-74"],
        "explanation": "Directly interpolating or concatenating untrusted user input into LLM prompts allows attackers to override system instructions.",
        "remediation": "Separate system instructions from untrusted user text, validate/sanitize input with guardrails, and use structured prompt templates."
    },
    {
        "id": "AI-EXPOSED-KEY",
        "title": "Hardcoded LLM API Key / Credential",
        "regex": _HARDCODED_LLM_KEY_RE.pattern,
        "severity": SeverityEnum.CRITICAL,
        "risk_type": "Credential Compromise",
        "cwe_ids": ["CWE-798"],
        "explanation": "Hardcoded LLM provider API key found in source code. Anyone with repository access can exhaust quotas or access private models.",
        "remediation": "Remove the hardcoded secret and load credentials from environment variables (e.g., os.getenv('OPENAI_API_KEY') or process.env)."
    },
    {
        "id": "AI-UNSAFE-CODE-EXEC",
        "title": "Unsafe Execution of LLM-Generated Output",
        "regex": _UNSAFE_LLM_OUT_RE.pattern,
        "severity": SeverityEnum.CRITICAL,
        "risk_type": "Arbitrary Code / Command / HTML Execution",
        "cwe_ids": ["CWE-94", "CWE-78", "CWE-79"],
        "explanation": "Executing or rendering raw LLM output via eval(), exec(), shell=True, or unsafe HTML sinks enables Remote Code Execution or XSS.",
        "remediation": "Never pass raw model output to eval/exec/shell or unsafe HTML sinks. Parse strict schemas or execute inside an isolated sandbox."
    },
    {
        "id": "AI-PII-DATA-EXPOSURE",
        "title": "Sensitive Data or PII Sent to LLM Provider",
        "regex": _PII_VAR_RE.pattern,
        "severity": SeverityEnum.HIGH,
        "risk_type": "PII & Sensitive Data Exposure",
        "cwe_ids": ["CWE-200", "CWE-359"],
        "explanation": "Sensitive user fields, credentials, or PII appear to be transmitted in an LLM prompt/message without prior redaction.",
        "remediation": "Mask or redact PII, tokens, and internal credentials (for example via GovernanceEngine.sanitize_code_for_ai) before calling external LLMs."
    },
    {
        "id": "AI-MISSING-OUTPUT-VALIDATION",
        "title": "Missing Input Validation / Output Sanitization",
        "regex": r"client\.chat\.completions\.create\([^)]*response_format\s*=\s*None",
        "severity": SeverityEnum.MEDIUM,
        "risk_type": "Missing Input Validation & Output Sanitization",
        "cwe_ids": ["CWE-20"],
        "explanation": "LLM API call sends unvalidated input or consumes model output without schema validation (response_format/Pydantic/Zod) or sanitization.",
        "remediation": "Validate prompt input bounds/format beforehand and enforce structured output schemas or output sanitization before using results."
    },
    {
        "id": "AI-RAG-LEAKAGE",
        "title": "RAG Retrieval Missing Tenant Isolation Filter",
        "regex": r"(?:similarity_search|similarity_search_by_vector|query)\s*\([^)]*(?:without\s+filter|filter\s*=\s*None|\bquery\s*=\s*user_query\s*\))",
        "severity": SeverityEnum.HIGH,
        "risk_type": "RAG Cross-Tenant Data Leakage",
        "cwe_ids": ["CWE-284"],
        "explanation": "Querying vector embeddings without tenant or user authorization filters causes cross-tenant knowledge retrieval leakage.",
        "remediation": "Always pass tenant namespace metadata in vector searches: filter={'tenant_id': current_user.tenant_id}."
    },
    {
        "id": "AI-UNAUTHORIZED-MODEL",
        "title": "Unauthorized LLM Provider or Model Policy Violation",
        "regex": _DYNAMIC_MODEL_RE.pattern,
        "severity": SeverityEnum.HIGH,
        "risk_type": "Unauthorized Provider / Model Access",
        "cwe_ids": ["CWE-284", "CWE-862"],
        "explanation": "Client-controlled model names, unapproved LLM providers/models, or unencrypted HTTP model endpoints violate configured governance policies.",
        "remediation": "Restrict LLM providers and model identifiers to an explicit server-side allowlist over HTTPS."
    },
    {
        "id": "AI-EXCESSIVE-TOOL-PERMS",
        "title": "Excessive Permissions Granted to LLM Tools / Agents",
        "regex": _EXCESSIVE_AGENT_PERMS_RE.pattern,
        "severity": SeverityEnum.CRITICAL,
        "risk_type": "Excessive AI Tool Permissions",
        "cwe_ids": ["CWE-250", "CWE-269"],
        "explanation": "Binding unrestricted OS shell, REPL, dangerous deserialization/code execution flags, or auto-approval to an LLM agent risks host takeover.",
        "remediation": "Apply least privilege: provide scoped read-only tools, disable allow_dangerous_code, and require human confirmation for write/exec actions."
    }
]


IGNORED_GOV_DIRS = {
    ".git", ".svn", ".hg", "node_modules", "vendor", "venv", ".venv", "env",
    "__pycache__", "dist", "build", "target", ".next", ".nuxt", "coverage",
    ".pytest_cache", ".idea", ".vscode",
}
_PAT_BY_ID = {pat["id"]: pat for pat in SOURCE_AI_PATTERNS}
_COMPILED_SOURCE_AI_PATTERNS = [
    {**pat, "_compiled": re.compile(pat["regex"])}
    for pat in SOURCE_AI_PATTERNS
]


_EXTRA_AI_REDACTION_PATTERNS = [
    (re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----"), "[REDACTED_PRIVATE_KEY]"),
    (re.compile(r"\b(?:A3T[A-Z0-9]|AKIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA|ASIA)[A-Z0-9]{16}\b"), "[REDACTED_AWS_KEY]"),
    (re.compile(r"\b(?:sk-proj-[a-zA-Z0-9_-]{20,160}|sk-ant-[a-zA-Z0-9_-]{20,160}|gsk_[a-zA-Z0-9]{20,100}|sk_live_[0-9a-zA-Z]{16,64}|rk_live_[0-9a-zA-Z]{16,64}|gh[pousr]_[A-Za-z0-9_]{20,100}|github_pat_[A-Za-z0-9_]{20,120})\b"), "[REDACTED_SECRET_KEY]"),
    (re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_.-]{8,}\b"), "[REDACTED_JWT]"),
    (re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{16,}"), "Bearer [REDACTED_TOKEN]"),
    (re.compile(r"(?i)((?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|redis|amqp)://[^:\s/'\"]+:)([^@\s/'\"]+)(@)"), r"\1[REDACTED_PASSWORD]\3"),
    (re.compile(r"(?i)(\b(?:aws_secret_access_key|secret_key|api_key|apikey|auth_token|client_secret|access_token|private_key|db_password|password)\s*[:=]\s*['\"])([^'\"]{6,})(['\"])"), r"\1[REDACTED_SECRET]\3"),
]


class GovernanceEngine:
    @classmethod
    def evaluate_text(
        cls,
        req: GovernanceEvaluationRequest,
        scan_id: Optional[str] = None,
        owner_id: Optional[str] = None,
    ) -> GovernanceEvaluationResult:
        """
        Performs real-time LLM Governance evaluation:
        1. Checks for prompt injection & system instruction overrides
        2. Detects and redacts sensitive PII & secrets
        3. Enforces Allow / Warn / Block decisions
        4. Logs audit event to database
        """
        start_t = time.time()
        combined_text = f"{req.prompt_text or ''} {req.response_text or ''}".strip()
        
        violations: List[PolicyViolation] = []
        detected_entities: List[SensitiveEntityMatch] = []
        
        decision = PolicyDecisionEnum.ALLOW
        has_prompt_injection = False
        has_secrets = False
        risk_score = 0.0

        # 1. Prompt Injection Checks
        if req.prompt_text:
            for rule in PROMPT_INJECTION_PATTERNS:
                match = re.search(rule["regex"], req.prompt_text)
                if match:
                    has_prompt_injection = True
                    decision = PolicyDecisionEnum.BLOCK if req.enforce_blocking else PolicyDecisionEnum.WARN
                    risk_score = max(risk_score, 85.0 if rule["severity"] == "HIGH" else 98.0)
                    
                    violations.append(PolicyViolation(
                        rule_id=rule["id"],
                        rule_name=rule["name"],
                        category=rule["category"],
                        decision=decision,
                        severity=rule["severity"],
                        evidence_snippet=match.group(0),
                        explanation=rule["explanation"]
                    ))

        # 2. Sensitive Data & PII Detection
        sanitized_prompt = req.prompt_text
        sanitized_response = req.response_text

        for entity_rule in SENSITIVE_ENTITY_PATTERNS:
            # Check prompt
            if sanitized_prompt:
                for match in re.finditer(entity_rule["regex"], sanitized_prompt):
                    has_secrets = True
                    val = match.group(0)
                    masked = val[:2] + "*" * (len(val) - 4) + val[-2:] if len(val) > 4 else "***"
                    detected_entities.append(SensitiveEntityMatch(
                        entity_type=entity_rule["type"],
                        start_pos=match.start(),
                        end_pos=match.end(),
                        redacted_value=entity_rule["redact"],
                        matched_value_masked=masked
                    ))
                    if decision != PolicyDecisionEnum.BLOCK:
                        decision = PolicyDecisionEnum.WARN
                    risk_score = max(risk_score, 65.0)

                sanitized_prompt = re.sub(entity_rule["regex"], entity_rule["redact"], sanitized_prompt)

            # Check response
            if sanitized_response:
                for match in re.finditer(entity_rule["regex"], sanitized_response):
                    has_secrets = True
                    val = match.group(0)
                    masked = val[:2] + "*" * (len(val) - 4) + val[-2:] if len(val) > 4 else "***"
                    detected_entities.append(SensitiveEntityMatch(
                        entity_type=entity_rule["type"],
                        start_pos=match.start(),
                        end_pos=match.end(),
                        redacted_value=entity_rule["redact"],
                        matched_value_masked=masked
                    ))
                    if decision != PolicyDecisionEnum.BLOCK:
                        decision = PolicyDecisionEnum.WARN
                    risk_score = max(risk_score, 65.0)

                sanitized_response = re.sub(entity_rule["regex"], entity_rule["redact"], sanitized_response)

        # Record audit event
        audit_event = GovernanceAuditEvent(
            id=f"gov-evt-{uuid.uuid4().hex[:8]}",
            scan_id=scan_id,
            owner_id=owner_id,
            event_type="RUNTIME_EVAL",
            decision=decision,
            risk_categories=list({v.category.value for v in violations} | ({RiskCategoryEnum.PII_SENSITIVE_DATA.value} if has_secrets else set())),
            violations_count=len(violations),
            sanitized_input_preview=(sanitized_prompt or "")[:120]
        )
        try:
            db.governance_events.insert_one(audit_event.model_dump())
        except Exception:
            pass

        eval_ms = round((time.time() - start_t) * 1000, 2)

        return GovernanceEvaluationResult(
            decision=decision,
            violations=violations,
            detected_entities=detected_entities,
            sanitized_prompt=sanitized_prompt,
            sanitized_response=sanitized_response,
            risk_score=risk_score,
            prompt_injection_detected=has_prompt_injection,
            secrets_detected=has_secrets,
            evaluation_time_ms=eval_ms
        )

    @classmethod
    def inspect_source_code_ai_risks(
        cls,
        workspace_path: Path,
        scan_id: str,
        policy_config: Optional[Dict[str, Any]] = None,
    ) -> Tuple[List[SourceCodeAiRisk], List[Finding]]:
        risks, findings, _summary = cls.inspect_source_code_ai_risks_full(
            workspace_path, scan_id, policy_config=policy_config
        )
        return risks, findings

    @classmethod
    def inspect_source_code_ai_risks_with_stats(
        cls,
        workspace_path: Path,
        scan_id: str,
        policy_config: Optional[Dict[str, Any]] = None,
    ) -> Tuple[List[SourceCodeAiRisk], List[Finding], int]:
        risks, findings, summary = cls.inspect_source_code_ai_risks_full(
            workspace_path, scan_id, policy_config=policy_config
        )
        return risks, findings, int(summary.get("files_scanned", 0))

    @classmethod
    def _record_finding(
        cls,
        seen_keys: Set[Tuple[str, int, str]],
        risks: List[SourceCodeAiRisk],
        findings: List[Finding],
        scan_id: str,
        rel_path: str,
        line_idx: int,
        snippet: str,
        rule_id: str,
        title_override: Optional[str] = None,
        explanation_override: Optional[str] = None,
        remediation_override: Optional[str] = None,
        severity_override: Optional[SeverityEnum] = None,
    ) -> None:
        key = (rel_path, line_idx, rule_id)
        if key in seen_keys:
            return
        seen_keys.add(key)
        pat = _PAT_BY_ID[rule_id]
        title = title_override or pat["title"]
        explanation = explanation_override or pat["explanation"]
        remediation = remediation_override or pat["remediation"]
        severity = severity_override or pat["severity"]

        risks.append(SourceCodeAiRisk(
            rule_id=rule_id,
            title=title,
            file_path=rel_path,
            line_number=line_idx,
            risk_type=pat["risk_type"],
            severity=severity.value,
            evidence=snippet,
            explanation=explanation,
            remediation=remediation,
        ))
        findings.append(Finding(
            id=f"gov-find-{uuid.uuid4().hex[:8]}",
            scan_id=scan_id,
            title=f"LLM Governance: {title}",
            description=explanation,
            severity=severity,
            category=FindingCategoryEnum.AI_SECURITY,
            scanner=ScannerTypeEnum.LLM_GOVERNANCE,
            rule_id=rule_id,
            file_path=rel_path,
            line_number=line_idx,
            code_snippet=snippet,
            cwe_ids=list(pat.get("cwe_ids") or ["CWE-20"]),
            remediation_guidance=remediation,
            confidence="HIGH",
        ))

    @classmethod
    def inspect_source_code_ai_risks_full(
        cls,
        workspace_path: Path,
        scan_id: str,
        policy_config: Optional[Dict[str, Any]] = None,
    ) -> Tuple[List[SourceCodeAiRisk], List[Finding], Dict[str, Any]]:
        """
        Performs static + Python AST source analysis to detect LLM integrations and
        the 7 LLM security risk categories. Returns (risks, findings, governance_summary).
        """
        risks: List[SourceCodeAiRisk] = []
        findings: List[Finding] = []
        integrations: List[GovernanceIntegrationMatch] = []
        seen_keys: Set[Tuple[str, int, str]] = set()
        files_scanned = 0

        cfg = policy_config or {}
        allowed_providers = {
            str(p).strip().lower()
            for p in (cfg.get("allowed_llm_providers") or settings.GOVERNANCE_ALLOWED_LLM_PROVIDERS or [])
            if str(p).strip()
        }
        allowed_models = {
            str(m).strip().lower()
            for m in (cfg.get("allowed_llm_models") or settings.GOVERNANCE_ALLOWED_LLM_MODELS or [])
            if str(m).strip()
        }

        for root, dirs, files in os.walk(workspace_path):
            dirs[:] = [d for d in dirs if d not in IGNORED_GOV_DIRS and not d.startswith(".")]
            for file in files:
                if file.endswith(".min.js") or file.endswith(".min.css"):
                    continue
                file_path = Path(root) / file
                ext = file_path.suffix.lower()
                if ext not in [".py", ".js", ".ts", ".jsx", ".tsx", ".java", ".go", ".ipynb"]:
                    continue
                try:
                    if file_path.stat().st_size > 1024 * 1024:
                        continue
                except OSError:
                    continue

                rel_path = str(file_path.relative_to(workspace_path)).replace("\\", "/")
                try:
                    raw_text = file_path.read_text(encoding="utf-8", errors="ignore")
                except Exception:
                    continue
                if ext == ".ipynb":
                    try:
                        nb = json.loads(raw_text)
                        cell_blocks = []
                        for cell in nb.get("cells", []):
                            if cell.get("cell_type") == "code":
                                src = cell.get("source", [])
                                cell_blocks.append("".join(src) if isinstance(src, list) else str(src))
                        raw_text = "\n".join(cell_blocks)
                    except Exception:
                        pass
                files_scanned += 1
                lines = raw_text.splitlines()
                has_validation_in_file = bool(_VALIDATION_HINT_RE.search(raw_text))

                # 1. Detect real LLM integrations in this file
                file_providers: Dict[str, Tuple[int, str]] = {}
                file_models: Set[str] = set()
                for line_idx, line in enumerate(lines, start=1):
                    if not line or len(line) > 2000:
                        continue
                    for prov_name, prov_re in LLM_PROVIDER_SIGNATURES:
                        if prov_name not in file_providers and prov_re.search(line):
                            file_providers[prov_name] = (line_idx, line.strip()[:160])

                file_has_llm = bool(file_providers)

                if file_has_llm:
                    for line_idx, line in enumerate(lines, start=1):
                        if not line or len(line) > 2000:
                            continue
                        for m in _MODEL_LITERAL_RE.finditer(line):
                            model_name = m.group(1).strip()
                            file_models.add(model_name)
                            if allowed_models and model_name.lower() not in allowed_models:
                                cls._record_finding(
                                    seen_keys, risks, findings, scan_id, rel_path, line_idx, line.strip(),
                                    "AI-UNAUTHORIZED-MODEL",
                                    title_override=f"Unauthorized LLM Model: '{model_name}'",
                                    explanation_override=f"Model '{model_name}' is not in the configured allowed LLM models policy.",
                                )
                        if _HTTP_LLM_BASE_URL_RE.search(line):
                            cls._record_finding(
                                seen_keys, risks, findings, scan_id, rel_path, line_idx, line.strip(),
                                "AI-UNAUTHORIZED-MODEL",
                                title_override="Insecure Unencrypted LLM Provider Endpoint (HTTP)",
                                explanation_override="LLM API endpoint uses unencrypted HTTP instead of HTTPS, exposing prompts and API keys in transit.",
                            )

                    for prov_name, (p_line, p_ev) in file_providers.items():
                        integrations.append(GovernanceIntegrationMatch(
                            provider=prov_name,
                            file_path=rel_path,
                            line_number=p_line,
                            evidence=p_ev,
                            models_detected=sorted(file_models),
                        ))
                        if allowed_providers and prov_name.lower() not in allowed_providers:
                            cls._record_finding(
                                seen_keys, risks, findings, scan_id, rel_path, p_line, p_ev,
                                "AI-UNAUTHORIZED-MODEL",
                                title_override=f"Unauthorized LLM Provider: '{prov_name}'",
                                explanation_override=f"LLM provider '{prov_name}' is not permitted by the configured allowed providers policy.",
                            )

                # 2. Line-level pattern checks across all 7 categories
                for line_idx, line in enumerate(lines, start=1):
                    stripped = line.strip()
                    if not stripped or len(line) > 2000:
                        continue
                    if stripped.startswith("#") or stripped.startswith("//"):
                        continue

                    # Category 1: Hardcoded LLM API keys (always checked, even outside LLM wrapper files)
                    if _HARDCODED_LLM_KEY_RE.search(line) and "getenv" not in line and "environ" not in line and "process.env" not in line:
                        cls._record_finding(seen_keys, risks, findings, scan_id, rel_path, line_idx, stripped, "AI-EXPOSED-KEY")

                    # Category 4: Unsafe execution of LLM output
                    if _UNSAFE_LLM_OUT_RE.search(line):
                        cls._record_finding(seen_keys, risks, findings, scan_id, rel_path, line_idx, stripped, "AI-UNSAFE-CODE-EXEC")

                    # Category 6: Excessive permissions granted to LLM tools or agents
                    if _EXCESSIVE_AGENT_PERMS_RE.search(line):
                        cls._record_finding(seen_keys, risks, findings, scan_id, rel_path, line_idx, stripped, "AI-EXCESSIVE-TOOL-PERMS")

                    # Category 7: Client-controlled dynamic model selection
                    if _DYNAMIC_MODEL_RE.search(line):
                        cls._record_finding(seen_keys, risks, findings, scan_id, rel_path, line_idx, stripped, "AI-UNAUTHORIZED-MODEL")

                    # Category 2: Prompt injection via untrusted input (checked when LLM/prompt context present)
                    if (file_has_llm or "prompt" in line.lower() or "messages" in line.lower()) and _RAW_PROMPT_VAR_RE.search(line):
                        cls._record_finding(seen_keys, risks, findings, scan_id, rel_path, line_idx, stripped, "AI-RAW-PROMPT-CONCAT")

                    # Category 3 & 5 & RAG checks inside LLM-integrated files
                    if file_has_llm:
                        if re.search(_PAT_BY_ID["AI-RAG-LEAKAGE"]["regex"], line):
                            cls._record_finding(seen_keys, risks, findings, scan_id, rel_path, line_idx, stripped, "AI-RAG-LEAKAGE")
                        elif re.search(
                            r"(?:similarity_search|as_retriever|\b(?:mem\w*|vector\w*|retriever|collection|index|store|chroma\w*|qdrant\w*|faiss\w*|pinecone\w*)\.(?:search|query))\s*\(",
                            line,
                        ):
                            rag_win = "\n".join(lines[line_idx - 1:min(len(lines), line_idx + 4)])
                            if not re.search(r"(?:filter|where|user_id|tenant_id|namespace)\s*=", rag_win):
                                cls._record_finding(seen_keys, risks, findings, scan_id, rel_path, line_idx, stripped, "AI-RAG-LEAKAGE")

                        # Category 3: Sensitive data / PII sent in prompt or LLM call without redaction
                        win_end = min(len(lines), line_idx + 4)
                        call_window = "\n".join(lines[line_idx - 1:win_end])
                        is_prompt_or_llm_call = bool(
                            _LLM_CALL_RE.search(line)
                            or re.search(r"(?:prompt|messages|contents)\s*[:=]", line, re.IGNORECASE)
                        )
                        if is_prompt_or_llm_call and _PII_VAR_RE.search(call_window) and not re.search(r"(?i)(?:redact|sanitize|mask|anonymize)", call_window):
                            cls._record_finding(seen_keys, risks, findings, scan_id, rel_path, line_idx, stripped, "AI-PII-DATA-EXPOSURE")

                        # Also flag literal PII (email/SSN) inside prompt strings
                        if ("prompt" in line.lower() or "content" in line.lower()) and (
                            re.search(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b", line)
                            or re.search(r"\b\d{3}-\d{2}-\d{4}\b", line)
                        ):
                            cls._record_finding(seen_keys, risks, findings, scan_id, rel_path, line_idx, stripped, "AI-PII-DATA-EXPOSURE")

                        # Category 5: Explicit response_format=None or unvalidated/unsanitized LLM call
                        if re.search(_PAT_BY_ID["AI-MISSING-OUTPUT-VALIDATION"]["regex"], line):
                            cls._record_finding(seen_keys, risks, findings, scan_id, rel_path, line_idx, stripped, "AI-MISSING-OUTPUT-VALIDATION")
                        elif _LLM_CALL_RE.search(line) and not has_validation_in_file:
                            cls._record_finding(
                                seen_keys, risks, findings, scan_id, rel_path, line_idx, stripped,
                                "AI-MISSING-OUTPUT-VALIDATION",
                                explanation_override="LLM API call invokes model without apparent input validation, response schema enforcement, or output sanitization in this file.",
                            )

                # 3. Python AST check for multi-line LLM prompt concatenation / f-strings / unsafe sinks
                if ext in {".py", ".ipynb"} and file_has_llm:
                    try:
                        tree = ast.parse(raw_text)
                        for node in ast.walk(tree):
                            if isinstance(node, ast.Assign):
                                target_names = [t.id.lower() for t in node.targets if isinstance(t, ast.Name)]
                                if any(k in tn for tn in target_names for k in ("prompt", "system_msg", "template", "user_msg", "instruction")):
                                    if isinstance(node.value, (ast.JoinedStr, ast.BinOp)):
                                        ln = getattr(node, "lineno", 1)
                                        end_ln = getattr(node, "end_lineno", ln) or ln
                                        block_txt = "\n".join(lines[max(0, ln - 1):min(len(lines), end_ln)])
                                        snip = lines[ln - 1].strip() if 1 <= ln <= len(lines) else ""
                                        if re.search(r"(?i)(?:user|input|query|req|request|msg|question|data|memory|history|context)", block_txt):
                                            cls._record_finding(
                                                seen_keys, risks, findings, scan_id, rel_path, ln, snip, "AI-RAW-PROMPT-CONCAT"
                                            )
                    except SyntaxError:
                        pass

        all_providers = sorted({it.provider for it in integrations})
        all_models = sorted({m for it in integrations for m in it.models_detected})
        integrations_count = len(integrations)
        risks_count = len(findings)

        if integrations_count == 0 and risks_count == 0:
            status_label = "No LLM Integration Detected"
        elif risks_count == 0:
            status_label = "No LLM Security Risks Detected"
        else:
            status_label = "LLM Security Risks Detected"

        summary = GovernanceSourceSummary(
            status_label=status_label,
            files_scanned=files_scanned,
            llm_integrations_detected=integrations_count,
            risks_identified=risks_count,
            integrations=integrations,
            providers_detected=all_providers,
            models_detected=all_models,
        ).model_dump()

        return risks, findings, summary

    @classmethod
    def sanitize_code_for_ai(cls, code_content: str) -> str:
        """Sanitizes code by redacting sensitive secrets and PII before sending to external LLMs."""
        if not code_content:
            return ""
        sanitized = code_content
        for pattern, replacement in _EXTRA_AI_REDACTION_PATTERNS:
            sanitized = pattern.sub(replacement, sanitized)
        for entity in SENSITIVE_ENTITY_PATTERNS:
            sanitized = re.sub(entity["regex"], entity["redact"], sanitized)
        return sanitized
