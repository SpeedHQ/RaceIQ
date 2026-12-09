"""Focused preview window, frame coverage, and incremental COLMAP pair tests."""
from contextlib import closing
from pathlib import Path
import runpy
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from splat_video_match import match


PIPELINE = runpy.run_path(str(Path(__file__).with_name('splat-process.py')))


class PreviewWindowTest(unittest.TestCase):
    def test_preflight_recommends_first_usable_duration_after_a_straight(self):
        import numpy as np
        times = list(range(0, 8000, 50))
        frames = {i: {'elapsed_ms': t} for i, t in enumerate(times)}
        positions = {i: (i * .3, 0, 0 if t < 2000 else 8 * np.sin((t - 2000) / 400))
                     for i, t in enumerate(times)}
        choose = PIPELINE['calibration_window']
        from bisect import bisect_left
        import re
        with self.assertRaisesRegex(ValueError, 'duration to (\\d+) seconds') as result:
            choose(frames, positions, end=40, preview_times=times)
        seconds = int(re.search(r'duration to (\d+) seconds', str(result.exception))[1])
        self.assertGreater(seconds, 2)
        for duration in range(2, seconds):
            with self.assertRaisesRegex(ValueError, 'No qualifying window'):
                choose(frames, positions, end=bisect_left(times, duration * 1000))
        window = choose(frames, positions, end=bisect_left(times, seconds * 1000))
        self.assertLess(times[window[-1]], seconds * 1000)

    def test_exclusive_boundaries_and_partial_tail(self):
        extent = PIPELINE['_batch_extent']
        times = [0, 111, 999.5, 1000, 1490, 2000, 2010]
        self.assertEqual(extent(times, 1, 1, 0), (3, 1))
        self.assertEqual(extent(times, 1, 2, 3), (5, 2))
        self.assertEqual(extent(times, 1, 3, 5), (7, 3))
        with self.assertRaisesRegex(ValueError, 'does not match'):
            extent(times, 1, 2, 2)
        with self.assertRaisesRegex(ValueError, 'does not match'):
            extent(times, 1, 4, 7)

    def test_recording_stall_skips_empty_windows_and_resumes_same_extent(self):
        extent = PIPELINE['_batch_extent']
        times = [0, 999, 4400, 4900, 5000]
        self.assertEqual(extent(times, 1, 2, 2), (4, 5))
        self.assertEqual(extent(times, 1, 5, 2), (4, 5))
        self.assertEqual(extent(times, 1, 6, 4), (5, 6))

    def test_legacy_window_uses_sorted_original_presentation_times(self):
        timing = PIPELINE['_check_video_timing']

        def probe(cmd, stop, *, on_line, stdout_progress):
            self.assertEqual(cmd[0], 'ffprobe')
            for line in ('1.250001', '2.250001', '1.440001'):
                on_line(line)

        frames = {f'{i:06}.jpg': {'elapsed_ms': None} for i in range(1, 4)}
        with patch.dict(timing.__globals__, run_child=probe):
            elapsed = timing(Path('video.mkv'), frames, Path('stop.request'), require_clock=True)
        self.assertEqual(elapsed, [0, 190, 1000])
        self.assertEqual(PIPELINE['_batch_extent'](elapsed, 1, 1, 0), (2, 1))

    def test_old_seed_is_not_a_completed_tail(self):
        covers = PIPELINE['_covers_new_frames']
        old = set(range(100))
        self.assertFalse(covers(old, {100}))
        self.assertTrue(covers(old | {100}, {100}))
        self.assertFalse(covers(old | {100, 101, 102}, set(range(100, 105))))
        self.assertTrue(covers(old | {100, 101, 102, 103}, set(range(100, 105))))


class PreviewPairTest(unittest.TestCase):
    def test_tail_adds_temporal_and_verified_revisit_candidates_only(self):
        names = [f'{i + 1:06}.jpg' for i in range(151)]
        positions = {names[i]: xyz for i, xyz in {
            0: [2, 0, 0], 10: [.1, 0, 0], 20: [2.5, 0, 0], 30: [1.5, 0, 0],
            40: [8, 0, 0], 50: [1, 0, 0], 60: [1, 25, 0], 150: [0, 0, 0],
        }.items()}
        frames = {names[i]: {'heading_rad': heading} for i, heading in {
            0: 3.12, 10: 0, 20: -3, 30: -3.1, 40: -3.1, 50: 'NaN', 60: -3.1, 150: -3.12,
        }.items()}
        with tempfile.TemporaryDirectory() as tmp:
            dbpath = Path(tmp) / 'poses.db'
            with closing(sqlite3.connect(dbpath)) as db, db:
                db.execute('CREATE TABLE images(name TEXT)')
                db.executemany('INSERT INTO images VALUES (?)', [(name,) for name in reversed(names)])

            pairs = []

            def invoke(cmd):
                self.assertEqual(cmd[1], 'matches_importer')
                self.assertEqual(cmd[cmd.index('--match_type') + 1], 'pairs')
                path = cmd[cmd.index('--match_list_path') + 1]
                pairs.extend(tuple(line.split()) for line in path.read_text().splitlines())

            match('colmap', dbpath, invoke=invoke)
            default = set(pairs)
            pairs.clear()
            match('colmap', dbpath, invoke=invoke, start_index=150, positions=positions, frames=frames)

        tail = names[-1]
        self.assertIn((names[-2], tail), pairs)
        self.assertEqual(len(pairs), len(set(pairs)))
        self.assertEqual(set(pairs), {pair for pair in default if pair[1] == tail} |
                         {(names[i], tail) for i in (0, 20, 30)})


if __name__ == '__main__':
    unittest.main()
