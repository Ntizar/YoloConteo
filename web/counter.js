'use strict';

class Counter {
  constructor({onCross, categories=['persons','bicycles','cars','motorcycles','buses','trucks']} = {}) {
    this.categories = categories;
    this.onCross = onCross;
    this.linePos = .5;
    this.gates = [];
    this.setFrameSize(640,480);
    this.reset();
  }

  setFrameSize(w,h) {
    this.w = w;
    this.h = h;
  }

  // Coordenadas normalizadas. La normal (dy,-dx) apunta al interior.
  segments() {
    const gates = this.gates.length ? this.gates : [[this.linePos,0,this.linePos,1]];
    return gates.map(([a,b,c,d],i)=>{
      const x=a*this.w, y=b*this.h, dx=c*this.w-x, dy=d*this.h-y;
      const length=Math.hypot(dx,dy);
      return {id:i+1,x,y,dx,dy,length,nx:dy/length,ny:-dx/length};
    });
  }

  process(detections) {
    const segments = this.segments();
    for (const {track:t,center:[x,y],categoria} of detections) {
      const hits = [];
      for (const g of segments) {
        const dist = (x-g.x)*g.nx+(y-g.y)*g.ny;
        if (Math.abs(dist)<Math.max(2,Math.min(this.w,this.h)*.006)) continue;
        const prev = t.sides.get(g.id);
        t.sides.set(g.id,{x,y,dist,time:t.time});
        if (!prev || prev.dist*dist >= 0 || t.time-prev.time>1000) continue;
        const f = prev.dist/(prev.dist-dist);
        const u = ((prev.x+f*(x-prev.x)-g.x)*g.dx +
                   (prev.y+f*(y-prev.y)-g.y)*g.dy)/(g.length*g.length);
        if (u>=0 && u<=1) hits.push({gate:g.id,dir:dist>0?'in':'out',
          time:prev.time+f*(t.time-prev.time)});
      }
      for (const hit of hits.sort((a,b)=>a.time-b.time)) {
        this.counts[categoria][hit.dir]++;
        const origin = hit.dir==='out' ? t.entry : null;
        t.entry = hit.dir==='in' ? hit : null;
        if (origin) {
          const key = [origin.gate,hit.gate,categoria].join(',');
          this.routes.set(key,(this.routes.get(key)||0)+1);
        }
        this.onCross?.(categoria,hit.dir,t.id,hit,origin);
      }
    }
  }

  getCounts() {
    return Object.fromEntries(Object.entries(this.counts).map(([k,v])=>
      [k,{...v,total:v.in+v.out}]));
  }

  reset() {
    this.routes = new Map();
    this.counts = Object.fromEntries(this.categories
      .map(k=>[k,{in:0,out:0}]));
  }
}

// Intervalos de reloj local, sin imputar ceros fuera de los periodos observados.
function groupCrossings(log,minutes) {
  const groups=new Map();
  for (const event of log) {
    const [hour,min]=event.hora.split(':');
    const start=hour+':'+String(Math.floor(Number(min)/minutes)*minutes).padStart(2,'0');
    const fields=[event.fecha,start,minutes,event.gate,event.tipo];
    const key=JSON.stringify([...fields,event.sesion_id]);
    if (!groups.has(key)) groups.set(key,[...fields,0,0,event.sesion_id]);
    groups.get(key)[5+event.direccion]++;
  }
  return [...groups.values()];
}
