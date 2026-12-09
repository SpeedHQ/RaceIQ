"""Conservative temporal RGB denoising at the guidance working resolution."""

import cv2
import numpy as np


def _flow(source: np.ndarray, target: np.ndarray) -> np.ndarray:
    return cv2.calcOpticalFlowFarneback(
        source, target, None, 0.5, 4, 19, 4, 7, 1.5, cv2.OPTFLOW_FARNEBACK_GAUSSIAN
    )


def denoise_rgb(rgb: np.ndarray, neighbors: list[np.ndarray]) -> np.ndarray:
    """Fuse motion-aligned training neighbors without changing the RGB shape or dtype."""
    if rgb.dtype != np.uint8 or rgb.ndim != 3 or rgb.shape[2] != 3:
        raise ValueError("rgb must be an HxWx3 uint8 array")
    if any(frame.dtype != rgb.dtype or frame.shape != rgb.shape for frame in neighbors):
        raise ValueError("neighbors must match rgb shape and dtype")

    height, width = rgb.shape[:2]
    if not neighbors or min(height, width) < 5:
        return rgb.copy()

    grid = np.empty((height, width, 2), dtype=np.float32)
    grid[..., 0] = np.arange(width, dtype=np.float32)
    grid[..., 1] = np.arange(height, dtype=np.float32)[:, None]
    reference_gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    reference_local = cv2.GaussianBlur(rgb, (5, 5), 0)
    footprint = np.ones((3, 3), dtype=np.uint8)
    total = rgb.astype(np.float32)
    weight_sum = np.ones((height, width), dtype=np.float32)

    for frame in neighbors:
        neighbor_gray = cv2.cvtColor(frame, cv2.COLOR_RGB2GRAY)
        forward = _flow(reference_gray, neighbor_gray)
        backward = _flow(neighbor_gray, reference_gray)
        sample_xy = grid + forward
        x, y = sample_xy[..., 0], sample_xy[..., 1]
        in_frame = (x >= 0) & (x <= width - 1) & (y >= 0) & (y <= height - 1)

        cycle = cv2.remap(
            backward, sample_xy, None, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE
        )
        cycle += forward
        cycle_error_sq = np.einsum("...i,...i->...", cycle, cycle)
        warped = cv2.remap(
            frame, sample_xy, None, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE
        )
        residual = cv2.absdiff(rgb, warped).max(axis=2)
        local_residual = cv2.absdiff(reference_local, cv2.GaussianBlur(warped, (5, 5), 0)).max(
            axis=2
        )

        # Remove a ring around unreliable matches; bilinear sampling there may mix surfaces.
        reliable = in_frame & (cycle_error_sq < 1.0) & (local_residual <= 12) & (residual < 44)
        reliable = cv2.erode(reliable.astype(np.uint8), footprint) != 0
        # Reject persistent color shifts above, but allow modest isolated noise with Tukey weights.
        photo_weight = np.maximum(1.0 - (residual.astype(np.float32) / 32.0) ** 2, 0.0)
        weight = np.where(reliable, 1.0 - cycle_error_sq, 0.0) * photo_weight**2
        total += warped * weight[..., None]
        weight_sum += weight

    total /= weight_sum[..., None]
    return np.rint(total, out=total).astype(np.uint8)
