# Meshy REST API reference (3D generation) — compiled from Meshy's official GitHub repos

Compiled 2026-12-02. docs.meshy.ai was NOT reachable, so nothing here was read from the docs
site and nothing was probed against the live API. Every name and enum value below is copied
from source files in Meshy's own repositories; each section cites the file it came from.
Items that could not be confirmed are collected in the last section.

## 0. Sources, freshness, and how to read the citations

| Tag | Repository | Last commit (`git log -1 --format=%cd`) | Role |
|---|---|---|---|
| **CLI** | `meshy-dev/meshy-cli` (v0.8.9) | Mon Nov 30 2026 (`d1622b2`) | Most recent. Builds raw request bodies; `docs/decisions.md` records behaviour checked against the API server ("meshyd") |
| **MCP** | `meshy-dev/meshy-mcp-server` (v0.6.13 + unreleased) | Wed Nov 25 2026 (`1d52b78`) | Zod schemas with every parameter, enums, credit table, error handling |
| **AGENT** | `meshy-dev/meshy-3d-agent` (0.9.8) | Wed Nov 18 2026 (`7f8e331`) | Extra repo (linked from CLI docs). Skills built on the CLI; plan/402 notes, retention |
| **HIST** | `meshy-3d-agent` commit `b9db44b`, file `reference/source.md` | 2026-08-08 (file deleted 2026-09-23) | HISTORICAL direct REST reference ("sourced from the public docs ... Verified 2026-08-08"). Only source for the per-plan rate-limit table, error-code list, webhooks. Model names in it are outdated (Meshy 6 era) |
| **GAP** | `meshy-dev/game-asset-pipeline` (README only) | Thu May 21 2026 (`75dcf12`) | Oldest. Marketing-style README with curl examples; uses parameters the newer repos dropped |

Rule used when they disagree: CLI > MCP > AGENT > HIST > GAP (newest wins), and the
disagreement is stated inline as **DISAGREE**.

Local clones (untrusted, read-only):
`/tmp/claude-0/-home-user-uljo/ed6d5cf2-e851-5f0e-9d9d-4976cc3e4c02/scratchpad/meshy-src/`

Important distinction used throughout: the CLI and the MCP server each add their OWN defaults
on top of the API (for example the CLI sends `enable_pbr: true` and `target_formats: ["glb"]`
unless told otherwise). "API default" below means what the server does when the field is
omitted; "CLI sends" / "MCP sends" means a client-side choice.

---

## 1. Base URL and authentication

- Base URL: `https://api.meshy.ai` (China site: `https://api.meshy.cn`, same account).
  v1 family: `https://api.meshy.ai/openapi/v1`, v2 family: `https://api.meshy.ai/openapi/v2`.
  Text to 3D is the only endpoint the official clients call on v2; everything else they use is v1.
  Source: `meshy-cli/src/internal/config.ts` (REGIONS), `meshy-cli/docs/usage.md` (env table),
  `meshy-mcp-server/src/constants.ts` (`API_BASE_URL`).
- Auth header: `Authorization: Bearer msy_YOUR_API_KEY` (keys start with `msy_`).
  Source: `meshy-mcp-server/src/services/meshy-client.ts`, `meshy-cli/src/client/transport.ts`,
  `meshy-mcp-server/README.md`.
- Other headers the official clients send: `Content-Type: application/json` on POST,
  `Accept: application/json` (`Accept: text/event-stream` on the stream route), and a
  `User-Agent`. The CLI reads the response header `x-request-id`.
  Source: `meshy-cli/src/client/transport.ts`, `meshy-mcp-server/src/services/meshy-client.ts`.
- Keys are created at `https://www.meshy.ai/developers/keys` and "requires Pro plan or above"
  (`meshy-mcp-server/README.md`). HIST names the older page `https://www.meshy.ai/settings/api`.
- Signed asset URLs (`https://assets.meshy.ai/...?Expires=...`) are downloaded WITHOUT the
  Authorization header ("Asset hosts never receive the API credential",
  `meshy-cli/docs/usage.md`).
- CORS: "The API blocks CORS requests. Use a server-side proxy." (HIST only).
- Create response for every task endpoint: `{"result": "<task_id>"}`
  (`meshy-mcp-server/src/types.ts` `CreateTaskApiResponse`, `meshy-cli/src/client/types.ts`
  `TaskCreateResponseSchema`).

---

## 2. Text to 3D — `POST /openapi/v2/text-to-3d`

Two stages on the same path, selected by `mode`: `"preview"` makes untextured geometry,
`"refine"` textures a SUCCEEDED preview. Task `type` values reported by the API:
`"text-to-3d-preview"`, `"text-to-3d-refine"`.
Sources: `meshy-mcp-server/src/tools/generation.ts`, `meshy-mcp-server/src/schemas/generation.ts`,
`meshy-mcp-server/src/types.ts` (`TextTo3DApiRequest`, `TextTo3DRefineApiRequest`),
`meshy-cli/src/cmd/text-to-3d.ts`, `meshy-cli/src/client/resource-registry.ts`.

"refine only works on a text-to-3d preview (it consumes that task's latents). Uploaded models,
image-to-3d output and remeshed meshes are textured with retexture instead."
(`meshy-cli/skills/meshy-cli/SKILL.md`)

### 2.1 `ai_model` values

| Value | Preview | Refine | Notes |
|---|---|---|---|
| `"latest"` | yes (API default) | yes | = Meshy 7.1 on text/image/multi-image. On retexture `latest` = Meshy 7 |
| `"meshy-7.1"` | yes | yes | best standard model |
| `"meshy-6"` | yes | yes | |
| `"meshy-6-lite"` | yes | yes (2K textures only) | fast, cheap; remeshes to 30,000 faces by default |
| `"meshy-7"` | yes, "deprecated" | in MCP refine enum | "Legacy id still accepted ... (deprecated, billed like `meshy-7.1`)" |
| `"meshy-t2.5"` | yes, only with `model_type: "smart-topology"` | NOT accepted as override | Smart Topology, newest; 100–30,000 faces, API default 15,000 |
| `"meshy-t2"` | yes, only with `model_type: "smart-topology"` | NOT accepted as override | Smart Topology; 100–15,000 faces, API default 4,000 |
| `"meshy-n1"` | NO | NO (per MCP) | retexture `ai_model`, and `texture_model` on image / multi-image only |
| `"meshy-5"` | retired 2026-10-10 | retired | "use `meshy-6-lite`" |
| `"meshy-t1"`, `model_type: "lowpoly"` | retired 2026-10-30 | — | "use smart-topology with meshy-t2.5" |
| `"meshy-4"` | retired (returns 400) | — | HIST |

Sources: `meshy-mcp-server/src/constants.ts` (enum `AIModel`, `SmartTopologyModel`, comments),
`meshy-mcp-server/src/schemas/generation.ts` (`STANDARD_AI_MODELS`, `TextTo3DInputSchema`,
`TextTo3DRefineInputSchema`), `meshy-mcp-server/README.md` ("Models & Credits"),
`meshy-mcp-server/CHANGELOG.md` (0.6.2, 0.6.7, 0.6.8), `meshy-mcp-server/tests/generation.test.mjs`
("retexture-only meshy-n1 is rejected by every generation schema"; "T2.5 ... is not a refine override").

