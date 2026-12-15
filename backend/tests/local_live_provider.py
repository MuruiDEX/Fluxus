"""Deterministic OpenRouter transport for the isolated installed-client rehearsal."""

import json
import os
import re
import sys
from pathlib import Path

import httpx
import uvicorn

from app.api.v1 import providers
from app.execution import worker
from app.llm import connections

MODEL = "fixture/desktop-acceptance"
KEY = "fixture-desktop-acceptance"
FILE = "cohort-comparison.md"
CONTENT = (
    "# Cohort comparison — synthetic acceptance data\n\n"
    "- Cohort A: 21 / 35 = 60%.\n"
    "- Cohort B: 27 / 40 = 67.5%.\n"
    "- Difference: 7.5 percentage points. Use B provisionally while collecting more data.\n"
)


def completion(body):
    messages = body["messages"]
    system, prompt = messages[0]["content"], messages[1]["content"]
    schema = body.get("response_format", {}).get("json_schema", {}).get("schema", {})
    fields = schema.get("properties", {})
    goal = prompt.splitlines()[0].removeprefix("Owner goal: ")
    if system.startswith("You are Fluxus Business Architect."):
        return {
            "reply": "Review this cohort research business proposal. Deterministic response.",
            "proposal": {
                "name": "Cohort Research · Acceptance",
                "industry": "Market research",
                "context": "Compare synthetic customer cohorts and record assumptions.",
                "team": ["Cohort Analyst"],
                "workspace": "Store synthetic cohort comparisons under outputs.",
            },
        }
    if "questions" in fields:
        return {
            "questions": [
                {
                    "id": "audience",
                    "text": "Who will read the comparison?",
                    "options": ["Research team"],
                },
                {
                    "id": "baseline",
                    "text": "Which baseline should the report assess?",
                    "options": ["Cohort B"],
                },
            ]
        }
    if "desired_outcome" in fields:
        return {
            "goal": goal,
            "context": ["Synthetic acceptance data"],
            "desired_outcome": "A cohort comparison with assumptions and denominators",
            "success_criteria": ["Produce a Markdown file with both rates and the difference."],
            "assumptions": ["The comparison is descriptive."],
            "open_questions": [],
        }
    if "tasks" in fields:
        roster = prompt.partition("Agent roster (id — name, role):\n")[2]
        agent = re.search(r"^- (\S+) — Cohort Analyst,", roster, re.MULTILINE)
        if agent is None:
            return None
        return {
            "project": {"title": "Cohort comparison · Acceptance", "goal": goal, "ai_budget": 1},
            "tasks": [{"key": "compare", "title": "Compare cohorts", "owner_agent_id": agent[1]}],
        }
    if "report" in fields:
        facts = json.loads(prompt.splitlines()[1])
        return {
            "report": {
                "goal": facts["goal"],
                "completed_tasks": [
                    {
                        "id": task["id"],
                        "title": task["title"],
                        "summary": task.get("summary") or "Completed.",
                    }
                    for task in facts["tasks"]
                    if task["status"] == "completed"
                ],
                "failed_tasks": [
                    {"id": task["id"], "title": task["title"], "reason": "Execution failed."}
                    for task in facts["tasks"]
                    if task["status"] == "failed"
                ],
                "limitations": ["Synthetic data and deterministic responses."],
                "recommendations": ["Check the file and record its SHA-256 before uninstalling."],
            },
            "learnings": [],
        }
    if "summary" in fields:
        last = messages[-1]["content"]
        if '"revision"' in last and "workspace.create" in last:
            return {"summary": "Desktop confirmed creation of the cohort comparison."}
        if last == prompt and "workspace.create" in system:
            return {
                "summary": "Proposing a workspace write for human approval.",
                "tool_requests": [
                    {
                        "capability": "workspace.create",
                        "arguments": {"path": ["outputs", FILE], "text": CONTENT},
                    }
                ],
            }
        return None
    if system.startswith("You are Fluxus Team Lead."):
        if "Propose one missing specialist" in system:
            return {
                "reply": "Review this proposed analyst before confirming.",
                "agent": {
                    "name": "Survey Analyst", "role": "Analyst",
                    "instructions": "Check totals and note sample limitations.",
                    "responsibilities": ["Compare response rates", "Verify calculations"],
                    "capabilities": ["workspace.read"], "budget": "0.75",
                },
            }
        return (
            "Deterministic rehearsal. Compare the two rates and record the small-sample limitation."
        )
    return None


def respond(request):
    if (
        request.url.host != "openrouter.ai"
        or request.headers.get("Authorization") != f"Bearer {KEY}"
    ):
        return httpx.Response(401, json={"error": "Use only the local acceptance fixture."})
    path = request.url.path
    if request.method == "GET" and path == "/api/v1/key":
        return httpx.Response(200, json={"data": {}})
    if request.method == "GET" and path == "/api/v1/models":
        return httpx.Response(200, json={"data": [{"id": MODEL}]})
    if request.method != "POST" or path != "/api/v1/chat/completions":
        return httpx.Response(404)
    body = json.loads(request.content)
    result = completion(body) if body.get("model") == MODEL else None
    if result is None:
        return httpx.Response(
            422, json={"error": "The request is outside the local fixture scenario."}
        )
    content = result if isinstance(result, str) else json.dumps(result)
    return httpx.Response(
        200,
        json={
            "model": MODEL,
            "choices": [{"message": {"content": content}}],
            "usage": {"prompt_tokens": 100, "completion_tokens": 50},
        },
    )


def transport(*_args):
    # A MockTransport is returned for every provider, with no network fallback.
    return httpx.MockTransport(respond)


def main():
    marker = os.environ.get("FLUXUS_LOCAL_LIVE_FIXTURE")
    if os.environ.get("APP_ENVIRONMENT") != "test" or not marker or not Path(marker).is_file():
        raise SystemExit("Use the isolated local fixture launcher.")
    connections.connection_transport = providers.connection_transport = transport
    if sys.argv[1:] == ["api"]:
        uvicorn.run("app.main:app", host="127.0.0.1", port=3289, access_log=False)
    elif sys.argv[1:] == ["worker"]:
        sys.argv = sys.argv[:1]
        state = Path(marker).parent
        worker.main(stop_file=state / "worker-stop", heartbeat_file=state / "worker-heartbeat")
    else:
        raise SystemExit("Choose api or worker.")


if __name__ == "__main__":
    main()
