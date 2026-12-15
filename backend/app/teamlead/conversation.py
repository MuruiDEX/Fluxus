"""Bounded inputs for conversational Team Lead calls and reviewed briefs."""

from sqlalchemy import select

from app.persistence.models.conversation import Conversation

HISTORY_LIMIT = 200


def thread_query(business_id: str, user_id: str, scope: str):
    return select(Conversation).where(
        Conversation.business_id == business_id,
        Conversation.user_id == user_id,
        Conversation.scope == scope,
    )


def project_scope(project_id: str | None) -> str:
    return f"project:{project_id}" if project_id else "intake"


def recent_dialogue(messages: list[dict]) -> list[dict]:
    return [{"role": message["role"], "text": message["text"][:1000]} for message in messages[-8:]]
