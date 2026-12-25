import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); renderer.setPixelRatio(devicePixelRatio); renderer.setSize(1920, 1080); renderer.setClearColor("#050607"); renderer.autoClear = false; document.body.append(renderer.domElement);
const gltf = await new GLTFLoader().loadAsync("/car.glb"); gltf.scene.updateMatrixWorld(true);
const kind = m => /Tyre/.test(m) ? "tire" : /Rim/.test(m) ? "rim" : /Suspension/.test(m) ? "susp" : /Brake|Caliper/.test(m) ? "brake" : /Livery|Exterior_Details|Lights/.test(m) ? "body" : /windows_Glass/.test(m) ? "glass" : "skip";
const groups = {}, depth = new THREE.MeshBasicMaterial({ colorWrite: false, polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 2, side: THREE.DoubleSide });
gltf.scene.traverse(o => { if (!o.isMesh) return; let k = kind(o.material.name); if (k === "skip") return; if (/Object_18[01]$/.test(o.name)) k = "wing";
  let g = new THREE.BufferGeometry(); g.setAttribute("position", o.geometry.attributes.position.clone()); g.setIndex(o.geometry.index); g.applyMatrix4(o.matrixWorld); g = mergeVertices(g, 3e-4);
  const e = new THREE.EdgesGeometry(g, { body: 22, wing: 22, glass: 30, tire: 28, rim: 32, susp: 32, brake: 35 }[k]).attributes.position.array;
  (groups[k] ??= []).push({ name: o.name, mat: o.material.name, g, e }); });
/** Edges between a face turned to the camera and one turned away: the contour of a rounded surface. */
const outline = (list, mat) => {
  const parts = list.map(({ g }) => { const P = g.attributes.position.array, I = g.index.array, N = new Float32Array(I.length), open = new Map(), pairs = [];
    for (let f = 0; f < I.length; f += 3) { const [a, b, c] = [I[f] * 3, I[f + 1] * 3, I[f + 2] * 3], u = [0, 1, 2].map(k => P[b + k] - P[a + k]), v = [0, 1, 2].map(k => P[c + k] - P[a + k]); N[f] = u[1] * v[2] - u[2] * v[1]; N[f + 1] = u[2] * v[0] - u[0] * v[2]; N[f + 2] = u[0] * v[1] - u[1] * v[0];
      for (let k = 0; k < 3; k++) { const i = I[f + k], j = I[f + (k + 1) % 3], key = i < j ? i * 4194304 + j : j * 4194304 + i, o = open.get(key); if (o === undefined) open.set(key, f); else { pairs.push(i * 3, j * 3, o, f); open.delete(key); } } }
    return { P, N, I, pairs }; });
  const buffer = new Float32Array(6 * 60000), geometry = new LineSegmentsGeometry().setPositions(buffer), scene = new THREE.Scene(), mesh = new LineSegments2(geometry, mat); mesh.frustumCulled = false; scene.add(mesh);
  return { scene, update(eye) { let n = 0; for (const { P, N, I, pairs } of parts) { const side = f => { const a = I[f] * 3; return N[f] * (eye.x - P[a]) + N[f + 1] * (eye.y - P[a + 1]) + N[f + 2] * (eye.z - P[a + 2]) > 0; };
    for (let q = 0; q < pairs.length && n < buffer.length; q += 4) if (side(pairs[q + 2]) !== side(pairs[q + 3])) { const i = pairs[q], j = pairs[q + 1]; for (let k = 0; k < 3; k++) { buffer[n + k] = P[i + k]; buffer[n + 3 + k] = P[j + k]; } n += 6; } }
    const d = geometry.attributes.instanceStart.data; d.array.set(buffer); d.needsUpdate = true; geometry.instanceCount = n / 6; } };
};
const scenes = {};
for (const [k, l] of Object.entries(groups)) { const solid = new THREE.Scene(), lines = new THREE.Scene(); let n = 0; for (const x of l) { solid.add(new THREE.Mesh(x.g, depth)); n += x.e.length; } const a = new Float32Array(n); let i = 0; for (const x of l) { a.set(x.e, i); i += x.e.length; }
  const mat = new LineMaterial({ color: "#f2f6f8", linewidth: 1.5, transparent: true, depthWrite: false }); mat.resolution.set(1920, 1080); lines.add(new LineSegments2(new LineSegmentsGeometry().setPositions(a), mat)); scenes[k] = { solid, lines, mat, outline: k === "susp" || k === "brake" || k === "rim" || k === "glass" ? null : outline(l, mat) }; }

