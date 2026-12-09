"""Conservative camera-z estimates from calibrated training views.

Sweep fronto-parallel planes at up to 480 px wide. Positive sparse anchor depths
set the sweep bounds (2nd to 98th percentiles, padded by 25% in each direction
multiplicatively); anchors are not copied into the result. Use 48–144 uniformly
spaced inverse-depth samples, targeting one pixel of disparity per step.

A plane needs two distinct camera centers, each with ≥1.5 px parallax from
infinity and 7×7 luminance ZNCC ≥0.80. Both patches need a luminance standard
deviation ≥0.025 on [0, 1] and full image coverage. Centers within 0.2% of
median anchor depth count once. Use the second-best camera cost (1 − ZNCC).
Reject endpoints and minima less than 0.035 ahead of another plane more than
two steps and 15% inverse depth away. Interpolate between adjacent scores
below 0.45. Discard votes >5% behind the nearest confident projection within
one target pixel. Unsupported pixels stay zero on nearest-neighbor upsampling.
"""
from dataclasses import dataclass
import math

import numpy as np
from PIL import Image
import torch
import torch.nn.functional as F


_WORK_WIDTH = 480
_PATCH = 7
_TEXTURE_VAR = 0.025**2
_MAX_COST = 0.20
_MIN_PARALLAX = 1.5
_MIN_COST_GAP = 0.035
_DISTINCT_INV_DEPTH = 0.15
_OCCLUSION_RATIO = 1.05
_BATCH = 8


@dataclass
class _View:
    gray: torch.Tensor
    rotated: torch.Tensor
    offset: torch.Tensor
    parallax: torch.Tensor


def _gray_camera(rgb, K):
    height, width = rgb.shape[:2]
    work_width = min(width, _WORK_WIDTH)
    work_height = max(1, round(height * work_width / width))
    image = Image.fromarray(rgb).convert('L')
    if (work_width, work_height) != (width, height):
        image = image.resize((work_width, work_height), Image.Resampling.BILINEAR)
    sx, sy = work_width / width, work_height / height
    # Resizing maps pixel centers, not image corners.
    scale = np.array([[sx, 0, (sx - 1) / 2], [0, sy, (sy - 1) / 2], [0, 0, 1]])
    return np.array(image, dtype=np.float32) / 255, scale @ K


def _patch_mean(values):
    radius = _PATCH // 2
    rows = F.avg_pool2d(values, (1, _PATCH), stride=1, padding=(0, radius))
    return F.avg_pool2d(rows, (_PATCH, 1), stride=1, padding=(radius, 0))


def _project(view, inverse_depth):
    # q = K_neighbor (R_relative ray + t_relative / depth).
    q = view.rotated + inverse_depth[..., None] * view.offset
    z = q[..., 2]
    scale = z.clamp_min(1e-6).reciprocal()
    x, y = q[..., 0] * scale, q[..., 1] * scale
    height, width = view.gray.shape
    inside = (z > 1e-6) & (x >= 0) & (x <= width - 1) & (y >= 0) & (y <= height - 1)
    return x, y, z, inside


def _cost(view, inverse_depth, reference, ref_mean, ref_var):
    x, y, z, inside = _project(view, inverse_depth)
    height, width = view.gray.shape
    grid = torch.stack(((x + 0.5) * (2 / width) - 1, (y + 0.5) * (2 / height) - 1), dim=-1)
    warped = F.grid_sample(
        view.gray[None, None].expand(len(inverse_depth), -1, -1, -1), grid, align_corners=False,
    )[:, 0]
    mean, second, cross, coverage = _patch_mean(torch.stack((
        warped, warped.square(), warped * reference, inside.to(warped.dtype),
    ), dim=1)).unbind(1)
    variance = second - mean.square()
    parallax = view.parallax * inverse_depth / z.clamp_min(1e-6)
    valid = (coverage > 0.999) & (ref_var >= _TEXTURE_VAR) & (variance >= _TEXTURE_VAR)
    valid &= parallax >= _MIN_PARALLAX
    corr = (cross - mean * ref_mean) / (ref_var * variance).clamp_min(_TEXTURE_VAR**2).sqrt()
    return torch.where(valid, 1 - corr.clamp(-1, 1), 2.0)


def _visible(view, inverse_depth, confident):
    x, y, z, inside = _project(view, inverse_depth)
    height, width = view.gray.shape
    index = x.round().long().clamp_(0, width - 1) + width * y.round().long().clamp_(0, height - 1)
    camera_z = z / inverse_depth
    nearest = torch.full((height * width,), torch.inf, device=z.device, dtype=z.dtype)
    nearest.scatter_reduce_(
        0, index.flatten(), torch.where(inside & confident, camera_z, torch.inf).flatten(), reduce='amin',
    )
    foreground = -F.max_pool2d(-nearest.view(1, 1, height, width), 3, stride=1, padding=1)[0, 0]
    return inside & (camera_z <= foreground.flatten()[index] * _OCCLUSION_RATIO)


def _at_plane(volume, index):
    return volume.gather(0, index.unsqueeze(0))[0]


