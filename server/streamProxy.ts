import type { Request, Response } from 'express';
import { spawn } from 'node:child_process';
import { isHtmlPayloadSample, isSafePublicHttpUrl } from '../src/utils/source1Parser.ts';

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

export interface ProxyMediaOptions {
  referer?: string;
  downloadFilename?: string;
  isDownload?: boolean;
  timeoutMs?: number;
  maxResumeAttempts?: number;
}

function parseContentRangeHeader(header: string | null): {
  start: number;
  end: number;
  total: number | null;
} | null {
  if (!header) return null;
  const match = header.match(/bytes\s+(\d+)-(\d+)\/(\d+|\*)/i);
  if (!match) return null;
  const start = Number.parseInt(match[1], 10);
  const end = Number.parseInt(match[2], 10);
  const total = match[3] === '*' ? null : Number.parseInt(match[3], 10);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return { start, end, total: total !== null && Number.isFinite(total) ? total : null };
}

export function inferVideoContentTypeAndExtension(
  targetUrl: string,
  upstreamContentType?: string | null
): { contentType: string; ext: string } {
  const ct = (upstreamContentType || '').toLowerCase().split(';')[0].trim();
  const urlLower = targetUrl.toLowerCase();

  if (ct === 'video/webm' || /\.webm(?:$|\?)/i.test(urlLower)) {
    return { contentType: 'video/webm', ext: '.webm' };
  }
  if (ct === 'video/x-matroska' || /\.mkv(?:$|\?)/i.test(urlLower)) {
    return { contentType: 'video/x-matroska', ext: '.mkv' };
  }
  if (ct === 'video/quicktime' || /\.mov(?:$|\?)/i.test(urlLower)) {
    return { contentType: 'video/quicktime', ext: '.mov' };
  }
  if (ct === 'video/mp2t' || /\.ts(?:$|\?)/i.test(urlLower)) {
    return { contentType: 'video/mp2t', ext: '.ts' };
  }
  return {
    contentType: ct.startsWith('video/') ? ct : 'video/mp4',
    ext: '.mp4',
  };
}

function waitForDrain(res: Response, abortedRef: { aborted: boolean }): Promise<boolean> {
  if (res.destroyed || res.writableEnded || abortedRef.aborted) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const cleanup = () => {
      res.off('drain', onDrain);
      res.off('close', onClose);
      res.off('error', onError);
    };
    const onDrain = () => {
      cleanup();
      resolve(true);
    };
    const onClose = () => {
      cleanup();
      resolve(false);
    };
    const onError = () => {
      cleanup();
      resolve(false);
    };
    res.once('drain', onDrain);
    res.once('close', onClose);
    res.once('error', onError);
  });
}

async function fetchUpstreamRange(
  url: string,
  referer: string | undefined,
  rangeHeader: string | undefined,
  timeoutMs: number,
  signal: AbortSignal
): Promise<globalThis.Response> {
  if (!isSafePublicHttpUrl(url)) {
    throw new Error('Blocked unsafe stream URL');
  }
  const headers: Record<string, string> = {
    Accept: '*/*',
    'User-Agent': DEFAULT_USER_AGENT,
  };
  if (rangeHeader) {
    headers.Range = rangeHeader;
  }
  if (referer && isSafePublicHttpUrl(referer)) {
    headers.Referer = referer;
  }

  const timerController = new AbortController();
  const onParentAbort = () => timerController.abort();
  signal.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => timerController.abort(), timeoutMs);

  try {
    return await fetch(url, {
      headers,
      redirect: 'follow',
      signal: timerController.signal,
    });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Lightweight preflight probe (`Range: bytes=0-511`) confirming a remote URL
 * actually returns downloadable binary video bytes rather than HTML, JSON, or HLS.
 */
export async function probeRemoteVideoStream(
  targetUrl: string,
  referer?: string,
  timeoutMs = 5000
): Promise<{ ok: boolean; status: number; contentType: string; reason?: string }> {
  if (!isSafePublicHttpUrl(targetUrl)) {
    return { ok: false, status: 400, contentType: '', reason: 'URL non autorisée' };
  }
  const ac = new AbortController();
  try {
    const res = await fetchUpstreamRange(targetUrl, referer, 'bytes=0-511', timeoutMs, ac.signal);
    if (!res.ok || !res.body) {
      return {
        ok: false,
        status: res.status,
        contentType: res.headers.get('content-type') || '',
        reason: `HTTP ${res.status}`,
      };
    }
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('application/json') || ct.includes('mpegurl')) {
      return { ok: false, status: res.status, contentType: ct, reason: `Type ${ct}` };
    }
    const reader = res.body.getReader();
    const first = await reader.read().catch(() => ({ done: true, value: undefined }));
    await reader.cancel().catch(() => {});
    if (first.done || !first.value) {
      return { ok: false, status: res.status, contentType: ct, reason: 'Réponse vide' };
    }
    const sample = Buffer.from(first.value).subarray(0, 256).toString('utf8');
    const trimmed = sample.trimStart();
    if (
      isHtmlPayloadSample(ct, sample) ||
      trimmed.startsWith('#EXTM3U') ||
      (trimmed.startsWith('{') && ct.includes('json'))
    ) {
      return { ok: false, status: res.status, contentType: ct, reason: 'Flux non binaire' };
    }
    return { ok: true, status: res.status, contentType: ct };
  } catch {
    return { ok: false, status: 0, contentType: '', reason: 'Délai dépassé' };
  } finally {
    ac.abort();
  }
}

