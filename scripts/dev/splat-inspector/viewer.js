const byId = (id) => document.getElementById(id);
const video = byId('video');
const hasPosition = ({ x, z }) => Number.isFinite(x) && Number.isFinite(z);
const timestamp = (seconds) => `${seconds.toFixed(3)} s`;
let currentFrameTime = 0;

function showError(element, text) {
  element.textContent = text;
  element.classList.add('error');
  element.hidden = false;
}

// Capture PTS, not nominal FPS, determines which frame is on screen.
function frameAt(frames, time) {
  let low = 0, high = frames.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (frames[middle].time <= time + 0.000001) low = middle + 1;
    else high = middle;
  }
  return frames[low - 1];
}

// Map only: suppress isolated SfM spikes and leave gaps at camera jumps.
// Never change the recorded timeline, telemetry, or the poses used to render.
function estimatedPath(frames) {
  const steps = [];
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1], b = frames[i];
    if (hasPosition(a) && hasPosition(b) && b.time > a.time)
      steps.push(Math.hypot(b.x - a.x, b.z - a.z) / (b.time - a.time));
  }
  if (!steps.length) return frames;
  steps.sort((a, b) => a - b);
  const limit = 4 * steps[Math.floor(0.95 * (steps.length - 1))];
  if (!limit) return frames;
  return frames.map((row, i) => {
    if (!hasPosition(row)) return row;
    const nearby = frames.slice(Math.max(0, i - 5), i + 6)
      .filter(p => p !== row && hasPosition(p));
    if (nearby.length && !nearby.some(p =>
      Math.hypot(p.x - row.x, p.z - row.z) <= limit * Math.abs(p.time - row.time)))
      return { ...row, x: null, z: null };
    const prev = frames[i - 1];
    if (prev && hasPosition(prev) &&
        Math.hypot(prev.x - row.x, prev.z - row.z) > limit * (row.time - prev.time))
      return { ...row, breakBefore: true };
    return row;
  });
}

function drawPath(frames) {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const row of frames) {
    if (!hasPosition(row)) continue;
    minX = Math.min(minX, row.x); maxX = Math.max(maxX, row.x);
    minZ = Math.min(minZ, row.z); maxZ = Math.max(maxZ, row.z);
  }
  if (minX === Infinity) return;

  const { width, height } = byId('map').viewBox.baseVal;
  const scale = Math.min((width - 24) / (maxX - minX || 1), (height - 24) / (maxZ - minZ || 1));
  const mapX = (x) => (width / 2 - (x - (minX + maxX) / 2) * scale).toFixed(2);
  const mapZ = (z) => (height / 2 - (z - (minZ + maxZ) / 2) * scale).toFixed(2);
  let path = '', connected = false;
  for (const row of frames) {
    if (hasPosition(row)) {
      path += `${connected && !row.breakBefore ? 'L' : 'M'}${mapX(row.x)} ${mapZ(row.z)}`;
      if (!connected) path += 'l0 0'; // Round cap makes isolated positions visible.
      connected = true;
    } else {
      connected = false;
    }
  }
  byId('path').setAttribute('d', path);
  byId('map').removeAttribute('hidden');
  return { mapX, mapZ };
}

