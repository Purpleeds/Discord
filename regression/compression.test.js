// Part of the regression suites - see regression/README.md.
// Picture compression in the browser (compressPicture()): pictures become a
// smaller WebP copy sized for where they're shown, keep transparency, and
// animated pictures / GIFs are left alone. GIF stickers store only what
// changed between frames - checked frame by frame to look exactly the same.
// And a big picture sent in a message goes up as a small .webp.
const { chromium } = require('playwright-core');
const fs = require('fs'), path = require('path');
const { BASE, CHROME, SHOTS, check, sleep, get, post, reg, done, uid } = require('./lib');

(async () => {
  const id = uid();
  const u = 'cz' + id;
  const T = await reg(u);
  const browser = await chromium.launch({ executablePath: CHROME });
  const errors = [];
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(BASE);
  await page.fill('#username', u); await page.fill('#password', 'secret123'); await page.click('#loginSubmit');
  await page.waitForSelector('#app.ready'); await sleep(800);

  const r = await page.evaluate(async () => {
    // a screenshot-like picture: flat colours, boxes and text
    const make = (w, h, alpha) => {
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const g = c.getContext('2d');
      if(!alpha){ g.fillStyle = '#1e2347'; g.fillRect(0, 0, w, h); }
      for(let i = 0; i < 60; i++){ g.fillStyle = `hsl(${i * 37 % 360},60%,${alpha ? 50 : 30 + i % 40}%)`; g.fillRect((i * 97) % w, (i * 53) % h, 180, 40); }
      g.fillStyle = '#e8eaf6'; g.font = '28px sans-serif';
      for(let y = 60; y < h; y += 44) g.fillText('Hello there, this is a pretend chat screenshot ' + y, 40, y);
      if(alpha) g.clearRect(0, 0, 100, 100); // a see-through corner
      return new Promise(ok => c.toBlob(b => ok(new File([b], alpha ? 'clear.png' : 'shot.png', { type: 'image/png' })), 'image/png'));
    };
    const size = async f => { const b = await createImageBitmap(f); return { w: b.width, h: b.height }; };
    const shot = await make(3200, 2000, false);
    const small = await compressPicture(shot, 'attachment');
    const clear = await make(1200, 800, true);
    const clearSmall = await compressPicture(clear, 'attachment');
    let keptAlpha = false;
    if(clearSmall){
      const b = await createImageBitmap(clearSmall); const c = document.createElement('canvas'); c.width = b.width; c.height = b.height;
      const g = c.getContext('2d'); g.drawImage(b, 0, 0); keptAlpha = g.getImageData(40, 40, 1, 1).data[3] < 20; // the empty corner stays see-through
    }
    const avatar = await compressPicture(shot, 'avatar');
    const gif = new File(encodeGif([new Uint8Array(16).fill(3), new Uint8Array(16).fill(9)], 4, 4, 10), 'a.gif', { type: 'image/gif' });
    const apng = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 8, 97, 99, 84, 76, 0, 0, 0, 2, 0, 0, 0, 0])], 'a.png', { type: 'image/png' });
    return {
      shot: { before: shot.size, after: small && small.size, type: small && small.type, name: small && small.name, dims: small && await size(small) },
      clear: { type: clearSmall && clearSmall.type, keptAlpha },
      avatar: avatar && await size(avatar),
      gifKept: await compressPicture(gif, 'attachment') === null,
      apngKept: await isAnimatedOrVector(apng),
      shouldShrinkGif: shouldShrink(gif)
    };
  });
  check('a big screenshot becomes a much smaller WebP', r.shot.type === 'image/webp' && r.shot.after < r.shot.before * 0.4 && /\.webp$/.test(r.shot.name), r.shot);
  check('…scaled to at most 2560px for messages', r.shot.dims.w === 2560 && r.shot.dims.h === 1600, r.shot.dims);
  check('transparency is kept', r.clear.type === 'image/webp' && r.clear.keptAlpha, r.clear);
  check('profile pictures are sized for where they show (512px)', r.avatar && Math.max(r.avatar.w, r.avatar.h) === 512, r.avatar);
  check('GIFs are left as they are', r.gifKept && !r.shouldShrinkGif);
  check('animated PNGs are left as they are', r.apngKept);

  // ---- GIF stickers: only what changed, and it decodes to exactly the same frames
  const g = await page.evaluate(async () => {
    const w = 120, h = 90, frames = [];
    for(let f = 0; f < 30; f++){
      const idx = new Uint8Array(w * h).fill(20); // a still background...
      for(let y = 30; y < 50; y++) for(let x = 10 + f * 3; x < 30 + f * 3; x++) idx[y * w + x] = 180; // ...and a moving square
      frames.push(f === 15 ? frames[14].slice() : idx); // one repeated frame
    }
    const delta = new Blob(encodeGif(frames, w, h, 10), { type: 'image/gif' });
    // the old way: every frame stored whole (forced by one see-through pixel per frame)
    const whole = new Blob(encodeGif(frames.map(f => { const c = f.slice(); c[w * h - 1] = 255; return c; }), w, h, 10), { type: 'image/gif' });
    // decode every frame and compare it with what it should look like
    const dec = new ImageDecoder({ data: await delta.arrayBuffer(), type: 'image/gif' });
    await dec.tracks.ready;
    const count = dec.tracks.selectedTrack.frameCount;
    const c = document.createElement('canvas'); c.width = w; c.height = h; const g2 = c.getContext('2d', { willReadFrequently: true });
    const expected = [...frames.keys()].filter(i => i !== 15); // the repeat became a longer frame
    let mismatched = 0;
    for(let n = 0; n < count; n++){
      const { image } = await dec.decode({ frameIndex: n });
      g2.clearRect(0, 0, w, h); g2.drawImage(image, 0, 0); image.close();
      const px = g2.getImageData(0, 0, w, h).data, want = frames[expected[n]];
      for(let i = 0; i < want.length; i++){
        const p = want[i] * 3;
        if(px[i * 4] !== GIF_PALETTE[p] || px[i * 4 + 1] !== GIF_PALETTE[p + 1] || px[i * 4 + 2] !== GIF_PALETTE[p + 2]){ mismatched++; break; }
      }
    }
    return { delta: delta.size, whole: whole.size, count, mismatched };
  });
  check('GIF stickers store only what changed (smaller)', g.delta < g.whole * 0.6, g);
  check('…and every frame looks exactly the same (lossless)', g.mismatched === 0 && g.count === 29, g);

  // ---- banners: AVIF from the WebAssembly encoder (smaller than the WebP)
  const bn = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 3000; c.height = 1200;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 3000, 1200); grad.addColorStop(0, '#2b5876'); grad.addColorStop(1, '#4e4376');
    g.fillStyle = grad; g.fillRect(0, 0, 3000, 1200);
    for(let i = 0; i < 300; i++){ g.fillStyle = `hsla(${i * 23 % 360},70%,60%,.5)`; g.beginPath(); g.arc((i * 211) % 3000, (i * 97) % 1200, 20 + i % 90, 0, 7); g.fill(); }
    const png = await new Promise(ok => c.toBlob(b => ok(new File([b], 'banner.png', { type: 'image/png' })), 'image/png'));
    const webp = await compressPicture(png, 'attachment');
    const t = performance.now();
    const banner = await compressPicture(png, 'banner');
    const ms = Math.round(performance.now() - t);
    let dims = null; try{ const b = await createImageBitmap(banner); dims = { w: b.width, h: b.height }; }catch(e){}
    let url = null;
    if(banner && banner.type === 'image/avif'){
      try{ url = await uploadAsset(banner); }catch(e){ url = 'error: ' + e.message; }
    }
    return { type: banner && banner.type, name: banner && banner.name, size: banner && banner.size, webpSize: webp && webp.size, dims, ms, url };
  });
  check('banners become AVIF', bn.type === 'image/avif' && /\.avif$/.test(bn.name || ''), bn);
  check('…smaller than the WebP would be', bn.size && bn.webpSize && bn.size < bn.webpSize * 0.9, bn);
  check('…sized for banners (2400px) and the browser shows it', bn.dims && bn.dims.w === 2400 && bn.dims.h === 960, bn.dims);
  const served = bn.url && /^\/assets\//.test(bn.url) ? await fetch(BASE + bn.url) : null;
  check('…uploads as a banner picture and is served as image/avif', served && served.ok && /image\/avif/.test(served.headers.get('content-type') || ''), { url: bn.url, type: served && served.headers.get('content-type') });
  const prof = bn.url ? await post('/profile', T, { bannerUrl: bn.url }) : null;
  check('…and can be saved as a profile banner', prof && prof.status === 200 && (prof.data.bannerUrl || '') === bn.url, prof && { status: prof.status, banner: prof.data && prof.data.bannerUrl, err: prof.data && prof.data.error });
  // stickers and emoji: AVIF for photo-like pictures (whichever is smaller wins), see-through kept
  const photo = Array.from(fs.readFileSync(path.join(__dirname, 'fixtures', 'photo.jpg')));
  const se = await page.evaluate(async photo => {
    const src = await createImageBitmap(new Blob([new Uint8Array(photo)], { type: 'image/jpeg' }));
    const pic = async (w, name, flat) => {
      const c = document.createElement('canvas'); c.width = c.height = w; const g = c.getContext('2d');
      if(flat){ for(let i = 0; i < 40; i++){ g.fillStyle = `hsl(${i * 47 % 360},75%,55%)`; g.beginPath(); g.arc(w / 2 + Math.cos(i) * w / 4, w / 2 + Math.sin(i * 1.3) * w / 4, w / 10 + i % 7, 0, 7); g.fill(); } }
      else g.drawImage(src, 0, 0, w, w);
      g.clearRect(0, 0, w / 8, w / 8); // see-through corner
      return new Promise(ok => c.toBlob(b => ok(new File([b], name, { type: 'image/png' })), 'image/png'));
    };
    const look = async f => { if(!f) return null; const b = await createImageBitmap(f); const c = document.createElement('canvas'); c.width = b.width; c.height = b.height; const g = c.getContext('2d'); g.drawImage(b, 0, 0);
      return { type: f.type, size: f.size, w: b.width, clear: g.getImageData(2, 2, 1, 1).data[3] < 20 }; };
    const st = await pic(900, 'st.png'), em = await pic(600, 'em.png'), flat = await pic(900, 'flat.png', true);
    const flatOut = await prepareStickerFile(flat);
    avifBroken = true; const flatWebp = await prepareStickerFile(flat); avifBroken = false;
    return { sticker: await look(await prepareStickerFile(st)), stickerBefore: st.size, emoji: await look(await compressPicture(em, 'emoji')), emojiBefore: em.size,
      flat: await look(flatOut), flatWebp: flatWebp && flatWebp.size };
  }, photo);
  check('photo stickers become AVIF (320px, see-through kept)', se.sticker && se.sticker.type === 'image/avif' && se.sticker.w === 320 && se.sticker.clear && se.sticker.size < se.stickerBefore, se);
  check('photo emoji become AVIF (256px, see-through kept)', se.emoji && se.emoji.type === 'image/avif' && se.emoji.w === 256 && se.emoji.clear && se.emoji.size < se.emojiBefore, se);
  check('flat cartoon stickers keep whichever is smaller', se.flat && se.flat.clear && se.flat.size <= se.flatWebp, se);

  // a broken encoder falls back to the WebP
  const fb = await page.evaluate(async () => {
    avifBroken = true;
    const c = document.createElement('canvas'); c.width = 2600; c.height = 1000; const g = c.getContext('2d');
    for(let i = 0; i < 200; i++){ g.fillStyle = `hsl(${i * 31 % 360},60%,50%)`; g.fillRect((i * 131) % 2600, (i * 61) % 1000, 120, 80); }
    const png = await new Promise(ok => c.toBlob(b => ok(new File([b], 'b.png', { type: 'image/png' })), 'image/png'));
    const out = await compressPicture(png, 'banner');
    avifBroken = false;
    return out && out.type;
  });
  check('…and falls back to WebP if the encoder can\'t run', fb === 'image/webp', fb);

  // ---- end to end: a big picture sent in a message goes up as .webp
  const general = (await get('/servers', T)).data.find(s => s.isDefault);
  const room = general.channels.find(c => c.name === 'general').room;
  await page.evaluate(([s, rm]) => { switchServer(s); openChannel(rm); }, [general.id, room]); await sleep(800);
  const png = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 3000; c.height = 2000;
    const g = c.getContext('2d'); g.fillStyle = '#20264a'; g.fillRect(0, 0, 3000, 2000);
    for(let i = 0; i < 400; i++){ g.fillStyle = `hsl(${i * 13 % 360},70%,55%)`; g.fillRect((i * 151) % 3000, (i * 71) % 2000, 60, 60); }
    // a photo-like patch (noise), so the PNG is big like a real one
    const noise = g.createImageData(900, 600);
    for(let i = 0; i < noise.data.length; i += 4){ const v = (Math.sin(i / 997) * 60 + 120 + Math.random() * 40) | 0; noise.data[i] = v; noise.data[i + 1] = v * 0.8; noise.data[i + 2] = 200 - v / 2; noise.data[i + 3] = 255; }
    g.putImageData(noise, 1000, 700);
    const b = await new Promise(ok => c.toBlob(ok, 'image/png'));
    return Array.from(new Uint8Array(await b.arrayBuffer()));
  });
  await page.setInputFiles('#fileInput', { name: 'big-screenshot.png', mimeType: 'image/png', buffer: Buffer.from(png) });
  await page.waitForFunction(() => pendingFiles.length && pendingFiles[0].type === 'image/webp', null, { timeout: 15000 }).catch(() => {});
  const pending = await page.evaluate(() => pendingFiles.map(f => ({ name: f.name, type: f.type, size: f.size })));
  check('the message box swaps in the smaller copy before sending', pending.length === 1 && pending[0].type === 'image/webp' && pending[0].size < png.length * 0.5, { pending, original: png.length });
  await page.fill('#messageInput', 'look');
  await page.keyboard.press('Enter');
  const sent = await (async () => { for(let i = 0; i < 40; i++){ const h = (await get('/history?room=' + encodeURIComponent(room), T)).data; const m = (h.messages || []).filter(x => x.user === u).pop(); if(m && m.attachments && m.attachments.length) return m.attachments[0]; await sleep(250); } return null; })();
  check('it arrives as a .webp picture', sent && /\.webp$/i.test(sent.fileName || '') && sent.fileType === 'image/webp' && sent.fileSize < png.length * 0.5, sent && { name: sent.fileName, type: sent.fileType, size: sent.fileSize });

  check('no page errors', errors.length === 0, errors);
  await browser.close();
  done();
})().catch(e => { console.error(e); process.exit(1); });