/**
 * Streams a remote video file to the browser with:
 * - Proper backpressure (`drain`) so Node never stalls or overflows memory
 * - Automatic upstream `Range` resume when a CDN drops a TCP stream mid-episode/download
 * - Strict completeness verification (`res.destroy` instead of `res.end` if bytes are truncated)
 *
 * Returns `true` if headers were sent and streaming handled; `false` if upstream failed before headers.
 */
export async function streamRemoteVideoResilient(
  targetUrl: string,
  req: Request,
  res: Response,
  options: ProxyMediaOptions = {}
): Promise<boolean> {
  if (!isSafePublicHttpUrl(targetUrl)) return false;

  const isDownload = Boolean(options.isDownload);
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxResumeAttempts = options.maxResumeAttempts ?? (isDownload ? 8 : 3);
  const clientAborted = { aborted: false };
  const abortController = new AbortController();

  const onReqClose = () => {
    if (!res.writableEnded) {
      clientAborted.aborted = true;
      abortController.abort();
    }
  };
  req.on('close', onReqClose);

  try {
    const rawClientRange = typeof req.headers.range === 'string' ? req.headers.range.trim() : '';
    const clientRangeHeader = /^bytes=\d*-\d*$/i.test(rawClientRange) ? rawClientRange : undefined;

    const initialRes = await fetchUpstreamRange(
      targetUrl,
      options.referer,
      clientRangeHeader,
      timeoutMs,
      abortController.signal
    );

    if (!initialRes.ok || !initialRes.body) {
      return false;
    }

    const upstreamCt = initialRes.headers.get('content-type') || '';
    const initialReader = initialRes.body.getReader();
    const firstRead = await initialReader.read();
    if (firstRead.done || !firstRead.value) {
      return false;
    }

    const firstBuf = Buffer.from(firstRead.value);
    const firstSample = firstBuf.subarray(0, 256).toString('utf8');
    if (isHtmlPayloadSample(upstreamCt, firstSample)) {
      return false;
    }

    const { contentType, ext } = inferVideoContentTypeAndExtension(
      initialRes.url || targetUrl,
      upstreamCt
    );
    const parsedRange = parseContentRangeHeader(initialRes.headers.get('content-range'));
    const rawContentLength = initialRes.headers.get('content-length');
    const parsedContentLength = rawContentLength ? Number.parseInt(rawContentLength, 10) : NaN;

    const initialStartByte = parsedRange ? parsedRange.start : 0;
    const expectedTotalForResponse =
      Number.isFinite(parsedContentLength) && parsedContentLength > 0
        ? parsedContentLength
        : parsedRange
        ? parsedRange.end - parsedRange.start + 1
        : null;
    const requestedEndByte = parsedRange ? parsedRange.end : null;

    res.status(initialRes.status);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    if (initialRes.headers.get('content-range')) {
      res.setHeader('Content-Range', initialRes.headers.get('content-range')!);
    }
    if (expectedTotalForResponse !== null) {
      res.setHeader('Content-Length', String(expectedTotalForResponse));
    }
    if (options.downloadFilename) {
      const baseWithoutExt = options.downloadFilename.replace(/\.(?:mp4|webm|mkv|mov|ts)$/i, '');
      const safeName = `${baseWithoutExt}${ext}`.replace(/[^a-zA-Z0-9._-]/g, '_');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    }

    let bytesSent = 0;

    const writeChunk = async (buf: Buffer): Promise<boolean> => {
      if (clientAborted.aborted || res.destroyed || res.writableEnded) return false;
      bytesSent += buf.length;
      const canContinue = res.write(buf);
      if (!canContinue) {
        return await waitForDrain(res, clientAborted);
      }
      return true;
    };

    if (!(await writeChunk(firstBuf))) {
      return true;
    }

    const drainReader = async (reader: ReadableStreamDefaultReader<Uint8Array>): Promise<boolean> => {
      while (!clientAborted.aborted) {
        const { done, value } = await reader.read();
        if (done) return true;
        if (value && value.byteLength > 0) {
          const ok = await writeChunk(Buffer.from(value));
          if (!ok) return false;
        }
      }
      return false;
    };

    try {
      await drainReader(initialReader);
    } catch {
      // Upstream TCP stream dropped mid-transfer; resume via Range below if possible
    }

    let resumeAttempt = 0;
    while (
      !clientAborted.aborted &&
      !res.destroyed &&
      expectedTotalForResponse !== null &&
      bytesSent < expectedTotalForResponse &&
      resumeAttempt < maxResumeAttempts
    ) {
      resumeAttempt++;
      const nextByteStart = initialStartByte + bytesSent;
      const rangeStr =
        requestedEndByte !== null
          ? `bytes=${nextByteStart}-${requestedEndByte}`
          : `bytes=${nextByteStart}-`;

      await new Promise((r) => setTimeout(r, Math.min(3000, 450 * resumeAttempt)));
      if (clientAborted.aborted || res.destroyed) break;

      try {
        const resumeRes = await fetchUpstreamRange(
          targetUrl,
          options.referer,
          rangeStr,
          timeoutMs,
          abortController.signal
        );
        if (resumeRes.status === 429 || resumeRes.status === 503 || resumeRes.status >= 500) {
          continue;
        }
        if (resumeRes.status !== 206 || !resumeRes.body) {
          break;
        }
        const resumeRange = parseContentRangeHeader(resumeRes.headers.get('content-range'));
        if (!resumeRange || resumeRange.start !== nextByteStart) {
          break;
        }
        const resumeReader = resumeRes.body.getReader();
        await drainReader(resumeReader);
      } catch {
        // Continue to next resume attempt
      }
    }

    if (clientAborted.aborted || res.destroyed) {
      return true;
    }

    // CRITICAL: If upstream promised `expectedTotalForResponse` bytes and we received less after retries,
    // abort/destroy the socket so Chrome does NOT treat a truncated 3-minute file as a completed download!
    if (expectedTotalForResponse !== null && bytesSent < expectedTotalForResponse) {
      res.destroy(
        new Error(`Incomplete stream transfer (${bytesSent}/${expectedTotalForResponse} bytes)`)
      );
      return true;
    }

    res.end();
    return true;
  } catch {
    if (res.headersSent && !res.destroyed && !res.writableEnded) {
      res.destroy(new Error('Upstream stream failed mid-transfer'));
      return true;
    }
    return false;
  } finally {
    req.off('close', onReqClose);
  }
}

