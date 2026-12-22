import ast
import difflib
import json
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


EXT_TO_LANGUAGE: Dict[str, str] = {
    ".py": "Python",
    ".pyw": "Python",
    ".js": "JavaScript",
    ".mjs": "JavaScript",
    ".cjs": "JavaScript",
    ".jsx": "JavaScript",
    ".ts": "TypeScript",
    ".tsx": "TypeScript",
    ".java": "Java",
    ".go": "Go",
    ".php": "PHP",
    ".rb": "Ruby",
    ".c": "C",
    ".h": "C/C++",
    ".cpp": "C++",
    ".cc": "C++",
    ".hpp": "C++",
    ".cs": "C#",
    ".html": "HTML",
    ".htm": "HTML",
    ".sql": "SQL",
    ".json": "JSON",
    ".yaml": "YAML",
    ".yml": "YAML",
}

PLACEHOLDER_PATTERNS = [
    re.compile(r"manual\s+review\s+required", re.IGNORECASE),
    re.compile(r"\byour_code_here\b", re.IGNORECASE),
    re.compile(r"\breplace_with_[a-z0-9_]+\b", re.IGNORECASE),
    re.compile(r"\b(?:TODO|FIXME)\b"),
    re.compile(r"\bsafe_hostname\b"),
    re.compile(r"api\.example\.com|trusted-partner\.com"),
    re.compile(r"\bmy_function\s*\("),
    re.compile(r"\bperform_action\s*\("),
    re.compile(r"\bcompute_value\s*\("),
    re.compile(r"#\s*Remediation\s*:", re.IGNORECASE),
    re.compile(r"#\s*Remove\s+unused\s+import", re.IGNORECASE),
    re.compile(r"#\s*Refactor\s+into\s+smaller", re.IGNORECASE),
    re.compile(r"#\s*Discard\s+return\s+value", re.IGNORECASE),
]

JS_IN_PYTHON_MARKERS = [
    re.compile(r"(?m)^\s*//"),
    re.compile(r"\belement\.textContent\b"),
    re.compile(r"\.innerHTML\b"),
    re.compile(r"\bdangerouslySetInnerHTML\b"),
    re.compile(r"\bDOMPurify\b"),
    re.compile(r"\bprocess\.env\."),
    re.compile(r"(?m)^\s*(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*="),
    re.compile(r"=>"),
    re.compile(r"<div\b[^>]*>\{[^}]+\}</div>"),
    re.compile(r"\bdb\.query\s*\([^)]*\$1"),
    re.compile(r"\bimport\s+React\b"),
    re.compile(r"\bSystem\.out\.println\b"),
    re.compile(r"\bfmt\.Sprintf\b"),
]

PYTHON_IN_JS_MARKERS = [
    re.compile(r"(?m)^\s*def\s+[A-Za-z_]\w*\s*\("),
    re.compile(r"(?m)^\s*elif\s+"),
    re.compile(r"(?m)^\s*except\b[^:]*:"),
    re.compile(r"\bos\.getenv\s*\("),
    re.compile(r"\bcursor\.execute\s*\("),
    re.compile(r"\bst\.(?:markdown|write|caption|file_uploader)\s*\("),
    re.compile(r"(?m)^\s*#\s+"),
]


def normalize_language_name(lang: Optional[str]) -> str:
    raw = (lang or "").strip().lower()
    if not raw:
        return "Unknown"
    if "requirements" in raw or raw in {"pip", "text", "manifest"}:
        return "Python Requirements"
    if "python" in raw:
        return "Python"
    if "typescript" in raw or raw in {"ts", "tsx"}:
        return "TypeScript"
    if "javascript" in raw or "react" in raw or raw in {"js", "jsx", "node", "nodejs"}:
        return "JavaScript"
    if "java" in raw and "javascript" not in raw:
        return "Java"
    if raw in {"go", "golang"}:
        return "Go"
    if "php" in raw:
        return "PHP"
    if raw in {"c", "cpp", "c++", "c/c++"}:
        return "C/C++"
    if "json" in raw:
        return "JSON"
    if "html" in raw:
        return "HTML"
    if "yaml" in raw:
        return "YAML"
    if "sql" in raw:
        return "SQL"
    return lang.strip()


