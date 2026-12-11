// Збирає data/ok-XX.tsv і data/vs-XX.tsv (Overpass) у telegram-ingest/osm-places-data.mjs.
// Запуск: node tools/osm-places/build.cjs telegram-ingest/osm-places-data.mjs
const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, 'data');
const out = process.argv[2];
const REGION = {
  '05': 'Вінницька область', '07': 'Волинська область', '09': 'Луганська область', '12': 'Дніпропетровська область',
  '14': 'Донецька область', '18': 'Житомирська область', '21': 'Закарпатська область', '23': 'Запорізька область',
  '26': 'Івано-Франківська область', '30': 'Київська область', '32': 'Київська область', '35': 'Кіровоградська область',
  '46': 'Львівська область', '48': 'Миколаївська область', '51': 'Одеська область', '53': 'Полтавська область',
  '56': 'Рівненська область', '59': 'Сумська область', '61': 'Тернопільська область', '63': 'Харківська область',
  '65': 'Херсонська область', '68': 'Хмельницька область', '71': 'Черкаська область', '74': 'Чернігівська область',
  '77': 'Чернівецька область',
};
const KIND = { suburb: 'n', quarter: 'n', neighbourhood: 'n', borough: 'n', locality: 'l', isolated_dwelling: 'l', hamlet: 's', village: 's', town: 's', city: 's' };
const rows = [];
const seen = new Set();
const cyr = /[а-яіїєґ]/i;
for (const f of fs.readdirSync(dir).filter((x) => /^(ok|vs)-\d+\.tsv$/.test(x))) {
  const code = f.match(/\d+/)[0];
  const region = REGION[code];
  const lines = fs.readFileSync(path.join(dir, f), 'utf8').split(/\r?\n/);
  const head = lines.shift().split('\t');
  const col = (r, n) => r[head.indexOf(n)] || '';
  for (const line of lines) {
    if (!line.trim()) continue;
    const r = line.split('\t');
    const lat = Number(col(r, '@lat')), lon = Number(col(r, '@lon'));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const kind = col(r, 'water') === 'reservoir' ? 'r' : KIND[col(r, 'place')];
    if (!kind) continue;
    const names = [col(r, 'name:uk'), col(r, 'name'), col(r, 'name:ru'), ...col(r, 'alt_name').split(';'), ...col(r, 'old_name').split(';')]
      .map((s) => s.trim()).filter((s) => s && cyr.test(s));
    const uniq = [...new Set(names)];
    if (!uniq.length) continue;
    const key = `${uniq[0]}|${lat.toFixed(3)}|${lon.toFixed(3)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push([uniq, +lat.toFixed(5), +lon.toFixed(5), region, kind]);
  }
}
const body = `// Згенеровано з OpenStreetMap (Overpass): мікрорайони, місцевості, села й міста, водосховища України.\n// © OpenStreetMap contributors, ODbL. Перегенерувати: tools/osm-places (fetch.sh, fetch-vs.sh, build.cjs).\nexport const OSM_PLACES = ${JSON.stringify(rows)};\n`;
fs.writeFileSync(out, body);
const by = {};
for (const r of rows) by[r[3]] = (by[r[3]] || 0) + 1;
console.log(rows.length, JSON.stringify(by));
