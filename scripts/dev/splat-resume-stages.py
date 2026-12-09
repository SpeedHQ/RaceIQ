"""Recover a stopped all-laps run into a new sibling directory, never in place.

RUN contains dataset/images, mapping.db (capped) and full.db (uncapped).
Choose the last good stage explicitly. --artifacts defaults to RUN; point it at
an earlier recovery output to use its checkpoints. Keep RUN and all referenced
images/models in place. Native checkpoints require the same patched COLMAP.
Training checkpoints must be trusted local files (PyTorch pickle).
"""
import argparse
from contextlib import closing, contextmanager
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile


NATIVE = ('rotation', 'tracks', 'positioning', 'ba', 'refinement')
TRAINER = Path(__file__).with_name('splat-cuda-train.py').resolve()


@contextmanager
def exclusive_recovery(run):
    # OS releases the byte-range lock even after a crash. Keep the lock inode.
    key = hashlib.sha256(os.fsencode(os.path.normcase(str(run)))).hexdigest()
    with (Path(tempfile.gettempdir()) / f'raceiq-splat-{key}.lock').open('a+b') as f:
        try:
            if os.name == 'nt':
                import msvcrt
                f.seek(0)
                msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as e:
            raise ValueError(f'Another recovery owns {run}') from e
        yield


def require_stopped(roots, images, producer_pid):
    # The original inline Python launcher did not take our lock. Its stage log
    # is open for writing even while the child uses other paths or a junction.
    if os.name == 'nt':
        import _winapi
        for root in roots:
            for log in root.glob('*.log'):
                try:
                    h = _winapi.CreateFile(str(log), 0x80000000, 1 | 4, 0, 3, 0, 0)
                except PermissionError as e:
                    raise ValueError(f'Log is in use or unreadable: {log}') from e
                _winapi.CloseHandle(h)
        command = ("$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); "
                   "$p=Get-CimInstance Win32_Process; "
                   "ConvertTo-Json -Compress -InputObject @($p | Select-Object ProcessId,Name,CommandLine)")
        data = json.loads(subprocess.check_output(['powershell.exe', '-NoProfile', '-NonInteractive',
                                                   '-Command', command], encoding='utf-8'))
        processes = ((p['ProcessId'], p['Name'], p['CommandLine'] or '') for p in data)
    else:
        proc = Path('/proc')
        if not (proc/'self/cmdline').exists():
            raise ValueError('Cannot verify stopped producers: Windows or Linux /proc required')

        def commands():
            for p in proc.glob('[0-9]*'):
                try:
                    cmd = os.fsdecode((p/'cmdline').read_bytes()).split('\0')
                    name = Path(cmd[0]).name
                    if int(p.name) != producer_pid and not name.lower().startswith(('colmap', 'python')):
                        continue
                    cwd = (p/'cwd').readlink()
                    args = [os.path.normpath(cwd / a) if a and not a.startswith('-') else a for a in cmd]
                    yield int(p.name), name, ' '.join(args)
                except (PermissionError, FileNotFoundError, ProcessLookupError):
                    if producer_pid == int(p.name):
                        raise ValueError(f'Producer PID {producer_pid} is still present')
        processes = commands()
    prefixes = [os.path.normcase(str(root)).replace('\\', '/') for root in (*roots, images)]
    for pid, name, cmd in processes:
        if pid == os.getpid():
            continue
        # Windows venv's python.exe redirector waits for its base interpreter
        # with the same CLI. It is not a competing producer for this recovery.
        if (os.name == 'nt' and pid == os.getppid() and pid != producer_pid
                and name.lower() == 'python.exe' and Path(__file__).name in cmd):
            continue
        if pid == producer_pid:
            raise ValueError(f'Producer PID {pid} is still present')
        if name.lower().startswith(('colmap', 'python')):
            text = os.path.normcase(cmd).replace('\\', '/')
            if any(prefix + end in text + ' ' for prefix in prefixes for end in ('/', '"', ' ')):
                raise ValueError(f'Process {name} ({pid}) references the run; wait until it exits')


def directory_link(source, target):
    if os.name == 'nt':
        import _winapi
        _winapi.CreateJunction(str(source), str(target))
    else:
        target.symlink_to(source, target_is_directory=True)


def image_inventory(images):
    from PIL import Image
    sizes = {}
    for file in images.rglob('*'):
        if file.suffix.lower() in ('.jpg', '.jpeg', '.png') and file.is_file():
            with Image.open(file) as im:
                im.load()  # A readable header does not imply that the pixels decode.
                sizes[file.relative_to(images).as_posix()] = im.size
    if len(sizes) < 8:
        raise ValueError(f'Need at least eight readable input views: {images}')
    if len(set(sizes.values())) != 1:
        raise ValueError('The CUDA trainer requires one common input image size')
    return sizes


