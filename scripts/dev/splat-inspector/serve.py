"""Inspect one RaceIQ splat capture in a browser. Media stays on this machine."""

import argparse
import bisect
import csv
from fractions import Fraction
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import webbrowser


HERE = Path(__file__).resolve().parent
VENDOR = {
    '/vendor/three.module.js': 'three/build/three.module.js',
    '/vendor/gaussian-splats-3d.module.js': '@mkkellogg/gaussian-splats-3d/build/gaussian-splats-3d.module.js',
}
MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
        '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.webm': 'video/webm'}


def confined(root, path):
    resolved = path.resolve()
    if not resolved.is_relative_to(root):
        raise ValueError(f'Capture asset points outside its directory: {path}')
    return resolved


def prepare_video(source, temporary):
    if not source.is_file():
        raise ValueError(f'Video not found: {source}. For an older dataset, pass --video ORIGINAL.mp4.')
    if source.suffix.lower() in {'.mp4', '.webm'}:
        return source
    if source.suffix.lower() != '.mkv':
        raise ValueError('Expected an MP4, WebM, or H.264 MKV recording')
    # Never modify the recording or leave a partial MP4 beside it.
    output = temporary / 'video.mp4'
    subprocess.run(['ffmpeg', '-v', 'error', '-nostdin', '-i', source, '-map', '0:v:0',
                    '-map', '0:a?', '-c', 'copy', '-movflags', '+faststart', output], check=True)
    return output


def timeline(video):
    # H.264 B-frames arrive out of order. Sort presentation timestamps, not DTS.
    # Reading packet headers avoids decoding an entire lap before opening the UI.
    info = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'packet=pts,flags:stream=avg_frame_rate,time_base:format=start_time', '-of', 'json', video]))
    if not info.get('streams'):
        raise ValueError('Recording has no video stream')
    stream = info['streams'][0]
    ticks = Fraction(stream['time_base'])
    fps = float(Fraction(stream['avg_frame_rate']))
    pts = sorted(int(packet['pts']) for packet in info.get('packets', []) if 'D' not in packet.get('flags', ''))
    if not pts or fps <= 0 or len(set(pts)) != len(pts):
        raise ValueError('Recording has no usable video frame timeline')
    origin = Fraction(info['format']['start_time']) if 'start_time' in info['format'] else pts[0] * ticks
    return fps, [p * ticks - origin for p in pts]


def projected_cameras(model):
    import numpy as np
    import pycolmap
    from scipy.spatial.transform import Rotation

    rec = pycolmap.Reconstruction(model)
    views = sorted(rec.images.values(), key=lambda im: im.name)
    if not views:
        return {}
    rotations = [im.cam_from_world().matrix()[:, :3] for im in views]
    # COLMAP camera Y points down. Average camera up, then choose horizontal axes.
    up = -np.mean([r[1] for r in rotations], axis=0)
    if np.linalg.norm(up) < 1e-5:
        return {}
    up /= np.linalg.norm(up)
    axis = np.eye(3)[np.argmin(np.abs(up))]
    right = np.cross(up, axis)
    right /= np.linalg.norm(right)
    basis = np.stack([right, up, np.cross(right, up)])
    centers = np.stack([im.projection_center() for im in views])
    coords = (centers - centers[0]) @ basis.T
    result = {}
    for im, mapped, center, rotation in zip(views, coords, centers, rotations):
        # COLMAP camera: +Y down, +Z forward. Three.js: +Y up, -Z forward.
        world_from_view = rotation.T @ np.diag([1, -1, -1])
        camera = rec.cameras[im.camera_id]
        fov = math.degrees(2 * math.atan(camera.height / (2 * camera.calibration_matrix()[1, 1])))
        result[im.name] = dict(map=mapped.tolist(), center=center.tolist(),
                               quaternion=Rotation.from_matrix(world_from_view).as_quat().tolist(), fov=fov)
    return result


def model_cameras(root, directory):
    model = confined(root, directory)
    if not (model / 'images.bin').is_file():
        return {}
    # COLMAP opens several sibling files by name, not just images.bin.
    for path in model.iterdir():
        confined(root, path)
    python = Path(sys.executable)
    if importlib.util.find_spec('pycolmap') is None:
        local = os.environ.get('LOCALAPPDATA')
        if not local:
            return {}
        python = Path(local) / 'RaceIQ/splat-tools/cuda310/Scripts/python.exe'
        if not python.is_file():
            return {}
    # Keep the optional native module out of the HTTP server process. Launch only
    # our installed script, never helper scripts supplied in a capture directory.
    command = ('import json,runpy,sys; f=runpy.run_path(sys.argv[1])["projected_cameras"]; '
               'print(json.dumps(f(sys.argv[2]),allow_nan=False))')
    try:
        return json.loads(subprocess.check_output([python, '-I', '-c', command, __file__, model]))
    except (OSError, subprocess.CalledProcessError, ValueError) as error:
        print(f'Visual camera path unavailable: {error}', file=sys.stderr)
        return {}


