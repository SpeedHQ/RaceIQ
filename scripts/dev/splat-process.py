"""Train a CUDA splat using synchronized AC EVO car positions as soft camera priors."""
import argparse
from bisect import bisect_left
import csv
import errno
from datetime import datetime
from functools import lru_cache
import json
import math
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
# The inspector loads this script with runpy, without adding this directory to sys.path.
_control = runpy.run_path(str(HERE / 'splat_training_control.py'))
check_stop = _control['check_stop']
limit_progress = _control['limit_progress']
run_child = _control['run_child']
StopRequested = _control['StopRequested']
_camera_checkpoint = runpy.run_path(str(HERE / 'splat_camera_checkpoint.py'))


def regular(path):
    return path.is_file() and path.resolve() == path


@lru_cache(maxsize=4)
def legacy_metadata(checkpoint, size, mtime):
    # Cache metadata, never tensors. mmap avoids reading an entire GPU model on a status poll.
    try:
        ck = _control['load_checkpoint'](checkpoint, map_location='cpu')
        if {'params', 'optimizers', 'strategy', 'cpu_rng', 'cuda_rng'} <= ck.keys():
            return dict(identity=ck['identity'], step=ck['step'])
    except Exception:
        return None  # Includes unsupported or unsafe pickle contents and missing CUDA environment.


def sibling_run(run, name):
    if not isinstance(name, str) or not name.startswith('training-') or Path(name).name != name:
        raise ValueError('Invalid training directory')
    target = run.parent / name
    if target.resolve() != target or not target.is_dir():
        raise ValueError('Missing or linked training directory')
    return target


def _optimizer_source(run, info, steps, cadence):
    try:
        dataset = sibling_run(run, info.get('datasetRun', run.name)) / 'telemetry'
        images, sparse = dataset / 'images', dataset / 'sparse/0'
        if not images.is_dir() or images.resolve() != images or sparse.resolve() != sparse:
            return None
        files = sorted(sparse.glob('*.bin'))
        if not {'images.bin', 'cameras.bin', 'points3D.bin'} <= {p.name for p in files} or not all(map(regular, files)):
            return None
        bins = [[p.name, p.stat().st_size, p.stat().st_mtime_ns] for p in files]
        owner = run
        checkpoint = owner / 'telemetry/result/checkpoint.pt'
        if not checkpoint.exists() and 'checkpointRun' in info:
            # Stopped again before producing a checkpoint: retain the input checkpoint.
            owner = sibling_run(run, info['checkpointRun'])
            checkpoint = owner / 'telemetry/result/checkpoint.pt'
        if not regular(checkpoint):
            return None
        stat = checkpoint.stat()
        if not stat.st_size:
            return None
        marker = checkpoint.with_suffix('.json')
        meta = None
        if regular(marker):
            data = json.loads(marker.read_text(encoding='utf-8'))
            if isinstance(data, dict) and data.get('stamp') == [stat.st_size, stat.st_mtime_ns]:
                meta = data
        if meta is None:
            meta = legacy_metadata(checkpoint, stat.st_size, stat.st_mtime_ns)
        if not meta:
            return None
        root, model, total = meta['identity']
        step = meta['step']
        if (root != str(dataset) or [list(entry) for entry in model] != bins or type(total) is not int
                or total != steps or type(step) is not int or not 0 <= step <= total):
            return None
        return dict(dataset=dataset, checkpoint=checkpoint, owner=owner.name, steps=total, step=step, save_every=cadence)
    except (OSError, RuntimeError, KeyError, TypeError, ValueError):
        return None


def batch_source(run):
    """Return settings for extending a finished preview, never an interrupted result."""
    if run is None:
        return None
    try:
        sibling_run(run, run.name)
        path = run / 'progress.json'
        if not regular(path):
            return None
        info = json.loads(path.read_text(encoding='utf-8'))
        end, total = info['batchEnd'], info['batchTotal']
        if (info['state'] != 'completed' or type(end) is not int or type(total) is not int
                or not 0 < end < total or any(type(info[k]) is not int or info[k] < 1
                for k in ('batchSeconds', 'batchIndex', 'total'))):
            return None
        result = run / 'telemetry/result'
        if not all(regular(result / name) for name in ('metrics.json', 'scenery.ply', 'heldout-preview.png')):
            return None
        dataset = sibling_run(run, info['datasetRun'])
        matched = _camera_checkpoint['discover'](dataset)
        if matched is None or matched.frame_count != end:
            return None
        return dict(parent=dataset, seconds=info['batchSeconds'], index=info['batchIndex'] + 1,
                    steps=info['total'], save_every=info['saveEvery'])
    except (OSError, RuntimeError, KeyError, TypeError, ValueError):
        return None


