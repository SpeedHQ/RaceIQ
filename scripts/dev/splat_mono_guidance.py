"""Fill stereo gaps with locally supported, sparse-aligned monocular camera-z."""

from collections.abc import Callable

import numpy as np


_MODEL = 'depth-anything/Depth-Anything-V2-Small-hf'
_REVISION = '5426e4f0f36572d16453bbda7a8389317b1bef99'
_MIN_ANCHORS = 24


def _fit_inverse_depth(score, inverse_z):
    # Bounded deterministic RANSAC, scored by relative error so near points
    # cannot dominate simply because their inverse depths are larger.
    span = np.ptp(np.percentile(score, [10, 90]))
    if span <= 1e-6:
        return None
    rng = np.random.default_rng(0)
    left, right = rng.integers(len(score), size=(2, 256))
    dx = score[right] - score[left]
    dy = inverse_z[right] - inverse_z[left]
    usable = (np.abs(dx) > .05 * span) & (np.sign(dx) == np.sign(dy))
    if not np.any(usable):
        return None
    slope = dy[usable] / dx[usable]
    offset = inverse_z[left[usable]] - slope * score[left[usable]]
    sample = rng.choice(len(score), min(len(score), 256), replace=False)
    error = np.abs((slope[:, None] * score[sample] + offset[:, None]) / inverse_z[sample] - 1)
    best = np.argmin(np.median(error, axis=1))
    a, b = slope[best], offset[best]

    basis = np.column_stack((score, np.ones_like(score))) / inverse_z[:, None]
    required = max(_MIN_ANCHORS, .60 * len(score))
    for _ in range(2):
        inliers = np.abs(a * basis[:, 0] + b * basis[:, 1] - 1) <= .20
        count = np.count_nonzero(inliers)
        if count < required:
            return None
        (a, b), _, rank, _ = np.linalg.lstsq(basis[inliers], np.ones(count), rcond=None)
        if rank < 2 or a <= 0:
            return None

    error = np.abs(a * basis[:, 0] + b * basis[:, 1] - 1)
    inliers = error <= .20
    constant_error = np.median(np.abs(np.median(inverse_z) / inverse_z - 1))
    if (np.count_nonzero(inliers) < required or a * span < .15 * np.median(inverse_z)
            or np.median(error) > min(.12, .75 * constant_error)):
        return None
    return a, b, inliers


def _fill_gaps(relative, anchors, gaps, out):
    from scipy.ndimage import map_coordinates
    from scipy.spatial import ConvexHull, QhullError, cKDTree

    score = map_coordinates(relative, anchors[:, [1, 0]].T, order=1).astype(np.float64)
    valid = np.isfinite(score)
    if np.count_nonzero(valid) < _MIN_ANCHORS:
        return out
    score, anchors = score[valid], anchors[valid]
    measured = 1 / anchors[:, 2]
    fit = _fit_inverse_depth(score, measured)
    if fit is None:
        return out
    a, b, inliers = fit
    xy, score, measured = anchors[inliers, :2], score[inliers], measured[inliers]
    try:
        hull = ConvexHull(xy)
    except QhullError:
        return out

    # Never extend the calibration into unsupported sky or beyond the
    # observed disparity range, even if the affine fit predicts positive z.
    low, high = np.percentile(score, [2, 98])
    y, x = np.nonzero(gaps & (relative >= low) & (relative <= high))
    inside = np.ones(len(x), dtype=bool)
    for nx, ny, offset in hull.equations:
        inside &= nx * x + ny * y + offset <= 1e-6
    y, x = y[inside], x[inside]
    if not len(x):
        return out

    _, neighbors = cKDTree(xy).query(np.column_stack((x, y)), k=12,
                                    distance_upper_bound=.08 * relative.shape[1])
    nearby = neighbors < len(xy)
    neighbors = np.minimum(neighbors, len(xy) - 1)
    predicted = relative[y, x]
    inverse = a * predicted.astype(np.float64) + b
    # Require local depth observations on both sides, not one distant match.
    neighbor_score, neighbor_z = score[neighbors], measured[neighbors]
    supported = ((inverse > 0)
                 & (np.sum(nearby & (neighbor_score <= predicted[:, None]), axis=1) >= 2)
                 & (np.sum(nearby & (neighbor_score >= predicted[:, None]), axis=1) >= 2)
                 & np.any(nearby & (neighbor_z <= inverse[:, None]), axis=1)
                 & np.any(nearby & (neighbor_z >= inverse[:, None]), axis=1))
    out[y[supported], x[supported]] = 1 / inverse[supported]
    return out


