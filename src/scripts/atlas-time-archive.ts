type ArchiveYear = "1996" | "2018" | "2022";
type ArchiveMode = "layers" | "single";
type ArchiveParcel = {
  bbl: string; address: string; condition_1996: string; condition_2018: string;
  veg_pct: number; images: Record<ArchiveYear,string>;
};
type ThreeArchive = typeof import("three");

function initializeTimeArchive(root: HTMLElement) {
  if (root.dataset.archiveInitialized) return;
  root.dataset.archiveInitialized = "true";
  const data = root.querySelector<HTMLScriptElement>("[data-archive-data]");
  const stage = root.querySelector<HTMLElement>("[data-archive-stage]");
  const host = root.querySelector<HTMLElement>("[data-archive-canvas]");
  const image = root.querySelector<HTMLImageElement>("[data-archive-image]");
  const select = root.querySelector<HTMLSelectElement>("[data-archive-select]");
  const guide = root.querySelector<HTMLElement>("[data-archive-guide]");
  const resetButton = root.querySelector<HTMLButtonElement>("[data-archive-reset]");
  if (!data || !stage || !host || !image || !select || !guide || !resetButton) return;
  const parsed = JSON.parse(data.textContent || "{}") as {parcels:ArchiveParcel[];initial:string};
  const parcels = parsed.parcels;
  if (!parcels?.length) return;
  const years: ArchiveYear[] = ["1996","2018","2022"];
  let parcel = parcels.find(p=>p.bbl===parsed.initial) || parcels[0];
  let year: ArchiveYear = "2022";
  let mode: ArchiveMode = "layers";
  let destroyed = false;
  let available = false;
  let starting = false;
  let loadIntoScene: (()=>Promise<void>) | undefined;
  let revealLayers: (()=>void) | undefined;
  let resetScene: (()=>void) | undefined;
  let disposeScene: (()=>void) | undefined;
  const modeButtons = [...root.querySelectorAll<HTMLButtonElement>("[data-archive-mode]")];
  const yearButtons = [...root.querySelectorAll<HTMLButtonElement>("[data-archive-year]")];
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const text = (selector:string,value:string) => {
    const target = root.querySelector<HTMLElement>(selector);
    if (target) target.textContent = value;
  };
  const setGuide = () => {
    guide.textContent = mode === "layers" && available
      ? "Drag to turn the three years. Choose a year to look closely."
      : mode === "single"
        ? year + " aerial image - north at the top."
        : "Three photographs of the same ground. Choose a year to look closely.";
  };
  const updateUI = () => {
    root.dataset.mode = mode;
    select.value = parcel.bbl;
    text("[data-archive-address]",parcel.address);
    image.src = parcel.images[year];
    image.alt = year + " aerial photograph of " + parcel.address + ", with the current parcel outlined.";
    modeButtons.forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.archiveMode===mode)));
    yearButtons.forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.archiveYear===year)));
    text('[data-archive-condition="1996"]',parcel.condition_1996);
    text('[data-archive-condition="2018"]',parcel.condition_2018);
    text('[data-archive-condition="2022"]',parcel.veg_pct.toFixed(1)+"% above NDVI 0.20");
    const evidence = root.querySelector<HTMLAnchorElement>("[data-archive-evidence]");
    if (evidence?.dataset.archiveEvidenceBase) evidence.href=evidence.dataset.archiveEvidenceBase+"?parcel="+encodeURIComponent(parcel.bbl);
    resetButton.hidden = !(mode==="layers" && available);
    setGuide();
  };
  const setMode = (next:ArchiveMode) => {
    mode = next;
    updateUI();
    if (next==="layers" && available) revealLayers?.();
  };
  const chooseParcel = (bbl:string,openLayers=false) => {
    const next = parcels.find(p=>p.bbl===bbl);
    if (!next) return;
    parcel=next;
    if(openLayers) {mode="layers";year="2022";}
    updateUI();
    if (loadIntoScene) void loadIntoScene();
  };
  modeButtons.forEach(button=>button.addEventListener("click",()=>setMode(button.dataset.archiveMode as ArchiveMode)));
  yearButtons.forEach(button=>button.addEventListener("click",()=>{
    year=button.dataset.archiveYear as ArchiveYear;
    setMode("single");
  }));
  select.addEventListener("change",()=>chooseParcel(select.value));
  resetButton.addEventListener("click",()=>resetScene?.());
  const onExternal = (event:Event) => {
    const bbl=(event as CustomEvent<{bbl?:string}>).detail?.bbl;
    if (bbl) chooseParcel(bbl,true);
  };
  window.addEventListener("atlas:parcel-select",onExternal);
  updateUI();

  const launch = async () => {
    if (starting || destroyed) return;
    starting=true;
    let THREE: ThreeArchive;
    try { THREE=await import("three"); } catch {
      modeButtons.find(b=>b.dataset.archiveMode==="layers")!.disabled=true;
      setMode("single");
      guide.textContent="The dated single images remain available.";
      return;
    }
    if (destroyed) return;
    let renderer: import("three").WebGLRenderer;
    try {
      renderer=new THREE.WebGLRenderer({alpha:true,antialias:true,preserveDrawingBuffer:true,powerPreference:"low-power"});
    } catch {
      modeButtons.find(b=>b.dataset.archiveMode==="layers")!.disabled=true;
      setMode("single");
      return;
    }
    if (destroyed) {renderer.dispose();return;}
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1,innerWidth<700?1.3:1.6));
    renderer.outputColorSpace=THREE.SRGBColorSpace;
    renderer.setClearColor(0xe9edde,0);
    renderer.domElement.setAttribute("aria-hidden","true");
    host.append(renderer.domElement);
    const scene=new THREE.Scene();
    const camera=new THREE.PerspectiveCamera(39,1,.1,300);
    scene.add(new THREE.AmbientLight(0xf5f8ef,2));
    const lamp=new THREE.DirectionalLight(0xfffcf4,2);
    lamp.position.set(-12,24,18);
    scene.add(lamp);
    const photoGeometry=new THREE.PlaneGeometry(12,12);
    const backingGeometry=new THREE.BoxGeometry(12.22,12.22,.075);
    const edgeGeometry=new THREE.EdgesGeometry(backingGeometry);
    const raycaster=new THREE.Raycaster();
    const pointer=new THREE.Vector2();
    const labels=years.map(y=>root.querySelector<HTMLElement>('[data-archive-plane-label="'+y+'"]')!);
    const cards=years.map((y,index)=>{
      const group=new THREE.Group();
      group.rotation.x=-Math.PI/2;
      const backMaterial=new THREE.MeshStandardMaterial({color:0xe5eadb,roughness:1,metalness:0});
      const backing=new THREE.Mesh(backingGeometry,backMaterial);
      backing.position.z=-.055;
      group.add(backing);
      const material=new THREE.MeshBasicMaterial({color:0xffffff,side:THREE.FrontSide,toneMapped:false});
      const photo=new THREE.Mesh(photoGeometry,material);
      photo.position.z=.025;
      photo.userData.year=y;
      group.add(photo);
      const edgeMaterial=new THREE.LineBasicMaterial({color:index===2?0x6f8562:0xacb9a0,transparent:true,opacity:.8});
      const edge=new THREE.LineSegments(edgeGeometry,edgeMaterial);
      edge.position.z=-.055;
      group.add(edge);
      scene.add(group);
      return {year:y,group,photo,material,backMaterial,edgeMaterial};
    });
    let disposed=false;
    let contextLost=false;
    let epoch=0;
    let textures: import("three").Texture[]=[];
    let yaw=.32;
    let elevation=.69;
    let lastWidth=0;
    let lastHeight=0;
    let animation=0;
    let finishAnimation: (()=>void)|undefined;
    const targetPositions=() => innerWidth<700
      ? [new THREE.Vector3(-1.2,-8,3.2),new THREE.Vector3(0,0,0),new THREE.Vector3(1.2,8,-3.2)]
      : [new THREE.Vector3(-10.5,-3.4,4.5),new THREE.Vector3(0,0,0),new THREE.Vector3(10.5,3.4,-4.5)];
    const fitCamera=() => {
      const width=Math.max(1,stage.clientWidth),height=Math.max(1,stage.clientHeight);
      const aspect=width/height;
      const direction=new THREE.Vector3(Math.sin(yaw)*Math.cos(elevation),Math.sin(elevation),Math.cos(yaw)*Math.cos(elevation));
      const right=new THREE.Vector3(Math.cos(yaw),0,-Math.sin(yaw));
      const up=new THREE.Vector3().crossVectors(direction,right).normalize();
      const tan=Math.tan(THREE.MathUtils.degToRad(camera.fov/2));
      let distance=15;
      scene.updateMatrixWorld(true);
      for(const card of cards) {
        for(const x of [-6.3,6.3]) for(const y of [-6.3,6.3]) {
          const point=card.group.localToWorld(new THREE.Vector3(x,y,.05));
          const depth=point.dot(direction);
          distance=Math.max(distance,depth+Math.abs(point.dot(up))/(tan*.85),depth+Math.abs(point.dot(right))/(tan*aspect*.85));
        }
      }
      camera.aspect=aspect;
      camera.position.copy(direction.multiplyScalar(distance));
      camera.up.set(0,1,0);
      camera.lookAt(0,0,0);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
    };
    const renderNow=() => {
      if(disposed || contextLost || document.hidden) return;
      fitCamera();
      renderer.render(scene,camera);
      const width=stage.clientWidth,height=stage.clientHeight;
      cards.forEach((card,index)=>{
        const point=card.group.localToWorld(new THREE.Vector3(-4.95,4.95,.12)).project(camera);
        labels[index].style.left=((point.x*.5+.5)*width)+"px";
        labels[index].style.top=((-point.y*.5+.5)*height)+"px";
      });
    };
    const stopMotion=() => {
      cancelAnimationFrame(animation);animation=0;
      finishAnimation?.();finishAnimation=undefined;
    };
    const placeCards=(animate:boolean) => {
      stopMotion();
      const targets=targetPositions();
      const starts=cards.map(card=>card.group.position.clone());
      const finish=()=>cards.forEach((card,index)=>card.group.position.copy(targets[index]));
      if(!animate || reducedMotion.matches || document.hidden) {finish();renderNow();return;}
      const begin=performance.now();
      finishAnimation=finish;
      const tick=(now:number)=>{
        if(disposed) return;
        const t=Math.min(1,(now-begin)/620);
        const easing=1-Math.pow(1-t,3);
        cards.forEach((card,index)=>card.group.position.lerpVectors(starts[index],targets[index],easing));
        renderNow();
        if(t<1 && !document.hidden) animation=requestAnimationFrame(tick);
        else {finish();finishAnimation=undefined;animation=0;renderNow();}
      };
      tick(begin);
    };
    const resize=()=>{
      const width=Math.max(1,stage.clientWidth),height=Math.max(1,stage.clientHeight);
      if(width!==lastWidth || height!==lastHeight) {lastWidth=width;lastHeight=height;renderer.setSize(width,height,false);}
      placeCards(false);
    };
    const loader=new THREE.TextureLoader();
    const loadTexture=(src:string)=>new Promise<import("three").Texture>((resolve,reject)=>{
      loader.load(src,async texture=>{
        try {
          const native=texture.image as HTMLImageElement;
          if(typeof native.decode==="function") await native.decode();
          texture.colorSpace=THREE.SRGBColorSpace;
          texture.anisotropy=Math.min(renderer.capabilities.getMaxAnisotropy(),4);
          texture.needsUpdate=true;
          resolve(texture);
        } catch(error) {texture.dispose();reject(error);}
      },undefined,reject);
    });
    loadIntoScene=async()=>{
      const token=++epoch;
      available=false;
      root.classList.remove("is-webgl");
      resetButton.hidden=true;
      const selectedParcel=parcel;
      guide.textContent="Opening three dated photographs…";
      try {
        const results=await Promise.allSettled(years.map(y=>loadTexture(selectedParcel.images[y])));
        if(results.some(result=>result.status==="rejected")) {
          results.forEach(result=>{if(result.status==="fulfilled") result.value.dispose();});
          throw new Error("A dated image could not load");
        }
        const incoming=results.map(result=>(result as PromiseFulfilledResult<import("three").Texture>).value);
        if(disposed || token!==epoch) {incoming.forEach(t=>t.dispose());return;}
        const previous=textures;textures=incoming;
        cards.forEach((card,index)=>{card.material.map=incoming[index];card.material.needsUpdate=true;});
        previous.forEach(t=>t.dispose());
        available=true;
        modeButtons.find(b=>b.dataset.archiveMode==="layers")!.disabled=false;
        root.classList.add("is-webgl");
        updateUI();
        resize();
        renderNow();
      } catch {
        if(token!==epoch || disposed) return;
        available=false;
        modeButtons.find(b=>b.dataset.archiveMode==="layers")!.disabled=true;
        root.classList.remove("is-webgl");
        mode="single";updateUI();
        guide.textContent="The dated single images remain available.";
      }
    };
    revealLayers=()=>{
      if(!available) return;
      cards.forEach((card,index)=>{
        card.group.position.multiplyScalar(.7);
        card.edgeMaterial.color.set(index===years.indexOf(year)?0x6f8562:0xacb9a0);
      });
      placeCards(true);
    };
    resetScene=()=>{yaw=.32;elevation=.69;placeCards(true);};
    placeCards(false);
    resize();
    const observer=new ResizeObserver(resize);
    observer.observe(stage);
    const showObserver=new IntersectionObserver(([entry])=>{if(entry.isIntersecting) renderNow();});
    showObserver.observe(stage);
    let down: {x:number;y:number;yaw:number;elevation:number;pointer:number;touch:boolean}|undefined;
    const onDown=(event:PointerEvent)=>{
      if(mode!=="layers" || !available || event.button!==0) return;
      stopMotion();
      down={x:event.clientX,y:event.clientY,yaw,elevation,pointer:event.pointerId,touch:event.pointerType==="touch"};
      renderer.domElement.setPointerCapture(event.pointerId);
    };
    const onMove=(event:PointerEvent)=>{
      if(!down) return;
      const dx=event.clientX-down.x,dy=event.clientY-down.y;
      if(down.touch && Math.abs(dx)<Math.abs(dy)*1.15) return;
      yaw=Math.max(-.7,Math.min(.95,down.yaw+dx*.0033));
      if(!down.touch) elevation=Math.max(.32,Math.min(1.15,down.elevation+dy*.0027));
      renderNow();
    };
    const onUp=(event:PointerEvent)=>{
      if(!down) return;
      const delta=Math.hypot(event.clientX-down.x,event.clientY-down.y);
      if(renderer.domElement.hasPointerCapture(down.pointer)) renderer.domElement.releasePointerCapture(down.pointer);
      down=undefined;
      if(delta>=7) return;
      const rect=renderer.domElement.getBoundingClientRect();
      pointer.set((event.clientX-rect.left)/rect.width*2-1,-((event.clientY-rect.top)/rect.height)*2+1);
      raycaster.setFromCamera(pointer,camera);
      const hit=raycaster.intersectObjects(cards.map(c=>c.photo),false)[0];
      if(hit) {year=hit.object.userData.year as ArchiveYear;setMode("single");}
    };
    const onCancel=()=>{down=undefined;};
    const onVisibility=()=>{if(document.hidden) stopMotion();else renderNow();};
    const onRestored=(event:PageTransitionEvent)=>{if(event.persisted) renderNow();};
    const onLost=(event:Event)=>{
      event.preventDefault();contextLost=true;stopMotion();
      available=false;root.classList.remove("is-webgl");
      modeButtons.find(b=>b.dataset.archiveMode==="layers")!.disabled=true;
      setMode("single");
      guide.textContent="The dated single images remain available.";
    };
    renderer.domElement.addEventListener("pointerdown",onDown);
    renderer.domElement.addEventListener("pointermove",onMove);
    renderer.domElement.addEventListener("pointerup",onUp);
    renderer.domElement.addEventListener("pointercancel",onCancel);
    renderer.domElement.addEventListener("webglcontextlost",onLost);
    document.addEventListener("visibilitychange",onVisibility);
    window.addEventListener("pageshow",onRestored);
    disposeScene=()=>{
      disposed=true;epoch++;stopMotion();observer.disconnect();showObserver.disconnect();
      renderer.domElement.removeEventListener("pointerdown",onDown);
      renderer.domElement.removeEventListener("pointermove",onMove);
      renderer.domElement.removeEventListener("pointerup",onUp);
      renderer.domElement.removeEventListener("pointercancel",onCancel);
      renderer.domElement.removeEventListener("webglcontextlost",onLost);
      document.removeEventListener("visibilitychange",onVisibility);
      window.removeEventListener("pageshow",onRestored);
      textures.forEach(t=>t.dispose());
      cards.forEach(c=>{c.material.dispose();c.backMaterial.dispose();c.edgeMaterial.dispose();});
      photoGeometry.dispose();backingGeometry.dispose();edgeGeometry.dispose();
      renderer.dispose();renderer.domElement.remove();
    };
    await loadIntoScene();
  };
  const nearObserver=new IntersectionObserver(([entry])=>{
    if(entry.isIntersecting) {nearObserver.disconnect();void launch();}
  },{rootMargin:"250px"});
  nearObserver.observe(root);
  const cleanup=()=>{
    if(destroyed) return;
    destroyed=true;nearObserver.disconnect();
    window.removeEventListener("atlas:parcel-select",onExternal);
    disposeScene?.();
  };
  window.addEventListener("pagehide",event=>{if(!event.persisted) cleanup();});
  document.addEventListener("astro:before-swap",cleanup,{once:true});
}
document.querySelectorAll<HTMLElement>("[data-time-archive]").forEach(initializeTimeArchive);
