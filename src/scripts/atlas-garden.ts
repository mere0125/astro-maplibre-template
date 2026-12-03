import type { SurveyedBuildings } from "./garden-surveyed-buildings";
import { buildUrbanContext, type UrbanScene, type StreetSurfaces } from "./garden-urban-context";
type GardenSignal={positions:number[][];outline:number[][][][];address:string;pixel_share_pct:number};
type GardenConfig={signals:string;streetModels:string;image:string;bbl:string;fern:string;fernAlpha:string;grass:string;grassAlpha:string};
type ThreeGarden=typeof import("three");
type ArchiveCredit={
  contemporaryAssessorRecords:{records:{bbl:string;yearBuilt:number;exteriorWall:string}[]};
  photos:{boroughNumber:number;block:number;lot:number;file:string;address:string}[];
};

async function startGarden(root:HTMLElement){
  if(root.dataset.gardenInitialized)return;
  root.dataset.gardenInitialized="true";
  root.dataset.gardenCamera="frontispiece";
  root.dataset.gardenRenderer="fallback";
  const configNode=root.querySelector<HTMLScriptElement>("[data-garden-config]");
  const host=root.querySelector<HTMLElement>("[data-garden-world]");
  const viewButton=root.querySelector<HTMLButtonElement>("[data-garden-view]");
  if(!configNode||!host||!viewButton)return;
  const config=JSON.parse(configNode.textContent||"{}") as GardenConfig;
  const media=matchMedia("(prefers-reduced-motion: reduce)");
  let reduced=media.matches,visible=true,destroyed=false,contextLost=false,frame=0,lastFrame=0;
  const header=document.querySelector<HTMLElement>(".atlas-header");
  const measureHeader=()=>root.style.setProperty("--garden-header-height",(header?.getBoundingClientRect().height||55)+"px");
  measureHeader();
  const headerObserver=new ResizeObserver(measureHeader);if(header)headerObserver.observe(header);
  let THREE:ThreeGarden;
  let record:GardenSignal;
  let urbanRecord:UrbanScene;
  let streets:StreetSurfaces|null=null,surveys:SurveyedBuildings|null=null;
  let streetOpen=false;
  const archiveUrl=new URL("../../images/final-atlas/glenmore-archive/credits.json",new URL(config.signals,document.baseURI));
  let archive:ArchiveCredit|null=null;
  try{
    const dataUrl=new URL(config.signals,document.baseURI);
    const localDetail=(filename:string)=>fetch(new URL(filename,dataUrl)).then(response=>response.ok?response.json():null).catch(()=>null);
    const [three,signals,models,surfaces,surveyed,archiveCredit]=await Promise.all([
      import("three"),
      fetch(config.signals).then(response=>{if(!response.ok)throw new Error("Garden signal unavailable");return response.json();}),
      fetch(config.streetModels).then(response=>{if(!response.ok)throw new Error("Recorded city unavailable");return response.json();}),
      localDetail("glenmore-sidewalks.json"),
      localDetail("glenmore-surveyed-buildings.json"),
      fetch(archiveUrl).then(response=>response.ok?response.json():null).catch(()=>null),
    ]);
    if(Array.isArray(archiveCredit?.photos)&&Array.isArray(archiveCredit?.contemporaryAssessorRecords?.records))archive=archiveCredit;
    THREE=three;record=signals.parcels[config.bbl];urbanRecord=models.scenes[config.bbl];
    if(surfaces?.bbl===config.bbl&&Array.isArray(surfaces.sidewalks)&&Array.isArray(surfaces.pavement_edges))streets=surfaces;
    if(surveyed?.bbl===config.bbl&&surveyed?.buildings)surveys=surveyed;
    if(!record?.positions?.length||!urbanRecord?.buildings?.length||!(urbanRecord.ground_width_ft>0)||!(urbanRecord.ground_depth_ft>0))throw new Error("No recorded scene");
  }catch{return;}
  let renderer:import("three").WebGLRenderer;
  try{renderer=new THREE.WebGLRenderer({alpha:true,antialias:true,powerPreference:"low-power",preserveDrawingBuffer:true});}catch{return;}
  renderer.setClearColor(0x000000,0);
  renderer.setPixelRatio(Math.min(devicePixelRatio||1,innerWidth<700?1.2:1.5));
  renderer.outputColorSpace=THREE.SRGBColorSpace;
  renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=.92;
  renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFShadowMap;
  host.append(renderer.domElement);
  const scene=new THREE.Scene();
  const sky=new THREE.Color(0xdce5d5);
  scene.fog=new THREE.FogExp2(sky,.011);
  const camera=new THREE.PerspectiveCamera(48,1,.05,240);
  const hemisphere=new THREE.HemisphereLight(0xe8f0dd,0x5b6442,2.45);scene.add(hemisphere);
  const sun=new THREE.DirectionalLight(0xffefd5,3.25);sun.position.set(-28,55,-32);sun.castShadow=true;
  sun.shadow.mapSize.set(innerWidth<700?1024:2048,innerWidth<700?1024:2048);
  Object.assign(sun.shadow.camera,{left:-43,right:43,top:43,bottom:-43,near:.1,far:150});
  sun.shadow.bias=-.0003;sun.shadow.normalBias=.035;scene.add(sun);
  const fill=new THREE.DirectionalLight(0xd7e6d0,.75);fill.position.set(10,6,12);scene.add(fill);
  const resources=new Set<{dispose:()=>void}>();
  const keep=<T extends {dispose:()=>void}>(value:T):T=>{resources.add(value);return value;};
  const wind={value:0};
  const breezeMaterial=(material:import("three").MeshStandardMaterial)=>{
    material.onBeforeCompile=shader=>{
      shader.uniforms.gardenTime=wind;
      shader.vertexShader="uniform float gardenTime;\n"+shader.vertexShader;
      shader.vertexShader=shader.vertexShader.replace("#include <begin_vertex>",`#include <begin_vertex>
        float phase = 0.0;
        #ifdef USE_INSTANCING
          phase = instanceMatrix[3].x * 0.31 + instanceMatrix[3].z * 0.18;
        #endif
        float stemWeight = pow(max(0.0, position.y), 1.35);
        transformed.x += sin(gardenTime * 0.8 + phase + position.y * 1.7) * stemWeight * 0.038;
        transformed.z += sin(gardenTime * 0.57 + phase * 1.4) * stemWeight * 0.019;`);
    };
    material.customProgramCacheKey=()=>"garden-breeze-1";
    return material;
  };
  let seed=687152;
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  // All three axes use metres converted from US survey feet, without exaggeration.
  const footUS=1200/3937;
  const scaleX=urbanRecord.ground_width_ft*footUS/12;
  const scaleNorth=urbanRecord.ground_depth_ft*footUS/12;
  const positions=record.positions.map(point=>({x:point[0]*scaleX,z:-point[1]*scaleNorth,n:point[2]}));
  const urban=buildUrbanContext(THREE,urbanRecord,{imageUrl:config.image,streets,surveys,keep,onReady:()=>{render();wake();}});
  // Only plant silhouettes belong on the photographic frontispiece. The research
  // model is a separate view, with its own substrate, context and parcel line.
  const blockContext=new THREE.Group();
  blockContext.add(urban.group);
  blockContext.visible=false;
  scene.add(blockContext);
  root.classList.add("has-urban-context");
  // A neutral level substrate is an illustration surface, not measured terrain.
  const soilCanvas=document.createElement("canvas");soilCanvas.width=soilCanvas.height=512;
  const ctx=soilCanvas.getContext("2d")!;ctx.fillStyle="#6d7350";ctx.fillRect(0,0,512,512);
  for(let i=0;i<19000;i++){const light=random();ctx.fillStyle=light<.35?"rgba(32,43,21,.14)":light<.7?"rgba(160,148,99,.18)":"rgba(194,185,132,.13)";const size=.5+random()*2.5;ctx.fillRect(random()*512,random()*512,size,size);}
  const soilTexture=keep(new THREE.CanvasTexture(soilCanvas));soilTexture.colorSpace=THREE.SRGBColorSpace;soilTexture.wrapS=soilTexture.wrapT=THREE.RepeatWrapping;soilTexture.repeat.set(18,18);
  const soil=keep(new THREE.MeshStandardMaterial({color:0x9ba77d,map:soilTexture,roughness:1,metalness:0}));
  // Substrate is restricted to the real parcel; the surrounding street surface
  // comes from the dated aerial image, rather than a made-up city ground plane.
  for(const polygon of urbanRecord.parcel_rings){
    const shape=new THREE.Shape();
    polygon.forEach((ring,index)=>{
      const path=index===0?shape:new THREE.Path();
      ring.forEach((point,i)=>{if(i===0)path.moveTo(point[0]*scaleX,point[1]*scaleNorth);else path.lineTo(point[0]*scaleX,point[1]*scaleNorth);});
      path.closePath();if(index>0)shape.holes.push(path as import("three").Path);
    });
    const geometry=keep(new THREE.ShapeGeometry(shape));
    const position=geometry.getAttribute("position"),uv=new Float32Array(position.count*2);
    for(let i=0;i<position.count;i++){uv[i*2]=position.getX(i)/30;uv[i*2+1]=position.getY(i)/30;}
    geometry.setAttribute("uv",new THREE.BufferAttribute(uv,2));
    const earth=new THREE.Mesh(geometry,soil);earth.rotation.x=-Math.PI/2;earth.position.y=.002;earth.receiveShadow=true;blockContext.add(earth);
  }
  const plantGroup=new THREE.Group();scene.add(plantGroup);
  const bladeGeometry=()=>{
    const vertices:number[]=[],uv:number[]=[],indices:number[]=[];
    const steps=7;
    for(let i=0;i<=steps;i++){
      const t=i/steps,w=Math.sin(t*Math.PI)*.035*(1-t*.5);
      const y=t*.78,z=t*t*.23;
      vertices.push(-w,y,z,0,y+.009*Math.sin(t*Math.PI),z-.009,w,y,z);
      uv.push(0,t,.5,t,1,t);
      if(i<steps){const a=i*3;indices.push(a,a+3,a+1,a+1,a+3,a+4,a+1,a+4,a+2,a+2,a+4,a+5);}
    }
    const geometry=new THREE.BufferGeometry();geometry.setAttribute("position",new THREE.Float32BufferAttribute(vertices,3));geometry.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));geometry.setIndex(indices);geometry.computeVertexNormals();return geometry;
  };
  const bladeMaterial=keep(breezeMaterial(new THREE.MeshStandardMaterial({color:0x657b3d,roughness:.92,side:THREE.DoubleSide})));
  const bladeCount=positions.length*(innerWidth<700?3:6);
  const blades=new THREE.InstancedMesh(keep(bladeGeometry()),bladeMaterial,bladeCount);blades.receiveShadow=true;
  const dummy=new THREE.Object3D();let instance=0;
  for(const point of positions)for(let j=0;j<(innerWidth<700?3:6);j++){
    dummy.position.set(point.x+(random()-.5)*.12,0,point.z+(random()-.5)*.12);dummy.rotation.set((random()-.5)*.14,random()*Math.PI*2,0);const scale=.45+random()*.9;dummy.scale.setScalar(scale);dummy.updateMatrix();blades.setMatrixAt(instance,dummy.matrix);blades.setColorAt(instance,new THREE.Color().setHSL(.20+random()*.06,.28+random()*.18,.20+random()*.12));instance++;
  }
  blades.instanceMatrix.needsUpdate=true;plantGroup.add(blades);
  // Long, dissected fronds keep a detailed botanical fallback before asset textures arrive.
  const frondGeometry=()=>{
    const vertices:number[]=[],indices:number[]=[];
    const addLeaf=(x:number,y:number,z:number,side:number,length:number)=>{const start=vertices.length/3;vertices.push(x,y,z,x+side*length*.45,y+.075,z+.07,x+side*length,y+.06,z+.10,x+side*length*.45,y+.045,z+.15);indices.push(start,start+1,start+2,start,start+2,start+3);};
    for(let k=0;k<13;k++){const t=(k+1)/14,y=t*.9,z=t*t*.52,width=Math.sin(t*Math.PI)*.29;addLeaf(0,y,z,-1,width);addLeaf(0,y,z,1,width);}
    const geometry=new THREE.BufferGeometry();geometry.setAttribute("position",new THREE.Float32BufferAttribute(vertices,3));geometry.setIndex(indices);geometry.computeVertexNormals();return geometry;
  };
  const fernFallback=new THREE.InstancedMesh(keep(frondGeometry()),keep(breezeMaterial(new THREE.MeshStandardMaterial({color:0x3f6235,roughness:.95,side:THREE.DoubleSide}))),Math.ceil(positions.length/3)*4);
  let fernInstance=0;
  for(let i=0;i<positions.length;i+=3)for(let j=0;j<4;j++){
    const point=positions[i];dummy.position.set(point.x,0,point.z);dummy.rotation.set(0,j*Math.PI*.5+random()*.7,0);dummy.scale.setScalar(.6+random()*.65);dummy.updateMatrix();fernFallback.setMatrixAt(fernInstance++,dummy.matrix);
  }
  fernFallback.count=fernInstance;fernFallback.instanceMatrix.needsUpdate=true;plantGroup.add(fernFallback);
  // Pale dry seed stalks create natural contrast without representing a measured species.
  const stalkMaterial=keep(new THREE.MeshStandardMaterial({color:0xa6a17a,roughness:1}));
  const stalkGeometry=keep(new THREE.CylinderGeometry(.004,.008,1.25,4));
  const stalks=new THREE.InstancedMesh(stalkGeometry,stalkMaterial,Math.ceil(positions.length/5));let stalkIndex=0;
  for(let i=0;i<positions.length;i+=5){const point=positions[i];const h=.7+random()*.6;dummy.position.set(point.x,h*.625,point.z);dummy.rotation.set((random()-.5)*.2,random()*6.28,(random()-.5)*.15);dummy.scale.set(1,h,1);dummy.updateMatrix();stalks.setMatrixAt(stalkIndex++,dummy.matrix);}stalks.count=stalkIndex;stalks.instanceMatrix.needsUpdate=true;plantGroup.add(stalks);
  const buildingNote=root.querySelector<HTMLOutputElement>("[data-garden-building]");
  const buildingMeshes:import("three").Mesh[]=[];
  urban.group.traverse(object=>{if(object instanceof THREE.Mesh&&object.userData.recordId)buildingMeshes.push(object);});
  const raycaster=new THREE.Raycaster(),pointer=new THREE.Vector2();
  let blockView=false;
  const hideBuilding=()=>{if(buildingNote)buildingNote.hidden=true;renderer.domElement.style.cursor=blockView?"grab":"default";};
  const readBuilding=(event:PointerEvent)=>{
    if(!blockView||!buildingNote)return;
    const rect=renderer.domElement.getBoundingClientRect();
    pointer.set((event.clientX-rect.left)/rect.width*2-1,-(event.clientY-rect.top)/rect.height*2+1);
    raycaster.setFromCamera(pointer,camera);
    const hit=raycaster.intersectObjects(buildingMeshes,false)[0];
    if(!hit){hideBuilding();return;}
    const data=hit.object.userData;
    const value=typeof data.roofHeightFt==="number"&&data.roofHeightFt>0?data.roofHeightFt.toFixed(1)+" ft":"unavailable";
    const name=data.frontage
      ? data.frontage.address+" - "+data.frontage.floors+" floors (MapPLUTO 26v2)"
      : "NYC building "+String(data.recordId).split("-")[0];
    const label=name+" - roof height "+value+" (2026 OTI record)"+(data.surveyed?" - form from 2014 survey":"");
    if(buildingNote.dataset.feature!==data.recordId){
      buildingNote.dataset.feature=data.recordId;
      const details=document.createElement("span");
      details.className="garden-inspection-text";
      details.textContent=label;
      buildingNote.replaceChildren(details);
      const bbl=data.frontage?.bbl;
      const assessor=archive?.contemporaryAssessorRecords.records.find(row=>row.bbl===bbl);
      if(assessor){
        details.append(document.createElement("br"),"NYC DOF - built "+assessor.yearBuilt+", exterior wall: "+assessor.exteriorWall+".");
        const photo=archive?.photos.find(row=>String(row.boroughNumber)+String(row.block).padStart(5,"0")+String(row.lot).padStart(4,"0")===bbl);
        if(photo){
          const plate=document.createElement("span");
          plate.className="garden-inspection-plate";
          const thumbnail=document.createElement("img");
          thumbnail.width=96;thumbnail.height=76;
          thumbnail.alt="Tax photograph of "+photo.address;
          thumbnail.src=new URL(photo.file,archiveUrl).href;
          const caption=assessor.yearBuilt>1988
            ?"1982–1988 tax photograph, before the "+assessor.yearBuilt+" building."
            :"1982–1988 tax photograph.";
          plate.append(thumbnail,caption);
          buildingNote.append(plate);
        }
      }
    }
    buildingNote.hidden=false;
    const rootRect=root.getBoundingClientRect();
    const x=Math.max(8,Math.min(innerWidth-buildingNote.offsetWidth-8,event.clientX+12));
    const insetTop=Math.max(0,rootRect.top)+8;
    const y=event.clientY-buildingNote.offsetHeight-14;
    const below=Math.min(event.clientY+14,Math.min(innerHeight,rootRect.bottom)-buildingNote.offsetHeight-8);
    buildingNote.style.left=(x-rootRect.left)+"px";
    buildingNote.style.top=(Math.max(insetTop,y<insetTop?below:y)-rootRect.top)+"px";
    renderer.domElement.style.cursor="crosshair";
  };
  let targetYaw=0,yaw=0,targetPitch=0,pitch=0,down:{x:number;y:number;pointer:number;startYaw:number;startPitch:number}|undefined;
  let viewMix=0,targetViewMix=0,moveFrom=0,movedAt=0;
  // The close camera sits inside the actual lot near its Glenmore frontage.
  const closePosition=new THREE.Vector3(-2.4,1.32,-12.8);
  const closeFocus=new THREE.Vector3(.15,1.92,1.5);
  // On the parcel's frontage normal the two mapped pavement edges intersect
  // at (-3.46,-17.96) and (-5.31,-27.53) in (x,z) metres. This is a virtual
  // elevated camera above their midpoint, looking south-southeast into the lot.
  const blockPosition=new THREE.Vector3(-4.38,43,-22.74);
  const blockFocus=new THREE.Vector3(0,2.1,0);
  const currentPosition=new THREE.Vector3(),currentFocus=new THREE.Vector3();
  const started=performance.now();
  const setCamera=(now:number)=>{
    yaw+=(targetYaw-yaw)*.08;pitch+=(targetPitch-pitch)*.08;
    const travel=reduced?1:Math.min(1,Math.max(0,(now-movedAt)/780));
    viewMix=THREE.MathUtils.lerp(moveFrom,targetViewMix,1-Math.pow(1-travel,3));
    (scene.fog as import("three").FogExp2).density=THREE.MathUtils.lerp(.011,.006,viewMix);
    const entrance=reduced?1:Math.min(1,(now-started)/2300),ease=1-Math.pow(1-entrance,3);
    currentPosition.lerpVectors(closePosition,blockPosition,viewMix);
    currentFocus.lerpVectors(closeFocus,blockFocus,viewMix);
    const dragScale=1+viewMix*2.5;
    camera.position.set(currentPosition.x+yaw*6*dragScale,currentPosition.y+pitch*3*dragScale+(1-ease)*1.1,currentPosition.z+(1-ease)*2.4);
    camera.lookAt(currentFocus.x+yaw*1.5,currentFocus.y+pitch*.9,currentFocus.z);
  };
  const render=(now=performance.now())=>{if(destroyed||contextLost||streetOpen)return;setCamera(now);renderer.render(scene,camera);};
  const resize=()=>{
    const width=host.clientWidth,height=host.clientHeight;
    if(!width||!height)return;
    renderer.setSize(width,height,false);
    camera.aspect=width/height;
    camera.fov=innerWidth<700?56:48;
    camera.updateProjectionMatrix();
    render();
  };
  const sizeObserver=new ResizeObserver(resize);sizeObserver.observe(host);resize();
  root.classList.add("is-ready");root.dataset.gardenRenderer="ready";viewButton.hidden=false;hideBuilding();
  const animate=(now:number)=>{
    frame=0;if(destroyed||!visible||document.hidden||streetOpen)return;
    if(now-lastFrame>=1000/(innerWidth<700?24:30)){lastFrame=now;if(!reduced)wind.value=now*.001;render(now);}
    if(!reduced||now-started<2400||Math.abs(yaw-targetYaw)>.001||Math.abs(pitch-targetPitch)>.001||Math.abs(viewMix-targetViewMix)>.001)frame=requestAnimationFrame(animate);
  };
  const wake=()=>{if(!frame&&visible&&!document.hidden&&!destroyed&&!streetOpen)frame=requestAnimationFrame(animate);};
  streetOpen=Boolean(document.querySelector("dialog[open]"));
  const onStreetView=(event:Event)=>{
    streetOpen=Boolean((event as CustomEvent<{open:boolean}>).detail?.open);
    if(streetOpen){cancelAnimationFrame(frame);frame=0;hideBuilding();}
    else if(visible&&!document.hidden){render();wake();}
  };
  document.addEventListener("atlas:street-view",onStreetView);
  const showView=(useBlock:boolean)=>{
    blockView=useBlock;
    blockContext.visible=blockView;
    scene.background=blockView?sky:null;
    targetYaw=targetPitch=yaw=pitch=0;
    targetViewMix=blockView?1:0;
    // Reveal the city from above. Returning to the opening never sweeps through
    // an opaque building, even briefly, or moves the documentary photographs.
    moveFrom=blockView?.78:0;
    movedAt=performance.now();
    hideBuilding();
    viewButton.setAttribute("aria-pressed",String(blockView));
    viewButton.textContent=blockView?"Back to the opening":"See the block";
    root.dataset.gardenCamera=blockView?"block":"frontispiece";
    resize();
    wake();
  };
  const onView=()=>showView(!blockView);
  viewButton.addEventListener("click",onView);wake();
  const visibilityObserver=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;if(visible)wake();else{cancelAnimationFrame(frame);frame=0;}},{threshold:.02});visibilityObserver.observe(root);
  const onVisibility=()=>{if(document.hidden){cancelAnimationFrame(frame);frame=0;}else wake();};document.addEventListener("visibilitychange",onVisibility);
  const onDown=(event:PointerEvent)=>{if(!blockView||event.button!==0)return;hideBuilding();down={x:event.clientX,y:event.clientY,pointer:event.pointerId,startYaw:targetYaw,startPitch:targetPitch};renderer.domElement.setPointerCapture(event.pointerId);};
  const onMove=(event:PointerEvent)=>{if(!down){if(event.pointerType!=="touch")readBuilding(event);return;}hideBuilding();const dx=event.clientX-down.x,dy=event.clientY-down.y;if(event.pointerType==="touch"&&Math.abs(dy)>Math.abs(dx))return;targetYaw=THREE.MathUtils.clamp(down.startYaw-dx*.002,-.5,.5);targetPitch=THREE.MathUtils.clamp(down.startPitch+dy*.0015,-.3,.3);wake();};
  const onUp=(event:PointerEvent)=>{const tap=down&&Math.hypot(event.clientX-down.x,event.clientY-down.y)<8;if(down&&renderer.domElement.hasPointerCapture(down.pointer))renderer.domElement.releasePointerCapture(down.pointer);down=undefined;if(tap)readBuilding(event);};
  renderer.domElement.addEventListener("pointerdown",onDown);renderer.domElement.addEventListener("pointermove",onMove);renderer.domElement.addEventListener("pointerup",onUp);renderer.domElement.addEventListener("pointercancel",onUp);renderer.domElement.addEventListener("pointerleave",hideBuilding);
  const onPreference=()=>{reduced=media.matches;wake();};media.addEventListener("change",onPreference);
  // CC0 scanned plant forms improve leaf detail. Their use is expressly illustrative.
  const loadBotanical=async()=>{
    try{
      const {GLTFLoader}=await import("three/addons/loaders/GLTFLoader.js");
      const loader=new GLTFLoader();const textureLoader=new THREE.TextureLoader();
      const jobs=[{path:config.fern,alpha:config.fernAlpha,step:innerWidth<700?6:4,height:[.7,1.45]},{path:config.grass,alpha:config.grassAlpha,step:innerWidth<700?2:1,height:[.34,.85]}];
      for(const job of jobs){
        const [gltf,alpha]=await Promise.all([loader.loadAsync(job.path),textureLoader.loadAsync(job.alpha)]);
        if(destroyed){gltf.scene.traverse(object=>{if(object instanceof THREE.Mesh){object.geometry.dispose();const materials=Array.isArray(object.material)?object.material:[object.material];materials.forEach(m=>m.dispose());}});alpha.dispose();return;}
        keep(alpha);alpha.flipY=false;alpha.colorSpace=THREE.NoColorSpace;
        const sourceMeshes:import("three").Mesh<import("three").BufferGeometry,import("three").MeshStandardMaterial>[]=[];
        gltf.scene.traverse(object=>{if(object instanceof THREE.Mesh&&object.material instanceof THREE.MeshStandardMaterial)sourceMeshes.push(object as typeof sourceMeshes[number]);});
        const selected=positions.filter((_,index)=>index%job.step===0);
        sourceMeshes.forEach((source,variant)=>{
          const geometry=keep(source.geometry.clone());geometry.computeBoundingBox();const bounds=geometry.boundingBox!;const size=bounds.getSize(new THREE.Vector3()),center=bounds.getCenter(new THREE.Vector3());
          if(!(size.y>.001))return;
          geometry.translate(-center.x,-bounds.min.y,-center.z);geometry.scale(1/size.y,1/size.y,1/size.y);
          const material=keep(breezeMaterial(source.material.clone()));material.alphaMap=alpha;material.alphaTest=.45;material.transparent=false;material.side=THREE.DoubleSide;material.roughness=.9;material.metalness=0;material.needsUpdate=true;
          const batch=selected.filter((_,index)=>index%sourceMeshes.length===variant);if(!batch.length)return;
          const instanced=new THREE.InstancedMesh(geometry,material,batch.length);instanced.castShadow=true;instanced.receiveShadow=true;
          const depthMaterial=keep(new THREE.MeshDepthMaterial({depthPacking:THREE.RGBADepthPacking,map:material.map,alphaMap:alpha,alphaTest:.45,side:THREE.DoubleSide}));instanced.customDepthMaterial=depthMaterial;
          batch.forEach((point,index)=>{const h=job.height[0]+random()*(job.height[1]-job.height[0]);dummy.position.set(point.x,0,point.z);dummy.rotation.set(0,random()*Math.PI*2,0);dummy.scale.setScalar(h);dummy.updateMatrix();instanced.setMatrixAt(index,dummy.matrix);instanced.setColorAt(index,new THREE.Color().setHSL(.25+(random()-.5)*.04,.04,.83+random()*.12));});
          instanced.instanceMatrix.needsUpdate=true;plantGroup.add(instanced);
          for(const key of ["map","normalMap","roughnessMap","metalnessMap","aoMap"] as const){const texture=material[key];if(texture)keep(texture);}
        });
        if(job.path===config.fern)fernFallback.visible=false;
        render();wake();
      }
      root.classList.add("has-botanical-assets");
    }catch{/* The detailed procedural planting and source photograph remain available. */}
  };
  void loadBotanical();
  const onContextLost=(event:Event)=>{
    event.preventDefault();contextLost=true;cancelAnimationFrame(frame);frame=0;
    root.dataset.gardenCamera="frontispiece";root.dataset.gardenRenderer="fallback";
    root.classList.remove("is-ready");viewButton.hidden=true;hideBuilding();
  };
  const onContextRestored=()=>{
    if(destroyed)return;
    contextLost=false;root.dataset.gardenRenderer="ready";
    root.classList.add("is-ready");viewButton.hidden=false;showView(false);
  };
  renderer.domElement.addEventListener("webglcontextlost",onContextLost);
  renderer.domElement.addEventListener("webglcontextrestored",onContextRestored);
  const cleanup=()=>{
    if(destroyed)return;destroyed=true;cancelAnimationFrame(frame);sizeObserver.disconnect();headerObserver.disconnect();visibilityObserver.disconnect();
    document.removeEventListener("atlas:street-view",onStreetView);document.removeEventListener("visibilitychange",onVisibility);media.removeEventListener("change",onPreference);viewButton.removeEventListener("click",onView);
    renderer.domElement.removeEventListener("pointerdown",onDown);renderer.domElement.removeEventListener("pointermove",onMove);renderer.domElement.removeEventListener("pointerup",onUp);renderer.domElement.removeEventListener("pointercancel",onUp);renderer.domElement.removeEventListener("pointerleave",hideBuilding);
    renderer.domElement.removeEventListener("webglcontextlost",onContextLost);renderer.domElement.removeEventListener("webglcontextrestored",onContextRestored);resources.forEach(resource=>resource.dispose());renderer.dispose();renderer.domElement.remove();
  };
  window.addEventListener("pagehide",event=>{if(!event.persisted)cleanup();});document.addEventListener("astro:before-swap",cleanup,{once:true});
}
document.querySelectorAll<HTMLElement>("[data-garden-opening]").forEach(root=>{void startGarden(root);});
