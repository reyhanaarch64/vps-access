'use strict';

(() => {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const SVG_TAGS = new Set([
    'svg', 'g', 'defs', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
    'path', 'text', 'tspan', 'linearGradient', 'radialGradient', 'stop', 'clipPath'
  ]);
  const SVG_ATTRIBUTES = new Set([
    'id', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry',
    'width', 'height', 'viewBox', 'preserveAspectRatio', 'd', 'points', 'fill',
    'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
    'stroke-dasharray', 'stroke-dashoffset', 'stroke-linecap', 'stroke-linejoin',
    'opacity', 'transform', 'offset', 'stop-color', 'stop-opacity', 'gradientUnits',
    'gradientTransform', 'spreadMethod', 'clip-path', 'font-size', 'font-weight',
    'font-family', 'text-anchor', 'dominant-baseline', 'letter-spacing', 'dx', 'dy',
    'vector-effect', 'shape-rendering', 'aria-label', 'role'
  ]);
  const SVG_COLORS = /^(?:none|currentColor|transparent|#[\da-f]{3,8}|[a-z]{1,24}|(?:rgb|rgba|hsl|hsla)\([\d.%+\-,\s]+\)|url\(#[\w.-]+\))$/i;
  const SVG_TRANSFORM = /^(?:(?:matrix|translate|scale|rotate|skewX|skewY)\([\d.eE+\-,\s]+\)\s*)+$/;
  const SVG_NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?(?:px)?$/i;

  function copilotSvgNode(source) {
    const figure = h('figure', 'copilot-svg');
    const output = h('div', 'copilot-svg-output');
    output.setAttribute('role', 'img');
    output.setAttribute('aria-label', 'Ilustrasi SVG');
    const details = h('details', 'copilot-diagram-source');
    const code = h('pre');
    code.textContent = source;
    details.append(h('summary', null, 'Lihat kode SVG'), code);
    figure.append(output, details);

    try {
      if (typeof source !== 'string' || !source.trim() || source.length > 16000) {
        throw new Error('kode SVG kosong atau terlalu besar');
      }
      if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('deklarasi XML tidak didukung');
      const parsed = new DOMParser().parseFromString(source, 'image/svg+xml');
      if (parsed.querySelector('parsererror') || parsed.documentElement.localName !== 'svg') {
        throw new Error('dokumen SVG tidak valid');
      }
      let nodeCount = 0;
      const copyNode = (node, depth) => {
        if (depth > 40 || ++nodeCount > 500) throw new Error('SVG terlalu kompleks');
        if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.nodeValue || '');
        if (node.nodeType !== Node.ELEMENT_NODE || !SVG_TAGS.has(node.localName)) return null;

        const copy = document.createElementNS(SVG_NS, node.localName);
        for (const attribute of node.attributes) {
          const name = attribute.name;
          const value = attribute.value.trim();
          if (!SVG_ATTRIBUTES.has(name) || !isSafeSvgAttribute(name, value)) continue;
          copy.setAttribute(name, value);
        }
        for (const child of node.childNodes) {
          const safeChild = copyNode(child, depth + 1);
          if (safeChild) copy.append(safeChild);
        }
        return copy;
      };
      const svg = copyNode(parsed.documentElement, 0);
      if (!svg) throw new Error('elemen root SVG tidak didukung');

      const viewBox = parseSvgViewBox(svg.getAttribute('viewBox'));
      if (!viewBox) {
        const width = parseSvgDimension(svg.getAttribute('width')) || 800;
        const height = parseSvgDimension(svg.getAttribute('height')) || 450;
        svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
      }
      svg.setAttribute('xmlns', SVG_NS);
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', 'Ilustrasi SVG');
      output.append(svg);
    } catch (error) {
      output.append(h('div', 'copilot-diagram-error', 'SVG gagal dirender. Kode sumber masih bisa dilihat di bawah.'));
      console.warn('[copilot] SVG gagal dirender', error);
    }
    return figure;
  }

  function parseSvgDimension(value) {
    if (typeof value !== 'string' || !SVG_NUMBER.test(value)) return 0;
    const number = Number.parseFloat(value);
    return Number.isFinite(number) && number > 0 && number <= 2000 ? number : 0;
  }

  function parseSvgViewBox(value) {
    if (typeof value !== 'string') return null;
    const parts = value.trim().split(/[,\s]+/).map(Number);
    if (parts.length !== 4 || parts.some(number => !Number.isFinite(number) || Math.abs(number) > 10000) ||
        parts[2] <= 0 || parts[3] <= 0 || parts[2] > 2000 || parts[3] > 2000) return null;
    return parts;
  }

  function isSafeSvgAttribute(name, value) {
    if (name === 'id') return /^[A-Za-z][\w.-]{0,63}$/.test(value);
    if (name === 'viewBox') return !!parseSvgViewBox(value);
    if (name === 'width' || name === 'height') return !!parseSvgDimension(value);
    if (['x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'dx', 'dy',
      'stroke-width', 'stroke-dashoffset', 'offset', 'font-size', 'letter-spacing'].includes(name)) {
      if (name === 'offset' && value.endsWith('%')) {
        const number = Number.parseFloat(value);
        return Number.isFinite(number) && number >= 0 && number <= 100;
      }
      if (!SVG_NUMBER.test(value)) return false;
      const number = Number.parseFloat(value);
      const signed = ['x', 'y', 'x1', 'y1', 'x2', 'y2', 'dx', 'dy',
        'stroke-dashoffset', 'letter-spacing'].includes(name);
      return Number.isFinite(number) && Math.abs(number) <= 10000 && (signed || number >= 0);
    }
    if (['opacity', 'fill-opacity', 'stroke-opacity', 'stop-opacity'].includes(name)) {
      const number = Number(value);
      return Number.isFinite(number) && number >= 0 && number <= 1;
    }
    if (name === 'fill' || name === 'stroke' || name === 'stop-color') return SVG_COLORS.test(value);
    if (name === 'clip-path') return /^url\(#[\w.-]+\)$/.test(value);
    if (name === 'transform') return SVG_TRANSFORM.test(value);
    if (name === 'd' || name === 'points' || name === 'stroke-dasharray') {
      return value.length <= 8000 && /^[\d.eE+\-,\sA-Za-z]*$/.test(value);
    }
    if (name === 'font-family') return /^[\w ,'"-]{1,80}$/.test(value);
    if (name === 'font-weight') return /^(?:normal|bold|[1-9]00)$/.test(value);
    if (name === 'preserveAspectRatio') {
      return /^(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max)(?: meet| slice)?)$/.test(value);
    }
    if (name === 'gradientUnits') return /^(?:objectBoundingBox|userSpaceOnUse)$/.test(value);
    if (name === 'spreadMethod') return /^(?:pad|reflect|repeat)$/.test(value);
    if (name === 'stroke-linecap') return /^(?:butt|round|square)$/.test(value);
    if (name === 'stroke-linejoin') return /^(?:arcs|bevel|miter|miter-clip|round)$/.test(value);
    if (name === 'fill-rule') return /^(?:nonzero|evenodd)$/.test(value);
    if (name === 'text-anchor') return /^(?:start|middle|end)$/.test(value);
    if (name === 'dominant-baseline') return /^(?:auto|middle|central|hanging|text-before-edge|text-after-edge)$/.test(value);
    if (name === 'vector-effect') return value === 'non-scaling-stroke';
    if (name === 'shape-rendering') return /^(?:auto|optimizeSpeed|crispEdges|geometricPrecision)$/.test(value);
    if (name === 'role') return value === 'img' || value === 'presentation';
    return name === 'aria-label' && value.length <= 200;
  }

  const assetHosts = [
    'cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'unpkg.com',
    'images.unsplash.com', 'images.pexels.com', 'placehold.co'
  ];
  const assetSources = assetHosts.map(host => 'https://' + host).join(' ');
  const previewCsp = [
    "default-src 'none'",
    "script-src 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com",
    "style-src 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com https://fonts.googleapis.com",
    "font-src https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com https://fonts.gstatic.com",
    'img-src data: blob: ' + assetSources,
    'media-src data: blob: ' + assetSources,
    "connect-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "form-action 'none'",
    "base-uri 'none'"
  ].join('; ');

  const frameRecords = new WeakMap();
  const previewLoaders = new WeakMap();
  const previewObserver = typeof window.IntersectionObserver === 'function'
    ? new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.target.isConnected) {
          previewObserver.unobserve(entry.target);
          previewLoaders.delete(entry.target);
          return;
        }
        if (!entry.isIntersecting) return;
        previewObserver.unobserve(entry.target);
        const load = previewLoaders.get(entry.target);
        previewLoaders.delete(entry.target);
        if (load) load();
      });
    }, { rootMargin: '240px 0px' })
    : null;
  window.addEventListener('message', event => {
    const record = frameRecords.get(event.source);
    const data = event.data;
    if (!record || !record.frame.isConnected || !data ||
        data.type !== 'vpsacc-html-preview-height' ||
        typeof data.height !== 'number' || !Number.isFinite(data.height)) return;
    const height = Math.max(120, Math.min(record.maxHeight, Math.ceil(data.height)));
    if (Math.abs(record.frame.getBoundingClientRect().height - height) > 1) {
      record.frame.style.height = height + 'px';
    }
  });

  function copilotHtmlRenderNode(source, requestedHeight) {
    const figure = h('figure', 'copilot-html-render');
    if (typeof source !== 'string' || !source.trim() || source.length > 24000) {
      figure.append(h('div', 'copilot-diagram-error', 'Preview HTML kosong atau terlalu besar.'));
      return figure;
    }
    const frame = h('iframe', 'copilot-html-render-frame');
    frame.title = 'Preview HTML dari Copilot';
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('loading', 'lazy');
    frame.setAttribute('allow', '');
    const maxHeight = Math.max(160, Math.min(520, Number(requestedHeight) || 320));
    frame.style.height = maxHeight + 'px';
    const loading = h('div', 'copilot-html-render-loading', 'Memuat preview…');
    figure.append(loading);
    const load = () => {
      if (!figure.isConnected) return;
      api('POST', '/copilot/previews', { html: buildCopilotHtmlDocument(source) })
        .then(result => {
          if (!figure.isConnected) return;
          if (!result || typeof result.url !== 'string' ||
              !/^\/copilot-preview\/[a-f0-9]{32}$/.test(result.url)) {
            throw new Error('tiket preview tidak valid');
          }
          loading.remove();
          figure.append(frame);
          frameRecords.set(frame.contentWindow, { frame, maxHeight });
          frame.src = result.url;
        })
        .catch(error => {
          if (!figure.isConnected) return;
          loading.replaceWith(h('div', 'copilot-diagram-error',
            'Preview HTML gagal dimuat. Coba muat ulang chat.'));
          console.warn('[copilot] HTML preview gagal dimuat', error);
        });
    };
    if (previewObserver) {
      previewLoaders.set(figure, load);
      previewObserver.observe(figure);
    } else load();
    return figure;
  }

  function buildCopilotHtmlDocument(source) {
    const parsed = new DOMParser().parseFromString(source, 'text/html');
    parsed.querySelectorAll('base, iframe, frame, frameset, object, embed, portal, applet').forEach(node => node.remove());
    parsed.querySelectorAll('meta[http-equiv], meta[name="referrer"], meta[name="viewport"], link[rel~="preconnect"], link[rel~="dns-prefetch"], link[rel~="prefetch"], link[rel~="prerender"]')
      .forEach(node => node.remove());
    parsed.querySelectorAll('a[href]').forEach(node => {
      node.removeAttribute('href');
      node.removeAttribute('target');
    });

    const head = parsed.head || parsed.documentElement.insertBefore(parsed.createElement('head'), parsed.body);
    const csp = parsed.createElement('meta');
    csp.httpEquiv = 'Content-Security-Policy';
    csp.content = previewCsp;
    head.prepend(csp);
    const viewport = parsed.createElement('meta');
    viewport.name = 'viewport';
    viewport.content = 'width=device-width, initial-scale=1';
    head.append(viewport);
    const reset = parsed.createElement('style');
    reset.textContent = 'html,body{width:100%;max-width:100%;box-sizing:border-box;background:transparent;overflow-x:hidden}body{margin:0;min-height:0;overflow-wrap:anywhere}img,video,canvas,svg{max-width:100%}';
    head.append(reset);
    const bridge = parsed.createElement('script');
    bridge.textContent = [
      "const report=()=>parent.postMessage({type:'vpsacc-html-preview-height',height:Math.ceil(Math.max(document.documentElement.scrollHeight,document.body?document.body.scrollHeight:0))},'*');",
      "new ResizeObserver(report).observe(document.documentElement);",
      "addEventListener('load',()=>{report();setTimeout(report,100);setTimeout(report,500)});",
      "document.addEventListener('submit',event=>event.preventDefault(),true);",
      "document.addEventListener('click',event=>{if(event.target.closest('a[href]'))event.preventDefault()},true);"
    ].join('');
    head.append(bridge);
    return '<!doctype html>\n' + parsed.documentElement.outerHTML;
  }

  window.renderCopilotSvg = copilotSvgNode;
  window.renderCopilotHtml = copilotHtmlRenderNode;
})();