def load_mono() -> Callable[[np.ndarray, np.ndarray, np.ndarray], np.ndarray]:
    """Load cached weights; return (uint8 RGB, Nx3 [u, v, camera-z], stereo z) -> weak z.

    All inputs share one pixel grid. Output is float32 HxW in the anchor
    units, with zeros for unsupported pixels and pixels already in stereo.
    """
    import torch
    from transformers import DepthAnythingForDepthEstimation, DPTImageProcessor

    # Built-in Transformers architecture and tensor-only weights; no hub code
    # or pickle checkpoints. Preprocessing never contacts the network.
    processor = DPTImageProcessor.from_pretrained(_MODEL, revision=_REVISION, local_files_only=True)
    device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
    model = DepthAnythingForDepthEstimation.from_pretrained(
        _MODEL, revision=_REVISION, use_safetensors=True, local_files_only=True,
    ).eval().to(device)
    patch = model.config.patch_size

    def mono(rgb, anchors, stereo):
        h, w = rgb.shape[:2]
        anchors = np.asarray(anchors, dtype=np.float64)
        if (rgb.shape != (h, w, 3) or rgb.dtype != np.uint8 or stereo.shape != (h, w)
                or anchors.ndim != 2 or anchors.shape[1] != 3):
            raise ValueError('Expected uint8 HxWx3 RGB, Nx3 [u, v, camera-z] anchors and HxW stereo')
        out = np.zeros((h, w), dtype=np.float32)
        u, v, z = anchors.T
        limits = np.finfo(out.dtype)
        anchors = anchors[(u >= 0) & (u <= w - 1) & (v >= 0) & (v <= h - 1)
                          & (z >= limits.tiny) & (z <= limits.max)]
        gaps = ~((stereo > 0) & np.isfinite(stereo))
        if len(anchors) < _MIN_ANCHORS or not np.any(gaps):
            return out

        width = 34 * patch
        size = {'width': width, 'height': max(2, round(width * h / (w * patch))) * patch}
        pixels = processor(rgb, size=size, keep_aspect_ratio=False, return_tensors='pt').pixel_values
        with torch.inference_mode():
            prediction = model(pixel_values=pixels.to(device)).predicted_depth[:, None]
            relative = torch.nn.functional.interpolate(
                prediction, size=(h, w), mode='bilinear', align_corners=False,
            )[0, 0].float().cpu().numpy()
        _fill_gaps(relative, anchors, gaps, out)
        if not np.any(out):
            # A single affine scale can fail across distant scenery and close track edges.
            # Fit overlapping neighborhoods with the same inlier and support tests.
            tile = max(48, w // 3)
            for y in range(0, h, tile // 2):
                for x in range(0, w, tile // 2):
                    local = anchors[(anchors[:, 0] >= x) & (anchors[:, 0] < min(x+tile,w)-1)
                                    & (anchors[:, 1] >= y) & (anchors[:, 1] < min(y+tile,h)-1)]
                    if len(local) < _MIN_ANCHORS:
                        continue
                    roi = np.s_[y:y+tile,x:x+tile]
                    local = local.copy()
                    local[:, :2] -= [x,y]
                    _fill_gaps(relative[roi], local, gaps[roi] & (out[roi] == 0), out[roi])
        return out

    return mono
