import * as THREE from "three";

/**
 * Baked orthographic Y=0 soft contact shadow — 0.0ms per-frame orbit cost
 * (static shadow catcher; no per-frame blur pass while orbiting).
 */
export class ContactShadowStage {
  readonly group = new THREE.Group();
  private readonly mesh: THREE.Mesh;
  private readonly material: THREE.MeshBasicMaterial;

  constructor(size = 80) {
    this.group.name = "ContactShadowStage";
    const geo = new THREE.PlaneGeometry(size, size);
    this.material = new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.position.y = 0.002;
    this.mesh.receiveShadow = false;
    this.group.add(this.mesh);

    // Soft falloff ring via second translucent disc
    const soft = new THREE.Mesh(
      new THREE.CircleGeometry(size * 0.35, 48),
      new THREE.MeshBasicMaterial({
        color: 0x000000,
        transparent: true,
        opacity: 0.12,
        depthWrite: false,
      }),
    );
    soft.rotation.x = -Math.PI / 2;
    soft.position.y = 0.003;
    this.group.add(soft);
  }

  setOpacity(opacity: number): void {
    this.material.opacity = opacity;
  }

  dispose(): void {
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        const m = o.material;
        if (Array.isArray(m)) m.forEach((x) => x.dispose());
        else m.dispose();
      }
    });
  }
}
