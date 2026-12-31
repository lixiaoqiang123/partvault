import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

export interface SafeFetchResult {
  buffer: Buffer;
  finalUrl: string;
  contentType: string;
  contentDisposition: string | null;
}

function stripBrackets(hostname: string): string {
  const h = hostname.trim();
  if (h.startsWith('[') && h.endsWith(']')) {
    return h.slice(1, -1);
  }
  return h;
}

function parseIpv4ToUint32(ip: string): number | null {
  if (!net.isIPv4(ip)) return null;
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    return null;
  }
  return (((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0);
}

function isPrivateOrReservedIpv4Num(num: number): boolean {
  const a = (num >>> 24) & 0xff;
  const b = (num >>> 16) & 0xff;
  const c = (num >>> 8) & 0xff;

  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 Loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 Link-local & Cloud Metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF Protocol Assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 Benchmark
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // Multicast & Reserved (224.0.0.0/4, 240.0.0.0/4)
  return false;
}

/**
 * Parse any valid IPv6 literal (including :: compression, zone IDs, and trailing IPv4 dotted-quad)
 * into eight 16-bit big-endian segments.
 */
function parseIpv6ToSegments(rawIp: string): number[] | null {
  const cleaned = stripBrackets(rawIp).split('%')[0].toLowerCase();
  if (!net.isIPv6(cleaned)) return null;

  let working = cleaned;
  // Convert trailing embedded IPv4 (e.g. ::ffff:127.0.0.1, ::ffff:0:127.0.0.1, 64:ff9b::127.0.0.1) to two 16-bit hex groups
  const lastColon = working.lastIndexOf(':');
  if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
    const v4Part = working.slice(lastColon + 1);
    const v4Num = parseIpv4ToUint32(v4Part);
    if (v4Num === null) return null;
    const hi = ((v4Num >>> 16) & 0xffff).toString(16);
    const lo = (v4Num & 0xffff).toString(16);
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const sides = working.split('::');
  if (sides.length > 2) return null;

  const parseSide = (s: string): number[] | null => {
    if (!s) return [];
    const parts = s.split(':');
    const nums: number[] = [];
    for (const p of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(p)) return null;
      nums.push(parseInt(p, 16));
    }
    return nums;
  };

  const left = parseSide(sides[0]);
  const right = sides.length === 2 ? parseSide(sides[1]) : [];
  if (!left || !right) return null;

  if (sides.length === 1) {
    return left.length === 8 ? left : null;
  }

  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = stripBrackets(rawIp);

  const v4 = parseIpv4ToUint32(ip);
  if (v4 !== null) {
    return isPrivateOrReservedIpv4Num(v4);
  }

  const seg = parseIpv6ToSegments(ip);
  if (!seg) return true; // Reject unparseable IP strings conservatively

  const isZero = (from: number, to: number) => {
    for (let i = from; i <= to; i += 1) {
      if (seg[i] !== 0) return false;
    }
    return true;
  };

  // ::/128 (unspecified) and ::1/128 (loopback)
  if (isZero(0, 6) && (seg[7] === 0 || seg[7] === 1)) return true;

  // ::/96 deprecated IPv4-compatible IPv6 (e.g. ::127.0.0.1)
  if (isZero(0, 5)) {
    const embeddedV4 = (((seg[6] << 16) | seg[7]) >>> 0);
    return isPrivateOrReservedIpv4Num(embeddedV4);
  }

  // ::ffff:0:0/96 IPv4-mapped IPv6 (e.g. ::ffff:7f00:1, ::ffff:a9fe:a9fe)
  if (isZero(0, 4) && seg[5] === 0xffff) {
    const embeddedV4 = (((seg[6] << 16) | seg[7]) >>> 0);
    return isPrivateOrReservedIpv4Num(embeddedV4);
  }

  // ::ffff:0:0:0/96 IPv4-translated IPv6 (RFC 2765, e.g. ::ffff:0:127.0.0.1)
  if (isZero(0, 3) && seg[4] === 0xffff && seg[5] === 0) {
    const embeddedV4 = (((seg[6] << 16) | seg[7]) >>> 0);
    return isPrivateOrReservedIpv4Num(embeddedV4);
  }

  // 64:ff9b::/96 (RFC 6052 well-known NAT64) & 64:ff9b:1::/48 (RFC 8215 local-use NAT64)
  if (seg[0] === 0x0064 && seg[1] === 0xff9b) {
    if (seg[2] === 0x0001) return true; // Local-use NAT64 always blocked
    if (isZero(2, 5)) {
      const embeddedV4 = (((seg[6] << 16) | seg[7]) >>> 0);
      return isPrivateOrReservedIpv4Num(embeddedV4);
    }
  }

  // 100::/64 Discard-Only (RFC 6666)
  if (seg[0] === 0x0100 && isZero(1, 3)) return true;

  // 2001::/32 Teredo, 2001:2::/48 Benchmarking, 2001:10::/28 ORCHID, 2001:20::/28 ORCHIDv2, 2001:db8::/32 Documentation
  if (seg[0] === 0x2001) {
    if (seg[1] === 0x0000 || seg[1] === 0x0db8) return true;
    if (seg[1] === 0x0002 && seg[2] === 0x0000) return true;
    if ((seg[1] & 0xfff0) === 0x0010 || (seg[1] & 0xfff0) === 0x0020) return true;
  }

  // 2002::/16 6to4 (embedded IPv4 in seg[1], seg[2])
  if (seg[0] === 0x2002) {
    const embeddedV4 = (((seg[1] << 16) | seg[2]) >>> 0);
    if (isPrivateOrReservedIpv4Num(embeddedV4)) return true;
  }

  // fc00::/7 Unique Local Address (ULA)
  if ((seg[0] & 0xfe00) === 0xfc00) return true;

  // fe80::/10 Link-Local & fec0::/10 deprecated Site-Local
  if ((seg[0] & 0xffc0) === 0xfe80 || (seg[0] & 0xffc0) === 0xfec0) return true;

  // ff00::/8 Multicast
  if ((seg[0] & 0xff00) === 0xff00) return true;

  return false;
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

class FetchTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FetchTimeoutError';
  }
}

