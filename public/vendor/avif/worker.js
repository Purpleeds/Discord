// AVIF encoder worker (libavif + libaom compiled to WebAssembly, from jSquash
// @jsquash/avif 2.1.1 / Squoosh - Apache-2.0, see LICENSE.txt). Single-threaded
// build, because the app isn't cross-origin isolated. Used by compressPicture()
// in index.html: post { data, width, height, options }, get back { avif } or { error }.
import factory from './avif_enc.js';
let mod = null;
const DEFAULTS = { quality: 60, qualityAlpha: -1, denoiseLevel: 0, tileColsLog2: 0, tileRowsLog2: 0, speed: 6, subsample: 3,
  chromaDeltaQ: false, sharpness: 0, tune: 0, enableSharpYUV: false, bitDepth: 8, lossless: false };
onmessage = async e => {
  try {
    mod = mod || await factory({ noInitialRun: true });
    const { data, width, height, options } = e.data;
    const out = mod.encode(new Uint8Array(data.buffer), width, height, { ...DEFAULTS, ...(options || {}) });
    if (!out) throw new Error('encoding failed');
    const buf = out.slice().buffer;
    postMessage({ avif: buf }, [buf]);
  } catch (err) { postMessage({ error: String(err && err.message || err) }); }
};
