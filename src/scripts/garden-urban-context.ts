import { surveyedBuildingGeometry, type SurveyedBuildings } from "./garden-surveyed-buildings";
/** Recorded city geometry for the opening illustration.
 * Footprints and roof heights come from the retained NYC OTI snapshot. All three
 * axes use US survey feet converted to metres, without height exaggeration.
 * The 2022 aerial photograph is projected onto the ground and recorded roof
 * envelopes. Horizontal sidewalk and road-edge overlays use the 2022 NYC
 * planimetric update; the wall tone is an unmeasured display choice.
 */
export type UrbanScene = {
  ground_width_ft:number;
  ground_depth_ft:number;
  parcel_rings:number[][][][];
  buildings:{id:string;height_ft:number|null;rings:number[][][]}[];
  image:string;
  image_year:number;
};
export type StreetSurfaces = {
  bbl:string;
  frontage_buildings?:{footprint_id:string;address:string;floors:number}[];
  sidewalks:{id:string;rings:number[][][]}[];
  pavement_edges:{id:string;points:number[][]}[];
};
type Three = typeof import("three");
type Retain = <T extends {dispose:()=>void}>(value:T)=>T;
export type UrbanContextOptions = {imageUrl:string;streets:StreetSurfaces|null;surveys:SurveyedBuildings|null;keep:Retain;onReady?:()=>void};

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
  const wallMaterial=keep(new THREE.MeshStandardMaterial({color:0xbfb8a7,roughness:1,metalness:0,side:THREE.DoubleSide}));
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
    const positions=geometry.getAttribute("position"),uv=new Float32Array(positions.count*2);
    for(let i=0;i<positions.count;i++){
      uv[i*2]=positions.getX(i)/groundWidthM+.5;
      uv[i*2+1]=positions.getY(i)/groundDepthM+.5;
    }
    geometry.setAttribute("uv",new THREE.BufferAttribute(uv,2));
  };
  const edgeMaterial=keep(new THREE.LineBasicMaterial({color:0x586252,transparent:true,opacity:.15}));
  const buildingsGroup=new THREE.Group();buildingsGroup.name="Recorded building footprints and roof heights";shapes.add(buildingsGroup);
  let buildingCount=0,knownHeightCount=0,surveyedCount=0;
  const identifiers=new Set<string>();
  const frontage=new Map(options.streets?.frontage_buildings?.map(record=>[record.footprint_id,record]));
  for(const building of record.buildings){
    if(!building.rings[0]||building.rings[0].length<3)continue;
    const hasHeight=typeof building.height_ft==="number"&&Number.isFinite(building.height_ft)&&building.height_ft>0;
    const survey=options.surveys?surveyedBuildingGeometry(THREE,building.id,options.surveys,scaleX,scaleNorth):undefined;
    const geometry=keep(survey??(hasHeight?new THREE.ExtrudeGeometry(shapeFromRings(building.rings),{depth:building.height_ft!*FOOT_US_METRES,steps:1,bevelEnabled:false,curveSegments:1}):new THREE.ShapeGeometry(shapeFromRings(building.rings))));
    addWorldUV(geometry);
    const mesh=new THREE.Mesh(geometry,survey||hasHeight?[roofMaterial,wallMaterial]:roofMaterial);
    mesh.name="NYC OTI "+building.id;mesh.castShadow=Boolean(survey)||hasHeight;mesh.receiveShadow=true;mesh.position.z=.008;
    mesh.userData={frontage:frontage.get(building.id),recordId:building.id,roofHeightFt:building.height_ft,surveyed:Boolean(survey),units:"US survey feet",material:"2022 aerial pixels on roofs; neutral display tone on walls"};
    if(survey)surveyedCount++;
    buildingsGroup.add(mesh);
    const edges=new THREE.LineSegments(keep(new THREE.EdgesGeometry(geometry,38)),edgeMaterial);edges.position.z=.01;buildingsGroup.add(edges);
    identifiers.add(building.id.split("-")[0]);buildingCount++;if(hasHeight)knownHeightCount++;
  }
  const ground=new THREE.Mesh(keep(new THREE.PlaneGeometry(groundWidthM,groundDepthM)),keep(new THREE.MeshStandardMaterial({map:groundMap,color:0xf1f0dc,roughness:1,metalness:0})));
  ground.name="2022 aerial ground - separate dated evidence";ground.rotation.x=-Math.PI/2;ground.position.y=-.012;ground.receiveShadow=true;group.add(ground);
  if(options.streets){
    const sidewalks=keep(new THREE.MeshStandardMaterial({color:0xd2cfc2,roughness:1,transparent:true,opacity:.48,depthWrite:false}));
    const edgeInk=keep(new THREE.LineBasicMaterial({color:0x6b685e,transparent:true,opacity:.8,depthWrite:false}));
    for(const surface of options.streets.sidewalks){
      const mesh=new THREE.Mesh(keep(new THREE.ShapeGeometry(shapeFromRings(surface.rings))),sidewalks);
      mesh.name="NYC OTI sidewalk "+surface.id;
      mesh.position.z=.002;mesh.renderOrder=1;mesh.receiveShadow=true;
      shapes.add(mesh);
    }
    for(const edge of options.streets.pavement_edges){
      const points=edge.points.map(([x,north])=>new THREE.Vector3(x*scaleX,north*scaleNorth,.012));
      const line=new THREE.Line(keep(new THREE.BufferGeometry().setFromPoints(points)),edgeInk);
      line.name="NYC OTI pavement edge "+edge.id;line.renderOrder=2;
      shapes.add(line);
    }
  }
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
  group.userData={...group.userData,footprintParts:buildingCount,uniqueBuildingRecords:identifiers.size,knownHeightParts:knownHeightCount,groundWidthM,groundDepthM,axisUnits:"metres converted from US survey feet",boundary:"Map graphic following the exact recorded parcel rings",surveyedBuildingParts:surveyedCount,sidewalkParts:options.streets?.sidewalks.length??0,pavementEdgeParts:options.streets?.pavement_edges.length??0,material:"2022 photographic ground and projected roofs; neutral walls",imageYear:record.image_year};
  return {group,boundary,buildingsGroup,buildingCount,knownHeightCount,groundWidthM,groundDepthM};
}
