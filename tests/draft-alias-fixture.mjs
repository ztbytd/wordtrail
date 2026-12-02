import {catalog} from '../scripts/validate-content.mjs';
import {lessonsFor} from '../shared/core.mjs';

// Two removed senses and their extra context variants now share one live sense.
// Production aliases are empty; this fixture exercises an actual migration.
export function aliasDraftFixture(){
 const content=catalog();
 content.aliases={oldcourse:'course',oldmodule:'course',oldforeign:'sustain'};
 const lesson=lessonsFor(content.books[0])[0],at=Date.now()-120000;
 const queue=['oldcourse|spelling|2','attend|meaning|0','oldmodule|spelling|0','oldcourse|spelling|2','course|spelling|0'];
 const run={id:'r_alias_fixture',kind:'lesson',bookId:'cet4',lessonId:lesson.id,unitIndex:lesson.unitIndex,startedAt:at,queue,index:3,baseCount:3,practiceVersion:2,input:'coursz',nearMiss:'coursz',preview:false,hinted:false,played:false};
 return {content,run,at};
}
