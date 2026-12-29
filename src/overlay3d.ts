// Diecoat en 3D: rociado de partículas por cabeza y capa de recubrimiento.
import * as THREE from "three";
import type { ForgeResult, Snapshot } from "./core/forgeSolver";
import { coatedRanges, SPRAY_HALF, type HeadFrame } from "./core/timeline";
import { castingTarget, surfaceAt } from "./overlay2d";

const N_PART = 140;

export class Diecoat3D {
  group = new THREE.Group();
  private sprays: { pts: THREE.Points; cone: THREE.Mesh }[] = [];
  private coat: THREE.Mesh | null = null;
  private coatKey = "";
  private coatSrc: Snapshot | null = null;
  activeSprays = 0;
  coatVisible = false;

  constructor(scene: THREE.Scene) {
    scene.add(this.group);
    for (let h = 0; h < 2; h++) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(N_PART * 3), 3));
      const pts = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xfacc15, size: 12, sizeAttenuation: true, transparent: true, opacity: 0.95, depthWrite: false }));
      pts.frustumCulled = false;
      const cg = new THREE.ConeGeometry(1, 1, 24, 1, true);
      cg.translate(0, -0.5, 0);
      const cone = new THREE.Mesh(cg, new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false }));
      pts.visible = cone.visible = false;
      this.group.add(pts, cone);
      this.sprays.push({ pts, cone });
    }
  }

  update(res: ForgeResult, snap: Snapshot, show: boolean, light: boolean, cut: number, phase: number, nozzles: { hf: HeadFrame; ang: number; z: number; r: number }[]) {
    this.group.visible = show;
    this.activeSprays = 0;
    const color = light ? 0xca8a04 : 0xfacc15;
    for (let h = 0; h < 2; h++) {
      const sp = this.sprays[h];
      const nz = nozzles.find((q) => q.hf.head === h && q.hf.diecoat);
      sp.pts.visible = sp.cone.visible = !!nz && show;
      if (!nz || !show) continue;
      this.activeSprays++;
      (sp.pts.material as THREE.PointsMaterial).color.setHex(color);
      (sp.cone.material as THREE.MeshBasicMaterial).color.setHex(color);
      // El rocío va hacia la cara exterior del casting, nunca hacia el mandril.
      const aim = castingTarget(snap, nz.z);
      const tz = aim ? aim.z : nz.z;
      const target = aim ? Math.min(aim.r, nz.r - 6) : nz.r - 30;
      const len = Math.max(6, Math.hypot(nz.r - target, tz - nz.z));
      const dzAim = tz - nz.z;
      const ca = Math.cos(nz.ang), sa = Math.sin(nz.ang);
      sp.cone.position.set(nz.r * ca, nz.r * sa, nz.z);
      sp.cone.scale.set(SPRAY_HALF * 2.2, len, SPRAY_HALF * 2.2);
      // El cono apunta hacia -Y local; girarlo para que vaya hacia el eje.
      const tilt = Math.atan2(dzAim, Math.max(1e-6, nz.r - target));
      sp.cone.rotation.set(0, 0, nz.ang - Math.PI / 2);
      if (Math.abs(tilt) > 1e-6) {
        // inclinar el cono en Z hacia el casting
        sp.cone.rotation.set(0, 0, 0);
        const dir = new THREE.Vector3(Math.cos(nz.ang) * (target - nz.r), Math.sin(nz.ang) * (target - nz.r), dzAim).normalize();
        sp.cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir);
      }
      const arr = sp.pts.geometry.getAttribute("position") as THREE.BufferAttribute;
      for (let i = 0; i < N_PART; i++) {
        const u = ((i * 0.6180339887) + phase * 1.7) % 1;
        const a = i * 2.39996;
        const rad = SPRAY_HALF * 2.2 * u * (((i * 0.7548776662) % 1));
        const r = nz.r + (target - nz.r) * u;
        const tang = Math.cos(a) * rad;
        arr.setXYZ(i, r * ca - tang * sa, r * sa + tang * ca, nz.z + dzAim * u + Math.sin(a) * rad);
      }
      arr.needsUpdate = true;
    }
    const ranges = show ? coatedRanges(res.coating, snap.time) : [];
    const key = ranges.map((q) => q.join("-")).join(",") + "|" + cut + "|" + light + "|" + snap.length.toFixed(1) + "|" + snap.frame;
    if (key === this.coatKey && (this.coatSrc === snap || !ranges.length)) { this.coatVisible = !!this.coat && show; return; }
    this.coatKey = key; this.coatSrc = snap;
    if (this.coat) { this.group.remove(this.coat); this.coat.geometry.dispose(); (this.coat.material as THREE.Material).dispose(); this.coat = null; }
    this.coatVisible = false;
    if (!ranges.length) return;
    const theta = (cut * Math.PI) / 180;
    const segs = cut === 360 ? 72 : cut === 270 ? 54 : 36;
    const pos: number[] = [], idx: number[] = [];
    for (const [a, b] of ranges) {
      const prof: { z: number; r: number }[] = [];
      const flush = () => {
        if (prof.length >= 2) {
          const base = pos.length / 3, m = prof.length;
          for (let k = 0; k <= segs; k++) {
            const ang = Math.PI / 2 - theta / 2 + (theta * k) / segs;
            for (const p of prof) pos.push((p.r + 1.2) * Math.cos(ang), (p.r + 1.2) * Math.sin(ang), p.z);
          }
          for (let k = 0; k < segs; k++) for (let j = 0; j < m - 1; j++) {
            const i0 = base + k * m + j, i1 = i0 + m;
            idx.push(i0, i1, i0 + 1, i0 + 1, i1, i1 + 1);
          }
        }
        prof.length = 0;
      };
      for (let z = a; z <= b + 1e-6; z += 2) {
        const r = surfaceAt(res, snap, z);
        if (r == null) flush(); else prof.push({ z, r });
      }
      flush();
    }
    if (!idx.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    this.coat = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
    this.group.add(this.coat);
    this.coatVisible = true;
  }
}
