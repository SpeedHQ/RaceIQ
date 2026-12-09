"""Publish matched COLMAP work and recover camera stages into a new sibling run."""
from contextlib import closing
import hashlib
import json
import mmap
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import struct
from typing import NamedTuple


_VERSION = 1
_WORKSPACE = 'camera-checkpoint'
_IMAGES = 'visual/images'
_DATABASE = 'matched.db'
_MODELS = {'visual': 'visual/sparse/0', 'telemetry': 'telemetry/mapped/0'}
_BINARIES = ('cameras.bin', 'images.bin', 'points3D.bin', 'rigs.bin', 'frames.bin')
_RUN_NAME = re.compile(r'training-[A-Za-z0-9][A-Za-z0-9_-]*')
_INVALID = (OSError, RuntimeError, LookupError, TypeError, ValueError)


class CameraSource(NamedTuple):
    run: Path
    db: Path
    images: Path
    frame_count: int
    identity: dict
    image_stamp: str
    db_stamp: list


def _plain(info, kind):
    return (kind(info.st_mode) and not
            getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def _directory(path):
    if path.resolve(strict=True) != path or not _plain(path.lstat(), stat.S_ISDIR):
        raise ValueError(f'Missing or linked camera workspace directory: {path}')
    return path


def _run(capture, name):
    if not isinstance(name, str) or not _RUN_NAME.fullmatch(name):
        raise ValueError('Invalid camera checkpoint run name')
    return _directory(capture / name)


def _stamp(info):
    # Omit ctime so hard-linking immutable frame data doesn't change its identity.
    return [info.st_size, info.st_mtime_ns, info.st_dev, info.st_ino]


def _file_stamp(path, *, private=False):
    info = path.lstat()
    if not _plain(info, stat.S_ISREG) or not info.st_size or (private and info.st_nlink != 1):
        raise ValueError(f'Empty or linked camera checkpoint file: {path}')
    return _stamp(info)


def source_identity(capture):
    """Record the filesystem generation of each synchronized input without reading video bytes."""
    capture = _directory(Path(capture))
    result = {}
    for name in ('video.mkv', 'frames.csv', 'session.json'):
        try:
            info = (capture / name).lstat()
        except FileNotFoundError:
            if name != 'session.json':
                raise
            result[name] = None
            continue
        if not _plain(info, stat.S_ISREG) or not info.st_size:
            raise ValueError(f'Empty or linked camera source: {capture / name}')
        result[name] = [*_stamp(info), info.st_ctime_ns]
    return result


def _image_inventory(path):
    _directory(path)
    with os.scandir(path) as entries:
        entries = sorted(entries, key=lambda entry: entry.name)
    digest = hashlib.blake2b(digest_size=32)
    for index, entry in enumerate(entries, 1):
        # Windows DirEntry.stat() omits the device and inode.
        info = os.lstat(entry.path) if os.name == 'nt' else entry.stat(follow_symlinks=False)
        if entry.name != f'{index:06}.jpg' or not _plain(info, stat.S_ISREG) or not info.st_size:
            raise ValueError(f'Invalid extracted camera frame: {entry.path}')
        digest.update(repr(_stamp(info)).encode('ascii'))
    if len(entries) < 8:
        raise ValueError('Matched camera checkpoint requires at least eight extracted frames')
    return len(entries), digest.hexdigest()


def _db_stamp(path):
    _directory(path.parent)
    for suffix in ('-wal', '-shm', '-journal'):
        sidecar = path.with_name(path.name + suffix)
        try:
            info = sidecar.lstat()
        except FileNotFoundError:
            continue
        if not _plain(info, stat.S_ISREG) or info.st_size:
            raise ValueError(f'Camera checkpoint requires a closed standalone database: {sidecar}')
    return _file_stamp(path, private=True)


def _db_uri(path):
    return path.as_uri() + '?mode=ro&immutable=1'


def _read_marker(path):
    if _file_stamp(path)[0] > 65536:
        raise ValueError(f'Oversized camera checkpoint marker: {path}')
    data = json.loads(path.read_text(encoding='utf-8'))
    if not isinstance(data, dict) or type(data.get('version')) is not int or data['version'] != _VERSION:
        raise ValueError(f'Unsupported camera checkpoint marker: {path}')
    return data


def _write_marker(path, **data):
    if os.path.lexists(path):
        raise FileExistsError(path)
    pending = path.with_suffix('.partial')
    stream = pending.open('x', encoding='utf-8')
    try:
        with stream:
            json.dump({'version': _VERSION, **data}, stream, separators=(',', ':'))
            stream.flush()
            os.fsync(stream.fileno())
        pending.rename(path)
    finally:
        pending.unlink(missing_ok=True)


def _matched_marker(run_dir):
    return _read_marker(_directory(run_dir / _WORKSPACE) / 'matched.json')


def _matched_fields(data):
    return tuple(data[key] for key in ('identity', 'owner', 'db_stamp', 'frame_count', 'image_stamp'))


def _matched_source(run_dir, capture):
    run_dir = _run(capture, run_dir.name)
    data = _matched_marker(run_dir)
    identity, owner_name, db_stamp, count, image_stamp = _matched_fields(data)
    if type(count) is not int or count < 8:
        raise ValueError('Invalid matched camera checkpoint frame count')
    owner = _run(capture, owner_name)
    db = owner / _WORKSPACE / _DATABASE
    images = run_dir / _IMAGES
    if owner != run_dir:
        parent = data['parent']
        if not isinstance(parent, str) or not _RUN_NAME.fullmatch(parent) or parent == run_dir.name:
            raise ValueError('Invalid parent camera checkpoint run')
        producer = _matched_marker(owner)
        if producer['parent'] is not None or _matched_fields(producer) != _matched_fields(data):
            raise ValueError('Camera checkpoint database producer does not match branch')
    elif data['parent'] is not None:
        raise ValueError('Camera checkpoint database producer cannot be a branch')
    if (identity != source_identity(capture) or _db_stamp(db) != db_stamp
            or _image_inventory(images) != (count, image_stamp)):
        raise ValueError('Synchronized inputs or matched workspace changed')
    return CameraSource(run_dir, db, images, count, identity, image_stamp, db_stamp)


def discover(run_dir, capture=None):
    """Return a matched source or None; never open COLMAP or scan video/database data."""
    if run_dir is None:
        return None
    run_dir = Path(run_dir)
    capture = run_dir.parent if capture is None else Path(capture)
    if run_dir.parent != capture:
        return None
    try:
        return _matched_source(run_dir, capture)
    except _INVALID:
        return None


def _db_views(db):
    return {name: (image, camera, width, height) for name, image, camera, width, height in db.execute(
        'SELECT i.name, i.image_id, i.camera_id, c.width, c.height FROM images i '
        'JOIN cameras c ON i.camera_id = c.camera_id')}


def publish_matched(run_dir, capture, identity, check_stop=lambda: None):
    """Move the completed matching database out of the writable COLMAP path once."""
    run_dir, capture = Path(run_dir), Path(capture)
    if run_dir != _run(capture, run_dir.name) or source_identity(capture) != identity:
        raise ValueError('Synchronized inputs changed during feature extraction or matching')
    images, work_db = run_dir / _IMAGES, run_dir / 'poses.db'
    count, image_stamp = _image_inventory(images)
    # COLMAP writes in WAL mode. Seal committed pages before moving the database alone.
    _file_stamp(work_db, private=True)
    for suffix in ('-wal', '-shm', '-journal'):
        sidecar = work_db.with_name(work_db.name + suffix)
        if os.path.lexists(sidecar):
            _file_stamp(sidecar)
    with closing(sqlite3.connect(work_db.as_uri() + '?mode=rw', uri=True)) as db:
        if db.execute('PRAGMA journal_mode=DELETE').fetchone()[0].lower() != 'delete':
            raise ValueError('Could not seal the matched database.')
    db_stamp = _db_stamp(work_db)
    with closing(sqlite3.connect(_db_uri(work_db), uri=True)) as db:
        names = _db_views(db)
        if (len(names) != count or any(f'{i:06}.jpg' not in names for i in range(1, count + 1))
                or not db.execute('SELECT 1 FROM two_view_geometries WHERE rows >= 15 LIMIT 1').fetchone()):
            raise ValueError('Matched database does not cover extracted frames with verified matches')
    if _db_stamp(work_db) != db_stamp or source_identity(capture) != identity:
        raise ValueError('Synchronized inputs or matched database changed during checkpoint publication')
    workspace = run_dir / _WORKSPACE
    workspace.mkdir()
    stored_db = work_db.rename(workspace / _DATABASE)
    try:
        _write_marker(workspace / 'matched.json', identity=identity, owner=run_dir.name,
                      db_stamp=db_stamp, frame_count=count, image_stamp=image_stamp, parent=None)
    except BaseException:
        stored_db.rename(work_db)
        raise
    # A stop after a successful matcher must not hide the completed matched checkpoint.
    check_stop()
    return CameraSource(run_dir, stored_db, images, count, identity, image_stamp, db_stamp)


def _validate_branch(source, run_dir, capture):
    if (run_dir == source.run or run_dir != _run(capture, run_dir.name)
            or discover(source.run, capture) != source):
        raise ValueError('Matched camera checkpoint changed or is not from this capture')


def _link_frames(source, run_dir, capture, check_stop):
    visual = run_dir / 'visual'
    visual.mkdir(exist_ok=True)
    _directory(visual)
    images = run_dir / _IMAGES
    if os.path.lexists(images):
        raise FileExistsError(images)
    staging = visual / 'images.partial'
    staging.mkdir()
    try:
        for index in range(1, source.frame_count + 1):
            check_stop()
            name = f'{index:06}.jpg'
            os.link(source.images / name, staging / name, follow_symlinks=False)
        if (_image_inventory(staging) != (source.frame_count, source.image_stamp)
                or source_identity(capture) != source.identity or _db_stamp(source.db) != source.db_stamp):
            raise ValueError('Matched camera checkpoint changed while restoring frames')
        check_stop()
        staging.rename(images)
    finally:
        if staging.exists():
            shutil.rmtree(staging)
    return images


def restore_matched(source, run_dir, capture, check_stop=lambda: None):
    """Publish a branch marker and hard-link only immutable extracted frame data."""
    run_dir, capture = Path(run_dir), Path(capture)
    _validate_branch(source, run_dir, capture)
    workspace = run_dir / _WORKSPACE
    workspace.mkdir()
    images = _link_frames(source, run_dir, capture, check_stop)
    _write_marker(workspace / 'matched.json', identity=source.identity,
                  owner=source.db.parent.parent.name, db_stamp=source.db_stamp,
                  frame_count=source.frame_count, image_stamp=source.image_stamp, parent=source.run.name)
    return source._replace(run=run_dir, images=images)


def append_matched(source, run_dir, capture, check_stop=lambda: None):
    """Stage an immutable frame prefix and a private full DB for matching appended frames."""
    run_dir, capture = Path(run_dir), Path(capture)
    _validate_branch(source, run_dir, capture)
    output = run_dir / 'poses.db'
    if os.path.lexists(output):
        raise FileExistsError(output)
    pending = output.with_suffix('.partial')
    stream = pending.open('xb')
    try:
        with stream, source.db.open('rb') as original:
            for chunk in iter(lambda: original.read(1024 * 1024), b''):
                check_stop()
                stream.write(chunk)
        _link_frames(source, run_dir, capture, check_stop)
        pending.rename(output)
    finally:
        pending.unlink(missing_ok=True)


def open_working_db(source, run_dir, check_stop=lambda: None):
    """Open a private mapping DB without recopying the matched DB's descriptors or raw matches."""
    run_dir = Path(run_dir)
    if run_dir != source.run:
        raise ValueError('Camera working database belongs to the branch with the matched marker')
    _directory(run_dir)
    output = run_dir / 'poses.db'
    if os.path.lexists(output):
        info = output.lstat()
        if not _plain(info, stat.S_ISREG) or not info.st_size or info.st_nlink != 1:
            raise ValueError('Mutable camera database is missing or linked to another run')
        return output
    if _db_stamp(source.db) != source.db_stamp:
        raise ValueError('Matched database changed before mapping')
    pending = output.with_suffix('.partial')
    with pending.open('xb'):
        pass
    stopped = None

    def progress():
        nonlocal stopped
        try:
            check_stop()
        except BaseException as exc:
            stopped = exc
            return 1
        return 0

    try:
        check_stop()
        with closing(sqlite3.connect(pending.as_uri() + '?mode=rw', uri=True)) as db:
            db.set_progress_handler(progress, 100_000)
            db.execute('ATTACH DATABASE ? AS matched', (_db_uri(source.db),))
            schema = db.execute('SELECT type, name, sql FROM matched.sqlite_master WHERE sql IS NOT NULL '
                                "AND name NOT GLOB 'sqlite_*' ORDER BY (type != 'table'), rowid").fetchall()
            for pragma in ('application_id', 'user_version'):
                value = db.execute(f'PRAGMA matched.{pragma}').fetchone()[0]
                db.execute(f'PRAGMA {pragma} = {int(value)}')
            with db:
                db.execute('BEGIN')
                for kind, name, sql in schema:
                    check_stop()
                    db.execute(sql)
                    # COLMAP's mapper cache reads keypoints and verified geometry, not matching inputs.
                    if kind == 'table' and name not in ('descriptors', 'matches'):
                        table = '"' + name.replace('"', '""') + '"'
                        db.execute(f'INSERT INTO main.{table} SELECT * FROM matched.{table}')
        if _db_stamp(source.db) != source.db_stamp:
            raise ValueError('Matched database changed while preparing mapping')
        check_stop()
        pending.rename(output)
    except sqlite3.Error:
        if stopped is not None:
            raise stopped from None
        raise
    finally:
        pending.unlink(missing_ok=True)
    return output


def mapper_args(run_dir, stage, *, resume=None, frame_count=None):
    """Ask stock COLMAP for bounded native snapshots; optionally seed it from a sparse model."""
    _MODELS[stage]
    workspace = _directory(Path(run_dir) / _WORKSPACE)
    snapshots = workspace / f'{stage}-snapshots'
    snapshots.mkdir(exist_ok=True)
    _directory(snapshots)
    if frame_count is None:
        frame_count = _matched_marker(Path(run_dir))['frame_count']
    args = ['--Mapper.snapshot_path', snapshots, '--Mapper.snapshot_frames_freq', str(max(8, (frame_count + 7) // 8))]
    if resume is not None:
        _model_stamp(Path(resume))
        args += ['--input_path', resume]
    return args


def _model_stamp(model):
    _directory(model)
    return [_file_stamp(model / name) for name in _BINARIES]


def publish_model(run_dir, stage, model_path):
    """Mark a completed, validated sparse model that will not be edited in place."""
    run_dir, model_path = Path(run_dir), Path(model_path)
    if model_path != run_dir / _MODELS[stage]:
        raise ValueError(f'Unexpected completed camera model location: {model_path}')
    matched = _matched_marker(run_dir)
    _write_marker(run_dir / _WORKSPACE / f'{stage}.json', owner=matched['owner'],
                  db_stamp=matched['db_stamp'], model_stamp=_model_stamp(model_path))


def _lineage(source):
    """Follow only earlier sibling markers bound to the same matched workspace."""
    run_dir = source.run
    seen = set()
    expected = (source.identity, source.db.parent.parent.name, source.db_stamp,
                source.frame_count, source.image_stamp)
    while run_dir not in seen:
        try:
            marker = _matched_marker(run_dir)
            if _matched_fields(marker) != expected:
                return
            seen.add(run_dir)
            yield run_dir
            parent = marker['parent']
            if parent is None:
                return
            run_dir = _run(source.run.parent, parent)
        except _INVALID:
            return


def _complete_snapshot(model, stamps, max_views):
    # COLMAP's binary reader trusts record counts and can loop at EOF on a
    # stopped write. Check framing before handing native snapshots to it.
    sizes = dict(zip(_BINARIES, (stamp[0] for stamp in stamps)))
    uint32, uint64 = struct.Struct('<I'), struct.Struct('<Q')

    def read(path, count):
        with (model / path).open('rb') as stream:
            return stream.read(count)

    # Synchronized capture uses one single-sensor rig and one pinhole camera.
    num_rigs, _, num_sensors = struct.unpack('<QII', read('rigs.bin', 16))
    num_cameras, _, model_id = struct.unpack('<QII', read('cameras.bin', 16))
    camera_params = {0: 3, 1: 4}.get(model_id)
    if (num_rigs != 1 or num_sensors != 1 or sizes['rigs.bin'] != 24
            or num_cameras != 1 or camera_params is None or sizes['cameras.bin'] != 32 + 8 * camera_params):
        return False

    (count,) = uint64.unpack(read('frames.bin', 8))
    if not 8 <= count <= max_views or sizes['frames.bin'] != 8 + count * 84:
        return False
    with (model / 'frames.bin').open('rb') as stream, mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as data:
        if any(uint32.unpack_from(data, offset + 64)[0] != 1 for offset in range(8, len(data), 84)):
            return False

    with (model / 'images.bin').open('rb') as stream, mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as data:
        if uint64.unpack_from(data)[0] != count:
            return False
        offset = 8
        for _ in range(count):
            # Image ID, quaternion, translation, camera ID, then NUL-terminated frame name.
            start = offset + 64
            end = data.find(b'\0', start, start + 32)
            if end <= start:
                return False
            (points,) = uint64.unpack_from(data, end + 1)
            offset = end + 9 + 24 * points
        if offset != len(data):
            return False

    with ((model / 'points3D.bin').open('rb') as stream,
          mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as data):
        (count,) = uint64.unpack_from(data)
        if not 4 <= count <= (len(data) - 8) // 51:
            return False
        offset = 8
        for _ in range(count):
            # Point ID, XYZ, RGB and error, then the track count and index pairs.
            (track,) = uint64.unpack_from(data, offset + 43)
            offset += 51 + 8 * track
        return offset == len(data)


def _usable_model(pycolmap, model, views, minimum, *, snapshot=False):
    try:
        stamps = _model_stamp(model)
        if snapshot and not _complete_snapshot(model, stamps, len(views)):
            return False
        rec = pycolmap.Reconstruction(model)
        if rec.num_reg_images() < minimum or rec.num_points3D() < 4 or not rec.is_valid():
            return False
        seen = set()
        for image in rec.images.values():
            if not image.has_pose or image.name in seen:
                return False
            camera = rec.cameras[image.camera_id]
            if views.get(image.name) != (image.image_id, image.camera_id, camera.width, camera.height):
                return False
            seen.add(image.name)
        return len(seen) == rec.num_reg_images() and _model_stamp(model) == stamps
    except (*_INVALID, MemoryError, OverflowError, struct.error):
        return False


def reusable_model(source, stage, pycolmap, *, min_images=8, image_names=None, seed_only=False, target=None):
    """Find a validated final model or snapshot; an extended checkpoint can only use a seed."""
    if target is not None:
        if (target.run.parent != source.run.parent or target.identity != source.identity
                or target.frame_count <= source.frame_count):
            return None
        seed_only = True
    relative_model = _MODELS[stage]
    lineage = _lineage(source)
    finals, snapshots = [], []
    for run_dir in lineage:
        workspace = run_dir / _WORKSPACE
        model = run_dir / relative_model
        try:
            marker = _read_marker(workspace / f'{stage}.json')
            if (marker['owner'] == source.db.parent.parent.name and marker['db_stamp'] == source.db_stamp
                    and marker['model_stamp'] == _model_stamp(model)):
                finals.append(model)
        except _INVALID:
            pass
        try:
            snapshots.extend(path for path in _directory(workspace / f'{stage}-snapshots').iterdir()
                             if path.name.isascii() and path.name.isdecimal())
        except _INVALID:
            pass
    try:
        if not (finals or snapshots) or _db_stamp(source.db) != source.db_stamp:
            return None
        with closing(sqlite3.connect(_db_uri(source.db), uri=True)) as db:
            views = _db_views(db)
        if target is not None:
            if _db_stamp(target.db) != target.db_stamp:
                return None
            with closing(sqlite3.connect(_db_uri(target.db), uri=True)) as db:
                target_views = _db_views(db)
            views = {name: view for name, view in views.items() if target_views.get(name) == view}
    except (*_INVALID, sqlite3.Error):
        return None
    if image_names is not None:
        image_names = set(image_names)
        if not seed_only and any(name not in views for name in image_names):
            return None
        views = {name: views[name] for name in image_names if name in views}
    for model in finals:
        if _usable_model(pycolmap, model, views, 8 if seed_only else max(8, min_images)):
            return model, not seed_only
    for model in sorted(snapshots, key=lambda path: int(path.name), reverse=True):
        if _usable_model(pycolmap, model, views, 8, snapshot=True):
            return model, False
    return None


def restore_model(model, output):
    """Copy a validated sparse model into output/0 so later refinement is isolated."""
    model, output = Path(model), _directory(Path(output))
    run_dir = output.parent.parent
    producer = _run(run_dir.parent, model.relative_to(run_dir.parent).parts[0])
    if (producer == run_dir or not _RUN_NAME.fullmatch(run_dir.name)
            or output / '0' not in (run_dir / path for path in _MODELS.values())
            or _matched_fields(_matched_marker(producer)) != _matched_fields(_matched_marker(run_dir))):
        raise ValueError('Restore sparse cameras into a new branch of the same matched workspace')
    stamps = _model_stamp(model)
    destination = output / '0'
    if os.path.lexists(destination):
        raise FileExistsError(destination)
    staging = output / '0.partial'
    staging.mkdir()
    try:
        for name in _BINARIES:
            shutil.copyfile(model / name, staging / name)
        if _model_stamp(model) != stamps:
            raise ValueError('Sparse camera checkpoint changed while restoring model')
        staging.rename(destination)
    finally:
        if staging.exists():
            shutil.rmtree(staging)
    return destination