function syncVideo(frames, circuit) {
  const map = drawPath(circuit || frames);
  if (circuit) {
    const path = byId('path');
    path.setAttribute('d', path.getAttribute('d') + 'Z');
    byId('map').setAttribute('aria-label', 'AC EVO circuit centerline');
  }
  const marker = byId('marker');
  let lastRow = null;
  let renderInterval = 0, lastRender = -Infinity, lastSample = 0, quality;

  function update(time, playing = false) {
    currentFrameTime = time;
    const now = performance.now();
    if (playing && now - lastSample >= 500 && video.getVideoPlaybackQuality) {
      const sample = video.getVideoPlaybackQuality();
      const frames = quality && sample.totalVideoFrames - quality.totalVideoFrames;
      if (frames > 0) {
        const drops = (sample.droppedVideoFrames - quality.droppedVideoFrames) / frames;
        if (drops > .1) renderInterval = Math.min(500, Math.max(80, renderInterval * 2));
        else if (drops === 0) renderInterval = Math.max(0, renderInterval - 20);
      }
      quality = sample;
      lastSample = now;
    }
    if (!playing || now - lastRender >= renderInterval) {
      byId('checkpoint-view').firstElementChild?.contentWindow?.renderFrame?.(time);
      lastRender = now;
    }
    const row = frameAt(frames, time);
    if (row !== lastRow) {
      lastRow = row;
      const label = row ? `Frame ${row.frame} · ${timestamp(row.time)}` : 'No frame at this time';
      if (row && map && hasPosition(row)) {
        marker.setAttribute('cx', map.mapX(row.x));
        marker.setAttribute('cy', map.mapZ(row.z));
        marker.removeAttribute('visibility');
        byId('position').textContent = `${label} · X ${row.x.toFixed(2)}, Z ${row.z.toFixed(2)}`;
      } else {
        marker.setAttribute('visibility', 'hidden');
        byId('position').textContent = `${label} · Position unavailable`;
      }
    }
  }
  update(0);
  video.addEventListener('loadedmetadata', () => {
    if (video.videoWidth && video.videoHeight)
      document.querySelector('main').style.setProperty('--recording-aspect', `${video.videoWidth} / ${video.videoHeight}`);
  });
  for (const event of ['seeking', 'seeked', 'pause', 'loadedmetadata']) {
    video.addEventListener(event, () => update(video.currentTime));
  }
  if ('requestVideoFrameCallback' in video) {
    function presented(_, metadata) {
      if (!video.seeking) update(metadata.mediaTime, !video.paused);
      video.requestVideoFrameCallback(presented);
    }
    video.requestVideoFrameCallback(presented);
  } else {
    video.addEventListener('timeupdate', () => update(video.currentTime, !video.paused));
  }
  // The 3D viewer installs global camera shortcuts. Keep video keys native.
  video.addEventListener('keydown', (event) => event.stopPropagation());
  video.addEventListener('error', () => showError(byId('video-status'),
    `Could not play the source video. ${video.error?.message || 'Check the video file and browser codec support.'}`));
}