const cam = new THREE.PerspectiveCamera(28, 16 / 9, .1, 60), CYAN = "#22d3ee";
const mix = (a, b, t) => a + (b - a) * t, clamp = t => Math.min(1, Math.max(0, t)), smooth = t => { t = clamp(t); return t * t * t * (t * (6 * t - 15) + 10); };
const aim = (o, shift) => { cam.fov = o.fov ?? 28; const h = o.d * Math.cos(o.el); cam.position.set(o.a[0] + h * Math.cos(o.az), o.a[1] + o.d * Math.sin(o.el), o.a[2] + h * Math.sin(o.az)); cam.lookAt(...o.a); cam.setViewOffset(1920, 1080, -shift[0], -shift[1], 1920, 1080); cam.updateMatrixWorld(); };
const lines = (k, color, width, alpha) => { const { mat, lines, outline } = scenes[k]; mat.color.set(color); mat.linewidth = width; mat.opacity = alpha; renderer.render(lines, cam); if (outline) { outline.update(outline.local ? outline.local(cam.position) : cam.position); mat.linewidth = width * 1.25; renderer.render(outline.scene, cam); } };
const solids = (...ks) => ks.forEach(k => renderer.render(scenes[k].solid, cam));
const strip = (points, width, alpha, color = CYAN, depthTest = false) => { const a = []; for (let i = 1; i < points.length; i++) a.push(...points[i - 1], ...points[i]); const m = new LineMaterial({ color, linewidth: width, transparent: true, opacity: alpha, depthTest, depthWrite: false }); m.resolution.set(1920, 1080); const q = new LineSegments2(new LineSegmentsGeometry().setPositions(a), m), sc = new THREE.Scene(); q.frustumCulled = false; sc.add(q); return { sc, m, q }; };
const bar = new THREE.CatmullRomCurve3([[1.40, .30, -.66], [1.50, .335, -.655], [1.61, .37, -.62], [1.65, .38, -.54], [1.655, .38, -.3], [1.655, .38, 0], [1.655, .38, .3], [1.65, .38, .54], [1.61, .37, .62], [1.50, .335, .655], [1.40, .30, .66]].map(v => new THREE.Vector3(...v)), false, "centripetal").getPoints(120);
const tube = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(bar), 200, .017, 12), tubeScene = new THREE.Scene(); tubeScene.add(new THREE.Mesh(tube, new THREE.ShaderMaterial({ vertexShader: "varying vec3 n;void main(){n=normalize(normalMatrix*normal);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}", fragmentShader: "varying vec3 n;void main(){float f=max(0.,normalize(n).z);gl_FragColor=vec4(mix(vec3(.06,.55,.66),vec3(.78,.98,1.),pow(f,3.)),1.);}" })));
const patches = [-1, 1].map(s => { const m = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { on: { value: 0 } }, vertexShader: "varying vec2 v;void main(){v=uv*2.-1.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}", fragmentShader: "varying vec2 v;uniform float on;void main(){float r=length(v);float core=smoothstep(.42,.30,r);float halo=pow(max(0.,1.-r),2.2);gl_FragColor=vec4(vec3(.133,.827,.933)*(core*.85+halo*.9)*on,1.);}" }), q = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m), sc = new THREE.Scene(); q.rotation.x = -Math.PI / 2; q.position.set(1.38, .004, s * .87); sc.add(q); return { q, m, sc }; });
const svg = document.body.appendChild(Object.assign(document.createElement("div"), { style: "position:fixed;inset:0" }));
const leader = (target, alpha) => { const v = new THREE.Vector3(...target).project(cam), x = (v.x + 1) * 960, y = (1 - v.y) * 540; svg.innerHTML = `<svg width="1920" height="1080" style="position:absolute;opacity:${alpha}"><path d="M110 232H${(x - Math.max(60, (y - 232) * .55)).toFixed(1)}L${x.toFixed(1)} ${y.toFixed(1)}" fill="none" stroke="${CYAN}" stroke-width="3" stroke-linejoin="round"/><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="9" fill="${CYAN}"/></svg>`; };
const BEAT = .51;
const glows = [[34, .09], [20, .14]].map(([w, a]) => strip(bar.map(v => v.toArray()), w, a));
const scene = {
  /** t runs 0..3.06, the clock the numbers in art/scenes.html use. */
  bar(t) {
    const zoom = smooth((t - BEAT * 2.1) / (BEAT * 2.3)), grow = smooth((t - BEAT * 2.6) / (BEAT * 2.2)), u = t / 3.06;
    aim({ az: -mix(.86, .56, smooth(u * .98 + .01)) + .08 * u, el: mix(.27, .18, zoom), d: mix(8.6, 5.5, zoom) - .3 * u, a: [mix(.1, 1.25, zoom), mix(.55, .42, zoom), 0] }, [mix(330, 400, zoom), mix(-30, -60, zoom)]);
    renderer.clear(); const see = mix(.55, 1, zoom);
    solids("susp", "brake", "rim", "tire"); lines("susp", "#aeb9c0", 1.3, .75 * see); lines("brake", "#aeb9c0", 1, .28 * see);
    renderer.clearDepth(); solids("rim", "tire"); lines("rim", "#aeb9c0", 1.3, .7); lines("tire", "#f2f6f8", 1.8, .95);
    for (const { q, m, sc } of patches) { const s = mix(.55, 1.5, grow); q.scale.set(s * 1.15, s, 1); m.uniforms.on.value = mix(.25, 1, grow); renderer.render(sc, cam); }
    renderer.clearDepth(); solids("body", "wing", "glass", "tire", "rim"); const dim = mix(1, .42, zoom); lines("body", "#f2f6f8", 1.7, dim); lines("wing", "#f2f6f8", 1.7, dim);
    renderer.clearDepth(); for (const { sc, m } of glows) { m.linewidth = m.userData.w ??= m.linewidth; m.linewidth = m.userData.w * mix(.75, 1.3, zoom); renderer.render(sc, cam); } renderer.render(tubeScene, cam);
    leader(bar[Math.round(bar.length * .36)].toArray(), .85 * (1 - smooth((t - BEAT * 2.1) / (BEAT * .8))));
  },
  /** t runs 0..1.53. */
  wing(t) {
    const u = t / 1.53, flat = smooth((t - BEAT + .16) / .26), tilt = mix(.24, 0, flat), pivot = new THREE.Vector3(-2.1, 1.13, 0);
    aim({ az: Math.PI + mix(.92, .70, smooth(u * .9 + .05)), el: mix(.19, .24, u), d: mix(8.4, 7.6, u), a: [-.75, .70, 0] }, [330, 20]);
    const M = new THREE.Matrix4().makeTranslation(pivot).multiply(new THREE.Matrix4().makeRotationZ(-tilt)).multiply(new THREE.Matrix4().makeTranslation(pivot.clone().negate())), inv = M.clone().invert();
    for (const sc of [scenes.wing.solid, scenes.wing.lines, scenes.wing.outline.scene]) { sc.matrixAutoUpdate = false; sc.matrix.copy(M); sc.updateMatrixWorld(true); } scenes.wing.outline.local = v => v.clone().applyMatrix4(inv);
    renderer.clear(); solids("body", "wing", "glass", "tire", "rim", "brake"); lines("rim", "#aeb9c0", 1.2, .65); lines("tire", "#f2f6f8", 1.7, .9); lines("body", "#f2f6f8", 1.7, .9);
    const profile = [[3.4, .55], [2.3, .74], [1.4, .98], [.6, 1.2], [-.2, 1.34], [-1, 1.32], [-1.7, 1.23], [-2.15, 1.2]];
    const height = x => { for (let i = 1; i < profile.length; i++) if (x >= profile[i][0]) { const [a, b] = [profile[i - 1], profile[i]], q = (a[0] - x) / (a[0] - b[0]), s = q * q * (3 - 2 * q); return mix(a[1], b[1], mix(q, s, .5)); } return 1.2; };
    const rise = mix(1.0, .10, flat), rough = mix(1, .05, flat);
    for (let j = 0; j < 9; j++) for (let n = 0; n < 2; n++) { const z = (j - 4) * .19, layer = .03 + n * .10, pts = [];
      const point = x => { const after = Math.max(0, -x - 2.15), wob = rough * .13 * Math.min(1, after) * Math.sin(after * 6 - t * 24 + j * 2.1 + n); return [x, height(x) + layer + rise * (1 - Math.exp(-after * 1.1)) + wob, z * (1 + after * .05)]; };
      const phase = (t * mix(1.0, 1.35, flat) + n / 2 + Math.abs(j - 4) * .13 + j * .07) % 1, head = mix(3.4, -7.5, phase), len = 3.0; for (let k = 0; k <= 40; k++) { const x = head + len * k / 40; if (x <= 3.4 && x >= -6.4) pts.push(point(x)); }
      if (pts.length > 1) { const g = strip(pts, 3.2, mix(.5, .85, flat) * (1 - Math.abs(j - 4) * .1), CYAN, true); renderer.render(g.sc, cam); g.q.geometry.dispose(); g.m.dispose(); } }
    lines("wing", CYAN, 9, .16); lines("wing", CYAN, 3, 1);
    leader(new THREE.Vector3(-2.1, 1.14, -.1).applyMatrix4(M).toArray(), .85);
  },
};
window.draw = (name, t) => scene[name](t);
window.ready = 1;
