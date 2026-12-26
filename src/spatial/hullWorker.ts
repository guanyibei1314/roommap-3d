import { buildVolume } from './hull.js';

self.onmessage = ({ data }) => {
  try {
    const hull = buildVolume(data.shots, data.round, data.fine);
    self.postMessage({ hull }, { transfer: [hull.p.buffer, hull.ix.buffer, hull.rgb.buffer] });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
