#!/usr/bin/env node
/**
 * Renders Dashboard.html outside Apps Script for local preview / checks.
 *
 *   node tools/render-preview.js [outFile] [--page=health]
 *
 * Resolves <?!= include("X"); ?> and getClientHealthRulesScript(), fills the
 * template variables with empty values, and drops the vConsole block. With no
 * google.script.run available the page falls back to its built-in Mock Mode.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const outFile = args.find(a => !a.startsWith("--")) || path.join(root, "preview.html");
const pageArg = (args.find(a => a.startsWith("--page=")) || "").split("=")[1] || "home";

function read(name) {
  return fs.readFileSync(path.join(root, name), "utf8");
}

function render() {
  const rules = vm.createContext({});
  vm.runInContext(read("HealthRules.js"), rules);
  vm.runInContext(read("BloodPressure.js"), rules);
  vm.runInContext(read("Exercise.js"), rules);
  vm.runInContext(read("Appointments.js"), rules);

  let html = read("Dashboard.html");
  html = html.replace(/<\?!=\s*include\("([A-Za-z0-9_]+)"\);?\s*\?>/g, (m, name) => {
    const content = read(name + ".html");
    if (/<\?/.test(content)) throw new Error(name + ".html must not contain scriptlets");
    return content;
  });
  html = html.replace(/<\?!=\s*getClientHealthRulesScript\(\);?\s*\?>/g, () => rules.getClientHealthRulesScript());
  html = html.replace(/<\?!=\s*getClientExerciseScript\(\);?\s*\?>/g, () => rules.getClientExerciseScript());
  html = html.replace(/<\?!=\s*getClientAppointmentScript\(\);?\s*\?>/g, () => rules.getClientAppointmentScript());
  html = html.replace(/<\? if \(debugConsole\) \{ \?>[\s\S]*?<\? \} \?>/g, "");
  html = html.replace(/<\?= JSON\.stringify\(urlPage \|\| "home"\) \?>/g, JSON.stringify(pageArg));
  html = html.replace(/<\?= JSON\.stringify\([a-zA-Z]+ \|\| ""\) \?>/g, '""');
  html = html.replace(/<\?= PropertiesService[^?]*\?>/g, "");
  // doGet() adds this via addMetaTag(); mirror it for local preview.
  html = html.replace("<head>", '<head>\n  <meta name="viewport" content="width=device-width, initial-scale=1.0">');
  const left = html.match(/<\?[\s\S]*?\?>/);
  if (left) throw new Error("Unresolved scriptlet: " + left[0].slice(0, 80));
  return html;
}

if (require.main === module) {
  fs.writeFileSync(outFile, render());
  console.log("Wrote " + outFile);
}

module.exports = { render };