Refine and the model: "Refine inherits its model from the preview, and the text-to-3d task GET
does not return `ai_model`" (`meshy-cli/docs/decisions.md` D-067). Recommended by both clients:
OMIT `ai_model` on refine. A refine of a Smart Topology preview works like any other
(`meshy-cli/docs/decisions.md` D-078).

### 2.2 Preview parameters (`mode: "preview"`)

| Parameter | Exists? | Type | Default (API) | Allowed / limits | Source |
|---|---|---|---|---|---|
| `mode` | yes, required | string | — | `"preview"` | MCP tools/generation.ts |
| `prompt` | yes, required | string | — | max **800** characters (MCP also enforces min 2 locally). **DISAGREE**: HIST (Aug 2026) says 600; MCP CHANGELOG 0.6.0 "Prompt limits raised to the API's 800 characters" | MCP schemas/generation.ts; CLI cmd/text-to-3d.ts |
| `ai_model` | yes | string | `"latest"` (= Meshy 7.1); with `model_type: "smart-topology"` the API picks `meshy-t2` when omitted (both clients send `meshy-t2.5` instead) | see 2.1 | MCP; CLI decisions D-078/D-079 |
| `model_type` | yes | string | `"standard"` | `"standard"`, `"smart-topology"` (`"lowpoly"` retired) | MCP constants.ts `ModelType` |
| `geometry_resolution` | yes | string | `"standard"` | `"standard"`, `"2k"`, `"4k"` — "Ultra geometry pass" at 2048³ / 4096³; `meshy-7.1`/`latest` with `model_type` standard only; +5 credits for 2k/4k | MCP schemas; CLI cmd/text-to-3d.ts |
| `topology` | yes | string | `"triangle"` | `"quad"`, `"triangle"`. Smart Topology is triangle-only | MCP constants.ts `Topology` |
| `target_polycount` | yes | integer | standard: 30,000 (HIST); t2: 4,000; t2.5: 15,000 | Standard: 100–300,000 and "needs should_remesh true". Smart Topology: `meshy-t2` 100–15,000, `meshy-t2.5` 100–30,000 (generated natively at that count) | MCP schemas; MCP utils/generation-options.ts |
| `should_remesh` | yes | boolean | `false` on `latest`, `meshy-6`, `meshy-7`, `meshy-7.1`, `meshy-t2`, `meshy-t2.5`; `true` on `meshy-6-lite` | ignored / not sent with smart-topology | MCP schemas; CLI internal/texturing.ts `REMESH_OFF_BY_DEFAULT` |
| `decimation_mode` | yes | integer | — | 1 (ultra) – 4 (low); "overrides target_polycount"; not with smart-topology | MCP schemas |
| `pose_mode` | yes | string | omitted = model decides (HIST: `""`) | `"a-pose"`, `"t-pose"` | MCP constants.ts `PoseMode`; CLI |
| `symmetry_mode` | exists but **DEPRECATED, no effect** ("API change 2026-05-11") | string | — | `"off"`, `"auto"`, `"on"` | MCP constants.ts `SymmetryMode` |
| `moderation` | yes | boolean | `false` | MCP always sends `moderation: false` on preview; CLI removed its flag; HIST: "Screen input for harmful content. Default `false`." | MCP tools/generation.ts; MCP types.ts |
| `target_formats` | yes | string[] | all but 3mf ("3mf must be explicitly included") | `"glb"`, `"obj"`, `"fbx"`, `"stl"`, `"usdz"`, `"3mf"`. "Fewer formats finish faster." CLI sends `["glb"]` | MCP schemas; CLI |
| `auto_size` | yes | boolean | `false` | "AI-estimate the real-world height and resize to it" | MCP schemas |
| `origin_at` | yes | string | "default bottom with auto_size" | `"bottom"`, `"center"` | MCP schemas |
| `alpha_thumbnail` | yes | boolean | `false` | adds `alpha_thumbnail_url` to the task | MCP schemas |
| `ultra_mode` | exists, **DEPRECATED** | boolean | — | "use geometry_resolution '2k'" | MCP schemas |
| `negative_prompt` | **NOT in CLI/MCP/HIST**. Only in GAP README (May 2026) curl example | — | — | treat as unsupported/ignored until probed | GAP README.md |
| `art_style` | **NOT in CLI/MCP**. GAP README uses `"realistic"` / `"cartoon"`; HIST/AGENT: "`art_style` — ignored by Meshy-6" (deprecated) | — | — | do not send | GAP README.md; AGENT CHANGELOG 0.4.0 |
| `is_a_t_pose` | **NOT in CLI/MCP**. HIST/AGENT: "superseded by `pose_mode`" | — | — | do not send | AGENT CHANGELOG 0.4.0 |
| `enable_pbr`, `texture_prompt`, `texture_image_url`, `texture_resolution`, `hd_texture`, `remove_lighting`, `preview_task_id` | **not preview parameters** (refine only) — "the preview stage produces no texture" | | | | MCP CHANGELOG 0.5.0 |
| `multi_view_thumbnails`, `save_pre_remeshed_model`, `image_enhancement`, `should_texture`, `texture_model` | not on text-to-3d (image / multi-image only) | | | | MCP schemas |

Smart Topology rules (preview): requires `ai_model` `meshy-t2` or `meshy-t2.5` AND
`model_type: "smart-topology"` (either one without the other is refused); `topology: "quad"`
refused ("for quads, run remesh with topology quad on the finished model");
`geometry_resolution` 2k/4k refused; remesh/decimation ignored.
Source: `meshy-mcp-server/src/utils/generation-options.ts`, `meshy-cli/src/internal/smart-topology.ts`.

Body the MCP server actually posts for a default preview
(`meshy-mcp-server/src/tools/generation.ts`):
`{"mode":"preview","prompt":"...","ai_model":"latest","model_type":"standard","moderation":false}`.
Body the CLI posts (`meshy-cli/src/cmd/make.ts`): `{"mode":"preview","prompt":"...","target_formats":["glb"]}`.

### 2.3 Refine parameters (`mode: "refine"`)

