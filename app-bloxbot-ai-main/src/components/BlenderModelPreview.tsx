import { useEffect, useRef, useState } from "react";
import {
  ACESFilmicToneMapping,
  AmbientLight,
  Box3,
  Color,
  DirectionalLight,
  GridHelper,
  Mesh,
  PerspectiveCamera,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

function disposeModel(root: { traverse(callback: (object: unknown) => void): void }) {
  root.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    object.geometry.dispose();
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      for (const value of Object.values(material)) {
        if (value && typeof value === "object" && "isTexture" in value && value.isTexture) {
          if ("dispose" in value && typeof value.dispose === "function") value.dispose();
        }
      }
      material.dispose();
    }
  });
}

export function BlenderModelPreview({ bytes, name }: { bytes: Uint8Array; name: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: "low-power" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "WebGL is unavailable.");
      return;
    }

    let disposed = false;
    let animationFrame = 0;
    let root: import("three").Object3D | null = null;
    const scene = new Scene();
    scene.background = new Color("#171b22");
    const camera = new PerspectiveCamera(38, 1, 0.01, 1000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 1.2;
    controls.maxDistance = 24;
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    scene.add(new AmbientLight(0xffffff, 1.4));

    const keyLight = new DirectionalLight(0xfff1dc, 3.2);
    keyLight.position.set(4, 7, 5);
    scene.add(keyLight);
    const fillLight = new DirectionalLight(0xc5ddff, 1.6);
    fillLight.position.set(-5, 3, -4);
    scene.add(fillLight);

    const grid = new GridHelper(10, 20, 0x657184, 0x3c4655);
    grid.material.transparent = true;
    grid.material.opacity = 0.45;
    scene.add(grid);

    const resize = () => {
      const { width, height } = container.getBoundingClientRect();
      if (width <= 0 || height <= 0) return;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resize);
    resizeObserver?.observe(container);
    window.addEventListener("resize", resize);
    resize();

    const draw = () => {
      if (disposed) return;
      animationFrame = window.requestAnimationFrame(draw);
      controls.update();
      renderer.render(scene, camera);
    };
    draw();

    const arrayBuffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(arrayBuffer).set(bytes);
    new GLTFLoader()
      .parseAsync(arrayBuffer, "")
      .then((gltf) => {
        if (disposed) {
          disposeModel(gltf.scene);
          return;
        }
        root = gltf.scene;
        const bounds = new Box3().setFromObject(root);
        const size = bounds.getSize(new Vector3());
        const center = bounds.getCenter(new Vector3());
        const largestDimension = Math.max(size.x, size.y, size.z);
        if (!Number.isFinite(largestDimension) || largestDimension <= 0) {
          throw new Error("The GLB contains no visible geometry.");
        }

        const scale = 2.5 / largestDimension;
        root.scale.setScalar(scale);
        root.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
        scene.add(root);
        grid.position.y = 0;
        const target = new Vector3(0, (size.y * scale) / 2, 0);
        controls.target.copy(target);
        camera.position.set(3.2, 2.5, 4.2).add(target);
        camera.lookAt(target);
        controls.update();
        setError(null);
      })
      .catch((cause: unknown) => {
        if (!disposed) {
          setError(cause instanceof Error ? cause.message : "The GLB could not be rendered.");
        }
      });

    return () => {
      disposed = true;
      window.cancelAnimationFrame(animationFrame);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", resize);
      controls.dispose();
      if (root) disposeModel(root);
      renderer.dispose();
    };
  }, [bytes]);

  return (
    <div>
      <div
        ref={containerRef}
        className="mt-2 h-72 overflow-hidden rounded border bg-[#171b22]"
        role="img"
        aria-label={`Interactive 3D preview of ${name}`}
      >
        <canvas ref={canvasRef} className="block h-full w-full" />
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        Drag to orbit · scroll to zoom · right-drag to pan
      </p>
      {error ? (
        <p role="alert" className="mt-2 text-xs text-destructive">
          3D preview failed: {error}
        </p>
      ) : null}
    </div>
  );
}
