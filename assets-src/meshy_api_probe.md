# Live-API facts (probed with deliberately invalid requests — they return 400 and cost nothing). 2026-12-02

POST https://api.meshy.ai/openapi/v2/text-to-3d  — validation messages returned by the server:

- `ai_model must be one of: meshy-4, meshy-5, meshy-6, meshy-6-lite, meshy-7, meshy-7.1, latest, meshy-t1, meshy-t2, meshy-t2.5`
- `pose_mode must be one of: a-pose, t-pose`
- `model_type must be one of: standard, lowpoly, smart-topology`
- `topology must be one of: quad, triangle`
- `origin_at must be one of: bottom, center`   (accepted on the PREVIEW call)
- `target_formats[0] must be one of: glb, obj, fbx, stl, usdz, 3mf`
- `geometry_resolution must be one of: standard, 2k, 4k`
- `should_remesh must be a boolean`
- `prompt is required when mode is preview`
- refine: `enable_pbr must be a boolean`, `hd_texture must be a boolean`, `preview_task_id must be a valid UUID`
- error body shape: `{"type":"invalid_input","code":"parameter_invalid_value","message":"...","doc_url":null}`
- GET /openapi/v2/text-to-3d?page_size=3 -> `[]` (list is a bare JSON array); GET with a bad id -> `{"type":"invalid_input","code":"request_invalid","message":"Invalid ID"}`
- GET https://api.meshy.ai/openapi/v1/balance -> `{"balance":412,"monthly_credits":90,"permanent_credits":322,"monthly_resets_at":...}`

`symmetry_mode` and `art_style` with nonsense values were NOT rejected in the same response (the server reports type errors first, then enum errors; unknown).

## Real create calls (pilot, 2026-12-02 07:31 UTC)

- `POST /openapi/v2/text-to-3d` answers **HTTP 202** with the **whole task object** — the body carries both `"result": "<id>"` and the task fields (`"id"`, `"type"`, `"status"` ...). A client should accept either: `id = body.get("result") or body.get("id")`.
- Measured cost by balance delta: `meshy-7.1` / `standard` preview = **20** credits; `meshy-t2.5` / `smart-topology` preview = **5** credits. The balance drops immediately at creation.
- Accepted together on a preview without complaint: `should_remesh`, `topology:"triangle"`, `target_polycount`, `target_formats:["glb"]`, `origin_at:"bottom"`.
