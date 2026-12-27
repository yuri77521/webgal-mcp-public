import { expect, it } from 'vitest';
import { chromium } from 'playwright-core';
import { readBgm, readChoices, sample } from '../src/playtest/browser.js';
import { spawnSync, execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { allowed, checkFrame, expectations, previewTarget } from '../src/playtest/checks.js';

// Two minimal valid MPEG-1 Layer III silent frames (128kbps, 44.1kHz, stereo)
// so Chrome decodes mock BGM assets without setting HTMLMediaElement.error.
const SILENT_MP3 = Buffer.alloc(834);
SILENT_MP3[0] = 0xff; SILENT_MP3[1] = 0xfb; SILENT_MP3[2] = 0x90;
SILENT_MP3[417] = 0xff; SILENT_MP3[418] = 0xfb; SILENT_MP3[419] = 0x90;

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

it('rejects invalid --scene/--line/--vars/--routes combinations before launching Chrome', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'webgal-cli-args-'));
  const varsPath = join(dir, 'vars.json');
  const routesPath = join(dir, 'routes.json');
  await writeFile(varsPath, JSON.stringify({ flag: 1 }));
  await writeFile(routesPath, JSON.stringify([{ pages: 1 }]));
  try {
    const cases = [
      ['--scene', 'ch2.txt', '--pages', '1'],
      ['--line', '4', '--pages', '1'],
      ['--vars', varsPath, '--pages', '1'],
      ['--routes', routesPath, '--pages', '1'],
      ['--routes', routesPath, '--choices', '1'],
      ['--routes', routesPath, '--scene', 'ch2.txt', '--line', '4'],
    ];
    for (const extra of cases) {
      const result = spawnSync(process.execPath, ['dist/cli.js', 'playtest', '--url', 'http://localhost:5000/', ...extra]);
      expect.soft(result.status, extra.join(' ')).toBe(2);
      expect.soft(result.stdout.length, extra.join(' ')).toBe(0);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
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

it.runIf(process.env.WEBGAL_TEST_CHROME === '1')('handles Live2D idle churn, slow background fades, SDK checks, missing moc3, and full-screen coverage', async () => {
  const server = createServer((req, res) => {
    const parts = req.url!.split('/');
    const mode = parts[2];
    const file = parts.slice(3).join('/');
    if (file === 'lib/live2d.min.js' || file === 'lib/live2dcubismcore.min.js') {
      if (mode === 'nonlive2d' || mode === 'missing-sdk') return res.writeHead(404).end();
      return res.writeHead(200, { 'Content-Type': 'application/javascript' }).end('');
    }
    if (file === 'game/figure/hero.moc3') {
      if (mode === 'missing-moc3') return res.writeHead(404).end();
      return res.writeHead(200).end('moc');
    }
    if (file === 'game/scene/start.txt') {
      if (mode === 'slow-bg-script') {
        return res.end('changeBg:bg.png -enterDuration=30000 -next;\nchangeFigure:hero.model3.json -id=lin -next;\n:HELLO;');
      }
      if (mode === 'nonlive2d') {
        return res.end('changeFigure:lin.png -id=lin -next;\n:HELLO;');
      }
      return res.end('changeFigure:hero.model3.json -id=lin -next;\n:HELLO;');
    }
    if (file === 'game/scene/branch.txt') {
      return res.end('changeFigure:unused.model3.json -id=mei -next;\n:BRANCH;');
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`
      <canvas id="live2d" width="320" height="480" style="position:fixed;left:480px;top:0;display:none;pointer-events:none"></canvas>
      <div id="FullScreenClick" style="position:fixed;inset:0"></div>
      <div id="textBoxMain"><div><span class="_zhanwei_x" id="0">HELLO</span></div></div>
      <script>
        const mode = '${mode}';
        document.body.style.margin = '0';
        document.body.style.background = 'white';
        fetch('lib/live2d.min.js');
        fetch('lib/live2dcubismcore.min.js');
        fetch('game/scene/start.txt');
        if (mode === 'nonlive2d') {
          fetch('game/scene/branch.txt');
          window.PIXIapp = {
            stageWidth: 1280, stageHeight: 720,
            figureObjects: [{
              key: 'lin', sourceType: 'img', sourceUrl: './game/figure/lin.png',
              pixiContainer: { visible: true, worldAlpha: 1, getBounds: () => ({ x: 100, y: 0, width: 200, height: 600 }) },
            }],
          };
        } else if (mode === 'missing-sdk' || mode === 'missing-moc3') {
          if (mode === 'missing-moc3') fetch('game/figure/hero.moc3');
          window.PIXIapp = {
            stageWidth: 1280, stageHeight: 720,
            figureObjects: [{
              key: 'lin', sourceType: 'live2d', sourceUrl: './game/figure/hero.model3.json',
              pixiContainer: { visible: true, worldAlpha: 1, children: [], getBounds: () => ({ x: 0, y: 0, width: 0, height: 0 }) },
            }],
          };
        } else if (mode === 'fullscreen') {
          const canvas = document.getElementById('live2d');
          canvas.style.display = 'block';
          canvas.style.left = '0px';
          canvas.width = 1280;
          canvas.height = 720;
          const ctx = canvas.getContext('2d');
          let tick = 0;
          setInterval(() => {
            ctx.fillStyle = (tick++ % 2 === 0) ? '#2255aa' : '#aa5522';
            ctx.fillRect(0, 0, 1280, 720);
          }, 50);
          window.PIXIapp = {
            stageWidth: 1280, stageHeight: 720,
            figureObjects: [{
              key: 'lin', sourceType: 'live2d', sourceUrl: './game/figure/hero.model3.json',
              pixiContainer: {
                visible: true, worldAlpha: 1, children: [{}],
                getBounds: () => ({ x: 0, y: 0, width: 1280, height: 720 }),
              },
            }],
          };
        } else {
          const canvas = document.getElementById('live2d');
          canvas.style.display = 'block';
          const ctx = canvas.getContext('2d');
          let tick = 0;
          setInterval(() => {
            ctx.fillStyle = (tick++ % 2 === 0) ? '#114499' : '#994411';
            ctx.fillRect(0, 0, 320, 480);
          }, 50);
          if (mode === 'slow-bg-fade') {
            document.body.animate([{ background: 'white' }, { background: 'black' }],
              { duration: 6000, fill: 'forwards' });
          }
          window.PIXIapp = {
            stageWidth: 1280, stageHeight: 720,
            stageAnimations: mode === 'slow-bg-pixi' ? [{ key: 'bg-main-softin' }] : [],
            figureObjects: [{
              key: 'lin', sourceType: 'live2d', sourceUrl: './game/figure/hero.model3.json',
              pixiContainer: {
                visible: true, worldAlpha: 1, children: [{}],
                getBounds: () => ({ x: 480 + 4 * Math.sin(performance.now() / 80), y: 0, width: 320, height: 480 }),
              },
            }],
          };
        }
      </script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('port');
    const run = async (mode: string) => {
      const url = 'http://127.0.0.1:' + address.port + '/games/' + mode + '/';
      const result = await promisify(execFile)(process.execPath,
        ['dist/cli.js', 'playtest', '--url', url, '--pages', '1']).catch(e => {
          expect(e.code).toBe(1);
          return { stdout: String(e.stdout) };
        });
      return JSON.parse(result.stdout);
    };

    const idle = await run('idle');
    expect.soft(idle.ok, 'idle').toBe(true);
    expect.soft(idle.reviewPages, 'idle reviewPages').toEqual([]);
    expect.soft(idle.events, 'idle events').toEqual([]);

    for (const bgMode of ['slow-bg-fade', 'slow-bg-pixi', 'slow-bg-script']) {
      const res = await run(bgMode);
      expect.soft(res.ok, bgMode).toBe(false);
      expect.soft(res.stop, bgMode).toBe('stage_unverified');
    }

    const nonLive2d = await run('nonlive2d');
    expect.soft(nonLive2d.ok, 'nonlive2d').toBe(true);
    expect.soft(nonLive2d.events, 'nonlive2d events').toEqual([]);

    const missingSdkStarted = Date.now();
    const missingSdk = await run('missing-sdk');
    const missingSdkElapsed = Date.now() - missingSdkStarted;
    expect.soft(missingSdk.ok, 'missing-sdk').toBe(false);
    expect.soft(missingSdk.stop, 'missing-sdk stop').toBe('limit');
    expect.soft(missingSdk.events, 'missing-sdk events').toContainEqual(
      expect.objectContaining({ page: 0, code: 'LIVE2D_SDK_MISSING', asset: 'lib/live2d.min.js', status: 404, count: 1 }),
    );
    expect.soft(missingSdk.events, 'missing-sdk cubism').toContainEqual(
      expect.objectContaining({ page: 0, code: 'LIVE2D_SDK_MISSING', asset: 'lib/live2dcubismcore.min.js', status: 404, count: 1 }),
    );
    expect.soft(missingSdk.pages[0]?.issues, 'missing-sdk issues').toContain('LIVE2D_NOT_RENDERED');
    expect.soft(missingSdkElapsed, 'missing-sdk fast fail').toBeLessThan(6500);

    const missingMoc3 = await run('missing-moc3');
    expect.soft(missingMoc3.ok, 'missing-moc3').toBe(false);
    expect.soft(missingMoc3.events, 'missing-moc3 events').toContainEqual(
      expect.objectContaining({ code: 'HTTP_ERROR', asset: 'game/figure/hero.moc3', status: 404 }),
    );

    const fullscreen = await run('fullscreen');
    expect.soft(fullscreen.ok, 'fullscreen').toBe(true);
    expect.soft(fullscreen.reviewPages, 'fullscreen reviewPages').toEqual([1]);
    expect.soft(fullscreen.pages[0]?.stage.review, 'fullscreen review').toContainEqual(
      { code: 'LIVE2D_BG_UNVERIFIED', ids: ['lin'] },
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
}, 90000);

it.runIf(process.env.WEBGAL_TEST_CHROME === '1')('handles Spine .json, SDK network errors, single-SDK grace window, and deduplicated SDK event counts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'webgal-live2d-reg-'));
  const spineExpect = join(dir, 'spine.json');
  await writeFile(spineExpect, JSON.stringify([
    { text: 'HELLO', figures: [{ id: 'lin', kind: 'spine', asset: 'hero.json' }] },
  ]));
  const server = createServer((req, res) => {
    const parts = req.url!.split('/');
    const mode = parts[2];
    const file = parts.slice(3).join('/');
    if (file === 'lib/live2d.min.js') {
      if (mode === 'sdk-netfail') {
        req.socket.destroy();
        return;
      }
      return res.writeHead(404).end();
    }
    if (file === 'lib/live2dcubismcore.min.js') {
      if (mode === 'cubism2-missing-mounts' || mode === 'cubism2-missing-stuck') {
        return res.writeHead(200, { 'Content-Type': 'application/javascript' }).end('');
      }
      return res.writeHead(404).end();
    }
    if (file === 'game/scene/start.txt') {
      if (mode === 'spine') return res.end('changeFigure:hero.json -id=lin -next;\n:HELLO;');
      if (mode === 'sdk-netfail') return res.end('changeFigure:lin.png -id=lin -next;\n:HELLO;');
      return res.end('changeFigure:hero.model3.json -id=lin -next;\n:HELLO;');
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`
      <div id="FullScreenClick" style="position:fixed;inset:0"></div>
      <div id="textBoxMain"><div><span class="_zhanwei_x" id="0">HELLO</span></div></div>
      <script>
        const mode = '${mode}';
        document.body.style.background = 'white';
        fetch('lib/live2d.min.js').catch(() => {});
        fetch('lib/live2dcubismcore.min.js').catch(() => {});
        fetch('game/scene/start.txt');
        if (mode === 'spine') {
          window.PIXIapp = {
            stageWidth: 1280, stageHeight: 720,
            figureObjects: [{
              key: 'lin', sourceType: 'spine', sourceUrl: './game/figure/hero.json',
              pixiContainer: { visible: true, worldAlpha: 1, getBounds: () => ({ x: 100, y: 0, width: 200, height: 600 }) },
            }],
          };
        } else if (mode === 'sdk-netfail') {
          window.PIXIapp = {
            stageWidth: 1280, stageHeight: 720,
            figureObjects: [{
              key: 'lin', sourceType: 'img', sourceUrl: './game/figure/lin.png',
              pixiContainer: { visible: true, worldAlpha: 1, getBounds: () => ({ x: 100, y: 0, width: 200, height: 600 }) },
            }],
          };
        } else {
          let mounted = false;
          if (mode === 'cubism2-missing-mounts') {
            setTimeout(() => { mounted = true; }, 400);
          }
          window.PIXIapp = {
            stageWidth: 1280, stageHeight: 720,
            figureObjects: [{
              key: 'lin', sourceType: 'live2d', sourceUrl: './game/figure/hero.model3.json',
              pixiContainer: {
                visible: true, worldAlpha: 1,
                get children() { return mounted ? [{}] : []; },
                getBounds: () => mounted ? { x: 400, y: 0, width: 320, height: 480 } : { x: 0, y: 0, width: 0, height: 0 },
              },
            }],
          };
        }
      </script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('port');
    const run = async (mode: string, extraArgs: string[] = ['--pages', '1']) => {
      const url = 'http://127.0.0.1:' + address.port + '/games/' + mode + '/';
      const result = await promisify(execFile)(process.execPath,
        ['dist/cli.js', 'playtest', '--url', url, ...extraArgs]).catch(e => {
          expect(e.code).toBe(1);
          return { stdout: String(e.stdout) };
        });
      return JSON.parse(result.stdout);
    };

    const spine = await run('spine', ['--expect', spineExpect]);
    expect.soft(spine.ok, 'spine ok').toBe(true);
    expect.soft(spine.events, 'spine events').toEqual([]);
    expect.soft(spine.pages[0]?.stage.figures[0], 'spine figure').toMatchObject({ id: 'lin', kind: 'spine', asset: 'hero.json' });

    const netfail = await run('sdk-netfail');
    expect.soft(netfail.ok, 'sdk-netfail ok').toBe(false);
    expect.soft(netfail.events, 'sdk-netfail events').toContainEqual(
      expect.objectContaining({ code: 'LOAD_FAILED', asset: 'lib/live2d.min.js' }),
    );

    const mounted = await run('cubism2-missing-mounts');
    expect.soft(mounted.pages[0]?.stage.figures[0], 'cubism2 mounted figure').toMatchObject({ id: 'lin', kind: 'live2d', loaded: true });
    expect.soft(mounted.pages[0]?.issues, 'cubism2 mounted issues').not.toContain('LIVE2D_NOT_RENDERED');
    expect.soft(mounted.events.filter((e: { code: string }) => e.code === 'LIVE2D_SDK_MISSING'), 'cubism2 mounted sdk count')
      .toEqual([expect.objectContaining({ page: 0, code: 'LIVE2D_SDK_MISSING', asset: 'lib/live2d.min.js', status: 404, count: 1 })]);

    const stuck = await run('cubism2-missing-stuck');
    expect.soft(stuck.ok, 'cubism2 stuck ok').toBe(false);
    expect.soft(stuck.stop, 'cubism2 stuck stop').toBe('limit');
    expect.soft(stuck.pages[0]?.issues, 'cubism2 stuck issues').toContain('LIVE2D_NOT_RENDERED');
    expect.soft(stuck.events.filter((e: { code: string }) => e.code === 'LIVE2D_SDK_MISSING'), 'cubism2 stuck sdk count')
      .toEqual([expect.objectContaining({ page: 0, code: 'LIVE2D_SDK_MISSING', asset: 'lib/live2d.min.js', status: 404, count: 1 })]);
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 90000);

it.runIf(process.env.WEBGAL_TEST_CHROME === '1')('navigates multi-path --choices, verifies traced-route & BGM assertions, and rejects mismatched --recheck routes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'webgal-choices-'));
  const expectBgm = join(dir, 'expect-bgm.json');
  const expectSilent = join(dir, 'expect-silent.json');
  const expectMismatch = join(dir, 'expect-mismatch.json');
  const priorPath = join(dir, 'prior.json');
  await writeFile(expectBgm, JSON.stringify([
    { text: '開場白', bgm: 'intro.mp3' },
    { text: '進入乙線', bgm: 'routeB.mp3' },
  ]));
  await writeFile(expectSilent, JSON.stringify([
    { text: '開場白', bgm: 'intro.mp3' },
    { text: '進入乙線', bgm: '' },
  ]));
  await writeFile(expectMismatch, JSON.stringify([
    { text: '開場白', bgm: 'intro.mp3' },
    { text: '進入乙線', bgm: 'wrong.mp3' },
  ]));

  const server = createServer((req, res) => {
    const rawPath = (req.url ?? '/').split('?')[0];
    const silentRouteB = rawPath.startsWith('/games/silent/');
    const reqPath = silentRouteB ? rawPath.slice('/games/silent'.length) : rawPath;
    if (reqPath === '/game/scene/start.txt') {
      return res.end('bgm:intro.mp3 -next;\n林:開場白;\nchoose:路線甲:routeA.txt|路線乙:routeB.txt;\n');
    }
    if (reqPath === '/game/scene/routeA.txt') {
      return res.end('林:進入甲線;\n');
    }
    if (reqPath === '/game/scene/routeB.txt') {
      return res.end('bgm:routeB.mp3 -next;\n林:進入乙線;\n');
    }
    if (reqPath.startsWith('/game/bgm/')) {
      return res.writeHead(200, { 'Content-Type': 'audio/mpeg' }).end(SILENT_MP3);
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`
      <style>
        body { margin: 0; background: white; }
        ._Choose_item_outer_ { display: inline-block; margin: 12px; }
        ._Choose_item_ { padding: 12px 24px; background: #333; color: #fff; cursor: pointer; }
      </style>
      <audio id="currentBgm" src="./game/bgm/intro.mp3"></audio>
      <div id="FullScreenClick" style="position:fixed;inset:0"></div>
      <div id="textBoxMain"><div><span class="_zhanwei_x" id="0">開場白</span></div></div>
      <div id="chooseContainer" style="position:fixed;top:120px;left:120px;z-index:10"></div>
      <script>
        fetch('game/scene/start.txt');
        const box = document.getElementById('chooseContainer');
        const glyph = document.querySelector('#textBoxMain span');
        const bgm = document.getElementById('currentBgm');
        document.getElementById('FullScreenClick').onclick = () => {
          box.innerHTML =
            '<div class="_Choose_item_outer_"><div class="_Choose_item_" data-route="routeA.txt">路線甲</div></div>' +
            '<div class="_Choose_item_outer_"><div class="_Choose_item_" data-route="routeB.txt">路線乙</div></div>';
          box.querySelectorAll('._Choose_item_').forEach(el => {
            el.onclick = () => {
              const route = el.dataset.route;
              box.innerHTML = '';
              fetch('game/scene/' + route).then(() => {
                glyph.textContent = route === 'routeB.txt' ? '進入乙線' : '進入甲線';
                if (${silentRouteB ? 'true' : 'false'}) bgm.setAttribute('src', '');
                else bgm.setAttribute('src', route === 'routeB.txt' ? './game/bgm/routeB.mp3' : './game/bgm/intro.mp3');
              });
            };
          });
        };
      </script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('port');
    const baseUrl = 'http://127.0.0.1:' + address.port + '/';
    const run = (extraArgs: string[]) => promisify(execFile)(process.execPath,
      ['dist/cli.js', 'playtest', '--url', baseUrl, ...extraArgs]).catch(e => ({ code: e.code, stdout: String(e.stdout), stderr: String(e.stderr) }));

    // Route B with matching BGM passes and records traced-route + choicesTaken.
    const okRun = await run(['--expect', expectBgm, '--choices', '2']);
    const report = JSON.parse(okRun.stdout);
    expect(report.ok).toBe(true);
    expect(report.stop).toBe('limit');
    expect(report.choices).toEqual([2]);
    expect(report.choicesTaken).toEqual([{ afterPage: 1, index: 2, text: '路線乙', optionCount: 2 }]);
    expect(report.pages[0].source).toMatchObject({ status: 'unique', evidence: 'linear-prefix', candidates: [{ path: 'start.txt', line: 2 }] });
    expect(report.pages[0].stage.bgm).toBe('intro.mp3');
    expect(report.pages[1].source).toMatchObject({ status: 'unique', evidence: 'traced-route', candidates: [{ path: 'routeB.txt', line: 2 }] });
    expect(report.pages[1].stage.bgm).toBe('routeB.mp3');

    // Wrong BGM fails with BGM_MISMATCH.
    const mismatchRun = await run(['--expect', expectMismatch, '--choices', '2']);
    const mismatchReport = JSON.parse(mismatchRun.stdout);
    expect(mismatchReport.ok).toBe(false);
    expect(mismatchReport.pages[1].issues).toContain('BGM_MISMATCH');

    // Silent BGM (src="") is read as "" (never document.baseURI) and passes bgm: "".
    // previewTarget() rejects query strings, so route silent mode via /games/silent/.
    const silentRun = await promisify(execFile)(process.execPath,
      ['dist/cli.js', 'playtest', '--url', baseUrl + 'games/silent/', '--expect', expectSilent, '--choices', '2']);
    const silentReport = JSON.parse(silentRun.stdout);
    expect(silentReport.ok).toBe(true);
    expect(silentReport.pages[1].stage.bgm).toBe('');

    // When routeB.mp3 is still playing against bgm: "", report BGM_MISMATCH.
    const wrongSilentRun = await run(['--expect', expectSilent, '--choices', '2']);
    expect(JSON.parse(wrongSilentRun.stdout).pages[1].issues).toContain('BGM_MISMATCH');

    // Recheck rejects mismatched --choices route with exit code 2.
    await writeFile(priorPath, okRun.stdout);
    const badRecheck = await run(['--expect', expectBgm, '--choices', '1', '--recheck', priorPath]);
    expect((badRecheck as { code?: number }).code).toBe(2);
    expect(badRecheck.stdout).toBe('');
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 45000);

it.runIf(process.env.WEBGAL_TEST_CHROME === '1')('handles silent bgm, choice_out_of_range, choice_disabled, and getUserInput inside #chooseContainer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'webgal-choice-edges-'));
  const silentSpec = join(dir, 'silent.json');
  await writeFile(silentSpec, JSON.stringify([{ text: '靜音', bgm: '' }]));

  const server = createServer((req, res) => {
    const mode = req.url!.split('/')[2];
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`
      <style>
        body { margin: 0; background: white; }
        ._Choose_item_outer_ { display: inline-block; margin: 12px; }
        ._Choose_item_ { padding: 12px 24px; background: #333; color: #fff; cursor: pointer; }
        ._Choose_item_disabled_ { opacity: 0.5; cursor: not-allowed; }
      </style>
      <audio id="currentBgm" src=""></audio>
      <div id="FullScreenClick" style="position:fixed;inset:0"></div>
      <div id="textBoxMain"><div><span class="_zhanwei_x" id="0">${mode === 'silent' ? '靜音' : '頁一'}</span></div></div>
      <div id="chooseContainer" style="position:fixed;top:120px;left:120px;z-index:10"></div>
      <script>
        const mode = '${mode}';
        const box = document.getElementById('chooseContainer');
        document.getElementById('FullScreenClick').onclick = () => {
          if (mode === 'out-of-range') {
            box.innerHTML = '<div class="_Choose_item_outer_"><div class="_Choose_item_">只有一項</div></div>';
          } else if (mode === 'disabled') {
            box.innerHTML =
              '<div class="_Choose_item_outer_"><div class="_Choose_item_">可選</div></div>' +
              '<div class="_Choose_item_outer_"><div class="_Choose_item_ _Choose_item_disabled_">不可選</div></div>';
          } else if (mode === 'user-input') {
            window.__clicked = false;
            box.innerHTML = '<div class="_Choose_item_outer_"><input id="user-input" value=""><button onclick="window.__clicked=true">確認</button></div>';
          }
        };
      </script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('port');
    const run = async (mode: string, extraArgs: string[]) => {
      const url = 'http://127.0.0.1:' + address.port + '/games/' + mode + '/';
      const result = await promisify(execFile)(process.execPath,
        ['dist/cli.js', 'playtest', '--url', url, ...extraArgs]).catch(e => {
          expect(e.code).toBe(1);
          return { stdout: String(e.stdout) };
        });
      return JSON.parse(result.stdout);
    };

    const silent = await run('silent', ['--expect', silentSpec]);
    expect.soft(silent.ok, 'silent ok').toBe(true);
    expect.soft(silent.pages[0]?.stage.bgm, 'silent bgm').toBe('');

    const outOfRange = await run('out-of-range', ['--pages', '2', '--choices', '2']);
    expect.soft(outOfRange.ok, 'outOfRange ok').toBe(false);
    expect.soft(outOfRange.stop, 'outOfRange stop').toBe('choice_out_of_range');
    expect.soft(outOfRange.choicesTaken, 'outOfRange taken').toEqual([]);

    const disabled = await run('disabled', ['--pages', '2', '--choices', '2']);
    expect.soft(disabled.ok, 'disabled ok').toBe(false);
    expect.soft(disabled.stop, 'disabled stop').toBe('choice_disabled');
    expect.soft(disabled.choicesTaken, 'disabled taken').toEqual([]);

    const userInput = await run('user-input', ['--pages', '2', '--choices', '1']);
    expect.soft(userInput.ok, 'userInput ok').toBe(false);
    expect.soft(userInput.stop, 'userInput stop').toBe('choice');
    expect.soft(userInput.choicesTaken, 'userInput taken').toEqual([]);
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 45000);

it.runIf(process.env.WEBGAL_TEST_CHROME === '1')('handles consecutive choose commands and ignores bgm -enter= for visual stability deadline', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'webgal-consec-choices-'));
  const expectPath = join(dir, 'expect.json');
  await writeFile(expectPath, JSON.stringify([{ text: '抵達終點', bgm: 'track.mp3' }]));
  const server = createServer((req, res) => {
    const reqPath = (req.url ?? '/').split('?')[0];
    if (reqPath === '/game/scene/start.txt') {
      return res.end('choose:Go:step2.txt;\n');
    }
    if (reqPath === '/game/scene/step2.txt') {
      return res.end('choose:Finish:end.txt;\n');
    }
    if (reqPath === '/game/scene/end.txt') {
      return res.end('bgm:track.mp3 -enter=6000 -next;\n林:抵達終點;\n');
    }
    if (reqPath === '/game/bgm/track.mp3') {
      return res.writeHead(200, { 'Content-Type': 'audio/mpeg' }).end(SILENT_MP3);
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`
      <style>
        body { margin: 0; background: white; }
        ._Choose_item_outer_ { display: inline-block; margin: 12px; }
        ._Choose_item_ { padding: 12px 24px; background: #333; color: #fff; cursor: pointer; }
      </style>
      <audio id="currentBgm" src=""></audio>
      <div id="FullScreenClick" style="position:fixed;inset:0"></div>
      <div id="textBoxMain"><div><span class="_zhanwei_x" id="0"></span></div></div>
      <div id="chooseContainer" style="position:fixed;top:120px;left:120px;z-index:10"></div>
      <script>
        fetch('game/scene/start.txt');
        const box = document.getElementById('chooseContainer');
        const glyph = document.querySelector('#textBoxMain span');
        const bgm = document.getElementById('currentBgm');
        function renderStep1() {
          box.innerHTML = '<div class="_Choose_item_outer_"><div class="_Choose_deco_"></div><div class="_Choose_item_">Go</div></div>';
          box.querySelector('._Choose_item_').onclick = () => {
            fetch('game/scene/step2.txt').then(() => {
              // Replace Choice 1 directly with Choice 2 without an empty intermediate frame.
              box.innerHTML = '<div class="_Choose_item_outer_"><div class="_Choose_item_">Finish</div></div>';
              box.querySelector('._Choose_item_').onclick = () => {
                fetch('game/scene/end.txt').then(() => {
                  // Match real WebGAL 4.6.7 unmountPerform("choose"), which leaves <div></div>.
                  box.innerHTML = '<div></div>';
                  bgm.setAttribute('src', '/game/bgm/track.mp3');
                  glyph.textContent = '抵達終點';
                });
              };
            });
          };
        }
        renderStep1();
      </script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('port');
    const url = 'http://127.0.0.1:' + address.port + '/';
    const { stdout } = await promisify(execFile)(process.execPath,
      ['dist/cli.js', 'playtest', '--url', url, '--expect', expectPath, '--choices', '1,1']);
    const report = JSON.parse(stdout);
    expect(report.ok).toBe(true);
    expect(report.stop).toBe('limit');
    expect(report.choicesTaken).toEqual([
      { afterPage: 0, index: 1, text: 'Go', optionCount: 1 },
      { afterPage: 0, index: 1, text: 'Finish', optionCount: 1 },
    ]);
    expect(report.pages[0].stage.bgm).toBe('track.mp3');
    expect(report.pages[0].source).toMatchObject({
      status: 'unique', evidence: 'traced-route', candidates: [{ path: 'end.txt', line: 2 }],
    });
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 45000);

it.runIf(process.env.WEBGAL_TEST_CHROME === '1')('tightens readChoices selector, parent disabled checks, hit-test, and readBgm error handling in Chrome', async () => {
  const server = createServer((req, res) => {
    const reqPath = (req.url ?? '/').split('?')[0];
    if (reqPath === '/game/bgm/broken.mp3') {
      return res.writeHead(404).end();
    }
    if (/(?:^|\/)game\/bgm\//.test(reqPath)) {
      return res.writeHead(200, { 'Content-Type': 'audio/mpeg' }).end(SILENT_MP3);
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`
      <style>
        body { margin: 0; }
        .Choose_item_outer { position: relative; display: inline-block; margin: 12px; }
        .Choose_item { width: 120px; height: 40px; background: #333; color: #fff; }
        .disabled-parent { pointer-events: none; opacity: 0.5; }
        .overlay { position: absolute; inset: 0; background: rgba(255,0,0,0.5); z-index: 5; }
      </style>
      <audio id="currentBgm" src="/game/bgm/sub/theme%201.mp3"></audio>
      <div id="chooseContainer">
        <div class="Choose_item_outer">
          <div class="deco" style="width:10px;height:10px">deco</div>
          <div class="Choose_item">OK</div>
        </div>
        <div class="Choose_item_outer disabled-parent">
          <div class="Choose_item">ParentDisabled</div>
        </div>
        <div class="Choose_item_outer">
          <div class="Choose_item">Covered</div>
          <div class="overlay"></div>
        </div>
      </div>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('port');
    const base = 'http://127.0.0.1:' + address.port;
    const page = await browser.newPage();
    await page.goto(base + '/', { waitUntil: 'domcontentloaded' });

    const choices = await page.evaluate(readChoices);
    expect(choices.kind).toBe('choose');
    expect(choices.items).toHaveLength(3);
    expect(choices.items[0]).toMatchObject({ text: 'OK', disabled: false });
    expect(choices.items[0].point).not.toBeNull();
    expect(choices.items[1]).toMatchObject({ text: 'ParentDisabled', disabled: true, point: null });
    expect(choices.items[2]).toMatchObject({ text: 'Covered', disabled: false, point: null });

    // Emotion-styled WebGAL 4.6.7 default template (choose.scss -> css-* hashed classes).
    await page.evaluate(() => {
      document.getElementById('chooseContainer')!.innerHTML =
        '<div class="css-1vw1yyx">' +
          '<div class="css-1a0qwn0"><div class="css-191qauy" style="width:120px;height:40px;cursor:pointer">Route A</div></div>' +
          '<div class="css-1a0qwn0"><div class="css-locked" style="width:120px;height:40px;cursor:not-allowed">Route B</div></div>' +
        '</div>';
    });
    const emotionChoices = await page.evaluate(readChoices);
    expect(emotionChoices.kind).toBe('choose');
    expect(emotionChoices.items).toHaveLength(2);
    expect(emotionChoices.items[0]).toMatchObject({ text: 'Route A', disabled: false });
    expect(emotionChoices.items[0].point).not.toBeNull();
    expect(emotionChoices.items[1]).toMatchObject({ text: 'Route B', disabled: true });

    expect(await page.evaluate(readBgm)).toBe('sub/theme 1.mp3');
    await page.evaluate(origin => {
      document.getElementById('currentBgm')!.setAttribute('src', origin + '/game/bgm/track.mp3');
    }, base);
    expect(await page.evaluate(readBgm)).toBe('track.mp3');
    await page.evaluate(() => {
      document.getElementById('currentBgm')!.setAttribute('src', '/games/demo/game/bgm/a.mp3');
    });
    expect(await page.evaluate(readBgm)).toBe('a.mp3');
    await page.evaluate(() => {
      document.getElementById('currentBgm')!.setAttribute('src', '');
    });
    expect(await page.evaluate(readBgm)).toBe('');

    // Trigger a real MediaError on <audio id="currentBgm"> via 404 mp3 and load().
    await page.evaluate(async () => {
      const el = document.getElementById('currentBgm') as HTMLAudioElement;
      el.setAttribute('src', '/game/bgm/broken.mp3');
      await new Promise<void>(resolve => {
        el.addEventListener('error', () => resolve(), { once: true });
        el.load();
      });
    });
    expect(await page.evaluate(readBgm)).toBeNull();
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
  }
}, 30000);

it.runIf(process.env.WEBGAL_TEST_CHROME === '1')('supports direct jump (--scene/--line/--vars), --recheck, sync_timeout, and sync_incomplete in Chrome', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'webgal-direct-jump-'));
  const varsPath = join(dir, 'vars.json');
  const expectPath = join(dir, 'expect.json');
  const priorPath = join(dir, 'prior.json');
  await writeFile(varsPath, JSON.stringify([{ key: 'flag', value: 'ok' }]));
  await writeFile(expectPath, JSON.stringify([
    { text: '跳轉成功:ok', speaker: '林' },
    { text: '下一句', speaker: '林' },
  ]));

  const server = createServer((req, res) => {
    const reqPath = (req.url ?? '/').split('?')[0];
    if (reqPath.endsWith('/game/scene/start.txt')) {
      return res.end('林:標題開場;\n');
    }
    if (reqPath.endsWith('/game/scene/ch2.txt')) {
      return res.end('林:line1;\n林:line2;\n林:line3;\n林:跳轉成功:ok;\n林:下一句;\n');
    }
    const mode = reqPath.split('/')[2] || 'ok';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`
      <style>body { margin: 0; background: white; }</style>
      <div class="title-enter-container__center-text" style="position:fixed;left:10px;top:10px">Enter</div>
      <div class="_langWrapper_test" id="langModal" style="position:fixed;inset:0;z-index:20;display:${mode === 'ok' ? 'flex' : 'none'};align-items:center;justify-content:center;background:rgba(0,0,0,0.4)">
        <div class="_langSelect_test" style="padding:16px;background:#fff"><span onclick="document.getElementById('langModal').style.display='none'">简体中文</span></div>
      </div>
      <div id="FullScreenClick" style="position:fixed;inset:0;display:none"></div>
      <div id="textBoxMain" style="display:none">
        <div><span class="_zhanwei_x showname">林</span></div>
        <div><span id="0" class="_zhanwei_x"></span></div>
      </div>
      <script>
        const mode = '${mode}';
        const glyph = document.getElementById('0');
        const box = document.getElementById('textBoxMain');
        const click = document.getElementById('FullScreenClick');
        fetch('game/scene/start.txt');
        const ws = new WebSocket('ws://' + location.host + '/api/webgalsync', 'webgal-editor-preview-sync.v1');
        ws.onopen = () => {
          ws.send(JSON.stringify({ kind: 'request', type: 'session.register-preview', requestId: 'reg-1', payload: {} }));
        };
        ws.onmessage = ev => {
          const msg = JSON.parse(ev.data);
          if (msg.kind === 'response' && msg.type === 'session.register-preview') {
            ws.send(JSON.stringify({ kind: 'event', type: 'preview.ready.updated', payload: { ready: true } }));
            return;
          }
          if (msg.kind === 'request' && msg.type === 'preview.command.sync-scene') {
            if (mode === 'error-response') {
              ws.send(JSON.stringify({
                kind: 'error',
                type: 'preview.command.sync-scene',
                requestId: msg.requestId,
                payload: { message: 'sync rejected' },
              }));
              return;
            }
            if (mode === 'stale-pre-ack') {
              // Emit a stale initial snapshot AFTER sync-scene is dispatched but BEFORE ACK.
              ws.send(JSON.stringify({
                kind: 'event',
                type: 'stage.snapshot.updated',
                payload: { sceneName: 'start.txt', sentenceId: 0 },
              }));
            }
            ws.send(JSON.stringify({ kind: 'response', type: 'preview.command.sync-scene', requestId: msg.requestId, payload: {} }));
            if (mode === 'timeout') {
              ws.send(JSON.stringify({
                kind: 'event',
                type: 'preview.event.fast-preview-timeout',
                payload: { sceneName: msg.payload.sceneName, sentenceId: msg.payload.sentenceId, elapsedMs: 120 },
              }));
              return;
            }
            fetch('game/scene/' + msg.payload.sceneName).then(() => {
              const flagVar = (msg.payload.debugVariables || []).find(v => v.key === 'flag');
              const suffix = flagVar ? flagVar.value : 'missing';
              document.querySelector('.title-enter-container__center-text').style.display = 'none';
              box.style.display = 'block';
              click.style.display = 'block';
              if (mode === 'incomplete') {
                glyph.textContent = 'line2';
                ws.send(JSON.stringify({
                  kind: 'event',
                  type: 'stage.snapshot.updated',
                  payload: { sceneName: 'ch2.txt', sentenceId: 2 },
                }));
                return;
              }
              glyph.textContent = '跳轉成功:' + suffix;
              click.onclick = () => { glyph.textContent = '下一句'; };
              ws.send(JSON.stringify({
                kind: 'event',
                type: 'stage.snapshot.updated',
                payload: { sceneName: 'ch2.txt', sentenceId: 4 },
              }));
            });
          }
        };
      </script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('port');
    const run = (mode: string, extra: string[]) => promisify(execFile)(
      process.execPath,
      ['dist/cli.js', 'playtest', '--url', `http://127.0.0.1:${address.port}/games/${mode}/`, ...extra],
    ).catch(e => ({ code: e.code, stdout: String(e.stdout), stderr: String(e.stderr) }));

    const okRes = await run('ok', ['--scene', 'ch2.txt', '--line', '4', '--vars', varsPath, '--expect', expectPath]);
    const okReport = JSON.parse(okRes.stdout);
    expect(okReport.ok, okRes.stdout).toBe(true);
    expect(okReport.stop).toBe('limit');
    expect(okReport.jump).toEqual({ scene: 'ch2.txt', line: 4, settledScene: 'ch2.txt', settledLine: 4 });
    expect(okReport.warnings).toEqual([
      'Direct jump resets prior-scene GameVar unless supplied via --vars; evidence "direct-jump" does not prove full-game reachability from start.txt.',
    ]);
    expect(okReport.pages[0].source).toMatchObject({ status: 'unique', evidence: 'direct-jump', candidates: [{ path: 'ch2.txt', line: 4 }] });
    expect(okReport.pages[1].source).toMatchObject({ status: 'unique', evidence: 'direct-jump', candidates: [{ path: 'ch2.txt', line: 5 }] });

    await writeFile(priorPath, okRes.stdout);
    const recheckRes = await run('ok', ['--scene', 'ch2.txt', '--line', '4', '--vars', varsPath, '--expect', expectPath, '--recheck', priorPath]);
    const recheckReport = JSON.parse(recheckRes.stdout);
    expect(recheckReport.ok).toBe(true);
    expect(recheckReport.recheck).toEqual({ resolved: [], remaining: [], added: [], unverified: [] });

    const timeoutRes = await run('timeout', ['--scene', 'ch2.txt', '--line', '4', '--vars', varsPath, '--expect', expectPath]);
    const timeoutReport = JSON.parse(timeoutRes.stdout);
    expect(timeoutReport.ok).toBe(false);
    expect(timeoutReport.stop).toBe('sync_timeout');

    const incompleteRes = await run('incomplete', ['--scene', 'ch2.txt', '--line', '4', '--vars', varsPath, '--expect', expectPath]);
    const incompleteReport = JSON.parse(incompleteRes.stdout);
    expect(incompleteReport.ok).toBe(false);
    expect(incompleteReport.stop).toBe('sync_incomplete');

    const staleRes = await run('stale-pre-ack', ['--scene', 'ch2.txt', '--line', '4', '--vars', varsPath, '--expect', expectPath]);
    const staleReport = JSON.parse(staleRes.stdout);
    expect(staleReport.ok, staleRes.stdout).toBe(true);
    expect(staleReport.stop).toBe('limit');
    expect(staleReport.jump).toEqual({ scene: 'ch2.txt', line: 4, settledScene: 'ch2.txt', settledLine: 4 });

    const errorStarted = Date.now();
    const errorRes = await run('error-response', ['--scene', 'ch2.txt', '--line', '4', '--vars', varsPath, '--expect', expectPath]);
    const errorElapsed = Date.now() - errorStarted;
    const errorReport = JSON.parse(errorRes.stdout);
    expect(errorReport.ok).toBe(false);
    expect(errorReport.stop).toBe('sync_incomplete');
    expect(errorElapsed).toBeLessThan(4000);
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 45000);

it.runIf(process.env.WEBGAL_TEST_CHROME === '1')('runs --routes multi-route batch in one browser and distinguishes stale vocal carry-over from mismatch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'webgal-routes-vocal-'));
  const routesPath = join(dir, 'routes.json');
  await writeFile(routesPath, JSON.stringify([
    {
      name: 'carryOverSilent',
      choices: [1],
      expect: [
        { text: '有語音句', vocal: 'p1.mp3' },
        { text: '靜音沿用句', vocal: '' },
      ],
    },
    {
      name: 'mismatchNewVocal',
      choices: [2],
      expect: [
        { text: '有語音句', vocal: 'p1.mp3' },
        { text: '不該有語音句', vocal: '' },
      ],
    },
  ]));

  const server = createServer((req, res) => {
    const reqPath = (req.url ?? '/').split('?')[0];
    if (reqPath.startsWith('/game/vocal/')) {
      return res.writeHead(200, { 'Content-Type': 'audio/mpeg' }).end(SILENT_MP3);
    }
    if (reqPath === '/game/scene/start.txt') {
      return res.end('林:有語音句 -vocal=p1.mp3;\nchoose:沿用:a.txt|新語音:b.txt;\n');
    }
    if (reqPath === '/game/scene/a.txt') {
      return res.end('林:靜音沿用句;\n');
    }
    if (reqPath === '/game/scene/b.txt') {
      return res.end('林:不該有語音句 -vocal=p2.mp3;\n');
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`
      <style>
        body { margin: 0; background: white; }
        ._Choose_item_outer_ { display: inline-block; margin: 12px; }
        ._Choose_item_ { padding: 12px 24px; background: #333; color: #fff; cursor: pointer; }
      </style>
      <audio id="currentVocal" src=""></audio>
      <div id="FullScreenClick" style="position:fixed;inset:0"></div>
      <div id="textBoxMain"><div><span class="_zhanwei_x" id="0">有語音句</span></div></div>
      <div id="chooseContainer" style="position:fixed;top:120px;left:120px;z-index:10"></div>
      <script>
        fetch('game/scene/start.txt');
        const vocal = document.getElementById('currentVocal');
        vocal.setAttribute('src', './game/vocal/p1.mp3');
        fetch('game/vocal/p1.mp3');
        const box = document.getElementById('chooseContainer');
        const glyph = document.querySelector('#textBoxMain span');
        document.getElementById('FullScreenClick').onclick = () => {
          box.innerHTML =
            '<div class="_Choose_item_outer_"><div class="_Choose_item_" data-route="a.txt">沿用</div></div>' +
            '<div class="_Choose_item_outer_"><div class="_Choose_item_" data-route="b.txt">新語音</div></div>';
          box.querySelectorAll('._Choose_item_').forEach(el => {
            el.onclick = () => {
              const route = el.dataset.route;
              box.innerHTML = '';
              fetch('game/scene/' + route).then(() => {
                if (route === 'a.txt') {
                  // Stale #currentVocal.src remains p1.mp3 with NO new vocal request.
                  glyph.textContent = '靜音沿用句';
                } else {
                  // Route B triggers a brand-new vocal request p2.mp3.
                  vocal.setAttribute('src', './game/vocal/p2.mp3');
                  fetch('game/vocal/p2.mp3').then(() => {
                    glyph.textContent = '不該有語音句';
                  });
                }
              });
            };
          });
        };
      </script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('port');
    const url = `http://127.0.0.1:${address.port}/`;
    const result = await promisify(execFile)(
      process.execPath,
      ['dist/cli.js', 'playtest', '--url', url, '--routes', routesPath],
    ).catch(e => {
      expect(e.code).toBe(1);
      return { stdout: String(e.stdout) };
    });
    const report = JSON.parse(result.stdout);
    expect(report.ok).toBe(false);
    expect(report.summary).toEqual({ total: 2, passed: 1, failed: 1 });
    expect(report.routes).toHaveLength(2);
    expect(report.routes[0]).toMatchObject({ index: 1, name: 'carryOverSilent', ok: true, stop: 'limit' });
    expect(report.routes[0].pages[0].stage.vocal).toBe('p1.mp3');
    expect(report.routes[0].pages[1].stage).toMatchObject({ vocal: 'p1.mp3', vocalCarriedOver: true });
    expect(report.routes[1]).toMatchObject({ index: 2, name: 'mismatchNewVocal', ok: false, stop: 'limit' });
    expect(report.routes[1].pages[1].issues).toContain('VOCAL_MISMATCH');
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 45000);

it.runIf(process.env.WEBGAL_TEST_CHROME === '1')('ignores playEffect and prefetch requests for vocal carry-over while catching cached #currentVocal replays', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'webgal-vocal-edges-'));
  const expectPath = join(dir, 'expect.json');
  await writeFile(expectPath, JSON.stringify([
    { text: '第一句', vocal: 'line01.mp3' },
    { text: '第二句', vocal: '' },
  ]));

  const server = createServer((req, res) => {
    const reqPath = (req.url ?? '/').split('?')[0];
    const mode = reqPath.split('/')[2] || 'sfx-prefetch';
    if (reqPath.endsWith('/game/vocal/line01.mp3') || reqPath.endsWith('/game/vocal/door.mp3')) {
      return res.writeHead(200, {
        'Content-Type': 'audio/mpeg',
        'Cache-Control': 'public, max-age=3600',
      }).end(SILENT_MP3);
    }
    if (reqPath.endsWith('/game/scene/start.txt')) {
      return res.end('林:第一句 -vocal=line01.mp3;\n林:第二句;\n');
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`
      <style>body { margin: 0; background: white; }</style>
      <audio id="currentVocal" src="./game/vocal/line01.mp3"></audio>
      <div id="FullScreenClick" style="position:fixed;inset:0"></div>
      <div id="textBoxMain"><div><span class="_zhanwei_x" id="0">第一句</span></div></div>
      <script>
        const mode = '${mode}';
        const vocal = document.getElementById('currentVocal');
        const glyph = document.getElementById('0');
        fetch('game/scene/start.txt');
        vocal.play().catch(() => {});
        document.getElementById('FullScreenClick').onclick = () => {
          if (mode === 'sfx-prefetch') {
            // Prefetch same vocal file (non-media resourceType) and play a different SFX under game/vocal/.
            const link = document.createElement('link');
            link.rel = 'prefetch';
            link.as = 'audio';
            link.href = './game/vocal/line01.mp3';
            document.head.appendChild(link);
            const sfx = new Audio('./game/vocal/door.mp3');
            sfx.play().catch(() => {});
            glyph.textContent = '第二句';
          } else {
            // Replay #currentVocal on the exact same cached line01.mp3 without changing src.
            vocal.pause();
            vocal.currentTime = 0;
            vocal.play().catch(() => {});
            glyph.textContent = '第二句';
          }
        };
      </script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('port');
    const run = (mode: string) => promisify(execFile)(
      process.execPath,
      ['dist/cli.js', 'playtest', '--url', `http://127.0.0.1:${address.port}/games/${mode}/`, '--expect', expectPath],
    ).catch(e => ({ code: e.code, stdout: String(e.stdout), stderr: String(e.stderr) }));

    const sfxRes = await run('sfx-prefetch');
    const sfxReport = JSON.parse(sfxRes.stdout);
    expect(sfxReport.ok, sfxRes.stdout).toBe(true);
    expect(sfxReport.pages[0].stage.vocal).toBe('line01.mp3');
    expect(sfxReport.pages[1].stage).toMatchObject({ vocal: 'line01.mp3', vocalCarriedOver: true });
    expect(sfxReport.pages[1].issues).toEqual([]);

    const replayRes = await run('cached-replay');
    const replayReport = JSON.parse(replayRes.stdout);
    expect(replayReport.ok, replayRes.stdout).toBe(false);
    expect(replayReport.pages[1].stage.vocal).toBe('line01.mp3');
    expect(replayReport.pages[1].stage.vocalCarriedOver).toBeUndefined();
    expect(replayReport.pages[1].issues).toContain('VOCAL_MISMATCH');
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 45000);