| Parameter | Exists? | Type | Default (API) | Allowed / limits | Source |
|---|---|---|---|---|---|
| `mode` | yes, required | string | — | `"refine"` | MCP |
| `preview_task_id` | yes, required | string | — | "The SUCCEEDED preview task to texture" (text-to-3d preview only) | MCP schemas; CLI |
| `enable_pbr` | yes | boolean | `false` (MCP default false; HIST "Default `false`"). **CLI sends `true`** | "Also make metallic/roughness/normal maps"; "plus an emission map on meshy-6 below 8k" | MCP schemas; CLI cmd/text-to-3d.ts |
| `texture_prompt` | yes | string | — | max 800 characters. Not together with `texture_image_url` | MCP schemas |
| `texture_image_url` | yes | string | — | image URL; HIST: "Image URL or data URI to guide texturing". CLI declares it an image media field for text-to-3d and inlines a local file as `data:<mime>;base64,...`, so **data URI is what the official CLI sends**. Accepted image formats for THIS field are not stated (see section 10) | MCP schemas; CLI client/resource-registry.ts; CLI internal/file-input.ts |
| `ai_model` | yes, optional override | string | inherits the preview's model | MCP enum: `"meshy-6-lite"`, `"meshy-6"`, `"meshy-7"`, `"meshy-7.1"`, `"latest"`; "Omit (recommended) ... not meshy-t2/t2.5". CLI refuses `--ai-model` on refine | MCP schemas; CLI |
| `texture_resolution` | yes | string | `"2k"` | `"2k"`, `"4k"`, `"8k"`. 8k = +5 credits (15 instead of 10); "PBR maps stay 4K, no emission map" at 8k. 4k/8k need a `meshy-6`, `meshy-7.1`, `latest` or Smart Topology preview; "a meshy-6-lite preview refuses them" (400) | MCP schemas; MCP constants.ts `TextureResolution`; CLI; AGENT pipelines.md |
| `hd_texture` | exists, **DEPRECATED** | boolean | — | "`hd_texture: true` is exactly `texture_resolution: \"4k\"`"; when both set, `texture_resolution` wins | MCP constants.ts; HIST |
| `remove_lighting` | yes | boolean | on for meshy-6/7 previews (CLI: "default: the server's — on for meshy-6/7") | "Remove highlights/shadows from the base color". A meshy-6-lite preview REFUSES the flag (400). **DISAGREE** on scope: MCP says "(meshy-6 only)" and forwards it only when `ai_model` is omitted or `"meshy-6"`; CLI `make` sends `remove_lighting: true` after a `latest` preview | MCP schemas + tools/generation.ts; CLI decisions D-067; CLI cmd/make.ts |
| `target_formats` | yes | string[] | all but 3mf | same enum as preview | MCP schemas |
| `alpha_thumbnail` | yes | boolean | `false` | | MCP schemas |
| `auto_size` | yes | boolean | `false` | | MCP schemas |
| `origin_at` | yes | string | bottom with auto_size | `"bottom"`, `"center"` | MCP schemas |
| `moderation` | HIST lists it on refine (default false); MCP does not send it on refine | boolean | `false` | | HIST |
| `prompt`, `negative_prompt`, `art_style`, `model_type`, `topology`, `target_polycount`, `should_remesh`, `geometry_resolution`, `pose_mode`, `symmetry_mode` | not refine parameters (geometry is inherited; CLI refuses preview-only flags on refine) | | | | CLI cmd/text-to-3d.ts |

`texture_prompt` + `texture_image_url` together: "The API textures from only one of the two and
drops the other without a word (on these endpoints it keeps `texture_prompt`), and API v2
returns 400 for the pair." (`meshy-mcp-server/CHANGELOG.md` 0.6.11). Send only one.

Bodies the official clients post for refine:
- CLI standalone (`meshy-cli/tests/api-alignment-fixes.test.ts`):
  `{"mode":"refine","preview_task_id":"p1","enable_pbr":true,"target_formats":["glb"]}`
- CLI `make` (`meshy-cli/src/cmd/make.ts`): adds `"texture_resolution":"4k","remove_lighting":true`.
- MCP example (`meshy-mcp-server/src/tools/generation.ts`):
  `{ preview_task_id: "abc-123", texture_prompt: "rusty metal", enable_pbr: true }` (+ `mode: "refine"`).

Typical duration: "Typically 2–3 minutes" per stage (MCP). GAP says preview "~30 seconds",
refine "~2 minutes" (older).

### 2.4 Existence checklist (one line per name asked about)

"Current" = present in CLI (2026-11-30) and/or MCP (2026-11-25).