/**
 * Lightweight probe confirming an HLS .m3u8 playlist is live and accessible.
 */
export async function probeHlsStream(
  targetUrl: string,
  referer?: string,
  timeoutMs = 5000
): Promise<{ ok: boolean; status: number; contentType: string; reason?: string }> {
  if (!isSafePublicHttpUrl(targetUrl)) {
    return { ok: false, status: 400, contentType: '', reason: 'URL non autorisée' };
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {
      Accept: '*/*',
      'User-Agent': DEFAULT_USER_AGENT,
    };
    if (referer && isSafePublicHttpUrl(referer)) {
      headers.Referer = referer;
    }
    const res = await fetch(targetUrl, {
      headers,
      redirect: 'follow',
      signal: ac.signal,
    });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok) {
      return { ok: false, status: res.status, contentType: ct, reason: `HTTP ${res.status}` };
    }
    const textSample = await res.text().catch(() => '');
    const trimmed = textSample.trimStart();
    if (trimmed.startsWith('#EXTM3U') || trimmed.includes('#EXT-X-') || ct.includes('mpegurl')) {
      return { ok: true, status: res.status, contentType: ct || 'application/vnd.apple.mpegurl' };
    }
    return { ok: false, status: res.status, contentType: ct, reason: 'Réponse HLS invalide' };
  } catch {
    return { ok: false, status: 0, contentType: '', reason: 'Délai dépassé' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Streams an HLS (.m3u8) playlist as a fused, single MP4 file download in real-time
 * using lossless ffmpeg stream copy (`-c copy -movflags frag_keyframe+empty_moov+default_base_moof`).
 * Minimal CPU, no quality loss, pipes fragmented MP4 bytes directly to the client response.
 */
export async function streamHlsAsMergedDownload(
  hlsUrl: string,
  req: Request,
  res: Response,
  options: ProxyMediaOptions = {}
): Promise<boolean> {
  if (!isSafePublicHttpUrl(hlsUrl)) return false;

  const userAgent = DEFAULT_USER_AGENT;
  let headersParam = `User-Agent: ${userAgent}\r\n`;
  if (options.referer && isSafePublicHttpUrl(options.referer)) {
    headersParam += `Referer: ${options.referer}\r\n`;
  }

  const baseWithoutExt = (options.downloadFilename || 'video')
    .replace(/\.(?:mp4|webm|mkv|mov|ts|m3u8)$/i, '');
  const safeName = `${baseWithoutExt}.mp4`.replace(/[^a-zA-Z0-9._-]/g, '_');

  const runFfmpeg = (withAacBsf: boolean): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      let clientDisconnected = false;
      let headersSent = false;
      let procExited = false;

      const ffmpegArgs = [
        '-y',
        '-loglevel', 'error',
        '-allowed_extensions', 'ALL',
        '-headers', headersParam,
        '-rw_timeout', '25000000',
        '-i', hlsUrl,
        '-map', '0:v:0',
        '-map', '0:a?',
        '-c', 'copy',
        ...(withAacBsf ? ['-bsf:a', 'aac_adtstoasc'] : []),
        '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
        '-f', 'mp4',
        'pipe:1',
      ];

      const proc = spawn('ffmpeg', ffmpegArgs, {
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const cleanup = () => {
        req.off('close', onReqClose);
        if (!procExited) {
          try {
            proc.kill('SIGKILL');
          } catch {}
        }
      };

      const onReqClose = () => {
        clientDisconnected = true;
        cleanup();
      };
      req.on('close', onReqClose);

      proc.stdout.on('data', (chunk: Buffer) => {
        if (clientDisconnected || res.destroyed || res.writableEnded) {
          return;
        }
        if (!headersSent) {
          headersSent = true;
          res.status(200);
          res.setHeader('Content-Type', 'video/mp4');
          res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
          res.setHeader('Cache-Control', 'no-cache');
        }
        const canWrite = res.write(chunk);
        if (!canWrite) {
          proc.stdout.pause();
          res.once('drain', () => {
            if (!clientDisconnected && !res.destroyed) {
              proc.stdout.resume();
            }
          });
        }
      });

      proc.on('error', (err) => {
        cleanup();
        if (!headersSent) {
          resolve(false);
        } else {
          if (!res.destroyed && !res.writableEnded) {
            res.destroy(err);
          }
          resolve(true);
        }
      });

      proc.on('close', (code) => {
        procExited = true;
        cleanup();
        if (!headersSent) {
          resolve(false);
        } else {
          if (!res.destroyed && !res.writableEnded) {
            res.end();
          }
          resolve(true);
        }
      });
    });
  };

  const ok = await runFfmpeg(true);
  if (ok || res.headersSent) {
    return ok;
  }
  return await runFfmpeg(false);
}

