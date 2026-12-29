const http=require('http'),fs=require('fs'),os=require('os'),dgram=require('dgram'),crypto=require('crypto');
let QR=null;try{QR=require('qrcode')}catch{}
const PORT=+process.env.PORT||8080, FILE=process.env.CONFIG||__dirname+'/config.json';
const newCode=()=>String(crypto.randomInt(1000,10000));
let S={x32Ip:'192.168.1.50',code:newCode(),auto:true,ceiling:0.75,devices:{},
  buses:Array.from({length:10},(_,i)=>({id:i+1,name:'Vocalist '+(i+1),fader:0,muted:true}))};
try{Object.assign(S,JSON.parse(fs.readFileSync(FILE)))}catch{}
const PIN=String(process.env.ADMIN_PIN||S.pin||'1234');
const save=()=>fs.writeFileSync(FILE,JSON.stringify(S));
const lan=Object.values(os.networkInterfaces()).flat().find(n=>n.family==='IPv4'&&!n.internal)?.address||'localhost';
const clients=new Set(); let lastSeen=0, qr='';
const link=()=>`http://${lan}:${PORT}/?code=${S.code}`;
async function makeQr(){qr=QR?await QR.toDataURL(link()):'';push()}

/* X32 OSC over UDP */
const udp=dgram.createSocket('udp4');
const str=s=>{const b=Buffer.alloc((Buffer.byteLength(s)+4)&~3);b.write(s);return b};
function osc(addr,type,v){
  const p=[str(addr),str(','+(type||''))];
  if(type){const b=Buffer.alloc(4);type==='f'?b.writeFloatBE(v):b.writeInt32BE(v);p.push(b)}
  udp.send(Buffer.concat(p),10023,S.x32Ip,()=>{});
}
const path=(id,k)=>`/bus/${String(id).padStart(2,'0')}/mix/${k}`;
udp.on('message',(m,r)=>{
  if(r.address!==S.x32Ip)return; lastSeen=Date.now();
  const end=m.indexOf(0),addr=m.toString('ascii',0,end),hit=addr.match(/^\/bus\/(\d\d)\/mix\/(fader|on)$/);
  const b=hit&&S.buses[hit[1]-1]; if(!b)return;
  const at=((end+4)&~3)+4; if(m.length<at+4)return;
  if(hit[2]==='fader')b.fader=m.readFloatBE(at);else b.muted=!m.readInt32BE(at);
  push();
});
function poll(){osc('/xremote');S.buses.forEach(b=>{osc(path(b.id,'fader'));osc(path(b.id,'on'))})}
let was=false;
setInterval(()=>{poll();const on=Date.now()-lastSeen<12000;if(on!==was){was=on;push()}},5000);

/* State sent to each phone */
function view(c){
  const x32=Date.now()-lastSeen<12000;
  if(c.admin)return{role:'admin',x32,...S,qr,link:link()};
  const d=S.devices[c.id];
  if(!d)return{role:'none',x32};
  return{role:'singer',x32,name:d.name,approved:d.approved,ceiling:S.ceiling,bus:d.approved?S.buses[d.bus-1]:null};
}
const send=(c,o)=>{const d=Buffer.from(JSON.stringify(o)),n=d.length;let h;
  if(n<126)h=Buffer.from([129,n]);else if(n<65536){h=Buffer.from([129,126,0,0]);h.writeUInt16BE(n,2)}
  else{h=Buffer.alloc(10);h[0]=129;h[1]=127;h.writeBigUInt64BE(BigInt(n),2)}
  c.sock.write(Buffer.concat([h,d]))};
const push=()=>clients.forEach(c=>send(c,view(c)));