function formatTimeoutLabel(timeoutMs: number): string {
  return timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)}秒` : `${timeoutMs}毫秒`;
}

function formatNetworkError(err: unknown): string {
  if (err instanceof AggregateError) {
    const details = err.errors
      .map((e) => (e instanceof Error ? e.message || (e as NodeJS.ErrnoException).code || e.name : String(e)))
      .filter(Boolean);
    if (details.length > 0) return details.join('; ');
    return (err as NodeJS.ErrnoException).code || '所有候选 IP 均连接失败';
  }
  if (err instanceof Error) {
    return err.message || (err as NodeJS.ErrnoException).code || err.name;
  }
  return String(err);
}

function withTimeout<T>(promise: Promise<T>, ms: number, timeoutMessage: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new FetchTimeoutError(timeoutMessage));
    }, Math.max(1, ms));
    timer.unref?.();
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export async function resolveAndAssertPublicAddresses(
  rawUrl: string,
  allowUnsafeLocalForTests = false,
  timeoutMs?: number,
  timeoutLabel?: string,
): Promise<{ parsed: URL; addresses: ResolvedAddress[] }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('URL 格式无效');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http 或 https 链接');
  }

  const hostname = stripBrackets(parsed.hostname).toLowerCase();
  if (!hostname) {
    throw new Error('URL 缺少有效主机名');
  }

  if (!allowUnsafeLocalForTests) {
    if (hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
      throw new Error('禁止访问本地或内网地址');
    }
  }

  const ipFamily = net.isIP(hostname);
  if (ipFamily === 4 || ipFamily === 6) {
    if (!allowUnsafeLocalForTests && isPrivateOrReservedIp(hostname)) {
      throw new Error('禁止访问内网或保留 IP 地址');
    }
    return { parsed, addresses: [{ address: hostname, family: ipFamily }] };
  }

  let resolved: Array<{ address: string; family: number }>;
  try {
    const lookupPromise = dns.lookup(hostname, { all: true, verbatim: true });
    resolved =
      timeoutMs !== undefined
        ? await withTimeout(lookupPromise, timeoutMs, `下载超时（${timeoutLabel ?? formatTimeoutLabel(timeoutMs)}）`)
        : await lookupPromise;
  } catch (err) {
    if (err instanceof FetchTimeoutError) {
      throw err;
    }
    throw new Error(`无法解析目标域名: ${hostname}`);
  }
  if (resolved.length === 0) {
    throw new Error(`域名无可用解析记录: ${hostname}`);
  }

  const validated: ResolvedAddress[] = [];
  const seen = new Set<string>();
  for (const entry of resolved) {
    if (!allowUnsafeLocalForTests && isPrivateOrReservedIp(entry.address)) {
      throw new Error(`目标域名 ${hostname} 解析到了内网或保留地址，已拦截`);
    }
    const family: 4 | 6 = entry.family === 6 ? 6 : 4;
    const key = `${family}:${entry.address}`;
    if (!seen.has(key)) {
      seen.add(key);
      validated.push({ address: entry.address, family });
    }
  }
  return { parsed, addresses: validated };
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  const { parsed } = await resolveAndAssertPublicAddresses(rawUrl, false);
  return parsed;
}

/**
 * Fetches remote binary content while pinning the TCP connection directly to the
 * pre-validated public IP addresses inside http/https custom lookup (eliminates DNS Rebinding TOCTOU
 * while preserving Happy Eyeballs dual-stack IPv6/IPv4 fallback and a hard total timeout budget).
 */
export async function safeFetchBuffer(
  rawUrl: string,
  options: { maxBytes: number; timeoutMs?: number; allowUnsafeLocalForTests?: boolean },
): Promise<SafeFetchResult> {
  let currentUrl = rawUrl;
  const maxRedirects = 5;
  const timeoutMs = Math.max(1, options.timeoutMs ?? 30_000);
  const timeoutLabel = formatTimeoutLabel(timeoutMs);
  const deadline = Date.now() + timeoutMs;
  const allowUnsafe = Boolean(options.allowUnsafeLocalForTests);

  const getRemainingMs = (): number => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new FetchTimeoutError(`下载超时（${timeoutLabel}）`);
    }
    return remaining;
  };

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const dnsRemainingMs = getRemainingMs();
    const { parsed, addresses } = await resolveAndAssertPublicAddresses(currentUrl, allowUnsafe, dnsRemainingMs, timeoutLabel);
    const reqRemainingMs = getRemainingMs();
    const result = await singlePinnedRequest(parsed, addresses, options.maxBytes, reqRemainingMs, timeoutLabel);

    if (result.redirectLocation) {
      try {
        currentUrl = new URL(result.redirectLocation, currentUrl).toString();
      } catch {
        throw new Error('远程服务器返回了无效的重定向地址');
      }
      continue;
    }

    return {
      buffer: result.buffer,
      finalUrl: currentUrl,
      contentType: result.contentType,
      contentDisposition: result.contentDisposition,
    };
  }

  throw new Error('重定向次数过多');
}

export function singlePinnedRequest(
  parsed: URL,
  addresses: ResolvedAddress[],
  maxBytes: number,
  timeoutMs: number,
  timeoutLabel = formatTimeoutLabel(timeoutMs),
): Promise<{
  buffer: Buffer;
  contentType: string;
  contentDisposition: string | null;
  redirectLocation: string | null;
}> {
  if (addresses.length === 0) {
    return Promise.reject(new Error('目标域名无可用 IP 地址'));
  }

  return new Promise((resolve, reject) => {
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const effectiveTimeoutMs = Math.max(1, timeoutMs);
    let settled = false;
    let activeRes: http.IncomingMessage | null = null;
    let hardTimer: NodeJS.Timeout | null = null;

    const finish = (
      err: Error | null,
      val?: {
        buffer: Buffer;
        contentType: string;
        contentDisposition: string | null;
        redirectLocation: string | null;
      },
    ) => {
      if (settled) return;
      settled = true;
      if (hardTimer) {
        clearTimeout(hardTimer);
        hardTimer = null;
      }
      if (err) reject(err);
      else resolve(val!);
    };

    const pinnedLookup: http.RequestOptions['lookup'] = (_host, opts, cb) => {
      const allFlag = typeof opts === 'object' && opts !== null && Boolean(opts.all);
      const requestedFamily =
        typeof opts === 'number'
          ? opts
          : typeof opts === 'object' && opts !== null
            ? opts.family
            : undefined;

      let candidates = addresses;
      if (requestedFamily === 4 || requestedFamily === 6) {
        const matched = addresses.filter((a) => a.family === requestedFamily);
        if (matched.length > 0) {
          candidates = matched;
        }
      }

      if (allFlag) {
        cb(
          null,
          candidates.map((a) => ({ address: a.address, family: a.family })),
        );
      } else {
        const preferred = candidates.find((a) => a.family === 4) ?? candidates[0];
        cb(null, preferred.address, preferred.family);
      }
    };

    const reqOptions: https.RequestOptions & { autoSelectFamily?: boolean } = {
      protocol: parsed.protocol,
      hostname: stripBrackets(parsed.hostname),
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      agent: false,
      lookup: pinnedLookup,
      autoSelectFamily: true,
      ...(isHttps ? { servername: net.isIP(stripBrackets(parsed.hostname)) ? undefined : stripBrackets(parsed.hostname) } : {}),
      headers: {
        Host: parsed.host,
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'application/pdf,image/*,*/*;q=0.8',
        Connection: 'close',
      },
    };

    const req = transport.request(
      reqOptions,
      (res) => {
        if (settled) {
          res.resume();
          res.destroy();
          return;
        }
        activeRes = res;
        const status = res.statusCode ?? 0;

        if (status >= 300 && status < 400) {
          const loc = res.headers.location;
          // Drain/destroy redirect response body immediately so sockets do not leak
          res.resume();
          res.destroy();
          if (!loc) {
            finish(new Error(`远程服务器返回 ${status} 但未提供重定向地址`));
            return;
          }
          finish(null, {
            buffer: Buffer.alloc(0),
            contentType: '',
            contentDisposition: null,
            redirectLocation: loc,
          });
          return;
        }

        if (status < 200 || status >= 300) {
          res.resume();
          res.destroy();
          finish(new Error(`远程服务器返回状态码 HTTP ${status}`));
          return;
        }

        const clHeader = res.headers['content-length'];
        if (clHeader) {
          const declared = Number(clHeader);
          if (Number.isFinite(declared) && declared > maxBytes) {
            res.destroy();
            req.destroy();
            finish(new Error(`远程文件体积超出限制 (${Math.round(maxBytes / 1024 / 1024)} MB)`));
            return;
          }
        }

        const chunks: Buffer[] = [];
        let total = 0;

        res.on('data', (chunk: Buffer) => {
          if (settled) return;
          total += chunk.length;
          if (total > maxBytes) {
            res.destroy();
            req.destroy();
            finish(new Error(`远程文件体积超出限制 (${Math.round(maxBytes / 1024 / 1024)} MB)`));
            return;
          }
          chunks.push(chunk);
        });

        res.on('end', () => {
          finish(null, {
            buffer: Buffer.concat(chunks, total),
            contentType: String(res.headers['content-type'] ?? ''),
            contentDisposition: res.headers['content-disposition'] ? String(res.headers['content-disposition']) : null,
            redirectLocation: null,
          });
        });

        res.on('error', (err) => {
          finish(new Error(`读取远程响应失败: ${formatNetworkError(err)}`));
        });
      },
    );

    hardTimer = setTimeout(() => {
      activeRes?.destroy();
      req.destroy();
      finish(new FetchTimeoutError(`下载超时（${timeoutLabel}）`));
    }, effectiveTimeoutMs);
    hardTimer.unref?.();

    req.setTimeout(effectiveTimeoutMs, () => {
      activeRes?.destroy();
      req.destroy();
      finish(new FetchTimeoutError(`下载超时（${timeoutLabel}）`));
    });

    req.on('error', (err) => {
      finish(new Error(`远程拉取失败: ${formatNetworkError(err)}`));
    });

    req.end();
  });
}
