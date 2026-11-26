#!/usr/bin/env node
'use strict';
/**
 * scripts/publish-github-api.cjs — Pure Node.js HTTPS GitHub Repository Publisher.
 *
 * Publishes this repository to GitHub using ONLY built-in `node:https` and the GitHub
 * REST / Git Data API (requires ZERO `git.exe` or `gh.exe` installation!).
 *
 * Authentication:
 *   Reads `GH_TOKEN` or `GITHUB_TOKEN` from the environment (NEVER logs or prints tokens).
 *
 * Usage:
 *   node scripts/publish-github-api.cjs --dry-run
 *   node scripts/publish-github-api.cjs --repo genesis-agent-os [--private] [--description "..."] [--branch main]
 */
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const {
  DEFAULT_SKIP_DIRS,
  resolveRoot,
  relPosix,
  walkBounded,
  multiFileDigest,
} = require('../lib/fs-safe.cjs');

const PACKAGE_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const flags = Object.create(null);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
    else {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[k] = next;
        i++;
      } else {
        flags[k] = true;
      }
    }
  }
  return flags;
}

function collectPublishFiles(rootDir) {
  const wsRoot = resolveRoot(rootDir);
  const skip = new Set([...DEFAULT_SKIP_DIRS, '.sanitize-bak']);
  const files = [];
  walkBounded(wsRoot, { maxDepth: 8, maxEntries: 5000, skipDirs: skip }, (ent) => {
    if (ent.isDir) return;
    if (ent.name === '.DS_Store' || ent.name === 'Thumbs.db' || ent.name.endsWith('.tmp')) return;
    files.push({
      abs: ent.abs,
      rel: relPosix(wsRoot, ent.abs),
      bytes: fs.statSync(ent.abs).size,
    });
  });
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return files;
}

