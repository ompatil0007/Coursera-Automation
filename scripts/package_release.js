#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

const RUNTIME_FILES = [
  'manifest.json',
  'defaults.js',
  'background.js',
  'content.js',
  'popup.html',
  'popup.css',
  'popup.js',
  'options.html',
  'options.css',
  'options.js',
  'LICENSE'
];

const RUNTIME_DIRS = ['bg', 'content', 'icons'];

const EXCLUDED_EXTENSIONS = new Set(['.zip', '.pdf', '.log', '.txt', '.md']);
const EXCLUDED_NAMES = new Set([
  '.DS_Store',
  'Thumbs.db',
  '.git',
  'tests',
  'scripts',
  'dist',
  'AGENTS.md',
  'ANALYSIS.md',
  'REVERSE_ENGINEER.md',
  'implementation_plan_v4_0_0.md',
  'implementation_plan_v4_2_0.md',
  'implementation_plan_v5_0_0.md',
  'agent_context_technical_contracts.md',
  'remianing Testing courses coursera.txt'
]);

function assertFileExists(relPath) {
  const fullPath = path.join(ROOT, relPath);
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    throw new Error(`Missing required runtime file: ${relPath}`);
  }
}

function validateManifestAndRuntimeFiles() {
  assertFileExists('manifest.json');
  const manifestRaw = fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);

  const version = manifest.version;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+([.-][0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Invalid manifest.json version: ${String(version)}`);
  }

  const manifestRefs = new Set();

  if (manifest.icons && typeof manifest.icons === 'object') {
    for (const rel of Object.values(manifest.icons)) {
      if (typeof rel === 'string') manifestRefs.add(rel);
    }
  }

  if (manifest.action) {
    if (typeof manifest.action.default_popup === 'string') {
      manifestRefs.add(manifest.action.default_popup);
    }
    if (typeof manifest.action.default_icon === 'string') {
      manifestRefs.add(manifest.action.default_icon);
    } else if (manifest.action.default_icon && typeof manifest.action.default_icon === 'object') {
      for (const rel of Object.values(manifest.action.default_icon)) {
        if (typeof rel === 'string') manifestRefs.add(rel);
      }
    }
  }

  if (manifest.background && typeof manifest.background.service_worker === 'string') {
    manifestRefs.add(manifest.background.service_worker);
  }

  if (Array.isArray(manifest.content_scripts)) {
    for (const cs of manifest.content_scripts) {
      if (Array.isArray(cs.js)) {
        cs.js.forEach((rel) => manifestRefs.add(rel));
      }
      if (Array.isArray(cs.css)) {
        cs.css.forEach((rel) => manifestRefs.add(rel));
      }
    }
  }

  if (manifest.options_ui && typeof manifest.options_ui.page === 'string') {
    manifestRefs.add(manifest.options_ui.page);
  }

  // Additional explicit runtime files required by spec
  const explicitRequired = ['defaults.js', 'popup.css', 'popup.js', 'options.css', 'options.js'];
  for (const rel of explicitRequired) {
    manifestRefs.add(rel);
  }

  for (const rel of manifestRefs) {
    assertFileExists(rel);
  }

  // Validate bg/*.js exists
  const bgDir = path.join(ROOT, 'bg');
  if (!fs.existsSync(bgDir) || !fs.statSync(bgDir).isDirectory()) {
    throw new Error('Missing required runtime directory: bg/');
  }
  const bgJsFiles = fs.readdirSync(bgDir).filter((f) => f.endsWith('.js'));
  if (bgJsFiles.length === 0) {
    throw new Error('Expected at least one .js file inside bg/');
  }
  for (const f of bgJsFiles) {
    assertFileExists(path.posix.join('bg', f));
  }

  return { manifest, version };
}

function shouldExclude(name) {
  if (EXCLUDED_NAMES.has(name)) return true;
  if (name.startsWith('.env')) return true;
  const ext = path.extname(name).toLowerCase();
  if (EXCLUDED_EXTENSIONS.has(ext)) return true;
  return false;
}

function copyDirFiltered(srcDir, destDir, relBase, packagedFiles) {
  fs.mkdirSync(destDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (shouldExclude(entry.name)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    const relPath = path.posix.join(relBase, entry.name);
    if (entry.isDirectory()) {
      copyDirFiltered(srcPath, destPath, relPath, packagedFiles);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
      packagedFiles.push(relPath);
    }
  }
}

function createZipArchive(distDir, zipPath) {
  if (fs.existsSync(zipPath)) {
    fs.rmSync(zipPath, { force: true });
  }

  if (process.platform === 'win32') {
    const escapedSrc = path.join(distDir, '*').replace(/'/g, "''");
    const escapedDest = zipPath.replace(/'/g, "''");
    const psCmd = `$ProgressPreference = 'SilentlyContinue'; Compress-Archive -Path '${escapedSrc}' -DestinationPath '${escapedDest}' -Force`;
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
      stdio: 'inherit'
    });
  } else {
    execFileSync('zip', ['-r', '-q', zipPath, '.'], {
      cwd: distDir,
      stdio: 'inherit'
    });
  }
}

function main() {
  const { version } = validateManifestAndRuntimeFiles();
  const distRoot = path.join(ROOT, 'dist');
  const bundleName = `coursera-quiz-solver-v${version}`;
  const distDir = path.join(distRoot, bundleName);
  const zipPath = path.join(distRoot, `${bundleName}.zip`);

  if (fs.existsSync(distDir)) {
    fs.rmSync(distDir, { recursive: true, force: true });
  }
  fs.mkdirSync(distDir, { recursive: true });

  const packagedFiles = [];

  for (const rel of RUNTIME_FILES) {
    assertFileExists(rel);
    fs.copyFileSync(path.join(ROOT, rel), path.join(distDir, rel));
    packagedFiles.push(rel);
  }

  for (const dirRel of RUNTIME_DIRS) {
    const srcDir = path.join(ROOT, dirRel);
    if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
      throw new Error(`Missing required runtime directory: ${dirRel}/`);
    }
    copyDirFiltered(srcDir, path.join(distDir, dirRel), dirRel, packagedFiles);
  }

  createZipArchive(distDir, zipPath);

  const zipStat = fs.statSync(zipPath);
  const sizeKb = (zipStat.size / 1024).toFixed(2);

  console.log(`Validated manifest.json v${version} and all runtime references.`);
  console.log(`Built clean directory: dist/${bundleName}/`);
  console.log(`Packaged ${packagedFiles.length} runtime files:`);
  for (const f of packagedFiles) {
    console.log(`  - ${f}`);
  }
  console.log(`Created archive: dist/${bundleName}.zip (${sizeKb} KB)`);
}

main();
