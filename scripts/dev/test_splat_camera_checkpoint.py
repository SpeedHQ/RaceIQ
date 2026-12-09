from contextlib import closing
import os
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest

import splat_camera_checkpoint as checkpoints


class CameraCheckpointTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.capture = Path(temp.name).resolve()
        (self.capture / 'video.mkv').write_bytes(b'video')
        (self.capture / 'frames.csv').write_bytes(b'frames')
        self.identity = checkpoints.source_identity(self.capture)
        run = self.make_run('first')
        images = run / 'visual/images'
        images.mkdir(parents=True)
        self.names = [f'{index:06}.jpg' for index in range(1, 9)]
        for name in self.names:
            (images / name).write_bytes(b'image')
        with closing(sqlite3.connect(run / 'poses.db')) as db, db:
            db.executescript('''
                CREATE TABLE cameras (camera_id INTEGER PRIMARY KEY, width INTEGER, height INTEGER);
                CREATE TABLE images (image_id INTEGER PRIMARY KEY, camera_id INTEGER, name TEXT UNIQUE);
                CREATE TABLE descriptors (image_id INTEGER, data BLOB);
                CREATE TABLE matches (pair_id INTEGER, data BLOB);
                CREATE TABLE two_view_geometries (pair_id INTEGER, rows INTEGER);
                INSERT INTO cameras VALUES (1, 1920, 1080);
                INSERT INTO descriptors VALUES (1, X'12');
                INSERT INTO matches VALUES (1, X'34');
                INSERT INTO two_view_geometries VALUES (1, 15);
                ''')
            db.executemany('INSERT INTO images VALUES (?, 1, ?)', enumerate(self.names, 1))
        self.source = checkpoints.publish_matched(run, self.capture, self.identity)

    def make_run(self, name):
        run = self.capture / f'training-{name}'
        run.mkdir()
        return run

    def extend(self, *, replace_image_id=False):
        run = self.make_run('second')
        checkpoints.append_matched(self.source, run, self.capture)
        output = run / 'poses.db'
        self.assertFalse(output.samefile(self.source.db))
        (run / 'visual/images/000009.jpg').write_bytes(b'new image')
        with closing(sqlite3.connect(output)) as db, db:
            self.assertEqual(db.execute('SELECT * FROM descriptors').fetchone(), (1, b'\x12'))
            self.assertEqual(db.execute('SELECT * FROM matches').fetchone(), (1, b'\x34'))
            self.assertEqual(db.execute('SELECT * FROM two_view_geometries').fetchone(), (1, 15))
            db.execute("INSERT INTO images VALUES (9, 1, '000009.jpg')")
            if replace_image_id:
                db.execute('UPDATE images SET image_id = 99 WHERE image_id = 8')
        return checkpoints.publish_matched(run, self.capture, self.identity)

    def completed_model(self):
        path = self.source.run / 'telemetry/mapped/0'
        path.mkdir(parents=True)
        for name in ('cameras.bin', 'images.bin', 'points3D.bin', 'rigs.bin', 'frames.bin'):
            (path / name).write_bytes(b'sparse model')
        checkpoints.publish_model(self.source.run, 'telemetry', path)
        cameras = {1: SimpleNamespace(width=1920, height=1080)}
        images = {index: SimpleNamespace(name=name, image_id=index, camera_id=1, has_pose=True)
                  for index, name in enumerate(self.names, 1)}
        reconstruction = SimpleNamespace(cameras=cameras, images=images, is_valid=lambda: True,
                                         num_reg_images=lambda: len(images), num_points3D=lambda: 4)
        return path, SimpleNamespace(Reconstruction=lambda _: reconstruction)

    def test_append_shares_only_images_and_keeps_original_source_identity(self):
        target = self.extend()
        self.assertEqual((self.source.frame_count, target.frame_count), (8, 9))
        self.assertEqual(target.identity, self.source.identity)
        self.assertTrue((target.images / self.names[0]).samefile(self.source.images / self.names[0]))
        with closing(sqlite3.connect(self.source.db)) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM images').fetchone(), (8,))
        self.assertEqual(checkpoints.discover(self.source.run), self.source)
        self.assertEqual(checkpoints.discover(target.run), target)
        (self.capture / 'frames.csv').write_bytes(b'replaced original frames')
        self.assertIsNone(checkpoints.discover(self.source.run))
        self.assertIsNone(checkpoints.discover(target.run))
        with self.assertRaises(ValueError):
            checkpoints.append_matched(self.source, self.make_run('stale'), self.capture)

    def test_matched_database_with_a_write_alias_cannot_be_branched(self):
        os.link(self.source.db, self.capture / 'write-alias.db')
        self.assertIsNone(checkpoints.discover(self.source.run))
        with self.assertRaises(ValueError):
            checkpoints.append_matched(self.source, self.make_run('linked-db'), self.capture)

    def test_cancelled_append_does_not_publish_or_leave_partial_database(self):
        run = self.make_run('stopped')

        def stop():
            raise InterruptedError('stopped')

        with self.assertRaises(InterruptedError):
            checkpoints.append_matched(self.source, run, self.capture, stop)
        self.assertFalse((run / 'poses.db').exists())
        self.assertFalse((run / 'poses.partial').exists())
        self.assertFalse((run / 'visual/images').exists())
        self.assertIsNone(checkpoints.discover(run))

    def test_finished_prefix_is_only_a_seed_for_an_extension(self):
        path, pycolmap = self.completed_model()
        target = self.extend()
        expected = [*self.names, '000009.jpg']
        branch = checkpoints.restore_matched(self.source, self.make_run('resume'), self.capture)
        self.assertEqual(checkpoints.reusable_model(branch, 'telemetry', pycolmap, image_names=self.names),
                         (path, True))
        self.assertIsNone(checkpoints.reusable_model(self.source, 'telemetry', pycolmap, image_names=expected))
        self.assertEqual(checkpoints.reusable_model(self.source, 'telemetry', pycolmap,
                                                    image_names=expected, target=target), (path, False))
        self.assertIsNone(checkpoints.reusable_model(self.source, 'telemetry', pycolmap,
                                                    image_names=expected[1:], target=target))

    def test_seed_rejects_changed_image_ids_in_the_target_db(self):
        _, pycolmap = self.completed_model()
        target = self.extend(replace_image_id=True)
        self.assertIsNone(checkpoints.reusable_model(self.source, 'telemetry', pycolmap, target=target))


if __name__ == '__main__':
    unittest.main()