def dataset_run(root, run):
    progress = run / 'progress.json'
    if progress.is_file() and progress.resolve() == progress:
        name = json.loads(progress.read_text(encoding='utf-8')).get('datasetRun')
        if isinstance(name, str) and re.fullmatch(r'training-[A-Za-z0-9_-]+', name):
            origin = root / name
            if origin.is_dir() and origin.resolve() == origin:
                return origin
    return run


def stride(root, run):
    manifest = confined(root, run / 'sampling.json')
    return json.loads(manifest.read_text())['frame_stride'] if manifest.is_file() else 6


def timed_cameras(root, origin, times):
    step = stride(root, origin)
    cameras = []
    for name, pose in sorted(model_cameras(root, origin / 'telemetry/sparse/0').items()):
        n = (int(Path(name).stem) - 1) * step
        if 0 <= n < len(times):
            cameras.append(dict(time=float(times[n]), **pose))
    return cameras


def build_session(root, video, assets):
    fps, times = timeline(video)
    video_url = '/media/video' + video.suffix.lower()
    assets[video_url] = video

    def media(url, path):
        path = confined(root, path)
        if path.is_file():
            assets[url] = path
            return url
        return None

    def frame_row(n, xyz, image):
        return dict(frame=n, time=float(times[n]), x=xyz[0], y=xyz[1], z=xyz[2], image=image)

    empty = (None, None, None)
    frames = []
    splat = preview = None
    cameras = []
    circuit = None
    mapping = confined(root, root / 'frames.csv')
    legacy_images = confined(root, root / 'dataset/images')
    completed = next((d for d in sorted(root.glob('all-laps-*'), reverse=True)
                      if confined(root, d / 'result/metrics.json').is_file()
                      and confined(root, d / 'result/scenery.ply').is_file()), None)
    title = root.name
    camera_run = completed
    if completed:
        title = f'{root.name} · {completed.name}'
        splat = media('/media/scenery.ply', completed / 'result/scenery.ply')
        preview = media('/media/preview.png', completed / 'result/heldout-preview.png')
        poses = model_cameras(root, completed / 'dataset/sparse/0')
        if len(poses) != len(times):
            raise ValueError('Registered camera count does not match the full recording')
        # Use source images, not the training run's directory junction.
        for n, time in enumerate(times):
            name = f'pass-00/{n + 1:06d}.jpg'
            pose = poses[name]
            image = media(f'/frames/{name}', legacy_images / name)
            if not image:
                raise ValueError(f'Missing source frame: {name}')
            frames.append(frame_row(n, pose['map'], image))
            cameras.append(dict(time=float(time), **pose))
        source = 'COLMAP camera estimates (relative reconstruction units; no car telemetry)'
        track_file = confined(root, root / 'track.json')
        if track_file.is_file():
            slug = json.loads(track_file.read_text(encoding='utf-8'))['slug']
            if not re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*', slug):
                raise ValueError('Invalid AC EVO track identifier')
            data = HERE.parents[2] / 'shared/data/tracks'
            with (data / 'ac-evo' / f'{slug}-centerline.csv').open() as stream:
                circuit = [dict(x=float(row['x']), z=float(row['z'])) for row in csv.DictReader(stream)]
            meta = json.loads((data / 'meta' / f'{slug}.json').read_text())
            for frame in frames:
                frame['x'] = frame['y'] = frame['z'] = None
            source = (f"{meta['name']} {meta.get('layoutName', '')} · AC EVO reference centerline. "
                      'No synchronized game coordinates in this recording.')
        if mapping.is_file():
            with mapping.open(newline='', encoding='utf-8-sig') as stream:
                count = 0
                for n, row in enumerate(csv.DictReader(stream)):
                    if n >= len(frames) or int(row['frame']) != n:
                        raise ValueError('frames.csv does not match the video frame sequence')
                    xyz = tuple(float(row[k]) for k in 'xyz') if all(row[k] for k in 'xyz') else empty
                    frames[n].update(zip('xyz', xyz if xyz != empty and all(map(math.isfinite, xyz)) else empty))
                    count += 1
                if count != len(frames):
                    raise ValueError('frames.csv length does not match the video.')
            source = 'RaceIQ car position (metres) · synchronized game telemetry'
    elif not mapping.is_file() and legacy_images.is_dir():
        splat = media('/media/scenery.ply', root / 'quality-720p/scenery-0.ply')
        preview = media('/media/preview.jpg', root / 'quality-720p/scenery-0.jpg')
        poses = model_cameras(root, root / 'dataset/sparse/0')
        # The legacy flat dataset used FFmpeg fps=5 (round=near). It keeps the
        # LAST input frame rounded to each output tick, not every sixth frame.
        # Use exact fractions here: ties at half a tick round up, not to even.
        buckets = [math.floor(t * 5 + Fraction(1, 2)) for t in times]
        for path in sorted(legacy_images.glob('*.jpg')):
            if not re.fullmatch(r'[0-9]{6}', path.stem):
                continue
            sample = int(path.stem) - 1
            if sample < 0 or sample + buckets[0] > buckets[-1]:
                raise ValueError('Legacy sample numbers do not match this video. Supply the original clip.')
            n = bisect.bisect_right(buckets, buckets[0] + sample) - 1
            pose = poses.get(path.name)
            frames.append(frame_row(n, pose['map'] if pose else empty, media(f'/frames/{path.name}', path)))
            if pose:
                cameras.append(dict(time=float(times[n]), **pose))
        source = ('COLMAP camera estimates at sampled frames (relative reconstruction units; no car telemetry)'
                  if any(f['x'] is not None for f in frames) else 'Unavailable: legacy recording has no car telemetry')
    else:
        runs = sorted((confined(root, d) for d in root.glob('training-*') if d.is_dir()), reverse=True)
        # metrics.json is the trainer's completion marker, written after the PLY and preview.
        result_run = next((d for d in runs if confined(root, d / 'telemetry/result/metrics.json').is_file()
                           and confined(root, d / 'telemetry/result/scenery.ply').is_file()), None)
        camera_run = result_run
        if result_run:
            result = result_run / 'telemetry/result'
            splat = media('/media/scenery.ply', result / 'scenery.ply')
            preview = media('/media/preview.png', result / 'heldout-preview.png')
            origin = dataset_run(root, result_run)
            cameras = timed_cameras(root, origin, times)
        image_run = origin if result_run else next((d for d in runs if confined(root, d / 'visual/images').is_dir()), None)
        images = {}
        if image_run:
            step = stride(root, image_run)
            for path in confined(root, image_run / 'visual/images').glob('*.jpg'):
                if re.fullmatch(r'[0-9]{6}', path.stem):
                    n = (int(path.stem) - 1) * step
                    if 0 <= n < len(times):
                        images[n] = media(f'/frames/{path.name}', path)
        if mapping.is_file():
            with mapping.open(newline='', encoding='utf-8-sig') as stream:
                for n, row in enumerate(csv.DictReader(stream)):
                    if n >= len(times) or int(row['frame']) != n:
                        raise ValueError('frames.csv does not match the decoded video frame sequence')
                    xyz = tuple(float(row[k]) for k in 'xyz') if all(row[k] for k in 'xyz') else empty
                    frames.append(frame_row(n, xyz if xyz == empty or all(map(math.isfinite, xyz)) else empty, images.get(n)))
            if len(frames) != len(times):
                raise ValueError('frames.csv length does not match the video. Supply the original capture.')
        else:
            frames = [frame_row(n, empty, images.get(n)) for n in range(len(times))]
        source = ('RaceIQ car position (metres)' if any(f['x'] is not None for f in frames)
                  else 'Unavailable: no synchronized car positions')
    return dict(title=title, fps=fps, video=video_url, frames=frames, positionSource=source,
                cameras=cameras, cameraRun=camera_run.name if camera_run and cameras else None,
                circuit=circuit, splat=splat, preview=preview)


