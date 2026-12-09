"""Validate AC EVO chassis telemetry against visual poses before using it as camera data."""
from itertools import product

import numpy as np
from scipy.spatial.transform import Rotation


ANGLE_FIELDS = ('heading_rad', 'pitch_rad', 'roll_rad')
MIN_TURN_SPREAD_M = 1.0
MAX_POSITION_P90_M = 6
MAX_MOUNT_ANGLE_DEG = 35
MAX_ORIENTATION_ERROR_DEG = 4
MAX_CORRECTION_DEG = .25


def _p90(values):
    return float(np.percentile(values, 90))


def _angle(a, b):
    # Both operands may be reflected bases. Their relative rotation is still proper.
    cosine = ((a * b).sum(axis=(-2, -1)) - 1) / 2
    return np.degrees(np.arccos(np.clip(cosine, -1, 1)))


def _transpose(a):
    return a.swapaxes(-2, -1)


def _fit_positions(centres, xyz, handedness=None):
    """Least-squares visual-to-game similarity, optionally with prescribed parity."""
    c0, p0 = centres.mean(0), xyz.mean(0)
    c, p = centres - c0, xyz - p0
    u, s, vh = np.linalg.svd(c.T @ p)
    signs = np.ones(3)
    if handedness is not None:
        signs[-1] = handedness * np.sign(np.linalg.det(u @ vh))
    axes = (u * signs @ vh).T
    scale = float((s @ signs) / np.square(c).sum())
    return axes, scale, p0 - scale * (axes @ c0)


def _trajectory_error(fit, centres, xyz):
    axes, scale, translation = fit
    return _p90(np.linalg.norm(scale * centres @ axes.T + translation - xyz, axis=1))


def _angles(row):
    try:
        angles = np.array([float(row[k]) for k in ANGLE_FIELDS])
    except (KeyError, TypeError, ValueError):
        return None
    # The capture pairs and wraps heading/roll. Reject non-finite and non-radian rows.
    if np.all(np.abs(angles) <= np.array([np.pi, np.pi / 2, np.pi]) + 1e-5):
        return angles


def _mount_offset(camera):
    mount = camera.get('mountOffsetMetres')
    if not isinstance(mount, dict):
        return None
    values = [mount.get(k) for k in ('right', 'up', 'forward')]
    if not all(type(x) in (int, float) for x in values):
        return None
    try:
        offset = np.array(values, dtype=float) * [1, -1, 1]
    except OverflowError:
        return None
    if np.isfinite(offset).all() and np.hypot.reduce(offset) <= 6:
        return offset


def _candidate(centres, xyz, visual, body, train, edges, handedness):
    fit = _fit_positions(centres[train], xyz[train], handedness)
    axes, scale, _ = fit
    position_p90 = _trajectory_error(fit, centres[~train], xyz[~train])
    side_range = scale * np.linalg.svd(centres[train] - centres[train].mean(0), compute_uv=False)[1]
    if (scale <= 0 or side_range < .25 * np.sqrt(np.count_nonzero(train))
            or not np.isfinite(position_p90) or position_p90 > MAX_POSITION_P90_M):
        return None
    # Optical [right, down, forward] -> chassis is one fixed, proper rotation.
    samples = _transpose(body[train]) @ axes @ visual[train]
    mount = Rotation.from_matrix(samples).mean().as_matrix()
    if _angle(mount, np.eye(3)) > MAX_MOUNT_ANGLE_DEG:
        return None
    predicted = axes.T @ body @ mount
    errors = _angle(predicted, visual)
    absolute_p90 = _p90(errors[~train])
    verified = errors <= MAX_ORIENTATION_ERROR_DEG
    if absolute_p90 > MAX_ORIENTATION_ERROR_DEG or np.count_nonzero(verified) < max(8, .8 * len(visual)):
        return None
    start, end = edges
    visual_delta = visual[end] @ _transpose(visual[start])
    body_delta = axes.T @ body[end] @ _transpose(body[start]) @ axes
    relative_p90 = _p90(_angle(body_delta, visual_delta))
    # Require actual temporal agreement beyond what a constant orientation predicts.
    if relative_p90 > min(2.5, .65 * _p90(_angle(visual_delta, np.eye(3))) + .15):
        return None
    return predicted, verified, absolute_p90, relative_p90, position_p90


