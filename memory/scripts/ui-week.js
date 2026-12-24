// Shows what to report to Georgia unemployment for a week. Changes nothing.
//   npm run memory:ui-week                 the last week that is over
//   npm run memory:ui-week -- 2026-12-23   the week that day is in
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env'), quiet: true });
const log = require('../log');
const { connect, disconnect } = require('../db');
const { getUiWeek } = require('../services');

(async () => {
  await connect();
  const week = await getUiWeek({ date: process.argv[2] });
  console.log(`\nWeek ${week.weekStart} to ${week.weekEnding}: ${week.employers} new employers on ${week.days} days. ${week.requirementMet ? 'Requirement met.' : 'NOT ENOUGH YET.'}`);
  if (!week.weekIsOver) console.log('This week is not over yet: file on Sunday.');
  if (week.alreadyFiled) console.log(`Already filed ${week.alreadyFiled.submittedOn}, confirmation ${week.alreadyFiled.confirmation}.`);
  for (const { opportunityId, result, missing, ...fields } of week.contacts) {
    console.log(`\n${'='.repeat(60)}`);
    for (const [field, value] of Object.entries(fields)) if (value) console.log(`  ${`${field}:`.padEnd(15)}${value}`);
    if (missing.length) console.log(`  ${'MISSING:'.padEnd(15)}${missing.join('; ')}`);
  }
  if (week.alsoPossible.length) console.log(`\nAlso possible: ${week.alsoPossible.map((c) => `${c.name} (${c.date})`).join('; ')}`);
  if (week.leftOut.length) console.log(`\nLeft out:\n${week.leftOut.map((c) => `  ${c.name}: ${c.why}`).join('\n')}`);
  console.log('');
})()
  .catch((err) => { log.fail('stopped', { reason: err.message }); process.exitCode = 1; })
  .finally(() => disconnect().catch(() => {}));
