/** Triangulated NYC OTI 2014 wall and roof surfaces from prepare_glenmore_surveys.py. */
type SurveyedBuilding = {
  vertices: [number, number, number][];
  roof: number[];
  wall: number[];
  roofSurfaces: number;
  bin: string;
  footprintIoU: number;
};

export type SurveyedBuildings = {
  bbl: string;
  surveyYear: number;
  buildings: Record<string, SurveyedBuilding>;
};

const FOOT_US_METRES = 1200 / 3937;

export function surveyedBuildingGeometry(
  THREE: typeof import("three"),
  id: string,
  surveys: SurveyedBuildings,
  scaleX: number,
  scaleNorth: number,
): import("three").BufferGeometry | undefined {
  const building = surveys.buildings[id];
  if (!building) return;

  const positions: number[] = [];
  const uv: number[] = [];
  for (const face of [building.roof, building.wall]) {
    for (const index of face) {
      const [east, north, aboveGroundFt] = building.vertices[index];
      positions.push(east * scaleX, north * scaleNorth, aboveGroundFt * FOOT_US_METRES);
      uv.push(east / 12 + 0.5, north / 12 + 0.5);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geometry.addGroup(0, building.roof.length, 0);
  geometry.addGroup(building.roof.length, building.wall.length, 1);
  geometry.computeVertexNormals();
  geometry.userData = {
    surveyYear: surveys.surveyYear,
    bin: building.bin,
    roofSurfaces: building.roofSurfaces,
    footprintIoU: building.footprintIoU,
  };
  return geometry;
}
