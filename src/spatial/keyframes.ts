import type { RawKeyframe, TrackedView } from '../types';

// A large number of tracks on one small patch is less useful than wide coverage.
export function coverageScore(view: TrackedView, sharpness: number) {
  const cells = new Set<number>();
  for (const [u,v] of view.samples) {
    if (u>=0 && u<1 && v>=0 && v<1) cells.add(Math.floor(u*12) + 12*Math.floor(v*9));
  }
  return cells.size * (1 + .16*Math.log1p(Math.max(0,sharpness))) * Math.log2(2+view.samples.length);
}

/** One best candidate per interval. Expensive JPEG encoding is skipped for rejected frames. */
export class WalkKeyframes {
  private slots = new Map<number,{score:number;frame:RawKeyframe}>();
  constructor(private count:number) {}
  offer(fraction:number,score:number,picture:()=>RawKeyframe) {
    const cell = Math.min(this.count-1, Math.max(0,Math.floor(fraction*this.count)));
    if (score<=0 || (this.slots.get(cell)?.score ?? 0) >= score) return;
    this.slots.set(cell,{score,frame:picture()});
  }
  frames() {
    return Array.from(this.slots.values(),s=>s.frame).sort((a,b)=>a.timestamp-b.timestamp)
      .map((frame,index)=>({...frame,index}));
  }
}
