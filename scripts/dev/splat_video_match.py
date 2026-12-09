"""Match one time-ordered, 30 fps image sequence using existing COLMAP descriptors."""
import argparse
from contextlib import closing
from heapq import nsmallest
import math
from pathlib import Path
import re
import sqlite3
import subprocess
import tempfile

_NEAR_OFFSETS = (1, 4, 10)
_WIDE_OFFSETS = (*_NEAR_OFFSETS, 20, 32, 64)
_ANCHOR_STRIDE = 10


def _revisit_pairs(names, start_index, positions, frames):
    """Suggest sparse cross-window links that COLMAP still needs to verify visually."""
    from scipy.spatial import cKDTree

    def anchors(start, end):
        for i in range(start, end, _ANCHOR_STRIDE):
            name = names[i]
            if name not in positions:
                continue
            try:
                heading = float(frames[name].get('heading_rad'))
            except (TypeError, ValueError):
                continue
            if math.isfinite(heading):
                yield i, positions[name], heading

    old = list(anchors(0, start_index))
    if not old:
        return
    tree = cKDTree([xyz for _, xyz, _ in old])
    for j, xyz, heading in anchors(start_index, len(names)):
        candidates = []
        for index in tree.query_ball_point(xyz, 20):
            i, old_xyz, old_heading = old[index]
            # Nearby in time is covered by the normal sequence links.
            if j - i <= _WIDE_OFFSETS[-1]:
                continue
            separation = abs(math.remainder(heading - old_heading, math.tau))
            if separation <= math.pi / 6:
                candidates.append((math.dist(xyz, old_xyz), separation, i))
        for _, _, i in nsmallest(3, candidates):
            yield i, j


def _pairs(names, start_index, positions, frames):
    for i in range(max(0, start_index - _WIDE_OFFSETS[-1]), len(names) - 1):
        # Only queue pairs with at least one new frame; old matches are already in the database.
        offsets = _WIDE_OFFSETS if i % _ANCHOR_STRIDE == 0 else _NEAR_OFFSETS
        for offset in offsets:
            j = i + offset
            if start_index <= j < len(names):
                yield i, j
    if start_index and positions and frames:
        yield from _revisit_pairs(names, start_index, positions, frames)


def match(colmap, database, *, invoke=subprocess.check_call, progress=None, start_index=0, positions=None, frames=None):
    """With progress(done, total), invoke(cmd, on_line) must stream COLMAP log lines."""
    # Fixed-width frame names from replay-splat and splat-process sort chronologically.
    with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        names = [r[0] for r in db.execute('SELECT name FROM images ORDER BY name')]
    if len(names) < 2 or len({Path(n).parent for n in names}) != 1:
        raise ValueError('Expected one video sequence with at least two frames')
    if not 0 <= start_index < len(names):
        raise ValueError('Matching prefix does not leave new images')
    with tempfile.TemporaryDirectory(dir=database.parent) as tmp:
        pairs = Path(tmp) / 'pairs.txt'
        pair_count = 0
        with pairs.open('w', encoding='utf-8') as f:
            for i, j in _pairs(names, start_index, positions, frames):
                f.write(f'{names[i]} {names[j]}\n')
                pair_count += 1
        cmd = [colmap, 'matches_importer', '--database_path', database,
               '--match_type', 'pairs', '--match_list_path', pairs,
               '--FeatureMatching.use_gpu', '1']
        if progress is None:
            invoke(cmd)
            return

        # COLMAP 4.2.1 ImportedPairGenerator logs block starts and rounds the
        # logged total one too high when the last block is full.
        block_size = 1225
        full_blocks, remainder = divmod(pair_count, block_size)
        blocks = full_blocks + bool(remainder)
        started = 0

        def on_line(line):
            nonlocal started
            block = re.search(r'\bProcessing block \[(\d+)/(\d+)\]\s*$', line)
            if (block and started < blocks and int(block[1]) == started + 1
                    and int(block[2]) == full_blocks + 1):
                progress(started * block_size, pair_count)
                started += 1

        invoke(cmd, on_line)
        if started == blocks:
            progress(pair_count, pair_count)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('colmap', type=Path)
    parser.add_argument('database', type=Path)
    args = parser.parse_args()
    match(args.colmap, args.database)
