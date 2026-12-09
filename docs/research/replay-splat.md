# Replay scenery splat experiment

## Standalone Splat Studio (Windows, AC EVO)

Double-click **`Splat Studio.cmd`** in the repository root. No RaceIQ app or server is needed. The launcher offers recording, inspection, and an optional two-run quality comparison.

1. Enter a **live driving session** in borderless/windowed AC EVO. Use a fixed bumper camera. Turn off racing line, HUD, mirrors, blur and shake. Replays, paused sessions and chase cameras do not provide a trustworthy live camera prior.
   The recorder labels captures as bumper camera with HUD off by default. These are declared settings, not detected game state. For another setup, use `--camera-preset NAME` or `--hud`. At the FOV prompt, Enter records the declared AC EVO setting of **55 vertical degrees**. A bare number overrides the vertical angle. Enter `unknown` if the setting is unknown. A blank mount offset remains unset.
   Window capture requires FFmpeg with `gfxcapture` and D3D11 input support in `h264_nvenc`. The selected game window's GPU textures go directly to NVENC without a CPU pixel download or desktop fallback. Frame pairing uses FFmpeg's wall-clock delivery timestamps; it does not assume a fixed 30 fps interval.
   Playback preserves actual frame intervals. A capture stall holds the preceding frame instead of speeding up the recording. The recorder reports gaps of 100 ms or longer when capture finishes.
   Studio runs `bun scripts/dev/splat-capture.ts` for recording. A separate Bun process polls RaceIQ shared memory while FFmpeg captures the window. After recording, `diagnostics.json` compares video frame delivery and valid pose samples on one clock. A telemetry gap denotes missing valid samples, not proof that the game or sampler froze. Inspect these intervals before attributing a video stall to telemetry.
2. Choose **Record game window + telemetry** for capture only, or **Record game window + telemetry, then train** for automatic reconstruction. Confirm the displayed game window. The tool waits for a valid RaceIQ pose before recording. It captures the window at up to 30 fps without audio; it never falls back to recording the desktop. Press **F10** to stop, or press Enter in the recorder console.
3. Each capture under `Videos\RaceIQ Splats\AC EVO <timestamp>` keeps `video.mkv`, `frames.csv`, and `session.json`. The CSV stores video frame index, actual elapsed milliseconds from the first captured frame, world XYZ in metres, and chassis yaw, pitch and roll in radians. Timing is not inferred from the encoded frame rate. Yaw and roll follow the shortest arc; pitch is interpolated linearly. Missing angles stay blank without invalidating XYZ. Gaps over 150 ms are not interpolated. Failed captures retain diagnostics. The JSON records the first live car, track and layout, plus the declared camera preset, FOV setting, optional axis and mount offset. Use one car, layout and camera setup per recording.
   To check synchronization, compare the video frame of turn-in with the onset of heading change in `frames.csv` at several corners. Use `elapsed_ms` for real intervals, not playback time. Chassis motion and camera motion can differ; this check does not calibrate or automatically correct a delay.
4. In **Recordings with frame coordinates**, select the original, forward-only, or recovered recording and choose **Inspect selected recording**. Opening the list refreshes it. The inspector reads the selected folder's current coordinates; no trained splat is required. Choose **Browse for another recording or splat** for older ShadowPlay experiments or captures outside the library.
5. Choose **Train selected recording** in Studio to open the inspector and start training without recording again. The web inspector can also start training for its open capture. Keep the video and map open while reviewing the reported stage, optimizer steps and published inspection checkpoints. A checkpoint preview and its orbitable PLY show the saved state, not the current optimizer state. Before the first snapshot, registration and training can be active without a PLY to inspect.
   The training panel lists stages in execution order. Each stage has its own progress bar. Stages with measured counts show them; other active stages use an indeterminate bar. Resuming labels reused reconstruction stages separately.
   Each new run writes `events.jsonl`. Download it from the training panel for UTC timestamps, stage durations, last reported counts, solver activity, checkpoint reuse and terminal outcomes. During a silent solve, the inspector shows the age of the last stage report; elapsed time is not a progress estimate. If the process is killed, the journal ends at its last flushed event rather than inventing a completion reason.
   Use **Stop training** to stop the selected recording's job without deleting its outputs. **Resume training** opens a new run and prefers a valid CUDA optimizer checkpoint. Before CUDA, it can continue from saved camera work as described below. If neither checkpoint is available, use **Start training**. Studio and the web inspector control the same job.
   For a progressive preview, choose a batch duration (default 20 seconds) in the inspector. Train the first batch, inspect the splat, then choose **Continue** when ready. Each preview covers the recording from the start through the newly added section, at native frame rate. The last batch can be shorter. Continuing extends the saved camera reconstruction and trains a new splat on the expanded dataset; it does not resume the old splat optimizer. Existing previews stay available. Choose a longer first batch if it ends before a usable turn. For the same workflow from the command line, use `splat-process.py CAPTURE --batch-seconds 20`, then `splat-process.py CAPTURE --continue-batch` once per extension.
   Before extracting a preview, the pipeline checks that its calibration window contains a continuous, synchronized turn. If the prefix is too short, the training panel suggests the first longer whole-second duration that passes this check, when one exists. Passing the telemetry check does not guarantee visual registration. On a mapper failure the panel reports the solver diagnostic; the downloadable stage log retains the failed command.
