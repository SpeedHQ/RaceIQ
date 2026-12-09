"""Train one CUDA scenery splat; exclude every eighth registered view from image loss."""
import argparse
from collections import deque
from concurrent.futures import ThreadPoolExecutor
import json
from splat_training_control import StopRequested, check_stop, limit_progress, load_checkpoint, run_child
from pathlib import Path
import random

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('dataset', type=Path)
parser.add_argument('output', type=Path)
parser.add_argument('--steps', type=int, default=20000)
parser.add_argument('--until-step', type=int, help='Checkpoint and evaluate at this step without changing the full optimizer schedule')
parser.add_argument('--save-every', type=int, default=10000, help='Steps between inspection snapshots; 0 disables them')
parser.add_argument('--resume', type=Path, help='Resume a trusted checkpoint using the same dataset, total steps, and a new output directory')
parser.add_argument('--extend-completed', action='store_true',
                    help='Continue a completed optimizer checkpoint on the same dataset to a higher step target')
parser.add_argument('--stop-file', type=Path, help='Stop and save at a training step boundary when this file appears')
parser.add_argument('--guidance', type=Path, help='Training-view depth and denoising bundle from splat_guidance.py')
parser.add_argument('--sky-cleanup', action='store_true', help='Match source sky color and gradients to suppress rendered streaks')
parser.add_argument('--check-guidance', metavar='FRAME', help='Check one guided loss and its gradients without updating or saving a model')
args = parser.parse_args()
root = args.dataset
if args.stop_file is not None:
    args.stop_file = args.stop_file.absolute()
try:
    check_stop(args.stop_file)
except StopRequested:
    raise SystemExit(76)

import numpy as np
import pycolmap
import torch
from PIL import Image
from scipy.spatial import cKDTree
from gsplat import rasterization, DefaultStrategy
from gsplat.exporter import export_splats
if args.check_guidance and not (args.guidance and args.resume):
    parser.error('--check-guidance requires --guidance and --resume')
if args.save_every < 0:
    parser.error('--save-every must be nonnegative')
if args.extend_completed and not args.resume:
    parser.error('--extend-completed requires --resume')
if args.steps < 1 or not torch.cuda.is_available():
    parser.error('Need CUDA and positive --steps')
print('CUDA', torch.version.cuda, torch.cuda.get_device_name(0), flush=True)
torch.manual_seed(42)
rng = random.Random(42)

def gpu(x):
    return torch.as_tensor(x, dtype=torch.float32, device='cuda')

def prefetched_targets(views, steps, size):
    """Decode in parallel; yield one CUDA target per step in seeded sampling order."""
    width, height = size
    copy_stream = torch.cuda.Stream()
    train_stream = torch.cuda.current_stream()
    pending = deque()

    def decode(path, host, consumed):
        if consumed is not None:
            consumed.synchronize()  # Both buffers are free before reusing this slot.
        with Image.open(path) as src:
            np.copyto(host.numpy(), np.asarray(src.convert('RGB')))

    with ThreadPoolExecutor(max_workers=2) as pool:
        def enqueue(host, device, consumed=None):
            view = rng.choice(views)
            pending.append((view, host, device, pool.submit(decode, view[2], host, consumed)))

        slots = min(4, steps)
        for _ in range(slots):
            host = torch.empty((height, width, 3), dtype=torch.uint8, pin_memory=True)
            enqueue(host, torch.empty_like(host, device='cuda'))
        for step in range(steps):
            view, host, device, ready = pending.popleft()
            ready.result()
            with torch.cuda.stream(copy_stream):
                device.copy_(host, non_blocking=True)
            train_stream.wait_stream(copy_stream)
            pixels = device.float().div_(255)
            if step + slots < steps:
                enqueue(host, device, train_stream.record_event())
            yield view, pixels