def _choose(candidates):
    if not candidates:
        return None
    ordered = sorted(candidates, key=lambda c: c[0])
    score, _, _, best, offsets = ordered[0]
    for other_score, _, _, other, other_offsets in ordered[1:]:
        if other_score - score > .5:
            break
        if (_p90(_angle(best[0], other[0])) > 1 or
                (offsets is not None and _p90(np.linalg.norm(offsets - other_offsets, axis=1)) > .10)):
            return None
    return ordered[0]


def turn_spread(xyz):
    return np.linalg.svd(xyz - xyz.mean(0), compute_uv=False)[1] / np.sqrt(len(xyz))


def prepare_priors(views, positions, frames, camera):
    """Return soft XYZ priors in game coordinates and verified optical rotations in the visual gauge."""
    names = [im.name for im in views]
    centres = np.stack([im.projection_center() for im in views])
    xyz = np.stack([positions[name] for name in names])
    if turn_spread(xyz) < MIN_TURN_SPREAD_M:
        raise ValueError('Need a moving trajectory with a turn to verify frame pairing')
    if not np.isfinite(centres).all() or np.square(centres - centres.mean(0)).sum() == 0:
        raise ValueError('Visual camera trajectory is degenerate')
    fit = _fit_positions(centres, xyz)
    p90 = _trajectory_error(fit, centres, xyz)
    adjusted = positions
    targets = {}
    orientation = {'status': 'fallback', 'refined_views': 0, 'validated_views': 0}
    mount_value = camera.get('mountOffsetMetres')
    mount_offset = _mount_offset(camera)
    mount_report = {'status': 'not_provided' if mount_value is None else 'fallback', 'adjusted_position_priors': 0}
    if mount_value is not None:
        mount_report['reason'] = ('orientation not verified' if mount_offset is not None else
                                  'offset must contain finite right/up/forward metres within 6 m of the chassis')

    def finish(reason=None):
        if reason:
            orientation['reason'] = reason
        if not np.isfinite(p90) or p90 > MAX_POSITION_P90_M:
            raise ValueError('Trajectory mismatch exceeds 6 m; check fixed camera, replay telemetry and capture timing')
        flip = [-1 if np.linalg.det(fit[0]) < 0 else 1, 1, 1]
        return adjusted, targets, flip, p90, orientation, mount_report

    preset = camera.get('preset')
    if not isinstance(preset, str) or preset.lower() not in ('bumper', 'hood', 'bonnet', 'dash', 'dashboard', 'cockpit'):
        return finish('capture does not declare a supported chassis-fixed camera')
    eligible = []
    for i, name in enumerate(names):
        row = frames[name]
        if row['elapsed_ms'] is not None and (angles := _angles(row)) is not None:
            eligible.append((i, row['elapsed_ms'], angles))
    orientation['eligible_views'] = len(eligible)
    if len(eligible) < max(8, .8 * len(views)):
        return finish('insufficient synchronized heading, pitch and roll')
    indices, times, angles = zip(*eligible)
    indices, times, angles = np.array(indices), np.array(times), np.stack(angles)
    duration = times[-1] - times[0]
    if duration <= 0:
        return finish('no elapsed time for rotation validation')
    # Hold out temporal blocks, not neighboring random frames from a smooth trajectory.
    train = np.minimum((8 * (times - times[0]) / duration).astype(int), 7) % 2 == 0
    if min(np.count_nonzero(train), np.count_nonzero(~train)) < 4:
        return finish('insufficient calibration and held-out views')
    visual = np.stack([views[i].cam_from_world().rotation.matrix().T for i in indices])
    start = np.arange(len(times))
    end = np.minimum(np.searchsorted(times, times + 180), len(times) - 1)
    segment = np.cumsum(np.r_[False, np.diff(times) > 150])
    keep = ((times[end] - times >= 180) & (times[end] - times <= 330) &
            (segment[end] == segment) & (~train | ~train[end]))
    # A straight run provides no evidence for the sign/axes of time-varying orientations.
    keep &= _angle(visual[end], visual) >= 1
    if np.count_nonzero(keep) < 4:
        return finish('held-out trajectory does not contain enough contiguous visual rotation')
    edges = start[keep], end[keep]
    c, p = centres[indices], xyz[indices]
    if np.square(c[train] - c[train].mean(0)).sum() == 0:
        return finish('orientation calibration camera centres are degenerate')

    raw, corrected = [], []
    for handedness, roll_sign in product((1, -1), repeat=2):
        # EVO heading/pitch measured against moving XYZ: forward=(-sin(h)cos(p), sin(p), cos(h)cos(p)).
        # Public shared-memory docs confirm radians, not Euler roll sign. Test both against visual cameras.
        body = Rotation.from_euler('YXZ', angles * [-1, -1, roll_sign]).as_matrix() @ np.diag([-handedness, -1, 1])
        candidate = _candidate(c, p, visual, body, train, edges, handedness)
        if candidate is not None:
            raw.append((candidate[2] + candidate[3], handedness, roll_sign, candidate, None))
        if mount_offset is not None:
            offsets = body @ mount_offset
            candidate = _candidate(c, p + offsets, visual, body, train, edges, handedness)
            raw_p90 = _trajectory_error(_fit_positions(c[train], p[train], handedness), c[~train], p[~train])
            if candidate is not None and candidate[4] <= raw_p90 + .15:
                corrected.append((candidate[2] + candidate[3], handedness, roll_sign, candidate, offsets))

    accepted = None
    best = _choose(corrected)
    if best is not None:
        _, handedness, _, candidate, offsets = best
        verified, holdout_p90 = candidate[1], candidate[4]
        # Do not translate rows with missing or visually inconsistent orientations.
        corrected_xyz = xyz.copy()
        corrected_xyz[indices[verified]] += offsets[verified]
        corrected_fit = _fit_positions(centres, corrected_xyz, handedness)
        corrected_p90 = _trajectory_error(corrected_fit, centres, corrected_xyz)
        if corrected_p90 <= min(MAX_POSITION_P90_M, p90 + .15):
            accepted = best
            adjusted = dict(positions)
            adjusted.update((names[i], corrected_xyz[i]) for i in indices[verified])
            fit, p90 = corrected_fit, corrected_p90
            mount_report = {'status': 'applied', 'adjusted_position_priors': int(np.count_nonzero(verified)),
                            'metres': dict(zip(('right', 'up', 'forward'), (mount_offset * [1, -1, 1]).tolist())),
                            'holdout_position_p90_m': holdout_p90}
    if accepted is None:
        # Never use a camera calibration that depended on a rejected offset.
        accepted = _choose(raw)
        if accepted is None:
            return finish('chassis convention or fixed mount disagrees with held-out visual poses')
        if mount_offset is not None:
            mount_report['reason'] = 'offset is ambiguous or worsens visual trajectory agreement'
        checked_fit = _fit_positions(centres, xyz, accepted[1])
        checked_p90 = _trajectory_error(checked_fit, centres, xyz)
        if checked_p90 > min(MAX_POSITION_P90_M, p90 + .15):
            return finish('orientation handedness disagrees with the visual trajectory')
        fit, p90 = checked_fit, checked_p90
    _, handedness, roll_sign, candidate, _ = accepted
    predicted, verified, absolute_p90, relative_p90, _ = candidate
    targets = {names[i]: target for i, target in zip(indices[verified], predicted[verified])}
    orientation.update(status='verified', validated_views=len(targets), roll_sign=roll_sign, handedness=handedness,
                       holdout_p90_deg=absolute_p90, holdout_relative_p90_deg=relative_p90)
    return finish()


