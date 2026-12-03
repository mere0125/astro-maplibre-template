type ArchiveYear = "1996" | "2018" | "2022";
type ArchiveMode = "layers" | "single" | "street";
type StreetSceneRecord = {
  ground_width_ft:number; ground_depth_ft:number; parcel_rings:number[][][][];
  buildings:{id:string;height_ft:number|null;rings:number[][][]}[]; image:string;
};
type StreetModels = {
  source:{url:string;retrieved_at:string;dataset_updated_at?:string;description?:string;limitations?:string[]};
  scenes:Record<string,StreetSceneRecord>;
};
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
  const parsed = JSON.parse(data.textContent || "{}") as {parcels:ArchiveParcel[];initial:string;streetModelsUrl?:string};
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
  let changeSceneMode: (()=>void) | undefined;
  let openStreetModel: (()=>Promise<void>) | undefined;
  let streetReady=false;
  const zoomControls=root.querySelector<HTMLElement>("[data-archive-zoom]");
  const modelKey=root.querySelector<HTMLElement>("[data-archive-model-key]");
  const modelNorth=root.querySelector<HTMLElement>("[data-archive-model-north]");
  const modelNote=root.querySelector<HTMLElement>("[data-archive-model-note]");
  const originalCaption=root.querySelector<HTMLElement>("[data-archive-caption]")?.textContent || "";
  const streetButton=root.querySelector<HTMLButtonElement>('[data-archive-mode="street"]');
  const disableThreeModes=()=>modeButtons.filter(b=>b.dataset.archiveMode!=="single").forEach(b=>b.disabled=true);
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
      : mode === "street"
        ? streetReady ? "Drag around the block. Use + and − to move closer. The outlined lot stays in its actual place." : "Opening the recorded buildings around this lot…"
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
    resetButton.hidden = !((mode==="layers" || mode==="street") && available);
    if(zoomControls) zoomControls.hidden=!(mode==="street" && available && streetReady);
    if(modelKey) modelKey.hidden=!(mode==="street" && available && streetReady);
    if(modelNorth) modelNorth.hidden=!(mode==="street" && available && streetReady);
    if(modelNote) modelNote.hidden=!(mode==="street" && available && streetReady);
    text("[data-archive-caption]",mode==="street"
      ? "The street model uses the selected lot's approximately 450-foot image context. The 2022 aerial surface and the separately dated NYC building record are different observations, not a reconstruction of one moment. Only building roof heights are extruded; vegetation height is not measured."
      : originalCaption);
    setGuide();
  };
  const setMode = (next:ArchiveMode) => {
    mode = next;
    if(next==="street") year="2022";
    updateUI();
    changeSceneMode?.();
    if (next==="layers" && available) revealLayers?.();
    if (next==="street" && available) void openStreetModel?.();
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
      disableThreeModes();
      setMode("single");
      guide.textContent="The dated single images remain available.";
      return;
    }
    if (destroyed) return;
    let renderer: import("three").WebGLRenderer;
    try {
      renderer=new THREE.WebGLRenderer({alpha:true,antialias:true,preserveDrawingBuffer:true,powerPreference:"low-power"});
    } catch {
      disableThreeModes();
      setMode("single");
      return;
    }
    if (destroyed) {renderer.dispose();return;}
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1,innerWidth<700?1.3:1.6));
    renderer.outputColorSpace=THREE.SRGBColorSpace;
    renderer.shadowMap.enabled=true;
    renderer.shadowMap.type=THREE.PCFShadowMap;
    renderer.toneMapping=THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure=1.05;
    renderer.setClearColor(0xe9edde,0);
    renderer.domElement.setAttribute("aria-hidden","true");
    host.append(renderer.domElement);
    const scene=new THREE.Scene();
    const camera=new THREE.PerspectiveCamera(39,1,.1,300);
    scene.add(new THREE.HemisphereLight(0xf5f8ef,0x859276,2.1));
    const lamp=new THREE.DirectionalLight(0xfff9e8,3.2);
    lamp.position.set(-9,18,10);
    lamp.castShadow=true;
    lamp.shadow.mapSize.set(innerWidth<700?1024:2048,innerWidth<700?1024:2048);
    Object.assign(lamp.shadow.camera,{left:-10,right:10,top:10,bottom:-10,near:.1,far:55});
    lamp.shadow.bias=-.0005;
    lamp.shadow.normalBias=.015;
    lamp.shadow.radius=4;
    scene.add(lamp);
    const fill=new THREE.DirectionalLight(0xe0eadc,1.1);fill.position.set(10,8,-12);scene.add(fill);
    const streetGroup=new THREE.Group();streetGroup.visible=false;scene.add(streetGroup);
    let streetHeight=1;
    let streetZoom=.84;
    let streetEpoch=0;
    let streetDataset:Promise<StreetModels>|undefined;
    const streetPickMeshes:import("three").Mesh<import("three").BufferGeometry,import("three").MeshStandardMaterial>[]=[];
    let selectedBuilding:typeof streetPickMeshes[number]|undefined;
    const streetResources:{dispose:()=>void}[]=[];
    const retain=<T extends {dispose:()=>void}>(resource:T):T=>{streetResources.push(resource);return resource;};
    const clearStreet=(invalidate=true)=>{
      if(invalidate) streetEpoch++;streetReady=false;root.classList.remove("is-street-ready");
      streetGroup.clear();streetPickMeshes.length=0;selectedBuilding=undefined;
      streetResources.splice(0).forEach(resource=>resource.dispose());
    };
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
      const target=new THREE.Vector3(0,mode==="street"?streetHeight*.2:0,0);
      scene.updateMatrixWorld(true);
      const points:import("three").Vector3[]=[];
      if(mode==="street") {
        for(const x of [-6.4,6.4]) for(const z of [-6.4,6.4]) for(const h of [-.45,streetHeight]) points.push(new THREE.Vector3(x,h,z).sub(target));
      } else {
        for(const card of cards) for(const x of [-6.3,6.3]) for(const y of [-6.3,6.3]) points.push(card.group.localToWorld(new THREE.Vector3(x,y,.05)));
      }
      for(const point of points) {
        const depth=point.dot(direction);
        distance=Math.max(distance,depth+Math.abs(point.dot(up))/(tan*.85),depth+Math.abs(point.dot(right))/(tan*aspect*.85));
      }
      if(mode==="street") distance*=streetZoom;
      camera.aspect=aspect;
      camera.position.copy(direction.multiplyScalar(distance).add(target));
      camera.up.set(0,1,0);
      camera.lookAt(target);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
    };
    const renderNow=() => {
      if(disposed || contextLost || document.hidden) return;
      fitCamera();
      renderer.render(scene,camera);
      const width=stage.clientWidth,height=stage.clientHeight;
      if(mode==="street" && streetReady && modelNorth) {
        const northPoint=new THREE.Vector3(-5.35,.09,-5.65).project(camera);
        modelNorth.style.left=((northPoint.x*.5+.5)*width)+"px";
        modelNorth.style.top=((-northPoint.y*.5+.5)*height)+"px";
      }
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
    changeSceneMode=()=>{
      stopMotion();
      cards.forEach(card=>card.group.visible=mode!=="street");
      streetGroup.visible=mode==="street" && streetReady;
      if(mode==="street") {yaw=.46;elevation=.76;}
      else {yaw=.32;elevation=.69;}
      renderNow();
    };
    const shapeFromRings=(rings:number[][][])=>{
      const shape=new THREE.Shape();
      rings.forEach((ring,index)=>{
        if(ring.length<3) return;
        const path=index===0?shape:new THREE.Path();
        path.moveTo(ring[0][0],ring[0][1]);
        ring.slice(1).forEach(point=>path.lineTo(point[0],point[1]));
        path.closePath();
        if(index>0) shape.holes.push(path as import("three").Path);
      });
      return shape;
    };
    const buildStreet=(record:StreetSceneRecord)=>{
      clearStreet(false);
      const slabGeometry=retain(new THREE.BoxGeometry(12.10,.34,12.10));
      const slabMaterial=retain(new THREE.MeshStandardMaterial({color:0xd7dfcb,roughness:.84,metalness:0}));
      const slab=new THREE.Mesh(slabGeometry,slabMaterial);slab.position.y=-.19;slab.castShadow=true;slab.receiveShadow=true;streetGroup.add(slab);
      const groundGeometry=retain(new THREE.PlaneGeometry(12,12));
      const groundMaterial=retain(new THREE.MeshStandardMaterial({map:textures[2],roughness:1,metalness:0,color:0xf2f3e9}));
      const ground=new THREE.Mesh(groundGeometry,groundMaterial);ground.rotation.x=-Math.PI/2;ground.position.y=.002;ground.receiveShadow=true;streetGroup.add(ground);
      const shadowGeometry=retain(new THREE.PlaneGeometry(45,45));
      const shadowMaterial=retain(new THREE.ShadowMaterial({color:0x34492d,opacity:.18}));
      const shadow=new THREE.Mesh(shadowGeometry,shadowMaterial);shadow.rotation.x=-Math.PI/2;shadow.position.y=-.37;shadow.receiveShadow=true;streetGroup.add(shadow);
      const baseEdgeGeometry=retain(new THREE.EdgesGeometry(slabGeometry));
      const baseEdgeMaterial=retain(new THREE.LineBasicMaterial({color:0x94a187,transparent:true,opacity:.5}));
      const baseEdges=new THREE.LineSegments(baseEdgeGeometry,baseEdgeMaterial);baseEdges.position.y=-.19;streetGroup.add(baseEdges);
      const northGeometry=retain(new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-5.35,.065,-4.8),new THREE.Vector3(-5.35,.065,-5.6),
        new THREE.Vector3(-5.35,.065,-5.6),new THREE.Vector3(-5.52,.065,-5.35),
        new THREE.Vector3(-5.35,.065,-5.6),new THREE.Vector3(-5.18,.065,-5.35)
      ]));
      const northMaterial=retain(new THREE.LineBasicMaterial({color:0x304b36,toneMapped:false}));
      streetGroup.add(new THREE.LineSegments(northGeometry,northMaterial));
      const buildingsGroup=new THREE.Group();buildingsGroup.rotation.x=-Math.PI/2;streetGroup.add(buildingsGroup);
      streetHeight=.2;
      let measured=0;
      const buildingIds=new Set<string>();
      for(const building of record.buildings) {
        if(!building.rings.length || building.rings[0].length<3) continue;
        buildingIds.add(building.id.split("-")[0]);
        const shape=shapeFromRings(building.rings);
        const hasHeight=typeof building.height_ft==="number" && Number.isFinite(building.height_ft) && building.height_ft>0;
        const height=hasHeight?building.height_ft!*12/record.ground_width_ft:0;
        streetHeight=Math.max(streetHeight,height);
        const seed=[...building.id].reduce((sum,letter)=>sum+letter.charCodeAt(0),0)%4;
        const palette=[0xd4dacb,0xc8d0c0,0xe1e5d6,0xd8ddcf];
        const geometry=retain(hasHeight?new THREE.ExtrudeGeometry(shape,{depth:height,bevelEnabled:false,steps:1}):new THREE.ShapeGeometry(shape));
        const material=retain(new THREE.MeshStandardMaterial({color:palette[seed],roughness:.82,metalness:.03,side:THREE.DoubleSide}));
        const mesh=new THREE.Mesh(geometry,material);mesh.position.z=.004;mesh.castShadow=hasHeight;mesh.receiveShadow=true;
        mesh.userData={recordId:building.id.split("-")[0],roofHeight:building.height_ft};
        streetPickMeshes.push(mesh);buildingsGroup.add(mesh);
        const edgesGeometry=retain(new THREE.EdgesGeometry(geometry,35));
        const edgesMaterial=retain(new THREE.LineBasicMaterial({color:0x819477,transparent:true,opacity:hasHeight?.38:.75}));
        const edges=new THREE.LineSegments(edgesGeometry,edgesMaterial);edges.position.z=.005;buildingsGroup.add(edges);
        if(hasHeight) measured++;
      }
      const parcelGroup=new THREE.Group();parcelGroup.rotation.x=-Math.PI/2;streetGroup.add(parcelGroup);
      for(const rings of record.parcel_rings) {
        const geometry=retain(new THREE.ShapeGeometry(shapeFromRings(rings)));
        const material=retain(new THREE.MeshBasicMaterial({color:0xbcd39a,transparent:true,opacity:.25,side:THREE.DoubleSide,depthWrite:false,toneMapped:false}));
        const fill=new THREE.Mesh(geometry,material);fill.position.z=.052;parcelGroup.add(fill);
        for(const ring of rings) {
          const lineGeometry=retain(new THREE.BufferGeometry().setFromPoints(ring.map(point=>new THREE.Vector3(point[0],point[1],.063))));
          const lineMaterial=retain(new THREE.LineBasicMaterial({color:0x3a653e,toneMapped:false}));
          parcelGroup.add(new THREE.LineLoop(lineGeometry,lineMaterial));
        }
      }
      const lastDate=record.buildings.length?"" : "No building records intersect this frame. ";
      const unknown=record.buildings.length-measured;
      text("[data-archive-model-stat]",lastDate+buildingIds.size+" building records - "+record.buildings.length+" visible footprint parts"+(unknown?"; "+unknown+" parts without height shown flat":"; recorded roof heights used throughout")+".");
      text("[data-archive-building]","Choose a building to read its recorded roof height.");
      streetReady=true;streetGroup.visible=mode==="street";
      root.classList.add("is-street-ready");
      streetZoom=.84;
      updateUI();renderNow();
    };
    openStreetModel=async()=>{
      if(!available || !parsed.streetModelsUrl) return;
      if(streetReady) {streetGroup.visible=mode==="street";updateUI();renderNow();return;}
      const token=++streetEpoch;
      const chosen=parcel.bbl;
      guide.textContent="Opening the recorded buildings around this lot…";
      try {
        streetDataset??=fetch(parsed.streetModelsUrl).then(async response=>{
          if(!response.ok) throw new Error("Street model source unavailable");
          return await response.json() as StreetModels;
        });
        const dataset=await streetDataset;
        if(disposed || token!==streetEpoch || chosen!==parcel.bbl) return;
        const record=dataset.scenes[chosen];
        if(!record || !(record.ground_width_ft>0) || !Array.isArray(record.buildings)) throw new Error("No street model for parcel");
        buildStreet(record);
        const dated=dataset.source.dataset_updated_at || dataset.source.retrieved_at;
        if(dated) {
          const target=root.querySelector<HTMLElement>("[data-archive-model-stat]");
          if(target) target.textContent+=" NYC record snapshot: "+String(dated).slice(0,10)+".";
        }
      } catch {
        if(disposed || token!==streetEpoch) return;
        if(streetButton) streetButton.disabled=true;
        setMode("single");
        guide.textContent="The building record could not load. The dated aerial photographs remain available.";
      }
    };
    root.querySelector<HTMLButtonElement>("[data-archive-zoom-in]")?.addEventListener("click",()=>{streetZoom=Math.max(.68,streetZoom-.12);renderNow();});
    root.querySelector<HTMLButtonElement>("[data-archive-zoom-out]")?.addEventListener("click",()=>{streetZoom=Math.min(1.5,streetZoom+.12);renderNow();});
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
      clearStreet();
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
        modeButtons.filter(b=>b.dataset.archiveMode!=="single").forEach(b=>b.disabled=false);
        root.classList.add("is-webgl");
        updateUI();
        changeSceneMode?.();
        resize();
        renderNow();
        if(mode==="street") void openStreetModel?.();
      } catch {
        if(token!==epoch || disposed) return;
        available=false;
        disableThreeModes();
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
    resetScene=()=>{
      yaw=mode==="street"?.46:.32;elevation=mode==="street"?.76:.69;streetZoom=.84;
      if(mode==="street") renderNow();else placeCards(true);
    };
    placeCards(false);
    resize();
    const observer=new ResizeObserver(resize);
    observer.observe(stage);
    const showObserver=new IntersectionObserver(([entry])=>{if(entry.isIntersecting) renderNow();});
    showObserver.observe(stage);
    let down: {x:number;y:number;yaw:number;elevation:number;pointer:number;touch:boolean}|undefined;
    const onDown=(event:PointerEvent)=>{
      if(mode==="single" || !available || event.button!==0) return;
      stopMotion();
      down={x:event.clientX,y:event.clientY,yaw,elevation,pointer:event.pointerId,touch:event.pointerType==="touch"};
      renderer.domElement.setPointerCapture(event.pointerId);
    };
    const onMove=(event:PointerEvent)=>{
      if(!down) return;
      const dx=event.clientX-down.x,dy=event.clientY-down.y;
      if(down.touch && Math.abs(dx)<Math.abs(dy)*1.15) return;
      yaw=mode==="street" ? down.yaw+dx*.0045 : Math.max(-.7,Math.min(.95,down.yaw+dx*.0033));
      if(!down.touch) elevation=Math.max(mode==="street"?.25:.32,Math.min(1.3,down.elevation+dy*.0027));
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
      if(mode==="street") {
        const hit=raycaster.intersectObjects(streetPickMeshes,false)[0];
        if(selectedBuilding) {selectedBuilding.material.emissive.set(0x000000);selectedBuilding.material.emissiveIntensity=0;}
        selectedBuilding=hit?.object as typeof streetPickMeshes[number]|undefined;
        if(selectedBuilding) {
          selectedBuilding.material.emissive.set(0x51794a);selectedBuilding.material.emissiveIntensity=.23;
          const value=selectedBuilding.userData.roofHeight as number|null;
          text("[data-archive-building]","Building record "+selectedBuilding.userData.recordId+" - "+(typeof value==="number" && value>0 ? "roof height "+value.toFixed(1)+" ft above ground, as recorded by NYC OTI." : "roof height unavailable; shown as a flat footprint."));
        } else text("[data-archive-building]","Choose a building to read its recorded roof height.");
        renderNow();return;
      }
      const hit=raycaster.intersectObjects(cards.map(c=>c.photo),false)[0];
      if(hit) {year=hit.object.userData.year as ArchiveYear;setMode("single");}
    };
    const onCancel=()=>{down=undefined;};
    const onVisibility=()=>{if(document.hidden) stopMotion();else renderNow();};
    const onRestored=(event:PageTransitionEvent)=>{if(event.persisted) renderNow();};
    const onLost=(event:Event)=>{
      event.preventDefault();contextLost=true;stopMotion();
      available=false;root.classList.remove("is-webgl");
      disableThreeModes();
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
      clearStreet();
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
