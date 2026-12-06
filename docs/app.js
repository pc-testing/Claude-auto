(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var STORAGE_KEY = 'instaGrab.proxyUrl';
  var SHORTCODE_RE = /instagram\.com\/(?:[A-Za-z0-9_.]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{5,})/i;

  var state = { items: [], post: null, nextId: 1 };

  // ------------------------------------------------------------ proxy

  function proxyBase() {
    var v = localStorage.getItem(STORAGE_KEY) || window.INSTA_PROXY_URL || '';
    return v.trim().replace(/\/+$/, '');
  }

  function viaProxy(remote) {
    return proxyBase() + '/img?u=' + encodeURIComponent(remote);
  }

  async function readJson(res) {
    var text = await res.text();
    try { return JSON.parse(text); } catch (e) { return { error: 'Unexpected answer from the proxy (HTTP ' + res.status + ').' }; }
  }

  // ----------------------------------------------------------- status

  function setStatus(msg, kind) {
    var el = $('status');
    el.textContent = msg || '';
    el.className = 'status' + (kind ? ' ' + kind : '');
  }

  function showAttempts(list) {
    var box = $('attempts');
    var ul = box.querySelector('ul');
    ul.innerHTML = '';
    (list || []).forEach(function (a) {
      var li = document.createElement('li');
      li.textContent = a;
      ul.appendChild(li);
    });
    box.hidden = !(list && list.length);
  }

  // ------------------------------------------------------------ items

  function extFromType(type) {
    if (/png/.test(type)) return 'png';
    if (/webp/.test(type)) return 'webp';
    if (/heic/.test(type)) return 'heic';
    if (/mp4|video/.test(type)) return 'mp4';
    return 'jpg';
  }

  function baseName() {
    var p = state.post;
    if (!p) return 'images';
    return (p.username ? p.username + '_' : 'instagram_') + p.shortcode;
  }

  async function makeItem(blob, extra) {
    var bitmap = await decode(blob);
    return Object.assign({
      id: state.nextId++,
      blob: blob,
      url: URL.createObjectURL(blob),
      bitmap: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      selected: true,
      type: 'image',
      video: null,
    }, extra || {});
  }

  async function decode(blob) {
    if (window.createImageBitmap) {
      try { return await createImageBitmap(blob); } catch (e) { /* fall back below */ }
    }
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('This file is not an image the browser can read.')); };
      img.src = URL.createObjectURL(blob);
    });
  }

  function clearItems() {
    state.items.forEach(function (it) { URL.revokeObjectURL(it.url); });
    state.items = [];
  }

  function selected() {
    return state.items.filter(function (it) { return it.selected; });
  }

  function fileNameFor(item, index, kind) {
    var type = kind === 'video' ? 'video/mp4' : item.blob.type;
    return baseName() + '_' + String(index + 1).padStart(2, '0') + '.' + extFromType(type);
  }

  // ------------------------------------------------------------ fetch

  async function fetchPost(link) {
    var m = link.match(SHORTCODE_RE);
    if (!m) {
      setStatus('That does not look like an Instagram post link. It should look like instagram.com/p/…', 'error');
      return;
    }
    if (!proxyBase()) {
      setStatus('Set up your proxy first: open Settings below and paste its address. Until then you can add images from your device.', 'error');
      $('setup').open = true;
      return;
    }

    var btn = $('fetchBtn');
    btn.disabled = true;
    showAttempts(null);
    setStatus('Asking Instagram for the post…', 'busy');
    try {
      var res = await fetch(proxyBase() + '/post?url=' + encodeURIComponent(link));
      var data = await readJson(res);
      if (!res.ok || data.error) {
        showAttempts(data.attempts);
        throw new Error(data.error || 'The proxy answered ' + res.status + '.');
      }
      var total = data.items.length;
      setStatus('Found ' + total + (total === 1 ? ' item' : ' items') + (data.username ? ' from @' + data.username : '') + '. Loading…', 'busy');

      var loaded = await Promise.all(data.items.map(async function (it) {
        var r = await fetch(viaProxy(it.image));
        if (!r.ok) throw new Error('Could not load image (HTTP ' + r.status + ').');
        var blob = await r.blob();
        return makeItem(blob, { type: it.type, video: it.video });
      }));

      clearItems();
      state.post = { shortcode: data.shortcode, username: data.username };
      state.items = loaded;
      render();

      var videos = loaded.filter(function (i) { return i.type === 'video'; }).length;
      var msg = 'Got ' + loaded.length + (loaded.length === 1 ? ' item' : ' items') + (data.username ? ' from @' + data.username : '') + '.';
      if (videos) msg += ' ' + videos + ' of them ' + (videos === 1 ? 'is a video' : 'are videos') + ': the grid uses the cover picture, downloads save the video.';
      if (data.partial) {
        msg += ' Instagram only showed the first picture of this post. To get every picture, add an Instagram session to your proxy (setup step 3).';
        showAttempts(data.attempts);
      }
      setStatus(msg, data.partial ? 'warn' : 'ok');
      $('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      var msg2 = err && err.message ? err.message : String(err);
      if (err instanceof TypeError) msg2 = 'Could not reach your proxy. Check its address in Settings. (' + msg2 + ')';
      setStatus(msg2 + ' You can still add the images from your device.', 'error');
    } finally {
      btn.disabled = false;
    }
  }

  async function addFiles(fileList) {
    var files = Array.prototype.filter.call(fileList, function (f) { return /^image\//.test(f.type) || /\.(jpe?g|png|webp|heic|gif)$/i.test(f.name); });
    if (!files.length) return;
    setStatus('Adding ' + files.length + ' image' + (files.length > 1 ? 's' : '') + '…', 'busy');
    var added = 0;
    var failed = 0;
    for (var i = 0; i < files.length; i++) {
      try {
        state.items.push(await makeItem(files[i], { fileName: files[i].name }));
        added++;
      } catch (e) {
        failed++;
      }
    }
    render();
    setStatus('Added ' + added + ' image' + (added === 1 ? '' : 's') + (failed ? '. ' + failed + ' could not be read (try JPG or PNG).' : '.'), failed ? 'warn' : 'ok');
  }

  // ----------------------------------------------------------- render

  function render() {
    var list = $('items');
    list.innerHTML = '';
    $('results').hidden = state.items.length === 0;

    state.items.forEach(function (it, idx) {
      var li = document.createElement('li');
      li.className = 'item' + (it.selected ? '' : ' off');

      var label = document.createElement('label');
      label.className = 'thumb';
      var img = document.createElement('img');
      img.src = it.url;
      img.alt = 'Image ' + (idx + 1);
      img.loading = 'lazy';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = it.selected;
      cb.setAttribute('aria-label', 'Include image ' + (idx + 1));
      cb.addEventListener('change', function () { it.selected = cb.checked; li.classList.toggle('off', !cb.checked); updateOptions(); });
      var num = document.createElement('span');
      num.className = 'num';
      num.textContent = idx + 1;
      label.append(img, cb, num);
      if (it.type === 'video') {
        var badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = 'Video';
        label.appendChild(badge);
      }

      var tools = document.createElement('div');
      tools.className = 'tools';
      tools.append(
        tool('◀', 'Move earlier', idx === 0, function () { move(idx, -1); }),
        tool('▶', 'Move later', idx === state.items.length - 1, function () { move(idx, 1); }),
        tool('⬇', 'Download this one', false, function () { downloadOne(it, idx); }),
        tool('✕', 'Remove', false, function () { remove(idx); })
      );

      li.append(label, tools);
      list.appendChild(li);
    });

    $('resultsTitle').textContent = state.items.length + (state.items.length === 1 ? ' image' : ' images') +
      (state.post && state.post.username ? ' from @' + state.post.username : '');
    updateOptions();
  }

  function tool(text, title, disabled, onClick) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'tool';
    b.textContent = text;
    b.title = title;
    b.setAttribute('aria-label', title);
    b.disabled = disabled;
    b.addEventListener('click', onClick);
    return b;
  }

  function move(idx, dir) {
    var j = idx + dir;
    if (j < 0 || j >= state.items.length) return;
    var tmp = state.items[idx];
    state.items[idx] = state.items[j];
    state.items[j] = tmp;
    render();
  }

  function remove(idx) {
    var it = state.items.splice(idx, 1)[0];
    URL.revokeObjectURL(it.url);
    if (!state.items.length) state.post = null;
    render();
  }

  // ---------------------------------------------------------- options

  var canShareFiles = (function () {
    try {
      return !!(navigator.canShare && navigator.canShare({ files: [new File([new Blob(['x'], { type: 'image/jpeg' })], 'x.jpg', { type: 'image/jpeg' })] }));
    } catch (e) { return false; }
  })();

  function updateOptions() {
    var sel = selected();
    var n = sel.length;
    var none = n === 0;

    $('downloadInfo').textContent = none ? 'Tick at least one image.' : n + ' selected.';
    $('zipBtn').disabled = none;
    $('eachBtn').disabled = none;
    $('shareBtn').hidden = !canShareFiles;
    $('shareBtn').disabled = none;

    var desc = Grid.describe(n);
    var ok = !!desc;
    $('gridControls').hidden = !ok;
    $('gridCard').classList.toggle('disabled', !ok);
    if (none) $('gridInfo').textContent = 'Tick at least one image.';
    else if (!ok) $('gridInfo').textContent = 'A grid can hold up to ' + Grid.MAX_GRID + ' images. ' + n + ' are selected: untick some, or download them individually.';
    else $('gridInfo').textContent = desc + '.';
    $('gridShareBtn').hidden = !canShareFiles;
    if (ok) scheduleDraw();
  }

  var drawPending = false;
  function scheduleDraw() {
    if (drawPending) return;
    drawPending = true;
    requestAnimationFrame(function () { drawPending = false; drawGrid(); });
  }

  function gridOptions() {
    return { order: $('order').value, fit: $('fit').value, gap: +$('gap').value };
  }

  function drawGrid() {
    var sel = selected();
    if (!Grid.gridShape(sel.length)) return null;
    return Grid.draw($('gridCanvas'), sel.map(function (it) { return it.bitmap; }), gridOptions());
  }

  // -------------------------------------------------------- downloads

  function saveBlob(blob, name) {
    var a = document.createElement('a');
    var url = URL.createObjectURL(blob);
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
  }

  // The file to save for an item: the picture, or the video for video items.
  async function fileFor(item, index) {
    if (item.type === 'video' && item.video) {
      try {
        if (!item.videoBlob) {
          var r = await fetch(viaProxy(item.video));
          if (!r.ok) throw new Error('HTTP ' + r.status);
          item.videoBlob = await r.blob();
        }
        return { blob: item.videoBlob, name: fileNameFor(item, index, 'video') };
      } catch (e) { /* fall back to the cover picture */ }
    }
    return { blob: item.blob, name: item.fileName && !state.post ? item.fileName : fileNameFor(item, index) };
  }

  async function downloadOne(item, idx) {
    var f = await fileFor(item, idx);
    saveBlob(f.blob, f.name);
  }

  async function selectedFiles() {
    var out = [];
    for (var i = 0; i < state.items.length; i++) {
      if (state.items[i].selected) out.push(await fileFor(state.items[i], i));
    }
    return out;
  }

  async function withBusy(btn, fn) {
    var label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Working…';
    try { await fn(); } catch (e) {
      if (!(e && e.name === 'AbortError')) setStatus('Something went wrong: ' + (e.message || e), 'error');
    } finally {
      btn.textContent = label;
      btn.disabled = false;
    }
  }

  function uniqueNames(files) {
    var seen = {};
    return files.map(function (f) {
      var name = f.name;
      if (seen[name]) {
        var dot = name.lastIndexOf('.');
        name = name.slice(0, dot) + '_' + (++seen[f.name]) + name.slice(dot);
      } else seen[name] = 1;
      return { blob: f.blob, name: name };
    });
  }

  async function downloadZip() {
    var files = uniqueNames(await selectedFiles());
    var entries = await Promise.all(files.map(async function (f) {
      return { name: f.name, data: new Uint8Array(await f.blob.arrayBuffer()) };
    }));
    saveBlob(Zip.makeZip(entries), baseName() + '.zip');
  }

  async function downloadEach() {
    var files = uniqueNames(await selectedFiles());
    for (var i = 0; i < files.length; i++) {
      saveBlob(files[i].blob, files[i].name);
      await new Promise(function (r) { setTimeout(r, 450); });
    }
    if (files.length > 1) setStatus('Started ' + files.length + ' downloads. If only one arrived, allow "multiple downloads" for this site in your browser, or use the ZIP button.', 'ok');
  }

  async function shareFiles(files) {
    var list = files.map(function (f) { return new File([f.blob], f.name, { type: f.blob.type || 'image/jpeg' }); });
    await navigator.share({ files: list });
  }

  function gridBlob() {
    var lay = drawGrid();
    if (!lay) return Promise.reject(new Error('Select 1 to ' + Grid.MAX_GRID + ' images for a grid.'));
    var type = $('format').value;
    return new Promise(function (resolve, reject) {
      $('gridCanvas').toBlob(function (b) { b ? resolve(b) : reject(new Error('Could not create the image.')); }, type, 0.92);
    });
  }

  function gridName(blob) {
    return baseName() + '_grid.' + extFromType(blob.type);
  }

  // ----------------------------------------------------------- wiring

  $('fetchForm').addEventListener('submit', function (e) {
    e.preventDefault();
    fetchPost($('link').value.trim());
  });

  $('pasteBtn').addEventListener('click', async function () {
    try {
      var t = await navigator.clipboard.readText();
      if (t) {
        $('link').value = t.trim();
        if (SHORTCODE_RE.test(t)) fetchPost(t.trim());
      }
    } catch (e) {
      $('link').focus();
      setStatus('Your browser did not allow pasting from here. Long-press the box and paste.', 'warn');
    }
  });

  $('fileInput').addEventListener('change', function (e) {
    addFiles(e.target.files);
    e.target.value = '';
  });

  $('selectAll').addEventListener('click', function () {
    var all = state.items.every(function (i) { return i.selected; });
    state.items.forEach(function (i) { i.selected = !all; });
    render();
  });
  $('clearAll').addEventListener('click', function () {
    clearItems();
    state.post = null;
    render();
    setStatus('');
    showAttempts(null);
  });

  $('zipBtn').addEventListener('click', function () { withBusy(this, downloadZip); });
  $('eachBtn').addEventListener('click', function () { withBusy(this, downloadEach); });
  $('shareBtn').addEventListener('click', function () {
    withBusy(this, async function () { await shareFiles(await selectedFiles()); });
  });
  $('gridBtn').addEventListener('click', function () {
    withBusy(this, async function () { var b = await gridBlob(); saveBlob(b, gridName(b)); });
  });
  $('gridShareBtn').addEventListener('click', function () {
    withBusy(this, async function () { var b = await gridBlob(); await shareFiles([{ blob: b, name: gridName(b) }]); });
  });

  ['order', 'fit', 'format'].forEach(function (id) { $(id).addEventListener('change', scheduleDraw); });
  $('gap').addEventListener('input', function () {
    $('gapOut').textContent = this.value + ' px';
    scheduleDraw();
  });

  // Settings
  $('proxyUrl').value = proxyBase();
  $('saveProxy').addEventListener('click', function () {
    var v = $('proxyUrl').value.trim().replace(/\/+$/, '');
    if (v && !/^https:\/\//i.test(v)) v = 'https://' + v.replace(/^http:\/\//i, '');
    if (v) localStorage.setItem(STORAGE_KEY, v); else localStorage.removeItem(STORAGE_KEY);
    $('proxyUrl').value = proxyBase();
    $('proxyStatus').textContent = v ? 'Saved.' : 'Cleared.';
    $('proxyStatus').className = 'status ok';
  });
  $('testProxy').addEventListener('click', async function () {
    var el = $('proxyStatus');
    var base = $('proxyUrl').value.trim().replace(/\/+$/, '') || proxyBase();
    if (!base) { el.textContent = 'Paste the address first.'; el.className = 'status error'; return; }
    el.textContent = 'Testing…';
    el.className = 'status busy';
    try {
      var r = await fetch(base + '/');
      var d = await readJson(r);
      if (!r.ok || !d.ok) throw new Error(d.error || 'HTTP ' + r.status);
      el.textContent = 'Proxy works. ' + (d.loggedIn ? 'It has an Instagram session, so full carousels should load.' : 'No Instagram session added yet (optional, see step 3).');
      el.className = 'status ok';
    } catch (e) {
      el.textContent = 'Could not reach it: ' + e.message;
      el.className = 'status error';
    }
  });

  // Drag and drop anywhere
  var dragDepth = 0;
  window.addEventListener('dragenter', function (e) {
    if (!e.dataTransfer || Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') < 0) return;
    dragDepth++;
    $('dropOverlay').hidden = false;
  });
  window.addEventListener('dragleave', function () {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) $('dropOverlay').hidden = true;
  });
  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('drop', function (e) {
    e.preventDefault();
    dragDepth = 0;
    $('dropOverlay').hidden = true;
    if (e.dataTransfer && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  });

  // Paste images straight into the page
  window.addEventListener('paste', function (e) {
    if (e.target && e.target.tagName === 'INPUT') return;
    var files = Array.prototype.map.call(e.clipboardData ? e.clipboardData.items : [], function (i) { return i.kind === 'file' ? i.getAsFile() : null; }).filter(Boolean);
    if (files.length) addFiles(files);
  });

  // Open with ?url=<post link> to fetch right away.
  var startUrl = new URLSearchParams(location.search).get('url');
  if (startUrl) {
    $('link').value = startUrl;
    fetchPost(startUrl);
  }

  window.__instaGrab = { state: state, addFiles: addFiles, render: render };
})();
