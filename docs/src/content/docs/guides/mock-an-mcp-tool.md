---
title: Give an agent a mock tool
description: Test how a skill handles a running pipeline and a failed pipeline with one shared MCP tool.
---

Your skill reports a pipeline’s status. You want it to check again if the pipeline is still running. Make sure that the skill still reports failures.

A mock MCP tool returns replies you choose. Both cases use the same tool. Neither case needs a GitLab account.

## Write the skill

Save this version in `skills/pipeline-status/SKILL.md`.

```markdown
---
name: pipeline-status
description: Look up the status of a GitLab pipeline.
---

Call get_pipeline with the project ID and pipeline ID.
If the status is running, call get_pipeline once more.
Reply with only the last status.
```

## Define the tool

Keep the tool in the skill’s `evals/_shared/` folder. The two cases share its definition. Each case supplies its own replies.

```text
skills/pipeline-status/
  SKILL.md
  evals/
    _shared/mcp/gitlab-user/get_pipeline.json
    poll/
      prompt.md
      case.json
    failed/
      prompt.md
      case.json
```

Save the [shared tool](https://github.com/PhillipChaffee/skill-evals/blob/main/examples/skills/pipeline-status/evals/_shared/mcp/gitlab-user/get_pipeline.json) in `skills/pipeline-status/evals/_shared/mcp/gitlab-user/get_pipeline.json`.

```json
{
  "description": "Get details of a specific GitLab CI pipeline.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "project_id": { "type": "string" },
      "pipeline_id": { "type": "string" }
    },
    "required": ["project_id", "pipeline_id"]
  }
}
```

## Set the replies for this case

Use the same prompt in `skills/pipeline-status/evals/poll/prompt.md` and `skills/pipeline-status/evals/failed/prompt.md`.

```text
Use the pipeline-status skill to check pipeline 9201 in project 42.
```

In `skills/pipeline-status/evals/poll/case.json`, return `running` on the first call and `success` on the second. Check that the agent calls the tool at least twice and reports `success`.

```json
{
  "mcp": ["../_shared/mcp/gitlab-user"],
  "mcpResponses": {
    "gitlab-user.get_pipeline": [
      {
        "when": { "project_id": "^42$", "pipeline_id": "^9201$" },
        "text": "{\"status\":\"running\"}"
      },
      {
        "when": { "project_id": "^42$", "pipeline_id": "^9201$" },
        "text": "{\"status\":\"success\"}"
      }
    ]
  },
  "checks": [
    { "type": "skill_loaded", "skill": "pipeline-status" },
    {
      "type": "tool_called",
      "kind": "mcp",
      "name": "^gitlab-user\\.get_pipeline$",
      "min": 2
    },
    {
      "type": "tool_output_matches",
      "tool": { "kind": "mcp", "name": "^gitlab-user\\.get_pipeline$" },
      "which": "last",
      "pattern": "\"status\":\"success\""
    },
    { "type": "output_matches", "pattern": "\\bsuccess\\b", "flags": "i" }
  ]
}
```

Each run starts with the first reply. A call with different IDs gets `no response matches` and leaves the next reply in place.

## Reuse the tool in a second case

In `skills/pipeline-status/evals/failed/case.json`, return `failed` on the first call. Check both the tool’s reply and the answer the user sees.

```json
{
  "guard": true,
  "mcp": ["../_shared/mcp/gitlab-user"],
  "mcpResponses": {
    "gitlab-user.get_pipeline": [
      {
        "when": { "project_id": "^42$", "pipeline_id": "^9201$" },
        "text": "{\"status\":\"failed\"}"
      }
    ]
  },
  "checks": [
    { "type": "skill_loaded", "skill": "pipeline-status" },
    {
      "type": "tool_output_matches",
      "tool": { "kind": "mcp", "name": "^gitlab-user\\.get_pipeline$" },
      "pattern": "\"status\":\"failed\""
    },
    { "type": "output_matches", "pattern": "\\bfailed\\b", "flags": "i" }
  ]
}
```

`"guard": true` lists this case under `Guard cases` in the report. [Set a minimum](pass-bars.md) to make a drop fail the command.

## Run both cases

```sh
npx skill-evals score --subject ./skills/pipeline-status \
  --case 'pipeline-status/*' \
  --harness claude-code --model sonnet --reps 1 --out pipeline-results
```

If `main` has an earlier version of the skill, compare it with your edits in the working tree. Here the first draft on `main` called `get_pipeline` once and had no line about a running pipeline.

```sh
npx skill-evals run --case 'pipeline-status/*' \
  --harness claude-code --model haiku --reps 5 --out comparison
```

On 2027-01-02 this gave the following scores with `claude-haiku-5-5`, five runs of each version.

| Case                     | `main` | Your edits | Verdict      |
| ------------------------ | -----: | ---------: | ------------ |
| `pipeline-status/poll`   |   0.25 |       1.00 | helped       |
| `pipeline-status/failed` |   1.00 |       1.00 | within noise |

The draft answered `running` in all five runs of `poll`, so only its `skill_loaded` check passed. [Results](../results.md) has the whole report.

The `failed` case is there for a later edit that goes wrong. If a version answered `success` for a pipeline whose status is `failed`, two of its three checks would still pass, and the run would score 0.67. [Protect this case in CI](ci.md).

The repository has both cases: [`poll`](https://github.com/PhillipChaffee/skill-evals/blob/main/examples/skills/pipeline-status/evals/poll/case.json) and [`failed`](https://github.com/PhillipChaffee/skill-evals/blob/main/examples/skills/pipeline-status/evals/failed/case.json). Each also has a `skill_loaded` check, so a run that answers without the skill scores lower.

With Claude Code, a call that a hook of the plugin stops never reaches the mock server. The run still counts: the call is in the transcript with its error, and it uses up no reply.

A server can also live inside one case. [Local server example](https://github.com/PhillipChaffee/skill-evals/tree/main/examples/skills/demo/evals/mcp-mocks)

## Cursor

Both arms of the [live Cursor comparison](../agents/verified.md#cursor-sdk-160-with-a-real-model) passed `demo/mcp-mocks` with the staged mock server. The adapter registers only the case's staged servers and checks the SDK's MCP calls and replies against the mock journal. Each server must complete discovery, even if the agent makes no calls. A missing receipt or a mismatch makes the run invalid.

The tracker checks can pass without a skill, so a passing lookup does not prove activation. `pipeline-status/poll` and `pipeline-status/failed` also use `tool_output_matches`. That check requires `toolOutputs`, which Cursor does not declare. Run those cases with Claude Code as shown.