def resume_source(run):
    """Resolve the latest interrupted run's optimizer or matched camera checkpoint."""
    if run is None:
        return None
    try:
        sibling_run(run, run.name)
        progress = run / 'progress.json'
        if not regular(progress) or (run / 'telemetry/result/metrics.json').exists():
            return None
        info = json.loads(progress.read_text(encoding='utf-8'))
        if info['state'] not in ('running', 'failed', 'stopped') or info.get('compare', False) is not False:
            return None
        steps, cadence = info['total'], info.get('saveEvery')
        if (type(steps) is not int or steps < 1
                or (cadence is not None and (type(cadence) is not int or cadence < 0))):
            return None
        source = _optimizer_source(run, info, steps, cadence)
        if source is not None:
            return source
        discover = _camera_checkpoint['discover']
        camera = discover(run)
        if camera is None:
            # A branch can stop again before publishing any reusable artifacts.
            owner = info.get('cameraRun', info.get('datasetRun', run.name))
            if isinstance(owner, str) and owner < run.name:
                camera = discover(sibling_run(run, owner))
        if camera is not None:
            return dict(camera=camera, steps=steps, step=0, save_every=cadence)
        if 'batchParent' in info and discover(sibling_run(run, info['batchParent'])):
            # An extension can stop before it publishes its first matched checkpoint.
            return dict(retryBatch=True, steps=steps, step=0, save_every=cadence)
    except (OSError, RuntimeError, KeyError, TypeError, ValueError):
        return None


def try_lock(path):
    """Return an open, exclusively locked file, or None if another process holds it."""
    # Never unlink this inode. Closing the descriptor releases the OS lock, even on a crash.
    lock = path.open('a+b')
    try:
        if os.name == 'nt':
            import msvcrt
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as exc:
        lock.close()
        if exc.errno in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
            return None
        raise
    return lock


def run(capture, steps, compare, save_every=10000, resume=False, batch_seconds=None, continue_batch=False):
    if resume and compare:
        raise ValueError('--resume cannot be combined with --compare.')
    if sum((resume, compare, batch_seconds is not None, continue_batch)) > 1:
        raise ValueError('Choose only one of resume, compare, batch duration, or continue batch.')
    if batch_seconds is not None and (type(batch_seconds) is not int or batch_seconds < 1):
        raise ValueError('Batch duration must be a positive number of seconds.')
    lock = try_lock(capture / '.splat-training.lock')
    if lock is None:
        print('Training already active for this capture.', file=sys.stderr)
        raise SystemExit(75)
    with lock:
        source = camera_source = None
        batch_parent, batch_index = None, 1
        if resume or continue_batch:
            latest = max((p for p in capture.glob('training-*') if p.is_dir() and p.resolve() == p), default=None)
        if continue_batch:
            previous = batch_source(latest)
            if previous is None:
                raise ValueError('Latest run has no completed preview to extend.')
            batch_parent, batch_index = previous['parent'], previous['index']
            batch_seconds, steps, save_every = previous['seconds'], previous['steps'], previous['save_every']
        if resume:
            source = resume_source(latest)
            if source is None:
                raise ValueError('No resumable optimizer or camera checkpoint for the latest run.')
            camera_source = source.get('camera')
            steps = source['steps']
            if source['save_every'] is not None:
                save_every = source['save_every']
            info = json.loads((latest / 'progress.json').read_text(encoding='utf-8'))
            batch_seconds = info.get('batchSeconds')
            if batch_seconds is not None:
                batch_index = info['batchIndex']
                if 'batchParent' in info:
                    batch_parent = sibling_run(latest, info['batchParent'])
        run_dir = capture / datetime.now().strftime('training-%Y%m%d-%H%M%S-%f')
        run_dir.mkdir()
        progress = dict(state='running', stage='checking', step=source['step'] if source else 0,
                        total=steps * (2 if compare else 1), compare=compare, saveEvery=save_every, stopSupported=True,
                        stageDone=None, stageTotal=None, visualPass=False,
                        datasetRun=source['dataset'].parent.name if source and 'dataset' in source else run_dir.name,
                        message='Checking capture and CUDA pipeline dependencies.')
        if batch_seconds is not None:
            progress.update(batchSeconds=batch_seconds, batchIndex=batch_index)
            if batch_parent is not None:
                progress['batchParent'] = batch_parent.name
            if continue_batch:
                progress['parentRun'] = latest.name
            if resume:
                progress.update({k: info[k] for k in ('batchEnd', 'batchTotal') if k in info})
        if source:
            if 'dataset' in source:
                progress['checkpointRun'] = source['owner']
            elif camera_source is not None:
                progress['cameraRun'] = camera_source.run.name
            progress['parentRun'] = latest.name
        path = run_dir / 'progress.json'
        pending = path.with_suffix('.partial')
        events = run_dir / 'events.jsonl'
        history = progress['stageHistory'] = {}
        started = last_event = time.monotonic()

        def stage_key():
            prefix = 'visual-' if progress['visualPass'] and progress['stage'] in ('training', 'evaluating') else ''
            return prefix + progress['stage']

        def record(event, now, **overrides):
            nonlocal last_event
            entry = dict(at=datetime.utcnow().isoformat(timespec='milliseconds') + 'Z', stage=stage_key(),
                         event=event, elapsedSeconds=round(now - started, 3), done=progress['stageDone'],
                         total=progress['stageTotal'], step=progress['step'], message=progress['message'])
            entry.update(overrides)
            if event == 'failed' and 'failedCommand' in progress:
                entry['failedCommand'] = progress['failedCommand']
            if 'parentRun' in progress:
                entry['parentRun'] = progress['parentRun']
            with events.open('a', encoding='utf-8') as stream:
                stream.write(json.dumps(entry, separators=(',', ':')) + '\n')
            history[entry['stage']] = entry
            last_event = now

        def update(**changes):
            nonlocal started
            now = time.monotonic()
            transition = 'stage' in changes and changes['stage'] != progress['stage']
            if transition:
                record('finished', now)
                started = now
            if changes.get('stage', progress['stage']) != progress['stage']:
                progress.update(stageDone=None, stageTotal=None)
            progress.update(changes)
            if progress['state'] in ('failed', 'stopped', 'completed'):
                record(progress['state'], now)
            elif transition or stage_key() not in history:
                record('started', now)
            elif ('message' in changes or now - last_event >= 5 or
                  (progress['stageTotal'] is not None and progress['stageDone'] == progress['stageTotal'])):
                record('progress', now)
            pending.write_text(json.dumps(progress), encoding='utf-8')
            # An inspector read on Windows can briefly prevent replacing its open file.
            for attempt in range(6):
                try:
                    pending.replace(path)
                    return
                except PermissionError as exc:
                    if getattr(exc, 'winerror', None) not in (5, 32) or attempt == 5:
                        raise
                    time.sleep(.01)

        if source and not source.get('retryBatch'):
            reused = ['extracting', 'features', 'matching']
            if camera_source is None:
                reused += ['mapping', 'priors', 'prior-mapping']
            for stage in reused:
                record('reused', started, stage=stage, elapsedSeconds=0, message='Reused from checkpoint.')
        update()
        try:
            check_stop(run_dir / 'stop.request')
            if source and 'dataset' in source:
                (run_dir / 'telemetry').mkdir()
                train_cuda(run_dir, source['dataset'], steps, save_every, update, source=source)
            else:
                batch = dict(batch_seconds=batch_seconds, batch_index=batch_index,
                             batch_parent=batch_parent) if batch_seconds is not None else {}
                reconstruct(capture, run_dir, steps, compare, save_every, update, camera_source=camera_source, **batch)
        except StopRequested:
            update(state='stopped', message='Training stopped.')
            return
        except subprocess.CalledProcessError as exc:
            update(state='failed', message=getattr(exc, 'solver_reason', None) or
                   f'{Path(exc.cmd[0]).name} exited with status {exc.returncode}.',
                   failedCommand=list(map(str, exc.cmd)))
            raise
        except (Exception, KeyboardInterrupt) as exc:
            update(state='failed', message=str(exc) or type(exc).__name__)
            raise
        message = 'Training complete.'
        if batch_seconds is not None and progress['batchEnd'] < progress['batchTotal']:
            message = 'Preview ready. Choose Continue to add the next section.'
        update(state='completed', stage='complete', step=progress['total'], message=message)


