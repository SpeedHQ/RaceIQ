"""Cooperative cancellation and restricted checkpoint I/O for local splat training."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import os
import signal
import subprocess
import sys
import time


class StopRequested(Exception):
    pass


def check_stop(path):
    if path is not None and path.is_file() and path.resolve() == path:
        raise StopRequested()


def limit_progress(report):
    """Publish advancing counts at most twice a second, plus the first and last counts."""
    last_done = -1
    next_report = 0

    def progress(done, total):
        nonlocal last_done, next_report
        now = time.monotonic()
        if total > 0 and last_done < done <= total and (now >= next_report or done == total):
            report(done, total)
            last_done, next_report = done, now + .5

    return progress


def run_child(cmd, stop_file, cwd=None, *, on_line=None, stdout_progress=False):
    check_stop(stop_file)
    # COLMAP logs to stderr. FFmpeg can reserve stdout for a separate progress protocol.
    pipe = subprocess.PIPE if on_line is not None else None
    with ExitStack() as stack, subprocess.Popen(
        cmd, cwd=cwd, start_new_session=os.name != 'nt', text=True, errors='replace',
        stdout=pipe if stdout_progress else None, stderr=None if stdout_progress else pipe,
    ) as child:
        try:
            reader = None
            if on_line is not None:
                stream = child.stdout if stdout_progress else child.stderr

                def read_lines():
                    for line in stream:
                        if not stdout_progress:
                            print(line, end='', file=sys.stderr, flush=True)
                        on_line(line)

                reader = stack.enter_context(ThreadPoolExecutor(max_workers=1)).submit(read_lines)
            while True:
                check_stop(stop_file)
                if reader is not None and reader.done():
                    reader.result()
                try:
                    code = child.wait(timeout=.2)
                    break
                except subprocess.TimeoutExpired:
                    pass
            if reader is not None:
                reader.result()
            check_stop(stop_file)
            if code:
                raise subprocess.CalledProcessError(code, cmd)
        finally:
            if child.poll() is None:
                # A COLMAP launcher can wrap the actual GPU executable.
                if os.name == 'nt':
                    taskkill = os.path.join(os.environ['SystemRoot'], 'System32', 'taskkill.exe')
                    subprocess.run([taskkill, '/PID', str(child.pid), '/T', '/F'],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                    if child.poll() is None:
                        child.kill()
                else:
                    try:
                        os.killpg(child.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                child.wait()


def load_checkpoint(path, *, map_location=None):
    import numpy as np
    import torch

    # Older gsplat strategy/Adam states contain NumPy float64 scene scales.
    # Allow only the scalar constructor and dtype, never arbitrary pickle globals.
    from numpy.core.multiarray import scalar
    allowed = [np.dtype, type(np.dtype('float64')), scalar]
    torch.serialization.add_safe_globals(allowed)
    return torch.load(path, map_location=map_location, mmap=True, weights_only=True)
