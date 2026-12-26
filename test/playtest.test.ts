import { expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import { sample } from '../src/playtest/browser.js';
import { spawnSync, execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { allowed, checkFrame, expectations, previewTarget } from '../src/playtest/checks.js';

it('scopes previews to loopback and one game directory', () => {
  const target = previewTarget('http://127.0.0.1:3001/games/测试/');
  expect(allowed(target, target.href + 'game/scene/start.txt?v=1', 'GET')).toBe(true);
  expect(allowed(target, target.href, 'POST')).toBe(false);
  for (const path of ['../../api/test', '../other/', 'game/%2e%2e%2f..%2fother', 'game/%252e%252e']) {
    expect(allowed(target, new URL(path, target).href, 'GET')).toBe(false);
  }
  expect(allowed(target, 'http://127.0.0.1:3002/', 'GET')).toBe(false);
  expect(previewTarget('http://localhost:5010/').port).toBe('5010');
  expect(previewTarget('http://[::1]:3000/').hostname).toBe('[::1]');
});

it.each(['https://example.com/', 'http://localhost:1/api/test', 'http://localhost/games/%2e%2e/',
  'http://localhost/games/a%2Fb/', 'http://localhost/games/a/?x=1', 'http://user@localhost/',
  'http://127.0.0.1:3001/../', 'http://localhost/%2f/'])('rejects unsupported preview %s', url => {
  expect(() => previewTarget(url)).toThrow();
});

it('separates narrator name leakage, wrong text and overflow', () => {
  const frame = { speaker: '林', text: '雨停了。', overflow: false };
  expect(checkFrame(frame, { text: frame.text })).toEqual([]);
  expect(checkFrame(frame, { text: frame.text, speaker: '' })).toEqual(['SPEAKER_MISMATCH']);
  expect(checkFrame({ ...frame, overflow: true }, { text: '雨。' })).toEqual(['TEXT_OVERFLOW', 'TEXT_MISMATCH']);
  expect(expectations.safeParse(Array(51).fill({ text: 'x' })).success).toBe(false);
  expect(expectations.safeParse([{ text: 'x', click: 'choice' }]).success).toBe(false);
});

it('rejects invalid page limits before launching Chrome', () => {
  const result = spawnSync(process.execPath, ['dist/cli.js', 'playtest', '--url', 'http://localhost:5000/', '--pages', '51']);
  expect(result.status).toBe(2);
  expect(result.stdout.length).toBe(0);
});

it.runIf(process.env.WEBGAL_TEST_CHROME === '1')('drives a local stage, stops at choices and blocks redirects', async () => {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(req.url!);
    if (req.url === '/games/test/redirect') return res.writeHead(302, { Location: '/other' }).end();
    if (req.url !== '/games/test/') return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`
      <img src="redirect"><img src="missing.png"><img src="/outside">
      <div id="textBoxMain"><div><span class="_zhanwei_x showname">林<span>林</span></span></div>
      <div style="height:10px;overflow:hidden"><span id="0" class="_zhanwei_x">雨<span>雨</span></span></div></div>
      <div id="FullScreenClick" style="position:fixed;inset:0"></div><div id="chooseContainer"></div>
      <script>document.querySelector('#FullScreenClick').onclick=()=>{
        document.querySelector('#chooseContainer').innerHTML='<button>選項</button>';
      }</script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('port');
    const url = 'http://127.0.0.1:' + address.port + '/games/test/';
    const result = await promisify(execFile)(process.execPath, ['dist/cli.js', 'playtest', '--url', url, '--pages', '2'])
      .catch(e => { expect(e.code).toBe(1); return { stdout: String(e.stdout) }; });
    const report = JSON.parse(result.stdout);
    expect(report.stop).toBe('choice');
    expect(report.pages).toMatchObject([{ text: '雨', speaker: '林', issues: ['TEXT_OVERFLOW'] }]);
    expect(report.events).toContainEqual(expect.objectContaining({ code: 'HTTP_ERROR', status: 404, asset: 'missing.png' }));
    expect(seen).not.toContain('/other');
    expect(seen).not.toContain('/outside');
  } finally {
    server.closeAllConnections();
    server.close();
  }
}, 30000);

it.runIf(process.env.WEBGAL_TEST_CHROME === '1')('replays an Editor draft against unchanged expectations in Chrome', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'webgal-recheck-'));
  const input = join(dir, 'expected.json');
  const prior = join(dir, 'before.json');
  const bad = 'changeFigure:bad.png -id=lin -next;';
  const good = 'changeFigure:good.png -id=lin -next;';
  let script = bad + '\n林:雨。;';
  const server = createServer((req, res) => {
    if (req.url === '/game/scene/start.txt') return res.end(script);
    if (req.url !== '/') return res.writeHead(204).end();
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`
      <div id="FullScreenClick" style="position:fixed;inset:0"></div>
      <script>
        fetch('/game/scene/start.txt').then(r => r.text()).then(text => {
          const fixed = text.includes('good.png');
          document.body.style.background = fixed ? 'white' : 'black';
          window.PIXIapp = {stageWidth:100,stageHeight:100,figureObjects:[{
            key:'lin',sourceUrl:'./game/figure/'+(fixed?'good':'bad')+'.png',
            pixiContainer:{visible:true,worldAlpha:1,getBounds:()=>({x:fixed?0:70,y:0,width:30,height:100})}
          }]};
          document.body.insertAdjacentHTML('beforeend','<div id="textBoxMain"><div><span id="0" class="_zhanwei_x">雨。</span></div></div>');
        });
      </script>`);
  });
  try {
    await writeFile(input, JSON.stringify([{ text: '雨。', black: false, figures: [{ id: 'lin', asset: 'good.png', x: 0.15 }] }]));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('port');
    const args = ['dist/cli.js', 'playtest', '--url', 'http://127.0.0.1:' + address.port + '/', '--expect', input];
    const first = await promisify(execFile)(process.execPath, args).catch(e => {
      expect(e.code).toBe(1);
      return { stdout: String(e.stdout) };
    });
    const report = JSON.parse(first.stdout);
    const page = report.pages[0];
    expect(page.issues).toEqual(['BLACK_MISMATCH', 'ASSET_MISMATCH', 'POSITION_MISMATCH']);
    expect(page.source).toMatchObject({ status: 'unique', candidates: [{ path: 'start.txt', line: 2, cues: [{ line: 1 }] }] });
    await writeFile(prior, first.stdout);
    const scene = { text: script, encoding: 'utf-8', source: 'disk', path: 'start.txt', bytes: Buffer.byteLength(script),
      revision: page.source.candidates[0].revision };
    const draft = spawnSync(process.execPath, ['skills/webgal-editor/scripts/local-edit.mjs'], {
      input: JSON.stringify({ mode: 'tester-draft', projectId: 'fixture', scene, source: page.source,
        cueLine: 1, before: bad, after: good }), encoding: 'utf8',
    });
    expect(draft.status, draft.stderr).toBe(0);
    const [edit] = JSON.parse(draft.stdout).operation.edits;
    script = script.slice(0, edit.start) + edit.text + script.slice(edit.end);
    const second = await promisify(execFile)(process.execPath, [...args, '--recheck', prior]);
    const checked = JSON.parse(second.stdout);
    expect(checked.ok).toBe(true);
    expect(checked.recheck.resolved).toHaveLength(3);
    expect(checked.recheck).toMatchObject({ remaining: [], added: [], unverified: [] });
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

it.runIf(process.env.WEBGAL_TEST_CHROME === '1')('rejects invisible dialogue and waits for outstanding assets', async () => {
  const server = createServer((req, res) => {
    const mode = req.url!.split('/')[2];
    if (req.url!.endsWith('late.png')) {
      if (mode === 'late') setTimeout(() => res.writeHead(404).end(), 2200);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(`
      <div id="FullScreenClick" style="position:fixed;inset:0"></div>
      <div id="textBoxMain" style="${mode === 'hidden' ? 'display:none' : ''}">
        <div><span id="0" class="_zhanwei_x">HELLO</span></div>
      </div><script>if ('${mode}' !== 'hidden') fetch('late.png')</script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('port');
    for (const mode of ['late', 'pending', 'hidden']) {
      const url = 'http://127.0.0.1:' + address.port + '/games/' + mode + '/';
      const result = await promisify(execFile)(process.execPath, ['dist/cli.js', 'playtest', '--url', url, '--pages', '1'])
        .catch(e => { expect(e.code).toBe(1); return { stdout: String(e.stdout) }; });
      const report = JSON.parse(result.stdout);
      expect.soft(report.ok, mode).toBe(false);
      if (mode === 'pending') {
        expect.soft(report.stop).toBe('stage_unverified');
        expect.soft(report.pages).toEqual([]);
      }
      if (mode === 'hidden') expect.soft(report.pages).toEqual([]);
      else expect.soft(report.events).toContainEqual(expect.objectContaining({
        code: mode === 'late' ? 'HTTP_ERROR' : 'LOAD_UNVERIFIED', asset: 'late.png',
      }));
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
}, 45000);

it.runIf(process.env.WEBGAL_TEST_CHROME === '1')('only counts visible glyphs within the clipped viewport', async () => {
  const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<div id="FullScreenClick" style="position:fixed;inset:0"></div>
      <div id="textBoxMain"><div><span id="0" class="_zhanwei_a">VISIBLE</span></div></div>`);
    const box = page.locator('#textBoxMain');
    for (const css of ['opacity:0', 'visibility:hidden', 'width:0;height:0;overflow:hidden',
      'transform:translateX(-200vw)', 'display:none', 'clip-path:inset(100%)',
      'filter:opacity(0)', 'filter:blur(1px) opacity(0%)', 'color:transparent']) {
      await box.evaluate((el, style) => el.setAttribute('style', style), css);
      expect.soft((await page.evaluate(sample)).frame, css).toBeNull();
    }
    await box.evaluate(el => el.removeAttribute('style'));
    expect((await page.evaluate(sample)).frame?.text).toBe('VISIBLE');
  } finally { await browser.close(); }
});

it.runIf(process.env.WEBGAL_TEST_CHROME === '1')('reads translucent names and deduplicates painted WebGAL layers', async () => {
  const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true });
  try {
    const page = await browser.newPage();
    const name = (value: string, style: string) =>
      `<div style="${style}"><span class="_zhanwei_a showname">${value}</span></div>`;
    const load = async (names: string) => {
      await page.setContent(`<div id="FullScreenClick" style="position:fixed;inset:0"></div>
        <div id="textBoxMain">${names}<div><span class="_zhanwei_a" id="0" style="color:transparent">ABC<span
          style="background:linear-gradient(white,gray);background-clip:text">ABC</span></span></div></div>`);
      return (await page.evaluate(sample)).frame;
    };
    const lin = name('LIN', 'opacity:0.75');
    expect.soft(await load(lin)).toMatchObject({ speaker: 'LIN', text: 'ABC' });
    expect.soft(await load(name('OLD', 'opacity:0') + lin + name('LIN', ''))).toMatchObject({ speaker: 'LIN' });
    expect.soft(await load(lin + name('MEI', ''))).toBeNull();
    expect.soft(await load(name('LIN', 'clip-path:circle(40%)'))).toBeNull();
    expect.soft(await load(name('LIN', 'color:transparent'))).toMatchObject({ speaker: '' });
  } finally { await browser.close(); }
});

it.runIf(process.env.WEBGAL_TEST_CHROME === '1')('samples each page after delayed successful paints and before advancing', async () => {
  const server = createServer((req, res) => {
    if (req.url === '/paint') {
      setTimeout(() => res.end('black'), 1600);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(`
      <div id="FullScreenClick" style="position:fixed;inset:0"></div>
      <div id="textBoxMain"><div><span id="0" class="_zhanwei_a">ONE</span></div></div>
      <script>
        const text = document.querySelector('span');
        document.body.style.background = 'white';
        window.PIXIapp = {stageWidth:100,stageHeight:100,figureObjects:[]};
        fetch('/paint').then(r=>r.text()).then(color=>requestAnimationFrame(()=>{
          document.body.style.background = color;
          window.PIXIapp.figureObjects.push({key:'lin',sourceUrl:'./game/figure/red.png',
            pixiContainer:{visible:true,worldAlpha:1,getBounds:()=>({x:0,y:0,width:25,height:100})}});
        }));
        document.querySelector('#FullScreenClick').onclick=()=>{
          text.textContent = document.body.style.background === 'black' ? 'TWO' : 'EARLY';
          document.body.style.background = 'white';
          fetch('/paint').then(r=>r.text()).then(color=>document.body.style.background=color);
        };
      </script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('port');
    const url = 'http://127.0.0.1:' + address.port + '/';
    const { stdout } = await promisify(execFile)(process.execPath,
      ['dist/cli.js', 'playtest', '--url', url, '--pages', '2']);
    const report = JSON.parse(stdout);
    expect(report.pages.map((p: { text: string }) => p.text)).toEqual(['ONE', 'TWO']);
    for (const page of report.pages) {
      expect(page.stage.dark).toBeGreaterThan(0.98);
      expect(page.stage.figures[0].id).toBe('lin');
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
}, 30000);

it.runIf(process.env.WEBGAL_TEST_CHROME === '1')('rejects transparent gradients without losing painted glyphs', async () => {
  const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<div id="FullScreenClick" style="position:fixed;inset:0"></div>
      <div id="textBoxMain"><div><span id="0" class="_zhanwei_x">HELLO</span></div></div>`);
    const glyph = page.locator('span');
    for (const [gradient, visible] of [
      ['linear-gradient(transparent,transparent)', false],
      ['radial-gradient(rgba(255,0,0,0),rgba(0,0,0,0))', false],
      ['linear-gradient(transparent,red)', true],
      ['linear-gradient(white,gray)', true],
    ] as const) {
      await glyph.evaluate((el, value) => el.setAttribute('style',
        'color:transparent;background:' + value + ';background-clip:text'), gradient);
      expect.soft((await page.evaluate(sample)).frame?.text, gradient).toBe(visible ? 'HELLO' : undefined);
    }
    await glyph.evaluate(el => el.setAttribute('style', 'opacity:0.001'));
    expect.soft((await page.evaluate(sample)).frame).toBeNull();
  } finally { await browser.close(); }
});

it.runIf(process.env.WEBGAL_TEST_CHROME === '1')('waits for transitions and tolerates subpixel jitter', async () => {
  const server = createServer((req, res) => {
    const mode = req.url!.split('/')[2];
    if (req.url!.endsWith('/start.txt')) {
      res.end('changeBg:test.png -enterDuration=30000 -next;\n:HELLO;');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(`
      <div id="FullScreenClick" style="position:fixed;inset:0"></div>
      <div id="textBoxMain"><div><span class="_zhanwei_x" id="0">HELLO</span></div></div>
      <script>
        const mode='${mode}';
        if (mode==='script') fetch('game/scene/start.txt');
        if (mode==='fade') document.body.animate([{background:'white'},{background:'black'}],
          {duration:750,delay:1400,fill:'forwards'});
        if (mode==='pixi') window.PIXIapp={stageAnimations:[{key:'bg-main-softin'}]};
        if (mode==='jitter') window.PIXIapp={stageWidth:1280,stageHeight:720,figureObjects:[{
          key:'lin',sourceUrl:'./game/figure/red.png',pixiContainer:{visible:true,worldAlpha:1,
            getBounds:()=>({x:100+0.0001*Math.sin(performance.now()),y:0,width:200,height:600})}
        }]};
      </script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('port');
    for (const mode of ['fade', 'jitter', 'pixi', 'script']) {
      const url = 'http://127.0.0.1:' + address.port + '/games/' + mode + '/';
      const result = await promisify(execFile)(process.execPath,
        ['dist/cli.js', 'playtest', '--url', url, '--pages', '1']).catch(e => {
          expect(e.code).toBe(1);
          return { stdout: String(e.stdout) };
        });
      const report = JSON.parse(result.stdout);
      if (mode === 'fade') expect.soft(report.pages[0]?.stage.dark).toBeGreaterThan(0.98);
      else if (mode === 'jitter') expect.soft(report.ok).toBe(true);
      else expect.soft(report.stop, mode).toBe('stage_unverified');
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
}, 60000);