def detect_language_and_framework(file_path: str, file_content: str = "") -> Tuple[str, str]:
    """Identifies the file's primary programming language and web/app framework."""
    p = Path(file_path or "")
    name_lower = p.name.lower()
    ext = p.suffix.lower()

    if name_lower == "requirements.txt" or (name_lower.startswith("requirements") and ext == ".txt"):
        return "Python Requirements", "pip"
    if name_lower == "package.json":
        return "JSON", "npm / Node.js"

    language = EXT_TO_LANGUAGE.get(ext, "Unknown")
    content_lower = (file_content or "").lower()

    if language == "Python":
        if "import streamlit" in content_lower or "from streamlit" in content_lower or re.search(r"\bst\.(?:markdown|write|title|header|file_uploader|sidebar|text_input|button)\b", file_content or ""):
            return "Python", "Streamlit"
        if "from fastapi" in content_lower or "import fastapi" in content_lower or "apirouter" in content_lower:
            return "Python", "FastAPI"
        if "from flask" in content_lower or "import flask" in content_lower:
            return "Python", "Flask"
        if "from django" in content_lower or "import django" in content_lower:
            return "Python", "Django"
        if "import torch" in content_lower or "tensorflow" in content_lower or "keras" in content_lower:
            return "Python", "ML / PyTorch / TensorFlow"
        return "Python", "Python Standard Library"

    if language in {"JavaScript", "TypeScript"}:
        if ext in {".jsx", ".tsx"} or "from 'react'" in content_lower or 'from "react"' in content_lower or "usestate(" in content_lower:
            return language, "React"
        if "require('express')" in content_lower or 'require("express")' in content_lower or "from 'express'" in content_lower:
            return language, "Express / Node.js"
        if "from 'next" in content_lower or 'from "next' in content_lower:
            return language, "Next.js"
        if "document." in content_lower or "window." in content_lower or ".innerhtml" in content_lower:
            return language, "Browser DOM"
        return language, "Node.js / ES Module"

    if language == "Java":
        if "springframework" in content_lower:
            return "Java", "Spring Boot"
        return "Java", "JDK"

    if language == "Go":
        if "gin-gonic" in content_lower:
            return "Go", "Gin"
        return "Go", "Go Standard Library"

    return language, "General"


def _extract_python_scope(file_lines: List[str], target_line: int) -> str:
    source = "".join(file_lines)
    try:
        tree = ast.parse(source)
        best_node: Optional[ast.AST] = None
        best_span = 10**9
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                start = getattr(node, "lineno", 1)
                end = getattr(node, "end_lineno", start) or start
                if start <= target_line <= end and (end - start) < best_span:
                    best_node = node
                    best_span = end - start
        if best_node is not None:
            start = max(1, getattr(best_node, "lineno", target_line) - 1)
            end = min(len(file_lines), getattr(best_node, "end_lineno", target_line) or target_line)
            # Cap large functions around target_line so prompts stay focused
            if end - start > 35:
                w_start = max(start, target_line - 12)
                w_end = min(end, target_line + 12)
                header = file_lines[start - 1]
                body = "".join(file_lines[w_start - 1:w_end])
                return f"{header.rstrip()}\n# ... (scoped lines {w_start}-{w_end})\n{body}"
            return "".join(file_lines[start - 1:end])
    except Exception:
        pass

    w_start = max(0, target_line - 9)
    w_end = min(len(file_lines), target_line + 8)
    return "".join(file_lines[w_start:w_end])


