import * as THREE from "three";
import { createCarBody, type CarBodyInstance } from "@raceiq/scene-3d/wireframe/CarBody";
import { classifyMesh } from "@raceiq/scene-3d/wireframe/classify-mesh";
import { threeColor } from "@raceiq/scene-3d/wireframe-utils";
import { loadCarModelConfigs } from "@raceiq/client-platform/models/car-models";
import { resolveCarModel } from "@raceiq/client-platform/models/resolve-car-model";
import type { GameId } from "@raceiq/shared/games/ids";
import { clearObjects } from "./scene-objects";
import type { samplePath } from "./coach-path";

const WHEEL_COLOR = 0x17181a;

interface CarLook {
  color: string;
  opacity: number;
}

/** An arrow in the direction of travel. Stands in until the car's model is loaded, or for good when it cannot be. */
function createArrow({ color, opacity }: CarLook): THREE.Group {
  const outline = new THREE.Shape();
  outline.moveTo(2.6, 0);
  outline.lineTo(-1.9, 1.15);
  outline.lineTo(-1.1, 0);
  outline.lineTo(-1.9, -1.15);
  const paint = threeColor(color);
  const arrow = new THREE.Mesh(
    new THREE.ExtrudeGeometry(outline, { depth: 0.7, bevelEnabled: false }),
    new THREE.MeshLambertMaterial({ color: paint, emissive: paint, emissiveIntensity: 0.35, transparent: opacity < 1, opacity }),
  );
  arrow.rotation.x = -Math.PI / 2;
  arrow.position.y = 0.3;
  return new THREE.Group().add(arrow);
}

async function loadBody(gameId: GameId, carId: string | undefined, look: CarLook): Promise<CarBodyInstance> {
  await loadCarModelConfigs();
  const model = resolveCarModel(gameId, carId);
  const body = await createCarBody(model, "solid", model.glbOffsetX ?? 0, false, { preserveNativeWheels: true });
  body.setTint(() => threeColor(look.color));
  body.root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const wheel = classifyMesh(object.name, "solid", false, model.solidHiddenMeshes) === "remove";
    for (const material of [object.material].flat()) {
      material.transparent = look.opacity < 1;
      material.opacity = look.opacity;
      if (!(material instanceof THREE.MeshStandardMaterial)) continue;
      // Without reflections around it, polished paint would turn black.
      material.metalness = 0.25;
      material.roughness = wheel ? 0.7 : 0.4;
      if (wheel) material.color.set(WHEEL_COLOR);
    }
  });
  const bounds = new THREE.Box3().setFromObject(body.root);
  if (bounds.isEmpty()) {
    body.dispose();
    throw new Error("Car model has no visible parts");
  }
  body.root.position.y -= bounds.min.y;
  return body;
}

/** One car of the scene; the front of `root` points to +X. */
export class CoachingCar {
  readonly root = new THREE.Group();
  private readonly arrow: THREE.Group;
  private readonly look: CarLook;
  private body: CarBodyInstance | undefined;
  private disposed = false;

  constructor(look: CarLook) {
    this.look = look;
    this.arrow = createArrow(look);
    this.root.add(this.arrow);
    this.root.visible = false;
  }

  async load(gameId: GameId, carId: string | undefined): Promise<void> {
    try {
      const body = await loadBody(gameId, carId, this.look);
      if (this.disposed) return body.dispose();
      this.body?.dispose();
      this.body = body;
      this.root.add(body.root);
      this.arrow.visible = false;
    } catch (error) {
      console.warn("[Coaching 3D] Car model unavailable", error);
    }
  }

  place({ x, y, z, dirX, dirZ, slope }: ReturnType<typeof samplePath>, scale: number): void {
    this.root.visible = true;
    this.root.position.set(x, y, z);
    this.root.rotation.set(0, Math.atan2(-dirZ, dirX), Math.atan(slope), "YZX");
    this.root.scale.setScalar(scale);
  }

  dispose(): void {
    this.disposed = true;
    this.body?.dispose();
    clearObjects(this.arrow);
    this.root.removeFromParent();
  }
}