def sky_residual(pred, pixels, step):
    # Sample different pixel phases without a full-resolution auxiliary render.
    rows = slice(step % 4, pixels.shape[0] // 2, 4)
    cols = slice((step // 4) % 4, None, 4)
    src = pixels[rows, cols]
    r, g, b = src.unbind(-1)
    # Stop each column at the first non-sky sample; never mask the screen center.
    sky = ((b > r + .08) & (g > r + .03) & (b >= g)).int().cumprod(0, dtype=torch.int32).bool()
    residual = pred[rows, cols] - src
    valid = sky[1:, 1:] & sky[:-1, 1:] & sky[1:, :-1]
    center = residual[1:, 1:]
    error = center.abs() + (center - residual[:-1, 1:]).abs() + (center - residual[1:, :-1]).abs()
    return (error * valid[..., None]).sum() / (3 * valid.sum().clamp_min(1))

def train():
    check_stop(args.stop_file)
    rec = pycolmap.Reconstruction(root / 'sparse/0')
    if rec.num_reg_images() < 8 or rec.num_points3D() < 4:
        raise ValueError('Need at least eight registered views and four sparse points')
    if not args.check_guidance:
        args.output.mkdir()
    pts = list(rec.points3D.values())
    xyz = np.stack([p.xyz for p in pts])
    views = []
    resize_inputs = []
    image_root = (root/'images').resolve(strict=True)
    for image in sorted(rec.images.values(), key=lambda im: im.name):
        check_stop(args.stop_file)
        cam = rec.cameras[image.camera_id]
        height = min(cam.height, 1080)
        size = (max(1, round(cam.width * height / cam.height)), height)
        K = cam.calibration_matrix(); K[0] *= size[0] / cam.width; K[1] *= size[1] / cam.height
        mat = np.eye(4); mat[:3] = image.cam_from_world().matrix()
        path = image_root / image.name
        if not path.is_relative_to(image_root) or path.resolve() != path or not path.is_file():
            raise ValueError(f'Unsafe or missing dataset image: {image.name}')
        if height < cam.height:
            resize_inputs.append(path)
            path = args.output/'images-1080p'/f'{len(resize_inputs):06}.jpg'
        views.append((gpu(mat)[None], gpu(K)[None], path, image.name))
    # At 1440p, several minutes of decoded RGB exceed this workstation's VRAM.
    def target(view):
        with Image.open(view[2]) as image:
            return gpu(np.asarray(image.convert('RGB')).copy()) / 255
    training = [v for i,v in enumerate(views, 1) if i % 8]
    heldout = views[7::8]
    guidance = None
    ck = load_checkpoint(args.resume) if args.resume else None
    if args.resume and not args.extend_completed and args.guidance is None and ck.get('guidance'):
        # Inspector resumes do not pass CLI options from the original launch.
        # The checkpoint digest below still rejects any different bundle.
        args.guidance = root / 'guidance'
    if args.guidance:
        from splat_guidance import Guidance
        guidance = Guidance(root, args.guidance, [v[-1] for v in training])
    guidance_id = guidance.identity if guidance else None
    # An explicit dataset setting also reaches trainer processes launched after mapping.
    color_config = root / 'sh-degree.txt'
    sh_degree = int(color_config.read_text().strip()) if color_config.exists() else 0
    if sh_degree not in (0, 1):
        raise ValueError('sh-degree.txt must contain 0 (constant) or 1 (directional RGB)')
    scene = float(max(1e-5,np.linalg.norm(np.percentile(xyz,75,axis=0)-np.percentile(xyz,25,axis=0))))
    rates = dict(means=.00016*scene,scales=.005,quats=.001,opacities=.05,colors=.005)
    strategy = DefaultStrategy(refine_stop_iter=15000)
    identity = (str(root.resolve()), [(f.name, f.stat().st_size, f.stat().st_mtime_ns)
                                      for f in sorted((root/'sparse/0').glob('*.bin'))], args.steps)
    start = 0
    if args.resume:
        args.sky_cleanup |= bool(ck.get('sky_cleanup', False))
        saved_identity = ck['identity']
        extending = (args.extend_completed and saved_identity[:2] == identity[:2]
                     and ck['step'] == saved_identity[2] < args.steps)
        if args.extend_completed and not extending:
            raise ValueError('Extension requires a completed checkpoint on the same sparse model and a higher target')
        if not extending and saved_identity != identity:
            raise ValueError('Checkpoint requires the same sparse model and total step count')
        if not (extending or args.check_guidance) and ck.get('guidance') != guidance_id:
            raise ValueError('Resume requires the same guidance bundle; use a completed checkpoint to start a new branch.')
        start = ck['step']
        if type(start) is not int or not 0 <= start <= args.steps:
            raise ValueError('Invalid checkpoint step')
        initial = ck['params']
        if initial['colors'].shape[1] != (sh_degree+1)**2:
            raise ValueError('Checkpoint color degree does not match dataset setting')
    else:
        rgb = np.stack([point.color for point in pts]) / 255
        dist = cKDTree(xyz).query(xyz, k=4)[0][:, 1:].mean(1).clip(1e-6)
        initial = dict(means=gpu(xyz), scales=gpu(np.log(dist))[:,None].repeat(1,3),
                       quats=torch.randn(len(pts),4,device='cuda'), opacities=gpu(np.full(len(pts),-2.2)),
                       colors=gpu((rgb-.5)/.2820947918)[:,None])
        if sh_degree:
            initial['colors'] = torch.cat((initial['colors'], initial['colors'].new_zeros(len(rgb),3,3)), dim=1)
    p = torch.nn.ParameterDict({k: torch.nn.Parameter(initial[k]) for k in rates})
    del initial
    opt = {k:torch.optim.Adam([v],lr=rates[k],eps=1e-15) for k,v in p.items()}
    if args.resume:
        for k in p:
            opt[k].load_state_dict(ck['optimizers'][k])
        state = ck['strategy']
        torch.set_rng_state(ck['cpu_rng'])
        torch.cuda.set_rng_state(ck['cuda_rng'])
        # Prefetch draws ahead. Replay consumed choices, not queued choices.
        for _ in range(start):
            rng.choice(training)
        del ck
        print('Resumed step:', start, flush=True)
    else:
        state = strategy.initialize_state(scene_scale=scene)
    # A longer step budget must not reheat positions learned by the parent run.
    means_lr_cap = opt['means'].param_groups[0]['lr']
    if args.sky_cleanup:
        print('Sky cleanup: source-connected sky color and gradient loss enabled', flush=True)
    saved = None
    def checkpoint(step):
        nonlocal saved
        pending = args.output/'checkpoint.pt.partial'
        torch.save(dict(identity=identity, step=step, params=p.state_dict(), guidance=guidance_id,
                        sky_cleanup=args.sky_cleanup,
                        optimizers={k:o.state_dict() for k,o in opt.items()}, strategy=state,
                        cpu_rng=torch.get_rng_state(), cuda_rng=torch.cuda.get_rng_state()), pending)
        pending.replace(args.output/'checkpoint.pt')
        stat = (args.output/'checkpoint.pt').stat()
        marker = args.output/'checkpoint.json.partial'
        marker.write_text(json.dumps(dict(identity=identity, step=step, stamp=[stat.st_size, stat.st_mtime_ns])), encoding='utf-8')
        marker.replace(args.output/'checkpoint.json')
        saved = step
    def render(view):
        return rasterization(p['means'],p['quats'],p['scales'].exp(),p['opacities'].sigmoid(),p['colors'],view[0],view[1],*size,sh_degree=sh_degree,packed=False)
    def export_model(out):
        export_splats(p['means'],p['scales'],p['quats'],p['opacities'],p['colors'][:,:1],p['colors'][:,1:],save_to=str(out))
    def save_preview(folder, pixels):
        Image.fromarray(pixels.mul(255).byte().cpu().numpy()).save(folder/'heldout-preview.png')
    def snapshot(step):
        folder = args.output/'snapshots'/f'step-{step:06d}'
        if folder.is_dir():
            return
        pending = folder.with_name(f'.{folder.name}.partial')
        pending.mkdir(parents=True)
        with torch.no_grad():
            export_model(pending/'scenery.ply')
            save_preview(pending, render(heldout[len(heldout)//2])[0][0].clamp(0,1))
        pending.rename(folder)
        print('Snapshot:', folder, flush=True)

    if args.check_guidance:
        if args.check_guidance not in guidance.frames:
            raise ValueError('Selected frame has no prepared guidance.')
        view = next(v for v in training if v[-1] == args.check_guidance)
        with Image.open(image_root/view[-1]) as image:
            pixels = gpu(np.asarray(image.convert('RGB').resize(size, Image.Resampling.LANCZOS)).copy()) / 255
        loss = guidance.loss(view[-1],p,view,render(view)[0][0],pixels,start)
        loss.backward()
        if not torch.isfinite(loss) or not all(v.grad is not None and torch.isfinite(v.grad).all() for v in p.values()):
            raise ValueError('Nonfinite guided loss or gradients.')
        print(f'Checked {view[-1]}: loss={loss.item():.6f}; finite gradients; no optimizer update.',flush=True)
        return

    step = start
    end = args.steps if args.until_step is None else args.until_step
    if not start <= end <= args.steps or end < 1:
        raise ValueError('Evaluation milestone must be between the restored step and the schedule end')
    extension_start = start if args.extend_completed else None
    if args.resume and not args.extend_completed:
        previous_report = args.resume.with_name('extension.json')
        if previous_report.is_file():
            report = json.loads(previous_report.read_text(encoding='utf-8'))
            if report.get('total') == args.steps and type(report.get('start')) is int and 0 <= report['start'] <= start:
                extension_start = report['start']
    def report_extension(phase):
        if extension_start is not None:
            marker = args.output / 'extension.json'
            pending = marker.with_suffix('.tmp')
            pending.write_text(json.dumps(dict(start=extension_start, step=step, total=args.steps, phase=phase)), encoding='utf-8')
            try:
                pending.replace(marker)
            except PermissionError as error:
                # Windows may briefly lock the destination while the inspector reads it.
                # Skip this UI sample; optimizer checkpoints remain mandatory.
                if getattr(error, 'winerror', None) not in (5, 32):
                    raise

    report_extension('Training')
    def stop_at_boundary():
        try:
            check_stop(args.stop_file)
        except StopRequested:
            report_extension('Stopped')
            if saved != step:
                checkpoint(step)
            print('Training step:', step, flush=True)
            snapshot(step)
            raise

    stop_at_boundary()
    if resize_inputs:
        cache = args.output/'images-1080p'
        cache.mkdir()
        manifest = cache/'sources.ffconcat'
        with manifest.open('w', encoding='utf-8') as f:
            for path in resize_inputs:
                escaped = path.resolve().as_posix().replace("'", "'\\''")
                f.write(f"file '{escaped}'\n")
        try:
            run_child(['ffmpeg', '-nostdin', '-loglevel', 'error', '-f', 'concat', '-safe', '0',
                       '-i', manifest, '-vf', f'scale={size[0]}:{size[1]}:flags=lanczos',
                       '-fps_mode', 'passthrough', '-q:v', '2', cache/'%06d.jpg'], args.stop_file)
        except StopRequested:
            stop_at_boundary()
            raise
    for i, (view, pixels) in enumerate(prefetched_targets(training, end-start, size), start):
        stop_at_boundary()
        opt['means'].param_groups[0]['lr'] = min(means_lr_cap, rates['means'] * 0.02 ** (i / args.steps))
        pred,_,info=render(view)
        loss = guidance.loss(view[-1],p,view,pred[0],pixels,i) if guidance else (pred[0]-pixels).abs().mean()
        if args.sky_cleanup:
            loss = loss + .25 * sky_residual(pred[0], pixels, i)
        strategy.step_pre_backward(p,opt,state,i,info); loss.backward()
        for o in opt.values(): o.step(); o.zero_grad(set_to_none=True)
        strategy.step_post_backward(p,opt,state,i,info,packed=False)
        step = i + 1
        if (args.save_every and step % args.save_every == 0) or (step == end and (args.save_every or args.until_step is not None)):
            checkpoint(step)
        if args.save_every and step % args.save_every == 0 and step < end:
            snapshot(step)
        if step == 1 or step == end or step % 100 == 0 or (args.save_every and step % args.save_every == 0):
            report_extension('Training')
            print('Training step:', step, flush=True)
    stop_at_boundary()
    if args.until_step is not None and saved != step:
        checkpoint(step)
    report_extension('Evaluating')
    report_evaluation = limit_progress(lambda done, total: print('Evaluated views:', done, total, flush=True))
    report_evaluation(0, len(heldout))
    with torch.no_grad():
        out=args.output/'scenery.ply'
        export_model(out)
        errors = []
        for i,view in enumerate(heldout):
            stop_at_boundary()
            pixels = render(view)[0][0].clamp(0,1)
            errors.append((pixels-target(view)).square().mean().item())
            if i == len(heldout)//2:
                save_preview(args.output, pixels)
            report_evaluation(i + 1, len(heldout))
        metrics = {'steps':step, 'width':size[0], 'height':size[1], 'splats':len(p['means']), 'heldout_names':[v[-1] for v in heldout],
                   'heldout_psnr_db':float(-10*np.log10(max(np.mean(errors),1e-12)))}
        # The inspector uses metrics.json as the final model's publication marker.
        stop_at_boundary()
        pending = args.output/'metrics.json.partial'
        pending.write_text(json.dumps(metrics,indent=2), encoding='utf-8')
        pending.replace(args.output/'metrics.json')
    print(out,len(views),'views',views[0][-1],views[-1][-1],len(p['means']),'splats',flush=True)

if __name__ == '__main__':
    try:
        train()
    except StopRequested:
        raise SystemExit(76)
