export const meta = {
  name: 'iqc-weekly-review',
  description: 'Read the run records and propose CONSTRAINTS.md lines and process changes as a diff; it never edits those files',
  whenToUse: 'Once a week, or after a few fix loops. args: {since: "YYYY-MM-DD"}',
  phases: [{ title: 'Review', detail: 'one fresh agent over docs/build-notes/runs/ and the reports' }],
}

const SINCE = /^\d{4}-\d{2}-\d{2}$/.test(String(args?.since || '')) ? args.since : null
if (!SINCE) throw new Error('args.since must be YYYY-MM-DD')

const PROPOSAL = {
  type: 'object', required: ['repeats', 'diff'],
  properties: {
    repeats: { type: 'array', items: { type: 'string' }, description: 'failure reasons or founder-list items seen 2+ times, with run dates' },
    diff: { type: 'string', description: 'a unified diff against docs/build-notes/CONSTRAINTS.md (and .claude/workflows/*.js if needed); empty when nothing repeats' },
  },
}

phase('Review')
const p = await agent(`Read docs/build-notes/CONSTRAINTS.md, then every file in docs/build-notes/runs/ dated ${SINCE} or later, and docs/build-notes/reports/review-fixes.md.
Find: failure reasons that appear 2 or more times; findings sent to the founder list more than once; the same check failing in several runs; proposed constraint lines that were never added.
Propose the smallest edits that would stop each repeat, as a unified diff. A new CONSTRAINTS.md line is dated, one sentence, and names the command or file it is about.
Do not edit any file. Do not propose removing or weakening a standing rule, a wording rule, a patent guardrail or an approval step.`,
  { label: 'review', phase: 'Review', model: 'sonnet', schema: PROPOSAL })

return p || { repeats: [], diff: '' }
