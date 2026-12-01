import * as T from "three";
import {
  createCarBody,
  type CarBodyInstance,
} from "@raceiq/scene-3d/wireframe/CarBody";
import type { Model } from "./library";

export type Projection = "top" | "side" | "front" | "orbit";
export type CameraState = {
  zoom: number;
  target: T.Vector3;
  azimuth: number;
  elevation: number;
};
export const homeCamera = (): CameraState => ({
  zoom: 1,
  target: new T.Vector3(),
  azimuth: 0.8,
  elevation: 0.5,
});
export type Pane = {
  element: HTMLElement;
  projection: Projection;
  camera: CameraState;
};
export type Display = {
  grid: boolean;
  drivetrain: boolean;
  wireframe: boolean;
  opacity: number;
};
export interface AlignmentScene {
  frame(pane: Pane, model: Model): { cam: T.Camera; metres: number };
  bounds(): T.Box3 | undefined;
  draw(model: Model, panes: Pane[], display: Display): void;
  dispose(): void;
}
export function alignmentScene(
  canvas: HTMLCanvasElement,
  initial: Model,
  ready: (ok: boolean) => void,
): AlignmentScene {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setClearColor(0x0c1012);
  const scene = new T.Scene();
  const light = new T.DirectionalLight(0xffffff, 3);
  light.position.set(3, 7, 4);
  scene.add(light, new T.HemisphereLight(0xffffff, 0x899499, 2));
  const grid = new T.GridHelper(40, 160, 0x39737a, 0x263035);
  scene.add(grid);
  const tireGeometry = new T.CylinderGeometry(1, 1, 1, 32, 1, true);
  tireGeometry.rotateX(Math.PI / 2);
  const tireMaterial = new T.MeshBasicMaterial({
    color: 0xff5353,
    wireframe: true,
    transparent: true,
    depthTest: false,
  });
  const wheels = Array.from({ length: 4 }, () => {
    const guide = new T.Mesh(tireGeometry, tireMaterial);
    guide.renderOrder = 10;
    scene.add(guide);
    return guide;
  });
  const axles = new T.LineSegments(
    new T.BufferGeometry(),
    new T.LineBasicMaterial({ color: 0x22d3ee, depthTest: false }),
  );
  const points = new T.Float32BufferAttribute(new Float32Array(18), 3);
  axles.geometry.setAttribute("position", points);
  axles.frustumCulled = false;
  axles.renderOrder = 2;
  scene.add(axles);
  let disposed = false,
    body: CarBodyInstance | undefined;
  const materials = new Set<T.MeshStandardMaterial>();
  void createCarBody(initial, "solid", initial.glbOffsetX ?? 0, true).then(
    (result) => {
      if (disposed) {
        result.dispose();
        return;
      }
      body = result;
      result.root.traverse((obj) => {
        if (obj instanceof T.Mesh)
          for (const mat of Array.isArray(obj.material)
            ? obj.material
            : [obj.material])
            materials.add(mat);
      });
      scene.add(result.root);
      ready(true);
    },
    () => {
      if (!disposed) ready(false);
    },
  );
  const ortho = new T.OrthographicCamera(),
    orbit = new T.PerspectiveCamera(38, 1, 0.01, 200);
  let width = 0,
    height = 0;
  function frame(p: Pane, model: Model) {
    const rect = p.element.getBoundingClientRect(),
      aspect = rect.width / rect.height;
    const span =
      Math.max(
        2.4,
        model.halfFrontTrack * 2 + (model.frontTireWidth ?? 0.3) + 1,
        model.halfRearTrack * 2 + (model.rearTireWidth ?? 0.3) + 1,
        (p.projection === "front"
          ? 2.8
          : Math.max(model.bodyLength, model.halfWheelbase * 2) + 1.4) / aspect,
      ) / p.camera.zoom;
    const cam = p.projection === "orbit" ? orbit : ortho;
    if (cam === orbit) {
      orbit.aspect = aspect;
      const { azimuth: a, elevation: e } = p.camera;
      cam.position
        .set(Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e))
        .multiplyScalar(span / (2 * Math.tan(T.MathUtils.degToRad(19))));
    } else {
      ortho.left = (-span * aspect) / 2;
      ortho.right = -ortho.left;
      ortho.top = span / 2;
      ortho.bottom = -ortho.top;
      cam.position.set(
        p.projection === "front" ? 15 : 0,
        p.projection === "top" ? 15 : 0,
        p.projection === "side" ? 15 : 0,
      );
    }
    cam.up.set(
      0,
      p.projection === "top" ? 0 : 1,
      p.projection === "top" ? -1 : 0,
    );
    cam.position.add(p.camera.target);
    cam.lookAt(p.camera.target);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    return { cam, metres: span / rect.height };
  }
  return {
    frame,
    bounds: () => body && new T.Box3().setFromObject(body.root),
    draw(model: Model, panes: Pane[], display: Display) {
      if (!canvas.clientWidth || !canvas.clientHeight) return;
      if (width !== canvas.clientWidth || height !== canvas.clientHeight) {
        width = canvas.clientWidth;
        height = canvas.clientHeight;
        renderer.setSize(width, height, false);
      }
      const bounds = canvas.getBoundingClientRect();
      body?.setFit(model.bodyFit);
      for (const m of materials) {
        m.transparent = display.opacity < 100;
        m.opacity = display.opacity / 100;
        m.wireframe = display.wireframe;
        m.depthWrite = !m.transparent;
      }
      grid.position.y = -model.tireRadius;
      grid.visible = display.grid;
      axles.visible = display.drivetrain;
      wheels.forEach((w, i) => {
        const x = (i < 2 ? 1 : -1) * model.halfWheelbase,
          z =
            (i % 2 ? 1 : -1) *
            (i < 2 ? model.halfFrontTrack : model.halfRearTrack);
        const radius = (i < 2 ? model.frontTireRadius : model.rearTireRadius) ?? model.tireRadius;
        const width = (i < 2 ? model.frontTireWidth : model.rearTireWidth) ?? 0.3;
        w.position.set(x, 0, z);
        w.scale.set(radius, radius, width);
        w.visible = display.drivetrain;
        points.setXYZ(i, x, 0, z);
      });
      points.setXYZ(4, model.halfWheelbase, 0, 0);
      points.setXYZ(5, -model.halfWheelbase, 0, 0);
      points.needsUpdate = true;
      renderer.setScissorTest(false);
      renderer.clear();
      renderer.setScissorTest(true);
      for (const p of panes) {
        const r = p.element.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const x = r.left - bounds.left,
          y = bounds.bottom - r.bottom;
        renderer.setViewport(x, y, r.width, r.height);
        renderer.setScissor(x, y, r.width, r.height);
        renderer.render(scene, frame(p, model).cam);
      }
    },
    dispose() {
      disposed = true;
      body?.dispose();
      tireGeometry.dispose();
      tireMaterial.dispose();
      axles.geometry.dispose();
      axles.material.dispose();
      grid.dispose();
      renderer.dispose();
    },
  };
}
