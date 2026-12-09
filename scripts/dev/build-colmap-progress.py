"""Build the instrumented 4.2.1 CUDA-cuDSS-Caspar CLI in a new directory.

Use the x64 VS 2022 Developer Command Prompt with CMake, Ninja, Git, CUDA
12.8.1 (CUDA_PATH), and cuDSS 0.7.1.4 for CUDA 12 (CUDSS_ROOT). See the
release builder's .github/workflows/build-colmap.yml for SDK installation:
https://github.com/lyehe/build_gpu_colmap/blob/64a35e1c97fea0911e2029f96da83e272f700975/.github/workflows/build-colmap.yml

--patch-only needs only Git and Python. It applies both patches to the pinned
source without fetching build dependencies. Neither mode launches a mapper.

For a new checkpointed run, invoke the printed executable by path. Keep the
original global_mapper arguments and add --checkpoint_path NEW_ROOT. Use a
closed current-schema database. Resume with the same inputs and mapper options,
a fresh output_path, --checkpoint_path NEW_ROOT --resume_path OLD_ROOT
--resume_stage STAGE. Stages: rotation, tracks, positioning, ba, refinement.
"""
import argparse
import os
from pathlib import Path
import shutil
import subprocess


BUILDER = '64a35e1c97fea0911e2029f96da83e272f700975'
COLMAP = 'bd1fcf654d2dd8fefa1466999c190a246f83f4b9'
PATCHES = [
    Path(__file__).resolve().with_name(f'colmap-4.2.1-{name}.patch')
    for name in ('track-progress', 'stage-checkpoints')
]


def revision(path):
    return subprocess.check_output(['git', '-C', path, 'rev-parse', 'HEAD'], text=True).strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('destination', type=Path, help='New build directory; existing directories are never modified')
    parser.add_argument('--patch-only', action='store_true', help='Apply the instrumentation only (no native toolchain needed)')
    args = parser.parse_args()
    root = args.destination.resolve()
    if root.exists():
        parser.error(f'Destination already exists: {root}')
    env = os.environ.copy()
    if not args.patch_only:
        if os.name != 'nt':
            parser.error('Windows build required; use --patch-only to inspect the source on other platforms')
        for command in ('cl', 'dumpbin', 'cmake', 'ninja', 'nvcc', 'powershell'):
            if not shutil.which(command):
                parser.error(f'Missing {command}; see --help for the Windows build prerequisites')
        cuda_bin = Path(env['CUDA_PATH']) / 'bin' if env.get('CUDA_PATH') else None
        if not cuda_bin or not (cuda_bin / 'nvcc.exe').is_file():
            parser.error('CUDA_PATH must point to the CUDA 12.8.1 development toolkit')
        cudss = Path(env.get('CUDSS_ROOT', ''))
        config = cudss / 'lib/12/cmake/cudss'
        if not (cudss / 'include/cudss.h').is_file() or not config.is_dir():
            parser.error('CUDSS_ROOT must point to the unpacked cuDSS 0.7.1.4 CUDA 12 SDK')
        # The upstream Windows finder also checks Program Files; let Ceres find
        # the package when using the CI archive extracted elsewhere.
        env['cudss_DIR'] = str(config.resolve())
        env['PATH'] = str(cuda_bin) + os.pathsep + env['PATH']

    subprocess.run(['git', 'clone', '--depth', '1', '--branch', 'v4.2.1',
                    'https://github.com/lyehe/build_gpu_colmap.git', root], check=True)
    if revision(root) != BUILDER:
        raise SystemExit('Unexpected release builder revision; refusing to build')
    subprocess.run(['git', '-C', root, '-c', 'core.autocrlf=false', 'submodule', 'update',
                    '--init', '--depth', '1', 'third_party/colmap'], check=True)
    source = root / 'third_party/colmap'
    if revision(source) != COLMAP:
        raise SystemExit('Unexpected COLMAP source revision; refusing to patch')
    for patch in PATCHES:
        subprocess.run(['git', '-C', source, 'apply', '--index', patch], check=True)
    print(f'Applied track instrumentation and stage checkpoints to {COLMAP} in {source}', flush=True)
    if args.patch_only:
        return

    subprocess.run(['git', '-C', root, 'submodule', 'update', '--init', '--recursive',
                    'third_party/ceres-solver', 'third_party/vcpkg'], check=True)
    subprocess.run(['git', '-C', source, 'submodule', 'update', '--init', '--recursive'], check=True)
    subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
                    root / 'scripts_windows/build_colmap.ps1', '-Configuration', 'Release'], cwd=root, env=env, check=True)

    install = root / 'build/install/colmap'
    binary = install / 'bin/colmap.exe'
    # CI packages these in addition to the DLLs copied by build_colmap.ps1.
    for pattern in ('nvrtc64_*.dll', 'nvrtc-builtins64_*.dll', 'nvJitLink_*.dll'):
        for dll in cuda_bin.glob(pattern):
            shutil.copy2(dll, binary.parent / dll.name)
    targets = (install / 'share/colmap/colmap-targets.cmake').read_text(encoding='utf-8')
    dependencies = subprocess.check_output(['dumpbin', '/dependents', binary], text=True).lower()
    if ('caspar_lib_core' not in targets or 'cudss64_0.dll' not in dependencies
            or not (binary.parent / 'cudss64_0.dll').is_file()):
        raise SystemExit('Incomplete build: expected CASPAR export and linked, bundled cuDSS runtime')
    help_text = subprocess.check_output([binary, 'global_mapper', '--help'], stderr=subprocess.STDOUT, text=True)
    if not all(flag in help_text for flag in ('--checkpoint_path', '--resume_stage', '--resume_path')):
        raise SystemExit('Incomplete build: global_mapper does not advertise the stage checkpoint options')
    print(f'Instrumented mapper: {binary}')


if __name__ == '__main__':
    main()
