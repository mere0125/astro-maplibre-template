import json,hashlib,subprocess
from pathlib import Path
from urllib.parse import urlencode
from datetime import datetime,timezone
out=Path(__file__).resolve().parents[3] / "outputs/final_delivery/source_data"
out.mkdir(parents=True,exist_ok=True)
where="intersects(the_geom, 'POLYGON((-73.897 40.663,-73.873 40.663,-73.873 40.681,-73.897 40.681,-73.897 40.663))')"
params={"$select":"the_geom,doitt_id,bin,height_roof,ground_elevation,feature_code,last_edited_date", "$where":where,"$limit":10000,"$order":"doitt_id"}
url="https://data.cityofnewyork.us/resource/5zhs-2jue.json?"+urlencode(params)
pages=[]
for offset in range(0,100000,10000):
 page_url=url+"&"+urlencode({"$offset":offset})
 chunk=json.loads(subprocess.check_output(["curl","--fail","--location","--silent","--show-error","--max-time","90",page_url]))
 pages.extend(chunk)
 print("Page",offset,"rows",len(chunk),flush=True)
 if len(chunk)<10000:break
else: raise ValueError("Building query exceeded pagination safeguard")
(out/"nyc_building_footprints_dec03.json").write_text(json.dumps(pages,separators=(",",":")))
print("Total",len(pages),"SHA256",hashlib.sha256((out/"nyc_building_footprints_dec03.json").read_bytes()).hexdigest(),flush=True)
for name,endpoint in [("nyc_building_footprints_metadata_dec03.json","https://data.cityofnewyork.us/api/views/5zhs-2jue.json")]:
 payload=subprocess.check_output(["curl","--fail","--location","--silent","--show-error","--max-time","90",endpoint])
 (out/name).write_bytes(payload)
 print(name,len(payload),hashlib.sha256(payload).hexdigest())
 if name.startswith("nyc_building_footprints_dec"): print("Features",len(json.loads(payload)))
(out/"building_source_download.json").write_text(json.dumps({"url":url,"retrieved_at":datetime.now(timezone.utc).isoformat(),"metadata_url":"https://data.cityofnewyork.us/api/views/5zhs-2jue.json"},indent=2))
