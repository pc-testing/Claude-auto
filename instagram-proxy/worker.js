// Instagram post proxy for the "Insta grab" page (docs/index.html).
//
// A web page cannot read instagram.com directly (the browser blocks it), so
// this tiny Cloudflare Worker does it instead:
//
//   GET /post?url=<instagram post link>  -> JSON list of the post's images
//   GET /img?u=<instagram CDN image url> -> the image itself, readable by the page
//
// Optional settings (Cloudflare dashboard -> your worker -> Settings -> Variables):
//   ALLOWED_ORIGINS  e.g. "https://pc-testing.github.io" (comma separated). When set,
//                    only those sites may use the proxy. Recommended.
//   IG_SESSIONID     (secret) the "sessionid" cookie of an Instagram account. Without it,
//                    Instagram often hides posts from servers or only shows the first image.
//                    Use a spare account, not your main one.
//   IG_CSRFTOKEN     (secret, optional) the "csrftoken" cookie of the same login.
//
// Instagram changes its website often. If fetching stops working, the most likely
// thing to update is POST_DOC_ID below (see instagram-proxy/README.md).

const POST_DOC_ID = '27128499623469141'; // PolarisPostRootQuery
const IG_APP_ID = '936619743392459';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/142.0.0.0 Safari/537.36';
const SHORTCODE_RE =
  /instagram\.com\/(?:[A-Za-z0-9_.]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{5,})/i;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = corsHeaders(request, env);
    if (!cors) return json({ error: 'This site is not allowed to use this proxy.' }, 403, {});
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'GET') return json({ error: 'Only GET is supported.' }, 405, cors);

    try {
      if (url.pathname === '/post') {
        const link = url.searchParams.get('url') || '';
        const code = shortcodeFrom(link);
        if (!code) return json({ error: 'That does not look like an Instagram post link.' }, 400, cors);
        const result = await resolvePost(code, env);
        return json(result, 200, cors);
      }
      if (url.pathname === '/img') {
        return await proxyMedia(url.searchParams.get('u') || '', cors);
      }
      return json(
        { ok: true, service: 'instagram-proxy', loggedIn: Boolean(env.IG_SESSIONID) },
        200,
        cors,
      );
    } catch (err) {
      const status = err.status || 502;
      return json({ error: err.message, attempts: err.attempts || [] }, status, cors);
    }
  },
};

// ---------------------------------------------------------------- helpers

export function shortcodeFrom(link) {
  const m = String(link).match(SHORTCODE_RE);
  return m ? m[1] : null;
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean);
  if (allowed.length && origin && !allowed.includes(origin)) return null;
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function json(body, status, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });
}

function httpError(message, status, attempts) {
  const e = new Error(message);
  e.status = status;
  e.attempts = attempts;
  return e;
}

function browserHeaders(extra = {}) {
  return {
    'User-Agent': UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    ...extra,
  };
}

function cookieHeader(env, csrf) {
  if (!env || !env.IG_SESSIONID) return null;
  const session = decodeURIComponent(env.IG_SESSIONID.trim());
  const parts = [`sessionid=${encodeURIComponent(session)}`];
  const userId = session.split(':')[0];
  if (/^\d+$/.test(userId)) parts.push(`ds_user_id=${userId}`);
  if (csrf) parts.push(`csrftoken=${csrf}`);
  return parts.join('; ');
}

function csrfFromSetCookie(res) {
  const all = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie().join('\n')
    : res.headers.get('set-cookie') || '';
  const m = all.match(/csrftoken=([^;,\s]+)/);
  return m ? m[1] : null;
}

// ---------------------------------------------------------- post lookup

