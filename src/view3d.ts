// Vista 3D (Three.js): rin revolucionado con colores por vértice, mandril y rodillo(s).
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { ForgeResult, Snapshot } from "./core/forgeSolver";
import type { P2 } from "./core/geom";
import { type HeatScale, nodeColor } from "./colormap";
import { Diecoat3D } from "./overlay3d";
import { clampRoller, type Envelope } from "./overlay2d";
import { headColor, type HeadFrame } from "./core/timeline";

/** Cabeza 1 a la derecha y Cabeza 2 a la izquierda vistas desde la cámara. */
function headAngle(k: number, dual: boolean) {
  if (!dual) return -Math.PI / 2;
  const cam = Math.atan2(-1, 0.75);
  return cam + (k === 0 ? 1 : -1) * (Math.PI / 2) - (k === 0 ? 0.35 : -0.35);
}

export interface View3DState {
  result: ForgeResult;
  snap: Snapshot;
  scale: HeatScale;
  heads: 1 | 2;
  light: boolean;
  cut: 360 | 270 | 180;
  spin: number; // ángulo de giro del husillo (rad)
  showCoat?: boolean;
  phase?: number;
}

export class View3D {
  ok = false;
  error = "";
  renderer: THREE.WebGLRenderer | null = null;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls | null = null;
  private rim: THREE.Mesh | null = null;
  private mandrel: THREE.Mesh | null = null;
  private rollers: THREE.Group[] = [];
  private rimKey = "";
  private mandrelKey = "";
  private rimSource: Snapshot | null = null;
  private mandrelSource: P2[] | null = null;
  private tail: THREE.Group | null = null;
  private tailKey = "";
  private fitted = false;
  container: HTMLElement;
  fallback: HTMLElement;
  state: View3DState | null = null;
  diecoat: Diecoat3D | null = null;
  drawnHeads: { head: number; tool: string; nose: number; dia: number; diecoat: boolean; x: number; y: number; z: number }[] = [];

