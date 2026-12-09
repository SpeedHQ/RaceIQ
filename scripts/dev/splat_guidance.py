"""Prepare registered training-view guidance; never modify source RGB or use held-out RGB."""
import argparse
import hashlib
import json
from functools import lru_cache
from pathlib import Path

import numpy as np


def sparse_id(root):
    h = hashlib.sha256()
    for path in sorted((root/'sparse/0').glob('*.bin')):
        h.update(path.name.encode()); h.update(path.read_bytes())
    return h.hexdigest()


def prepare(root, output, names):
    import cv2
    import pycolmap
    from PIL import Image
    from splat_stereo_guidance import stereo_depth
    from splat_mono_guidance import load_mono
    from splat_denoise_guidance import denoise_rgb

    rec = pycolmap.Reconstruction(root/'sparse/0')
    images = sorted(rec.images.values(), key=lambda im: im.name)
    training = {im.name: im for i, im in enumerate(images, 1) if i % 8}
    names = list(dict.fromkeys(names or training))
    if not names or any(n not in training or not n.isascii() or not Path(n).stem.isdecimal() or Path(n).name != n for n in names):
        raise ValueError('Select registered, numbered training images only; every eighth registered view is held out.')
    if output.exists():
        raise FileExistsError(output)
    mono = load_mono()
    output.mkdir(parents=True)

    @lru_cache(maxsize=12)
    def view(name):
        im = training[name]; cam = rec.cameras[im.camera_id]
        if cam.model_name not in ('PINHOLE','SIMPLE_PINHOLE'):
            raise ValueError('Guidance requires undistorted pinhole cameras.')
        with Image.open(root/'images'/name) as src:
            if src.size != (cam.width, cam.height):
                raise ValueError(f'Image/calibration size mismatch: {name}')
            width = min(480,cam.width); height = round(cam.height*width/cam.width)
            rgb = np.asarray(src.convert('RGB').resize((width,height), Image.Resampling.LANCZOS))
        scale = np.array([width/cam.width,height/cam.height]); K = cam.calibration_matrix(); K[:2] *= scale[:,None]
        V = np.eye(4); V[:3] = im.cam_from_world().matrix()
        return rgb,K,V,scale

    numbered = {int(Path(n).stem):n for n in training}
    manifest = dict(version=1, dataset=str(root.resolve()), sparse=sparse_id(root), frames={})
    for name in names:
        im = training[name]; rgb,K,V,scale = view(name); idx = int(Path(name).stem)
        refs = [view(numbered[idx+d])[:3] for d in (-5,-2,2,5) if idx+d in numbered]
        temporal = [view(numbered[idx+d])[0] for d in (-1,1) if idx+d in numbered]
        anchors = []
        for obs in im.points2D:
            if obs.has_point3D():
                pt = rec.points3D[obs.point3D_id]; z = V[2,:3] @ pt.xyz + V[2,3]
                if pt.track.length() >= 4 and z > 0:
                    anchors.append((* (obs.xy * scale), z))
        anchors = np.asarray(anchors, dtype=np.float32).reshape(-1,3)
        stereo = stereo_depth(rgb,K,V,refs,anchors)
        weak = mono(rgb,anchors,stereo); strong = stereo > 0
        depth = np.where(strong,stereo,weak).astype(np.float32)
        if not np.all(np.isfinite(depth)) or (depth < 0).any():
            raise ValueError(f'Invalid depth for {name}')
        delta = denoise_rgb(rgb,temporal).astype(np.int16)-rgb
        file = output/(name+'.npz')
        np.savez_compressed(file,depth=depth,strong=strong,delta=delta)
        manifest['frames'][name] = hashlib.sha256(file.read_bytes()).hexdigest()
        # Invalid pixels remain source RGB. Color displays inverse depth, not model confidence.
        valid = depth > 0; overlay = rgb.copy()
        if valid.any():
            inv = 1/depth[valid]; lo,hi = np.percentile(inv,[2,98]); values = np.zeros(depth.shape,np.uint8)
            values[valid] = (255*np.clip((inv-lo)/max(hi-lo,1e-8),0,1)).astype(np.uint8)
            colors = cv2.applyColorMap(values,cv2.COLORMAP_TURBO)[:,:,::-1]; overlay[valid] = .45*rgb[valid]+.55*colors[valid]
        Image.fromarray(overlay).save(output/(name+'.depth.png'))
        print(f'{name}: stereo={strong.sum()} mono={(valid & ~strong).sum()} denoised={np.any(delta,axis=2).sum()}',flush=True)
    (output/'manifest.json').write_text(json.dumps(manifest,sort_keys=True),encoding='utf-8')


class Guidance:
    def __init__(self, root, folder, training):
        self.folder = folder; data = (folder/'manifest.json').read_bytes(); m = json.loads(data)
        self.identity = hashlib.sha256(data).hexdigest(); self.frames = m['frames']
        if not (m['version']==1 and m['dataset']==str(root.resolve()) and m['sparse']==sparse_id(root) and self.frames and self.frames.keys() <= set(training)):
            raise ValueError('Guidance does not match this dataset and training split.')

    @lru_cache(maxsize=8)
    def tensors(self,name):
        import torch
        file = self.folder/(name+'.npz'); data = file.read_bytes()
        if hashlib.sha256(data).hexdigest()!=self.frames[name]:
            raise ValueError(f'Guidance changed: {file}')
        from io import BytesIO
        with np.load(BytesIO(data),allow_pickle=False) as pack:
            return tuple(torch.from_numpy(pack[k]).cuda() for k in ('depth','strong','delta'))

    def loss(self,name,p,view,pred,pixels,step):
        import torch
        from torch.nn.functional import interpolate
        from gsplat import rasterization
        if name not in self.frames:
            return (pred-pixels).abs().mean()
        depth,strong,delta = self.tensors(name); h,w = depth.shape; H,W = pixels.shape[:2]
        offset = interpolate(delta.permute(2,0,1)[None].float(),(H,W),mode='bilinear',align_corners=False)[0].permute(1,2,0)/255
        loss = (pred-(pixels+offset).clamp(0,1)).abs().mean()
        valid = depth>0
        if not valid.any():
            return loss
        K = view[1].clone(); K[:,0] *= w/W; K[:,1] *= h/H
        args = (p['means'],p['quats'],p['scales'].exp(),p['opacities'].sigmoid(),p['colors'][:,0],view[0],K,w,h)
        expected,_,_ = rasterization(*args,render_mode='ED',packed=False)
        # Relative error: monocular estimates carry less weight than multi-view measurements.
        residual = ((expected[0,:,:,0]-depth).abs()/depth.clamp_min(1e-4)).clamp_max(2)
        loss = loss + .05*(residual*torch.where(strong,1.,.15))[valid].mean()
        # Test opacity before a known surface at a rotating cut plane in reconstruction units.
        if strong.any():
            cut = float(torch.quantile(depth[strong],(.15,.35,.55,.75)[step%4]))*.85
            mask = strong & (depth>cut*1.1)
            if cut>.02 and mask.any():
                _,alpha,_ = rasterization(*args,render_mode='D',packed=False,far_plane=cut)
                loss = loss + .05*alpha[0,:,:,0][mask].mean()
        return loss


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__); cli.add_argument('dataset',type=Path); cli.add_argument('output',type=Path)
    cli.add_argument('--frame',action='append',help='Registered training filename; repeat to guide a region. Default: all training views.')
    a=cli.parse_args(); prepare(a.dataset,a.output,a.frame)