6. In **Splat world**, **Follow camera position** moves the orbit pivot along the reconstructed camera path during playback or seeking. Drag to orbit and scroll to zoom without locking to the driver's heading. Clear the checkbox to explore from a fixed position.

Reconstruction preserves native frames. For captures with `elapsed_ms`, training checks every frame against its video presentation timestamp before using telemetry. A supplied horizontal or vertical FOV initializes pinhole intrinsics at the decoded image size. If either the setting or its axis is unknown, COLMAP estimates focal length from images; the recorder does not guess the axis or change older recordings.

The telemetry-aided run uses measured XYZ as soft position priors. It tests synchronized chassis heading, pitch and roll against visual camera rotations before using them. A verified fixed mount lets the pipeline rotate a supplied right/up/forward offset into world coordinates. Otherwise positions remain chassis priors. Accepted orientations can make small, reprojection-checked corrections to the aided camera rotations used by the CUDA trainer. Unusable angles leave the visual rotations intact; no missing poses are synthesized. See the run's `registration.json` for what was actually used. The visual comparison uses the same lens initialization but no telemetry pose priors.

Normal training calibrates telemetry against a contiguous, bend-rich subset of up to 120 native frames. It then runs one full-sequence telemetry-aided mapper. **Compare** runs the visual mapper on the full sequence as well. Subset calibration removes the second full-sequence solve in normal training, but does not guarantee a faster run. Global bundle adjustment can still dominate.

A camera checkpoint is published after matching completes. It is separate from optimizer checkpoints and inspection snapshots. Camera resume reuses extracted frames and verified matches, then prefers a completed camera model or a validated native mapper snapshot. If none survives, it restarts mapping from the matched data. Snapshot recovery resumes registered cameras and sparse points, not the iteration inside an interrupted bundle adjustment. Optimizer resume instead restores the saved training step. Both modes keep the source run intact and write new output. Changed inputs invalidate camera recovery. Compare runs do not support resume.

CUDA splat training and evaluation use at most 1080 pixels of image height, preserve aspect ratio, and scale camera intrinsics accordingly. Higher-resolution sources are resized once into the run's output folder. Pose estimation still uses the original samples; no re-recording or remapping is needed.

The **Compare** action trains visual-only and telemetry-aided models. It compares held-out PSNR only on matching frame sets. Every eighth registered image is withheld from splat training, not from pose estimation. This tests interpolation along the recorded path, not free-orbit coverage.

Workstation prerequisites: local RaceIQ Bun workspace dependencies, Python with Tk, FFmpeg/FFprobe with `gdigrab` and NVENC, CUDA COLMAP 4.2.1, and the existing `%LOCALAPPDATA%\RaceIQ\splat-tools\cuda310` environment (PyTorch CUDA 12.4, gsplat, pycolmap, NumPy, SciPy, Pillow). Install inspector dependencies locally with Bun in `scripts/dev/splat-inspector`. Captures and local viewer stay outside the app and do not upload footage.

## Existing videos without telemetry

Single 30 fps clips retain every frame. The CUDA matcher tests offsets of 1, 4 and 10 frames, plus offsets of 20, 32 and 64 every tenth frame. This reduces pair comparisons, not image resolution or sampling rate. Fewer cross-frame constraints can weaken registration; inspect camera coverage and reprojection error before judging splat quality. Multiple clips still match exhaustively.

## Windows workstation