def _refine_view(rec, image, desired, rotation, centre):
    camera = rec.cameras[image.camera_id]
    if camera.model_name != 'PINHOLE' or not image.is_ref_in_frame():
        return None
    target = Rotation.from_matrix(desired @ rotation.T).as_rotvec()
    target_angle = np.linalg.norm(target)
    if not 1e-9 < target_angle <= np.deg2rad(MAX_ORIENTATION_ERROR_DEG):
        return None
    observed = image.get_observation_points2D()
    if len(observed) < 16:
        return None
    points = np.stack([rec.points3D[p.point3D_id].xyz for p in observed])
    pixels = np.stack([p.xy for p in observed])
    xyz = (points - centre) @ rotation.T
    if not np.isfinite(xyz).all() or np.any(xyz[:, 2] <= 0):
        return None
    fx, fy, cx, cy = camera.params
    focal, principal = np.array([fx, fy]), np.array([cx, cy])
    x, y = (xyz[:, :2] / xyz[:, 2:]).T
    residual = np.column_stack((x, y)) * focal + principal - pixels
    jacobian = np.column_stack((-fx*x*y, fx*(1+x*x), -fx*y, -fy*(1+y*y), fy*x*y, fy*x)).reshape(-1, 3)
    # Optimize mean pixel error plus a weak SO(3) prior; the centre, points and intrinsics are fixed.
    weight = (.10 * min(fx, fy))**2
    hessian = jacobian.T @ jacobian / len(points)
    gradient = jacobian.T @ residual.ravel() / len(points)
    delta = np.linalg.solve(hessian + weight * np.eye(3), weight * target - gradient)
    limit = np.deg2rad(MAX_CORRECTION_DEG)
    delta *= min(1, limit / max(limit, np.linalg.norm(delta)))
    baseline = np.linalg.norm(residual, axis=1)
    mean_sq = float(np.mean(np.square(baseline)))
    rms, p90 = np.sqrt(mean_sq), _p90(baseline)
    objective = mean_sq + weight * target_angle**2
    for fraction in (1, .5, .25, .125):
        step = delta * fraction
        if np.linalg.norm(step) < 1e-9:
            break
        correction = Rotation.from_rotvec(step).as_matrix()
        trial = xyz @ correction.T
        if np.any(trial[:, 2] <= 0):
            continue
        shift = _angle(correction @ rotation, desired)
        if shift >= np.degrees(target_angle):
            continue
        error = np.linalg.norm(trial[:, :2] / trial[:, 2:] * focal + principal - pixels, axis=1)
        trial_mean_sq = float(np.mean(np.square(error)))
        if (np.sqrt(trial_mean_sq) <= rms + max(.02, .02 * rms) and _p90(error) <= p90 + max(.05, .025 * p90)
                and trial_mean_sq + weight * np.deg2rad(shift)**2 < objective):
            return correction @ rotation, float(np.degrees(np.linalg.norm(step)))
    return None