def _capture_inputs(capture):
    try:
        session = json.loads((capture / 'session.json').read_text(encoding='utf-8-sig'))
    except FileNotFoundError:
        session = {}
    if not isinstance(session, dict):
        raise ValueError('session.json must contain an object')
    camera = session.get('camera')
    if camera is None:
        camera = {}
    elif not isinstance(camera, dict):
        raise ValueError('session.json camera must contain an object')

    frames, positions = {}, {}
    with (capture / 'frames.csv').open(newline='', encoding='utf-8-sig') as stream:
        reader = csv.DictReader(stream)
        fields = set(reader.fieldnames or ())
        if not {'frame', 'x', 'y', 'z'} <= fields or len(fields) != len(reader.fieldnames):
            raise ValueError('Invalid frames.csv header: need frame, x, y, z columns')
        timed = 'elapsed_ms' in fields
        previous = 0.0
        for i, row in enumerate(reader):
            try:
                index = int(row['frame'])
            except (ValueError, TypeError):
                index = -1
            if index != i:
                raise ValueError('Frame map is not contiguous from zero')
            elapsed = None
            if timed:
                try:
                    elapsed = float(row['elapsed_ms'])
                except (ValueError, TypeError):
                    elapsed = math.nan
                if not math.isfinite(elapsed) or elapsed < previous or (i == 0 and elapsed != 0):
                    raise ValueError(f'Invalid frames.csv elapsed_ms at frame {i}: expected a monotonic clock from zero')
                previous = elapsed
            name = f'{i + 1:06}.jpg'
            row['elapsed_ms'] = elapsed
            frames[name] = row
            xyz = [row[k] for k in 'xyz']
            if any(xyz):
                try:
                    position = [float(value) for value in xyz]
                except (ValueError, TypeError):
                    raise ValueError(f'Invalid frames.csv XYZ at frame {i}') from None
                if not all(map(math.isfinite, position)):
                    raise ValueError(f'Invalid frames.csv XYZ at frame {i}')
                positions[name] = position
    return camera, frames, positions


