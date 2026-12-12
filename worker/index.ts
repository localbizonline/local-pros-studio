/**
 * Cloudflare Worker entrypoint for studio.localpros.co.za.
 *
 * Static prerendered pages, Vite assets, fonts, favicons, _headers and 301 _redirects
 * are served directly from Cloudflare's edge (JNB/CPT/DUR in South Africa) via the
 * [assets] binding with zero Worker invocation.
 *
 * Only API endpoints, Google Ads dynamic HTML routes (/go/website-design, /go/websites*),
 * and SPA fallback paths invoke this Worker.
 */

import demoLeadHandler from '../netlify/functions/demo-lead.mts';
import demoReadyHandler from '../netlify/functions/demo-ready.mts';
import demoSendHandler from '../netlify/functions/demo-send.mts';
import waTapHandler from '../netlify/functions/wa-tap.mts';
import { adWordsFrom, fillAdWords, hasAdWords } from '../netlify/lib/ad-html.ts';

interface Env {
  ASSETS: { fetch(input: Request | string | URL, init?: RequestInit): Promise<Response> };
  [key: string]: unknown;
}

const COOKIE = 'lps_arm';
const DAYS = 30;
const AD_CLICK = ['gclid', 'gbraid', 'wbraid'];
type Arm = 'gate' | 'page';
const asArm = (value: string | null | undefined): Arm | undefined =>
  value === 'gate' || value === 'page' ? value : undefined;

function bindNetlifyEnv(env: Env) {
  (globalThis as Record<string, unknown>).Netlify = {
    env: {
      get(name: string): string | undefined {
        const val = env[name];
        return typeof val === 'string' ? val : undefined;
      },
    },
  };
}

async function handleAdsArea(request: Request, env: Env): Promise<Response> {
  const words = adWordsFrom(new URL(request.url));
  const page = await env.ASSETS.fetch(request);
  if (!hasAdWords(words)) return page;
  if (!(page.headers.get('content-type') || '').includes('text/html')) return page;

  const headers = new Headers(page.headers);
  headers.delete('content-length');
  headers.set('cache-control', 'private, no-store');
  return new Response(fillAdWords(await page.text(), words), { status: page.status, headers });
}

async function handleAdsSplit(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const rawShare = typeof env.ADS_GATE_SHARE === 'string' ? env.ADS_GATE_SHARE : '100';
  const share = Math.min(100, Math.max(0, Number(rawShare) || 0));
  const chosen = asArm(url.searchParams.get('arm'));
  const kept = asArm(new RegExp(`(?:^|;\\s*)${COOKIE}=(\\w+)`).exec(request.headers.get('cookie') || '')?.[1]);

  let arm = chosen ?? kept;
  if (!chosen && share === 100) arm = 'gate';
  if (!arm) {
    if (!AD_CLICK.some((p) => url.searchParams.has(p))) return env.ASSETS.fetch(request);
    arm = Math.random() * 100 < share ? 'gate' : 'page';
  } else if (!chosen && share === 0) {
    arm = 'page';
  }

  const cookie = `${COOKIE}=${arm}; Path=/; Max-Age=${DAYS * 86_400}; SameSite=Lax; Secure`;
  if (arm === 'gate') {
    const gateReq = new Request(new URL('/go/websites', url).toString(), { method: 'GET' });
    const gate = await env.ASSETS.fetch(gateReq);
    if (!gate.ok) {
      return new Response(null, {
        status: 302,
        headers: {
          location: `/go/websites${url.search}`,
          'set-cookie': cookie,
          'cache-control': 'private, no-store',
        },
      });
    }
    const html = fillAdWords(await gate.text(), adWordsFrom(url)).replace(
      '<head>',
      `<head><script>history.replaceState(history.state, '', '/go/websites' + location.search + location.hash)</script>`,
    );
    return new Response(html, {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=UTF-8',
        'set-cookie': cookie,
        'cache-control': 'private, no-store',
      },
    });
  }

  const page = await env.ASSETS.fetch(request);
  if (arm === kept && !chosen) return page;
  const headers = new Headers(page.headers);
  headers.append('set-cookie', cookie);
  return new Response(page.body, { status: page.status, statusText: page.statusText, headers });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    bindNetlifyEnv(env);

    const url = new URL(request.url);
    const pathname = url.pathname;

    // --- API & webhook functions ---
    if (pathname === '/api/demo-lead' || pathname === '/.netlify/functions/demo-lead') {
      return demoLeadHandler(request, { waitUntil: (p) => ctx.waitUntil(p) });
    }
    if (pathname === '/api/demo-ready' || pathname === '/.netlify/functions/demo-ready') {
      return demoReadyHandler(request);
    }
    if (pathname === '/api/demo-send' || pathname === '/.netlify/functions/demo-send') {
      return demoSendHandler(request);
    }
    if (pathname === '/.netlify/functions/wa-tap' || pathname === '/api/wa-tap') {
      return waTapHandler(request);
    }

    // --- Google Ads edge HTML routes ---
    if (pathname === '/go/website-design' || pathname === '/go/website-design/') {
      return handleAdsSplit(request, env);
    }
    if (
      pathname === '/go/websites'
      || pathname === '/go/websites/'
      || pathname.startsWith('/go/websites-for/')
    ) {
      return handleAdsArea(request, env);
    }

    // --- Static asset lookup + SPA fallback (/spa.html) for unlisted/draft routes ---
    const asset = await env.ASSETS.fetch(request);
    if (asset.status !== 404) return asset;

    // Never return SPA HTML for missing asset files (JS/CSS/images/fonts)
    if (/\.[a-z0-9]{2,6}$/i.test(pathname) && !pathname.endsWith('.html')) {
      return asset;
    }

    const spa = await env.ASSETS.fetch(new Request(new URL('/spa.html', url).toString(), { method: 'GET' }));
    return new Response(spa.body, {
      status: 200,
      headers: spa.headers,
    });
  },
};