def refine_orientations(pycolmap, rec, visual, targets, check_stop):
    """Refine aided optical poses without moving camera centres, sparse points or intrinsics."""
    original = {im.name: im for im in visual.images.values()}
    views = [im for im in rec.images.values() if im.name in targets]
    if len(views) < 8:
        return {'status': 'fallback', 'reason': 'too few aided views overlap verified rotations', 'refined_views': 0}
    aided = np.stack([im.cam_from_world().rotation.matrix() for im in views])
    reference = np.stack([original[im.name].cam_from_world().rotation.matrix() for im in views])
    # Map the independently reconstructed proper world gauges using the common visual cameras.
    transforms = _transpose(reference) @ aided
    alignment = Rotation.from_matrix(transforms).mean().as_matrix()
    agreement = _angle(transforms, alignment)
    if _p90(agreement) > MAX_ORIENTATION_ERROR_DEG:
        return {'status': 'fallback', 'reason': 'aided and visual camera gauges disagree', 'refined_views': 0}
    corrections = []
    for image, rotation, error in zip(views, aided, agreement):
        check_stop()
        if error > MAX_ORIENTATION_ERROR_DEG:
            continue
        centre = image.projection_center()
        result = _refine_view(rec, image, targets[image.name].T @ alignment, rotation, centre)
        if result is not None:
            improved, degrees = result
            image.frame.set_cam_from_world(image.camera_id, pycolmap.Rigid3d(pycolmap.Rotation3d(improved), -improved @ centre))
            corrections.append(degrees)
    if not corrections:
        return {'status': 'fallback', 'reason': 'no bounded update passed per-view reprojection checks', 'refined_views': 0}
    return {'status': 'applied', 'refined_views': len(corrections), 'max_correction_deg': max(corrections)}