function setFader(b,v){if(!Number.isFinite(v))return;b.fader=Math.max(0,Math.min(S.ceiling,v));osc(path(b.id,'fader'),'f',b.fader)}
function setMute(b,m){b.muted=!!m;osc(path(b.id,'on'),'i',m?0:1)}
const fails={};
function handle(c,m){
  const no=e=>send(c,{error:e});
  if(m.t==='hello'){c.id=String(m.id).slice(0,40);return send(c,view(c))}
  if(m.t==='admin'||m.t==='join'){
    const f=fails[c.ip]||(fails[c.ip]={n:0,until:0});
    if(Date.now()<f.until)return no('Too many tries. Wait one minute.');
    if(String(m.key)!==(m.t==='admin'?PIN:S.code)){if(++f.n>=5){f.n=0;f.until=Date.now()+60000}return no('Wrong code or PIN.')}
    f.n=0;
    if(m.t==='admin')c.admin=true;
    else{const name=String(m.name).replace(/[<>"'&`]/g,'').trim().slice(0,24);if(!name||!c.id)return no('Enter your name.');
      const n=Object.keys(S.devices).length;S.devices[c.id]={name,bus:n%10+1,approved:S.auto};save()}
    return push();
  }
  const d=S.devices[c.id];
  if(m.t==='leave'){delete S.devices[c.id]}
  else if(c.admin){
    const b=S.buses[m.bus-1],t=S.devices[m.id];
    if(m.t==='fader'&&b)setFader(b,+m.value);
    if(m.t==='mute'&&b)setMute(b,m.value);
    if(m.t==='rename'&&b)b.name=String(m.value).replace(/[<>"'&`]/g,'').slice(0,24)||b.name;
    if(m.t==='muteall')S.buses.forEach(x=>setMute(x,true));
    if(m.t==='ceiling'&&m.value>=0.5&&m.value<=1){S.ceiling=+m.value;S.buses.forEach(x=>x.fader>S.ceiling&&setFader(x,S.ceiling))}
    if(m.t==='x32'){S.x32Ip=String(m.value).trim();lastSeen=0;poll()}
    if(m.t==='auto')S.auto=!!m.value;
    if(m.t==='approve'&&t)t.approved=true;
    if(m.t==='assign'&&t&&b)t.bus=b.id;
    if(m.t==='kick')delete S.devices[m.id];
    if(m.t==='newcode'){S.code=newCode();save();return makeQr()}
  }else if(d?.approved){
    const b=S.buses[d.bus-1];
    if(m.t==='step')setFader(b,b.fader+(m.value>0?0.02:-0.02));
    if(m.t==='mute')setMute(b,m.value);
  }
  save();push();
}

const srv=http.createServer((q,r)=>{
  const u=q.url.split('?')[0],f={'/':['index.html','text/html'],'/manifest.json':['manifest.json','application/manifest+json'],'/icon.svg':['icon.svg','image/svg+xml']}[u];
  if(!f){r.writeHead(404);return r.end()}
  r.writeHead(200,{'Content-Type':f[1]+'; charset=utf-8'});fs.createReadStream(__dirname+'/public/'+f[0]).pipe(r);
});
/* Minimal WebSocket server, so no packages are required */
srv.on('upgrade',(q,sock)=>{
  const key=crypto.createHash('sha1').update(q.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
  const c={sock,ip:sock.remoteAddress};clients.add(c);let buf=Buffer.alloc(0);
  sock.on('data',x=>{buf=Buffer.concat([buf,x]);
    while(buf.length>=6){let n=buf[1]&127,o=2;if(n===126){n=buf.readUInt16BE(2);o=4}else if(n===127)return sock.destroy();
      if(buf.length<o+4+n)break;const mask=buf.subarray(o,o+4),data=Buffer.from(buf.subarray(o+4,o+4+n)),op=buf[0]&15;
      data.forEach((v,i)=>data[i]=v^mask[i%4]);buf=buf.subarray(o+4+n);
      if(op===8)return sock.end();if(op===1)try{handle(c,JSON.parse(data))}catch{}}});
  sock.on('close',()=>clients.delete(c));sock.on('error',()=>clients.delete(c));
});
srv.listen(PORT,()=>{console.log(`Admin and singers: http://${lan}:${PORT}`);makeQr()});
