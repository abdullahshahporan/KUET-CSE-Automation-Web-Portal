require('../tests/register.cjs');

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { createSolverMetrics, generateRoutineRecommendations } =
  require('../src/lib/routine-generator/solver.ts');
const { validateDraft } = require('../src/lib/routine-generator/conflictValidator.ts');
const { verify } = require('../scripts/verify-routine.cjs');
const { chronologicalBaseline } = require('./baseline.cjs');

const directory = __dirname;
const inputPath = path.join(directory, 'benchmark-input.json');
const outputPath = path.join(directory, 'benchmark-output.json');
const environmentPath = path.join(directory, 'environment.json');
const input = JSON.parse(fs.readFileSync(inputPath, 'utf8'));

const metrics = createSolverMetrics(input.options.seed);
const drafts = generateRoutineRecommendations(input, 1, Number.POSITIVE_INFINITY, metrics);
const draft = drafts[0];
if (!draft) throw new Error('The optimized solver did not find a draft.');
const validation = validateDraft(draft.assignments, input);
if (!validation.isValid) throw new Error('The optimized draft failed validation.');
verify(input, draft.assignments);

const baseline = chronologicalBaseline(input);
if (baseline.found) {
  const baselineValidation = validateDraft(baseline.assignments, input);
  if (!baselineValidation.isValid) throw new Error('The baseline draft failed validation.');
}

const output = {
  fixture: {
    weeklyActivities: input.activities.length,
    courseComponents: new Set(input.activities.map(activity => activity.courseId)).size,
    sections: new Set(input.activities.flatMap(activity => activity.isCombined ? ['A','B'] : [activity.section])).size,
    teachers: new Set(input.activities.flatMap(activity => activity.teachers.map(t => t.teacherUserId))).size,
    rooms: input.rooms.length,
    lockedSlots: input.lockedSlots.length,
    unavailableIntervals: input.teacherAvailabilities.length,
    seed: input.options.seed,
    nodeBudget: input.options.maxNodes,
  },
  optimized: {
    found: true, nodes: metrics.nodes, backtracks: metrics.backtracks,
    prunedValues: metrics.prunedValues, hardConflicts: validation.hardConflicts.length,
    score: draft.score, totalPenalty: draft.totalPenalty,
  },
  chronologicalBaseline: {
    found: baseline.found, nodes: baseline.nodes, backtracks: baseline.backtracks,
    hardConflicts: baseline.found ? validateDraft(baseline.assignments, input).hardConflicts.length : null,
  },
  note: 'Elapsed time is omitted. Node and backtrack counts are the reproducible comparison measures.',
};
const serialized = `${JSON.stringify(output, null, 2)}\n`;
fs.writeFileSync(outputPath, serialized);
fs.writeFileSync(environmentPath, `${JSON.stringify({
  generatedAt: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  architecture: process.arch,
  cpuModel: os.cpus()[0]?.model || 'unknown',
  seed: input.options.seed,
  nodeBudget: input.options.maxNodes,
  inputSha256: createHash('sha256').update(fs.readFileSync(inputPath)).digest('hex'),
  outputSha256: createHash('sha256').update(serialized).digest('hex'),
}, null, 2)}\n`);
console.log(JSON.stringify(output));