def byte_range(header, size):
    match = re.fullmatch(r'bytes=([0-9]*)-([0-9]*)', header)
    if not match or not any(match.groups()) or size == 0:
        raise ValueError
    start, end = match.groups()
    if not start:
        length = int(end)
        if not length:
            raise ValueError
        return max(0, size - length), size - 1
    first = int(start)
    last = min(int(end), size - 1) if end else size - 1
    if first > last:
        raise ValueError
    return first, last


class Handler(BaseHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def do_HEAD(self):
        self.respond(False)

    def do_GET(self):
        try:
            self.respond(True)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass  # Seeking cancels the browser's previous range request.

    def send_json(self, code, payload, body=True):
        data = json.dumps(payload, allow_nan=False, separators=(',', ':')).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        if body:
            self.wfile.write(data)

    def do_POST(self):
        hosts = self.headers.get_all('Host', [])
        if (len(hosts) != 1 or hosts[0] not in self.server.hosts
                or self.headers.get_all('Origin') != [f'http://{hosts[0]}']):
            self.send_json(403, {'error': 'Training requires a same-origin loopback request.'})
            return
        if self.path.partition('?')[0] != '/api/training':
            self.send_json(404, {'error': 'Unknown route.'})
            return
        lengths = self.headers.get_all('Content-Length', [])
        if (self.headers.get_content_type() != 'application/json' or self.headers.get('Transfer-Encoding')
                or len(lengths) != 1 or not re.fullmatch(r'[0-9]{1,3}', lengths[0]) or int(lengths[0]) > 256):
            self.send_json(400, {'error': 'Expected a small JSON training request.'})
            return
        try:
            data = json.loads(self.rfile.read(int(lengths[0])))
            if data not in ({}, {'action': 'resume'}, {'action': 'stop'}, {'action': 'continue'}):
                if (not isinstance(data, dict) or data.keys() != {'action', 'batchSeconds'}
                        or data['action'] != 'preview' or type(data['batchSeconds']) is not int
                        or data['batchSeconds'] < 1):
                    raise ValueError
        except (UnicodeError, ValueError):
            self.send_json(400, {'error': 'Send {} for full capture, "preview" with positive whole '
                                          'batchSeconds, "continue", "resume", or "stop".'})
            return
        try:
            action = data.get('action')
            if action == 'stop':
                code, error = self.server.training.stop()
            else:
                code, error = self.server.training.start(resume=action == 'resume',
                                                         batch_seconds=data.get('batchSeconds'),
                                                         continue_batch=action == 'continue')
            self.send_json(code, {'error': error} if error else self.server.training.status())
        except (KeyError, OSError, ValueError) as exc:
            self.send_json(400, {'error': str(exc)})

    def respond(self, body):
        if self.headers.get('Host') not in self.server.hosts:
            self.send_error(403)
            return
        route = self.path.partition('?')[0]
        if route == '/api/training':
            try:
                self.send_json(200, self.server.training.status(), body)
            except (KeyError, OSError, ValueError) as exc:
                self.send_json(500, {'error': str(exc)}, body)
            return
        if route == '/api/session':
            data = self.server.manifest
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            if body:
                self.wfile.write(data)
            return
        if route.startswith('/training-assets/') and route.endswith('/cameras.json'):
            # Only resolve camera data for a model already published by Training.
            if route.removesuffix('cameras.json') + 'scenery.ply' not in self.server.assets:
                self.send_error(404)
                return
            try:
                training = self.server.training
                if training.legacy:
                    cameras = self.server.legacy_cameras
                else:
                    run = confined(training.root, training.root / route.split('/')[2])
                    cameras = timed_cameras(training.root, dataset_run(training.root, run), self.server.times)
                self.send_json(200, cameras, body)
            except (OSError, ValueError, KeyError) as exc:
                self.send_json(500, {'error': str(exc)}, body)
            return
        path = self.server.assets.get(route)
        if path is None or path.resolve() != path or not path.is_file():
            self.send_error(404)
            return
        with path.open('rb') as stream:
            size = os.fstat(stream.fileno()).st_size
            first, last = 0, size - 1
            partial = self.headers.get('Range')
            if partial is not None:
                try:
                    first, last = byte_range(partial, size)
                except ValueError:
                    self.send_response(416)
                    self.send_header('Content-Range', f'bytes */{size}')
                    self.send_header('Content-Length', '0')
                    self.end_headers()
                    return
            self.send_response(206 if partial is not None else 200)
            self.send_header('Content-Type', MIME.get(path.suffix.lower(), 'application/octet-stream'))
            self.send_header('Accept-Ranges', 'bytes')
            if partial is not None:
                self.send_header('Content-Range', f'bytes {first}-{last}/{size}')
            remaining = last - first + 1
            self.send_header('Content-Length', str(remaining))
            self.end_headers()
            if body:
                stream.seek(first)
                while remaining:
                    chunk = stream.read(min(128 * 1024, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('capture', type=Path, help='Capture or legacy training directory')
    parser.add_argument('--video', type=Path, help='Original video, required for a legacy dataset')
    parser.add_argument('--port', type=int, default=8765, help='Loopback port (default: 8765; 0: choose a free port)')
    parser.add_argument('--open', action='store_true', help='Open the inspector in the default browser')
    parser.add_argument('--monitor', nargs=2, type=Path, metavar=('OUTPUT', 'CAMERA_RUN'),
                        help='Monitor a standalone CUDA extension and its camera run, relative to capture')
    actions = parser.add_mutually_exclusive_group()
    actions.add_argument('--train', action='store_true', help='Start training or attach to the current run')
    actions.add_argument('--resume', action='store_true', help='Resume interrupted training when a checkpoint is available')
    actions.add_argument('--stop', action='store_true', help='Request a graceful stop of the current training run')
    parser.add_argument('--training-steps', type=int, default=20000, help='Total optimizer steps for new runs')
    parser.add_argument('--save-every', type=int, default=10000, help='Inspection snapshot interval; 0 disables snapshots')
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error('Port must be between 0 and 65535')
    if args.training_steps < 1 or args.save_every < 0:
        parser.error('Training steps must be positive and snapshot interval must be nonnegative')
    root = args.capture.resolve()
    if not root.is_dir():
        parser.error(f'Capture directory not found: {root}')
    assets = {f'/{name}': HERE / name for name in ('index.html', 'viewer.js', 'style.css')}
    assets['/'] = assets['/index.html']
    for url, name in VENDOR.items():
        path = (HERE / 'node_modules' / name).resolve()
        if not path.is_file():
            parser.error(f'Missing local viewer dependencies. Run bun install --cwd "{HERE}" --frozen-lockfile')
        assets[url] = path
    try:
        source = args.video.resolve() if args.video else next(
            (confined(root, root / name) for name in ('recording-1080p30.mp4', 'video.mkv', 'video.mp4')
             if (root / name).is_file()), root / 'video.mkv')
        from training import Training
        training = Training(root, source, assets, args.training_steps, args.save_every)
        if args.monitor:
            if args.train or args.stop or args.resume:
                parser.error('--monitor cannot launch or control a pipeline')
            output, camera_run = (confined(root, root / item) for item in args.monitor)
            if not (output / 'extension.json').is_file() or camera_run not in training.runs():
                parser.error('--monitor requires a CUDA extension and its capture training run')
            training.monitor = output, camera_run
        previous = training.latest()
        attach = False
        notice = None
        if args.stop:
            # Act before remuxing a long video; only the run active now should receive the request.
            try:
                _, notice = training.stop()
            except (KeyError, OSError, ValueError) as exc:
                notice = str(exc)
        elif args.train or args.resume:
            # Remuxing and camera loading can outlast a short run. Attach if one
            # is already active, or if a new run appears while the session loads.
            try:
                attach = training.eligible and (training.busy(training.launch_lock) or training.busy(training.pipeline_lock))
                if args.resume and attach:
                    notice = 'Training is already active. No resume was started.'
            except (OSError, ValueError) as exc:
                notice = str(exc)
                attach = True
        with TemporaryDirectory(prefix='raceiq-inspector-') as temporary:
            video = prepare_video(source, Path(temporary).resolve())
            session = build_session(root, video, assets)
            training.frame_count = len(session['frames'])
            with ThreadingHTTPServer(('127.0.0.1', args.port), Handler) as server:
                port = server.server_port
                server.hosts = {f'127.0.0.1:{port}', f'localhost:{port}'}
                server.assets = assets
                server.training = training
                server.times = [frame['time'] for frame in session['frames']]
                server.legacy_cameras = session['cameras'] if training.legacy else []
                if (args.train or args.resume) and not attach:
                    try:
                        if training.latest() == previous:
                            _, notice = training.start(resume=args.resume)
                        elif args.resume:
                            notice = 'Training run changed while opening the inspector. Check its status.'
                    except (KeyError, OSError, ValueError) as exc:
                        notice = str(exc)
                if notice:
                    session['trainingNotice'] = notice
                    print(notice, file=sys.stderr, flush=True)
                server.manifest = json.dumps(session, allow_nan=False, separators=(',', ':')).encode()
                url = f'http://127.0.0.1:{port}/'
                print(url, flush=True)
                if args.open:
                    webbrowser.open(url)
                try:
                    server.serve_forever()
                except KeyboardInterrupt:
                    pass
    except (KeyError, OSError, ValueError, ZeroDivisionError, subprocess.CalledProcessError) as error:
        parser.exit(1, f'Cannot inspect capture: {error}\n')


if __name__ == '__main__':
    main()
