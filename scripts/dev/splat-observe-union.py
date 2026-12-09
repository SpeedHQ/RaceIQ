"""Observe track establishment in the Windows x64 COLMAP 4.2.1 cuDSS release.

python scripts/dev/splat-observe-union.py PID [--watch 30]

PSS supplies register snapshots; ReadProcessMemory reads only code fingerprints,
frames and list entries. No debugger, VA clone, target writes or suspend calls.
A one-shot observation may walk millions of 8-byte links once. Watch mode keeps
its cursor. No database, images, executable on disk, or full memory dump is read.
"""

import argparse
import ctypes as C
from ctypes import wintypes as W
from datetime import datetime, timezone
import hashlib
import json
import math
import struct
import sys
import time


# Examined executable SHA-256: d775560554491b3f5aef4f2752048d5ca9df0b2be31b91d948a67657e55b9550.
# Check the *mapped* instructions that define the layouts, including the caller.
CODE = (
    (0x1B0F40, 0x1B28A0, '145e5e62b1c12ac388510bfd9f6e1dbe7d7adcffab7ab5493c43d7850e8c153a'),
    (0x1B4220, 0x1B4660, '8954dbe640ed9a606e8e340f0f38b98dc499ed5633d55185fd536bdace25994b'),
    (0x1B00C0, 0x1B0146, '0d8ed2ee9698d387d946ad19761a4394f13a13bb4730d181cb6ad77bf263f745'),
)
P, U, H = C.c_void_p, C.c_uint32, C.c_uint16
Q = struct.Struct('<Q')


class ThreadEntry(C.Structure):  # processsnapshot.h: PSS_THREAD_ENTRY (AMD64)
    _fields_ = [('exit', U), ('teb', P), ('pid', U), ('tid', U), ('affinity', P),
                ('priority', U), ('base_priority', U), ('syscall_arg', P), ('syscall', H),
                ('times', W.FILETIME * 4), ('start', P), ('capture', W.FILETIME), ('flags', U),
                ('suspend_count', H), ('context_size', H), ('context', P)]


def check(code):
    if code:
        raise C.WinError(code)


