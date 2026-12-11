#!/bin/bash
# Завантажує з Overpass місця кожної області в ./data (ok-XX.tsv). Запуск: bash tools/osm-places/fetch.sh
cd "$(dirname "$0")" && mkdir -p data && cd data
codes="05 07 12 14 18 21 23 26 30 32 35 46 48 51 53 56 59 61 63 65 68 71 74 77 09"
mirrors="https://overpass-api.de/api/interpreter https://overpass.private.coffee/api/interpreter https://overpass.kumi.systems/api/interpreter"
for round in $(seq 1 40); do
  left=0
  for c in $codes; do
    [ -s ok-$c.tsv ] && continue
    left=1
    for u in $mirrors; do
      q='[out:csv(::type,::id,::lat,::lon,place,natural,water,"name","name:uk","name:ru","alt_name","old_name";true;"\t")][timeout:170];area["ISO3166-2"="UA-'$c'"]->.a;(node["place"~"^(suburb|quarter|neighbourhood|locality|borough|isolated_dwelling|hamlet)$"](area.a);way["place"~"^(suburb|quarter|neighbourhood|borough|locality)$"](area.a);relation["place"~"^(suburb|quarter|neighbourhood|borough)$"](area.a);way["water"="reservoir"]["name"](area.a);relation["water"="reservoir"]["name"](area.a););out center;'
      curl -s -m 200 -A "fw-geo-build/1.0" --data-urlencode "data=$q" $u -o tmp-$c.tsv
      if head -1 tmp-$c.tsv | grep -q '^@type'; then mv tmp-$c.tsv ok-$c.tsv; echo "UA-$c $(wc -l < ok-$c.tsv)"; break; fi
      sleep 5
    done
  done
  [ $left = 0 ] && { echo ALLDONE; exit 0; }
  sleep 60
done
echo GAVEUP
