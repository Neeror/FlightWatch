#!/bin/bash
# Завантажує з Overpass села/міста кожної області в ./data (vs-XX.tsv). Запуск: bash tools/osm-places/fetch-vs.sh
cd "$(dirname "$0")" && mkdir -p data && cd data
codes="05 07 12 14 18 21 23 26 30 32 35 46 48 51 53 56 59 61 63 65 68 71 74 77 09"
mirrors="https://overpass-api.de/api/interpreter https://overpass.private.coffee/api/interpreter https://overpass.kumi.systems/api/interpreter"
for round in $(seq 1 40); do
  left=0
  for c in $codes; do
    [ -s vs-$c.tsv ] && continue
    left=1
    for u in $mirrors; do
      q='[out:csv(::type,::id,::lat,::lon,place,"name","name:uk","name:ru","alt_name","old_name";true;"\t")][timeout:170];area["ISO3166-2"="UA-'$c'"]->.a;node["place"~"^(city|town|village|hamlet)$"](area.a);out;'
      curl -s -m 200 -A "fw-geo-build/1.0" --data-urlencode "data=$q" $u -o vtmp-$c.tsv
      if head -1 vtmp-$c.tsv | grep -q '^@type'; then mv vtmp-$c.tsv vs-$c.tsv; echo "UA-$c $(wc -l < vs-$c.tsv)"; break; fi
      sleep 5
    done
  done
  [ $left = 0 ] && { echo ALLDONE; exit 0; }
  sleep 60
done
echo GAVEUP
