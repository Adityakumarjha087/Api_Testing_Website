"use client";

// Decorative 3D scene rendered on the login screen.

import { useEffect, useRef } from "react";
import { useTheme } from "./ThemeToggle";

export type SceneMode = "idle" | "busy" | "pass" | "fail";

const DARK_COLORS: Record<SceneMode, number> = {
  idle: 0xa78bfa,
  busy: 0x22d3ee,
  pass: 0x10b981,
  fail: 0xff6b81,
};
// On a white page additive glow disappears, so the light theme uses deeper greens and normal blending.
const LIGHT_COLORS: Record<SceneMode, number> = {
  idle: 0x16a34a,
  busy: 0x0d9488,
  pass: 0x22c55e,
  fail: 0xdc2626,
};
const SPEED: Record<SceneMode, number> = { idle: 0.2, busy: 1.5, pass: 0.4, fail: 0.08 };

/**
 * Full-screen WebGL backdrop: a wireframe core with orbiting "request packets".
 * It speeds up and changes colour with the state of the current test run.
 */
export default function Scene3D({ mode, centered = false }: { mode: SceneMode; centered?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const modeRef = useRef<SceneMode>(mode);
  const light = useTheme() === "light";

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let disposed = false;
    let cleanup = () => {};

    import("three")
      .then((THREE) => {
        if (disposed) return;

        let renderer: InstanceType<typeof THREE.WebGLRenderer>;
        try {
          renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
        } catch {
          return; // no WebGL – the CSS backdrop still looks fine
        }
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

        const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 100);
        camera.position.z = 9;

        const COLORS = light ? LIGHT_COLORS : DARK_COLORS;
        const tint = new THREE.Color(COLORS[modeRef.current]);
        const target = new THREE.Color();
        const tinted: Array<{ color: InstanceType<typeof THREE.Color> }> = [];
        const additive = {
          transparent: true,
          blending: light ? THREE.NormalBlending : THREE.AdditiveBlending,
          depthWrite: false,
        };

        const root = new THREE.Group();
        scene.add(root);

        // Core: wireframe icosahedron, faint solid centre, dotted outer shell.
        const core = new THREE.Group();
        const wireMat = new THREE.LineBasicMaterial({ color: tint, transparent: true, opacity: 0.85 });
        const wire = new THREE.LineSegments(
          new THREE.WireframeGeometry(new THREE.IcosahedronGeometry(1.45, 1)),
          wireMat,
        );
        const innerMat = new THREE.MeshBasicMaterial({ color: tint, transparent: true, opacity: 0.1 });
        const inner = new THREE.Mesh(new THREE.IcosahedronGeometry(1.0, 0), innerMat);
        const shellMat = new THREE.PointsMaterial({ color: tint, size: 0.035, opacity: 0.75, ...additive });
        const shell = new THREE.Points(new THREE.IcosahedronGeometry(2.05, 4), shellMat);
        core.add(wire, inner, shell);
        root.add(core);
        tinted.push(wireMat, innerMat, shellMat);

        // Soft glow behind the core.
        const glowCanvas = document.createElement("canvas");
        glowCanvas.width = glowCanvas.height = 128;
        const ctx = glowCanvas.getContext("2d");
        if (ctx) {
          const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
          gradient.addColorStop(0, "rgba(255,255,255,0.55)");
          gradient.addColorStop(0.35, "rgba(255,255,255,0.14)");
          gradient.addColorStop(1, "rgba(255,255,255,0)");
          ctx.fillStyle = gradient;
          ctx.fillRect(0, 0, 128, 128);
        }
        const glowTexture = new THREE.CanvasTexture(glowCanvas);
        const glowMat = new THREE.SpriteMaterial({ map: glowTexture, color: tint, opacity: 0.55, ...additive });
        const glow = new THREE.Sprite(glowMat);
        glow.scale.setScalar(8.5);
        root.add(glow);
        tinted.push(glowMat);

        // Orbit rings, each carrying a packet.
        const rings = [0, 1, 2].map((i) => {
          const radius = 2.7 + i * 0.55;
          const pivot = new THREE.Group();
          pivot.rotation.set(1.15 + i * 0.42, i * 0.8, 0);
          const ring = new THREE.Mesh(
            new THREE.TorusGeometry(radius, 0.007, 6, 200),
            new THREE.MeshBasicMaterial({
              color: light ? 0x16a34a : 0x737373,
              transparent: true,
              opacity: light ? 0.25 : 0.3,
            }),
          );
          const packetMat = new THREE.MeshBasicMaterial({ color: tint });
          const packet = new THREE.Mesh(new THREE.SphereGeometry(0.055, 14, 14), packetMat);
          tinted.push(packetMat);
          pivot.add(ring, packet);
          root.add(pivot);
          return { pivot, packet, radius, angle: i * 2.1, rate: 1.1 + i * 0.5 };
        });

        // Distant particle field.
        const STARS = 1500;
        const positions = new Float32Array(STARS * 3);
        for (let i = 0; i < STARS; i++) {
          const r = 7 + Math.random() * 16;
          const theta = Math.random() * Math.PI * 2;
          const phi = Math.acos(2 * Math.random() - 1);
          positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
          positions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta);
          positions[i * 3 + 2] = r * Math.cos(phi) - 6;
        }
        const starGeometry = new THREE.BufferGeometry();
        starGeometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
        const stars = new THREE.Points(
          starGeometry,
          new THREE.PointsMaterial({ color: light ? 0x4ade80 : 0xa3a3a3, size: 0.04, opacity: 0.55, ...additive }),
        );
        scene.add(stars);

        const resize = () => {
          const width = window.innerWidth;
          const height = window.innerHeight;
          renderer.setSize(width, height, false);
          camera.aspect = width / height;
          camera.updateProjectionMatrix();
          // Sit behind the agent column on desktop, centred on small screens.
          const wide = width >= 1024 && !centered;
          const fraction = wide ? (264 + (width - 264) * 0.25) / width : 0.5;
          const halfWidth = Math.tan((camera.fov * Math.PI) / 360) * camera.position.z * camera.aspect;
          root.position.set((fraction * 2 - 1) * halfWidth, centered ? 0 : wide ? 0.75 : 1.1, 0);
          root.scale.setScalar(width >= 1024 ? 1 : 0.72);
        };
        resize();

        const pointer = { x: 0, y: 0 };
        const onPointer = (event: PointerEvent) => {
          pointer.x = (event.clientX / window.innerWidth) * 2 - 1;
          pointer.y = (event.clientY / window.innerHeight) * 2 - 1;
        };

        let speed = SPEED[modeRef.current];
        let last = performance.now();
        let elapsed = 0;
        let frame = 0;

        const tick = (now: number) => {
          frame = requestAnimationFrame(tick);
          const dt = Math.min((now - last) / 1000, 0.05);
          last = now;
          const current = modeRef.current;

          tint.lerp(target.setHex(COLORS[current]), 1 - Math.exp(-dt * 3.5));
          for (const material of tinted) material.color.copy(tint);

          if (!reduceMotion) {
            elapsed += dt;
            speed += (SPEED[current] - speed) * (1 - Math.exp(-dt * 2.5));
            const step = dt * speed;

            wire.rotation.y += step * 0.6;
            wire.rotation.x += step * 0.25;
            inner.rotation.y -= step * 0.9;
            shell.rotation.y -= step * 0.22;
            shell.rotation.z += step * 0.08;

            const busy = current === "busy";
            const pulse = 1 + Math.sin(elapsed * (busy ? 7 : 1.6)) * (busy ? 0.055 : 0.02);
            core.scale.setScalar(pulse);
            glow.scale.setScalar(8.5 * (busy ? 1.08 : 1) * pulse);

            for (const ring of rings) {
              ring.angle += step * ring.rate * 1.6;
              ring.pivot.rotation.z += step * 0.12;
              ring.packet.position.set(Math.cos(ring.angle) * ring.radius, Math.sin(ring.angle) * ring.radius, 0);
            }

            stars.rotation.y += dt * 0.012;
            const ease = 1 - Math.exp(-dt * 3);
            root.rotation.y += (pointer.x * 0.22 - root.rotation.y) * ease;
            root.rotation.x += (pointer.y * 0.14 - root.rotation.x) * ease;
          } else {
            for (const ring of rings) {
              ring.packet.position.set(Math.cos(ring.angle) * ring.radius, Math.sin(ring.angle) * ring.radius, 0);
            }
          }

          renderer.render(scene, camera);
        };
        frame = requestAnimationFrame(tick);

        window.addEventListener("resize", resize);
        window.addEventListener("pointermove", onPointer, { passive: true });

        cleanup = () => {
          cancelAnimationFrame(frame);
          window.removeEventListener("resize", resize);
          window.removeEventListener("pointermove", onPointer);
          scene.traverse((object) => {
            const mesh = object as { geometry?: { dispose(): void }; material?: { dispose(): void } };
            mesh.geometry?.dispose();
            mesh.material?.dispose();
          });
          glowTexture.dispose();
          renderer.dispose();
        };
      })
      .catch(() => {
        // three failed to load – keep the static backdrop
      });

    return () => {
      disposed = true;
      cleanup();
    };
  }, [centered, light]);

  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 -z-10">
      <canvas ref={canvasRef} className="h-full w-full" />
      <div className="backdrop-grid absolute inset-0" />
    </div>
  );
}
