"""Train a scenery splat from explicit HUD-free replay passes. See docs/research/replay-splat.md."""

import argparse
import os
from pathlib import Path
import shutil
import subprocess
from splat_video_match import match


def binary(name, installed):
    found = shutil.which(name)
    if found:
        return Path(found)
    path = Path(os.environ.get('LOCALAPPDATA', '.')) / 'RaceIQ/splat-tools' / installed
    if not path.is_file():
        raise SystemExit(f'Missing {name}: install it on PATH or at {path}')
    return path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path, help='New experiment directory; never overwritten')
    parser.add_argument('passes', nargs='+', type=Path, help='Training videos only, not chase holdout')
    parser.add_argument('--fps', type=int, default=30)
    parser.add_argument('--sample-only', action='store_true', help='Extract training frames without starting reconstruction')
    parser.add_argument('--gpu-global-ba', action='store_true',
                        help='Use the installed CASPAR build for visual global bundle adjustment')
    parser.add_argument('--steps', type=int, default=30000)
    args = parser.parse_args()
    if min(args.fps, args.steps) < 1 or not all(p.is_file() for p in args.passes):
        parser.error('Need existing videos and positive --fps and --steps')
    ffmpeg = shutil.which('ffmpeg')
    if not ffmpeg:
        parser.error('Missing ffmpeg on PATH')
    if not args.sample_only:
        colmap = binary('colmap', '4.2.1/bin/colmap.exe')
        if args.gpu_global_ba:
            gpu_mapper = Path(os.environ['LOCALAPPDATA']) / 'RaceIQ/splat-tools/4.2.1-cudss/bin/colmap.exe'
            if not gpu_mapper.is_file():
                parser.error(f'Missing CASPAR-enabled COLMAP: {gpu_mapper}')
        brush = binary('brush_app', 'v0.3.0/brush_app.exe')
    run = args.output.resolve()
    if run.exists():
        parser.error(f'Choose a new output directory: {run}')
    run.mkdir(parents=True)

    def call(*command):
        subprocess.run(command, cwd=run, check=True)

    images = run / 'dataset/images'
    for i, video in enumerate(args.passes):
        folder = images / f'pass-{i:02}'
        folder.mkdir(parents=True)
        call(ffmpeg, '-loglevel', 'error', '-nostdin', '-i', video.resolve(), '-vf', f'fps={args.fps}',
             '-q:v', '2', folder / '%06d.jpg')
        if not any(folder.glob('*.jpg')):
            parser.error(f'No frames sampled from {video}')
    if args.sample_only:
        print(images)
        return

    sparse = run / 'dataset/sparse'
    sparse.mkdir()
    db = ['--database_path', 'poses.db']
    call(colmap, 'feature_extractor', *db, '--image_path', images, '--ImageReader.camera_model',
         'PINHOLE', '--ImageReader.single_camera_per_folder', '1')
    if len(args.passes) == 1 and args.fps == 30:
        match(colmap, run/'poses.db')
    else:
        call(colmap, 'sequential_matcher' if len(args.passes) == 1 else 'exhaustive_matcher', *db)
    mapper = [gpu_mapper, 'mapper', '--Mapper.ba_global_backend', 'CASPAR'] if args.gpu_global_ba else [colmap, 'mapper']
    call(*mapper, *db, '--image_path', images, '--output_path', sparse)
    if len(list(sparse.glob('*/images.bin'))) != 1:
        raise SystemExit('Need one connected camera model. Inspect dataset/sparse; add overlapping viewpoints.')
    call(brush, run / 'dataset', '--total-steps', str(args.steps), '--export-every', str(args.steps),
         '--export-path', run, '--export-name', 'scenery.ply')
    if not (run / 'scenery.ply').is_file():
        raise SystemExit('Brush did not export scenery.ply')
    print(run / 'scenery.ply')


if __name__ == '__main__':
    main()
