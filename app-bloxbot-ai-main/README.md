# BloxBot

Build Roblox games by describing what you want.

**[Download](https://github.com/paralov/app-bloxbot-ai/releases/latest)** | **[Website](https://bloxbot.ai)**

BloxBot is a free, open-source desktop app that connects AI models to Roblox Studio. It can read your place, write scripts, build UI and change objects while you watch. It uses [Studio's official MCP server](https://create.roblox.com/docs/studio/mcp), so there's no plugin to install.

## Why BloxBot

Roblox Studio can work with AI tools, but getting there usually means setting up a coding agent, config files and API keys. BloxBot does that for you: install it, turn on one setting in Studio, and start building. Free models work out of the box, and because it's open source, you can see exactly what it does in your place.

## Features

- **Any model:** free models, your own API key, or OAuth. You can also use your Claude plan through your own Claude Code login, at your own risk.
- **Explorer:** browse even very large places, edit properties, attributes and tags by hand, and drag any object into your message.
- **Session files:** browse the active chat's workspace, find files changed in that chat, and filter plans, images, code or other files. Common secret files and hidden folders are excluded; likely secret-bearing text is not displayed. Preview common raster images and UTF-8 text, and edit selected Markdown, text, JSON, YAML and TOML files with conflict checks.
- **Instructions:** tell BloxBot what to keep in mind in every chat.
- **Project Memory:** save a per-place style guide, coding conventions and anti-patterns that are included with AI requests.
- **Change timeline:** review successful Studio tool calls in a chat. Rollback is offered only for script edits with verified before-and-after snapshots, checks that the script has not changed since, and keeps snapshots in memory only while BloxBot is running.
- **Task pipeline:** follow multi-step build requests through a live checklist, completion bar, touched assets and advisory safety markers.
- **Game blueprint:** for complex builds, inspect the gameplay loop, map zones and routes, visual constraints, dependencies, target hierarchy paths and acceptance checks. Completed steps wait for matching synced Studio instances; playtest-only criteria stay visibly open.
- **Realism build guides:** on relevant ultra-realistic build prompts, provide focused raycast-vehicle, grounded character IK, and four-map SurfaceAppearance constraints. These guides use Roblox-supported systems, preserve the selected model, and do not invent or upload texture assets; the Explorer marks MeshParts with or without a synced SurfaceAppearance.
- **Unified visual production planning:** substantial game requests can use a planning-only workflow that composes the sectioned scene plan with shared animation, VFX, audio and UI direction. It reports only currently advertised Studio/Blender capabilities, delegates at most one bounded specialist task, preserves the existing Luau workflow, and never claims that a plan was executed.
- **Visual verification and performance:** the workflow guides the agent through live hierarchy/property inspection, playtesting, screenshots and console review when those tools are actually available. A separate read-only Luau probe reports bounded instance, mesh, script-container, physics, material, effect, sound and streaming counts when the live `execute_luau` schema supports it. Quality profiles are section-level heuristics, not Roblox platform limits; triangle counts, draw calls, texture dimensions and active event connections are not inferred.
- **Roblox development guidance:** versioned visual-production instructions are appended automatically to the OpenCode agent prompt, including custom user instructions, without replacing them. Only tools and skills discovered from the current MCP server are considered available.
- **Visual scene planning:** the scene planner routes asset requests against the Studio tools actually advertised. Search results are ranked only when returned by Studio; ranking is not a license or safety verification. Planning does not modify a place, and the verified local asset index starts empty until real files, checksums, provenance and licensing are available.
- **Advanced 3D modeling planning:** `bloxbot_plan_3d_model` evaluates verified local reuse, discovered Roblox mesh/scene/procedural tools, live Blender tools and bounded asset-task workflows, then emits typed component, material/UV, spatial-placement and dependency plans. It reuses the existing Studio broker, Blender bridge, asset decision system, prompt intelligence and reference-image schema reader. The Visual Intelligence panel exposes strategy, reuse, quality, detail, reference-image and bounded-refinement preferences. Spatial math supports transformed bounds, ground/surface alignment, pivots, collision boxes, distance, overlap and attachment checks. `bloxbot_inspect_asset_scripts` applies a bounded heuristic scan to script source supplied by the caller; it does not fetch, execute, modify, or certify scripts. `bloxbot_validate_model_geometry` checks caller-supplied measurements, but these planning and inspection tools do not generate/import assets or independently fetch geometry or perform visual QA; those results remain unverified until observed from live tools.
- **Notifications:** get a ping when a chat finishes or needs you, while you work in Studio.
- **Adaptive AI diagnostics:** inspect CPU, memory, GPUs, disks, network-interface state, and optional local tools from Settings → Adaptive AI. Capacity profiles are heuristics, not benchmark results.
- **Local asset workflows:** optionally start the loopback-only Python Asset Manager from Settings → Adaptive AI. It provides procedural mesh, PBR texture and WAV generation, asset/task history, dependency-aware specialist tasks, persistent world-area blueprints, static Luau checks, local profiling, and optional Blender, ComfyUI, Ollama, TripoSR, Material Maker, Stable Audio Open and Audacity workflows.
- **Generation recovery:** preserve submitted local Asset Manager task requests, dependencies, durable checkpoints and committed asset references in SQLite. After an interrupted local task is detected, BloxBot shows a startup recovery banner and waits for the user to continue; it does not automatically rerun work.
- **Specialist agents:** twelve bounded local task agents are available in the adaptive panel. The existing chat specialists remain analysis-oriented and the Studio agent retains its working permissions and integrations.

## Get started

1. [Download BloxBot](https://github.com/paralov/app-bloxbot-ai/releases/latest) for macOS, Windows or Debian/Ubuntu.
2. Open a place in Roblox Studio.
3. In Studio, open **Assistant** settings (three-dot menu) → **MCP Servers** and turn on **Studio as MCP server**.
4. Open BloxBot and start building. Add your own models any time in Settings → Providers.

On Windows, SmartScreen may warn about a new release. Click "More info", then "Run anyway".

## Contributing

Bug reports and pull requests are welcome. For anything big, [open an issue](https://github.com/paralov/app-bloxbot-ai/issues) first so we can talk it through.

You'll need [Node.js](https://nodejs.org/) 22+ and [pnpm](https://pnpm.io/) 10+.

```sh
pnpm install
pnpm dev
```

Before opening a pull request, run `pnpm test`, `pnpm typecheck` and `pnpm lint`, and add anything users will notice to the [changelog](CHANGELOG.md).

## Built on

[OpenCode](https://opencode.ai) runs the AI, and [Roblox Studio MCP](https://create.roblox.com/docs/studio/mcp) connects it to Studio.

## Adaptive AI and Asset Manager

The Python/FastAPI Asset Manager runs only on `127.0.0.1`, uses a random per-run token kept in Electron's main process, and stores its SQLite database and generated assets in the app's user-data directory. It starts on application launch when a supported local Python environment is available so it can scan recovery records; starting the service does not resume a task. In Settings → Adaptive AI, queue procedural tasks or one of twelve bounded local agent tasks, cancel pending/running work, and review task results and asset metadata. No remote inference provider is configured; the local service rejects unsupported task kinds and never falls back to paid inference. This restriction does not change the separately configured OpenCode chat provider.

Submitted Asset Manager requests, agent assignments, priorities, task dependencies, progress checkpoints and generated-output references are persisted transactionally. A normal service shutdown records active work as interrupted, and startup recovery also marks work left queued or running by an unclean shutdown as interrupted. Checkpoints include integrity hashes; if the newest is invalid, BloxBot uses the latest intact checkpoint. The prominent **CONTINUE GENERATION** action is user-controlled, restores interrupted prerequisites in dependency order, validates the saved request and reuses already committed outputs when their files still pass hash and format validation. Dismissing the banner hides it for the current app session and does not delete recovery data. Older task records created before request persistence do not contain enough information to resume safely.

Recovery currently covers the local Asset Manager task queue only. It does not checkpoint arbitrary OpenCode conversations, active Roblox Studio edits, or the internal state of external generators. If a local model or external tool was interrupted before committing its output, that incomplete operation may need to run again; BloxBot does not claim bit-for-bit continuation of model inference. Already committed and validated assets are reused rather than added again. Failed/cancelled tasks are not automatically restarted.

On Windows, run `setup.bat` from the application resources directory to create an isolated Python environment under `%LOCALAPPDATA%\BloxBot\asset-manager-python` and install the pinned service dependencies. No AI models are downloaded. The service can also be started manually with `start.bat`; its data goes under `%LOCALAPPDATA%\BloxBot\Adaptive`.

The animation specialist emits a reusable rig-checked Luau controller scaffold; the VFX specialist emits bounded ParticleEmitter profiles with Debris cleanup; the UI designer emits scale-first ScreenGui components and a viewport-aware UIScale helper. The audio specialist can produce local WAV assets as before or a reusable Sound module when explicitly requested with the `audio` template. These Luau outputs are static-checked local artifacts, never executed or inserted into Studio by the Asset Manager. Roblox asset IDs are supplied only by actual asset search results or the user, and runtime, rig, license, and mobile-layout verification still requires the corresponding live Studio capability.

Procedural mesh generation, PBR PNG maps, WAV tones/normalization, asset import/export/version history, cache metrics, static Luau checks, and task/resource reporting are implemented locally. Blender supports the legacy primitive/vehicle templates and a profile-based production task for residential, commercial, industrial, and environmental prop assets. The profile-based task uses a fixed BloxBot Python template in a fresh `--factory-startup` Blender process; it accepts validated JSON specifications and never executes model-authored Python. GLB/FBX outputs are checked for geometry, UVs, dimensions, and materials, then stored locally with a quality report and 512 px render preview. OpenCode can queue and inspect these jobs through `bloxbot_generate_blender_asset` and `bloxbot_get_blender_asset_task`; the task manager displays progress, an interactive orbit/zoom GLB viewer, render previews, and cancellation. Generated files do not modify Studio or publish/upload assets, and require review and explicit user approval before import. Blender-dependent mesh tasks fail clearly when Blender is missing rather than returning a different procedural model. ComfyUI workflow submission requires a local compatible workflow and existing models; texture fallback is procedural. Cancelling ComfyUI work removes it from the local queue where possible, but an already-running generation is not interrupted because ComfyUI's interrupt is global. Dependency-aware tasks wait for prerequisites, and failed or cancelled prerequisites fail their dependents.

The optional live Blender connection bridges the [community MCP for Blender](https://github.com/ahujasid/mcp-for-blender) into BloxBot's existing broker and forwards only dynamically discovered tools with their actual schemas. This is a third-party project, not affiliated with the Blender Foundation. BloxBot does not install it or the Blender add-on. To opt in, install the add-on yourself with `uvx mcp-for-blender install-addon`, enable **Interface: MCP for Blender** in Blender, and start its local server there; BloxBot then launches the cached server with `uvx --offline mcp-for-blender` at `127.0.0.1:9876`. Alternatively set `BLOXBOT_BLENDER_MCP_EXECUTABLE` to an already installed server executable. BloxBot enables the upstream safe-code checks, disables the MCP server's telemetry, passes no unrelated API-key environment variables, and keeps the connection on loopback. The add-on's separate telemetry preference remains user-controlled. Safe mode is not a complete sandbox: live tools can still modify the open Blender document, so inspect it first and preserve unrelated work. Paid/cloud generators remain subject to user approval.

The **World blueprint (connected layout)** task creates a deterministic, persistent planning artifact and a low-detail OBJ blockout for a named area. It supports European residential and downtown, industrial, village, and countryside themes; lays out a connected intersection/road graph, sidewalks, parcels with frontage references, seeded building archetypes, public-space anchors, pedestrian/road design constraints, and explicit performance targets. The world-area registry preserves blueprints between runs and refuses duplicate names rather than overwriting planned areas; failed or cancelled plans can be explicitly retried with the same name. The OBJ is a geometry blockout, not production art: terrain sculpting, detailed architecture, PBR material application, LOD/collision generation, Roblox instance creation, runtime performance measurements, and Studio playtesting are not part of this task yet. In the dashboard, `planned` means the blueprint passed structural validation and both local assets were saved—not that a playable map exists. Existing `mesh.city` remains available as a separate procedural mesh task.

Optional local tool workflows are detected in Settings → Adaptive AI and never download model weights:

- **TripoSR:** import a PNG/JPEG, configure `BLOXBOT_TRIPOSR_DIR` to a local TripoSR checkout and `BLOXBOT_TRIPOSR_MODEL` to a directory containing `config.yaml` and `model.ckpt`. Set `BLOXBOT_TRIPOSR_PYTHON` to the local Python environment with TripoSR and PyTorch installed. It generates an OBJ and baked texture, then uses Blender when available to post-process and export GLB. CPU inference is permitted when PyTorch reports no CUDA device, but requires substantial free RAM and can be slow.
- **Material Maker:** import a native `.ptex` graph and set `BLOXBOT_MATERIAL_MAKER` to the installed executable (or add it to `PATH`). BloxBot automates Material Maker's CLI export to PNG textures; it does not author a graph or claim specific PBR maps that the graph did not produce.
- **Stable Audio Open:** set `BLOXBOT_STABLE_AUDIO_MODEL` to already-present local model weights and optionally `BLOXBOT_STABLE_AUDIO_PYTHON` to a Python environment with PyTorch and Diffusers installed. Generation is offline-only, uses CUDA when that environment supports it and otherwise falls back to CPU. CPU generation may take a long time and use substantial memory. Review the model's license and usage restrictions separately.
- **Audacity:** install Audacity and enable its `mod-script-pipe` module in Preferences → Modules, then restart Audacity. The Windows-only workflow requires Audacity to be running; it creates a separate project, imports a managed WAV, trims and normalizes it, exports a new WAV, then removes the temporary imported track. The built-in WAV normalization task remains available without Audacity.

Set environment variables before starting BloxBot (and restart it after changes). These integrations require users to install tools, Python dependencies and model files themselves; the Asset Manager does not fetch models or use paid inference services. The task queue records prerequisites and delays dependents until each prerequisite completes. The Roblox Studio Play test button creates and verifies temporary ParticleEmitter and PlayerGui UI instances in an already-running Play session, then removes them. The connected official Studio MCP integration does not expose local asset uploading, publishing, or moderation approval; use Roblox Studio's own Asset Manager for those steps. Device-level FPS/draw-call/network profiling also requires Roblox Studio's profiler. Measurements and uploads the service cannot verify are not fabricated. External integrations cannot be exercised on systems where the required software, model files, or a running Play session are absent.

The panel's capacity profile is a hardware heuristic, not a measured benchmark or automatic selector for chat models. The existing Studio MCP and OpenCode flows are preserved and are not replaced by the local service.

## License

[MIT](LICENSE)
