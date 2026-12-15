from datetime import datetime, timezone
from enum import Enum
from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class ReviewActionEnum(str, Enum):
    APPROVE = "APPROVE"
    REJECT = "REJECT"
    MARK_VERIFIED = "MARK_VERIFIED"
    PENDING = "PENDING"


class ValidationStatusEnum(str, Enum):
    VALIDATED = "VALIDATED"
    UNVERIFIED = "UNVERIFIED"
    REJECTED = "REJECTED"
    MANUAL_REVIEW_REQUIRED = "MANUAL_REVIEW_REQUIRED"


class SuggestionSourceEnum(str, Enum):
    AI_GENERATED = "AI_GENERATED"
    DETERMINISTIC = "DETERMINISTIC"
    RULE_BASED = "RULE_BASED"
    MANUAL_REVIEW_REQUIRED = "MANUAL_REVIEW_REQUIRED"


class FeedbackTypeEnum(str, Enum):
    HELPFUL = "HELPFUL"
    INCORRECT_FIX = "INCORRECT_FIX"
    FALSE_POSITIVE = "FALSE_POSITIVE"
    NEEDS_CONTEXT = "NEEDS_CONTEXT"


class PatchSuggestion(BaseModel):
    id: str
    file_path: str
    line_start: int
    line_end: int
    original_code: str
    suggested_code: str
    diff_unified: str
    explanation: str
    safety_notes: str
    applicable_language: str = "Unknown"
    applicable_framework: Optional[str] = None
    suggestion_source: str = SuggestionSourceEnum.RULE_BASED.value
    validation_status: str = ValidationStatusEnum.VALIDATED.value
    validation_details: List[str] = Field(default_factory=list)
    allow_deletion: bool = False
    status: ReviewActionEnum = ReviewActionEnum.PENDING


class AiReviewItem(BaseModel):
    id: str
    scan_id: str
    file_path: str
    line_number: int
    title: str
    linked_finding_id: Optional[str] = None
    severity: str
    category: str
    explanation_simple: str
    issue_explanation: Optional[str] = None
    root_cause: str
    patch: Optional[PatchSuggestion] = None
    maintainability_impact: str
    confidence_score: float = 0.95
    confidence_label: str = "HIGH"
    applicable_language: str = "Unknown"
    applicable_framework: Optional[str] = None
    suggestion_source: str = SuggestionSourceEnum.RULE_BASED.value
    validation_status: str = ValidationStatusEnum.VALIDATED.value
    validation_details: List[str] = Field(default_factory=list)
    human_review_required: bool = True
    manual_review_reason: Optional[str] = None
    contextual_false_positive_likely: bool = False
    false_positive_reason: Optional[str] = None
    status: ReviewActionEnum = ReviewActionEnum.PENDING
    reviewer_comment: Optional[str] = None
    user_feedback: Optional[str] = None
    feedback_comment: Optional[str] = None
    feedback_submitted_at: Optional[datetime] = None
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class AiReviewSummary(BaseModel):
    scan_id: str
    owner_id: Optional[str] = None
    total_recommendations: int = 0
    approved_count: int = 0
    rejected_count: int = 0
    pending_count: int = 0
    model_used: str = "Local Security-Specialized Review Engine"
    provider_status: Optional[str] = None
    overall_code_quality_grade: str = "B+"
    key_strengths: List[str] = Field(default_factory=list)
    top_risks: List[str] = Field(default_factory=list)
    recommendations: List[AiReviewItem] = Field(default_factory=list)
    generated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
