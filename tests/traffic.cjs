const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const load = name => vm.runInNewContext(fs.readFileSync('web/'+name.toLowerCase()+'.js','utf8')+'\n'+name);
const Tracker = load('Tracker'), Counter = load('Counter');
const box = (x,y=50,categoria='cars')=>({center:[x,y],bbox:[x-10,y-10,x+10,y+10],categoria});

test('dos coches se cruzan y cambian de orden',()=>{
  const t=new Tracker();
  t.update([box(30),box(70)],0);
  t.update([box(45),box(55)],100);
  const a=t.update([box(40),box(60)],200);
  assert.equal(a[0].trackId,2);
  assert.equal(a[1].trackId,1);
});

test('ocultación breve, caducidad y clases distintas',()=>{
  const t=new Tracker();
  t.update([box(10)],0);
  t.update([box(20)],100);
  t.update([],200);
  assert.equal(t.update([box(40)],300)[0].trackId,1);
  assert.equal(t.update([box(40,50,'persons')],400)[0].trackId,2);
  assert.equal(t.update([box(40)],2000)[0].trackId,3);
});

function study(points,gates=[]) {
  const t=new Tracker(), c=new Counter();
  c.setFrameSize(100,100);
  c.gates=gates;
  points.forEach((p,i)=>c.process(t.update(p?[box(...p)]:[],i*100)));
  return c;
}
test('ida y vuelta sin duplicar vibraciones',()=>{
  const c=study([40,49,51,50,55,49,50,42].map(x=>[x]));
  assert.equal(c.getCounts().cars.total,2);
});
test('ignora prolongaciones de segmentos',()=>{
  assert.equal(study([[40],[60]],[[.5,0,.5,.3]]).getCounts().cars.total,0);
});
test('recorrido con entrada y salida tras un fotograma perdido',()=>{
  const c=study([[10],[20],[30],null,[50],[60],[70],[80]],[[.25,0,.25,1],[.75,1,.75,0]]);
  assert.equal(c.routes.get('1,2,cars'),1);
  assert.equal(c.getCounts().cars.total,2);
});
test('acceso oblicuo y salida sin origen',()=>{
  const c=study([[60,50],[40,50]],[[0,0,1,1]]);
  assert.equal(c.getCounts().cars.out,1);
  assert.equal(c.routes.size,0);
});

test('agrupa por intervalo, clase, acceso y día local',()=>{
  const group=vm.runInNewContext(fs.readFileSync('web/counter.js','utf8')+'\ngroupCrossings');
  const row={fecha:'2026-12-18',hora:'09:14:59',gate:1,tipo:'dogs',sesion_id:1,direccion:0};
  const result=group([row,{...row,direccion:1},{...row,hora:'09:15:00'},
    {...row,gate:2},{...row,tipo:'persons'},{...row,fecha:'2026-12-19'}],15);
  assert.equal(result.length,5);
  assert.equal(result[0][1],'09:00');
  assert.equal(result[1][1],'09:15');
  assert.equal(result[0][5],1);
  assert.equal(result[0][6],1);
});

test('una clase adicional participa en el aforo y se reinicia',()=>{
  const t=new Tracker(), c=new Counter({categories:['skateboards']});
  c.setFrameSize(100,100);
  [40,60].forEach((x,i)=>c.process(t.update([box(x,50,'skateboards')],100*i)));
  assert.equal(c.getCounts().skateboards.in,1);
  c.reset();
  assert.equal(c.getCounts().skateboards.total,0);
});
