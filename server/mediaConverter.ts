import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { heightToQualityLabel, isSafePublicHttpUrl } from '../src/utils/source1Parser.ts';

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

let cachedFfprobeBinary: string | null = null;

export interface ProbedVideoMetadata {
  width: number;
  height: number;
  label: string;
  durationSec?: number;
}

const metadataCache = new Map<string, ProbedVideoMetadata | null>();

export function resolveFfprobeBinary(): string | null {
  if (cachedFfprobeBinary !== null) {
    return cachedFfprobeBinary || null;
  }
  const sysCheck = spawnSync('ffprobe', ['-version'], {
    shell: false,
    stdio: 'ignore',
    timeout: 2000,
  });
  cachedFfprobeBinary = sysCheck.status === 0 ? 'ffprobe' : '';
  return cachedFfprobeBinary || null;
}

function isAllowedLocalAsset(candidatePath: string): boolean {
  const assetsDir = path.resolve(process.cwd(), 'server/assets');
  const resolved = path.resolve(candidatePath);
  return resolved.startsWith(assetsDir + path.sep) && fs.existsSync(resolved);
}

function isSafeInputSource(input: string): boolean {
  return isSafePublicHttpUrl(input) || isAllowedLocalAsset(input);
}

function buildHeadersArg(referer?: string): string | null {
  const lines = [`User-Agent: ${DEFAULT_USER_AGENT}`];
  if (referer && isSafePublicHttpUrl(referer)) {
    const cleanRef = referer.replace(/[\r\n]/g, '').trim();
    if (cleanRef) lines.push(`Referer: ${cleanRef}`);
  }
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Probes real pixel dimensions AND duration (in seconds) of a local asset or remote stream URL
 * via ffprobe in a single lightweight pass (no online transcoding or conversion).
 */
export async function probeVideoMetadata(
  inputPathOrUrl: string,
  referer?: string
): Promise<ProbedVideoMetadata | null> {
  if (!isSafeInputSource(inputPathOrUrl)) return null;
  if (metadataCache.has(inputPathOrUrl)) {
    return metadataCache.get(inputPathOrUrl) || null;
  }

  const ffprobeBin = resolveFfprobeBinary();
  if (!ffprobeBin) return null;

  const args: string[] = ['-v', 'error'];
  const isHttp = /^https?:\/\//i.test(inputPathOrUrl);
  if (isHttp) {
    const headersArg = buildHeadersArg(referer);
    if (headersArg) args.push('-headers', headersArg);
    args.push('-allowed_extensions', 'ALL');
  }
  args.push(
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=width,height:format=duration',
    '-of',
    'json',
    inputPathOrUrl
  );

  const result = await new Promise<ProbedVideoMetadata | null>((resolve) => {
    const proc = spawn(ffprobeBin, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let out = '';
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      resolve(null);
    }, 4500);

    proc.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    proc.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 || !out.trim()) {
        resolve(null);
        return;
      }
      try {
        const parsed = JSON.parse(out) as {
          streams?: Array<{ width?: number; height?: number }>;
          format?: { duration?: string | number };
        };
        const stream = parsed.streams?.[0];
        const width = typeof stream?.width === 'number' ? stream.width : 0;
        const height = typeof stream?.height === 'number' ? stream.height : 0;
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
          resolve(null);
          return;
        }
        const rawDur =
          typeof parsed.format?.duration === 'number'
            ? parsed.format.duration
            : typeof parsed.format?.duration === 'string'
            ? Number.parseFloat(parsed.format.duration)
            : NaN;
        const durationSec =
          Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur) : undefined;

        resolve({
          width,
          height,
          label: heightToQualityLabel(width, height),
          durationSec,
        });
      } catch {
        resolve(null);
      }
    });
  });

  if (metadataCache.size > 300) metadataCache.clear();
  metadataCache.set(inputPathOrUrl, result);
  return result;
}

export async function probeVideoResolution(
  inputPathOrUrl: string,
  referer?: string
): Promise<{ width: number; height: number; label: string } | null> {
  const meta = await probeVideoMetadata(inputPathOrUrl, referer);
  if (!meta) return null;
  return {
    width: meta.width,
    height: meta.height,
    label: meta.label,
  };
}