def db_images(db, sizes):
    for ext in ('-wal', '-journal'):
        sidecar = db.with_name(db.name + ext)
        if sidecar.exists() and sidecar.stat().st_size:
            raise ValueError(f'Not a standalone closed DB; preserve/recover SQLite sidecar: {sidecar}')
    with closing(sqlite3.connect(db.resolve(strict=True).as_uri() + '?mode=ro&immutable=1', uri=True)) as conn:
        rows = conn.execute('SELECT i.image_id,i.name,c.width,c.height FROM images i '
                            'JOIN cameras c ON i.camera_id=c.camera_id').fetchall()
        if ({name: (w, h) for _, name, w, h in rows} != sizes or len(rows) != len(sizes)
                or not conn.execute('SELECT 1 FROM two_view_geometries WHERE rows >= 15 LIMIT 1').fetchone()):
            raise ValueError(f'Database views, dimensions or verified matches disagree with input: {db}')
    return {name: ident for ident, name, _, _ in rows}


def check_model(parent, sizes, ids=None):
    import pycolmap
    model = parent/'0'
    if {p.name for p in parent.iterdir() if p.is_dir()} != {'0'} or not all(
            (model/f'{key}.bin').is_file() for key in ('images', 'cameras', 'points3D')):
        raise ValueError(f'Expected one complete binary model numbered 0: {parent}')
    rec = pycolmap.Reconstruction(model)
    actual = {}
    for image in rec.images.values():
        if not image.has_pose or (ids is not None and ids.get(image.name) != image.image_id):
            raise ValueError(f'Missing pose or mismatched database ID: {image.name}')
        camera = rec.cameras[image.camera_id]
        actual[image.name] = (camera.width, camera.height)
    if actual != sizes or rec.num_reg_images() != len(sizes) or rec.num_points3D() < 4:
        raise ValueError(f'Incomplete registration or sparse geometry: {model} ({len(actual)}/{len(sizes)} views)')
    print(f'Validated {len(actual)} registered views and {rec.num_points3D()} points: {model}', flush=True)


def invoke(out, stage, *argv):
    log = out/f'{stage}.log'
    print(f'{stage}: {log}', flush=True)
    with log.open('xb') as f:
        subprocess.run(argv, stdout=f, stderr=subprocess.STDOUT, check=True)


