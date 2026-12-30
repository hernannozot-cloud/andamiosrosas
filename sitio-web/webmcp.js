// WebMCP: registra las herramientas del sitio para los agentes que navegan la página.
// Usa las mismas definiciones (agent-tools.json) y los mismos cálculos (mcp.php) que el servidor MCP.
// La API vigente es document.modelContext; navigator.modelContext es la forma anterior a Chrome 150.
(function () {
  const mc = document.modelContext || navigator.modelContext;
  if (!mc || typeof mc.registerTool !== 'function') return;

  async function llamar(name, args, signal) {
    const res = await fetch('mcp.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args || {} } }),
      signal,
    });
    const { result, error } = await res.json();
    if (error) throw new Error(error.message);
    if (result.isError) throw new Error(result.content[0].text);
    return result.structuredContent;
  }

  async function registrar() {
    const { tools } = await (await fetch('agent-tools.json')).json();
    await Promise.all(tools.map(({ annotations, ...tool }) => mc.registerTool({
      ...tool,
      annotations: { readOnlyHint: annotations.readOnlyHint },
      execute: (args, opciones) => llamar(tool.name, args, opciones && opciones.signal),
    })));
  }

  const listo = registrar().catch(err => console.warn('WebMCP: no se registraron las herramientas', err));
  if (typeof mc.waitForToolsUntil === 'function') mc.waitForToolsUntil(listo);
})();