function githubRequest(method, apiPath, token, body) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const headers = {
      'User-Agent': 'genesis-agent-os-publisher/1.0.0',
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Authorization': `Bearer ${token}`,
    };
    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload, 'utf8');
    }

    const req = https.request(
      {
        hostname: 'api.github.com',
        port: 443,
        path: apiPath,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', d => chunks.push(d));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let parsed = null;
          try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = { raw }; }
          resolve({ status: res.statusCode || 0, data: parsed });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function publishRepo(opts = {}) {
  const rootDir = resolveRoot(opts.root || PACKAGE_ROOT);
  const repoName = String(opts.repo || 'genesis-agent-os').trim();
  const isPrivate = opts.private === true;
  const branch = String(opts.branch || 'main').trim();
  const description = String(
    opts.description ||
      'Zero-dependency MIT Agent Operating System: sub-50ms capability routing, 6-layer compilation, 8-gate prompt linting, swarm contracts, anti-gaming RL, and peer teaching.'
  ).trim();
  const dryRun = opts.dryRun === true;

  if (!/^[a-zA-Z0-9._-]{1,100}$/.test(repoName)) {
    throw new Error(`Invalid repository name: ${repoName}`);
  }

  const files = collectPublishFiles(rootDir);
  if (files.length === 0) {
    throw new Error(`No files found to publish in ${rootDir}`);
  }
  const totalBytes = files.reduce((acc, f) => acc + f.bytes, 0);
  const digest = multiFileDigest(rootDir, files.map(f => f.rel));

  const plan = {
    mode: dryRun ? 'dry-run' : 'live',
    repo: repoName,
    visibility: isPrivate ? 'private' : 'public',
    branch,
    license: 'MIT',
    fileCount: files.length,
    totalBytes,
    manifestSha256: digest.digest,
    manifestRecipe: digest.recipe,
    files: files.map(f => f.rel),
    endpoints: [
      'GET /user',
      'POST /user/repos (create if missing)',
      'POST /repos/{owner}/{repo}/git/blobs (per file)',
      'POST /repos/{owner}/{repo}/git/trees',
      'POST /repos/{owner}/{repo}/git/commits',
      `PATCH/POST /repos/{owner}/{repo}/git/refs/heads/${branch}`,
    ],
  };

  if (dryRun) return { ok: true, dryRun: true, plan };

  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
  if (!token.trim()) {
    throw new Error('Missing GH_TOKEN or GITHUB_TOKEN environment variable (pass --dry-run to inspect without publishing).');
  }

  // 1. Identify authenticated account
  const me = await githubRequest('GET', '/user', token);
  if (me.status !== 200 || !me.data?.login) {
    throw new Error(`GitHub /user authentication failed (HTTP ${me.status})`);
  }
  const owner = String(opts.owner || me.data.login).trim();

  // 2. Ensure repository exists (create via POST /user/repos if 404)
  let repoRes = await githubRequest('GET', `/repos/${owner}/${repoName}`, token);
  let createdRepo = false;
  if (repoRes.status === 404) {
    const createEndpoint = owner === me.data.login ? '/user/repos' : `/orgs/${owner}/repos`;
    repoRes = await githubRequest('POST', createEndpoint, token, {
      name: repoName,
      description,
      private: isPrivate,
      auto_init: true,
      has_issues: true,
    });
    if (repoRes.status !== 201) {
      throw new Error(`Failed to create repository ${owner}/${repoName} (HTTP ${repoRes.status}: ${repoRes.data?.message || 'unknown'})`);
    }
    createdRepo = true;
  } else if (repoRes.status !== 200) {
    throw new Error(`Failed to inspect repository ${owner}/${repoName} (HTTP ${repoRes.status})`);
  }

  // 3. Determine current branch HEAD commit (if initialized)
  let parentCommitSha = null;
  const refRes = await githubRequest('GET', `/repos/${owner}/${repoName}/git/ref/heads/${branch}`, token);
  if (refRes.status === 200 && refRes.data?.object?.sha) {
    parentCommitSha = refRes.data.object.sha;
  }

  // 4. Upload each file as a base64 Git blob
  const treeEntries = [];
  for (const f of files) {
    const contentB64 = fs.readFileSync(f.abs).toString('base64');
    const blobRes = await githubRequest('POST', `/repos/${owner}/${repoName}/git/blobs`, token, {
      content: contentB64,
      encoding: 'base64',
    });
    if (blobRes.status !== 201 || !blobRes.data?.sha) {
      throw new Error(`Failed to upload blob for ${f.rel} (HTTP ${blobRes.status})`);
    }
    treeEntries.push({
      path: f.rel,
      mode: f.rel.startsWith('bin/') ? '100755' : '100644',
      type: 'blob',
      sha: blobRes.data.sha,
    });
  }

  // 5. Create full repository tree + commit + update/create branch ref
  const treeRes = await githubRequest('POST', `/repos/${owner}/${repoName}/git/trees`, token, {
    tree: treeEntries,
  });
  if (treeRes.status !== 201 || !treeRes.data?.sha) {
    throw new Error(`Failed to create git tree (HTTP ${treeRes.status})`);
  }

  const commitBody = {
    message: `Release genesis-agent-os (${files.length} files, manifest ${digest.digest.slice(0, 12)})`,
    tree: treeRes.data.sha,
    parents: parentCommitSha ? [parentCommitSha] : [],
  };
  const commitRes = await githubRequest('POST', `/repos/${owner}/${repoName}/git/commits`, token, commitBody);
  if (commitRes.status !== 201 || !commitRes.data?.sha) {
    throw new Error(`Failed to create commit (HTTP ${commitRes.status})`);
  }

  if (parentCommitSha) {
    const patchRes = await githubRequest('PATCH', `/repos/${owner}/${repoName}/git/refs/heads/${branch}`, token, {
      sha: commitRes.data.sha,
      force: false,
    });
    if (patchRes.status !== 200) {
      throw new Error(`Failed to update branch ${branch} (HTTP ${patchRes.status})`);
    }
  } else {
    const createRefRes = await githubRequest('POST', `/repos/${owner}/${repoName}/git/refs`, token, {
      ref: `refs/heads/${branch}`,
      sha: commitRes.data.sha,
    });
    if (createRefRes.status !== 201) {
      throw new Error(`Failed to create branch ${branch} (HTTP ${createRefRes.status})`);
    }
  }

  return {
    ok: true,
    dryRun: false,
    createdRepo,
    url: `https://github.com/${owner}/${repoName}`,
    branch,
    commitSha: commitRes.data.sha,
    fileCount: files.length,
    totalBytes,
    manifestSha256: digest.digest,
  };
}

async function main(argv) {
  const flags = parseArgs(argv);
  const dryRun = flags['dry-run'] === true;
  const asJson = flags.json === true;
  try {
    const res = await publishRepo({
      root: typeof flags.root === 'string' ? flags.root : PACKAGE_ROOT,
      repo: typeof flags.repo === 'string' ? flags.repo : 'genesis-agent-os',
      owner: typeof flags.owner === 'string' ? flags.owner : undefined,
      branch: typeof flags.branch === 'string' ? flags.branch : 'main',
      description: typeof flags.description === 'string' ? flags.description : undefined,
      private: flags.private === true,
      dryRun,
    });
    if (asJson) {
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    } else if (res.dryRun) {
      const p = res.plan;
      process.stdout.write(
        `DRY-RUN GitHub API publish: repo=${p.repo} (${p.visibility}, branch=${p.branch}) · ${p.fileCount} files (${p.totalBytes} B)\n`
      );
      process.stdout.write(`  manifestSha256: ${p.manifestSha256}\n`);
      process.stdout.write(`  recipe:         ${p.manifestRecipe}\n`);
    } else {
      process.stdout.write(`Published ${res.url} (branch=${res.branch}, commit=${res.commitSha.slice(0, 12)}, ${res.fileCount} files)\n`);
    }
    return 0;
  } catch (err) {
    process.stderr.write(`Publish failed: ${err.message}\n`);
    return 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(code => process.exit(code));
}

module.exports = { collectPublishFiles, publishRepo };
