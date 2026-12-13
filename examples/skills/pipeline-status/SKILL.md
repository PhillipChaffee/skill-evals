---
name: pipeline-status
description: Look up the status of a GitLab pipeline.
---

Call get_pipeline with the project ID and pipeline ID.
If the status is running, call get_pipeline once more.
Reply with only the last status.
