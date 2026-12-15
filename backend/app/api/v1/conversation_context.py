"""Resolve the caller's scoped context before any provider request."""

from fastapi import HTTPException

from app.api.v1.schemas import DialogueContext
from app.capabilities.registry import resolve_grants
from app.persistence.repositories.concrete import (
    AgentRepository,
    BrainRepository,
    BusinessRepository,
    ProjectRepository,
    TaskRepository,
)


async def scoped_inputs(
    session,
    business_id,
    project_id,
    owner,
    context: DialogueContext,
    *,
    capabilities_enabled: bool,
) -> dict:
    business = await BusinessRepository().get(session, business_id, business_id)
    if business is None:
        raise HTTPException(404, "Business not found in scope.")
    data: dict = {
        "business": {"name": business.name, "industry": business.industry},
        "selected_context": context.model_dump(
            exclude={"brainIds", "taskIds", "agentIds", "files"}
        ),
    }
    if owner:
        data["business"]["context"] = business.planning_context[:1600]
    if project_id:
        project = await ProjectRepository().get(session, business_id, project_id)
        if project is None:
            raise HTTPException(404, "Project not found in scope.")
        data["project"] = {"title": project.title, "goal": project.goal[:1000]}
    elif context.files or context.taskIds:
        raise HTTPException(422, "Choose a project for file or result references.")
    data["workspace_reference_labels"] = context.files
    data["knowledge"] = []
    for entry_id in dict.fromkeys(context.brainIds):
        entry = await BrainRepository().get(session, business_id, entry_id)
        if entry is None:
            raise HTTPException(404, "Knowledge entry not found in scope.")
        data["knowledge"].append({"id": entry.id, "title": entry.title, "body": entry.body[:700]})
    data["previous_results"] = []
    for task_id in dict.fromkeys(context.taskIds):
        task = await TaskRepository().get(session, business_id, task_id)
        if task is None or task.project_id != project_id or task.status != "completed":
            raise HTTPException(404, "Completed result not found in scope.")
        data["previous_results"].append(
            {"id": task.id, "title": task.title, "summary": task.summary[:700]}
        )
    data["selected_agents"] = []
    for agent_id in dict.fromkeys(context.agentIds):
        agent = await AgentRepository().get(session, business_id, agent_id)
        if agent is None or not agent.hired:
            raise HTTPException(404, "Available agent not found in scope.")
        data["selected_agents"].append(
            {
                "id": agent.id,
                "name": agent.name,
                "role": agent.role,
                "instructions": "\n".join(
                    line for line in agent.responsibilities if isinstance(line, str)
                )[:500]
                if owner
                else "",
                "capabilities": [
                    {
                        "id": spec.id,
                        "description": spec.description[:300],
                        "approval": spec.approval.value,
                    }
                    for spec in resolve_grants(agent.tools, agent.permissions)[:8]
                ]
                if capabilities_enabled
                else [],
            }
        )
    return data
