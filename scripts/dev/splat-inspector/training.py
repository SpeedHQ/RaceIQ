"""Coordinate local training launches and expose only published inspection artifacts."""

import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import quote


PIPELINE = Path(__file__).resolve().parents[1] / 'splat-process.py'


def regular(path):
    return path.is_file() and path.resolve() == path


def state(name, stage, total, message, step=0):
    return dict(state=name, stage=stage, step=step, total=total, message=message)


def final_label(data):
    end = data.get('batchEnd')
    return f'Preview through frame {end:,}' if type(end) is int else 'Final model'


def extension_progress(result, original_steps):
    snapshots = result / 'snapshots'
    if not snapshots.is_dir() or snapshots.resolve() != snapshots:
        return None
    latest = None
    for folder in snapshots.iterdir():
        match = re.fullmatch(r'(?:step-(\d{6,})|\.step-(\d{6,})\.partial)', folder.name)
        if not match:
            continue
        target = int(match[1] or match[2])
        if target <= original_steps or (latest and target < latest['total']):
            continue
        marker = folder / 'extension.json'
        try:
            report = json.loads(marker.read_text(encoding='utf-8')) if regular(marker) else {}
            start = report.get('start', original_steps)
            if match[1]:
                if not all(regular(folder / name) for name in ('metrics.json', 'scenery.ply', 'heldout-preview.png')):
                    continue
                step, phase = target, 'Complete'
            else:
                step, phase = report.get('step'), report.get('phase')
                if report.get('total') != target or phase not in ('Training', 'Evaluating', 'Stopped'):
                    continue
            if type(start) is int and type(step) is int and 0 <= start <= step <= target and start < target:
                latest = dict(start=start, step=step, total=target, phase=phase)
        except (OSError, ValueError, AttributeError):
            continue  # The publishing rename can race a status request.
    return latest


def log_lines(path):
    if not regular(path):
        return []
    with path.open('rb') as stream:
        stream.seek(max(0, os.fstat(stream.fileno()).st_size - 4096))
        lines = stream.read(4096).decode('utf-8', errors='replace').splitlines()
    return [line.strip()[-300:] for line in lines if line.strip()]


def stage_rows(info, data):
    stages = [('checking', 'Check capture'), ('extracting', 'Extract video frames'),
              ('features', 'Extract image features'), ('matching', 'Match frames'),
              ('mapping', 'Reconstruct visual cameras'), ('priors', 'Apply telemetry priors'),
              ('prior-mapping', 'Reconstruct cameras with telemetry'), ('training', 'Train splat'),
              ('evaluating', 'Evaluate held-out views')]
    if data.get('compare'):
        stages += [('visual-training', 'Train visual-only splat'), ('visual-evaluating', 'Evaluate visual-only splat')]
    state, stage = info['state'], info['stage']
    steps = info['total'] // (2 if data.get('compare') else 1)
    if data.get('visualPass') and stage in ('training', 'evaluating'):
        stage = 'visual-' + stage
    current = next((i for i, (key, _) in enumerate(stages) if key == stage), -1)
    reused = set()
    if 'cameraRun' in data or 'checkpointRun' in data:
        reused.update(('extracting', 'features', 'matching'))
    if 'checkpointRun' in data:
        reused.update(('mapping', 'priors', 'prior-mapping'))
    rows = []
    for i, (key, label) in enumerate(stages):
        done, total = 0, 1
        if key in reused:
            status, done = 'Reused', 1
        elif state == 'completed' or i < current:
            status, done = 'Complete', 1
        elif i == current:
            status = {'failed': 'Failed', 'stopped': 'Stopped'}.get(state, 'Running')
            if key in ('training', 'visual-training'):
                total = steps
                done = max(0, min(steps, info['step'] - (steps if key == 'visual-training' else 0)))
            else:
                done, total = data.get('stageDone'), data.get('stageTotal')
        else:
            status = 'Pending'
        rows.append(dict(id=key, label=label, status=status, done=done, total=total,
                         lastEvent=data.get('stageHistory', {}).get(key)))
    return rows