async function resolvePost(code, env) {
  const attempts = [];
  const ctx = { pageHtml: null };
  const loggedIn = Boolean(env.IG_SESSIONID);

  const strategies = [
    ['public page', () => fromPostPage(code, null, ctx)],
    loggedIn && ['logged-in page', () => fromPostPage(code, env, ctx)],
    loggedIn && ['logged-in api', () => fromGraphql(code, env)],
    ['public api', () => fromGraphql(code, null)],
    ['embed page', () => fromEmbed(code)],
  ].filter(Boolean);

  let partial = null;
  for (const [name, run] of strategies) {
    try {
      const r = await run();
      if (r && r.items.length) {
        if (!r.partial) return { ...r, source: name, partial: false };
        partial = partial || { ...r, source: name };
        attempts.push(`${name}: only the first image`);
      } else {
        attempts.push(`${name}: no images found`);
      }
    } catch (err) {
      if (err.status === 404) throw httpError('Post not found. Check the link.', 404, attempts);
      attempts.push(`${name}: ${err.message}`);
    }
  }

  if (!partial && ctx.pageHtml) {
    const og = ogImage(ctx.pageHtml);
    if (og) partial = { shortcode: code, username: '', caption: '', items: [og], partial: true, source: 'preview image' };
  }
  if (partial) {
    if (!partial.caption && ctx.pageHtml) partial.caption = captionFromOg(ctx.pageHtml);
    return { ...partial, attempts };
  }

  throw httpError(
    loggedIn
      ? 'Instagram did not return this post. It may be private, deleted, or Instagram changed its site.'
      : 'Instagram did not return this post to the proxy. Add an Instagram session to the proxy (see setup step 3) and try again.',
    502,
    attempts,
  );
}

async function fromPostPage(code, env, ctx) {
  const cookie = cookieHeader(env, env && env.IG_CSRFTOKEN);
  const res = await fetch(`https://www.instagram.com/p/${code}/`, {
    headers: browserHeaders(cookie ? { Cookie: cookie } : {}),
    redirect: 'follow',
  });
  if (res.status === 404) throw httpError('not found', 404);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (/\/accounts\/login/.test(res.url)) throw new Error('redirected to login');
  const html = await res.text();
  if (!env) ctx.pageHtml = html;
  const media = findMediaInHtml(html, code);
  if (media) return normalize(media, code);
  if (html.includes('xig_polaris_media')) throw new Error('login required');
  return null;
}

async function fromGraphql(code, env) {
  // 1. Load the start page for the tokens the web app sends with its queries.
  let csrf = env && env.IG_CSRFTOKEN ? env.IG_CSRFTOKEN.trim() : null;
  const home = await fetch('https://www.instagram.com/', {
    headers: browserHeaders(cookieHeader(env, csrf) ? { Cookie: cookieHeader(env, csrf) } : {}),
  });
  const homeHtml = await home.text();
  csrf = csrf || csrfFromSetCookie(home) || (homeHtml.match(/"csrf_token":"([^"]+)"/) || [])[1] || '';
  const token = (re) => (homeHtml.match(re) || [])[1];
  const fbDtsg = token(/"DTSGInitialData",\[\],\{[^{}]*"token":"([^"]+)"/);
  const lsd = token(/"LSD",\[\],\{[^{}]*"token":"([^"]+)"/);
  const av = token(/"IG_USER_EIMU":"?(\d+)/);

  // 2. Run the same query instagram.com runs when you open a post.
  const body = new URLSearchParams({
    variables: JSON.stringify({
      shortcode: code,
      __relay_internal__pv__PolarisAIGMMediaWebLabelEnabledrelayprovider: false,
    }),
    doc_id: POST_DOC_ID,
    server_timestamps: 'true',
    fb_api_req_friendly_name: 'PolarisPostRootQuery',
  });
  if (fbDtsg) body.set('fb_dtsg', fbDtsg);
  if (lsd) body.set('lsd', lsd);
  if (av) body.set('av', av);

  const headers = {
    'User-Agent': UA,
    Accept: '*/*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Content-Type': 'application/x-www-form-urlencoded',
    Origin: 'https://www.instagram.com',
    Referer: `https://www.instagram.com/p/${code}/`,
    'X-IG-App-ID': IG_APP_ID,
    'X-CSRFToken': csrf,
    'X-Requested-With': 'XMLHttpRequest',
    'Sec-Fetch-Dest': 'empty',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Site': 'same-origin',
  };
  if (lsd) headers['X-FB-LSD'] = lsd;
  const cookie = cookieHeader(env, csrf) || (csrf ? `csrftoken=${csrf}` : null);
  if (cookie) headers.Cookie = cookie;

  const res = await fetch('https://www.instagram.com/api/graphql', { method: 'POST', headers, body });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = (await res.text()).replace(/^for \(;;\);/, '');
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('answer was not JSON');
  }
  const items = data?.data?.xdt_api__v1__media__shortcode__web_info?.items;
  const media = (items && items[0]) || findMedia(data, code);
  if (media) return normalize(media, code);
  const msg = data?.errors?.[0]?.message || data?.message;
  if (msg) throw new Error(msg);
  return null;
}