  constructor(container: HTMLElement, fallback: HTMLElement) {
    this.container = container;
    this.fallback = fallback;
    this.camera = new THREE.PerspectiveCamera(38, 1, 1, 20000);
    this.camera.up.set(0, 0, 1);
    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: false });
      this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      container.appendChild(this.renderer.domElement);
      this.renderer.domElement.style.touchAction = "none";
      this.renderer.domElement.style.display = "block";
      this.controls = new OrbitControls(this.camera, this.renderer.domElement);
      this.controls.enableDamping = true;
      this.controls.dampingFactor = 0.12;
      this.scene.add(new THREE.AmbientLight(0xffffff, 0.75));
      const d1 = new THREE.DirectionalLight(0xffffff, 1.4); d1.position.set(300, -500, 600); this.scene.add(d1);
      const d2 = new THREE.DirectionalLight(0xffffff, 0.6); d2.position.set(-400, 300, -200); this.scene.add(d2);
      this.diecoat = new Diecoat3D(this.scene);
      this.ok = true;
      fallback.hidden = true;
    } catch (e) {
      this.ok = false;
      this.error = e instanceof Error ? e.message : String(e);
      fallback.hidden = false;
      fallback.textContent = "Vista 3D no disponible en este navegador (WebGL). La vista 2D sigue funcionando.";
    }
  }

  resize() {
    if (!this.renderer) return;
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (w < 2 || h < 2) return;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = w + "px";
    this.renderer.domElement.style.height = h + "px";
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  setState(s: View3DState) {
    this.state = s;
    if (!this.ok) return;
    this.scene.background = new THREE.Color(s.light ? 0xf8fafc : 0x0b1220);
    this.buildMandrel(s);
    this.buildRim(s);
    this.buildRollers(s);
    this.buildTailstock(s);
    if (!this.fitted) this.fit();
    this.render();
  }

  fit() {
    const s = this.state; if (!s) return;
    let rMax = 100, zMin = Infinity, zMax = -Infinity;
    const acc = (z: number, r: number) => { rMax = Math.max(rMax, r); zMin = Math.min(zMin, z); zMax = Math.max(zMax, z); };
    for (const p of s.result.mandrel) acc(p.z, p.r);
    for (const p of s.result.preformOuter0) acc(p.z, p.r);
    if (s.result.dxfContour) for (const p of s.result.dxfContour.outer) acc(p.z, p.r);
    const sn = s.snap;
    for (let i = 0; i < sn.z.length; i++) acc(sn.z[i], sn.rm[i] + sn.t[i]);
    if (sn.roller) acc(sn.roller.z, sn.roller.r + sn.nose);
    let rollerOut = 0;
    for (const q of s.result.snapshots) for (const hf of q.heads) if (hf.roller && hf.active) rollerOut = Math.max(rollerOut, hf.roller.r + hf.dia - 2 * hf.nose);
    if (rollerOut > rMax) rMax = rMax + (rollerOut - rMax) * 0.6;
    const ts = s.result.tailstock;
    if (ts && ts.active) { acc(ts.z, ts.diameter / 2); acc(ts.z + ts.thickness * 1.9, ts.diameter / 2); }
    if (!Number.isFinite(zMin)) { zMin = 0; zMax = 200; }
    const cz = (zMin + zMax) / 2;
    const span = Math.max(rMax * 2, zMax - zMin);
    const dist = span * 1.75;
    this.camera.position.set(dist * 0.75, -dist * 1.0, cz + dist * 0.45);
    this.controls?.target.set(0, 0, cz);
    this.controls?.update();
    this.fitted = true;
  }

  private buildMandrel(s: View3DState) {
    const m = s.result.mandrel;
    const key = m.length + ":" + m[0].z + ":" + m[m.length - 1].z + ":" + s.light;
    const prev = this.mandrelSource;
    const same = prev === m || (!!prev && prev.length === m.length && m.every((p, i) => p.z === prev[i].z && p.r === prev[i].r));
    if (key === this.mandrelKey && this.mandrel && same) return;
    this.mandrelKey = key;
    this.mandrelSource = m;
    if (this.mandrel) { this.scene.remove(this.mandrel); this.mandrel.geometry.dispose(); }
    const pts: THREE.Vector2[] = [];
    pts.push(new THREE.Vector2(0.01, m[0].z - 20));
    pts.push(new THREE.Vector2(m[0].r, m[0].z - 20));
    for (const p of m) pts.push(new THREE.Vector2(Math.max(0.01, p.r - 0.15), p.z));
    pts.push(new THREE.Vector2(0.01, m[m.length - 1].z));
    const geo = new THREE.LatheGeometry(pts, 96);
    geo.rotateX(Math.PI / 2); // Lathe gira sobre Y; lo pasamos a Z
    const mat = new THREE.MeshStandardMaterial({ color: s.light ? 0x9ca3af : 0x64748b, metalness: 0.75, roughness: 0.35, side: THREE.DoubleSide });
    this.mandrel = new THREE.Mesh(geo, mat);
    this.scene.add(this.mandrel);
  }

  private buildTailstock(s: View3DState) {
    const ts = s.result.tailstock;
    const key = [ts?.active, ts?.z, ts?.diameter, ts?.thickness, s.cut, s.light].join("|");
    if (key === this.tailKey) return;
    this.tailKey = key;
    if (this.tail) {
      this.scene.remove(this.tail);
      this.tail.traverse((o) => { const m = o as THREE.Mesh; if (m.geometry) m.geometry.dispose(); });
      this.tail = null;
    }
    if (!ts || !ts.active) return;
    const g = new THREE.Group();
    const R = ts.diameter / 2;
    const theta = (s.cut * Math.PI) / 180;
    const segs = s.cut === 360 ? 96 : s.cut === 270 ? 72 : 48;
    // LatheGeometry: phi empieza en +Z local; tras rotateX(90°) el ángulo queda igual que en el rin (hueco hacia -Y)
    const phiStart = Math.PI / 2 - theta / 2;
    const mat = new THREE.MeshStandardMaterial({ color: s.light ? 0x60a5fa : 0x3b82f6, metalness: 0.85, roughness: 0.28, side: THREE.DoubleSide });
    const matShaft = new THREE.MeshStandardMaterial({ color: s.light ? 0x93c5fd : 0x1d4ed8, metalness: 0.8, roughness: 0.35, side: THREE.DoubleSide });
    const plate = new THREE.CylinderGeometry(R, R, ts.thickness, segs, 1, false, phiStart, theta);
    plate.rotateX(Math.PI / 2);
    const pm = new THREE.Mesh(plate, mat);
    pm.position.z = ts.z + ts.thickness / 2;
    g.add(pm);
    const shaftLen = ts.thickness * 0.9;
    const rs = Math.max(8, R * 0.22);
    const shaft = new THREE.CylinderGeometry(rs, rs, shaftLen, segs, 1, false, phiStart, theta);
    shaft.rotateX(Math.PI / 2);
    const sm = new THREE.Mesh(shaft, matShaft);
    sm.position.z = ts.z + ts.thickness + shaftLen / 2;
    g.add(sm);
    if (s.cut !== 360) {
      // tapas del corte para que el plato se vea sólido
      const capMat = new THREE.MeshStandardMaterial({ color: s.light ? 0x3b82f6 : 0x2563eb, metalness: 0.6, roughness: 0.4, side: THREE.DoubleSide });
      for (const k of [0, 1]) {
        const a = Math.PI / 2 - theta / 2 + theta * k;
        const ca = Math.cos(a), sa = Math.sin(a);
        const mk = (rad: number, za: number, zb: number) => {
          const pos = [0, 0, za, rad * ca, rad * sa, za, rad * ca, rad * sa, zb, 0, 0, zb];
          const geo = new THREE.BufferGeometry();
          geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
          geo.setIndex([0, 1, 2, 0, 2, 3]);
          geo.computeVertexNormals();
          return new THREE.Mesh(geo, capMat);
        };
        g.add(mk(R, ts.z, ts.z + ts.thickness));
        g.add(mk(rs, ts.z + ts.thickness, ts.z + ts.thickness + shaftLen));
      }
    }
    this.tail = g;
    this.scene.add(g);
  }

  private buildRim(s: View3DState) {
    const snap = s.snap;
    const n = snap.z.length;
    const segs = s.cut === 360 ? 120 : s.cut === 270 ? 90 : 60;
    const theta = (s.cut * Math.PI) / 180;
    const key = [snap.frame, s.scale.mode, s.cut, n, snap.length.toFixed(2)].join("|");
    const prev = this.rimSource;
    let same = prev === snap;
    if (!same && prev && prev.z.length === n) {
      same = true;
      for (let i = 0; i < n; i++) {
        if (prev.z[i] !== snap.z[i] || prev.rm[i] !== snap.rm[i] || prev.t[i] !== snap.t[i]) { same = false; break; }
      }
    }
    if (key === this.rimKey && this.rim && same) return;
    this.rimKey = key;
    this.rimSource = snap;
    if (this.rim) { this.scene.remove(this.rim); this.rim.geometry.dispose(); }

    // perfil cerrado de la pared: interior (ida) + exterior (vuelta)
    const prof: { z: number; r: number; i: number }[] = [];
    for (let i = 0; i < n; i++) prof.push({ z: snap.z[i], r: snap.rm[i], i });
    for (let i = n - 1; i >= 0; i--) prof.push({ z: snap.z[i], r: snap.rm[i] + snap.t[i], i });
    const m = prof.length;
    const pos: number[] = [], col: number[] = [], idx: number[] = [];
    for (let k = 0; k <= segs; k++) {
      const a = Math.PI / 2 - theta / 2 + (theta * k) / segs; // deja abierta la parte hacia la cámara (-Y)
      const ca = Math.cos(a), sa = Math.sin(a);
      for (let j = 0; j < m; j++) {
        const p = prof[j];
        pos.push(p.r * ca, p.r * sa, p.z);
        const c = nodeColor(snap, s.scale, p.i);
        col.push(c[0], c[1], c[2]);
      }
    }
    for (let k = 0; k < segs; k++) {
      for (let j = 0; j < m; j++) {
        const j2 = (j + 1) % m;
        const a = k * m + j, b = k * m + j2, c = (k + 1) * m + j, d = (k + 1) * m + j2;
        idx.push(a, c, b, b, c, d);
      }
    }
    // tapas del corte
    if (s.cut !== 360) {
      for (const k of [0, segs]) {
        const base = pos.length / 3;
        const a = (theta * k) / segs;
        const ca = Math.cos(a), sa = Math.sin(a);
        for (let i = 0; i < n; i++) {
          pos.push(snap.rm[i] * ca, snap.rm[i] * sa, snap.z[i]);
          pos.push((snap.rm[i] + snap.t[i]) * ca, (snap.rm[i] + snap.t[i]) * sa, snap.z[i]);
          const c = nodeColor(snap, s.scale, i);
          col.push(c[0] * 0.8, c[1] * 0.8, c[2] * 0.8, c[0] * 0.8, c[1] * 0.8, c[2] * 0.8);
        }
        for (let i = 0; i < n - 1; i++) {
          const p0 = base + 2 * i, p1 = p0 + 1, p2 = p0 + 2, p3 = p0 + 3;
          idx.push(p0, p2, p1, p1, p2, p3);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.25, roughness: 0.55, side: THREE.DoubleSide });
    this.rim = new THREE.Mesh(geo, mat);
    this.scene.add(this.rim);
  }

  private buildRollers(s: View3DState) {
    const count = s.result.dual ? 2 : 1;
    while (this.rollers.length > count) { const g = this.rollers.pop()!; this.scene.remove(g); }
    while (this.rollers.length < count) {
      const g = new THREE.Group();
      // Rodillo de conformado: disco con nariz redondeada, eje paralelo al husillo (Z).
      const body = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 64), new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.75, roughness: 0.3, transparent: true }));
      body.rotation.x = Math.PI / 2;
      body.name = "body";
      const nose = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.7, roughness: 0.25, transparent: true }));
      nose.name = "nose";
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 32), new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.7, roughness: 0.4 }));
      hub.rotation.x = Math.PI / 2;
      hub.name = "hub";
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xf43f5e }));
      spoke.name = "mark";
      g.add(body, nose, hub, spoke);
      this.scene.add(g);
      this.rollers.push(g);
    }
    const snap = s.snap;
    const showCoat = s.showCoat !== false;
    const env = this.envelope(s.result);
    const nozzles: { hf: HeadFrame; ang: number; z: number; r: number }[] = [];
    this.drawnHeads = [];
    this.rollers.forEach((g, k) => {
      const hf = snap.heads[k];
      if (!hf || !hf.roller) { g.visible = false; return; }
      g.visible = true;
      const { p } = clampRoller(hf.roller, env);
      const R = hf.nose;
      const Rout = Math.max(R * 1.5, hf.dia / 2);
      const ring = Rout - R;
      const rAxis = p.r + ring;
      const ang = headAngle(k, s.result.dual);
      g.position.set(rAxis * Math.cos(ang), rAxis * Math.sin(ang), p.z);
      const w = Math.max(4, R * 1.6);
      const col = s.result.dual ? headColor(k, s.light) : "#cbd5e1";
      const op = showCoat && hf.diecoat ? 0.25 : 1;
      const body = g.getObjectByName("body") as THREE.Mesh;
      body.scale.set(Math.max(1, ring), w, Math.max(1, ring));
      const bm = body.material as THREE.MeshStandardMaterial;
      bm.color.set(col); bm.opacity = op;
      const nose = g.getObjectByName("nose") as THREE.Mesh;
      const key = R + ":" + ring;
      if (nose.userData.key !== key) {
        nose.geometry.dispose();
        nose.geometry = new THREE.TorusGeometry(Math.max(0.5, ring), R, 16, 72);
        nose.userData.key = key;
      }
      const nm = nose.material as THREE.MeshStandardMaterial;
      nm.color.set(hf.active ? "#f43f5e" : col); nm.opacity = op;
      const hub = g.getObjectByName("hub") as THREE.Mesh;
      const hr = Math.max(R * 0.8, Rout * 0.18);
      hub.scale.set(hr, w * 2.2, hr);
      const mark = g.getObjectByName("mark") as THREE.Mesh;
      mark.scale.set(ring * 0.7, Math.max(2, R * 0.4), w * 1.08);
      mark.position.set(ring * 0.5, 0, 0);
      g.rotation.z = s.spin * 2.5 + k;
      nozzles.push({ hf, ang, z: p.z, r: p.r });
      this.drawnHeads.push({ head: k, tool: hf.tool, nose: R, dia: hf.dia, diecoat: showCoat && hf.diecoat, x: g.position.x, y: g.position.y, z: g.position.z });
    });
    this.diecoat?.update(s.result, snap, showCoat, s.light, s.cut, s.phase || 0, nozzles);
  }

  private envCache: { res: ForgeResult; env: Envelope } | null = null;
  private envelope(res: ForgeResult): Envelope {
    if (this.envCache?.res === res) return this.envCache.env;
    let z0 = Infinity, z1 = -Infinity, r1 = 0;
    const acc = (z: number, r: number) => { z0 = Math.min(z0, z); z1 = Math.max(z1, z); r1 = Math.max(r1, r); };
    for (const p of res.mandrel) acc(p.z, p.r);
    for (const p of res.preformOuter0) acc(p.z, p.r);
    for (const p of res.paths) if (!p.spray) for (const q of p.pts) acc(q.z, q.r);
    const env = { z0: z0 - 40, z1: z1 + 60, r1: r1 + 60 };
    this.envCache = { res, env };
    return env;
  }

  geometryInfo() {
    const info = (obj: THREE.Object3D | null) => {
      if (!obj) return null;
      let maxR = 0, minR = Infinity, z0 = Infinity, z1 = -Infinity;
      obj.traverse((o) => {
        const mesh = o as THREE.Mesh;
        const pos = mesh.geometry?.getAttribute("position");
        if (!pos) return;
        for (let i = 0; i < pos.count; i++) {
          const r = Math.hypot(pos.getX(i), pos.getY(i));
          const z = pos.getZ(i) + (o === obj ? 0 : o.position.z);
          maxR = Math.max(maxR, r); minR = Math.min(minR, r);
          z0 = Math.min(z0, z); z1 = Math.max(z1, z);
        }
      });
      return { maxDiameter: 2 * maxR, minDiameter: 2 * minR, z0, z1 };
    };
    return { ok: this.ok, mandrel: info(this.mandrel), rim: info(this.rim), tailstock: info(this.tail) };
  }

  render() {
    if (!this.renderer || !this.ok) return;
    this.controls?.update();
    try { this.renderer.render(this.scene, this.camera); } catch (e) { this.ok = false; this.fallback.hidden = false; }
  }

  toBlob(): Promise<Blob> {
    return new Promise((resolve, reject) => {
      if (!this.renderer) return reject(new Error("3D no disponible"));
      this.render();
      this.renderer.domElement.toBlob((b) => (b ? resolve(b) : reject(new Error("No se pudo generar PNG 3D"))), "image/png");
    });
  }
}