Requires Python 3, FFmpeg on PATH, [COLMAP 4.2.1 (Windows CUDA)](https://github.com/colmap/colmap/releases/tag/4.2.1), and [Brush v0.3.0 (Windows x64)](https://github.com/ArthurBrussee/brush/releases/tag/v0.3.0). Brush trains native GPU Gaussian splats without Docker. Keep release DLLs beside their executables. Extract archives into `%LOCALAPPDATA%\RaceIQ\splat-tools\4.2.1` and `%LOCALAPPDATA%\RaceIQ\splat-tools\v0.3.0`, respectively, or put both executables on PATH.

From repository root in PowerShell, substitute your own clip paths and a **new** output directory:

```powershell
python scripts/dev/replay-splat.py D:\splats\spa-01 D:\clips\bumper.mp4 D:\clips\offset-left.mp4 D:\clips\offset-right.mp4
& "$env:LOCALAPPDATA\RaceIQ\splat-tools\v0.3.0\brush_app.exe"
```

Default: 30 samples/second per clip at native resolution, 30,000 training steps. Use `--sample-only` to extract frames without training. Keep clips, poses and exports outside Git. Failed runs retain intermediates.

## Judge the result

Inspect registered cameras in COLMAP; one sparse model can still omit a pass. Compare Brush views near the held-back chase pass against paused replay frames at the entry, crest and exit. This is a qualitative check, not a registered camera-path render. Fill holes by recording the missing angle. A good training view alone is not evidence of novel-view quality.

Coordinates are reconstruction units, not game metres. Before any RaceIQ overlay, fit a similarity transform from corresponding non-collinear reconstructed and telemetry landmarks, then check independent landmarks. Keep road geometry and car placement authoritative in RaceIQ. This experiment does not modify the app or publish simulator assets.

## Experiments to revisit: Brands Hatch Indy

Start at Paddock Hill Bend. The 720p retrain sharpened the buildings but still smeared the foreground kerb. PSNR on one **training** frame rose from 19.37 to 22.87 dB; that does not establish better geometry. The newer 1440p clip contains 6,120 frames at 30 fps. Keep its baseline separate from the older recording.

For each comparison, save the input clips, frame names, camera model, settings, elapsed time, peak VRAM, splat count and inspector frame rate. Change one variable at a time. Compare the same kerb, barrier and building in the inspector, both paused and moving. Use matched held-out frames for PSNR/SSIM and a separately recorded offset pass for novel-view quality. Do not use that pass for fitting geometry, appearance or settings; localize its cameras against the frozen reconstruction for final evaluation.

| ID | Experiment | What would make it worth keeping? |
| --- | --- | --- |
| E01 | **Point-cloud preview before training.** Show COLMAP’s coloured sparse points and camera path in the inspector as soon as mapping finishes. | Spot a split lap, duplicated barrier or misplaced camera before spending time on splat training. Sparse or missing road points alone do not prove the poses are wrong. |
| E02 | **Sampling versus resolution.** On the same 1440p source, compare 5, 15 and 30 fps at fixed resolution. Then compare 720p, 1080p and 1440p at fixed fps. | More frames improve corner registration, or more pixels preserve kerb detail. Record training exposure per view: at 20,000 single-image steps and 5,355 training images, the mean is only 3.7 draws per image. |
| E03 | **Multiple driving lines.** Capture normal, left-offset and right-offset passes in fixed daylight, with the racing line off. Reconstruct them together; hold back a fourth pass. | All three passes register in one model, and the kerb and barriers stay put from the fourth line. Repeating the centreline is the control. Telemetry-assisted Studio currently processes one capture at a time. |
| E04 | **Pose constraints.** Compare visual-only poses with synchronized chassis-position priors. Separately test a calibrated bumper-camera offset, display-time offset, or actual camera poses if the simulator exposes them. | Less landmark drift and fewer doubled edges on independent views. Judge against independent landmarks, not just agreement with the priors used to fit the model. |
| E05 | **Loop closure and cross-pass matching.** Use [COLMAP retrieval matching](https://colmap.github.io/tutorial.html) to connect revisited corners. Try [LightGlue](https://github.com/cvg/LightGlue) on difficult candidate pairs if ordinary matching fails. | Start/finish closes and separate passes agree on the same barriers. Reject visually similar but geometrically inconsistent matches. |
| E06 | **Training recipe.** Compare the current pixel-only loss with L1 + SSIM from the [gsplat v1.5.3 reference trainer](https://github.com/nerfstudio-project/gsplat/blob/v1.5.3/examples/simple_trainer.py). Separately test shuffled passes through all images, a larger step budget, and progressive view-dependent colour. | Held-out kerb stripes and windows sharpen without worsening the offset view. Keep poses, images and training budget fixed when testing the loss. |
| E07 | **Targeted densification.** Test [gsplat AbsGrad](https://docs.gsplat.studio/main/apis/strategy.html) in both rasterization and densification. Inspect where renders disagree with source frames before adding more splats. | Fine detail improves where geometry is already aligned, without exceeding the 3080 Ti’s 12 GiB VRAM or making the inspector unusable. |
| E08 | **Depth-guided road reconstruction.** Align [Depth Anything V2](https://github.com/DepthAnything/Depth-Anything-V2) predictions to reliable COLMAP points and test [soft depth regularization](https://github.com/graphdeco-inria/gaussian-splatting#depth-regularization). | The asphalt and kerb remain coherent from an offset camera. Reject depth estimates that flatten elevation changes. Check code and checkpoint licences before distribution. |
| E09 | **Floater pruning.** Remove poorly supported splats, then refine against the original images. | Floating blobs disappear in the world view without opening holes in fences, trees or barriers. Keep the unpruned export for comparison. |
| E10 | **Anti-aliasing and video cleanup.** Test [gsplat anti-aliased rasterization](https://docs.gsplat.studio/main/apis/rasterization.html) and check browser rendering separately. Try motion-aware temporal denoising on an exported drive-through. | Fences shimmer less during motion without ghosting or blurring stripes. Denoising a video does not repair the orbitable scene. |
| E11 | **No-training alternatives.** Try a licensed, ready-made splat of the exact simulated layout if one exists. Separately benchmark a pretrained feed-forward reconstructor on the same bend. | Compare time to first usable scene, alignment and novel-view consistency against the fitted model. A real-world scan or different simulator layout is not interchangeable. |
| E12 | **Video-only gap filling.** Try generative inpainting or upscaling on a copy of the rendered clip, not the training images. | Useful only if the deliverable is a fixed video and details remain consistent through motion. For missing 3D scenery, collect another view instead. |

Suggested order: inspect the point cloud (E01), test the training recipe on one bend (E06), then add offset passes (E03). Choose matching, depth or anti-aliasing next according to the defect still visible.

### Mapping pilot: 1440p frames 3001–3048

Each mapper used a private copy of the same matched database, seed 42, and one timing run while the full-lap mapper continued. Complete models were trained for 400 steps at 1080p, withholding the same six views from image loss.

| Configuration | Mapping time | Registered | Mean reprojection error | Held-out PSNR |
| --- | ---: | ---: | ---: | ---: |
| Default CPU bundle adjustment | 31.04 s | 48/48 | 0.550 px | 22.27 dB |
| GPU requested; Ceres fell back to CPU | 39.60 s | 48/48 | 0.546 px | 22.19 dB |
| CPU, both global growth ratios raised from 1.1 to 1.2 | 23.90 s | 48/48 | 0.556 px | 22.18 dB |
| Every fourth frame as initialization keys | No model | — | — | — |

The installed Ceres build lacks CUDA dense and cuDSS sparse solver support. This does not disable CUDA feature matching or gsplat training. Matching every pair among the 12 keyframes still produced no viable initial model. The 1.2 ratios are the only candidate worth testing on a longer segment containing a turn and a revisit; this 1.6-second pilot cannot establish loop-closure quality or full-lap speed.

### Actual GPU global bundle adjustment (RTX 3080 Ti)

Installed the [4.2.1 Windows CUDA-cuDSS-Caspar CLI](https://github.com/lyehe/build_gpu_colmap/releases/tag/v4.2.1) beside stock COLMAP at `%LOCALAPPDATA%\RaceIQ\splat-tools\4.2.1-cudss`. Archive SHA-256: `a36bc01763b3ecf50a43ebf541a3727e209998479a1821fd7900b33b75e2b4aa`.

One standalone global adjustment of the same already-refined 403-camera model took 1.81 s with CASPAR, 26.03 s with GPU Ceres, and 52.22 s with CPU Ceres (wall time including model I/O). All outputs retained 403 cameras and 29,548 points. Recomputed mean reprojection errors were 0.497380, 0.497366 and 0.497366 px respectively. Both Ceres runs hit the iteration limit; the timings do not compare time to convergence.

`replay-splat.py --gpu-global-ba` selects CASPAR for global adjustment only. Local adjustment stays on Ceres. This is opt-in: the 48-frame mapper pilot with CASPAR took 53.74 s, retained 48/48 cameras, and measured 0.550 px and 21.85 dB on the previous holdout protocol. Faster adjustment of an existing large model did not imply faster small reconstructions. No change to the running CPU mapper or the telemetry-prior solver.

### Native 1080p telemetry: adjustment schedule versus decoded RAM cache

The isolated Brands Hatch test used 128 native 1920×1080 frames: frames 1362–1425 and 3977–4040 (one-based), two passes through the same corner. Both telemetry runs used the same 64-camera first-pass seed, verified pairs, measured XYZ priors, 55° vertical lens initialization, and checkpoint cadence. The shorter 48-frame seed failed the trajectory-spread gate; the 64-frame pilot used relaxed visual initialization thresholds. This measures the seeded `pose_prior_mapper`, not production calibration or full-lap time.

| Global frame and point growth ratios | Mapper time, two runs (A/B/B/A order) | Logged global adjustments | Registered | Held-out revisit p90 | Held-out render PSNR | Kerb crop PSNR |
| --- | --- | --- | --- | --- | --- | --- |
| 1.1 | 83.32 / 83.44 s | 8 | 128/128 | 1.523 px | 23.14 dB | 20.54 dB |
| 1.2 | 62.04 / 61.55 s | 5 | 128/128 | 1.525 px | 23.15 dB | 20.60 dB |

491 verified target measurements across six revisit frames were removed from every mapping pair. Both models triangulated the source points for the same 352 measurements; errors project those points into the withheld target observations. Render scores use 400 CUDA steps and the same 16 holdouts; the kerb score uses the same 60,605-pixel mask on `003984.jpg`. Both previews preserved the stripe boundary but blurred the worn paint. The 1.2 schedule reduced mapper wall time by 26% here, not necessarily on a full lap.

**Decoded RAM cache:** On the frozen baseline model, compare normal two-worker JPEG prefetch with preloading identical RGB8 pixels into host RAM. Timings include preload, CUDA training, evaluation and export. At 400 steps, JPEG took 7.74 / 7.62 s; RAM took 8.48 / 8.46 s, including about 1.2 s to preload. At 2,000 steps, one run each took 21.83 s vs 21.54 s. No resizing occurred. The 128-frame cache occupied 759 MiB; 5,500 frames would require 31.9 GiB for pixels alone. This does not benchmark a RAM disk, uncached storage, or full-lap training. Keep normal prefetch; prioritize the adjustment schedule over eager whole-recording preload.

### Global versus incremental mapping from existing matches

Frames 880–1023 from the active lap, 144 native-resolution images, one private database per strategy, seed 42. The incremental baseline started from the production mapper's successful pair (977, 945). The global mapper used `global_mapper --GlobalMapper.ba_backend CASPAR` on the same verified matches. Both ran while production mapping continued.

| Mapper | Wall time | Registered | Mean reprojection error | Held-out PSNR |
| --- | ---: | ---: | ---: | ---: |
| Incremental CPU | 197.80 s | 144/144 | 0.536 px | 22.10 dB |
| Global mapper, CASPAR | 129.78 s | 144/144 | 0.557 px | 22.33 dB |

The global mapper cut mapping time by 34% on this segment. Both outputs formed one model; evaluation used 400 training steps at 1080p with every eighth view held out. This does not establish full-lap coverage, loop closure, GPU memory fit, or runtime. A separate incremental baseline on frames 3001–3144 did not initialize from the existing matches; that segment contributed no timing comparison.

Full-lap restart (`global-caspar-20261126-154943`): stopped the incremental run at 1,025 logged registrations (only two persisted). A consistent SQLite backup retained all 6,120 images and 31,664 geometry records in 21.6 s. The global mapper loaded 28,673 matches in 0.428 s and all 6,120 connected images in 2.280 s. Connectivity is not registration. Full-lap solver time and output quality were not yet known at startup.

This global mapper has no mid-solve save/resume option. Do not terminate it to inspect a partial reconstruction. After mapping, the job requires one model named `0` and at least 4,896 registered images. It then exports a separate 400-step `preview/` splat and held-out render before starting 20,000-step training in `result/` from the same saved cameras. The trainer does not restore optimizer state from the preview PLY.

During CUDA training, `--save-every N` (default 10,000; zero disables periodic saves) publishes `snapshots/step-NNNNNN/` with `scenery.ply` and `heldout-preview.png`. Each snapshot renders the same held-out camera as the final preview. Open a numbered folder while training continues; `.partial` folders are still being written. The last step uses the normal final output, not a duplicate snapshot. These are inspection exports, not resumable optimizer checkpoints.

### Optional depth guidance and temporal denoising

Use the splat CUDA Python environment. Install `opencv-python-headless==4.10.0.84` and `transformers==4.49.0` into that environment. Cache the pinned Depth Anything V2 Small weights once; inference then runs offline:

```sh
python -c 'from huggingface_hub import snapshot_download; snapshot_download("depth-anything/Depth-Anything-V2-Small-hf", revision="5426e4f0f36572d16453bbda7a8389317b1bef99", allow_patterns=["config.json","preprocessor_config.json","model.safetensors"])'
python scripts/dev/splat_guidance.py "$DATASET" "$GUIDE" --frame 000222.jpg --frame 000223.jpg --frame 000225.jpg
python scripts/dev/splat-cuda-train.py "$DATASET" "$UNUSED_OUTPUT" --resume "$CHECKPOINT" --steps 200000 --guidance "$GUIDE" --check-guidance 000223.jpg
```

`DATASET` contains `images/` and `sparse/0/`. `GUIDE` must be a new directory. Omit `--frame` to prepare every training view. The filenames above are from the 30-second preview; never select a held-out frame. Inspect `*.depth.png` before training: colored pixels have depth support; unchanged pixels have none. Color scales independently per frame, so compare boundaries rather than hue across frames. The check renders from the checkpoint and backpropagates once without updating a parameter or writing a model. Match `--steps` to the checkpoint's original target when checking.

To train an explicitly guided branch, pass `--guidance "$GUIDE"` to the CUDA trainer with a new output directory; for a completed checkpoint, add `--resume "$CHECKPOINT" --extend-completed --steps HIGHER_TARGET`. Interrupted guided runs require the same bundle. Unguided training and Studio defaults stay unchanged.

Extending a completed run caps the position learning rate at the checkpoint's saved rate. This does not repair an already degraded checkpoint. Branch from the sharper parent and compare matched held-out views before committing to a long extension.

For blue-sky captures, `--sky-cleanup` adds a source RGB and gradient loss on upper-image sky samples connected to the top of each column. It targets rendered streaks without erasing real cloud detail or applying a fixed screen-center mask. Overcast sky can be missed. Checkpoints retain the setting on resume; compare matched held-out sky crops before attributing a quality gain.

Stereo uses registered training neighbors. At stereo-supported pixels, the trainer penalizes incorrect rendered depth and opacity in front of the measured surface. Sparse-aligned monocular estimates supervise stereo gaps at lower weight. Unsupported pixels receive no depth loss. Temporal denoising applies a motion-compensated RGB correction at the guidance resolution, preserving the original high-resolution target detail. Held-out evaluation always uses original RGB. Depth support and finite gradients do not establish improved reconstruction quality; compare held-out scores and matching poses before adopting a guided branch.

For view-dependent RGB, place `1` in `sh-degree.txt` in the trainer dataset directory before optimization starts. This trains first-order spherical harmonics (base RGB plus three directional RGB coefficients), exports them in each PLY, and displays them in the inspector. Without the file, new models retain constant color. Resume requires the original color degree. This models changes with viewing direction on observed surfaces; it cannot reconstruct unseen geometry.

### Reduce serial track construction without dropping frames

The full global run was stopped during track establishment. Preserve the full database for detail recovery. `splat-map-db.py` copies it into a new database and caps verified inliers per pair at 512, favoring low-index features at both ends. It changes the solver input, not COLMAP's threading. Run the preparation with the CUDA environment's Python (NumPy required):

```text
python scripts/dev/splat-map-db.py poses.db mapping-512.db
colmap global_mapper --database_path mapping-512.db --image_path dataset/images --output_path fast-sparse --GlobalMapper.ba_backend CASPAR --GlobalMapper.random_seed 42
colmap point_triangulator --database_path poses.db --image_path dataset/images --input_path fast-sparse/0 --output_path recovered-sparse/0 --Mapper.ba_global_max_refinements 1
```

Create both output directories first. Use the CASPAR-enabled binary and train from the recovered model, not the capped model. Do not proceed if the provisional model fails the single-model coverage gate. The full database has 34,424,433 verified correspondences; the cap would retain 11,820,520 and all 28,673 pairs meeting the mapper's 15-match threshold.

Paired 144-frame benchmark, same existing matches, one run each, no production mapper running. Render evaluation used 400 steps and the same 18 held-out views at 1080p:

| Variant | Track establishment | Preparation + mapping + recovery | Cameras | Mean reprojection error | Held-out PSNR |
| --- | ---: | ---: | ---: | ---: | ---: |
| Uncapped | 9.13 s | 111.17 s | 144/144 | 0.559 px | 22.27 dB |
| Cap only | 1.23 s | 54.76 s | 144/144 | 0.477 px | 20.72 dB |
| Cap then triangulate original observations | 1.23 s | 65.37 s | 144/144 | 0.607 px | 22.21 dB |

Reprojection errors cover different reconstructed observation sets; lower error on the capped set did not mean better renders. The recovery pass took 10.61 s and produced 49,939 points. Full-lap timing, drift and memory use remain unverified.

### Parallel window pilot (Ryzen 9 7950X, RTX 3080 Ti)

Split the same 144 frames into two 88-frame windows sharing 32 frames. Each `global_mapper` used a separate copy of the capped database, an image list, eight requested CPU threads and the same GPU. `model_merger` joined the two models; `point_triangulator` recovered detail using the uncapped observations. Wall times: 32.78 s for both workers together, 1.21 s to merge and 44.77 s through recovery, excluding shared capped-database preparation. Including the previously measured 0.45 s preparation gives approximately 45.22 s versus 65.37 s for the single mapper.

During one 2.13 s sample the workers used 5.33 and 5.84 CPU cores respectively. Device-wide GPU utilization averaged 23% across 43 samples from mapping through recovery; device-wide memory use peaked at 4,182 MiB. These are pilot measurements, not full-lap capacity estimates.

The merged model registered 144/144 cameras, but reprojection error increased from 0.607 to 0.780 px and held-out PSNR fell from 22.21 to 21.20 dB (same 18 views, 400 steps). One additional joint adjustment with CASPAR, or 15 iterations with CPU Ceres, produced extreme recomputed mean reprojection errors above 1e149 px; neither output is acceptable. Parallel windows are a speed/quality tradeoff, not a replacement default. Full-lap drift and scaling remain unverified.

### Alternative solvers on the same native 144-frame pilot

Trial inputs: frames 880–1023 at 2560×1440, every frame retained. Outputs used the existing CUDA splat trainer for 400 steps at 1920×1080; all reported PSNR values use the same 18 held-out names. One timing per solver, not a scaling study. No full-lap restart.

| Path | Camera solve/prep time | Cameras | Recomputed mean reprojection error | Held-out PSNR |
| --- | ---: | ---: | ---: | ---: |
| Optimized COLMAP + detail recovery (reference) | 65.37 s | 144/144 | 0.607 px | 22.21 dB |
| FastMap, Windows PyTorch fallback | 63.52 s solve + 1.02 s export repair/filter | 144/144 | 1.109 px | 22.23 dB |
| FastMap, Linux compiled CUDA kernels | 42.43 s solve + 0.78 s export repair/filter | 144/144 | 1.109 px | 22.22 dB |
| DPVO, native resolution, stride 1, no loop closure | 23.80 s solve | 144/144 | Not comparable | 21.21 dB |
| DPVO poses + original-match triangulation | 23.80 s solve + 14.61 s recovery | 144/144 | 1.084 px | 20.71 dB |
| InstantSfM 0.3.0, Linux GPU | 61.44 s wall (43.25 s solver only) | 144/144 | 6.084 px | 17.64 dB |

[FastMap](https://github.com/pals-ttic/fastmap/tree/dafd165121036746e32a270a0a4e252fafb41ad7) needed two adapters. Its loader expects contiguous IDs starting at 1 and ten geometry columns. A private SQLite projection remapped IDs and pair keys while preserving all 1,044 pairs and 1,678,264 correspondences. Its COLMAP writer omits image observations: unmodified output could not be loaded by pycolmap 4.2.1. Restoring original 2D observations using the exported track indices and filtering seven points above 15 px made the model trainable. The compiled result retained 41,934 points. Reported times exclude installation, compilation, input schema projection and training. The compiled trial used `pytorch/pytorch:2.3.1-cuda12.1-cudnn8-devel`, architecture 8.6, `/dev/dxg`, and a read-only mount of `/usr/lib/wsl`. Full-lap VRAM use, straight-line degeneracy, and closure remain untested.

[DPVO](https://github.com/princeton-vl/DPVO) used database intrinsics and a 160-frame buffer. Its 13,824 colored patch points and 144 trajectory poses needed a filename/pose adapter. This output lacks usable observation tracks for comparable reprojection metrics. Adding triangulated detail did not improve held-out renders. A 4.8-second segment without loop closure is a preview test, not evidence of lap-scale accuracy.

[InstantSfM](https://github.com/cre185/InstantSfM/tree/d3e599e1a42b4c5a806a84d9f383e1005d25f61b) needed raw matches as well as verified pair geometry. The pilot intentionally omitted raw matches; restoring 1,044 genuine rows from the original database into a private copy exposed 1,028 valid edges without rematching. The official image build hit a Ceres tarball 404. The trial used pinned upstream code with community prebuilt dependencies in a network-disabled GPU container. Wall time includes container startup, GPU probe, database read and export. Removed extra semantic columns from its text export and recomputed errors rather than trusting stored zeros. Only 3,390 points survived. The code is CC BY-NC 4.0; this was an isolated evaluation, not a production integration.

### FastMap revisit stress test: frames 2801–4660

Tested 1,860 consecutive native images (62 seconds at 30 fps), using a private projection of 6,112 pair records and 7,366,636 verified correspondences. The two passes through the same scenery are about 57 seconds apart. Selected candidate revisits by image similarity and independently matched 14 image pairs with the original descriptors: 467–1,767 verified observations per pair (12,824 total). None of those pairs were present in the baseline solve.

Compiled FastMap registered 1,860/1,860 in 322.59 s wall time. Track construction took 2.08 s. Sampled peak **device-wide** VRAM was 10,811/12,288 MiB. The export adapter took 4.68 s, rejecting 3,980 points over 15 px and retaining 48,860 points. Mean reprojection error was 5.973 px after filtering. The standard 400-step 1080p render test measured 15.38 dB on 232 held-out views; these are not the short pilot's holdouts.

Coverage concealed a major closure failure. For each withheld image pair, compared its matched pixels against the fundamental matrix from the recovered cameras (Sampson distance in pixels). Pair-median errors ranged from 124 to 859 px. For the 13 pairs with an independently fitted fundamental matrix, their own fit had 0.18–0.31 px pair medians. The solver's shared focal estimate was 5,726 px, versus about 1,385 px on the disjoint short COLMAP pilot from the same video. These are estimated intrinsics, not measured camera calibration.

A second run added seven alternating cross-lap pairs (5,738 verified observations) and withheld the other seven (7,086 observations) from both solves. The median of the seven independent pair-median Sampson distances fell from 225.72 to 21.21 px. The fraction within 4 px rose from 1.20% to 11.76%. The constrained solve took 354.49 s, registered all 1,860 cameras, retained 33,173 points after filtering, and had 6.904 px mean reprojection error. The same 232 held-out views scored 15.83 dB. Explicit revisit links improved alignment but did not produce a reliable loop closure. Do not promote either configuration to the full lap based on coverage alone. A controlled next test is the identical seven-link split with intrinsics supplied from the disjoint short calibration segment.

### Full-run track establishment: I/O measurement

On the 6,120-image all-laps run, Windows process counters for `global_mapper`
showed 0 read operations, 0 write operations, and 3.06 user CPU seconds over
3.14 seconds during track establishment. This interval does not show a file I/O
bottleneck. It does not measure database loading, detail recovery, or training.
COLMAP's [track builder](https://github.com/colmap/colmap/blob/4.2.1/src/colmap/sfm/global_mapper.cc)
walks the cached correspondence graph in memory. A CPU sample is not a progress
counter. Keep the database and snapshots on persistent storage; a RAM disk would
not accelerate the measured loop.

### Recovering a stopped all-laps run

`scripts/dev/splat-resume-stages.py RUN NEW_OUTPUT --from STAGE` starts a
separate recovery branch. Use the CUDA Python environment. Keep `RUN`, its
image tree and the source artifacts intact. Use `--artifacts OTHER_OUTPUT`
if the checkpoint belongs to an earlier recovery branch. Do not recover
while the original launcher is running.

* `matches` consumes the capped mapping database and the original detail
  database. Pass `--colmap PATH` to select the checkpoint-enabled executable.
* The patched `global_mapper` publishes `rotation`, `tracks`, `positioning`,
  `ba`, and `refinement` directories below `--checkpoint_path`. Each contains a
  sparse model and solver state. Use the same executable and settings to
  resume. These checkpoints target the single-component, single-camera-rig
  recording workflow. Stock COLMAP neither writes nor restores them.
* `provisional` starts detail recovery; `recovered` skips directly to splat
  training. Both require the saved model to cover every input image.
* `training` restores the latest trusted `result/checkpoint.pt`; `evaluation`
  requires the final checkpoint and runs no optimizer steps. Inspection PLYs
  cannot substitute for a training checkpoint.

To build the Windows CUDA/cuDSS/CASPAR mapper in a **new directory**, use
`python scripts/dev/build-colmap-progress.py --help` for SDK prerequisites.
Enabling checkpoints on a future process cannot recover earlier stages of a
mapper that is already running.

## Future improvements for synchronized captures

The normal path already calibrates on a subset before one full-sequence telemetry solve.
Compare it with the explicit full visual comparison path on identical inputs before
attributing speed or quality differences to the smaller calibration solve.
The all-laps solver experiments above are separate from Studio recovery.

| Priority | Improvement | What would justify adopting it |
| --- | --- | --- |
| 1 | **Improve calibration sampling.** Compare the current contiguous bend-rich segment with samples covering straights, elevation changes and revisits. Check the fitted transform on independent frames. | Better holdout agreement with no loss of registered views or local detail in the full telemetry solve. |
| 2 | **Handle missing or unreliable inputs explicitly.** Use measured mount offset and FOV/axis when supplied. When absent, report which parameters the images constrain; never label a fitted value as measured. Exclude unpaired poses and split continuity at teleports rather than smoothing across them. | An unknown mount, missing angles, a timestamp gap and a reset each produce an inspectable calibration, rejection or fallback reason. Original frames, timestamps and telemetry remain unchanged. |
| 3 | **Reduce repeated global bundle adjustment.** Compare local visual refinement plus a final global solve against the current schedule. Keep original feature observations available for kerbs, track edges and cross-lap alignment. | Report time spent registering, triangulating and adjusting separately. Faster registration alone is not a win if final refinement erases the saving or revisits drift. |
| 4 | **Make solver activity visible in its own progress row.** Retain the last confirmed camera count, its timestamp and the current operation during silent adjustments. Report solver iterations only when emitted. | Reopening the inspector during adjustment shows camera coverage and age of the last update. Neither camera coverage nor CPU activity is presented as percent of solve time remaining. |
| 5 | **Measure camera checkpoint cost on longer recordings.** Compare disk use and save latency with the registration work retained after interruption. | An interrupted run continues with the same frame identities and coverage without excessive snapshot overhead. |

**Benchmark calibration changes:** run both paths through the standalone
capture-processing entry point on the same short, isolated sequence. Keep native
frames, actual presentation times, feature matches, training steps and held-out
views fixed. Record total wall time, per-stage time, registered views, held-out
reprojection error and PSNR. Compare the same kerb, track-edge and revisit views
side by side; an average image score can hide local damage. Use separate output
directories. Do not stop, reuse outputs from, or benchmark on the active recording.
