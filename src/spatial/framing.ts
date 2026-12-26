import type { Surface } from '../types';
import * as THREE from 'three';

/** Frame the central 96% of observed geometry instead of centering an assumed room.
 * Only indexed vertices contribute. Sparse outliers shouldn't make the model unreadable. */
export function frameObserved(surfaces: Surface[],aspect:number,fov:number) {
  const samples:THREE.Vector3[]=[];
  const xs:number[]=[],ys:number[]=[],zs:number[]=[];
  for(const s of surfaces){
    const stride=Math.max(1,Math.floor(s.indices.length/700));
    for(let j=0;j<s.indices.length;j+=stride){
      const pt=new THREE.Vector3().fromArray(s.positions,3*s.indices[j]);
      samples.push(pt);xs.push(pt.x);ys.push(pt.y);zs.push(pt.z);
    }
  }
  if(!samples.length)return;
  const middle=(a:number[])=>{
    a.sort((p,q)=>p-q);
    return (a[Math.floor(.04*(a.length-1))]+a[Math.ceil(.96*(a.length-1))])*.5;
  };
  const target=new THREE.Vector3(middle(xs),middle(ys),middle(zs));
  const direction=new THREE.Vector3(.28,.20,1).normalize();
  const right=new THREE.Vector3(0,1,0).cross(direction).normalize();
  const up=direction.clone().cross(right);
  const tan=Math.tan(fov*Math.PI/360);
  const distances=samples.map(point=>{
    const v=point.sub(target);
    const half=Math.max(Math.abs(v.dot(right))/Math.max(.3,aspect),Math.abs(v.dot(up)));
    return v.dot(direction)+1.28*half/tan;
  }).sort((a,b)=>a-b);
  const distance=Math.max(.2,distances[Math.floor(.96*distances.length)]);
  return {target,position:target.clone().addScaledVector(direction,distance)};
}