def _check_video_timing(video, frames, stop, *, require_clock=False):
    timed = next(iter(frames.values()))['elapsed_ms'] is not None
    if not timed and not require_clock:
        return  # Full capture with a legacy map can be checked by decoded frame count only.
    timestamps = []

    def packet(line):
        try:
            timestamp = float(line.strip()) * 1_000_000
        except ValueError:
            timestamp = math.nan
        if not math.isfinite(timestamp):
            raise ValueError('Video packet is missing a valid presentation timestamp')
        timestamps.append(round(timestamp))

    # One H.264 packet per frame; B-frames can arrive out of presentation order.
    run_child(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time',
               '-of', 'csv=p=0', video], stop, on_line=packet, stdout_progress=True)
    if len(timestamps) != len(frames):
        raise ValueError('Video packet count disagrees with capture map')
    timestamps.sort()
    origin = timestamps[0]
    elapsed = [(pts - origin) / 1000 for pts in timestamps]
    if timed:
        # Capture permits 1.001 ms of encoder rounding; CSV adds up to 0.5 ms.
        for i, (pts, row) in enumerate(zip(elapsed, frames.values())):
            if abs(pts - row['elapsed_ms']) > 1.501:
                raise ValueError(f'Video presentation timestamp disagrees with frames.csv elapsed_ms at frame {i}')
    return elapsed


def _camera_args(camera, first_image):
    degrees, axis = camera.get('fovDegrees'), camera.get('fovAxis')
    if degrees is None and axis is None:
        return []
    if type(degrees) not in (int, float) or not 0 < degrees < 180 or axis not in (None, 'horizontal', 'vertical'):
        raise ValueError('Invalid camera FOV degrees or axis')
    if axis is None:
        return []  # A game setting alone does not determine a focal length.
    from PIL import Image

    with Image.open(first_image) as image:
        width, height = image.size
    span = width if axis == 'horizontal' else height
    tangent = math.tan(math.radians(degrees) / 2)
    focal = span / (2 * tangent) if tangent > 0 else math.inf
    if not math.isfinite(focal) or focal <= 0:
        raise ValueError('Camera FOV does not yield a finite positive focal length')
    # Share this initialization across both mappers. Bundle adjustment still refines focal length.
    return ['--ImageReader.camera_params', f'{focal},{focal},{width / 2},{height / 2}']


