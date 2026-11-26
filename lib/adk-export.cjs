'use strict';
/**
 * lib/adk-export.cjs — Portable ADK 2.0 JoinNode + Verdict Workflow Exporter
 */
const fs = require('node:fs');
const path = require('node:path');

function sanitizePyStr(val) {
  return String(val || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function generateAdkPython(opts = {}) {
  const taskName = sanitizePyStr(opts.taskName || 'frontier_pipeline');
  const plannerModel = sanitizePyStr(opts.plannerModel || 'gemini-2.5-pro');
  const workerModel = sanitizePyStr(opts.workerModel || 'gemini-2.5-pro');
  const verifierModel = sanitizePyStr(opts.verifierModel || 'claude-opus-4-1');
  const rawWorkers = Array.isArray(opts.workers) && opts.workers.length ? opts.workers : [
    { name: 'builder_a', instruction: 'Implement assigned files and run local unit tests.' },
    { name: 'builder_b', instruction: 'Implement verification and documentation updates.' },
  ];

  const workerDefs = rawWorkers.map((w, idx) => {
    const varName = sanitizePyStr(w.name || `worker_${idx + 1}`).replace(/[^A-Za-z0-9_]/g, '_');
    return [
      `${varName} = LlmAgent(`,
      `    name="${varName}",`,
      `    model="${workerModel}",`,
      `    instruction="${sanitizePyStr(w.instruction || 'Execute assigned slice cleanly.')}",`,
      `)`,
    ].join('\n');
  }).join('\n\n');

  const joinInputs = rawWorkers.map((w, idx) => sanitizePyStr(w.name || `worker_${idx + 1}`).replace(/[^A-Za-z0-9_]/g, '_')).join(', ');

  return [
    '"""',
    `Auto-generated ADK 2.0 Workflow: ${taskName}`,
    'Requires runtime environment variable API keys only (never embed secrets).',
    '"""',
    'import os',
    'from typing import Literal, List',
    'from pydantic import BaseModel, Field',
    'from google.adk.agents import LlmAgent, SequentialAgent, ParallelAgent',
    'from google.adk.workflows import JoinNode',
    '',
    'MAX_REJECT_ROUNDS = 2',
    'API_KEY = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or ""',
    '',
    'class Verdict(BaseModel):',
    '    status: Literal["VERIFIED", "REFUTED"]',
    '    evidence_lines: List[str] = Field(default_factory=list)',
    '    sha256_digest: str',
    '',
    `planner = LlmAgent(name="planner", model="${plannerModel}", instruction="Emit disjoint write plan with verification commands.")`,
    '',
    workerDefs,
    '',
    `fan_out = ParallelAgent(name="fan_out", sub_agents=[${joinInputs}])`,
    `join_node = JoinNode(name="join_results", inputs=[${joinInputs}])`,
    'verifier = LlmAgent(',
    '    name="verifier",',
    `    model="${verifierModel}",`,
    '    instruction="Start from REFUTED. Re-run commands, paste last 20 lines, verify 1-based line citations.",',
    '    output_schema=Verdict,',
    ')',
    '',
    `workflow = SequentialAgent(name="${taskName}", sub_agents=[planner, fan_out, join_node, verifier])`,
    '',
  ].join('\n');
}

function exportAdkWorkflow(opts = {}) {
  const code = generateAdkPython(opts);
  if (opts.outPath) {
    const abs = path.resolve(opts.outPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, code, 'utf8');
    return { ok: true, outPath: abs, bytes: Buffer.byteLength(code, 'utf8'), code };
  }
  return { ok: true, bytes: Buffer.byteLength(code, 'utf8'), code };
}

module.exports = { sanitizePyStr, generateAdkPython, exportAdkWorkflow };
