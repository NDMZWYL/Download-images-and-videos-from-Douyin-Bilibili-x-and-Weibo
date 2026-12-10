// ==UserScript==
// @name         哔哩哔哩/抖音下载器1
// @namespace    bili-douyin-downloader
// @version      1.14
// @description  哔哩哔哩：下载带声音的最高画质 MP4、动态图集 ZIP；抖音：下载当前作品视频画质、图集与苹果实况照片（逐张/整组/ZIP），并检测实况视频音频轨与 H.265 编码。
// @author       like-ycy
// @icon         https://www.bilibili.com/favicon.ico
// @match        https://www.bilibili.com/*
// @match        https://t.bilibili.com/*
// @match        https://www.douyin.com/*
// @run-at       document-start
// @sandbox      raw
// @noframes
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @grant        GM_download
// @grant        GM_info
// @grant        GM_registerMenuCommand
// @grant        GM_getResourceText
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      bilivideo.com
// @connect      bilivideo.cn
// @connect      hdslb.com
// @connect      aweme.snssdk.com
// @connect      douyinvod.com
// @connect      bytecdn.cn
// @connect      ibytedtos.com
// @connect      byteimg.com
// @connect      douyinpic.com
// @require      https://cdn.jsdelivr.net/npm/blueimp-md5@2.19.0/js/md5.min.js
// @resource     BiliMux https://cdn.jsdelivr.net/npm/mediabunny@1.61.4/dist/bundles/mediabunny.min.cjs
// @resource     BiliZip https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js
// ==/UserScript==