def calibration_window(frames, positions, *, end=None, preview_times=None):
    """Select a continuous bend. Check longer prefixes only to explain a rejected first preview."""
    import numpy as np
    from splat_pose_geometry import MIN_TURN_SPREAD_M, turn_spread
    names = list(frames)
    end = len(names) if end is None else end
    valid_counts = [0]
    for name in names:
        valid_counts.append(valid_counts[-1] + (name in positions))

    def score(start, width):
        block = names[start:start + width]
        valid = [name for name in block if name in positions]
        if len(valid) < max(8, .8 * width):
            return -1
        xyz = np.asarray([positions[name] for name in valid])
        times = [frames[name]['elapsed_ms'] for name in valid]
        gaps = np.diff(times) if times[0] is not None else None
        if gaps is not None and (np.any(gaps > 330) or
                                 np.any(np.linalg.norm(np.diff(xyz, axis=0), axis=1) > .15 * gaps + 2)):
            return -1
        return turn_spread(xyz)

    width = grid_end = 0
    best = (-1, 0)

    def select(count):
        nonlocal width, grid_end, best
        size = min(120, max(8, 2 * count // 3))
        if size > count or valid_counts[count] < .8 * count:
            return None
        if width != size:
            width, grid_end, best = size, 0, (-1, 0)
        step = max(1, width // 4)
        limit = count - width
        while grid_end <= limit:
            best = max(best, (score(grid_end, width), -grid_end))
            grid_end += step
        value, neg_start = best
        if limit % step:
            value, neg_start = max(best, (score(limit, width), -limit))
        if value >= MIN_TURN_SPREAD_M:
            return names[-neg_start:-neg_start + width]

    chosen = select(end)
    if chosen is not None:
        return chosen
    reason = 'Calibration needs a continuous turn with synchronized positions and at least 1 m of lateral spread.'
    if preview_times is not None:
        while end < len(names):
            seconds = int(preview_times[end] // 1000) + 1
            end = bisect_left(preview_times, seconds * 1000, lo=end)
            if select(end) is not None:
                raise ValueError(f'{reason} Set New preview duration to {seconds} seconds and click Start preview.')
    raise ValueError(f'{reason} No qualifying window found. Check telemetry or record a section containing a turn.')


def _batch_extent(times, seconds, index, previous):
    """Return the exclusive frame count and effective index for a nonempty time window."""
    window = seconds * 1000
    if previous >= len(times) or bisect_left(times, (index - 1) * window) != previous:
        raise ValueError('Previous preview does not match the requested capture window.')
    # Jump over empty windows caused by recording stalls, not over any captured frames.
    index = max(index, int(times[previous] // window) + 1)
    return bisect_left(times, index * window), index


def _covers_new_frames(registered, new_frames):
    return len(registered & new_frames) >= math.ceil(.8 * len(new_frames))


def reconstruct(capture, run_dir, steps, compare, save_every, update, camera_source=None, *,
                batch_seconds=None, batch_index=1, batch_parent=None):
    import numpy as np
    import pycolmap
    from splat_video_match import match
    import splat_camera_checkpoint as checkpoints
    stop = run_dir / 'stop.request'
    check_stop(stop)

    identity = checkpoints.source_identity(capture)
    camera, frames, positions = _capture_inputs(capture)
    video = capture/'video.mkv'
    timed = bool(frames) and next(iter(frames.values()))['elapsed_ms'] is not None
    parent_source = None
    previous = 0
    new_frames = set()
    if batch_seconds is not None:
        if not frames:
            raise ValueError('Cannot preview an empty capture map.')
        if batch_parent is not None:
            parent_source = checkpoints.discover(batch_parent, capture)
            if parent_source is None or parent_source.identity != identity:
                raise ValueError('Previous preview has no verified camera checkpoint for this capture.')
            previous = parent_source.frame_count
        if camera_source is not None and camera_source.identity != identity:
            raise ValueError('Interrupted preview belongs to different capture inputs.')

        # The original CSV clock is verified once, before publishing the first matched prefix.
        if timed:
            if camera_source is None and parent_source is None:
                _check_video_timing(video, frames, stop)
            times = [row['elapsed_ms'] for row in frames.values()]
        else:
            times = _check_video_timing(video, frames, stop, require_clock=True)
            for row, elapsed in zip(frames.values(), times):
                row['elapsed_ms'] = elapsed
        total = len(frames)
        end, batch_index = _batch_extent(times, batch_seconds, batch_index, previous)
        if camera_source is not None and camera_source.frame_count != end:
            raise ValueError('Interrupted camera checkpoint does not match the requested preview.')
        update(batchEnd=end, batchTotal=total, batchIndex=batch_index)
        first_end, _ = _batch_extent(times, batch_seconds, 1, 0)
        calibration = calibration_window(frames, positions, end=first_end, preview_times=times)
        names = list(frames)[:end]
        frames = {name: frames[name] for name in names}
        positions = {name: positions[name] for name in names if name in positions}
        if previous:
            new_frames = set(names[previous:])
    else:
        calibration = list(frames) if compare else calibration_window(frames, positions)
    if len(positions) < 8 or len(positions) < .8*len(frames):
        raise ValueError('Need at least eight sampled poses and 80% telemetry coverage. Check frames.csv.')
    update(message=f'Validated capture map: {len(positions)} positions for {len(frames)} frames.')
    (run_dir/'sampling.json').write_text(json.dumps({'frame_stride': 1}))
    colmap = shutil.which('colmap') or str(Path(os.environ['LOCALAPPDATA'])/'RaceIQ/splat-tools/4.2.1/bin/colmap.exe')
    baseline = run_dir/'visual'; aided = run_dir/'telemetry'; images = baseline/'images'
    baseline.mkdir(); (baseline/'sparse').mkdir(parents=True); (aided/'sparse').mkdir(parents=True)

    def counts(done, total):
        update(stageDone=done, stageTotal=total)

    frame_count = len(frames) - previous
    frame_progress = limit_progress(counts)
    def frame_line(line):
        key, _, value = line.partition('=')
        if key == 'frame' and value.strip().isdigit():
            frame_progress(int(value), frame_count)

    # The recorder caps capture at 30 fps. Preserve each decoded frame and its native size.
    dbpath = run_dir/'poses.db'
    if camera_source is None:
        update(stage='extracting', stageDone=0, stageTotal=frame_count, message='Extracting source video frames.')
        if parent_source is not None:
            checkpoints.append_matched(parent_source, run_dir, capture, lambda: check_stop(stop))
        else:
            images.mkdir()
        batch_args = []
        if batch_seconds is None:
            _check_video_timing(video, frames, stop)
        else:
            if previous:
                batch_args += ['-vf', f'trim=start_frame={previous}']
            batch_args += ['-frames:v', str(frame_count), '-start_number', str(previous + 1)]
        run_child(['ffmpeg','-loglevel','error','-xerror','-nostdin','-n','-progress','pipe:1','-i',video,
                   '-map','0:v:0','-fps_mode','passthrough','-q:v','2',*batch_args,images/'%06d.jpg'],
                  stop, on_line=frame_line, stdout_progress=True)
        if len(list(images.glob('*.jpg'))) != len(frames):
            raise ValueError('Video frame count disagrees with capture map')
    dbargs = ['--database_path',dbpath]
    def col(*args, on_line=None):
        run_child([colmap,*args], stop, cwd=run_dir, on_line=on_line)

    feature_progress = limit_progress(counts)
    def feature_line(line):
        processed = re.search(r'Processed file \[(\d+)/(\d+)\]', line)
        if processed:
            done, total = map(int, processed.groups())
            if total == frame_count:
                feature_progress(done, total)

    if camera_source is None:
        update(stage='features', message='Extracting image features.')
        if previous:
            tail_list = run_dir/'batch-images.txt'
            tail_list.write_text('\n'.join(sorted(new_frames)) + '\n', encoding='utf-8')
            with pycolmap.Database.open(dbpath) as db:
                shared_camera, = db.read_all_cameras()
            feature_args = ['--image_list_path', tail_list, '--ImageReader.existing_camera_id',
                            str(shared_camera.camera_id)]
        else:
            feature_args = _camera_args(camera, images/'000001.jpg')
        col('feature_extractor',*dbargs,'--image_path',images,'--ImageReader.camera_model','PINHOLE',
            '--ImageReader.single_camera','1',*feature_args,'--FeatureExtraction.use_gpu','1', on_line=feature_line)
        update(stage='matching', message='Matching new frames with the prior preview.' if previous else
               'Matching frames across the recording.')
        match(colmap, dbpath, invoke=lambda cmd, on_line: run_child(cmd, stop, on_line=on_line),
              progress=limit_progress(counts), start_index=previous, positions=positions, frames=frames)
        matched = checkpoints.publish_matched(run_dir, capture, identity, lambda: check_stop(stop))
        update(message='Verified matches and extracted frames checkpointed.')
    else:
        matched = checkpoints.restore_matched(camera_source, run_dir, capture, lambda: check_stop(stop))

    calibration_list = run_dir/'calibration-images.txt'
    calibration_list.write_text('\n'.join(calibration) + '\n', encoding='utf-8')
    saved_models = {}
    for stage, expected in (('visual', calibration), ('telemetry', frames)):
        if camera_source is not None:
            saved_models[stage] = checkpoints.reusable_model(camera_source, stage, pycolmap, image_names=expected,
                                                              min_images=max(8, math.ceil(.8 * len(expected))))
        if not saved_models.get(stage) and parent_source is not None:
            saved_models[stage] = checkpoints.reusable_model(parent_source, stage, pycolmap, image_names=expected,
                                                              seed_only=True, target=matched)
            if not saved_models[stage]:
                raise ValueError(f'Previous preview has no compatible {stage} seed model.')
    if not all(saved_models.get(s) and saved_models[s][1] for s in ('visual', 'telemetry')):
        checkpoints.open_working_db(matched, run_dir, lambda: check_stop(stop))

    def map_cameras(command, stage, sparse, expected, *options, seed=None, required=None):
        saved = saved_models.get(stage)
        if saved and saved[1]:
            path = checkpoints.restore_model(saved[0], sparse)
            rec = pycolmap.Reconstruction(path)
            if required and not _covers_new_frames({im.name for im in rec.images.values()}, required):
                raise ValueError('Saved preview camera model does not cover newly added frames.')
            checkpoints.publish_model(run_dir, stage, path)
            update(message=f'Reused validated {stage} camera model.')
            return rec
        if saved:
            update(message=f'Continuing {stage} camera registration from a verified sparse seed.')
            print(f'Continuing {stage} from native camera model: {saved[0]}', flush=True)
            seed = saved[0]
        total = len(expected)
        output = sparse/'0' if seed else sparse
        output.mkdir(parents=True, exist_ok=True)
        last = 0
        adjusting = False
        reason = None
        def registered(line):
            nonlocal last, adjusting, reason
            if 'No good initial image pair found' in line or 'Discarding reconstruction due to bad initial pair' in line:
                reason = 'COLMAP: No good initial image pair found. Check visual overlap and camera motion.'
            elif re.match(r'^[EF]\d', line) and 'Failed to create any sparse model' not in line:
                reason = line.partition('] ')[2].strip() or line.strip()
            if 'Retriangulation and Global bundle adjustment' in line:
                adjusting = True
                update(message='Retriangulation and global bundle adjustment; solver percentage unavailable.')
            found = re.search(r'\bnum_reg_frames=(\d+)\)', line)
            if found:
                reason = None  # An earlier rejected pair does not explain a later registration failure.
                if adjusting:
                    adjusting = False
                    update(message='Registering cameras after bundle adjustment.')
                count = int(found[1])
                if count != last and count <= total:
                    counts(count, total)
                    last = count
        try:
            col(command, *dbargs, '--image_path', images, '--output_path', output,
                *checkpoints.mapper_args(run_dir, stage, resume=seed, frame_count=total), *options, on_line=registered)
        except subprocess.CalledProcessError as exc:
            exc.solver_reason = reason or f'COLMAP {command} failed (exit {exc.returncode}). See the training log.'
            raise
        models = list(sparse.glob('*/images.bin'))
        # COLMAP can retain a small seed alongside a later model covering every frame.
        full = None
        for path in models:
            rec = pycolmap.Reconstruction(path.parent)
            names = {im.name for im in rec.images.values()}
            covered = rec.num_reg_images() >= max(8, .8 * total) if len(models) == 1 else len(names) == total
            if required:
                covered = covered and _covers_new_frames(names, required)
            if covered and names.issubset(expected) and rec.num_points3D() >= 4 and rec.is_valid():
                if full is not None:
                    raise ValueError(f'Multiple full reconstructions in {sparse}; refusing ambiguous camera poses.')
                full = path.parent, rec
        if full is None:
            if required:
                raise ValueError('Could not extend one connected camera model over at least 80% of the new frames.')
            raise ValueError(f'Expected one connected model in {sparse}; inspect capture overlap.')
        chosen, rec = full
        for path in models:
            if path.parent != chosen:
                path.parent.rename(sparse.parent / f'partial-model-{path.parent.name}')
        if chosen.name != '0':
            chosen.rename(sparse/'0')
        checkpoints.publish_model(run_dir, stage, sparse/'0')
        update(stageDone=rec.num_reg_images(), stageTotal=total,
               message=f'Validated {rec.num_reg_images()} registered cameras and {rec.num_points3D()} sparse points.')
        return rec
    update(stage='mapping', stageDone=0, stageTotal=len(calibration),
           message='Registering the visual comparison.' if compare else 'Calibrating cameras on a continuous turn.')
    visual = map_cameras('mapper', 'visual', baseline/'sparse', calibration,
                         '--Mapper.image_list_path', calibration_list)
    from splat_pose_geometry import prepare_priors, refine_orientations
    views = sorted((im for im in visual.images.values() if im.name in positions), key=lambda im: im.name)
    if len(views) < max(8, .8 * len(calibration)):
        raise ValueError('Too few synchronized views registered. No priors applied.')
    update(stage='priors', message='Checking telemetry positions and orientations against visual cameras.')
    camera_positions, targets, flip, p90, orientation, mount_offset = prepare_priors(views, positions, frames, camera)
    print(f'Visual/telemetry trajectory discrepancy (p90): {p90:.2f} m', flush=True)
    sigma = max(3, p90)
    # An uncorrected chassis centre has additional uncertainty if a mount offset is known.
    uncorrected_variance = (sum(v*v for v in mount_offset['metres'].values())
                            if mount_offset['status'] == 'applied' else 0)
    flip_array = np.asarray(flip)
    prior_progress = limit_progress(counts)
    if not (saved_models.get('telemetry') and saved_models['telemetry'][1]):
        with pycolmap.Database.open(dbpath) as db:
            prior_images = db.read_all_images()
            prior_progress(0, len(prior_images))
            for done, image in enumerate(prior_images, 1):
                check_stop(stop)
                if image.name in camera_positions:
                    prior = pycolmap.PosePrior()
                    prior.corr_data_id = image.data_id
                    prior.position = flip_array * camera_positions[image.name]
                    variance = sigma**2 + (0 if image.name in targets else uncorrected_variance)
                    prior.position_covariance = np.eye(3) * variance
                    prior.coordinate_system = pycolmap.PosePriorCoordinateSystem.CARTESIAN
                    db.write_pose_prior(prior)
                prior_progress(done, len(prior_images))
    update(message=f'Telemetry trajectory p90 discrepancy: {p90:.2f} m; orientation: {orientation["status"]}.')
    update(stage='prior-mapping', stageDone=0, stageTotal=len(frames), message='Registering cameras in the current telemetry model.')
    raw = aided/'mapped'
    raw.mkdir()
    constrained = map_cameras('pose_prior_mapper', 'telemetry', raw, frames,
                              '--use_robust_loss_on_prior_position','1',
                              seed=None if compare else baseline/'sparse/0', required=new_frames)
    if constrained.num_reg_images() < .8 * len(frames):
        raise ValueError('Prior mapper lost too many views')
    # Check full-lap consistency; a local calibration cannot detect drift elsewhere.
    full_views = sorted((im for im in constrained.images.values() if im.name in positions), key=lambda im: im.name)
    if len(full_views) < max(8, .8 * len(frames)):
        raise ValueError('Too few synchronized views in the final camera model.')
    full_p90 = p90
    reference_model = visual
    if not compare:
        _, targets, _, full_p90, orientation, _ = prepare_priors(full_views, positions, frames, camera)
        reference_model = constrained
    if targets:
        update(stageDone=None, stageTotal=None, message='Checking aided camera rotations against sparse observations.')
        orientation.update(refine_orientations(pycolmap, constrained, reference_model, targets, lambda: check_stop(stop)))
        if orientation['status'] == 'applied':
            if not constrained.is_valid():
                orientation.update(status='fallback', reason='refined sparse model failed consistency checks', refined_views=0)
                del orientation['max_correction_deg']
                constrained = pycolmap.Reconstruction(raw/'0')
            else:
                constrained.update_point_3d_errors()
    (aided/'sparse/0').mkdir()
    constrained.write(aided/'sparse/0')
    (aided/'images').mkdir()
    for image in images.iterdir():
        check_stop(stop)
        os.link(image,aided/'images'/image.name)
    report = {'registered_visual': visual.num_reg_images(), 'registered_aided': constrained.num_reg_images(),
              'visual_input_frames': len(calibration), 'visual_comparison': compare, 'full_trajectory_p90_m': full_p90,
              'p90_m': p90, 'prior_sigma_m': sigma, 'game_axis_multiplier': flip, 'orientation': orientation,
              'mount_offset': mount_offset, 'frame_times_verified': timed,
              'fov': {'degrees': camera.get('fovDegrees'), 'axis': camera.get('fovAxis')}}
    report_path = run_dir/'registration.json'
    report_path.write_text(json.dumps(report, indent=2))
    print(report, flush=True)
    metrics = train_cuda(run_dir, aided, steps, save_every, update)
    if compare:
        if {i.name for i in visual.images.values()}!={i.name for i in constrained.images.values()}:
            raise ValueError('Registered image sets differ; refusing unmatched quality comparison')
        reference = train_cuda(run_dir, baseline, steps, save_every, update, visual=True)
        if metrics['heldout_names'] != reference['heldout_names']: raise ValueError('Different holdout frames')
        report['psnr_delta_db']=metrics['heldout_psnr_db']-reference['heldout_psnr_db']
        report_path.write_text(json.dumps(report, indent=2))
    print('Open in Brush:', aided/'result/scenery.ply')


def train_cuda(run_dir, dataset, steps, save_every, update, *, source=None, visual=False):
    stop = run_dir / 'stop.request'
    check_stop(stop)
    out = run_dir / ('visual' if visual else 'telemetry') / 'result'
    label = 'visual-only' if visual else 'telemetry-aided'
    offset = steps if visual else 0
    start = source['step'] if source else 0
    update(stage='training', step=offset + start, stageDone=start, stageTotal=steps, visualPass=visual,
           message=f'Training {label} splat on CUDA.')
    cmd = [sys.executable, '-u', HERE/'splat-cuda-train.py', dataset, out, '--stop-file', stop,
           '--steps', str(steps), '--save-every', str(save_every)]
    if source:
        cmd.extend(['--resume', source['checkpoint']])
    # One process owns progress.json. Forward trainer output without buffering a full training log.
    with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors='replace') as child:
        last_line = ''
        evaluating = False
        try:
            for line in child.stdout:
                print(line, end='', flush=True)
                if line.strip():
                    last_line = line.strip()
                if line.startswith(('CUDA ', 'Snapshot:', 'Resumed step:')):
                    update(message=line.strip()[:300])
                if line.startswith('Evaluated views: '):
                    done, total = map(int, line.split(':', 1)[1].split())
                    if not evaluating:
                        evaluating = True
                        update(stage='evaluating', step=offset + steps, stageDone=done, stageTotal=total,
                               message=f'Evaluating {label} held-out views.')
                    else:
                        update(stageDone=done, stageTotal=total)
                elif not evaluating and line.startswith(('Training step: ', 'Resumed step: ')):
                    step = int(line.split(':', 1)[1])
                    update(step=offset + step, stageDone=step)
            code = child.wait()
            if code == 76:
                check_stop(stop)
            if code:
                raise RuntimeError(f'{label} CUDA trainer failed: {last_line or f"exit code {code}"}')
        finally:
            if child.poll() is None:
                child.kill()
    return json.loads((out/'metrics.json').read_text())


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('capture', type=Path)
    parser.add_argument('--steps', type=int, default=20000)
    parser.add_argument('--save-every', type=int, default=10000, help='Steps between inspection snapshots; 0 disables them')
    parser.add_argument('--batch-seconds', type=int, metavar='N', help='Train a preview on the first N seconds, then stop')
    parser.add_argument('--continue-batch', action='store_true', help='Extend the latest completed preview by one batch')
    parser.add_argument('--compare', action='store_true')
    parser.add_argument('--resume', action='store_true', help='Continue the latest interrupted run from an optimizer or camera checkpoint')
    args = parser.parse_args()
    if args.resume and args.compare: parser.error('--resume cannot be combined with --compare')
    if args.steps < 1: parser.error('Steps must be positive')
    if args.save_every < 0: parser.error('--save-every must be nonnegative')
    run(args.capture.resolve(), args.steps, args.compare, args.save_every, resume=args.resume,
        batch_seconds=args.batch_seconds, continue_batch=args.continue_batch)
