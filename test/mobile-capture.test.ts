import {describe,expect,test} from 'bun:test';
import { WalkKeyframes, coverageScore } from '../src/spatial/keyframes';
import { withNeighbourSamples } from '../src/spatial/tracker';
import { frameObserved } from '../src/spatial/framing';
import { buildVolume } from '../src/spatial/hull.js';
import type { TrackedView } from '../src/types';

const eye=[1,0,0,0,1,0,0,0,1];
const camera:TrackedView={rotation:eye,position:[0,1.35,0],yaw:0,pitch:0,samples:[]};

describe('mobile capture',()=>{
  test('dense matches at the start cannot exhaust the later part of a video',()=>{
    const picks=new WalkKeyframes(3);
    let encodes=0;
    const add=(fraction:number,score:number)=>picks.offer(fraction,score,()=>{
      encodes++;
      return {index:0,timestamp:fraction*10,width:10,height:10,dataUrl:'x'};
    });
    add(.02,50);add(.09,2);add(.2,75);add(.52,10);add(.53,9);add(.97,1);
    expect(encodes).toBe(4);
    expect(picks.frames().map(s=>s.timestamp)).toEqual([2,5.2,9.7]);
    expect(picks.frames().map(s=>s.index)).toEqual([0,1,2]);
  });
  test('prefer a sharper, well distributed view over a tiny patch',()=>{
    const full={...camera,samples:[[.1,.1,1],[.8,.8,1]]};
    expect(coverageScore(full,100)).toBeGreaterThan(coverageScore(full,20));
    expect(coverageScore(full,100)).toBeGreaterThan(coverageScore({...camera,samples:[[.1,.1,1],[.11,.11,1]]},100));
  });
  test('projection checks colour, depth order and camera orientation',()=>{
    const rgba=new Uint8ClampedArray(40*40*4).fill(100);
    const neighbour={...camera,landmarks:[[0,0,2,100,100,100],[0,0,1,100,100,100],
      [0,0,.4,0,0,0],[.1,.1,-1,100,100,100],[50,0,2,100,100,100]]};
    const view=withNeighbourSamples(camera,[neighbour],1,rgba,40,40);
    expect(view.samples).toEqual([[.5,.5,1]]);
    expect(camera.samples).toEqual([]);
    expect(withNeighbourSamples(camera,[{...neighbour,rotation:[-1,0,0,0,1,0,0,0,-1]}],1,rgba,40,40).samples).toHaveLength(0);
    expect(withNeighbourSamples({...camera,samples:[[.5,.5,.4]]},[neighbour],1,rgba,40,40).samples).toEqual([[.5,.5,.4]]);
  });
  test('projection accounts for signed X,Y,Z camera displacement',()=>{
    const shifted:TrackedView={...camera,position:[1,1.15,-.5]};
    const rgba=new Uint8ClampedArray(400).fill(100);
    const view=withNeighbourSamples(shifted,[{...camera,landmarks:[[1,.2,2.5,100,100,100]]}],1,rgba,10,10);
    expect(view.samples[0][0]).toBeCloseTo(.5);
    expect(view.samples[0][1]).toBeCloseTo(.5);
    expect(view.samples[0][2]).toBeCloseTo(2);
  });
  test('frame ignores unused points and backs off in portrait',()=>{
    const surface={source:'multiview' as const,views:1,positions:new Float32Array([-1,1,-2,1,1,-2,0,2,-2,99,100,200]),
      indices:new Uint32Array([0,1,2]),colors:new Float32Array(12)};
    const portrait=frameObserved([surface],.5,46)!;
    const landscape=frameObserved([surface],1.6,46)!;
    expect(portrait.target.toArray()).toEqual([0,1.5,-2]);
    expect(portrait.position.distanceTo(portrait.target)).toBeGreaterThan(landscape.position.distanceTo(landscape.target));
    expect(frameObserved([],1,46)).toBeUndefined();
  });
  test('fine reconstruction increases sampling without changing source masks',()=>{
    const w=50,h=90,mask=new Uint8Array(w*h),rgba=new Uint8ClampedArray(w*h*4).fill(110);
    for(let y=4;y<h-4;y++)for(let x=14;x<w-14;x++)mask[y*w+x]=1;
    const shots=[{w,h,mask,rgba},{w,h,mask,rgba}];
    const original=mask.slice();
    const regular=buildVolume(shots,true), fine=buildVolume(shots,true,true);
    expect(fine.ix.length).toBeGreaterThan(regular.ix.length);
    expect(fine.p.every(Number.isFinite)).toBe(true);
    expect(fine.rgb.length).toBe(fine.p.length);
    expect(mask).toEqual(original);
  });
});