def extract_code_context(
    file_path: str,
    file_lines: List[str],
    line_number: Optional[int],
    orig_code: str,
    project_context: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Extracts language, framework, imports, and enclosing scope around a finding."""
    file_content = "".join(file_lines)
    language, framework = detect_language_and_framework(file_path, file_content)
    target_line = max(1, line_number or 1)

    imports: List[str] = []
    for line in file_lines[:80]:
        s = line.strip()
        if (
            s.startswith("import ")
            or s.startswith("from ")
            or s.startswith("#include ")
            or s.startswith("package ")
            or s.startswith("using ")
            or ("require(" in s and ("const " in s or "let " in s or "var " in s))
        ):
            imports.append(s)
        if len(imports) >= 20:
            break

    if language == "Python" and file_lines:
        surrounding_scope = _extract_python_scope(file_lines, target_line)
    elif file_lines:
        w_start = max(0, target_line - 9)
        w_end = min(len(file_lines), target_line + 8)
        surrounding_scope = "".join(file_lines[w_start:w_end])
    else:
        surrounding_scope = orig_code

    return {
        "file_path": file_path,
        "language": language,
        "framework": framework,
        "imports": "\n".join(imports),
        "surrounding_scope": surrounding_scope,
        "line_number": target_line,
        "project_context": project_context or {},
    }


def assess_contextual_false_positive(
    finding: Any,
    file_path: str,
    file_lines: List[str],
    language: str,
    framework: str,
) -> Tuple[bool, Optional[str]]:
    """
    Reviews surrounding code context to identify likely false positives without
    suppressing legitimate issues.
    """
    rule_id = (getattr(finding, "rule_id", None) or "").upper()
    snippet = (getattr(finding, "code_snippet", None) or "").strip()
    line_no = max(1, getattr(finding, "line_number", None) or 1)
    fp_lower = (file_path or "").replace("\\", "/").lower()
    window = "".join(file_lines[max(0, line_no - 6):min(len(file_lines), line_no + 6)])

    # 1. Static CSS / static HTML literals in Streamlit markdown
    if "STREAMLIT-XSS" in rule_id or ("unsafe_allow_html" in snippet and framework == "Streamlit"):
        has_dynamic_expr = (
            "f\"" in snippet
            or "f'" in snippet
            or ".format(" in snippet
            or re.search(r"%\s*[\(\w]", snippet) is not None
            or "+" in snippet
            or re.search(r"st\.\w+\(\s*[A-Za-z_]\w*\s*,", snippet) is not None
        )
        if not has_dynamic_expr and (
            "<style" in snippet.lower()
            or re.search(r"st\.\w+\(\s*['\"]<[^'\"{}]+>['\"]\s*,\s*unsafe_allow_html\s*=\s*True", snippet)
        ):
            return (
                True,
                "Static HTML/CSS literal with no dynamic variable interpolation detected in Streamlit call.",
            )

    # 2. Streamlit file_uploader with explicit type allowlist or size validation nearby
    if "UNVALIDATED-FILE-UPLOAD" in rule_id and "file_uploader" in snippet:
        has_type_filter = "type=" in snippet or "type =" in window
        has_size_guard = ".size" in window or "max_size" in window.lower()
        if has_type_filter and has_size_guard:
            return (
                True,
                "Upload widget restricts allowed file types and surrounding block checks file size.",
            )

    # 3. Test fixture / placeholder secrets inside dedicated test directories
    if "GITLEAKS" in rule_id or "SECRET" in rule_id or "API-KEY" in rule_id:
        is_test_file = (
            "/tests/" in fp_lower
            or fp_lower.startswith("tests/")
            or "/test_" in fp_lower
            or fp_lower.startswith("test_")
            or ".spec." in fp_lower
            or ".test." in fp_lower
        )
        placeholder_tokens = ("example", "dummy", "mock", "sample", "fake", "test_key", "placeholder", "xxxx")
        if is_test_file and any(tok in snippet.lower() for tok in placeholder_tokens):
            return (
                True,
                "Credential pattern appears inside a test/fixture file using placeholder or example text.",
            )

    # 4. yaml.load with explicit SafeLoader
    if "DESERIALIZATION" in rule_id and "yaml.load" in snippet and "SafeLoader" in snippet:
        return True, "yaml.load explicitly uses yaml.SafeLoader."

    return False, None


def _is_comment_only(code: str, language: str) -> bool:
    lines = [ln.strip() for ln in code.splitlines() if ln.strip()]
    if not lines:
        return True
    if language == "Python":
        return all(ln.startswith("#") for ln in lines)
    if language in {"JavaScript", "TypeScript", "Java", "Go", "C", "C++", "C/C#", "C#", "PHP"}:
        return all(ln.startswith("//") or ln.startswith("/*") or ln.startswith("*") for ln in lines)
    return False


def _locate_and_apply(
    file_content: str,
    orig_code: str,
    suggested_code: str,
    line_number: Optional[int],
    allow_deletion: bool = False,
) -> Tuple[Optional[str], str, str, Optional[str]]:
    """
    Locates orig_code inside file_content and constructs patched_content preserving indentation.
    Returns (patched_content, matched_orig, aligned_suggested, failure_reason).
    """
    if not orig_code.strip():
        return None, "", "", "Original code snippet is empty."

    if allow_deletion and not suggested_code.strip():
        # Match full line(s) near line_number and remove cleanly
        stripped_orig = orig_code.strip()
        lines = file_content.splitlines(keepends=True)
        search_order = list(range(len(lines)))
        if line_number and 1 <= line_number <= len(lines):
            idx = line_number - 1
            search_order = sorted(range(len(lines)), key=lambda i: abs(i - idx))
        for i in search_order:
            if lines[i].strip() == stripped_orig:
                matched = lines[i].rstrip("\r\n")
                new_lines = lines[:i] + lines[i + 1:]
                return "".join(new_lines), matched, "", None
        return None, "", "", "Target line for deletion was not found in file."

    if orig_code in file_content:
        return file_content.replace(orig_code, suggested_code, 1), orig_code, suggested_code, None

    stripped_orig = orig_code.strip()
    lines = file_content.splitlines(keepends=True)

    # Search near target line first, then full file
    search_order = list(range(len(lines)))
    if line_number and 1 <= line_number <= len(lines):
        idx = line_number - 1
        search_order = sorted(range(len(lines)), key=lambda i: abs(i - idx))

    orig_lines = [ln.strip() for ln in stripped_orig.splitlines()]
    if len(orig_lines) == 1:
        for i in search_order:
            raw_line = lines[i]
            if orig_lines[0] in raw_line:
                indent = raw_line[: len(raw_line) - len(raw_line.lstrip(" \t"))]
                line_ending = "\n" if raw_line.endswith("\n") else ""
                sug_lines = suggested_code.splitlines()
                if len(sug_lines) == 1:
                    aligned = raw_line.replace(orig_lines[0], sug_lines[0].strip(), 1)
                else:
                    if raw_line.strip() == orig_lines[0]:
                        base_sug_indent = len(sug_lines[0]) - len(sug_lines[0].lstrip(" \t"))
                        reindented = []
                        for k, sl in enumerate(sug_lines):
                            rel_sl = sl[base_sug_indent:] if sl.startswith((" " * base_sug_indent, "\t" * base_sug_indent)) else sl.lstrip(" \t")
                            suffix = "\n" if k < len(sug_lines) - 1 else line_ending
                            reindented.append((indent + rel_sl if rel_sl.strip() else "") + suffix)
                        aligned = "".join(reindented)
                    else:
                        return None, "", "", "Multi-line patch cannot cleanly replace inline sub-expression."
                new_lines = list(lines)
                new_lines[i] = aligned
                return "".join(new_lines), raw_line.rstrip("\r\n"), aligned.rstrip("\r\n"), None
    else:
        # Multi-line whitespace-tolerant block matching
        span = len(orig_lines)
        for i in search_order:
            if i + span > len(lines):
                continue
            window = [lines[i + k].strip() for k in range(span)]
            if window == orig_lines:
                first_raw = lines[i]
                indent = first_raw[: len(first_raw) - len(first_raw.lstrip(" \t"))]
                last_ending = "\n" if lines[i + span - 1].endswith("\n") else ""
                sug_lines = suggested_code.splitlines()
                base_sug_indent = len(sug_lines[0]) - len(sug_lines[0].lstrip(" \t")) if sug_lines else 0
                reindented = []
                for k, sl in enumerate(sug_lines):
                    rel_sl = sl[base_sug_indent:] if sl.startswith((" " * base_sug_indent, "\t" * base_sug_indent)) else sl.lstrip(" \t")
                    suffix = "\n" if k < len(sug_lines) - 1 else last_ending
                    reindented.append((indent + rel_sl if rel_sl.strip() else "") + suffix)
                aligned = "".join(reindented)
                new_lines = lines[:i] + [aligned] + lines[i + span:]
                matched_block = "".join(lines[i:i + span]).rstrip("\r\n")
                return "".join(new_lines), matched_block, aligned.rstrip("\r\n"), None

    return None, "", "", "Original code snippet does not match target file contents."


def _check_balanced_delimiters(code: str) -> bool:
    pairs = {"(": ")", "[": "]", "{": "}"}
    closing = {")", "]", "}"}
    stack: List[str] = []
    in_quote: Optional[str] = None
    escape = False
    for ch in code:
        if escape:
            escape = False
            continue
        if ch == "\\" and in_quote:
            escape = True
            continue
        if ch in {"'", '"', "`"}:
            if in_quote is None:
                in_quote = ch
            elif in_quote == ch:
                in_quote = None
            continue
        if in_quote:
            continue
        if ch in pairs:
            stack.append(pairs[ch])
        elif ch in closing:
            if not stack or stack[-1] != ch:
                return False
            stack.pop()
    return len(stack) == 0


def build_real_unified_diff(file_path: str, original_content: str, patched_content: str) -> str:
    orig_lines = original_content.splitlines(keepends=True)
    new_lines = patched_content.splitlines(keepends=True)
    diff = list(
        difflib.unified_diff(
            orig_lines,
            new_lines,
            fromfile=f"a/{file_path}",
            tofile=f"b/{file_path}",
            n=3,
        )
    )
    return "".join(diff).rstrip("\n")


def validate_patch_recommendation(
    file_path: str,
    file_content: str,
    expected_language: str,
    original_code: str,
    suggested_code: str,
    llm_applicable_language: Optional[str] = None,
    suggestion_source: str = "RULE_BASED",
    line_number: Optional[int] = None,
    allow_deletion: bool = False,
) -> Dict[str, Any]:
    """
    Validates a candidate code patch against language compatibility, placeholder detection,
    syntax validity, patch applicability, and preservation of surrounding code.
    """
    reasons: List[str] = []
    norm_expected = normalize_language_name(expected_language)
    sug_clean = (suggested_code or "").strip("\r\n")

    if not allow_deletion and (not sug_clean or not sug_clean.strip()):
        return {
            "is_valid": False,
            "validation_status": "REJECTED",
            "reasons": ["Suggested code is empty."],
            "patched_content": None,
            "matched_original": original_code,
            "applied_suggested": "",
        }

    if sug_clean.strip() == (original_code or "").strip():
        return {
            "is_valid": False,
            "validation_status": "REJECTED",
            "reasons": ["Suggested code is identical to original code."],
            "patched_content": None,
            "matched_original": original_code,
            "applied_suggested": "",
        }

    # 1. Explicit applicable_language mismatch check
    if llm_applicable_language:
        norm_llm = normalize_language_name(llm_applicable_language)
        if norm_expected != "Unknown" and norm_llm != "Unknown" and norm_llm != norm_expected:
            reasons.append(
                f"Language mismatch: expected '{norm_expected}' for '{file_path}', but recommendation targets '{norm_llm}'."
            )

    # 2. Placeholder / explanatory text / generic example detection
    if not (allow_deletion and not sug_clean.strip()):
        if _is_comment_only(sug_clean, norm_expected):
            reasons.append("Suggestion contains only comments or explanatory text without executable replacement code.")
    for pat in PLACEHOLDER_PATTERNS:
        if pat.search(sug_clean):
            reasons.append(f"Suggestion contains placeholder or generic example pattern ({pat.pattern}).")
            break

    # 3. Cross-language syntax token checks
    if norm_expected == "Python" and sug_clean.strip():
        for pat in JS_IN_PYTHON_MARKERS:
            if pat.search(sug_clean):
                reasons.append("Suggestion contains non-Python (JavaScript/React/C/Java/Go) syntax.")
                break
    elif norm_expected in {"JavaScript", "TypeScript"} and sug_clean.strip():
        for pat in PYTHON_IN_JS_MARKERS:
            if pat.search(sug_clean):
                reasons.append("Suggestion contains Python-specific syntax for a JavaScript/TypeScript file.")
                break

    if reasons:
        return {
            "is_valid": False,
            "validation_status": "REJECTED",
            "reasons": reasons,
            "patched_content": None,
            "matched_original": original_code,
            "applied_suggested": "",
        }

    # 4. Patch applicability against actual file content
    patched_content, matched_orig, aligned_sug, loc_err = _locate_and_apply(
        file_content, original_code, sug_clean, line_number, allow_deletion=allow_deletion
    )
    if loc_err or patched_content is None:
        return {
            "is_valid": False,
            "validation_status": "REJECTED",
            "reasons": [loc_err or "Original snippet could not be matched cleanly in the file."],
            "patched_content": None,
            "matched_original": original_code,
            "applied_suggested": "",
        }

    # 5. Syntax & surrounding code preservation verification
    if norm_expected == "Python":
        orig_parses = True
        try:
            ast.parse(file_content)
        except SyntaxError:
            orig_parses = False

        if orig_parses:
            try:
                ast.parse(patched_content)
            except SyntaxError as se:
                return {
                    "is_valid": False,
                    "validation_status": "REJECTED",
                    "reasons": [f"Patched Python code failed AST syntax validation: {se.msg} (line {se.lineno})."],
                    "patched_content": None,
                    "matched_original": matched_orig,
                    "applied_suggested": "",
                }
        else:
            # Original file had syntax issues outside patch; still validate snippet syntax if possible
            try:
                ast.parse(sug_clean.lstrip())
            except SyntaxError as se:
                return {
                    "is_valid": False,
                    "validation_status": "REJECTED",
                    "reasons": [f"Suggested Python snippet failed AST syntax check: {se.msg}."],
                    "patched_content": None,
                    "matched_original": matched_orig,
                    "applied_suggested": "",
                }
        validation_status = "VALIDATED"
        reasons.append("Passed Python language compatibility, placeholder check, patch applicability, and AST syntax verification.")
    elif norm_expected == "JSON":
        try:
            json.loads(patched_content)
            validation_status = "VALIDATED"
            reasons.append("Passed JSON syntax validation and patch applicability.")
        except Exception as je:
            return {
                "is_valid": False,
                "validation_status": "REJECTED",
                "reasons": [f"Patched JSON failed syntax validation: {je}"],
                "patched_content": None,
                "matched_original": matched_orig,
                "applied_suggested": "",
            }
    elif norm_expected in {"JavaScript", "TypeScript"}:
        if _check_balanced_delimiters(file_content) and not _check_balanced_delimiters(patched_content):
            return {
                "is_valid": False,
                "validation_status": "REJECTED",
                "reasons": ["Patched JavaScript/TypeScript code introduced unbalanced delimiters or strings."],
                "patched_content": None,
                "matched_original": matched_orig,
                "applied_suggested": "",
            }
        validation_status = "VALIDATED" if suggestion_source in {"RULE_BASED", "DETERMINISTIC"} else "UNVERIFIED"
        reasons.append(
            "Passed language compatibility, applicability, and delimiter checks"
            + ("; full compiler typecheck requires project build." if validation_status == "UNVERIFIED" else ".")
        )
    else:
        validation_status = "VALIDATED" if suggestion_source in {"RULE_BASED", "DETERMINISTIC"} else "UNVERIFIED"
        reasons.append("Passed language compatibility and patch applicability checks.")

    return {
        "is_valid": True,
        "validation_status": validation_status,
        "reasons": reasons,
        "patched_content": patched_content,
        "matched_original": matched_orig,
        "applied_suggested": aligned_sug,
    }
