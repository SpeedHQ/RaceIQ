/** Windows AC EVO recording coordinator. Telemetry acquisition runs in its own Bun process. */
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { finished } from 'node:stream/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { captureVideo, gameWindow } from './splat-capture-video';
import { pairFrames } from './splat-capture-pair';

export async function cameraSetup(interactive: boolean, preset: string, hudEnabled: boolean) {
  const camera = { preset, hudEnabled, fovDegrees: 55 as number | null, fovAxis: 'vertical' as string | null,
    mountOffsetMetres: null as {right: number; up: number; forward: number} | null };
  if (!interactive) return camera;
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
  const lines = input[Symbol.asyncIterator]();
  const ask = async (message: string) => {
    console.log(message);
    const answer = await lines.next();
    if (answer.done) throw new Error('Capture canceled: input closed');
    return answer.value.trim();
  };
  try {
    while (true) {
      const value = await ask('AC EVO vertical FOV (Enter: 55; or enter degrees, e.g. 60, or unknown):');
      if (!value) break;
      if (value.toLowerCase() === 'unknown') { camera.fovDegrees = null; camera.fovAxis = null; break; }
      const [angle, axis, extra] = value.toLowerCase().split(/\s+/);
      if (!extra && +angle > 0 && +angle < 180 && (!axis || ['horizontal','vertical'].includes(axis))) {
        camera.fovDegrees = +angle; camera.fovAxis = axis || 'vertical'; break;
      }
      console.error('Expected degrees between 0 and 180, optionally followed by horizontal or vertical.');
    }
    while (true) {
      const value = await ask('Camera offset in metres: right up forward (Enter if unknown):');
      if (!value) break;
      const xyz = value.split(/\s+/).map(Number);
      if (xyz.length === 3 && xyz.every(Number.isFinite)) {
        const [right, up, forward] = xyz; camera.mountOffsetMetres = {right, up, forward}; break;
      }
      console.error('Expected three finite numbers.');
    }
    await ask('Confirm the game window. Press Enter to start or Ctrl+C to cancel.');
  } finally {
    input.close();
  }
  return camera;
}

async function record() {
  const {values} = parseArgs({options: { seconds: {type:'string'}, train:{type:'boolean'},
    'camera-preset':{type:'string',default:'bumper'}, hud:{type:'boolean',default:false} }});
  const seconds = values.seconds === undefined ? undefined : Number(values.seconds);
  if (seconds !== undefined && (!Number.isSafeInteger(seconds) || seconds < 1)) throw new Error('--seconds must be a positive integer');
  if (process.platform !== 'win32') throw new Error('Live capture requires Windows');
  for (const cmd of ['ffmpeg','ffprobe']) if (!Bun.which(cmd)) throw new Error(`${cmd} missing on PATH`);
  const target = await gameWindow();
  console.log(`Target: ${target.title}\nCamera metadata: ${values['camera-preset']}, HUD ${values.hud ? 'on' : 'off'}`);
  const camera = await cameraSetup(seconds === undefined, values['camera-preset'], values.hud);
  const now = new Date();
  const stamp = new Date(+now - now.getTimezoneOffset()*60000).toISOString().slice(0,19).replace(/[-:]/g,'').replace('T','-');
  const library = join(homedir(),'Videos','RaceIQ Splats');
  mkdirSync(library,{recursive:true});
  const folder = join(library,`AC EVO ${stamp}`);
  mkdirSync(folder); // Exclusive: never truncate or reuse a recording.
  console.log(`Output: ${folder}`);
  const poses = join(folder,'poses.csv');
  const log = createWriteStream(join(folder,'telemetry.log'),{flags:'wx'});
  const child = spawn(process.execPath,[join(import.meta.dir,'splat-recording.ts'),'--live',poses],{stdio:'pipe'});
  child.stdout.pipe(log,{end:false}); child.stderr.pipe(log,{end:false});
  const lines = createInterface({input:child.stdout});
  const ready = Promise.withResolvers<Record<string, unknown>>();
  const controller = new AbortController();
  function abort(error: Error) { ready.reject(error); controller.abort(error); }
  const interrupt = () => abort(new Error('Capture interrupted'));
  process.once('SIGINT',interrupt);
  lines.on('line', line => {
    if (line.startsWith('SPLAT_READY ')) {
      try { ready.resolve(JSON.parse(line.slice(12))); } catch { abort(new Error('Malformed telemetry metadata')); }
    }
  });
  let stopping = false;
  const exited = Promise.withResolvers<number | null>();
  child.once('error',err => { abort(err); exited.resolve(null); });
  child.once('close',code => {
    if (!stopping) abort(new Error(`Telemetry stopped (${code}); see telemetry.log`));
    exited.resolve(code);
  });
  log.on('error',abort);
  const timer = setTimeout(() => abort(new Error('No live pose in 20 seconds. Enter a driving session; see telemetry.log.')),20000);
  let frames: number[];
  let code: number | null;
  try {
    const meta = await ready.promise;
    clearTimeout(timer);
    writeFileSync(join(folder,'session.json'),JSON.stringify({...meta,camera},null,2),{flag:'wx'});
    frames = await captureVideo(target.hwnd,folder,seconds,controller.signal);
    controller.signal.throwIfAborted();
  } finally {
    stopping = true; clearTimeout(timer);
    if (child.exitCode === null && !child.stdin.destroyed) child.stdin.end('\n');
    const kill = setTimeout(() => child.kill(),5000);
    code = await exited.promise; clearTimeout(kill); lines.close(); log.end();
    process.off('SIGINT',interrupt);
    await finished(log);
  }
  if (code !== 0 && !controller.signal.aborted) throw new Error(`Telemetry exit ${code}; see telemetry.log`);
  await pairFrames(folder,frames);
  for (const file of ['poses.csv','telemetry.log','capture.log']) unlinkSync(join(folder,file));
  if (values.train) {
    const python = join(process.env.LOCALAPPDATA!, 'RaceIQ/splat-tools/cuda310/Scripts/python.exe');
    if (!existsSync(python)) throw new Error(`Recording saved. Training Python missing: ${python}`);
    if (await Bun.spawn([python,join(import.meta.dir,'splat-process.py'),folder],{stdio:['inherit','inherit','inherit']}).exited !== 0)
      throw new Error('Recording saved; training failed');
  }
}

if (import.meta.main) {
  try { await record(); } catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
}