class Training:
    def __init__(self, root, source, assets, steps, save_every):
        self.root, self.assets = root, assets
        self.monitor = None
        self.steps, self.save_every = steps, save_every
        self.frame_count = 0
        self.legacy = next((d for d in sorted(root.glob('all-laps-*'), reverse=True)
                            if regular(d / 'result/metrics.json') and regular(d / 'result/scenery.ply')), None)
        self.capture_video = self.legacy is None and source == root / 'video.mkv'
        pipeline = runpy.run_path(str(PIPELINE))
        self.try_lock, self.resume_source = pipeline['try_lock'], pipeline['resume_source']
        self.batch_source = pipeline['batch_source']
        self.pipeline_lock = root / '.splat-training.lock'
        self.launch_lock = root / '.splat-inspector-launch.lock'
        self.intent = root / '.splat-inspector-launch.json'

    @property
    def eligible(self):
        return self.capture_video and regular(self.root / 'video.mkv') and regular(self.root / 'frames.csv')

    def runs(self):
        return (d for d in self.root.glob('training-*') if d.is_dir() and d.resolve() == d)

    def latest(self):
        return self.legacy or max(self.runs(), default=None)

    def acquire(self, path):
        if path.resolve() != path or (path.exists() and not path.is_file()):
            raise ValueError(f'Unsafe lock file: {path.name}')
        return self.try_lock(path)

    def busy(self, path):
        if not path.exists() and not path.is_symlink():
            return False
        lock = self.acquire(path)
        if lock is None:
            return True
        lock.close()
        return False

    def record(self, previous, status, message, log, checkpoint):
        # A fresh inspector can distinguish a launch failure from an older successful run.
        with tempfile.NamedTemporaryFile('w', dir=self.root, delete=False, encoding='utf-8') as stream:
            tmp = Path(stream.name)
            json.dump(dict(previous=previous, state=status, message=message, log=log.name,
                           step=checkpoint['step'] if checkpoint else 0,
                           total=checkpoint['steps'] if checkpoint else self.steps), stream)
        try:
            os.replace(tmp, self.intent)
        finally:
            tmp.unlink(missing_ok=True)

    def start(self, *, resume=False, batch_seconds=None, continue_batch=False):
        if self.monitor:
            return 409, 'This inspector monitors a separately launched trainer.'
        if not self.eligible:
            return 400, 'Training requires a capture with video.mkv and frames.csv.'
        # The pipeline owns its lock. This second lock covers the gap before its Python starts.
        guard = self.acquire(self.launch_lock)
        if guard is None:
            return 409, 'Training already started for this capture.'
        try:
            if self.busy(self.pipeline_lock):
                return 409, 'Training already started for this capture.'
            run = self.latest()
            checkpoint = self.resume_source(run) if resume and run else None
            if resume and not checkpoint:
                return 409, 'No interrupted run with a resumable checkpoint for this capture.'
            if continue_batch and not self.batch_source(run):
                return 409, 'No completed preview with remaining footage for this capture.'
            previous = run.name if run else None
            output = tempfile.NamedTemporaryFile('wb', dir=self.root, prefix='.splat-training-', suffix='.log', delete=False)
            log = Path(output.name)
            try:
                with output:
                    message = 'Starting the training pipeline.'
                    if checkpoint:
                        message = ('Resuming camera reconstruction.' if 'camera' in checkpoint or checkpoint.get('retryBatch')
                                   else 'Resuming training.')
                    elif continue_batch:
                        message = 'Extending the training preview.'
                    elif batch_seconds is not None:
                        message = f'Starting a {batch_seconds}-second training preview.'
                    self.record(previous, 'starting', message, log, checkpoint)
                    args = [sys.executable, '-u', PIPELINE, self.root, '--steps', str(self.steps),
                            '--save-every', str(self.save_every)]
                    if resume:
                        args.append('--resume')
                    elif continue_batch:
                        args.append('--continue-batch')
                    elif batch_seconds is not None:
                        args.extend(('--batch-seconds', str(batch_seconds)))
                    child = subprocess.Popen(args, stdin=subprocess.DEVNULL,
                                             stdout=output, stderr=subprocess.STDOUT, start_new_session=os.name != 'nt',
                                             creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)
            except OSError as exc:
                self.record(previous, 'failed', str(exc), log, checkpoint)
                return 400, str(exc)

            def supervise(owned):
                with owned:
                    code = child.wait()
                    if self.latest() == run:
                        detail = (log_lines(log) or ['No progress was published.'])[-1]
                        self.record(previous, 'failed', f'Pipeline exited with code {code}. {detail}', log, checkpoint)

            threading.Thread(target=supervise, args=(guard,), daemon=True).start()
            guard = None  # Supervisor now owns the launch lock, even if the browser closes.
            return 202, None
        finally:
            if guard is not None:
                guard.close()

    def stop(self):
        if self.monitor:
            return 409, 'This inspector monitors a separately launched trainer.'
        if not self.eligible:
            return 400, 'This recording is read-only.'
        run = self.latest()
        if not run or not self._status(run)['canStop'] or self.latest() != run:
            return 409, 'No active training run to stop, or a stop was already requested.'
        # Exclusive creation neither follows an existing link nor overwrites a previous request.
        try:
            with (run / 'stop.request').open('xb'):
                pass
        except FileExistsError:
            return 409, 'Stop already requested for this run.'
        return 202, None

    def models(self, run, result, finished, *, label='Final model', include_snapshots=True):
        checkpoints = []
        snapshots = result / 'snapshots'
        folders = []
        if include_snapshots and snapshots.is_dir() and snapshots.resolve() == snapshots:
            for folder in snapshots.iterdir():
                if re.fullmatch(r'step-[0-9]{6,}', folder.name):
                    folders.append((int(folder.name[5:]), folder))
        choices = [(folder.name, f'Step {step:,}', folder) for step, folder in sorted(folders)]
        if finished:
            choices.append(('final', label, result))
        for key, label, folder in choices:
            ply, preview = folder / 'scenery.ply', folder / 'heldout-preview.png'
            if not (regular(ply) and regular(preview)):
                continue
            ident = f'{quote(run.name, safe="")}/{key}'
            url = f'/training-assets/{ident}'
            self.assets[f'{url}/scenery.ply'] = ply
            self.assets[f'{url}/heldout-preview.png'] = preview
            checkpoints.append(dict(id=ident, label=label, ply=f'{url}/scenery.ply',
                                    cameras=f'{url}/cameras.json', preview=f'{url}/heldout-preview.png'))
        return checkpoints

    def published_models(self, run, result, finished, data):
        batches = [self.models(run, result, finished, label=final_label(data))]
        if self.legacy:
            return batches[0]
        # Keep ancestor snapshots and all completed previews, even across a fresh start.
        parent = data.get('parentRun')
        for previous in sorted((d for d in self.runs() if d.name < run.name), reverse=True):
            ancestor = previous.name == parent and re.fullmatch(r'training-[A-Za-z0-9_-]+', previous.name)
            result = previous / 'telemetry/result'
            complete = regular(result / 'metrics.json')
            if not ancestor and not complete:
                continue
            progress = previous / 'progress.json'
            try:
                info = json.loads(progress.read_text(encoding='utf-8')) if regular(progress) else {}
            except (OSError, ValueError):
                info = {}
            if not isinstance(info, dict):
                info = {}
            preview = complete and info.get('state') == 'completed' and type(info.get('batchSeconds')) is int
            if ancestor or preview:
                batch = self.models(previous, result, preview, label=final_label(info), include_snapshots=ancestor)
                for item in batch:
                    item['label'] += f' ({previous.name})'
                batches.append(batch)
            if ancestor:
                parent = info.get('parentRun')
        return [item for batch in reversed(batches) for item in batch]

    def status(self):
        if self.monitor:
            output, camera_run = self.monitor
            marker = output / 'extension.json'
            if not regular(marker):
                raise ValueError('Missing managed trainer progress.')
            report = json.loads(marker.read_text(encoding='utf-8'))
            phase, step, total = report['phase'], report['step'], report['total']
            finished = regular(output / 'metrics.json')
            name = 'completed' if finished else 'stopped' if phase == 'Stopped' else 'running'
            stage = 'evaluating' if phase == 'Evaluating' else 'training'
            message = f'{output.name} · external trainer (monitor only)'
            if name == 'running' and phase == 'Training' and time.time() - marker.stat().st_mtime > 120:
                name = 'unknown'
                message += ' · no recent progress; trainer activity unconfirmed'
            info = state(name, stage, total, message, step)
            return dict(**info, eligible=False, busy=name == 'running', canContinue=False, canResume=False,
                        canStop=False, journal=None, extension={**report, 'phase': 'Complete' if finished else
                        'Unconfirmed' if name == 'unknown' else phase}, stages=[],
                        checkpoints=self.models(camera_run, output, finished))
        return self._status(self.latest())

    def _status(self, run):
        eligible = bool(self.eligible)
        active = not self.legacy and self.busy(self.pipeline_lock)
        launching = not self.legacy and self.busy(self.launch_lock)
        result = run / ('result' if self.legacy else 'telemetry/result') if run else None
        metrics = result / 'metrics.json' if result else None
        finished = False
        steps = 0
        if metrics and regular(metrics):
            try:
                steps = int(json.loads(metrics.read_text(encoding='utf-8'))['steps'])
                finished = regular(result / 'scenery.ply') and regular(result / 'heldout-preview.png')
            except (KeyError, TypeError, ValueError):
                pass  # Older trainers wrote the completion marker in place.

        launch = None
        intent = None
        if not self.legacy and regular(self.intent):
            intent = json.loads(self.intent.read_text(encoding='utf-8'))
            if intent['previous'] == (run.name if run else None):
                launch = state(intent['state'], 'Launch', intent['total'], intent['message'], intent.get('step', 0))
                if launch['state'] == 'starting' and not launching and not active:
                    launch.update(state='failed', message='Training stopped before publishing progress.')
        can_stop = False
        progress = run / 'progress.json' if run and not self.legacy else None
        data = json.loads(progress.read_text(encoding='utf-8')) if progress and regular(progress) else {}
        if launch:
            info = launch
        elif data:
            info = {key: data[key] for key in ('state', 'stage', 'step', 'total', 'message')}
            if info['state'] in ('starting', 'running'):
                if not active:
                    # A successful run may have just published completion and released the lock.
                    data = json.loads(progress.read_text(encoding='utf-8'))
                    info = {key: data[key] for key in info}
                    if info['state'] in ('starting', 'running'):
                        info.update(state='failed', message='Pipeline stopped before completing this run.')
                else:
                    can_stop = eligible and data.get('stopSupported') is True
                    marker = run / 'stop.request'
                    if can_stop and (marker.exists() or marker.is_symlink()):
                        if not regular(marker):
                            raise ValueError('Unsafe stop request file.')
                        info['message'] = 'Stop requested. Waiting for the pipeline to stop.'
                        can_stop = False
                    elif intent and launching:
                        name = intent.get('log', '')
                        if re.fullmatch(r'\.splat-training-[a-zA-Z0-9_-]+\.log', name):
                            lines = log_lines(self.root / name)
                            if lines:
                                info['message'] += ' · Last output: ' + lines[-1]
                            # Already-running pipelines predate per-model registration counters.
                            if info['stage'] in ('mapping', 'prior-mapping') and data.get('stageTotal') is None:
                                for line in reversed(lines):
                                    if 'trajectory discrepancy' in line or 'Loading database' in line:
                                        break
                                    count = re.search(r'\bnum_reg_frames=(\d+)\)', line)
                                    if count and int(count[1]) <= self.frame_count:
                                        data.update(stageDone=int(count[1]), stageTotal=self.frame_count)
                                        break
        elif finished:
            info = state('completed', 'Complete', steps, 'Training complete.', steps)
        elif run:
            info = state('starting' if active else 'failed', 'Pipeline', self.steps,
                         'Waiting for training progress.' if active else 'No completed model or live progress for this run.')
        else:
            info = state('idle', 'Idle', self.steps, 'Ready to train.' if self.eligible else
                         'Read-only recording. Training requires video.mkv and frames.csv.')
        available = eligible and run is not None and not (active or launching)
        can_resume = (available and info['state'] not in ('starting', 'running', 'completed')
                      and bool(self.resume_source(run)))
        end, total = data.get('batchEnd'), data.get('batchTotal')
        can_continue = (available and finished and data.get('state') == 'completed'
                        and type(end) is int and type(total) is int and 0 < end < total
                        and bool(self.batch_source(run)))
        batch = {key: data[key] for key in ('batchSeconds', 'batchEnd', 'batchTotal', 'parentRun')
                 if not launch and key in data}
        journal = None
        if run and not launch and regular(run / 'events.jsonl'):
            journal = f'/logs/{quote(run.name)}/events.jsonl'
            self.assets[journal] = run / 'events.jsonl'
        return dict(**info, **batch, eligible=eligible, busy=active or launching,
                    extension=extension_progress(result, steps) if finished else None,
                    canContinue=can_continue, canResume=can_resume, canStop=can_stop, journal=journal,
                    stages=stage_rows(info, {} if launch else data) if eligible else [],
                    checkpoints=self.published_models(run, result, finished, data) if run else [])