| Name | In current sources? | Mode |
|---|---|---|
| `prompt` | YES | preview (required, max 800) |
| `negative_prompt` | NO — GAP README (May 2026) only | (preview, in GAP's example) |
| `art_style` | NO — GAP only; HIST/AGENT: deprecated, "ignored by Meshy-6" | (preview, in GAP's example) |
| `ai_model` | YES | preview; refine (optional override, recommended to omit) |
| `model_type` | YES: `"standard"`, `"smart-topology"` | preview only |
| `topology` | YES: `"quad"`, `"triangle"` | preview only |
| `target_polycount` | YES | preview only |
| `should_remesh` | YES | preview only |
| `geometry_resolution` | YES: `"standard"`, `"2k"`, `"4k"` | preview only (meshy-7.1 / latest, standard) |
| `symmetry_mode` | YES but deprecated, no effect: `"off"`, `"auto"`, `"on"` | preview |
| `pose_mode` | YES: `"a-pose"`, `"t-pose"` | preview only |
| `is_a_t_pose` | NO — HIST/AGENT: superseded by `pose_mode` | — |
| `moderation` | YES (MCP sends `false`) | preview (HIST: also refine) |
| `target_formats` | YES: `"glb"`, `"obj"`, `"fbx"`, `"stl"`, `"usdz"`, `"3mf"` | preview and refine |
| `origin_at` | YES: `"bottom"`, `"center"` | preview and refine |
| `auto_size` | YES (boolean) | preview and refine |
| `enable_pbr` | YES (boolean, API default false) | refine only |
| `texture_prompt` | YES (max 800) | refine only |
| `texture_image_url` | YES; URL or data URI (HIST; CLI inlines local files as data URIs); formats not stated for this field | refine only |
| `preview_task_id` | YES (required) | refine only |
| `hd_texture` | YES but deprecated (= `texture_resolution: "4k"`) | refine only |
| `texture_resolution` | YES: `"2k"` (default), `"4k"`, `"8k"` | refine only |
| `remove_lighting` | YES (boolean) | refine only |
| Smart Topology | YES: `model_type: "smart-topology"` + `ai_model` `"meshy-t2.5"` / `"meshy-t2"` + `target_polycount` | preview only |
| Low-poly (`model_type: "lowpoly"`, `meshy-t1`) | RETIRED 2026-10-30 | — |
| Also present, not asked: `decimation_mode`, `alpha_thumbnail`, `ultra_mode` (deprecated) | YES | preview (`alpha_thumbnail` also refine) |

---

## 3. Tasks: retrieve, list, delete, stream

Source for the route shapes: `meshy-cli/src/client/endpoints/base.ts`:

```
POST   /<resource>               -> { result: <task_id> }
GET    /<resource>/:id           -> Task
GET    /<resource>               -> Task[]
DELETE /<resource>/:id           -> 200
GET    /<resource>/:id/stream    -> text/event-stream
```

For Text to 3D: `GET /openapi/v2/text-to-3d/:id`, `GET /openapi/v2/text-to-3d`,
`DELETE /openapi/v2/text-to-3d/:id`, `GET /openapi/v2/text-to-3d/:id/stream`.
Other resources are under v1: `/openapi/v1/image-to-3d`, `/openapi/v1/multi-image-to-3d`,
`/openapi/v1/remesh`, `/openapi/v1/retexture`, `/openapi/v1/convert`, `/openapi/v1/resize`,
`/openapi/v1/uv-unwrap`, `/openapi/v1/rigging`, `/openapi/v1/animations`
(`meshy-mcp-server/src/utils/endpoints.ts`, `meshy-cli/src/client/resource-registry.ts`).

Route scoping caveat: "Several GET routes are not scoped to their task type: text-to-3d,
image-to-3d, multi-image-to-3d, retexture and print/repair return any of the caller's tasks,
shaped for that route" — always GET a task from the route that created it
(`meshy-mcp-server/src/utils/endpoints.ts`).

### 3.1 Status enum

`PENDING`, `IN_PROGRESS`, `SUCCEEDED`, `FAILED`, `CANCELED`. Terminal: `SUCCEEDED`, `FAILED`,
`CANCELED`. Lifecycle `PENDING -> IN_PROGRESS -> SUCCEEDED | FAILED | CANCELED`.
Source: `meshy-mcp-server/src/constants.ts` (`TaskStatus`), `meshy-cli/src/client/types.ts`
(`TERMINAL_STATUSES`), HIST.

### 3.2 Task object fields

Union of `meshy-mcp-server/src/types.ts` (`Task`), `meshy-cli/src/client/types.ts`
(`TaskSchema`), `meshy-cli/src/internal/task-view.ts`, HIST example. Fields are top-level
("NOT nested under `result`").

| Field | Type | Notes |
|---|---|---|
| `id` | string | |
| `type` | string | `"text-to-3d-preview"`, `"text-to-3d-refine"`, `"image-to-3d"`, `"multi-image-to-3d"`, `"remesh"`, `"retexture"`, `"rig"`, `"animate"`, ... |
| `name` | string, optional | |
| `status` | enum above | |
| `progress` | number 0–100 | 95+ = "finalization (this is normal and can take 30-120s)" |
| `preceding_tasks` | number | queue position |
| `created_at`, `started_at`, `finished_at` | number, Unix epoch **milliseconds** | "The v2 endpoints report 0 for a timestamp that has not happened yet" |
| `expires_at` | number, ms epoch | "When the result assets expire (ms since epoch; 0 until finished)" |
| `model_urls` | object | keys seen in sources: `glb`, `fbx`, `usdz`, `obj`, `mtl`, `blend`, `stl`, `3mf`, `pre_remeshed_glb`. Only generated formats are present; check the key before downloading |
| `thumbnail_url` | string | PNG render |
| `thumbnail_urls` | object | with `multi_view_thumbnails` (image / multi-image only): front / right / back / left, 512x512 PNG (HIST) |
| `alpha_thumbnail_url` | string | with `alpha_thumbnail: true` |
| `texture_urls` | **array of objects** on text-to-3d: `[{ "base_color", "metallic", "normal", "roughness" }]`; MCP types add optional `ao`. MCP notes it "can be an array of objects (text-to-3d) or a single object (image-to-3d/remesh)" — handle both | texture file names in HIST example: `texture_0.png`, `texture_0_metallic.png`, ... An emission map exists on meshy-6 below 8k; its key name is not stated |
| `video_url` | string, optional | in MCP `Task` type only |
| `consumed_credits` | number | "Credits consumed by this task (present on most GET responses; 0 for FAILED tasks)" |
| `prompt`, `texture_prompt`, `texture_image_url`, `ai_model` | string, optional | CLI schema lists them as optional; D-067 says the text-to-3d GET does NOT return `ai_model` |
| `face_count`, `vertex_count`, `aabb` | optional | in MCP `Task` type, but CLI: "The public task response has no `face_count`" (D-083) — do not rely on them |
| `phase` | string, optional | MCP `TaskPhase`: `draft`, `generate`, `texture`, `stylize`, `animate`; often absent |
| `task_error` | object or null | `{ "type", "code", "message", "doc_url" }` — `type`: `invalid_input` \| `timeout` \| `service_unavailable` \| `server_error`; `code` e.g. `image_too_complex`; `code`/`doc_url` may be `null`. HIST example of a healthy task: `"task_error": {"message": ""}` |

Failure semantics: `invalid_input` = fix the input; `timeout` / `service_unavailable` /
`server_error` = "refunded; create it again". "Credits for a failed task are refunded."
(`meshy-mcp-server/src/schemas/output.ts`, `meshy-mcp-server/src/tools/tasks.ts`).

### 3.3 Polling guidance

- Poll interval = the response's `Retry-After` header (delta-seconds) when present ("The API
  sends it on task reads and on 429"); otherwise back off. CLI: 3 s base, x1.5, cap 20 s.
  MCP: 5 s -> 30 s (x1.5), 15 s once progress >= 95.
- A failed status request (timeout, 429, 5xx, dropped connection) "does not mean the task
  failed — try again at the next poll". 401 / 404 / malformed task end the wait.
- "Meshy advises waiting at least 60 minutes from the task's creation before giving up; most
  tasks finish in a few minutes."
Sources: `meshy-cli/docs/decisions.md` D-068, `meshy-cli/src/internal/poll.ts`,
`meshy-mcp-server/src/constants.ts`, `meshy-mcp-server/src/services/meshy-client.ts`.

### 3.4 List

`GET /openapi/v2/text-to-3d?page_num=1&page_size=10&sort_by=-created_at` -> JSON array of tasks.
`sort_by`: `+created_at` | `-created_at`. "The list endpoints take only page_num / page_size /
sort_by" (status filters are ignored server-side). **DISAGREE** on max page size: HIST says
"page_size (default 10, max 50)"; MCP requests `page_size` up to 100.
"Tasks created through the API do not appear in the Meshy web app."
Sources: `meshy-cli/src/client/endpoints/base.ts`, `meshy-mcp-server/src/services/meshy-client.ts`
(`listAcrossTypes`), `meshy-mcp-server/src/tools/tasks.ts`.

### 3.5 Delete

`DELETE /openapi/v2/text-to-3d/:id` — "accepts a task of any resource except Creative Lab".
- `PENDING` -> deleted, credits refunded.
- `IN_PROGRESS` -> refused with **409**; "cannot be stopped and its credits are spent".
- `SUCCEEDED` / `FAILED` / `CANCELED` -> PERMANENTLY deleted with its files, no refund.
Sources: `meshy-cli/docs/decisions.md` D-069, D-071; `meshy-cli/docs/usage.md`;
`meshy-mcp-server/src/tools/tasks.ts` (`meshy_cancel_task` description).

### 3.6 SSE stream

`GET /openapi/v2/text-to-3d/:id/stream` with `Accept: text/event-stream` (same suffix on every
task route). "Meshy's stream emits `event: message` with the full task JSON (also as the ~10 s
keep-alive) and `event: error` with `{message, status_code}` — which can arrive after an HTTP
200". Stop on a terminal status. No reconnect logic in the official CLI.
Sources: `meshy-cli/src/internal/stream.ts`, `meshy-cli/tests/fixtures/task-error.synthetic.sse`,
`meshy-cli/src/client/transport.ts`.

Webhooks (HIST only): configured in the API settings page, max 5 active per account, HTTPS
only, payload = full task object.

---

## 4. Image to 3D and Multi-Image to 3D

Sources: `meshy-mcp-server/src/schemas/generation.ts` (`ImageTo3DInputSchema`,
`MultiImageTo3DInputSchema`), `meshy-mcp-server/src/tools/generation.ts`,
`meshy-mcp-server/src/utils/generation-options.ts`, `meshy-cli/src/cmd/image-to-3d.ts`,
`meshy-cli/src/cmd/multi-image-to-3d.ts`, `meshy-cli/src/internal/texturing.ts`.

### 4.1 `POST /openapi/v1/image-to-3d` (textured by default, single task, no refine step)

| Parameter | Type / default | Allowed / notes |
|---|---|---|
| `image_url` | string | public URL or base64 data URI. Formats named: `.jpg`/`.jpeg`/`.png`/`.webp` (MCP file_path; HIST lists jpg/jpeg/png). Exactly one of `image_url` / `input_task_id` |
| `input_task_id` | string | "A SUCCEEDED text-to-image / image-to-image task with exactly one image" |
| `ai_model` | default `"latest"` (Meshy 7.1) | `"latest"`, `"meshy-7.1"`, `"meshy-6"`, `"meshy-6-lite"`, `"meshy-7"` (deprecated); `"meshy-t2"`, `"meshy-t2.5"` with smart-topology |
| `model_type` | default `"standard"` | `"standard"`, `"smart-topology"` |
| `geometry_resolution` | default `"standard"` | `"standard"`, `"2k"`, `"4k"` (meshy-7.1/latest, standard only, +5) |
| `pose_mode` | — | `"a-pose"`, `"t-pose"` |
| `should_texture` | default `true` | `false` = cheaper untextured mesh; texture settings are refused (400) on an untextured run |
| `texture_model` | default = geometry's own (Meshy 7 for 7.1/latest/t2/t2.5; Meshy 6 for meshy-6; Meshy 6 Lite for meshy-6-lite) | `"meshy-7"` (PBR, 2K/4K/8K), `"meshy-n1"` (2K base color from the image; no `texture_prompt`, no `enable_pbr: true`, no 4k/8k, no `remove_lighting: true`, no quad remesh), `"meshy-6-lite"` (2K, no `remove_lighting: true`). "Same price whichever" |
| `enable_pbr` | default `false` | |
| `texture_prompt` | string, max 800 | not with `texture_image_url`; not with `texture_model: "meshy-n1"` |
| `texture_image_url` | string | with meshy-n1: "the front view it textures from" |
| `texture_resolution` | default `"2k"` | `"2k"`, `"4k"`, `"8k"` (8k +5) |
| `hd_texture` | deprecated | = `"4k"` |
| `image_enhancement` | default `true` | honored on meshy-6 / 7.1 / latest; refused on smart-topology and meshy-6-lite |
| `remove_lighting` | boolean | "the API applies it on meshy-6 only"; smart-topology refuses it |
| `topology`, `target_polycount`, `should_remesh`, `decimation_mode`, `symmetry_mode` (deprecated) | as text preview | |
| `save_pre_remeshed_model` | default `false` | keeps the pre-remesh GLB (`model_urls.pre_remeshed_glb`) |
| `target_formats`, `alpha_thumbnail`, `auto_size`, `origin_at` | as text preview | |
| `multi_view_thumbnails` | default `false` | returns `thumbnail_urls` |
| `moderation` | default `false` | MCP always sends `false` |

### 4.2 `POST /openapi/v1/multi-image-to-3d`

Same as image-to-3d with these differences:
- `image_urls`: array of 1–4 URLs / data URIs of the SAME object (front first), instead of `image_url`.
- `ai_model`: `"latest"`, `"meshy-7.1"`, `"meshy-6"`, `"meshy-6-lite"`, `"meshy-7"` — **no Smart Topology, no `model_type`** (the endpoint ignores it).
- `geometry_resolution`: `"standard"` or `"2k"` only ("No 4k here").
- `texture_model`: `"meshy-7"` or `"meshy-n1"` only (the API refuses `meshy-6` / `meshy-6-lite` here).
- `texture_image_urls`: 1–4 views (URLs or data URIs), element 0 = front; needs `ai_model` meshy-7.1/latest or `texture_model` meshy-7/meshy-n1; not with `texture_prompt` / `texture_image_url`; needs `should_texture` true.
- `remove_lighting`: "meshy-6/7.1/latest; API default true".

---

## 5. Remesh and Retexture

### 5.1 Remesh — `POST /openapi/v1/remesh` (5 credits)

Sources: `meshy-mcp-server/src/schemas/postprocessing.ts` (`RemeshInputSchema`),
`meshy-mcp-server/src/tools/postprocessing.ts`, `meshy-cli/src/cmd/remesh.ts`.

| Parameter | Type / default | Notes |
|---|---|---|
| `input_task_id` | string | "A SUCCEEDED text-to-3d (preview or refine), image-to-3d or retexture task". Wins over `model_url` |
| `model_url` | string | public URL of `.glb` / `.gltf` / `.obj` / `.fbx` / `.stl` (max 400 MB since 2026-10-14) or a GLB data URI (max 100 MB). Inline (`data:`) models are accepted as glTF only |
| `target_formats` | string[], default `["glb"]` | `"glb"`, `"fbx"`, `"obj"`, `"usdz"`, `"blend"`, `"stl"`, `"3mf"` |
| `topology` | default `"triangle"` | `"quad"`, `"triangle"` |
| `target_polycount` | integer, default 30,000 | 100–300,000 |
| `decimation_mode` | integer 1–4 | "Adaptive decimation 1 (ultra) – 4 (low); overrides target_polycount" |
| `alpha_thumbnail` | boolean | |
| `resize_height`, `resize_longest_side`, `auto_size`, `origin_at` | **deprecated on remesh** | "use resize" (`POST /openapi/v1/resize`) |
| `convert_format_only` | **deprecated** | "use convert" (`POST /openapi/v1/convert`) |

"textures and position are preserved" (CLI command description).

### 5.2 Retexture — `POST /openapi/v1/retexture` (10 credits; 15 at 8K)

Sources: `meshy-mcp-server/src/schemas/postprocessing.ts` (`RetextureInputSchema`),
`meshy-mcp-server/src/tools/postprocessing.ts`, `meshy-mcp-server/src/types.ts`
(`RetextureApiRequest`), `meshy-cli/src/cmd/retexture.ts`, `meshy-cli/docs/decisions.md` D-090.

| Parameter | Type / default | Notes |
|---|---|---|
| `input_task_id` / `model_url` | one required | as remesh |
| `text_style_prompt` | string, max 800 | exactly ONE of the three style inputs. Not with meshy-n1 |
| `image_style_url` | string | one style reference image. With meshy-n1: read as the front view of the object |
| `multiview_image_urls` | string[1–4] | views of the SAME object, element 0 = front. Requires an EXPLICIT `ai_model` `"meshy-7"` or `"meshy-n1"` ("refused even for ai_model `latest` and for an omitted ai_model") |
| `ai_model` | default `"latest"` (= **Meshy 7** here) | `"latest"`, `"meshy-7"`, `"meshy-6"`, `"meshy-6-lite"` (2K only), `"meshy-n1"`. "No meshy-7.1 here." |
| `enable_original_uv` | boolean | **DISAGREE**: HIST "Default `true`"; MCP 0.6.0 and CLI say API default `false` (fresh unwrap). MCP sends `true` when `input_task_id` is used |
| `enable_pbr` | default `false` | not with meshy-n1 |
| `texture_resolution` | default `"2k"` | `"2k"`, `"4k"`, `"8k"`; 4k/8k not on meshy-6-lite or meshy-n1 |
| `hd_texture` | deprecated | = `"4k"` |
| `remove_lighting` | boolean | "meshy-6 only; API default true there"; meshy-6-lite and meshy-n1 refuse it with any value; meshy-7 ignores it |
| `target_formats` | default all but 3mf | `"glb"`, `"obj"`, `"fbx"`, `"stl"`, `"usdz"`, `"3mf"` |
| `alpha_thumbnail` | boolean | |

API behaviour with several style inputs: views beside a prompt or an image -> 400; a prompt
beside one image -> v1 "clears a prompt ... and textures from the image alone".
Meshy N1 (`"meshy-n1"`): 2K base color only, reference images only, 10 credits; 400 for a text
prompt without image, `enable_pbr: true`, 4k/8k, `hd_texture: true`, `remove_lighting` (any
value). Face limit for N1: "5,000,000 faces at launch, to be raised" (CLI D-090) vs "a model
over 7,999,999 triangles fails" (AGENT pipelines.md) — **DISAGREE**; the limit was announced as
rising, so treat the exact number as unverified.

### 5.3 Related one-credit endpoints (relevant to "origin at bottom")

- `POST /openapi/v1/resize` (1 credit): `input_task_id` | `model_url`; exactly one of
  `resize_height` (meters), `resize_longest_side` (meters), `auto_size` (boolean);
  `origin_at`: `"bottom"` (default) | `"center"`. Source: `meshy-mcp-server/src/schemas/conversion.ts`,
  `meshy-cli/src/cmd/resize.ts`.
- `POST /openapi/v1/convert` (1 credit): `input_task_id` | `model_url`; `target_formats` required
  (`glb`, `fbx`, `obj`, `usdz`, `blend`, `stl`, `3mf`).

---

## 6. Balance — `GET /openapi/v1/balance`

Free. Response: `{ "balance": number, "monthly_credits"?: number, "permanent_credits"?: number,
"monthly_resets_at"?: number | null }` — `monthly_resets_at` is epoch ms of the next monthly
refresh; "normally balance = monthly + permanent"; "For team members it is the team's shared pool".
Sources: `meshy-cli/src/client/types.ts` (`BalanceSchema`), `meshy-cli/src/client/endpoints/balance.ts`,
`meshy-mcp-server/src/tools/balance.ts`, `meshy-mcp-server/src/types.ts` (`BalanceResponse`).

Related: `GET /openapi/v1/usage/tasks` (per-task credits; Studio / Enterprise teams only, others
get 403).

---

## 7. Pricing (credits) exactly as stated in the sources

Primary source: `meshy-mcp-server/src/instructions.ts` (table; "Prices match
https://docs.meshy.ai/en/api/pricing as of 2026-10-12"), `meshy-mcp-server/README.md`
("Models & Credits"), `meshy-mcp-server/src/constants.ts`, `meshy-mcp-server/src/tools/generation.ts`,
`meshy-cli/src/internal/pricing.ts`, `meshy-cli/docs/usage.md`.

| Operation | Credits |
|---|---|
| Text to 3D preview (mesh only), `meshy-7.1` / `latest` / `meshy-6` (and deprecated `meshy-7`) | **20** |
| Text to 3D preview, `meshy-6-lite`, `meshy-t2`, `meshy-t2.5` (Smart Topology) | **5** |
| Ultra geometry (`geometry_resolution` `"2k"` or `"4k"`, meshy-7.1 / latest) | **+5** |
| Text to 3D refine | **10** (**15** with `texture_resolution: "8k"`) |
| Text chain total, standard model | 30 (2K/4K texture), 35 (8K) |
| Text chain total, Smart Topology or meshy-6-lite preview | 15 (2K/4K); 20 at 8K (not possible after meshy-6-lite: 2K only) |
| Image / Multi-Image to 3D, meshy-7.1 / latest / meshy-6: mesh only / +2K-4K texture / +8K | 20 / 30 / 35 |
| Image to 3D, meshy-6-lite | 5 / 15 / 20 (8K only with `texture_model: "meshy-7"`) |
| Image to 3D, meshy-t2 / meshy-t2.5 | 5 / 15 / 20 |
| `texture_model` choice | "never changes the price" |
| Retexture | 10 (15 at 8K); `meshy-n1` 10 (2K only) |
| Remesh | 5 |
| Rig (incl. walking + running) | 5 |
| UV unwrap | 5 |
| Animate | 3 per action |
| Convert / Resize | 1 each |
| Text to motion | 10 (`prime`) / 3 (`swift`) |
| Text/Image to image | nano-banana 3, nano-banana-2 6, nano-banana-2-lite 3, nano-banana-2-1 4, nano-banana-pro 9; GPT Image models 9 (text) / 12 (image) |
| Status, list, balance, usage, download, analyze printability | free |
| FAILED task | refunded; `consumed_credits` returns 0 |
| 4K vs 2K texture | same price ("8K is a premium tier, 2K/4K are flat") |

Credit price in money, credits per plan: **not stated in sources** (only GAP: "Free tier: 200
credits/month", "Pro plan (1,000 credits/month)" — May 2026, unverified).
The real spend is the task's `consumed_credits` field.

---

## 8. Rate limits, queue limits, retention, errors

### 8.1 Rate / concurrency limits

- Current repos (CLI/MCP) do NOT state per-plan limits for `api.meshy.ai`.
- HIST (2026-08-08, deleted since):

  | Tier | Requests/Second | Queue Tasks | Priority |
  |---|---|---|---|
  | Pro | 20 | 10 | Default |
  | Studio | 20 | 20 | Higher |
  | Enterprise | 100 | 50+ | Highest |

  "Exceeding limits returns `429 Too Many Requests`."
- Hosted MCP server (not the REST API): "Each key can make 20 requests per second. Over that,
  the server answers `429` with `Retry-After`" and body `{"error": "rate_limit_exceeded"}`
  (`meshy-mcp-server/README.md`, `meshy-mcp-server/docs/hosted-server.md`).
- GAP: "REST API supporting 50+ concurrent tasks" (marketing wording, matches the Enterprise row).
- Two kinds of 429 (`meshy-mcp-server/src/services/error-handler.ts`):
  - request-rate limiter: carries `Retry-After` and/or a message matching "rate limit exceeded";
    "refused before any handler ran, so nothing was created" — safe to retry a POST.
  - queue full: `message` starts with `NoMorePendingTasks` (or `NoMoreConcurrentTasks` "when the
    credits ran out"); "It carries no Retry-After; only a task finishing frees a slot." Do not
    retry immediately.

### 8.2 Asset retention

"results are kept for 3 days after the task finishes" (non-Enterprise; "Enterprise accounts keep
results indefinitely" / "longer"). The task carries `expires_at`. After that the task answers
404 and cannot be chained by ID. Download promptly.
Sources: `meshy-mcp-server/src/tools/tasks.ts` (`RETENTION_MS`), AGENT `references/delivery.md`, HIST.

### 8.3 HTTP errors

Body shape: JSON `{"message": "<text>"}` (HIST: `{"message": "Invalid model file extension: .3dm"}`);
the CLI reads `message`, falling back to `error`; a 402 body may carry
`"code": "plan_upgrade_required"`.
Sources: `meshy-cli/src/client/errors.ts` (`codeForStatus`, `extractMessage`),
`meshy-mcp-server/src/services/error-handler.ts`, AGENT `references/troubleshooting.md`, HIST.

Cross-reference (NOT from the repos): the sibling file `assets-src/meshy_api_probe.md`, written
separately from live zero-cost 400 probes on 2026-12-02, records the HTTP error body as
`{"type":"invalid_input","code":"parameter_invalid_value","message":"...","doc_url":null}` —
i.e. the same four keys the repos document for `task_error`. The repos only guarantee
`message`; read `message` first and treat `type` / `code` / `doc_url` as optional. That file's
`ai_model` enum for text-to-3d also lists no `meshy-n1`, consistent with section 10.

| Status | Meaning in the sources |
|---|---|
| 400 (and 422) | Invalid request / parameter the model cannot honour (e.g. 4k on a meshy-6-lite preview, `remove_lighting` after meshy-6-lite, `multiview_image_urls` without explicit model). 422 = valid request that cannot be processed (rigging pose estimation) |
| 401 | Key mistyped, revoked or expired. Stop sending requests |
| 402 | "Insufficient funds" — too few credits, OR a Free plan ("creating tasks needs a paid plan"), OR a per-key monthly credit limit, OR a plan-gated model (`plan_upgrade_required`). Do not retry |
| 403 | Permission denied (Usage API on non-Studio/Enterprise; a relief task used as input; HIST: "CORS or permission issue") |
| 404 | Wrong ID / wrong route / task older than retention / Creative Lab task on the shared DELETE |
| 409 | DELETE of an `IN_PROGRESS` task |
| 429 | Rate limit or queue full (see 8.1) |
| 500 / 502 / 503 | Temporarily unavailable. **A POST that timed out or returned 5xx may still have created (and charged) a task — never resend it blindly; list tasks first** |

Client timeouts used by official clients: 60 s for POST, 30 s for GET/DELETE (MCP);
120 s read timeout (CLI). There is NO server-side idempotency key on the REST API
(`meshy-cli/docs/scripting.md`: "This is a local record, not a server-side idempotency key").

---

## 9. Prompt and workflow best practices stated in the sources

- Length: `prompt` and `texture_prompt` max 800 characters (MCP schemas).
- "Include the asset type and use context" — instead of "a sword":
  `"a fantasy longsword, game prop, PBR textures, isolated on white background"` (GAP README).
- "Specify art style to match your game" in the prompt text: `"low poly cartoon style"`,
  `"realistic PBR"`, `"hand-painted texture style"` (GAP README).
- Characters: `"bipedal character, neutral T-pose, game-ready, full body"`; and set
  `pose_mode: "t-pose"` "when the model will be rigged or animated" (GAP README; MCP schemas).
- Environment props: give a scale reference — `"a wooden barrel, human-scale, fantasy tavern prop"` (GAP).
- Modular pieces: `"modular stone wall segment, flat ends, tileable"`; generate discrete objects
  (props, characters, structures), not large terrain (GAP).
- GAP example prompts: `"a worn leather satchel with brass buckles, game prop, low poly style"`,
  `"a wooden treasure chest, worn, semi-open, game prop"`, `"a iron longsword with leather grip, fantasy RPG"`.
- GAP suggests `negative_prompt` ("floating geometry, disconnected parts, blurry textures,
  multiple objects") — but that field is absent from every newer repo; fold such constraints into
  the positive prompt (one object, connected parts) rather than relying on it.
- One subject: reference/concept descriptions should show "one object, whole and unobstructed,
  on a plain background in soft studio light" (AGENT `references/pipelines.md`, about images).
- Pick the model from the project: "A game asset or a face-count budget means smart topology
  (meshy-t2.5 / meshy-t2 with target_polycount), also on meshy_text_to_3d; never a meshy-7.1
  model remeshed down." "Many props for a game scene: meshy-t2"; "Detailed hero asset:
  meshy-7.1" (MCP `src/instructions.ts`, `src/model-guide.ts`).
- "PREFER THE IMAGE ROUTE: for higher quality and more control, generate a design image first
  (text-to-image), ... then image-to-3d ... Use direct text-to-3d for a quick draft or when the
  user explicitly asks for it." Text-to-3d "goes straight from words to geometry: faster, but
  the only way to steer it is to reword the prompt and pay for another model." (MCP tools/generation.ts; AGENT pipelines.md)
- Decide output format before generating: "target_formats is fixed at creation time (3mf only
  when listed)" (MCP instructions). Fewer formats finish faster.
- Texturing: send only one of `texture_prompt` / `texture_image_url`; set `enable_pbr: true`
  if metallic/roughness/normal maps are needed (HIST "Common Mistakes"; MCP CHANGELOG 0.6.11).
- Mobile props 1,000–5,000 triangles; PC/console foreground assets 5,000–50,000 (GAP FAQ).
- Check the result with the free `thumbnail_url` before spending on refine (AGENT delivery.md).

---

## 10. Verdict on the pre-supplied search-engine claims

| Claim | Verdict | Evidence |
|---|---|---|
| `"meshy-7.1"` is what `"latest"` maps to | **CONFIRMED** for text-to-3d, image-to-3d, multi-image. On retexture `latest` = Meshy 7 | MCP README.md, constants.ts; CLI SKILL.md |
| `meshy-7` retires 2026-12-31 for Text to 3D preview | **NOT FOUND**. Sources say only "deprecated ... still accepted ... billed like meshy-7.1"; no date | MCP README.md |
| Mesh-only preview costs 20 credits on meshy-7.1 | **CONFIRMED** | MCP instructions.ts |
| "(30 with 4K textures?)" | **CLARIFIED**: preview is always mesh-only (20). 30 = preview 20 + refine 10 at 2K or 4K; 35 with an 8K refine | MCP README.md |
| Refine and retexture cost 10 at 2K/4K and 15 at 8K | **CONFIRMED** | MCP constants.ts (`TEXTURE_CREDITS` 10, `TEXTURE_8K_CREDITS` 15) |
| Remesh is 5 credits | **CONFIRMED** | MCP instructions.ts |
| Smart Topology preview costs 5 instead of 20 | **CONFIRMED** (`model_type: "smart-topology"` + `meshy-t2` / `meshy-t2.5`) | MCP tools/generation.ts |
| meshy-5 retired, meshy-6-lite replaces it | **CONFIRMED** (retired 2026-10-10) | MCP CHANGELOG 0.6.0 / 0.6.2 |
| Refine accepts `ai_model: "meshy-n1"` (10 credits) | **CONTRADICTED by MCP** (as of 2026-11-25): refine enum excludes it; "The generation tools do not accept `meshy-n1` as `ai_model`". `meshy-n1` at 10 credits is the retexture model / an image-to-3d `texture_model`. Could be newer than the repos — probe before use | MCP schemas/generation.ts, CHANGELOG 0.6.8, tests/generation.test.mjs |
| Preview example includes `ai_model`, `geometry_resolution`, `should_remesh`, `target_polycount`, `pose_mode`, `target_formats` | **CONFIRMED** as preview parameters (the docs example itself was not seen) | MCP `TextTo3DApiRequest` |

---

## 11. Recommended request bodies — stylized game prop, PBR, GLB, origin at bottom

Option A (what the sources recommend for game assets; 5 + 10 = 15 credits):

```json
{
  "mode": "preview",
  "prompt": "<asset type + use context + art style, max 800 chars>",
  "ai_model": "meshy-t2.5",
  "model_type": "smart-topology",
  "target_polycount": 8000,
  "target_formats": ["glb"],
  "origin_at": "bottom"
}
```

Option B (max-detail standard model; 20 + 10 = 30 credits):

```json
{
  "mode": "preview",
  "prompt": "<...>",
  "ai_model": "meshy-7.1",
  "model_type": "standard",
  "should_remesh": true,
  "topology": "triangle",
  "target_polycount": 30000,
  "target_formats": ["glb"],
  "origin_at": "bottom"
}
```

Refine for either (10 credits; 15 if `"8k"`):

```json
{
  "mode": "refine",
  "preview_task_id": "<SUCCEEDED preview id>",
  "enable_pbr": true,
  "texture_prompt": "<optional, max 800 chars; omit if using texture_image_url>",
  "texture_resolution": "2k",
  "target_formats": ["glb"],
  "origin_at": "bottom"
}
```

Notes: do not send `ai_model` on refine (inherits the preview). Do not send `remove_lighting`
(server default is on for meshy-6/7; it is a 400 after a meshy-6-lite preview). `"4k"` costs the
same as `"2k"`. `moderation: false` may be added (MCP always sends it) but is the default.
`origin_at` without `auto_size: true` is UNVERIFIED (see below); the guaranteed route is
`POST /openapi/v1/resize` with `input_task_id`, `resize_height` and `origin_at: "bottom"`
(1 credit), or recentring the GLB locally.

Client rules taken from the official clients: one POST per create, never auto-retry a POST
after a timeout / dropped connection / 5xx; retry a POST only on a rate-limiter 429; poll the
GET at `Retry-After` (else ~3–5 s growing to 20–30 s); allow up to 60 minutes; treat `FAILED`
as refunded; download within 3 days without the Authorization header.

---

## 12. Unverified / not found in sources (probe these against the live API)

1. `negative_prompt` — only in the May 2026 GAP README; absent from CLI, MCP and even HIST.
   Unknown whether the API ignores it or rejects it.
2. `art_style` — only in GAP (`"realistic"`, `"cartoon"`; web UI also "low-poly"); HIST says
   "ignored by Meshy-6". Unknown behaviour on Meshy 7.1 (ignored vs 400).
3. `is_a_t_pose` — not in current sources; HIST says superseded by `pose_mode`.
4. `origin_at` on text-to-3d preview/refine WITHOUT `auto_size: true` — the only wording is
   "default bottom with auto_size". Whether it moves the origin when `auto_size` is false is unknown.
5. Refine with `ai_model: "meshy-n1"` — contradicted by MCP (2026-11-25); may exist in newer docs.
6. `meshy-7` retirement date (2026-12-31 claim) — no date in any repo.
7. Per-plan rate / queue limits for the current API — only the HIST table (Aug 2026) and GAP's
   "50+ concurrent tasks". Free-plan API access: sources say creating tasks needs a paid plan (402).
8. Max `page_size` on list (HIST 50 vs MCP using 100).
9. `texture_image_url` on refine: accepted image formats and max size are not stated for this
   field (elsewhere: jpg/jpeg/png/webp, 20 MB in MCP tools; hosted server "PNG, JPEG or WebP, up
   to 20 MB"). Data URI is supported per HIST and is what the CLI sends.
10. `texture_prompt` + `texture_image_url` together on `/openapi/v2/text-to-3d`: silently keeps
    the prompt, or 400 ("API v2 returns 400 for the pair" is ambiguous about which v2).
11. `remove_lighting` on a refine of a `meshy-7.1` / `latest` preview: accepted-and-applied,
    accepted-and-ignored, or default-on (MCP says meshy-6 only; CLI `make` sends `true` there).
12. API default of `enable_original_uv` on retexture (HIST `true` vs MCP/CLI `false`).
13. `moderation` semantics beyond "Screen input for harmful content. Default false" (HIST only).
14. Whether `topology` / `target_polycount` / `should_remesh` are honoured on a `meshy-7.1`
    preview exactly as documented (MCP forwards them; CLI deliberately removed the flags and says
    "chain remesh afterwards").
15. Default `target_polycount` (30,000) for a standard remesh — HIST value; MCP states it only
    for the Remesh API and for meshy-6-lite's default remesh.
16. Exact keys of `texture_urls` entries beyond `base_color` / `metallic` / `normal` / `roughness`
    (emission map key name, `ao`), and whether `texture_urls` on text-to-3d refine is always an array.
17. Presence of `face_count`, `vertex_count`, `aabb`, `phase`, `video_url`, `ai_model` in the
    text-to-3d GET response (MCP types list them; CLI says `face_count` and `ai_model` are not returned).
18. HTTP status of a successful create (HIST mentions `202 Accepted`; clients accept any 2xx
    carrying `{"result": ...}`).
19. Test-mode key `msy_dummy_api_key_for_test_mode_12345678` ("no credits consumed") — GAP only.
20. Credits per plan and money price of credits — GAP only (Free 200/month, Pro 1,000/month).
21. Generation time ("under 1 minute" / "~30 seconds" in GAP vs "Typically 2–3 minutes" in MCP).
22. Webhooks (HIST only): still available, payload shape, limits.
23. Meshy N1 face limit (5,000,000 vs 7,999,999) — retexture only.
24. Nothing in this file was checked against docs.meshy.ai or the live API on 2026-12-02; the
    newest source is the CLI commit of 2026-11-30.