async function showSplat(frame) {
  const root = byId('splat-view'), status = byId('splat-status');
  status.textContent = 'Loading current frame splat…';
  const surface = document.createElement('div');
  surface.className = 'splat-surface';
  root.append(surface);
  let viewer, released = false;
  function onPageHide(event) {
    if (!event.persisted) release();
  }
  function release() {
    if (released) return;
    released = true;
    window.removeEventListener('pagehide', onPageHide);
    delete window.renderFrame;
    delete window.resetCamera;
    frame.setCameraMoved(false);
    if (!viewer) { surface.remove(); return; }
    const current = viewer, renderer = current.renderer;
    viewer = null;
    current.stop();
    renderer.domElement.removeEventListener('webglcontextlost', lostContext);
    // This version of Viewer.dispose() removes its root directly from document.body.
    surface.hidden = true;
    document.body.append(surface);
    void current.dispose().catch(error => console.warn('Could not dispose the splat viewer:', error)).finally(() => {
      renderer.forceContextLoss();
      surface.remove();
    });
  }
  function lostContext() {
    root.hidden = true;
    showError(status, 'The 3D renderer lost its graphics context. Reload or reselect the snapshot to retry.');
    release();
  }
  try {
    const [cameras, { Viewer, SceneFormat, RenderMode }, { Vector3, Quaternion }] = await Promise.all([
      frame.loadCameras(), import('@mkkellogg/gaussian-splats-3d'), import('three'),
    ]);
    if (!cameras.length) throw new Error('No reconstructed camera path available for this model.');
    root.hidden = false;
    viewer = new Viewer({ rootElement: surface, useBuiltInControls: true, renderMode: RenderMode.OnChange, integerBasedSort: false,
      sphericalHarmonicsDegree: 1, sharedMemoryForWorkers: window.crossOriginIsolated });
    const canvas = viewer.renderer.domElement;
    canvas.addEventListener('webglcontextlost', lostContext, { once: true });
    window.addEventListener('pagehide', onPageHide);
    // The library wraps its native promise; awaiting the wrapper loses rejections.
    await viewer.addSplatScene(frame.dataset.checkpointPly, { format: SceneFormat.Ply, showLoadingUI: false }).promise;
    if (!viewer || root.hidden) return;
    if (!viewer.splatMesh.getSplatCount()) throw new Error('The PLY contains no visible splats.');
    const { camera, controls } = viewer;
    controls.enableDamping = false;
    controls.minPolarAngle = 0;
    controls.maxPolarAngle = Math.PI;
    const keys = cameras.map((k, index) => ({ time: k.time, index, center: new Vector3(...k.center),
      rotation: new Quaternion(...k.quaternion), fov: k.fov }));
    let lastTime, visible, manual = false;
    controls.addEventListener('start', () => {
      if (!visible) return;
      manual = true;
      frame.setCameraMoved(true);
    });
    window.resetCamera = () => {
      manual = false;
      frame.setCameraMoved(false);
      lastTime = undefined;
      window.renderFrame(frame.playhead());
    };
    window.renderFrame = time => {
      if (time === lastTime) return;
      lastTime = time;
      const a = frameAt(keys, time);
      const available = !!a && time < frame.coverageEnd;
      if (available !== visible) {
        visible = available;
        surface.style.visibility = available ? 'visible' : 'hidden';
        status.hidden = available;
        if (available) viewer.start();
        else {
          manual = false;
          frame.setCameraMoved(false);
          viewer.stop();
          status.textContent = 'Current frame is outside this reconstruction.';
        }
      }
      if (!available || manual) return;
      const b = keys[a.index + 1] ?? a;
      const t = b.time > a.time ? Math.min(1, Math.max(0, (time - a.time) / (b.time - a.time))) : 0;
      camera.position.lerpVectors(a.center, b.center, t);
      camera.quaternion.slerpQuaternions(a.rotation, b.rotation, t);
      camera.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
      controls.target.set(0, 0, -1).applyQuaternion(camera.quaternion).multiplyScalar(5).add(camera.position);
      const fov = a.fov + t * (b.fov - a.fov);
      if (camera.fov !== fov) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
      }
      viewer.forceRenderNextFrame();
    };
    window.renderFrame(frame.playhead());
  } catch (error) {
    if (!released) showError(status, `Could not load the trained splat: ${error.message || error}`);
    root.hidden = true;
    release();
  }
}

