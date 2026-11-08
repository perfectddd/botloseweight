#!/usr/bin/env node
/**
 * Local preview server for the Dashboard (Mock Mode, no Apps Script needed).
 *   node tools/serve-preview.js [port]
 * Re-renders on every request, so edits show up on reload. ?page=<name> picks the start page.
 */
const http = require("http");
const { URL } = require("url");
const { renderWithPage } = (() => {
  const path = require("path");
  const renderer = require(path.join(__dirname, "render-preview.js"));
  return {
    renderWithPage(page) {
      const html = renderer.render();
      return html.replace(/APP_CONFIG\.initialPage = "[a-z]*";/, "APP_CONFIG.initialPage = " + JSON.stringify(page || "home") + ";");
    }
  };
})();

const port = Number(process.argv[2]) || 5173;
http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname !== "/") {
    res.writeHead(404);
    return res.end("Not found");
  }
  try {
    const html = renderWithPage(url.searchParams.get("page"));
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
  } catch (err) {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(String(err && err.stack || err));
  }
}).listen(port, () => console.log("Dashboard preview on http://localhost:" + port));