async function fromEmbed(code) {
  const res = await fetch(`https://www.instagram.com/p/${code}/embed/captioned/`, {
    headers: browserHeaders({ 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Site': 'cross-site' }),
  });
  if (res.status === 404) throw httpError('not found', 404);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();

  let media = findMediaInHtml(html, code);
  if (!media) {
    const ctxMatch = html.match(/"contextJSON":"((?:[^"\\]|\\.)*)"/);
    if (ctxMatch) {
      try {
        media = findMedia(JSON.parse(JSON.parse(`"${ctxMatch[1]}"`)), code);
      } catch { /* ignore */ }
    }
  }
  if (media) return normalize(media, code);

  const img = html.match(/class="EmbeddedMediaImage"[^>]*?src="([^"]+)"/) ||
    html.match(/src="([^"]+)"[^>]*?class="EmbeddedMediaImage"/);
  if (img) {
    return {
      shortcode: code,
      username: '',
      caption: embedCaption(html),
      items: [{ type: 'image', image: decodeEntities(img[1]), width: null, height: null, video: null }],
      partial: true,
    };
  }
  return null;
}

function embedCaption(html) {
  const m = html.match(/<div class="Caption">([\s\S]*?)<div class="CaptionComments"/);
  if (!m) return '';
  return decodeEntities(
    m[1]
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<a[^>]*class="CaptionUsername"[^>]*>[\s\S]*?<\/a>/, '')
      .replace(/<[^>]+>/g, ''),
  ).trim();
}

// ------------------------------------------------------------- parsing

export function findMediaInHtml(html, code) {
  const blobs = [];
  const scriptRe = /<script type="application\/json"[^>]*>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = scriptRe.exec(html))) blobs.push(m[1]);
  const extraRe = /window\.__additionalDataLoaded\([^,]+,(\{[\s\S]+?\})\);<\/script>/g;
  while ((m = extraRe.exec(html))) blobs.push(m[1]);
  const sharedRe = /window\._sharedData\s*=\s*(\{[\s\S]+?\});<\/script>/g;
  while ((m = sharedRe.exec(html))) blobs.push(m[1]);

  for (const blob of blobs) {
    if (!blob.includes(code)) continue;
    let data;
    try {
      data = JSON.parse(blob);
    } catch {
      continue;
    }
    const media = findMedia(data, code);
    if (media) return media;
  }
  return null;
}

// Search any JSON shape Instagram uses for the media object of this post.
export function findMedia(root, code) {
  const stack = [root];
  const seen = new Set();
  while (stack.length) {
    const o = stack.pop();
    if (!o || typeof o !== 'object' || seen.has(o)) continue;
    seen.add(o);
    if (
      !Array.isArray(o) &&
      (o.code === code || o.shortcode === code) &&
      (o.image_versions2 || o.carousel_media || o.display_url || o.display_resources ||
        o.edge_sidecar_to_children)
    ) {
      return o;
    }
    for (const k in o) {
      const v = o[k];
      if (v && typeof v === 'object') stack.push(v);
    }
  }
  return null;
}