class Observer:
    def __init__(self, pid):
        self.pid = pid
        self.k = C.WinDLL('kernel32', use_last_error=True)
        self.k.OpenProcess.restype = P
        self.read_memory = self.k.ReadProcessMemory
        self.read_memory.argtypes = [P, P, P, C.c_size_t, P]
        self.handle = P(self.k.OpenProcess(0x0400 | 0x0010, False, pid))  # QUERY_INFORMATION | VM_READ
        if not self.handle:
            raise C.WinError(C.get_last_error())
        self.index_key = self.walk_key = None

    def memory(self, address, size):
        buf = C.create_string_buffer(size)
        if not self.read_memory(self.handle, address, buf, size, None):
            raise C.WinError(C.get_last_error())
        return buf.raw

    def word(self, address):
        return Q.unpack(self.memory(address, 8))[0]

    def identify(self):
        base, needed = P(), U()
        if not self.k.K32EnumProcessModules(self.handle, C.byref(base), C.sizeof(P), C.byref(needed)):
            raise C.WinError(C.get_last_error())
        self.base = base.value
        if not self.base or any(hashlib.sha256(self.memory(self.base + lo, hi - lo)).hexdigest() != digest
                                for lo, hi, digest in CODE):
            raise ValueError('unsupported mapper code; no counters decoded')

    def snapshot(self):
        snap, marker = P(), P()
        # PSS_CAPTURE_THREADS | THREAD_CONTEXT; CONTEXT_AMD64 | CONTROL | INTEGER.
        check(self.k.PssCaptureSnapshot(self.handle, 0x180, 0x100003, C.byref(snap)))
        try:
            check(self.k.PssWalkMarkerCreate(None, C.byref(marker)))
            try:
                thread = ThreadEntry()
                while True:
                    code = self.k.PssWalkSnapshot(snap, 3, marker, C.byref(thread), C.sizeof(thread))
                    if code == 259:  # ERROR_NO_MORE_ITEMS
                        return None
                    check(code)
                    if thread.pid != self.pid or not thread.context or thread.context_size < 256:
                        continue
                    regs = struct.unpack_from('<17Q', C.string_at(thread.context, 256), 120)
                    pc = regs[-1] - self.base
                    if 0x1B2809 <= pc <= 0x1B282A or 0x1B0104 <= pc <= 0x1B0134:
                        item = self.decode(regs, pc)
                        if item:
                            # FILETIME ticks are 100 ns since 1601-01-01.
                            ticks = (thread.capture.dwHighDateTime << 32) | thread.capture.dwLowDateTime
                            item['sampled_at'] = datetime.fromtimestamp(ticks / 1e7 - 11644473600, timezone.utc).isoformat()
                            return item
            finally:
                self.k.PssWalkMarkerFree(marker)
        finally:
            self.k.PssFreeSnapshot(P(-1), snap)  # snapshot belongs to this process

    def decode(self, r, pc):
        rsp, rbp, rdi = r[4], r[5], r[7]
        grouping = pc < 0x1B0146
        # Find receives &uf (frame-30h); track_map lookup receives frame+D0h.
        fp = rbp - 0xD0 if grouping else rbp + 0x30
        caller_rsp = fp - 0x100
        if not 0x40 <= caller_rsp - rsp <= 0x1000:
            return None
        buf = self.memory(rsp, fp + 0x3C0 - rsp)
        def at(addr):
            return Q.unpack_from(buf, addr - rsp)[0]
        if at(fp + 0x3B8) != self.base + 0x1B463B:  # GlobalMapper::Solve -> EstablishTracks
            return None
        if grouping:
            # Helper saves five registers and reserves 30h. RDI = &node->root (node+18h).
            if caller_rsp - rsp != 0x60 or at(caller_rsp - 8) != self.base + 0x1B1A05:
                return None
            phase, node = 'grouping', rdi - 0x18
        else:
            # Each Find frame reserves 38h; the recursive call returns at 1B2878.
            ret = rsp + 0x38
            while ret < caller_rsp and at(ret) == self.base + 0x1B2878:
                ret += 0x40
            if ret != caller_rsp - 8:
                return None
            site = at(ret) - self.base
            if site == 0x1B192A:
                # 1B18B0..1B1925: lookup by the list node's key. RDI points to the
                # found node's mapped feature (node+1Ch); R15D:R14D is the key.
                if at(fp - 0x28) != r[12] or struct.unpack('<II', self.memory(rdi - 12, 8)) != (r[15], r[14]):
                    return None
                phase, node = 'compression', rdi - 0x1C
            elif site in (0x1B17BE, 0x1B17CF, 0x1B1801, 0x1B1813):
                # 1B1778..1B184E walks FeatureMatch[begin,end) in 8-byte increments.
                begin, end = at(fp + 0x18), at(fp + 0x20)
                if end != r[15] or not begin <= rdi < end or (end - begin) % 8 or (rdi - begin) % 8:
                    return None
                phase, node = 'union', at(caller_rsp + 0x30)
            else:
                return None
        # The pose graph map is not mutated during EstablishTracks. Check the list
        # sentinel against the captured range's end, not an inferred input count.
        graph = self.word(at(fp - 0x70) + 0x10)
        head, count = struct.unpack('<QQ', self.memory(graph + 8, 16))
        if head != at(fp + 0x40) or not count:
            return None
        result = dict(phase=phase, frame=fp, edge_head=head, edge_count=count, node=node)
        if phase == 'union':
            result.update(a=r[14], begin=begin, end=end, index=(rdi - begin) // 8)
        else:
            result.update(head=at(fp - 0x28), total=at(fp - 0x20))
        return result

    def sample(self):
        # A live stack can change after PSS captures registers. Bracket a union
        # sample with reads of the same edge/vector. Never infer a missed marker.
        previous = None
        for _ in range(24):
            item = self.snapshot()
            if item and (item['phase'] != 'union' or previous and all(
                    item[k] == previous.get(k) for k in ('phase', 'frame', 'node', 'begin', 'end'))):
                return item
            previous = item
            time.sleep(0.01)
        raise ValueError('no verified track-union, compression, or grouping sample')

    def index_edges(self, s):
        head, count = s['edge_head'], s['edge_count']
        key = (s['frame'], head, count)
        if key == self.index_key:
            return
        index = {}
        prev, node = head, self.word(head)
        for _ in range(count):
            if node == head:
                raise ValueError('edge list ended before its declared size')
            data = self.memory(node, 0x55)
            following, back, pair = struct.unpack_from('<QQQ', data)
            if prev != back:
                raise ValueError('edge list changed')
            if data[0x54]:  # 1B1868: skip invalid rotation-filtered edges.
                index[node] = (len(index), *divmod(pair, 2147483647))
            prev, node = node, following
        if node != head:
            raise ValueError('edge list exceeded its declared size')
        self.edges, self.index_key = index, key

    def count_observations(self, s):
        key = (s['phase'], s['frame'], s['head'], s['total'])
        node, done = self.cursor if key == self.walk_key else (self.word(s['head']), 0)
        value = P()
        out = C.byref(value)
        # Only the first 8 bytes of each node, no heap scan. Links stay fixed
        # throughout Compress and grouping; the two phases traverse independently.
        while node != s['node']:
            if node == s['head'] or done >= s['total']:
                raise ValueError('sampled observation is not on the active list')
            if not self.read_memory(self.handle, node, out, 8, None):
                raise C.WinError(C.get_last_error())
            node, done = value.value, done + 1
        if done >= s['total']:
            raise ValueError('observation index exceeds container size')
        self.walk_key, self.cursor = key, (node, done)
        return done

    def report(self):
        s = self.sample()
        self.index_edges(s)
        out = dict(pid=self.pid, status='observed', sampled_at=s['sampled_at'], phase=s['phase'],
                   valid_pairs_total=len(self.edges))
        if s['phase'] == 'union':
            if s['node'] not in self.edges:
                raise ValueError('edge not present in verified traversal')
            done, a, b = self.edges[s['node']]
            if a != s['a']:
                raise ValueError('sampled image does not match active edge')
            out.update(valid_pairs_done=done, image_id1=a, image_id2=b, matches_done_in_pair=s['index'],
                       matches_in_pair=(s['end'] - s['begin']) // 8)
        else:
            out.update(valid_pairs_done=len(self.edges), observations_done=self.count_observations(s),
                       observations_total=s['total'])
        # Reject data if the solver departed the phase during live traversal.
        after = self.sample()
        if any(after.get(k) != s.get(k) for k in ('phase', 'frame', 'edge_head', 'edge_count', 'head', 'total')):
            raise ValueError('track phase changed during observation')
        return out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('pid', type=int)
    parser.add_argument('--watch', type=float, metavar='SECONDS', help='Repeat until a verified counter is unavailable')
    args = parser.parse_args()
    if args.pid <= 0 or args.pid > 0xffffffff or args.watch is not None and (not math.isfinite(args.watch) or args.watch < 1):
        parser.error('need a valid PID and --watch interval of at least one second')
    try:
        if sys.platform != 'win32' or C.sizeof(P) != 8 or C.sizeof(ThreadEntry) != 120:
            raise ValueError('64-bit Windows Python required')
        observer = Observer(args.pid)
        try:
            observer.identify()
            while True:
                print(json.dumps(observer.report()), flush=True)
                if args.watch is None:
                    return 0
                time.sleep(args.watch)
        finally:
            observer.k.CloseHandle(observer.handle)
    except (OSError, ValueError) as exc:
        print(json.dumps(dict(pid=args.pid, status='unavailable', reason=str(exc))), flush=True)
        return 1
    except KeyboardInterrupt:
        return 0


if __name__ == '__main__':
    raise SystemExit(main())
