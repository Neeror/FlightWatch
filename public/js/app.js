import {
  fetchAlerts,
  getAlerts,
  getError,
  raionStatus,
  raionAlertLevel,
  oblastStatus,
  oblastFullAlertLevel,
  alarmSummary,
  diffAlarms,
  GEO_TO_ALERT
} from './alerts.js?v=20261125-1';

(async()=>{

/* ═════ URLs ═════ */
const ADM2_URL = './data/ukraine-adm2.geojson';
const ADM2_FB  = 'https://raw.githubusercontent.com/slawomirmatuszak/ukrainian_geodata/main/rayony.geojson';
const ADM1_URL = './data/ukraine-adm1-simplified.geojson';
const ADM1_FB  = 'https://gist.githubusercontent.com/tingeber/9cafe2675d6bfe0a5ce609e40872c0a3/raw/mapbox-geoBoundaries-UKR-ADM1.geojson';
const ADM0_URL = './data/ukraine-adm0-simplified.geojson';
const TRANSNISTRIA_URL='./data/transnistria.geojson';
const TRANSNISTRIA_FB='https://raw.githubusercontent.com/missinglink/osm-boundaries/master/data/000/065/335/000065335.geojson';
const DEEPSTATE_FB='./data/deepstatemap_data_20260810.geojson';
const DEEPSTATE_URL=(()=>{
  const d=new Date();
  return 'https://raw.githubusercontent.com/cyterat/deepstate-map-data/main/data/deepstatemap_data_'+
    d.getFullYear()+String(d.getMonth()+1).padStart(2,'0')+String(d.getDate()).padStart(2,'0')+'.geojson';
})();

/* ═════ дані ═════ */
const UA=[[23.60,51.52],[24.35,51.90],[25.20,51.92],[26.40,51.85],[27.70,51.60],[28.75,51.55],[29.30,51.40],[30.55,51.40],[30.62,51.90],[31.60,52.10],[32.40,52.25],[33.20,52.35],[34.10,51.70],[34.40,51.25],[35.10,51.20],[35.40,50.55],[36.60,50.30],[37.45,50.40],[38.20,50.00],[39.20,49.85],[40.15,49.60],[40.20,49.20],[39.80,48.85],[39.95,48.30],[40.10,48.25],[39.75,47.85],[38.90,47.85],[38.30,47.60],[38.25,47.10],[37.50,47.10],[36.75,46.70],[35.85,46.65],[35.30,46.00],[34.85,46.15],[34.20,46.20],[33.75,46.15],[33.20,46.20],[32.60,46.35],[31.90,46.60],[31.50,46.60],[30.95,46.55],[30.75,46.45],[30.20,45.85],[29.70,45.65],[29.00,45.35],[28.50,45.45],[28.25,45.50],[28.90,45.90],[29.55,46.35],[29.90,46.50],[29.60,47.00],[29.20,47.50],[28.35,48.15],[27.60,48.45],[26.65,48.30],[26.00,48.20],[25.50,47.95],[24.90,47.72],[24.20,47.90],[23.60,48.00],[23.15,48.10],[22.60,48.10],[22.15,48.40],[22.55,49.08],[22.70,49.40],[23.30,50.35],[24.10,50.85]];
const CRIMEA=[[33.65,46.15],[34.25,46.05],[34.90,45.88],[35.50,45.95],[36.00,45.60],[36.60,45.45],[36.35,45.15],[35.60,45.10],[35.00,44.85],[34.40,44.70],[33.80,44.45],[33.45,44.60],[33.55,45.00],[33.20,45.20],[32.50,45.35],[32.60,45.60],[33.30,45.75],[33.10,46.00]];

/* Координати для навігації по областях (назва API → [lon, lat]) */
const OBLAST_COORDS={
  'Волинська область':[25.30,51.15],'Рівненська область':[26.40,51.00],'Житомирська область':[28.60,50.60],
  'Київська область':[30.30,50.30],'м. Київ':[30.52,50.45],'Чернігівська область':[31.80,51.50],
  'Сумська область':[34.00,51.00],'Харківська область':[36.40,49.70],'Луганська область':[39.00,48.80],
  'Донецька область':[37.60,48.10],'Запорізька область':[35.40,47.30],'Дніпропетровська область':[34.50,48.30],
  'Полтавська область':[33.70,49.70],'Черкаська область':[31.30,49.20],'Кіровоградська область':[32.30,48.40],
  'Миколаївська область':[31.60,47.30],'Херсонська область':[33.40,46.70],'Одеська область':[30.00,46.60],
  'Вінницька область':[28.50,49.10],'Хмельницька область':[27.00,49.50],'Тернопільська область':[25.60,49.40],
  'Львівська область':[23.80,49.70],'Івано-Франківська область':[24.70,48.60],'Закарпатська область':[23.30,48.40],
  'Чернівецька область':[26.00,48.30],'Автономна Республіка Крим':[34.20,45.30],'м. Севастополь':[33.50,44.60],
};

const ADM1_ISO_TO_ALERT={
 'UA-05':'Вінницька область','UA-07':'Волинська область','UA-09':'Луганська область',
 'UA-12':'Дніпропетровська область','UA-14':'Донецька область','UA-18':'Житомирська область',
 'UA-21':'Закарпатська область','UA-23':'Запорізька область','UA-26':'Івано-Франківська область',
 'UA-30':'м. Київ','UA-32':'Київська область','UA-35':'Кіровоградська область',
 'UA-40':'м. Севастополь','UA-43':'Автономна Республіка Крим','UA-46':'Львівська область',
 'UA-48':'Миколаївська область','UA-51':'Одеська область','UA-53':'Полтавська область',
 'UA-56':'Рівненська область','UA-59':'Сумська область','UA-61':'Тернопільська область',
 'UA-63':'Харківська область','UA-65':'Херсонська область','UA-68':'Хмельницька область',
 'UA-71':'Черкаська область','UA-73':'Чернівецька область','UA-77':'Чернівецька область','UA-74':'Чернігівська область',
};
function alertRegionName(props){
 props = props || {};
 const iso = String(props.shapeISO || '').toUpperCase();
 return ADM1_ISO_TO_ALERT[iso] || GEO_TO_ALERT[props.shapeName] || '';
}
const TYPES=[
  /* nose — куди дивиться ніс у самому SVG (° за годинниковою від верху); при завантаженні вирівнюємо носом угору */
  {id:'shahed',cat:'БПЛА',n:'Ударний БпЛА',f:'shahed.svg',c:'#2f2f2f',role:'uav',sp:[150,195],alt:[600,2600],nose:45},
  {id:'jetuav',cat:'БПЛА',n:'Реактивний БпЛА',f:'Geran-4 Seekersayt.svg',c:'#4a4a4a',role:'uav',sp:[430,560],alt:[1500,4200],nose:45},
  {id:'geran5',cat:'БПЛА',n:'Герань-5',f:'Geran-5.svg',c:'#a020c0',role:'uav',sp:[500,650],alt:[1500,5000],nose:45},
  {id:'geran5k5',cat:'БПЛА',n:'Герань-5К5',f:'Geran 5K5.svg',c:'#9b1fc4',role:'uav',sp:[500,650],alt:[1500,5000],nose:45},
  {id:'recon',cat:'БПЛА',n:'Розвідувальний БпЛА',f:'orion.svg',c:'#8d8f84',role:'uav',sp:[110,155],alt:[1200,3200],nose:45},
  {id:'molnia',cat:'БПЛА',n:'БпЛА «Молнія»',f:'Molnia.svg',c:'#b98d4c',role:'uav',sp:[120,165],alt:[200,800],nose:45},
  {id:'fpv',cat:'БПЛА',n:'FPV дрон',f:'FPV.svg',c:'#2c3134',role:'uav',sp:[80,130],alt:[80,400],nose:45},
  {id:'x101',cat:'РАКЕТИ',n:'Крилата ракета',f:'x-101.svg',c:'#00c9cc',role:'msl',sp:[720,890],alt:[50,300],nose:0},
  {id:'kalibr',cat:'РАКЕТИ',n:'Калібр',f:'Kalibr.svg',c:'#ff3d7f',role:'msl',sp:[750,900],alt:[50,200],nose:45},
  {id:'iskk',cat:'РАКЕТИ',n:'Іскандер-К',f:'Iskander-K.svg',c:'#2bb39a',role:'msl',sp:[750,900],alt:[50,300],nose:45},
  /* іконку Філіна користувач дасть пізніше — поки силует Х-101 */
  {id:'filin',cat:'РАКЕТИ',n:'Філін',f:'x-101.svg',c:'#00c9cc',role:'msl',sp:[650,900],alt:[50,300],nose:0},
  {id:'band',cat:'РАКЕТИ',n:'Ракета «Бандероль»',f:'Banderolsayt.svg',c:'#e02020',role:'msl',sp:[520,620],alt:[100,500],nose:45},
  {id:'ball',cat:'РАКЕТИ',n:'Балістика',f:'Iskander.svg',c:'#6b6b3a',role:'msl',sp:[2400,3800],alt:[9000,45000],nose:45},
  {id:'kab',cat:'ІНШЕ',n:'КАБ',f:'KAB.svg',c:'#5d6b48',role:'kab',sp:[600,800],alt:[1500,6000],nose:135},
  {id:'unknown',cat:'ІНШЕ',n:'Невідома ціль',f:'unknown.svg',c:'#6e6e6e',role:'uav',sp:[150,195],alt:[500,3000],noDemo:true,nose:0}
];
const iconURL=t=>'/' + t.f.split('/').map(encodeURIComponent).join('/');
const ROLE={uav:['БпЛА','#3a3a3a'],msl:['Ракети','#d13a2a'],kab:['КАБ','#5d6b48']};

let adm2=[],occRings=[],mapDataReady=false;
let uaBorderGeom=null,adm1=[];

const SPAWN_EDGE=[
  [37.8,50.1],[37.9,49.2],[38.0,48.5],
  [37.3,48.2],[36.7,47.8],[35.8,47.6],
  [34.9,47.4],[33.9,47.1],[32.9,46.6]
];

/* ═════ проєкція ═════ */
const TS=256,Z8=8;
const lon2x=(lo,z)=>(lo+180)/360*TS*2**z;
const lat2y=(la,z)=>{const s=Math.sin(la*Math.PI/180);return (0.5-Math.log((1+s)/(1-s))/(4*Math.PI))*TS*2**z;};
const x2lon=(x,z)=>x/(TS*2**z)*360-180;
const y2lat=(y,z)=>{const n=Math.PI-2*Math.PI*y/(TS*2**z);return 180/Math.PI*Math.atan(0.5*(Math.exp(n)-Math.exp(-n)));};
const w8=(lo,la)=>[lon2x(lo,Z8),lat2y(la,Z8)];

/* ═════ геометрія для дорахунку позиції ═════ */
const R_KM=6371,rad=n=>n*Math.PI/180,deg=n=>n*180/Math.PI;
function haversineKm(a,b){
  const dLat=rad(b.lat-a.lat),dLon=rad(b.lon-a.lon);
  const x=Math.sin(dLat/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(dLon/2)**2;
  return 2*R_KM*Math.asin(Math.sqrt(Math.min(1,x)));
}
function bearingTo(a,b){
  const y=Math.sin(rad(b.lon-a.lon))*Math.cos(rad(b.lat));
  const x=Math.cos(rad(a.lat))*Math.sin(rad(b.lat))-Math.sin(rad(a.lat))*Math.cos(rad(b.lat))*Math.cos(rad(b.lon-a.lon));
  return (deg(Math.atan2(y,x))+360)%360;
}
function destPoint(a,bearing,km){
  const d=km/R_KM,b=rad(bearing),lat=rad(a.lat),lon=rad(a.lon);
  const lat2=Math.asin(Math.sin(lat)*Math.cos(d)+Math.cos(lat)*Math.sin(d)*Math.cos(b));
  const lon2=lon+Math.atan2(Math.sin(b)*Math.sin(d)*Math.cos(lat),Math.cos(d)-Math.sin(lat)*Math.sin(lat2));
  return {lat:deg(lat2),lon:((deg(lon2)+540)%360)-180};
}

/* ═════ стан ═════ */
const DEF={size:1,labels:true,alarmFill:true,frontLine:true,dim:true,sound:false};
const SETTINGS_KEY='fw_settings';
const S={...DEF,off:new Set()};
function loadSettings(){
  try{
    const raw=JSON.parse(localStorage.getItem(SETTINGS_KEY)||'null');
    if(!raw||typeof raw!=='object')return;
    for(const k of ['labels','alarmFill','frontLine','dim','sound']) if(typeof raw[k]==='boolean')S[k]=raw[k];
    if(Number.isFinite(raw.size))S.size=Math.min(2,Math.max(.5,raw.size));
    if(Array.isArray(raw.off))S.off=new Set(raw.off.filter(id=>TYPES.some(t=>t.id===id)));
  }catch{}
}
function saveSettings(){
  try{localStorage.setItem(SETTINGS_KEY,JSON.stringify({labels:S.labels,alarmFill:S.alarmFill,frontLine:S.frontLine,dim:S.dim,sound:S.sound,size:S.size,off:[...S.off]}));}catch{}
}
/* Час сервера: позиції рахуємо від нього, а не від локального годинника. */
let serverSkew=0;
const serverNow=()=>Date.now()+serverSkew;
function noteServerTime(value){const n=Number(value);if(Number.isFinite(n)&&n>0)serverSkew=n-Date.now();}
const view={lat:48.55,lon:31.4,zoom:6.1};
const MINZ=5,MAXZ=11;
let base='osm',tileErr=0,targets=[],levels=new Map(),selectedTarget=null,summaryDirty=true;
const demoMode=new URLSearchParams(location.search).get('demo')==='1';
let markerStatus=null;
document.addEventListener('fw:markers',e=>{ markerStatus=markerStatus||document.querySelector('#clock'); if(markerStatus) markerStatus.title=e.detail?'Зв’язок із сервером маркерів':'Немає зв’язку із сервером маркерів'; markerStatus?.closest('.stamp')?.classList.toggle('offline',!e.detail); const status=document.querySelector('#streamStatus'); if(status) status.textContent=e.detail?'реальні дані':'немає зв’язку'; });
const markerState=new Map();
let markerSocket=null, markerReconnect=0, markerConnected=false;
/* Діагностика з консолі: window.__fw.targets / window.__fw.select(id). */
window.__fw={view,S,markerState,get targets(){return targets},get size(){return mapSize},
  select(id){selectedTarget=targets.find(t=>t.real&&t.markerId===id)||null;summaryDirty=true;renderTargets(true);return selectedTarget?.markerId||null;}};
function markerType(type){
  const s=String(type||'').toLowerCase();
  if(/(іскандер|искандер|iskander)[-\s]?[кk](?![а-яіїєa-z])/.test(s)) return TYPES.find(t=>t.id==='iskk')||TYPES[0];
  if(/баліст|баллист|іскандер|кинжал|кінжал|циркон|кн-?2[34]/.test(s)) return TYPES.find(t=>t.id==='ball')||TYPES[0];
  if(/бандерол|banderol/.test(s)) return TYPES.find(t=>t.id==='band')||TYPES[0];
  if(/калібр|калибр|kalibr/.test(s)) return TYPES.find(t=>t.id==='kalibr')||TYPES[0];
  if(/філін|filin/.test(s)) return TYPES.find(t=>t.id==='filin')||TYPES[0];
  if(/рак|missile|крилат|х-?101/.test(s)) return TYPES.find(t=>t.id==='x101')||TYPES[0];
  if(/каб|бомб|фаб|умпк/.test(s)) return TYPES.find(t=>t.id==='kab')||TYPES[0];
  if(/5\s?[кk]\s?5/.test(s)) return TYPES.find(t=>t.id==='geran5k5')||TYPES[0];
  if(/(герань|geran)[-\s]?5/.test(s)) return TYPES.find(t=>t.id==='geran5')||TYPES[0];
  if(/реактив/.test(s)) return TYPES.find(t=>t.id==='jetuav')||TYPES[0];
  if(/розвід|орлан|zala|supercam|мерлін/.test(s)) return TYPES.find(t=>t.id==='recon')||TYPES[0];
  if(/молнія|молния/.test(s)) return TYPES.find(t=>t.id==='molnia')||TYPES[0];
  if(/fpv/.test(s)) return TYPES.find(t=>t.id==='fpv')||TYPES[0];
  if(!s||/unknown|невідом|неизвест/.test(s)) return TYPES.find(t=>t.id==='unknown')||TYPES[0];
  return TYPES.find(t=>t.id==='shahed')||TYPES[0];
}
function markerPosition(marker){ return marker?.pos || marker?.position || null; }
/** Решта шляху з сервера (точка призначення, далі «на А/Б»); без нього — лише точка призначення. */
function markerPath(marker,dest){
  // Порожній path від сервера = ціль уже минула точку призначення: назад до неї не ведемо.
  if(Array.isArray(marker.path))return marker.path.filter(p=>p&&Number.isFinite(p.lat)&&Number.isFinite(p.lon)).map(p=>({lat:p.lat,lon:p.lon}));
  return dest?[{lat:dest.lat,lon:dest.lon}]:[];
}
/** Від бази по ламаній: на кожній точці повертаємо на наступну, після останньої — переліт ≤80 км. */
function walkPath(anchor,path,travelled,hd,cap=REAL_MAX_OVERSHOOT_KM,slow=1){
  let from=anchor,course=hd,left=travelled;
  for(const p of path){
    const d=haversineKm(from,p);
    if(d<0.05)continue;
    course=bearingTo(from,p);
    if(left<=d)return{pt:left>0?destPoint(from,course,left):from,course};
    left-=d;from=p;
  }
  return{pt:left>0?destPoint(from,course,Math.min(cap,left*slow)):from,course};
}
function markerTarget(marker){
  const t=markerType(marker.type);
  const pos=markerPosition(marker);
  const at=Number(marker.serverTime||marker.t0)||Date.now();
  const dest=marker.destination||null;
  const bearing=Number.isFinite(marker.bearing)?marker.bearing:Number.isFinite(marker.iconBearing)?marker.iconBearing:0;
  // Без курсу й без шляху ціль стоїть на останній точці — не женемо її на північ.
  // кружляє ("→Миколаїв/р-н (кружляє)") — курсу немає, але ціль не стоїть: крутиться над місцем (15.12)
  const still=!marker.loiter&&!Number.isFinite(marker.bearing)&&!(Array.isArray(marker.path)&&marker.path.length)&&!dest;
  return { real:true, still, markerId:marker.id, marker, markerType:marker.type, t,
    count:Math.max(1,Number(marker.count)||1), lost:marker.status==='lost', estimated:Boolean(marker.estimated), approx:Boolean(marker.approx),
    lo:pos.lon, la:pos.lat, anchorLo:pos.lon, anchorLa:pos.lat, anchorAt:at,
    dest:dest&&Number.isFinite(dest.lat)&&Number.isFinite(dest.lon)?{lat:dest.lat,lon:dest.lon,label:dest.label||null}:null,
    path:markerPath(marker,dest&&Number.isFinite(dest.lat)?dest:null),
    route:((marker.route||marker.history)||[]).filter(p=>p&&Number.isFinite(p.lat)&&Number.isFinite(p.lon)),
    hd:bearing, sp:Number.isFinite(marker.speedKmh)?marker.speedKmh:0,
    wx:lon2x(pos.lon,Z8), wy:lat2y(pos.lat,Z8),
    cos:Math.cos(bearing*Math.PI/180), sin:Math.sin(bearing*Math.PI/180),
    born:performance.now() };
}
function syncMarkerTarget(marker){
  // зниклі цілі не показуємо — сервер тримає їх у пам'яті й поверне, якщо про них знову напишуть
  if(marker.status==='lost'||marker.status==='deleted'){removeMarker(marker.id);return null;}
  const pos=markerPosition(marker);
  if(!pos)return null;
  const existing=targets.find(t=>t.real&&t.markerId===marker.id);
  if(existing){
    const bearing=Number.isFinite(marker.bearing)?marker.bearing:Number.isFinite(marker.iconBearing)?marker.iconBearing:existing.hd;
    const dest=marker.destination||null;
    existing.marker=marker; existing.markerType=marker.type; existing.t=markerType(marker.type);
    existing.count=Math.max(1,Number(marker.count)||1);
    existing.lost=marker.status==='lost';
    existing.estimated=Boolean(marker.estimated);
    existing.approx=Boolean(marker.approx);
    existing.anchorLo=pos.lon; existing.anchorLa=pos.lat;
    existing.anchorAt=Number(marker.serverTime||marker.t0)||Date.now();
    existing.dest=dest&&Number.isFinite(dest.lat)&&Number.isFinite(dest.lon)?{lat:dest.lat,lon:dest.lon,label:dest.label||null}:null;
    existing.path=markerPath(marker,existing.dest);
    existing.route=((marker.route||marker.history)||[]).filter(p=>p&&Number.isFinite(p.lat)&&Number.isFinite(p.lon));
    existing.still=!marker.loiter&&!Number.isFinite(marker.bearing)&&!existing.path.length&&!existing.dest;
    existing.hd=bearing; existing.sp=Number.isFinite(marker.speedKmh)?marker.speedKmh:existing.sp;
    return existing;
  }
  const tg=markerTarget(marker);
  targets.push(tg);
  if(!tg.lost&&S.sound&&tg.t.role==='msl')beep(tg.t.id==='ball'?520:380);
  return tg;
}
function removeMarker(id){
  const own=t=>t.real&&(t.markerId===id||String(t.markerId).startsWith(id+'#'));
  for(let i=targets.length-1;i>=0;i--){ if(own(targets[i])){ if(selectedTarget===targets[i])selectedTarget=null; markerState.delete(targets[i].markerId); targets.splice(i,1); summaryDirty=true; } }
  markerState.delete(id);
}
/**
 * «2х», «10х» — кожна ціль групи окремим маркером (1 маркер = 1 ціль): свій значок, своя підказка, свій шлях.
 * Сервер веде групу однією ціллю з кількістю; тут розводимо її: одна за одною по курсу (~6 км) і трохи врозліт убік,
 * щоб значки ніколи не лягали в одну точку.
 */
const GROUP_SPLIT_MAX=40;
function shiftKm(p,brg,along,side){
  if(!p||!Number.isFinite(p.lat)||!Number.isFinite(p.lon))return p;
  const r=Math.PI/180,b=(brg||0)*r,n=along*Math.cos(b)-side*Math.sin(b),e=along*Math.sin(b)+side*Math.cos(b);
  return {...p,lat:p.lat+n/111.2,lon:p.lon+e/(111.2*Math.cos(p.lat*r))};
}
function expandGroup(marker){
  const n=Math.min(GROUP_SPLIT_MAX,Math.max(1,Number(marker?.count)||1));
  if(n<2||marker.status==='deleted'||marker.status==='lost')return [marker];
  const brg=Number.isFinite(marker.bearing)?marker.bearing:Number.isFinite(marker.iconBearing)?marker.iconBearing:0;
  const out=[];
  for(let k=0;k<n;k++){
    const side=k?(k%2?1:-1)*Math.ceil(k/2)*3:0, along=-6*k;
    const sh=p=>shiftKm(p,brg,along,side), lane=p=>shiftKm(p,brg,0,side);
    out.push({...marker,id:k?marker.id+'#'+(k+1):marker.id,groupOf:marker.id,groupSize:n,count:1,
      pos:sh(marker.pos),position:sh(marker.position),
      path:Array.isArray(marker.path)?marker.path.map(lane):marker.path,
      destination:marker.destination?{...lane(marker.destination),label:marker.destination.label}:marker.destination});
  }
  return out;
}
function applyMarker(marker){
  const list=expandGroup(marker), keep=new Set(list.map(x=>x.id));
  for(const t of targets.filter(t=>t.real&&String(t.markerId).startsWith(marker.id+'#')&&!keep.has(t.markerId)))removeMarker(t.markerId);
  for(const x of list){markerState.set(x.id,x);syncMarkerTarget(x);}
}
function replaceMarkers(markers){ for(const target of targets.filter(t=>t.real)) removeMarker(target.markerId); for(const marker of markers||[])applyMarker(marker); summaryDirty=true;renderTargets(true); }
function connectMarkers(){
  const url=(location.protocol==='https:'?'wss://':'ws://')+location.host+'/api/markers';
  markerSocket=new WebSocket(url);
  markerSocket.onopen=()=>{markerConnected=true;markerReconnect=0;document.dispatchEvent(new CustomEvent('fw:markers',{detail:true}));};
  markerSocket.onmessage=(e)=>{
    try{
      const m=JSON.parse(e.data);
      noteServerTime(m.serverTime);
      if(m.type==='marker:snapshot')replaceMarkers(m.markers);
      else if(m.type==='marker:delete')removeMarker(m.id);
      else if(m.marker){
        if(!m.marker.route&&Array.isArray(m.marker.history))m.marker.route=m.marker.history;
        if(m.marker.serverTime==null)m.marker.serverTime=m.serverTime;
        applyMarker(m.marker);
        summaryDirty=true;renderTargets(true);
      }
    }catch(error){console.warn('[markers] invalid event',error);}
  };
  markerSocket.onclose=()=>{markerConnected=false;document.dispatchEvent(new CustomEvent('fw:markers',{detail:false}));setTimeout(connectMarkers,Math.min(30000,1000*2**markerReconnect++));};
  markerSocket.onerror=()=>{try{markerSocket.close();}catch{}};
}

const $=q=>document.querySelector(q),$$=q=>[...document.querySelectorAll(q)];
const rnd=(a,b)=>a+Math.random()*(b-a);
const pick=a=>a[(Math.random()*a.length)|0];
const pad=n=>String(n|0).padStart(2,'0');
const hhmm=d=>pad(d.getHours())+':'+pad(d.getMinutes())+':'+pad(d.getSeconds());
const mapSize={w:1,h:1};
const LOW_POWER=matchMedia('(pointer:coarse)').matches||
  (navigator.hardwareConcurrency||8)<=4||(navigator.deviceMemory||8)<=4;
const vectorHost=$('#vec');
/* Кеші різних масштабів: під час жесту перемикаємо готовий кадр, а не раструємо геометрію. */
const vectorLayers=Array.from({length:3},(_,index)=>{
  const canvas=document.createElement('canvas');
  canvas.className='vector-cache';canvas.dataset.cache=index;
  vectorHost.appendChild(canvas);
  return{canvas,ctx:canvas.getContext('2d',{alpha:true,desynchronized:true}),raster:null,version:0,lastUsed:0};
});
let activeVectorLayer=vectorLayers[0],vectorUseCounter=0,vectorVersion=1;
activeVectorLayer.canvas.classList.add('active');
const targetCanvas=$('#marks');
const targetCtx=targetCanvas.getContext('2d',{alpha:true,desynchronized:true});
const TARGET_FRAME_MS=LOW_POWER?30:0;
const TARGET_DPR_CAP=LOW_POWER?1.25:1.75;
const VECTOR_DPR_CAP=LOW_POWER?1.25:1.5;
const VECTOR_IDLE_MS=150;
const VECTOR_MAX_PIXELS=8_000_000;
const SAME_FRAME_MS=4;
let targetDpr=1;

function tileURL(z,x,y){
  const n=2**z;x=((x%n)+n)%n;
  if(base==='osm') return 'https://tile.openstreetmap.org/'+z+'/'+x+'/'+y+'.png';
  const s='abcd'[(x+y)%4];
  return 'https://'+s+'.basemaps.cartocdn.com/light_all/'+z+'/'+x+'/'+y+(!LOW_POWER&&devicePixelRatio>1.4?'@2x':'')+'.png';
}

/* ═════ рушій мапи ═════ */
function measureMap(){
  const e=$('#mapwrap');
  mapSize.w=Math.max(1,e.clientWidth);mapSize.h=Math.max(1,e.clientHeight);
  targetDpr=Math.min(devicePixelRatio||1,TARGET_DPR_CAP);
  const w=Math.round(mapSize.w*targetDpr),h=Math.round(mapSize.h*targetDpr);
  if(targetCanvas.width!==w||targetCanvas.height!==h){
    targetCanvas.width=w;targetCanvas.height=h;
    targetCanvas.style.width=mapSize.w+'px';targetCanvas.style.height=mapSize.h+'px';
  }
}
function size(){return[mapSize.w,mapSize.h];}
function paneT(z){const [w,h]=size(),s=2**(view.zoom-z);
  return 'translate('+w/2+'px,'+h/2+'px) scale('+s+') translate('+(-lon2x(view.lon,z))+'px,'+(-lat2y(view.lat,z))+'px)';}
function targetAt(px,py){
  const R=Math.max(20,22*S.size),scale=2**(view.zoom-Z8);
  const ox=mapSize.w/2-lon2x(view.lon,Z8)*scale,oy=mapSize.h/2-lat2y(view.lat,Z8)*scale;
  let best=null,bd=R*R;
  for(const tg of targets){
    if(S.off.has(tg.t.id))continue;
    const x=tg.wx*scale+ox,y=tg.wy*scale+oy,d=(x-px)**2+(y-py)**2;
    if(d<bd){bd=d;best=tg;}
  }
  return best;
}
(()=>{
  const wrap=$('#mapwrap');let sx=0,sy=0,moved=false;
  wrap.addEventListener('pointerdown',e=>{sx=e.clientX;sy=e.clientY;moved=false},true);
  wrap.addEventListener('pointermove',e=>{if(Math.hypot(e.clientX-sx,e.clientY-sy)>6)moved=true},true);
  wrap.addEventListener('pointerup',e=>{
    if(moved||e.button||e.target.closest('.pill'))return;
    const r=wrap.getBoundingClientRect();
    const tg=targetAt(e.clientX-r.left,e.clientY-r.top);
    selectedTarget=tg===selectedTarget?null:tg;
    renderTargets(true);
  },true);
})();
function latlngAt(px,py){const [w,h]=size(),z=view.zoom;
  return [y2lat(lat2y(view.lat,z)+py-h/2,z), x2lon(lon2x(view.lon,z)+px-w/2,z)];}

const BB={w:21.9,e:40.4,s:43.9,n:52.5};           // bbox України з невеликим запасом
function minViewZoom(){
  const [w,h]=size();
  const fit=Math.max(Math.log2(w/(lon2x(BB.e,0)-lon2x(BB.w,0))),
                     Math.log2(h/(lat2y(BB.s,0)-lat2y(BB.n,0))));
  return Math.max(MINZ,fit);
}
function clampView(){
  const [w,h]=size();
  view.zoom=Math.min(MAXZ,Math.max(minViewZoom(),view.zoom));
  const z=view.zoom,x0=lon2x(BB.w,z),x1=lon2x(BB.e,z),y0=lat2y(BB.n,z),y1=lat2y(BB.s,z);
  let cx=lon2x(view.lon,z),cy=lat2y(view.lat,z);
  cx=(x1-x0<=w)?(x0+x1)/2:Math.min(Math.max(cx,x0+w/2),x1-w/2);
  cy=(y1-y0<=h)?(y0+y1)/2:Math.min(Math.max(cy,y0+h/2),y1-h/2);
  view.lon=x2lon(cx,z); view.lat=y2lat(cy,z);
}

function positionMapLayers(){
  for(const [z,lv] of levels)lv.el.style.transform=paneT(z);
  updateVectorTransform();
  scaleBar();
}

let tileDrawTimer=0;
function queueTileDraw(){
  if(tileDrawTimer)return;
  tileDrawTimer=setTimeout(()=>{tileDrawTimer=0;drawTiles();},90);
}
function drawTiles(){
  if(tileDrawTimer){clearTimeout(tileDrawTimer);tileDrawTimer=0;}
  clampView();
  const tz=Math.max(MINZ,Math.min(MAXZ,Math.round(view.zoom)));
  const [w,h]=size(),s=2**(view.zoom-tz);
  let L=levels.get(tz);
  if(!L){L={el:document.createElement('div'),tiles:new Map()};
    L.el.className='lvl';L.el.style.zIndex=tz;$('#levels').appendChild(L.el);levels.set(tz,L);}
  const cx=lon2x(view.lon,tz),cy=lat2y(view.lat,tz);
  const hw=(w/2)/s+TS,hh=(h/2)/s+TS;
  const x0=Math.floor((cx-hw)/TS),x1=Math.floor((cx+hw)/TS);
  const y0=Math.max(0,Math.floor((cy-hh)/TS)),y1=Math.min(2**tz-1,Math.floor((cy+hh)/TS));
  const need=new Set();
  for(let x=x0;x<=x1;x++)for(let y=y0;y<=y1;y++){
    const k=x+'_'+y;need.add(k);
    if(L.tiles.has(k))continue;
    const img=new Image();img.decoding='async';img.alt='';
    img.style.left=(x*TS)+'px';img.style.top=(y*TS)+'px';
    img.onload=()=>img.classList.add('ok');
    img.onerror=()=>{if(base==='osm'&&++tileErr>6){setBase('light');toast('Тайли OSM недоступні, увімкнув світлу мапу');}};
    img.src=tileURL(tz,x,y);
    L.el.appendChild(img);L.tiles.set(k,img);
  }
  for(const [k,img] of L.tiles) if(!need.has(k)){img.remove();L.tiles.delete(k);}
  for(const [z,lv] of levels){
    if(z!==tz){lv.stale=(lv.stale||0)+1;if(lv.stale>2){lv.el.remove();levels.delete(z);}}
    else lv.stale=0;
  }
  positionMapLayers();
}
function scaleBar(){
  const mpp=156543.03392*Math.cos(view.lat*Math.PI/180)/2**view.zoom;
  const target=130*mpp,steps=[1,2,5,10,20,50,100,200,500,1000];
  const km=steps.find(v=>v*1000>=target*0.55)||1000;
  const width=Math.round(km*1000/mpp)+'px',text=km+' км';
  if($('#scBar').style.width!==width)$('#scBar').style.width=width;
  if($('#scTxt').textContent!==text)$('#scTxt').textContent=text;
}

/* ═════ векторний шар ═════ */
function esc(s){return String(s).replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));}
function geomRings(g){
  if(!g)return[];
  if(g.type==='Polygon')return g.coordinates;
  if(g.type==='MultiPolygon')return g.coordinates.flatMap(p=>p);
  if(g.type==='GeometryCollection')return(g.geometries||[]).flatMap(geomRings);
  return[];
}
function center(g){const pts=geomRings(g).flat();if(!pts.length)return[31,49];let minx=99,maxx=-99,miny=99,maxy=-99;for(const [x,y]of pts){minx=Math.min(minx,x);maxx=Math.max(maxx,x);miny=Math.min(miny,y);maxy=Math.max(maxy,y)}return[(minx+maxx)/2,(miny+maxy)/2];}
function insideRing(lo,la,r){let inn=false;for(let i=0,j=r.length-1;i<r.length;j=i++){const a=r[i],b=r[j];if(((a[1]>la)!==(b[1]>la))&&(lo<(b[0]-a[0])*(la-a[1])/(b[1]-a[1])+a[0]))inn=!inn;}return inn;}
function insideGeom(lo,la,g){const rings=geomRings(g);return rings.some(r=>insideRing(lo,la,r));}
async function getJSON(url){
 if(!url) throw Error('empty URL');
 const r = await fetch(url);
 if(!r.ok) throw Error(url + ' ' + r.status);
 const text = await r.text();
 if(text.startsWith('version https://git-lfs.github.com')) throw Error('Git LFS pointer: ' + url);
 return JSON.parse(text);
}

/* ═════ loadMapData ═════ */
async function loadMapData(){
  try{
    const yesterday=new Date(Date.now()-86400000);
    const dsFallback='https://raw.githubusercontent.com/cyterat/deepstate-map-data/main/data/deepstatemap_data_'+
      yesterday.getFullYear()+String(yesterday.getMonth()+1).padStart(2,'0')+String(yesterday.getDate()).padStart(2,'0')+'.geojson';
      const [ra,rd,rb1,rb0,rm]=await Promise.all([
      getJSON(ADM2_URL).catch(()=>getJSON(ADM2_FB).catch(()=>null)),
      getJSON(DEEPSTATE_URL).catch(()=>getJSON(dsFallback).catch(()=>getJSON(DEEPSTATE_FB).catch(()=>null))),
      getJSON(ADM1_URL).catch(()=>getJSON(ADM1_FB).catch(()=>null)),
      getJSON(ADM0_URL).catch(()=>null),
      getJSON(TRANSNISTRIA_URL).catch(()=>getJSON(TRANSNISTRIA_FB).catch(()=>null))
    ]);

    /* райони — додаємо oblastUa для матчингу з alerts API */
     /* райони: назву беремо як є, область визначаємо геометрично нижче */
     if(ra){
     adm2=(ra.features||[]).map((f,i)=>{
     const c=center(f.geometry);
     const shapeName = f.properties?.rayon || f.properties?.shapeName || f.properties?.name || ('Район '+(i+1));
      return{name:shapeName,oblastUa:'',lo:c[0],la:c[1],g:f.geometry};
    });
  }

    /* DeepState — тільки outer ring */
    if(rd){
      const ds=rd.features?.[0]?.geometry;
      if(ds){
        if(ds.type==='MultiPolygon') occRings=ds.coordinates.map(polygon=>polygon[0]);
        else if(ds.type==='Polygon') occRings=[ds.coordinates[0]];

      }
    }
      if(rm){
   const rings = geomRings(rm.geometry || rm.features?.[0]?.geometry);
   if(rings.length) occRings = [...occRings, ...rings];
   else console.warn('[map] Придністров\'я: порожня геометрія');
 }

    /* межі областей */
     if(rb1){
  adm1=(rb1.features||[]).map(f=>({
    name:f.properties?.shapeName||'',
    ua:alertRegionName(f.properties),
    g:f.geometry
  }));

  let orphans=0;
  const regions=adm1.filter(o=>o.ua);

  for(const r of adm2){
    let hit=regions.find(o=>insideGeom(r.lo,r.la,o.g));

    if(!hit){
      const pts=geomRings(r.g).flat();
      const step=Math.max(1,(pts.length/24)|0);

      for(let i=0;i<pts.length&&!hit;i+=step){
        hit=regions.find(o=>insideGeom(pts[i][0],pts[i][1],o.g));
      }
    }

    if(!hit){
      let bestDist=Infinity;

      for(const o of regions){
        const c=center(o.g);
        const d=(c[0]-r.lo)**2*0.44+(c[1]-r.la)**2;

        if(d<bestDist){
          bestDist=d;
          hit=o;
        }
      }
    }

    r.oblastUa=hit?.ua||'';
    if(!r.oblastUa) orphans++;
  }

  if(orphans){
    console.warn('[alerts] районів без області:', orphans);
  }
}

console.log('[map] ADM2 районів:', adm2.length);
console.log('[map] ADM1 областей:', adm1.length);
console.log('[map] Район без області:', adm2.filter(r => !r.oblastUa).length);
    /* точний кордон */
    if(rb0){const g=rb0.features?.[0]?.geometry;if(g)uaBorderGeom=g;}
    mapDataReady=true;
  }catch(e){console.warn('map data fallback',e);mapDataReady=true;}
}

let countryWorldPath=null,occupiedWorldPath=null,vectorRenderTimer=0,vectorReady=false;
let alarmWorldPaths={
  redFull:null,redPartial:null,redOblast:null,
  yellowFull:null,yellowPartial:null,yellowOblast:null
};
let alarmPathSignature='',vectorStyleSignature='';

function appendWorldRing(path,ring){
  if(!ring||ring.length<3)return;
  const first=w8(ring[0][0],ring[0][1]);path.moveTo(first[0],first[1]);
  const last=ring[ring.length-1];
  const end=last[0]===ring[0][0]&&last[1]===ring[0][1]?ring.length-1:ring.length;
  for(let i=1;i<end;i++){
    const p=w8(ring[i][0],ring[i][1]);path.lineTo(p[0],p[1]);
  }
  path.closePath();
}
function worldPathFromRings(rings){
  const path=new Path2D();
  for(const ring of rings||[])appendWorldRing(path,ring);
  return path;
}
function worldPathFromGeometry(geometry){return worldPathFromRings(geomRings(geometry));}

function vectorTransform(layer=activeVectorLayer){
  const raster=layer?.raster;if(!raster)return null;
  const scale=2**(view.zoom-Z8),k=scale/raster.scale;
  const cx=lon2x(view.lon,Z8),cy=lat2y(view.lat,Z8);
  return{
    k,
    x:mapSize.w/2-(cx-raster.cx)*scale-raster.w/2*k,
    y:mapSize.h/2-(cy-raster.cy)*scale-raster.h/2*k
  };
}

function applyVectorTransform(layer){
  const t=vectorTransform(layer);if(!t)return;
  layer.canvas.style.transform='matrix('+t.k+',0,0,'+t.k+','+t.x+','+t.y+')';
}

function vectorCoversViewport(layer,pad=24){
  const t=vectorTransform(layer),raster=layer?.raster;if(!t||!raster)return false;
  return t.x<=-pad&&t.y<=-pad&&
    t.x+raster.w*t.k>=mapSize.w+pad&&
    t.y+raster.h*t.k>=mapSize.h+pad;
}

function findCachedVectorLayer(pad=24){
  const scale=2**(view.zoom-Z8);
  return vectorLayers
    .filter(layer=>layer.version===vectorVersion&&vectorCoversViewport(layer,pad))
    .sort((a,b)=>
      Math.abs(Math.log2(scale/a.raster.scale))-Math.abs(Math.log2(scale/b.raster.scale))||
      b.lastUsed-a.lastUsed
    )[0]||null;
}

function activateVectorLayer(layer){
  if(!layer||layer===activeVectorLayer){if(layer)applyVectorTransform(layer);return;}
  activeVectorLayer.canvas.classList.remove('active');
  layer.canvas.classList.add('active');
  activeVectorLayer=layer;layer.lastUsed=++vectorUseCounter;
  applyVectorTransform(layer);
}

function updateVectorTransform(){
  if(activeVectorLayer.version!==vectorVersion||!vectorCoversViewport(activeVectorLayer)){
    const cached=findCachedVectorLayer();
    if(cached)activateVectorLayer(cached);
  }
  applyVectorTransform(activeVectorLayer);
}

function vectorBufferScale(){
  const area=mapSize.w*mapSize.h;
  if(area>3_000_000)return 1.2;
  if(area>2_000_000)return 1.25;
  return 1.3;
}

function vectorPixelRatio(w,h){
  const cap=Math.min(devicePixelRatio||1,VECTOR_DPR_CAP);
  return Math.max(.75,Math.min(cap,Math.sqrt(VECTOR_MAX_PIXELS/(w*h))));
}

function vectorRasterIsCurrent(layer){
  const raster=layer?.raster;if(!raster||layer.version!==vectorVersion)return false;
  return Math.abs(raster.scale-2**(view.zoom-Z8))<1e-8&&
    Math.abs(raster.cx-lon2x(view.lon,Z8))<1e-5&&
    Math.abs(raster.cy-lat2y(view.lat,Z8))<1e-5&&
    raster.viewportW===mapSize.w&&raster.viewportH===mapSize.h;
}

function nextVectorRenderLayer(){
  if(!activeVectorLayer.raster)return activeVectorLayer;
  const inactive=vectorLayers.filter(layer=>layer!==activeVectorLayer);
  const reusable=inactive.find(layer=>!layer.raster||layer.version!==vectorVersion);
  if(reusable)return reusable;
  const scale=activeVectorLayer.raster.scale;
  return inactive.sort((a,b)=>
    Math.abs(Math.log2(a.raster.scale/scale))-Math.abs(Math.log2(b.raster.scale/scale))||
    a.lastUsed-b.lastUsed
  )[0];
}

function renderVectorNow(){
  if(!vectorReady||!countryWorldPath)return;
  if(vectorRenderTimer){clearTimeout(vectorRenderTimer);vectorRenderTimer=0;}

  const layer=nextVectorRenderLayer(),canvas=layer.canvas,ctx=layer.ctx;
  const bufferScale=vectorBufferScale();
  const w=Math.ceil(mapSize.w*bufferScale),h=Math.ceil(mapSize.h*bufferScale);
  const dpr=vectorPixelRatio(w,h);
  const pw=Math.max(1,Math.round(w*dpr)),ph=Math.max(1,Math.round(h*dpr));
  if(canvas.width!==pw||canvas.height!==ph){
    canvas.width=pw;canvas.height=ph;
    canvas.style.width=w+'px';canvas.style.height=h+'px';
  }

  const scale=2**(view.zoom-Z8),cx=lon2x(view.lon,Z8),cy=lat2y(view.lat,Z8);
  const a=dpr*scale,x=dpr*(w/2-cx*scale),y=dpr*(h/2-cy*scale);
  ctx.setTransform(1,0,0,1,0,0);
  ctx.globalAlpha=1;
  ctx.globalCompositeOperation='source-over';
  ctx.clearRect(0,0,pw,ph);

  if(S.dim){
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.fillStyle='rgba(49,40,38,.18)';
    ctx.fillRect(0,0,w,h);
    ctx.globalCompositeOperation='destination-out';
    ctx.fillStyle='#000';
    ctx.setTransform(a,0,0,a,x,y);
    ctx.fill(countryWorldPath,'evenodd');
    ctx.globalCompositeOperation='source-over';
  }

  ctx.setTransform(a,0,0,a,x,y);
  ctx.lineJoin='round';ctx.lineCap='round';

  if(S.frontLine&&occupiedWorldPath){
    ctx.fillStyle='rgba(224,52,42,.1632)';
    ctx.strokeStyle='rgba(150,25,20,.3936)';
    ctx.lineWidth=1.15/scale;
    ctx.fill(occupiedWorldPath,'evenodd');ctx.stroke(occupiedWorldPath);
  }

  if(S.alarmFill){
    if(alarmWorldPaths.yellowPartial){
      ctx.fillStyle='rgba(235,175,35,.14)';ctx.strokeStyle='rgba(186,126,12,.55)';
      ctx.lineWidth=.7/scale;
      ctx.fill(alarmWorldPaths.yellowPartial,'evenodd');ctx.stroke(alarmWorldPaths.yellowPartial);
    }
    if(alarmWorldPaths.yellowFull){
      ctx.fillStyle='rgba(235,175,35,.28)';ctx.strokeStyle='rgba(186,126,12,.78)';
      ctx.lineWidth=.85/scale;
      ctx.fill(alarmWorldPaths.yellowFull,'evenodd');ctx.stroke(alarmWorldPaths.yellowFull);
    }
    if(alarmWorldPaths.yellowOblast){
      ctx.strokeStyle='rgb(183,119,0)';ctx.lineWidth=1.15/scale;
      ctx.stroke(alarmWorldPaths.yellowOblast);
    }
    if(alarmWorldPaths.redPartial){
      ctx.fillStyle='rgba(203,42,32,.12)';ctx.strokeStyle='rgba(178,70,62,.48)';
      ctx.lineWidth=.7/scale;
      ctx.fill(alarmWorldPaths.redPartial,'evenodd');ctx.stroke(alarmWorldPaths.redPartial);
    }
    if(alarmWorldPaths.redFull){
      ctx.fillStyle='rgba(203,42,32,.24)';ctx.strokeStyle='rgba(178,70,62,.72)';
      ctx.lineWidth=.85/scale;
      ctx.fill(alarmWorldPaths.redFull,'evenodd');ctx.stroke(alarmWorldPaths.redFull);
    }
    if(alarmWorldPaths.redOblast){
      ctx.strokeStyle='rgb(178,28,20)';ctx.lineWidth=1.15/scale;
      ctx.stroke(alarmWorldPaths.redOblast);
    }
  }

  ctx.setTransform(1,0,0,1,0,0);
  layer.raster={cx,cy,scale,w,h,viewportW:mapSize.w,viewportH:mapSize.h};layer.version=vectorVersion;
  layer.lastUsed=++vectorUseCounter;
  activateVectorLayer(layer);
}

function queueVectorRender(force=false){
  if(!vectorReady)return;
  if(force){renderVectorNow();return;}
  updateVectorTransform();
  if(activeVectorLayer.version!==vectorVersion||!vectorCoversViewport(activeVectorLayer)){
    renderVectorNow();return;
  }
  if(vectorRasterIsCurrent(activeVectorLayer)){
    if(vectorRenderTimer){clearTimeout(vectorRenderTimer);vectorRenderTimer=0;}
    return;
  }
  if(vectorRenderTimer)clearTimeout(vectorRenderTimer);
  vectorRenderTimer=setTimeout(()=>{vectorRenderTimer=0;renderVectorNow();},VECTOR_IDLE_MS);
}

function rebuildAlarmPaths(force=false){
  const states=adm2.map(a=>{
    const coverage=raionStatus(a),level=raionAlertLevel(a);
    return coverage!=='none'&&level?level+'-'+coverage:'none';
  });
  const oblastStates=adm1.map(a=>a.ua&&oblastStatus(a.ua)==='A'?(oblastFullAlertLevel(a.ua)||'red'):'none');
  const signature=states.join('|')+'||'+oblastStates.join('|');
  if(!force&&signature===alarmPathSignature)return false;

  const paths={
    redFull:new Path2D(),redPartial:new Path2D(),redOblast:new Path2D(),
    yellowFull:new Path2D(),yellowPartial:new Path2D(),yellowOblast:new Path2D()
  };
  const has={redFull:false,redPartial:false,redOblast:false,yellowFull:false,yellowPartial:false,yellowOblast:false};
  for(let i=0;i<adm2.length;i++){
    const key=states[i]==='red-full'?'redFull'
      :states[i]==='red-partial'?'redPartial'
      :states[i]==='yellow-full'?'yellowFull'
      :states[i]==='yellow-partial'?'yellowPartial':'';
    if(key){paths[key].addPath(adm2[i].path);has[key]=true;}
  }
  for(let i=0;i<adm1.length;i++){
    const key=oblastStates[i]==='red'?'redOblast':oblastStates[i]==='yellow'?'yellowOblast':'';
    if(key){paths[key].addPath(adm1[i].path);has[key]=true;}
  }
  alarmWorldPaths=Object.fromEntries(Object.keys(paths).map(key=>[key,has[key]?paths[key]:null]));
  alarmPathSignature=signature;
  return true;
}

function currentVectorStyleSignature(){
  return Number(S.alarmFill)+':'+Number(S.frontLine)+':'+Number(S.dim);
}

function buildVector(){
  countryWorldPath=uaBorderGeom
    ? worldPathFromGeometry(uaBorderGeom)
    : worldPathFromRings([UA,CRIMEA]);
  occupiedWorldPath=worldPathFromRings(occRings);
  for(const region of adm2){region.path=worldPathFromGeometry(region.g);delete region.g;}
  for(const oblast of adm1){oblast.path=worldPathFromGeometry(oblast.g);delete oblast.g;}
  uaBorderGeom=null;
  rebuildAlarmPaths(true);
  vectorStyleSignature=currentVectorStyleSignature();
  vectorReady=true;renderVectorNow();
  console.log('[map] vector canvas built:',{districts:adm2.length,oblasts:adm1.length});
  $('#lgOcc').style.background='repeating-linear-gradient(45deg,rgba(224,52,42,.6) 0 3px,rgba(224,52,42,.2) 3px 6px)';
}

/* ═════ paintAlarms — реальні дані ═════ */
/* ═════ paintAlarms — три рівні: область / район / громада ═════ */

function paintAlarms(){
  if(!mapDataReady||!vectorReady)return;
  const pathsChanged=rebuildAlarmPaths();
  const style=currentVectorStyleSignature();
  if(pathsChanged||style!==vectorStyleSignature){
    vectorStyleSignature=style;
    vectorVersion++;
    queueVectorRender(true);
  }
}

/* ═════ цілі ═════ */
const TARGET_ICON_PX=128;
const targetIcons=new Map();

async function loadTargetIcons(){
  await Promise.all(TYPES.map(t=>new Promise(resolve=>{
    const img=new Image();img.decoding='async';
    img.onload=()=>{
      const c=document.createElement('canvas'),ctx=c.getContext('2d',{alpha:true});
      c.width=TARGET_ICON_PX;c.height=TARGET_ICON_PX;
      // діагональний силует (з кута в кут) після повороту на 45° має влізти в квадрат: ÷√2, довжина та сама
      const turn=-(t.nose||0)*Math.PI/180, fit=Math.abs(Math.cos(turn))+Math.abs(Math.sin(turn));
      const scale=Math.min((TARGET_ICON_PX-4)/img.naturalWidth,(TARGET_ICON_PX-4)/img.naturalHeight)/fit;
      const w=img.naturalWidth*scale,h=img.naturalHeight*scale;
      ctx.translate(TARGET_ICON_PX/2,TARGET_ICON_PX/2);ctx.rotate(turn);
      ctx.drawImage(img,-w/2,-h/2,w,h);
      ctx.setTransform(1,0,0,1,0,0);
      targetIcons.set(t.id,c);resolve();
    };
    img.onerror=()=>{console.warn('[targets] Не вдалося завантажити',t.f);resolve();};
    img.src=iconURL(t);
  })));
}

function spawn(quiet){
  const t=pick(TYPES.filter(x=>!x.noDemo));
  let lo,la,hd,r=Math.random();
  if(t.role==='avia'||t.id==='kab'||t.id==='fpv'||t.id==='molnia'){
    const edge=occRings[0]?.length ? occRings[0] : SPAWN_EDGE;
    const f=edge[(Math.random()*edge.length)|0];
    lo=f[0]+rnd(0.3,1.5);la=f[1]+rnd(-0.5,0.5);hd=rnd(235,305);
  }else if(r<0.42){
    lo=rnd(30.4,39.6);
    la=52.5;
    hd=rnd(150,215);
  }
  else if(r<0.76){
    lo=40.4;
    la=rnd(47.8,51.6);
    hd=rnd(230,292);
  }
  else{
    lo=rnd(30.4,36.6);
    la=44.3;
    hd=rnd(340,395)%360;
  }
  const tg={
    t,lo,la,hd,sp:rnd(t.sp[0],t.sp[1]),
    alt:Math.round(rnd(t.alt[0],t.alt[1])/50)*50,
    born:performance.now(),
    wx:lon2x(lo,Z8),wy:lat2y(la,Z8),
    cos:Math.cos(hd*Math.PI/180),sin:Math.sin(hd*Math.PI/180)
  };
  targets.push(tg);summaryDirty=true;
  if(!quiet&&S.sound&&t.role==='msl')beep(t.id==='ball'?520:380);
}

function renderTargetSummary(){
  if(!summaryDirty)return;
  let n=0,by={uav:0,msl:0,kab:0};
  for(const tg of targets){
    if(S.off.has(tg.t.id))continue;
    n++;by[tg.t.role]++;
  }
  if($('#totN').textContent!==String(n))$('#totN').textContent=n;
  const html=Object.keys(ROLE).map(r=>
    '<span class="chip"><i style="background:'+ROLE[r][1]+'"></i>'+ROLE[r][0]+' <b>'+by[r]+'</b></span>').join('');
  if($('#chips').innerHTML!==html)$('#chips').innerHTML=html;
  summaryDirty=false;
}

function paintTargets(){
  renderTargetSummary();
  targetCtx.setTransform(1,0,0,1,0,0);
  targetCtx.clearRect(0,0,targetCanvas.width,targetCanvas.height);
  targetCtx.imageSmoothingEnabled=true;
  targetCtx.imageSmoothingQuality='medium';

  const scale=2**(view.zoom-Z8);
  const ox=mapSize.w/2-lon2x(view.lon,Z8)*scale,oy=mapSize.h/2-lat2y(view.lat,Z8)*scale;
  const sx=lo=>lon2x(lo,Z8)*scale+ox, sy=la=>lat2y(la,Z8)*scale+oy;
  const px=Math.round(30*S.size),margin=px;
  let selectedX=0,selectedY=0,selectedVisible=false;

  /* Ліній і точки призначення не малюємо — лише самі цілі. */

  for(const tg of targets){
    if(S.off.has(tg.t.id))continue;
    const x=tg.wx*scale+ox,y=tg.wy*scale+oy;
    if(tg===selectedTarget){selectedX=x;selectedY=y;selectedVisible=true;}
    if(x<-margin||x>mapSize.w+margin||y<-margin||y>mapSize.h+margin)continue;
    const icon=targetIcons.get(tg.t.id);if(!icon)continue;
    const cos=tg.cos*targetDpr,sin=tg.sin*targetDpr;
    const baseAlpha=tg.lost?.45:tg.approx?.82:1;
    if(tg.real&&tg.count>1){
      // Група з N цілей — N повних іконок одна за одною по курсу (як летять насправді),
      // інтервал ~7 км, але не тісніше за саму іконку; трохи врозкид, щоб не стояли під лінійку.
      const n=Math.min(tg.count,GROUP_MAX_ICONS),kmPx=256*2**Z8/(40075*Math.cos(tg.la*Math.PI/180))*scale;
      const gap=Math.max(px*1.05,7*kmPx),seed=tg.seed??=idSeed(tg.markerId);
      for(let j=n-1;j>=1;j--){
        const side=Math.sin(seed*3+j*2.4)*gap*.35;
        const cx=x-tg.sin*gap*j+tg.cos*side, cy=y+tg.cos*gap*j+tg.sin*side;
        targetCtx.globalAlpha=baseAlpha;
        targetCtx.setTransform(cos,sin,-sin,cos,cx*targetDpr,cy*targetDpr);
        targetCtx.drawImage(icon,-px/2,-px/2,px,px);
      }
      targetCtx.setTransform(1,0,0,1,0,0);
    }
    targetCtx.globalAlpha=baseAlpha;
    targetCtx.setTransform(cos,sin,-sin,cos,x*targetDpr,y*targetDpr);
    targetCtx.drawImage(icon,-px/2,-px/2,px,px);
    targetCtx.setTransform(1,0,0,1,0,0);
    targetCtx.globalAlpha=1;
    if(tg.count>GROUP_MAX_ICONS){
      const bx=(x+px*.36)*targetDpr,by=(y-px*.36)*targetDpr,r=Math.max(7,8*S.size)*targetDpr;
      targetCtx.beginPath();targetCtx.arc(bx,by,r,0,Math.PI*2);
      targetCtx.fillStyle=tg.t.c;targetCtx.fill();
      targetCtx.strokeStyle='oklch(0.995 0.003 70)';targetCtx.lineWidth=1.3*targetDpr;targetCtx.stroke();
      targetCtx.fillStyle='#fff';targetCtx.textAlign='center';targetCtx.textBaseline='middle';
      targetCtx.font='700 '+(10*S.size*targetDpr).toFixed(0)+'px JetBrains Mono,monospace';
      targetCtx.fillText(String(tg.count),bx,by+.5*targetDpr);
      targetCtx.textBaseline='alphabetic';
    }
  }

  targetCtx.setTransform(1,0,0,1,0,0);
  const tip=$('#targetTip');
  if(!S.labels||!selectedTarget||S.off.has(selectedTarget.t.id)||!selectedVisible||
     selectedX<-margin||selectedX>mapSize.w+margin||selectedY<-margin||selectedY>mapSize.h+margin){
    tip.hidden=true;
  }else{
    const label=tip.querySelector('b');if(label.textContent!==selectedTarget.t.n)label.textContent=selectedTarget.t.n;
    const meta=tip.querySelector('.tt-meta');
    const speed=selectedTarget.real&&!selectedTarget.still&&selectedTarget.sp>=1?Math.round(selectedTarget.marker?.cruiseKmh||selectedTarget.sp)+' км/год':'швидкість невідома';
    const hd=selectedTarget.real&&selectedTarget.vh!=null?selectedTarget.vh:selectedTarget.hd;
    const course=selectedTarget.marker?.loiter&&!selectedTarget.lost?'кружляє':selectedTarget.real&&!selectedTarget.still&&Number.isFinite(hd)?'курс '+Math.round(hd)+'° ('+['пн','пн-сх','сх','пд-сх','пд','пд-зх','зх','пн-зх'][Math.round(((hd%360)+360)%360/45)%8]+')'+(selectedTarget.marker?.fpvInward&&!selectedTarget.dest?' від ЛБЗ':''):'курс невідомий';
    const parts=[speed,course];
    if(selectedTarget.approx)parts.push('позиція орієнтовна');
    if(selectedTarget.count>1)parts.push(selectedTarget.count+' цілей');
    if(selectedTarget.lost)parts.push('втрачено зв’язок');
    if(selectedTarget.dest?.label)parts.push('курс на '+selectedTarget.dest.label);
    const text=parts.join(' · ');
    if(meta.textContent!==text)meta.textContent=text;
    tip.style.setProperty('--tc',selectedTarget.t.c);
    tip.hidden=false;
    const w=tip.offsetWidth,h=tip.offsetHeight;
    let tx=selectedX+px*.55+5,ty=selectedY-11;
    if(tx+w>mapSize.w-4)tx=selectedX-px*.55-5-w;
    if(tx<4)tx=4;
    if(ty<4)ty=4;
    if(ty+h>mapSize.h-4)ty=mapSize.h-h-4;
    tip.style.transform='translate3d('+tx.toFixed(1)+'px,'+ty.toFixed(1)+'px,0)';
  }
}

let lastTargetPaint=0,targetPaintTimer=0;
function renderTargets(force=false){
  const now=performance.now(),elapsed=now-lastTargetPaint;
  if(!force&&elapsed<SAME_FRAME_MS)return;
  const wait=TARGET_FRAME_MS-elapsed;
  if(!force&&wait>1){
    if(!targetPaintTimer)targetPaintTimer=setTimeout(()=>{targetPaintTimer=0;renderTargets(true);},wait);
    return;
  }
  if(targetPaintTimer){clearTimeout(targetPaintTimer);targetPaintTimer=0;}
  lastTargetPaint=now;paintTargets();
}

const GROUP_MAX_ICONS=8;
const SPEEDUP=42,REAL_MAX_OVERSHOOT_KM=80,PURSUIT_LEAD_S=25,SNAP_GAP_KM=60;
/* «Нишпорення» по курсу: реальна ціль не летить по лінійці — траєкторія плавно гуляє вбік
   (дві хвилі з різним періодом, фаза своя для кожної цілі), ніс іде за фактичним рухом.
   amp — км убік, per — км шляху на одну хвилю, turn — макс. °/с повороту носа. */
/* Без штучної змійки: ціль летить лише вперед по носу, поворот — дугою з обмеженою кутовою швидкістю. */
const FLIGHT_FEEL={
  uav:{amp:[0,0],per:[1,1],turn:14},
  msl:{amp:[0,0],per:[1,1],turn:18},
  kab:{amp:[0,0],per:[1,1],turn:30},
};
function flightFeel(tg){ return tg.t.id==='kab'?FLIGHT_FEEL.kab:FLIGHT_FEEL[tg.t.role]||FLIGHT_FEEL.uav; }
function idSeed(id){ let h=2166136261; for(const c of String(id||''))h=Math.imul(h^c.charCodeAt(0),16777619); return (h>>>0)/4294967296*Math.PI*2; }
/** Бокове зміщення від осі шляху (км) на момент tMs: фаза від абсолютного часу, тож нова база з сервера не смикає ціль убік. */
function weaveKm(tg,tMs){
  if(!tg.sp)return 0;
  const f=flightFeel(tg),km=tMs/3600000*tg.sp,s=tg.seed??=idSeed(tg.markerId);
  return f.amp[0]*Math.sin(km/f.per[0]*Math.PI*2+s)+f.amp[1]*Math.sin(km/f.per[1]*Math.PI*2+s*2.3);
}
/** Кут змійки відносно осі шляху (°) — щоб нова ціль з'являлась носом уздовж своєї траєкторії. */
function weaveAngle(tg,tMs){
  if(!tg.sp)return 0;
  const dKm=0.5,dMs=dKm/tg.sp*3600000;
  return Math.atan2(weaveKm(tg,tMs+dMs)-weaveKm(tg,tMs),dKm)*180/Math.PI;
}
let snapTargetsUntil=0;
let last=performance.now(),lastStep=0;
function loop(now){
  requestAnimationFrame(loop);
  if(TARGET_FRAME_MS&&now-lastStep<TARGET_FRAME_MS)return;
  const dt=Math.min(now-last,250);last=now;lastStep=now;
  const hrs=dt/3600000*SPEEDUP;
  for(let i=targets.length-1;i>=0;i--){
    const tg=targets[i];
    if(tg.real){
      // Позицію рахуємо від останньої серверної точки в реальному часі.
      const anchor={lat:tg.anchorLa,lon:tg.anchorLo};
      const ageH=Math.max(0,serverNow()-tg.anchorAt)/3600000;
      const travelled=tg.lost||tg.estimated||tg.still?0:ageH*tg.sp;
      let pt=anchor,course=tg.hd;
      // Ракета/КАБ на точці призначення — це удар: далі не летить.
      // Дрон після останньої точки летить далі тим самим курсом, доки не мине 15 хв тиші (тоді сервер його прибере).
      // як на сервері (walk): після пункту вдвічі повільніше і не далі за 25 км, без пункту — 8 км;
      // інакше маркер відлітає, а нова серверна точка опиняється позаду — і ціль «сама» розвертається
      const cityPart=/,/.test(String(tg.dest&&tg.dest.label||''));
      const overCap=(tg.marker&&tg.marker.loiter)?0:tg.t.id==='fpv'||tg.t.id==='molnia'?12:tg.t.role==='msl'||tg.t.id==='kab'||cityPart?2:25;
      // сервер каже, скільки ціль ще може пролетіти за останньою точкою (overLeft): нова база не дає їй знову «повних» 25 км
      const restKm=tg.marker&&Number.isFinite(tg.marker.overLeft)?tg.marker.overLeft:null;
      const axisAt=(trav)=>{
        if(tg.path&&tg.path.length)return walkPath(anchor,tg.path,trav,tg.hd,overCap,0.5);
        if(trav<=0)return{pt:anchor,course:tg.hd};
        const cap=restKm!=null?Math.min(overCap,restKm):Math.min(overCap,tg.marker&&tg.marker.textCourse?overCap:8);
        return{pt:destPoint(anchor,tg.hd,Math.min(cap,trav)),course:tg.hd};
      };
      ({pt,course}=axisAt(travelled));
      // справжня ціль уже «стала» (переліт за точкою вичерпано): маркер долітає до неї й стоїть — без нишпорення вбік
      // і без розвороту назад (раніше маркер повз далі на 30% швидкості, а за 40 км розвертався до точки)
      // кружляє (кругова стрілка на карті, «кружляє над Запоріжжям»): коло ~4 км навколо точки, доки не прийде новий курс
      const loiter=Boolean(tg.marker&&tg.marker.loiter&&!tg.lost);
      if(loiter){const R=4,ang=(serverNow()/3600000*Math.min(250,Math.max(100,tg.sp||200))/R*180/Math.PI)%360;pt=destPoint(anchor,ang,R);course=(ang+90)%360;}
      const parked=!loiter&&travelled>0&&haversineKm(pt,axisAt(travelled+0.5).pt)<0.05;
      const flying=loiter||(travelled>0&&!parked);
      const sNow=serverNow();
      const axisPt=pt;
      if(flying&&!loiter)pt=destPoint(axisPt,course+90,weaveKm(tg,sNow));
      const cur={lat:tg.la,lon:tg.lo};
      const gap=tg.vh==null?Infinity:haversineKm(cur,pt);
      const feel=flightFeel(tg);
      // Поворот як у літака в крені: кутова швидкість плавно набирається і спадає,
      // а не «ривок на максимум — різка зупинка».
      const turnTo=(want)=>{
        const delta=((want-tg.vh+540)%360)-180;
        const wantRate=Math.max(-feel.turn,Math.min(feel.turn,delta*0.9));
        tg.turnRate=(tg.turnRate||0)+(wantRate-(tg.turnRate||0))*Math.min(1,dt/450);
        let step=tg.turnRate*dt/1000;
        if(Math.abs(step)>Math.abs(delta))step=delta;
        tg.vh=(tg.vh+step+360)%360;
      };
      if(snapTargetsUntil>now||tg.vh==null||gap>SNAP_GAP_KM){
        // перший показ або нова точка зовсім в іншому місці — ставимо одразу, носом по курсу
        tg.lo=pt.lon; tg.la=pt.lat; tg.vh=(course+360)%360; tg.turnRate=0;
      }else if(!flying&&gap<0.2){
        // стоїть на місці (немає курсу / втрачена) — не рухається, лише ніс доводимо
        turnTo(course);
      }else{
        // «Пілот»: ціль летить ЛИШЕ вперед по носу; ніс доводимо на точку трохи попереду розрахункового
        // шляху. Нова точка з каналу збоку чи позаду — ціль робить розворот дугою, а не сповзає вбік.
        const cruise=tg.sp||(tg.t.sp?tg.t.sp[0]:150);
        const lead=Math.max(1.2,cruise/3600*PURSUIT_LEAD_S);
        const aim=flying?destPoint(axisPt,course,lead):pt;
        // точка позаду (маркер трохи випередив справжню ціль) — не розвертаємось, лише пригальмовуємо, поки вона наздожене
        const back=Math.abs(((bearingTo(cur,pt)-tg.vh+540)%360)-180)>100&&gap<40;
        if(!back)turnTo(bearingTo(cur,aim));
        const along=gap*Math.cos(rad(bearingTo(cur,pt)-tg.vh));
        // відстала — наздоганяє, випередила — пригальмовує; без курсу — долітає до точки й зупиняється
        // доганяє плавно (≤×1.6), без ривків: ×5 на реактивному виглядало як телепорт (користувач 11.12)
        let kmPerS=cruise/3600*(flying?1+Math.max(-.7,Math.min(.6,along/lead)):Math.min(1.6,.6+gap/lead));
        let stepKm=kmPerS*dt/1000;
        if(!flying)stepKm=back?0:Math.min(stepKm,gap);
        const next=destPoint(cur,tg.vh,stepKm);
        tg.lo=next.lon; tg.la=next.lat;
      }
    }else{
      const r=tg.hd*Math.PI/180,cos=Math.cos(r),sin=Math.sin(r);
      tg.la+=cos*tg.sp*hrs/111;
      tg.lo+=sin*tg.sp*hrs/(111*Math.cos(tg.la*Math.PI/180));
      tg.hd+=Math.sin(now/2600+i)*0.028*(dt/16.667);
    }
    const r=(tg.real&&tg.vh!=null?tg.vh:tg.hd)*Math.PI/180;
    tg.cos=Math.cos(r);tg.sin=Math.sin(r);
    tg.wx=lon2x(tg.lo,Z8);tg.wy=lat2y(tg.la,Z8);
    const expired=!tg.real&&now-tg.born>210000;
    if(tg.lo<21||tg.lo>41.4||tg.la<43.4||tg.la>53.2||expired){
      if(selectedTarget===tg)selectedTarget=null;
      targets.splice(i,1);summaryDirty=true;
    }
  }
  renderTargets();
}

/* ═════ тривоги — реальні дані з alerts.in.ua ═════ */
const dur=t=>{const s=Math.max(0,(Date.now()-t)/1000|0),h=s/3600|0;
  // Тривоги на окупованих територіях тривають роками: «1709 дн.», а не «41021:08:50».
  if(h>=48){const d=h/24|0;return d>=365?(d/365|0)+' р. '+(d%365)+' дн.':d+' дн. '+(h%24)+' год';}
  return h>=1?pad(h)+':'+pad((s%3600)/60)+':'+pad(s%60):pad(s/60)+':'+pad(s%60);};




function tickAlarms(){
  $$('#aList .st [data-s]').forEach(e=>e.textContent='· '+dur(+e.dataset.s));
  const active=getAlerts();
  const times=[...active.values()].filter(a=>a.level === 'oblast').map(a=>a.startedAt.getTime()).sort((a,b)=>a-b);
  $('#aLong').textContent=times.length?'найдовша '+dur(times[0]):'';
}

/* ═════ pollAlerts — замість shuffleAlarms ═════ */
/* ═════ тривоги — область / район / громада ═════ */

function renderAlarmPanel(){
  const summary = alarmSummary();

  // Кількість областей, де є повна або часткова тривога
  const affectedOblasts = summary.countFull + summary.countPartial;
  const redOblasts = Number.isFinite(summary.countRed) ? summary.countRed : affectedOblasts;
  const yellowOblasts = Number.isFinite(summary.countYellow) ? summary.countYellow : 0;

  // Велике число у вкладці «Тривоги»
  const bigNumber = $('#aBig');
  if (bigNumber) bigNumber.textContent = affectedOblasts;

  // Маленьке число біля вкладки «Тривоги»
  const tabNumber = $('#tabN');
  if (tabNumber) tabNumber.textContent = affectedOblasts;

  const alarmSubtitle = $('#aSub');
  if (alarmSubtitle) {
    alarmSubtitle.textContent = affectedOblasts
      ? `червоних: ${redOblasts} · жовтих: ${yellowOblasts}`
      : 'областей під тривогою';
  }

  const alarmTab = document.querySelector('.tab[data-pane="alarms"]');
  if (alarmTab) {
    alarmTab.dataset.hot = String(affectedOblasts > 0);
    alarmTab.dataset.level = redOblasts > 0 ? 'red' : yellowOblasts > 0 ? 'yellow' : 'none';
  }

  const activeOblasts = summary.oblasts
    .filter(o => o.status !== 'N')
    .sort((a, b) => a.title.localeCompare(b.title, 'uk'));

  const calmOblasts = summary.oblasts
    .filter(o => o.status === 'N')
    .sort((a, b) => a.title.localeCompare(b.title, 'uk'));

  const activeList = $('#aList');
  if (activeList) {
    activeList.innerHTML = activeOblasts.length
      ? activeOblasts.map(o => {
          const details = summary.raionAlarms
            .concat(summary.hromadaAlarms)
            .filter(a => a.oblast === o.title).length;
          const level = o.alertLevel === 'yellow' ? 'yellow' : 'red';
          const levelLabel = level === 'yellow' ? 'жовта' : 'червона';
          const label = o.status === 'A'
            ? levelLabel
            : `${levelLabel} · ${details}`;

          return `
            <li class="on" data-level="${level}" data-go="${esc(o.title)}">
              <span class="fl"></span>
              <span class="nm">${esc(o.title)}</span>
              <span class="st">${label} <span class="mono" data-s="${o.startedAt ? o.startedAt.getTime() : Date.now()}"></span></span>
            </li>
          `;
        }).join('')
      : `
        <li style="padding-left:0;color:var(--ink-3);font-size:.875rem">
          Тривог немає. Тихо по всій країні.
        </li>
      `;
  }

  const calmList = $('#cList');
  if (calmList) {
    calmList.innerHTML = calmOblasts.map(o => `
      <li class="calm" data-go="${esc(o.title)}">
        <span class="fl"></span>
        <span class="nm">${esc(o.title)}</span>
        <span class="st">відбій</span>
      </li>
    `).join('');
  }
}

async function pollAlerts(){
 try{
 await fetchAlerts();
 }catch(e){
 console.warn('[pollAlerts] error',e);
 return;
 }

 const err=getError();
 const badge=$('#apiState');
 if(badge){
   if(err) badge.textContent=err==='token'?'ТОКЕН':err==='ratelimit'?'ЛІМІТ':'ОФЛАЙН';
   else badge.textContent='ONLINE';
   badge.dataset.state=err||'ok';
 }
 if(err==='token'||err==='ratelimit')console.warn('[alerts]',err);

  const {started}=diffAlarms();
  if(S.sound&&started.length)beep(300);

 paintAlarms();
 renderAlarmPanel();
}

/* ═════ звук ═════ */
let ac;
function beep(f){
  try{
    ac=ac||new (window.AudioContext||window.webkitAudioContext)();
    if(ac.state==='suspended')ac.resume();
    const o=ac.createOscillator(),g=ac.createGain();
    o.type='sine';o.frequency.value=f;
    g.gain.setValueAtTime(0.0001,ac.currentTime);
    g.gain.exponentialRampToValueAtTime(0.07,ac.currentTime+0.02);
    g.gain.exponentialRampToValueAtTime(0.0001,ac.currentTime+0.35);
    o.connect(g);g.connect(ac.destination);o.start();o.stop(ac.currentTime+0.36);
  }catch(e){}
}

/* ═════ UI ═════ */
function buildTypes(){
  let html='',cat='';
  for(const t of TYPES){
    if(t.cat!==cat){cat=t.cat;html+='<li class="cat eyebrow">'+cat+'</li>';}
    html+='<li><button class="chk" role="checkbox" aria-checked="true" data-t="'+t.id+'">'+
      '<img class="gl" src="'+iconURL(t)+'" alt="">'+
      '<span class="nm">'+t.n+'</span><span class="box"></span></button></li>';
  }
  $('#typeList').innerHTML=html;
}
function sync(){
  $$('.sw').forEach(b=>b.setAttribute('aria-checked',String(S[b.dataset.p])));
  $$('.chk').forEach(b=>b.setAttribute('aria-checked',String(!S.off.has(b.dataset.t))));
  $('#rSize').value=S.size;
  $('#vSize').textContent=S.size.toFixed(1).replace('.',',')+'×';
  if(selectedTarget&&S.off.has(selectedTarget.t.id))selectedTarget=null;
  saveSettings();
  summaryDirty=true;renderTargets(true);paintAlarms();
}
let toastT;
function toast(m){const e=$('#toast');e.textContent=m;e.classList.add('on');
  clearTimeout(toastT);toastT=setTimeout(()=>e.classList.remove('on'),2800);}
function setBase(b){
  if(base===b)return;base=b;tileErr=0;
  for(const [,L] of levels)L.el.remove();
  levels.clear();
  $$('.basemaps button').forEach(x=>x.setAttribute('aria-pressed',String(x.dataset.bm===b)));
  drawTiles();
}
function flyTo(lat,lon,zoom){
  const s={...view},e={lat,lon,zoom:zoom==null?view.zoom:zoom},t0=performance.now(),D=620;
  (function step(t){
    const k=Math.min(1,(t-t0)/D),p=1-Math.pow(1-k,4);
    view.lat=s.lat+(e.lat-s.lat)*p;view.lon=s.lon+(e.lon-s.lon)*p;view.zoom=s.zoom+(e.zoom-s.zoom)*p;
    renderMapFrame();
    if(k<1)requestAnimationFrame(step);else{drawTiles();queueVectorRender();}
  })(t0);
}
let redrawQueued=false;
function renderMapFrame(){clampView();positionMapLayers();renderTargets();queueTileDraw();queueVectorRender();}
function redrawMap(){if(redrawQueued)return;redrawQueued=true;requestAnimationFrame(()=>{redrawQueued=false;renderMapFrame();});}
function zoomAt(dz,px,py){
  const [w,h]=size();
  if(px==null){px=w/2;py=h/2;}
  const nz=Math.max(minViewZoom(),Math.min(MAXZ,view.zoom+dz));
  if(Math.abs(nz-view.zoom)<1e-9)return;
  const [la,lo]=latlngAt(px,py);
  view.zoom=nz;
  view.lon=x2lon(lon2x(lo,nz)-(px-w/2),nz);
  view.lat=y2lat(lat2y(la,nz)-(py-h/2),nz);
  redrawMap();
}

(function(){
  const el=$('#mapwrap');const pts=new Map();let lastD=0;
  el.addEventListener('pointerdown',e=>{
    if(e.target.closest('.pill'))return;
    const allowed=e.pointerType==='touch'||(e.pointerType==='mouse'&&(e.button===0||e.button===2));
    if(!allowed){e.preventDefault();return;}
    e.preventDefault();
    el.setPointerCapture(e.pointerId);pts.set(e.pointerId,{x:e.clientX,y:e.clientY});
    el.classList.add('drag');
  });
  el.addEventListener('pointermove',e=>{
    if(!pts.has(e.pointerId))return;
    const p=pts.get(e.pointerId),dx=e.clientX-p.x,dy=e.clientY-p.y;
    p.x=e.clientX;p.y=e.clientY;
    if(pts.size===1){
      const z=view.zoom;
      view.lon=x2lon(lon2x(view.lon,z)-dx,z);
      view.lat=y2lat(Math.max(1,lat2y(view.lat,z)-dy),z);
      redrawMap();
    }else if(pts.size===2){
      const v=[...pts.values()],d=Math.hypot(v[0].x-v[1].x,v[0].y-v[1].y);
      if(lastD){const r=el.getBoundingClientRect();
        zoomAt(Math.log2(d/lastD),(v[0].x+v[1].x)/2-r.left,(v[0].y+v[1].y)/2-r.top);}
      lastD=d;
    }
  });
  const up=e=>{if(!pts.has(e.pointerId))return;pts.delete(e.pointerId);if(pts.size<2)lastD=0;if(!pts.size){el.classList.remove('drag');drawTiles();renderTargets(true);queueVectorRender();}};
  el.addEventListener('pointerup',up);el.addEventListener('pointercancel',up);
  el.addEventListener('contextmenu',e=>e.preventDefault());
  el.addEventListener('auxclick',e=>e.preventDefault());
  el.addEventListener('wheel',e=>{e.preventDefault();const r=el.getBoundingClientRect();
    zoomAt(-e.deltaY*(e.deltaMode===1?0.05:0.0022),e.clientX-r.left,e.clientY-r.top);},{passive:false});
  el.addEventListener('dblclick',e=>{const r=el.getBoundingClientRect();zoomAt(1,e.clientX-r.left,e.clientY-r.top);});
})();

document.addEventListener('click',e=>{
  const tab=e.target.closest('.tab');
  if(tab){$$('.tab').forEach(t=>t.setAttribute('aria-selected',String(t===tab)));
    $$('.pane').forEach(p=>p.toggleAttribute('data-on',p.dataset.pane===tab.dataset.pane));
    return;}
  const sw=e.target.closest('.sw');
  if(sw){S[sw.dataset.p]=!S[sw.dataset.p];sync();if(sw.dataset.p==='sound'&&S.sound)beep(440);return;}
  const chk=e.target.closest('.chk');
  if(chk){const id=chk.dataset.t;S.off.has(id)?S.off.delete(id):S.off.add(id);sync();return;}
  if(e.target.closest('#reset')){Object.assign(S,DEF);S.off=new Set();sync();toast('Налаштування скинуто');return;}
  const bm=e.target.closest('.basemaps button');if(bm){setBase(bm.dataset.bm);return;}
  if(e.target.closest('#zin')){zoomAt(1);return;}
  if(e.target.closest('#zout')){zoomAt(-1);return;}
  if(e.target.closest('#home')){flyTo(48.55,31.4,6.1);return;}
  if(e.target.closest('#openSupport')){$('#dSupport').showModal();return;}
  if(e.target.closest('#closeSupport')){$('#dSupport').close();return;}
  const cp=e.target.closest('#copyCard');
  if(cp){if(navigator.clipboard)navigator.clipboard.writeText('4874 1000 3088 4673');
    cp.textContent='Скопійовано';setTimeout(()=>cp.textContent='Копіювати',1800);return;}

  /* Навігація по кліку на область/район */
  const go=e.target.closest('[data-go]');
  if(go){
    const n=go.dataset.go;
    /* Шукаємо в adm2 */
    const a=adm2.find(x=>x.name===n||x.oblastUa===n);
    if(a){flyTo(a.la,a.lo,Math.max(view.zoom,7.4));return;}
    /* Шукаємо в OBLAST_COORDS (повні назви API) */
    const c=OBLAST_COORDS[n];
    if(c){flyTo(c[1],c[0],Math.max(view.zoom,7.4));return;}
  }
  if(e.target.id==='dSupport')$('#dSupport').close();
});
$('#rSize').addEventListener('input',e=>{S.size=+e.target.value;
  $('#vSize').textContent=S.size.toFixed(1).replace('.',',')+'×';saveSettings();renderTargets(true);});

/* ═════ СТАРТ ═════ */
loadSettings();
measureMap();
await Promise.all([loadMapData(),loadTargetIcons()]);

buildTypes();
clampView();
buildVector();
drawTiles();
sync();

/* Перший реальний запит тривог */
await pollAlerts();

if (demoMode) for(let i = 0; i < 11; i++) spawn(true);
connectMarkers();
renderTargets(true);

let resizeQueued=false;
new ResizeObserver(()=>{
  if(resizeQueued)return;resizeQueued=true;
  requestAnimationFrame(()=>{
    resizeQueued=false;measureMap();clampView();positionMapLayers();renderTargets(true);queueTileDraw();queueVectorRender();
  });
}).observe($('#mapwrap'));

setInterval(() => {
  $('#clock').textContent = hhmm(new Date(serverNow()));
  tickAlarms();
}, 1000);

if (demoMode) setInterval(() => {
  if (targets.length < 17) spawn();
}, 5200);

/* API alerts.in.ua: 2 запити на хвилину, ліміт не перевищуємо */
setInterval(pollAlerts, 30_000);

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    // після повернення на вкладку цілі стають на місце одразу, а не «пролітають» мапою
    snapTargetsUntil = performance.now() + 1500;
    pollAlerts();
  }
});

requestAnimationFrame(loop);
setTimeout(() => $('#boot').classList.add('gone'), 1200);

})();
