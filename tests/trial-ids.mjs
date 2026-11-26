// The 75 senses of the original trial content (four unit files). Tests that
// pin existing questions and records check these, so new units can be added
// without touching them.
import fs from 'node:fs';
export const TRIAL_FILES=['cet4-campus','cet4-society','cet6-research','cet6-world'];
export const TRIAL_IDS=new Set(TRIAL_FILES.flatMap(f=>JSON.parse(fs.readFileSync(new URL('../content/words/'+f+'.json',import.meta.url),'utf8')).map(e=>e.id)));
