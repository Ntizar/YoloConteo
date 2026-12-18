'use strict';

// Asociación por posición prevista, tamaño y clase. Tiempo en milisegundos.
class Tracker {
  constructor({maxGap = 1500} = {}) {
    this.maxGap = maxGap;
    this.tracks = new Map();
    this.reset();
  }

  reset() {
    this.nextId = 1;
    this.tracks.clear();
  }

  update(detections, now = performance.now()) {
    const pairs = [];
    const size = d => Math.hypot(d.bbox[2]-d.bbox[0], d.bbox[3]-d.bbox[1]);
    for (const [id,t] of this.tracks) {
      const dt = now - t.time;
      if (dt > this.maxGap) {
        this.tracks.delete(id);
        continue;
      }
      const [x,y] = t.det.center.map((v,i) => v + t.velocity[i]*Math.min(dt,900));
      detections.forEach((d,i) => {
        if (d.categoria !== t.det.categoria) return;
        const ratio = size(d)/size(t.det);
        if (ratio < .45 || ratio > 2.2) return;
        const distance = Math.hypot(x-d.center[0],y-d.center[1]);
        const radius = Math.max(14,size(t.det)) * (.72 + Math.min(dt/400,1));
        if (distance <= radius) {
          pairs.push({t,i,cost:distance/radius + .3*Math.abs(Math.log(ratio)) + dt/6000});
        }
      });
    }
    const matches = new Map(), used = new Set();
    pairs.sort((a,b)=>a.cost-b.cost);
    for (const {t,i} of pairs) {
      if (matches.has(i) || used.has(t)) continue;
      matches.set(i,t);
      used.add(t);
    }
    return detections.map((d,i)=>{
      let t = matches.get(i);
      if (!t) {
        t = {id:this.nextId++, velocity:[0,0], path:[], sides:new Map()};
        this.tracks.set(t.id,t);
      } else {
        const weight = t.path.length === 1 ? 1 : .65;
        t.velocity = d.center.map((v,j)=> (1-weight)*t.velocity[j] +
          weight*(v-t.det.center[j])/Math.max(16,now-t.time));
      }
      t.det = d;
      t.time = now;
      t.path.push([d.center[0], d.center[1], now]);
      if (t.path.length > 90) t.path.shift();
      return {...d,trackId:t.id,track:t};
    });
  }
}
