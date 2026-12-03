/** Recorded city geometry for the opening illustration.
 * Footprints and roof heights come from the retained NYC OTI snapshot. All three
 * axes use US survey feet converted to metres, without height exaggeration.
 * The 2022 aerial photograph is projected onto the ground and recorded roof
 * envelopes; this combines separately dated evidence rather than reconstructing
 * either date. Procedural masonry is an artistic material, not a facade survey.
 * No windows, doors or roof furniture are added.
 */
export type UrbanScene = {
  ground_width_ft:number;
  ground_depth_ft:number;
  parcel_rings:number[][][][];
  buildings:{id:string;height_ft:number|null;rings:number[][][]}[];
  image:string;
  image_year:number;
};
type Three = typeof import("three");
type Retain = <T extends {dispose:()=>void}>(value:T)=>T;
export type UrbanContextOptions = {imageUrl:string;keep:Retain;onReady?:()=>void};

const FOOT_US_METRES = 1200 / 3937;

export function buildUrbanContext(THREE:Three, record:UrbanScene, options:UrbanContextOptions){
  const {keep}=options;
  const group=new THREE.Group();group.name="Recorded city context";
  const groundWidthM=record.ground_width_ft*FOOT_US_METRES;
  const groundDepthM=record.ground_depth_ft*FOOT_US_METRES;
  const scaleX=groundWidthM/12,scaleNorth=groundDepthM/12;
  const shapes=new THREE.Group();shapes.rotation.x=-Math.PI/2;group.add(shapes);
  const groundMap=keep(new THREE.TextureLoader().load(options.imageUrl,()=>{group.userData.aerialImageReady=true;options.onReady?.();}));
  groundMap.colorSpace=THREE.SRGBColorSpace;groundMap.anisotropy=4;
  let seed=619244;
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  const makeTexture=(paint:(ctx:CanvasRenderingContext2D)=>void)=>{
    const canvas=document.createElement("canvas");canvas.width=canvas.height=512;
    const ctx=canvas.getContext("2d");if(!ctx)throw new Error("Canvas materials unavailable");
    paint(ctx);
    const texture=keep(new THREE.CanvasTexture(canvas));texture.colorSpace=THREE.SRGBColorSpace;
    texture.wrapS=texture.wrapT=THREE.RepeatWrapping;texture.anisotropy=2;
    return texture;
  };
  // A subdued generic brick surface gives the recorded envelopes material depth.
  // Its courses, colour variations and weathering do not describe these facades.
  const masonry=makeTexture(ctx=>{
    ctx.fillStyle="#a69f8e";ctx.fillRect(0,0,512,512);
    const rows=16,brickWidth=64,rowHeight=32;
    for(let row=0;row<rows;row++)for(let col=-1;col<9;col++){
      const value=196+Math.round(random()*30),warm=Math.round(random()*7);
      ctx.fillStyle=`rgb(${value+warm},${value-3},${value-10})`;
      const x=col*brickWidth+(row%2)*brickWidth*.5,y=row*rowHeight;
      ctx.fillRect(x+1.8,y+1.8,brickWidth-3.6,rowHeight-3.6);
      ctx.fillStyle="rgba(41,33,27,.09)";ctx.fillRect(x+2,y+2,brickWidth-4,1.2);
    }
    for(let i=0;i<19000;i++){
      const tone=random()<.5?"rgba(30,25,20,.07)":"rgba(232,222,195,.08)";
      ctx.fillStyle=tone;ctx.fillRect(random()*512,random()*512,.6+random()*1.5,.6+random()*1.5);
    }
    for(let i=0;i<30;i++){
      ctx.fillStyle="rgba(45,38,28,.025)";ctx.fillRect(random()*512,0,2+random()*9,512);
    }
  });
  const wallPalette=[0xc99d7b,0xc5b69d,0xb99886,0xd1bea5,0xada28b,0xbe9276];
  const wallMaterials=wallPalette.map(color=>keep(new THREE.MeshStandardMaterial({color,map:masonry,roughness:.96,metalness:0,bumpMap:masonry,bumpScale:.016,side:THREE.DoubleSide})));
  // World-aligned UVs lift the SAME dated aerial pixels onto recorded roof caps.
  // These are photographic colours, not reconstructed rooftop geometry.
  const roofMaterial=keep(new THREE.MeshStandardMaterial({color:0xffffff,map:groundMap,roughness:1,metalness:0,side:THREE.DoubleSide}));
  const shapeFromRings=(rings:number[][][])=>{
    const shape=new THREE.Shape();
    rings.forEach((ring,index)=>{
      if(ring.length<3)return;
      const path=index===0?shape:new THREE.Path();
      path.moveTo(ring[0][0]*scaleX,ring[0][1]*scaleNorth);
      ring.slice(1).forEach(point=>path.lineTo(point[0]*scaleX,point[1]*scaleNorth));path.closePath();
      if(index>0)shape.holes.push(path as import("three").Path);
    });
    return shape;
  };
  const addWorldUV=(geometry:import("three").BufferGeometry)=>{
    const positions=geometry.getAttribute("position"),normals=geometry.getAttribute("normal");
    const uv=new Float32Array(positions.count*2);
    for(let i=0;i<positions.count;i++){
      const x=positions.getX(i),north=positions.getY(i),height=positions.getZ(i);
      if(Math.abs(normals.getZ(i))>.8){uv[i*2]=x/groundWidthM+.5;uv[i*2+1]=north/groundDepthM+.5;}
      else {uv[i*2]=(Math.abs(normals.getX(i))>Math.abs(normals.getY(i))?north:x)/1.92;uv[i*2+1]=height/.96;}
    }
    geometry.setAttribute("uv",new THREE.BufferAttribute(uv,2));
  };
  const edgeMaterial=keep(new THREE.LineBasicMaterial({color:0x586252,transparent:true,opacity:.15}));
  let buildingCount=0,knownHeightCount=0;
  const identifiers=new Set<string>();
  for(const building of record.buildings){
    if(!building.rings[0]||building.rings[0].length<3)continue;
    const hasHeight=typeof building.height_ft==="number"&&Number.isFinite(building.height_ft)&&building.height_ft>0;
    const geometry=keep(hasHeight?new THREE.ExtrudeGeometry(shapeFromRings(building.rings),{depth:building.height_ft!*FOOT_US_METRES,steps:1,bevelEnabled:false,curveSegments:1}):new THREE.ShapeGeometry(shapeFromRings(building.rings)));
    addWorldUV(geometry);
    const index=[...building.id].reduce((sum,letter)=>sum+letter.charCodeAt(0),0);
    const roof=roofMaterial,wall=wallMaterials[index%wallMaterials.length];
    const mesh=new THREE.Mesh(geometry,hasHeight?[roof,wall]:roof);mesh.name="NYC OTI "+building.id;
    mesh.castShadow=hasHeight;mesh.receiveShadow=true;mesh.position.z=.008;
    mesh.userData={recordId:building.id,roofHeightFt:building.height_ft,units:"US survey feet",material:"2022 aerial pixels on roof caps; illustrative generic masonry on walls"};shapes.add(mesh);
    const edges=new THREE.LineSegments(keep(new THREE.EdgesGeometry(geometry,38)),edgeMaterial);edges.position.z=.01;shapes.add(edges);
    identifiers.add(building.id.split("-")[0]);buildingCount++;if(hasHeight)knownHeightCount++;
  }
  const ground=new THREE.Mesh(keep(new THREE.PlaneGeometry(groundWidthM,groundDepthM)),keep(new THREE.MeshStandardMaterial({map:groundMap,color:0xf1f0dc,roughness:1,metalness:0})));
  ground.name="2022 aerial ground - separate dated evidence";ground.rotation.x=-Math.PI/2;ground.position.y=-.012;ground.receiveShadow=true;group.add(ground);
  const boundary=new THREE.Group();boundary.name="Exact parcel boundary - ground graphic";group.add(boundary);
  const addRibbon=(ring:number[][],width:number,height:number,material:import("three").MeshBasicMaterial)=>{
    const points=ring.map(point=>new THREE.Vector2(point[0]*scaleX,-point[1]*scaleNorth));
    if(points.length>1&&points[0].distanceToSquared(points[points.length-1])<1e-10)points.pop();
    if(points.length<3)return;
    const vertices:number[]=[],indices:number[]=[];
    for(let i=0;i<points.length;i++){
      const previous=points[(i+points.length-1)%points.length],current=points[i],next=points[(i+1)%points.length];
      const before=current.clone().sub(previous).normalize(),after=next.clone().sub(current).normalize();
      const normalBefore=new THREE.Vector2(-before.y,before.x),normalAfter=new THREE.Vector2(-after.y,after.x);
      const miter=normalBefore.add(normalAfter).normalize();
      const cosine=Math.abs(miter.dot(normalAfter));const amount=Math.min(width*.5/Math.max(.25,cosine),width*1.5);
      const offset=miter.multiplyScalar(amount);
      vertices.push(current.x+offset.x,height,current.y+offset.y,current.x-offset.x,height,current.y-offset.y);
      const a=i*2,b=((i+1)%points.length)*2;indices.push(a,b,a+1,a+1,b,b+1);
    }
    const geometry=keep(new THREE.BufferGeometry());geometry.setAttribute("position",new THREE.Float32BufferAttribute(vertices,3));geometry.setIndex(indices);geometry.computeVertexNormals();
    const mesh=new THREE.Mesh(geometry,material);mesh.renderOrder=2;boundary.add(mesh);
  };
  const boundaryShadow=keep(new THREE.MeshBasicMaterial({color:0x304c3a,side:THREE.DoubleSide,transparent:true,opacity:.8,depthWrite:false}));
  const boundaryCream=keep(new THREE.MeshBasicMaterial({color:0xe3e8bb,side:THREE.DoubleSide,toneMapped:false,depthWrite:false}));
  for(const polygon of record.parcel_rings)for(const ring of polygon){addRibbon(ring,.34,.035,boundaryShadow);addRibbon(ring,.14,.041,boundaryCream);}
  group.userData={...group.userData,footprintParts:buildingCount,uniqueBuildingRecords:identifiers.size,knownHeightParts:knownHeightCount,groundWidthM,groundDepthM,axisUnits:"metres converted from US survey feet",boundary:"Map graphic following the exact recorded parcel rings",material:"2022 photographic ground and projected roofs; illustrative generic masonry walls",imageYear:record.image_year};
  return {group,boundary,buildingCount,knownHeightCount,groundWidthM,groundDepthM};
}
