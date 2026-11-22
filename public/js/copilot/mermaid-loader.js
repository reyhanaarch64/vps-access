'use strict';

(() => {
  const mermaidPromise = import(
    'https://cdn.jsdelivr.net/npm/mermaid@12.0.0/dist/mermaid.esm.min.mjs'
  ).then(module => module.default).catch(error => {
    console.error('[copilot] Mermaid gagal dimuat', error);
    throw error;
  });
  let renderQueue = Promise.resolve();

  window.renderCopilotMermaid = (id, source) => {
    const render = renderQueue.catch(() => {}).then(async () => {
      if (typeof source !== 'string' || source.length > 12000 ||
          source.split(/\r?\n/).length > 200) {
        throw new Error('diagram terlalu besar atau kompleks.');
      }
      const mermaid = await mermaidPromise;
      const root = document.documentElement;
      const text = getComputedStyle(root).getPropertyValue('--text').trim().toLowerCase();
      const dark = text === '#fff' || text === '#ffffff' || text === 'white' ||
        text === 'rgb(255, 255, 255)';
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        suppressErrorRendering: true,
        maxTextSize: 12000,
        maxEdges: 200,
        secure: [
          'secure', 'securityLevel', 'startOnLoad', 'suppressErrorRendering',
          'maxTextSize', 'maxEdges', 'htmlLabels', 'theme', 'themeVariables',
          'themeCSS', 'fontFamily', 'flowchart'
        ],
        htmlLabels: false,
        theme: 'base',
        themeVariables: {
          background: 'transparent',
          primaryColor: dark ? '#2c2c2e' : '#ffffff',
          primaryTextColor: dark ? '#ffffff' : '#111827',
          primaryBorderColor: dark ? '#636366' : '#8e8e93',
          lineColor: dark ? '#98989f' : '#555b65',
          secondaryColor: dark ? '#1c1c1e' : '#f2f2f7',
          tertiaryColor: dark ? '#2c2c2e' : '#eef3f8',
          mainBkg: dark ? '#1c1c1e' : '#ffffff',
          nodeBorder: dark ? '#636366' : '#8e8e93',
          clusterBkg: dark ? '#111111' : '#f2f2f7',
          clusterBorder: dark ? '#636366' : '#8e8e93',
          edgeLabelBackground: dark ? '#1c1c1e' : '#ffffff',
          titleColor: dark ? '#ffffff' : '#111827'
        },
        flowchart: { htmlLabels: false, useMaxWidth: true }
      });
      return mermaid.render(id, source);
    });
    renderQueue = render.catch(() => {});
    return render;
  };
})();
