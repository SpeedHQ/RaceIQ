// Setup scenes, played on the replay's own car. Runs inside the app's scene code while filming: hides everything but the car,
// draws it as edges, marks the front anti-roll bar and rear wing, then brings the track back in around it.
export const stage = `;globalThis.__stage = (rt, C) => {
  const side = C.side ?? 0, slot = rt.slots[side], root = slot.body.root, mix = (a, b, k) => a + (b - a) * k, clamp = v => Math.max(0, Math.min(1, v));
  const fx = (name, off = 0) => { const k = C.fx[name]; if (!k) return off; let i = k.findIndex(q => q[0] > C.u); if (i < 0) return k.at(-1)[1]; if (!i) return k[0][1]; const s = clamp((C.u - k[i - 1][0]) / (k[i][0] - k[i - 1][0])); return mix(k[i - 1][1], k[i][1], s * s * (3 - 2 * s)); };
  const CYAN = new THREE.Color("#22d3ee"), basic = (o = {}) => new THREE.MeshBasicMaterial({ color: CYAN, transparent: true, depthWrite: false, fog: false, toneMapped: false, ...o });
  let S = root.userData.stage;
  if (!S) {
    S = root.userData.stage = { body: [], edges: [], blade: [], bar: [], grip: [], rear: [] };
    const meshes = []; root.traverse(o => { if (o.isMesh) meshes.push(o); });
    const node = meshes[0].parent, roof = new Array(60).fill(0), inWing = (x, y, z) => Math.abs(x) < .875 && y > 1.095 && y < 1.235 && z < -2, M = new THREE.Matrix4(), X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3();
    for (const m of meshes) {
      const g = m.geometry = m.geometry.clone(), P = g.attributes.position, I = g.index;
      m.material = m.material.clone(); m.material.transparent = true; m.material.fog = false; m.material.polygonOffset = true; m.material.polygonOffsetFactor = 1.5; m.material.polygonOffsetUnits = 2; m.renderOrder = 5;
      S.body.push({ m: m.material, color: m.material.color.clone() });
      for (let v = 0; v < P.count; v++) { const z = P.getZ(v), k = Math.round((z + 2.4) / 4.8 * 59); if (Math.abs(P.getX(v)) < .5 && z > -2 && k >= 0 && k < 60) roof[k] = Math.max(roof[k], P.getY(v)); }
      const A = new THREE.EdgesGeometry(g, 26).attributes.position.array, segs = [];
      for (let q = 0; q < A.length; q += 6) if (Math.hypot(A[q] - A[q + 3], A[q + 1] - A[q + 4], A[q + 2] - A[q + 5]) > .007) segs.push([...A.subarray(q, q + 6)]);
      segs.sort((a, b) => b[2] - a[2]);
      const line = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), basic({ color: "#f2f6f8" }), Math.max(1, segs.length)); line.renderOrder = 6; line.frustumCulled = false; m.parent.add(line); line.userData.total = segs.length; S.edges.push(line);
      const lay = (k, q) => { X.set(q[3] - q[0], q[4] - q[1], q[5] - q[2]); const len = X.length(); X.divideScalar(len || 1); Y.set(0, 1, 0); if (Math.abs(X.y) > .9) Y.set(1, 0, 0); Z.crossVectors(X, Y).normalize(); Y.crossVectors(Z, X); M.makeBasis(X.multiplyScalar(len + .004), Y.multiplyScalar(.0052), Z.multiplyScalar(.0052)).setPosition((q[0] + q[3]) / 2, (q[1] + q[4]) / 2, (q[2] + q[5]) / 2); line.setMatrixAt(k, M); };
      segs.forEach((q, k) => lay(k, q));
      const list = []; for (let v = 0; v < P.count; v++) if (inWing(P.getX(v), P.getY(v), P.getZ(v))) list.push([v, P.getY(v), P.getZ(v)]);
      const wires = segs.map((q, k) => [k, q]).filter(([, q]) => inWing(q[0], q[1], q[2]) && inWing(q[3], q[4], q[5]));
      if (list.length || wires.length) S.blade.push(turn => { for (const [v, y, z] of list) { const [a, b] = turn(y, z); P.setY(v, a); P.setZ(v, b); } P.needsUpdate = true; for (const [k, q] of wires) lay(k, [q[0], ...turn(q[1], q[2]), q[3], ...turn(q[4], q[5])]); line.instanceMatrix.needsUpdate = true; });
      const tri = []; for (let f = 0; f < I.count; f += 3) { const t = [0, 1, 2].map(k => I.getX(f + k)); if (t.every(v => inWing(P.getX(v), P.getY(v), P.getZ(v)))) tri.push(...t); }
      if (tri.length) { const h = new THREE.BufferGeometry(); h.setAttribute("position", P); h.setIndex(tri); const w = new THREE.Mesh(h, basic({ side: THREE.DoubleSide })); w.renderOrder = 7; w.frustumCulled = false; m.parent.add(w); S.wing = [...(S.wing ?? []), w]; }
    }
    for (let k = 0; k < 8; k++) roof[k] = 1.2; for (let n = 0; n < 60; n++) for (let k = 1; k < 59; k++) roof[k] = Math.max(roof[k], (roof[k - 1] + roof[k + 1]) / 2 - .0004); S.roof = roof;
    const bar = new THREE.CatmullRomCurve3([[.02, .33, -.64], [.12, .365, -.635], [.23, .40, -.60], [.27, .41, -.52], [.275, .41, -.3], [.275, .41, 0], [.275, .41, .3], [.27, .41, .52], [.23, .40, .60], [.12, .365, .635], [.02, .33, .64]].map(([z, y, x]) => new THREE.Vector3(x, y, 1.2535 + z)), false, "centripetal");
    for (const [r, o] of [[.016, 1], [.026, .4], [.042, .2], [.066, .1], [.1, .05]]) { const t = new THREE.Mesh(new THREE.TubeGeometry(bar, 160, r, 14), basic({ depthTest: false, blending: r > .02 ? THREE.AdditiveBlending : THREE.NormalBlending })); t.renderOrder = 9; t.frustumCulled = false; node.add(t); S.bar.push([t, o]); }
    for (const [set, z] of [["grip", 1.2535], ["rear", -1.2535]]) for (const x of [-.845, .845]) for (let i = 0; i < 14; i++) { const d = new THREE.Mesh(new THREE.CircleGeometry(.12 + i * .022, 48), basic({ blending: THREE.AdditiveBlending, depthTest: false })); d.rotation.x = -Math.PI / 2; d.position.set(x, .045, z); d.renderOrder = 4; d.frustumCulled = false; node.add(d); S[set].push(d); }
    S.air = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), basic({ color: "#ffffff", blending: THREE.AdditiveBlending }), 60 * 56); S.air.renderOrder = 8; S.air.frustumCulled = false; node.add(S.air);
  }
  const solid = fx("solid", 1), xray = fx("xray"), edge = fx("edge"), drawn = fx("draw", 1), night = new THREE.Color("#07090b");
  for (const b of S.body) { b.m.color.copy(night).lerp(b.color, solid); b.m.opacity = drawn < 1 ? Math.max(.001, drawn > .97 ? 1 : .001) : 1 - xray; }
  for (const l of S.edges) { l.visible = edge > .01 && l.userData.total > 0; l.material.opacity = edge * mix(1, .42, xray); l.count = Math.max(1, Math.round(l.userData.total * drawn)); }
  const bar = fx("bar"), soft = fx("soft"); for (const [t, o] of S.bar) { t.visible = bar > .01; t.material.opacity = o * bar; t.material.color.copy(CYAN).lerp(new THREE.Color("#c9f7ff"), o === 1 ? .55 : .15 * soft); }
  for (const set of ["grip", "rear"]) { const grip = fx(set); S[set].forEach((d) => { d.visible = grip > .01; d.material.opacity = .085 * grip; d.scale.setScalar(mix(.6, 1, grip)); }); }
  const tilt = fx("wing"), on = fx("wingOn"), c = Math.cos(tilt), s = Math.sin(tilt);
  if (S.tilt !== tilt) { S.tilt = tilt; for (const f of S.blade) f((y, z) => [1.12 + (y - 1.12) * c - (z + 2.08) * s, -2.08 + (y - 1.12) * s + (z + 2.08) * c]); }
  for (const w of S.wing ?? []) { w.visible = on > .01; w.material.opacity = .85 * on; }
  const air = fx("air"), push = fx("push"), T = C.u * C.span; S.air.visible = air > .01;
  if (S.air.visible) {
    const noise = q => { const v = Math.sin(q * 127.1 + 3.7) * 43758.5453; return v - Math.floor(v); }, M = new THREE.Matrix4(), X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3(), col = new THREE.Color();
    const high = z => { if (z > 1.75) return high(1.75) - (z - 1.75) * .16; const q = clamp((z + 2.4) / 4.8) * 59, k = Math.min(58, Math.floor(q)); return mix(S.roof[k], S.roof[k + 1], q - k); };
    const at = (i, z) => { const x0 = mix(-.92, .92, (i + .5) / 60), lift = .05 + .3 * noise(i) ** 2, back = Math.max(0, -2.35 - z), rough = .02 * Math.min(1, back * .8), climb = mix(.13, .55, push);
      return new THREE.Vector3(x0 * (1 + .06 * back) + rough * Math.sin(back * 2.3 + i * 2.3 + T * 13), high(Math.max(z, -2.35)) + lift + climb * (back - .22 * back * back / (1 + .25 * back)) + rough * Math.sin(back * 2.9 + i * 1.7 - T * 15), z); };
    for (let i = 0; i < 60; i++) { let p = at(i, 3.4); for (let k = 0; k < 56; k++) {
      const z = 3.4 - (k + 1) * .17, q = at(i, z), run = (((k / 56 * 1.5 - T * (1.7 + .5 * noise(i + 9)) + noise(i + 40)) % 1) + 1) % 1, fade = Math.min(1, k / 8) * Math.min(1, (56 - k) / 16), v = air * fade * (.1 + .9 * run ** 5);
      X.subVectors(p, q); const len = X.length(); X.normalize(); Y.set(0, 1, 0); Z.crossVectors(X, Y).normalize(); Y.crossVectors(Z, X); const w = .006 + .005 * run;
      M.makeBasis(X.multiplyScalar(len * 1.04), Y.multiplyScalar(w), Z.multiplyScalar(w)).setPosition((p.x + q.x) / 2, (p.y + q.y) / 2, (p.z + q.z) / 2); S.air.setMatrixAt(i * 56 + k, M); S.air.setColorAt(i * 56 + k, col.copy(CYAN).multiplyScalar(v)); p = q; } }
    S.air.instanceMatrix.needsUpdate = true; S.air.instanceColor.needsUpdate = true;
  }
  const seen = Math.exp(fx("seen", 9)); rt.overlayWindow.visible = false; rt.evoSceneRoot.visible = seen > 5;
  rt.scene.fog ??= new THREE.Fog(0x000000, 1, 10); rt.scene.fog.near = seen * .35; rt.scene.fog.far = seen;
  rt.groups[side].traverse(o => { for (const m of [o.material].flat()) if (m && m.fog && !m.userData.fogged) { m.userData.fogged = 1; m.fog = false; m.needsUpdate = true; } });
  rt.evoSceneRoot.traverse(o => { for (const m of [o.material].flat()) if (m && !m.userData.fogged) { m.userData.fogged = 1; m.fog = true; m.needsUpdate = true; } });
};\n`;