@torch.inference_mode()
def stereo_depth(rgb, K, V, neighbors, anchors) -> np.ndarray:
    """Return float32 H×W depth, zero where unverified; V is world-to-camera.

    Each neighbor supplies (RGB uint8 image, intrinsics at image size, V).
    Anchors are [reference pixel x, reference pixel y, positive camera z].
    Supply only training views. An empty anchor set or insufficient usable
    cameras yields an all-zero map.
    """
    height, width = rgb.shape[:2]
    anchors = np.asarray(anchors)
    if len(neighbors) < 2 or anchors.size == 0:
        return np.zeros((height, width), dtype=np.float32)
    x, y, depths = anchors.T
    depths = depths[np.isfinite(anchors).all(axis=1) & (depths > 0)
                    & (x >= 0) & (x < width) & (y >= 0) & (y < height)]
    if depths.size == 0:
        return np.zeros((height, width), dtype=np.float32)
    near, far = np.percentile(depths, [2, 98])
    inv_far, inv_near = 1 / (1.25 * far), 1.25 / near

    reference, ref_K = _gray_camera(rgb, K)
    work_height, work_width = reference.shape
    if min(work_height, work_width) < _PATCH:
        return np.zeros((height, width), dtype=np.float32)
    device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
    reference = torch.as_tensor(reference, device=device)
    ref_mean, ref_second = _patch_mean(torch.stack((reference, reference.square()))[None])[0]
    ref_var = (ref_second - ref_mean.square()).clamp_min_(0)
    yy, xx = torch.meshgrid(
        torch.arange(work_height, dtype=torch.float32, device=device),
        torch.arange(work_width, dtype=torch.float32, device=device), indexing='ij',
    )
    pixels = torch.stack((xx, yy, torch.ones_like(xx)), dim=-1)
    ref_K_inv, ref_pose_inv = np.linalg.inv(ref_K), np.linalg.inv(V)
    # Treat almost-coincident camera centers as one vote, including the reference.
    center_epsilon = 0.002 * np.median(depths)
    centers = [np.zeros(3)]
    views = []
    max_disparity_span = 0.0
    for other_rgb, other_K, other_V in neighbors:
        relative = other_V @ ref_pose_inv
        R, t = relative[:3, :3], relative[:3, 3]
        center = -R.T @ t
        if any(np.linalg.norm(center - old) <= center_epsilon for old in centers):
            continue
        gray, other_K = _gray_camera(other_rgb, other_K)
        if min(gray.shape) < _PATCH:
            continue
        centers.append(center)
        max_disparity_span = max(max_disparity_span, np.linalg.norm(t) * max(other_K[0, 0], other_K[1, 1])
                                 * (inv_near - inv_far))
        rotated = pixels @ torch.as_tensor((other_K @ R @ ref_K_inv).T, dtype=torch.float32, device=device)
        offset = torch.as_tensor(other_K @ t, dtype=torch.float32, device=device)
        z_at_infinity = rotated[..., 2]
        epipolar = offset[:2] - offset[2] * rotated[..., :2] / z_at_infinity.clamp_min(1e-6)[..., None]
        parallax = torch.where(z_at_infinity > 1e-6, torch.linalg.vector_norm(epipolar, dim=-1), 0)
        views.append(_View(torch.as_tensor(gray, device=device), rotated, offset, parallax))
    if len(views) < 2:
        return np.zeros((height, width), dtype=np.float32)

    count = max(48, min(144, math.ceil(max_disparity_span) + 1))
    planes = torch.linspace(inv_far, inv_near, count, dtype=torch.float32, device=device)
    volumes_shape = (count, work_height, work_width)
    scores = torch.empty(volumes_shape, dtype=torch.float32, device=device)
    votes = [torch.empty(volumes_shape, dtype=torch.bool, device=device) for _ in views]
    for start in range(0, count, _BATCH):
        span = slice(start, start + _BATCH)
        first = second = torch.full_like(scores[span], 2.0)
        for view, vote in zip(views, votes):
            cost = _cost(view, planes[span, None, None], reference, ref_mean, ref_var)
            vote[span] = cost <= _MAX_COST
            second = torch.minimum(second, torch.maximum(first, cost))
            first = torch.minimum(first, cost)
        scores[span] = second

    best_cost, best = scores.min(dim=0)
    inverse_depth = planes[best]
    step = (inv_near - inv_far) / (count - 1)
    distinct = (_DISTINCT_INV_DEPTH * inverse_depth).clamp_min(2 * step)
    alternative = torch.full_like(best_cost, 2.0)
    for start in range(0, count, _BATCH):
        span = slice(start, start + _BATCH)
        separated = (planes[span, None, None] - inverse_depth).abs() > distinct
        alternative = torch.minimum(alternative, torch.where(separated, scores[span], 2.0).amin(dim=0))
    confident = (best_cost <= _MAX_COST) & (alternative - best_cost >= _MIN_COST_GAP)
    confident &= (best > 0) & (best < count - 1)
    if not confident.any().item():
        return np.zeros((height, width), dtype=np.float32)

    # Interpolate a bounded sub-plane minimum only between photometrically plausible samples.
    left = _at_plane(scores, (best - 1).clamp_min(0))
    right = _at_plane(scores, (best + 1).clamp_max(count - 1))
    curvature = (left + right - 2 * best_cost).clamp_min(1e-6)
    delta = (0.5 * (left - right) / curvature).clamp(-0.5, 0.5)
    inverse_depth = inverse_depth + step * torch.where((left < 0.45) & (right < 0.45), delta, 0)

    support = torch.zeros_like(best, dtype=torch.int32)
    for view, vote in zip(views, votes):
        support += _at_plane(vote, best) & _visible(view, inverse_depth, confident)
    depth = torch.where(confident & (support >= 2), inverse_depth.reciprocal(), 0)
    if (work_height, work_width) != (height, width):
        depth = F.interpolate(depth[None, None], size=(height, width), mode='nearest-exact')[0, 0]
    return depth.cpu().numpy()