(() => {
  'use strict';

  const hostname = location.hostname;
  const IS_BILI = hostname === 'www.bilibili.com' || hostname === 't.bilibili.com';
  const IS_DOUYIN = hostname === 'www.douyin.com';
  if (!IS_BILI && !IS_DOUYIN) return;
  // 文档一开始就存一份原生 fetch，避免被页面后续的封装影响
  const nativeFetch = window.fetch;

  // ===========================================================================
  // 共享工具
  // ===========================================================================

  function abortError() {
    return new DOMException('操作已取消', 'AbortError');
  }

  function header(response, name) {
    return String(response.responseHeaders || '').split(/\r?\n/)
      .find(line => line.slice(0, line.indexOf(':')).toLowerCase() === name.toLowerCase())
      ?.slice(name.length + 1).trim() || '';
  }

  const IMAGE_EXTENSIONS = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
    'image/gif': 'gif', 'image/avif': 'avif',
  };

  function imageExtension(type) {
    const mime = (type || '').split(';')[0].trim().toLowerCase();
    return Object.hasOwn(IMAGE_EXTENSIONS, mime) ? IMAGE_EXTENSIONS[mime] : '';
  }

  function placePanelNextTo(panel, anchor, { edge = 8, gap = 10, maxHeight = false } = {}) {
    if (!panel || panel.hidden) return;
    const icon = anchor.getBoundingClientRect();
    const down = icon.top + icon.height / 2 <= innerHeight / 2;
    if (maxHeight) {
      const available = down ? innerHeight - icon.bottom - gap - edge : icon.top - gap - edge;
      panel.style.maxHeight = `${Math.max(0, available)}px`;
    }
    const width = panel.offsetWidth, height = panel.offsetHeight;
    if (!width || !height) return;
    const left = Math.min(Math.max(edge, icon.left + icon.width / 2 - width / 2), Math.max(edge, innerWidth - width - edge));
    const below = icon.bottom + gap, above = icon.top - gap - height;
    const maxTop = Math.max(edge, innerHeight - height - edge);
    let top = down ? below : above;
    if (top < edge || top > maxTop) {
      const other = down ? above : below;
      if (other >= edge && other <= maxTop) top = other;
    }
    panel.style.left = `${left}px`;
    panel.style.top = `${Math.max(edge, Math.min(top, maxTop))}px`;
  }

  function enableIconDragging(button, { storageKey, bounds, defaultPosition, onMoved }) {
    const stored = GM_getValue(storageKey, null);
    let position = stored && [stored.x, stored.y].every(v => Number.isFinite(v) && v >= 0 && v <= 1)
      ? { x: stored.x, y: stored.y } : null;
    let drag = null;
    let suppressClick = false;
    const place = (left, top) => {
      const b = bounds();
      const x = Math.max(b.left, Math.min(left, Math.max(b.left, b.right)));
      const y = Math.max(b.top, Math.min(top, Math.max(b.top, b.bottom)));
      button.style.left = `${x}px`;
      button.style.top = `${y}px`;
      return {
        x: b.right > b.left ? (x - b.left) / (b.right - b.left) : 0,
        y: b.bottom > b.top ? (y - b.top) / (b.bottom - b.top) : 0,
      };
    };
    const update = (...args) => {
      if (drag) return;
      if (position) {
        const b = bounds();
        place(b.left + position.x * (b.right - b.left), b.top + position.y * (b.bottom - b.top));
      } else {
        const p = defaultPosition ? defaultPosition(...args) : null;
        if (p) place(p.left, p.top);
      }
      onMoved?.();
    };
    button.addEventListener('pointerdown', event => {
      if (event.button !== 0 || event.isPrimary === false) return;
      event.stopPropagation();
      const box = button.getBoundingClientRect();
      suppressClick = false;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: box.left, top: box.top, moved: false };
      button.setPointerCapture(event.pointerId);
    });
    button.addEventListener('pointermove', event => {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 5) return;
      drag.moved = true; suppressClick = true;
      event.preventDefault(); event.stopPropagation();
      place(drag.left + dx, drag.top + dy);
      onMoved?.();
    });
    const finish = (event, cancelled) => {
      if (!drag || event.pointerId !== drag.id) return;
      const moved = drag.moved;
      drag = null;
      if (moved && !cancelled) {
        position = place(parseFloat(button.style.left), parseFloat(button.style.top));
        GM_setValue(storageKey, position);
      }
      if (button.hasPointerCapture(event.pointerId)) button.releasePointerCapture(event.pointerId);
      if (moved) { event.preventDefault(); event.stopPropagation(); }
    };
    button.addEventListener('pointerup', event => finish(event, false));
    button.addEventListener('pointercancel', event => finish(event, true));
    button.addEventListener('lostpointercapture', event => finish(event, true));
    addEventListener('resize', () => update());
    return { update, ignoreClick: event => event.detail !== 0 && suppressClick };
  }



  // ===========================================================================
  // 哔哩哔哩引擎（与 1.9.1 / 1.8 完全一致）
  // ===========================================================================

  function initBilibili() {
    const HOST_ID = 'bili-1080p-downloader';
    if (document.getElementById(HOST_ID)) return;
    const CDN_DOMAINS = { video: ['bilivideo.com', 'bilivideo.cn'], image: ['hdslb.com'] };
    const MAX_BYTES = 512 * 1024 * 1024;
    const QUALITY_NAMES = {6: '240P', 16: '360P', 32: '480P', 64: '720P', 74: '720P60', 80: '1080P',100: '智能修复', 112: '1080P+', 116: '1080P60', 120: '4K', 125: 'HDR', 126: '杜比视界', 127: '8K',};
    const CODECS = [{ id: 7, prefix: 'avc1.', name: 'H.264', mux: 'avc' },
      { id: 12, prefix: 'hvc1.', name: 'H.265', mux: 'hevc' },
      { id: 13, prefix: 'av01.', name: 'AV1', mux: 'av1' }];
    const MIXIN = [46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
      27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7,
      16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59,
      6, 63, 57, 62, 11, 36, 20, 34, 44, 52];
    let activeTask = null;
    let inspection = null;
    let routeKey = '';

    function currentRoute() {
      const url = new URL(location.href);
      const album = url.hostname === 't.bilibili.com' ? url.pathname.match(/^\/(\d+)\/?$/)
        : url.hostname === 'www.bilibili.com' ? url.pathname.match(/^\/opus\/(\d+)\/?$/) : null;
      if (album) return { kind: 'album', id: album[1], key: `album:${album[1]}` };
      if (url.hostname !== 'www.bilibili.com') return null;
      const match = url.pathname.match(/^\/video\/(BV[\da-zA-Z]+|av\d+)(?:\/|$)/);
      if (!match) return null;
      const page = Number(url.searchParams.get('p') || 1);
      if (!Number.isSafeInteger(page) || page < 1) return null;
      return { kind: 'video', id: match[1], page, key: `video:${match[1]}:${page}` };
    }

    function checkAbort(signal) {
      if (signal.aborted) throw signal.reason || abortError();
    }

    function bytes(value) {
      return `${(value / 1024 / 1024).toFixed(1)} MB`;
    }

    function qualityName(qn) { return QUALITY_NAMES[qn] || `画质${Number(qn)}`; }

    function filename(info) {
      const suffix = ` - P${info.page} - ${qualityName(info.qn)}.mp4`;
      return safeFilename(info.title, suffix, '哔哩哔哩视频');
    }

    function safeFilename(value, suffix, fallback) {
      const clean = String(value).normalize('NFC')
        .replace(/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '_')
        .replace(/\s+/g, ' ').trim();
      let title = '';
      const encoder = new TextEncoder();
      for (const { segment } of new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(clean)) {
        const next = title + segment;
        if ((next + suffix).length > 150 || encoder.encode(next + suffix).length > 220) break;
        title = next;
      }
      title = title.replace(/[. ]+$/g, '') || fallback;
      if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(title)) title = `_${title}`;
      return title + suffix;
    }

    function albumFilename(info, row) {
      const suffix = row ? ` - ${info.id} - ${String(row.index).padStart(2, '0')}.${row.extension}` : ` - ${info.id}.zip`;
      return safeFilename(info.title, suffix, '哔哩哔哩图集');
    }

    async function api(path, params, signal) {
      checkAbort(signal);
      const query = typeof params === 'string' ? params : new URLSearchParams(params).toString();
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
      let json;
      try {
        const response = await fetch(`https://api.bilibili.com${path}${query ? `?${query}` : ''}`, {
          credentials: 'include',
          signal: requestSignal,
        });
        if (!response.ok) {
          const hint = [412, 429].includes(response.status) ? '请求暂时受限，请稍后再试，避免连续刷新。' : '请稍后重试。';
          throw new Error(`B 站接口请求失败（HTTP ${response.status}），${hint}`);
        }
        json = await response.json();
      } catch (error) {
        checkAbort(signal);
        if (requestSignal.aborted) throw new Error('B 站接口请求超时，请重试。');
        if (error.name === 'SyntaxError') throw new Error('B 站接口返回了无法读取的内容，请稍后重试。');
        if (error.name === 'TypeError') throw new Error('无法访问 B 站接口，请检查网络后重试。');
        throw error;
      }
      checkAbort(signal);
      if (!json || typeof json !== 'object' || !Number.isInteger(json.code)) {
        throw new Error('B 站接口返回的数据格式异常，请稍后重试。');
      }
      if (json.code !== 0) {
        const hint = json.code === -101 ? '请先在当前浏览器登录哔哩哔哩，再刷新列表。'
          : [-352, -412].includes(json.code) ? '请求暂时受限，请稍后再试，避免连续刷新。'
          : json.code === -403 ? '请刷新列表重试；若反复出现，请检查电脑日期和时间是否正确。' : '';
        const error = new Error(`B 站接口：${String(json.message || '请求失败')}（${json.code}）${hint}`);
        error.apiCode = json.code;
        throw error;
      }
      if (!json.data || typeof json.data !== 'object') throw new Error('B 站接口未返回有效数据，请稍后重试。');
      return json.data;
    }

    function wbiQuery(params, nav) {
      const keys = ['img_url', 'sub_url'].map(key => {
        const value = nav.wbi_img?.[key];
        if (typeof value !== 'string') throw new Error('未取得播放接口签名，请刷新页面重试。');
        return new URL(value).pathname.split('/').pop().split('.')[0];
      }).join('');
      if (!/^[a-f\d]{64}$/i.test(keys)) throw new Error('播放接口签名已变化，请刷新页面重试。');
      const mixin = MIXIN.slice(0, 32).map(index => keys[index]).join('');
      const values = { ...params, wts: Math.floor(Date.now() / 1000) };
      const query = Object.keys(values).sort().map(key =>
        `${encodeURIComponent(key)}=${encodeURIComponent(String(values[key]).replace(/[!'()*]/g, ''))}`).join('&');
      return `${query}&w_rid=${md5(query + mixin)}`;
    }

    async function loginInfo(signal) {
      const nav = await api('/x/web-interface/nav', {}, signal);
      if (!nav.isLogin) throw new Error('请先在当前浏览器登录哔哩哔哩，然后重试。');
      return nav;
    }

    async function videoInfo(route, signal) {
      const ids = route.id.startsWith('BV') ? { bvid: route.id } : { aid: route.id.slice(2) };
      const view = await api('/x/web-interface/view', ids, signal);
      const part = view?.pages?.find(entry => entry.page === route.page);
      if (!part || !Number.isSafeInteger(part.cid) || !/^BV[\da-zA-Z]+$/.test(view.bvid)) {
        throw new Error('无法识别当前分 P，请等视频加载后重试。');
      }
      const title = view.pages.length > 1 ? `${view.title} - ${part.part}` : view.title;
      const author = view.owner?.name || '哔哩哔哩视频';
      return { bvid: view.bvid, cid: part.cid, page: route.page, title: `${author} - ${title}`, duration: part.duration };
    }

    async function albumInfo(route, signal) {
      const data = await api('/x/polymer/web-dynamic/v1/detail', { id: route.id, features: 'itemOpusStyle' }, signal);
      const item = data?.item;
      if (item?.id_str !== route.id) throw new Error('动态信息与当前页面不一致，请刷新列表重试。');
      if (item.type !== 'DYNAMIC_TYPE_DRAW') throw new Error('当前动态不是图集，暂不支持下载。');
      const dynamic = item.modules?.module_dynamic;
      const major = dynamic?.major;
      const pictures = major?.type === 'MAJOR_TYPE_OPUS' ? major.opus?.pics
        : major?.type === 'MAJOR_TYPE_DRAW' ? major.draw?.items : null;
      if (!Array.isArray(pictures) || !pictures.length) throw new Error('没有取得图集原图，请刷新列表重试。');
      const rows = pictures.map((picture, index) => {
        const url = originalImageUrl(major.type === 'MAJOR_TYPE_OPUS' ? picture.url : picture.src);
        if (!url) throw new Error(`第 ${index + 1} 张图片的原图地址无效，已停止读取图集。`);
        const size = Number(picture.size) * 1024;
        return { index: index + 1, url, extension: new URL(url).pathname.split('.').pop().toLowerCase(),
          width: Number(picture.width), height: Number(picture.height),
          size: Number.isFinite(size) && size > 0 ? Math.round(size) : null };
      });
      const author = item.modules?.module_author?.name || '哔哩哔哩图集';
      const description = major.opus?.title || major.opus?.summary?.text || dynamic.desc?.text || '';
      return { info: { id: route.id, title: description ? `${author} - ${description}` : author }, rows };
    }

    async function playInfo(info, qn, signal, nav) {
      nav ||= await loginInfo(signal);
      const params = { bvid: info.bvid, cid: info.cid, qn, fnver: 0, fnval: 4048, fourk: 1 };
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          return await api('/x/player/wbi/playurl', wbiQuery(params, nav), signal);
        } catch (error) {
          if (attempt || error.apiCode !== -403) throw error;
          nav = await loginInfo(signal);
        }
      }
    }



    function audioStream(play) {
      const audio = (play?.dash?.audio || []).filter(a => /^mp4a\.40\./i.test(a.codecs) && mediaUrls(a).length)
        .sort((a, b) => b.bandwidth - a.bandwidth)[0];
      if (!audio) throw new Error('没有取得可用的 AAC 音频轨，无法生成带声音的 MP4。');
      return audio;
    }

    function qualityRows(play) {
      const rows = new Map();
      for (const codec of CODECS) {
        const streams = (play?.dash?.video || []).filter(v => Number(v.codecid) === codec.id
          && String(v.codecs).startsWith(codec.prefix) &&  mediaUrls(v).length)
          .sort((a, b) => b.bandwidth - a.bandwidth);
        for (const video of streams) {
          const qn = Number(video.id);
          if (!rows.has(qn)) rows.set(qn, { qn, video, codec, size: null, probing: true });
        }
      }
      return [...rows.values()].sort((a, b) => b.qn - a.qn);
    }

    async function resolveQualities(route, signal, onInfo) {
      const nav = await loginInfo(signal);
      const info = await videoInfo(route, signal);
      onInfo(info);
      const play = await playInfo(info, 80, signal, nav);
      const audio = audioStream(play);
      const rows = new Map(qualityRows(play).map(row => [row.qn, { ...row, audio }]));
      if (!rows.size) throw new Error('当前视频没有取得普通账号可下载的画质，请确认登录状态后刷新列表。');
      const sortedRows = [...rows.values()].sort((a, b) => b.qn - a.qn);
      return { info, rows: [sortedRows[0]] };
    }

    function mediaUrl(value, kind = 'video') {
      try {
        const url = new URL(value);
        if (url.protocol === 'http:') url.protocol = 'https:';
        // 不再限制端口：B 站 P2P/mcdn 节点走 https + :8082（如 *.mcdn.bilivideo.cn:8082），
        // 这类地址 HEAD 会 404 但 Range 正常返回 206，按端口过滤会把可用地址整批丢掉。
        // 安全边界仍由协议 + 域名白名单保证。
        if (url.protocol !== 'https:' || url.username || url.password) return '';
        return CDN_DOMAINS[kind]?.some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`)) ? url.href : '';
      } catch { return ''; }
    }

    function originalImageUrl(value) {
      const allowed = mediaUrl(value, 'image');
      if (!allowed) return '';
      const url = new URL(allowed);
      url.pathname = url.pathname.split('@')[0];
      if (!/^\/bfs\/(new_dyn|album)\/[\da-z_-]+\.(jpe?g|png|gif|webp|avif|bmp)$/i.test(url.pathname)) return '';
      url.search = ''; url.hash = '';
      return url.href;
    }

    function mediaUrls(stream) {
      const urls = [...new Set([stream.baseUrl, stream.base_url, stream.backupUrl, stream.backup_url]
        .flat().map(value => mediaUrl(value)).filter(Boolean))];
      // B 站会混一批 P2P/mcdn 节点（带端口或非 bilivideo 域名），部分网络下连不上；
      // 标准 upos/ov 域名更稳，排前面，其余留作兜底。
      return urls.sort((a, b) => mediaRank(a) - mediaRank(b));
    }

    function mediaRank(url) {
      try {
        const { hostname, port } = new URL(url);
        return port || !/\.bilivideo\.(com|cn)$/i.test(hostname) ? 1 : 0;
      } catch { return 1; }
    }

    function responseSize(response) {
      const range = header(response, 'content-range').match(/^bytes\s+0-0\/(\d+)$/i);
      const size = Number(response.status === 206 ? range?.[1] : header(response, 'content-length'));
      return Number.isSafeInteger(size) && size > 0 ? size : null;
    }

    function requestMedia(url, { signal, method = 'GET', range = false, onProgress, kind = 'video' } = {}) {
      return new Promise((resolve, reject) => {
        checkAbort(signal);
        const validate = kind === 'image' ? originalImageUrl : value => mediaUrl(value, kind);
        url = validate(url);
        if (!url) throw new Error('媒体地址不属于允许的 B 站域名或路径。');
        let request;
        let settled = false;
        let timeout;
        const probing = range || method === 'HEAD';
        const finish = (error, value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          signal.removeEventListener('abort', cancel);
          if (error) reject(error); else resolve(value);
        };
        const cancel = () => {
          finish(signal.reason || abortError());
          request?.abort();
        };
        const receive = response => {
          if (![200, ...(range ? [206] : [])].includes(response.status) || !validate(response.finalUrl || url)) {
            finish(new Error(`媒体服务器返回异常（HTTP ${response.status}）。`));
          } else if (kind === 'image' && !/^image\/(jpeg|png|gif|webp|avif|bmp|x-ms-bmp)(?:;|$)/i.test(header(response, 'content-type'))) {
            finish(new Error('图片服务器没有返回可用的原图。'));
          } else if (/text\/|json/i.test(header(response, 'content-type'))) {
            finish(new Error('媒体服务器返回了错误页面。'));
          } else finish(null, response);
        };
        const receiveResponse = response => {
          if (settled) return;
          receive(response);
          if (range) {
            // 只拿到响应头就断开：服务器若忽略 Range，也不必把整段视频读完
            if (typeof response.response?.cancel === 'function') void response.response.cancel().catch(() => {});
            request?.abort();
          }
        };
        const receiveRangeHeaders = response => {
          // 必须同时有状态码和响应头，避免在只拿到 readyState 时用空头解析出“大小未知”
          if (range && response.status && response.responseHeaders) receiveResponse(response);
        };
        signal.addEventListener('abort', cancel, { once: true });
        try {
          timeout = setTimeout(() => {
            finish(new Error(probing ? '媒体大小读取超时，请重试。'
              : '媒体下载超过 15 分钟，请检查网络后重试；大文件建议使用桌面下载器。'));
            request?.abort();
          }, probing ? 10000 : 15 * 60 * 1000);
          request = GM_xmlhttpRequest({
            // 油猴（Violentmonkey）不支持 responseType: 'stream'，会同步抛出
            // Unknown responseType "stream"，Range 探测改用 arraybuffer；
            // 只读 1 字节即可，读到响应头就 abort，不占内存。
            method, url, responseType: range ? 'arraybuffer' : 'blob', anonymous: true,
            headers: { Referer: 'https://www.bilibili.com/', ...(range ? { Range: 'bytes=0-0' } : {}) },
            onloadstart: receiveRangeHeaders,
            onreadystatechange: receiveRangeHeaders,
            onprogress(event) {
              if (settled) return;
              if (range && event.loaded > 65536) {
                finish(new Error('媒体服务器未按范围响应，已停止读取。'));
                request?.abort();
              } else onProgress?.(event.loaded || 0, event.lengthComputable ? event.total : 0);
            },
            onload: receiveResponse,
            onerror: () => finish(new Error('媒体下载失败，请检查网络或油猴的域名访问权限。')),
            ontimeout: () => finish(new Error('媒体下载超时，请重试。')),
            onabort: () => finish(signal.reason || abortError()),
          });
        } catch (error) { finish(error); }
      });
    }

    async function requestBlob(url, signal, onProgress, kind = 'video') {
      const response = await requestMedia(url, { signal, onProgress, kind });
      checkAbort(signal);
      const blob = response.response;
      const length = responseSize(response);
      if (!(blob instanceof Blob) || !blob.size || (length && length !== blob.size)) throw new Error('下载文件不完整，请重试。');
      onProgress(blob.size, blob.size);
      checkAbort(signal);
      return blob;
    }

    // ---- 页面 fetch 取媒体（首选）----
    // B 站 CDN 的防盗链只认 Referer：没带就 403，带了就 200/206。
    // 部分油猴版本用 offscreen 请求发 GM_xmlhttpRequest 时会把 Referer 丢掉，
    // 于是所有媒体请求一律 403；页面自身的 fetch 由浏览器补上 Referer，
    // 而 CDN 对 bilibili.com 放行了 CORS（含 Range 与 Content-Range），
    // 所以优先走页面 fetch，失败再退回油猴请求。
    function mediaSignal(signal, ms) {
      const timeout = AbortSignal.timeout(ms);
      return signal ? AbortSignal.any([signal, timeout]) : timeout;
    }

    async function fetchMedia(url, { signal, range = false, kind = 'video', timeout = 10000 } = {}) {
      const validate = kind === 'image' ? originalImageUrl : value => mediaUrl(value, kind);
      const target = validate(url);
      if (!target) throw new Error('媒体地址不属于允许的 B 站域名或路径。');
      let response;
      try {
        response = await nativeFetch.call(window, target, {
          signal: mediaSignal(signal, timeout),
          credentials: 'omit',
          referrer: `${location.origin}/`,
          referrerPolicy: 'strict-origin-when-cross-origin',
          ...(range ? { headers: { Range: 'bytes=0-0' } } : {}),
        });
      } catch (error) {
        checkAbort(signal);
        throw new Error(error.name === 'TimeoutError' || error.name === 'AbortError'
          ? '媒体大小读取超时，请重试。' : '页面无法直接读取该媒体地址，改用油猴请求。');
      }
      if (![200, ...(range ? [206] : [])].includes(response.status) || !validate(response.url || target)) {
        throw new Error(`媒体服务器返回异常（HTTP ${response.status}）。`);
      }
      const type = response.headers.get('content-type') || '';
      if (/text\/|json/i.test(type)) throw new Error('媒体服务器返回了错误页面。');
      if (kind === 'image' && !/^image\//i.test(type)) throw new Error('图片服务器没有返回可用的原图。');
      return response;
    }

    async function fetchSize(url, signal) {
      const response = await fetchMedia(url, { signal, range: true });
      const range = (response.headers.get('content-range') || '').match(/^bytes\s+0-0\/(\d+)$/i);
      const size = Number(response.status === 206 ? range?.[1] : response.headers.get('content-length'));
      await response.body?.cancel().catch(() => {});
      return Number.isSafeInteger(size) && size > 0 ? size : null;
    }

    async function fetchBlob(url, signal, onProgress, kind = 'video') {
      const response = await fetchMedia(url, { signal, kind, timeout: 15 * 60 * 1000 });
      const total = Number(response.headers.get('content-length')) || 0;
      const reader = response.body.getReader();
      const chunks = [];
      let loaded = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loaded += value.byteLength;
        onProgress?.(loaded, total);
        checkAbort(signal);
      }
      const blob = new Blob(chunks, { type: response.headers.get('content-type') || 'video/mp4' });
      if (!blob.size || (total && total !== blob.size)) throw new Error('下载文件不完整，请重试。');
      onProgress?.(blob.size, blob.size);
      return blob;
    }

    async function probeTrack(stream, signal) {
      const reasons = new Set();
      for (const url of mediaUrls(stream)) {
        try {
          const size = await fetchSize(url, signal);
          if (size) return size;
          reasons.add('页面读取没有拿到大小');
        } catch (error) { checkAbort(signal); reasons.add(error.message || '页面读取失败'); }
        // 先试 Range：B 站 CDN 对 HEAD 常返回 405/403，mcdn 节点甚至回 404，先 HEAD 等于每次都多打一枪
        for (const options of [{ range: true }, { method: 'HEAD' }]) {
          try {
            const size = responseSize(await requestMedia(url, { ...options, signal }));
            if (size) return size;
            reasons.add(`${options.range ? 'Range' : 'HEAD'} 响应里没有大小`);
          } catch (error) {
            checkAbort(signal);
            reasons.add(error.message || '请求失败');
          }
        }
      }
      const detail = [...reasons].slice(0, 3).join('；');
      throw new Error(`服务器未提供可读取的文件大小${detail ? `：${detail}` : ''}`);
    }

    async function downloadTrack(stream, signal, onProgress) {
      const urls = mediaUrls(stream);
      if (!urls.length) throw new Error('没有可用的 B 站媒体地址。');
      let failure;
      for (const url of urls) {
        checkAbort(signal);
        onProgress(0, 0);
        try { return await fetchBlob(url, signal, onProgress); }
        catch (error) { checkAbort(signal); failure = error; }
        try { return await requestBlob(url, signal, onProgress); }
        catch (error) { checkAbort(signal); failure = error; }
      }
      throw failure;
    }

    function muxWorkerMain() {
      self.onmessage = async ({ data }) => {
        const started = performance.now();
        const { Input, MP4, BlobSource, Output, Mp4OutputFormat, BufferTarget,
          EncodedPacketSink, EncodedVideoPacketSource, EncodedAudioPacketSource } = Mediabunny;
        const inputs = [];
        let output;
        try {
          const videoInput = new Input({ formats: [MP4], source: new BlobSource(data.video) });
          const audioInput = new Input({ formats: [MP4], source: new BlobSource(data.audio) });
          inputs.push(videoInput, audioInput);
          const [video, audio] = await Promise.all([videoInput.getPrimaryVideoTrack(), audioInput.getPrimaryAudioTrack()]);
          if (!video || !audio) throw new Error('下载文件缺少视频轨或音频轨。');
          const [videoCodec, audioCodec, videoConfig, audioConfig, rotation, videoDuration, audioDuration] = await Promise.all([
            video.getCodec(), audio.getCodec(), video.getDecoderConfig(), audio.getDecoderConfig(), video.getRotation(),
            video.computeDuration(), audio.computeDuration(),
          ]);
          if (videoCodec !== data.codec || audioCodec !== 'aac' || !videoConfig || !audioConfig) {
            throw new Error('下载文件的编码与所选画质不一致。');
          }
          if (videoConfig.codedWidth !== data.width || videoConfig.codedHeight !== data.height) {
            throw new Error('下载文件的分辨率与播放接口不一致。');
          }
          if (![videoDuration, audioDuration].every(value => Number.isFinite(value) && value > 0)
            || (data.duration > 0 && Math.min(videoDuration, audioDuration) + 2 < data.duration)) {
            throw new Error('下载的音视频时长不完整，请重新解析后再试。');
          }
          const target = new BufferTarget();
          output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target });
          const videoSource = new EncodedVideoPacketSource(videoCodec);
          const audioSource = new EncodedAudioPacketSource('aac');
          output.addVideoTrack(videoSource, { rotation });
          output.addAudioTrack(audioSource);
          await output.start();
          const total = data.video.size + data.audio.size;
          let copied = 0;
          let lastUpdate = 0;
          const copy = async (track, source, decoderConfig) => {
            let count = 0;
            for await (const packet of new EncodedPacketSink(track).packets()) {
              await source.add(packet, count === 0 ? { decoderConfig } : undefined);
              count++;
              copied += packet.data.byteLength;
              if (performance.now() - lastUpdate > 150) {
                self.postMessage({ type: 'progress', ratio: Math.min(copied / total, 0.99) });
                lastUpdate = performance.now();
              }
            }
            if (!count) throw new Error('下载文件中没有可合并的媒体数据。');
            source.close();
            return count;
          };
          const counts = await Promise.all([copy(video, videoSource, videoConfig), copy(audio, audioSource, audioConfig)]);
          await output.finalize();
          self.postMessage({ type: 'done', buffer: target.buffer, counts, seconds: (performance.now() - started) / 1000 }, [target.buffer]);
        } catch (error) {
          if (output) await output.cancel().catch(() => {});
          self.postMessage({ type: 'error', message: error.message || '音视频合并失败。' });
        } finally { inputs.forEach(input => input.dispose()); }
      };
    }

    function workerLibrary(resource, label) {
      let library;
      try { library = GM_getResourceText(resource); } catch { /* 统一提示 */ }
      if (typeof library !== 'string' || !library.trim()) {
        throw new Error(`${label}组件未加载，请确认可以访问 jsDelivr，并在油猴中重新安装脚本后刷新页面。`);
      }
      return library;
    }

    function mux(info, video, audio, signal, library) {
      return new Promise((resolve, reject) => {
        checkAbort(signal);
        const url = URL.createObjectURL(new Blob([library, '\n;(', muxWorkerMain.toString(), ')();'], { type: 'text/javascript' }));
        let worker;
        let settled = false;
        const finish = (error, value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          signal.removeEventListener('abort', cancel);
          worker?.terminate();
          URL.revokeObjectURL(url);
          if (error) reject(error); else resolve(value);
        };
        const cancel = () => finish(signal.reason || abortError());
        const timeout = setTimeout(() => finish(new Error('合并超时，请尝试较短的视频。')), 120000);
        signal.addEventListener('abort', cancel, { once: true });
        try {
          worker = new Worker(url);
          worker.onerror = () => finish(new Error('无法启动音视频合并组件，请检查油猴资源加载情况后重试。'));
          worker.onmessage = ({ data }) => {
            if (settled) return;
            if (data.type === 'progress') status('正在合并音视频…', data.ratio);
            if (data.type === 'error') finish(new Error(data.message));
            if (data.type === 'done') finish(null, data);
          };
          worker.postMessage({ video, audio, width: info.video.width, height: info.video.height,
            duration: info.duration, codec: info.codec.mux });
        } catch (error) { finish(error); }
      });
    }

    function save(buffer, name) {
      const blob = buffer instanceof Blob ? buffer : new Blob([buffer], { type: 'video/mp4' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = name;
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    async function beginInspection() {
      const route = currentRoute();
      if (!route) return;
      inspection?.controller.abort();
      const state = { key: route.key, kind: route.kind, controller: new AbortController(), info: null, rows: [], busy: true, error: '' };
      inspection = state;
      renderInspection();
      const signal = state.controller.signal;
      try {
        if (route.kind === 'album') {
          const result = await albumInfo(route, signal);
          checkAbort(signal);
          if (inspection === state) Object.assign(state, result);
          return;
        }
        const result = await resolveQualities(route, signal, info => {
          if (inspection !== state || signal.aborted) return;
          state.info = info;
          renderInspection();
        });
        checkAbort(signal);
        Object.assign(state, result);
        renderInspection();
        const measurements = new Map();
        const measure = stream => {
          const key = mediaUrls(stream)[0];
          if (!measurements.has(key)) measurements.set(key, probeTrack(stream, signal)
            .then(size => ({ size })).catch(error => ({ error: error.message })));
          return measurements.get(key);
        };
        const queue = [...state.rows];
        const run = async () => {
          while (queue.length) {
            checkAbort(signal);
            const row = queue.shift();
            const [video, audio] = await Promise.all([measure(row.video), measure(row.audio)]);
            checkAbort(signal);
            row.size = video.size && audio.size ? video.size + audio.size : null;
            row.sizeError = [video.error, audio.error].filter(Boolean).join('；');
            if (row.sizeError) {
              console.warn('[Bili1080P] 大小探测失败', { bvid: state.info?.bvid, qn: row.qn, reason: row.sizeError });
            }
            row.probing = false;
            if (inspection === state) renderInspection();
          }
        };
        await Promise.all([run(), run()]);
      } catch (error) {
        if (!signal.aborted) state.error = error.message || '读取列表失败，请重试。';
      } finally {
        if (inspection === state && !signal.aborted) {
          state.busy = false;
          renderInspection();
        }
      }
    }

    function renderInspection() {
      const state = inspection;
      const album = (state?.kind || currentRoute()?.kind) === 'album';
      ui.panel.setAttribute('aria-label', album ? '哔哩哔哩图集下载' : '哔哩哔哩视频下载');
      ui.launch.title = album ? '点击下载图集原图，拖动调整位置' : '点击下载当前最高画质，拖动调整位置';
      ui.launch.setAttribute('aria-label', album ? '展开或收起图集下载面板' : '展开或收起视频下载面板');
      ui.column.textContent = album ? '图片' : '画质';
      ui.sizeColumn.textContent = album ? '原图大小' : '大小/含音频';
      ui.hint.textContent = album ? '按发布顺序下载原图，保留原始格式。打包为一个 ZIP，单次上限 512 MB。'
        : '大小为音视频合计，合并后可能略有差异。单次上限 512 MB。';
      const albumOversized = album && state?.rows.reduce((sum, row) => sum + (row.size || 0), 0) > MAX_BYTES;
      ui.downloadAll.hidden = !album;
      ui.downloadAll.disabled = Boolean(activeTask || state?.busy || !state?.rows.length || albumOversized);
      if (album) {
        ui.title.textContent = state?.info?.title || (state?.busy ? '正在读取当前图集…' : '下载动态中的原图');
        ui.details.textContent = state?.info ? `动态 ${state.info.id} · ${state.rows.length} 张原图` : '使用当前网页可访问的动态';
        ui.inspectStatus.textContent = state?.error || (state?.busy ? '正在获取图集原图…'
          : albumOversized ? `共 ${state.rows.length} 张图片，预计合计超过 512 MB，请分张下载。`
          : state?.rows.length ? `共 ${state.rows.length} 张图片，可单张下载或全部打包。` : '点击刷新列表，读取当前图集。');
      } else {
        ui.title.textContent = state?.info?.title || (state?.busy ? '正在读取当前视频…' : '当前视频最高画质');
        ui.details.textContent = state?.info ? `P${state.info.page} · 普通账号可用最高画质` : '使用当前网页登录状态';
        ui.inspectStatus.textContent = state?.error || (state?.busy
          ? state.rows.length ? '正在读取画质大小…' : '正在获取最高可用画质…'
          : state?.rows.length ? '已获取当前视频的最高可用画质。'
          : '点击刷新列表，读取当前视频的最高可用画质。');
      }
      ui.refresh.disabled = Boolean(state?.busy || activeTask);
      ui.rows.replaceChildren();
      ui.table.hidden = !state?.rows.length;
      for (const row of state?.rows || []) {
        const tr = document.createElement('tr');
        if (album) tr.dataset.image = String(row.index); else tr.dataset.quality = String(row.qn);
        const quality = document.createElement('td');
        const name = document.createElement('strong'); name.textContent = album ? `第 ${row.index} 张` : qualityName(row.qn);
        const detail = document.createElement('small');
        detail.textContent = album ? `${row.width > 0 && row.height > 0 ? `${row.width} × ${row.height}` : '尺寸未知'} · ${row.extension.toUpperCase()}`
          : `${row.video.width} × ${row.video.height} · ${row.codec.name}`;
        quality.append(name, detail);
        if (album) {
          const link = document.createElement('a');
          link.href = row.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = '查看原图';
          quality.append(link);
        }
        const size = document.createElement('td');
        size.textContent = row.probing ? '读取中…' : row.size ? bytes(row.size) : '大小未知';
        size.title = album ? '接口提供的原图大小估计，实际以下载文件为准' : row.sizeError || '视频与音频的合计大小，合并后的 MP4 可能略有差异';
        const action = document.createElement('td');
        const button = document.createElement('button'); button.type = 'button';
        const oversized = row.size > MAX_BYTES;
        button.textContent = oversized ? '超过上限' : '下载';
        button.className = 'primary';
        button.disabled = Boolean(activeTask || row.probing || oversized);
        button.setAttribute('aria-label', album ? `下载第 ${row.index} 张原图` : `下载 ${qualityName(row.qn)}`);
        button.addEventListener('click', () => album ? startAlbumDownload(state, row) : startDownload(state, row));
        action.append(button); tr.append(quality, size, action); ui.rows.append(tr);
      }
      placePanel();
    }

    async function startDownload(state, row) {
      if (activeTask || state !== inspection || row.probing || row.size > MAX_BYTES) return;
      if (currentRoute()?.key !== state.key) { syncRoute(); return; }
      const controller = new AbortController();
      const info = { ...state.info, qn: row.qn, codec: row.codec };
      activeTask = controller;
      ui.task.hidden = false;
      ui.taskTitle.textContent = `${qualityName(row.qn)} · ${info.title}`;
      ui.cancel.hidden = false;
      status('正在更新下载地址…');
      renderInspection();
      const started = performance.now();
      let video = null, audio = null;
      try {
        const library = workerLibrary('BiliMux', '音视频合并');
        const play = await playInfo(info, row.qn, controller.signal);
        const selected = qualityRows(play).find(candidate => candidate.qn === row.qn && candidate.codec.id === row.codec.id);
        if (!selected) throw new Error('所选画质已不可用，请刷新画质列表后重试。');
        Object.assign(info, { video: selected.video, audio: audioStream(play) });
        checkAbort(controller.signal);
        const loaded = [0, 0];
        const totals = [0, 0];
        const progress = index => (size, total) => {
          if (controller.signal.aborted) return;
          loaded[index] = size;
          totals[index] = total;
          const sum = loaded[0] + loaded[1];
          if (Math.max(loaded[0], totals[0]) + Math.max(loaded[1], totals[1]) > MAX_BYTES) {
            controller.abort(new Error('音视频合计超过 512 MB 上限，请使用桌面下载器下载这个视频。'));
            return;
          }
          const known = totals.every(value => value > 0);
          const all = totals[0] + totals[1];
          status(`正在下载 · ${bytes(sum)}${known ? ` / ${bytes(all)}` : ''}`, known ? sum / all : null);
        };
        [video, audio] = await Promise.all([
          downloadTrack(info.video, controller.signal, progress(0)),
          downloadTrack(info.audio, controller.signal, progress(1)),
        ]);
        checkAbort(controller.signal);
        status('正在合并音视频…', 0);
        const result = await mux(info, video, audio, controller.signal, library);
        video = null; audio = null;
        checkAbort(controller.signal);
        const name = filename(info);
        save(result.buffer, name);
        status(`已交给浏览器保存 · 合并 ${result.seconds.toFixed(2)} 秒 · 共 ${((performance.now() - started) / 1000).toFixed(1)} 秒`, 1);
        ui.taskTitle.textContent = name;
        console.info('[Bili1080P] 已生成 MP4', { bvid: info.bvid, cid: info.cid, quality: info.qn,
          size: result.buffer.byteLength, muxSeconds: result.seconds, videoPackets: result.counts[0], audioPackets: result.counts[1] });
      } catch (error) {
        controller.abort(error);
        status(error.name === 'AbortError' ? '已取消下载。' : error.message || '下载失败，请重试。');
      } finally {
        video = null; audio = null;
        activeTask = null;
        ui.cancel.hidden = true;
        ui.progress.hidden = !ui.progress.hasAttribute('value');
        renderInspection();
        syncRoute();
      }
    }

    async function startAlbumDownload(state, selectedRow = null) {
      if (activeTask || state !== inspection || state?.kind !== 'album' || state.busy || !state.rows.length) return;
      if (currentRoute()?.key !== state.key) { syncRoute(); return; }

      const rows = selectedRow ? [selectedRow] : [...state.rows];
      const info = { ...state.info };
      const controller = new AbortController();
      const signal = controller.signal;
      activeTask = controller;
      ui.task.hidden = false;
      ui.taskTitle.textContent = selectedRow ? albumFilename(info, selectedRow) : albumFilename(info);
      ui.cancel.hidden = false;
      renderInspection();
      let completedBytes = 0;
      try {
        const library = selectedRow ? null : workerLibrary('BiliZip', '图集打包');
        const files = [];
        for (const [index, row] of rows.entries()) {
          checkAbort(signal);
          const progress = (loaded, total) => {
            if (signal.aborted) return;
            if (completedBytes + Math.max(loaded, total) > MAX_BYTES) {
              controller.abort(new Error('图片合计超过 512 MB 上限，请分张下载或使用桌面下载器。'));
              return;
            }
            status(`正在下载第 ${row.index} 张 · ${index + 1} / ${rows.length} · ${bytes(completedBytes + loaded)}`,
              (index + (total ? loaded / total : 0)) / rows.length * (selectedRow ? 1 : 0.9));
          };
          progress(0, row.size || 0);
          const blob = await requestBlob(row.url, signal, progress, 'image');
          checkAbort(signal);
          completedBytes += blob.size;
          if (selectedRow) save(blob, albumFilename(info, row));
          else files.push({ name: albumFilename(info, row), blob });
        }
        if (!selectedRow) {
          status('正在打包图集…', 0.9);
          const result = await packAlbum(files, signal, library);
          checkAbort(signal);
          save(result.blob, albumFilename(info));
          console.info('[Bili1080P] 已生成图集 ZIP', { id: info.id, images: rows.length,
            size: result.blob.size, packSeconds: result.seconds });
          files.length = 0;
        }
        status(`已交给浏览器保存 · ${rows.length} 张原图 · ${bytes(completedBytes)}`, 1);
      } catch (error) {
        controller.abort(error);
        status(error.name === 'AbortError' ? '已取消下载。' : error.message || '图集下载失败，请重试。');
      } finally {
        activeTask = null;
        ui.cancel.hidden = true;
        ui.progress.hidden = !ui.progress.hasAttribute('value');
        renderInspection();
        syncRoute();
      }
    }

    function zipWorkerMain() {
      self.onmessage = async ({ data }) => {
        const started = performance.now();
        try {
          const zip = new JSZip();
          for (const file of data.files) zip.file(file.name, new Uint8Array(await file.blob.arrayBuffer()));
          let lastUpdate = 0;
          const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE', streamFiles: true }, metadata => {
            if (performance.now() - lastUpdate > 100 || metadata.percent === 100) {
              self.postMessage({ type: 'progress', ratio: metadata.percent / 100 });
              lastUpdate = performance.now();
            }
          });
          self.postMessage({ type: 'done', blob, seconds: (performance.now() - started) / 1000 });
        } catch (error) {
          self.postMessage({ type: 'error', message: error.message || '图集打包失败。' });
        }
      };
    }

    function packAlbum(files, signal, library) {
      return new Promise((resolve, reject) => {
        checkAbort(signal);
        const url = URL.createObjectURL(new Blob([library, '\n;(', zipWorkerMain.toString(), ')();'], { type: 'text/javascript' }));
        let worker;
        let settled = false;
        const finish = (error, result) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          signal.removeEventListener('abort', cancel);
          worker?.terminate();
          URL.revokeObjectURL(url);
          if (error) reject(error); else resolve(result);
        };
        const cancel = () => finish(signal.reason || abortError());
        const timeout = setTimeout(() => finish(new Error('图集打包超时，请分张下载或重试。')), 120000);
        signal.addEventListener('abort', cancel, { once: true });
        try {
          worker = new Worker(url);
          worker.onerror = () => finish(new Error('无法启动图集打包组件，请重新安装脚本后重试。'));
          worker.onmessage = ({ data }) => {
            if (settled) return;
            if (data.type === 'progress') status('正在打包图集…', 0.9 + data.ratio * 0.1);
            if (data.type === 'error') finish(new Error(data.message));
            if (data.type === 'done') finish(null, data);
          };
          worker.postMessage({ files });
        } catch (error) { finish(error); }
      });
    }

    function status(message, ratio = null) {
      ui.status.textContent = message;
      if (ratio === null) ui.progress.removeAttribute('value');
      else ui.progress.value = Math.max(0, Math.min(ratio, 1));
      ui.progress.hidden = !activeTask && ratio !== 1;
      placePanel();
    }

    function placePanel() {
      if (!ui || ui.panel.hidden) return;
      placePanelNextTo(ui.panel, ui.launch, { edge: 8, gap: 10, maxHeight: true });
    }

    function setPanelOpen(open) {
      ui.panel.hidden = !open;
      ui.launch.setAttribute('aria-expanded', String(open));
      placePanel();
    }

    function mount() {
      const host = document.createElement('div');
      host.id = HOST_ID;
      const shadow = host.attachShadow({ mode: 'open' });
      shadow.innerHTML = `
        <style>
          :host{all:initial;position:fixed;left:0;top:0;z-index:2147483646;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#172b3a}
          *{box-sizing:border-box}[hidden]{display:none!important}
          button{font:inherit;cursor:pointer;border:0;border-radius:9px;padding:8px 12px;background:#eef3f7;color:#26465d}
          button:focus-visible{outline:3px solid #73cfff;outline-offset:3px}button:disabled{cursor:default;opacity:.55}
          .primary{background:#008ac5;color:white;font-weight:600}.primary:hover:enabled{background:#0078ab}
          #launch{position:fixed;width:48px;height:48px;display:grid;place-items:center;box-shadow:0 4px 18px #001b3b33;border:1px solid #ffffff88;border-radius:50%;padding:0;touch-action:none;user-select:none;cursor:grab}
          #launch:active{cursor:grabbing}#launch svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
          section{position:fixed;left:0;top:0;width:min(340px,calc(100vw - 16px));max-height:calc(100vh - 80px);overflow:auto;background:#fff;border:1px solid #deebf3;border-radius:16px;box-shadow:0 12px 48px #001b3b26;padding:14px 16px}
          header{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}
#close{padding:0 8px;background:transparent;font-size:20px;color:#758796;flex:none}
#title{flex:1;min-width:0;font-size:15px;font-weight:600;line-height:1.4;overflow-wrap:anywhere;max-height:56px;overflow:auto}
          #details,.hint,small{color:#688093;font-size:12px;line-height:1.5}small{display:block}p{margin:8px 0}
          a{color:#008ac5;font-size:12px}#downloadAll{margin-right:8px}
          table{width:100%;border-collapse:collapse;table-layout:fixed;margin:8px 0}th,td{text-align:left;border-bottom:1px solid #e6eef4;padding:8px 4px;font-size:13px;overflow-wrap:anywhere}th{color:#688093;font-weight:500}th:first-child{width:50%}th:nth-child(2){width:30%}td:last-child{text-align:right}td button{white-space:nowrap;font-size:12px;padding:6px 10px}
          #task{border-top:1px solid #e6eef4;margin-top:12px;padding-top:10px}#taskTitle{font-size:12px;color:#688093;overflow-wrap:anywhere;max-height:40px;overflow:auto}#status{line-height:1.6;margin:8px 0;overflow-wrap:anywhere}
          progress{width:100%;height:7px;accent-color:#008ac5;display:block;margin:10px 0}footer{display:flex;gap:8px;margin-top:8px}.foot-meta{display:block;margin-top:10px;padding-top:8px;border-top:1px solid #e6eef4;font-size:11px;line-height:1.5;color:#8a9bab}
.foot-meta > *{display:inline;margin:0;font-size:11px;line-height:1.5;color:#8a9bab;white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere}
.foot-meta > * + *::before{content:" · ";color:#b6c4d0}
        </style>
        <section id="panel" hidden aria-label="哔哩哔哩视频下载">
        <header><div id="title">选择当前视频的画质</div><button id="close" type="button" aria-label="收起下载面板">×</button></header>
          <button id="downloadAll" class="primary" type="button" hidden>下载全部原图（ZIP）</button>
          <button id="refresh" type="button">刷新列表</button>
          <div id="task" hidden><div id="taskTitle"></div><div id="status" role="status" aria-live="polite"></div>
            <progress id="progress" max="1" hidden></progress><footer><button id="cancel" type="button" hidden>取消下载</button></footer>
          </div>
          <table id="table" hidden><thead><tr><th id="column" scope="col">画质</th><th id="sizeColumn" scope="col">大小（含音频）</th><th scope="col">操作</th></tr></thead><tbody id="rows"></tbody></table>
          <div class="foot-meta">
          <div id="details">使用当前网页登录状态</div>
          <p id="inspectStatus" role="status" class="hint"></p>
          <p id="hint" class="hint">大小为音视频合计，合并后可能略有差异。单次上限 512 MB。</p>
          </div>
        </section>
        <button id="launch" type="button" class="primary" title="点击选择下载画质，拖动调整位置" aria-label="展开或收起视频下载面板" aria-expanded="false" aria-controls="panel">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></svg>
        </button>`;
      document.documentElement.append(host);
      const elements = { host };
      for (const id of ['panel', 'title', 'details', 'inspectStatus', 'table', 'rows', 'refresh', 'task', 'taskTitle',
        'status', 'progress', 'cancel', 'launch', 'close', 'column', 'sizeColumn', 'hint', 'downloadAll']) elements[id] = shadow.getElementById(id);
      elements.refresh.addEventListener('click', beginInspection);
      elements.downloadAll.addEventListener('click', () => startAlbumDownload(inspection));
      elements.cancel.addEventListener('click', () => activeTask?.abort(abortError()));
      elements.close.addEventListener('click', () => setPanelOpen(false));
      return elements;
    }

    function syncRoute() {
      const route = currentRoute();
      ui.host.style.display = route || activeTask ? 'block' : 'none';
      const key = route?.key || '';
      if (key === routeKey) return;
      routeKey = key;
      inspection?.controller.abort();
      inspection = null;
      setPanelOpen(false);
      renderInspection();
    }

    const ui = mount();
    const dragging = enableIconDragging(ui.launch, {
      storageKey: 'bili1080p-icon-position',
      bounds: () => ({ left: 8, top: 8, right: Math.max(8, innerWidth - 56), bottom: Math.max(8, innerHeight - 56) }),
      defaultPosition: () => ({ left: innerWidth - 72, top: innerHeight - 132 }),
      onMoved: placePanel,
    });
    ui.launch.addEventListener('click', event => {
      event.preventDefault(); event.stopPropagation();
      if (dragging.ignoreClick(event)) return;
      syncRoute();
      setPanelOpen(ui.panel.hidden);
      if (!ui.panel.hidden && !inspection && currentRoute()) void beginInspection();
    });
    new ResizeObserver(placePanel).observe(ui.panel);
    dragging.update();
    syncRoute();
    addEventListener('beforeunload', event => {
      if (!activeTask || activeTask.signal.aborted) return;
      event.preventDefault();
      event.returnValue = '';
    });
    setInterval(syncRoute, 500);
  }


  // ===========================================================================
  // 抖音引擎（1.9.2）
  // ===========================================================================

  function initDouyin() {
    const page = typeof unsafeWindow === 'undefined' ? window : unsafeWindow;
    const CDN_DOMAINS = ['douyinvod.com', 'bytecdn.cn', 'ibytedtos.com', 'byteimg.com', 'douyinpic.com'];
    const items = new Map();
    let activeId = '';
    let lastWorkingCdnUrl = '';
    let inspection = null;
    let inspectController = null;
    let pendingProbe = null;
    let currentPlayback = null;
    let notice = '';
    let download = null;
    let ui;
    let syncCurrent = () => {};

    // ===== 缓存观看：只保留当前作品 + 下载中的作品 =====
    function releaseStaleVideos(currentVideo) {
      const allVideos = [...document.querySelectorAll('video')];
      if (!allVideos.includes(currentVideo)) return;
      for (const video of allVideos) {
        if (video === currentVideo) continue;
        if (download?.associatedVideo?.has?.(video)) continue;
        const src = video.src || video.currentSrc;
        video.pause();
        if (src?.startsWith('blob:')) {
          video.src = '';
          URL.revokeObjectURL(src);
        } else {
          video.src = '';
          video.removeAttribute('src');
        }
        video.load();
        video.removeAttribute('crossorigin');
      }
    }

    function trimItems() {
      const keep = new Set([activeId, download?.awemeId].filter(Boolean));
      for (const key of [...items.keys()]) {
        if (!keep.has(key)) items.delete(key);
      }
    }

    // 1.9.2：先匹配、后删除，避免已删除作品无法匹配的悖论
    function unloadDownloaded(awemeId) {
      if (!awemeId) return;
      const completed = items.get(awemeId);
      const allVideos = [...document.querySelectorAll('video')];
      for (const video of allVideos) {
        if (download?.associatedVideo?.has?.(video)) continue;
        const src = video.src || video.currentSrc;
        if (!src) continue;
        try {
          if (!mediaUrl(src)) continue;
          const key = mediaKey(src);
          const addresses = completed?.video ? [
            completed.video.play_addr,
            completed.video.play_addr_h264,
            completed.video.play_addr_265,
            ...(completed.video.bit_rate || []).map(rate => rate.play_addr),
          ] : [];
          const matched = addresses.some(address =>
            (address?.url_list || []).some(value => mediaUrl(value) && mediaKey(value) === key)
          );
          if (!matched) continue;
        } catch { continue; }
        if (src.startsWith('blob:')) {
          video.pause();
          video.src = '';
          URL.revokeObjectURL(src);
          video.load();
        }
      }
      items.delete(awemeId);
      if (download) download.associatedVideo?.clear?.();
    }

    function mediaUrl(value) {
      try {
        const url = new URL(value);
        if (url.protocol !== 'https:' || url.username || url.password) return '';
        return CDN_DOMAINS.some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`)) ? url.href : '';
      } catch { return ''; }
    }

    function mediaKey(value) {
      const url = new URL(value);
      const marker = url.pathname.indexOf('/video/tos/');
      return marker >= 0 ? url.pathname.slice(marker) : `${url.hostname}${url.pathname}`;
    }

    function workId(value) {
      return typeof value === 'string' && /^\d{10,25}$/.test(value) ? value : '';
    }

    function mediaUrls(list) {
      return Array.isArray(list) ? list.map(entry => mediaUrl(typeof entry === 'string' ? entry : entry?.src)).filter(Boolean) : [];
    }

    function normalizeVideo(video) {
      if (!video || typeof video !== 'object') return null;
      const address = (snake, camel, owner = video) => ({
        uri: snake?.uri || owner.uri, url_list: mediaUrls(snake?.url_list || camel),
        width: Number(snake?.width || owner.width) || 0, height: Number(snake?.height || owner.height) || 0,
      });
      const rates = Array.isArray(video.bit_rate) ? video.bit_rate : Array.isArray(video.bitRateList) ? video.bitRateList : [];
      const result = {
        play_addr: address(video.play_addr, video.playAddr),
        play_addr_h264: address(video.play_addr_h264, video.playAddrH264),
        play_addr_265: address(video.play_addr_265, video.playAddrH265),
        is_h265: video.is_h265 ?? video.isH265 ?? video.is_bytevc1,
        bit_rate: rates.filter(rate => rate && typeof rate === 'object').map(rate => ({ bit_rate: rate.bit_rate ?? rate.bitRate,
          is_h265: rate.is_h265 ?? rate.isH265 ?? rate.is_bytevc1,
          play_addr: address(rate.play_addr, rate.playAddr, rate) })),
      };
      const usable = typeof result.play_addr.uri === 'string' && result.play_addr.uri !== '' ||
        [result.play_addr, result.play_addr_h264, result.play_addr_265, ...result.bit_rate.map(rate => rate.play_addr)].some(value => value.url_list.length);
      return usable ? result : null;
    }

    function rememberItem(value) {
      const id = workId(value?.aweme_id) || workId(value?.awemeId);
      if (!id) return;
      const images = Array.isArray(value.images) ? value.images.map((image, index) => {
        const video = normalizeVideo(image?.video);
        return { index: index + 1, width: image?.width || 0, height: image?.height || 0,
          urls: mediaUrls(image?.url_list || image?.urlList), video,
          live: Boolean(video || Number(image?.live_photo_type ?? image?.livePhotoType) > 0),
        };
      }) : [];
      const album = images.length > 0 || Number(value.aweme_type ?? value.awemeType) === 68;
      const normalizedVideo = album ? null : normalizeVideo(value.video);
      if (!album && (typeof normalizedVideo?.play_addr.uri !== 'string' || !normalizedVideo.play_addr.uri)) return;
      items.delete(id);
      items.set(id, {
        aweme_id: id, desc: value.desc || '', author: { nickname: value.author?.nickname || value.authorInfo?.nickname || '' },
        kind: album ? 'album' : 'video', images, video: normalizedVideo,
      });
      trimItems();
    }

    function acceptPayload(payload) {
      let count = 0;
      const visit = (value, depth) => {
        if (!value || typeof value !== 'object' || depth > 12 || ++count > 5000) return;
        if ((value.aweme_id || value.awemeId) && (value.video || Array.isArray(value.images) || Number(value.aweme_type ?? value.awemeType) === 68)) {
          rememberItem(value);
          return;
        }
        for (const child of Object.values(value)) visit(child, depth + 1);
      };
      visit(payload, 0);
      if (ui) syncCurrent();
    }

    function isVideoApi(value) {
      try {
        const url = new URL(value, location.href);
        return url.origin === location.origin && /^\/aweme\/v[12]\/web\//.test(url.pathname);
      } catch { return false; }
    }

    const embeddedScripts = new WeakMap();
    let rscBuffer = new Uint8Array();
    let rscSkipBytes = 0;
    function readRscChunk(text) {
      const bytes = new TextEncoder().encode(text);
      const buffer = new Uint8Array(rscBuffer.length + bytes.length);
      buffer.set(rscBuffer); buffer.set(bytes, rscBuffer.length);
      const decoder = new TextDecoder();
      let offset = 0;
      while (offset < buffer.length) {
        if (rscSkipBytes) {
          const take = Math.min(rscSkipBytes, buffer.length - offset);
          offset += take; rscSkipBytes -= take;
          continue;
        }
        const colon = buffer.indexOf(58, offset);
        if (colon < 0 || colon + 1 >= buffer.length) break;
        if (!/^[\da-f]+$/i.test(decoder.decode(buffer.subarray(offset, colon)))) {
          offset = buffer.length;
          break;
        }
        const start = colon + 1;
        if ('TAOoUSsLlGgMmV'.includes(String.fromCharCode(buffer[start]))) {
          const comma = buffer.indexOf(44, start + 1);
          if (comma < 0) break;
          const lengthText = decoder.decode(buffer.subarray(start + 1, comma));
          const length = /^[\da-f]+$/i.test(lengthText) ? parseInt(lengthText, 16) : NaN;
          if (!Number.isSafeInteger(length)) { offset = buffer.length; break; }
          rscSkipBytes = length; offset = comma + 1;
        } else {
          const newline = buffer.indexOf(10, start);
          if (newline < 0) break;
          if (buffer[start] === 91 || buffer[start] === 123) {
            try { acceptPayload(JSON.parse(decoder.decode(buffer.subarray(start, newline)))); }
            catch { /* 非 JSON 引用行 */ }
          }
          offset = newline + 1;
        }
      }
      rscBuffer = buffer.slice(offset);
      if (rscBuffer.length > 2 * 1024 * 1024) rscBuffer = new Uint8Array();
    }

    function captureCdnUrl(value) {
      const raw = typeof value === 'string' ? value : value?.url || String(value);
      if (!raw) return;
      try {
        const url = new URL(raw, location.href);
        if (CDN_DOMAINS.some(d => url.hostname === d || url.hostname.endsWith(`.${d}`))
            && url.pathname.includes('/video/tos/')) {
          lastWorkingCdnUrl = url.href;
        }
      } catch { /* 忽略无效 URL */ }
    }

    function readEmbeddedScript(script) {
      const text = script.textContent || '';
      if (!text || embeddedScripts.get(script) === text) return;
      embeddedScripts.set(script, text);
      const match = text.match(/^\s*self\.__pace_f\.push\((\[[\s\S]*\])\);?\s*$/);
      if (!match) return;
      let chunk;
      try { chunk = JSON.parse(match[1]); } catch { return; }
      if (chunk[0] !== 1 || typeof chunk[1] !== 'string') return;
      readRscChunk(chunk[1]);
    }

    function captureEmbeddedData() {
      for (const script of document.scripts) readEmbeddedScript(script);
      const observer = new MutationObserver(records => {
        for (const record of records) {
          const target = record.target.nodeType === 3 ? record.target.parentElement : record.target;
          if (target?.tagName === 'SCRIPT') readEmbeddedScript(target);
          for (const node of record.addedNodes) {
            if (node.nodeType !== 1) continue;
            if (node.tagName === 'SCRIPT') readEmbeddedScript(node);
            else for (const script of node.querySelectorAll('script')) readEmbeddedScript(script);
          }
        }
      });
      observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
      return observer;
    }

    const originalFetch = page.fetch;
    page.fetch = function (...args) {
      const url = typeof args[0] === 'string' ? args[0] : args[0]?.url || String(args[0]);
      captureCdnUrl(url);
      const result = Reflect.apply(originalFetch, this, args);
      if (isVideoApi(url)) {
        result.then(response => {
          if (response.ok && (pendingProbe || inspection || download || (ui && !ui.panel.hidden))) {
            response.clone().json().then(acceptPayload).catch(() => {});
          }
        }).catch(() => {});
      }
      return result;
    };

    const originalOpen = page.XMLHttpRequest.prototype.open;
    const watchedXhrs = new WeakSet();
    page.XMLHttpRequest.prototype.open = function (...args) {
      captureCdnUrl(typeof args[0] === 'string' ? args[0] : args[0]?.url || String(args[0]));
      if (!watchedXhrs.has(this)) {
        watchedXhrs.add(this);
        this.addEventListener('load', () => {
          try {
            if (this.status !== 200 || !isVideoApi(this.responseURL) || !(pendingProbe || inspection || download || (ui && !ui.panel.hidden))) return;
            if (this.responseType === 'json') acceptPayload(this.response);
            else if (!this.responseType || this.responseType === 'text') acceptPayload(JSON.parse(this.responseText));
          } catch { /* 不干扰页面 */ }
        });
      }
      return Reflect.apply(originalOpen, this, args);
    };

    function currentWork() {
      const visible = elements => [...elements].map(element => {
        const style = page.getComputedStyle?.(element);
        if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return null;
        const box = element.getBoundingClientRect();
        const width = Math.max(0, Math.min(innerWidth, box.right) - Math.max(0, box.left));
        const height = Math.max(0, Math.min(innerHeight, box.bottom) - Math.max(0, box.top));
        const area = width * height;
        const video = element.tagName === 'VIDEO' ? element : element.querySelector('video');
        const activeCard = Boolean(element.closest('[data-e2e="feed-active-video"]'));
        return { element, video, box, area, activeCard, score: area * (video && !video.paused ? 2 : 1) };
      }).filter(entry => entry && entry.area > 10000)
        .sort((a, b) => Number(b.activeCard) - Number(a.activeCard) || b.score - a.score);
      const cards = [...document.querySelectorAll('[data-e2e-vid]')];
      const videos = [...document.querySelectorAll('video')].filter(video => !video.closest('[data-e2e-vid]'));
      return visible([...cards, ...videos])[0] || null;
    }

    function idFromLink(value) {
      try {
        const url = new URL(value, location.href);
        if (url.hostname !== 'www.douyin.com' && url.hostname !== 'douyin.com') return '';
        return workId(url.searchParams.get('modal_id')) || workId(url.searchParams.get('aweme_id')) ||
          workId(url.pathname.match(/\/(?:video|note)\/(\d+)(?:\/|$)/)?.[1]);
      } catch { return ''; }
    }

    function cardIdentity(video) {
      for (let element = video; element && element !== document.body && element !== document.documentElement; element = element.parentElement) {
        if (element !== video && element.querySelectorAll('video').length > 1) break;
        for (const attr of ['data-e2e-vid', 'data-aweme-id', 'data-awemeid', 'data-video-id', 'data-item-id']) {
          const id = workId(element.getAttribute?.(attr));
          if (id) return id;
        }
        const ids = new Set();
        for (const link of element.querySelectorAll('a[href]')) {
          const id = idFromLink(link.getAttribute('href'));
          if (id) ids.add(id);
        }
        if (ids.size === 1) return [...ids][0];
      }
      return '';
    }

    function currentId(active = currentWork()) {
      if (active) {
        const { video } = active;
        const cardId = cardIdentity(active.element);
        if (cardId) return cardId;
        for (const src of video ? [video.currentSrc, video.src, ...[...video.querySelectorAll('source')].map(source => source.src)] : []) {
          if (!src) continue;
          try {
            const id = workId(new URL(src).searchParams.get('__vid'));
            if (id) return id;
            const safe = mediaUrl(src);
            if (!safe) continue;
            const key = mediaKey(safe);
            for (const item of items.values()) {
              if (!item.video) continue;
              const addresses = [item.video.play_addr, item.video.play_addr_h264, item.video.play_addr_265,
                ...(item.video.bit_rate || []).map(rate => rate.play_addr)];
              if (addresses.some(address => (address?.url_list || []).some(value => mediaUrl(value) && mediaKey(value) === key))) return item.aweme_id;
            }
          } catch { /* blob 地址没有作品 ID */ }
        }
      }
      return idFromLink(location.href);
    }

    function playbackChanged(before, after) {
      if (!before || !after) return before !== after;
      return before.element !== after.element ||
        Boolean(before.source && after.source && before.source !== after.source) ||
        Boolean(before.id && after.id && before.id !== after.id);
    }

    function readCurrentItem(element, id) {
      if (!element || !id) return;
      try {
        let fiber;
        for (let node = element, depth = 0; node && depth < 10; node = node.parentElement, depth++) {
          const key = Object.keys(node).find(name => name.startsWith('__reactFiber$'));
          if (key) { fiber = node[key]; break; }
        }
        for (let depth = 0; fiber && depth < 20; fiber = fiber.return, depth++) {
          const props = fiber.memoizedProps;
          for (const value of [props?.item, props?.slideData, props?.awemeInfo]) {
            if ((workId(value?.aweme_id) || workId(value?.awemeId)) !== id) continue;
            rememberItem(value);
            if (items.has(id)) return;
          }
        }
      } catch { /* 组件数据不可用 */ }
    }

    function beginCurrentProbe() {
      syncCurrent();
      if (inspection?.busy && inspection.id === activeId) { ui.panel.hidden = false; return; }
      notice = '';
      ui.panel.hidden = false;
      pendingProbe = currentPlayback ? { ...currentPlayback, deadline: Date.now() + 10000 } : null;
      if (!pendingProbe) notice = '没有找到当前作品，请先打开要下载的视频或图集。';
      syncCurrent();
      render();
    }

    // 1.9.2 request：严格 Range 上限 + lenient 开关
    function request(url, { method = 'GET', range, signal, lenient = false } = {}) {
      if (!mediaUrl(url) && !url.startsWith('https://aweme.snssdk.com/aweme/v1/play/?')) {
        return Promise.reject(new Error('该地址不属于允许的媒体域名'));
      }
      return new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(abortError()); return; }
        let task;
        let settled = false;
        const finish = (error, response) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', cancel);
          error ? reject(error) : resolve(response);
        };
        const cancel = () => { finish(abortError()); task?.abort(); };
        signal?.addEventListener('abort', cancel, { once: true });

        const bounds = range?.match(/^bytes=(\d+)-(\d+)$/);
        const maxBytes = bounds ? Number(bounds[2]) - Number(bounds[1]) + 1 : 0;

        try {
          task = GM_xmlhttpRequest({
            method, url, timeout: 20000, responseType: 'arraybuffer',
            headers: {
              'User-Agent': navigator.userAgent,
              'Referer': 'https://www.douyin.com/',
              'Origin': 'https://www.douyin.com',
              'Accept': '*/*',
              ...(range ? { Range: range } : {}),
            },
            onload: response => finish(null, response),
            onreadystatechange: response => {
              if (!range || lenient) return;
              if (response.readyState === 2 && response.status === 200
                  && /^video\//i.test(header(response, 'content-type'))) {
                finish(new Error('视频服务器忽略了 Range 请求，已停止读取'));
                task?.abort();
              }
            },
            onprogress: response => {
              if (!range || lenient || !maxBytes) return;
              if (response.loaded > maxBytes) {
                finish(new Error('视频服务器未按范围返回数据，已停止读取'));
                task?.abort();
              }
            },
            onerror: () => finish(new Error('网络请求失败，请检查油猴的跨域授权')),
            ontimeout: () => finish(new Error('媒体请求超时')),
            onabort: () => finish(abortError()),
          });
        } catch (error) { finish(error); }
      });
    }

    function responseSize(response) {
      const range = header(response, 'content-range').match(/^bytes\s+\d+-\d+\/(\d+)$/i);
      const value = range?.[1] || (response.status === 200 ? header(response, 'content-length') : '');
      const size = Number(value);
      return Number.isSafeInteger(size) && size > 0 ? size : null;
    }

    async function measure(url, signal) {
      const response = await request(url, { range: 'bytes=0-0', signal, lenient: true });
      if (![200, 206].includes(response.status)) throw new Error(`视频服务器返回 HTTP ${response.status}`);
      const type = header(response, 'content-type');
      if (/text\/|json/i.test(type)) throw new Error('视频地址返回了网页或错误信息');
      const final = mediaUrl(response.finalUrl || url);
      if (!final) throw new Error('播放接口没有返回视频直链');
      return { url: final, size: responseSize(response) };
    }

    // 1.9.2 probe：播放接口全部失败后回退到 lastWorkingCdnUrl
    async function probe(uri, ratio, signal) {
  const lines = [1, 2, 0];
  let lastError = null;

  for (const line of lines) {
    const endpoint = `https://aweme.snssdk.com/aweme/v1/play/?video_id=${encodeURIComponent(uri)}&ratio=${ratio}&line=${line}&aid=6383`;
    try {
      const response = await request(endpoint, { range: 'bytes=0-0', signal, lenient: true });
      const direct = mediaUrl(response.finalUrl);

      // 情况1：直接拿到了 CDN 直链（200 或 206）
      if (direct && [200, 206].includes(response.status)
          && !/text\/|json/i.test(header(response, 'content-type'))) {
        return { url: direct, size: responseSize(response) };
      }

      // 情况2：拿到 JSON，解析出 play_addr
      if (response.status === 200) {
        let data;
        try {
          data = JSON.parse(new TextDecoder().decode(response.response));
        } catch {
          // 非 JSON，忽略
        }

        if (data?.status_code === 0) {
          const addr = data.play_addr;
          const url = (addr?.url_list || []).map(mediaUrl).find(Boolean);

          if (url) {
            const knownSize = Number(addr?.data_size || addr?.size || 0);
            if (Number.isSafeInteger(knownSize) && knownSize > 0) {
              // 接口自带大小，直接返回，跳过 measure
              return { url, size: knownSize };
            }
            // 没有大小字段，回退到 measure
            return measure(url, signal);
          }
        }
      }

      lastError = new Error(`播放接口 ${ratio} line=${line} 未返回视频（HTTP ${response.status}）`);
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      lastError = error;
    }
  }



  throw lastError || new Error(`播放接口 ${ratio} 未返回视频`);
  }

    // 1.9.2 mp4Info：扩展 hasAudio / isH265
    function mp4Info(buffer) {
      const view = new DataView(buffer);
      const text = offset => String.fromCharCode(...new Uint8Array(buffer, offset, 4));
      let best = null;
      let nextOffset = null;
      let hasAudio = false;
      let isH265 = false;

      const scan = (start, end, depth) => {
        for (let offset = start; offset + 8 <= end;) {
          const type = text(offset + 4);
          let size = view.getUint32(offset);
          let head = 8;
          if (size === 1) {
            if (offset + 16 > end) break;
            size = Number(view.getBigUint64(offset + 8)); head = 16;
          }
          if (size === 0) size = end - offset;
          if (!Number.isSafeInteger(size) || size < head) break;

          if (offset + size > end) {
            if (depth === 0 && type === 'mdat') nextOffset = offset + size;
            else if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(type) && depth < 5) {
              scan(offset + head, end, depth + 1);
            }
            break;
          }

          if (type === 'tkhd' && size >= head + 84) {
            let width = Math.round(view.getUint32(offset + size - 8) / 65536);
            let height = Math.round(view.getUint32(offset + size - 4) / 65536);
            const matrix = offset + size - 44;
            if (view.getInt32(matrix) === 0 && view.getInt32(matrix + 16) === 0
                && view.getInt32(matrix + 4) !== 0) [width, height] = [height, width];
            if (width > 0 && height > 0 && (!best || width * height > best.width * best.height)) {
              best = { width, height };
            }
          }

          if (type === 'hdlr' && size >= head + 12) {
            const handler = text(offset + head + 8);
            if (handler === 'soun') hasAudio = true;
          }

          if (type === 'stsd' && size >= head + 16) {
            const entryOffset = offset + head + 8;
            if (entryOffset + 4 <= offset + size) {
              const format = text(entryOffset + 4);
              if (/^(hvc1|hev1)$/i.test(format)) isH265 = true;
            }
          }

          if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(type) && depth < 5) {
            scan(offset + head, offset + size, depth + 1);
          }
          offset += size;
        }
      };

      scan(0, buffer.byteLength, 0);
      return { dimensions: best, nextOffset, hasAudio, isH265 };
    }

    async function dimensions(url, size, signal) {
      const response = await request(url, { range: 'bytes=0-262143', signal });
      if (response.status !== 206 || !(response.response instanceof ArrayBuffer)) return null;
      const info = mp4Info(response.response);
      if (info.dimensions) return info.dimensions;
      if (info.nextOffset && size && info.nextOffset < size) {
        const tail = await request(url, { range: `bytes=${info.nextOffset}-${Math.min(size - 1, info.nextOffset + 262143)}`, signal });
        if (tail.status === 206) return mp4Info(tail.response).dimensions;
      }
      return null;
    }

    function pageQualities(item) {
      const rates = [
        { play_addr: item.video.play_addr, is_h265: item.video.is_h265 },
        { play_addr: item.video.play_addr_h264, is_h265: false },
        { play_addr: item.video.play_addr_265, is_h265: true },
        ...(item.video.bit_rate || []),
      ];
      const best = new Map();
      for (const rate of rates) {
        const address = rate.play_addr;
        const url = (address?.url_list || []).map(mediaUrl).find(Boolean);
        if (!url) continue;
        const codec = rate.is_h265 || rate.is_bytevc1 ? 'H.265' : 'H.264';
        const quality = { url, label: codec, width: Number(address.width) || 0, height: Number(address.height) || 0,
          codec, bitrate: Number(rate.bit_rate) || 0, ratio: null };
        const current = best.get(codec);
        if (!current || quality.width * quality.height > current.width * current.height ||
          quality.width * quality.height === current.width * current.height && quality.bitrate > current.bitrate) {
          best.set(codec, quality);
        }
      }
      return ['H.264', 'H.265'].map(codec => best.get(codec)).filter(Boolean);
    }

    // 1.9.2 measureImage：HEAD → Range GET 双策略
    async function measureImage(url, signal) {
      const attempts = [
        { method: 'HEAD', label: 'HEAD' },
        { method: 'GET', range: 'bytes=0-0', label: 'Range GET' },
      ];
      let lastError = null;
      for (const attempt of attempts) {
        try {
          const response = await request(url, {
            method: attempt.method,
            range: attempt.range,
            signal,
            lenient: attempt.method === 'GET',
          });
          if (![200, 206].includes(response.status)) {
            lastError = new Error(`图片服务器返回 HTTP ${response.status}`);
            continue;
          }
          const extension = imageExtension(header(response, 'content-type'));
          if (!extension) {
            lastError = new Error('图片地址未返回支持的图片格式');
            continue;
          }
          const final = mediaUrl(response.finalUrl || url);
          if (!final) {
            lastError = new Error('图片地址不属于允许的媒体域名');
            continue;
          }
          return { url: final, size: responseSize(response), extension };
        } catch (error) {
          if (error.name === 'AbortError') throw error;
          lastError = error;
        }
      }
      throw lastError || new Error('图片探测失败');
    }

    // 1.9.2 新增：实况 MOV 前 512 KiB 头部探测
    async function probeMovieTrack(url, signal) {
      try {
        const response = await request(url, {
          range: 'bytes=0-524287',
          signal,
          lenient: true,
        });
        if (![200, 206].includes(response.status)) return null;
        if (!(response.response instanceof ArrayBuffer)) return null;
        const info = mp4Info(response.response);
        return { hasAudio: info.hasAudio, isH265: info.isH265 };
      } catch {
        return null;
      }
    }

    async function inspectAlbum(item, state, signal) {
      for (const image of item.images) {
        if (signal.aborted) break;
        let result;
        let errorMessage = '没有可用的图片地址';
        const urls = [...new Set(image.urls)].sort((a, b) =>
          Number(/\.jpe?g$/i.test(new URL(b).pathname)) - Number(/\.jpe?g$/i.test(new URL(a).pathname)));
        for (const url of urls) {
          try { result = await measureImage(url, signal); break; }
          catch (error) {
            if (error.name === 'AbortError') return;
            errorMessage = error.message;
          }
        }
        if (!result) { state.errors.push(`图片 ${image.index}：${errorMessage}`); render(); continue; }
        const photo = { ...result, kind: 'image', index: image.index,
          label: `图片 ${image.index}`, width: image.width, height: image.height };
        if (image.live) {
          let video;
          errorMessage = '页面尚未提供实况视频地址';
          for (const candidate of image.video ? pageQualities({ video: image.video }) : []) {
            try { video = { ...candidate, ...await measure(candidate.url, signal) }; break; }
            catch (error) {
              if (error.name === 'AbortError') return;
              errorMessage = error.message;
            }
          }
          if (signal.aborted) return;
          if (video) state.rows.push({ kind: 'live', index: image.index, label: `实况 ${image.index}`, photo, video,
            width: video.width, height: video.height, size: photo.size && video.size ? photo.size + video.size : null });
          else {
            state.rows.push({ ...photo, label: `图片 ${image.index} · 仅静态` });
            state.errors.push(`实况 ${image.index}：${errorMessage}；本次仅提供静态图，请刷新后重试。`);
          }
        } else state.rows.push(photo);
        render();
      }
      if (!item.images.length) state.errors.push('当前图集尚未提供图片列表，请重新打开下载面板。');
    }

    async function inspect(item) {
      inspectController?.abort();
      const controller = new AbortController();
      inspectController = controller;
      const state = { id: item.aweme_id, item, rows: [], errors: [], busy: true, movieTracks: new Map() };
      inspection = state;
      render();
      if (item.kind === 'album') {
        await inspectAlbum(item, state, controller.signal);
        state.busy = false;
        if (inspectController === controller) inspectController = null;
        render();
        return;
      }
      const seen = new Map();
      const candidates = [{ ratio: 'default', label: 'default · 原始播放档' }];
      candidates.push(...pageQualities(item));
      for (const candidate of candidates) {
        if (controller.signal.aborted) break;
        try {
          const result = candidate.ratio ? await probe(item.video.play_addr.uri, candidate.ratio, controller.signal) : await measure(candidate.url, controller.signal);
          const key = mediaKey(result.url);
          if (seen.has(key)) {
            const existing = seen.get(key);
            if (!existing.codec && candidate.codec) existing.codec = candidate.codec;
            if (!existing.bitrate && candidate.bitrate) existing.bitrate = candidate.bitrate;
            render(); continue;
          }
          let actual = null;
          try { actual = await dimensions(result.url, result.size, controller.signal); }
          catch (error) { if (error.name === 'AbortError') throw error; }
          const row = { ...candidate, ...result, width: actual?.width || candidate.width || 0, height: actual?.height || candidate.height || 0 };
          if (candidate.ratio && candidate.ratio !== 'default') row.label = '播放档';
          seen.set(key, row);
          state.rows.push(row);
          render();
        } catch (error) {
          if (error.name === 'AbortError') break;
          state.errors.push(`${candidate.label}：${error.message}`);
        }
      }
      state.rows.sort((a, b) => Number(b.ratio === 'default') - Number(a.ratio === 'default') || b.width * b.height - a.width * a.height || (b.size || 0) - (a.size || 0));
      state.busy = false;
      if (inspectController === controller) inspectController = null;
      render();
    }

    function humanSize(size) {
      if (!size) return '大小未知';
      const units = ['B', 'KiB', 'MiB', 'GiB'];
      let index = 0;
      while (size >= 1024 && index < units.length - 1) { size /= 1024; index++; }
      return `${size.toFixed(index ? 2 : 0)} ${units[index]}`;
    }

    function cleanFilenamePart(value) {
      return String(value || '').normalize('NFC')
        .replace(/[\\/:*?"<>|\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|\p{Surrogate}/gu, ' ')
        .replace(/\s+/g, ' ').trim().replace(/^[ ._-]+|[ ._-]+$/g, '');
    }

    function clipFilename(value, maxUnits, maxBytes) {
      const encoder = new TextEncoder();
      let result = '';
      let bytes = 0;
      for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)) {
        const size = encoder.encode(segment).length;
        if (result.length + segment.length > maxUnits || bytes + size > maxBytes) break;
        result += segment; bytes += size;
      }
      return result.replace(/[ .]+$/g, '');
    }

    function baseName(item, fallback) {
      const author = clipFilename(cleanFilenamePart(item.author?.nickname), 20, 60);
      const title = cleanFilenamePart((item.desc || '').replace(/#[^\s#]+/g, '').replace(/#/g, ''));
      let base = author && title ? `${author} - ${title}` : title || fallback;
      if (/^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(base)) base = `_${base}`;
      return base;
    }

    function filename(item, row) {
      const validDimension = value => Number.isSafeInteger(value) && value > 0 && value <= 65535;
      const quality = row.ratio === 'default' ? 'default'
        : validDimension(row.width) && validDimension(row.height) ? `${row.width}x${row.height}` : '未知尺寸';
      const codec = clipFilename(cleanFilenamePart(row.codec), 16, 32);
      const suffix = row.kind === 'live' ? ` - 实况${String(row.index).padStart(3, '0')}.${row.extension || 'jpg'}`
        : row.kind === 'image'
        ? ` - 图片${String(row.index).padStart(3, '0')}.${row.extension}`
        : ` - ${quality}${codec ? ` ${codec}` : ''}.mp4`;
      const budget = 200 - new TextEncoder().encode(suffix).length;
      const base = clipFilename(baseName(item, `douyin_${workId(item.aweme_id) || 'video'}`), 120 - suffix.length, budget) || 'douyin_video';
      return base + suffix;
    }

    function zipName(item) {
      const suffix = '.zip';
      const base = clipFilename(baseName(item, `douyin_${workId(item.aweme_id) || 'album'}`), 120 - suffix.length, 200 - suffix.length) || 'douyin_images';
      return base + suffix;
    }

    const DOWNLOAD_SETUP = '如使用 Tampermonkey：管理面板 → 设置 → 配置模式「高级」→ 下载模式「原生（Native）」→ 保存，再刷新抖音页面';

    function downloadSetup() {
      if (typeof GM_download !== 'function') {
        return { error: '下载接口不可用，请更新油猴管理器并确认本脚本已启用，再刷新页面' };
      }
      const mode = GM_info?.downloadMode;
      if (mode === 'disabled') {
        return { error: `油猴下载功能未开启。请按以下步骤设置：${DOWNLOAD_SETUP}` };
      }
      const hint = mode === 'browser'
        ? `当前为「浏览器 API」下载模式。若文件名变成 UUID，请设置：${DOWNLOAD_SETUP}`
        : mode === 'native'
        ? '当前为「原生」下载模式。保存结果请查看浏览器下载列表；已提交的文件需在下载列表中取消。'
        : '保存结果请查看浏览器下载列表；已提交的文件需在下载列表中取消。';
      return { error: '', hint };
    }

    function downloadError(error, name) {
      const extension = name.split('.').pop();
      const detail = typeof error?.details === 'string' ? error.details : error?.details?.current;
      if (detail === 'USER_CANCELED') return abortError();
      const hints = {
        not_enabled: `油猴下载功能未开启。请设置：${DOWNLOAD_SETUP}`,
        not_whitelisted: `请在油猴「管理面板 → 设置 → 配置模式：高级 → 下载」的文件扩展名允许列表中加入 .${extension}，保存后刷新页面`,
        not_permitted: '请按油猴提示授予下载权限；若未弹出提示，请在油猴设置中重新选择下载模式并保存，然后刷新页面',
        not_supported: '当前环境不支持油猴下载，请更新桌面 Chrome / Edge 和 Tampermonkey 后重试',
      };
      const reason = typeof detail === 'string' ? `：${detail.slice(0, 160)}` : '';
      return new Error(hints[error?.error] || `保存失败（${error?.error || '未知错误'}${reason}），请先查看浏览器下载列表；若未保存，再重新探测并重试`);
    }

    async function saveDownload(item, row, resolved, state) {
      if (GM_info.downloadMode !== 'browser') {
        await saveFile(state.name, resolved.url, state);
        return;
      }
      const resolvedRow = { ...row, ...resolved };
      const blob = await fetchBlob(resolved.url, state, resolvedRow);
      if (state.controller.signal.aborted) throw abortError();
      state.name = filename(item, resolvedRow);
      state.total = blob.size; state.loaded = blob.size;
      render();
      await saveFile(state.name, blob, state);
    }

    async function startDownload(item, selection) {
      if (download) return;
      syncCurrent();
      if (item.aweme_id !== activeId) return;
      const rows = Array.isArray(selection) ? [...selection] : [selection];
      if (!rows.length) return;
      const state = { awemeId: item.aweme_id, name: '', loaded: 0, total: 0, task: null, transfer: null,
        controller: new AbortController(), cancelled: false, count: rows.length, completed: 0,
        associatedVideo: new Set(), movieTracks: new Map() };
      download = state;
      let message = '';
      let succeeded = false;
      // 修改四：在点击瞬间锁定所有文件名，与后续异步流程解耦
      const lockedNames = rows.map(row => filename(item, row));
      try {
        const setupError = downloadSetup().error;
        if (setupError) throw new Error(setupError);
        for (const row of rows) {
          if (state.controller.signal.aborted) throw abortError();
          state.name = filename(item, row);
          state.loaded = 0; state.total = row.size; state.task = null; state.transfer = null;
          render();
          if (row.kind === 'live') {
            const entries = await albumFiles(item, row, state);
            if (state.controller.signal.aborted) throw abortError();
            for (const entry of entries) {
              if (state.controller.signal.aborted) throw abortError();
              state.name = entry.name;
              state.loaded = entry.data.size;
              state.total = entry.data.size;
              render();
              await saveFile(entry.name, entry.data, state);
            }
            state.completed++;
            continue;
          }
          let resolved;
          if (row.kind === 'image') {
              resolved = await measureImage(row.url, state.controller.signal);
          } else if (row.url && row.size) {
              // 首选：row 在 inspect 阶段已经绑定了地址和大小，直接复用
            resolved = { url: row.url, size: row.size };
          } else if (row.ratio && item.video?.play_addr?.uri) {
              // 次选：用当前 item 的 uri 现场 probe，地址来源严格绑定当前作品
            resolved = await probe(item.video.play_addr.uri, row.ratio, state.controller.signal);
          } else if (row.url) {
              resolved = await measure(row.url, state.controller.signal);
          } else {
              throw new Error('没有可用的下载地址，请刷新列表后重试。');
          }
          if (state.controller.signal.aborted) throw abortError();

          if (state.controller.signal.aborted) throw abortError();
          state.name = filename(item, { ...row, ...resolved });
          state.total = resolved.size || state.total;
          await saveDownload(item, row, resolved, state);
          state.completed++;
        }
        succeeded = true;
        const done = GM_info.downloadMode === 'browser' ? '下载完成' : '已交给浏览器保存，请查看下载列表';
        message = state.count > 1 ? `${done}：${state.completed} 张图片` : `${done}：${state.name}`;
      } catch (error) {
        const reason = state.cancelled || error.name === 'AbortError' ? '下载已取消' : `下载失败：${state.name} · ${error.message}`;
        const progress = GM_info.downloadMode === 'browser' ? '已完成' : '已提交';
        message = state.count > 1 ? `${reason}（${progress} ${state.completed}/${state.count} 张）` : reason;
      } finally {
        if (download === state) {
          download = null;
          ui.downloadMessage.textContent = message;
          if (succeeded) unloadDownloaded(state.awemeId);
          render();
        }
      }
    }

    function fetchBlob(url, state, row) {
      if (!mediaUrl(url)) return Promise.reject(new Error('下载地址不属于允许的媒体域名'));
      return new Promise((resolve, reject) => {
        const signal = state.controller.signal;
        let task;
        let settled = false;

        const finish = (error, blob) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', cancel);
          if (task) {
            task.onload = task.onerror = task.ontimeout =
              task.onabort = task.onprogress = task.onreadystatechange = null;
            task.onloadstart = null;
            task = null;
          }
          state.transfer = null;
          error ? reject(error) : resolve(blob);
        };

        const cancel = () => { finish(abortError()); task?.abort?.(); };
        if (signal.aborted) { finish(abortError()); return; }
        signal.addEventListener('abort', cancel, { once: true });

        try {
          task = GM_xmlhttpRequest({
            method: 'GET', url, timeout: 120000, responseType: 'blob',
            headers: {
              'User-Agent': navigator.userAgent,
              'Referer': 'https://www.douyin.com/',
              'Origin': 'https://www.douyin.com',
              'Accept': '*/*',
            },
            onprogress: response => {
              if (settled || download !== state) return;
              state.loaded = response.loaded || state.loaded;
              state.total = response.total || state.total;
              render();
            },
            onload: response => {
              if (settled) return;
              if (response.status !== 200 || !(response.response instanceof Blob) || response.response.size === 0) {
                finish(new Error(`文件请求失败（HTTP ${response.status}）`)); return;
              }
              const type = header(response, 'content-type') || response.response.type;
              if (!mediaUrl(response.finalUrl || url) || /text\/|json/i.test(type)) {
                finish(new Error('下载地址未返回允许的媒体文件')); return;
              }
              if (row.kind === 'image') {
                const extension = imageExtension(type);
                if (!extension) { finish(new Error('下载地址未返回允许的图片文件')); return; }
                row.extension = extension;
              }
              finish(null, response.response);
            },
            onerror: () => finish(new Error('文件传输失败，请重新探测后重试')),
            ontimeout: () => finish(new Error('文件传输超时，请重试')),
            onabort: () => finish(abortError()),
          });
          state.transfer = task;
        } catch (error) { finish(error); }
      });
    }

    // 1.9.2 albumFiles：注入 probeMovieTrack 结果
    async function albumFiles(item, row, state) {
      const signal = state.controller.signal;
      const photo = { ...(row.kind === 'live' ? row.photo : row) };

      const resolvePhoto = async () => {
        const resolved = await measureImage(photo.url, signal);
        Object.assign(photo, resolved);
        return fetchBlob(photo.url, state, photo);
      };

      const resolveMovie = async () => {
        if (row.kind !== 'live') return null;
        state.loaded = 0;
        state.total = row.video.size;
        const video = await measure(row.video.url, signal);
        const trackInfo = await probeMovieTrack(video.url, signal);
        return {
          movie: await fetchBlob(video.url, state, { kind: 'video' }),
          video,
          hasAudio: trackInfo?.hasAudio ?? null,
          isH265: trackInfo?.isH265 ?? null,
        };
      };

      const [image, movieResult] = await Promise.all([resolvePhoto(), resolveMovie()]);
      if (signal.aborted) throw abortError();

      if (row.kind !== 'live') return [{ name: filename(item, photo), data: image }];

      let jpeg = image;
      if (photo.extension !== 'jpg') {
        const bitmap = await createImageBitmap(image);
        try {
          if (signal.aborted) throw abortError();
          const canvas = document.createElement('canvas');
          canvas.width = bitmap.width; canvas.height = bitmap.height;
          const context = canvas.getContext('2d');
          if (!context) throw new Error('浏览器无法转换实况照片封面');
          context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
          context.drawImage(bitmap, 0, 0);
          jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.95));
          if (!jpeg) throw new Error('实况照片封面转换失败');
        } finally { bitmap.close(); }
      }

      const { movie, video, hasAudio, isH265 } = movieResult;
      const videoExtension = /quicktime/i.test(movie.type) || /\.mov(?:$|\?)/i.test(video.url) ? 'mov' : 'mp4';
      const videoMime = videoExtension === 'mov' ? 'video/quicktime' : 'video/mp4';

      state.movieTracks = state.movieTracks || new Map();
      state.movieTracks.set(row.index, { hasAudio, isH265, extension: videoExtension });

      state.name = filename(item, { ...row, extension: videoExtension });
      render();

      return [
        { name: filename(item, { ...row, extension: 'jpg' }), data: jpeg },
        { name: filename(item, { ...row, extension: videoExtension }),
          data: movie instanceof Blob && (videoMime === movie.type || !movie.type)
            ? movie
            : new Blob([await movie.arrayBuffer()], { type: videoMime }) },
      ];
    }

    function saveFile(name, source, state) {
      if (source instanceof Blob) {
        return new Promise((resolve, reject) => {
          const signal = state.controller.signal;
          if (signal.aborted) { reject(abortError()); return; }

          const url = URL.createObjectURL(source);
          const anchor = document.createElement('a');
          anchor.href = url;
          anchor.download = name;
          anchor.style.display = 'none';

          let settled = false;
          const cleanup = () => { anchor.remove(); URL.revokeObjectURL(url); };
          const finish = error => {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', onAbort);
            cleanup();
            error ? reject(error) : resolve();
          };
          const onAbort = () => finish(abortError());

          signal.addEventListener('abort', onAbort, { once: true });
          try {
            (document.body || document.documentElement).appendChild(anchor);
            anchor.click();
            setTimeout(() => finish(), 1000);
          } catch (error) { finish(error); }
        });
      }

      return new Promise((resolve, reject) => {
        const signal = state.controller.signal;
        let settled = false;
        let task;
        const finish = error => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', cancel);
          if (state.task === task) state.task = null;
          error ? reject(error) : resolve();
        };
        const cancel = () => { finish(abortError()); task?.abort(); };
        if (signal.aborted) { finish(abortError()); return; }
        signal.addEventListener('abort', cancel, { once: true });
        try {
          task = GM_download({
            url: source, name, conflictAction: 'uniquify', saveAs: false,
            ...(typeof source === 'string' ? {
              headers: {
                'User-Agent': navigator.userAgent,
                'Referer': 'https://www.douyin.com/',
                'Origin': 'https://www.douyin.com',
                'Accept': '*/*',
              }
            } : {}),
            onprogress: progress => {
              if (settled || download !== state) return;
              state.loaded = progress.loaded || state.loaded;
              state.total = progress.total || state.total;
              render();
            },
            ontimeout: () => finish(new Error('保存超时，请查看浏览器下载列表后重试')),
            onerror: error => finish(downloadError(error, name)),
            onload: () => finish(),
          });
          if (signal.aborted) task?.abort();
          else if (!settled) state.task = task;
        } catch (error) { finish(error); }
      });
    }

    // 1.9.2：saveUrlViaGMDownload 已删除（死代码）

    async function buildZipStreaming(files, signal, onProgress) {
      // 复用 Bilibili 引擎的 JSZip 思路；此处简化为内存打包，与 1.9.1 行为一致
      const zip = new JSZip();
      for (const file of files) {
        if (signal.aborted) throw abortError();
        zip.file(file.name, new Uint8Array(await file.blob.arrayBuffer()));
      }
      let lastUpdate = 0;
      return zip.generateAsync({ type: 'blob', compression: 'STORE', streamFiles: true }, metadata => {
        if (performance.now() - lastUpdate > 100 || metadata.percent === 100) {
          onProgress?.(metadata.percent / 100);
          lastUpdate = performance.now();
        }
      });
    }

    async function startZipDownload(item, rows) {
      if (download) return;
      syncCurrent();
      if (item.aweme_id !== activeId) return;
      if (!rows.length) return;
      const state = { awemeId: item.aweme_id, kind: 'zip', phase: 'download', name: '', loaded: 0, total: 0, task: null, transfer: null,
        controller: new AbortController(), cancelled: false, count: rows.length, completed: 0,
        associatedVideo: new Set(), movieTracks: new Map() };
      download = state;
      let message = '';
      let succeeded = false;
      const files = [];
      try {
        const setupError = downloadSetup().error;
        if (setupError) throw new Error(setupError);
        for (const row of rows) {
          if (state.controller.signal.aborted) throw abortError();
          state.name = filename(item, row);
          state.loaded = 0; state.total = row.size || 0;
          state.phase = 'download';
          render();
          for (const entry of await albumFiles(item, row, state)) {
            files.push({ name: entry.name, blob: entry.data });
          }
          state.completed++;
        }
        if (state.controller.signal.aborted) throw abortError();
        state.phase = 'pack'; state.name = ''; state.loaded = 0; state.total = 0;
        render();
        const zipBlob = await buildZipStreaming(
          files,
          state.controller.signal,
          ratio => {
            ui.downloadMessage.textContent = `正在打包 ZIP…（${Math.round(ratio * 100)}%）`;
          }
        );
        state.phase = 'save'; state.name = zipName(item);
        render();
        await saveFile(state.name, zipBlob, state);
        succeeded = true;
        message = GM_info.downloadMode === 'browser'
          ? `ZIP 下载完成：${state.completed} 张图片`
          : `ZIP 已交给浏览器保存：${state.completed} 张图片，请查看下载列表`;
      } catch (error) {
        const reason = state.cancelled || error.name === 'AbortError' ? '打包下载已取消'
          : `打包下载失败：${state.phase === 'pack' ? '正在生成 ZIP' : state.name} · ${error.message}`;
        message = state.phase === 'download' && state.count > 1
          ? `${reason}（已读取 ${state.completed}/${state.count} 张，尚未保存 ZIP）` : reason;
      } finally {
        files.length = 0;
        if (download === state) {
          download = null;
          ui.downloadMessage.textContent = message;
          if (succeeded) unloadDownloaded(state.awemeId);
          render();
        }
      }
    }

    function node(tag, text, className) {
      const element = document.createElement(tag);
      if (text !== undefined) element.textContent = text;
      if (className) element.className = className;
      return element;
    }

    function placePanel() {
      if (!ui || ui.panel.hidden || ui.button.hidden) return;
      placePanelNextTo(ui.panel, ui.button, { edge: 8, gap: 10 });
    }

    function render() {
      if (!ui) return;
      const state = inspection?.id === activeId ? inspection : null;
      const item = state?.item || items.get(activeId);
      const album = item?.kind === 'album';
      const hasLive = Boolean(item?.images.some(image => image.live));
      const waiting = Boolean(pendingProbe);
      const setup = downloadSetup();
      ui.setupHint.textContent = setup.error || setup.hint;
      ui.heading.textContent = album ? '抖音图集下载' : '抖音视频下载';
      ui.column.textContent = album ? '图片' : '档位';
      ui.stop.hidden = !state?.busy && !waiting;
      ui.all.hidden = !album || !state?.rows.length;
      ui.all.disabled = Boolean(download || state?.busy || setup.error);
      ui.all.textContent = `下载${state?.rows.length === item?.images.length ? '全部' : '已识别'}${hasLive ? '' : '图片'}（${state?.rows.length || 0} 张）`;
      ui.zip.hidden = ui.all.hidden;
      ui.zip.disabled = ui.all.disabled;
      ui.zip.textContent = `下载为 ZIP（${state?.rows.length || 0} 张）`;
      ui.status.textContent = notice || (waiting
        ? '正在识别当前作品……'
        : state?.busy
        ? album ? `正在读取图集 · 已找到 ${state.rows.length}/${item.images.length} 张图片` : `正在探测画质 · 已找到 ${state.rows.length} 个版本`
        : download
        ? '下载进行中'
        : item
        ? `${item.author?.nickname || '作者未知'} · ${state ? album ? `已识别 ${state.rows.length}/${item.images.length} 张图片` : '画质探测完成' : '点击下载图标开始探测'}`
        : '点击下载图标，自动识别当前视频或图集。');
      ui.title.textContent = item?.desc || '';
      ui.rows.replaceChildren();
      for (const row of state?.rows || []) {
        const tr = node('tr');
        const quality = node('td', row.label);
        if (row.kind === 'image') quality.append(node('small', row.extension.toUpperCase()));
        if (row.kind === 'live') quality.append(node('small', 'Live Photo · JPG+MP4'));
        if (row.codec) quality.append(node('small', `${row.codec}${row.bitrate ? ` · ${(row.bitrate / 1e6).toFixed(2)} Mbps` : ''}`));
        if (row.kind === 'live') {
          const track = state?.movieTracks?.get(row.index);
          if (track?.hasAudio === false) {
            quality.append(node('small', '⚠ 该实况视频不含音频轨', 'warn'));
          }
          if (track?.isH265 === true) {
            quality.append(node('small', '⚠ H.265 编码，非 Apple 设备可能无法直接播放', 'warn'));
          }
        }
        tr.append(quality, node('td', row.width && row.height ? `${row.width} × ${row.height}` : '未知'), node('td', humanSize(row.size)));
        const action = node('td');
        const button = node('button', row.kind === 'live' ? '下载实况' : '下载');
        button.disabled = Boolean(download || setup.error);
        button.addEventListener('click', () => startDownload(item, row));
        action.append(button);
        if (row.kind === 'live') {
          const still = node('button', '静态图');
          still.disabled = Boolean(download || setup.error);
          still.addEventListener('click', () => startDownload(item, row.photo));
          action.append(still);
        }
        tr.append(action); ui.rows.append(tr);
      }
      ui.diagnostics.hidden = !state?.errors.length;
      ui.errors.textContent = state?.errors.join('\n') || '';
      ui.empty.textContent = !state
        ? waiting ? '收到当前作品数据后会自动开始探测。' : '点击当前作品旁的下载图标开始探测。'
        : state.busy ? album ? '正在读取图片格式和文件大小……' : '正在读取当前视频的播放版本和文件大小……'
        : state.rows.length ? album ? hasLive
          ? '实况照片分别保存JPG,MOV；解压后在 Mac「照片」同时导入这两个文件。分辨率为动态画面尺寸，大小为两份源文件合计。'
          : '按图集顺序保存独立图片；尺寸来自作品数据，格式以文件响应为准。' : '重复直链已合并；分辨率未知时不会猜测画质。'
        : '当前作品未取得可下载文件，请检查登录状态和油猴跨域授权。';
      ui.cancel.hidden = !download;
      if (download) {
        ui.bar.hidden = false;
        ui.bar.classList.toggle('packing', download.kind === 'zip' && download.phase !== 'download');
        if (download.kind === 'zip' && download.phase === 'pack') {
          ui.downloadMessage.textContent = `正在打包 ZIP…（已下载 ${download.completed}/${download.count} 张图片）`;
        } else if (download.kind === 'zip' && download.phase === 'save') {
          ui.downloadMessage.textContent = `打包完成，正在保存 ZIP（${download.count} 张图片）……`;
        } else if (download.count > 1) {
          ui.downloadMessage.textContent = `[${download.completed + 1}/${download.count}] ${download.name}：${humanSize(download.loaded)} / ${humanSize(download.total)}`;
        } else {
          ui.downloadMessage.textContent = `${download.name}：${humanSize(download.loaded)} / ${humanSize(download.total)}`;
        }
        const current = download.total ? Math.min(1, download.loaded / download.total) : 0;
        const ratio = download.kind === 'zip' && download.phase !== 'download' ? 1
          : (download.completed + current) / download.count;
        ui.fill.style.width = `${Math.round(Math.min(1, ratio) * 100)}%`;
      } else {
        ui.bar.hidden = true;
        ui.bar.classList.remove('packing');
        ui.fill.style.width = '0';
      }
      placePanel();
    }

    function mount() {
      const host = node('div');
      host.id = 'douyin-quality-downloader';
      const shadow = host.attachShadow({ mode: 'open' });
      const style = node('style');
      style.textContent = `
        :host{all:initial;position:fixed;left:0;top:0;z-index:2147483646;font:14px/1.5 system-ui,sans-serif;color:#f3f4f6}
        *{box-sizing:border-box}button{font:inherit;cursor:pointer;border:1px solid #50535f;border-radius:7px;padding:7px 11px;background:#323644;color:#fff}
        button:disabled{cursor:default;opacity:.5}button:hover:enabled{background:#424958}
        .video-action{position:fixed;width:46px;height:46px;display:grid;place-items:center;border:1px solid #ffffff55;border-radius:50%;background:#191b22d9;box-shadow:0 2px 10px #0008;padding:0;touch-action:none;user-select:none;cursor:grab}
        .video-action:active{cursor:grabbing}
        .video-action svg{width:23px;height:23px;fill:none;stroke:#fff;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
        .panel{position:fixed;left:0;top:0;width:min(580px,calc(100vw - 16px));max-height:76vh;overflow:auto;background:#1b1d25;border:1px solid #414452;border-radius:10px;padding:16px;box-shadow:0 8px 32px #0008}
        [hidden]{display:none!important}.head,.actions{display:flex;gap:8px;align-items:center}.head{justify-content:space-between}h2{font-size:17px;margin:0}p{margin:10px 0;overflow-wrap:anywhere}
        .title{color:#cbd0dc;max-height:72px;overflow:auto}
        table{width:100%;border-collapse:collapse;margin-top:12px;font-size:13px}th,td{text-align:left;border-bottom:1px solid #383c49;padding:9px 4px}td button+button{margin:4px 0 0 4px}small{display:block;color:#9fa9bc;font-size:11px}
        .hint{color:#a7aebc;font-size:12px}pre{white-space:pre-wrap;font-size:12px;color:#eeb2bb}details{margin-top:8px}.download{border-top:1px solid #383c49;margin-top:12px;padding-top:8px}
        .bar{height:6px;background:#323644;border-radius:3px;margin:10px 0 2px;overflow:hidden}
        .fill{height:100%;width:0;background:#5eb1ff;border-radius:3px;transition:width .15s ease}
        .bar.packing .fill{width:100%;background:repeating-linear-gradient(90deg,#5eb1ff 0 12px,#3d8fd6 12px 24px);animation:zip-pack .7s linear infinite}
        @keyframes zip-pack{to{background-position:24px 0}}
        .warn{color:#f5b74b}
      `;
      const panel = node('section', undefined, 'panel'); panel.hidden = true;
      const head = node('div', undefined, 'head'); const heading = node('h2', '抖音视频下载'); head.append(heading);
      const statusEl = node('p');
      const title = node('p', undefined, 'title');
      const setupHint = node('p', undefined, 'hint');
      const actions = node('div', undefined, 'actions');
      const stop = node('button', '停止探测'); stop.addEventListener('click', () => {
        pendingProbe = null; notice = '已停止探测'; inspectController?.abort(); render();
      }); actions.append(stop);
      const all = node('button', '下载全部图片'); all.hidden = true;
      all.addEventListener('click', () => {
        const state = inspection;
        if (state?.item.kind === 'album' && !state.busy) void startDownload(state.item, state.rows);
      }); actions.append(all);
      const zip = node('button', '下载为 ZIP'); zip.hidden = true;
      zip.title = '把已识别的图片和实况照片配对文件打包为一个 ZIP 压缩包保存';
      zip.addEventListener('click', () => {
        const state = inspection;
        if (state?.item.kind === 'album' && !state.busy) void startZipDownload(state.item, state.rows);
      }); actions.append(zip);
      const table = node('table'); const thead = node('thead'); const labels = node('tr');
      for (const label of ['档位', '分辨率', '真实大小', '']) labels.append(node('th', label));
      thead.append(labels); const rows = node('tbody'); table.append(thead, rows);
      const empty = node('p', undefined, 'hint');
      const diagnostics = node('details'); diagnostics.append(node('summary', '查看未成功的探测')); const errors = node('pre'); diagnostics.append(errors);
      const downloadArea = node('div', undefined, 'download'); const downloadMessage = node('p', '', 'hint');
      const bar = node('div', undefined, 'bar'); bar.hidden = true;
      const fill = node('div'); fill.className = 'fill'; bar.append(fill);
      const cancel = node('button', '取消下载'); cancel.addEventListener('click', () => {
        if (!download) return;
        download.cancelled = true; download.controller.abort();
      }); downloadArea.append(downloadMessage, bar, cancel);
      panel.append(head, statusEl, title, setupHint, actions, table, empty, diagnostics, downloadArea);
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('viewBox', '0 0 24 24'); icon.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3'); icon.append(path);
      const button = node('button', undefined, 'video-action');
      button.type = 'button'; button.title = '点击下载当前视频或图集，拖动调整位置'; button.setAttribute('aria-label', '下载当前视频或图集'); button.append(icon);
      const dragging = enableIconDragging(button, {
        storageKey: 'douyin-icon-position',
        bounds: () => ({
          left: Math.min(8, Math.max(0, innerWidth - 46)),
          top: Math.min(8, Math.max(0, innerHeight - 46)),
          right: Math.max(0, innerWidth - 54),
          bottom: Math.max(0, innerHeight - 54),
        }),
        defaultPosition: video => video ? { left: video.box.right - 58, top: video.box.top + video.box.height * 0.56 - 23 } : null,
        onMoved: placePanel,
      });
      button.addEventListener('click', event => {
        event.preventDefault(); event.stopPropagation();
        if (dragging.ignoreClick(event)) return;
        if (!panel.hidden) { panel.hidden = true; return; }
        beginCurrentProbe();
        placePanel();
      });
      shadow.append(style, panel, button); document.documentElement.append(host);
      ui = { panel, button, heading, column: labels.firstElementChild, status: statusEl, title, setupHint, stop, all, zip, rows, empty, diagnostics, errors, downloadMessage, bar, fill, cancel };
      addEventListener('resize', placePanel);
      GM_registerMenuCommand('刷新按钮/下载', () => button.click());
      syncCurrent = () => {
        const work = currentWork();
        const id = currentId(work);
        const playback = work ? {
          element: work.element,
          source: work.element.tagName === 'VIDEO' ? work.video.currentSrc || work.video.src || work.video.querySelector('source')?.src || '' : '',
          id,
        } : null;
        const changed = playbackChanged(currentPlayback, playback);
        const identityChanged = id !== activeId;
        currentPlayback = playback;
        activeId = id;
        if (changed) {
          pendingProbe = null; notice = '';
          inspectController?.abort(); inspectController = null; inspection = null;
          panel.hidden = true;

          const currentVideo = currentPlayback?.element
            ? (currentPlayback.element.tagName === 'VIDEO'
              ? currentPlayback.element
              : currentPlayback.element.querySelector('video'))
            : null;
          if (currentVideo) releaseStaleVideos(currentVideo);
        }

        if (identityChanged && id) {
          lastWorkingCdnUrl = '';
          trimItems();
        }
        if (work) {
          dragging.update(work);
          ui.button.hidden = false;
        } else {
          ui.button.hidden = true;
        }
        if (pendingProbe) {
          if (pendingProbe.deadline <= Date.now()) {
            pendingProbe = null;
            notice = '未能读取当前作品卡片的数据。请刷新抖音页面后重试。';
            render();
          } else {
            readCurrentItem(work?.element, id);
            const item = items.get(id);
            if (item) {
              pendingProbe = null;
              void inspect(item);
            }
          }
        }
        if (changed || identityChanged) render();
      };
      const embeddedObserver = captureEmbeddedData();
      const syncTimer = setInterval(syncCurrent, 1000);
      syncCurrent(); render();
      addEventListener('beforeunload', () => {
        clearInterval(syncTimer);
        embeddedObserver?.disconnect();
      }, { once: true });
    }

    captureEmbeddedData();
    if (document.documentElement) mount();
    else document.addEventListener('DOMContentLoaded', mount, { once: true });
  }


  // ===========================================================================
  // 启动
  // ===========================================================================

  if (IS_BILI) {
    const start = () => initBilibili();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
  } else if (IS_DOUYIN) {
    initDouyin();
  }
})();