export function normalize(m, code) {
  let children;
  if (Array.isArray(m.carousel_media) && m.carousel_media.length) {
    children = m.carousel_media;
  } else if (m.edge_sidecar_to_children?.edges?.length) {
    children = m.edge_sidecar_to_children.edges.map((e) => e.node);
  } else {
    children = [m];
  }
  const items = children.map(itemOf).filter(Boolean);
  // A carousel whose children we could not see: only the cover is available.
  const count = m.carousel_media_count || 0;
  const partial = count > 1 && items.length < count;
  return {
    shortcode: m.code || m.shortcode || code,
    username: m.user?.username || m.owner?.username || '',
    caption: captionOf(m),
    items,
    partial,
  };
}

function captionOf(m) {
  if (m.caption && typeof m.caption === 'object' && typeof m.caption.text === 'string') return m.caption.text;
  if (typeof m.caption === 'string') return m.caption;
  const edge = m.edge_media_to_caption?.edges?.[0]?.node?.text;
  return typeof edge === 'string' ? edge : '';
}

// og:description looks like: 12 likes, 3 comments - user on March 1, 2026: "caption".
export function captionFromOg(html) {
  const m = html.match(/<meta[^>]+property="og:description"[^>]+content="([^"]*)"/) ||
    html.match(/<meta[^>]+content="([^"]*)"[^>]+property="og:description"/);
  if (!m) return '';
  const text = decodeEntities(m[1]);
  const q = text.match(/:\s*["\u201c]([\s\S]*)["\u201d]\.?\s*$/);
  return q ? q[1] : '';
}

function itemOf(c) {
  const best = bestImage(c);
  if (!best) return null;
  const video = c.video_versions?.[0]?.url || c.video_url || null;
  return { type: video ? 'video' : 'image', image: best.url, width: best.width || null, height: best.height || null, video };
}

function bestImage(c) {
  let cands = c.image_versions2?.candidates;
  if (!cands?.length && c.display_resources?.length) {
    cands = c.display_resources.map((r) => ({ url: r.src, width: r.config_width, height: r.config_height }));
  }
  let best = null;
  for (const cand of cands || []) {
    if (!cand?.url) continue;
    if (!best || (cand.width || 0) * (cand.height || 0) > (best.width || 0) * (best.height || 0)) best = cand;
  }
  if (!best && c.display_url) {
    best = { url: c.display_url, width: c.dimensions?.width, height: c.dimensions?.height };
  }
  return best;
}

function ogImage(html) {
  const m = html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/) ||
    html.match(/<meta[^>]+content="([^"]+)"[^>]+property="og:image"/);
  return m ? { type: 'image', image: decodeEntities(m[1]), width: null, height: null, video: null } : null;
}

function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

// --------------------------------------------------------- media proxy

function allowedMediaHost(host) {
  return /(^|\.)cdninstagram\.com$/i.test(host) || /(^|\.)fbcdn\.net$/i.test(host);
}

async function proxyMedia(raw, cors) {
  let target;
  try {
    target = new URL(raw);
  } catch {
    return json({ error: 'Bad image address.' }, 400, cors);
  }
  if (target.protocol !== 'https:' || !allowedMediaHost(target.hostname)) {
    return json({ error: 'Only Instagram images can be loaded through this proxy.' }, 400, cors);
  }
  const res = await fetch(target.toString(), {
    headers: { 'User-Agent': UA, Referer: 'https://www.instagram.com/', Accept: 'image/*,video/*,*/*' },
    cf: { cacheEverything: true, cacheTtl: 86400 },
  });
  if (!res.ok) return json({ error: `Instagram image server answered ${res.status}.` }, 502, cors);
  const headers = { ...cors, 'Cache-Control': 'public, max-age=86400' };
  for (const h of ['Content-Type', 'Content-Length']) {
    const v = res.headers.get(h);
    if (v) headers[h] = v;
  }
  return new Response(res.body, { status: 200, headers });
}
