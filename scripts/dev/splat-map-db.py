"""Create a separate COLMAP 4.2.1 mapping database with fewer redundant verified observations."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

import numpy as np


def prepare(source, output, cap):
    # Reserve the destination exclusively: never modify the capture database or an earlier run.
    with closing(sqlite3.connect(source.resolve().as_uri() + '?mode=ro', uri=True)) as src:
        with output.open('xb'):
            pass
        with closing(sqlite3.connect(output)) as dst:
            src.backup(dst)
            before = after = 0
            with dst:
                for pair, rows, cols, blob in src.execute('SELECT pair_id, rows, cols, data FROM two_view_geometries'):
                    before += rows
                    after += min(rows, cap)
                    if rows <= cap:
                        continue
                    matches = np.frombuffer(blob, dtype='<u4').reshape(rows, cols)
                    if cols != 2:
                        raise ValueError(f'Unexpected match layout for pair {pair}')
                    # Prefer low-index features at both ends consistently across adjacent pairs.
                    # An independent random sample per pair would fragment multi-view tracks.
                    rank = matches.max(axis=1)
                    selected = np.argsort(rank, kind='stable')[:cap]
                    dst.execute('UPDATE two_view_geometries SET rows=?, data=? WHERE pair_id=?',
                                (cap, matches[np.sort(selected)].tobytes(), pair))
    print(f'Verified correspondences: {before:,} -> {after:,}. Frame and pair counts unchanged.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--cap', type=int, default=512, help='Maximum verified matches per image pair')
    args = parser.parse_args()
    if args.cap < 15:
        parser.error('--cap must retain at least 15 matches (global mapper minimum)')
    prepare(args.source, args.output, args.cap)