def recover(args):
    run = args.run.resolve(strict=True)
    artifacts = (args.artifacts or run).resolve(strict=True)
    out = args.output.resolve()
    images = (run/'dataset/images').resolve(strict=True)
    roots = {run, artifacts}
    protected = {*roots, images, *((artifacts / name).resolve() for name in ('dataset', 'provisional', 'checkpoints', 'result'))}
    if os.path.lexists(args.output) or any(out.is_relative_to(p) or p.is_relative_to(out) for p in protected):
        raise ValueError('Choose a new output directory outside both input runs and the image tree')
    with exclusive_recovery(run):
        require_stopped(roots, images, args.producer_pid)
        stage = args.stage
        mapping = stage in ('matches', *NATIVE)
        detail = mapping or stage == 'provisional'
        colmap = args.colmap
        if detail:
            if colmap is None:
                colmap = Path(os.environ['LOCALAPPDATA'])/'RaceIQ/splat-tools/4.2.1-cudss/bin/colmap.exe'
            colmap = colmap.resolve(strict=True)
        native = False
        if mapping:
            help_text = subprocess.check_output([colmap, 'global_mapper', '--help'], stderr=subprocess.STDOUT)
            native = all(opt in help_text for opt in (b'--checkpoint_path', b'--resume_path', b'--resume_stage'))
            if stage in NATIVE and (not native or not (artifacts/'checkpoints'/stage).is_dir()):
                raise ValueError(f'{stage} requires a patched mapper and {artifacts}/checkpoints/{stage}')
            if not native:
                print('Stock mapper: no internal solver checkpoints. Next reusable output: provisional/0.', flush=True)
        sizes = image_inventory(images)
        dataset = artifacts/'dataset'
        checkpoint = artifacts/'result/checkpoint.pt'
        steps = args.steps
        full_db = run/'full.db'
        full_ids = db_images(full_db, sizes) if detail or full_db.exists() else None
        if detail:
            if mapping and db_images(run/'mapping.db', sizes) != full_ids:
                raise ValueError('Mapping and detail databases disagree on image IDs')
            if not mapping:
                check_model(artifacts/'provisional', sizes, full_ids)
        else:
            if (dataset/'images').resolve(strict=True) != images:
                raise ValueError('Recovered dataset must reference the same source image tree')
            check_model(dataset/'sparse', sizes, full_ids)
        if stage in ('training', 'evaluation'):
            # Do not deserialize GPU tensors here. The trainer checks its complete
            # identity again and restores optimizer/strategy/RNG on the real device.
            import torch
            ck = torch.load(checkpoint, map_location='cpu', mmap=True, weights_only=False)
            identity, saved = ck['identity'], ck['step']
            steps = steps if steps is not None else identity[2]
            bins = [(f.name, f.stat().st_size, f.stat().st_mtime_ns) for f in sorted((dataset/'sparse/0').glob('*.bin'))]
            if identity != (str(dataset.resolve()), bins, steps) or not 0 < saved <= steps:
                raise ValueError('Checkpoint requires identical dataset path, model and total step count')
            if stage == 'evaluation' and saved != steps:
                raise ValueError(f'Evaluation-only requires a final checkpoint, not step {saved}/{steps}')
            del ck
            print(f'Resume step {saved}/{steps}; remaining optimizer steps: {steps - saved}', flush=True)
        steps = steps or 20000
        # Decoding a full recording takes time. Recheck before creating any output.
        require_stopped(roots, images, args.producer_pid)
        out.mkdir()
        if detail:
            dataset = out/'dataset'
            dataset.mkdir()
            directory_link(images, dataset/'images')
            if mapping:
                # COLMAP opens DBs read-write. Isolate its writes; native resume
                # fingerprints exact DB bytes, so don't reserialize with backup().
                shutil.copyfile(run/'mapping.db', out/'mapping.db')
                tmp = out/'provisional.partial'
                tmp.mkdir()
                flags = ['--checkpoint_path', out/'checkpoints'] if native else []
                if stage in NATIVE:
                    flags += ['--resume_path', artifacts/'checkpoints', '--resume_stage', stage]
                invoke(out, 'map-all-cameras', colmap, 'global_mapper', '--database_path', out/'mapping.db',
                       '--image_path', images, '--output_path', tmp, '--GlobalMapper.random_seed', '42',
                       '--GlobalMapper.ba_backend', 'CASPAR', *flags)
                check_model(tmp, sizes, full_ids)
                provisional = out/'provisional'
                tmp.rename(provisional)
            else:
                provisional = artifacts/'provisional'
            shutil.copyfile(run/'full.db', out/'full.db')
            tmp = dataset/'sparse.partial'
            (tmp/'0').mkdir(parents=True)
            invoke(out, 'recover-detail', colmap, 'point_triangulator', '--input_path', provisional/'0',
                   '--output_path', tmp/'0', '--database_path', out/'full.db', '--image_path', images,
                   '--Mapper.ba_global_max_refinements', '1')
            check_model(tmp, sizes, full_ids)
            tmp.rename(dataset/'sparse')
        else:
            # Keep checkpoint identity (canonical sparse model path and mtimes).
            directory_link(dataset.resolve(strict=True), out/'dataset')
        flags = ['--resume', checkpoint] if stage in ('training', 'evaluation') else []
        invoke(out, 'train-evaluate', sys.executable, '-u', TRAINER, dataset, out/'result',
               '--steps', str(steps), '--save-every', str(args.save_every), *flags)
        metrics = json.loads((out/'result/metrics.json').read_text())
        if (metrics['steps'] != steps or metrics['heldout_names'] != sorted(sizes)[7::8]
                or not math.isfinite(metrics['heldout_psnr_db']) or metrics['splats'] <= 0
                or not all((out/'result'/name).stat().st_size for name in ('scenery.ply', 'heldout-preview.png'))):
            raise ValueError('Incomplete training or held-out evaluation outputs')
        print(f'Completed {steps} steps; results: {out / "result"}', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('run', type=Path, help='Stopped original run with the source images and databases')
    parser.add_argument('output', type=Path, help='New sibling run directory; parents must exist')
    parser.add_argument('--from', dest='stage', required=True,
                        choices=('matches', *NATIVE, 'provisional', 'recovered', 'training', 'evaluation'))
    parser.add_argument('--artifacts', type=Path, help='Read completed stage from this run (default: RUN)')
    parser.add_argument('--colmap', type=Path, help='Exact 4.2.1 CASPAR CLI; use the patched executable for native stages')
    parser.add_argument('--producer-pid', type=int, help='Also refuse while this original launcher PID exists')
    parser.add_argument('--steps', type=int, help='Total steps (default: checkpoint identity or 20000)')
    parser.add_argument('--save-every', type=int, default=10000, help='Positive interval for resumable trainer checkpoints')
    args = parser.parse_args()
    if min(args.steps if args.steps is not None else 1, args.save_every,
           args.producer_pid if args.producer_pid is not None else 1) < 1:
        parser.error('Step counts and PID must be positive')
    try:
        recover(args)
    except (OSError, ValueError, sqlite3.Error, subprocess.CalledProcessError) as e:
        parser.exit(1, f'Recovery refused or failed: {e}\n')


if __name__ == '__main__':
    main()