function trainingPanel(session) {
  const start = byId('start-training'), status = byId('training-status'), stages = byId('training-stages');
  const duration = byId('batch-seconds'), preview = byId('start-preview'), extend = byId('continue-preview');
  const resume = byId('resume-training'), stop = byId('stop-training');
  const actions = [duration, preview, extend, start, resume, stop];
  const error = byId('training-error'), select = byId('checkpoint'), view = byId('checkpoint-view');
  let checkpoints, selected, pollTimer, generation = 0;
  const cameraPaths = new Map();
  if (session.cameraRun) cameraPaths.set(session.cameraRun, session.cameras);
  if (session.trainingNotice) showError(error, session.trainingNotice);
  const units = { extracting: 'frames', features: 'images', matching: 'pairs', mapping: 'cameras registered',
    priors: 'images checked', 'prior-mapping': 'cameras registered', training: 'steps', 'visual-training': 'steps',
    evaluating: 'views', 'visual-evaluating': 'views' };
  function updateStages(rows, message) {
    for (const [i, row] of rows.entries()) {
      let item = stages.children[i];
      if (!item) {
        item = document.createElement('li');
        item.append(document.createElement('span'), document.createElement('progress'));
        stages.append(item);
      }
      const [label, bar] = item.children;
      const measured = Number.isFinite(row.done) && row.total > 0;
      const terminal = ['Complete', 'Reused', 'Pending'].includes(row.status);
      const event = row.lastEvent;
      const detail = row.status === 'Running'
        ? (message.split(' · Last output: ').pop() || '').replace(/^.*?\.cc:\d+\]\s*/, '')
        : (event?.message || '');
      const age = event && Math.max(0, Math.floor((Date.now() - Date.parse(event.at)) / 1000));
      const timing = event && row.status !== 'Reused'
        ? (row.status === 'Running' ? `last report ${age}s ago` : `${event.elapsedSeconds}s logged`) : '';
      const percent = measured ? Math.floor(100 * row.done / row.total) : null;
      const quantity = measured && !terminal
        ? `${row.done.toLocaleString()} / ${row.total.toLocaleString()} ${units[row.id] || ''}`.trim() : '';
      const progress = [row.status, percent !== null ? `${percent}%` : 'No count reported', quantity, detail, timing]
        .filter(Boolean).join(' · ');
      label.textContent = `${row.label} — ${progress}`;
      bar.setAttribute('aria-label', row.label);
      bar.setAttribute('aria-valuetext', progress);
      bar.max = measured ? row.total : 1;
      if (measured) bar.value = row.done;
      else if (row.status === 'Running') bar.removeAttribute('value');
      else bar.value = 0;
    }
    while (stages.children.length > rows.length) stages.lastElementChild.remove();
    stages.hidden = !rows.length;
  }

  const resetCamera = byId('reset-camera');
  resetCamera.addEventListener('click', () => view.firstElementChild?.contentWindow?.resetCamera?.());
  function selectSnapshot() {
    const next = checkpoints?.find(item => item.id === select.value) ?? checkpoints?.at(-1);
    const ply = next?.ply ?? session.splat;
    if (ply === selected) return;
    selected = ply;
    // Destroy the old document, including pending requests, sort workers and worker blob URLs.
    view.replaceChildren();
    resetCamera.disabled = true;
    byId('splat-status').hidden = !!ply;
    if (ply) {
      const frame = document.createElement('iframe');
      frame.title = `Current frame splat · ${next?.label ?? 'Trained model'}`;
      frame.dataset.checkpointPly = ply;
      frame.playhead = () => currentFrameTime;
      frame.setCameraMoved = moved => {
        if (frame.isConnected) resetCamera.disabled = !moved;
      };
      frame.loadCameras = async () => {
        const run = next?.id.split('/')[0];
        let cameras = run ? cameraPaths.get(run) : session.cameras;
        if (!cameras) {
          if (!next?.cameras)
            throw new Error('Reopen Inspect selected recording in Splat Studio to load snapshot cameras.');
          const pending = fetch(next.cameras).then(response => {
            if (!response.ok) throw new Error(`Camera path unavailable (HTTP ${response.status}).`);
            return response.json();
          });
          cameraPaths.set(run, pending);
          try { cameras = await pending; }
          catch (error) { cameraPaths.delete(run); throw error; }
          if (!cameras.length) cameraPaths.delete(run);
        } else cameras = await cameras;
        const last = cameras.at(-1)?.time ?? 0;
        frame.coverageEnd = session.frames.find(row => row.time > last)?.time ?? last + 1 / session.fps;
        return cameras;
      };
      frame.src = '/?checkpoint';
      view.append(frame);
    }
  }
  select.addEventListener('change', selectSnapshot);
  for (const control of [select, ...actions]) control.addEventListener('keydown', event => event.stopPropagation());

  function updateCheckpoints(items) {
    if (checkpoints?.length === items.length && items.every((item, i) =>
      ['id', 'label', 'ply', 'preview'].every(key => item[key] === checkpoints[i][key]))) return;
    checkpoints = items;
    const previous = select.value;
    select.replaceChildren(new Option('Latest available', ''), ...items.map(item => new Option(item.label, item.id)));
    select.value = items.some(item => item.id === previous) ? previous : '';
    select.disabled = !items.length;
    byId('checkpoint-count').textContent = items.length
      ? `${items.length} available`
      : 'No snapshots available yet.';
    selectSnapshot();
  }

  async function poll() {
    const version = generation;
    let interval = 2500;
    try {
      const response = await fetch('/api/training', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (version !== generation) return;
      const active = data.busy || data.state === 'starting' || data.state === 'running';
      const supportsPreview = typeof data.canContinue === 'boolean';
      start.disabled = !data.eligible || active;
      duration.disabled = preview.disabled = start.disabled || !supportsPreview;
      extend.disabled = !data.canContinue;
      resume.disabled = !data.canResume;
      stop.disabled = !data.canStop;
      updateStages(data.stages ?? [], data.message || '');
      const extension = data.extension;
      byId('extension-progress').hidden = !extension;
      if (extension) {
        const { start, step, total, phase } = extension;
        const fmt = n => n.toLocaleString();
        const text = `Additional training · ${phase} · ${fmt(step - start)} / ${fmt(total - start)} additional steps · ${fmt(step)} / ${fmt(total)} total steps`;
        const label = byId('extension-label'), bar = byId('extension-bar');
        if (label.textContent !== text) label.textContent = text;
        bar.max = total - start;
        bar.value = step - start;
      }
      const log = byId('training-log');
      log.hidden = !data.journal;
      if (data.journal) log.href = data.journal;
      else log.removeAttribute('href');
      const message = data.message || (!data.eligible ? 'This capture is not eligible for training.' : '');
      const batch = data.batchTotal
        ? `Preview target: ${data.batchEnd.toLocaleString()} / ${data.batchTotal.toLocaleString()} frames · ${data.batchSeconds}s per batch`
        : '';
      const upgrade = data.eligible && !supportsPreview
        ? 'This inspector server predates previews. Choose Inspect selected recording in Splat Studio to launch an updated inspector.' : '';
      const summary = [data.state, data.stage, batch, !data.stages && data.total ? `${data.step} / ${data.total} steps` : '', message, upgrade]
        .filter(Boolean).join(' · ');
      if (status.textContent !== summary) status.textContent = summary;
      status.classList.toggle('error', data.state === 'failed');
      updateCheckpoints(data.checkpoints);
      if (active || ['Training', 'Evaluating'].includes(extension?.phase)) interval = 1000;
    } catch (cause) {
      if (version !== generation) return;
      for (const control of actions) control.disabled = true;
      stages.hidden = true;
      byId('extension-progress').hidden = true;
      if (!checkpoints) selectSnapshot();
      showError(status, `Training status unavailable: ${cause.message}. Reconnecting…`);
    } finally {
      if (version === generation) pollTimer = setTimeout(poll, interval);
    }
  }

  async function request(payload) {
    for (const control of actions) control.disabled = true;
    error.hidden = true;
    status.classList.remove('error');
    status.textContent = 'Sending training request…';
    ++generation; // Ignore any poll started before this request.
    clearTimeout(pollTimer);
    try {
      const response = await fetch('/api/training', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(10000) });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${response.status}`);
      }
    } catch (cause) {
      showError(error, `Training request failed: ${cause.message}`);
    } finally {
      void poll();
    }
  }
  preview.addEventListener('click', () => {
    if (duration.reportValidity()) request({ action: 'preview', batchSeconds: duration.valueAsNumber });
  });
  extend.addEventListener('click', () => request({ action: 'continue' }));
  start.addEventListener('click', () => request({}));
  resume.addEventListener('click', () => request({ action: 'resume' }));
  stop.addEventListener('click', () => request({ action: 'stop' }));
  void poll();
}

async function loadSession() {
  const response = await fetch('/api/session');
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  const session = await response.json();
  byId('session').textContent = `${session.title} · ${session.fps} fps`;
  byId('position-source').textContent = session.positionSource;
  document.querySelector('main').hidden = false;
  const estimated = session.positionSource.startsWith('COLMAP');
  if (estimated) byId('position-source').textContent +=
    '. Estimated path, not a surveyed circuit map. Gaps indicate unreliable motion.';
  syncVideo(estimated ? estimatedPath(session.frames) : session.frames, session.circuit);
  video.src = session.video;
  trainingPanel(session);
}

if (location.search === '?checkpoint' && window.frameElement?.dataset.checkpointPly) {
  document.body.className = 'checkpoint-document';
  const root = document.createElement('div');
  root.id = 'splat-view';
  root.className = 'splat-panel';
  document.body.replaceChildren(root, byId('splat-status'));
  void showSplat(window.frameElement);
} else loadSession().catch(error => {
  showError(byId('session'), `Could not load this session: ${error.message || error}`);
});
