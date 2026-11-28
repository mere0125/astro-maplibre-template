type CabinetParcel = {
  bbl: string;
  address: string;
  veg_pct: number;
  image: string;
  history_label: string;
};

type Three = typeof import("three");
type ParcelPlane = import("three").Mesh<import("three").PlaneGeometry, import("three").MeshBasicMaterial>;

function initializeCabinet(root: HTMLElement) {
  if (root.dataset.cabinetInitialized) return;
  root.dataset.cabinetInitialized = "true";
  const source = root.querySelector<HTMLScriptElement>("[data-cabinet-data]");
  const select = root.querySelector<HTMLSelectElement>("[data-cabinet-select]");
  const stage = root.querySelector<HTMLElement>("[data-cabinet-stage]");
  const host = root.querySelector<HTMLElement>("[data-cabinet-canvas]");
  const flatImage = root.querySelector<HTMLImageElement>("[data-cabinet-flat-image]");
  const note = root.querySelector<HTMLElement>("[data-cabinet-stage-note]");
  const viewControls = root.querySelector<HTMLElement>("[data-cabinet-view-controls]");
  const selectedScale = root.querySelector<HTMLElement>("[data-cabinet-selected-scale]");
  if (!source || !select || !stage || !host || !flatImage || !note || !viewControls || !selectedScale) return;
  let parcels: CabinetParcel[];
  try { parcels = JSON.parse(source.textContent ?? "[]") as CabinetParcel[]; } catch { return; }
  if (!parcels.length) return;

  let selected = 0;
  let selectInScene: ((index: number) => void) | undefined;
  const text = (selector: string, value: string) => {
    const element = root.querySelector<HTMLElement>(selector);
    if (element) element.textContent = value;
  };
  const choose = (index: number) => {
    const parcel = parcels[index];
    if (!parcel) return;
    selected = index;
    select.value = parcel.bbl;
    flatImage.src = parcel.image;
    flatImage.alt = `2022 aerial image clipped to the current boundary of ${parcel.address}`;
    text("[data-cabinet-address]", parcel.address);
    text("[data-cabinet-history]", parcel.history_label);
    text("[data-cabinet-id]", `BBL ${parcel.bbl}`);
    text("[data-cabinet-value]", `${parcel.veg_pct.toFixed(1)}%`);
    const evidence = root.querySelector<HTMLAnchorElement>("[data-cabinet-evidence]");
    if (evidence?.dataset.cabinetEvidenceBase) evidence.href = `${evidence.dataset.cabinetEvidenceBase}?parcel=${encodeURIComponent(parcel.bbl)}`;
    root.querySelectorAll<HTMLButtonElement>("[data-cabinet-parcel]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.cabinetParcel === parcel.bbl));
    });
    selectInScene?.(index);
  };
  select.addEventListener("change", () => choose(parcels.findIndex((parcel) => parcel.bbl === select.value)));
  root.querySelectorAll<HTMLButtonElement>("[data-cabinet-parcel]").forEach((button) => {
    button.addEventListener("click", () => choose(parcels.findIndex((parcel) => parcel.bbl === button.dataset.cabinetParcel)));
  });
  choose(0);
  const onExternalSelection = (event: Event) => {
    const bbl = (event as CustomEvent<{ bbl?: string }>).detail?.bbl;
    const index = parcels.findIndex((parcel) => parcel.bbl === bbl);
    if (index >= 0) choose(index);
  };
  window.addEventListener("atlas:parcel-select", onExternalSelection);

  let cleanupScene: (() => void) | undefined;
  let starting = false;
  let destroyed = false;
  const launch = async () => {
    // On narrow screens, the same image and native parcel chooser provide a
    // lighter flat view. No WebGL download is needed to read any measurement.
    if (starting || destroyed || window.innerWidth <= 700) return;
    starting = true;
    let THREE: Three;
    try { THREE = await import("three"); } catch { return; }
    if (destroyed) return;
    let renderer: import("three").WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: "low-power" });
    } catch { return; }
    if (destroyed) { renderer.dispose(); return; }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0xf3f2e9, 0);
    renderer.domElement.setAttribute("aria-hidden", "true");
    host.append(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-24, 24, 15, -15, .1, 150);
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const planes: ParcelPlane[] = [];
    const textures: import("three").Texture[] = [];
    const geometry = new THREE.PlaneGeometry(8, 8);
    const loader = new THREE.TextureLoader();
    let frame = 0;
    let yaw = 0;
    let elevation = .94;
    let viewMode: "tilted" | "flat" | "selected" = "tilted";
    let visible = true;
    let disposed = false;
    let contextLost = false;
    let loadedImages = 0;
    const draw = () => {
      frame = 0;
      if (!disposed && visible && !document.hidden) renderer.render(scene, camera);
    };
    const requestDraw = () => { if (!frame && !disposed) frame = requestAnimationFrame(draw); };
    const frameHalfWidth = (aspect: number) => {
      if (viewMode === "selected") return Math.max(4.6, 4.6 * aspect);
      const extentX = Math.max(...planes.map((plane) => Math.abs(plane.position.x) + 4));
      const extentZ = Math.max(...planes.map((plane) => Math.abs(plane.position.z) + 4));
      const sine = Math.abs(Math.sin(yaw));
      const cosine = Math.abs(Math.cos(yaw));
      const horizontal = extentX * cosine + extentZ * sine;
      const vertical = Math.sin(elevation) * (extentX * sine + extentZ * cosine);
      return Math.max(horizontal, vertical * aspect) * 1.12;
    };
    const positionCamera = () => {
      if (viewMode === "selected") {
        const plane = planes[selected];
        if (!plane) return;
        camera.position.set(plane.position.x, 48, plane.position.z);
        camera.up.set(0, 0, -1);
        camera.lookAt(plane.position.x, 0, plane.position.z);
        requestDraw();
        return;
      }
      const radius = 48;
      camera.position.set(radius * Math.sin(yaw) * Math.cos(elevation), radius * Math.sin(elevation), radius * Math.cos(yaw) * Math.cos(elevation));
      camera.up.set(0, elevation > 1.5 ? 0 : 1, elevation > 1.5 ? -1 : 0);
      camera.lookAt(0, 0, 0);
      const aspect = Math.max(1, stage.clientWidth) / Math.max(1, stage.clientHeight);
      const span = frameHalfWidth(aspect);
      camera.left = -span;
      camera.right = span;
      camera.top = span / aspect;
      camera.bottom = -span / aspect;
      camera.updateProjectionMatrix();
      requestDraw();
    };
    // The bracket marks a common300-foot image square, not a parcel boundary.
    const bracketPoints: number[] = [];
    for (const [x, z] of [[-4, -4], [-4, 4], [4, -4], [4, 4]]) {
      bracketPoints.push(x, .09, z, x - Math.sign(x) * .75, .09, z);
      bracketPoints.push(x, .09, z, x, .09, z - Math.sign(z) * .75);
    }
    const bracketGeometry = new THREE.BufferGeometry();
    bracketGeometry.setAttribute("position", new THREE.Float32BufferAttribute(bracketPoints, 3));
    const bracketMaterial = new THREE.LineBasicMaterial({ color: 0x607451, transparent: true, opacity: .8 });
    const bracket = new THREE.LineSegments(bracketGeometry, bracketMaterial);
    scene.add(bracket);
    const highlight = (index: number) => {
      const plane = planes[index];
      if (!plane) return;
      bracket.position.set(plane.position.x, 0, plane.position.z);
      if (viewMode === "selected") {
        planes.forEach((item, parcelIndex) => { item.visible = parcelIndex === selected; });
        resize();
        positionCamera();
      }
      requestDraw();
    };
    selectInScene = highlight;
    // Every texture is the existing unaltered RGB cutout on the same source
    // extent. Plane dimensions and orientation are identical for all parcels.
    parcels.forEach((parcel, index) => {
      const material = new THREE.MeshBasicMaterial({ transparent: true, alphaTest: .1, side: THREE.DoubleSide, toneMapped: false, depthWrite: false });
      const plane = new THREE.Mesh(geometry, material);
      plane.rotation.x = -Math.PI / 2;
      const row = Math.floor(index / 5);
      const column = index % 5;
      const rowCount = Math.min(5, parcels.length - row * 5);
      plane.position.set((column - (rowCount - 1) / 2) * 8.8, .03, (row - 1) * 8.8);
      plane.userData.parcelIndex = index;
      planes.push(plane);
      scene.add(plane);
      loader.load(parcel.image, (texture) => {
        if (disposed) { texture.dispose(); return; }
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), 4);
        textures.push(texture);
        material.map = texture;
        material.needsUpdate = true;
        loadedImages += 1;
        resize();
        requestDraw();
      }, undefined, () => { /* The permanent flat collection remains available. */ });
    });
    const resize = () => {
      const width = Math.max(1, stage.clientWidth);
      const height = Math.max(1, stage.clientHeight);
      const aspect = width / height;
      // In the close view, frame the entire 8-unit (=300-foot) image square.
      // The orthographic projection keeps north up and provides an exact bar.
      const halfWidth = frameHalfWidth(aspect);
      camera.left = -halfWidth;
      camera.right = halfWidth;
      camera.top = halfWidth / aspect;
      camera.bottom = -halfWidth / aspect;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
      const showCollection = window.innerWidth > 700 && !contextLost && loadedImages === parcels.length;
      root.classList.toggle("is-ready", showCollection);
      viewControls.hidden = !showCollection;
      selectedScale.hidden = !showCollection || viewMode !== "selected";
      selectedScale.style.setProperty("--cabinet-scale-width", `${(8 / 6) / (camera.right - camera.left) * width}px`);
      note.textContent = showCollection
        ? viewMode === "selected"
          ? "2022 image in its 300-foot source square. Grid north is at the top."
          : "Choose a cutout to read its record. Drag sideways to turn the collection."
        : "Choose a parcel below to look more closely.";
      requestDraw();
    }
    highlight(selected);
    positionCamera();
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(stage);
    const viewObserver = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; if (visible) requestDraw(); });
    viewObserver.observe(stage);
    resize();

    const hit = (event: PointerEvent) => {
      const bounds = renderer.domElement.getBoundingClientRect();
      pointer.set((event.clientX - bounds.left) / bounds.width * 2 - 1, -((event.clientY - bounds.top) / bounds.height) * 2 + 1);
      raycaster.setFromCamera(pointer, camera);
      return raycaster.intersectObjects(planes.filter((plane) => plane.visible), false)[0]?.object.userData.parcelIndex as number | undefined;
    };
    let down: { x: number; y: number; yaw: number; elevation: number; pointer: number } | undefined;
    const onDown = (event: PointerEvent) => {
      if (event.pointerType === "touch" || event.button !== 0) return;
      down = { x: event.clientX, y: event.clientY, yaw, elevation, pointer: event.pointerId };
      renderer.domElement.setPointerCapture(event.pointerId);
    };
    const onMove = (event: PointerEvent) => {
      if (down) {
        if (viewMode === "selected") return;
        if (viewMode === "flat") {
          viewMode = "tilted";
          viewButtons.forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.cabinetView === "tilted")));
        }
        yaw = Math.max(-.32, Math.min(.32, down.yaw + (event.clientX - down.x) * .0025));
        elevation = Math.max(.65, Math.min(Math.PI / 2, down.elevation + (event.clientY - down.y) * .002));
        positionCamera();
        return;
      }
      const index = hit(event);
      renderer.domElement.style.cursor = index === undefined ? "grab" : "pointer";
      renderer.domElement.title = index === undefined ? "" : parcels[index].address + " - " + parcels[index].veg_pct.toFixed(1) + "%";
    };
    const onUp = (event: PointerEvent) => {
      if (!down) return;
      const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y);
      if (renderer.domElement.hasPointerCapture(down.pointer)) renderer.domElement.releasePointerCapture(down.pointer);
      down = undefined;
      if (moved < 6) { const index = hit(event); if (index !== undefined) choose(index); }
    };
    const onLeave = () => { if (!down) highlight(selected); };
    const onCancel = () => { down = undefined; highlight(selected); };
    const viewButtons = [...viewControls.querySelectorAll<HTMLButtonElement>("[data-cabinet-view]")];
    const onView = (event: Event) => {
      const button = event.currentTarget as HTMLButtonElement;
      viewMode = button.dataset.cabinetView as "tilted" | "flat" | "selected";
      const flat = viewMode === "flat";
      elevation = flat ? Math.PI / 2 : .94;
      yaw = 0;
      planes.forEach((plane, index) => { plane.visible = viewMode !== "selected" || index === selected; });
      resize();
      highlight(selected);
      // A top-down camera needs a stable north-up vector at the pole.
      positionCamera();
      if (flat) { camera.up.set(0, 0, -1); camera.lookAt(0, 0, 0); requestDraw(); }
      viewButtons.forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
    };
    const onVisibility = () => { if (!document.hidden) requestDraw(); };
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointermove", onMove);
    renderer.domElement.addEventListener("pointerup", onUp);
    renderer.domElement.addEventListener("pointerleave", onLeave);
    renderer.domElement.addEventListener("pointercancel", onCancel);
    viewButtons.forEach((button) => button.addEventListener("click", onView));
    document.addEventListener("visibilitychange", onVisibility);
    const fallback = () => {
      root.classList.remove("is-ready");
      viewControls.hidden = true;
      selectedScale.hidden = true;
      note.textContent = "Choose a parcel below to look more closely.";
    };
    const onContextLost = (event: Event) => { event.preventDefault(); contextLost = true; fallback(); };
    renderer.domElement.addEventListener("webglcontextlost", onContextLost);
    cleanupScene = () => {
      disposed = true;
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      viewObserver.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      renderer.domElement.removeEventListener("pointerdown", onDown);
      renderer.domElement.removeEventListener("pointermove", onMove);
      renderer.domElement.removeEventListener("pointerup", onUp);
      renderer.domElement.removeEventListener("pointerleave", onLeave);
      renderer.domElement.removeEventListener("pointercancel", onCancel);
      renderer.domElement.removeEventListener("webglcontextlost", onContextLost);
      viewButtons.forEach((button) => button.removeEventListener("click", onView));
      textures.forEach((texture) => texture.dispose());
      planes.forEach((plane) => plane.material.dispose());
      geometry.dispose();
      bracketGeometry.dispose();
      bracketMaterial.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      selectInScene = undefined;
      fallback();
    };
  };
  const wideViewport = window.matchMedia("(min-width: 701px)");
  let nearViewport = false;
  const observer = new IntersectionObserver(([entry]) => {
    nearViewport = entry.isIntersecting;
    if (nearViewport) void launch();
  }, { rootMargin: "200px" });
  observer.observe(root);
  const onViewportChange = () => {
    // A mobile-first visit can grow into a desktop window without a reload.
    // Keep the import lazy: crossing the breakpoint alone does not load Three
    // while this section is still far away from the reader.
    if (wideViewport.matches && nearViewport) void launch();
  };
  wideViewport.addEventListener("change", onViewportChange);
  const cleanup = () => {
    destroyed = true;
    observer.disconnect();
    wideViewport.removeEventListener("change", onViewportChange);
    window.removeEventListener("atlas:parcel-select", onExternalSelection);
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("pageshow", onPageShow);
    cleanupScene?.();
  };
  const onPageHide = (event: PageTransitionEvent) => {
    // Preserve this on-demand scene when the browser freezes the page for
    // Back/Forward navigation; destroy it only when the document is discarded.
    if (!event.persisted) cleanup();
  };
  const onPageShow = (event: PageTransitionEvent) => {
    if (!event.persisted) return;
    if (nearViewport) void launch();
    selectInScene?.(selected);
  };
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
  document.addEventListener("astro:before-swap", cleanup, { once: true });
}

document.querySelectorAll<HTMLElement>("[data-parcel-cabinet]").forEach(initializeCabinet);
