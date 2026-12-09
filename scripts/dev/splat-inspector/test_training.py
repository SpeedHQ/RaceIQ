import json
import sqlite3
import unittest
from contextlib import closing
from http.client import HTTPConnection
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest.mock import patch

import training
from serve import Handler, ThreadingHTTPServer


class QuietHandler(Handler):
    def log_message(self, *_):
        pass


class InspectorTrainingTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        video = self.root / 'video.mkv'
        video.write_bytes(b'capture')
        (self.root / 'frames.csv').write_text('frame,x,y,z\n' + ''.join(f'{i},0,0,0\n' for i in range(375)),
                                             encoding='utf-8')
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), QuietHandler)
        self.addCleanup(self.server.server_close)
        self.host = f'127.0.0.1:{self.server.server_port}'
        self.server.hosts = {self.host}
        self.server.assets = {}
        self.training = training.Training(self.root, video, self.server.assets, steps=35, save_every=0)
        self.server.training = self.training
        thread = Thread(target=self.server.serve_forever, kwargs={'poll_interval': 0.01}, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)

    def request(self, path, payload=None):
        with closing(HTTPConnection('127.0.0.1', self.server.server_port, timeout=3)) as connection:
            if payload is None:
                connection.request('GET', path)
            else:
                connection.request('POST', path, json.dumps(payload), headers={
                    'Origin': f'http://{self.host}', 'Content-Type': 'application/json',
                })
            with connection.getresponse() as response:
                return response.status, response.read()

    def api(self, payload=None):
        code, body = self.request('/api/training', payload)
        return code, json.loads(body)

    def status(self):
        code, status = self.api()
        self.assertEqual(code, 200, status)
        return status

    def complete(self, name, *, batch_end=None, parent=None):
        run = self.root / name
        result = run / 'telemetry/result'
        result.mkdir(parents=True)
        (result / 'metrics.json').write_text('{"steps":35}', encoding='utf-8')
        (result / 'scenery.ply').write_bytes(name.encode())
        (result / 'heldout-preview.png').write_bytes(b'preview')
        progress = dict(state='completed', stage='complete', step=35, total=35, message='Training complete.',
                        saveEvery=0, datasetRun=name)
        if batch_end is not None:
            progress.update(batchSeconds=9, batchEnd=batch_end, batchTotal=375, batchIndex=2 if parent else 1)
        if parent:
            progress['parentRun'] = parent.name
        (run / 'progress.json').write_text(json.dumps(progress), encoding='utf-8')
        return run

    def publish_camera_checkpoint(self, run):
        images = run / 'visual/images'
        images.mkdir(parents=True)
        count = json.loads((run / 'progress.json').read_text(encoding='utf-8'))['batchEnd']
        names = [f'{i:06}.jpg' for i in range(1, count + 1)]
        for name in names:
            (images / name).write_bytes(b'frame')
        with closing(sqlite3.connect(run / 'poses.db')) as db, db:
            db.executescript('''
                CREATE TABLE images (name TEXT, image_id INT, camera_id INT);
                CREATE TABLE cameras (camera_id INT, width INT, height INT);
                CREATE TABLE two_view_geometries (rows INT);
                INSERT INTO cameras VALUES (1, 1, 1);
                INSERT INTO two_view_geometries VALUES (15);
            ''')
            db.executemany('INSERT INTO images VALUES (?, ?, 1)', [(name, i) for i, name in enumerate(names, 1)])
        camera = run_path(str(training.PIPELINE.with_name('splat_camera_checkpoint.py')))
        camera['publish_matched'](run, self.root, camera['source_identity'](self.root))
        return images

    def launch(self, payload, arguments, name, **options):
        # Run the supervisor at the publication boundary instead of launching CUDA.
        with patch.object(training, 'threading') as threads, patch.object(training.subprocess, 'Popen') as spawn:
            spawn.return_value.wait.return_value = 0
            code, status = self.api(payload)
            self.assertEqual(code, 202, status)
            worker = threads.Thread.call_args.kwargs
            self.addCleanup(worker['args'][0].close)
            self.assertEqual(spawn.call_count, 1)
            self.assertEqual(spawn.call_args.args[0][8:], arguments)
            self.assertEqual(status['state'], 'starting')
            self.assertTrue(status['busy'])
            self.assertFalse(status['canContinue'])
            self.assertEqual(self.api({'action': 'continue'})[0], 409)
            run = self.complete(name, **options)
            worker['target'](*worker['args'])
            return run

    def test_extension_shows_optimizer_progress_before_publication(self):
        result = self.complete('training-1') / 'telemetry/result'
        pending = result / 'snapshots/.step-000070.partial'
        pending.mkdir(parents=True)
        for step, phase in [(49, 'Training'), (70, 'Evaluating')]:
            report = dict(start=35, step=step, total=70, phase=phase)
            (pending / 'extension.json').write_text(json.dumps(report))
            status = self.status()
            self.assertEqual(status['extension'], report)
            self.assertNotIn('training-1/step-000070', [c['id'] for c in status['checkpoints']])
        for name in ('scenery.ply', 'heldout-preview.png', 'metrics.json'):
            (pending / name).write_bytes((result / name).read_bytes())
        pending.rename(pending.with_name('step-000070'))
        self.assertEqual(self.status()['extension'], dict(report, phase='Complete'))

    def test_rejects_invalid_duration_and_continue_without_preview(self):
        for value in (0, -1, 1.5, 2.0, True, '20', None):
            with self.subTest(value=value):
                self.assertEqual(self.api({'action': 'preview', 'batchSeconds': value})[0], 400)
        self.assertEqual(self.api({'action': 'preview'})[0], 400)
        self.assertEqual(self.api({'action': 'continue', 'batchSeconds': 20})[0], 400)
        self.assertEqual(self.api({'action': 'continue'})[0], 409)
        self.assertFalse(self.status()['canContinue'])

    def test_continue_rechecks_real_checkpoint_and_both_locks(self):
        preview = self.complete('training-1', batch_end=270)
        self.assertFalse(self.status()['canContinue'])
        self.assertEqual(self.api({'action': 'continue'})[0], 409)
        images = self.publish_camera_checkpoint(preview)
        self.assertTrue(self.status()['canContinue'])
        for lock in (self.training.pipeline_lock, self.training.launch_lock):
            with self.training.acquire(lock):
                self.assertFalse(self.status()['canContinue'])
                self.assertEqual(self.api({'action': 'continue'})[0], 409)
        (images / '000001.jpg').unlink()
        self.assertFalse(self.status()['canContinue'])
        self.assertEqual(self.api({'action': 'continue'})[0], 409)

    def test_explicit_launches_keep_prior_previews_selectable(self):
        first = self.launch({'action': 'preview', 'batchSeconds': 9}, ['--batch-seconds', '9'],
                            'training-1', batch_end=270)
        self.publish_camera_checkpoint(first)
        status = self.status()
        self.assertTrue(status['canContinue'])
        self.assertEqual((status['batchSeconds'], status['batchEnd'], status['batchTotal']), (9, 270, 375))
        self.assertEqual(self.training.latest(), first)

        tail = self.launch({'action': 'continue'}, ['--continue-batch'], 'training-2', batch_end=375, parent=first)
        status = self.status()
        self.assertFalse(status['canContinue'])
        self.assertEqual(status['parentRun'], first.name)
        self.assertEqual([entry['id'] for entry in status['checkpoints']], ['training-1/final', 'training-2/final'])
        self.assertEqual(self.api({'action': 'continue'})[0], 409)

        full = self.launch({}, [], 'training-3')
        status = self.status()
        self.assertFalse(status['canContinue'])
        self.assertNotIn('batchSeconds', status)
        for entry, run in zip(status['checkpoints'], (first, tail, full), strict=True):
            self.assertEqual(entry['id'], f'{run.name}/final')
            self.assertEqual(self.request(entry['ply']), (200, run.name.encode()))


if __name__ == '__main__':
    unittest.main()
