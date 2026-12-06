// Grid layout and drawing. Works in the browser and (layout only) in Node for tests.
(function (root) {
  'use strict';

  var MAX_CELL = 1080; // px, width of one cell at most
  // Keep the whole picture within what phone browsers can draw and save.
  var MAX_SIDE = 16000;
  var MAX_AREA = 16000000;

  // Always two rows: 2 -> 2x1, 3-4 -> 2x2, 5-6 -> 2x3, 7-8 -> 2x4, and so on. One image stays as it is.
  function gridShape(n) {
    if (n < 1) return null;
    if (n === 1) return { rows: 1, cols: 1 };
    return { rows: 2, cols: Math.ceil(n / 2) };
  }

  // Cell (row, col) of image i. "rows" fills across then down; "cols" fills down then across.
  function cellOf(i, shape, order) {
    if (order === 'cols') return { row: i % shape.rows, col: Math.floor(i / shape.rows) };
    return { row: Math.floor(i / shape.cols), col: i % shape.cols };
  }

  // Cell size: as wide as the widest image (capped), as tall as the tallest aspect ratio needs.
  function cellSize(sizes, shape) {
    var w = 0;
    var ratio = 0;
    sizes.forEach(function (s) {
      w = Math.max(w, s.width);
      ratio = Math.max(ratio, s.height / s.width);
    });
    ratio = ratio || 1;
    w = Math.min(Math.max(w, 1), MAX_CELL);
    if (shape) {
      // Shrink cells when there are many images.
      w = Math.min(w, MAX_SIDE / shape.cols, MAX_SIDE / (shape.rows * ratio),
        Math.sqrt(MAX_AREA / (shape.cols * shape.rows * ratio)));
    }
    return { width: Math.round(w), height: Math.round(w * ratio) };
  }

  function layout(sizes, opts) {
    opts = opts || {};
    var shape = gridShape(sizes.length);
    if (!shape) return null;
    var cell = cellSize(sizes, shape);
    var gap = Math.max(0, Math.round(opts.gap || 0));
    var width = shape.cols * cell.width + (shape.cols + 1) * gap;
    var height = shape.rows * cell.height + (shape.rows + 1) * gap;
    var cells = sizes.map(function (s, i) {
      var c = cellOf(i, shape, opts.order);
      var x = gap + c.col * (cell.width + gap);
      var y = gap + c.row * (cell.height + gap);
      return { row: c.row, col: c.col, x: x, y: y, w: cell.width, h: cell.height };
    });
    return { shape: shape, cell: cell, width: width, height: height, cells: cells };
  }

  // images: drawable sources (ImageBitmap / HTMLImageElement) with width & height.
  function draw(canvas, images, opts) {
    var sizes = images.map(function (im) { return { width: im.width, height: im.height }; });
    var lay = layout(sizes, opts);
    if (!lay) return null;
    canvas.width = lay.width;
    canvas.height = lay.height;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, lay.width, lay.height);
    ctx.imageSmoothingQuality = 'high';
    images.forEach(function (im, i) {
      var c = lay.cells[i];
      var scale = opts && opts.fit === 'cover'
        ? Math.max(c.w / im.width, c.h / im.height)
        : Math.min(c.w / im.width, c.h / im.height);
      var dw = im.width * scale;
      var dh = im.height * scale;
      ctx.save();
      ctx.beginPath();
      ctx.rect(c.x, c.y, c.w, c.h);
      ctx.clip();
      ctx.drawImage(im, c.x + (c.w - dw) / 2, c.y + (c.h - dh) / 2, dw, dh);
      ctx.restore();
    });
    return lay;
  }

  function describe(n) {
    var s = gridShape(n);
    if (!s) return null;
    var cells = s.rows * s.cols;
    var empty = cells - n;
    var name = s.rows === 1 ? 'a single image'
      : s.cols === 1 ? 'one above the other'
      : s.rows + ' rows × ' + s.cols + ' columns';
    return n + (n === 1 ? ' image' : ' images') + ' → ' + name +
      (empty ? ', ' + empty + ' empty white cell' + (empty > 1 ? 's' : '') : '');
  }

  var api = { gridShape: gridShape, cellOf: cellOf, layout: layout, draw: draw, describe: describe };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Grid = api;
})(this);
